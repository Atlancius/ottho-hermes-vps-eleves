#!/usr/bin/env bash
# Test de bout en bout du kit dans une distribution Linux jetable (voir README.md). À lancer en root.
#   OH_E2E_PLAN    plan à dérouler : nom d'un fichier de tests/fixtures ou chemin (défaut : plan-wsl.json)
#   OH_E2E_RESET=1 remet d'abord la distribution à zéro (cellules, Paperclip, cockpit, Traefik de test arrêtés ;
#                  leurs dossiers déplacés dans /root/ottho-e2e-corbeille, rien n'est supprimé)
set -uo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
[ "$(id -u)" -eq 0 ] || { echo "Lance en root." >&2; exit 1; }

PLAN="${OH_E2E_PLAN:-plan-wsl.json}"
[ -f "$PLAN" ] || PLAN="$REPO/tests/fixtures/$PLAN"
[ -f "$PLAN" ] || { echo "Plan introuvable : $PLAN" >&2; exit 1; }
plan_field() { # chemin.pointé -> valeur du plan en minuscules (vide si absente)
  python3 - "$PLAN" "$1" <<'PY'
import json, sys
v = json.load(open(sys.argv[1], encoding="utf-8"))
for k in sys.argv[2].split("."):
    v = v.get(k) if isinstance(v, dict) else None
print("" if v is None else str(v).lower())
PY
}
echo "== Plan : $PLAN (provider $(plan_field provider), image $(plan_field hermes.image):$(plan_field hermes.tag))"

if [ "${OH_E2E_RESET:-0}" = 1 ]; then
  bin="/root/ottho-e2e-corbeille/$(date +%s)"
  mkdir -p "$bin"
  for d in /docker/cells/*/ /docker/paperclip /docker/cockpit /docker/traefik /docker/traefik-e2e; do
    [ -f "$d/docker-compose.yml" ] && (cd "$d" && docker compose down --remove-orphans >/dev/null 2>&1)
  done
  systemctl disable --now cockpit-hostd >/dev/null 2>&1 || true
  for p in /docker/cells /docker/paperclip /docker/cockpit /docker/traefik /docker/traefik-e2e /opt/ottho-hermes/state /opt/ottho-hermes/plan.json; do
    [ -e "$p" ] && mv "$p" "$bin/"
  done
  echo "== Distribution remise à zéro (anciens dossiers : $bin)"
fi

T="/tmp/ottho-kit-e2e-$(date +%s%N)"
mkdir -m 700 "$T"
# Copie du dépôt sans node_modules ni builds, fichiers ramenés en 644 : comme un plugin cloné sous Linux ou
# macOS sans bit d'exécution, cas que install-kit doit accepter.
tar -C "$REPO" --exclude=node_modules --exclude=dist --exclude=__pycache__ -cf - kit cockpit | tar -C "$T" -xf -
find "$T" -type f -exec chmod 644 {} +
bash "$T/kit/steps/install-kit.sh" "$T" || exit 1

ottho-hermes plan-set <"$PLAN" || exit 1
ottho-hermes prepare --install-docker || exit 1
ottho-hermes deploy || exit 1

# Scénario Hostinger : un Traefik « catalogue Docker Manager » tourne déjà (réseau hôte, entrées web/websecure,
# résolveur letsencrypt, image non épinglée) et doit être réutilisé tel quel par le kit.
if [ "$(plan_field traefik.mode)" = reuse ] && ! docker ps --format '{{.Image}}' | grep -qi traefik; then
  install -d -m 755 /docker/traefik-e2e
  cat >/docker/traefik-e2e/docker-compose.yml <<'YML'
services:
  traefik:
    image: traefik:latest
    restart: unless-stopped
    network_mode: host
    command:
      - --api.dashboard=false
      - --providers.docker=true
      - --providers.docker.exposedbydefault=false
      - --entrypoints.web.address=:80
      - --entrypoints.websecure.address=:443
      - --entrypoints.web.http.redirections.entrypoint.to=websecure
      - --entrypoints.web.http.redirections.entrypoint.scheme=https
      - --certificatesresolvers.letsencrypt.acme.httpchallenge=true
      - --certificatesresolvers.letsencrypt.acme.httpchallenge.entrypoint=web
      - --certificatesresolvers.letsencrypt.acme.email=test@example.com
      - --certificatesresolvers.letsencrypt.acme.storage=/letsencrypt/acme.json
    volumes:
      - ./letsencrypt:/letsencrypt
      - /var/run/docker.sock:/var/run/docker.sock:ro
YML
  (cd /docker/traefik-e2e && docker compose up -d --quiet-pull) || exit 1
  echo "== Traefik « catalogue » de test démarré (/docker/traefik-e2e)"
fi

# Serveur SSH et clé de test, pour exercer le durcissement SSH sans risque.
export DEBIAN_FRONTEND=noninteractive
command -v sshd >/dev/null || { apt-get update -qq && apt-get install -y -qq openssh-server >/dev/null && systemctl enable --now ssh >/dev/null 2>&1; }
install -d -m 700 /root/.ssh
[ -f /root/.ssh/e2e_ed25519 ] || ssh-keygen -q -t ed25519 -N "" -f /root/.ssh/e2e_ed25519
grep -qf /root/.ssh/e2e_ed25519.pub /root/.ssh/authorized_keys 2>/dev/null || cat /root/.ssh/e2e_ed25519.pub >>/root/.ssh/authorized_keys
chmod 600 /root/.ssh/authorized_keys
ottho-hermes security --restart-traefik --ssh-keys-ok || exit 1
ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -i /root/.ssh/e2e_ed25519 root@127.0.0.1 true \
  && echo "SSH par clé : OK après durcissement" || { echo "SSH par clé : ÉCHEC" >&2; exit 1; }

if [ "$(plan_field paperclip.enabled)" = true ]; then
  # Paperclip : compte administrateur de test saisi par un pseudo-terminal (comme une personne).
  pw="E2e-$(date +%s)-Paperclip"
  printf 'Admin E2E\ne2e@example.com\n%s\n%s\n' "$pw" "$pw" | script -qec "ottho-hermes secret paperclip" /dev/null >/dev/null
  unset pw
  ottho-hermes paperclip || exit 1
fi

if [ "$(plan_field cockpit.enabled)" = true ]; then
  ottho-hermes cockpit || exit 1
fi

# Conteneurs recréés (comme après `deploy --update-images` ou un changement de compose), puis deploy rejoué :
# les cellules doivent rester saines et garder l'accès à leurs fichiers.
for d in /docker/cells/*/; do
  case "$d" in */_shared/) continue ;; esac
  (cd "$d" && docker compose up -d --force-recreate --quiet-pull >/dev/null 2>&1) || { echo "Recréation de $d : ÉCHEC" >&2; exit 1; }
done
echo "== Cellules recréées ; deploy rejoué"
ottho-hermes deploy || exit 1

ottho-hermes verify
echo "Attendu : seuls « Telegram : non configuré » et les contrôles https des sous-domaines de test restent en échec (voir README.md)."
