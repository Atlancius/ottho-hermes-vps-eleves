#!/usr/bin/env bash
# Socle du serveur : Docker à jour, réglages sûrs du démon, réseaux internes, dossiers partagés, swap.
# Options :
#   --install-docker   installe Docker depuis le dépôt officiel s'il est absent ou trop ancien
#   --restart-docker   accepte une coupure des conteneurs en marche : redémarrage de Docker pour appliquer
#                      daemon.json (quelques secondes), ou remplacement d'un Docker trop ancien (quelques minutes)
#   --swap <Go>        crée un fichier d'échange si le serveur n'en a pas
# shellcheck source=../lib/common.sh
. "$OH_KIT/lib/common.sh"
need_root
plan_require

INSTALL_DOCKER=0 RESTART_DOCKER=0 SWAP_GB=0
while [ $# -gt 0 ]; do
  case "$1" in
    --install-docker) INSTALL_DOCKER=1 ;;
    --restart-docker) RESTART_DOCKER=1 ;;
    --swap) SWAP_GB="${2:?--swap <Go>}"; shift ;;
    *) fail "Option inconnue : $1" ;;
  esac
  shift
done

MIN_ENGINE=28   # gw_priority (route par défaut d'un conteneur multi-réseaux) : Docker Engine >= 28
MIN_COMPOSE="2.33"

version_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | sed -n 1p)" = "$2" ]; }

step "Système"
. /etc/os-release
# Ubuntu 22.04 ou plus récent (versions intermédiaires comprises), Debian 12 ou plus récent : tout hébergeur.
os_major="${VERSION_ID%%.*}"
case "$ID" in
  ubuntu) min_major=22 ;;
  debian) min_major=12 ;;
  *) min_major="" ;;
esac
if [ -n "$min_major" ] && [[ "$os_major" =~ ^[0-9]+$ ]] && [ "$os_major" -ge "$min_major" ]; then
  ok "$PRETTY_NAME pris en charge"
else
  fail "$PRETTY_NAME n'est pas pris en charge (Ubuntu 22.04+, Debian 12+)."
