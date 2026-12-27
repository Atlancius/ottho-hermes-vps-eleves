"""Outils communs des tests de scripts : bash du système (Git Bash sous Windows) et fausses commandes."""
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LINUX = sys.platform.startswith("linux")


def bash_path():
    """bash utilisable. Sous Windows, celui de Git : « bash » du PATH peut être celui de WSL. Sous macOS, celui du
    système (3.2), le plus ancien qu'une personne puisse avoir."""
    if os.name != "nt":
        return "/bin/bash" if sys.platform == "darwin" else shutil.which("bash")
    git = shutil.which("git")
    if git:
        core = subprocess.run([git, "--exec-path"], capture_output=True, text=True).stdout.strip()
        for up in range(1, 5):
            cand = os.path.join(os.path.abspath(os.path.join(core, *[".."] * up)), "bin", "bash.exe")
            if os.path.isfile(cand) and "mingw" not in cand.lower():
                return cand
    return None


BASH = bash_path()


def posix(path):
    """Chemin lisible par bash (C:\\x -> /c/x sous Windows)."""
    if os.name != "nt":
        return path
    drive, rest = os.path.splitdrive(os.path.abspath(path))
    return "/" + drive[0].lower() + rest.replace("\\", "/")


class Bac:
    """Dossier de travail jetable (espace et accent dans le nom) avec un dossier de fausses commandes."""

    def __init__(self):
        self.dir = tempfile.mkdtemp(prefix="ottho essai é ")
        self.bin = os.path.join(self.dir, "bin")
        os.makedirs(self.bin)

    def close(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def path(self, *parts):
        return os.path.join(self.dir, *parts)

    def write(self, rel, text):
        path = self.path(*rel.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="") as fh:
            fh.write(text)
        return path

    def read(self, rel):
        try:
            with open(self.path(*rel.split("/")), encoding="utf-8") as fh:
                return fh.read()
        except FileNotFoundError:
            return ""

    def command(self, name, body):
        """Fausse commande bash ; ses appels sont notés dans appels.log."""
        path = self.write(f"bin/{name}", f'#!/bin/bash\nprintf "%s\\n" "{name} $*" >>"{posix(self.path("appels.log"))}"\n{body}\n')
        os.chmod(path, 0o755)

    def calls(self, prefix=""):
        return [line for line in self.read("appels.log").splitlines() if line.startswith(prefix)]

    def bash(self, script, *args, env=None, stdin=subprocess.DEVNULL):
        """Lance un script bash depuis le dossier de travail, les fausses commandes en tête du PATH."""
        full = dict(os.environ, PYTHONDONTWRITEBYTECODE="1", **(env or {}))
        if os.name == "nt":  # Git Bash convertit PATH lui-même : le dossier des fausses commandes est ajouté dedans
            cmd = [BASH, "-c", f'export PATH="{posix(self.bin)}:$PATH"; exec bash "$@"', "_", posix(script), *args]
        else:
            full["PATH"] = f"{self.bin}:{full['PATH']}"
            cmd = [BASH, script, *args]
        # Nouvelle session : aucun terminal de contrôle, une saisie masquée inattendue échoue au lieu d'attendre.
        return subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8", errors="replace",
                              env=full, cwd=self.dir, stdin=stdin, timeout=110, start_new_session=os.name != "nt")
