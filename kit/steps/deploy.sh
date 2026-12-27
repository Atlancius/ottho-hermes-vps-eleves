#!/usr/bin/env bash
# Déploie les cellules Hermes et l'organisation décrites dans le plan. Rejouable.
# Options :
#   --update-images   reprend la dernière image de base (sinon l'empreinte déjà enregistrée est réutilisée)
#   --force-souls     réécrit les SOUL.md même s'ils ont été modifiés depuis le dernier déploiement
#   --rewrite-org     réécrit organisation.yaml depuis le plan même s'il a été modifié (cockpit)
#   --only <cellule>  limite le déploiement à une cellule
# shellcheck source=../lib/common.sh
. "$OH_KIT/lib/common.sh"
need_root
plan_require
need_cmd docker

UPDATE_IMAGES=0 FORCE_SOULS=0 REWRITE_ORG=0 ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --update-images) UPDATE_IMAGES=1 ;;
    --force-souls) FORCE_SOULS=1 ;;
    --rewrite-org) REWRITE_ORG=1 ;;
    --only) ONLY="${2:?--only <cellule>}"; shift ;;
    *) fail "Option inconnue : $1" ;;
  esac
  shift
done

STATE="$OH_ROOT/state"
install -d -m 700 "$STATE"
PLANPY=(python3 "$OH_KIT/lib/plan.py")
PROVIDER="$(plan_get provider)"
BUS="$(plan_get network.bus_name)"
docker network inspect "$BUS" >/dev/null 2>&1 || fail "Réseau $BUS absent : lance d'abord « ottho-hermes prepare »."
NEEDS_AGENT_BUS="$(plan_get d.needs_agent_bus)"
if [ "$NEEDS_AGENT_BUS" = true ]; then
  docker network inspect "$(plan_get network.agent_bus_name)" >/dev/null 2>&1 || fail "Réseau agent-bus absent : relance « ottho-hermes prepare »."
fi
[ -d "$OH_SHARED_DIR/hooks" ] || fail "Outils partagés absents : relance « ottho-hermes prepare »."
# Hook et outils repris du kit à chaque déploiement : après une mise à jour du kit, aucun agent ne garde l'ancien.
for f in team_perimeter.py ottho_env_set.py; do
  write_file "$OH_SHARED_DIR/hooks/$f" 755 root:root <"$OH_KIT/templates/hooks/$f"
done

# json_get <fichier> <clé> : lit une clé de premier niveau d'un JSON d'état.
json_get() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])) if __import__("os").path.exists(sys.argv[1]) else {}; print(d.get(sys.argv[2],""))' "$1" "$2"; }
json_set() { python3 - "$1" "$2" "$3" <<'PY'
import json, os, sys
path, key, val = sys.argv[1:4]
d = json.load(open(path)) if os.path.exists(path) else {}
d[key] = val
tmp = path + ".tmp"
with open(tmp, "w") as fh:
    json.dump(d, fh, indent=2, sort_keys=True)
os.chmod(tmp, 0o600)
os.replace(tmp, path)
PY
}
sha_of() { sha256sum | cut -d' ' -f1; }

mapfile -t CELLS < <(plan_get cells | python3 -c 'import json,sys; [print(c["id"]) for c in json.load(sys.stdin)]')
if [ -n "$ONLY" ]; then
  [[ " ${CELLS[*]} " == *" $ONLY "* ]] || fail "Cellule inconnue dans le plan : $ONLY (cellules du plan : ${CELLS[*]})."
fi
# uid et adresse de chaque cellule : fixés au premier déploiement, relus ensuite. Une cellule ajoutée, retirée ou
# déplacée dans le plan ne change donc jamais ceux des autres.
"${PLANPY[@]}" cells-register "$OH_PLAN" || fail "Registre des cellules impossible à écrire ($STATE/cells.json)."

