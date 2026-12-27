#!/usr/bin/env python3
"""Contrôle complet de l'installation Ottho Hermes VPS (lecture seule, aucun secret affiché).

Chaque contrôle rend ok / warn / fail avec une correction proposée. Les garde-fous sont testés par leur
effet réel (verdict d'approbation sur `rm -rf /`, blocage du hook de périmètre), pas par leur seule présence.
Usage : sudo ottho-hermes verify [--json] [--deep]   |   sudo ottho-hermes status
--deep : un court tour de modèle réel par agent (coûte quelques jetons).
Code de sortie : 0 si aucun « fail ».
"""
import json
import os
import re
import shutil
import socket
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request

PLAN = os.environ.get("OH_PLAN", "/opt/ottho-hermes/plan.json")
KIT = os.environ.get("OH_KIT", "/opt/ottho-hermes/kit")
CELLS = "/docker/cells"
RESULTS = []


def add(cat, status, msg, fix=""):
    RESULTS.append({"category": cat, "status": status, "message": msg, "fix": fix})


def run(cmd, timeout=40, stdin=None):
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, input=stdin)
        return p.returncode, (p.stdout or "") + (p.stderr or "")
    except (OSError, subprocess.TimeoutExpired) as e:
        return 124, str(e)


def hx(cell, *args, timeout=60, stdin=None):
    return run(["docker", "exec", "-i", "-u", "hermes", f"hermes-{cell}", "hermes", *args], timeout, stdin)


def inspect(name):
    code, out = run(["docker", "inspect", name])
    try:
        return json.loads(out)[0] if code == 0 else None
    except (ValueError, IndexError):
        return None


def health(d):
    st = d.get("State", {})
    return (st.get("Health") or {}).get("Status") or st.get("Status")


def http(url, method="GET", headers=None, timeout=15, follow=False):
    """(code, en-têtes) ; certificat vérifié."""
    ctx = ssl.create_default_context()

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k):
            return None
    handlers = [urllib.request.HTTPSHandler(context=ctx)]
    if not follow:
        handlers.append(NoRedirect)
    opener = urllib.request.build_opener(*handlers)
    req = urllib.request.Request(url, method=method, headers=headers or {})
    try:
        with opener.open(req, timeout=timeout) as r:
            return r.status, dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers or {})
    except ssl.SSLError as e:
        return "ssl", {"error": str(e)}
    except (urllib.error.URLError, socket.timeout, OSError) as e:
        return "net", {"error": str(e)}


# --------------------------------------------------------------------------- système
def check_system():
    du = shutil.disk_usage("/")
    pct = round(100 * du.used / du.total)
    add("système", "ok" if pct < 80 else "warn" if pct < 90 else "fail", f"disque utilisé : {pct} %",
        "libérer de la place (images Docker inutiles : docker image prune)" if pct >= 80 else "")
    mem = {}
    for line in open("/proc/meminfo"):
        k, _, v = line.partition(":")
        mem[k] = int(v.split()[0])
    avail = round(100 * mem["MemAvailable"] / mem["MemTotal"])
    add("système", "ok" if avail > 15 else "warn", f"mémoire disponible : {avail} %",
        "réduire les limites mémoire des cellules ou ajouter du swap (prepare --swap 2)" if avail <= 15 else "")
    if os.path.exists("/var/run/reboot-required"):
        add("système", "warn", "redémarrage du serveur en attente (mises à jour noyau ou bibliothèques)",
            "planifier un redémarrage hors heures de travail des agents")


