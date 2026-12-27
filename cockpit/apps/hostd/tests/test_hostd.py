"""Tests de cockpit-hostd (unittest, exécutables sous Windows comme sous Linux).

Les commandes système sont simulées (subprocess.run remplacé) ; l'organisation utilise des dossiers
temporaires. Le serveur socket n'est testé que si AF_UNIX existe.
"""

import hashlib
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timezone
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
REPO = os.path.dirname(os.path.dirname(APP))
sys.path.insert(0, APP)

import cockpit_hostd as h  # noqa: E402

REAL_ORG = os.path.join(REPO, "infra", "org", "organisation.example.yaml")
FIXED_NOW = datetime(2026, 10, 20, 12, 0, 0, tzinfo=timezone.utc)
TOKEN = "123456789:AAH_fake-token-ABCDEFGHIJKLMNOPQRSTUVWXYZ012"

try:
    import yaml  # noqa: F401
    HAVE_YAML = True
except ImportError:
    HAVE_YAML = False


def cp(argv, out="", err="", rc=0):
    return subprocess.CompletedProcess(argv, rc, out, err)


class FakeRun:
    """Remplace subprocess.run : enregistre chaque appel et renvoie une réponse programmée."""

    def __init__(self, responder=None):
        self.calls = []
        self.responder = responder or (lambda argv: cp(argv))

    def __call__(self, argv, **kw):
        self.calls.append((argv, kw))
        assert isinstance(argv, list), "argv doit être une liste"
        assert not kw.get("shell"), "shell=True interdit"
        assert kw.get("timeout"), "timeout obligatoire"
        return self.responder(argv)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        self.org_dir = os.path.join(self.root, "org")
        os.makedirs(self.org_dir)
        self.state = os.path.join(self.root, "state")
        os.makedirs(self.state)
        self.proc = os.path.join(self.root, "proc")
        os.makedirs(self.proc)
        self.log = os.path.join(self.root, "hostd.log")
        with open(os.path.join(APP, "config.example.json"), encoding="utf-8") as fh:
            over = json.load(fh)
        over.pop("_commentaire")
        over["log_path"] = self.log
        p = over["paths"]
        p.update({
            "proc": self.proc, "disk": self.root,
            "org_file": os.path.join(self.org_dir, "organisation.yaml"),
            "telegram_env": os.path.join(self.root, "telegram.env"),
            "state_dir": self.state,
            "backups_dir": os.path.join(self.root, "backups"),
        })
        self.cfg = h.validate_config(h._deep_merge(h.DEFAULT_CONFIG, over))
        self.posted = []
        self.http_status = 200
        self.d = h.Hostd(self.cfg, now=lambda: FIXED_NOW, sleep=lambda s: None, http_post=self.fake_post)

    def tearDown(self):
        self.tmp.cleanup()

    def fake_post(self, url, data, timeout):
        self.posted.append((url, data))
        if self.http_status != 200:
            return self.http_status, json.dumps({"ok": False, "description": f"Unauthorized {TOKEN}"}).encode()
        return 200, b'{"ok": true, "result": {}}'

    def call(self, op, args=None, **extra):
        req = {"op": op, "args": args or {}, "actor": "operateur", "request_id": "req-1", **extra}
        return json.loads(self.d.handle_raw(json.dumps(req).encode()))

    def ok(self, op, args=None):
        r = self.call(op, args)
        self.assertTrue(r["ok"], r)
        return r["data"]

    def err(self, op, args=None, code=None):
        r = self.call(op, args)
        self.assertFalse(r["ok"], r)
        if code:
            self.assertEqual(r["error"], code, r)
        return r

    def write(self, path, text):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)

    def journal(self):
        with open(self.log, encoding="utf-8") as fh:
            return [json.loads(x) for x in fh]


