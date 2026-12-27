"""Applique les réglages du kit à un config.yaml Hermes. Exécuté DANS une cellule par le Python de Hermes :
  docker exec -i -u hermes hermes-<cellule> /opt/hermes/.venv/bin/python - '<json>' < hermes_profile.py

Réglages fusionnés (le reste du fichier est conservé) :
- modèle (provider, default) ;
- garde-fous : approvals smart, cron/single_query/unattended en deny, liste deny commune (les motifs
  ajoutés à la main restent, ceux abandonnés par le kit sont retirés), politique smart propre au rôle,
  masquage des secrets ;
- hook pre_tool_call de périmètre (fail_closed) et sa liste d'autorisation ;
- multiplexage des profils dans une seule gateway (configuration racine de la cellule).
Écriture atomique, sauvegarde config.yaml.bak-ottho avant la première modification.
"""
import json
import os
import shutil
import sys
import tempfile
from datetime import datetime, timezone

import yaml

spec = json.loads(sys.argv[1])
home = "/opt/data" if spec.get("root") else f"/opt/data/profiles/{spec['profile']}"
path = os.path.join(home, "config.yaml")
if not os.path.isdir(home):
    sys.exit(f"profil absent : {home}")

cfg = {}
if os.path.exists(path):
    with open(path, encoding="utf-8") as fh:
        cfg = yaml.safe_load(fh) or {}
    backup = path + ".bak-ottho"
    if not os.path.exists(backup):
        shutil.copy2(path, backup)


def section(name):
    val = cfg.get(name)
    if not isinstance(val, dict):
        val = {}
        cfg[name] = val
    return val


model = spec.get("model")
if model:
    m = section("model")
    m["provider"] = model["provider"]
    m["default"] = model["model"]
    if model.get("base_url"):
        m["base_url"] = model["base_url"]

ap = section("approvals")
ap["mode"] = "smart"
ap["cron_mode"] = spec.get("cron_mode", "deny")
ap["single_query_mode"] = "deny"
ap["unattended_mode"] = "deny"
if spec.get("smart_policy"):
    ap["smart_policy"] = spec["smart_policy"]
deny = [d for d in (ap.get("deny") or []) if isinstance(d, str) and d not in spec.get("deny_retired", [])]
for d in spec.get("deny", []):
    if d not in deny:
        deny.append(d)
ap["deny"] = deny

sec = section("security")
sec["redact_secrets"] = True

if spec.get("multiplex"):
    section("gateway")["multiplex_profiles"] = True

hook_cmd = spec.get("hook_command")
if hook_cmd:
    hooks = section("hooks")
    pre = [h for h in (hooks.get("pre_tool_call") or []) if isinstance(h, dict) and h.get("command") != hook_cmd]
    pre.insert(0, {
        "command": hook_cmd,
        "matcher": "^(write_file|patch|terminal|execute_code|process_manage)$",
        "timeout": 15,
        "fail_closed": True,
    })
    hooks["pre_tool_call"] = pre
    # Autorisation du hook (consentement de première utilisation), liée à la date du script.
    script = hook_cmd.split()[-1]
    mtime = datetime.fromtimestamp(os.stat(script).st_mtime, timezone.utc).isoformat().replace("+00:00", "Z")
    allow_path = os.path.join(home, "shell-hooks-allowlist.json")
    allow = {"approvals": []}
    if os.path.exists(allow_path):
        with open(allow_path, encoding="utf-8") as fh:
            allow = json.load(fh) or {"approvals": []}
    approvals = [a for a in allow.get("approvals", []) if not (a.get("command") == hook_cmd and a.get("event") == "pre_tool_call")]
    approvals.append({
        "approved_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "command": hook_cmd,
        "event": "pre_tool_call",
        "script_mtime_at_approval": mtime,
    })
    allow["approvals"] = approvals
    fd, tmp = tempfile.mkstemp(dir=home, prefix=".allow.")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(allow, fh, indent=2)
    os.chmod(tmp, 0o600)
    os.replace(tmp, allow_path)

fd, tmp = tempfile.mkstemp(dir=home, prefix=".config.")
with os.fdopen(fd, "w", encoding="utf-8") as fh:
    yaml.safe_dump(cfg, fh, sort_keys=False, allow_unicode=True, default_flow_style=False, width=4096)
os.chmod(tmp, 0o600)
os.replace(tmp, path)
print(f"ok {path}")