fi
export DEBIAN_FRONTEND=noninteractive
missing=()
for c in curl python3 ss systemd-run; do command -v "$c" >/dev/null || missing+=("$c"); done
if [ ${#missing[@]} -gt 0 ]; then
  info "Paquets de base manquants : ${missing[*]}"
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl python3 iproute2 >/dev/null
fi
ok "Outils de base présents"

step "Docker"
docker_ok=0
if command -v docker >/dev/null && docker info >/dev/null 2>&1; then
  engine="$(docker version --format '{{.Server.Version}}')"
  compose="$(docker compose version --short 2>/dev/null || echo 0)"
  if [ "${engine%%.*}" -ge "$MIN_ENGINE" ] && version_ge "${compose#v}" "$MIN_COMPOSE"; then
    ok "Docker $engine, Compose $compose"
    docker_ok=1
  else
    warn "Docker $engine / Compose $compose : trop ancien (requis Engine >= $MIN_ENGINE, Compose >= $MIN_COMPOSE)."
  fi
else
  warn "Docker absent ou arrêté."
fi
if [ "$docker_ok" -eq 0 ]; then
  [ "$INSTALL_DOCKER" -eq 1 ] || fail "Relance avec --install-docker pour installer Docker depuis le dépôt officiel."
  # Remplacer Docker arrête tous les conteneurs, y compris ceux que le kit n'a pas créés.
  running="$(docker ps --format '{{.Names}}' 2>/dev/null | tr '\n' ' ' || true)"
  if [ -n "$running" ]; then
    warn "Conteneurs en marche, arrêtés pendant le remplacement de Docker : $running"
    [ "$RESTART_DOCKER" -eq 1 ] \
      || fail "Rien n'a été modifié. Relance avec --install-docker --restart-docker pour accepter cette coupure de quelques minutes (images, volumes et données restent)."
  fi
  info "Installation depuis le dépôt officiel Docker ($ID)…"
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl gnupg >/dev/null
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  arch="$(dpkg --print-architecture)"
  printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/%s %s stable\n' \
    "$arch" "$ID" "${VERSION_CODENAME}" | write_file /etc/apt/sources.list.d/docker.list 644
  apt-get update -qq
  # Paquets de distribution concurrents (docker.io, podman-docker…) retirés s'ils sont présents.
  for p in docker.io docker-compose docker-compose-v2 podman-docker containerd runc; do
    dpkg -s "$p" >/dev/null 2>&1 && apt-get remove -y -qq "$p" >/dev/null || true
  done
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
  systemctl enable --now docker >/dev/null
  ok "Docker $(docker version --format '{{.Server.Version}}') installé"
  for c in $running; do
    [ "$(docker inspect -f '{{.State.Running}}' "$c" 2>/dev/null)" = true ] || warn "$c ne s'est pas relancé seul : sudo docker start $c"
  done
fi

step "Réglages du démon Docker"
OH_SWARM="$(docker info -f '{{.Swarm.LocalNodeState}}' 2>/dev/null || true)"
export OH_SWARM
install -d -m 755 /etc/docker
changed="$(python3 - <<'PY'
import json, os
path = "/etc/docker/daemon.json"
cur = {}
if os.path.exists(path):
    with open(path) as fh:
        raw = fh.read().strip()
    cur = json.loads(raw) if raw else {}
want = {"no-new-privileges": True}
# live-restore est incompatible avec Docker Swarm (Dokploy, Coolify en mode swarm…) : dockerd refuserait de démarrer.
if os.environ.get("OH_SWARM") != "active":
    want["live-restore"] = True
new = dict(cur)
new.update(want)
if "log-driver" not in cur:
    new["log-driver"] = "json-file"
    new["log-opts"] = {"max-size": "10m", "max-file": "5"}
if new != cur:
    print(json.dumps(new, indent=2))
PY
)"
if [ -n "$changed" ]; then
  # Contrôle par dockerd lui-même avant d'écrire : un daemon.json refusé empêcherait Docker de redémarrer.
  check="$(mktemp /etc/docker/.daemon-check.XXXXXX)"
  printf '%s\n' "$changed" >"$check"
  if ! dockerd --validate --config-file "$check" >/dev/null 2>&1; then
    rm -f "$check"; fail "dockerd refuse la nouvelle configuration : daemon.json inchangé."
  fi
  rm -f "$check"
  printf '%s\n' "$changed" | write_file /etc/docker/daemon.json 644
  [ "${OH_SWARM:-}" = active ] && warn "Docker Swarm actif : live-restore non activé (incompatible)."
  ok "daemon.json mis à jour (no-new-privileges, live-restore, rotation des journaux)"
  running="$(docker ps -q | wc -l)"
  if [ "$RESTART_DOCKER" -eq 1 ] || [ "$running" -eq 0 ]; then
    systemctl restart docker
    ok "Docker redémarré"
  else
    warn "$running conteneur(s) en marche : réglages appliqués au prochain redémarrage de Docker (option --restart-docker pour le faire maintenant, coupure de quelques secondes)."
  fi
else
  ok "daemon.json déjà conforme"
fi

step "Réseaux internes"
# Un sous-réseau qui chevauche un réseau Docker existant ou une route de l'hôte (réseau privé du fournisseur,
# VPN…) détournerait du trafic, jusqu'à couper l'accès au serveur : refusé.
check_subnet_free() { # sous-réseau libellé [réseau docker à ignorer]
  python3 - "$1" "$2" "${3:-}" <<'PY' || fail "Sous-réseau $1 ($2) en conflit (voir ci-dessus) : choisis-en un autre dans le plan."
import ipaddress, json, subprocess, sys
want, label, ignore = ipaddress.ip_network(sys.argv[1]), sys.argv[2], sys.argv[3]
bad = []
names = subprocess.run(["docker", "network", "ls", "--format", "{{.Name}}"], capture_output=True, text=True).stdout.split()
for n in names:
    if n == ignore:
        continue
    out = subprocess.run(["docker", "network", "inspect", n], capture_output=True, text=True).stdout
    for cfg in (json.loads(out or "[{}]")[0].get("IPAM") or {}).get("Config") or []:
        try:
            if want.overlaps(ipaddress.ip_network(cfg.get("Subnet", ""), strict=False)):
                bad.append(f"réseau Docker {n} ({cfg.get('Subnet')})")
        except ValueError:
            pass
routes = subprocess.run(["ip", "-4", "-j", "route", "show", "table", "all"], capture_output=True, text=True).stdout
for r in json.loads(routes or "[]"):
    dst, dev = r.get("dst", ""), r.get("dev", "")
    if dst in ("default", "") or dev.startswith(("br-", "docker", "veth")):
        continue
    try:
        if want.overlaps(ipaddress.ip_network(dst, strict=False)):
            bad.append(f"route de l'hôte {dst} via {dev}")
    except ValueError:
        pass
if bad:
    print(f"  {label} {want} chevauche : " + "; ".join(sorted(set(bad))), file=sys.stderr)
    sys.exit(1)
PY
}
ensure_network() { # nom sous-réseau
  local name="$1" subnet="$2"
  if docker network inspect "$name" >/dev/null 2>&1; then
    local internal
    internal="$(docker network inspect -f '{{.Internal}}' "$name")"
    [ "$internal" = true ] || fail "Le réseau $name existe mais n'est pas interne : à corriger avant de continuer."
    ok "Réseau $name présent (interne)"
    return
  fi
  check_subnet_free "$subnet" "réseau $name"
  docker network create --driver bridge --internal --subnet "$subnet" "$name" >/dev/null
  ok "Réseau $name créé ($subnet, sans sortie Internet)"
}
ensure_network "$(plan_get network.bus_name)" "$(plan_get network.bus_subnet)"
if [ "$(plan_get d.needs_agent_bus)" = true ]; then
  ensure_network "$(plan_get network.agent_bus_name)" "$(plan_get network.agent_bus_subnet)"
fi
# Réseaux propres des cellules (créés au déploiement) : vérifiés dès maintenant.
while read -r cid csub; do
  check_subnet_free "$csub" "cellule $cid" "cell-${cid}_default"
done < <(plan_get cells | python3 -c 'import json,sys; [print(c["id"], c["subnet"]) for c in json.load(sys.stdin)]')
ok "Sous-réseaux des cellules libres"

step "Dossiers partagés"
install -d -m 755 -o root -g root "$OH_CELLS_DIR" "$OH_SHARED_DIR" "$OH_SHARED_DIR/org" "$OH_SHARED_DIR/hooks"
install -d -m 700 -o root -g root "$OH_ROOT/state"
write_file "$OH_SHARED_DIR/hooks/team_perimeter.py" 755 root:root <"$OH_KIT/templates/hooks/team_perimeter.py"
write_file "$OH_SHARED_DIR/hooks/ottho_env_set.py" 755 root:root <"$OH_KIT/templates/hooks/ottho_env_set.py"
ok "Hook de périmètre installé (lecture seule dans les cellules)"

if [ "$SWAP_GB" -gt 0 ]; then
  step "Fichier d'échange"
  if [ "$(awk '/SwapTotal/ {print $2}' /proc/meminfo)" -gt 0 ]; then
    ok "Un swap existe déjà : rien à faire"
  else
    free_gb=$(df --output=avail -BG / | tail -1 | tr -dc 0-9)
    [ "$free_gb" -gt $((SWAP_GB + 10)) ] || fail "Pas assez d'espace disque pour ${SWAP_GB} Go de swap."
    fallocate -l "${SWAP_GB}G" /swapfile
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
    swapon /swapfile
    grep -q '^/swapfile ' /etc/fstab || { backup_path /etc/fstab; echo '/swapfile none swap sw 0 0' >>/etc/fstab; }
    printf 'vm.swappiness=10\n' | write_file /etc/sysctl.d/60-ottho-swap.conf 644
    sysctl -q -p /etc/sysctl.d/60-ottho-swap.conf
    ok "Swap de ${SWAP_GB} Go actif"
  fi
fi

step "Socle prêt"
ok "Prochaine étape : sudo ottho-hermes deploy"