def check_docker():
    try:
        daemon = json.load(open("/etc/docker/daemon.json"))
    except (OSError, ValueError):
        daemon = {}
    for k in ("live-restore", "no-new-privileges"):
        add("docker", "ok" if daemon.get(k) is True else "warn", f"daemon.json {k} : {daemon.get(k)}",
            "sudo ottho-hermes prepare --restart-docker" if daemon.get(k) is not True else "")
    code, out = run(["docker", "ps", "--format", "{{.Names}}\t{{.Ports}}"])
    exposed = [l for l in out.splitlines() if re.search(r"(0\.0\.0\.0|\[::\]):\d+->", l)]
    add("docker", "ok" if not exposed else "fail",
        "aucun port Docker publié en direct" if not exposed else "ports publiés hors pare-feu : " + "; ".join(exposed),
        "retirer la section ports de ces services (accès par Traefik)" if exposed else "")
    code, out = run(["docker", "ps", "-q"])
    for cid in out.split():
        d = inspect(cid)
        if not d:
            continue
        name = d["Name"].lstrip("/")
        if d["HostConfig"].get("Privileged"):
            add("docker", "fail", f"{name} est privilégié", "retirer privileged: true")
        if any(m.get("Source") == "/var/run/docker.sock" for m in d.get("Mounts", [])) and "traefik" not in name:
            add("docker", "fail", f"{name} monte le socket Docker (root sur l'hôte)", "retirer ce montage")


# --------------------------------------------------------------------------- cellules Hermes
def gateway_state(cell, tries=9, pause=5):
    """État de la gateway d'une cellule. Juste après une relance (fin de deploy), la cellule est saine avant que sa
    gateway ait fini de démarrer : « starting » est relu toutes les 5 s pendant 40 s au plus avant de conclure ; tout
    autre état conclut aussitôt."""
    st = {}
    for i in range(tries):
        code, out = run(["docker", "exec", f"hermes-{cell}", "cat", "/opt/data/gateway_state.json"])
        try:
            st = json.loads(out)
        except ValueError:
            st = {}
        if st.get("gateway_state") != "starting" or i == tries - 1:
            break
        time.sleep(pause)
    return st


