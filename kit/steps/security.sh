#!/usr/bin/env bash
# Durcissement du serveur. Chaque partie est rejouable et sauvegarde ce qu'elle modifie.
#   --dry-run           montre ce qui serait fait, sans rien modifier
#   --only <partie>     traefik | ufw | fail2ban | ssh | updates | sysctl | docker | hostinger
#   --ssh-keys-ok       confirme qu'une connexion par clé SSH fonctionne (requis pour couper les mots de passe)
#   --admin-ip <ip>     adresse d'administration jamais bannie par fail2ban (facultatif)
#   --restart-traefik   autorise le redémarrage de Traefik (coupure de quelques secondes des sites)
#   --allow-port <n>    garde ouvert le port d'un service déjà présent (répétable) : 8080 (TCP) ou 51820/udp
#   --close-others      accepte de fermer les autres services qui écoutent sur Internet
# shellcheck source=../lib/common.sh
. "$OH_KIT/lib/common.sh"
need_root
plan_require

DRY=0 ONLY="" SSH_KEYS_OK=0 ADMIN_IP="" RESTART_TRAEFIK=0 CLOSE_OTHERS=0 ALLOW_PORTS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --only) ONLY="${2:?--only <partie>}"; shift ;;
    --ssh-keys-ok) SSH_KEYS_OK=1 ;;
    --admin-ip) ADMIN_IP="${2:?--admin-ip <ip>}"; shift ;;
    --restart-traefik) RESTART_TRAEFIK=1 ;;
    --allow-port)
      [[ "${2:-}" =~ ^([0-9]{1,5})(/(tcp|udp))?$ ]] && [ "${BASH_REMATCH[1]}" -ge 1 ] && [ "${BASH_REMATCH[1]}" -le 65535 ] \
        || fail "--allow-port <numéro> (TCP) ou <numéro>/udp, ex. --allow-port 8080 --allow-port 51820/udp"
      ALLOW_PORTS+=("${BASH_REMATCH[1]}/${BASH_REMATCH[3]:-tcp}"); shift ;;
    --close-others) CLOSE_OTHERS=1 ;;
    *) fail "Option inconnue : $1" ;;
  esac
  shift
done
[ -z "$ADMIN_IP" ] || [[ "$ADMIN_IP" =~ ^[0-9a-fA-F:.]+(/[0-9]{1,3})?$ ]] || fail "--admin-ip invalide."

PARTS="traefik ufw fail2ban ssh updates sysctl docker hostinger"
[ -z "$ONLY" ] || [[ " $PARTS " == *" $ONLY "* ]] || fail "Partie inconnue : $ONLY (parties : ${PARTS// /, })."

kept="${ALLOW_PORTS[*]/%\/tcp/}"   # pour l'affichage : 8080 51820/udp

want() { [ -z "$ONLY" ] || [ "$ONLY" = "$1" ]; }
would() { if [ "$DRY" -eq 1 ]; then info "[simulation] $*"; return 1; fi; return 0; }

# Ports SSH réellement utilisés : union de la configuration (tous les Port et ListenAddress), des sockets en
# écoute de sshd ou de ssh.socket, et des connexions SSH ouvertes en ce moment (dont la session en cours).
# Ne jamais se fier à la seule première ligne « port » : un port oublié au pare-feu = accès perdu.
HAS_SSHD=0
SSH_PORTS=()
if command -v sshd >/dev/null 2>&1; then
  HAS_SSHD=1
  mapfile -t SSH_PORTS < <(
    {
      sshd -T 2>/dev/null | awk '$1=="port" {print $2} $1=="listenaddress" {n=split($2,a,":"); print a[n]}'
      ss -Htlnp 2>/dev/null | awk '/"sshd"|"sshd-session"|"systemd"/ {n=split($4,a,":"); print a[n]}' \
        | while read -r port; do
            # systemd n'écoute pour SSH que via ssh.socket : on ne garde ce port que s'il y est déclaré.
            if ss -Htlnp "sport = :$port" 2>/dev/null | grep -q '"systemd"'; then
              systemctl cat ssh.socket 2>/dev/null | grep -qE "ListenStream=.*[:=]$port\b" && echo "$port"
            else echo "$port"; fi
          done
      ss -Htnp state established 2>/dev/null | awk '/"sshd/ {n=split($3,a,":"); print a[n]}'
    } | grep -E '^[0-9]+$' | sort -un
  )
