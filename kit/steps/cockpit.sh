#!/usr/bin/env bash
# Installe l'interface Cockpit Hermes (édition apprenant) derrière Traefik en HTTPS.
#   ottho-hermes cockpit [--dry-run]   construction de l'image, démon hôte, raccordement des cellules, démarrage
#   ottho-hermes cockpit-enroll        lien d'inscription unique (24 h), à lancer TOI-MÊME dans un terminal
# Sources : /opt/ottho-hermes/cockpit-src (copiées par `vps.sh upload`). Déploiement : /docker/cockpit.
# shellcheck source=../lib/common.sh
. "$OH_KIT/lib/common.sh"
need_root
plan_require

DRY=0 ENROLL=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --enroll) ENROLL=1 ;;
    *) fail "Option inconnue : $1" ;;
  esac
  shift
done

SRC="$OH_ROOT/cockpit-src"
DIR=/docker/cockpit
GID=10050

if [ "$ENROLL" -eq 1 ]; then
  [ -t 1 ] || fail "Lance cette commande toi-même dans un terminal : le lien d'inscription est personnel et ne doit pas passer par un chat."
  docker inspect cockpit-gateway >/dev/null 2>&1 || fail "Cockpit absent : lance d'abord « ottho-hermes cockpit »."
  set +e
  link="$(docker exec cockpit-gateway bun src/cli.ts enroll-link 2>/dev/null)"; rc=$?
  set -e
  [ "$rc" -eq 3 ] && fail "Un compte existe déjà sur ce cockpit (un seul compte possible)."
  [ "$rc" -eq 0 ] && [ -n "$link" ] || fail "Lien d'inscription indisponible : sudo docker logs --tail 40 cockpit-gateway"
  printf '\nLien d’inscription (une seule utilisation, valable 24 h) :\n\n  %s\n\n' "$link"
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
if (p.get("paperclip") or {}).get("enabled"):
    actionable["paperclip"] = ["restart"]
protected = ["cockpit-gateway"]
out = subprocess.run(["docker", "ps", "--format", "{{.Names}} {{.Image}}"], capture_output=True, text=True).stdout
protected += [l.split()[0] for l in out.splitlines() if "traefik" in l.lower()]
cfg = {
    "socket_path": "/run/cockpit-hostd/hostd.sock",
    "socket_gid": 10050,
    "log_path": "/var/log/cockpit-hostd.log",
    "features": ["files", "storage"],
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
  python3 - "$OH_PLAN" "$OH_KIT/lib" "$OH_CELLS_DIR" <<'PY' | write_file "$DIR/secrets/cells.json" 600 "$GID:$GID"
import base64, json, os, sys
sys.path.insert(0, sys.argv[2])
import plan as planlib
p = planlib.load(sys.argv[1])
d = planlib.derive(p)
def hermes_key(raw):
    """Même dérivation que Hermes (plugins/dashboard_auth/basic) : base64, puis hexadécimal, puis texte brut."""
    for decoder in (base64.b64decode, bytes.fromhex):
        try:
            k = decoder(raw)
            if len(k) >= 16:
                return k
        except (ValueError, TypeError):
            pass
    return raw.encode("utf-8")
out = {}
for cid, c in d["cells"].items():
    vals = {}
    path = os.path.join(sys.argv[3], cid, ".env.dashboard")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, encoding="utf-8") as fh:
        for line in fh:
            k, _, v = line.rstrip("\n").partition("=")
            vals[k] = v
    out[cid] = {
        "url": f"http://{c['bus_ip']}:4860",
        "username": vals["HERMES_DASHBOARD_BASIC_AUTH_USERNAME"],
        "key_hex": hermes_key(vals["HERMES_DASHBOARD_BASIC_AUTH_SECRET"]).hex(),
        "label": c["label"], "color": c["color"], "container": c["container"],
    }
print(json.dumps(out, indent=2, ensure_ascii=False))
PY
  [ "$(sha256sum <"$DIR/secrets/cells.json")" != "$cells_before" ] && CELLS_CHANGED=1
  ok "${#CELLS[@]} cellule(s) raccordée(s) au cockpit"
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
  files="docker-compose.yml"; [ -n "$tr_net" ] && files="$files:docker-compose.traefik-net.yml"
  {
    printf 'COMPOSE_FILE=%s\n' "$files"
    printf 'COCKPIT_VERSION=%s\nCOCKPIT_HOSTNAME=%s\nCOCKPIT_NATIVE_HOSTNAME=%s\n' "$VERSION" "$HOST" "$NATIVE"
    printf 'COCKPIT_BUS_NETWORK=%s\nCOCKPIT_IP=%s\nCOCKPIT_FEATURES=files,storage\n' "$BUS" "$GW_IP"
    printf 'COCKPIT_PAPERCLIP_URL=\nCOCKPIT_PAPERCLIP_HOST=\nCOCKPIT_PAPERCLIP_COMPANY=\n'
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
