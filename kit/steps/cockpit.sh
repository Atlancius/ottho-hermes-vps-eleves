#!/usr/bin/env bash
# Installe l'interface Cockpit Hermes (édition apprenant) derrière Traefik en HTTPS.
#   ottho-hermes cockpit [--dry-run]   construction de l'image, démon hôte, raccordement des cellules, démarrage
#   ottho-hermes cockpit-enroll        lien d'inscription unique (24 h), à lancer TOI-MÊME dans un terminal
#   ottho-hermes cockpit-reset         mot de passe ou téléphone perdu : retire le compte et donne un lien neuf, à lancer TOI-MÊME
# Sources : /opt/ottho-hermes/cockpit-src (copiées par `vps.sh upload`). Déploiement : /docker/cockpit.
# shellcheck source=../lib/common.sh
. "$OH_KIT/lib/common.sh"
need_root
plan_require

DRY=0 ENROLL=0 RESET=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --enroll) ENROLL=1 ;;
    --reset-account) RESET=1 ;;
    *) fail "Option inconnue : $1" ;;
  esac
  shift
done

SRC="$OH_ROOT/cockpit-src"
DIR=/docker/cockpit
GID=10050

if [ "$ENROLL" -eq 1 ] || [ "$RESET" -eq 1 ]; then
  [ -t 1 ] || fail "Lance cette commande toi-même dans un terminal : le lien d'inscription est personnel et ne doit pas passer par un chat."
  docker inspect cockpit-gateway >/dev/null 2>&1 || fail "Cockpit absent : lance d'abord « ottho-hermes cockpit »."
  cli=enroll-link refused="Un compte existe déjà sur ce cockpit (un seul compte possible). Mot de passe ou téléphone perdu : sudo ottho-hermes cockpit-reset"
  if [ "$RESET" -eq 1 ]; then
    cli=reset-account refused="Aucun compte sur ce cockpit : crée-le avec « sudo ottho-hermes cockpit-enroll »."
    [ -t 0 ] || fail "Lance cette commande toi-même dans un terminal : elle demande une confirmation."
    echo "Le compte du cockpit va être retiré et toutes ses sessions fermées. Tes agents, leurs conversations et tes fichiers ne sont pas touchés."
    IFS= read -r -p "Tape OUI pour continuer : " answer
    [ "$answer" = OUI ] || fail "Annulé : rien n'a été modifié."
  fi
  link="$(docker exec cockpit-gateway bun src/cli.ts "$cli" 2>/dev/null)" && rc=0 || rc=$?
  [ "$rc" -eq 3 ] && fail "$refused"
  [ "$rc" -eq 0 ] && [ -n "$link" ] || fail "Lien d'inscription indisponible : sudo docker logs --tail 40 cockpit-gateway"
  # shellcheck disable=SC1112  # apostrophes typographiques voulues
  printf '\nLien d’inscription (une seule utilisation, valable 24 h) :\n\n  %s\n\n' "$link"
  # shellcheck disable=SC1112  # apostrophes typographiques voulues
  printf 'Ouvre-le, choisis identifiant et mot de passe (12 caractères minimum), puis scanne le QR code avec ton application d’authentification.\n'
  exit 0
fi

[ "$(plan_get cockpit.enabled)" = true ] || fail "Le cockpit n'est pas activé dans le plan."
[ -f "$SRC/infra/cockpit/Dockerfile" ] && [ -f "$SRC/apps/hostd/cockpit_hostd.py" ] \
  || fail "Sources du cockpit absentes ($SRC) : relance l'envoi du kit (vps.sh upload)."
BASE="$(plan_get base_domain)"
HOST="$(plan_get cockpit.hostname).$BASE"
NATIVE="$(plan_get cockpit.native_hostname).$BASE"
BUS="$(plan_get network.bus_name)"
GW_IP="$(python3 -c 'import ipaddress,sys; print(ipaddress.ip_network(sys.argv[1]).network_address + 2)' "$(plan_get network.bus_subnet)")"
docker network inspect "$BUS" >/dev/null 2>&1 || fail "Réseau $BUS absent : lance d'abord « ottho-hermes prepare »."
mapfile -t CELLS < <(plan_get cells | python3 -c 'import json,sys; [print(c["id"]) for c in json.load(sys.stdin)]')
for c in "${CELLS[@]}"; do
  [ -f "$OH_CELLS_DIR/$c/.env.dashboard" ] || fail "Cellule $c pas encore déployée : lance d'abord « ottho-hermes deploy »."
done

# Version de l'image = version du kit + empreinte des sources : une modification des sources = une nouvelle image.
SRC_SHA="$(cd "$SRC" && find apps infra -type f -not -path '*/node_modules/*' -not -path '*/__pycache__/*' -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-10)"
VERSION="$(cat "$OH_KIT/VERSION")-$SRC_SHA"

