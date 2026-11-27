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

    def run_hook(self, profile, tool, tool_input, cell="equipes", org=None):
        env = dict(os.environ, HERMES_ORG_FILE=org or self.org, HERMES_CELL=cell)
        payload = json.dumps({"tool_name": tool, "profile": profile, "tool_input": tool_input})
        p = subprocess.run([sys.executable, HOOK], input=payload, capture_output=True, text=True, env=env, encoding="utf-8")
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

    def test_allowlist_protegee(self):
        code = self.run_hook("veille", "terminal", {"command": "cp x /opt/data/profiles/veille/shell-hooks-allowlist.json"})
        self.assertEqual(code, 2)


if __name__ == "__main__":
    unittest.main()
