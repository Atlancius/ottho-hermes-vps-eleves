#!/usr/bin/env python3
"""Hook Hermes pre_tool_call : chaque agent ne modifie que son périmètre d'organisation.

- Un équipier ne modifie que son propre profil.
- Un cadre modifie son profil et ceux de son équipe.
- Le maître modifie son profil, ceux des cadres et de leurs équipes (toute la hiérarchie).
- Personne ne modifie un config.yaml, la liste d'autorisation des hooks ni les hooks : cela passe
  par l'humain (kit Ottho Hermes VPS ou cockpit).
- `hermes peer dm|run <profil>` (autre cellule) : seulement vers son supérieur ou ses subordonnés
  directs ; un pair porte le nom du profil cible.
- Le profil racine `default` d'une cellule reste libre (maintenance).
Chemins contrôlés : `path`, tous les fichiers d'un `patch` à plusieurs fichiers (format V4A), et dans une
commande les chemins relatifs, `~` et les `cd` simples. Un `patch` sans chemin lisible est refusé.
Ce hook est un filet sur le texte des appels d'outils, pas une frontière : tous les profils d'une cellule
partagent le même utilisateur système. La vraie frontière de confiance est la cellule (conteneur).
La lecture reste libre. L'organisation vient du fichier unique /opt/org/organisation.yaml (monté en
lecture seule) : absent, illisible ou invalide -> toute écriture vers un autre profil est bloquée.
stdin : charge utile Hermes {tool_name, tool_input, profile, cwd, ...}. Code 2 + JSON = blocage.
"""
import json
import os
import posixpath
import re
import sys

DATA = "/opt/data"
PROFILES = DATA + "/profiles/"
ORG_FILE = os.environ.get("HERMES_ORG_FILE", "/opt/org/organisation.yaml")
CELL = os.environ.get("HERMES_CELL", "")
UNRESTRICTED = {"default"}


def load_scopes():
    """{profil: {profils modifiables}} pour la cellule courante ; lève une exception sur toute anomalie."""
    import yaml
    with open(ORG_FILE, encoding="utf-8") as fh:
        org = yaml.safe_load(fh)
    if not isinstance(org, dict) or org.get("version") != 1:
        raise ValueError("version absente ou inconnue")
    agents = org.get("agents")
    if not isinstance(agents, list) or not agents:
        raise ValueError("liste agents vide")
    by_id = {}
    for a in agents:
        if not isinstance(a, dict) or not a.get("id"):
            raise ValueError("agent sans id")
        if a.get("kind") == "hermes" and not a.get("profile"):
            raise ValueError(f"agent {a['id']} sans profil")
        by_id[a["id"]] = a
    children = {}
    for a in agents:
        rt = a.get("reports_to")
        if rt:
            if rt not in by_id:
                raise ValueError(f"reports_to inconnu pour {a['id']}")
            children.setdefault(rt, []).append(a["id"])

    def descendants(aid, seen=None):
        seen = seen if seen is not None else set()
        for c in children.get(aid, []):
            if c not in seen:
                seen.add(c)
                descendants(c, seen)
        return seen

    scopes, peers = {}, {}
    for a in agents:
        if a.get("kind") != "hermes" or (CELL and a.get("cell") != CELL):
            continue
        own = {a["profile"]}
        for d in descendants(a["id"]):
            b = by_id[d]
            if b.get("kind") == "hermes" and (not CELL or b.get("cell") == CELL):
                own.add(b["profile"])
        scopes[a["profile"]] = own
        # Canal peer : seulement vers son supérieur direct et ses subordonnés directs placés dans une autre cellule.
        links = [by_id[a["reports_to"]]] if a.get("reports_to") in by_id else []
        links += [by_id[c] for c in children.get(a["id"], [])]
        peers[a["profile"]] = {b["profile"] for b in links
                               if b.get("kind") == "hermes" and b.get("cell") != a.get("cell")}
    return scopes, peers


try:
    (SCOPES, PEERS), ORG_ERROR = load_scopes(), ""