# ---------------------------------------------------------------- image
step "Image des cellules"
BASE_REF="$(plan_get hermes.image):$(plan_get hermes.tag)"
pinned="$(json_get "$STATE/images.json" base)"
if [ -z "$pinned" ] || [ "$UPDATE_IMAGES" -eq 1 ] || [ "$(json_get "$STATE/images.json" base_tag)" != "$BASE_REF" ]; then
  info "Téléchargement de $BASE_REF…"
  docker pull -q "$BASE_REF" >/dev/null
  repo="$(plan_get hermes.image)"
  pinned="$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$BASE_REF" \
    | awk -v p="$repo@sha256:" 'index($0, p) == 1 && !f {print; f = 1}')"
  [ -n "$pinned" ] || fail "Empreinte introuvable pour $BASE_REF."
  json_set "$STATE/images.json" base "$pinned"
  json_set "$STATE/images.json" base_tag "$BASE_REF"
  ok "Base épinglée : $pinned"
else
  docker image inspect "$pinned" >/dev/null 2>&1 || docker pull -q "$pinned" >/dev/null
  ok "Base déjà épinglée : $pinned"
fi
short="${pinned##*sha256:}"; short="${short:0:12}"
# Le tag suit aussi le contenu du dossier de construction : une mise à jour du kit reconstruit l'image.
ctx="$(cd "$OH_KIT/templates/cell" && sha256sum Dockerfile ottho-uid-first.sh | sha256sum | cut -c1-8)"
CELL_IMAGE="ottho-hermes-cell:$short-$ctx"
# Entrée d'origine de la base (image Hostinger : précédée de ottho-uid-first dans le compose).
BASE_ENTRYPOINT="$(docker image inspect -f '{{join .Config.Entrypoint " "}}' "$pinned")"
[[ "$BASE_ENTRYPOINT" =~ ^/[A-Za-z0-9/._-]+$ ]] || BASE_ENTRYPOINT=""
if ! docker image inspect "$CELL_IMAGE" >/dev/null 2>&1; then
  info "Construction de $CELL_IMAGE (1 à 3 minutes)…"
  docker build -q --network host --build-arg "BASE_IMAGE=$pinned" -t "$CELL_IMAGE" "$OH_KIT/templates/cell" >/dev/null
fi
ok "Image des cellules : $CELL_IMAGE"

GUARD="$OH_KIT/templates/guardrails.json"
HOOK_CMD="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["hook_command"])' "$GUARD")"

# apply_config <cellule> <profil|--root> <rôle> [provider model]
apply_config() {
  local cell="$1" profile="$2" role="$3" provider="${4:-}" model="${5:-}" spec
  spec="$(python3 - "$GUARD" "$profile" "$role" "$provider" "$model" "$HOOK_CMD" <<'PY'
import json, sys
guard, profile, role, provider, model, hook = sys.argv[1:7]
g = json.load(open(guard))
policy = g["smart_policy"]
spec = {"deny": g["deny"], "deny_retired": g.get("deny_retired", []),
        "smart_policy": policy.get(role, policy["root"]) + "\n" + policy["commun"]}
if profile == "--root":
    spec.update({"root": True, "multiplex": True})
else:
    spec.update({"profile": profile, "hook_command": hook})
if provider and model:
    spec["model"] = {"provider": provider, "model": model}
print(json.dumps(spec, ensure_ascii=False))
PY
)"
  docker exec -i -u hermes "hermes-$cell" /opt/hermes/.venv/bin/python - "$spec" <"$OH_KIT/lib/hermes_profile.py" >/dev/null
}

# ---------------------------------------------------------------- cellules
ORG_YAML="$("${PLANPY[@]}" org-yaml "$OH_PLAN")"

