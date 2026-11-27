"""Tests v4 de cockpit-hostd : activité des agents (SQLite en lecture seule), limite explicite de fs_write_text."""

import json
import os
import socket
import sqlite3
import threading
import time
import unittest
from unittest import mock

from test_hostd import TOKEN, h  # noqa: F401
from test_hostd_v3 import NOON, V3Base

NOW = NOON.timestamp()

SESSIONS_SQL = """CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL, origin_json TEXT,
    parent_session_id TEXT, started_at REAL NOT NULL, ended_at REAL, last_activity_at REAL, title TEXT);
    CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, content TEXT);"""
KANBAN_SQL = """CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT, assignee TEXT, status TEXT NOT NULL,
    created_by TEXT, created_at INTEGER NOT NULL, started_at INTEGER, claim_expires INTEGER, last_heartbeat_at INTEGER);
    CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, run_id INTEGER,
    kind TEXT NOT NULL, payload TEXT, created_at INTEGER NOT NULL);
    CREATE TABLE task_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, status TEXT NOT NULL,
    started_at INTEGER NOT NULL);"""


def make_db(path, script, rows=()):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    conn = sqlite3.connect(path)
    conn.executescript(script)
    for sql, params in rows:
        conn.execute(sql, params)
    conn.commit()
    conn.close()


