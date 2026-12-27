"""Contrôle hors ligne d'un plan de changement (skill « changement »).

N'exécute rien, ne se connecte à rien, ne vaut ni accord ni preuve : il vérifie seulement
que le plan est complet, récent et cohérent. Usage :
    python scripts/validate_change.py .ottho-hermes/changements/<plan>.json
Sortie 0 = STRUCTURE_OK ; sortie 2 = refus, avec la liste des champs à corriger (jamais leur valeur).
"""
import json
import re
import sys
from datetime import datetime, timezone

MAX_AGE_S = 15 * 60
MAX_FUTURE_S = 60
PLACEHOLDERS = {"todo", "tbd", "à compléter", "a completer", "exemple", "example", "placeholder", "xxx", "..."}
RISKY = re.compile(r"pare-feu|firewall|ufw|ssh|supprim|delete|remove|\brm\b|purge|prune|restaur|restore|recr[ée]|recreate|reinstall|réinstall", re.I)


def filled(value):
    if not isinstance(value, str):
        return False
    v = value.strip()
    return bool(v) and v.lower() not in PLACEHOLDERS and not re.search(r"<[^\s<>][^<>]*>", v)


def check(plan, now=None):
    """Renvoie la liste des problèmes (vide = structure correcte)."""
    now = now or datetime.now(timezone.utc)
    errs = []
    if not isinstance(plan, dict):
        return ["le plan doit être un objet JSON"]
    for key in ("objective", "diff", "rollback"):
        if not filled(plan.get(key)):
            errs.append(f"{key} : texte à renseigner")
    fp = plan.get("expected_fingerprint")
    if not (isinstance(fp, str) and re.fullmatch(r"[0-9a-f]{64}", fp)):
        errs.append("expected_fingerprint : empreinte sha256 attendue (64 caractères hexadécimaux)")
    target = plan.get("target")
    if not isinstance(target, dict) or not filled(target.get("host")):
        errs.append("target.host : hôte à renseigner")
    elif target.get("environment") not in ("test", "production"):
        errs.append("target.environment : « test » ou « production »")
    observed = plan.get("observed_at")
    try:
        ts = datetime.fromisoformat(str(observed).replace("Z", "+00:00"))
        if ts.tzinfo is None:
            errs.append("observed_at : fuseau horaire manquant")
        else:
            age = (now - ts).total_seconds()
            if age > MAX_AGE_S:
                errs.append("observed_at : mesure de plus de 15 minutes, à refaire")
            elif age < -MAX_FUTURE_S:
                errs.append("observed_at : date dans le futur")
    except ValueError:
        errs.append("observed_at : date ISO 8601 attendue (ex. 2026-10-22T14:05:00Z)")
    for key in ("evidence", "checks", "stop_conditions"):
        items = plan.get(key)
        if not (isinstance(items, list) and items and all(filled(x) for x in items)):
            errs.append(f"{key} : liste non vide de textes")
    backup = plan.get("backup")
    if not isinstance(backup, dict) or not filled(backup.get("reference")) or not filled(backup.get("restore_procedure")):
        errs.append("backup : reference et restore_procedure à renseigner")
    elif not isinstance(backup.get("restore_verified"), bool):
        errs.append("backup.restore_verified : true ou false")
    auth = plan.get("authorization")
    if not isinstance(auth, dict) or not filled(auth.get("by")) or not filled(auth.get("scope")):
        errs.append("authorization : by et scope à renseigner")
    ops = plan.get("operations")
    if not (isinstance(ops, list) and ops and all(isinstance(o, dict) and filled(o.get("action")) and filled(o.get("resource")) for o in ops)):
        errs.append("operations : liste non vide d'objets {action, resource}")
    elif isinstance(backup, dict) and backup.get("restore_verified") is not True:
        if any(RISKY.search(f"{o['action']} {o['resource']}") for o in ops):
            errs.append("operations : opération à risque (pare-feu, SSH, suppression, restauration, recréation) sans restauration vérifiée")
    return errs


def main(argv):
    if len(argv) != 2:
        print("usage : validate_change.py <plan.json>", file=sys.stderr)
        return 2
    try:
        with open(argv[1], encoding="utf-8") as fh:
            plan = json.load(fh)
    except (OSError, ValueError):
        print("REFUS : plan illisible (JSON invalide ou fichier absent)")
        return 2
    errs = check(plan)
    if errs:
        print("REFUS :")
        for e in errs:
            print(f"- {e}")
        return 2
    print("STRUCTURE_OK : plan complet et récent. Ce n'est ni un accord ni une preuve ; rien n'a été exécuté.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