# ------------------------------------------------------------------------------------------
class TestMiniYaml(unittest.TestCase):
    def test_vrai_fichier_organisation(self):
        with open(REAL_ORG, encoding="utf-8") as fh:
            text = fh.read()
        doc = h.mini_yaml_load(text)
        self.assertEqual(doc["version"], 1)
        self.assertEqual(doc["cells"]["business"]["color"], "#E98569")
        self.assertEqual(doc["agents"][0]["name"], "Maître")
        self.assertIsNone(doc["agents"][0]["reports_to"])
        self.assertIn("l'agent", [a for a in doc["agents"] if a["id"] == "veille"][0]["note"])
        self.assertEqual(doc["teams"][0]["members"][-1], "relecteur")
        self.assertEqual(h.validate_org(doc), [])
        if HAVE_YAML:
            import yaml
            self.assertEqual(doc, yaml.safe_load(text))

    def test_equivalence_pyyaml(self):
        samples = [
            "a: 1\nb: -2\nc: 1.5\nd: true\ne: no\nf: ~\ng:\nh: 'it''s'\ni: \"x\\ty\"\n",
            "l:\n- 1\n- two\n-\n  - nested\nm:\n  - {a: [1, 2], b: {c: d}}\n  - k: v\n    k2: v2\n",
            "# commentaire\nurl: http://x.y/z # fin\nhash: \"#abc\"\nname: l'agent\nempty: {}\nlist: []\n",
            "multi: {a: 1,\n  b: 2}\n",
        ]
        for s in samples:
            got = h.mini_yaml_load(s)
            if HAVE_YAML:
                import yaml
                self.assertEqual(got, yaml.safe_load(s), s)
        self.assertEqual(h.mini_yaml_load(samples[3]), {"multi": {"a": 1, "b": 2}})

    def test_constructions_refusees(self):
        bad = [
            "a: &x 1\n",                 # ancre
            "a: *x\n",                   # alias
            "a: |\n  bloc\n",            # scalaire bloc
            "a: 1\na: 2\n",              # clé en double
            "a:\n\tb: 1\n",              # tabulation
            "a: 010\n",                  # octal ambigu
            "a: {b: 1\n",                # collection non fermée
            "a: \"non fermé\n",
            "a: b: c\n",
            "a: 1\n  b: 2\n",            # indentation inattendue
            "- a\nb: 1\n",
            "{a: 1, a: 2}\n",
        ]
        for s in bad:
            with self.assertRaises(h.MiniYamlError, msg=s):
                h.mini_yaml_load(s)


class TestValidateOrg(unittest.TestCase):
    def setUp(self):
        with open(REAL_ORG, encoding="utf-8") as fh:
            self.doc = h.mini_yaml_load(fh.read())

    def test_reel_valide(self):
        self.assertEqual(h.validate_org(self.doc), [])

    def errs(self, mutate):
        doc = json.loads(json.dumps(self.doc))
        mutate(doc)
        return " | ".join(h.validate_org(doc))

    def test_erreurs(self):
        self.assertIn("version", self.errs(lambda d: d.update(version=2)))
        self.assertIn("id en double", self.errs(lambda d: d["agents"].append(dict(d["agents"][1]))))
        self.assertIn("profil", self.errs(lambda d: d["agents"][0].pop("profile")))
        self.assertIn("cellule", self.errs(lambda d: d["agents"][0].pop("cell")))
        self.assertIn("champ name", self.errs(lambda d: d["agents"][0].pop("name")))
        self.assertIn("role inconnu", self.errs(lambda d: d["agents"][0].update(role="chef")))
        self.assertIn("membre 'inconnu'", self.errs(lambda d: d["teams"][0]["members"].append("inconnu")))
        self.assertIn("chef", self.errs(lambda d: d["teams"][0].update(lead="personne")))
        self.assertIn("reports_to", self.errs(lambda d: d["agents"][1].update(reports_to="personne")))
        self.assertIn("cellule inconnue", self.errs(lambda d: d["agents"][0].update(cell="nulle-part")))
        self.assertIn("mapping", " ".join(h.validate_org([1, 2])))


