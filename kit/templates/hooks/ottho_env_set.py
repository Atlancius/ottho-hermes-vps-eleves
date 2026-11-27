#!/usr/bin/env python3
"""Écrit VAR=valeur dans un .env d'une cellule, exécuté DANS le conteneur sous l'utilisateur hermes.

  docker exec -i -u hermes hermes-<cellule> /opt/hermes/.venv/bin/python -I /opt/ottho-hooks/ottho_env_set.py <chemin> <VAR>
  (valeur lue sur l'entrée standard, une seule ligne ; jamais en argument)
  ... ottho_env_set.py --has <chemin> <VAR>     -> code 0 si VAR est présente et non vide
  ... ottho_env_set.py --get <chemin> <VAR>     -> écrit la valeur sur la sortie (usage interne du kit, jamais affiché)

Écrire depuis le conteneur, et non en root sur l'hôte, évite qu'un lien symbolique posé par un agent
dans son dossier de données fasse modifier un fichier de l'hôte. Les liens symboliques sont refusés.
"""
import os
import re
import stat
import sys
import tempfile

ROOT = "/opt/data"


def check_path(path):
    real_dir = os.path.realpath(os.path.dirname(path))
    if not (real_dir == ROOT or real_dir.startswith(ROOT + "/")) or os.path.basename(path) != ".env":
        sys.exit("chemin refusé")
    if os.path.lexists(path) and stat.S_ISLNK(os.lstat(path).st_mode):
        sys.exit("lien symbolique refusé")
    if not os.path.isdir(os.path.dirname(path)):
        sys.exit("dossier absent")


def read_lines(path):
    if not os.path.exists(path):
        return []
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, encoding="utf-8") as fh:
        return fh.read().splitlines()


def main(argv):
    mode = "set"
    if argv and argv[0] in ("--has", "--get"):
        mode = argv.pop(0)[2:]
    if len(argv) != 2 or not re.match(r"^[A-Z][A-Z0-9_]{1,63}$", argv[1]):
        sys.exit("usage : ottho_env_set.py [--has|--get] <chemin/.env> <VAR>")
    path, var = argv
    check_path(path)
    lines = read_lines(path)
    current = next((l.split("=", 1)[1] for l in lines if l.startswith(var + "=")), "")
    if mode == "has":
        return 0 if current.strip() else 1
    if mode == "get":
        if not current:
            return 1
        sys.stdout.write(current)
        return 0
    value = sys.stdin.readline().rstrip("\n")
    if not value or "\r" in value or "\n" in value:
        sys.exit("valeur vide ou sur plusieurs lignes")
    kept = [l for l in lines if not l.startswith(var + "=")]
    kept.append(f"{var}={value}")
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".env.ottho.")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write("\n".join(kept) + "\n")
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