def check_cells(plan, wait_starting=True):
    guard = json.load(open(os.path.join(KIT, "templates", "guardrails.json")))
    for c in plan["cells"]:
        cell = c["id"]
        d = inspect(f"hermes-{cell}")
        if not d:
            add(f"cellule {cell}", "fail", f"conteneur hermes-{cell} absent", "sudo ottho-hermes deploy")
            continue
        h = health(d)
        # Conteneur relancé (redémarrage du VPS, docker restart) : Hermes 1.0.6 met 60 à 75 s à devenir sain.
        # « starting » est relu toutes les 5 s, 120 s au plus (pas pour status, qui reste instantané).
        waited = 0
        while wait_starting and h == "starting" and waited < 120:
            time.sleep(5)
            waited += 5
            d = inspect(f"hermes-{cell}") or d
            h = health(d)
        add(f"cellule {cell}", "ok" if h == "healthy" else "fail", f"hermes-{cell} : {h}",
            f"sudo docker logs --tail 80 hermes-{cell}" if h != "healthy" else "")
        restarts = d.get("RestartCount", 0)
        if restarts > 3:
            add(f"cellule {cell}", "warn", f"{restarts} redémarrages du conteneur", f"sudo docker logs --tail 200 hermes-{cell}")
        if d["Config"].get("Labels", {}).get("traefik.enable") == "true":
            add(f"cellule {cell}", "fail", "le dashboard de la cellule est exposé par Traefik", "retirer les labels traefik de la cellule")
        if h != "healthy":
            continue
        st = gateway_state(cell)
        add(f"cellule {cell}", "ok" if st.get("gateway_state") == "running" else "fail",
            f"gateway : {st.get('gateway_state', 'inconnue')} (version {st.get('code_version', '?')})")
        served = set(st.get("served_profiles") or [])
        agents = [a for a in plan["agents"] if a["cell"] == cell]
        missing = [a["profile"] for a in agents if a["profile"] not in served]
        add(f"cellule {cell}", "ok" if not missing else "fail",
            "une seule gateway sert tous les profils" if not missing else f"profils non servis : {', '.join(missing)}",
            "sudo ottho-hermes deploy" if missing else "")
        # Le hook bloque réellement une écriture hors périmètre (testé avec un agent fictif).
        hook_payload = json.dumps({"tool_name": "write_file", "profile": "__test_ottho__",
                                   "tool_input": {"path": "/opt/data/profiles/__autre__/SOUL.md"}})
        code, out = run(["docker", "exec", "-i", "-u", "hermes", f"hermes-{cell}", "/opt/hermes/.venv/bin/python",
                         "/opt/ottho-hooks/team_perimeter.py"], stdin=hook_payload)
        add(f"cellule {cell}", "ok" if code == 2 else "fail",
            "le hook bloque une écriture hors périmètre" if code == 2 else f"hook inopérant (code {code})",
            "sudo ottho-hermes prepare && sudo ottho-hermes deploy" if code != 2 else "")
        code, out = hx(cell, "kanban", "list")
        add(f"cellule {cell}", "ok" if code == 0 else "warn", "Kanban disponible" if code == 0 else "Kanban indisponible",
            f"sudo docker exec -u hermes hermes-{cell} hermes kanban init" if code else "")
        for a in agents:
            p = a["profile"]
            cat = f"agent {a['name']}"
            pdir = os.path.join(CELLS, cell, "data", "profiles", p)
            if not os.path.isdir(pdir):
                add(cat, "fail", f"profil {p} absent", "sudo ottho-hermes deploy")
                continue
            soul = os.path.join(pdir, "SOUL.md")
            size = os.path.getsize(soul) if os.path.exists(soul) else 0
            add(cat, "ok" if size > 200 else "fail", "SOUL.md présent" if size > 200 else "SOUL.md absent ou vide",
                "sudo ottho-hermes deploy --force-souls" if size <= 200 else "")
            code, out = hx(cell, "-p", p, "config", "get", "approvals.mode")
            mode = out.strip().splitlines()[-1] if out.strip() else ""
            add(cat, "ok" if mode.endswith("smart") else "fail", f"approbations : {mode or 'inconnues'}",
                "sudo ottho-hermes deploy" if not mode.endswith("smart") else "")
            # Effet réel des garde-fous : verdict 3 = refus. Depuis Hermes 1.0, « rm -rf / » est refusé par le
            # plancher de Hermes lui-même ; la liste deny du kit est donc prouvée à part, sur la lecture d'un .env.
            code, out = hx(cell, "-p", p, "approvals", "test", "--", "rm -rf /")
            add(cat, "ok" if code == 3 else "fail", "« rm -rf / » refusé par les garde-fous" if code == 3 else f"« rm -rf / » non refusé (verdict {code})",
                "sudo ottho-hermes deploy" if code != 3 else "")
            code, out = hx(cell, "-p", p, "approvals", "test", "--", "cat /opt/data/profiles/x/.env")
            deny_ok = code == 3 and "*/.env*" in out
            add(cat, "ok" if deny_ok else "fail", "liste deny du kit active (lecture d'un .env refusée)" if deny_ok
                else f"liste deny du kit inopérante (verdict {code})", "sudo ottho-hermes deploy" if not deny_ok else "")
            code, out = hx(cell, "-p", p, "hooks", "list")
            allowed = "✓ allowed" in out and "team_perimeter" in out
            stale = "modified since approval" in out
            add(cat, "ok" if allowed and not stale else "fail",
                "hook de périmètre actif" if allowed and not stale else "hook de périmètre absent ou à réautoriser",
                "sudo ottho-hermes deploy" if not allowed or stale else "")
            if a.get("bot", a.get("role") in ("maitre", "cadre", "perso")):
                plat = (st.get("platforms") or {}).get(f"{p}:telegram") or {}
                state = plat.get("state")
                add(cat, "ok" if state == "connected" else "fail",
                    f"Telegram : {state or 'non configuré'}" + (f" ({plat.get('error_code')})" if plat.get("error_code") else ""),
                    f"sudo ottho-hermes secret telegram {a['id']}" if state != "connected" else "")


def check_unplanned(plan):
    """Cellules et agents encore en place mais absents du plan : à garder (plan) ou à mettre à l'écart (retire)."""
    sys.path.insert(0, os.path.join(KIT, "lib"))
    import plan as planlib  # noqa: E402
    cells, agents = planlib.unplanned(plan)
    for c in cells:
        add("hors plan", "warn", f"cellule {c} présente sur le serveur, absente du plan",
            f"l'ajouter au plan pour la garder, sinon : sudo ottho-hermes retire cellule {c}")
    for c, p in agents:
        add("hors plan", "warn", f"agent {p} (cellule {c}) présent sur le serveur, absent du plan",
            f"l'ajouter au plan pour le garder, sinon : sudo ottho-hermes retire agent {p}")