for cell in "${CELLS[@]}"; do
  [ -n "$ONLY" ] && [ "$cell" != "$ONLY" ] && continue
  step "Cellule $cell"
  dir="$OH_CELLS_DIR/$cell"
  uid="$(plan_get "d.cells.$cell.uid")"
  install -d -m 755 -o root -g root "$dir"
  [ -d "$dir/data" ] || new_dir_owned "$dir/data" 700 "$uid"

  # Identifiants du dashboard interne (lus par le cockpit) : générés une fois, jamais affichés.
  dash="$dir/.env.dashboard"
  if [ ! -f "$dash" ]; then
    user="cockpit"
    pass="$(gen_hex 24)"
    # Secret de signature en base64 : Hermes essaie d'abord base64 (une chaîne hexadécimale passerait aussi
    # ce décodage et donnerait une autre clé). Le cockpit en reçoit la forme hexadécimale (cells.json).
    secret="$(python3 -c 'import base64,secrets; print(base64.b64encode(secrets.token_bytes(32)).decode())')"
    umask 077
    {
      printf 'HERMES_DASHBOARD_BASIC_AUTH_USERNAME=%s\nHERMES_DASHBOARD_BASIC_AUTH_PASSWORD=%s\nHERMES_DASHBOARD_BASIC_AUTH_SECRET=%s\n' "$user" "$pass" "$secret"
      # Mêmes valeurs sous les noms attendus par l'image Hostinger.
      printf 'ADMIN_USERNAME=%s\nADMIN_PASSWORD=%s\nDASHBOARD_AUTH_SECRET=%s\n' "$user" "$pass" "$secret"
    } >"$dash"
    umask 027
    chmod 600 "$dash"; chown root:root "$dash"
    unset pass secret
    ok "Identifiants du dashboard interne générés"
  fi
  # Jeton de déploiement (Hermes >= 1.0) : seul accès machine accepté par le dashboard ET par la Webapp de la
  # gateway (image Hostinger). Lu par le cockpit (cells.json) ; ajouté aux cellules installées avant le kit 1.4.0.
  if ! grep -q '^HERMES_DASHBOARD_SESSION_TOKEN=.' "$dash"; then
    printf 'HERMES_DASHBOARD_SESSION_TOKEN=%s\n' "$(gen_hex 32)" >>"$dash"
    ok "Jeton de déploiement du dashboard interne généré"
  fi

  tpl="$OH_KIT/templates/cell/compose.generic.yml"
  if [ "$PROVIDER" = hostinger ] && [[ "$(plan_get hermes.image)" == *hostinger* ]]; then
    tpl="$OH_KIT/templates/cell/compose.hostinger.yml"
    [ -n "$BASE_ENTRYPOINT" ] || fail "Entrée de l'image Hostinger illisible ou inattendue : déploiement arrêté."
  fi
  compose="$("${PLANPY[@]}" render "$OH_PLAN" "$tpl" --cell "$cell" --var "CELL_IMAGE=$CELL_IMAGE" --var "BASE_ENTRYPOINT=$BASE_ENTRYPOINT")" \
    || fail "Rendu du compose de $cell impossible."
  printf '%s\n' "$compose" | write_file "$dir/docker-compose.yml" 644
  files="docker-compose.yml"
  if [ "$NEEDS_AGENT_BUS" = true ] && plan_get d.api_server_cells | grep -q "\"$cell\""; then
    "${PLANPY[@]}" render "$OH_PLAN" "$OH_KIT/templates/cell/compose.agentbus.yml" | write_file "$dir/docker-compose.agentbus.yml" 644
    files="$files:docker-compose.agentbus.yml"
  fi
  printf 'COMPOSE_PROJECT_NAME=cell-%s\nCOMPOSE_FILE=%s\n' "$cell" "$files" | write_file "$dir/.env" 600 root:root
  (cd "$dir" && docker compose config --quiet) || fail "Compose invalide pour $cell."

  first_boot=0
  docker inspect "hermes-$cell" >/dev/null 2>&1 || first_boot=1
  (cd "$dir" && docker compose --progress quiet up -d --remove-orphans) >/dev/null
  info "Démarrage de hermes-$cell (premier démarrage : 1 à 3 minutes)…"
  wait_healthy "hermes-$cell" 420 || fail "hermes-$cell n'est pas sain : sudo docker logs --tail 80 hermes-$cell"
  ok "hermes-$cell en marche ($(docker exec "hermes-$cell" hermes --version 2>/dev/null | awk 'NR == 1 {print substr($0, 1, 60)}'))"

  # Configuration racine : multiplexage (une seule gateway pour tous les bots) + garde-fous.
  apply_config "$cell" --root root
  ok "Configuration racine : gateway multiplexée, garde-fous"

  # Profils de la cellule.
  mapfile -t AGENTS < <(plan_get agents | python3 -c 'import json,sys; [print(a["id"]) for a in json.load(sys.stdin) if a["cell"]==sys.argv[1]]' "$cell")
  for aid in "${AGENTS[@]}"; do
    read -r profile role provider model < <(plan_get agents | python3 -c '
import json,sys
a=[x for x in json.load(sys.stdin) if x["id"]==sys.argv[1]][0]
print(a["profile"], a["role"], a["model"]["provider"], a["model"]["model"])' "$aid")
    desc="$(plan_get agents | python3 -c '
import json,sys
a=[x for x in json.load(sys.stdin) if x["id"]==sys.argv[1]][0]
m=(a.get("mission") or a["name"]).strip().replace("\n"," ")
print(m[:240])' "$aid")"
    created=0
    if [ ! -d "$dir/data/profiles/$profile" ]; then
      created=1
      hermes_in "$cell" profile create "$profile" --no-alias --description "$desc" >/dev/null
      ok "Profil $profile créé"
    fi
    apply_config "$cell" "$profile" "$role" "$provider" "$model"

    # SOUL.md : réécrit seulement s'il n'a pas été modifié à la main depuis le dernier déploiement (un profil neuf
    # reçoit toujours le sien, même si un agent du même nom a déjà existé).
    soulf="$dir/data/profiles/$profile/SOUL.md"
    want="$("${PLANPY[@]}" soul "$OH_PLAN" "$aid" "$OH_KIT/templates/souls")"
    want_sha="$(printf '%s' "$want" | sha_of)"
    last_sha="$(json_get "$STATE/souls.json" "$cell/$profile")"
    cur_sha="$( [ -f "$soulf" ] && sha_of <"$soulf" || echo none)"
    if [ "$cur_sha" = "$want_sha" ]; then
      :
    elif [ "$FORCE_SOULS" -eq 1 ] || [ "$created" -eq 1 ] || [ -z "$last_sha" ] || [ "$cur_sha" = "$last_sha" ]; then
      [ -f "$soulf" ] && backup_path "$soulf"
      printf '%s' "$want" | docker exec -i -u hermes "hermes-$cell" sh -c "cat > /opt/data/profiles/$profile/SOUL.md"
      json_set "$STATE/souls.json" "$cell/$profile" "$want_sha"
      ok "SOUL de $profile écrit"
    else
      warn "SOUL de $profile modifié depuis le dernier déploiement : conservé (--force-souls pour le remplacer)."
    fi
    ok "Profil $profile : modèle $provider/$model, garde-fous, hook de périmètre"
  done

  hermes_in "$cell" kanban init >/dev/null 2>&1 || warn "Kanban : initialisation à vérifier (hermes kanban init)."
  [ "$first_boot" -eq 1 ] && info "Première installation de la cellule $cell terminée."
done

# ---------------------------------------------------------------- organisation
step "Organisation"
orgf="$OH_SHARED_DIR/org/organisation.yaml"
# Installation 1.x : agents Paperclip ajoutés par le cockpit (que le cockpit 2.x ne gère plus), retirés avec sauvegarde.
# Paperclip lui-même n'est pas touché.
if [ -f "$orgf" ] && grep -q paperclip "$orgf"; then
  if ! python3 -c 'import yaml' 2>/dev/null; then
    warn "organisation.yaml cite Paperclip et PyYAML est absent : sudo apt-get install python3-yaml, puis relance deploy."
  else
    strip_rc=0
    stripped="$("${PLANPY[@]}" org-strip-paperclip "$orgf")" || strip_rc=$?
    if [ "$strip_rc" -eq 0 ]; then
      printf '%s' "$stripped" | write_file "$orgf" 644 root:root
      ok "organisation.yaml : entrées Paperclip retirées (ancienne version sauvegardée)"
    elif [ "$strip_rc" -ne 3 ]; then
      warn "organisation.yaml : entrées Paperclip non retirées automatiquement (voir ci-dessus) ; --rewrite-org pour le régénérer depuis le plan."
    fi
  fi
fi
want_sha="$(printf '%s' "$ORG_YAML" | sha_of)"
last_sha="$(json_get "$STATE/org.json" sha)"
cur_sha="$( [ -f "$orgf" ] && sha_of <"$orgf" || echo none)"
if [ "$cur_sha" = "$want_sha" ]; then
  ok "organisation.yaml à jour"
elif [ ! -f "$orgf" ] || [ "$REWRITE_ORG" -eq 1 ] || [ "$cur_sha" = "$last_sha" ]; then
  printf '%s' "$ORG_YAML" | write_file "$orgf" 644 root:root
  json_set "$STATE/org.json" sha "$want_sha"
  ok "organisation.yaml écrit (maître → cadres → équipes)"
else
  warn "organisation.yaml a été modifié (cockpit ?) : conservé. --rewrite-org pour le régénérer depuis le plan."
fi

# ---------------------------------------------------------------- liens entre cellules (peer)
# Gateway multiplexée : chaque cellule reliée ouvre UN serveur API (port 8642, réseau interne agent-bus).
# Un profil nommé y est servi sous /p/<profil>/ et n'accepte que SA PROPRE clé (API_SERVER_KEY de son
# .env), jamais celle de la cellule. Un pair = un profil cible ; les clés ne passent jamais en argument.
mapfile -t PEERS < <(plan_get d.peers | python3 -c 'import json,sys; [print(p["caller_cell"], p["caller_profile"], p["target_cell"], p["target_profile"], p["url"]) for p in json.load(sys.stdin)]')
if [ "${#PEERS[@]}" -gt 0 ]; then
  step "Liens entre cellules (hermes peer)"
  # 1. Serveur API racine de chaque cellule reliée (sa clé racine est exigée pour démarrer).
  mapfile -t SERVERS < <(plan_get d.api_server_cells | python3 -c 'import json,sys; [print(c) for c in json.load(sys.stdin)]')
  for cell in "${SERVERS[@]}"; do
    envf=/opt/data/.env
    cell_env_has "$cell" "$envf" API_SERVER_KEY || gen_hex 32 | cell_env_set "$cell" "$envf" API_SERVER_KEY
    printf 'true\n' | cell_env_set "$cell" "$envf" API_SERVER_ENABLED
    printf '0.0.0.0\n' | cell_env_set "$cell" "$envf" API_SERVER_HOST
    printf '8642\n' | cell_env_set "$cell" "$envf" API_SERVER_PORT
    ok "Serveur API de la cellule $cell (port 8642, réseau interne)"
  done
  # 2. Clé propre à chaque profil joignable depuis une autre cellule.
  mapfile -t TARGETS < <(plan_get d.api_targets | python3 -c 'import json,sys; [print(t["cell"], t["profile"]) for t in json.load(sys.stdin)]')
  for line in "${TARGETS[@]}"; do
    read -r tcell tprof <<<"$line"
    tenv="/opt/data/profiles/$tprof/.env"
    cell_env_has "$tcell" "$tenv" API_SERVER_KEY || gen_hex 32 | cell_env_set "$tcell" "$tenv" API_SERVER_KEY
    ok "Clé d'accès propre au profil $tprof"
  done
  # 3. Chaque appelant reçoit la clé du profil cible (HERMES_PEER_<PROFIL>_KEY) puis enregistre le pair.
  for line in "${PEERS[@]}"; do
    read -r ccell cprof tcell tprof url <<<"$line"
    var="HERMES_PEER_$(printf '%s' "$tprof" | tr '[:lower:]-' '[:upper:]_')_KEY"
    cell_env_get "$tcell" "/opt/data/profiles/$tprof/.env" API_SERVER_KEY \
      | cell_env_set "$ccell" "/opt/data/profiles/$cprof/.env" "$var" \
      || fail "Clé du profil $tprof non transmise à $cprof."
    hermes_in "$ccell" -p "$cprof" peer add "$tprof" --url "$url" --note "$tprof (cellule $tcell)" </dev/null >/dev/null
    hermes_in "$ccell" -p "$cprof" peer list </dev/null | grep -E "^${tprof}[[:space:]].*\[key set\]" >/dev/null \
      || fail "Pair $tprof enregistré sans clé pour $cprof."
    ok "$cprof → $tprof (cellule $tcell) : hermes peer dm $tprof \"…\""
  done
fi

# ---------------------------------------------------------------- redémarrage contrôlé
step "Prise en compte"
for cell in "${CELLS[@]}"; do
  [ -n "$ONLY" ] && [ "$cell" != "$ONLY" ] && continue
  docker restart "hermes-$cell" >/dev/null
done
for cell in "${CELLS[@]}"; do
  [ -n "$ONLY" ] && [ "$cell" != "$ONLY" ] && continue
  wait_healthy "hermes-$cell" 420 || fail "hermes-$cell ne redevient pas sain après redémarrage."
  ok "hermes-$cell relancé avec sa configuration"
done

# ---------------------------------------------------------------- cockpit (s'il est installé)
# La clé des jetons du cockpit dépend de la version de Hermes : rafraîchie après chaque déploiement.
ccells=/docker/cockpit/secrets/cells.json
if [ -f "$ccells" ] && docker inspect cockpit-gateway >/dev/null 2>&1; then
  step "Cockpit"
  new_cells="$(python3 "$OH_KIT/lib/cockpit_cells.py" "$OH_PLAN" "$OH_CELLS_DIR")" || fail "Raccordement du cockpit impossible (cockpit_cells.py)."
  if printf '%s\n' "$new_cells" | cmp -s - "$ccells"; then
    ok "Cockpit raccordé (inchangé)"
  elif printf '%s\n' "$new_cells" | python3 -c 'import json,sys; a=json.load(sys.stdin); b=json.load(open(sys.argv[1])); sys.exit(0 if set(a)==set(b) else 1)' "$ccells"; then
    printf '%s\n' "$new_cells" | write_file "$ccells" 600 10050:10050
    docker restart cockpit-gateway >/dev/null
    ok "Cockpit raccordé aux cellules mises à jour (cockpit-gateway relancé)"
  else
    warn "Les cellules du plan ont changé : relance « ottho-hermes cockpit » pour raccorder le cockpit."
  fi
  unset new_cells
fi

# ---------------------------------------------------------------- présents sur le serveur, absents du plan
# Signalés seulement : une mise à l'écart est toujours une commande explicite (ottho-hermes retire).
mapfile -t UNPLANNED < <("${PLANPY[@]}" unplanned "$OH_PLAN")
if [ "${#UNPLANNED[@]}" -gt 0 ]; then
  step "Hors plan"
  for line in "${UNPLANNED[@]}"; do
    read -r kind id cell <<<"$line"
    if [ "$kind" = cellule ]; then
      warn "Cellule $id présente sur le serveur mais absente du plan : elle reste en place. Pour la mettre à l'écart : sudo ottho-hermes retire cellule $id"
    else
      warn "Agent $id (cellule $cell) présent sur le serveur mais absent du plan : il reste servi par sa cellule. Garde-le en l'ajoutant au plan, ou mets-le à l'écart : sudo ottho-hermes retire agent $id"
    fi
  done
fi

step "Déploiement terminé"
info "Il reste à saisir les secrets (jetons Telegram, clé du fournisseur de modèle) :"
info "  sudo ottho-hermes secret help"
