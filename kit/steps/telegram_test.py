#!/usr/bin/env python3
"""Vérifie les bots Telegram de l'organisation, sans jamais afficher un jeton.

Pour chaque agent avec bot : jeton présent, valide (getMe), accès réservé (TELEGRAM_ALLOWED_USERS),
plateforme connectée dans la gateway multiplexée de sa cellule. Avec --send : envoie un message de test
à l'humain autorisé (le bot ne répond pas tout seul : il faut lui écrire pour tester l'aller-retour).

Usage : sudo ottho-hermes telegram-test [agent] [--send] [--json]
"""
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

PLAN = os.environ.get("OH_PLAN", "/opt/ottho-hermes/plan.json")
CELLS = "/docker/cells"


def env_of(path):
    vals = {}
    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                m = re.match(r"^([A-Z_][A-Z0-9_]*)=(.*)$", line.rstrip("\n"))
                if m:
                    vals[m.group(1)] = m.group(2).strip().strip("'\"")
    except OSError:
        pass
    return vals


def tg(token, method, params=None):
    url = f"https://api.telegram.org/bot{token}/{method}"
    data = urllib.parse.urlencode(params).encode() if params else None
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data=data), timeout=15) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read())
        except ValueError:
            return {"ok": False, "description": f"HTTP {e.code}"}
    except (urllib.error.URLError, TimeoutError) as e:
        return {"ok": False, "description": f"réseau : {e}"}


def gateway_state(cell):
    try:
        out = subprocess.run(["docker", "exec", f"hermes-{cell}", "cat", "/opt/data/gateway_state.json"],
                             capture_output=True, text=True, timeout=20)
        return json.loads(out.stdout) if out.returncode == 0 else {}
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return {}


def main(argv):
    only = next((a for a in argv if not a.startswith("--")), None)
    send = "--send" in argv
    plan = json.load(open(PLAN, encoding="utf-8"))
    results, states = [], {}
    for a in plan["agents"]:
        if only and a["id"] != only:
            continue
        if not a.get("bot", a.get("role") in ("maitre", "cadre", "perso")):
            continue
        r = {"agent": a["id"], "name": a["name"], "cell": a["cell"], "profile": a["profile"]}
        env = env_of(os.path.join(CELLS, a["cell"], "data", "profiles", a["profile"], ".env"))
        token, users = env.get("TELEGRAM_BOT_TOKEN"), env.get("TELEGRAM_ALLOWED_USERS")
        r["token"] = bool(token)
        r["allowlist"] = bool(users)
        if token:
            me = tg(token, "getMe")
            r["bot"] = "@" + me["result"]["username"] if me.get("ok") else None
            r["token_valid"] = bool(me.get("ok"))
        st = states.setdefault(a["cell"], gateway_state(a["cell"]))
        plat = (st.get("platforms") or {}).get(f"{a['profile']}:telegram") or {}
        r["gateway"] = plat.get("state") or ("non servi" if a["profile"] not in (st.get("served_profiles") or []) else "absent")
        if plat.get("error_code"):
            r["gateway_error"] = plat.get("error_code")
        if send and r.get("token_valid") and users:
            for uid in users.split(","):
                msg = (f"Test d'installation : je suis {a['name']} (profil {a['profile']}, cellule {a['cell']}). "
                       "Réponds-moi un message pour vérifier que je t'entends.")
                sent = tg(token, "sendMessage", {"chat_id": uid.strip(), "text": msg})
                r.setdefault("sent", []).append(bool(sent.get("ok")))
                if not sent.get("ok"):
                    r["send_error"] = "écris d'abord /start au bot depuis ton compte Telegram" \
                        if "chat not found" in str(sent.get("description", "")) else sent.get("description")
        r["ok"] = bool(r.get("token_valid") and r["allowlist"] and r["gateway"] == "connected"
                       and (not send or all(r.get("sent", [False]))))
        results.append(r)
    if "--json" in argv:
        print(json.dumps(results, ensure_ascii=False, indent=2))
    else:
        for r in results:
            mark = "✔" if r["ok"] else "✘"
            detail = []
            if not r["token"]:
                detail.append("jeton absent : sudo ottho-hermes secret telegram " + r["agent"])
            elif not r.get("token_valid"):
                detail.append("jeton refusé par Telegram")
            if not r["allowlist"]:
                detail.append("aucun utilisateur autorisé")
            if r["token"] and r["gateway"] != "connected":
                detail.append(f"gateway : {r['gateway']}" + (f" ({r['gateway_error']})" if r.get("gateway_error") else ""))
            if r.get("send_error"):
                detail.append(r["send_error"])
            print(f" {mark} {r['name']:<24} {r.get('bot') or '':<26} {'; '.join(detail) or 'prêt'}")
        if not results:
            print("Aucun agent avec bot Telegram dans le plan.")
    return 0 if results and all(r["ok"] for r in results) else 1


if __name__ == "__main__":
    if os.geteuid() != 0:
        sys.exit("Lance en root (sudo).")
    sys.exit(main(sys.argv[1:]))
