"""Tests v2 de cockpit-hostd : explorateur de fichiers, corbeille, stockage.

Exécutables sous Windows comme sous Linux (commandes système simulées, propriétaires interceptés).
"""

import base64
import errno
import hashlib
import io
import json
import os
import stat
import time
import unittest
import urllib.parse
from unittest import mock

from test_hostd import APP, TOKEN, Base, FakeRun, cp, h  # noqa: F401


def b64(s):
    return base64.b64encode(s if isinstance(s, bytes) else s.encode()).decode()


class V2Base(Base):
    def setUp(self):
        super().setUp()
        self.zroot = os.path.join(self.root, "zones")
        self.zbiz = os.path.join(self.zroot, "business")
        self.zassets = os.path.join(self.zbiz, "artifacts")
        self.zperso = os.path.join(self.zroot, "perso")
        self.zro = os.path.join(self.zroot, "archives")
        self.zdepot = os.path.join(self.zroot, "depot")
        for d in (self.zbiz, self.zassets, self.zperso, self.zro, self.zdepot):
            os.makedirs(d, exist_ok=True)
        self.forbidden = os.path.join(self.zbiz, "interdit")
        os.makedirs(self.forbidden)
        self.trash_home = os.path.join(self.root, "Trash")
        os.makedirs(os.path.join(self.trash_home, "info"))
        os.makedirs(os.path.join(self.trash_home, "files"))
        self.varlog = os.path.join(self.root, "varlog")
        os.makedirs(os.path.join(self.varlog, "nginx"))
        self.cfg["zones"] = {
            "business": {"label": "BUSINESS", "path": self.zbiz, "write": True, "uid": 10002, "gid": 10002},
            "assets": {"label": "Assets", "path": self.zassets, "write": True, "uid": 10002, "gid": 10002},
            "perso": {"label": "PERSO", "path": self.zperso, "write": True, "uid": 10003, "gid": 10003},
            "archives": {"label": "Archives", "path": self.zro, "write": False, "uid": 0, "gid": 0},
            "depot": {"label": "Dépôt", "path": self.zdepot, "write": True, "uid": 10051, "gid": 10051},
        }
        self.cfg["fs"]["secret_prefixes"] = [self.forbidden]
        self.cfg["paths"].update(trash_home=self.trash_home, var_log=self.varlog)
        self.cfg = h.validate_config(self.cfg)
        self.owners = []
        patcher = mock.patch.object(h, "apply_owner", side_effect=lambda uid, gid, **kw: self.owners.append((uid, gid)))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.d = h.Hostd(self.cfg, now=lambda: h.datetime(2026, 10, 20, 12, tzinfo=h.timezone.utc),
                         sleep=lambda s: None, http_post=self.fake_post)


