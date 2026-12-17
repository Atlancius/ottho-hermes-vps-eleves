"""Fabrique le zip du plugin pour ChatGPT (format Agent Plugins : plugin.json à la racine).

Usage : python scripts/build-chatgpt-zip.py   ->   dist/ottho-hermes-vps-<version>-chatgpt.zip

Seuls les fichiers suivis par Git entrent dans le zip (jamais un .env, une clé ou un état local).
Les tests et les manifestes propres à Claude Code et Codex restent dehors : ChatGPT lit plugin.json.
"""
import json
import pathlib
import subprocess
import sys
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
# FORMATEUR.md : notes du formateur, jamais distribuées (comme la copie publique).
EXCLUDE_TOP = {"tests", ".claude-plugin", ".codex-plugin", ".agents", ".gitignore", ".gitattributes", "FORMATEUR.md"}
FORBIDDEN = (".env", ".pem", ".key", ".p12")


def main() -> int:
    manifest = json.loads((ROOT / "plugin.json").read_text(encoding="utf-8"))
    name, version = manifest["name"], manifest["version"]
    files = subprocess.run(["git", "-C", str(ROOT), "ls-files", "-z"], capture_output=True, check=True).stdout
    paths = [p for p in files.decode("utf-8").split("\0") if p]
    keep = []
    for p in paths:
        if p.split("/")[0] in EXCLUDE_TOP:
            continue
        low = p.lower()
        if any(low.endswith(s) or f"/{s}" in low for s in FORBIDDEN) and not low.endswith(".env.example"):
            print(f"refusé (fichier sensible) : {p}", file=sys.stderr)
            return 2
        keep.append(p)
    for required in ("plugin.json", "skills/start/SKILL.md", "skills/start/agents/openai.yaml", "scripts/vps.sh", "kit/bin/ottho-hermes"):
        if required not in keep:
            print(f"fichier manquant : {required}", file=sys.stderr)
            return 2
    out = ROOT / "dist" / f"{name}-{version}-chatgpt.zip"
    out.parent.mkdir(exist_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for p in keep:
            info = zipfile.ZipInfo.from_file(ROOT / p, arcname=f"{name}/{p}")
            if p.endswith(".sh") or p.startswith("kit/bin/"):
                info.external_attr = 0o100755 << 16  # exécutable une fois décompressé
            with open(ROOT / p, "rb") as fh:
                z.writestr(info, fh.read(), compress_type=zipfile.ZIP_DEFLATED)
    print(f"{out}  ({len(keep)} fichiers, {out.stat().st_size // 1024} Ko)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