class TestMasquage(unittest.TestCase):
    def test_motifs(self):
        cases = {
            f"curl https://api.telegram.org/bot{TOKEN}/sendMessage": TOKEN,
            "API_KEY=abc123secret run.sh": "abc123secret",
            "export OPENAI_TOKEN='s3cr3t value'": "s3cr3t",
            "PASSWORD=hunter2": "hunter2",
            "Authorization: Bearer eyJabc.def": "eyJabc",
            "postgres://user:motdepasse@db/x": "motdepasse",
            '{"api_key": "zzz-secret"}': "zzz-secret",
            "tool --token abcdef": "abcdef",
            "key sk-ant-abcdefghijklmnopqrstu": "abcdefghijklmnop",
        }
        for text, secret in cases.items():
            self.assertNotIn(secret, h.mask_secrets(text), text)
        self.assertEqual(h.mask_secrets("rien à masquer ici"), "rien à masquer ici")


class TestConfig(unittest.TestCase):
    def test_exemple_et_env(self):
        with mock.patch.dict(os.environ, {"COCKPIT_HOSTD_CONFIG": os.path.join(APP, "config.example.json")}):
            cfg = h.load_config()
        self.assertIn("hermes-business", cfg["containers"]["actionable"])
        self.assertEqual(cfg["socket_gid"], 10050)

    def test_config_invalide(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "c.json")
            with open(p, "w") as fh:
                json.dump({"containers": {"actionable": {"x": ["rm"]}}}, fh)
            with self.assertRaises(h.ConfigError):
                h.load_config(p)
            with open(p, "w") as fh:
                fh.write("{pas du json")
            with self.assertRaises(h.ConfigError):
                h.load_config(p)

    def test_defauts_fermes(self):
        cfg = h.load_config(os.path.join(tempfile.gettempdir(), "inexistant-cockpit.json"))
        self.assertEqual(cfg["containers"]["actionable"], {})
        self.assertEqual(cfg["logs"]["units"], [])


# ------------------------------------------------------------------------------------------
class TestProtocole(Base):
    def test_op_inconnue(self):
        r = self.call("rm_rf")
        self.assertEqual(r, {"ok": False, "error": "unknown_op", "message": "opération inconnue : rm_rf",
                             "request_id": "req-1"})

    def test_requetes_invalides(self):
        def raw(b):
            return json.loads(self.d.handle_raw(b))
        self.assertEqual(raw(b"pas du json")["error"], "bad_request")
        self.assertEqual(raw(b"[1]")["error"], "bad_request")
        self.assertEqual(raw(b'{"op":"health","x":1}')["error"], "bad_request")
        self.assertEqual(raw(b'{"op":"health","actor":"a b"}')["error"], "bad_request")
        self.assertEqual(raw(b'{"op":"health","request_id":"../x"}')["error"], "bad_request")
        self.assertEqual(raw(b'{"op":"health","args":[]}')["error"], "invalid_args")
        self.assertEqual(raw(b"x" * 70000)["error"], "request_too_large")
        self.assertEqual(self.call("health", {"inutile": 1})["error"], "invalid_args")

    def test_journal(self):
        self.write(os.path.join(self.root, "telegram.env"), f"TELEGRAM_BOT_TOKEN={TOKEN}\nTELEGRAM_CHAT_ID=42\n")
        self.call("rm_rf", {"a": f"TOKEN={TOKEN}"})
        self.ok("notify", {"text": "bonjour"})
        entries = self.journal()
        self.assertEqual(len(entries), 2)
        e = entries[0]
        for k in ("ts", "request_id", "actor", "op", "args", "ok", "duration_ms", "error"):
            self.assertIn(k, e)
        self.assertEqual(e["error"], "unknown_op")
        self.assertTrue(e["ts"].endswith("Z"))
        self.assertEqual(entries[1]["args"], {"text_len": 7})
        with open(self.log, encoding="utf-8") as fh:
            self.assertNotIn(TOKEN, fh.read())


