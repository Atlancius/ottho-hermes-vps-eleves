"""Compatibilité Hermes 1.0 et portabilité : raccordement du cockpit, détection Hostinger, droits du kit."""
import importlib.util
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "kit", "lib"))
import cockpit_cells  # noqa: E402


def load_step(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(ROOT, "kit", "steps", f"{name}.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


CELL = {"bus_ip": "172.31.20.10", "label": "DIRECTION", "color": "#F2E5CF", "container": "hermes-direction"}
VALS = {"HERMES_DASHBOARD_BASIC_AUTH_USERNAME": "cockpit", "HERMES_DASHBOARD_BASIC_AUTH_PASSWORD": "p" * 48,
        "HERMES_DASHBOARD_BASIC_AUTH_SECRET": "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU=",  # gitleaks:allow (valeur factice : base64 de « ABCDEFGHIJKLMNOPQRSTUVWXYZ012345 »)
        "HERMES_DASHBOARD_SESSION_TOKEN": "a1" * 32}


class Cockpit(unittest.TestCase):
    def test_hermes_1_jeton_de_deploiement(self):
        # Hermes >= 1.0 : la Webapp de la gateway (image Hostinger) refuse les jetons signés ; le cockpit
        # présente le jeton de déploiement de la cellule.
        e = cockpit_cells.cell_entry(CELL, VALS, 1)
        self.assertEqual(e["token"], "a1" * 32)
        self.assertEqual(e["url"], "http://172.31.20.10:4860")

    def test_ancien_hermes_jeton_signe(self):
        e = cockpit_cells.cell_entry(CELL, VALS, 0)
        self.assertNotIn("token", e)
        self.assertEqual(bytes.fromhex(e["key_hex"]), b"ABCDEFGHIJKLMNOPQRSTUVWXYZ012345")

    def test_jeton_absent_ou_invalide(self):
        vals = dict(VALS)
        vals["HERMES_DASHBOARD_SESSION_TOKEN"] = "court"
        self.assertNotIn("token", cockpit_cells.cell_entry(CELL, vals, 1))
        del vals["HERMES_DASHBOARD_SESSION_TOKEN"]
        self.assertNotIn("token", cockpit_cells.cell_entry(CELL, vals, 1))


class DetectionHostinger(unittest.TestCase):
    def setUp(self):
        self.analyse = load_step("analyse")
        self.analyse.read = lambda path, default="": ""   # ni DMI ni fichiers lus

    def test_image_hostinger_installee_par_le_kit_ne_prouve_rien(self):
        dock = {"containers": [{"image": "ghcr.io/hostinger/hvps-hermes-agent@sha256:abc", "compose_dir": "/docker/cells/organisation"}]}
        r = self.analyse.hostinger(dock, "203.0.113.5", "vps.example.net", "srv12345")
        self.assertFalse(r["detected"])
        self.assertEqual(r["weak_signals"], ["hostname srvNNNN"])

    def test_dns_inverse_hostinger(self):
        r = self.analyse.hostinger({"containers": []}, "203.0.113.5", "srv123456.hstgr.cloud", "srv123456")
        self.assertTrue(r["detected"])
        self.assertEqual(r["traefik_host"], "srv123456.hstgr.cloud")

    def test_catalogue_docker_manager(self):
        dock = {"containers": [{"image": "ghcr.io/hostinger/hvps-hermes-agent:latest", "compose_dir": "/docker/hermes-agent-ab12"}]}
        self.assertTrue(self.analyse.hostinger(dock, None, None, "vps")["detected"])


class Installation(unittest.TestCase):
    def test_install_kit_accepte_un_clone_sans_bit_x(self):
        # Plugin cloné sous Linux ou macOS : kit/bin/ottho-hermes peut arriver sans bit d'exécution.
        src = open(os.path.join(ROOT, "kit", "steps", "install-kit.sh"), encoding="utf-8").read()
        self.assertIn('[ -f "$SRC/kit/bin/ottho-hermes" ]', src)
        self.assertNotIn('[ -x "$SRC/kit/bin/ottho-hermes" ]', src)

    def test_entree_hostinger_precedee_du_remappage_uid(self):
        compose = open(os.path.join(ROOT, "kit", "templates", "cell", "compose.hostinger.yml"), encoding="utf-8").read()
        self.assertIn("entrypoint: [/usr/local/sbin/ottho-uid-first, @@BASE_ENTRYPOINT@@]", compose)
        docker = open(os.path.join(ROOT, "kit", "templates", "cell", "Dockerfile"), encoding="utf-8").read()
        self.assertIn("COPY ottho-uid-first.sh /usr/local/sbin/ottho-uid-first", docker)


if __name__ == "__main__":
    unittest.main()
