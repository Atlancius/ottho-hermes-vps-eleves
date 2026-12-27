#!/usr/bin/env bash
# Fonctions communes du kit Ottho Hermes VPS. Sourcé par chaque étape, jamais exécuté seul.
# Règles : aucune valeur secrète n'est affichée ni journalisée ; toute modification d'un fichier
# existant est précédée d'une sauvegarde horodatée ; chaque étape est rejouable (idempotente).

set -Eeuo pipefail
umask 027

OH_ROOT="${OH_ROOT:-/opt/ottho-hermes}"
OH_KIT="${OH_KIT:-$OH_ROOT/kit}"
OH_PLAN="${OH_PLAN:-$OH_ROOT/plan.json}"
OH_BACKUPS="$OH_ROOT/backups"
OH_LOG_DIR="${OH_LOG_DIR:-/var/log/ottho-hermes}"
OH_RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)"
OH_DOCKER_ROOT="${OH_DOCKER_ROOT:-/docker}"
OH_CELLS_DIR="$OH_DOCKER_ROOT/cells"
# shellcheck disable=SC2034  # utilisé par les étapes qui sourcent ce fichier
OH_SHARED_DIR="$OH_CELLS_DIR/_shared"

if [ -t 1 ]; then
  C_OK=$'\033[32m'; C_WARN=$'\033[33m'; C_FAIL=$'\033[31m'; C_DIM=$'\033[2m'; C_END=$'\033[0m'
else
  C_OK=""; C_WARN=""; C_FAIL=""; C_DIM=""; C_END=""
fi

_oh_log() {
  local level="$1"; shift
  mkdir -p "$OH_LOG_DIR" 2>/dev/null || true
  printf '%s %s %s\n' "$(date -u +%FT%TZ)" "$level" "$*" >>"$OH_LOG_DIR/kit.log" 2>/dev/null || true
}
step()  { printf '\n%s== %s ==%s\n' "$C_DIM" "$*" "$C_END"; _oh_log STEP "$*"; }
info()  { printf '   %s\n' "$*"; _oh_log INFO "$*"; }
ok()    { printf ' %s✔%s %s\n' "$C_OK" "$C_END" "$*"; _oh_log OK "$*"; }
warn()  { printf ' %s!%s %s\n' "$C_WARN" "$C_END" "$*" >&2; _oh_log WARN "$*"; }
fail()  { printf ' %s✘%s %s\n' "$C_FAIL" "$C_END" "$*" >&2; _oh_log FAIL "$*"; exit 1; }

on_error() {
  local code=$? line=${1:-?}
  # Dans une sous-commande $(…), on laisse le shell principal décider : pas de message en double.
  [ "${BASH_SUBSHELL:-0}" -gt 0 ] && exit "$code"
  # shellcheck disable=SC1112  # apostrophes typographiques voulues
  printf ' %s✘%s Échec ligne %s (code %s). Rien d’autre n’a été modifié après ce point.\n' "$C_FAIL" "$C_END" "$line" "$code" >&2
  _oh_log FAIL "ligne $line code $code"
  exit "$code"
}
trap 'on_error $LINENO' ERR

need_root() { [ "$(id -u)" -eq 0 ] || fail "Lance ce script en root (sudo)."; }

need_cmd() { command -v "$1" >/dev/null 2>&1 || fail "Commande requise absente : $1"; }

# Sauvegarde un fichier ou dossier avant modification : $OH_BACKUPS/<run>/<chemin complet>
backup_path() {
  local src="$1"
  [ -e "$src" ] || return 0
  local dest="$OH_BACKUPS/$OH_RUN_ID$src"
  mkdir -p "$(dirname "$dest")"
  cp -a "$src" "$dest"
  chmod -R go-rwx "$OH_BACKUPS/$OH_RUN_ID" 2>/dev/null || true
  _oh_log BACKUP "$src -> $dest"
}

# Écriture atomique d'un fichier (contenu sur stdin), avec sauvegarde s'il change. Un contenu vide est refusé :
# dans « rendu | write_file », un rendu en échec viderait sinon le fichier en place.
# usage : write_file <chemin> <mode> [owner:group] < contenu
write_file() {
  local path="$1" mode="$2" owner="${3:-}"
  local tmp
  tmp="$(mktemp "$(dirname "$path")/.oh-tmp.XXXXXX")"
  cat >"$tmp"
  if ! grep -q '[^[:space:]]' "$tmp"; then
    rm -f "$tmp"
    fail "Contenu vide pour $path : fichier laissé tel quel."
  fi
  if [ -f "$path" ] && cmp -s "$tmp" "$path"; then
    rm -f "$tmp"
    return 0
  fi
  backup_path "$path"
  chmod "$mode" "$tmp"
  [ -n "$owner" ] && chown "$owner" "$tmp"
  mv -f "$tmp" "$path"
}