class TestHealth(Base):
    def stat(self, user, idle, steal):
        self.write(os.path.join(self.proc, "stat"), f"cpu  {user} 0 0 {idle} 0 0 0 {steal} 0 0\ncpu0 1 2 3\n")

    def test_health(self):
        self.write(os.path.join(self.proc, "meminfo"),
                   "MemTotal:        8192000 kB\nMemAvailable:    4096000 kB\nSwapTotal: 2048000 kB\nSwapFree: 1024000 kB\n")
        self.write(os.path.join(self.proc, "loadavg"), "0.50 0.40 0.30 1/234 5678\n")
        self.write(os.path.join(self.proc, "uptime"), "12345.67 54321.00\n")
        self.stat(1000, 9000, 0)
        # le « sommeil » entre deux lectures fait avancer les compteurs : 50 % CPU, 10 % de vol
        self.d.sleep = lambda s: self.stat(1000 + 400, 9000 + 500, 100)
        data = self.ok("health")
        self.assertEqual(data["cpuPct"], 50.0)
        self.assertEqual(data["stealPct"], 10.0)
        self.assertEqual(data["memTotalMb"], 8000)
        self.assertEqual(data["memAvailableMb"], 4000)
        self.assertEqual(data["swapUsedMb"], 1000)
        self.assertEqual((data["load1"], data["load5"], data["load15"]), (0.5, 0.4, 0.3))
        self.assertEqual(data["uptimeS"], 12345)
        self.assertTrue(0 <= data["diskPct"] <= 100)
        self.assertEqual(data["asOf"], int(FIXED_NOW.timestamp() * 1000))
        # cache 5 s : une seconde lecture ne relit pas /proc
        self.stat(0, 0, 0)
        self.assertEqual(self.ok("health"), data)


class TestContainers(Base):
    PS = "\n".join(json.dumps(x) for x in [
        {"Names": "hermes-business", "State": "running", "Status": "Up 3 hours (healthy)", "Image": "hermes:1"},
        {"Names": "traefik", "State": "running", "Status": "Up 2 days", "Image": "traefik:3"},
        {"Names": "cell-egress-proxy", "State": "running", "Status": "Up 2 days (unhealthy)", "Image": "squid"},
        {"Names": "hermes-mail", "State": "exited", "Status": "Exited (0) 1 hour ago", "Image": "hermes:1"},
    ])
    STATS = "\n".join(json.dumps(x) for x in [
        {"Name": "hermes-business", "CPUPerc": "12.50%", "MemUsage": "512MiB / 2GiB"},
        {"Name": "traefik", "CPUPerc": "0.10%", "MemUsage": "30.5MiB / 7.6GiB"},
    ])

    def responder(self, argv):
        if argv[:2] == ["docker", "ps"]:
            return cp(argv, self.PS)
        if argv[:2] == ["docker", "stats"]:
            return cp(argv, self.STATS)
        return cp(argv)

    def test_liste(self):
        fake = FakeRun(self.responder)
        with mock.patch.object(h.subprocess, "run", fake):
            data = self.ok("containers")
            self.ok("containers")  # depuis le cache
        self.assertEqual(len(fake.calls), 2)
        by = {c["name"]: c for c in data}
        b = by["hermes-business"]
        self.assertEqual((b["status"], b["health"], b["cpuPct"], b["memMb"], b["memLimitMb"]),
                         ("running", "healthy", 12.5, 512.0, 2048.0))
        self.assertEqual(b["actions"], ["start", "stop", "restart"])
        self.assertEqual(by["traefik"]["actions"], [])
        self.assertEqual(by["cell-egress-proxy"]["health"], "unhealthy")
        self.assertEqual(by["cell-egress-proxy"]["actions"], [])
        self.assertIsNone(by["hermes-mail"]["cpuPct"])

    def test_action(self):
        fake = FakeRun()
        with mock.patch.object(h.subprocess, "run", fake):
            data = self.ok("container_action", {"name": "hermes-perso", "action": "restart"})
        self.assertEqual(fake.calls[0][0], ["docker", "restart", "hermes-perso"])
        self.assertIn("redémarré", data["message"])

    def test_actions_refusees(self):
        self.cfg["containers"]["actionable"]["traefik"] = ["restart"]  # même configuré, traefik reste protégé
        fake = FakeRun()
        with mock.patch.object(h.subprocess, "run", fake):
            self.err("container_action", {"name": "traefik", "action": "restart"}, "not_allowed")
            self.err("container_action", {"name": "inconnu", "action": "stop"}, "not_allowed")
            self.err("container_action", {"name": "hermes-admin", "action": "rm"}, "invalid_args")
            self.err("container_action", {"name": "--privileged", "action": "stop"}, "invalid_args")
            self.err("container_action", {"name": "hermes-admin"}, "invalid_args")
        self.assertEqual(fake.calls, [])

    def test_echec_commande(self):
        fake = FakeRun(lambda argv: cp(argv, err=f"Error: TOKEN={TOKEN}", rc=1))
        with mock.patch.object(h.subprocess, "run", fake):
            r = self.err("container_action", {"name": "hermes-admin", "action": "stop"}, "command_failed")
        self.assertNotIn(TOKEN, json.dumps(r))