# ------------------------------------------------------------------------------------------
class TestFsLecture(V2Base):
    def setUp(self):
        super().setUp()
        for name in (".env", ".env.local", "auth.json", "auth.lock", "cle.pem", "a.key", "x.p12", "id_rsa",
                     "id_ed25519.pub", "github_token.json", ".netrc", ".git-credentials", "notes.md",
                     h.UPLOAD_PREFIX + "abc"):
            self.write(os.path.join(self.zbiz, name), "contenu\n")
        for d in ("keys", "secrets", "mcp-tokens", "skills"):
            os.makedirs(os.path.join(self.zbiz, d))
        self.write(os.path.join(self.zbiz, "skills", "SKILL.md"), "# skill\n")
        with open(os.path.join(self.zbiz, "image.png"), "wb") as fh:
            fh.write(b"\x89PNG\r\n\x1a\n\x00\x00binaire")

    def test_zones(self):
        zones = {z["id"]: z for z in self.ok("fs_zones")}
        self.assertTrue(zones["business"]["write"])
        self.assertFalse(zones["archives"]["write"])

    def test_liste_sans_secrets(self):
        data = self.ok("fs_list", {"zone": "business", "path": ""})
        names = [e["name"] for e in data["entries"]]
        self.assertEqual(names, ["artifacts", "skills", "image.png", "notes.md"])
        self.assertTrue(all(e["secret"] is False for e in data["entries"]))
        self.assertEqual(data["entries"][0]["type"], "dir")
        self.assertIsNone(data["entries"][0]["size"])
        self.assertEqual(data["entries"][3]["size"], 8)

    def test_traversee_refusee(self):
        self.err("fs_list", {"zone": "business", "path": "../perso"}, "not_allowed")
        self.err("fs_list", {"zone": "business", "path": "skills/../../perso"}, "not_allowed")
        self.err("fs_list", {"zone": "business", "path": "..\\perso"}, "invalid_args")
        self.err("fs_list", {"zone": "inconnue"}, "not_found")
        self.err("fs_read", {"zone": "business", "path": "/../../../etc/passwd"}, "not_allowed")
        self.err("fs_list", {"zone": "business", "path": "interdit"}, "secret")  # préfixe protégé
        self.err("fs_read", {"zone": "business", "path": ".env"}, "secret")
        self.err("fs_read", {"zone": "business", "path": "keys/x"}, "secret")
        self.err("fs_read", {"zone": "business", "path": "github_token.json"}, "secret")

    @unittest.skipUnless(hasattr(os, "symlink"), "symlink indisponible")
    def test_lien_qui_sort_de_la_zone(self):
        try:
            os.symlink(self.zperso, os.path.join(self.zbiz, "fuite"), target_is_directory=True)
            os.symlink(os.path.join(self.zbiz, "skills"), os.path.join(self.zbiz, "raccourci"),
                       target_is_directory=True)
        except OSError:
            self.skipTest("création de lien symbolique non permise")
        self.err("fs_list", {"zone": "business", "path": "fuite"}, "not_allowed")
        self.err("fs_write_text", {"zone": "business", "path": "fuite/x.txt", "content": "x"}, "not_allowed")
        # un lien qui reste dans la zone est suivi
        self.assertEqual([e["name"] for e in self.ok("fs_list", {"zone": "business", "path": "raccourci"})["entries"]],
                         ["SKILL.md"])

    def test_lecture_texte_et_binaire(self):
        data = self.ok("fs_read", {"zone": "business", "path": "notes.md"})
        self.assertEqual((data["encoding"], data["content"]), ("utf-8", "contenu\n"))
        self.assertEqual(data["sha256"], hashlib.sha256(b"contenu\n").hexdigest())
        self.assertTrue(data["editable"])
        img = self.ok("fs_read", {"zone": "business", "path": "image.png"})
        self.assertEqual((img["encoding"], img["mime"]), ("base64", "image/png"))
        self.assertTrue(base64.b64decode(img["content"]).startswith(b"\x89PNG"))
        part = self.ok("fs_read", {"zone": "business", "path": "notes.md", "max": 3})
        self.assertEqual((part["content"], part["truncated"], part["sha256"]), ("con", True, None))
        self.err("fs_read", {"zone": "business", "path": "notes.md", "max": 6 * 1024 * 1024}, "invalid_args")
        self.err("fs_read", {"zone": "business", "path": "absent.md"}, "not_found")
        self.err("fs_read", {"zone": "business", "path": "skills"}, "not_allowed")

    def test_contenu_sensible_masque(self):
        self.write(os.path.join(self.zbiz, "config.txt"), f"API_KEY=abc123\nbot: {TOKEN}\n")
        data = self.ok("fs_read", {"zone": "business", "path": "config.txt"})
        self.assertTrue(data["masked"])
        self.assertFalse(data["editable"])
        self.assertNotIn("abc123", data["content"])
        self.assertNotIn(TOKEN, data["content"])
        r = self.err("fs_write_text", {"zone": "business", "path": "config.txt", "content": "x",
                                       "expected_sha256": data["sha256"]}, "secret_content")
        self.assertIn("secrets", r["message"])


