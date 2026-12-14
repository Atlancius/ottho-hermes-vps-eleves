#!/usr/bin/env python3
"""cells.json du cockpit : adresse du dashboard interne de chaque cellule et ses identifiants d'accès.

Usage (root, sur le serveur) : cockpit_cells.py <plan.json> <dossier des cellules>  -> JSON sur stdout.
Les identifiants viennent des fichiers .env.dashboard (root, 600) : jamais affichés, jamais en argument.

- Hermes >= 1.0 : `token` = jeton de déploiement de la cellule (HERMES_DASHBOARD_SESSION_TOKEN, généré par
  `deploy`). C'est le seul accès machine accepté à la fois par le dashboard autonome (image officielle) et par
  la Webapp de la gateway (image Hostinger) ; les jetons signés du fournisseur `basic` y sont refusés.
- Hermes < 1.0 : `key_hex` = secret de signature des jetons du fournisseur `basic` (voir
  cockpit/apps/gateway/src/cells.ts, mintCellToken).
La version de chaque cellule est lue dans son conteneur : `deploy` relance ce script si le cockpit est installé.
"""
import base64
import json
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import plan as planlib  # noqa: E402

TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{32,256}$")


def decode_secret(raw):
    """Même décodage que Hermes : base64, puis hexadécimal, puis texte brut."""
    for decoder in (base64.b64decode, bytes.fromhex):
        try:
            k = decoder(raw)
            if len(k) >= 16:
                return k
        except (ValueError, TypeError):
            pass
    return raw.encode("utf-8")


def hermes_major(container):
    """Version majeure de Hermes dans la cellule (None si illisible)."""
    try:
        out = subprocess.run(["docker", "exec", container, "hermes", "--version"],
                             capture_output=True, text=True, timeout=90).stdout
    except (OSError, subprocess.TimeoutExpired):
        out = ""
    m = re.search(r"\bv?(\d+)\.(\d+)\.(\d+)", out)
    return int(m.group(1)) if m else None


def read_env(path):
    vals = {}
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, encoding="utf-8") as fh:
        for line in fh:
            k, _, v = line.rstrip("\n").partition("=")
            vals[k] = v
    return vals


def cell_entry(c, vals, major):
    entry = {
        "url": f"http://{c['bus_ip']}:4860",
        "username": vals["HERMES_DASHBOARD_BASIC_AUTH_USERNAME"],
        "key_hex": decode_secret(vals["HERMES_DASHBOARD_BASIC_AUTH_SECRET"]).hex(),
        "label": c["label"], "color": c["color"], "container": c["container"],
    }
    token = vals.get("HERMES_DASHBOARD_SESSION_TOKEN", "")
    if (major is None or major >= 1) and TOKEN_RE.match(token):
        entry["token"] = token
    return entry


def main(argv):
    p = planlib.load(argv[1])
    d = planlib.derive(p)
    out = {}
    for cid, c in d["cells"].items():
        vals = read_env(os.path.join(argv[2], cid, ".env.dashboard"))
        out[cid] = cell_entry(c, vals, hermes_major(c["container"]))
    print(json.dumps(out, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
