"""Tests du plan : validation, valeurs dérivées, rendu des modèles, organisation et SOUL."""
import copy
import json
import os
import re
import subprocess
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "kit", "lib"))
import plan as planlib  # noqa: E402

FIX = os.path.join(ROOT, "tests", "fixtures")
TPL = os.path.join(ROOT, "kit", "templates")


def load(name):
    return planlib.load(os.path.join(FIX, name))


class Validation(unittest.TestCase):
    def test_fixtures_valides(self):
        for name in ("plan-deux-cellules.json", "plan-une-cellule.json", "plan-wsl.json", "plan-wsl-hostinger.json",
                     "plan-wsl-sans-domaine.json"):
            self.assertEqual(planlib.validate(load(name)), [], name)

    def assertInvalid(self, p, fragment):
        errs = planlib.validate(p)
        self.assertTrue(any(fragment in e for e in errs), f"{fragment!r} absent de {errs}")

    def test_deux_maitres(self):
        p = load("plan-une-cellule.json")
        p["agents"][1]["role"] = "maitre"
        p["agents"][1]["reports_to"] = None
        self.assertInvalid(p, "exactement un agent maître")

    def test_equipier_hors_cellule_du_cadre(self):
        p = load("plan-deux-cellules.json")
        next(a for a in p["agents"] if a["id"] == "redacteur")["cell"] = "direction"
        self.assertInvalid(p, "cellule de son cadre")

    def test_profil_unique_sur_le_serveur(self):
        p = load("plan-deux-cellules.json")
        p["agents"][1]["profile"] = "veille"   # securite (direction) renommé comme le cadre de equipes
        self.assertInvalid(p, "unique sur tout le serveur")

    def test_profil_invalide(self):
        p = load("plan-une-cellule.json")
        p["agents"][1]["profile"] = "mon-cadre"
        self.assertInvalid(p, "profil")
        p["agents"][1]["profile"] = "default"
        self.assertInvalid(p, "profil")

    def test_saut_de_ligne_final_refuse(self):
        p = load("plan-une-cellule.json")
        p["timezone"] = "Europe/Paris\n"
        self.assertInvalid(p, "timezone")
        p = load("plan-une-cellule.json")
        p["agents"][1]["profile"] += "\n"
        self.assertInvalid(p, "profil")

    def test_statut_inconnu_refuse(self):
        p = load("plan-une-cellule.json")
        p["agents"][1]["status"] = "sleeping"
        self.assertEqual(planlib.validate(p), [])
        p["agents"][1]["status"] = "actif, bot: true"
        self.assertInvalid(p, "status")

    def test_latest_refuse_hors_hostinger(self):
        p = load("plan-une-cellule.json")
        p["hermes"]["tag"] = "latest"
        self.assertInvalid(p, "hermes.tag")

    def test_sous_reseaux_qui_se_chevauchent(self):
        p = load("plan-deux-cellules.json")
        p["cells"][1]["subnet"] = "172.31.1.128/25"
        self.assertInvalid(p, "chevauchent")
        p = load("plan-deux-cellules.json")
        p["cells"][0]["subnet"] = "172.31.20.0/24"  # = réseau du cockpit
        self.assertInvalid(p, "chevauchent")

    def test_install_traefik_exige_email(self):
        p = load("plan-une-cellule.json")
        del p["acme_email"]
        self.assertInvalid(p, "acme_email")

    def test_modele_obligatoire(self):
        p = load("plan-une-cellule.json")
        del p["agents"][0]["model"]
        self.assertInvalid(p, "model.provider")

    def test_injections_refusees(self):
        cas = [
            (("timezone",), "UTC\n    privileged: true", "timezone"),
            (("paperclip", "mem_limit_mb"), "a[$(id)]", "paperclip.mem_limit_mb"),
            (("traefik", "version"), "v3.7.23\n  privileged: true", "traefik.version"),
            (("traefik", "entrypoint"), "websecure,web", "traefik.entrypoint"),
            (("network", "bus_name"), "bus\nx: y", "network.bus_name"),
        ]
        for path, value, frag in cas:
            p = load("plan-deux-cellules.json")
            tgt = p
            for k in path[:-1]:
                tgt = tgt.setdefault(k, {})
            tgt[path[-1]] = value
            self.assertInvalid(p, frag)
        p = load("plan-deux-cellules.json")
        p["cells"][0]["color"] = "#fff\nx"
        self.assertInvalid(p, "color")
        p = load("plan-deux-cellules.json")
        p["cells"][0]["label"] = "A: b"
        self.assertInvalid(p, "label")
        p = load("plan-deux-cellules.json")
        p["agents"][0]["model"]["model"] = "x y; rm"
        self.assertInvalid(p, "model.model")

    def test_reseaux_dangereux(self):
        for bad in ("10.0.0.0/8", "127.0.0.0/24", "169.254.1.0/24", "8.8.8.0/24", "172.31.1.0/30"):
            p = load("plan-une-cellule.json")
            p["cells"][0]["subnet"] = bad
            self.assertInvalid(p, "RFC 1918")

    def test_render_refuse_valeur_piegee(self):
        p = load("plan-une-cellule.json")
        with self.assertRaises(planlib.PlanError):
            planlib.render(p, os.path.join(TPL, "cell", "compose.generic.yml"), "organisation",
                           ["CELL_IMAGE=x:y\n    privileged: true"])

    def test_sans_domaine_telegram_seul(self):
        # Tout hébergeur, sans nom de domaine : agents sur Telegram seulement (traefik.mode « none »).
        p = load("plan-une-cellule.json")
        del p["base_domain"]
        p["traefik"] = {"mode": "none"}
        p["cockpit"] = {"enabled": False}
        self.assertEqual(planlib.validate(planlib.normalize(p)), [])
        p["cockpit"] = {"enabled": True, "hostname": "cockpit", "native_hostname": "natif"}
        self.assertInvalid(p, "cockpit et Paperclip passent par HTTPS")
        p = load("plan-une-cellule.json")
        del p["base_domain"]
        self.assertInvalid(p, "base_domain")  # Traefik installé : un domaine reste obligatoire

    def test_version_hermes_par_defaut(self):
        self.assertEqual(load("plan-une-cellule.json")["hermes"]["tag"], "v1.0.8")

    def test_organisation_1x_sans_paperclip(self):
        org = {"agents": [
            {"id": "maitre", "kind": "hermes", "role": "maitre", "reports_to": None},
            {"id": "pc-ceo", "kind": "paperclip", "role": "paperclip", "paperclip_id": "abc", "reports_to": "maitre"},
            {"id": "veille", "kind": "hermes", "role": "cadre", "reports_to": "maitre", "paperclip_id": None}],
            "teams": [{"id": "veille", "lead": "veille", "members": ["pc-ceo"]}]}
        org, removed, fields = planlib.org_strip_paperclip(org)
        self.assertEqual(removed, ["pc-ceo"])
        self.assertEqual(fields, 1)  # celui de « veille » ; l'agent retiré ne compte pas
        self.assertEqual([a["id"] for a in org["agents"]], ["maitre", "veille"])
        self.assertNotIn("paperclip_id", org["agents"][1])
        self.assertEqual(org["teams"][0]["members"], [])
        with self.assertRaises(ValueError):
            planlib.org_strip_paperclip({"agents": [{"id": "pc", "kind": "paperclip"}, {"id": "x", "kind": "hermes", "reports_to": "pc"}]})

    def test_paperclip_facultatif(self):
        # Paperclip est une option : absent du plan = désactivé ; activé = sous-domaine valide exigé.
        p = planlib.normalize(load("plan-une-cellule.json"))
        self.assertEqual(p["paperclip"], {"enabled": False})
        p["paperclip"] = {"enabled": True, "hostname": "paperclip-a1b2", "mem_limit_mb": 1600}
        self.assertEqual(planlib.validate(p), [])
        p["paperclip"]["hostname"] = "pas un nom"
        self.assertInvalid(p, "paperclip.hostname")

    def test_cadre_rend_compte_au_maitre(self):
        p = load("plan-une-cellule.json")
        p["agents"][1]["reports_to"] = "redac"
        self.assertInvalid(p, "un cadre rend compte au maître")