class TestFsEcriture(V2Base):
    def test_ecriture_texte(self):
        self.err("fs_write_text", {"zone": "business", "path": "notes/a.md", "content": "x"}, "not_found")
        data = self.ok("fs_write_text", {"zone": "business", "path": "a.md", "content": "bonjour é"})
        with open(os.path.join(self.zbiz, "a.md"), encoding="utf-8") as fh:
            self.assertEqual(fh.read(), "bonjour é")
        self.assertEqual(self.owners[-1], (10002, 10002))
        self.assertEqual(data["sha256"], hashlib.sha256("bonjour é".encode()).hexdigest())
        # conflit d'empreinte
        r = self.err("fs_write_text", {"zone": "business", "path": "a.md", "content": "y",
                                       "expected_sha256": "0" * 64}, "conflict")
        self.assertEqual(r["current_sha256"], data["sha256"])
        self.ok("fs_write_text", {"zone": "business", "path": "a.md", "content": "y", "expected_sha256": data["sha256"]})
        self.err("fs_write_text", {"zone": "business", "path": "a.md", "content": "z", "create": True,
                                   "expected_sha256": "0" * 64}, "invalid_args")
        self.assertEqual([n for n in os.listdir(self.zbiz) if n.startswith(".cockpit")], [])

    def test_fichier_neuf_jamais_ecrase(self):
        path = os.path.join(self.zbiz, "note.md")
        self.ok("fs_write_text", {"zone": "business", "path": "note.md", "content": "précieux", "create": True})
        for extra in ({"create": True}, {}):  # création, ou enregistrement sans empreinte
            r = self.err("fs_write_text", {"zone": "business", "path": "note.md", "content": "neuf", **extra}, "exists")
            self.assertEqual(r["message"], "Un fichier porte déjà ce nom.")
        # apparu entre la vérification et l'écriture : le lien dur refuse encore
        real = h._Dir.exists
        with mock.patch.object(h._Dir, "exists", lambda d, name: name != "note.md" and real(d, name)):
            self.err("fs_write_text", {"zone": "business", "path": "note.md", "content": "neuf", "create": True}, "exists")
        self.assertEqual([n for n in os.listdir(self.zbiz) if n.startswith(".cockpit")], [])
        with open(path, encoding="utf-8") as fh:
            self.assertEqual(fh.read(), "précieux")

    @unittest.skipIf(os.name == "nt", "droits POSIX")
    def test_droits_conserves(self):
        for name, mode in (("s.sh", 0o755), ("prive.md", 0o600), ("groupe.md", 0o640)):
            path = os.path.join(self.zbiz, name)
            self.write(path, "a\n")
            os.chmod(path, mode)
            sha = self.ok("fs_read", {"zone": "business", "path": name})["sha256"]
            self.ok("fs_write_text", {"zone": "business", "path": name, "content": "b\n", "expected_sha256": sha})
            self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), mode, name)
        self.ok("fs_write_text", {"zone": "business", "path": "neuf.md", "content": "b\n", "create": True})
        self.assertEqual(stat.S_IMODE(os.stat(os.path.join(self.zbiz, "neuf.md")).st_mode), 0o644)

    def test_lecture_seule_et_secrets(self):
        r = self.err("fs_write_text", {"zone": "archives", "path": "a.md", "content": "x"}, "read_only")
        self.assertEqual(r["message"], "Zone en lecture seule.")
        self.err("fs_mkdir", {"zone": "archives", "path": "d"}, "read_only")
        self.err("fs_upload", {"zone": "archives", "path": "f", "offset": 0, "data_b64": "", "final": True}, "read_only")
        self.err("fs_trash", {"zone": "archives", "path": "f"}, "read_only")
        self.err("fs_write_text", {"zone": "business", "path": ".env", "content": "X=1"}, "secret")
        self.err("fs_mkdir", {"zone": "business", "path": "secrets"}, "secret")
        self.err("fs_write_text", {"zone": "business", "path": h.TMP_PREFIX + "x", "content": "x"}, "not_allowed")

    def test_plus_de_drapeau_alignment(self):
        """L'édition apprenant ne renvoie plus de clé `alignment` dans les réponses d'écriture."""
        os.makedirs(os.path.join(self.zbiz, "profiles", "p1", "skills", "s"))
        for path in ("profiles/p1/SOUL.md", "profiles/p1/skills/s/SKILL.md", "profiles/p1/config.yaml"):
            self.assertNotIn("alignment", self.ok("fs_write_text", {"zone": "business", "path": path, "content": "x"}))
        self.assertNotIn("alignment", self.ok("fs_rename", {"zone": "business", "from": "profiles/p1/SOUL.md",
                                                           "to": "profiles/p1/SOUL2.md"}))

    def test_mkdir_rename_move(self):
        self.ok("fs_mkdir", {"zone": "business", "path": "dossier"})
        self.assertTrue(os.path.isdir(os.path.join(self.zbiz, "dossier")))
        self.assertEqual(self.owners[-1], (10002, 10002))
        self.err("fs_mkdir", {"zone": "business", "path": "dossier"}, "exists")
        self.ok("fs_write_text", {"zone": "business", "path": "dossier/f.txt", "content": "1"})
        self.ok("fs_rename", {"zone": "business", "from": "dossier/f.txt", "to": "dossier/g.txt"})
        self.assertTrue(os.path.isfile(os.path.join(self.zbiz, "dossier", "g.txt")))
        self.ok("fs_write_text", {"zone": "business", "path": "h.txt", "content": "2"})
        self.err("fs_rename", {"zone": "business", "from": "h.txt", "to": "dossier/g.txt"}, "exists")
        self.err("fs_rename", {"zone": "business", "from": "dossier", "to": "dossier/sous"}, "not_allowed")
        self.err("fs_rename", {"zone": "business", "from": "absent", "to": "x"}, "not_found")
        # même propriétaire : déplacement permis entre zones
        data = self.ok("fs_move", {"zone": "business", "from": "h.txt", "to_zone": "assets", "to": "h.txt"})
        self.assertEqual(data["zone"], "assets")
        self.assertTrue(os.path.isfile(os.path.join(self.zassets, "h.txt")))
        self.err("fs_move", {"zone": "business", "from": "dossier", "to_zone": "perso", "to": "dossier"}, "cross_owner")
        self.err("fs_move", {"zone": "business", "from": "dossier", "to_zone": "archives", "to": "d"}, "read_only")

    def test_upload_par_morceaux(self):
        self.cfg["fs"]["max_upload_chunk"] = 4
        args = {"zone": "depot", "path": "depot.bin", "size": 10}
        self.assertEqual(self.ok("fs_upload", {**args, "offset": 0, "data_b64": b64("abcd"), "final": False})["received"], 4)
        r = self.err("fs_upload", {**args, "offset": 0 + 2, "data_b64": b64("efgh"), "final": False}, "bad_offset")
        self.assertEqual(r["expected_offset"], 4)
        self.ok("fs_upload", {**args, "offset": 4, "data_b64": b64("efgh"), "final": False})
        self.assertEqual(self.ok("fs_list", {"zone": "depot"})["entries"], [])  # temporaire caché
        self.err("fs_upload", {**args, "offset": 8, "data_b64": b64("ijklm"), "final": True}, "invalid_args")
        data = self.ok("fs_upload", {**args, "offset": 8, "data_b64": b64("ij"), "final": True})
        self.assertEqual((data["received"], data["final"]), (10, True))
        self.assertNotIn("alignment", data)
        with open(os.path.join(self.zdepot, "depot.bin"), "rb") as fh:
            self.assertEqual(fh.read(), b"abcdefghij")
        self.assertEqual(os.listdir(self.zdepot), ["depot.bin"])
        self.assertEqual(set(self.owners), {(10051, 10051)})
        self.err("fs_upload", {**args, "offset": 0, "data_b64": b64("a"), "final": True}, "exists")
        self.assertEqual(len(self.ok("fs_list", {"zone": "depot"})["entries"]), 1)

    def test_upload_garde_fous(self):
        self.err("fs_upload", {"zone": "depot", "path": "x", "offset": 0, "data_b64": "@@@", "final": True}, "invalid_args")
        self.err("fs_upload", {"zone": "depot", "path": "x", "offset": 5, "data_b64": b64("a"), "final": True}, "bad_offset")
        self.err("fs_upload", {"zone": "depot", "path": "x", "offset": 2 * 1024 ** 3, "data_b64": b64("a"),
                               "final": True}, "too_large")
        self.err("fs_upload", {"zone": "depot", "path": "y", "offset": 0, "data_b64": b64("ab"), "final": True,
                               "size": 3}, "size_mismatch")
        self.cfg["fs"]["min_free_bytes"] = 2 ** 62
        self.err("fs_upload", {"zone": "depot", "path": "z", "offset": 0, "data_b64": b64("a"), "final": True}, "no_space")

    def test_limite_de_ligne(self):
        big = b64(b"x" * 100_000)
        line = json.dumps({"op": "fs_upload", "args": {"zone": "depot", "path": "gros", "offset": 0,
                                                       "data_b64": big, "final": True}}).encode()
        self.assertTrue(json.loads(self.d.handle_raw(line))["ok"])
        other = json.dumps({"op": "fs_list", "args": {"zone": "depot", "path": big}}).encode()
        self.assertEqual(json.loads(self.d.handle_raw(other))["error"], "request_too_large")
        # lecteur de ligne du serveur
        self.assertEqual(h.read_request_line(io.BytesIO(line + b"\nreste"), 65536, 12 << 20), line)
        with self.assertRaises(h.RequestTooLarge):
            h.read_request_line(io.BytesIO(other + b"\n"), 65536, 12 << 20)
        with self.assertRaises(h.RequestTooLarge):
            h.read_request_line(io.BytesIO(line + b"\n"), 65536, 70_000)
        with open(self.log, encoding="utf-8") as fh:
            self.assertNotIn(big[:100], fh.read())  # jamais le contenu dans le journal


