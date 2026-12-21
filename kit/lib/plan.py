#!/usr/bin/env python3
"""Plan d'installation Ottho Hermes VPS : validation, valeurs dérivées, rendu des modèles.

Le plan (plan.json) ne contient AUCUN secret : jetons, clés et mots de passe vivent uniquement
dans les fichiers .env des cellules sur le serveur, écrits par `ottho-hermes secret`.

Commandes :
  plan.py validate <plan>                 -> "ok" ou liste d'erreurs (code 1)
  plan.py get <plan> <chemin.pointé>       -> valeur (JSON si non scalaire ; préfixe d. = dérivé)
  plan.py derive <plan>                   -> JSON des valeurs dérivées (équipes, liens peer, ports)
  plan.py render <plan> <modele> --cell <id> [--var K=V ...] -> modèle rendu sur stdout
  plan.py org-yaml <plan>                 -> organisation.yaml (format lu par le cockpit et le hook)
  plan.py soul <plan> <agent_id> <dossier_modeles> -> SOUL.md de l'agent
"""
import ipaddress
import json
import os
import re
import sys
from datetime import date

ID_RE = re.compile(r"^[a-z][a-z0-9-]{0,30}$")
PROFILE_RE = re.compile(r"^[a-z][a-z0-9]{0,30}$")  # Hermes : minuscules et chiffres uniquement
ROLES = ("maitre", "cadre", "equipe", "perso")
PALETTE = ["#F2E5CF", "#E98569", "#80C9C5", "#7C8AA0", "#B9A6E0", "#9CC97F", "#E7C35A", "#D98FB0"]
API_PORT = 8642
UID_BASE = 10001
RESERVED_PROFILES = {"default"}


class PlanError(Exception):
    pass


DEFAULTS_NETWORK = {
    "bus_name": "cockpit-bus",
    "bus_subnet": "172.31.20.0/24",
    "agent_bus_name": "agent-bus",
    "agent_bus_subnet": "172.31.30.0/24",
}


def normalize(p):
    """Complète les valeurs par défaut (sans jamais écraser une valeur fournie)."""
    net = dict(DEFAULTS_NETWORK)
    net.update(p.get("network") or {})
    p["network"] = net
    p.setdefault("timezone", "Etc/UTC")
    p.setdefault("language", "français")
    p.setdefault("paperclip", {"enabled": False})
    p.setdefault("cockpit", {"enabled": False})
    p.setdefault("security", {})
    tr = p.setdefault("traefik", {})
    tr.setdefault("entrypoint", "websecure")
    tr.setdefault("certresolver", "letsencrypt")
    for a in p.get("agents") or []:
        a.setdefault("status", "active")
        a.setdefault("bot", a.get("role") in ("maitre", "cadre", "perso"))
        a.setdefault("chat", a.get("role") != "equipe")
    return p


def load(path):
    with open(path, encoding="utf-8") as fh:
        return normalize(json.load(fh))


def cells_by_id(p):
    return {c["id"]: c for c in p.get("cells", [])}


def agents_by_id(p):
    return {a["id"]: a for a in p.get("agents", [])}