class Derive(unittest.TestCase):
    def test_equipes_et_peers(self):
        d = planlib.derive(load("plan-deux-cellules.json"))
        self.assertEqual(d["teams"], [{"id": "veille", "lead": "veille", "members": ["redacteur"]}])
        self.assertTrue(d["needs_agent_bus"])
        self.assertEqual(d["api_server_cells"], ["direction", "equipes"])
        pairs = {(x["caller_profile"], x["peer_name"]) for x in d["peers"]}
        # Un pair par profil cible (chaque profil a sa propre clé) : maître -> chaque cadre distant, cadre -> maître.
        self.assertEqual(pairs, {("maitre", "veille"), ("maitre", "contenu"), ("veille", "maitre"), ("contenu", "maitre")})
        for x in d["peers"]:
            self.assertEqual(x["url"], f"http://hermes-{x['target_cell']}:8642/p/{x['target_profile']}")
        self.assertEqual({(t["cell"], t["profile"]) for t in d["api_targets"]},
                         {("equipes", "veille"), ("equipes", "contenu"), ("direction", "maitre")})

    def test_une_cellule_sans_peer(self):
        d = planlib.derive(load("plan-une-cellule.json"))
        self.assertFalse(d["needs_agent_bus"])
        self.assertEqual(d["peers"], [])
        self.assertEqual(d["cells"]["organisation"]["uid"], 10001)
        self.assertEqual(d["cells"]["organisation"]["bus_ip"], "172.31.20.10")
        self.assertEqual(d["cells"]["organisation"]["label"], "ORGANISATION")

    def test_ips_du_bus_distinctes(self):
        d = planlib.derive(load("plan-deux-cellules.json"))
        ips = [c["bus_ip"] for c in d["cells"].values()]
        self.assertEqual(len(set(ips)), len(ips))
        self.assertNotIn("172.31.20.9", ips)  # réservée à Paperclip


