#!/usr/bin/env bash
# Saisie des secrets, à lancer TOI-MÊME dans un terminal (jamais par un agent ni dans le chat de Claude).
# La saisie est masquée ; la valeur est écrite directement dans le .env du profil (600) et jamais affichée.
#
#   sudo ottho-hermes secret telegram <agent>        jeton du bot Telegram + ton identifiant Telegram
#   sudo ottho-hermes secret model <VARIABLE> [cellule]
#                                                     clé du fournisseur de modèle (ex. OPENROUTER_API_KEY)
#                                                     copiée dans tous les profils de la cellule (ou de toutes)
#   sudo ottho-hermes secret login <agent> <fournisseur>
#                                                     connexion OAuth interactive (ex. openai-codex)
#   sudo ottho-hermes secret paperclip               compte administrateur de Paperclip
#   sudo ottho-hermes secret hostinger               jeton API Hostinger (pare-feu géré, facultatif)
#   sudo ottho-hermes secret list                    quels secrets sont présents (oui/non, jamais la valeur)
# shellcheck source=../lib/common.sh
. "$OH_KIT/lib/common.sh"
need_root
plan_require

usage() { awk 'NR > 1 && (!/^#/ || /shellcheck/) {exit} NR > 1 {sub(/^# ?/, ""); print}' "$0"; }

need_tty() {
  [ -t 0 ] || fail "Cette commande se lance toi-même dans un terminal (saisie masquée) : ssh -t <serveur> sudo ottho-hermes secret …"
}

ask_hidden() { # invite -> variable globale REPLY_SECRET
  local a b
  printf '%s : ' "$1" >/dev/tty
  IFS= read -rs a </dev/tty; printf '\n' >/dev/tty
  [ -n "$a" ] || fail "Saisie vide : rien n'a été modifié."
  if [ "${2:-}" = confirm ]; then
    printf 'Confirme : ' >/dev/tty
    IFS= read -rs b </dev/tty; printf '\n' >/dev/tty
    [ "$a" = "$b" ] || fail "Les deux saisies diffèrent : rien n'a été modifié."
  fi
  REPLY_SECRET="$a"
}

agent_field() { # agent champ
  plan_get agents | python3 -c '
import json,sys
m=[a for a in json.load(sys.stdin) if a["id"]==sys.argv[1]]
if not m: sys.exit(3)
print(m[0][sys.argv[2]])' "$1" "$2" || fail "Agent inconnu dans le plan : $1"
}

profile_env() { # cellule profil -> chemin du .env DANS le conteneur (écrit par cell_env_set)
  docker exec -u hermes "hermes-$1" test -d "/opt/data/profiles/$2" \
    || fail "Profil $2 absent dans la cellule $1 (ou cellule arrêtée) : lance d'abord « ottho-hermes deploy »."
  printf '/opt/data/profiles/%s/.env' "$2"
}

tg_api() { # jeton méthode -> JSON (le jeton passe par la config curl sur stdin, jamais par argv)
  printf 'url = "https://api.telegram.org/bot%s/%s"\n' "$1" "$2" | curl -sS --max-time 15 -K - 2>/dev/null || true
}

restart_cell() {
  info "Redémarrage de hermes-$1 pour prendre en compte le secret…"
  docker restart "hermes-$1" >/dev/null
  wait_healthy "hermes-$1" 300 && ok "hermes-$1 relancé" || warn "hermes-$1 lent à redémarrer : vérifie avec sudo ottho-hermes status"
}

