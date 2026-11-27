"""Tests v5 de cockpit-hostd (édition apprenant) : cellules dynamiques, fonctions activables (`features`),
opération `capabilities`, opérations des autres éditions, configurations d'exemple."""

import contextlib
import io
import json
import os
import unittest
from unittest import mock

from test_hostd import APP, FIXED_NOW, TOKEN, Base, FakeRun, cp, h  # noqa: F401
from test_hostd_v4 import SESSIONS_SQL, make_db, session

BOT = "9876543210:" + "B" * 35
NOW = FIXED_NOW.timestamp()


def merged(over: dict) -> dict:
    return h._deep_merge(h.DEFAULT_CONFIG, over)


class ApprenantBase(Base):
    def make(self, **over):
        """Nouveau démon sur une copie validée de la configuration : `paths` est fusionné, le reste remplacé."""
        cfg = h._deep_merge(self.cfg, {})
        for k, v in over.items():
            if k == "paths":
                cfg[k].update(v)
            else:
                cfg[k] = v
        self.cfg = h.validate_config(cfg)
        self.d = h.Hostd(self.cfg, now=lambda: FIXED_NOW, sleep=lambda s: None, http_post=self.fake_post)
        return self.d


# ------------------------------------------------------------------------------------------
class TestCellulesDynamiques(ApprenantBase):
    def setUp(self):
        super().setUp()
        self.cells_dir = os.path.join(self.root, "cells")
        self.custom = os.path.join(self.root, "ailleurs", "x1-donnees")
        self.data = {
            "atelier": os.path.join(self.cells_dir, "atelier", "data"),
            "r-d": os.path.join(self.cells_dir, "r-d", "data"),
            "x1": self.custom,
        }
        for d in self.data.values():
            os.makedirs(os.path.join(d, "profiles", "pilote"))
            make_db(os.path.join(d, "profiles", "pilote", "state.db"), SESSIONS_SQL,
                    [session("s1", "cli", NOW - 60, NOW - 5)])
        # dossier par défaut de x1 volontairement absent : seul data_dir doit servir
        self.owners = []
        patcher = mock.patch.object(h, "apply_owner",
                                    side_effect=lambda uid, gid, **kw: self.owners.append((uid, gid)))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.make(paths={"cells_dir": self.cells_dir, "backups_dir": os.path.join(self.root, "sauvegardes")},
                  cells={"atelier": {"uid": 10011, "gid": 10011, "container": "hermes-atelier"},
                         "r-d": {"uid": 10012, "gid": 10012, "container": "hermes-r-d"},
                         "x1": {"uid": 10013, "gid": 10013, "container": "hermes-x1", "data_dir": self.custom}})

    def test_configuration_et_capacites(self):
        self.assertEqual(h.cell_data_dir(self.cfg, "x1"), self.custom)
        self.assertEqual(h.cell_data_dir(self.cfg, "r-d"), os.path.join(self.cells_dir, "r-d", "data"))
        self.assertEqual(self.ok("capabilities")["cells"], ["atelier", "r-d", "x1"])

    def test_operations_de_profil(self):
        def tar(argv):
            with open(argv[argv.index("-czf") + 1], "wb") as fh:
                fh.write(b"z" * 3)
            return cp(argv)
        with mock.patch.object(h.subprocess, "run", FakeRun(tar)) as fake:
            data = self.ok("profile_backup", {"cell": "r-d", "profile": "pilote"})
        self.assertTrue(os.path.basename(data["path"]).startswith("profile-r-d-pilote-"))
        self.assertEqual(fake.calls[0][0][-4:], ["-C", os.path.join(os.path.realpath(self.data["r-d"]), "profiles"),
                                                  "--", "pilote"])
        # data_dir personnalisé : le jeton est écrit dans ce dossier, avec l'uid/gid de la cellule
        self.ok("profile_set_bot_token", {"cell": "x1", "profile": "pilote", "token": BOT})
        with open(os.path.join(self.custom, "profiles", "pilote", ".env")) as fh:
            self.assertEqual(fh.read(), f"TELEGRAM_BOT_TOKEN={BOT}\n")
        self.assertEqual(self.owners[-1], (10013, 10013))
        sentinel = os.path.join(self.data["atelier"], "profiles", "pilote", "ESTOP")

        def hermes(argv):
            open(sentinel, "w").close()
            return cp(argv)
        fake = FakeRun(hermes)
        with mock.patch.object(h.subprocess, "run", fake):
            self.assertTrue(self.ok("profile_sleep", {"cell": "atelier", "profile": "pilote", "sleeping": True})["sleeping"])
        self.assertEqual(fake.calls[0][0][:5], ["docker", "exec", "-u", "hermes", "hermes-atelier"])
        self.assertEqual(fake.calls[0][0][-1], "Cockpit : profil mis en sommeil depuis le cockpit")
        self.err("profile_backup", {"cell": "admin", "profile": "pilote"}, "invalid_args")

    def test_activite(self):
        data = self.ok("activity_now")
        self.assertEqual({k for k in data["agents"]}, {"atelier/pilote", "r-d/pilote", "x1/pilote"})
        self.assertEqual(data["agents"]["x1/pilote"]["state"], "working")

    def test_repli_sans_cellule_configuree(self):
        base = os.path.join(self.root, "scan")
        for name in ("alpha", "_shared", "Beta", "gamma", "zeta-2"):
            os.makedirs(os.path.join(base, name, "data" if name != "gamma" else "autre"))
        self.make(cells={}, paths={"cells_dir": base})
        self.assertEqual(self.d._activity_cells(), [("alpha", os.path.join(base, "alpha", "data")),
                                                    ("zeta-2", os.path.join(base, "zeta-2", "data"))])
        for i in range(10):
            os.makedirs(os.path.join(base, f"c{i}", "data"))
        self.assertEqual(len(self.d._activity_cells()), h.MAX_CELLS)
        self.assertEqual(self.ok("capabilities")["cells"], [])

    def test_identifiants_refuses(self):
        good = {"uid": 10001, "gid": 10001, "container": "hermes-x"}
        for cid in ("Admin", "1abc", "a_b", "a b", "-a", "a" * 32, ""):
            with self.assertRaises(h.ConfigError, msg=cid):
                h.validate_config(merged({"cells": {cid: good}}))
        h.validate_config(merged({"cells": {"a" * 31: good, "b": good}}))
        with self.assertRaises(h.ConfigError):
            h.validate_config(merged({"cells": {f"c{i}": good for i in range(9)}}))
        h.validate_config(merged({"cells": {f"c{i}": good for i in range(8)}}))
        for bad in ({"uid": 10001, "gid": 10001}, {**good, "extra": 1}, {**good, "uid": 0},
                    {**good, "data_dir": "relatif/data"}, {**good, "container": "--privileged"}):
            with self.assertRaises(h.ConfigError, msg=bad):
                h.validate_config(merged({"cells": {"x": bad}}))
        self.assertTrue(h.CELL_NAME_RE.fullmatch("r-d"))