fi
[ ${#SSH_PORTS[@]} -gt 0 ] || SSH_PORTS=(22)
export DEBIAN_FRONTEND=noninteractive
apt_ensure() {
  local missing=()
  for p in "$@"; do dpkg -s "$p" >/dev/null 2>&1 || missing+=("$p"); done
  [ ${#missing[@]} -eq 0 ] && return 0
  would "installer ${missing[*]}" || return 0
  apt-get update -qq && apt-get install -y -qq "${missing[@]}" >/dev/null
}

# Hôtes publics du kit (cockpit, écrans natifs, Paperclip) : servent aux règles fail2ban.
BASE="$(plan_get base_domain 2>/dev/null || true)"
HOSTS=()
[ "$(plan_get cockpit.enabled)" = true ] && HOSTS+=("$(plan_get cockpit.hostname).$BASE" "$(plan_get cockpit.native_hostname).$BASE")
[ "$(plan_get paperclip.enabled)" = true ] && HOSTS+=("$(plan_get paperclip.hostname).$BASE")

# ------------------------------------------------------------------ Traefik
traefik_container() {
  docker ps --format '{{.Names}} {{.Image}}' | awk 'tolower($2) ~ /traefik/ && !f {print $1; f = 1}'
}

if want traefik && [ "$(plan_get traefik.mode)" = none ]; then
  step "Traefik (entrée HTTPS)"
  info "traefik.mode « none » : aucune entrée web publique (agents joignables par Telegram seulement). Rien à installer."
elif want traefik; then
  step "Traefik (entrée HTTPS)"
  # La santé de Traefik écoute sur 127.0.0.1:8080 : ce port ne doit pas être pris par un autre programme.
  holder="$(ss -Htlnp 'sport = :8080' 2>/dev/null | grep -o 'users:(("[^"]*' | sed 's/users:(("//' | sort -u | grep -v '^traefik$' || true)"
  [ -z "$holder" ] || fail "Le port local 8080 est déjà utilisé par « $holder » : libère-le ou adapte --entrypoints.traefik.address."
  mode="$(plan_get traefik.mode)"
  tdir=""
  if [ "$mode" = install ]; then
    tdir=/docker/traefik
    ctr="$(traefik_container || true)"
    if [ -n "$ctr" ] && [ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$ctr")" != "$tdir" ]; then
      fail "Un autre Traefik tourne déjà ($ctr) : passe traefik.mode à « reuse » dans le plan."
    fi
    ver="$(plan_get traefik.version 2>/dev/null || true)"; ver="${ver:-v3.7.23}"
    if would "installer Traefik $ver dans $tdir"; then
      install -d -m 755 "$tdir" "$tdir/dynamic"
      install -d -m 755 /var/log/traefik
      python3 "$OH_KIT/lib/plan.py" render "$OH_PLAN" "$OH_KIT/templates/traefik/docker-compose.yml" --var "TRAEFIK_VERSION=$ver" | write_file "$tdir/docker-compose.yml" 644
      printf 'ACME_EMAIL=%s\n' "$(plan_get acme_email)" | write_file "$tdir/.env" 600 root:root
    fi
  else
    ctr="$(traefik_container || true)"
    [ -n "$ctr" ] || fail "Aucun Traefik en marche alors que le plan dit « reuse »."
    tdir="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$ctr")"
    [ -f "$tdir/docker-compose.yml" ] || fail "Compose de Traefik introuvable ($tdir)."
    python3 -c 'import yaml' 2>/dev/null || apt_ensure python3-yaml
    ver="$(docker exec "$ctr" traefik version 2>/dev/null | awk '/^Version:/ {print $2; exit}')"
    [ -n "$ver" ] || ver="$(docker inspect -f '{{.Config.Image}}' "$ctr" | sed -n 's/.*:\(v\{0,1\}[0-9][0-9.]*\)$/\1/p')"
    [ -n "$ver" ] || fail "Version de Traefik introuvable."
    ver="v${ver#v}"
    plan_out="$(python3 - "$tdir/docker-compose.yml" "$ver" <<'PY'
import os, sys, yaml
path, ver = sys.argv[1], sys.argv[2]
doc = yaml.safe_load(open(path))
svc_name = next(n for n, s in doc["services"].items() if "traefik" in str(s.get("image", "")).lower())
s = doc["services"][svc_name]
# Cas que le kit ne sait pas modifier sans risque : on s'arrête et on laisse l'adaptation à la main.
raw_cmd = s.get("command") or []
if not isinstance(raw_cmd, list):
    sys.exit("REFUS: la commande de Traefik n'est pas une liste d'options")
if any("--configfile" in str(c) or "--providers.file.filename" in str(c) for c in raw_cmd):
    sys.exit("REFUS: Traefik utilise un fichier de configuration statique ou un fichier dynamique unique")
if any(str(v).split(":")[1:2] and str(v).split(":")[1].rstrip("/") in ("/etc/traefik/traefik.yml", "/etc/traefik/traefik.yaml", "/etc/traefik/traefik.toml", "/traefik.yml", "/traefik.toml")
       for v in s.get("volumes") or []):
    sys.exit("REFUS: Traefik lit un fichier de configuration statique (les options en ligne de commande seraient ignorées)")
cmd = list(raw_cmd)
changes = []
def has(prefix):
    return any(str(c).split("=")[0] == prefix.split("=")[0] for c in cmd)
want = [
    "--ping=true",
    "--entrypoints.traefik.address=127.0.0.1:8080",
    "--accesslog=true",
    "--accesslog.filepath=/var/log/traefik/access.log",
    "--accesslog.format=json",
    "--accesslog.fields.headers.defaultmode=drop",
    "--providers.file.directory=/etc/traefik/dynamic",
    "--providers.file.watch=true",
]
file_dir = next((str(c).split("=", 1)[1] for c in cmd if str(c).startswith("--providers.file.directory=")), None)
for w in want:
    if w.startswith("--providers.file.directory") and file_dir:
        continue
    if w.startswith("--entrypoints.traefik.address") and has("--entrypoints.traefik.address"):
        continue
    if not has(w):
        cmd.append(w); changes.append(w)
# Traefik >= 3.6 : en-têtes « alias » supprimés et caractères encodés dangereux refusés.
major, minor = (int(x) for x in ver.lstrip("v").split(".")[:2])
if (major, minor) >= (3, 6):
    eps = {str(c).split(".")[1] for c in cmd if str(c).startswith("--entrypoints.") and ".address=" in str(c)}
    for ep in sorted(eps & {"web", "websecure", "traefik"}):
        flag = f"--entrypoints.{ep}.http.aliasheadersstrategy=delete"
        if not has(flag):
            cmd.append(flag); changes.append(flag)
    if "websecure" in eps:
        for opt in ("allowencodednullcharacter", "allowencodedbackslash"):
            flag = f"--entrypoints.websecure.http.encodedcharacters.{opt}=false"
            if not has(flag):
                cmd.append(flag); changes.append(flag)
for bad in ("--api.insecure=true", "--api.dashboard=true"):
    if bad in cmd:
        cmd.remove(bad); changes.append(f"retire {bad}")
s["command"] = cmd
img = str(s.get("image", ""))
if img.endswith(":latest") or ":" not in img.split("/")[-1]:
    s["image"] = f"traefik:{ver}"; changes.append(f"image épinglée traefik:{ver}")
vols = list(s.get("volumes") or [])
if not file_dir and not any(str(v).endswith(":/etc/traefik/dynamic:ro") or str(v).endswith(":/etc/traefik/dynamic") for v in vols):
    vols.append("./dynamic:/etc/traefik/dynamic:ro"); changes.append("monte ./dynamic")
if not any(":/var/log/traefik" in str(v) for v in vols):
    vols.append("/var/log/traefik:/var/log/traefik"); changes.append("monte /var/log/traefik")
s["volumes"] = vols
if "healthcheck" not in s:
    s["healthcheck"] = {"test": ["CMD", "traefik", "healthcheck", "--ping"], "interval": "30s", "timeout": "5s", "retries": 3, "start_period": "15s"}
    changes.append("healthcheck --ping")
# Dossier hôte du provider fichier : cherché dans les volumes du compose (pas dans le conteneur en marche,
# qui peut avoir une configuration plus ancienne).
target = (file_dir or "/etc/traefik/dynamic").rstrip("/")
host_dir = ""
for v in vols:
    parts = str(v).split(":")
    if len(parts) >= 2 and parts[1].rstrip("/") == target:
        src = parts[0]
        if src.startswith("/"):
            host_dir = src
        elif src.startswith("."):
            host_dir = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(path)), src))
print(yaml.safe_dump(doc, sort_keys=False, allow_unicode=True))
print("#CHANGES#" + "|".join(changes))
print("#FILEDIR#" + host_dir)
print("#SVC#" + svc_name)
PY
)" || fail "Traefik existant : adaptation automatique impossible (voir le message ci-dessus). Rien n'a été modifié."
    changes="$(printf '%s\n' "$plan_out" | sed -n 's/^#CHANGES#//p')"
    host_file_dir="$(printf '%s\n' "$plan_out" | sed -n 's/^#FILEDIR#//p')"
    svc="$(printf '%s\n' "$plan_out" | sed -n 's/^#SVC#//p')"
    new_compose="$(printf '%s\n' "$plan_out" | sed '/^#CHANGES#/d;/^#FILEDIR#/d;/^#SVC#/d')"
    [ -n "$host_file_dir" ] || fail "Le provider fichier de Traefik n'est pas monté depuis un dossier de l'hôte : à adapter à la main."
    if [ -n "$changes" ]; then
      info "Modifications du compose Traefik ($tdir) : ${changes//|/ ; }"
      if would "appliquer ces modifications (sauvegarde avant)"; then
        install -d -m 755 /var/log/traefik "$tdir/dynamic"
        # Contrôle du compose obtenu AVANT de remplacer l'original.
        check="$tdir/.ottho-check.yml"
        printf '%s\n' "$new_compose" >"$check"
        if ! (cd "$tdir" && docker compose -f "$check" config --quiet) 2>/dev/null; then
          rm -f "$check"; fail "Le compose Traefik modifié serait invalide : original conservé, rien n'a été modifié."
        fi
        rm -f "$check"
        printf '%s\n' "# Modifié par le kit Ottho Hermes VPS (sauvegarde dans $OH_BACKUPS/$OH_RUN_ID)." "$new_compose" | write_file "$tdir/docker-compose.yml" 644
      fi
    else
      ok "Compose Traefik déjà conforme"
    fi
  fi

  # Fichier de durcissement (TLS, en-têtes, limites de débit).
  dyn="$tdir/dynamic"
  [ "$mode" = reuse ] && dyn="$host_file_dir"
  if would "écrire $dyn/ottho-edge.yml"; then
    install -d -m 755 "$dyn"
    write_file "$dyn/ottho-edge.yml" 644 <"$OH_KIT/templates/traefik/ottho-edge.yml"
    printf '%s\n' '/var/log/traefik/access.log {' '  daily' '  rotate 14' '  compress' '  delaycompress' '  missingok' '  notifempty' '  copytruncate' '}' \
      | write_file /etc/logrotate.d/ottho-traefik 644
    touch /var/log/traefik/access.log
    chmod 640 /var/log/traefik/access.log
  fi

  running_ctr="$(traefik_container || true)"
  if [ "$DRY" -eq 0 ]; then
    if [ -z "$running_ctr" ]; then
      (cd "$tdir" && docker compose --progress quiet up -d) >/dev/null
      ok "Traefik démarré"
    else
      # Relance nécessaire seulement si le conteneur en marche n'a pas la configuration du fichier compose
      # (empreinte de configuration posée par Compose), y compris après un passage sans --restart-traefik.
      running_hash="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$running_ctr")"
      file_hash="$(cd "$tdir" && docker compose config --hash "${svc:-traefik}" 2>/dev/null | awk '{print $2}')"
      if [ -n "$file_hash" ] && [ "$running_hash" = "$file_hash" ]; then
        ok "Traefik tourne déjà avec cette configuration"
      elif [ "$RESTART_TRAEFIK" -eq 1 ] || [ "$mode" = install ]; then
        (cd "$tdir" && docker compose --progress quiet up -d) >/dev/null
        ok "Traefik relancé avec la nouvelle configuration"
      else
        warn "Traefik doit être relancé pour appliquer les modifications : relance avec --restart-traefik (coupure de quelques secondes)."
      fi
    fi
    if [ -n "$(traefik_container || true)" ]; then
      wait_healthy "$(traefik_container)" 90 && ok "Traefik sain" || warn "Traefik pas encore sain : sudo docker logs --tail 50 $(traefik_container)"
    fi
  fi