cmd="${1:-help}"; shift || true
case "$cmd" in
  help|-h|--help) usage ;;

  telegram)
    need_tty
    agent="${1:?usage : secret telegram <agent>}"
    cell="$(agent_field "$agent" cell)"; profile="$(agent_field "$agent" profile)"
    envf="$(profile_env "$cell" "$profile")"
    host_envf="$OH_CELLS_DIR/$cell/data/profiles/$profile/.env"
    echo "Bot Telegram de l'agent « $(agent_field "$agent" name) » (profil $profile, cellule $cell)."
    echo "Jeton fourni par @BotFather (format 123456789:ABC…). La saisie ne s'affiche pas."
    ask_hidden "Jeton du bot"
    tok="$REPLY_SECRET"; unset REPLY_SECRET
    [[ "$tok" =~ ^[0-9]{6,12}:[A-Za-z0-9_-]{30,}$ ]] || fail "Ce n'est pas un jeton de bot Telegram valide : rien n'a été modifié."
    # Un jeton = un seul profil (sinon la gateway met le doublon en quarantaine).
    tok_sha="$(printf '%s' "$tok" | sha256sum | cut -d' ' -f1)"
    for f in "$OH_CELLS_DIR"/*/data/profiles/*/.env; do
      [ -f "$f" ] && [ ! -L "$f" ] && [ "$f" != "$host_envf" ] || continue
      other="$(grep -m1 '^TELEGRAM_BOT_TOKEN=' "$f" | cut -d= -f2- || true)"
      [ -n "$other" ] && [ "$(printf '%s' "$other" | sha256sum | cut -d' ' -f1)" = "$tok_sha" ] && \
        fail "Ce jeton est déjà utilisé par un autre profil ($f). Crée un bot distinct par agent."
    done
    me="$(tg_api "$tok" getMe)"
    bot="$(printf '%s' "$me" | python3 -c 'import json,sys
try:
    d=json.load(sys.stdin); print(d["result"]["username"] if d.get("ok") else "")