class TestTelechargement(V2Base):
    def put(self, name, data):
        with open(os.path.join(self.zbiz, name), "wb") as fh:
            fh.write(data)

    def fetch(self, name, between=None):
        args, out = {"zone": "business", "path": name}, b""
        while True:
            r = self.ok("fs_download", {**args, "offset": len(out)})
            out += base64.b64decode(r["data_b64"])
            if r["final"]:
                return out, r
            args["id"] = r["id"]
            if between:
                between()

    def test_contenu_exact_et_complet(self):
        gros = bytes(range(1, 256)) * 30000  # 7,6 Mo : au-delà de la limite de l'aperçu
        for name, data in (("gros.csv", gros), ("vide.txt", b""), ("accents.csv", "é;è\r\n".encode("cp1252")),
                           ("image.png", b"\x89PNG\x00" + os.urandom(h.DOWNLOAD_CHUNK)),
                           ("juste.bin", b"a" * h.DOWNLOAD_CHUNK)):
            self.put(name, data)
            got, last = self.fetch(name)
            self.assertEqual((len(got), hashlib.sha256(got).digest()), (len(data), hashlib.sha256(data).digest()), name)
            self.assertEqual((last["name"], last["size"]), (name, len(data)))

    def test_secret_refuse_en_clair(self):
        bord = h.DOWNLOAD_CHUNK - 6
        for name, data in (("script.sh", b"#!/bin/sh\nMY_TOKEN=valeur\n"),
                           ("loin.log", b"ligne ordinaire\n" * 200_000 + b"API_KEY=valeur\n"),
                           ("a-cheval.log", b"x" * (bord - 1) + b"\nMY_TOKEN=valeur\n")):
            self.put(name, data)
            r = self.err("fs_download", {"zone": "business", "path": name}, "secret_content")
            self.assertIn("contient un secret", r["message"])
            self.assertNotIn("data_b64", r)
        with mock.patch.object(h, "DOWNLOAD_SCAN_MAX", 2 * h.DOWNLOAD_CHUNK):  # jamais livré sans contrôle complet
            self.err("fs_download", {"zone": "business", "path": "loin.log"}, "too_large")
        self.err("fs_download", {"zone": "business", "path": ".env"}, "secret")
        self.err("fs_download", {"zone": "business", "path": "absent"}, "not_found")
        self.err("fs_download", {"zone": "business", "path": "artifacts"}, "not_allowed")
        self.err("fs_download", {"zone": "business", "path": "../perso/x"}, "not_allowed")

    def test_fichier_qui_change(self):
        data = b"a" * (2 * h.DOWNLOAD_CHUNK + 5)
        path = os.path.join(self.zbiz, "j.log")
        self.put("j.log", data)

        def grow():
            with open(path, "ab") as fh:
                fh.write(b"suite\n")
        self.assertEqual(self.fetch("j.log", grow)[0], data)  # journal qui s'allonge : taille figée au départ
        first = self.ok("fs_download", {"zone": "business", "path": "j.log"})
        self.put("j2.log", b"b" * first["size"])
        os.replace(os.path.join(self.zbiz, "j2.log"), path)
        args = {"zone": "business", "path": "j.log", "offset": h.DOWNLOAD_CHUNK}
        self.err("fs_download", {**args, "id": first["id"]}, "conflict")
        self.err("fs_download", {**args, "id": "0" * 32}, "not_found")
        self.err("fs_download", args, "invalid_args")

    def test_expression_sans_retour_en_arriere(self):
        """Un fichier piégé par un agent ne bloque pas le démon (expressions quadratiques corrigées)."""
        t0 = time.process_time()
        for text in ("KEY" * 60_000, '"' + "key" * 60_000, "a-" * 90_000):
            h.mask_secrets(text)
        self.assertLess(time.process_time() - t0, 3)


