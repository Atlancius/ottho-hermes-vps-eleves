#!/usr/bin/env bash
# Pont entre l'agent (Claude Code ou Codex, sur ton ordinateur ou sur le VPS) et le kit installé sur le serveur.
# Lit la cible dans .ottho-hermes/state.json (dossier courant). Aucune commande ne transporte de secret.
#
#   vps.sh link                  crée le lanceur .ottho-hermes/vps (même rôle que ce script, chemin fixé)
#   vps.sh plan <action> [plan]  valide ou dérive le plan local (validate, derive, org-yaml, soul <agent>)
#   vps.sh change-check <plan>   contrôle hors ligne d'un plan de changement (n'exécute rien)
#   vps.sh check                 teste l'accès (SSH par clé, sudo sans mot de passe)
#   vps.sh upload                envoie le kit et le cockpit sur le serveur puis les installe (root)
#   vps.sh push-plan             envoie .ottho-hermes/plan.json au serveur (validé là-bas)
#   vps.sh run <commande…>       lance « sudo ottho-hermes <commande…> » sur la cible
#   vps.sh raw <commande…>       lance une commande de lecture brute sur la cible (diagnostic)
#   vps.sh cmd <commande…>       affiche la commande exacte à taper soi-même (secrets, connexions)
set -euo pipefail

PLUGIN_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE=".ottho-hermes/state.json"

if command -v python3 >/dev/null 2>&1 && python3 -c 'import sys; sys.exit(sys.version_info < (3, 8))' 2>/dev/null; then PY=python3
elif command -v python >/dev/null 2>&1; then PY=python
else echo "Python 3 est requis sur cet ordinateur (https://www.python.org/downloads/)." >&2; exit 2; fi
py() { PYTHONUTF8=1 PYTHONIOENCODING=utf-8 "$PY" "$@"; }  # accents et flèches aussi sous Windows

# Sous-commandes locales : aucune cible requise.
case "${1:-}" in
  link)
    mkdir -p .ottho-hermes
    {
      printf '#!/usr/bin/env bash\n'
      printf '# Lanceur Ottho Hermes VPS, régénéré à chaque démarrage du parcours. Ne pas modifier.\n'
      printf 'exec bash %q "$@"\n' "$PLUGIN_ROOT/scripts/vps.sh"
    } > .ottho-hermes/vps
    chmod +x .ottho-hermes/vps 2>/dev/null || true
    echo "LINK_OK $PLUGIN_ROOT"
    exit 0
    ;;
  plan)
    shift
    action="${1:-validate}"; shift || true
    if [ "$action" = soul ]; then
      agent="${1:?agent attendu : vps plan soul <agent>}"
      py "$PLUGIN_ROOT/kit/lib/plan.py" soul "${2:-.ottho-hermes/plan.json}" "$agent" "$PLUGIN_ROOT/kit/templates/souls"
    else
      py "$PLUGIN_ROOT/kit/lib/plan.py" "$action" "${1:-.ottho-hermes/plan.json}"
    fi
    exit $?
    ;;
  change-check)
    py "$PLUGIN_ROOT/scripts/validate_change.py" "${2:?plan attendu : vps change-check <fichier.json>}"
    exit $?
    ;;
esac

target_field() {
  [ -f "$STATE" ] || { echo "Cible inconnue : $STATE absent (relance le parcours : start)." >&2; exit 2; }
  py -c 'import json,sys; t=json.load(open(sys.argv[1])).get("target") or {}; print(t.get(sys.argv[2]) or "")' "$STATE" "$1"
}

MODE="$(target_field mode)"
HOST="$(target_field host)"
SUDO="sudo -n"
[ "$(target_field user_is_root)" = "True" ] && SUDO=""

remote() { # commande en une chaîne, exécutée sur la cible
  if [ "$MODE" = local ]; then
    bash -c "$1"
  else
    ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 "$HOST" "$1"
  fi
}

quote() { local out="" a; for a in "$@"; do out+=" $(printf '%q' "$a")"; done; printf '%s' "${out# }"; }

case "${1:-}" in
  check)
    if [ "$MODE" != local ]; then
      ssh -o BatchMode=yes -o ConnectTimeout=15 "$HOST" true 2>/dev/null \
        || { echo "SSH_KO : connexion par clé impossible vers $HOST"; exit 1; }
    fi
    remote 'id -u; (sudo -n true 2>/dev/null && echo SUDO_OK) || echo SUDO_KO; command -v python3 >/dev/null && echo PY_OK || echo PY_KO; . /etc/os-release; echo "OS=$PRETTY_NAME"'
    ;;
  upload)
    stamp="$(date +%s)"
    tmp="/tmp/ottho-kit-$stamp"
    # node_modules, builds et données locales du cockpit ne partent jamais.
    tar -C "$PLUGIN_ROOT" -czf - \
      --exclude='node_modules' --exclude='dist' --exclude='*.sqlite*' --exclude='.git' --exclude='__pycache__' \
      --exclude='.env' --exclude='.env.*' --exclude='*.pem' --exclude='*.key' --exclude='.ottho-hermes' \
      kit cockpit \
      | remote "mkdir -m 700 $tmp && tar -xzf - -C $tmp && $SUDO bash $tmp/kit/steps/install-kit.sh $tmp"
    ;;
  push-plan)
    [ -f .ottho-hermes/plan.json ] || { echo "Plan local absent (.ottho-hermes/plan.json)." >&2; exit 2; }
    py "$PLUGIN_ROOT/kit/lib/plan.py" validate .ottho-hermes/plan.json
    remote "$SUDO /usr/local/sbin/ottho-hermes plan-set" <.ottho-hermes/plan.json
    ;;
  run)
    shift
    remote "$SUDO /usr/local/sbin/ottho-hermes $(quote "$@")"
    ;;
  raw)
    shift
    remote "$(quote "$@")"
    ;;
  cmd)
    shift
    if [ "$MODE" = local ]; then
      printf 'sudo ottho-hermes %s\n' "$(quote "$@")"
    else
      printf 'ssh -t %s sudo ottho-hermes %s\n' "$HOST" "$(quote "$@")"
    fi
    ;;
  *)
    sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