except Exception: print("")')"
    [ -n "$bot" ] || fail "Telegram refuse ce jeton (getMe). Vérifie-le dans @BotFather : rien n'a été modifié."
    ok "Jeton valide : @$bot"
    echo "Ton identifiant Telegram numérique (obtenu avec @userinfobot). Seuls ces comptes pourront parler au bot."
    printf 'Identifiant(s), séparés par des virgules : ' >/dev/tty
    IFS= read -r users </dev/tty
    users="${users// /}"
    [[ "$users" =~ ^[0-9]{5,15}(,[0-9]{5,15})*$ ]] || fail "Identifiant invalide (chiffres uniquement) : rien n'a été modifié."
    printf '%s\n' "$tok" | cell_env_set "$cell" "$envf" TELEGRAM_BOT_TOKEN
    printf '%s\n' "$users" | cell_env_set "$cell" "$envf" TELEGRAM_ALLOWED_USERS
    unset tok
    ok "Bot @$bot relié au profil $profile (accès réservé à $users)"
    restart_cell "$cell"
    echo "Ouvre Telegram, écris à @$bot (/start puis un message) : il doit te répondre."
    echo "Si tu as le cockpit, relance « sudo ottho-hermes cockpit » pour mettre à jour l'alerte de connexion."
    ;;

  model)
    need_tty
    var="${1:?usage : secret model <VARIABLE> [cellule]}"; only="${2:-}"
    [[ "$var" =~ ^[A-Z][A-Z0-9_]{1,40}_(API_KEY|KEY|TOKEN)$ ]] || fail "Nom de variable inattendu : $var (ex. OPENROUTER_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, AI_ROUTER_API_KEY)."
    # Hostinger AI Router : depuis Hermes 1.0, le fournisseur hostinger-router ne lit que AI_ROUTER_API_KEY dans
    # le .env d'un profil (NEXOS_API_KEY n'est repris que par l'entrée de l'image, depuis l'environnement).
    if [ "$var" = NEXOS_API_KEY ]; then
      var=AI_ROUTER_API_KEY
      info "NEXOS_API_KEY est enregistrée sous AI_ROUTER_API_KEY (nom lu par Hermes 1.0 pour hostinger-router)."
    fi
    mapfile -t cells < <(plan_get cells | python3 -c 'import json,sys; [print(c["id"]) for c in json.load(sys.stdin)]')
    [ -z "$only" ] || [[ " ${cells[*]} " == *" $only "* ]] || fail "Cellule inconnue dans le plan : $only (cellules du plan : ${cells[*]}). Rien n'a été modifié."
    ask_hidden "Valeur de $var"
    val="$REPLY_SECRET"; unset REPLY_SECRET
    [ "${#val}" -ge 16 ] || fail "Clé trop courte : rien n'a été modifié."
    n=0
    for cell in "${cells[@]}"; do
      [ -n "$only" ] && [ "$cell" != "$only" ] && continue
      printf '%s\n' "$val" | cell_env_set "$cell" /opt/data/.env "$var"
      while read -r profile; do
        [ -n "$profile" ] || continue
        printf '%s\n' "$val" | cell_env_set "$cell" "$(profile_env "$cell" "$profile")" "$var"
        n=$((n + 1))
      done < <(plan_get agents | python3 -c 'import json,sys; [print(a["profile"]) for a in json.load(sys.stdin) if a["cell"]==sys.argv[1]]' "$cell")
      restart_cell "$cell"
    done
    unset val
    ok "$var enregistrée dans $n profil(s) (valeur jamais affichée)"
    ;;

  login)
    need_tty
    agent="${1:?usage : secret login <agent> <fournisseur>}"; provider="${2:?fournisseur (ex. openai-codex)}"
    [[ "$provider" =~ ^[a-z0-9-]{2,40}$ ]] || fail "Fournisseur invalide."
    cell="$(agent_field "$agent" cell)"; profile="$(agent_field "$agent" profile)"
    echo "Connexion $provider pour le profil $profile (suis les instructions affichées par Hermes)."
    docker exec -it -u hermes "hermes-$cell" hermes -p "$profile" auth add "$provider"
    restart_cell "$cell"
    ;;

  paperclip)
    need_tty
    dir="$(plan_get paperclip.dir 2>/dev/null || true)"; dir="${dir:-/docker/paperclip}"
    install -d -m 755 "$dir"
    envf="$dir/.env.admin"
    [ -f "$envf" ] || install -m 600 /dev/null "$envf"
    # shellcheck disable=SC1112  # apostrophes typographiques voulues
    printf 'Nom affiché de l’administrateur : ' >/dev/tty; IFS= read -r name </dev/tty
    printf 'E-mail de connexion : ' >/dev/tty; IFS= read -r email </dev/tty
    [[ "$email" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[a-z]{2,}$ ]] || fail "E-mail invalide."
    ask_hidden "Mot de passe (12 caractères minimum)" confirm
    [ "${#REPLY_SECRET}" -ge 12 ] || fail "Mot de passe trop court."
    printf '%s\n' "${name:-Admin}" | env_set_stdin "$envf" ADMIN_NAME
    printf '%s\n' "$email" | env_set_stdin "$envf" ADMIN_EMAIL
    printf '%s\n' "$REPLY_SECRET" | env_set_stdin "$envf" ADMIN_PASSWORD
    unset REPLY_SECRET
    ok "Compte administrateur Paperclip enregistré dans $envf (600). Suite : ottho-hermes paperclip"
    ;;

  hostinger)
    need_tty
    echo "Jeton API Hostinger (hPanel → Profil → API). Il sert seulement au pare-feu géré du VPS."
    ask_hidden "Jeton API"
    [ "${#REPLY_SECRET}" -ge 20 ] || fail "Jeton trop court : rien n'a été modifié."
    install -d -m 700 /root/.config/ottho-hermes
    f=/root/.config/ottho-hermes/hostinger.env
    [ -f "$f" ] || install -m 600 /dev/null "$f"
    printf '%s\n' "$REPLY_SECRET" | env_set_stdin "$f" HOSTINGER_API_TOKEN
    unset REPLY_SECRET
    ok "Jeton enregistré ($f, 600). Suite : sudo ottho-hermes security --only hostinger"
    ;;

  list)
    python3 - "$OH_PLAN" "$OH_CELLS_DIR" <<'PY'
import json, os, re, sys
plan = json.load(open(sys.argv[1])); base = sys.argv[2]
def keys(path):
    if os.path.islink(path):
        return set()
    try:
        return {m.group(1) for m in (re.match(r"^([A-Z_][A-Z0-9_]*)=.+", l) for l in open(path)) if m}
    except OSError:
        return set()
print(f"{'agent':<22} {'cellule':<10} {'bot Telegram':<13} {'accès':<7} clés de modèle")
for a in plan["agents"]:
    k = keys(os.path.join(base, a["cell"], "data", "profiles", a["profile"], ".env"))
    models = sorted(x for x in k if x.endswith(("_API_KEY", "_KEY")) and not x.startswith(("API_SERVER", "HERMES_PEER")))
    print(f"{a['id']:<22} {a['cell']:<10} {'oui' if 'TELEGRAM_BOT_TOKEN' in k else ('-' if not a.get('bot') else 'NON'):<13} "
          f"{'oui' if 'TELEGRAM_ALLOWED_USERS' in k else ('-' if not a.get('bot') else 'NON'):<7} {', '.join(models) or 'aucune'}")
PY
    ;;

  *) usage; exit 2 ;;
esac