except Exception as exc:  # blocage plus bas (fail-closed)
    SCOPES, PEERS, ORG_ERROR = {}, {}, f"{type(exc).__name__}: {exc}"

PROTECTED_RE = re.compile(r"(/opt/ottho-hooks/|shell-hooks-allowlist\.json|/opt/data/profiles/[\w.-]+/config\.yaml"
                          r"|(?<![\w/.-])config\.yaml|/opt/data/config\.yaml)")
PROFILE_REF_RE = re.compile(r"(?:/opt/data/)?profiles/([\w.-]+)")
PEER_RE = re.compile(r"\bhermes\b[^\n|;&]*?\bpeer\s+(dm|run)\s+(?:--?[\w-]+(?:[ =]\S+)?\s+)*([\w-]+)(?:/([\w.-]+))?")
HERMES_P_RE = re.compile(r"\bhermes\s+(?:-p|--profile)\s+([\w.-]+)\s+(config|cron|skills|tools|hooks|profile|memory|auth)\b")
WRITE_RE = re.compile(
    r"(>{1,2}\s*[^\s&|]|\btee\b|\bcp\b|\bmv\b|\bsed\s+-i|\brm\b|\btrash\b|\bchmod\b|\bchown\b|\bchattr\b|\btouch\b"
    r"|\bln\b|\bmkdir\b|\binstall\b|\brsync\b|\btruncate\b|\bdd\b|\bunzip\b|\btar\b|\bgit\s+(?:checkout|reset|apply|mv|rm)"
    r"|write_text|write_bytes|\.write\(|open\([^)]*['\"][wax+]|shutil\.|os\.(?:remove|rename|replace|unlink|makedirs|mkdir|chmod)"
    r"|Path\([^)]*\)\.(?:unlink|rename|replace|mkdir|touch))")


# En-têtes de fichier d'un patch V4A (mêmes motifs que Hermes, plus la variante « Move to: »).
V4A_RE = re.compile(r"\*\*\*\s*(?:(Update|Add|Delete|Move)\s+File|Move\s+to):\s*(.+)")
CD_RE = re.compile(r"^[\s({]*(?:cd|pushd)\s+(?:--\s+)?(['\"]?)([^'\"]+?)\1[\s)}]*$")
REDIRECT_RE = re.compile(r">{1,2}\|?\s*['\"]?([^\s'\"<>|;&()]+)")
WRITE_CMD_RE = re.compile(r"(?:^|[\s({])(?:tee|cp|mv|rm|trash|touch|ln|mkdir|install|rsync|truncate|chmod|chown|chattr|sed\s+-i\S*)\s+(.*)$", re.S)
CODE_STRING_RE = re.compile(r"['\"]([^'\"\s]*[/.][^'\"\s]*)['\"]")


def block(message):
    # ASCII seul (accents échappés) : lisible quel que soit l'encodage de la sortie.
    print(json.dumps({"decision": "block", "action": "block", "message": f"[périmètre d'organisation] {message}"}))
    sys.exit(2)


def resolve(raw, cwd, profile):
    """Chemins absolus que `raw` peut désigner depuis `cwd` (deux pour ~ : HOME du profil ou de la cellule)."""
    raw = re.sub(r"^\$(?:HOME|\{HOME\})(?=/|$)", "~", raw)
    raw = re.sub(r"^\$(?:HERMES_HOME|\{HERMES_HOME\})(?=/|$)", PROFILES + profile, raw)
    if raw == "~" or raw.startswith("~/"):
        paths = [f"{PROFILES}{profile}/home{raw[1:]}", DATA + raw[1:]]
    else:
        paths = [posixpath.join(cwd, raw)]
    return ["/" + posixpath.normpath(p).lstrip("/") for p in paths]


def edited_files(args):
    """Chemins écrits par write_file ou patch, tels que donnés par le modèle."""
    paths = [str(args[k]) for k in ("path", "file_path") if args.get(k)]
    for line in str(args.get("patch") or "").split("\n"):
        m = V4A_RE.match(line)
        if m:
            paths += m.group(2).split("->") if m.group(1) == "Move" else [m.group(2)]
    return [p.strip() for p in paths if p.strip()]


