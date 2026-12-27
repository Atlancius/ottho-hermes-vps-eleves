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

usage() { awk 'NR > 1 && !/^#/ {exit} NR > 1 {sub(/^# ?/, ""); print}' "$0"; }
case "${1:-help}" in help|-h|--help) usage; exit 0 ;; esac

PLUGIN_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE=".ottho-hermes/state.json"

# Python 3.8 ou plus : le premier qui répond vraiment. Sous Windows, « python3 » peut n'être que le raccourci vers le
# Microsoft Store (présent, mais il ne lance rien) et « py -3 » le seul lanceur installé.
PY=()
for name in python3 python py; do
  try=("$name"); [ "$name" = py ] && try=(py -3)
  if "${try[@]}" -c 'import sys; sys.exit(sys.version_info < (3, 8))' </dev/null >/dev/null 2>&1; then PY=("${try[@]}"); break; fi
done
if [ ${#PY[@]} -eq 0 ]; then
  echo "Python 3.8 ou plus est requis sur cet ordinateur : https://www.python.org/downloads/ (Windows : coche « Add python.exe to PATH » ; macOS : aussi « xcode-select --install » ; Linux : paquet python3). Ouvre ensuite un nouveau terminal." >&2
  exit 2
fi
# « command » : sinon le lanceur Windows « py » appellerait cette fonction, du même nom. UTF-8 : accents et flèches.
py() { PYTHONUTF8=1 PYTHONIOENCODING=utf-8 command "${PY[@]}" "$@"; }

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
SUDO="sudo -n" SHOWN="sudo ottho-hermes"
[ "$(target_field user_is_root)" = "True" ] && SUDO="" SHOWN="/usr/local/sbin/ottho-hermes"

SSH=ssh
if [ "$MODE" != local ]; then
  # L'hôte vient d'un fichier : « -oProxyCommand=… » serait lu par ssh comme une option, et un « ; » partirait dans la
  # commande affichée par « cmd », que la personne colle dans son terminal.
  [ -n "$HOST" ] || { echo "Hôte absent dans $STATE (target.host) : alias SSH ou utilisateur@adresse." >&2; exit 2; }
  host_ok='^(ssh://)?([A-Za-z0-9_][A-Za-z0-9._+-]*@)?[A-Za-z0-9_][A-Za-z0-9._:%-]*$'
  [[ "$HOST" =~ $host_ok ]] || {
    echo "Hôte refusé dans $STATE (target.host) : un alias SSH ou utilisateur@adresse, sans espace ni caractère spécial. Port différent de 22 : ssh://utilisateur@adresse:port, ou un alias dans ~/.ssh/config." >&2; exit 2; }
  # Windows : le ssh de Git ne voit pas l'agent SSH de Windows (clé avec phrase de passe). Si cet agent tient une clé,
  # on prend le ssh de Windows, qui sait lui parler.
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*)
      win_ssh="$(cygpath -S 2>/dev/null || true)/OpenSSH"
      if [ -z "${SSH_AUTH_SOCK:-}" ] && [ -f "$win_ssh/ssh.exe" ] && "$win_ssh/ssh-add.exe" -l >/dev/null 2>&1; then
        SSH="$win_ssh/ssh.exe"
      fi ;;
  esac
fi
# Sans conversion des chemins par Git Bash : « /usr/local/… » désigne un fichier du serveur, pas de Windows.
ssh_target() { MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' "$SSH" -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 -- "$HOST" "$1"; }

remote() { # commande en une chaîne, exécutée sur la cible
  if [ "$MODE" = local ]; then
    bash -c "$1"
  else
    ssh_target "$1"
  fi
}

# Clé privée prévue pour cet hôte mais protégée par une phrase de passe (chemin, ou rien).
locked_key() {
  local f why
  ssh -G -- "$HOST" 2>/dev/null | sed -n 's/^identityfile //p' | while IFS= read -r f; do
    # shellcheck disable=SC2088  # « ~/ » écrit tel quel par ssh -G
    case "$f" in "~/"*) f="$HOME/${f#??}" ;; esac
    [ -f "$f" ] || continue
    why="$(ssh-keygen -y -P '' -f "$f" 2>&1 >/dev/null </dev/null || true)"
    case "$why" in *passphrase*) printf '%s' "$f"; break ;; esac
  done
}

ssh_reason() { # message d'erreur de ssh -> cause probable et suite, en clair
  local key
  case "$1" in
    *"IDENTIFICATION HAS CHANGED"*)
      echo "la clé du serveur a changé depuis la dernière connexion. Normal après une réinstallation du VPS ; sinon, n'insiste pas et préviens l'hébergeur. Après réinstallation : ssh-keygen -R <adresse>, puis une première connexion « ssh $HOST »." ;;
    *"Host key verification failed"*|*"host key is known"*)
      echo "serveur encore inconnu de cet ordinateur. Lance toi-même « ssh $HOST » une fois dans ton terminal, compare l'empreinte affichée avec celle de la console de l'hébergeur, réponds yes, puis relance check." ;;
    *"Permission denied"*|*"Too many authentication failures"*)
      key="$(locked_key || true)"
      if [ -n "$key" ]; then
        echo "clé protégée par une phrase de passe et pas chargée ($key). Charge-la dans l'agent SSH avec ssh-add (voir le skill analyse, étape 2), puis relance check."
      else
        echo "le serveur refuse ta clé. Vérifie l'utilisateur et l'adresse, puis copie ta clé publique sur le serveur (voir le skill analyse, étape 2)."
      fi ;;
    *"Could not resolve hostname"*)
      echo "nom d'hôte inconnu. Vérifie l'alias dans ~/.ssh/config ou l'adresse du serveur." ;;
    *"timed out"*|*"Connection refused"*|*"No route to host"*|*"Network is unreachable"*)
      echo "serveur injoignable. Vérifie l'adresse, le port SSH, que le VPS est démarré, un VPN actif et le pare-feu de l'hébergeur." ;;
    *) echo "connexion par clé impossible." ;;
  esac
}

quote() { local out="" a; for a in "$@"; do out+=" $(printf '%q' "$a")"; done; printf '%s' "${out# }"; }

case "${1:-}" in
  check)
    if [ "$MODE" != local ]; then
      if ! err="$(ssh_target true 2>&1 >/dev/null </dev/null)"; then
        echo "SSH_KO : $HOST : $(ssh_reason "$err")"
        [ -z "$err" ] || printf '%s\n' "$err" | tail -n 3 | sed 's/^/  ssh : /'
        exit 1
      fi
    fi
    remote 'id -u; (sudo -n true 2>/dev/null && echo SUDO_OK) || echo SUDO_KO; command -v python3 >/dev/null && echo PY_OK || echo PY_KO; . /etc/os-release; echo "OS=$PRETTY_NAME"'
    ;;
  upload)
    stamp="$(date +%s)"
    tmp="/tmp/ottho-kit-$stamp"
    # node_modules, builds et données locales du cockpit ne partent jamais. COPYFILE_DISABLE : le tar de macOS
    # ajouterait sinon un fichier « ._nom » à côté de chaque fichier.
    COPYFILE_DISABLE=1 tar -C "$PLUGIN_ROOT" -czf - \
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
      printf '%s %s\n' "$SHOWN" "$(quote "$@")"
    else
      printf 'ssh -t %s %s %s\n' "$HOST" "$SHOWN" "$(quote "$@")"
    fi
    ;;
  *)
    echo "Commande inconnue : $1" >&2
    usage >&2
    exit 2
    ;;
esac