RFC1918 = [ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")]


def subnet_ok(value):
    """Réseau IPv4 RFC 1918 de taille raisonnable : jamais la boucle locale, le lien local ou une plage énorme
    qui pourrait couvrir le réseau du fournisseur et couper l'accès au serveur."""
    try:
        n = ipaddress.ip_network(value)
    except ValueError:
        return False
    return n.version == 4 and 20 <= n.prefixlen <= 28 and any(n.subnet_of(r) for r in RFC1918)


def validate(p):
    errs = []
    if p.get("schema") != 1:
        errs.append("schema doit valoir 1")
    if p.get("provider") not in ("hostinger", "generic"):
        errs.append("provider : hostinger ou generic")
    bd = p.get("base_domain") or ""
    tr_mode = (p.get("traefik") or {}).get("mode")
    # Sans entrée web (traefik.mode « none ») : agents sur Telegram seulement, aucun domaine nécessaire.
    if (bd or tr_mode != "none") and not re.match(r"^(?=.{4,200}$)([a-z0-9-]+\.)+[a-z]{2,}$", bd):
        errs.append("base_domain invalide (ex. mondomaine.fr ou srv123456.hstgr.cloud) ; sans domaine : traefik.mode « none »")
    h = p.get("hermes") or {}
    if not h.get("image") or not re.match(r"^[a-z0-9./_-]+$", h.get("image", "")):
        errs.append("hermes.image invalide")
    hostinger_image = (h.get("image") or "").startswith("ghcr.io/hostinger/")
    if not re.match(r"^v?\d+\.\d+\.\d+$", h.get("tag") or "") and not (hostinger_image and h.get("tag") == "latest"):
        errs.append("hermes.tag doit être une version (ex. v1.0.6) ; « latest » seulement pour l'image Hostinger (figée par empreinte au déploiement)")
    cells = p.get("cells") or []
    if not 1 <= len(cells) <= 8:
        errs.append("entre 1 et 8 cellules")
    seen = set()
    for i, c in enumerate(cells):
        cid = c.get("id", "")
        if not ID_RE.match(cid):
            errs.append(f"cellule {i}: id invalide '{cid}' (minuscules, chiffres, tirets)")
        if cid in seen:
            errs.append(f"cellule {cid} en double")
        seen.add(cid)
        mem = c.get("mem_limit_mb")
        if not isinstance(mem, int) or not 512 <= mem <= 16384:
            errs.append(f"cellule {cid}: mem_limit_mb entre 512 et 16384")
        if not subnet_ok(c.get("subnet", "")):
            errs.append(f"cellule {cid}: subnet doit être un réseau RFC 1918 entre /20 et /28 (ex. 172.31.1.0/24)")
    nets = []
    for c in cells:
        try:
            nets.append((f"cellule {c.get('id')}", ipaddress.ip_network(c.get("subnet", ""))))
        except ValueError:
            pass
    for key in ("bus_subnet", "agent_bus_subnet"):
        try:
            n = ipaddress.ip_network((p.get("network") or {}).get(key, ""))
            if not subnet_ok(str(n)) or n.prefixlen > 27:
                errs.append(f"network.{key} doit être un réseau RFC 1918 entre /20 et /27")
            nets.append((f"network.{key}", n))
        except ValueError:
            errs.append(f"network.{key} invalide")
    for i, (na, a) in enumerate(nets):
        for nb, b in nets[i + 1:]:
            if a.overlaps(b):
                errs.append(f"sous-réseaux qui se chevauchent : {na} et {nb}")
    agents = p.get("agents") or []
    ids, profiles = set(), set()
    maitres = [a for a in agents if a.get("role") == "maitre"]
    if len(maitres) != 1:
        errs.append("il faut exactement un agent maître (role: maitre)")
    by_id = {a.get("id"): a for a in agents}
    for a in agents:
        aid = a.get("id", "")
        if not ID_RE.match(aid):
            errs.append(f"agent '{aid}': id invalide")
        if aid in ids:
            errs.append(f"agent {aid} en double")
        ids.add(aid)
        prof = a.get("profile", "")
        if not PROFILE_RE.match(prof) or prof in RESERVED_PROFILES:
            errs.append(f"agent {aid}: profil '{prof}' invalide (minuscules et chiffres, pas 'default')")
        if prof in profiles:
            errs.append(f"profil {prof} en double (un nom de profil est unique sur tout le serveur)")
        profiles.add(prof)
        if a.get("cell") not in seen:
            errs.append(f"agent {aid}: cellule inconnue '{a.get('cell')}'")
        if a.get("role") not in ROLES:
            errs.append(f"agent {aid}: rôle parmi {ROLES}")
        if not (a.get("name") or "").strip():
            errs.append(f"agent {aid}: nom vide")
        rt = a.get("reports_to")
        role = a.get("role")
        if role == "maitre" and rt is not None:
            errs.append(f"agent {aid}: le maître ne rend compte à personne")
        if role == "cadre" and (rt not in by_id or by_id[rt].get("role") != "maitre"):
            errs.append(f"agent {aid}: un cadre rend compte au maître")
        if role == "equipe" and (rt not in by_id or by_id[rt].get("role") != "cadre"):
            errs.append(f"agent {aid}: un équipier rend compte à un cadre")
        if role == "perso" and rt is not None:
            errs.append(f"agent {aid}: un agent perso est hors hiérarchie (reports_to: null)")
        m = a.get("model") or {}
        if not m.get("provider") or not m.get("model"):
            errs.append(f"agent {aid}: model.provider et model.model requis")
        if role == "equipe" and a.get("cell") != (by_id.get(rt) or {}).get("cell"):
            errs.append(f"agent {aid}: un équipier vit dans la cellule de son cadre (Kanban partagé)")
    pc = p.get("paperclip") or {}
    if pc.get("enabled") and not ID_RE.match(pc.get("hostname") or ""):
        errs.append("paperclip.hostname invalide (sous-domaine simple)")
    if "mem_limit_mb" in pc and not (isinstance(pc["mem_limit_mb"], int) and not isinstance(pc["mem_limit_mb"], bool)
                                     and 768 <= pc["mem_limit_mb"] <= 8192):
        errs.append("paperclip.mem_limit_mb : entier entre 768 et 8192")
    # Champs recopiés dans des fichiers compose ou YAML : formats stricts (aucune injection possible).
    tz = p.get("timezone") or ""
    if not re.match(r"^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+){0,2}$", tz):
        errs.append("timezone invalide (ex. Europe/Paris)")
    tr0 = p.get("traefik") or {}
    for key in ("entrypoint", "certresolver"):
        if not re.match(r"^[A-Za-z][A-Za-z0-9_-]{0,40}$", str(tr0.get(key, ""))):
            errs.append(f"traefik.{key} invalide")
    if "version" in tr0 and not re.match(r"^v\d+\.\d+\.\d+$", str(tr0["version"])):
        errs.append("traefik.version invalide (ex. v3.7.23)")
    for key in ("bus_name", "agent_bus_name"):
        if not ID_RE.match(str((p.get("network") or {}).get(key, ""))):
            errs.append(f"network.{key} invalide")
    for c in cells:
        if "color" in c and not re.match(r"^#[0-9A-Fa-f]{6}$", str(c["color"])):
            errs.append(f"cellule {c.get('id')}: color au format #RRGGBB")
        if "label" in c and not re.match(r"^[\w .'-]{1,40}$", str(c["label"])):
            errs.append(f"cellule {c.get('id')}: label de 1 à 40 lettres, chiffres, espaces, . ' -")
    for a in agents:
        if len(a.get("name") or "") > 60 or any(ch in (a.get("name") or "") for ch in "\n\r"):
            errs.append(f"agent {a.get('id')}: nom sur une ligne, 60 caractères maximum")
        if len(a.get("mission") or "") > 1500:
            errs.append(f"agent {a.get('id')}: mission de 1500 caractères maximum")
        for k in ("provider", "model"):
            v = str((a.get("model") or {}).get(k, ""))
            if v and not re.match(r"^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,120}$", v):
                errs.append(f"agent {a.get('id')}: model.{k} contient des caractères inattendus")
    if len(p.get("owner_name") or "") > 60 or any(ch in (p.get("owner_name") or "") for ch in "\n\r"):
        errs.append("owner_name sur une ligne, 60 caractères maximum")
    ck = p.get("cockpit") or {}
    if ck.get("enabled"):
        for k in ("hostname", "native_hostname"):
            if not ID_RE.match(ck.get(k) or ""):
                errs.append(f"cockpit.{k} invalide (sous-domaine simple)")
    tr = p.get("traefik") or {}
    if tr.get("mode") not in ("install", "reuse", "none"):
        errs.append("traefik.mode : install, reuse ou none")
    if tr.get("mode") == "none" and (ck.get("enabled") or pc.get("enabled")):
        errs.append("cockpit et Paperclip passent par HTTPS : traefik.mode install ou reuse, avec un domaine")
    if tr.get("mode") == "install" and not re.match(r"^[^@\s]+@[^@\s]+\.[a-z]{2,}$", p.get("acme_email") or ""):
        errs.append("acme_email requis pour installer Traefik (certificats Let's Encrypt)")
    return errs


def derive(p):
    """Valeurs calculées, stables pour un même plan."""
    cells = cells_by_id(p)
    agents = p["agents"]
    by_id = agents_by_id(p)
    out = {"cells": {}, "agents": {}, "teams": [], "peers": []}
    net = p.get("network") or {}
    bus = ipaddress.ip_network(net.get("bus_subnet", "172.31.20.0/24"))
    for i, c in enumerate(p["cells"]):
        out["cells"][c["id"]] = {
            "uid": UID_BASE + i,
            "gid": UID_BASE + i,
            "label": c.get("label") or c["id"].upper(),
            "color": c.get("color") or PALETTE[i % len(PALETTE)],
            "bus_ip": str(bus.network_address + 10 + i),
            "container": f"hermes-{c['id']}",
            "dir": f"/docker/cells/{c['id']}",
            "profiles": [a["profile"] for a in agents if a["cell"] == c["id"]],
        }
    # Équipes : un cadre et ses équipiers (même cellule, imposé par la validation).
    for a in agents:
        if a["role"] == "cadre":
            members = [b["id"] for b in agents if b.get("reports_to") == a["id"]]
            if members:
                out["teams"].append({"id": a["id"], "lead": a["id"], "members": members})
    # Liens inter-cellules : maître <-> cadre placés dans des cellules différentes.
    # Avec une gateway multiplexée, chaque cellule concernée ouvre UN serveur API (port 8642, réseau interne
    # agent-bus) ; un profil y est servi sous /p/<profil>/ et n'accepte que SA PROPRE clé (API_SERVER_KEY du
    # profil, jamais celle de la cellule). Un pair = un profil cible : nom = profil, URL en /p/<profil>,
    # clé HERMES_PEER_<PROFIL>_KEY chez l'appelant. On écrit ensuite `hermes peer dm <profil> "…"`.
    servers = set()
    targets = set()
    seen_pairs = set()
    for a in agents:
        rt = by_id.get(a.get("reports_to"))
        if a["role"] == "cadre" and rt and rt["cell"] != a["cell"]:
            for caller, target in ((rt, a), (a, rt)):
                servers.add(target["cell"])
                targets.add((target["cell"], target["profile"]))
                pair = (caller["id"], target["id"])
                if pair not in seen_pairs:
                    seen_pairs.add(pair)
                    out["peers"].append({
                        "caller": caller["id"],
                        "caller_cell": caller["cell"],
                        "caller_profile": caller["profile"],
                        "target": target["id"],
                        "target_cell": target["cell"],
                        "target_profile": target["profile"],
                        "peer_name": target["profile"],
                        "url": f"http://hermes-{target['cell']}:{API_PORT}/p/{target['profile']}",
                    })
    out["api_targets"] = [{"cell": c, "profile": p} for c, p in sorted(targets)]
    out["api_server_cells"] = sorted(servers)
    for a in agents:
        d = out["agents"].setdefault(a["id"], {})
        d["kanban_board"] = a["cell"]
        d["subordinates"] = [b["id"] for b in agents if b.get("reports_to") == a["id"]]
    out["needs_agent_bus"] = bool(out["peers"])
    return out


def org_yaml(p):
    d = derive(p)
    lines = [
        "# Organisation unique du système Hermes (générée par le kit Ottho Hermes VPS).",
        "# Lue par le cockpit et par le hook team_perimeter.py. Fichier absent ou invalide : le hook bloque.",
        "version: 1",
        f'updated: "{date.today().isoformat()}"',
        "",
        "cells:",
    ]
    for cid, c in d["cells"].items():
        lines.append(f'  {cid}: {{label: {json.dumps(c["label"], ensure_ascii=False)}, color: "{c["color"]}"}}')
    lines += ["", "agents:"]
    for a in p["agents"]:
        rt = a.get("reports_to")
        lines.append(
            "  - {"
            + ", ".join([
                f"id: {a['id']}", "kind: hermes", f"cell: {a['cell']}", f"profile: {a['profile']}",
                f"role: {a['role']}", f"name: {json.dumps(a['name'], ensure_ascii=False)}",
                f"status: {a.get('status', 'active')}", f"reports_to: {rt if rt else 'null'}",
                f"bot: {'true' if a.get('bot') else 'false'}", f"chat: {'true' if a.get('chat', True) else 'false'}",
            ])
            + "}"
        )
    for cid in d["cells"]:
        lines.append(
            f'  - {{id: {cid}-default, kind: hermes, cell: {cid}, profile: default, role: systeme, '
            f'name: {json.dumps(d["cells"][cid]["label"] + " (racine)", ensure_ascii=False)}, status: active, '
            f'reports_to: null, bot: false, chat: false}}'
        )
    lines += ["", "teams:"]
    if not d["teams"]:
        lines[-1] = "teams: []"
    for t in d["teams"]:
        lines.append(f"  - {{id: {t['id']}, lead: {t['lead']}, members: [{', '.join(t['members'])}]}}")
    return "\n".join(lines) + "\n"


def render(p, template_path, cell_id=None, extra=None):
    """Remplace @@CLE@@ ; toute clé inconnue fait échouer le rendu (pas de trou silencieux)."""
    d = derive(p)
    values = {
        "BASE_DOMAIN": p.get("base_domain") or "",
        "HERMES_IMAGE": p["hermes"]["image"],
        "HERMES_TAG": p["hermes"]["tag"],
        "TZ": p.get("timezone") or "Etc/UTC",
        "BUS_NETWORK": (p.get("network") or {}).get("bus_name", "cockpit-bus"),
        "AGENT_BUS_NETWORK": (p.get("network") or {}).get("agent_bus_name", "agent-bus"),
    }
    if cell_id:
        c = cells_by_id(p)[cell_id]
        dc = d["cells"][cell_id]
        values.update({
            "CELL": cell_id,
            "CELL_LABEL": dc["label"],
            "CELL_UID": str(dc["uid"]),
            "CELL_GID": str(dc["gid"]),
            "CELL_SUBNET": c["subnet"],
            "CELL_BUS_IP": dc["bus_ip"],
            "CELL_MEM": f'{c["mem_limit_mb"]}m',
            "CELL_MEMSWAP": f'{c["mem_limit_mb"] + 512}m',
            "CELL_MEM_RESERVATION": f'{max(256, c["mem_limit_mb"] // 2)}m',
        })
    for kv in extra or []:
        k, _, v = kv.partition("=")
        values[k] = v
    # Garde-fou : une valeur recopiée dans un fichier compose ne peut jamais ouvrir une nouvelle clé YAML.
    for k, v in values.items():
        if re.search(r"[\r\n`$\"'{}]|: |\s#", v):
            raise PlanError(f"valeur refusée pour {k} (caractères interdits dans un fichier compose)")
    with open(template_path, encoding="utf-8") as fh:
        text = fh.read()
    missing = sorted(set(re.findall(r"@@([A-Z0-9_]+)@@", text)) - set(values))
    if missing:
        raise PlanError(f"modèle {os.path.basename(template_path)} : valeurs manquantes {missing}")
    return re.sub(r"@@([A-Z0-9_]+)@@", lambda m: values[m.group(1)], text)


def soul(p, agent_id, templates_dir):
    by_id = agents_by_id(p)
    a = by_id[agent_id]
    d = derive(p)
    cells = d["cells"]
    tpl = {"maitre": "maitre.md", "cadre": "cadre.md", "equipe": "equipe.md", "perso": "perso.md"}[a["role"]]
    with open(os.path.join(templates_dir, tpl), encoding="utf-8") as fh:
        text = fh.read()
    boss = by_id.get(a.get("reports_to"))
    subs = [by_id[s] for s in d["agents"][agent_id]["subordinates"]]
    def channel(target):
        if target["cell"] != a["cell"]:
            return f"`hermes peer dm {target['profile']} \"...\"` (cellule {cells[target['cell']]['label']})"
        return f"Kanban de la cellule {cells[target['cell']]['label']} (assignee `{target['profile']}`)"

    sub_rows = "\n".join(
        f"| {s['name']} | `{s['profile']}` | {s.get('mission') or '-'} | {channel(s)} |" for s in subs
    ) or "| - | - | Aucun pour l'instant | - |"
    values = {
        "AGENT_NAME": a["name"],
        "PROFILE": a["profile"],
        "MISSION": (a.get("mission") or "À préciser avec ton humain.").strip(),
        "OWNER": (p.get("owner_name") or "ton humain").strip(),
        "CELL_LABEL": cells[a["cell"]]["label"],
        "BOSS_NAME": boss["name"] if boss else "-",
        "BOSS_PROFILE": boss["profile"] if boss else "-",
        "BOSS_CHANNEL": channel(boss) if boss else "-",
        "SUBORDINATES_TABLE": sub_rows,
        "LANGUAGE": p.get("language") or "français",
    }
    missing = sorted(set(re.findall(r"@@([A-Z0-9_]+)@@", text)) - set(values))
    if missing:
        raise PlanError(f"SOUL {tpl} : valeurs manquantes {missing}")
    return re.sub(r"@@([A-Z0-9_]+)@@", lambda m: values[m.group(1)], text)


def org_strip_paperclip(org):
    """Organisation écrite par un cockpit 1.x : retire les agents Paperclip (le cockpit 2.x ne les gère plus ;
    Paperclip lui-même reste une option du parcours, pilotée par sa propre interface).

    Rend (organisation, identifiants retirés, nombre de champs paperclip_id retirés) ; lève ValueError si un agent restant rend compte à un agent
    retiré (cas à trancher par la personne : deploy --rewrite-org)."""
    agents = org.get("agents") or []
    removed = [a.get("id") for a in agents if isinstance(a, dict) and a.get("kind") == "paperclip"]
    kept, fields = [], 0
    for a in agents:
        if isinstance(a, dict) and a.get("kind") == "paperclip":
            continue
        if isinstance(a, dict) and "paperclip_id" in a:
            del a["paperclip_id"]
            fields += 1
        if isinstance(a, dict):
            if a.get("reports_to") in removed:
                raise ValueError(f"l'agent {a.get('id')} rend compte à un agent Paperclip retiré ({a['reports_to']})")
        kept.append(a)
    org["agents"] = kept
    for t in org.get("teams") or []:
        if isinstance(t, dict) and isinstance(t.get("members"), list):
            t["members"] = [m for m in t["members"] if m not in removed]
    return org, removed, fields


def main(argv):
    if len(argv) < 3:
        print(__doc__)
        return 2
    cmd, path = argv[1], argv[2]
    if cmd == "org-strip-paperclip":
        # Réécrit sur stdout l'organisation sans ses agents Paperclip ; code 3 si rien n'est à retirer.
        import yaml
        with open(path, encoding="utf-8") as fh:
            org, removed, fields = org_strip_paperclip(yaml.safe_load(fh) or {})
        if not removed and not fields:
            return 3
        sys.stdout.write(yaml.safe_dump(org, allow_unicode=True, sort_keys=False))
        print(f"agents Paperclip retirés : {', '.join(str(r) for r in removed) or 'aucun'} ; champs paperclip_id retirés : {fields}",
              file=sys.stderr)
        return 0
    p = load(path)
    if cmd == "validate":
        errs = validate(p)
        if errs:
            print("\n".join(f"- {e}" for e in errs))
            return 1
        print("ok")
        return 0
    errs = validate(p)
    if errs:
        print("Plan invalide :\n" + "\n".join(f"- {e}" for e in errs), file=sys.stderr)
        return 1
    if cmd == "get":
        # Chemin pointé : "base_domain", "cells.0.id", "d.cells.admin.uid" (d. = valeurs dérivées).
        val = {"d": derive(p), **p}
        for part in argv[3].split("."):
            if isinstance(val, list):
                val = val[int(part)]
            elif isinstance(val, dict) and part in val:
                val = val[part]
            else:
                raise PlanError(f"chemin introuvable : {argv[3]}")
        if isinstance(val, bool):
            print("true" if val else "false")
        elif isinstance(val, (str, int, float)):
            print(val)
        elif val is None:
            print("")
        else:
            print(json.dumps(val, ensure_ascii=False))
        return 0
    if cmd == "derive":
        print(json.dumps(derive(p), indent=2, ensure_ascii=False))
        return 0
    if cmd == "org-yaml":
        sys.stdout.write(org_yaml(p))
        return 0
    if cmd == "render":
        args = argv[4:]
        cell, extra = None, []
        while args:
            a = args.pop(0)
            if a == "--cell":
                cell = args.pop(0)
            elif a == "--var":
                extra.append(args.pop(0))
        sys.stdout.write(render(p, argv[3], cell, extra))
        return 0
    if cmd == "soul":
        sys.stdout.write(soul(p, argv[3], argv[4]))
        return 0
    print(f"commande inconnue : {cmd}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except (PlanError, KeyError, ValueError, OSError) as exc:
        print(f"erreur : {exc}", file=sys.stderr)
        sys.exit(1)