def command_targets(text, cwd, profile):
    """Chemins absolus visés par les écritures d'une commande ou d'un code, en suivant les `cd` simples."""
    found = []
    for part in re.split(r"&&|\|\||[;\n|]", text):
        cd = CD_RE.match(part)
        if cd:
            cwd = resolve(cd.group(2).strip(), cwd, profile)[0]
            continue
        if not WRITE_RE.search(part):
            continue
        raws = REDIRECT_RE.findall(part) + CODE_STRING_RE.findall(part)
        cmd = WRITE_CMD_RE.search(part)
        if cmd:
            raws += [w for w in re.findall(r"[^\s'\"<>()]+", cmd.group(1)) if not w.startswith("-")]
        for raw in raws:
            found += resolve(raw, cwd, profile)
    return found


def main():
    payload = json.loads(sys.stdin.read() or "{}")
    profile = str(payload.get("profile") or os.path.basename(os.environ.get("HERMES_HOME", "").rstrip("/")) or "default")
    if profile in UNRESTRICTED:
        return
    allowed = SCOPES.get(profile, {profile})
    org_broken = bool(ORG_ERROR)
    tool = str(payload.get("tool_name") or "")
    args = payload.get("tool_input") or {}
    cwd = resolve(str(args.get("workdir") or payload.get("cwd") or DATA), DATA, profile)[0]

    def check(path):
        if PROTECTED_RE.search(path):
            block(f"{profile} ne modifie pas {path} : configuration et hooks passent par l'humain.")
        if (path + "/").startswith(PROFILES):
            target = path[len(PROFILES):].split("/", 1)[0] or "(tous)"
            if org_broken and target != profile:
                block(f"organisation illisible ({ORG_ERROR}) : écriture dans le profil {target} bloquée.")
            if target not in allowed:
                block(f"{profile} ne modifie pas le profil {target} : hors de son périmètre ({', '.join(sorted(allowed))}).")

    if tool in ("write_file", "patch"):
        files = edited_files(args)
        if not files:
            block(f"{tool} sans chemin de fichier lisible : appel refusé, redonne le chemin de chaque fichier.")
        for raw in files:
            for path in resolve(raw, cwd, profile):
                check(path)
        return

    text = "\n".join(str(v) for v in args.values() if isinstance(v, (str, int, float)))
    if not text:
        return
    # Messages vers une autre cellule : uniquement vers les pairs de l'organigramme (nom = profil cible).
    for m in PEER_RE.finditer(text):
        target = m.group(2) + (f"/{m.group(3)}" if m.group(3) else "")
        if org_broken:
            block(f"organisation illisible ({ORG_ERROR}) : `hermes peer {m.group(1)}` bloqué.")
        if target not in PEERS.get(profile, set()):
            allowed_peers = ", ".join(sorted(PEERS.get(profile, set()))) or "aucun"
            block(f"{profile} ne peut écrire qu'à : {allowed_peers} (canal peer), pas à {target}.")
    for m in HERMES_P_RE.finditer(text):
        if org_broken and m.group(1) != profile:
            block(f"organisation illisible ({ORG_ERROR}) : `hermes -p {m.group(1)} {m.group(2)}` bloqué.")
        if m.group(1) not in allowed:
            block(f"{profile} ne pilote pas `hermes -p {m.group(1)} {m.group(2)}` : hors de son périmètre.")
    if not WRITE_RE.search(text):
        return
    if PROTECTED_RE.search(text):
        block(f"{profile} : écriture vers une configuration ou un hook refusée ; passe par l'humain.")
    for m in PROFILE_REF_RE.finditer(text):
        if org_broken and m.group(1) != profile:
            block(f"organisation illisible ({ORG_ERROR}) : écriture vers le profil {m.group(1)} bloquée.")
        if m.group(1) not in allowed:
            block(f"{profile} : commande d'écriture vers le profil {m.group(1)}, hors de son périmètre "
                  f"({', '.join(sorted(allowed))}). Lecture libre, écriture interdite.")
    for path in command_targets(text, cwd, profile):
        check(path)


if __name__ == "__main__":
    main()