class TestServicesLogs(Base):
    def test_services(self):
        def resp(argv):
            unit = argv[-1]
            if unit == "ssh":
                return cp(argv, "LoadState=loaded\nActiveState=failed\nSubState=failed\nActiveEnterTimestamp=\n")
            if unit == "cockpit-hostd":
                return cp(argv, "LoadState=not-found\nActiveState=inactive\nSubState=dead\nActiveEnterTimestamp=n/a\n")
            return cp(argv, "LoadState=loaded\nActiveState=active\nSubState=running\n"
                            "ActiveEnterTimestamp=Tue 2026-10-20 10:00:00 UTC\n")
        fake = FakeRun(resp)
        with mock.patch.object(h.subprocess, "run", fake):
            data = self.ok("services")
        by = {s["name"]: s for s in data}
        self.assertEqual(len(data), 3)
        self.assertEqual(by["docker"], {"name": "docker", "active": True, "state": "active",
                                        "subState": "running", "since": "2026-10-20T10:00:00Z"})
        self.assertFalse(by["ssh"]["active"])
        self.assertEqual(by["cockpit-hostd"]["state"], "not-found")
        self.assertIn("--", fake.calls[0][0])

    def test_logs(self):
        out = f"2026-10-20T10:00:00+0200 host dockerd[1]: ok\n2026-10-20T10:00:01+0200 host x: TOKEN={TOKEN}\n"
        fake = FakeRun(lambda argv: cp(argv, out))
        with mock.patch.object(h.subprocess, "run", fake):
            data = self.ok("logs", {"unit": "docker", "lines": 50})
            self.err("logs", {"unit": "sshd-evil"}, "not_allowed")
            self.err("logs", {"unit": "docker", "lines": 301}, "invalid_args")
            self.err("logs", {"unit": "docker", "lines": "5"}, "invalid_args")
        self.assertEqual(fake.calls[0][0], ["journalctl", "-u", "docker", "-n", "50", "--no-pager", "-o", "short-iso"])
        self.assertEqual(len(data["lines"]), 2)
        self.assertNotIn(TOKEN, json.dumps(data))
        self.assertEqual(len(fake.calls), 1)