fi

# ------------------------------------------------------------------ UFW
if want ufw; then
  step "Pare-feu (UFW)"
  apt_ensure ufw
  # Services hors Docker qui écoutent déjà sur Internet : le pare-feu les couperait sans prévenir.
  # Adresses de l'interface de boucle locale (127.x, ::1, mais aussi celles que certains environnements y
  # ajoutent, ex. 10.255.255.254 du DNS de WSL) : jamais joignables depuis Internet, donc ignorées.
  # UDP compris (WireGuard, DNS, HTTP/3…), sauf ce qu'UFW laisse déjà passer de lui-même : DHCP (68, 546), mDNS (5353).
  lo_addrs=" $(ip -o addr show dev lo 2>/dev/null | awk '{split($4, a, "/"); printf "%s ", a[1]}')"
  public_listeners() { # t | u -> « port programme » pour chaque écoute joignable depuis Internet
    ss "-H${1}lnp" 2>/dev/null | awk -v lo="$lo_addrs" '{
      n = split($4, a, ":"); port = a[n]; addr = substr($4, 1, length($4) - length(port) - 1)
      sub(/%.*$/, "", addr); bare = addr; gsub(/^\[|\]$/, "", bare)
      if (addr ~ /^(127\.|\[::1\]|::1)/ || index(lo, " " bare " ")) next
      proc = "?"; if (match($0, /users:\(\("[^"]+/)) proc = substr($0, RSTART + 9, RLENGTH - 9)
      print port, proc }' | sort -u -k1,1n
  }
  others=()
  while read -r port proc; do
    case " ${SSH_PORTS[*]/%//tcp} 80/tcp 443/tcp 68/udp 546/udp 5353/udp ${ALLOW_PORTS[*]:-} " in *" $port "*) continue ;; esac
    [ "$proc" = docker-proxy ] && continue   # ports publiés par Docker : traités plus bas
    others+=("${port%/tcp} ($proc)")
  done < <(public_listeners t | sed 's# #/tcp #'; public_listeners u | sed 's# #/udp #')
  if [ ${#others[@]} -gt 0 ] && [ "$CLOSE_OTHERS" -ne 1 ]; then
    warn "Services qui écoutent sur Internet et seraient fermés par le pare-feu : ${others[*]}"
    fail "Relance avec --allow-port <n> (ou <n>/udp) pour chacun à garder ouvert, ou --close-others pour les fermer. « ? » : aucun programme visible (ex. WireGuard, dans le noyau). Rien n'a été modifié."
  fi
  if would "règles : refus entrant par défaut ; SSH ${SSH_PORTS[*]}, 80, 443${kept:+, $kept} autorisés"; then
    for p in "${SSH_PORTS[@]}"; do ufw allow "$p/tcp" comment 'SSH' >/dev/null; done   # toujours AVANT l'activation
    ufw allow 80/tcp comment 'HTTP (redirection HTTPS)' >/dev/null
    ufw allow 443/tcp comment 'HTTPS' >/dev/null
    for p in "${ALLOW_PORTS[@]}"; do ufw allow "$p" comment 'Service existant' >/dev/null; done
    ufw default deny incoming >/dev/null
    ufw default allow outgoing >/dev/null
    ufw --force enable >/dev/null
    for p in "${SSH_PORTS[@]}"; do
      ufw status | grep -qE "^$p/tcp .*ALLOW" || { ufw --force disable >/dev/null; fail "Règle SSH $p absente : pare-feu désactivé par sécurité."; }
    done
    ok "UFW actif : SSH ${SSH_PORTS[*]}, 80, 443${kept:+, $kept}"
    info "Si ton hébergeur filtre aussi en amont (pare-feu cloud, groupe de sécurité) : SSH, 80 et 443 doivent y être ouverts."
  fi
  # Docker publie ses ports AVANT UFW : un port publié sur 0.0.0.0 reste joignable malgré le pare-feu.
  exposed="$(docker ps --format '{{.Names}}\t{{.Ports}}' | awk -F'\t' '$2 ~ /0\.0\.0\.0:|\[::\]:/' || true)"
  if [ -n "$exposed" ]; then
    warn "Ports publiés directement par Docker (non filtrés par UFW) :"
    printf '%s\n' "$exposed" | sed 's/^/     /' >&2
    warn "Retire la section « ports » de ces services (accès via Traefik en HTTPS uniquement), ou ferme-les au pare-feu de ton hébergeur (console du fournisseur)."
  else
    ok "Aucun port Docker publié en direct"
  fi
fi

# ------------------------------------------------------------------ fail2ban
if want fail2ban; then
  step "fail2ban"
  apt_ensure fail2ban
  traefik_jail=false
  if [ -f /var/log/traefik/access.log ] && [ ${#HOSTS[@]} -gt 0 ]; then traefik_jail=true; fi
  if would "prisons sshd (ports ${SSH_PORTS[*]}) et ottho-traefik-auth ($traefik_jail)"; then
    sshd_jail=false; [ "$HAS_SSHD" -eq 1 ] && sshd_jail=true
    # Rendu en Python (aucun caractère d'une valeur ne peut casser une substitution sed) ; contenu vérifié non vide.
    rendered="$(python3 - "$OH_KIT/templates/fail2ban" "$sshd_jail" "$traefik_jail" "$ADMIN_IP" \
      "$(IFS=,; echo "${SSH_PORTS[*]}")" "${HOSTS[@]:-none.invalid}" <<'PY'
import os, re, sys
tpl, sshd_jail, traefik_jail, admin_ip, ports, *hosts = sys.argv[1:]
hosts_re = "|".join(re.escape(h) for h in hosts)
filt = open(os.path.join(tpl, "traefik-auth.conf"), encoding="utf-8").read().replace("@@HOSTS_REGEX@@", hosts_re)
jail = (open(os.path.join(tpl, "jail.conf"), encoding="utf-8").read()
        .replace("@@SSH_PORT@@", ports).replace("@@TRAEFIK_JAIL@@", traefik_jail)
        .replace("@@IGNORE_IPS@@", admin_ip).replace("@@SSHD_JAIL@@", sshd_jail))
assert "@@" not in filt + jail
print(filt + "\n#----OTTHO-SPLIT----#\n" + jail)
PY
)" || fail "Rendu des règles fail2ban impossible : rien n'a été modifié."
    filter_txt="${rendered%%#----OTTHO-SPLIT----#*}"
    jail_txt="${rendered#*#----OTTHO-SPLIT----#}"
    [ -n "${filter_txt//[[:space:]]/}" ] && [ -n "${jail_txt//[[:space:]]/}" ] || fail "Règles fail2ban vides : rien n'a été modifié."
    for f in /etc/fail2ban/filter.d/ottho-traefik-auth.conf /etc/fail2ban/jail.d/ottho-hermes.local; do
      [ -f "$f" ] && cp -p "$f" "$f.ottho-prev"
    done
    printf '%s\n' "$filter_txt" | write_file /etc/fail2ban/filter.d/ottho-traefik-auth.conf 644
    printf '%s\n' "$jail_txt" | write_file /etc/fail2ban/jail.d/ottho-hermes.local 644
    if ! fail2ban-client -t >/dev/null 2>&1; then
      # Configuration refusée : on remet l'état précédent pour ne jamais casser la prison sshd.
      for f in /etc/fail2ban/filter.d/ottho-traefik-auth.conf /etc/fail2ban/jail.d/ottho-hermes.local; do
        if [ -f "$f.ottho-prev" ]; then mv -f "$f.ottho-prev" "$f"; else mv -f "$f" "$f.refused"; fi
      done
      fail "Configuration fail2ban refusée (fail2ban-client -t) : état précédent restauré."
    fi
    rm -f /etc/fail2ban/filter.d/ottho-traefik-auth.conf.ottho-prev /etc/fail2ban/jail.d/ottho-hermes.local.ottho-prev
    systemctl enable --now fail2ban >/dev/null 2>&1
    systemctl reload fail2ban >/dev/null 2>&1 || systemctl restart fail2ban
    sleep 2
    if [ "$sshd_jail" = true ]; then
      fail2ban-client status sshd >/dev/null 2>&1 && ok "Prison sshd active" || warn "Prison sshd inactive"
    fi
    [ "$traefik_jail" = true ] && { fail2ban-client status ottho-traefik-auth >/dev/null 2>&1 && ok "Prison ottho-traefik-auth active" || warn "Prison ottho-traefik-auth inactive"; }
  fi
fi

# ------------------------------------------------------------------ SSH
if want ssh && [ "$HAS_SSHD" -eq 0 ]; then
  step "SSH"
  info "Aucun serveur SSH installé sur cette machine : rien à durcir."
elif want ssh; then
  step "SSH"
  keys=0
  for home in /root $(awk -F: '$3>=1000 && $7 !~ /(nologin|false)$/ {print $6}' /etc/passwd); do
    [ -s "$home/.ssh/authorized_keys" ] && keys=$((keys + $(grep -cvE '^\s*(#|$)' "$home/.ssh/authorized_keys" || true)))
  done
  if [ "$keys" -eq 0 ]; then
    warn "Aucune clé SSH autorisée sur ce serveur : la connexion par mot de passe reste active (sinon tu serais bloqué)."
  elif [ "$SSH_KEYS_OK" -ne 1 ]; then
    warn "$keys clé(s) SSH trouvée(s). Pour couper les mots de passe, confirme d'abord qu'une connexion par clé marche, puis relance avec --ssh-keys-ok."
  elif would "désactiver la connexion SSH par mot de passe (root par clé uniquement)"; then
    conf=/etc/ssh/sshd_config.d/10-ottho-hermes.conf
    printf '%s\n' \
      '# Kit Ottho Hermes VPS : connexion par clé uniquement. Retour arrière : supprimer ce fichier puis « systemctl reload ssh ».' \
      'PasswordAuthentication no' 'KbdInteractiveAuthentication no' 'PermitRootLogin prohibit-password' \
      'PermitEmptyPasswords no' 'LoginGraceTime 30' 'X11Forwarding no' | write_file "$conf" 644
    if ! sshd -t; then
      rm -f "$conf"; fail "Configuration SSH refusée par sshd -t : fichier retiré, rien n'a changé."
    fi
    # Ubuntu récent : ssh.socket démarre ssh.service à la demande ; on recharge seulement ce qui tourne.
    for u in ssh sshd; do systemctl is-active --quiet "$u" && systemctl reload "$u"; done || true
    [ "$(sshd -T | awk '$1=="passwordauthentication"{print $2}')" = no ] && ok "SSH : clé uniquement (session en cours conservée)" \
      || warn "Un autre fichier de configuration SSH prime encore : vérifie sshd -T."
  fi
fi

# ------------------------------------------------------------------ mises à jour
if want updates; then
  step "Mises à jour de sécurité automatiques"
  apt_ensure unattended-upgrades
  if would "activer unattended-upgrades"; then
    printf '%s\n' 'APT::Periodic::Update-Package-Lists "1";' 'APT::Periodic::Unattended-Upgrade "1";' 'APT::Periodic::AutocleanInterval "7";' \
      | write_file /etc/apt/apt.conf.d/20auto-upgrades 644
    ok "Mises à jour de sécurité quotidiennes actives"
    [ -f /var/run/reboot-required ] && warn "Un redémarrage du serveur est en attente (noyau ou bibliothèques) : à planifier."
  fi
fi

# ------------------------------------------------------------------ sysctl
if want sysctl; then
  step "Réglages réseau du noyau"
  if would "écrire /etc/sysctl.d/60-ottho-hardening.conf"; then
    printf '%s\n' \
      'net.ipv4.conf.all.accept_redirects = 0' 'net.ipv4.conf.default.accept_redirects = 0' \
      'net.ipv6.conf.all.accept_redirects = 0' 'net.ipv6.conf.default.accept_redirects = 0' \
      'net.ipv4.conf.all.send_redirects = 0' 'net.ipv4.conf.all.accept_source_route = 0' \
      'net.ipv4.conf.all.log_martians = 1' 'net.ipv4.tcp_syncookies = 1' 'kernel.dmesg_restrict = 1' \
      | write_file /etc/sysctl.d/60-ottho-hardening.conf 644
    sysctl -q -p /etc/sysctl.d/60-ottho-hardening.conf
    ok "Redirections ICMP refusées, SYN cookies, journalisation des paquets suspects"
  fi
fi

# ------------------------------------------------------------------ Docker
if want docker; then
  step "Conteneurs"
  bad=0
  while read -r name sock priv; do
    [ -n "$name" ] || continue
    if [ "$priv" = true ]; then warn "$name tourne en mode privileged"; bad=1; fi
    if [ "$sock" = yes ] && [[ "$name" != *traefik* ]]; then warn "$name monte le socket Docker (accès root à l'hôte)"; bad=1; fi
  done < <(docker ps -q | xargs -r docker inspect -f '{{.Name}} {{range .Mounts}}{{if eq .Source "/var/run/docker.sock"}}yes{{end}}{{end}} {{.HostConfig.Privileged}}' | sed 's#^/##' | awk '{print $1, ($2=="yes"?"yes":"no"), ($NF)}')
  [ "$bad" -eq 0 ] && ok "Aucun conteneur privilégié ; seul Traefik a accès au socket Docker. Un montage « ro » ne limite pas l'API Docker : garde Traefik à jour"
fi

# ------------------------------------------------------------------ pare-feu Hostinger
if [ "$ONLY" = hostinger ] && [ "$(plan_get provider)" != hostinger ]; then
  step "Pare-feu géré de l'hébergeur"
  info "Partie propre à Hostinger (API hPanel). Ailleurs, le pare-feu amont se règle dans la console du fournisseur ; UFW protège déjà le serveur."
elif want hostinger && [ "$(plan_get provider)" = hostinger ]; then
  step "Pare-feu Hostinger (hPanel)"
  if [ -f /root/.config/ottho-hermes/hostinger.env ]; then
    if would "synchroniser le pare-feu Hostinger (SSH ${SSH_PORTS[*]}, 80, 443)"; then
      python3 "$OH_KIT/steps/hostinger_firewall.py" --ssh-port "$(IFS=,; echo "${SSH_PORTS[*]}")" || warn "Pare-feu Hostinger non synchronisé (voir le message ci-dessus)."
      [ -z "$kept" ] || warn "Ports gardés ouverts sur le serveur ($kept) : ce pare-feu les bloque en amont tant que tu ne les y autorises pas (hPanel, VPS, Pare-feu)."
    fi
  else
    info "Facultatif : jeton API Hostinger absent (sudo ottho-hermes secret hostinger). Le pare-feu UFW protège déjà le serveur."
  fi
fi

step "Sécurité terminée"
if [ "$DRY" -eq 1 ]; then
  info "Simulation : rien n'a été modifié."
elif [ -d "$OH_BACKUPS/$OH_RUN_ID" ]; then
  info "Sauvegardes des fichiers modifiés : $OH_BACKUPS/$OH_RUN_ID"
else
  info "Aucun fichier existant modifié (aucune sauvegarde nécessaire)."
fi
