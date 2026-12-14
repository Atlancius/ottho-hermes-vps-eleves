"""verify : une gateway encore « starting » juste après deploy est relue avant de conclure (ERR-040 du pack Academy)."""
import importlib.util
import json
import os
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


if __name__ == "__main__":
    unittest.main()