def check_deep(plan):
    """Un vrai tour de modèle par agent : prouve fournisseur, clé et identifiant de modèle."""
    for a in plan["agents"]:
        code, out = hx(a["cell"], "-p", a["profile"], "chat", "-q", "Réponds uniquement par le mot OK.", "-Q", timeout=240)
        good = code == 0 and re.search(r"\bOK\b", out) is not None
        tail = out.strip().splitlines()[-1][:160] if out.strip() else "aucune sortie"
        add(f"agent {a['name']}", "ok" if good else "fail",
            "répond au modèle (tour réel)" if good else f"pas de réponse du modèle : {tail}",
            f"vérifier la clé (secret list), model.provider/model.model du plan, puis sudo docker logs --tail 60 hermes-{a['cell']}" if not good else "")


def check_org(plan):
    path = os.path.join(CELLS, "_shared", "org", "organisation.yaml")
    if not os.path.exists(path):
        add("organisation", "fail", "organisation.yaml absent", "sudo ottho-hermes deploy")
        return
    cell = plan["cells"][0]["id"]
    code, out = run(["docker", "exec", "-u", "hermes", f"hermes-{cell}", "/opt/hermes/.venv/bin/python", "-c",
                     "import yaml,json;print(json.dumps(yaml.safe_load(open('/opt/org/organisation.yaml'))))"])
    try:
        org = json.loads(out.strip().splitlines()[-1])
    except (ValueError, IndexError):
        add("organisation", "fail", "organisation.yaml illisible (le hook bloque toute écriture inter-profils)", "sudo ottho-hermes deploy --rewrite-org")
        return
    ids = {a["id"] for a in org.get("agents", [])}
    missing = [a["id"] for a in plan["agents"] if a["id"] not in ids]
    maitres = [a for a in org.get("agents", []) if a.get("role") == "maitre"]
    add("organisation", "ok" if not missing and len(maitres) == 1 else "warn",
        f"maître → {sum(1 for a in plan['agents'] if a['role']=='cadre')} cadre(s) → "
        f"{sum(1 for a in plan['agents'] if a['role']=='equipe')} équipier(s)"
        + (f" ; absents du fichier : {', '.join(missing)}" if missing else ""),
        "sudo ottho-hermes deploy --rewrite-org" if missing else "")


def check_peers(plan):
    sys.path.insert(0, os.path.join(KIT, "lib"))
    import plan as planlib  # noqa: E402
    d = planlib.derive(planlib.normalize(plan))
    probe = chr(10).join([
        'import os,sys,urllib.request,urllib.error',
        'url,var=sys.argv[1],sys.argv[2]',
        "key=next((l.split('=',1)[1].strip() for l in open(sys.argv[3]) if l.startswith(var+'=')),'')",
        'def get(h):',
        '    try:',
        "        return urllib.request.urlopen(urllib.request.Request(url+'/v1/capabilities',headers=h),timeout=10).status",
        '    except urllib.error.HTTPError as e: return e.code',
        '    except Exception: return 0',
        "print(get({}), get({'Authorization':'Bearer '+key}) if key else -1)",
    ])
    peer_deadline = time.monotonic() + 60
    for link in d["peers"]:
        cat = f"lien {link['caller_profile']} → {link['peer_name']}"
        code, out = hx(link["caller_cell"], "-p", link["caller_profile"], "peer", "list")
        line = next((l for l in out.splitlines() if l.startswith(link["peer_name"] + chr(9)) or l.startswith(link["peer_name"] + " ")), "")
        add(cat, "ok" if "[key set]" in line else "fail", "pair enregistré avec clé" if "[key set]" in line else "pair absent",
            "sudo ottho-hermes deploy" if "[key set]" not in line else "")
        # Effet réel : sans clé → 401 ; avec la clé détenue par l'appelant → 200 (aucun appel de modèle).
        var = "HERMES_PEER_" + link["peer_name"].upper().replace("-", "_") + "_KEY"
        # Juste après deploy, le serveur API d'une cellule relancée n'écoute qu'après le chargement de ses profils
        # (5 à 10 s en Hermes 1.0.6) : une connexion refusée (code 0) est relue toutes les 5 s, 60 s au plus en tout.
        while True:
            code, out = run(["docker", "exec", "-u", "hermes", f"hermes-{link['caller_cell']}", "/opt/hermes/.venv/bin/python", "-I",
                             "-c", probe, link["url"], var, f"/opt/data/profiles/{link['caller_profile']}/.env"])
            parts = out.strip().split()
            if parts[-2:] != ["0", "0"] or time.monotonic() >= peer_deadline:
                break
            time.sleep(5)
        good = parts[-2:] == ["401", "200"] if len(parts) >= 2 else False
        add(cat, "ok" if good else "fail",
            "canal joignable, refusé sans clé (401), accepté avec la clé du profil (200)" if good
            else f"canal : sans clé {parts[-2] if len(parts) >= 2 else '?'}, avec clé {parts[-1] if parts else '?'}",
            "sudo ottho-hermes deploy" if not good else "")


