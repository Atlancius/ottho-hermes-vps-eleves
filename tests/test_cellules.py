"""Numéros des cellules (uid, adresse du bus) : fixés au premier déploiement, jamais décalés par une modification du plan."""
import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "kit", "lib"))
import plan as planlib  # noqa: E402

COMPOSE = """services:
  hermes:
    environment:
      HERMES_UID: "{uid}"
      HERMES_GID: "{uid}"
    networks:
      bus:
        ipv4_address: {ip}
"""


class Cellules(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="ottho cellules é ")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.cells = os.path.join(self.tmp, "docker", "cells")
        os.makedirs(self.cells)
        os.makedirs(os.path.join(self.tmp, "state"))
        saved = (planlib.CELLS_DIR, planlib.REGISTRY, planlib.data_owner)
        self.addCleanup(lambda: [setattr(planlib, k, v) for k, v in zip(("CELLS_DIR", "REGISTRY", "data_owner"), saved)])
        planlib.CELLS_DIR = self.cells
        planlib.REGISTRY = os.path.join(self.tmp, "state", "cells.json")
        self.owners = {}
        planlib.data_owner = self.owners.get

    def plan(self, *ids):
        """Plan valide avec ces cellules, un agent dans chacune (le premier est le maître)."""
        with open(os.path.join(ROOT, "tests", "fixtures", "plan-deux-cellules.json"), encoding="utf-8") as fh:
            p = json.load(fh)
        cell, model = p["cells"][0], p["agents"][0]["model"]
        p["cells"] = [{**cell, "id": c, "label": c.upper(), "subnet": f"172.31.{1 + sum(map(ord, c)) % 19}.0/24"} for c in ids]
        p["agents"] = [{"id": f"a{c}", "profile": f"a{c}", "cell": c, "role": "maitre" if i == 0 else "cadre", "name": c.title(),
                        "mission": "Tester.", "reports_to": None if i == 0 else f"a{ids[0]}", "bot": True, "model": model}
                       for i, c in enumerate(ids)]
        self.path = os.path.join(self.tmp, "plan.json")
        with open(self.path, "w", encoding="utf-8") as fh:
            json.dump(p, fh)
        return planlib.load(self.path)

    def cli(self, *argv):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = planlib.main(["plan.py", *argv])
        self.assertEqual(code, 0, out.getvalue())
        return out.getvalue()

    def deploy(self, *ids, registre=True):
        """Ce que laisse un déploiement : registre (sauf kit 2.1.x), compose et données de chaque cellule."""
        p = self.plan(*ids)
        if registre:
            self.cli("cells-register", self.path)
        for cid, c in planlib.derive(p)["cells"].items():
            self.compose(cid, c["uid"], c["bus_ip"])
        return p

    def compose(self, cid, uid, ip):
        os.makedirs(os.path.join(self.cells, cid, "data", "profiles", f"a{cid}"), exist_ok=True)
        with open(os.path.join(self.cells, cid, "docker-compose.yml"), "w", encoding="utf-8") as fh:
            fh.write(COMPOSE.format(uid=uid, ip=ip))

    def slots(self, *ids):
        return {c: (v["uid"], v["bus_ip"].rsplit(".", 1)[1]) for c, v in planlib.derive(self.plan(*ids))["cells"].items()}

    def test_premier_deploiement_dans_l_ordre_du_plan(self):
        self.assertEqual(self.slots("direction", "equipes", "perso"),
                         {"direction": (10001, "10"), "equipes": (10002, "11"), "perso": (10003, "12")})

    def test_retirer_ou_deplacer_une_cellule_ne_decale_personne(self):
        self.deploy("direction", "equipes", "perso")
        self.assertEqual(self.slots("direction", "perso"), {"direction": (10001, "10"), "perso": (10003, "12")})
        self.assertEqual(self.slots("perso", "direction", "equipes")["perso"], (10003, "12"))

    def test_installation_2_1_reprise_sans_registre(self):
        self.deploy("direction", "equipes", "perso", registre=False)
        self.assertFalse(os.path.exists(planlib.REGISTRY))
        self.assertEqual(self.slots("direction", "perso"), {"direction": (10001, "10"), "perso": (10003, "12")})
        self.cli("cells-register", self.path)
        with open(planlib.REGISTRY, encoding="utf-8") as fh:
            self.assertEqual(json.load(fh)["perso"], {"uid": 10003, "bus_ip": "172.31.20.12"})

    def test_compose_des_modeles_du_kit_relu(self):
        p = self.plan("direction", "equipes")
        want = {c: {"uid": v["uid"], "bus_ip": v["bus_ip"]} for c, v in planlib.derive(p)["cells"].items()}
        for modele in ("generic", "hostinger"):
            for cid in want:
                os.makedirs(os.path.join(self.cells, cid), exist_ok=True)
                texte = self.cli("render", self.path, os.path.join(ROOT, "kit", "templates", "cell", f"compose.{modele}.yml"),
                                 "--cell", cid, "--var", "CELL_IMAGE=x", "--var", "BASE_ENTRYPOINT=x")
                with open(os.path.join(self.cells, cid, "docker-compose.yml"), "w", encoding="utf-8") as fh:
                    fh.write(texte)
            self.assertEqual(planlib.known_cells(), want)

    def test_compose_2_1_deja_renumerote_le_proprietaire_des_donnees_tranche(self):
        self.compose("perso", 10002, "172.31.20.11")  # réécrit par un deploy 2.1.x après le retrait d'« equipes »
        self.owners["perso"] = 10003
        self.assertEqual(self.slots("direction", "perso")["perso"], (10003, "12"))
        self.owners["perso"] = 0                      # propriétaire hors plage : le compose fait foi
        self.assertEqual(self.slots("direction", "perso")["perso"], (10002, "11"))

    def test_nouvelle_cellule_premier_numero_libre(self):
        self.deploy("direction", "equipes", "perso")
        # Dossier d'« equipes » encore là : son numéro reste pris.
        self.assertEqual(self.slots("direction", "perso", "labo")["labo"], (10004, "13"))
        # Mise à l'écart par « retire » : toujours pris tant que ce dossier existe.
        ecart = os.path.join(self.tmp, "docker", "_retires", "equipes")
        self.plan("direction", "perso")
        self.cli("cells-retire", self.path, "equipes", ecart)
        os.makedirs(os.path.dirname(ecart))
        os.rename(os.path.join(self.cells, "equipes"), ecart)
        self.assertEqual(self.slots("direction", "perso", "labo")["labo"], (10004, "13"))
        # Dossier disparu : numéro de nouveau libre.
        shutil.rmtree(ecart)
        self.assertEqual(self.slots("direction", "perso", "labo")["labo"], (10002, "11"))

    def test_changement_de_reseau_garde_le_numero(self):
        self.deploy("direction", "equipes")
        p = self.plan("equipes", "direction")
        p["network"]["bus_subnet"] = "172.31.40.0/24"
        self.assertEqual(planlib.derive(p)["cells"]["equipes"]["bus_ip"], "172.31.40.11")
        self.assertEqual(planlib.derive(p)["cells"]["equipes"]["uid"], 10002)

    def test_registre_illisible_message_clair(self):
        with open(planlib.REGISTRY, "w", encoding="utf-8") as fh:
            fh.write("{pas du json")
        with self.assertRaisesRegex(planlib.PlanError, "registre des cellules illisible"):
            self.slots("direction")

    def test_hors_plan(self):
        self.deploy("direction", "equipes")
        os.makedirs(os.path.join(self.cells, "direction", "data", "profiles", "ancien"))
        os.makedirs(os.path.join(self.cells, "direction", "data", "profiles", ".cache"))
        os.makedirs(os.path.join(self.cells, "_shared", "org"))
        self.plan("direction")
        self.assertEqual(self.cli("unplanned", self.path).splitlines(), ["cellule equipes", "agent ancien direction"])
        self.plan("direction", "equipes")
        self.assertEqual(self.cli("unplanned", self.path).splitlines(), ["agent ancien direction"])


if __name__ == "__main__":
    unittest.main()