# ------------------------------------------------------------------------------------------
class TestOrg(Base):
    def setUp(self):
        super().setUp()
        with open(REAL_ORG, "rb") as fh:
            self.raw = fh.read()
        self.path = self.cfg["paths"]["org_file"]
        with open(self.path, "wb") as fh:
            fh.write(self.raw)
        self.sha = hashlib.sha256(self.raw).hexdigest()

    def test_lecture(self):
        data = self.ok("org_read")
        self.assertEqual(set(data), {"org", "sha256", "path"})
        self.assertEqual(data["sha256"], self.sha)
        self.assertEqual(data["org"]["version"], 1)

    def test_lecture_mini_parseur(self):
        self.d.force_mini_yaml = True
        self.assertEqual(self.ok("org_read")["org"]["teams"][0]["lead"], "redaction")

    def test_date_sans_guillemets(self):
        """Une date écrite à la main sans guillemets ne doit pas rendre l'organisation illisible."""
        raw = self.raw.decode("utf-8").replace('updated: "2026-01-01"', "updated: 2026-12-27")
        self.assertIn("updated: 2026-12-27", raw)
        self.write(self.path, raw)
        for mini in (False, True):
            self.d.force_mini_yaml = mini
            data = self.ok("org_read")
            self.assertEqual(data["org"]["updated"], "2026-12-27")
        self.ok("org_write", {"content": raw + "# fin\n", "expected_sha256": data["sha256"]})

    @unittest.skipUnless(HAVE_YAML, "PyYAML absent")
    def test_valeur_sans_forme_json(self):
        """Une valeur que JSON ne sait pas porter donne une erreur claire, jamais une connexion coupée."""
        raw = self.raw.decode("utf-8").replace('updated: "2026-01-01"', "updated: !!binary aGVsbG8=")
        self.write(self.path, raw)
        r = self.err("org_read", None, "invalid_org")
        self.assertIn("guillemets", r["message"])
        sha = hashlib.sha256(raw.encode()).hexdigest()
        self.err("org_write", {"content": raw, "expected_sha256": sha}, "invalid_org")

    def test_reponse_impossible_a_encoder(self):
        self.d.ops["health"] = lambda args: {"x": datetime.now()}
        with mock.patch.object(h.sys, "stderr"):
            self.err("health", None, "internal_error")
        self.assertEqual(self.journal()[-1]["error"], "internal_error")

    def test_ecriture(self):
        content = self.raw.decode("utf-8").replace('updated: "2026-01-01"', 'updated: "2026-01-02"')
        data = self.ok("org_write", {"content": content, "expected_sha256": self.sha})
        with open(self.path, encoding="utf-8", newline="") as fh:
            self.assertEqual(fh.read(), content)
        self.assertEqual(data["sha256"], hashlib.sha256(content.encode()).hexdigest())
        self.assertEqual(data["previous"], "organisation.yaml.prev-20261020T120000Z")
        with open(os.path.join(self.org_dir, data["previous"]), "rb") as fh:
            self.assertEqual(fh.read(), self.raw)
        # conflit : l'ancienne empreinte ne correspond plus
        r = self.err("org_write", {"content": content, "expected_sha256": self.sha}, "conflict")
        self.assertEqual(r["current_sha256"], data["sha256"])

    def test_ecriture_invalide(self):
        bad = self.raw.decode("utf-8").replace("version: 1", "version: 2")
        r = self.err("org_write", {"content": bad, "expected_sha256": self.sha}, "invalid_org")
        self.assertIn("version", r["message"])
        self.err("org_write", {"content": "a: [", "expected_sha256": self.sha}, "invalid_org")
        self.err("org_write", {"content": "x", "expected_sha256": "ABC"}, "invalid_args")
        with open(self.path, "rb") as fh:
            self.assertEqual(fh.read(), self.raw)

    def test_rotation_des_versions(self):
        for i in range(12):
            with open(os.path.join(self.org_dir, f"organisation.yaml.prev-202610{i:02d}T000000Z"), "w") as fh:
                fh.write("ancien")
        fake = FakeRun(lambda argv: cp(argv, rc=1))  # trash échoue → on garde tout, rien n'est effacé
        with mock.patch.object(h.subprocess, "run", fake):
            data = self.ok("org_write", {"content": self.raw.decode(), "expected_sha256": self.sha})
        self.assertEqual(data["pruned"], 0)
        self.assertEqual(fake.calls[0][0][0], "trash")
        self.assertTrue(fake.calls[0][0][1].endswith("organisation.yaml.prev-20261000T000000Z"))
        self.assertEqual(len([n for n in os.listdir(self.org_dir) if ".prev-" in n]), 13)

        def trash_ok(argv):  # simule trash : déplace le fichier hors du dossier
            os.replace(argv[1], os.path.join(self.root, os.path.basename(argv[1])))
            return cp(argv)
        sha = hashlib.sha256(self.raw).hexdigest()
        with mock.patch.object(h.subprocess, "run", FakeRun(trash_ok)):
            data = self.ok("org_write", {"content": self.raw.decode(), "expected_sha256": sha})
        self.assertEqual(data["pruned"], 4)
        self.assertEqual(len([n for n in os.listdir(self.org_dir) if ".prev-" in n]), 10)