class TestCorbeille(V2Base):
    def make_trash(self, name, orig, content=b"x"):
        with open(os.path.join(self.trash_home, "files", name), "wb") as fh:
            fh.write(content)
        with open(os.path.join(self.trash_home, "info", name + ".trashinfo"), "w", encoding="utf-8") as fh:
            fh.write(f"[Trash Info]\nPath={urllib.parse.quote(orig)}\nDeletionDate=2026-10-20T10:00:00\n")

    def test_fs_trash(self):
        path = os.path.join(self.zbiz, "vieux é.txt")
        self.write(path, "x")
        fake = FakeRun()
        with mock.patch.object(h.subprocess, "run", fake):
            data = self.ok("fs_trash", {"zone": "business", "path": "vieux é.txt"})
        self.assertEqual(data["path"], "/vieux é.txt")
        self.assertEqual(fake.calls, [])  # déplacé par descripteurs, jamais par un chemin confié à une commande
        self.assertFalse(os.path.exists(path))
        item = self.ok("trash_list")[0]
        self.assertEqual((item["name"], item["originalPath"], item["size"]), ("vieux é.txt", os.path.realpath(path), 1))
        self.assertEqual(item["deletedAt"], "2026-10-20T12:00:00Z")
        # deuxième élément du même nom : les deux restent récupérables
        self.write(path, "yy")
        self.ok("fs_trash", {"zone": "business", "path": "vieux é.txt"})
        self.assertEqual({i["name"]: i["size"] for i in self.ok("trash_list")}, {"vieux é.txt": 1, "vieux é.txt_2": 2})
        self.ok("trash_restore", {"name": "vieux é.txt_2"})
        with open(path, encoding="utf-8") as fh:
            self.assertEqual(fh.read(), "yy")
        self.err("fs_trash", {"zone": "business", "path": "absent"}, "not_found")

    def test_fs_trash_impossible(self):
        """Corbeille indisponible ou sur un autre disque : l'élément reste en place, sans fiche orpheline."""
        path = os.path.join(self.zbiz, "autre.txt")
        self.write(path, "x")
        for num, code in ((errno.EXDEV, "cross_device"), (errno.EACCES, "unavailable")):
            with mock.patch.object(h._Dir, "rename", side_effect=OSError(num, "refus")):
                self.err("fs_trash", {"zone": "business", "path": "autre.txt"}, code)
            self.assertTrue(os.path.exists(path))
            self.assertEqual(os.listdir(os.path.join(self.trash_home, "info")), [])

    def test_fs_trash_dossier_et_lien(self):
        os.makedirs(os.path.join(self.zbiz, "dossier", "sous"))
        self.write(os.path.join(self.zbiz, "dossier", "sous", "f.txt"), "1")
        self.ok("fs_trash", {"zone": "business", "path": "dossier"})
        self.assertFalse(os.path.exists(os.path.join(self.zbiz, "dossier")))
        self.ok("trash_restore", {"name": "dossier"})
        self.assertTrue(os.path.isfile(os.path.join(self.zbiz, "dossier", "sous", "f.txt")))
        self.symlink(self.zperso, os.path.join(self.zbiz, "lien"))
        self.ok("fs_trash", {"zone": "business", "path": "lien"})  # le lien, jamais sa cible
        self.assertTrue(os.path.isdir(self.zperso))

    def symlink(self, target, link):
        try:
            os.symlink(target, link, target_is_directory=True)
        except (OSError, NotImplementedError):
            self.skipTest("création de lien symbolique non permise")

    def test_restauration_ne_suit_pas_un_lien(self):
        """Un agent remplace le dossier d'origine par un lien : root ne doit rien écrire là où il mène."""
        hors = os.path.join(self.root, "hors-zone", "profile.d")
        os.makedirs(hors)
        self.make_trash("x.sh", os.path.join(self.zbiz, "projet", "x.sh"), b"echo\n")
        self.symlink(hors, os.path.join(self.zbiz, "projet"))
        self.err("trash_restore", {"name": "x.sh"}, "not_allowed")
        self.assertEqual(os.listdir(hors), [])
        self.assertEqual(os.listdir(os.path.join(self.trash_home, "files")), ["x.sh"])

    @unittest.skipUnless(h.HAS_DIRFD, "openat indisponible")
    def test_restauration_course_apres_verification(self):
        """Le lien apparaît après la vérification du chemin : l'ouverture composant par composant le refuse."""
        hors = os.path.join(self.root, "hors-zone")
        os.makedirs(hors)
        projet = os.path.join(self.zbiz, "projet")
        os.makedirs(projet)
        self.make_trash("x.sh", os.path.join(projet, "x.sh"), b"echo\n")
        real = h.FilesMixin._real_parts

        def swap(obj, z, parts):
            out = real(obj, z, parts)
            if parts == ["projet"] and not os.path.islink(projet):
                os.rename(projet, projet + ".vrai")
                os.symlink(hors, projet)
            return out
        with mock.patch.object(h.FilesMixin, "_real_parts", swap):
            self.err("trash_restore", {"name": "x.sh"}, "not_allowed")
        self.assertEqual(os.listdir(hors), [])

    @unittest.skipUnless(h.HAS_DIRFD, "openat indisponible")
    def test_corbeille_course_apres_verification(self):
        """Le dossier parent devient un lien après son ouverture : c'est l'élément vérifié qui part, pas la cible."""
        hors = os.path.join(self.root, "hors-zone")
        os.makedirs(hors)
        self.write(os.path.join(hors, "important.conf"), "hôte")
        projet = os.path.join(self.zbiz, "projet")
        self.write(os.path.join(projet, "important.conf"), "agent")
        real = h.FilesMixin._to_trash

        def swap(obj, d, name):
            os.rename(projet, projet + ".vrai")
            os.symlink(hors, projet)
            return real(obj, d, name)
        with mock.patch.object(h.FilesMixin, "_to_trash", swap):
            self.ok("fs_trash", {"zone": "business", "path": "projet/important.conf"})
        self.assertEqual(os.listdir(hors), ["important.conf"])
        with open(os.path.join(self.trash_home, "files", "important.conf"), encoding="utf-8") as fh:
            self.assertEqual(fh.read(), "agent")

    def test_restauration_seulement_en_zone_inscriptible(self):
        for name, orig in (("syslog.1", os.path.join(self.varlog, "syslog.1")),
                           ("lu.txt", os.path.join(self.zro, "lu.txt")),
                           ("zone", self.zdepot),
                           ("saut.txt", os.path.join(self.zbiz, "..", "saut.txt"))):
            self.make_trash(name, orig)
            r = self.err("trash_restore", {"name": name}, "not_allowed")
            self.assertTrue(r["message"])
            self.assertFalse(os.path.isfile(orig))
        self.make_trash("perdu.txt", os.path.join(self.zbiz, "parti", "perdu.txt"))
        r = self.err("trash_restore", {"name": "perdu.txt"}, "not_found")
        self.assertIn("n'existe plus", r["message"])
        # zone imbriquée : la plus précise l'emporte
        self.make_trash("a.png", os.path.join(self.zassets, "a.png"))
        self.ok("trash_restore", {"name": "a.png"})
        self.assertTrue(os.path.isfile(os.path.join(self.zassets, "a.png")))

    def test_liste_restauration_vidage(self):
        orig = os.path.join(self.zbiz, "doc é.txt")
        self.make_trash("doc é.txt", orig, b"12345")
        self.make_trash(".env", os.path.join(self.zbiz, ".env"))
        items = self.ok("trash_list")
        self.assertEqual(len(items), 1)
        self.assertEqual((items[0]["name"], items[0]["originalPath"], items[0]["size"]), ("doc é.txt", orig, 5))
        self.assertTrue(items[0]["deletedAt"].endswith("Z"))
        self.ok("trash_restore", {"name": "doc é.txt"})
        self.assertTrue(os.path.isfile(orig))
        self.assertEqual(os.listdir(os.path.join(self.trash_home, "files")), [".env"])
        self.assertEqual(len(os.listdir(os.path.join(self.trash_home, "cockpit-restored-info"))), 1)
        self.make_trash("doc é.txt", orig)
        self.err("trash_restore", {"name": "doc é.txt"}, "exists")
        self.err("trash_restore", {"name": "../x"}, "invalid_args")
        self.err("trash_restore", {"name": ".env"}, "secret")
        fake = FakeRun()
        with mock.patch.object(h.subprocess, "run", fake):
            self.ok("trash_empty")
        self.assertEqual(fake.calls[0][0], ["trash-empty"])