# Lecture du plan : plan_get <chemin.pointé>  ex. plan_get base_domain ; plan_get d.cells.admin.uid
plan_get() {
  python3 "$OH_KIT/lib/plan.py" get "$OH_PLAN" "$1"
}

plan_require() {
  [ -f "$OH_PLAN" ] || fail "Plan absent ($OH_PLAN). Termine d’abord les étapes de choix."
  python3 "$OH_KIT/lib/plan.py" validate "$OH_PLAN" >/dev/null || fail "Plan invalide : corrige-le avant de continuer."
}

# Exécute une commande Hermes dans une cellule, en tant qu'utilisateur hermes.
hermes_in() {
  local cell="$1"; shift
  docker exec -u hermes "hermes-$cell" hermes "$@"
}

# Attend qu'un conteneur soit healthy (ou running sans healthcheck). $1 conteneur, $2 délai (s)
wait_healthy() {
  local ctr="$1" timeout="${2:-240}" waited=0 st
  while [ "$waited" -lt "$timeout" ]; do
    # Avec healthcheck : on attend "healthy". Sans : "running" suffit.
    st="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$ctr" 2>/dev/null || echo absent)"
    case "$st" in
      healthy|running) return 0 ;;
      exited|dead) return 1 ;;
      absent) [ "$waited" -ge 30 ] && return 1 ;;
    esac
    sleep 5; waited=$((waited + 5))
  done
  return 1
}

# .env d'une cellule : lus et écrits DANS le conteneur, sous l'utilisateur de l'agent (jamais en root sur
# l'hôte, où un lien symbolique posé par un agent pourrait viser un fichier système). Valeur sur stdin.
#   cell_env_set <cellule> <chemin dans le conteneur> <VAR> < valeur
#   cell_env_has <cellule> <chemin> <VAR>
#   cell_env_get <cellule> <chemin> <VAR>   (usage interne : la valeur ne doit jamais être affichée)
OH_ENV_TOOL=(/opt/hermes/.venv/bin/python -I /opt/ottho-hooks/ottho_env_set.py)
cell_env_set() { docker exec -i -u hermes "hermes-$1" "${OH_ENV_TOOL[@]}" "$2" "$3"; }
cell_env_has() { docker exec -u hermes "hermes-$1" "${OH_ENV_TOOL[@]}" --has "$2" "$3" </dev/null; }
cell_env_get() { docker exec -u hermes "hermes-$1" "${OH_ENV_TOOL[@]}" --get "$2" "$3" </dev/null; }

# Fichier vide ou dossier appartenant à un uid numérique (les uid des cellules n'ont pas de compte sur l'hôte).
# usage : new_file_owned <chemin> <mode> <uid>   |   new_dir_owned <chemin> <mode> <uid>
new_file_owned() { [ -e "$1" ] && return 0; install -m "$2" /dev/null "$1"; chown "$3:$3" "$1"; }
new_dir_owned() { install -d -m "$2" "$1"; chown "$3:$3" "$1"; chmod "$2" "$1"; }

# Génère un secret hexadécimal sans l'afficher.
gen_hex() { python3 -c 'import secrets,sys; print(secrets.token_hex(int(sys.argv[1])))' "${1:-32}"; }

# Vérifie qu'une variable est présente et non vide dans un fichier .env, sans lire sa valeur.
env_has() { grep -qE "^$2=.+" "$1" 2>/dev/null; }

# Remplace ou ajoute VAR=valeur dans un .env (valeur lue sur stdin pour ne jamais passer par argv).
env_set_stdin() {
  local file="$1" var="$2" value
  IFS= read -r value || true
  [ -n "$value" ] || fail "Valeur vide pour $var : rien n’a été écrit."
  OH_VALUE="$value" python3 - "$file" "$var" <<'PY'
import os, sys, tempfile
path, var = sys.argv[1], sys.argv[2]
value = os.environ["OH_VALUE"]
if "\n" in value or "\r" in value:
    sys.exit("valeur sur plusieurs lignes refusée")
lines = []
if os.path.exists(path):
    with open(path, encoding="utf-8") as fh:
        lines = [l for l in fh.read().splitlines() if not l.startswith(var + "=")]
lines.append(f"{var}={value}")
d = os.path.dirname(path)
fd, tmp = tempfile.mkstemp(dir=d, prefix=".oh-env.")
with os.fdopen(fd, "w", encoding="utf-8") as fh:
    fh.write("\n".join(lines) + "\n")
st = os.stat(path) if os.path.exists(path) else None
os.chmod(tmp, 0o600)
if st:
    os.chown(tmp, st.st_uid, st.st_gid)
os.replace(tmp, path)
PY
}