class TestNotify(Base):
    def test_envoi(self):
        self.write(self.cfg["paths"]["telegram_env"], f'export TELEGRAM_BOT_TOKEN="{TOKEN}"\nTELEGRAM_CHAT_ID=42\n')
        data = self.ok("notify", {"text": "Test cockpit"})
        self.assertEqual(data["message"], "message envoyé sur Telegram")
        url, body = self.posted[0]
        self.assertTrue(url.startswith("https://api.telegram.org/bot"))
        self.assertIn("text=%5BCockpit%5D+Test+cockpit", body.decode())
        self.assertIn("chat_id=42", body.decode())

    def test_repli_cles_historiques(self):
        self.write(self.cfg["paths"]["telegram_env"], f"TELEGRAM_ALERT_BOT_TOKEN={TOKEN}\nTELEGRAM_ALERT_CHAT_ID=-100\n")
        self.ok("notify", {"text": "x"})
        self.assertIn("chat_id=-100", self.posted[0][1].decode())

    def test_sans_identifiants(self):
        self.err("notify", {"text": "x"}, "unavailable")
        self.err("notify", {"text": ""}, "invalid_args")
        self.err("notify", {"text": "x" * 1001}, "invalid_args")

    def test_jeton_jamais_expose(self):
        self.write(self.cfg["paths"]["telegram_env"], f"TELEGRAM_BOT_TOKEN={TOKEN}\nTELEGRAM_CHAT_ID=42\n")
        self.http_status = 401
        r = self.err("notify", {"text": "x"}, "telegram_error")
        self.assertNotIn(TOKEN, json.dumps(r))

        def boom(url, data, timeout):
            raise OSError(f"échec vers {url}")
        self.d.http_post = boom
        r = self.err("notify", {"text": "x"}, "telegram_error")
        self.assertNotIn(TOKEN, json.dumps(r))
        with open(self.log, encoding="utf-8") as fh:
            self.assertNotIn(TOKEN, fh.read())

    def test_limite_horaire(self):
        self.write(self.cfg["paths"]["telegram_env"], f"TELEGRAM_BOT_TOKEN={TOKEN}\nTELEGRAM_CHAT_ID=42\n")
        for _ in range(20):
            self.ok("notify", {"text": "x"})
        self.err("notify", {"text": "x"}, "rate_limited")
        # la limite survit à un redémarrage (fichier d'état)
        d2 = h.Hostd(self.cfg, now=lambda: FIXED_NOW, http_post=self.fake_post)
        r = json.loads(d2.handle_raw(json.dumps({"op": "notify", "args": {"text": "x"}}).encode()))
        self.assertEqual(r["error"], "rate_limited")


@unittest.skipUnless(hasattr(socket, "AF_UNIX"), "AF_UNIX indisponible (Windows) : handlers testés directement")
class TestSocket(Base):
    def test_aller_retour(self):
        path = os.path.join(self.root, "hostd.sock")
        server = h.make_server(self.d, path)
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            sys.path.insert(0, APP)
            import client
            r = client.call(path, "inconnue", {})
            self.assertEqual(r["error"], "unknown_op")
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
                s.connect(path)
                s.sendall(b"x" * 70000)
                s.shutdown(socket.SHUT_WR)
                self.assertEqual(json.loads(s.recv(65536))["error"], "request_too_large")
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