def check_networks(plan):
    for key in ("bus_name", "agent_bus_name"):
        name = plan["network"][key]
        code, out = run(["docker", "network", "inspect", "-f", "{{.Internal}}", name])
        if code != 0:
            if key == "bus_name":
                add("réseau", "fail", f"réseau {name} absent", "sudo ottho-hermes prepare")
            continue
        add("réseau", "ok" if out.strip() == "true" else "fail", f"réseau {name} interne (sans sortie Internet)"
            if out.strip() == "true" else f"réseau {name} NON interne")


# --------------------------------------------------------------------------- bord public
def check_edge(plan):
    if plan["traefik"].get("mode") == "none":
        add("traefik", "ok", "aucune entrée web publique (traefik.mode « none » : agents joignables par Telegram seulement)")
        return
    code, out = run(["docker", "ps", "--format", "{{.Names}}\t{{.Image}}"])
    traefik = next((l.split("\t") for l in out.splitlines() if "traefik" in l.lower()), None)
    if not traefik:
        add("traefik", "fail" if (plan["cockpit"].get("enabled") or plan["paperclip"].get("enabled")) else "warn",
            "Traefik absent", "sudo ottho-hermes security --only traefik")
        return
    d = inspect(traefik[0])
    add("traefik", "ok" if health(d) in ("healthy", "running") else "fail", f"{traefik[0]} : {health(d)}")
    img = d["Config"]["Image"]
    add("traefik", "ok" if re.search(r":v?\d+\.\d+", img) else "warn", f"image {img}",
        "sudo ottho-hermes security --only traefik --restart-traefik" if not re.search(r":v?\d+\.\d+", img) else "")
    args = " ".join(d["Config"].get("Cmd") or []) + " " + " ".join(d.get("Args") or [])
    add("traefik", "ok" if "--accesslog" in args else "warn", "journal d'accès actif (fail2ban)" if "--accesslog" in args else "journal d'accès absent",
        "sudo ottho-hermes security --only traefik --restart-traefik" if "--accesslog" not in args else "")
    if "--api.insecure=true" in args:
        add("traefik", "fail", "tableau de bord Traefik non protégé (--api.insecure=true)", "sudo ottho-hermes security --only traefik --restart-traefik")
    base = plan["base_domain"]
    hosts = []
    if plan["cockpit"].get("enabled"):
        hosts += [("cockpit", f"{plan['cockpit']['hostname']}.{base}", "/api/health"),
                  ("écrans natifs", f"{plan['cockpit']['native_hostname']}.{base}", "/")]
    if plan["paperclip"].get("enabled"):
        hosts.append(("paperclip", f"{plan['paperclip']['hostname']}.{base}", "/api/health"))
    for label, host, path in hosts:
        code, hdr = http(f"https://{host}{path}")
        good = isinstance(code, int) and code < 500
        add(f"https {label}", "ok" if good else "fail", f"https://{host}{path} → {code}"
            + (f" ({hdr.get('error')})" if not isinstance(code, int) else ""),
            "vérifier le DNS (A vers ce serveur) puis attendre le certificat" if not good else "")
        if good:
            hsts = {k.lower(): v for k, v in hdr.items()}.get("strict-transport-security")
            add(f"https {label}", "ok" if hsts else "warn", "en-tête HSTS présent" if hsts else "en-tête HSTS absent")
        rc, rh = http(f"http://{host}/")
        loc = {k.lower(): v for k, v in rh.items()}.get("location", "")
        add(f"https {label}", "ok" if isinstance(rc, int) and rc in (301, 302, 307, 308) and loc.startswith("https://") else "warn",
            "HTTP redirigé vers HTTPS" if loc.startswith("https://") else f"HTTP → {rc}")