# ------------------------------------------------------------------------------------------
class TestFonctions(ApprenantBase):
    def fake_proc(self):
        self.write(os.path.join(self.proc, "meminfo"), "MemTotal: 1024000 kB\nMemAvailable: 512000 kB\n")
        self.write(os.path.join(self.proc, "loadavg"), "0.1 0.2 0.3 1/2 3\n")
        self.write(os.path.join(self.proc, "uptime"), "10.0 5.0\n")
        self.write(os.path.join(self.proc, "stat"), "cpu  1 0 0 9 0 0 0 0 0 0\n")

    def test_defaut(self):
        self.assertEqual(h.load_config(os.path.join(self.root, "absent.json"))["features"],
                         ["files", "storage", "notify"])
        self.assertEqual(self.d.features, frozenset({"files", "storage", "notify"}))

    def test_tout_desactive(self):
        self.make(features=[])
        expected = {"fs_zones": "files", "fs_list": "files", "fs_read": "files", "fs_upload": "files",
                    "trash_list": "files", "trash_empty": "files", "storage": "storage",
                    "cleanup_preview": "storage", "cleanup_run": "storage", "notify": "notify"}
        fake = FakeRun()
        with mock.patch.object(h.subprocess, "run", fake):
            for op, feat in expected.items():
                r = self.call(op, {"zone": "x"} if op.startswith("fs_") else {})
                self.assertEqual(r, {"ok": False, "error": "disabled", "request_id": "req-1",
                                     "message": f"fonction désactivée sur ce serveur : {feat}"}, op)
        self.assertEqual(fake.calls, [])  # rien n'est exécuté
        self.fake_proc()
        self.assertIn("cpuPct", self.ok("health"))
        self.assertEqual(self.ok("capabilities")["features"], [])
        entry = [e for e in self.journal() if e["op"] == "storage"][-1]
        self.assertEqual((entry["ok"], entry["error"]), (False, "disabled"))

    def test_activation_partielle(self):
        self.make(features=["storage", "sas", "console"])
        self.err("fs_list", {"zone": "x"}, "disabled")
        r = self.err("notify", {"text": "x"}, "disabled")
        self.assertEqual(r["message"], "fonction désactivée sur ce serveur : notify")
        self.assertEqual(self.ok("capabilities")["features"], ["console", "sas", "storage"])
        self.err("sas_list", None, "disabled")  # un nom de fonction n'active pas une opération retirée

    def test_operations_d_autres_editions(self):
        self.assertEqual(len(h.LEGACY_OPS), 24)
        self.assertTrue(h.LEGACY_OPS.isdisjoint(self.d.ops))
        for op in sorted(h.LEGACY_OPS):
            r = self.call(op, {"n'importe": "quoi"})
            self.assertEqual(r, {"ok": False, "error": "disabled", "request_id": "req-1",
                                 "message": "fonction non disponible dans cette édition"}, op)
        self.assertEqual(self.call("publication_inconnue")["error"], "unknown_op")
        self.assertEqual(self.call("rm_rf")["error"], "unknown_op")

    def test_catalogue(self):
        self.assertEqual(set(self.d.ops), {
            "capabilities", "health", "containers", "services", "logs", "container_action", "org_read", "org_write",
            "notify", "fs_zones", "fs_list", "fs_read", "fs_write_text", "fs_mkdir", "fs_rename", "fs_move",
            "fs_upload", "fs_trash", "trash_list", "trash_restore", "trash_empty", "storage", "cleanup_preview",
            "cleanup_run", "profile_backup", "profile_set_bot_token", "profile_sleep", "activity_now"})
        self.assertTrue(set(h.OP_FEATURE) <= set(self.d.ops))
        self.assertTrue(set(h.OP_FEATURE.values()) <= set(h.FEATURES))

    def test_configuration_refusee(self):
        for over in ({"features": ["files", "inconnue"]}, {"features": "files"}, {"features": ["files", "files"]},
                     {"features": [1]}, {"publication": {"owner_uid": 1}}, {"paths": {"social_root": "/x"}},
                     {"paths": {"telegram_env": "relatif.env"}}, {"paths": {"backups_dir": None}}):
            with self.assertRaises(h.ConfigError, msg=over):
                h.validate_config(merged(over))
        self.assertEqual(len(h.FEATURES), 11)
        h.validate_config(merged({"features": list(h.FEATURES)}))