class Rendu(unittest.TestCase):
    def test_compose_sans_trou(self):
        for name, tpl in (("plan-deux-cellules.json", "compose.hostinger.yml"), ("plan-une-cellule.json", "compose.generic.yml")):
            p = load(name)
            cell = p["cells"][0]["id"]
            out = planlib.render(p, os.path.join(TPL, "cell", tpl), cell,
                                 ["CELL_IMAGE=ottho-hermes-cell:abc", "BASE_ENTRYPOINT=/entrypoint.sh"])
            self.assertNotIn("@@", out)
            self.assertIn(f"container_name: hermes-{cell}", out)
            self.assertNotIn("ports:", out)  # jamais de port publié

    def test_valeur_manquante_refusee(self):
        p = load("plan-une-cellule.json")
        with self.assertRaises(planlib.PlanError):
            planlib.render(p, os.path.join(TPL, "cell", "compose.generic.yml"), "organisation")  # CELL_IMAGE absent

    def test_yaml_compose_valide(self):
        import yaml
        p = load("plan-deux-cellules.json")
        for tpl in ("compose.hostinger.yml", "compose.generic.yml"):
            doc = yaml.safe_load(planlib.render(p, os.path.join(TPL, "cell", tpl), "equipes",
                                                ["CELL_IMAGE=x:y", "BASE_ENTRYPOINT=/entrypoint.sh"]))
            svc = doc["services"]["hermes"]
            if tpl == "compose.hostinger.yml":
                # Image Hostinger : uid de la cellule posé avant l'entrée de l'image (conteneur recréé).
                self.assertEqual(svc["entrypoint"], ["/usr/local/sbin/ottho-uid-first", "/entrypoint.sh"])
            self.assertEqual(svc["networks"]["cockpit-bus"]["ipv4_address"], "172.31.20.11")
            self.assertIn("no-new-privileges:true", svc["security_opt"])
            self.assertNotIn("/var/run/docker.sock", json.dumps(svc))

    def test_paperclip_et_traefik(self):
        import yaml
        p = load("plan-deux-cellules.json")
        out = planlib.render(p, os.path.join(TPL, "paperclip", "docker-compose.yml"), None, [
            "PAPERCLIP_IMAGE=ghcr.io/hostinger/hvps-paperclip@sha256:abc", "PAPERCLIP_HOST=paperclip-a1b2.srv123456.hstgr.cloud",
            "PAPERCLIP_BUS_IP=172.31.20.9", "PAPERCLIP_MEM=1600m", "PAPERCLIP_MEMSWAP=2200m",
            "TRAEFIK_ENTRYPOINT=websecure", "TRAEFIK_CERTRESOLVER=letsencrypt"])
        doc = yaml.safe_load(out)
        self.assertNotIn("ports", doc["services"]["paperclip"])
        out = planlib.render(p, os.path.join(TPL, "traefik", "docker-compose.yml"), None, ["TRAEFIK_VERSION=v3.7.23"])
        self.assertIn("traefik:v3.7.23", out)
        self.assertNotIn("api.insecure=true", out)


class Organisation(unittest.TestCase):
    def test_org_yaml_lisible_par_le_hook(self):
        import yaml
        p = load("plan-deux-cellules.json")
        org = yaml.safe_load(planlib.org_yaml(p))
        self.assertEqual(org["version"], 1)
        roles = {a["id"]: a["role"] for a in org["agents"]}
        self.assertEqual(roles["maitre"], "maitre")
        self.assertEqual(roles["direction-default"], "systeme")
        self.assertEqual(org["teams"][0]["members"], ["redacteur"])
        self.assertEqual(org["cells"]["equipes"]["label"], "ÉQUIPES")

    def test_soul(self):
        p = load("plan-deux-cellules.json")
        m = planlib.soul(p, "maitre", os.path.join(TPL, "souls"))
        self.assertNotIn("@@", m)
        self.assertIn("Camille", m)
        self.assertIn("hermes peer dm veille", m)               # cadre d'une autre cellule
        self.assertIn("Kanban de la cellule DIRECTION", m)       # cadre de la même cellule
        e = planlib.soul(p, "redacteur", os.path.join(TPL, "souls"))
        self.assertIn("Veille", e)
        c = planlib.soul(p, "veille", os.path.join(TPL, "souls"))
        self.assertIn("hermes peer dm maitre", c)
        self.assertIn("[cadre:veille]", c)


class Cli(unittest.TestCase):
    def test_get_et_validate(self):
        f = os.path.join(FIX, "plan-deux-cellules.json")
        run = lambda *a: subprocess.run([sys.executable, os.path.join(ROOT, "kit", "lib", "plan.py"), *a],
                                        capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(run("validate", f).stdout.strip(), "ok")
        self.assertEqual(run("get", f, "d.cells.equipes.uid").stdout.strip(), "10002")
        self.assertEqual(run("get", f, "network.bus_name").stdout.strip(), "cockpit-bus")
        self.assertEqual(run("get", f, "d.needs_agent_bus").stdout.strip(), "true")
        self.assertNotEqual(run("get", f, "inexistant.x").returncode, 0)


if __name__ == "__main__":
    unittest.main()