step "Prérequis de l'hôte"
export DEBIAN_FRONTEND=noninteractive
if ! command -v trash-put >/dev/null 2>&1; then
  if [ "$DRY" -eq 1 ]; then info "[simulation] installer trash-cli (corbeille : rien n'est supprimé définitivement depuis le cockpit)"
  else apt-get update -qq && apt-get install -y -qq trash-cli >/dev/null; fi
fi
if ! getent group "$GID" >/dev/null; then
  [ "$DRY" -eq 1 ] && info "[simulation] groupadd -g $GID cockpit" || groupadd -g "$GID" cockpit
elif [ "$(getent group "$GID" | cut -d: -f1)" != cockpit ]; then
  info "Le gid $GID existe déjà ($(getent group "$GID" | cut -d: -f1)) : il sert de groupe d'accès au démon du cockpit."
fi
ok "Prérequis prêts"

step "Image cockpit-gateway:$VERSION"
if docker image inspect "cockpit-gateway:$VERSION" >/dev/null 2>&1; then
  ok "Image déjà construite"
elif [ "$DRY" -eq 1 ]; then
  info "[simulation] construction de l'image (interface web incluse, 2 à 5 minutes)"
else
  info "Construction de l'interface et du serveur (2 à 5 minutes)…"
  build_log="$(mktemp)"
  if ! docker build -q --network host -f "$SRC/infra/cockpit/Dockerfile" -t "cockpit-gateway:$VERSION" "$SRC" >"$build_log" 2>&1; then
    tail -n 30 "$build_log" >&2; rm -f "$build_log"
    fail "Construction de l'image du cockpit en échec (voir ci-dessus)."
  fi
  rm -f "$build_log"
  ok "Image construite"
fi

step "Démon hôte cockpit-hostd"
cfg="$(python3 - "$OH_PLAN" "$OH_KIT/lib" <<'PY'
import json, subprocess, sys
sys.path.insert(0, sys.argv[2])
import plan as planlib
p = planlib.load(sys.argv[1])
d = planlib.derive(p)
actionable = {c["container"]: ["start", "stop", "restart"] for c in d["cells"].values()}
protected = ["cockpit-gateway"]
out = subprocess.run(["docker", "ps", "--format", "{{.Names}} {{.Image}}"], capture_output=True, text=True).stdout
protected += [l.split()[0] for l in out.splitlines() if "traefik" in l.lower()]
cfg = {
    "socket_path": "/run/cockpit-hostd/hostd.sock",
    "socket_gid": 10050,
    "log_path": "/var/log/cockpit-hostd.log",
    "features": ["files", "storage", "notify"],
    "containers": {"actionable": actionable, "protected": sorted(set(protected))},
    "services": {"readable": ["docker", "cockpit-hostd", "ssh", "fail2ban"]},
    "logs": {"units": ["docker", "cockpit-hostd", "ssh", "fail2ban"], "max_lines": 300},
    "paths": {
        "proc": "/proc", "disk": "/",
        "org_file": "/docker/cells/_shared/org/organisation.yaml",
        "cells_dir": "/docker/cells", "state_dir": "/var/lib/cockpit-hostd",
        "trash_bin": "trash", "trash_put_bin": "trash-put", "trash_empty_bin": "trash-empty",
        "trash_home": "/root/.local/share/Trash", "var_log": "/var/log",
        "telegram_env": "/etc/cockpit-hostd/telegram.env", "backups_dir": "/var/backups/cockpit",
    },
    "cells": {cid: {"uid": c["uid"], "gid": c["gid"], "container": c["container"], "data_dir": f"{c['dir']}/data"}
              for cid, c in d["cells"].items()},
    "zones": {cid: {"label": c["label"], "path": f"{c['dir']}/data", "write": True, "uid": c["uid"], "gid": c["gid"]}
              for cid, c in d["cells"].items()},
}
print(json.dumps(cfg, indent=2, ensure_ascii=False))
PY
)"
if [ "$DRY" -eq 1 ]; then
  info "[simulation] /usr/local/lib/cockpit-hostd, /etc/cockpit-hostd/config.json (zones : ${CELLS[*]}), service cockpit-hostd"