# ------------------------------------------------------------------------------------------
class TestCapacites(ApprenantBase):
    def test_sans_telegram(self):
        data = self.ok("capabilities")
        self.assertEqual(data, {"version": "5.0.0-apprenant", "edition": "apprenant",
                                "features": ["files", "notify", "storage"], "telegram": False,
                                "cells": ["admin", "business", "perso"]})
        self.err("capabilities", {"x": 1}, "invalid_args")

    def test_avec_telegram(self):
        self.write(self.cfg["paths"]["telegram_env"], f"TELEGRAM_BOT_TOKEN={TOKEN}\nTELEGRAM_CHAT_ID=-1001\n")
        data = self.ok("capabilities")
        self.assertTrue(data["telegram"])
        dump = json.dumps(data)
        self.assertNotIn(TOKEN.split(":")[1], dump)
        self.assertNotIn("-1001", dump)
        # identifiants présents mais notify désactivé : pas de Telegram annoncé
        self.make(features=["files"])
        self.assertFalse(self.ok("capabilities")["telegram"])
        # fichier invalide : pas de Telegram
        self.make(features=["notify"])
        self.write(self.cfg["paths"]["telegram_env"], "TELEGRAM_BOT_TOKEN=pas-un-jeton\nTELEGRAM_CHAT_ID=1\n")
        self.assertFalse(self.ok("capabilities")["telegram"])


# ------------------------------------------------------------------------------------------
class TestExemples(unittest.TestCase):
    def check(self, path):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = h.main(["--config", path, "check-config"])
        return rc, out.getvalue() + err.getvalue()

    def test_exemples_valides(self):
        for name in ("config.example.json", "config.learner.example.json"):
            rc, text = self.check(os.path.join(APP, name))
            self.assertEqual((rc, text.strip()), (0, "configuration valide"), name)

    def test_exemple_apprenant(self):
        cfg = h.load_config(os.path.join(APP, "config.learner.example.json"))
        self.assertEqual(sorted(cfg["cells"]), ["admin", "business"])
        self.assertEqual(sorted(cfg["zones"]), ["admin", "business"])
        self.assertNotIn("/", [z["path"] for z in cfg["zones"].values()])
        self.assertEqual(sorted(cfg["containers"]["actionable"]), ["hermes-admin", "hermes-business"])
        self.assertEqual(cfg["features"], ["files", "storage", "notify"])
        self.assertEqual(cfg["socket_gid"], 10050)

    def test_ancienne_configuration_refusee(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "c.json")
            with open(p, "w", encoding="utf-8") as fh:
                json.dump({"heavy": {"state_dir": "/x"}, "paths": {"alerts_env": "/root/x.env"}}, fh)
            rc, text = self.check(p)
        self.assertEqual(rc, 2)
        self.assertIn("heavy", text)


if __name__ == "__main__":
    unittest.main()
