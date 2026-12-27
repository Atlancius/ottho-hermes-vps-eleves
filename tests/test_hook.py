"""Tests du hook de périmètre (team_perimeter.py) sur une organisation générée par le plan."""
import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "kit", "lib"))
import plan as planlib  # noqa: E402

HOOK = os.path.join(ROOT, "kit", "templates", "hooks", "team_perimeter.py")


class Hook(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        p = planlib.load(os.path.join(ROOT, "tests", "fixtures", "plan-deux-cellules.json"))
        fd, cls.org = tempfile.mkstemp(suffix=".yaml")
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(planlib.org_yaml(p))

    @classmethod
    def tearDownClass(cls):
        os.unlink(cls.org)

    def run_hook(self, profile, tool, tool_input, cell="equipes", org=None, cwd="/opt/data"):
        env = dict(os.environ, HERMES_ORG_FILE=org or self.org, HERMES_CELL=cell)
        payload = json.dumps({"tool_name": tool, "profile": profile, "tool_input": tool_input, "cwd": cwd})
        p = subprocess.run([sys.executable, HOOK], input=payload, capture_output=True, text=True, env=env, encoding="utf-8")
        if p.returncode == 2:  # refus : toujours un JSON lisible par Hermes
            self.assertEqual(json.loads(p.stdout)["decision"], "block")
        else:
            self.assertEqual((p.returncode, p.stdout, p.stderr), (0, "", ""))
        return p.returncode

    def write(self, profile, target, **kw):
        return self.run_hook(profile, "write_file", {"path": f"/opt/data/profiles/{target}/skills/x.md"}, **kw)

    def test_cadre_vers_son_equipier(self):
        self.assertEqual(self.write("veille", "redacteur"), 0)

    def test_cadre_vers_autre_cadre(self):
        self.assertEqual(self.write("veille", "contenu"), 2)

    def test_equipier_vers_son_cadre(self):
        self.assertEqual(self.write("redacteur", "veille"), 2)

    def test_soi_meme(self):
        self.assertEqual(self.write("redacteur", "redacteur"), 0)

    def test_maitre_vers_cadre_de_sa_cellule(self):
        self.assertEqual(self.write("maitre", "securite", cell="direction"), 0)

    def test_config_protegee_meme_pour_le_maitre(self):
        code = self.run_hook("maitre", "write_file", {"path": "/opt/data/profiles/securite/config.yaml"}, cell="direction")
        self.assertEqual(code, 2)
        code = self.run_hook("veille", "terminal", {"command": "echo x >> /opt/data/profiles/veille/config.yaml"})
        self.assertEqual(code, 2)

    def test_hermes_p_hors_perimetre(self):
        self.assertEqual(self.run_hook("contenu", "terminal", {"command": "hermes -p veille skills install x"}), 2)
        self.assertEqual(self.run_hook("veille", "terminal", {"command": "hermes -p redacteur skills list"}), 0)

    def test_lecture_libre(self):
        self.assertEqual(self.run_hook("redacteur", "terminal", {"command": "cat /opt/data/profiles/veille/SOUL.md"}), 0)

    def test_default_libre(self):
        self.assertEqual(self.write("default", "veille"), 0)

    def test_org_absente_bloque(self):
        self.assertEqual(self.write("veille", "redacteur", org="/inexistant/organisation.yaml"), 2)
        self.assertEqual(self.write("veille", "veille", org="/inexistant/organisation.yaml"), 0)

    def test_org_invalide_bloque(self):
        fd, bad = tempfile.mkstemp(suffix=".yaml")
        with os.fdopen(fd, "w") as fh:
            fh.write("version: 2\nagents: []\n")
        try:
            self.assertEqual(self.write("veille", "redacteur", org=bad), 2)
        finally:
            os.unlink(bad)

    def test_peer_selon_organigramme(self):
        t = lambda prof, cmd, cell: self.run_hook(prof, "terminal", {"command": cmd}, cell=cell)
        self.assertEqual(t("maitre", "hermes peer dm veille 'fais la veille'", "direction"), 0)
        self.assertEqual(t("veille", "hermes -p veille peer dm maitre '[cadre:veille] fait'", "equipes"), 0)
        self.assertEqual(t("maitre", "hermes peer dm equipes 'vers le profil racine'", "direction"), 2)
        self.assertEqual(t("maitre", "hermes peer dm redacteur 'saute le cadre'", "direction"), 2)
        self.assertEqual(t("maitre", "hermes peer dm veille/redacteur 'détour'", "direction"), 2)
        self.assertEqual(t("veille", "hermes peer dm securite 'autre cadre'", "equipes"), 2)
        self.assertEqual(t("redacteur", "hermes peer run maitre x", "equipes"), 2)
        self.assertEqual(self.run_hook("maitre", "terminal", {"command": "hermes peer dm veille x"},
                                       cell="direction", org="/inexistant.yaml"), 2)

    # ---------------------------------------------------- patch à plusieurs fichiers (V4A)
    def v4a(self, *entetes, **autres):
        corps = "\n".join(f"{e}\n@@\n-a\n+b" for e in entetes)
        return self.run_hook("redacteur", "patch", {"patch": f"*** Begin Patch\n{corps}\n*** End Patch", **autres})

    def test_patch_v4a_tous_les_chemins(self):
        ici, ailleurs = "/opt/data/profiles/redacteur/x.md", "/opt/data/profiles/veille/SOUL.md"
        self.assertEqual(self.v4a(f"*** Update File: {ici}", f"*** Add File: {ici}2"), 0)
        for entete in ("*** Update File: ", "*** Add File: ", "*** Delete File: ", "***  Update  File:", "***Add File: "):
            self.assertEqual(self.v4a(f"*** Update File: {ici}", entete + ailleurs), 2, entete)
        self.assertEqual(self.v4a(f"*** Move File: {ici} -> {ailleurs}"), 2)
        self.assertEqual(self.v4a(f"*** Move File: {ailleurs} -> {ici}"), 2)
        self.assertEqual(self.v4a(f"*** Move File: {ici} -> /opt/data/profiles/redacteur/y.md"), 0)
        self.assertEqual(self.v4a(f"*** Update File: {ici}\n*** Move to: {ailleurs}"), 2)
        self.assertEqual(self.v4a("*** Update File: /opt/data/profiles/redacteur/config.yaml"), 2)
        self.assertEqual(self.v4a(f"*** Update File: {ailleurs}\r"), 2)

    def test_patch_v4a_avec_un_path_innocent(self):
        self.assertEqual(self.v4a("*** Update File: /opt/data/profiles/veille/SOUL.md", mode="patch",
                                  path="/opt/data/profiles/redacteur/x.md"), 2)

    def test_patch_sans_chemin_lisible_refuse(self):
        for args in ({"patch": "du texte"}, {}, {"mode": "patch", "patch": ""}, {"path": "  "}):
            self.assertEqual(self.run_hook("redacteur", "patch", args), 2, args)

    # ---------------------------------------------------- chemins relatifs, ~ et cd
    def test_fichier_relatif_au_dossier_courant(self):
        w = lambda path, cwd: self.run_hook("redacteur", "write_file", {"path": path}, cwd=cwd)
        self.assertEqual(w("SOUL.md", "/opt/data/profiles/veille"), 2)
        self.assertEqual(w("../veille/SOUL.md", "/opt/data/profiles/redacteur"), 2)
        self.assertEqual(w("notes/x.md", "/opt/data/profiles/redacteur"), 0)
        self.assertEqual(w("~/../../veille/SOUL.md", "/opt/data"), 2)
        self.assertEqual(w("~/profiles/veille/SOUL.md", "/tmp"), 2)
        self.assertEqual(w("~/notes.md", "/tmp"), 0)
        self.assertEqual(w("//opt/data/profiles/veille/SOUL.md", "/tmp"), 2)

    def test_commande_relative_et_cd(self):
        t = lambda cmd, cwd="/opt/data", **kw: self.run_hook("redacteur", "terminal", {"command": cmd, **kw}, cwd=cwd)
        for cmd in ("cd /opt/data/profiles && echo x > veille/SOUL.md",
                    "cd /opt/data/profiles; echo x >> 'veille/SOUL.md'",
                    "cd /opt/data/profiles/redacteur\ncd ../veille\ntouch notes",
                    "(cd /opt/data/profiles && rm -f veille/SOUL.md)",
                    "cd profiles && rm -r *",
                    "cp x.md ~/../../veille/x.md",
                    "tee $HERMES_HOME/../veille/x.md"):
            self.assertEqual(t(cmd), 2, cmd)
        self.assertEqual(t("echo x > SOUL.md", cwd="/opt/data/profiles/veille"), 2)
        self.assertEqual(t("echo x > SOUL.md", workdir="/opt/data/profiles/veille"), 2)
        for cmd in ("cd /opt/data/profiles/redacteur && echo x > SOUL.md",
                    "cd /opt/data/profiles && cat veille/SOUL.md",
                    "cd /tmp && mkdir -p a/b && echo fini. > a/b/c.txt",
                    "ls -la 2>/dev/null",
                    "echo 'a -> b' && date"):
            self.assertEqual(t(cmd), 0, cmd)
        # Écrire chez soi reste permis même si le dossier courant est celui d'un autre profil.
        self.assertEqual(t("echo fini. > /opt/data/profiles/redacteur/x.md", cwd="/opt/data/profiles/veille"), 0)

    def test_code_python(self):
        t = lambda code, cwd="/opt/data": self.run_hook("redacteur", "execute_code", {"code": code}, cwd=cwd)
        self.assertEqual(t("open('veille/SOUL.md', 'w').write('x')", cwd="/opt/data/profiles"), 2)
        self.assertEqual(t("open('../veille/SOUL.md', 'w').write('x')", cwd="/opt/data/profiles/redacteur"), 2)
        self.assertEqual(t("open('notes.md', 'w').write('x')", cwd="/opt/data/profiles/redacteur"), 0)

    def test_allowlist_protegee(self):
        code = self.run_hook("veille", "terminal", {"command": "cp x /opt/data/profiles/veille/shell-hooks-allowlist.json"})
        self.assertEqual(code, 2)


if __name__ == "__main__":
    unittest.main()