class TestStockage(V2Base):
    def responder(self, argv):
        if argv[0] == "timeout":
            self.assertEqual(argv[:8], ["timeout", "120", "nice", "-n", "19", "ionice", "-c3", "du"])
            return cp(argv, f"123456\t{argv[-1]}\n")
        if argv[:3] == ["docker", "system", "df"]:
            return cp(argv, json.dumps({"Type": "Images", "TotalCount": "12", "Active": "8", "Size": "4.5GB",
                                        "Reclaimable": "1.2GB (26%)"}) + "\n")
        if argv[:3] == ["docker", "builder", "du"]:
            return cp(argv, "ID  RECLAIMABLE  SIZE\nabc true 1GB\nShared:\t0B\nPrivate:\t1GB\nReclaimable:\t1.5GB\nTotal:\t2GB\n")
        if argv[:2] == ["docker", "images"]:
            return cp(argv, json.dumps({"ID": "a", "Size": "100MB"}) + "\n" + json.dumps({"ID": "b", "Size": "50MB"}) + "\n")
        return cp(argv, "Total reclaimed space: 1.5GB\n")

    def test_storage_en_tache_de_fond(self):
        self.cfg["zones"]["host"] = {"label": "Hôte", "path": "/", "write": False, "uid": 0, "gid": 0}
        fake = FakeRun(self.responder)
        with mock.patch.object(h.subprocess, "run", fake):
            first = self.ok("storage")
            for _ in range(200):
                if not self.d._storage_running:
                    break
                time.sleep(0.01)
            second = self.ok("storage")
        self.assertIn(first["status"], ("computing", "ready"))
        self.assertEqual(second["status"], "ready")
        zones = {z["id"]: z for z in second["zones"]}
        self.assertEqual(zones["business"]["bytes"], 123456)
        self.assertEqual(zones["host"]["status"], "skipped")
        self.assertEqual(second["trash"]["bytes"], 123456)
        self.assertEqual(second["docker"]["items"][0]["reclaimableBytes"], 1_200_000_000)
        self.assertGreater(second["disk"]["totalBytes"], 0)
        du_calls = [c for c in fake.calls if c[0][0] == "timeout"]
        self.assertEqual(len(du_calls), len(self.cfg["zones"]) - 1 + 2)  # zones sauf « / », corbeille, /var/log
        with mock.patch.object(h.subprocess, "run", fake):
            self.ok("storage")
        self.assertEqual(len([c for c in fake.calls if c[0][0] == "timeout"]), len(du_calls))  # cache 10 min

    def test_nettoyage(self):
        for name, size in (("syslog.1", 10), ("syslog.2.gz", 20), ("nginx/access.log.1", 5), ("syslog", 99)):
            with open(os.path.join(self.varlog, name), "wb") as fh:
                fh.write(b"x" * size)
        with open(os.path.join(self.trash_home, "files", "t"), "wb") as fh:
            fh.write(b"y" * 7)
        fake = FakeRun(self.responder)
        with mock.patch.object(h.subprocess, "run", fake):
            prev = {i["id"]: i for i in self.ok("cleanup_preview")["items"]}
        self.assertEqual(prev["docker_build_cache"]["bytes"], 1_500_000_000)
        self.assertEqual((prev["docker_dangling_images"]["count"], prev["docker_dangling_images"]["bytes"]),
                         (2, 150_000_000))
        self.assertEqual((prev["archived_logs"]["count"], prev["archived_logs"]["bytes"]), (3, 35))
        self.assertEqual(prev["trash"]["bytes"], 7)

        def run(argv):
            if argv[0] == "trash":
                for p in argv[1:]:
                    os.replace(p, os.path.join(self.trash_home, "files", os.path.basename(p)))
                return cp(argv)
            return self.responder(argv)
        fake = FakeRun(run)
        with mock.patch.object(h.subprocess, "run", fake):
            res = self.ok("cleanup_run", {"items": ["trash", "archived_logs", "docker_dangling_images",
                                                    "docker_build_cache"]})
            self.err("cleanup_run", {"items": ["docker_volumes"]}, "invalid_args")
            self.err("cleanup_run", {"items": []}, "invalid_args")
            self.err("cleanup_run", {"items": ["trash", "trash"]}, "invalid_args")
        self.assertTrue(all(r["ok"] for r in res["results"]), res)
        cmds = [c[0] for c in fake.calls]
        self.assertEqual(cmds[0], ["docker", "builder", "prune", "-f"])
        self.assertEqual(cmds[1], ["docker", "image", "prune", "-f"])
        self.assertEqual(cmds[2][0], "trash")
        self.assertEqual(cmds[3], ["trash-empty"])
        self.assertEqual(len(cmds), 4)  # jamais autre chose
        self.assertEqual(sorted(os.listdir(self.varlog)), ["nginx", "syslog"])


if __name__ == "__main__":
    unittest.main()