else
  install -d -m 0755 /usr/local/lib/cockpit-hostd
  for f in cockpit_hostd.py client.py README.md; do
    write_file "/usr/local/lib/cockpit-hostd/$f" "$([ "$f" = README.md ] && echo 644 || echo 755)" root:root <"$SRC/apps/hostd/$f"
  done
  install -d -m 0750 /etc/cockpit-hostd /var/backups/cockpit
  printf '%s\n' "$cfg" | write_file /etc/cockpit-hostd/config.json 600 root:root
  python3 -I /usr/local/lib/cockpit-hostd/cockpit_hostd.py check-config >/dev/null \
    || fail "Configuration de cockpit-hostd refusée (check-config)."
  write_file /etc/systemd/system/cockpit-hostd.service 644 root:root <"$SRC/apps/hostd/cockpit-hostd.service"
  # Journal des opérations : une ligne par action, donc à faire tourner. hostd rouvre le fichier à chaque écriture.
  printf '%s\n' '/var/log/cockpit-hostd.log {' '  su root root' '  weekly' '  maxsize 20M' '  rotate 12' '  compress' '  missingok' '  notifempty' '  create 640 root root' '}' \
    | write_file /etc/logrotate.d/cockpit-hostd 644 root:root
  systemctl daemon-reload
  systemctl enable cockpit-hostd >/dev/null 2>&1
  systemctl restart cockpit-hostd
  for _ in 1 2 3 4 5 6 7 8 9 10; do [ -S /run/cockpit-hostd/hostd.sock ] && break; sleep 1; done
  systemctl is-active --quiet cockpit-hostd && [ -S /run/cockpit-hostd/hostd.sock ] \
    || fail "cockpit-hostd ne démarre pas : journalctl -u cockpit-hostd -n 40"
  ok "cockpit-hostd actif (catalogue fermé, zones : ${CELLS[*]})"
fi

step "Raccordement des cellules"
if [ "$DRY" -eq 1 ]; then
  info "[simulation] $DIR/secrets/cells.json (identifiants internes lus sur le serveur, jamais affichés)"
else
  install -d -m 0755 "$DIR"
  install -d -m 0700 "$DIR/data" "$DIR/secrets"
  chown "$GID:$GID" "$DIR/data" "$DIR/secrets"
  # Les identifiants viennent des fichiers .env.dashboard (root, 600) : jamais affichés, jamais en argument.
  cells_before="$( [ -f "$DIR/secrets/cells.json" ] && sha256sum <"$DIR/secrets/cells.json" || echo none)"
  # Clé de signature adaptée à la version de Hermes de chaque cellule (voir kit/lib/cockpit_cells.py).
  cells_json="$(python3 "$OH_KIT/lib/cockpit_cells.py" "$OH_PLAN" "$OH_CELLS_DIR")" || fail "Raccordement des cellules impossible (cockpit_cells.py)."
  printf '%s\n' "$cells_json" | write_file "$DIR/secrets/cells.json" 600 "$GID:$GID"
  unset cells_json
  [ "$(sha256sum <"$DIR/secrets/cells.json")" != "$cells_before" ] && CELLS_CHANGED=1
  ok "${#CELLS[@]} cellule(s) raccordée(s) au cockpit"
fi

# Alerte Telegram à chaque connexion au cockpit : le bot du Maître écrit au premier compte autorisé. Les identifiants
# sont recopiés dans un fichier réservé à root (jamais affichés) ; un nouveau jeton est repris au prochain passage.
step "Alerte de connexion"
TG_ENV=/etc/cockpit-hostd/telegram.env
if [ "$DRY" -eq 1 ]; then
  info "[simulation] $TG_ENV (bot Telegram du Maître, s'il est relié)"
else
  read -r m_cell m_profile < <(plan_get agents | python3 -c 'import json,sys; [print(a["cell"], a["profile"]) for a in json.load(sys.stdin) if a.get("role") == "maitre"]')
  tg_token="$(cell_env_get "$m_cell" "/opt/data/profiles/$m_profile/.env" TELEGRAM_BOT_TOKEN 2>/dev/null || true)"
  tg_chat="$(cell_env_get "$m_cell" "/opt/data/profiles/$m_profile/.env" TELEGRAM_ALLOWED_USERS 2>/dev/null || true)"
  tg_chat="${tg_chat%%,*}"
  if [[ "$tg_token" =~ ^[0-9]{6,12}:[A-Za-z0-9_-]{30,}$ && "$tg_chat" =~ ^[0-9]{5,15}$ ]]; then
    tg_before="$( [ -f "$TG_ENV" ] && sha256sum <"$TG_ENV" || echo none)"
    printf 'TELEGRAM_BOT_TOKEN=%s\nTELEGRAM_CHAT_ID=%s\n' "$tg_token" "$tg_chat" | write_file "$TG_ENV" 600 root:root
    if [ "$(sha256sum <"$TG_ENV")" = "$tg_before" ]; then
      ok "Alerte de connexion active (bot du Maître)"
    elif python3 -I /usr/local/lib/cockpit-hostd/client.py notify '{"text": "Alerte de connexion active : tu recevras un message ici à chaque connexion au cockpit."}' >/dev/null 2>&1; then
      ok "Alerte de connexion active : message d'essai envoyé sur Telegram"
    else
      warn "Alerte de connexion réglée, mais le message d'essai n'est pas parti : ouvre la conversation avec le bot du Maître, envoie /start, puis reconnecte-toi au cockpit pour vérifier."
    fi
  elif [ -f "$TG_ENV" ]; then
    warn "Bot Telegram du Maître illisible (cellule arrêtée ?) : l'alerte de connexion garde ses réglages précédents."
  else
    info "Alerte de connexion inactive : relie le bot du Maître (sudo ottho-hermes secret telegram <agent>), puis relance « sudo ottho-hermes cockpit »."
  fi
  unset tg_token tg_chat
