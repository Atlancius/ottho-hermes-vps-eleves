"""Documentation pour l'élève et cohérence du dépôt : commandes collables partout, liens, numéros de version."""
import json
import os
import re
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(rel):
    with open(os.path.join(ROOT, *rel.split("/")), encoding="utf-8") as fh:
        return fh.read()


def pages():
    out = ["README.md", "tests/e2e/README.md"]
    for top in ("references", "skills"):
        for folder, _, files in os.walk(os.path.join(ROOT, top)):
            out += [os.path.relpath(os.path.join(folder, f), ROOT).replace(os.sep, "/") for f in files if f.endswith(".md")]
    return sorted(out)


class Documentation(unittest.TestCase):
    def test_blocs_a_coller_sans_enchainement(self):
        """« && » est une erreur de syntaxe dans Windows PowerShell 5.1."""
        for page in pages():
            for bloc in re.findall(r"^[ ]*```(?:bash|powershell)\n(.*?)^[ ]*```", read(page), re.S | re.M):
                self.assertNotIn("&&", bloc, page)

    def test_liens_relatifs_valides(self):
        for page in pages():
            for lien in re.findall(r"\]\((?!https?:|#|mailto:)([^)#\s]+)", read(page)):
                cible = os.path.normpath(os.path.join(ROOT, os.path.dirname(page), lien))
                self.assertTrue(os.path.exists(cible), f"{page} : {lien}")

    def test_pages_sans_trace_de_poste_ni_tiret_long(self):
        for page in pages():
            texte = read(page)
            self.assertIsNone(re.search(r"(?i)/mnt/[a-z]/|\b[a-z]:[\\/](?!\\)\w|\\Users\\", texte), page)
            self.assertIsNone(re.search("[\u2013\u2014]", texte), page)

    def test_commandes_du_serveur_documentees(self):
        cas = re.search(r'^case "\$cmd" in\n(.*?)^esac', read("kit/bin/ottho-hermes"), re.S | re.M).group(1)
        readme = read("README.md")
        aide = read("kit/bin/ottho-hermes").split("<<'EOF'\n", 1)[1].split("\nEOF", 1)[0]
        for nom in ("prepare", "deploy", "retire", "secret", "security", "cockpit", "cockpit-enroll", "cockpit-reset",
                    "verify", "status", "logs"):
            self.assertRegex(cas, rf"(?m)^  {nom}\)")
            self.assertRegex(aide, rf"(?m)^  {nom}\b")
            self.assertIn(f"`{nom}`", readme)


class Versions(unittest.TestCase):
    def test_meme_numero_partout(self):
        market = json.loads(read(".claude-plugin/marketplace.json"))
        numeros = {
            "plugin.json": json.loads(read("plugin.json"))["version"],
            ".claude-plugin/plugin.json": json.loads(read(".claude-plugin/plugin.json"))["version"],
            ".codex-plugin/plugin.json": json.loads(read(".codex-plugin/plugin.json"))["version"],
            "marketplace.json": next(p["version"] for p in market["plugins"] if p["name"] == "ottho-hermes-vps"),
            "kit/VERSION": read("kit/VERSION").strip(),
        }
        self.assertEqual(len(set(numeros.values())), 1, numeros)


if __name__ == "__main__":
    unittest.main()