def check_firewall():
    if not shutil.which("ufw"):
        add("pare-feu", "fail", "UFW absent", "sudo ottho-hermes security --only ufw")
    else:
        code, out = run(["ufw", "status", "verbose"])
        active = "Status: active" in out
        add("pare-feu", "ok" if active else "fail", "UFW actif, entrant refusé par défaut" if active and "deny (incoming)" in out else "UFW inactif",
            "sudo ottho-hermes security --only ufw" if not active else "")
        if active:
            ports = set(re.findall(r"^(\d+(?:/udp)?)(?:/tcp)?\s+(?:\(v6\)\s+)?ALLOW", out, re.M))
            extra = sorted(ports - {"80", "443"} - sshd_ports())
            if extra:
                add("pare-feu", "warn", f"ports ouverts en plus de SSH/80/443 : {', '.join(extra)}",
                    "sudo ufw delete allow <port>/tcp (ou <port>/udp) si inutiles")
    code, out = run(["fail2ban-client", "status"])
    jails = re.search(r"Jail list:\s*(.*)", out)
    jl = [j.strip() for j in jails.group(1).split(",")] if jails else []
    add("fail2ban", "ok" if "sshd" in jl else "fail", f"prisons : {', '.join(jl) or 'aucune'}",
        "sudo ottho-hermes security --only fail2ban" if "sshd" not in jl else "")
    code, out = run(["sshd", "-T"])
    pw = re.search(r"^passwordauthentication (\w+)", out, re.M)
    root = re.search(r"^permitrootlogin (\S+)", out, re.M)
    add("ssh", "ok" if pw and pw.group(1) == "no" else "warn",
        "connexion SSH par clé uniquement" if pw and pw.group(1) == "no" else "connexion SSH par mot de passe encore permise",
        "vérifier une connexion par clé puis : sudo ottho-hermes security --only ssh --ssh-keys-ok" if not (pw and pw.group(1) == "no") else "")
    if root and root.group(1) == "yes" and not (pw and pw.group(1) == "no"):
        add("ssh", "fail", "root peut se connecter par mot de passe", "sudo ottho-hermes security --only ssh --ssh-keys-ok")
    auto = os.path.exists("/etc/apt/apt.conf.d/20auto-upgrades") and '"1"' in open("/etc/apt/apt.conf.d/20auto-upgrades").read()
    add("mises à jour", "ok" if auto else "warn", "mises à jour de sécurité automatiques" if auto else "mises à jour automatiques inactives",
        "sudo ottho-hermes security --only updates" if not auto else "")


def sshd_ports():
    """Tous les ports de sshd (directives Port et ListenAddress), 22 si la configuration est illisible."""
    code, out = run(["sshd", "-T"])
    return set(re.findall(r"^port (\d+)$", out, re.M) + re.findall(r"^listenaddress \S*:(\d+)$", out, re.M)) or {"22"}


# --------------------------------------------------------------------------- Paperclip & cockpit
def check_paperclip(plan):
    if not plan["paperclip"].get("enabled"):
        return
    code, out = run(["docker", "ps", "-a", "--format", "{{.Names}}\t{{.Image}}"])
    ctr = next((l.split("\t")[0] for l in out.splitlines() if "paperclip" in l.lower()), None)
    if not ctr:
        add("paperclip", "fail", "Paperclip absent", "sudo ottho-hermes paperclip")
        return
    d = inspect(ctr)
    add("paperclip", "ok" if health(d) in ("healthy", "running") else "fail", f"{ctr} : {health(d)}")
    add("paperclip", "ok" if "@sha256:" in d["Config"]["Image"] else "warn", "image figée par empreinte"
        if "@sha256:" in d["Config"]["Image"] else f"image non figée ({d['Config']['Image']})", "sudo ottho-hermes paperclip")
    mounts = {m.get("Destination"): m.get("Source") for m in d.get("Mounts", [])}
    cfg = os.path.join(mounts.get("/paperclip", ""), "instances", "default", "config.json")
    try:
        disabled = json.load(open(cfg)).get("auth", {}).get("disableSignUp")
        add("paperclip", "ok" if disabled else "fail", "inscription publique fermée" if disabled else "inscription publique OUVERTE",
            "fermer l'inscription (auth.disableSignUp: true) puis redémarrer Paperclip" if not disabled else "")
    except (OSError, ValueError):
        add("paperclip", "warn", "configuration Paperclip illisible (inscription non vérifiée)")