fi

step "Démarrage"
if [ "$DRY" -eq 1 ]; then
  info "[simulation] https://$HOST (écrans natifs : https://$NATIVE)"
else
  for f in docker-compose.yml docker-compose.traefik-net.yml; do
    write_file "$DIR/$f" 644 root:root <"$SRC/infra/cockpit/$f"
  done
  tr_net=""
  tctr="$(docker ps --format '{{.Names}} {{.Image}}' | awk 'tolower($2) ~ /traefik/ && !f {print $1; f = 1}')"
  if [ -n "$tctr" ] && [ "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$tctr")" != host ]; then
    tr_net="$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{println $k}}{{end}}' "$tctr" | awk 'NF && !f {print; f = 1}')"
  fi
  [ -n "$tctr" ] || warn "Aucun Traefik en marche : le cockpit démarre mais ne sera joignable qu'après « ottho-hermes security »."
  # Seul Traefik peut annoncer l'adresse du visiteur (X-Forwarded-For). En mode hôte il arrive par la passerelle du
  # réseau des cellules ; sur un réseau Docker, par une adresse de ce réseau, qui change à chaque relance.
  if [ -n "$tr_net" ]; then
    proxies="$(docker network inspect -f '{{range .IPAM.Config}}{{println .Subnet}}{{end}}' "$tr_net" | awk 'NF {printf "%s%s", s, $1; s = ","}')"
  else
    proxies="$(docker network inspect -f '{{range .IPAM.Config}}{{println .Gateway}}{{end}}' "$BUS" | awk '/^[0-9.]+$/ && !f {print; f = 1}')"
    [ -n "$proxies" ] || proxies="$(python3 -c 'import ipaddress,sys; print(ipaddress.ip_network(sys.argv[1]).network_address + 1)' "$(plan_get network.bus_subnet)")"
  fi
  features=files,storage; [ -f "$TG_ENV" ] && features="$features,notify"
  files="docker-compose.yml"; [ -n "$tr_net" ] && files="$files:docker-compose.traefik-net.yml"
  {
    printf 'COMPOSE_FILE=%s\n' "$files"
    printf 'COCKPIT_VERSION=%s\nCOCKPIT_HOSTNAME=%s\nCOCKPIT_NATIVE_HOSTNAME=%s\n' "$VERSION" "$HOST" "$NATIVE"
    printf 'COCKPIT_BUS_NETWORK=%s\nCOCKPIT_IP=%s\nCOCKPIT_FEATURES=%s\nCOCKPIT_TRUSTED_PROXIES=%s\n' "$BUS" "$GW_IP" "$features" "$proxies"
    printf 'TRAEFIK_ENTRYPOINT=%s\nTRAEFIK_CERTRESOLVER=%s\nCOCKPIT_TRAEFIK_NETWORK=%s\n' \
      "$(plan_get traefik.entrypoint)" "$(plan_get traefik.certresolver)" "$tr_net"
    printf 'TZ=%s\nCOCKPIT_ORG_CHECK_AT=07:30\nCOCKPIT_TOTP_ISSUER=Cockpit Hermes\n' "$(plan_get timezone)"
  } | write_file "$DIR/.env" 600 root:root
  (cd "$DIR" && docker compose config --quiet) || fail "Compose du cockpit invalide."
  (cd "$DIR" && docker compose --progress quiet up -d --no-build --remove-orphans) >/dev/null
  # cells.json n'est lu qu'au démarrage du gateway : relance s'il a changé sans que le conteneur soit recréé.
  [ "${CELLS_CHANGED:-0}" -eq 1 ] && docker restart cockpit-gateway >/dev/null
  wait_healthy cockpit-gateway 180 || fail "cockpit-gateway n'est pas sain : sudo docker logs --tail 60 cockpit-gateway"
  ok "cockpit-gateway en marche (image $VERSION)"
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "https://$HOST/api/health" || true)"
  [ "$code" = 200 ] && ok "https://$HOST répond" || warn "https://$HOST répond $code (DNS ou certificat pas encore prêts : réessaie dans une minute)."
fi

step "Cockpit prêt"
info "Crée ton compte toi-même, dans ton terminal : sudo ottho-hermes cockpit-enroll"
