#!/usr/bin/env bash
# Déploie Paperclip (orchestration d'agents) derrière Traefik en HTTPS.
# - Paperclip du catalogue Hostinger déjà présent : réutilisé, image figée, port brut retiré, réseau cockpit.
# - Sinon : installé dans /docker/paperclip avec l'image Hostinger publique (fonctionne sur tout VPS).
# Prérequis : compte administrateur saisi par toi (sudo ottho-hermes secret paperclip).
# Options : --dry-run, --update-image
# shellcheck source=../lib/common.sh
. "$OH_KIT/lib/common.sh"
need_root
plan_require

DRY=0 UPDATE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --update-image) UPDATE=1 ;;
    *) fail "Option inconnue : $1" ;;
  esac
  shift
done
[ "$(plan_get paperclip.enabled)" = true ] || fail "Paperclip n'est pas activé dans le plan."

IMAGE_REPO="ghcr.io/hostinger/hvps-paperclip"
HOST="$(plan_get paperclip.hostname).$(plan_get base_domain)"
BUS_IP="$(python3 -c 'import ipaddress,sys; print(ipaddress.ip_network(sys.argv[1]).network_address + 9)' "$(plan_get network.bus_subnet)")"
MEM="$(plan_get paperclip.mem_limit_mb 2>/dev/null || true)"; MEM="${MEM:-1600}"
[[ "$MEM" =~ ^[0-9]{3,5}$ ]] || fail "paperclip.mem_limit_mb invalide."
STATE="$OH_ROOT/state"; install -d -m 700 "$STATE"

existing="$(docker ps -a --format '{{.Names}} {{.Image}}' | awk '$2 ~ /hvps-paperclip|paperclip/ && $1 != "paperclip" && !f {print $1; f = 1}')"
step "Image Paperclip"
pinned="$(python3 -c 'import json,os,sys; p=sys.argv[1]; print(json.load(open(p)).get("paperclip","") if os.path.exists(p) else "")' "$STATE/images.json")"
if [ -n "$existing" ] && [ "$UPDATE" -eq 0 ]; then
  pinned="(image en service conservée)"
elif [ -z "$pinned" ] || [ "$UPDATE" -eq 1 ]; then
  if [ "$DRY" -eq 1 ]; then info "[simulation] docker pull $IMAGE_REPO:latest puis épinglage"; pinned="$IMAGE_REPO@sha256:<à-résoudre>"
  else
    docker pull -q "$IMAGE_REPO:latest" >/dev/null
    pinned="$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$IMAGE_REPO:latest" | awk -v p="$IMAGE_REPO@sha256:" 'index($0, p) == 1 && !f {print; f = 1}')"
    [ -n "$pinned" ] || fail "Empreinte introuvable pour $IMAGE_REPO:latest."
    python3 - "$STATE/images.json" "$pinned" <<'PY'
import json, os, sys
p, v = sys.argv[1], sys.argv[2]
d = json.load(open(p)) if os.path.exists(p) else {}
d["paperclip"] = v
json.dump(d, open(p, "w"), indent=2, sort_keys=True)
os.chmod(p, 0o600)
PY
  fi
fi
ok "Image : $pinned"

vars=(--var "PAPERCLIP_IMAGE=$pinned" --var "PAPERCLIP_HOST=$HOST" --var "PAPERCLIP_BUS_IP=$BUS_IP"
      --var "PAPERCLIP_MEM=${MEM}m" --var "PAPERCLIP_MEMSWAP=$((MEM + 600))m"
      --var "TRAEFIK_ENTRYPOINT=$(plan_get traefik.entrypoint)" --var "TRAEFIK_CERTRESOLVER=$(plan_get traefik.certresolver)")

if [ -n "$existing" ]; then
  step "Paperclip existant ($existing) : durcissement"
  dir="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$existing")"
  svc="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$existing")"
  [ -f "$dir/docker-compose.yml" ] && [ -n "$svc" ] || fail "Compose du Paperclip existant introuvable."
  routed="$(docker inspect -f '{{index .Config.Labels "traefik.enable"}}' "$existing")"
  # Réutilisation : on fige l'image ACTUELLEMENT en service (aucune mise à jour non demandée des données).
  if [ "$UPDATE" -eq 0 ]; then
    img_id="$(docker inspect -f '{{.Image}}' "$existing")"
    pinned="$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$img_id" | awk -v p="$IMAGE_REPO@sha256:" 'index($0, p) == 1 && !f {print; f = 1}')"
    [ -n "$pinned" ] || fail "Empreinte de l'image Paperclip en service introuvable (relance avec --update-image pour reprendre la dernière)."
    vars[1]="PAPERCLIP_IMAGE=$pinned"
    info "Image en service conservée : $pinned"
  fi
  if [ "$DRY" -eq 1 ]; then
    info "[simulation] ajout de $dir/docker-compose.ottho.yml (image figée, mémoire, réseau cockpit)"
    [ "$routed" = true ] && info "[simulation] retrait des ports publiés (Paperclip est servi par Traefik)"
  else
    python3 -c 'import yaml' 2>/dev/null || { apt-get update -qq && apt-get install -y -qq python3-yaml >/dev/null; }
    override="$(python3 "$OH_KIT/lib/plan.py" render "$OH_PLAN" "$OH_KIT/templates/paperclip/override.reuse.yml" "${vars[@]}" --var "PAPERCLIP_SERVICE=$svc")"
    if [ "$routed" = true ]; then
      # Un port publié contourne le pare-feu : retiré, Paperclip restant joignable par Traefik en HTTPS.
      base="$(python3 - "$dir/docker-compose.yml" <<'PY'