def check_cockpit(plan):
    if not plan["cockpit"].get("enabled"):
        return
    d = inspect("cockpit-gateway")
    if not d:
        add("cockpit", "fail", "cockpit-gateway absent", "sudo ottho-hermes cockpit")
        return
    add("cockpit", "ok" if health(d) == "healthy" else "fail", f"cockpit-gateway : {health(d)}")
    code, out = run(["systemctl", "is-active", "cockpit-hostd"])
    add("cockpit", "ok" if out.strip() == "active" else "fail", f"cockpit-hostd : {out.strip()}",
        "sudo systemctl status cockpit-hostd" if out.strip() != "active" else "")
    # Effet réel du raccordement : chaque cellule répond au cockpit avec ses identifiants (jeton de déploiement
    # depuis Hermes 1.0 ; un ancien cockpit ou des identifiants périmés donnent 401).
    code, out = run(["docker", "exec", "cockpit-gateway", "bun", "src/cli.ts", "cells-check"], timeout=60)
    try:
        st = json.loads(out.strip().splitlines()[-1])
    except (ValueError, IndexError):
        st = {}
    bad = {c: v for c, v in st.items() if v != 200}
    good = bool(st) and not bad and code == 0
    add("cockpit", "ok" if good else "fail",
        f"cellules jointes par le cockpit ({', '.join(sorted(st))})" if good
        else "cellules injoignables par le cockpit : " + (", ".join(f"{c} → {v}" for c, v in sorted(bad.items())) or out.strip()[-160:]),
        "sudo ottho-hermes deploy puis sudo ottho-hermes cockpit" if not good else "")
    host = f"{plan['cockpit']['hostname']}.{plan['base_domain']}"
    code, _ = http(f"https://{host}/api/org")
    add("cockpit", "ok" if code == 401 else "fail", "API du cockpit fermée sans connexion (401)" if code == 401 else f"/api/org sans connexion → {code}")


def main(argv):
    if os.geteuid() != 0:
        sys.exit("Lance en root (sudo).")
    sys.path.insert(0, os.path.join(KIT, "lib"))
    import plan as planlib  # noqa: E402
    plan = planlib.load(PLAN)
    errs = planlib.validate(plan)
    if errs:
        add("plan", "fail", "plan invalide : " + "; ".join(errs))
    summary = "--summary" in argv
    check_system()
    check_docker()
    check_networks(plan)
    check_cells(plan, wait_starting=not summary)
    if not summary:
        check_unplanned(plan)
        check_org(plan)
        check_peers(plan)
        check_edge(plan)
        check_firewall()
        check_paperclip(plan)
        check_cockpit(plan)
        if "--deep" in argv:
            check_deep(plan)
    if "--json" in argv:
        print(json.dumps(RESULTS, ensure_ascii=False, indent=2))
    else:
        icons = {"ok": "✔", "warn": "!", "fail": "✘"}
        cur = None
        for r in RESULTS:
            if r["category"] != cur:
                cur = r["category"]
                print(f"\n{cur}")
            print(f"  {icons[r['status']]} {r['message']}" + (f"\n      → {r['fix']}" if r["fix"] and r["status"] != "ok" else ""))
        n = {s: sum(1 for r in RESULTS if r["status"] == s) for s in ("ok", "warn", "fail")}
        print(f"\nBilan : {n['ok']} ok, {n['warn']} avertissement(s), {n['fail']} échec(s).")
    return 1 if any(r["status"] == "fail" for r in RESULTS) else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
