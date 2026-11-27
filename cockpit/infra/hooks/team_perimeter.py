#!/usr/bin/env python3
"""Hermes pre_tool_call hook (optional): a profile only modifies its own team's profile directories.

Rule: each cadre (team lead) changes only its own team; nobody edits a profile config.yaml, the hooks or the
hook allowlists through an agent tool (those go through the owner or the Maître).
stdin: Hermes hook payload {tool_name, tool_input, profile, cwd, ...}. Exit 2 + JSON = block; exit 0 = allow.
Reads stay free. Install root-owned and immutable so agents cannot edit it.
Teams come from the organisation file (/opt/org/organisation.yaml, read-only mount; override with
HERMES_ORG_FILE): absent, unreadable or invalid -> every write aimed at another profile is blocked (fail-closed).
"""
import json
import os
import posixpath
import re
import sys

PROFILES = "/opt/data/profiles/"
ORG_FILE = os.environ.get("HERMES_ORG_FILE", "/opt/org/organisation.yaml")


def load_teams():
    """{lead_profile: {member_profile, ...}} from the organisation file; raises on any problem."""
    import yaml
    with open(ORG_FILE, encoding="utf-8") as fh:
        org = yaml.safe_load(fh)
    if not isinstance(org, dict) or org.get("version") != 1:
        raise ValueError("version absente ou inconnue")
    agents = org.get("agents")
    if not isinstance(agents, list) or not agents:
        raise ValueError("liste agents vide")
    profile_of = {}
    for a in agents:
        if not isinstance(a, dict) or not a.get("id"):
            raise ValueError("agent sans id")
        if a.get("kind") == "hermes":
            if not a.get("profile"):
                raise ValueError(f"agent {a['id']} sans profil")
            profile_of[a["id"]] = str(a["profile"])
    teams = {}
    for t in org.get("teams") or []:
        lead, members = t.get("lead"), t.get("members")
        if lead not in profile_of or not isinstance(members, list):
            raise ValueError(f"équipe {t.get('id')} invalide")
        for m in members:
            if m not in profile_of:
                raise ValueError(f"membre inconnu {m}")
        teams.setdefault(profile_of[lead], set()).update(profile_of[m] for m in members)
    return teams


try:
    TEAMS, ORG_ERROR = load_teams(), ""
except Exception as exc:  # fail-closed below
    TEAMS, ORG_ERROR = {}, f"{type(exc).__name__}: {exc}"
UNRESTRICTED = {"default"}  # cell root profile: maintenance, not a cadre
PROTECTED_RE = re.compile(r"(/opt/data/hooks/|shell-hooks-allowlist\.json|/opt/data/profiles/[\w.-]+/config\.yaml"
                          r"|(?<![\w/.-])config\.yaml)")
PROFILE_REF_RE = re.compile(r"(?:/opt/data/)?profiles/([\w.-]+)")
HERMES_P_RE = re.compile(r"\bhermes\s+(?:-p|--profile)\s+([\w.-]+)\s+(config|cron|skills|tools|hooks|profile|memory)\b")
WRITE_RE = re.compile(
    r"(>{1,2}\s*[^\s&|]|\btee\b|\bcp\b|\bmv\b|\bsed\s+-i|\brm\b|\btrash\b|\bchmod\b|\bchown\b|\bchattr\b|\btouch\b"
    r"|\bln\b|\bmkdir\b|\binstall\b|\brsync\b|\btruncate\b|\bdd\b|\bunzip\b|\btar\b|\bgit\s+(?:checkout|reset|apply|mv|rm)"
    r"|write_text|write_bytes|\.write\(|open\([^)]*['\"][wax+]|shutil\.|os\.(?:remove|rename|replace|unlink|makedirs|mkdir|chmod)"
    r"|Path\([^)]*\)\.(?:unlink|rename|replace|mkdir|touch))")


def block(message):
    print(json.dumps({"action": "block", "message": f"[périmètre d'équipe] {message}"}))
    sys.exit(2)


def main():
    payload = json.loads(sys.stdin.read() or "{}")
    profile = str(payload.get("profile") or os.path.basename(os.environ.get("HERMES_HOME", "").rstrip("/")) or "default")
    if profile in UNRESTRICTED:
        return
    allowed = {profile} | TEAMS.get(profile, set())
    org_broken = bool(ORG_ERROR)
    tool = str(payload.get("tool_name") or "")
    args = payload.get("tool_input") or {}
    cwd = str(payload.get("cwd") or "/opt/data")

    if tool in ("write_file", "patch"):
        raw = str(args.get("path") or args.get("file_path") or "")
        path = posixpath.normpath(raw if raw.startswith("/") else posixpath.join(cwd, raw))
        if PROTECTED_RE.search(path):
            block(f"{profile} ne modifie pas {path} : configuration et hooks passent par le propriétaire ou le Maître.")
        if path.startswith(PROFILES):
            target = path[len(PROFILES):].split("/", 1)[0]
            if org_broken and target != profile:
                block(f"fichier d'organisation illisible ({ORG_ERROR}) : écriture dans le profil {target} bloquée.")
            if target not in allowed:
                block(f"{profile} ne modifie pas le profil {target} : hors de son équipe ({', '.join(sorted(allowed))}).")
        return

    text = "\n".join(str(v) for v in args.values() if isinstance(v, (str, int, float)))
    if not text:
        return
    for m in HERMES_P_RE.finditer(text):
        if org_broken and m.group(1) != profile:
            block(f"fichier d'organisation illisible ({ORG_ERROR}) : `hermes -p {m.group(1)} {m.group(2)}` bloqué.")
        if m.group(1) not in allowed:
            block(f"{profile} ne pilote pas `hermes -p {m.group(1)} {m.group(2)}` : hors de son équipe.")
    if not WRITE_RE.search(text):
        return
    if PROTECTED_RE.search(text):
        block(f"{profile} : écriture vers une configuration ou un hook refusée ; passe par le propriétaire ou le Maître.")
    for m in PROFILE_REF_RE.finditer(text):
        if org_broken and m.group(1) != profile:
            block(f"fichier d'organisation illisible ({ORG_ERROR}) : écriture vers le profil {m.group(1)} bloquée.")
        if m.group(1) not in allowed:
            block(f"{profile} : commande d'écriture qui vise le profil {m.group(1)}, hors de son équipe "
                  f"({', '.join(sorted(allowed))}). Lecture libre, écriture interdite.")


if __name__ == "__main__":
    main()
