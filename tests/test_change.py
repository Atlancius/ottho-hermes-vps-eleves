"""Tests du contrôle hors ligne des plans de changement (scripts/validate_change.py)."""
import copy
import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import validate_change as vc  # noqa: E402

NOW = datetime(2026, 10, 22, 14, 10, tzinfo=timezone.utc)
BASE = {
    "objective": "Ajouter l'équipier Rédacteur sous le cadre Veille",
    "target": {"host": "mon-vps", "environment": "production"},
    "observed_at": "2026-10-22T14:05:00Z",
    "expected_fingerprint": "a" * 64,
    "evidence": ["status du 22/10 14:04 UTC"],
    "diff": "plan.json : ajout de l'agent redacteur",
    "backup": {"reference": "instantané hPanel du 22/10", "restore_procedure": "hPanel, restaurer l'instantané", "restore_verified": False},
    "checks": ["verify sans échec"],
    "stop_conditions": ["cellule unhealthy après 3 minutes"],
    "rollback": "plan précédent puis deploy --only equipes",
    "authorization": {"by": "la personne", "scope": "deploy de la cellule equipes"},
    "operations": [{"action": "deploy --only equipes", "resource": "cellule equipes"}],
}


def plan(**changes):
    p = copy.deepcopy(BASE)
    p.update(changes)
    return p


class Change(unittest.TestCase):
    def test_plan_complet(self):
        self.assertEqual(vc.check(plan(), NOW), [])

    def test_plan_trop_ancien(self):
        errs = vc.check(plan(observed_at=(NOW - timedelta(minutes=16)).isoformat()), NOW)
        self.assertTrue(any("15 minutes" in e for e in errs))

    def test_date_sans_fuseau_ou_future(self):
        self.assertTrue(vc.check(plan(observed_at="2026-10-22T14:05:00"), NOW))
        self.assertTrue(vc.check(plan(observed_at="2026-10-22T14:30:00Z"), NOW))

    def test_valeurs_de_remplissage(self):
        self.assertTrue(vc.check(plan(objective="TODO"), NOW))
        self.assertTrue(vc.check(plan(expected_fingerprint="<sha256>"), NOW))
        self.assertTrue(vc.check(plan(checks=[]), NOW))

    def test_chevrons_ordinaires_acceptes(self):
        self.assertEqual(vc.check(plan(diff="Hermes v1.0.6 -> v1.0.8", checks=["RAM disponible > 4 Go", "latence < 2 s"]), NOW), [])
        self.assertTrue(vc.check(plan(rollback="revenir à <version précédente>"), NOW))

    def test_environnement(self):
        self.assertTrue(vc.check(plan(target={"host": "mon-vps", "environment": "prod"}), NOW))

    def test_operation_a_risque_sans_restauration_verifiee(self):
        risky = plan(operations=[{"action": "security --close-others", "resource": "pare-feu UFW"}])
        self.assertTrue(any("à risque" in e for e in vc.check(risky, NOW)))
        risky["backup"]["restore_verified"] = True
        self.assertEqual(vc.check(risky, NOW), [])

    def test_cli_n_affiche_aucune_valeur(self):
        p = plan(objective="secret-123 TODO", observed_at="mauvaise date")
        fd, path = tempfile.mkstemp(suffix=".json")
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(p, fh)
        try:
            out = subprocess.run([sys.executable, os.path.join(ROOT, "scripts", "validate_change.py"), path],
                                 capture_output=True, text=True, encoding="utf-8")
        finally:
            os.unlink(path)
        self.assertEqual(out.returncode, 2)
        self.assertIn("REFUS", out.stdout)
        self.assertNotIn("secret-123", out.stdout)


if __name__ == "__main__":
    unittest.main()