import sys, yaml
doc = yaml.safe_load(open(sys.argv[1]))
for s in doc.get("services", {}).values():
    s.pop("ports", None)
sys.stdout.write("# Ports publiés retirés par le kit Ottho Hermes VPS (accès par Traefik uniquement).\n")
sys.stdout.write(yaml.safe_dump(doc, sort_keys=False, allow_unicode=True))
PY
)"
    else
      base="$(cat "$dir/docker-compose.yml")"
      warn "Ce Paperclip n'est pas routé par Traefik : ses ports publiés sont conservés (sinon il deviendrait injoignable)."
    fi
    # Contrôle de l'ensemble AVANT de toucher aux fichiers d'origine.
    printf '%s\n' "$base" >"$dir/.ottho-check-base.yml"; printf '%s\n' "$override" >"$dir/.ottho-check-over.yml"
    if ! (cd "$dir" && docker compose -f .ottho-check-base.yml -f .ottho-check-over.yml config --quiet) 2>/dev/null; then
      rm -f "$dir/.ottho-check-base.yml" "$dir/.ottho-check-over.yml"
      fail "La configuration Paperclip obtenue serait invalide : rien n'a été modifié."
    fi
    rm -f "$dir/.ottho-check-base.yml" "$dir/.ottho-check-over.yml"
    printf '%s\n' "$override" | write_file "$dir/docker-compose.ottho.yml" 644
    printf '%s\n' "$base" | write_file "$dir/docker-compose.yml" 644
    python3 - "$dir/.env" <<'PY' | write_file "$dir/.env" 600
import os, sys
lines = open(sys.argv[1], encoding="utf-8").read().splitlines() if os.path.exists(sys.argv[1]) else []
lines = [l for l in lines if not l.startswith("COMPOSE_FILE=")]
lines.append("COMPOSE_FILE=docker-compose.yml:docker-compose.ottho.yml")
print("\n".join(lines))
PY
    (cd "$dir" && docker compose config --quiet && docker compose --progress quiet up -d) >/dev/null
    ctr="$existing"
  fi
else
  step "Installation de Paperclip"
  dir=/docker/paperclip
  [ -f "$dir/.env.admin" ] && env_has "$dir/.env.admin" ADMIN_EMAIL || [ -f "$dir/data/instances/default/config.json" ] \
    || fail "Compte administrateur absent : lance toi-même « sudo ottho-hermes secret paperclip », puis relance."
  if [ "$DRY" -eq 1 ]; then
    info "[simulation] $dir/docker-compose.yml (https://$HOST, réseau cockpit $BUS_IP, ${MEM} Mo)"
  else
    install -d -m 755 "$dir"
    [ -d "$dir/data" ] || new_dir_owned "$dir/data" 700 1000   # uid du compte « node » de l'image
    python3 "$OH_KIT/lib/plan.py" render "$OH_PLAN" "$OH_KIT/templates/paperclip/docker-compose.yml" "${vars[@]}" | write_file "$dir/docker-compose.yml" 644
    (cd "$dir" && docker compose config --quiet && docker compose --progress quiet up -d) >/dev/null
    ctr=paperclip
  fi
fi

if [ "$DRY" -eq 0 ]; then
  info "Démarrage de Paperclip (premier démarrage : jusqu'à 4 minutes, création du compte administrateur)…"
  wait_healthy "$ctr" 420 || fail "Paperclip n'est pas sain : sudo docker logs --tail 80 $ctr"
  ok "Paperclip en marche"
  logs="$(docker logs "$ctr" 2>&1 || true)"
  if [ -z "$existing" ] && grep -q "Created admin user" <<<"$logs"; then
    ok "Compte administrateur créé ; inscription publique fermée"
    # Le mot de passe ne sert qu'au premier démarrage : il ne reste pas dans l'environnement du conteneur.
    if env_has "$dir/.env.admin" ADMIN_PASSWORD; then
      sed -i '/^ADMIN_PASSWORD=/d' "$dir/.env.admin"
      (cd "$dir" && docker compose --progress quiet up -d) >/dev/null
      wait_healthy "$ctr" 300 || warn "Paperclip lent à redémarrer."
      ok "Mot de passe initial retiré de l'environnement du conteneur"
    fi
  fi
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "https://$HOST/api/health" || true)"
  [ "$code" = 200 ] && ok "https://$HOST répond (HTTPS)" || warn "https://$HOST répond $code (le certificat peut prendre une minute)."
fi
step "Paperclip prêt"
info "Ouvre https://$HOST et connecte-toi avec l'e-mail saisi. Crée ton entreprise, puis tes agents."
