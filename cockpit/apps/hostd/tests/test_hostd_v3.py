"""Tests v3 de cockpit-hostd : cycle de vie des profils Hermes (sauvegarde, jeton du bot, mise en sommeil)."""

import os
import unittest
from datetime import datetime, timezone
from unittest import mock

from test_hostd import TOKEN, FakeRun, cp, h  # noqa: F401
from test_hostd_v2 import V2Base

BOT = "1234567890:AAfake_token_for_tests_only_0000000"
NOON = datetime(2026, 10, 20, 12, 0, tzinfo=timezone.utc)


class V3Base(V2Base):
    def setUp(self):
        super().setUp()
        self.cells_dir = os.path.join(self.root, "cells")
        for cell in ("business", "perso"):
            os.makedirs(os.path.join(self.cells_dir, cell, "data", "profiles", "researcher", "cache"))
        self.backups = os.path.join(self.root, "sauvegardes")
        self.cfg["paths"]["cells_dir"] = self.cells_dir
        self.cfg["paths"]["backups_dir"] = self.backups
        self.cfg["cells"] = {"business": {"uid": 10002, "gid": 10002, "container": "hermes-business"},
                             "perso": {"uid": 10003, "gid": 10003, "container": "hermes-perso"}}
        self.clock = [NOON]
        self.d.now = lambda: self.clock[0]


# ------------------------------------------------------------------------------------------
class TestProfils(V3Base):
    def pdir(self, cell="business", p="researcher"):
        return os.path.join(self.cells_dir, cell, "data", "profiles", p)

    def test_sauvegarde(self):
        def tar(argv):
            with open(argv[argv.index("-czf") + 1], "wb") as fh:
                fh.write(b"x" * 10)
            return cp(argv)
        fake = FakeRun(tar)
        with mock.patch.object(h.subprocess, "run", fake):
            data = self.ok("profile_backup", {"cell": "business", "profile": "researcher"})
        self.assertEqual(data["path"], os.path.join(self.backups, "profile-business-researcher-20261020T120000Z.tgz"))
        self.assertEqual(data["bytes"], 10)
        argv = fake.calls[0][0]
        self.assertIn("--exclude=.cache", argv)
        self.assertIn("--exclude=.venv*", argv)
        self.assertEqual(argv[-4:], ["-C", os.path.join(os.path.realpath(self.cells_dir), "business", "data", "profiles"),
                                     "--", "researcher"])
        self.err("profile_backup", {"cell": "business", "profile": "default"}, "invalid_args")
        self.err("profile_backup", {"cell": "business", "profile": "../x"}, "invalid_args")
        self.err("profile_backup", {"cell": "business", "profile": "absent"}, "not_found")
        self.err("profile_backup", {"cell": "admin", "profile": "researcher"}, "invalid_args")

    def test_jeton_du_bot(self):
        env = os.path.join(self.pdir(), ".env")
        with open(env, "w") as fh:
            fh.write("OPENROUTER_API_KEY=sk-x\nTELEGRAM_BOT_TOKEN=111111:old-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaa\n"
                     "TELEGRAM_ALLOWED_USERS=42\n")
        data = self.ok("profile_set_bot_token", {"cell": "business", "profile": "researcher", "token": BOT})
        self.assertTrue(data["replaced"])
        with open(env) as fh:
            lines = fh.read().splitlines()
        self.assertEqual(lines, ["OPENROUTER_API_KEY=sk-x", "TELEGRAM_ALLOWED_USERS=42", f"TELEGRAM_BOT_TOKEN={BOT}"])
        self.assertEqual(self.owners[-1], (10002, 10002))
        self.ok("profile_set_bot_token", {"cell": "perso", "profile": "researcher", "token": BOT})
        with open(os.path.join(self.pdir("perso"), ".env")) as fh:
            self.assertEqual(fh.read(), f"TELEGRAM_BOT_TOKEN={BOT}\n")
        self.assertEqual(self.owners[-1], (10003, 10003))
        r = self.err("profile_set_bot_token", {"cell": "business", "profile": "researcher", "token": "abc"},
                     "invalid_args")
        self.assertNotIn("abc", r["message"])
        with open(self.log, encoding="utf-8") as fh:
            journal = fh.read()
        self.assertNotIn(BOT, journal)
        self.assertNotIn(BOT.split(":")[1], journal)
        self.assertIn('"token":"***"', journal)

    def test_sommeil(self):
        sentinel = os.path.join(self.pdir(), "ESTOP")

        def hermes(argv):
            if "pause" in argv:
                open(sentinel, "w").close()
            elif "resume" in argv and os.path.exists(sentinel):
                os.replace(sentinel, sentinel + ".moved")
            return cp(argv)
        fake = FakeRun(hermes)
        with mock.patch.object(h.subprocess, "run", fake):
            data = self.ok("profile_sleep", {"cell": "business", "profile": "researcher", "sleeping": True})
            self.assertEqual(data["suspended"], ["cron", "kanban", "gateway_turns"])
            self.assertEqual(fake.calls[0][0], ["docker", "exec", "-u", "hermes", "hermes-business", "hermes", "-p",
                                                "researcher", "pause", "--reason",
                                                "Cockpit : profil mis en sommeil depuis le cockpit"])
            data = self.ok("profile_sleep", {"cell": "business", "profile": "researcher", "sleeping": False})
            self.assertFalse(data["sleeping"])
            self.assertEqual(fake.calls[1][0][-1], "resume")
            open(os.path.join(self.cells_dir, "business", "data", "ESTOP"), "w").close()
            self.err("profile_sleep", {"cell": "business", "profile": "researcher", "sleeping": False}, "global_pause")
        self.assertEqual(len(fake.calls), 2)
        self.err("profile_sleep", {"cell": "business", "profile": "researcher", "sleeping": "oui"}, "invalid_args")


if __name__ == "__main__":
    unittest.main()
