#!/usr/bin/env bash
# Met à l'écart un agent ou une cellule que le plan ne contient plus. Jamais automatique, jamais définitif :
# arrêt, archive datée dans /opt/ottho-hermes/backups, puis déplacement dans /docker/_retires. Rien n'est supprimé.
#   ottho-hermes retire agent <profil> [--dry-run]     sa cellule s'arrête le temps de l'opération
#   ottho-hermes retire cellule <id> [--dry-run]       tous les agents de la cellule sont mis à l'écart avec elle
# shellcheck source=../lib/common.sh
. "$OH_KIT/lib/common.sh"
need_root
plan_require
need_cmd docker

USAGE="usage : ottho-hermes retire agent <profil> | retire cellule <id>   (option --dry-run)"
DRY=0 ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    -*) fail "Option inconnue : $1" ;;
    *) ARGS+=("$1") ;;
  esac
  shift
done
[ ${#ARGS[@]} -eq 2 ] || fail "$USAGE"
KIND="${ARGS[0]}" ID="${ARGS[1]}"
case "$KIND" in agent|cellule) ;; *) fail "$USAGE" ;; esac
[[ "$ID" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "Nom inattendu : $ID"

PLANPY=(python3 "$OH_KIT/lib/plan.py")
# Seul ce qui est présent sur le serveur ET absent du plan peut être mis à l'écart.
line="$("${PLANPY[@]}" unplanned "$OH_PLAN" | awk -v k="$KIND" -v id="$ID" '$1 == k && $2 == id && !f {print; f = 1}')"
if [ -z "$line" ]; then
  fail "Rien à mettre à l'écart sous « $KIND $ID » : absent du serveur, ou encore dans le plan (retire-le d'abord de plan.json, envoie le plan avec push-plan, puis relance). Liste : sudo ottho-hermes verify, rubrique « hors plan »."
fi
if [ "$KIND" = agent ]; then
  read -r _ _ CELL <<<"$line"
  SRC="$OH_CELLS_DIR/$CELL/data/profiles/$ID"
else
  CELL="$ID"
  SRC="$OH_CELLS_DIR/$CELL"
fi
CTR="hermes-$CELL"
RETIRED="$OH_DOCKER_ROOT/_retires"
DEST="$RETIRED/$OH_RUN_ID-$KIND-$ID"
ARCHIVE="$OH_BACKUPS/$OH_RUN_ID/retire-$KIND-$ID.tar.gz"

step "Mise à l'écart : $KIND $ID"
need_kb="$(du -sk "$SRC" | cut -f1)"
install -d -m 700 "$OH_BACKUPS"
free_kb="$(df -Pk "$OH_BACKUPS" | awk 'NR == 2 {print $4}')"
[ "$free_kb" -gt $((need_kb + 524288)) ] \
  || fail "Espace disque insuffisant pour l'archive ($((need_kb / 1024)) Mo à sauvegarder, $((free_kb / 1024)) Mo libres). Rien n'a été modifié."
if [ "$DRY" -eq 1 ]; then
  info "[simulation] arrêt de $CTR"
  info "[simulation] archive $ARCHIVE ($((need_kb / 1024)) Mo avant compression)"
  info "[simulation] $SRC → $DEST"
  [ "$KIND" = agent ] && info "[simulation] redémarrage de $CTR sans cet agent"
  info "Simulation : rien n'a été modifié."
  exit 0
fi

# 1. Arrêt. Quoi qu'il arrive avant le déplacement, une cellule qui tournait est relancée telle quelle.
was_running="$(docker inspect -f '{{.State.Running}}' "$CTR" 2>/dev/null || echo false)"
resume() { [ "$was_running" != true ] || docker start "$CTR" >/dev/null 2>&1 || true; }
if [ "$was_running" = true ]; then
  docker stop -t 60 "$CTR" >/dev/null || fail "Arrêt de $CTR impossible : rien n'a été modifié."
  ok "$CTR arrêté"
fi

# 2. Archive datée, relue avant d'aller plus loin (elle contient des secrets : root seulement).
install -d -m 700 "$OH_BACKUPS/$OH_RUN_ID"
if ! (umask 077; tar -C "$(dirname "$SRC")" -czf "$ARCHIVE" "$(basename "$SRC")") || ! tar -tzf "$ARCHIVE" >/dev/null; then
  resume; fail "Archive impossible ou illisible : $KIND $ID laissé en place."
fi
ok "Archive : $ARCHIVE"

# 3. Mise à l'écart.
install -d -m 700 -o root -g root "$RETIRED"
if [ "$KIND" = cellule ]; then
  # Le numéro (uid, adresse) reste réservé tant que ce dossier existe : aucune autre cellule ne le reprendra.
  "${PLANPY[@]}" cells-retire "$OH_PLAN" "$CELL" "$DEST" || { resume; fail "Registre des cellules non mis à jour : cellule laissée en place."; }
  if [ -f "$SRC/docker-compose.yml" ]; then
    (cd "$SRC" && docker compose --progress quiet down) >/dev/null || { resume; fail "Conteneur de $CELL non retiré : cellule laissée en place."; }
  fi
fi
mv "$SRC" "$DEST" || { resume; fail "Déplacement impossible : $KIND $ID laissé en place."; }
ok "Mis à l'écart : $DEST"

if [ "$KIND" = agent ]; then
  profiles="$ID"
  if [ "$was_running" = true ]; then
    docker start "$CTR" >/dev/null
    wait_healthy "$CTR" 420 || fail "$CTR ne redevient pas sain : sudo docker logs --tail 80 $CTR"
    ok "$CTR relancé sans $ID"
  fi
else
  profiles="$(find "$DEST/data/profiles" -mindepth 1 -maxdepth 1 -type d -printf '%f ' 2>/dev/null || true)"
fi

# 4. Agents restants : le lien vers un profil mis à l'écart ne sert plus (sa clé est partie avec lui).
while read -r acell aprof; do
  peers="$(hermes_in "$acell" -p "$aprof" peer list </dev/null 2>/dev/null || true)"
  for gone in $profiles; do
    grep -q "^${gone}[[:space:]]" <<<"$peers" || continue
    hermes_in "$acell" -p "$aprof" peer remove "$gone" </dev/null >/dev/null 2>&1 \
      && ok "Lien $aprof → $gone retiré" || warn "Lien $aprof → $gone à retirer : hermes -p $aprof peer remove $gone"
  done
done < <(plan_get agents | python3 -c 'import json,sys; [print(a["cell"], a["profile"]) for a in json.load(sys.stdin)]')

step "Mise à l'écart terminée"
info "À faire toi-même maintenant : révoquer ce qui servait à $KIND $ID."
info "  - bot Telegram : @BotFather, /revoke (nouveau jeton) ou /deletebot (bot supprimé) ;"
info "  - clé de modèle qui ne sert qu'à lui, ou connexion OAuth : console du fournisseur."
info "Ensuite : sudo ottho-hermes deploy (organisation et SOUL des autres agents), puis verify."
info "Revenir en arrière : sudo mv $DEST $SRC, remettre $ID dans le plan, puis deploy."