def session(sid, source, started, last, ended=None, parent=None, origin=None):
    return ("INSERT INTO sessions (id, source, origin_json, parent_session_id, started_at, ended_at, last_activity_at, "
            "title) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (sid, source, origin, parent, started, ended, last, "titre privé"))


class TestActivite(V3Base):
    def setUp(self):
        super().setUp()
        b = os.path.join(self.cells_dir, "business", "data")
        prof = os.path.join(b, "profiles")
        make_db(os.path.join(prof, "researcher", "state.db"), SESSIONS_SQL, [
            session("r1", "kanban", NOW - 300, NOW - 10),
            session("r-parent", "telegram", NOW - 600, NOW - 20),
            session("r-sub", "subagent", NOW - 60, NOW - 5, parent="r-parent"),
            session("r-old", "cli", NOW - 90000, NOW - 86000),
            ("INSERT INTO messages (session_id, content) VALUES (?, ?)", ("r1", "SECRET-MSG contenu privé")),
        ])
        make_db(os.path.join(prof, "creative-studio", "state.db"), SESSIONS_SQL, [
            session("c-sub", "subagent", NOW - 30, NOW - 3, parent="r-parent"),
            session("c-cron", "cron", NOW - 120, NOW - 100, ended=NOW - 100),
        ])
        make_db(os.path.join(prof, "seo-geo", "state.db"), SESSIONS_SQL, [
            session("s-api", "api_server", NOW - 50, NOW - 4, origin=json.dumps({"peer_profile": "pilote"})),
        ])
        make_db(os.path.join(prof, "publication-director", "state.db"), SESSIONS_SQL, [
            session("p1", "cron", NOW - 4000, NOW - 3600, ended=NOW - 3600)])
        os.makedirs(os.path.join(prof, "sleepy"))
        make_db(os.path.join(prof, "sleepy", "state.db"), SESSIONS_SQL, [session("z1", "cli", NOW - 50, NOW - 5)])
        open(os.path.join(prof, "sleepy", "ESTOP"), "w").close()
        os.makedirs(os.path.join(prof, "casse"))
        with open(os.path.join(prof, "casse", "state.db"), "wb") as fh:
            fh.write(b"pas une base sqlite" * 10)
        make_db(os.path.join(b, "state.db"), SESSIONS_SQL)
        make_db(os.path.join(b, "kanban.db"), KANBAN_SQL, [
            ("INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?)",
             ("t_live", f"QA pixels {'x' * 200} API_KEY=zzz", "corps privé", "researcher", "running",
              "publication-director", int(NOW - 400), int(NOW - 300), int(NOW + 600), int(NOW - 30))),
            ("INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?)",
             ("t_review", "Relire la copie", None, "aait-social", "review", "publication-director",
              int(NOW - 7200), int(NOW - 7000), None, int(NOW - 3600))),
            ("INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?)",
             ("t_done", "Ancienne", None, "researcher", "done", "publication-director", int(NOW - 9000), None, None, None)),
            ("INSERT INTO task_events (task_id, kind, payload, created_at) VALUES (?,?,?,?)",
             ("t_live", "created", json.dumps({"assignee": "researcher"}), int(NOW - 400))),
            ("INSERT INTO task_events (task_id, kind, payload, created_at) VALUES (?,?,?,?)",
             ("t_live", "claimed", json.dumps({"lock": "x"}), int(NOW - 300))),
            ("INSERT INTO task_events (task_id, kind, payload, created_at) VALUES (?,?,?,?)",
             ("t_live", "heartbeat", None, int(NOW - 30))),
            ("INSERT INTO task_events (task_id, kind, payload, created_at) VALUES (?,?,?,?)",
             ("t_live", "commented", json.dumps({"author": "publication-director", "len": 42}), int(NOW - 60))),
            ("INSERT INTO task_events (task_id, kind, payload, created_at) VALUES (?,?,?,?)",
             ("t_review", "review_requested", json.dumps({"summary": "RÉSUMÉ-PRIVÉ"}), int(NOW - 120))),
            ("INSERT INTO task_events (task_id, kind, payload, created_at) VALUES (?,?,?,?)",
             ("t_done", "completed", json.dumps({"summary": "vieux"}), int(NOW - 5000))),
        ])
        a = os.path.join(self.cells_dir, "admin", "data", "profiles", "pilote")
        make_db(os.path.join(a, "state.db"), SESSIONS_SQL, [session("g1", "telegram", NOW - 900, NOW - 400)])
        self.cfg["cells"]["admin"] = {"uid": 10001, "gid": 10001, "container": "hermes-admin"}

    def test_relecture_reelle_et_echange(self):
        """Cas observé en production : tâche créée pour QA, rendue en relecture au demandeur (assigné courant = demandeur)."""
        b = os.path.join(self.cells_dir, "business", "data")
        conn = sqlite3.connect(os.path.join(b, "kanban.db"))
        conn.execute("INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?)",
                     ("t_qa", "Readback seul story", None, "publication-director", "review", "publication-director",
                      int(NOW - 250), int(NOW - 200), None, int(NOW - 60)))
        for kind, payload, ago in (("created", {"assignee": "publisher-qa"}, 250), ("spawned", {"pid": 1}, 200),
                                   ("commented", {"author": "publisher-qa", "len": 10}, 60),
                                   ("review_requested", {"summary": "PRIVÉ"}, 50)):
            conn.execute("INSERT INTO task_events (task_id, kind, payload, created_at) VALUES (?,?,?,?)",
                         ("t_qa", kind, json.dumps(payload), int(NOW - ago)))
        conn.commit()
        conn.close()
        data = self.ok("activity_now")
        links = {l["id"]: l for l in data["links"]}
        k = links["kanban:business:t_qa"]
        self.assertEqual((k["from"], k["to"], k["live"]), ("business/publisher-qa", "business/publication-director", True))
        talk = [l for l in data["links"] if l["id"].startswith("talk:business:t_qa:")]
        self.assertTrue(talk)
        self.assertTrue(all((l["from"], l["to"], l["kind"], l["live"]) ==
                            ("business/publisher-qa", "business/publication-director", "peer", True) for l in talk))
        cm = [f for f in data["feed"] if f["kind"] == "commented" and "Readback" in f["text"]][0]
        self.assertEqual((cm["actor"], cm["target"]), ("publisher-qa", "publication-director"))
        rr = [f for f in data["feed"] if f["kind"] == "review_requested" and "Readback" in f["text"]][0]
        self.assertEqual((rr["actor"], rr["target"]), ("publisher-qa", "publication-director"))
        self.assertEqual(data["agents"]["business/publication-director"]["currentTask"]["id"], "t_qa")
        self.assertNotIn("PRIVÉ", json.dumps(data, ensure_ascii=False))
        # Tâche ensuite terminée (hors des tâches en cours) : le fil garde le bon auteur de la demande de relecture.
        conn = sqlite3.connect(os.path.join(b, "kanban.db"))
        conn.execute("UPDATE tasks SET status = 'done' WHERE id = 't_qa'")
        conn.commit()
        conn.close()
        self.d.cache.invalidate("activity")
        data = self.ok("activity_now")
        rr = [f for f in data["feed"] if f["kind"] == "review_requested" and "Readback" in f["text"]][0]
        self.assertEqual((rr["actor"], rr["target"]), ("publisher-qa", "publication-director"))

    def test_vue_temps_reel(self):
        data = self.ok("activity_now")
        self.assertEqual(set(data), {"asOf", "agents", "links", "feed"})
        ag = data["agents"]
        self.assertEqual(set(ag["business/researcher"]),
                         {"state", "since", "activeSessions", "lastActivityAt", "currentTask"})
        r = ag["business/researcher"]
        self.assertEqual((r["state"], r["activeSessions"]), ("working", 3))
        self.assertEqual(r["since"], int((NOW - 600) * 1000))
        self.assertEqual(r["lastActivityAt"], int((NOW - 5) * 1000))
        self.assertEqual(r["currentTask"]["id"], "t_live")
        self.assertLessEqual(len(r["currentTask"]["title"]), 121)
        self.assertNotIn("zzz", json.dumps(data))
        self.assertEqual(ag["business/publication-director"]["state"], "idle")
        self.assertEqual(ag["business/sleepy"]["state"], "sleeping")
        self.assertEqual(ag["business/casse"]["state"], "unknown")
        self.assertEqual(ag["business/default"], {"state": "idle", "since": None, "activeSessions": 0,
                                                  "lastActivityAt": None, "currentTask": None})
        self.assertEqual(ag["admin/pilote"]["state"], "idle")
        links = {l["id"]: l for l in data["links"]}
        live = links["kanban:business:t_live"]
        self.assertEqual((live["from"], live["to"], live["kind"], live["status"], live["live"]),
                         ("business/publication-director", "business/researcher", "kanban", "running", True))
        self.assertFalse(links["kanban:business:t_review"]["live"])
        self.assertNotIn("kanban:business:t_done", links)
        self.assertEqual((links["delegate:r-sub"]["from"], links["delegate:r-sub"]["to"]),
                         ("business/researcher", "business/researcher"))
        self.assertEqual((links["delegate:c-sub"]["from"], links["delegate:c-sub"]["to"]),
                         ("business/researcher", "business/creative-studio"))
        self.assertEqual((links["peer:s-api"]["from"], links["peer:s-api"]["to"]), ("admin/pilote", "business/seo-geo"))
        self.assertTrue(all(set(l) == {"id", "from", "to", "kind", "title", "status", "since", "live"}
                            for l in data["links"]))
        kinds = [f["kind"] for f in data["feed"]]
        self.assertNotIn("heartbeat", kinds)
        self.assertIn("cron", kinds)
        com = [f for f in data["feed"] if f["kind"] == "commented"][0]
        self.assertEqual((com["actor"], com["target"], com["cell"]), ("publication-director", "researcher", "business"))
        rr = [f for f in data["feed"] if f["kind"] == "review_requested"][0]
        self.assertEqual((rr["actor"], rr["target"]), ("aait-social", "publication-director"))
        self.assertTrue(all(set(f) == {"ts", "cell", "actor", "target", "kind", "text"} for f in data["feed"]))
        self.assertEqual([f["ts"] for f in data["feed"]], sorted((f["ts"] for f in data["feed"]), reverse=True))
        dump = json.dumps(data, ensure_ascii=False)
        for private in ("SECRET-MSG", "corps privé", "RÉSUMÉ-PRIVÉ", "titre privé", "vieux"):
            self.assertNotIn(private, dump)

    def test_lecture_seule_cache_et_cout(self):
        db = os.path.join(self.cells_dir, "business", "data", "profiles", "researcher", "state.db")
        before = (os.path.getsize(db), os.path.getmtime(db))
        opened = []
        real = h._ro_connect

        def spy(path):
            opened.append(path)
            return real(path)
        with mock.patch.object(h, "_ro_connect", side_effect=spy):
            self.ok("activity_now")
            n = len(opened)
            self.ok("activity_now")  # cache 2 s
        self.assertEqual(len(opened), n)
        self.assertEqual(len(opened), len(set(opened)))  # chaque base au plus une fois par cycle
        self.assertEqual((os.path.getsize(db), os.path.getmtime(db)), before)
        conn = real(db)
        with self.assertRaises(sqlite3.OperationalError):
            conn.execute("INSERT INTO sessions (id, source, started_at) VALUES ('x', 'cli', 0)")
        conn.close()

    def test_vingt_bases_en_moins_de_300_ms(self):
        prof = os.path.join(self.cells_dir, "perso", "data", "profiles")
        for i in range(20):
            rows = [session(f"s{j}", "cron", NOW - 5000 - j, NOW - 4000 - j, ended=NOW - 4000) for j in range(300)]
            make_db(os.path.join(prof, f"p{i:02d}", "state.db"), SESSIONS_SQL, rows)
        t0 = time.perf_counter()
        data = self.d._activity()
        self.assertLess(time.perf_counter() - t0, 0.3)
        self.assertGreaterEqual(len(data["agents"]), 20)


class TestFsWriteLimite(V3Base):
    def test_too_large_use_upload(self):
        self.cfg["fs"]["max_write_bytes"] = 10
        r = self.err("fs_write_text", {"zone": "business", "path": "a.txt", "content": "x" * 11}, "too_large_use_upload")
        self.assertIn("fs_upload", r["message"])
        big = json.dumps({"op": "fs_write_text", "args": {"zone": "business", "path": "a.txt", "content": "y" * 70000}})
        self.assertEqual(json.loads(self.d.handle_raw(big.encode()))["error"], "too_large_use_upload")
        with self.assertRaises(h.RequestTooLarge) as ctx:
            import io
            h.read_request_line(io.BytesIO(big.encode() + b"\n"), 65536, 12 << 20)
        self.assertTrue(h._WRITE_TEXT_OP_RE.search(ctx.exception.head))

    @unittest.skipUnless(hasattr(socket, "AF_UNIX"), "AF_UNIX indisponible")
    def test_par_le_socket(self):
        path = os.path.join(self.root, "h.sock")
        server = h.make_server(self.d, path)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
                s.connect(path)
                s.sendall(json.dumps({"op": "fs_write_text", "args": {"zone": "business", "path": "a",
                                                                      "content": "z" * 70000}}).encode() + b"\n")
                f = s.makefile("rb")
                self.assertEqual(json.loads(f.readline())["error"], "too_large_use_upload")
                f.close()
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
