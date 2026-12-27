"""verify : attente d'une gateway qui démarre, pare-feu et SSH, éléments présents sur le serveur mais hors plan."""
import importlib.util
import json
import os
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load_verify():
    spec = importlib.util.spec_from_file_location("verify", os.path.join(ROOT, "kit", "steps", "verify.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class GatewayStarting(unittest.TestCase):
    def setUp(self):
        self.v = load_verify()
        self.pauses = []
        self.v.time.sleep = self.pauses.append

    def fake_run(self, etats):
        appels = []

        def run(cmd, timeout=40, stdin=None):
            appels.append(cmd)
            etat = etats[min(len(appels), len(etats)) - 1]
            return 0, json.dumps({"gateway_state": etat})
        return run, appels

    def test_starting_puis_running(self):
        self.v.run, appels = self.fake_run(["starting", "starting", "running"])
        self.assertEqual(self.v.gateway_state("direction")["gateway_state"], "running")
        self.assertEqual(len(appels), 3)
        self.assertEqual(self.pauses, [5, 5])

    def test_running_tout_de_suite(self):
        self.v.run, appels = self.fake_run(["running"])
        self.assertEqual(self.v.gateway_state("direction")["gateway_state"], "running")
        self.assertEqual((len(appels), self.pauses), (1, []))

    def test_autre_etat_conclut_aussitot(self):
        self.v.run, appels = self.fake_run(["stopped"])
        self.assertEqual(self.v.gateway_state("direction")["gateway_state"], "stopped")
        self.assertEqual(len(appels), 1)

    def test_toujours_starting_borne_a_40_s(self):
        self.v.run, appels = self.fake_run(["starting"])
        self.assertEqual(self.v.gateway_state("direction")["gateway_state"], "starting")
        self.assertEqual(len(appels), 9)
        self.assertEqual(sum(self.pauses), 40)


class PareFeuEtSsh(unittest.TestCase):
    def controle(self, sshd, ufw="22/tcp ALLOW IN Anywhere"):
        v = load_verify()
        sorties = {"sshd": sshd, "ufw": f"Status: active\nDefault: deny (incoming)\n{ufw}\n", "fail2ban-client": "Jail list: sshd"}
        v.run = lambda cmd, timeout=40, stdin=None: (0, sorties.get(cmd[0], ""))
        v.shutil.which = lambda name: "/usr/sbin/" + name
        v.check_firewall()
        return [(r["status"], r["message"]) for r in v.RESULTS if r["category"] in ("pare-feu", "ssh")]

    def setUp(self):
        import shutil
        which = shutil.which
        self.addCleanup(setattr, shutil, "which", which)

    def test_tous_les_ports_ssh_reconnus(self):
        res = self.controle("port 2222\nport 22022\nlistenaddress [::]:2200\npasswordauthentication no",
                            "2222/tcp ALLOW IN Anywhere\n22022/tcp ALLOW IN Anywhere\n2200/tcp ALLOW IN Anywhere\n443/tcp ALLOW IN Anywhere")
        self.assertFalse([m for _, m in res if "ports ouverts en plus" in m], res)

    def test_port_en_plus_signale_tcp_et_udp(self):
        res = self.controle("port 22\npasswordauthentication no",
                            "22/tcp ALLOW IN Anywhere\n51820/udp ALLOW IN Anywhere\n8443 (v6) ALLOW IN Anywhere (v6)")
        self.assertIn(("warn", "ports ouverts en plus de SSH/80/443 : 51820/udp, 8443"), res)

    def test_ancien_port_22_laisse_ouvert_signale(self):
        res = self.controle("port 2222\npasswordauthentication no", "22/tcp ALLOW IN Anywhere\n2222/tcp ALLOW IN Anywhere")
        self.assertIn(("warn", "ports ouverts en plus de SSH/80/443 : 22"), res)

    def test_root_par_mot_de_passe_seulement_si_possible(self):
        message = ("fail", "root peut se connecter par mot de passe")
        self.assertNotIn(message, self.controle("port 22\npermitrootlogin yes\npasswordauthentication no"))
        self.assertIn(message, self.controle("port 22\npermitrootlogin yes\npasswordauthentication yes"))


class HorsPlan(unittest.TestCase):
    def test_avertissement_jamais_echec(self):
        v = load_verify()
        v.KIT = os.path.join(ROOT, "kit")
        import sys
        sys.path.insert(0, os.path.join(ROOT, "kit", "lib"))
        import plan as planlib
        with tempfile.TemporaryDirectory() as tmp:
            for d in ("equipes/data/profiles/veille", "equipes/data/profiles/ancien", "labo/data"):
                os.makedirs(os.path.join(tmp, *d.split("/")))
            self.addCleanup(setattr, planlib, "CELLS_DIR", planlib.CELLS_DIR)
            planlib.CELLS_DIR = tmp
            v.check_unplanned({"cells": [{"id": "equipes"}], "agents": [{"cell": "equipes", "profile": "veille"}]})
        self.assertEqual([(r["status"], r["message"].split(",")[0]) for r in v.RESULTS],
                         [("warn", "cellule labo présente sur le serveur"), ("warn", "agent ancien (cellule equipes) présent sur le serveur")])
        self.assertTrue(all("ottho-hermes retire" in r["fix"] for r in v.RESULTS))


if __name__ == "__main__":
    unittest.main()
