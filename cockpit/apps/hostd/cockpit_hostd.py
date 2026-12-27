#!/usr/bin/env python3
"""cockpit-hostd : démon hôte (root) du cockpit Hermes, édition apprenant.

Catalogue fermé d'opérations exposé sur un socket unix local, une requête JSON par connexion.
Python 3.12+, bibliothèque standard uniquement. Voir README.md pour le catalogue et la sécurité.

Règles appliquées partout :
- aucune commande par shell, toujours `subprocess.run([...], timeout=...)` ;
- aucun argument utilisateur non validé (listes blanches, expressions régulières, `re.fullmatch`) ;
- aucun secret dans le journal ni dans les réponses (masquage systématique des sorties) ;
- écritures atomiques (fichier temporaire dans le même dossier puis `os.replace`) ;
- aucune suppression : ce qui doit disparaître part à la corbeille (`trash`).
"""

from __future__ import annotations

import argparse
import base64
import binascii
import copy
import errno
import fnmatch
import hashlib
import hmac
import json
import mimetypes
import os
import re
import shutil
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timezone

VERSION = "5.0.0-apprenant"
EDITION = "apprenant"
DEFAULT_CONFIG_PATH = "/etc/cockpit-hostd/config.json"

# --------------------------------------------------------------------------------------------
# Configuration
# --------------------------------------------------------------------------------------------

ACTIONS = ("start", "stop", "restart")

# Fonctions activables par `features` ; un autre nom est refusé au démarrage.
FEATURES = ("files", "storage", "notify")
DEFAULT_FEATURES = FEATURES

# Opération → fonction requise. Les opérations absentes de cette table forment le cœur (toujours actif).
OP_FEATURE = {
    **{op: "files" for op in ("fs_zones", "fs_list", "fs_read", "fs_write_text", "fs_mkdir", "fs_rename",
                              "fs_move", "fs_upload", "fs_download", "fs_trash", "trash_list", "trash_restore",
                              "trash_empty")},
    "storage": "storage", "cleanup_preview": "storage", "cleanup_run": "storage",
    "notify": "notify",
}

# Cellules Hermes : identifiant court en minuscules, 8 au plus.
CELL_NAME_RE = re.compile(r"^[a-z][a-z0-9-]{0,30}$")
MAX_CELLS = 8

# Valeurs par défaut « fermées » : sans fichier de configuration, aucune action ni lecture
# en liste blanche n'est permise. Exemples complets : config.example.json, config.learner.example.json.
DEFAULT_CONFIG: dict = {
    "socket_path": "/run/cockpit-hostd/hostd.sock",
    "socket_gid": 10050,
    "log_path": "/var/log/cockpit-hostd.log",
    "max_concurrent": 8,
    "request_timeout_s": 30,
    "max_request_bytes": 65536,
    "features": list(DEFAULT_FEATURES),
    "containers": {
        "actionable": {},
        "protected": ["traefik"],
    },
    "services": {"readable": []},
    "logs": {"units": [], "max_lines": 300},
    "paths": {
        "proc": "/proc",
        "disk": "/",
        "org_file": "/docker/cells/_shared/org/organisation.yaml",
        "cells_dir": "/docker/cells",
        "state_dir": "/var/lib/cockpit-hostd",
        "trash_bin": "trash",
        "trash_put_bin": "trash-put",
        "trash_empty_bin": "trash-empty",
        "trash_home": "/root/.local/share/Trash",
        "var_log": "/var/log",
        "telegram_env": "/etc/cockpit-hostd/telegram.env",
        "backups_dir": "/var/backups/cockpit",
    },
    # Cellules Hermes : {"<id>": {"uid", "gid", "container", "data_dir"?}} ; aucune par défaut.
    "cells": {},
    # Zones de l'explorateur : {"<id>": {"label", "path", "write", "uid", "gid"}} ; aucune par défaut.
    "zones": {},
    "fs": {
        "max_read_bytes": 5 * 1024 * 1024,
        "max_write_bytes": 5 * 1024 * 1024,
        "max_upload_chunk": 8 * 1024 * 1024,
        "max_upload_bytes": 2 * 1024 ** 3,
        "min_free_bytes": 1024 ** 3,
        "list_limit": 5000,
        "max_concurrent_uploads": 2,
        "secret_prefixes": ["/root", "/etc/shadow", "/etc/shadow-", "/etc/gshadow", "/etc/gshadow-",
                            "/docker/cockpit/secrets", "/proc", "/sys", "/dev", "/run", "/var/lib/docker",
                            "/etc/ssh", "/etc/cockpit-hostd", "/var/lib/cockpit-hostd"],
    },
    "max_upload_line_bytes": 12 * 1024 * 1024,
    "org": {"keep_prev": 10},
    "notify": {"max_per_hour": 20, "api_base": "https://api.telegram.org", "timeout_s": 10},
    "cache_ttl_s": {"health": 5, "disk": 600, "containers": 10, "services": 10,
                    "storage": 600, "docker_df": 60, "activity": 2},
}

# Entrées de `paths` qui sont des noms d'exécutables (cherchés dans le PATH du démon) ; les autres
# sont des chemins absolus.
_PATH_COMMANDS = ("trash_bin", "trash_put_bin", "trash_empty_bin")

CONTAINER_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}")
UNIT_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9@._:-]{0,127}")
ACTOR_RE = re.compile(r"[A-Za-z0-9_.@-]{1,64}")
REQUEST_ID_RE = re.compile(r"[A-Za-z0-9_-]{1,64}")
OP_RE = re.compile(r"[a-z_]{1,40}")
SHA256_RE = re.compile(r"[0-9a-f]{64}")
ZONE_ID_RE = re.compile(r"[a-z0-9][a-z0-9-]{0,31}")


class ConfigError(ValueError):
    pass


def _abs(path: str) -> bool:
    """Chemin absolu (forme POSIX, ou forme native pour les tests sous Windows)."""
    return path.startswith("/") or os.path.isabs(path)


def _deep_merge(base: dict, over: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in over.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = copy.deepcopy(v)
    return out


def cell_data_dir(cfg: dict, cell: str) -> str:
    """Dossier de données d'une cellule configurée : data_dir, sinon <paths.cells_dir>/<cellule>/data."""
    return cfg["cells"][cell].get("data_dir") or os.path.join(cfg["paths"]["cells_dir"], cell, "data")


def validate_config(cfg: dict) -> dict:
    """Contrôle strict de la configuration ; lève ConfigError au moindre doute (fail closed)."""
    def need(cond, msg):
        if not cond:
            raise ConfigError(msg)

    unknown = set(cfg) - set(DEFAULT_CONFIG)
    need(not unknown, f"clé(s) de configuration inconnue(s) : {', '.join(sorted(map(str, unknown)))}")
    need(isinstance(cfg.get("socket_path"), str) and cfg["socket_path"].startswith("/"),
         "socket_path doit être un chemin absolu")
    need(type(cfg.get("socket_gid")) is int and 0 <= cfg["socket_gid"] < 2**31, "socket_gid invalide")
    need(isinstance(cfg.get("log_path"), str), "log_path invalide")
    for k in ("max_concurrent", "request_timeout_s", "max_request_bytes"):
        need(type(cfg.get(k)) is int and cfg[k] > 0, f"{k} invalide")
    feats = cfg.get("features")
    need(isinstance(feats, list) and all(isinstance(f, str) for f in feats),
         "features doit être une liste de noms")
    bad = [f for f in feats if f not in FEATURES]
    need(not bad, f"fonction(s) inconnue(s) dans features : {', '.join(map(repr, bad))} "
                  f"(permises : {', '.join(FEATURES)})")
    need(len(set(feats)) == len(feats), "features contient un doublon")
    act = cfg["containers"].get("actionable")
    need(isinstance(act, dict), "containers.actionable doit être un objet {nom: [actions]}")
    for name, acts in act.items():
        need(bool(CONTAINER_RE.fullmatch(name)), f"nom de conteneur invalide : {name!r}")
        need(isinstance(acts, list) and all(a in ACTIONS for a in acts),
             f"actions invalides pour {name!r} (permises : {', '.join(ACTIONS)})")
    prot = cfg["containers"].get("protected")
    need(isinstance(prot, list) and all(isinstance(p, str) and p for p in prot),
         "containers.protected invalide")
    for key in (("services", "readable"), ("logs", "units")):
        lst = cfg[key[0]].get(key[1])
        need(isinstance(lst, list) and all(isinstance(u, str) and UNIT_RE.fullmatch(u) for u in lst),
             f"{key[0]}.{key[1]} invalide")
    need(type(cfg["logs"].get("max_lines")) is int and 1 <= cfg["logs"]["max_lines"] <= 300,
         "logs.max_lines doit être entre 1 et 300")
    paths = cfg["paths"]
    unknown = set(paths) - set(DEFAULT_CONFIG["paths"])
    need(not unknown, f"chemin(s) inconnu(s) dans paths : {', '.join(sorted(map(str, unknown)))}")
    for k, v in paths.items():
        if k in _PATH_COMMANDS:
            need(isinstance(v, str) and v and "\x00" not in v, f"paths.{k} invalide")
        else:
            need(isinstance(v, str) and _abs(v) and "\x00" not in v, f"paths.{k} doit être un chemin absolu")
    need(type(cfg["org"].get("keep_prev")) is int and cfg["org"]["keep_prev"] >= 1, "org.keep_prev invalide")
    need(type(cfg["notify"].get("max_per_hour")) is int and cfg["notify"]["max_per_hour"] >= 0,
         "notify.max_per_hour invalide")
    need(isinstance(cfg["notify"].get("api_base"), str) and cfg["notify"]["api_base"].startswith("https://"),
         "notify.api_base doit être en https")
    need(type(cfg["notify"].get("timeout_s")) in (int, float) and cfg["notify"]["timeout_s"] > 0,
         "notify.timeout_s invalide")
    for k, v in cfg["cache_ttl_s"].items():
        need(isinstance(v, (int, float)) and v >= 0, f"cache_ttl_s.{k} invalide")
    need(type(cfg.get("max_upload_line_bytes")) is int and cfg["max_upload_line_bytes"] >= cfg["max_request_bytes"],
         "max_upload_line_bytes invalide")
    cells = cfg.get("cells")
    need(isinstance(cells, dict), "cells doit être un objet")
    need(len(cells) <= MAX_CELLS, f"cells : {MAX_CELLS} cellules au plus")
    for cid, c in cells.items():
        need(bool(CELL_NAME_RE.fullmatch(cid)),
             f"identifiant de cellule invalide : {cid!r} (une minuscule, puis minuscules, chiffres ou « - », "
             f"31 caractères au plus)")
        need(isinstance(c, dict) and {"uid", "gid", "container"} <= set(c) <= {"uid", "gid", "container", "data_dir"},
             f"cellule {cid} : clés uid, gid, container (et data_dir facultative)")
        need(type(c["uid"]) is int and type(c["gid"]) is int and c["uid"] > 0 and c["gid"] > 0,
             f"cellule {cid} : uid/gid invalides")
        need(isinstance(c["container"], str) and bool(CONTAINER_RE.fullmatch(c["container"])),
             f"cellule {cid} : conteneur invalide")
        if "data_dir" in c:
            need(isinstance(c["data_dir"], str) and _abs(c["data_dir"]) and "\x00" not in c["data_dir"],
                 f"cellule {cid} : data_dir doit être un chemin absolu")
    zones = cfg.get("zones")
    need(isinstance(zones, dict), "zones doit être un objet")
    for zid, z in zones.items():
        need(bool(ZONE_ID_RE.fullmatch(zid)), f"identifiant de zone invalide : {zid!r}")
        need(isinstance(z, dict) and set(z) <= {"label", "path", "write", "uid", "gid"}, f"zone {zid} : clés invalides")
        need(isinstance(z.get("label"), str) and z["label"], f"zone {zid} : label manquant")
        need(isinstance(z.get("path"), str) and _abs(z["path"]), f"zone {zid} : path doit être absolu")
        need(type(z.get("write")) is bool, f"zone {zid} : write doit être true ou false")
        need(type(z.get("uid")) is int and type(z.get("gid")) is int and z["uid"] >= 0 and z["gid"] >= 0,
             f"zone {zid} : uid/gid invalides")
        need(not (z["write"] and z["uid"] == 0), f"zone {zid} : écriture en root interdite")
    fs = cfg["fs"]
    for k in ("max_read_bytes", "max_write_bytes", "max_upload_chunk", "max_upload_bytes", "min_free_bytes",
              "list_limit", "max_concurrent_uploads"):
        need(type(fs.get(k)) is int and fs[k] > 0, f"fs.{k} invalide")
    need(isinstance(fs.get("secret_prefixes"), list) and all(isinstance(x, str) and _abs(x)
                                                              for x in fs["secret_prefixes"]),
         "fs.secret_prefixes invalide")
    return cfg


def load_config(path: str | None = None) -> dict:
    path = path or os.environ.get("COCKPIT_HOSTD_CONFIG") or DEFAULT_CONFIG_PATH
    over: dict = {}
    if os.path.exists(path):
        try:
            with open(path, encoding="utf-8") as fh:
                over = json.load(fh)
        except (OSError, ValueError) as exc:
            raise ConfigError(f"configuration illisible ({path}) : {type(exc).__name__}") from None
        if not isinstance(over, dict):
            raise ConfigError("la configuration doit être un objet JSON")
        over.pop("_commentaire", None)
    return validate_config(_deep_merge(DEFAULT_CONFIG, over))


# --------------------------------------------------------------------------------------------
# Outils communs
# --------------------------------------------------------------------------------------------

class HostdError(Exception):
    def __init__(self, code: str, message: str, **extra):
        super().__init__(message)
        self.code = code
        self.message = message
        self.extra = extra


# (textes dont l'un est forcément présent, expression, remplacement). Le premier filtre, instantané, évite les
# expressions sur les gros fichiers ordinaires ; vide = expression toujours essayée. Aucune expression ne revient
# en arrière sur toute la ligne : un agent ne doit pas pouvoir bloquer le démon avec un fichier piégé.
_SECRET_WORDS = r"KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|PWD|CREDENTIALS?|AUTH|COOKIE"
_SECRET_PATTERNS = [
    # Jetons Telegram : bot123456:AAAA…
    (("bot",), re.compile(r"bot\d+:[A-Za-z0-9_-]+"), "bot***"),
    ((), re.compile(r"\b\d{6,12}:[A-Za-z0-9_-]{30,}\b"), "***"),
    # Identifiants dans une URL
    (("://",), re.compile(r"(?i)\b([a-z][a-z0-9+.-]{0,30}://)[^/\s:@]+:[^/\s@]+@"), r"\1***:***@"),
    # En-têtes d'authentification
    (("authorization", "api-key", "cookie"),
     re.compile(r"(?i)\b(authorization|proxy-authorization|x-api-key|api-key|cookie|set-cookie)(\s*:\s*)\S.*"),
     r"\1\2***"),
    (("bearer",), re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]+"), "Bearer ***"),
    # Préfixes de clés connus
    (("sk-", "ghp_", "gho_", "github_pat_", "xox", "akia", "glpat-"),
     re.compile(r"\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}"
                r"|github_pat_\w{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|glpat-[\w-]{20,})"), "***"),
    # JSON : "api_key": "valeur"
    (("key", "token", "secret", "passw", "credential"),
     re.compile(r'(?i)("(?=[^"\n]*(?:key|token|secret|passw(?:or)?d|credential))[^"\n]*"\s*:\s*)"[^"\n]*"'),
     r'\1"***"'),
    # Affectations NOM_KEY=valeur, TOKEN=…, PASSWORD=…
    (("=",), re.compile(r"(?i)\b(?=[A-Z0-9_]+\s*=)(?=[A-Z0-9_]*(?:" + _SECRET_WORDS + r"))([A-Z0-9_]+)"
                        r"(\s*=\s*)(\"[^\"]*\"|'[^']*'|\S+)"), r"\1\2***"),
    # Options en ligne de commande : --token xxx, --password=xxx
    (("-api", "-token", "-secret", "-pass"),
     re.compile(r"(?i)(--?(?:api-?key|token|secret|password|passwd|pass)(?:=|\s+))(\S+)"), r"\1***"),
]


def mask_secrets(text: str) -> str:
    """Masque tout ce qui ressemble à un secret. Préférer masquer trop que pas assez."""
    if not text:
        return text
    low = text.lower()
    for needles, rx, repl in _SECRET_PATTERNS:
        if not needles or any(n in low for n in needles):
            text = rx.sub(repl, text)
    return text


_CTRL_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


def clean_line(text: str, maxlen: int = 2000) -> str:
    text = _CTRL_RE.sub("", mask_secrets(text.rstrip("\r\n")))
    return text if len(text) <= maxlen else text[:maxlen] + "…"


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def ms(dt: datetime) -> int:
    return int(dt.timestamp() * 1000)


def is_root() -> bool:
    return hasattr(os, "geteuid") and os.geteuid() == 0


def apply_owner(uid: int, gid: int, *, fd: int | None = None, path: str | None = None,
                dir_fd: int | None = None) -> None:
    """Donne la cible à uid:gid (seulement quand le démon tourne en root). Ne suit jamais un lien."""
    if not is_root():
        return
    if fd is not None:
        os.fchown(fd, uid, gid)
    elif path is not None:
        os.chown(path, uid, gid, dir_fd=dir_fd, follow_symlinks=False)


def read_small_file(path: str, max_bytes: int = 262144) -> bytes:
    st = os.lstat(path)
    if stat.S_ISLNK(st.st_mode):
        raise HostdError("not_allowed", f"lien symbolique refusé : {path}")
    if not stat.S_ISREG(st.st_mode):
        raise HostdError("io_error", f"fichier non régulier : {path}")
    if st.st_size > max_bytes:
        raise HostdError("io_error", f"fichier trop gros : {path}")
    with open(path, "rb") as fh:
        return fh.read(max_bytes + 1)


def atomic_write(path: str, data: bytes, mode: int, uid: int | None, gid: int | None) -> None:
    """Écrit `data` atomiquement : temporaire dans le même dossier, fsync, os.replace, fsync du dossier."""
    directory = os.path.dirname(path) or "."
    if os.path.islink(path):
        raise HostdError("not_allowed", f"lien symbolique refusé : {path}")
    fd, tmp = tempfile.mkstemp(prefix="." + os.path.basename(path) + ".", suffix=".tmp", dir=directory)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
            if hasattr(os, "fchmod"):
                os.fchmod(fh.fileno(), mode)
            if uid is not None and gid is not None:
                apply_owner(uid, gid, fd=fh.fileno())
        if not hasattr(os, "fchmod"):
            os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        # Nettoyage de notre propre fichier temporaire, jamais d'un fichier existant.
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
    if hasattr(os, "O_DIRECTORY"):
        try:
            dfd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(dfd)
            finally:
                os.close(dfd)
        except OSError:
            pass


# --------------------------------------------------------------------------------------------
# Mini-parseur YAML (sous-ensemble d'organisation.yaml), utilisé si PyYAML est absent
# --------------------------------------------------------------------------------------------

class MiniYamlError(ValueError):
    pass


class _FlowEOF(MiniYamlError):
    pass


_BOOL_TRUE = {"true", "True", "TRUE", "yes", "Yes", "YES", "on", "On", "ON"}
_BOOL_FALSE = {"false", "False", "FALSE", "no", "No", "NO", "off", "Off", "OFF"}
_INT_RE = re.compile(r"[-+]?(?:0|[1-9][0-9_]*)")
_FLOAT_RE = re.compile(r"[-+]?[0-9][0-9_]*\.[0-9_]*|\.[0-9_]+")
# Formes que PyYAML interprète autrement qu'une chaîne et que le mini-parseur refuse :
# il ne doit jamais accepter un document que PyYAML lirait différemment.
_AMBIGUOUS_RES = [
    re.compile(r"[-+]?0[0-9_]+"),                       # octal YAML 1.1
    re.compile(r"[-+]?0[xXbBoO][0-9a-fA-F_]+"),          # hexadécimal, binaire
    re.compile(r"[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+(?:\.[0-9_]*)?"),  # sexagésimal
    re.compile(r"[-+]?(?:[0-9][0-9_]*)?\.?[0-9_]*[eE][-+]?[0-9]+"),   # exposant
    re.compile(r"[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN)"),
    re.compile(r"=|<<"),
]


def _resolve_plain(s: str, ln: int):
    if s in ("", "~", "null", "Null", "NULL"):
        return None
    if s in _BOOL_TRUE:
        return True
    if s in _BOOL_FALSE:
        return False
    if _INT_RE.fullmatch(s):
        return int(s.replace("_", ""))
    for rx in _AMBIGUOUS_RES:
        if rx.fullmatch(s):
            raise MiniYamlError(f"ligne {ln} : valeur ambiguë {s!r}, mettez-la entre guillemets")
    if _FLOAT_RE.fullmatch(s):
        return float(s.replace("_", ""))
    return s


_DQ_ESCAPES = {"0": "\0", "a": "\a", "b": "\b", "t": "\t", "\t": "\t", "n": "\n", "v": "\v", "f": "\f",
               "r": "\r", "e": "\x1b", " ": " ", '"': '"', "/": "/", "\\": "\\", "N": "\x85",
               "_": "\xa0", "L": " ", "P": " "}


def _parse_quoted(s: str, p: int, ln: int) -> tuple[str, int]:
    """Lit une chaîne entre guillemets à la position p ; renvoie (valeur, position après)."""
    q = s[p]
    p += 1
    out = []
    while True:
        if p >= len(s):
            raise MiniYamlError(f"ligne {ln} : guillemet non fermé")
        c = s[p]
        if q == "'":
            if c == "'":
                if p + 1 < len(s) and s[p + 1] == "'":
                    out.append("'")
                    p += 2
                    continue
                return "".join(out), p + 1
            out.append(c)
            p += 1
            continue
        if c == '"':
            return "".join(out), p + 1
        if c == "\\":
            if p + 1 >= len(s):
                raise MiniYamlError(f"ligne {ln} : échappement incomplet")
            e = s[p + 1]
            if e in _DQ_ESCAPES:
                out.append(_DQ_ESCAPES[e])
                p += 2
                continue
            n = {"x": 2, "u": 4, "U": 8}.get(e)
            if n:
                hexa = s[p + 2:p + 2 + n]
                if len(hexa) != n or not re.fullmatch(r"[0-9a-fA-F]+", hexa):
                    raise MiniYamlError(f"ligne {ln} : échappement invalide")
                out.append(chr(int(hexa, 16)))
                p += 2 + n
                continue
            raise MiniYamlError(f"ligne {ln} : échappement inconnu \\{e}")
        out.append(c)
        p += 1


class _Flow:
    """Collections en ligne : {a: b, c: [d, e]}."""

    def __init__(self, s: str, ln: int):
        self.s, self.p, self.ln = s, 0, ln

    def err(self, msg):
        raise MiniYamlError(f"ligne {self.ln} : {msg}")

    def ws(self):
        while self.p < len(self.s) and self.s[self.p] in " \t":
            self.p += 1

    def eof(self) -> bool:
        return self.p >= len(self.s)

    def value(self):
        self.ws()
        if self.eof():
            raise _FlowEOF(f"ligne {self.ln} : collection non fermée")
        c = self.s[self.p]
        if c == "{":
            return self.mapping()
        if c == "[":
            return self.seq()
        if c in "\"'":
            v, self.p = _parse_quoted(self.s, self.p, self.ln)
            return v
        if c in "&*!|>%@`?-" and (c != "-" or self.s[self.p + 1:self.p + 2] in ("", " ")):
            self.err(f"construction YAML non prise en charge ({c!r})")
        return self.plain(key=False)

    def plain(self, key: bool):
        start = self.p
        while not self.eof():
            c = self.s[self.p]
            if c in ",[]{}":
                break
            if c == ":" and (self.p + 1 >= len(self.s) or self.s[self.p + 1] in " ,]}"):
                if key:
                    break
                self.err("« : » interdit dans une valeur en ligne, mettez-la entre guillemets")
            self.p += 1
        if not self.eof() and self.s[self.p] in "[{":
            self.err("« [ » ou « { » inattendu")
        raw = self.s[start:self.p].strip()
        if not raw:
            self.err("valeur vide")
        return _resolve_plain(raw, self.ln)

    def _sep(self, closing: str) -> bool:
        """Après un élément : True si la collection se ferme."""
        self.ws()
        if self.eof():
            raise _FlowEOF(f"ligne {self.ln} : collection non fermée")
        c = self.s[self.p]
        if c == ",":
            self.p += 1
            self.ws()
            if not self.eof() and self.s[self.p] == closing:
                self.p += 1
                return True
            return False
        if c == closing:
            self.p += 1
            return True
        self.err(f"« , » ou « {closing} » attendu")

    def mapping(self):
        self.p += 1
        out: dict = {}
        self.ws()
        if not self.eof() and self.s[self.p] == "}":
            self.p += 1
            return out
        while True:
            self.ws()
            if self.eof():
                raise _FlowEOF(f"ligne {self.ln} : collection non fermée")
            c = self.s[self.p]
            if c in "\"'":
                key, self.p = _parse_quoted(self.s, self.p, self.ln)
            elif c in "[{":
                self.err("clé complexe non prise en charge")
            else:
                key = self.plain(key=True)
            self.ws()
            val = None
            if not self.eof() and self.s[self.p] == ":":
                self.p += 1
                self.ws()
                if self.eof():
                    raise _FlowEOF(f"ligne {self.ln} : collection non fermée")
                if self.s[self.p] not in ",}":
                    val = self.value()
            if key in out:
                self.err(f"clé en double {key!r}")
            out[key] = val
            if self._sep("}"):
                return out

    def seq(self):
        self.p += 1
        out: list = []
        self.ws()
        if not self.eof() and self.s[self.p] == "]":
            self.p += 1
            return out
        while True:
            out.append(self.value())
            if self._sep("]"):
                return out


def _strip_comment(line: str, ln: int) -> str:
    """Retire un commentaire « # » (hors guillemets ; # précédé d'un blanc ou en début)."""
    i, quote = 0, None
    while i < len(line):
        c = line[i]
        if quote == '"':
            if c == "\\":
                i += 2
                continue
            if c == '"':
                quote = None
        elif quote == "'":
            if c == "'":
                if line[i + 1:i + 2] == "'":
                    i += 2
                    continue
                quote = None
        else:
            if c in "\"'":
                before = line[:i]
                prev = before.rstrip()
                # un guillemet n'ouvre une chaîne qu'en début de scalaire
                if (not prev or before[-1:] in " [{,") and (not prev or prev[-1] in ":,[{-?"):
                    quote = c
            elif c == "#" and (i == 0 or line[i - 1] in " \t"):
                return line[:i].rstrip()
        i += 1
    if quote:
        raise MiniYamlError(f"ligne {ln} : guillemet non fermé")
    return line.rstrip()


def _find_key_colon(content: str, ln: int) -> int:
    """Indice du « : » séparant clé et valeur d'une entrée de mapping en bloc, -1 sinon."""
    p = 0
    if content[:1] in "\"'":
        _, p = _parse_quoted(content, 0, ln)
        rest = content[p:].lstrip(" ")
        if rest.startswith(":") and (len(rest) == 1 or rest[1] == " "):
            return len(content) - len(rest)
        return -1
    if content[:1] in "[{":
        return -1
    while p < len(content):
        if content[p] == ":" and (p + 1 == len(content) or content[p + 1] == " "):
            return p
        p += 1
    return -1


def _is_dash(content: str) -> bool:
    return content == "-" or content.startswith("- ")


class _MiniYaml:
    def __init__(self, text: str):
        self.lines: list[list] = []
        first = True
        for ln, raw in enumerate(text.splitlines(), 1):
            if "\t" in raw[:len(raw) - len(raw.lstrip(" \t"))]:
                raise MiniYamlError(f"ligne {ln} : tabulation dans l'indentation")
            line = _strip_comment(raw, ln)
            if not line.strip():
                continue
            content = line.lstrip(" ")
            if first and content == "---":
                first = False
                continue
            first = False
            if content.startswith(("%", "---", "...")):
                raise MiniYamlError(f"ligne {ln} : directive ou marqueur de document non pris en charge")
            self.lines.append([len(line) - len(content), content, ln])
        self.i = 0

    def err(self, ln, msg):
        raise MiniYamlError(f"ligne {ln} : {msg}")

    def parse(self):
        if not self.lines:
            return None
        v = self.block(self.lines[0][0])
        if self.i < len(self.lines):
            self.err(self.lines[self.i][2], "indentation inattendue")
        return v

    def block(self, indent):
        content = self.lines[self.i][1]
        return self.seq(indent) if _is_dash(content) else self.mapping(indent)

    def seq(self, indent):
        out = []
        while self.i < len(self.lines):
            ind, content, ln = self.lines[self.i]
            if ind < indent:
                break
            if ind > indent:
                self.err(ln, "indentation inattendue")
            if not _is_dash(content):
                break
            rest = content[1:].lstrip(" ")
            if not rest:
                self.i += 1
                if self.i < len(self.lines) and self.lines[self.i][0] > indent:
                    out.append(self.block(self.lines[self.i][0]))
                else:
                    out.append(None)
            elif _is_dash(rest) or (rest[:1] not in "[{" and _find_key_colon(rest, ln) >= 0):
                new_ind = indent + len(content) - len(rest)
                self.lines[self.i] = [new_ind, rest, ln]
                out.append(self.block(new_ind))
            else:
                self.i += 1
                out.append(self.inline(rest, ln, indent))
        return out

    def mapping(self, indent):
        out: dict = {}
        while self.i < len(self.lines):
            ind, content, ln = self.lines[self.i]
            if ind < indent:
                break
            if ind > indent:
                self.err(ln, "indentation inattendue")
            if _is_dash(content):
                self.err(ln, "élément de liste inattendu")
            if content.startswith("? "):
                self.err(ln, "clé complexe non prise en charge")
            col = _find_key_colon(content, ln)
            if col < 0:
                self.err(ln, "« clé: valeur » attendu")
            kraw = content[:col].rstrip()
            if kraw[:1] in "\"'":
                key, _ = _parse_quoted(kraw, 0, ln)
            else:
                if not kraw or kraw[0] in "&*!|>%@`[]{},":
                    self.err(ln, "clé invalide")
                key = _resolve_plain(kraw, ln)
            if key in out:
                self.err(ln, f"clé en double {key!r}")
            rest = content[col + 1:].strip()
            self.i += 1
            if not rest:
                if self.i < len(self.lines):
                    nind, ncontent, _ = self.lines[self.i]
                    if nind > indent:
                        out[key] = self.block(nind)
                    elif nind == indent and _is_dash(ncontent):
                        out[key] = self.seq(indent)
                    else:
                        out[key] = None
                else:
                    out[key] = None
            else:
                out[key] = self.inline(rest, ln, indent)
        return out

    def inline(self, rest: str, ln: int, indent: int):
        c = rest[0]
        if c in "[{":
            text = rest
            while True:
                fl = _Flow(text, ln)
                try:
                    v = fl.value()
                    fl.ws()
                    if not fl.eof():
                        self.err(ln, "texte inattendu après la collection")
                    return v
                except _FlowEOF:
                    # collection sur plusieurs lignes : on agrège les lignes plus indentées
                    if self.i < len(self.lines) and self.lines[self.i][0] > indent:
                        text += " " + self.lines[self.i][1]
                        self.i += 1
                        continue
                    raise
        if c in "\"'":
            v, p = _parse_quoted(rest, 0, ln)
            if rest[p:].strip():
                self.err(ln, "texte inattendu après la chaîne")
            return v
        if c in "|>&*!%@`" or rest.startswith("? ") or _is_dash(rest):
            self.err(ln, f"construction YAML non prise en charge ({c!r})")
        if _find_key_colon(rest, ln) >= 0 or rest.endswith(":"):
            self.err(ln, "« : » interdit dans une valeur, mettez-la entre guillemets")
        return _resolve_plain(rest, ln)


def mini_yaml_load(text: str):
    return _MiniYaml(text).parse()


def _pyyaml_loader(yaml):
    """SafeLoader sans type date : `updated: 2026-12-27` écrit à la main reste une chaîne. Un objet `date` n'a
    pas de forme JSON et rendait toute l'organisation illisible depuis le cockpit."""
    class Loader(yaml.SafeLoader):
        pass
    Loader.yaml_implicit_resolvers = {
        first: [(tag, rx) for tag, rx in resolvers if tag != "tag:yaml.org,2002:timestamp"]
        for first, resolvers in yaml.SafeLoader.yaml_implicit_resolvers.items()}
    return Loader


def yaml_load(text: str, force_mini: bool = False):
    """Charge du YAML avec PyYAML (chargeur sûr, dates laissées en texte) si présent, sinon avec le mini-parseur.
    Renvoie (document, nom_du_parseur)."""
    if not force_mini:
        try:
            import yaml  # type: ignore
        except ImportError:
            yaml = None
        if yaml is not None:
            try:
                return yaml.load(text, Loader=_pyyaml_loader(yaml)), "pyyaml"
            except yaml.YAMLError as exc:
                mark = getattr(exc, "problem_mark", None)
                where = f"ligne {mark.line + 1} : " if mark else ""
                raise MiniYamlError(f"{where}{getattr(exc, 'problem', None) or 'YAML invalide'}") from None
    return mini_yaml_load(text), "mini"


# --------------------------------------------------------------------------------------------
# Validation d'organisation.yaml (mêmes exigences que le hook team_perimeter.py du kit, et plus)
# --------------------------------------------------------------------------------------------

ORG_ROLES = {"maitre", "cadre", "equipe", "perso", "systeme"}
ORG_KINDS = {"hermes"}
ORG_STATUS = {"active", "sleeping"}
ORG_ID_RE = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")


NOT_JSON_MESSAGE = "valeur d'un type non pris en charge (date, binaire, ensemble…), mettez-la entre guillemets"


def json_safe(doc) -> bool:
    """Vrai si le document YAML a une forme JSON : c'est sous cette forme que le cockpit le lit."""
    try:
        json.dumps(doc, allow_nan=False)
    except (TypeError, ValueError):
        return False
    return True


def validate_org(doc) -> list[str]:
    errors: list[str] = []
    if not isinstance(doc, dict):
        return ["le document doit être un mapping"]
    if not json_safe(doc):
        return [NOT_JSON_MESSAGE]
    if type(doc.get("version")) is not int or doc.get("version") != 1:
        errors.append("version absente ou différente de 1")
    cells = doc.get("cells")
    cell_ids = None
    if cells is not None:
        if not isinstance(cells, dict):
            errors.append("cells doit être un mapping")
        else:
            cell_ids = set(cells)
    agents = doc.get("agents")
    if not isinstance(agents, list) or not agents:
        errors.append("liste agents absente ou vide")
        agents = []
    ids: set = set()
    hermes_ids: set = set()
    cell_profiles: set = set()
    for n, a in enumerate(agents, 1):
        if not isinstance(a, dict):
            errors.append(f"agent n°{n} : doit être un mapping")
            continue
        aid = a.get("id")
        label = f"agent {aid!r}" if isinstance(aid, str) else f"agent n°{n}"
        for f in ("id", "kind", "role", "name", "status"):
            if not isinstance(a.get(f), str) or not a[f].strip():
                errors.append(f"{label} : champ {f} manquant ou vide")
        if isinstance(aid, str):
            if not ORG_ID_RE.fullmatch(aid):
                errors.append(f"{label} : id invalide (minuscules, chiffres, - et _)")
            if aid in ids:
                errors.append(f"{label} : id en double")
            ids.add(aid)
        kind = a.get("kind")
        if isinstance(kind, str) and kind not in ORG_KINDS:
            errors.append(f"{label} : kind inconnu {kind!r}")
        if isinstance(a.get("role"), str) and a["role"] not in ORG_ROLES:
            errors.append(f"{label} : role inconnu {a['role']!r}")
        if isinstance(a.get("status"), str) and a["status"] not in ORG_STATUS:
            errors.append(f"{label} : status inconnu {a['status']!r}")
        for f in ("bot", "chat"):
            if f in a and type(a[f]) is not bool:
                errors.append(f"{label} : {f} doit être true ou false")
        if kind == "hermes":
            cell, profile = a.get("cell"), a.get("profile")
            if not isinstance(cell, str) or not cell:
                errors.append(f"{label} : kind hermes exige une cellule (cell)")
            elif cell_ids is not None and cell not in cell_ids:
                errors.append(f"{label} : cellule inconnue {cell!r}")
            if not isinstance(profile, str) or not PROFILE_RE.fullmatch(profile):
                errors.append(f"{label} : kind hermes exige un profil (profile) valide")
            elif isinstance(cell, str):
                if (cell, profile) in cell_profiles:
                    errors.append(f"{label} : profil {cell}/{profile} déjà attribué")
                cell_profiles.add((cell, profile))
            if isinstance(aid, str):
                hermes_ids.add(aid)
    for a in agents:
        if isinstance(a, dict):
            rt = a.get("reports_to")
            if rt is not None and rt not in ids:
                errors.append(f"agent {a.get('id')!r} : reports_to inconnu {rt!r}")
    teams = doc.get("teams")
    if teams is not None:
        if not isinstance(teams, list):
            errors.append("teams doit être une liste")
            teams = []
        team_ids: set = set()
        for n, t in enumerate(teams, 1):
            if not isinstance(t, dict):
                errors.append(f"équipe n°{n} : doit être un mapping")
                continue
            tid = t.get("id")
            label = f"équipe {tid!r}" if isinstance(tid, str) else f"équipe n°{n}"
            if not isinstance(tid, str) or not tid:
                errors.append(f"{label} : id manquant")
            elif tid in team_ids:
                errors.append(f"{label} : id en double")
            else:
                team_ids.add(tid)
            lead, members = t.get("lead"), t.get("members")
            if lead not in hermes_ids:
                errors.append(f"{label} : chef {lead!r} inconnu ou non hermes")
            if not isinstance(members, list):
                errors.append(f"{label} : members doit être une liste")
                continue
            seen: set = set()
            for m in members:
                if m not in hermes_ids:
                    errors.append(f"{label} : membre {m!r} inconnu ou non hermes")
                if m in seen:
                    errors.append(f"{label} : membre {m!r} en double")
                if m == lead:
                    errors.append(f"{label} : le chef ne peut pas être membre")
                if isinstance(m, str):
                    seen.add(m)
    return errors


# --------------------------------------------------------------------------------------------
# Cache, journal, limiteur
# --------------------------------------------------------------------------------------------

class TTLCache:
    def __init__(self, clock=time.monotonic):
        self._data: dict = {}
        self._locks: dict = {}
        self._glock = threading.Lock()
        self._clock = clock

    def get(self, key: str, ttl: float, fn):
        with self._glock:
            lock = self._locks.setdefault(key, threading.Lock())
        with lock:
            hit = self._data.get(key)
            if hit and self._clock() - hit[0] < ttl:
                return copy.deepcopy(hit[1])
            value = fn()
            self._data[key] = (self._clock(), value)
            return copy.deepcopy(value)

    def invalidate(self, key: str):
        with self._glock:
            self._data.pop(key, None)


class AuditLog:
    def __init__(self, path: str):
        self.path = path
        self._lock = threading.Lock()

    def write(self, entry: dict) -> None:
        line = json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n"
        with self._lock:
            try:
                fd = os.open(self.path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o640)
                try:
                    os.write(fd, line.encode("utf-8"))
                finally:
                    os.close(fd)
            except OSError as exc:
                print(f"cockpit-hostd: journal indisponible ({type(exc).__name__})", file=sys.stderr)


def sanitize_args(op: str | None, args) -> object:
    """Arguments journalisés : jamais de contenu volumineux ni de secret."""
    if not isinstance(args, dict):
        return {"_type": type(args).__name__}
    if op == "notify":
        t = args.get("text")
        return {"text_len": len(t) if isinstance(t, str) else None}
    if op == "profile_set_bot_token":
        return {"cell": args.get("cell") if isinstance(args.get("cell"), str) else None,
                "profile": args.get("profile") if isinstance(args.get("profile"), str) else None, "token": "***"}
    if op in ("fs_upload", "fs_write_text"):
        out = {k: (mask_secrets(v)[:200] if isinstance(v, str) else v) for k, v in args.items()
               if k in ("zone", "path", "offset", "final", "size", "expected_sha256", "create")}
        blob = args.get("data_b64") if op == "fs_upload" else args.get("content")
        out["data_len"] = len(blob) if isinstance(blob, str) else None
        return out
    if op == "org_write":
        c = args.get("content")
        e = args.get("expected_sha256")
        return {"content_len": len(c) if isinstance(c, str) else None,
                "expected_sha256": e if isinstance(e, str) and SHA256_RE.fullmatch(e) else "invalide"}

    def clean(v, depth=0):
        if depth > 3:
            return "…"
        if isinstance(v, str):
            v = mask_secrets(v)
            return v if len(v) <= 200 else v[:200] + "…"
        if isinstance(v, dict):
            return {str(k)[:40]: clean(x, depth + 1) for k, x in list(v.items())[:20]}
        if isinstance(v, list):
            return [clean(x, depth + 1) for x in v[:20]]
        return v if isinstance(v, (int, float, bool)) or v is None else str(type(v).__name__)

    return clean(args)


# --------------------------------------------------------------------------------------------
# Validation des arguments
# --------------------------------------------------------------------------------------------

def _keys(args, required=(), optional=()):
    if not isinstance(args, dict):
        raise HostdError("invalid_args", "args doit être un objet")
    extra = set(args) - set(required) - set(optional)
    if extra:
        raise HostdError("invalid_args", f"argument(s) inconnu(s) : {', '.join(sorted(map(str, extra)))}")
    missing = [k for k in required if k not in args]
    if missing:
        raise HostdError("invalid_args", f"argument(s) manquant(s) : {', '.join(missing)}")


def _bool(args, k):
    v = args[k]
    if type(v) is not bool:
        raise HostdError("invalid_args", f"{k} doit être true ou false")
    return v


def _int(args, k, lo, hi, default):
    if k not in args:
        return default
    v = args[k]
    if type(v) is not int or not lo <= v <= hi:
        raise HostdError("invalid_args", f"{k} doit être un entier entre {lo} et {hi}")
    return v


def _text(args, k, maxlen, *, required=True, multiline=False, allow_empty=True):
    if k not in args:
        if required:
            raise HostdError("invalid_args", f"{k} manquant")
        return ""
    v = args[k]
    if not isinstance(v, str):
        raise HostdError("invalid_args", f"{k} doit être une chaîne")
    if not multiline:
        v = re.sub(r"[\r\n]+", " ", v)
    v = _CTRL_RE.sub("", v).strip()
    if len(v) > maxlen:
        raise HostdError("invalid_args", f"{k} dépasse {maxlen} caractères")
    if not v and not allow_empty:
        raise HostdError("invalid_args", f"{k} ne doit pas être vide")
    return v


def _pattern(args, k, rx, label):
    v = args[k]
    if not isinstance(v, str) or not rx.fullmatch(v):
        raise HostdError("invalid_args", f"{label} invalide")
    return v


# --------------------------------------------------------------------------------------------
# Le démon
# --------------------------------------------------------------------------------------------

_SIZE_UNITS = {"b": 1, "kb": 1e3, "kib": 1024, "mb": 1e6, "mib": 1024 ** 2, "gb": 1e9, "gib": 1024 ** 3,
               "tb": 1e12, "tib": 1024 ** 4}
_SIZE_RE = re.compile(r"\s*([0-9.]+)\s*([A-Za-z]+)\s*")


def parse_size_mb(text: str) -> float | None:
    m = _SIZE_RE.fullmatch(text or "")
    if not m or m.group(2).lower() not in _SIZE_UNITS:
        return None
    try:
        return round(float(m.group(1)) * _SIZE_UNITS[m.group(2).lower()] / 1024 ** 2, 1)
    except ValueError:
        return None


def parse_pct(text: str) -> float | None:
    try:
        return round(float((text or "").strip().rstrip("%")), 2)
    except ValueError:
        return None


# --------------------------------------------------------------------------------------------
# Explorateur de fichiers (zones), corbeille, stockage
# --------------------------------------------------------------------------------------------

SECRET_NAME_PATTERNS = (".env*", "auth.json", "auth.lock", "*.pem", "*.key", "*.p12", "*.pfx", "*.p8", "*.jks",
                        "*.kdbx", "id_rsa*", "id_ed25519*", "id_ecdsa*", "id_dsa*", "ssh_host_*_key",
                        "*token*.json", ".netrc", ".git-credentials")
SECRET_DIR_NAMES = {"mcp-tokens", "keys", "secrets", ".ssh", ".gnupg"}
UPLOAD_PREFIX = ".cockpit-upload-"
TMP_PREFIX = ".cockpit-tmp-"
READ_ONLY_MESSAGE = "Zone en lecture seule."
HAS_DIRFD = (os.open in os.supports_dir_fd and hasattr(os, "O_NOFOLLOW") and hasattr(os, "O_DIRECTORY")
             and os.listdir in os.supports_fd)
O_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
O_NONBLOCK = getattr(os, "O_NONBLOCK", 0)
O_BINARY = getattr(os, "O_BINARY", 0)
CLEANUP_ITEMS = ("docker_build_cache", "docker_dangling_images", "archived_logs", "trash")
LARGE_OPS = ("fs_upload", "fs_write_text")  # seules opérations dont la requête peut dépasser 64 Ko
_LARGE_OP_RE = re.compile(rb'"op"\s*:\s*"(?:' + "|".join(LARGE_OPS).encode() + rb')"')
EXISTS_MESSAGE = "Un fichier porte déjà ce nom."
DOWNLOAD_CHUNK = 1 << 20        # un morceau par requête : la mémoire du démon ne dépend pas de la taille du fichier
DOWNLOAD_SCAN_MAX = 100 << 20   # texte contrôlé en moins de deux minutes, quota processeur du service compris
DOWNLOAD_TTL_S = 600
DOWNLOAD_ID_RE = re.compile(r"[0-9a-f]{32}")
DOWNLOAD_SCAN_OVERLAP = 4096    # un secret à cheval sur deux blocs est vu en entier
DOWNLOAD_SECRET_MESSAGE = ("Ce fichier contient un secret (clé, jeton ou mot de passe) : le cockpit ne le télécharge pas. "
                           "Retire le secret du fichier, ou récupère-le en SSH depuis ton terminal.")


def parse_size_bytes(text: str) -> int | None:
    m = _SIZE_RE.fullmatch((text or "").split("(")[0].strip() or "x")
    if not m or m.group(2).lower() not in _SIZE_UNITS:
        return None
    try:
        return int(float(m.group(1)) * _SIZE_UNITS[m.group(2).lower()])
    except ValueError:
        return None


def is_secret_name(name: str) -> bool:
    low = name.lower()
    return low in SECRET_DIR_NAMES or any(fnmatch.fnmatchcase(low, p) for p in SECRET_NAME_PATTERNS)


class _Dir:
    """Dossier ouvert sans suivre aucun lien (openat + O_NOFOLLOW) ; repli par chemins sans dir_fd (Windows).

    Les zones sont écrites par des agents moins fiables que root : chaque opération passe par un descripteur
    de dossier pour qu'un lien symbolique substitué entre la vérification et l'action ne fasse jamais sortir
    une écriture root de la zone."""

    def __init__(self, root_real: str, parts: list[str]):
        self.path = os.path.join(root_real, *parts) if parts else root_real
        self.fd = None
        if HAS_DIRFD:
            fd = os.open(root_real, os.O_RDONLY | os.O_DIRECTORY)
            try:
                for p in parts:
                    nfd = os.open(p, os.O_RDONLY | os.O_DIRECTORY | O_NOFOLLOW, dir_fd=fd)
                    os.close(fd)
                    fd = nfd
            except OSError:
                os.close(fd)
                raise
            self.fd = fd
        elif not os.path.lexists(self.path):
            raise FileNotFoundError(self.path)
        elif not os.path.isdir(self.path) or os.path.islink(self.path):
            raise NotADirectoryError(self.path)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def close(self):
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None

    def p(self, name: str) -> str:
        return name if self.fd is not None else os.path.join(self.path, name)

    def full(self, name: str) -> str:
        return os.path.join(self.path, name)

    def lstat(self, name: str):
        return os.stat(self.p(name), dir_fd=self.fd, follow_symlinks=False)

    def exists(self, name: str) -> bool:
        try:
            self.lstat(name)
            return True
        except FileNotFoundError:
            return False

    def listdir(self) -> list[str]:
        return os.listdir(self.fd if self.fd is not None else self.path)

    def open(self, name: str, flags: int, mode: int = 0o600) -> int:
        return os.open(self.p(name), flags | O_NOFOLLOW | O_BINARY, mode, dir_fd=self.fd)

    def mkdir(self, name: str, mode: int = 0o755):
        os.mkdir(self.p(name), mode, dir_fd=self.fd)

    def rename(self, src: str, dst_dir: "_Dir", dst: str):
        os.rename(self.p(src), dst_dir.p(dst), src_dir_fd=self.fd, dst_dir_fd=dst_dir.fd)

    def replace(self, src: str, dst: str):
        os.replace(self.p(src), self.p(dst), src_dir_fd=self.fd, dst_dir_fd=self.fd)

    def statvfs_free(self) -> int:
        if hasattr(os, "statvfs"):
            st = os.statvfs(self.fd if self.fd is not None else self.path)
            return st.f_bavail * st.f_frsize
        return shutil.disk_usage(self.path).free


class FilesMixin:
    """Explorateur F11 : zones nommées, secrets exclus, écritures avec l'uid/gid de la zone."""

    # ---- résolution ------------------------------------------------------------------------

    def _secret_path(self, path: str) -> bool:
        norm = os.path.normcase(os.path.normpath(path))
        for pre in self.cfg["fs"]["secret_prefixes"]:
            pre = os.path.normcase(os.path.normpath(pre))
            if norm == pre or norm.startswith(pre.rstrip(os.sep) + os.sep):
                return True
        return any(is_secret_name(c) for c in re.split(r"[\\/]", norm) if c)

    def _zone(self, zid, *, write=False) -> dict:
        zones = self.cfg["zones"]
        if not isinstance(zid, str) or zid not in zones:
            raise HostdError("not_found", "zone inconnue")
        z = zones[zid]
        if write and not z["write"]:
            raise HostdError("read_only", READ_ONLY_MESSAGE)
        root = os.path.realpath(z["path"])
        if not os.path.isdir(root):
            raise HostdError("unavailable", f"zone {zid} introuvable sur l'hôte")
        return {**z, "id": zid, "root": root}

    @staticmethod
    def _parts(rel, *, allow_empty=True) -> list[str]:
        if not isinstance(rel, str) or len(rel) > 4096 or "\x00" in rel or "\\" in rel:
            raise HostdError("invalid_args", "chemin invalide")
        parts = [p for p in rel.split("/") if p not in ("", ".")]
        if any(p == ".." for p in parts):
            raise HostdError("not_allowed", "chemin interdit (« .. »)")
        if any(len(p) > 255 or _CTRL_RE.search(p) for p in parts):
            raise HostdError("invalid_args", "nom de fichier invalide")
        if not parts and not allow_empty:
            raise HostdError("invalid_args", "chemin vide")
        return parts

    @staticmethod
    def _within(path: str, root: str) -> bool:
        try:
            return os.path.commonpath([path, root]) == root
        except ValueError:
            return False

    def _real_parts(self, z: dict, parts: list[str]) -> list[str]:
        """Résout les liens de `parts` (dossiers) et vérifie que le résultat reste dans la zone."""
        if self._secret_path(os.path.join(z["path"], *parts)):
            raise HostdError("secret", "chemin protégé (secret)")
        real = os.path.realpath(os.path.join(z["root"], *parts)) if parts else z["root"]
        if not self._within(real, z["root"]):
            raise HostdError("not_allowed", "le chemin sort de la zone")
        if self._secret_path(real):
            raise HostdError("secret", "chemin protégé (secret)")
        rel = os.path.relpath(real, z["root"])
        return [] if rel == "." else rel.split(os.sep)

    def _open_dir(self, z: dict, parts: list[str]) -> _Dir:
        rp = self._real_parts(z, parts)
        try:
            return _Dir(z["root"], rp)
        except FileNotFoundError:
            raise HostdError("not_found", "dossier introuvable") from None
        except OSError:
            raise HostdError("not_allowed", "dossier inaccessible (lien symbolique ou non-dossier)") from None

    def _open_parent(self, z: dict, parts: list[str]) -> tuple[_Dir, str]:
        """Dossier parent (liens résolus et vérifiés) + nom final (jamais suivi)."""
        if not parts:
            raise HostdError("invalid_args", "chemin vide")
        name = parts[-1]
        if self._secret_path(os.path.join(z["path"], *parts)) or is_secret_name(name):
            raise HostdError("secret", "chemin protégé (secret)")
        if name.startswith((UPLOAD_PREFIX, TMP_PREFIX)):
            raise HostdError("not_allowed", "nom réservé")
        d = self._open_dir(z, parts[:-1])
        if self._secret_path(d.full(name)):
            d.close()
            raise HostdError("secret", "chemin protégé (secret)")
        return d, name

    @staticmethod
    def _rel(parts) -> str:
        return "/" + "/".join(parts)

    @staticmethod
    def _entry_type(st) -> str:
        if stat.S_ISLNK(st.st_mode):
            return "symlink"
        if stat.S_ISDIR(st.st_mode):
            return "dir"
        if stat.S_ISREG(st.st_mode):
            return "file"
        return "other"

    def _write_file_at(self, d: _Dir, name: str, data: bytes, uid: int, gid: int, mode: int = 0o644,
                       exclusive: bool = False):
        """Écriture atomique dans `d` : temporaire O_EXCL, fsync, propriétaire de la zone, renommage.
        `exclusive` : lève FileExistsError si le nom est déjà pris, même apparu entre-temps."""
        tmp = TMP_PREFIX + uuid.uuid4().hex
        fd = d.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            try:
                view = memoryview(data)
                while view:
                    view = view[os.write(fd, view):]
                os.fsync(fd)
                if hasattr(os, "fchmod"):
                    os.fchmod(fd, mode)
                apply_owner(uid, gid, fd=fd)
            finally:
                os.close(fd)
            if not hasattr(os, "fchmod"):
                os.chmod(d.full(tmp), mode)
            if exclusive:  # un lien dur, contrairement au renommage, n'écrase jamais un fichier existant
                os.link(d.p(tmp), d.p(name), src_dir_fd=d.fd, dst_dir_fd=d.fd)
                os.unlink(d.p(tmp), dir_fd=d.fd)  # notre propre temporaire uniquement
            else:
                d.replace(tmp, name)
        except BaseException:
            if d.exists(tmp):
                os.unlink(d.p(tmp), dir_fd=d.fd)  # notre propre temporaire uniquement
            raise

    @staticmethod
    def _open_regular(d: _Dir, name: str) -> int:
        """Descripteur de lecture d'un fichier régulier de `d`, sans suivre de lien."""
        try:
            fd = d.open(name, os.O_RDONLY | O_NONBLOCK)
        except FileNotFoundError:
            raise HostdError("not_found", "fichier introuvable") from None
        except OSError:
            raise HostdError("not_allowed", "lecture refusée (lien symbolique ou fichier spécial)") from None
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            os.close(fd)
            raise HostdError("not_allowed", "pas un fichier régulier")
        return fd

    def _read_at(self, d: _Dir, name: str, limit: int) -> tuple[bytes, os.stat_result]:
        fd = self._open_regular(d, name)
        try:
            st = os.fstat(fd)
            chunks, left = [], limit
            while left > 0:
                b = os.read(fd, min(left, 1 << 20))
                if not b:
                    break
                chunks.append(b)
                left -= len(b)
            return b"".join(chunks), st
        finally:
            os.close(fd)

    # ---- opérations ------------------------------------------------------------------------

    def op_fs_zones(self, args):
        _keys(args)
        out = []
        for zid, z in self.cfg["zones"].items():
            out.append({"id": zid, "label": z["label"], "path": z["path"], "write": z["write"],
                        "available": os.path.isdir(z["path"])})
        return out

    def _list(self, z, parts) -> dict:
        limit = self.cfg["fs"]["list_limit"]
        entries, truncated = [], False
        with self._open_dir(z, parts) as d:
            names = sorted(d.listdir())
            for name in names:
                if name.startswith((UPLOAD_PREFIX, TMP_PREFIX)) or is_secret_name(name) \
                        or self._secret_path(d.full(name)):
                    continue
                if len(entries) >= limit:
                    truncated = True
                    break
                try:
                    st = d.lstat(name)
                except OSError:
                    continue
                typ = self._entry_type(st)
                entries.append({"name": name, "type": typ, "size": st.st_size if typ == "file" else None,
                                "mtime": int(st.st_mtime * 1000), "secret": False})
        entries.sort(key=lambda e: (e["type"] != "dir", e["name"].lower()))
        return {"zone": z["id"], "path": self._rel(parts), "writable": z["write"], "entries": entries,
                "truncated": truncated}

    def op_fs_list(self, args):
        _keys(args, required=("zone",), optional=("path",))
        z = self._zone(args["zone"])
        return self._list(z, self._parts(args.get("path", "")))

    def op_fs_read(self, args):
        _keys(args, required=("zone", "path"), optional=("max",))
        z = self._zone(args["zone"])
        parts = self._parts(args["path"], allow_empty=False)
        cap = self.cfg["fs"]["max_read_bytes"]
        limit = _int(args, "max", 1, cap, cap)
        d, name = self._open_parent(z, parts)
        with d:
            data, st = self._read_at(d, name, limit + 1)
        truncated = len(data) > limit or st.st_size > limit
        data = data[:limit]
        mime = mimetypes.guess_type(name)[0]
        out = {"zone": z["id"], "path": self._rel(parts), "name": name, "size": st.st_size,
               "mtime": int(st.st_mtime * 1000), "truncated": truncated,
               "sha256": None if truncated else hashlib.sha256(data).hexdigest(),
               "masked": False, "editable": z["write"] and not truncated}
        text = None
        if b"\x00" not in data:
            try:
                text = data.decode("utf-8")
            except UnicodeDecodeError as exc:
                if truncated and exc.start >= len(data) - 3:
                    text = data[:exc.start].decode("utf-8", errors="strict") if exc.start else ""
        if text is not None:
            masked = mask_secrets(text)
            if masked != text:  # contenu sensible : affiché masqué, jamais éditable depuis le cockpit
                out.update(masked=True, editable=False)
            out.update(encoding="utf-8", content=masked, mime=mime or "text/plain")
        else:
            out.update(encoding="base64", content=base64.b64encode(data).decode("ascii"),
                       mime=mime or "application/octet-stream", editable=False)
        return out

    @staticmethod
    def _find_secret(fd: int, size: int) -> bool:
        """Cherche un secret dans un fichier texte, bloc par bloc. Un octet nul classe le fichier en binaire :
        comme à l'aperçu, il est rendu tel quel."""
        tail, done = b"", 0
        os.lseek(fd, 0, os.SEEK_SET)
        while done < size:
            block = os.read(fd, min(DOWNLOAD_CHUNK, size - done))
            if not block:
                break
            done += len(block)
            if b"\x00" in block:
                return False
            text = (tail + block).decode("latin-1")  # un octet = un caractère : aucun souci de coupure
            if mask_secrets(text) != text:
                return True
            tail = block[-DOWNLOAD_SCAN_OVERLAP:]
            if done >= DOWNLOAD_SCAN_MAX and done < size:
                raise HostdError("too_large", f"Fichier texte de plus de {DOWNLOAD_SCAN_MAX >> 20} Mo : trop gros pour être "
                                              "contrôlé ici, récupère-le en SSH.")
        return False

    def op_fs_download(self, args):
        """Un morceau du contenu exact d'un fichier. Le premier appel (sans `id`) contrôle tout le fichier et fige sa
        taille ; les suivants présentent l'`id` reçu et sont refusés si le fichier a été remplacé."""
        _keys(args, required=("zone", "path"), optional=("offset", "id"))
        z = self._zone(args["zone"])
        parts = self._parts(args["path"], allow_empty=False)
        offset = _int(args, "offset", 0, 1 << 53, 0)
        did = None if args.get("id") is None else _pattern(args, "id", DOWNLOAD_ID_RE, "id")
        if did is None and offset:
            raise HostdError("invalid_args", "id manquant")
        d, name = self._open_parent(z, parts)
        with d:
            fd = self._open_regular(d, name)
        try:
            st = os.fstat(fd)
            now = time.monotonic()
            if did is None:
                if self._find_secret(fd, st.st_size):
                    raise HostdError("secret_content", DOWNLOAD_SECRET_MESSAGE)
                did, size, stamp = uuid.uuid4().hex, st.st_size, st.st_mtime_ns
            else:
                with self._downloads_lock:
                    ref = self._downloads.get(did)
                if ref is None or now - ref["at"] > DOWNLOAD_TTL_S:
                    raise HostdError("not_found", "téléchargement expiré : recommencer")
                size, stamp = ref["size"], ref["mtime"]
                # Un journal qui s'allonge reste téléchargeable (on s'arrête à la taille figée au départ).
                if ref["file"] != (st.st_dev, st.st_ino) or st.st_size < size or (
                        st.st_size == size and st.st_mtime_ns != stamp):
                    raise HostdError("conflict", "le fichier a changé pendant le téléchargement : recommencer")
            with self._downloads_lock:
                self._downloads[did] = {"file": (st.st_dev, st.st_ino), "size": size, "mtime": stamp, "at": now}
                for old in [k for k, v in self._downloads.items() if now - v["at"] > DOWNLOAD_TTL_S]:
                    del self._downloads[old]
            os.lseek(fd, offset, os.SEEK_SET)
            data = b""
            while len(data) < min(DOWNLOAD_CHUNK, size - offset):
                b = os.read(fd, min(DOWNLOAD_CHUNK, size - offset) - len(data))
                if not b:
                    raise HostdError("conflict", "le fichier a changé pendant le téléchargement : recommencer")
                data += b
        finally:
            os.close(fd)
        return {"id": did, "name": name, "size": size, "offset": offset,
                "mime": mimetypes.guess_type(name)[0] or "application/octet-stream",
                "data_b64": base64.b64encode(data).decode("ascii"), "final": offset + len(data) >= size}

    def op_fs_write_text(self, args):
        """Enregistre un texte. Fichier neuf : `create`. Fichier existant : l'empreinte lue est obligatoire,
        pour ne jamais écraser un contenu que l'utilisateur n'a pas vu."""
        _keys(args, required=("zone", "path", "content"), optional=("expected_sha256", "create"))
        z = self._zone(args["zone"], write=True)
        parts = self._parts(args["path"], allow_empty=False)
        content = args["content"]
        if not isinstance(content, str):
            raise HostdError("invalid_args", "content doit être une chaîne")
        data = content.encode("utf-8")
        if len(data) > self.cfg["fs"]["max_write_bytes"]:
            raise HostdError("too_large_use_upload", "contenu trop volumineux pour fs_write_text : utiliser fs_upload")
        create = "create" in args and _bool(args, "create")
        expected = None
        if args.get("expected_sha256") is not None:
            expected = _pattern(args, "expected_sha256", SHA256_RE, "expected_sha256")
        if create and expected is not None:
            raise HostdError("invalid_args", "create et expected_sha256 s'excluent")
        d, name = self._open_parent(z, parts)
        with d, self.write_lock:
            current, mode = None, 0o644
            if d.exists(name):
                if expected is None:
                    raise HostdError("exists", EXISTS_MESSAGE)
                current, st = self._read_at(d, name, self.cfg["fs"]["max_write_bytes"] + 1)
                mode = stat.S_IMODE(st.st_mode) & 0o777  # un script reste exécutable, un fichier privé reste privé
                try:
                    cur_text = current.decode("utf-8")
                except UnicodeDecodeError:
                    raise HostdError("not_allowed", "fichier binaire : écriture texte refusée") from None
                if mask_secrets(cur_text) != cur_text:
                    raise HostdError("secret_content", "Fichier contenant des secrets : modification refusée depuis le cockpit.")
            cur_sha = hashlib.sha256(current or b"").hexdigest()
            if expected is not None and not hmac.compare_digest(cur_sha, expected):
                raise HostdError("conflict", "le fichier a changé depuis la lecture", current_sha256=cur_sha)
            try:
                self._write_file_at(d, name, data, z["uid"], z["gid"], mode, exclusive=current is None)
            except FileExistsError:
                raise HostdError("exists", EXISTS_MESSAGE) from None
        return {"message": "fichier enregistré", "path": self._rel(parts), "sha256": hashlib.sha256(data).hexdigest()}

    def op_fs_mkdir(self, args):
        _keys(args, required=("zone", "path"))
        z = self._zone(args["zone"], write=True)
        parts = self._parts(args["path"], allow_empty=False)
        d, name = self._open_parent(z, parts)
        with d:
            if d.exists(name):
                raise HostdError("exists", "un élément porte déjà ce nom")
            d.mkdir(name, 0o755)
            if d.fd is not None:
                nfd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | O_NOFOLLOW, dir_fd=d.fd)
                try:
                    os.fchmod(nfd, 0o755)
                    apply_owner(z["uid"], z["gid"], fd=nfd)
                finally:
                    os.close(nfd)
            else:
                apply_owner(z["uid"], z["gid"], path=d.full(name))
        return {"message": "dossier créé", "path": self._rel(parts)}

    def _move(self, zs, src_parts, zd, dst_parts) -> dict:
        sd, sname = self._open_parent(zs, src_parts)
        with sd:
            try:
                dd, dname = self._open_parent(zd, dst_parts)
            except HostdError:
                raise
            with dd, self.write_lock:
                if not sd.exists(sname):
                    raise HostdError("not_found", "élément source introuvable")
                if dd.exists(dname):
                    raise HostdError("exists", "la destination existe déjà")
                src_full, dst_full = sd.full(sname), dd.full(dname)
                if self._within(dst_full, src_full):
                    raise HostdError("not_allowed", "impossible de déplacer un dossier dans lui-même")
                try:
                    sd.rename(sname, dd, dname)
                except OSError as exc:
                    if exc.errno == errno.EXDEV:
                        raise HostdError("cross_device", "déplacement entre deux disques non pris en charge") from None
                    raise HostdError("io_error", f"déplacement impossible ({type(exc).__name__})") from None
        return {"message": "élément déplacé", "path": self._rel(dst_parts)}

    def op_fs_rename(self, args):
        _keys(args, required=("zone", "from", "to"))
        z = self._zone(args["zone"], write=True)
        return self._move(z, self._parts(args["from"], allow_empty=False), z,
                          self._parts(args["to"], allow_empty=False))

    def op_fs_move(self, args):
        _keys(args, required=("zone", "from", "to_zone", "to"))
        zs = self._zone(args["zone"], write=True)
        zd = self._zone(args["to_zone"], write=True)
        if (zs["uid"], zs["gid"]) != (zd["uid"], zd["gid"]):
            raise HostdError("cross_owner", "zones de propriétaires différents : déplacement refusé")
        out = self._move(zs, self._parts(args["from"], allow_empty=False), zd,
                         self._parts(args["to"], allow_empty=False))
        out["zone"] = zd["id"]
        return out

    def op_fs_upload(self, args):
        _keys(args, required=("zone", "path", "offset", "data_b64", "final"), optional=("size",))
        z = self._zone(args["zone"], write=True)
        parts = self._parts(args["path"], allow_empty=False)
        fs = self.cfg["fs"]
        offset = _int(args, "offset", 0, fs["max_upload_bytes"], 0)
        size = _int(args, "size", 0, fs["max_upload_bytes"], None)
        final = _bool(args, "final")
        if not isinstance(args["data_b64"], str):
            raise HostdError("invalid_args", "data_b64 doit être une chaîne")
        try:
            chunk = base64.b64decode(args["data_b64"], validate=True)
        except (binascii.Error, ValueError):
            raise HostdError("invalid_args", "data_b64 invalide") from None
        if len(chunk) > fs["max_upload_chunk"]:
            raise HostdError("invalid_args", "morceau supérieur à 8 Mo")
        if offset + len(chunk) > fs["max_upload_bytes"]:
            raise HostdError("too_large", "fichier supérieur à 2 Go")
        if not self.upload_sem.acquire(blocking=False):
            raise HostdError("busy", "trop d'envois simultanés")
        try:
            d, name = self._open_parent(z, parts)
            with d:
                if d.exists(name):
                    raise HostdError("exists", "un fichier porte déjà ce nom")
                tmp = UPLOAD_PREFIX + hashlib.sha256("/".join(parts).encode()).hexdigest()[:24]
                free = d.statvfs_free()
                need = (size if offset == 0 and size else 0) or len(chunk)
                if free < need + fs["min_free_bytes"]:
                    raise HostdError("no_space", "espace disque insuffisant (1 Go doit rester libre)")
                if offset == 0:
                    fd = d.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                else:
                    try:
                        fd = d.open(tmp, os.O_WRONLY)
                    except FileNotFoundError:
                        raise HostdError("bad_offset", "envoi inconnu : recommencer à 0", expected_offset=0) from None
                try:
                    st = os.fstat(fd)
                    if not stat.S_ISREG(st.st_mode):
                        raise HostdError("not_allowed", "fichier temporaire invalide")
                    if st.st_size != offset:
                        raise HostdError("bad_offset", "décalage inattendu", expected_offset=st.st_size)
                    apply_owner(z["uid"], z["gid"], fd=fd)
                    os.lseek(fd, offset, os.SEEK_SET)
                    view = memoryview(chunk)
                    while view:
                        view = view[os.write(fd, view):]
                    received = offset + len(chunk)
                    if final:
                        if size is not None and received != size:
                            raise HostdError("size_mismatch", f"taille reçue {received} ≠ annoncée {size}")
                        os.fsync(fd)
                        if hasattr(os, "fchmod"):
                            os.fchmod(fd, 0o644)
                finally:
                    os.close(fd)
                if final:
                    if not hasattr(os, "fchmod"):
                        os.chmod(d.full(tmp), 0o644)
                    with self.write_lock:
                        if d.exists(name):
                            raise HostdError("exists", "un fichier porte déjà ce nom")
                        d.rename(tmp, d, name)
        finally:
            self.upload_sem.release()
        out = {"path": self._rel(parts), "received": received, "final": final}
        if final:
            out["message"] = "fichier déposé"
        return out

    def op_fs_trash(self, args):
        _keys(args, required=("zone", "path"))
        z = self._zone(args["zone"], write=True)
        parts = self._parts(args["path"], allow_empty=False)
        d, name = self._open_parent(z, parts)
        with d, self.write_lock:
            if not d.exists(name):
                raise HostdError("not_found", "élément introuvable")
            self._to_trash(d, name)
        return {"message": "élément mis à la corbeille", "path": self._rel(parts)}

    # ---- corbeille root --------------------------------------------------------------------

    def _trash_dirs(self):
        home = self.paths["trash_home"]
        return os.path.join(home, "info"), os.path.join(home, "files")

    def _to_trash(self, d: _Dir, name: str) -> None:
        """Déplace `name` du dossier ouvert `d` vers la corbeille root (format freedesktop, lu par trash-cli).

        Tout passe par descripteurs : appeler `trash-put` avec un chemin laisserait à un agent le temps de
        remplacer un dossier parent par un lien, et root déplacerait alors un fichier hors de la zone."""
        info_dir, files_dir = self._trash_dirs()
        try:
            for p in (info_dir, files_dir):
                os.makedirs(p, mode=0o700, exist_ok=True)
            with _Dir(info_dir, []) as di, _Dir(files_dir, []) as df:
                info = (f"[Trash Info]\nPath={urllib.parse.quote(d.full(name).encode('utf-8', 'surrogateescape'))}\n"
                        f"DeletionDate={self.now().astimezone().strftime('%Y-%m-%dT%H:%M:%S')}\n").encode()
                base = name if len(os.fsencode(name)) <= 200 else "element"
                for n in range(1, 10000):
                    tname = base if n == 1 else f"{base}_{n}"
                    try:
                        fd = di.open(tname + ".trashinfo", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                    except FileExistsError:
                        continue
                    try:
                        os.write(fd, info)
                    finally:
                        os.close(fd)
                    try:
                        if df.exists(tname):
                            raise FileExistsError(tname)
                        d.rename(name, df, tname)
                        return
                    except BaseException as exc:
                        os.unlink(di.p(tname + ".trashinfo"), dir_fd=di.fd)  # notre propre fiche, sans élément
                        if not isinstance(exc, FileExistsError):
                            raise
        except OSError as exc:
            if exc.errno == errno.EXDEV:
                raise HostdError("cross_device", "la corbeille est sur un autre disque : élément laissé en place") from None
            if exc.errno == errno.ENOENT:
                raise HostdError("not_found", "élément introuvable") from None
        raise HostdError("unavailable", "corbeille indisponible")

    def _writable_zone_of(self, path: str) -> tuple[dict, list[str]] | None:
        """Zone inscriptible (la plus précise) qui contient `path`, et chemin relatif découpé."""
        norm = os.path.normpath(path)
        best = None
        for zid, z in self.cfg["zones"].items():
            if not z["write"]:
                continue
            for root in {os.path.realpath(z["path"]), os.path.normpath(z["path"])}:
                if norm != root and self._within(norm, root) and (best is None or len(root) > len(best[1])):
                    best = (zid, root)
        if best is None:
            return None
        return self._zone(best[0], write=True), self._parts(os.path.relpath(norm, best[1]).replace(os.sep, "/"),
                                                            allow_empty=False)

    @staticmethod
    def _parse_trashinfo(raw: str) -> tuple[str | None, str | None]:
        path = date = None
        for line in raw.splitlines():
            if line.startswith("Path="):
                path = urllib.parse.unquote(line[5:].strip())
            elif line.startswith("DeletionDate="):
                date = line[13:].strip()
        return path, date

    def op_trash_list(self, args):
        _keys(args)
        info_dir, files_dir = self._trash_dirs()
        out = []
        try:
            names = sorted(os.listdir(info_dir))
        except FileNotFoundError:
            return out
        for fname in names[:5000]:
            if not fname.endswith(".trashinfo"):
                continue
            name = fname[:-10]
            try:
                raw = read_small_file(os.path.join(info_dir, fname), 16384).decode("utf-8", "replace")
            except (OSError, HostdError):
                continue
            orig, date = self._parse_trashinfo(raw)
            if not orig or self._secret_path(orig) or is_secret_name(name):
                continue
            try:
                st = os.lstat(os.path.join(files_dir, name))
            except OSError:
                continue
            typ = self._entry_type(st)
            deleted = None
            if date:
                try:
                    deleted = iso(datetime.fromisoformat(date).astimezone())
                except ValueError:
                    deleted = None
            out.append({"name": name, "originalPath": orig, "deletedAt": deleted, "type": typ,
                        "size": st.st_size if typ == "file" else None})
        out.sort(key=lambda x: x["deletedAt"] or "", reverse=True)
        return out[:1000]

    def op_trash_restore(self, args):
        _keys(args, required=("name",))
        name = args["name"]
        if (not isinstance(name, str) or not 0 < len(name) <= 255 or "/" in name or "\\" in name
                or "\x00" in name or name in (".", "..")):
            raise HostdError("invalid_args", "nom invalide")
        info_dir, files_dir = self._trash_dirs()
        info = os.path.join(info_dir, name + ".trashinfo")
        try:
            raw = read_small_file(info, 16384).decode("utf-8", "replace")
        except FileNotFoundError:
            raise HostdError("not_found", "élément absent de la corbeille") from None
        orig, _ = self._parse_trashinfo(raw)
        if not orig or not _abs(orig) or "\x00" in orig:
            raise HostdError("io_error", "chemin d'origine illisible")
        if self._secret_path(orig) or is_secret_name(name):
            raise HostdError("secret", "chemin protégé (secret)")
        if ".." in re.split(r"[\\/]", orig):
            raise HostdError("not_allowed", "chemin d'origine interdit (« .. »)")
        target = self._writable_zone_of(orig)
        if target is None:
            raise HostdError("not_allowed", "Cet élément ne vient pas d'une zone modifiable du cockpit : restaure-le "
                                            "depuis ton terminal (sudo trash-restore).")
        try:
            dst, dname = self._open_parent(*target)
        except HostdError as exc:
            if exc.code == "not_found":
                raise HostdError("not_found", "le dossier d'origine n'existe plus") from None
            raise
        # Des descripteurs d'un bout à l'autre : un agent peut remplacer le dossier d'origine par un lien à tout
        # moment, et root ne doit jamais écrire là où ce lien mène.
        with dst, self.write_lock, _Dir(files_dir, []) as src:
            if not src.exists(name):
                raise HostdError("not_found", "élément absent de la corbeille")
            if dst.exists(dname):
                raise HostdError("exists", "l'emplacement d'origine est occupé")
            try:
                src.rename(name, dst, dname)  # propriétaire et droits conservés
            except OSError as exc:
                if exc.errno == errno.EXDEV:
                    raise HostdError("cross_device", "la corbeille est sur un autre disque : restaure-le depuis ton "
                                                     "terminal (sudo trash-restore)") from None
                raise HostdError("io_error", f"restauration impossible ({type(exc).__name__})") from None
            done = os.path.join(self.paths["trash_home"], "cockpit-restored-info")
            os.makedirs(done, mode=0o700, exist_ok=True)
            os.replace(info, os.path.join(done, f"{name}.{self.now().strftime('%Y%m%dT%H%M%S')}.trashinfo"))
        return {"message": "élément restauré", "path": orig}

    def op_trash_empty(self, args):
        _keys(args)
        out = self.run_ok([self.paths["trash_empty_bin"]], 600)
        self.cache.invalidate("storage_now")
        return {"message": "corbeille vidée", "output": clean_line(out.strip(), 500) if out.strip() else ""}


class StorageMixin:
    """Occupation disque (du en tâche de fond), docker system df, nettoyage sûr."""

    def _du(self, path: str) -> dict:
        try:
            cp = self.run(["timeout", "120", "nice", "-n", "19", "ionice", "-c3", "du", "-sb", path], 130)
        except HostdError as exc:
            return {"bytes": None, "status": exc.code}
        if cp.returncode == 124:
            return {"bytes": None, "status": "timeout"}
        lines = (cp.stdout or "").strip().splitlines()
        try:
            return {"bytes": int(lines[-1].split()[0]), "status": "ok" if cp.returncode == 0 else "partial"}
        except (IndexError, ValueError):
            return {"bytes": None, "status": "error"}

    def _storage_job(self):
        try:
            zones = {}
            for zid, z in self.cfg["zones"].items():
                if os.path.realpath(z["path"]) == os.path.realpath(os.sep) or os.path.normpath(z["path"]) == "/":
                    zones[zid] = {"bytes": None, "status": "skipped"}  # « / » : voir disk
                else:
                    zones[zid] = self._du(z["path"])
            result = {"zones": zones, "trash": self._du(self.paths["trash_home"]),
                      "varLog": self._du(self.paths["var_log"]), "asOf": ms(self.now())}
            with self._storage_lock:
                self._storage_data, self._storage_mono = result, time.monotonic()
        finally:
            with self._storage_lock:
                self._storage_running = False

    def _storage_kick(self):
        with self._storage_lock:
            fresh = self._storage_data is not None and time.monotonic() - self._storage_mono < self.ttl("storage")
            if fresh or self._storage_running:
                return
            self._storage_running = True
        threading.Thread(target=self._storage_job, daemon=True).start()

    def _docker_df(self):
        try:
            out = self.run_ok(["docker", "system", "df", "--format", "{{json .}}"], 30)
        except HostdError as exc:
            return {"status": exc.code, "items": []}
        items = []
        for line in out.splitlines():
            try:
                x = json.loads(line)
            except ValueError:
                continue
            items.append({"type": x.get("Type"), "total": x.get("TotalCount"), "active": x.get("Active"),
                          "sizeBytes": parse_size_bytes(x.get("Size", "")),
                          "reclaimableBytes": parse_size_bytes(x.get("Reclaimable", ""))})
        return {"status": "ok", "items": items}

    def _disk_total(self):
        path = self.paths["disk"]
        if hasattr(os, "statvfs"):
            st = os.statvfs(path)
            total, free = st.f_blocks * st.f_frsize, st.f_bavail * st.f_frsize
            used = (st.f_blocks - st.f_bfree) * st.f_frsize
        else:
            du = shutil.disk_usage(path)
            total, used, free = du.total, du.used, du.free
        return {"totalBytes": total, "usedBytes": used, "freeBytes": free,
                "pct": round(100.0 * used / (used + free), 1) if used + free else None}

    def op_storage(self, args):
        _keys(args)
        self._storage_kick()
        with self._storage_lock:
            data, running = copy.deepcopy(self._storage_data), self._storage_running
        zones = []
        for zid, z in self.cfg["zones"].items():
            v = (data or {}).get("zones", {}).get(zid) or {"bytes": None, "status": "computing"}
            zones.append({"id": zid, "label": z["label"], "path": z["path"], **v})
        return {
            "status": "ready" if data else "computing",
            "refreshing": bool(data and running),
            "duAsOf": (data or {}).get("asOf"),
            "zones": zones,
            "trash": (data or {}).get("trash") or {"bytes": None, "status": "computing"},
            "varLog": (data or {}).get("varLog") or {"bytes": None, "status": "computing"},
            "docker": self.cache.get("docker_df", self.ttl("docker_df"), self._docker_df),
            "disk": self._disk_total(),
            "asOf": ms(self.now()),
        }

    def _archived_logs(self) -> list[tuple[str, int]]:
        root = self.paths["var_log"]
        out, seen = [], 0
        for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
            dirnames[:] = [d for d in dirnames
                           if not self._secret_path(os.path.join(dirpath, d)) and d != "journal"]
            for f in filenames:
                seen += 1
                if seen > 20000:
                    return out
                if not (f.endswith(".gz") or f.endswith(".1")):
                    continue
                p = os.path.join(dirpath, f)
                try:
                    st = os.lstat(p)
                except OSError:
                    continue
                if stat.S_ISREG(st.st_mode):
                    out.append((p, st.st_size))
        return out

    def _tree_size(self, root: str, cap: int = 50000) -> tuple[int, int]:
        total = n = 0
        for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
            for f in filenames + dirnames:
                n += 1
                if n > cap:
                    return total, n
                try:
                    total += os.lstat(os.path.join(dirpath, f)).st_size
                except OSError:
                    pass
        return total, n

    def op_cleanup_preview(self, args):
        _keys(args)
        items = []
        # cache de build Docker
        try:
            out = self.run_ok(["docker", "builder", "du"], 60)
            rec = None
            for line in out.splitlines():
                if line.strip().lower().startswith("reclaimable:"):
                    rec = parse_size_bytes(line.split(":", 1)[1].strip())
            items.append({"id": "docker_build_cache", "label": "Cache de build Docker", "count": None,
                          "bytes": rec or 0, "available": True})
        except HostdError:
            items.append({"id": "docker_build_cache", "label": "Cache de build Docker", "count": None,
                          "bytes": None, "available": False})
        # images orphelines
        try:
            out = self.run_ok(["docker", "images", "-f", "dangling=true", "--format", "{{json .}}"], 30)
            sizes = []
            for line in out.splitlines():
                try:
                    sizes.append(parse_size_bytes(json.loads(line).get("Size", "")) or 0)
                except ValueError:
                    continue
            items.append({"id": "docker_dangling_images", "label": "Images Docker orphelines",
                          "count": len(sizes), "bytes": sum(sizes), "available": True})
        except HostdError:
            items.append({"id": "docker_dangling_images", "label": "Images Docker orphelines", "count": None,
                          "bytes": None, "available": False})
        logs = self._archived_logs()
        items.append({"id": "archived_logs", "label": "Journaux archivés (*.gz, *.1)", "count": len(logs),
                      "bytes": sum(s for _, s in logs), "available": True})
        tb, tn = self._tree_size(os.path.join(self.paths["trash_home"], "files"))
        items.append({"id": "trash", "label": "Corbeille", "count": tn, "bytes": tb, "available": True})
        return {"items": items, "asOf": ms(self.now())}

    def op_cleanup_run(self, args):
        _keys(args, required=("items",))
        items = args["items"]
        if (not isinstance(items, list) or not items or len(set(items)) != len(items)
                or not all(isinstance(i, str) and i in CLEANUP_ITEMS for i in items)):
            raise HostdError("invalid_args", f"items doit être une liste parmi : {', '.join(CLEANUP_ITEMS)}")
        results = []
        for item in CLEANUP_ITEMS:  # ordre fixe : journaux avant de vider la corbeille
            if item not in items:
                continue
            try:
                if item == "docker_build_cache":
                    msg = self.run_ok(["docker", "builder", "prune", "-f"], 600)
                elif item == "docker_dangling_images":
                    msg = self.run_ok(["docker", "image", "prune", "-f"], 600)
                elif item == "archived_logs":
                    logs = [p for p, _ in self._archived_logs()]
                    moved = 0
                    for i in range(0, len(logs), 100):
                        batch = logs[i:i + 100]
                        try:
                            cp = self.run([self.paths["trash_bin"], *batch], 120)
                        except HostdError:
                            cp = self.run([self.paths["trash_put_bin"], *batch], 120)
                        moved += sum(1 for p in batch if not os.path.lexists(p))
                    msg = f"{moved} journal(aux) archivé(s) mis à la corbeille"
                else:
                    msg = self.run_ok([self.paths["trash_empty_bin"]], 600) or "corbeille vidée"
                tail = [x for x in msg.strip().splitlines() if x.strip()][-1:] if msg else []
                results.append({"id": item, "ok": True, "message": clean_line(tail[0], 300) if tail else "fait"})
            except HostdError as exc:
                results.append({"id": item, "ok": False, "message": exc.message})
        with self._storage_lock:
            self._storage_data = None
        self.cache.invalidate("docker_df")
        return {"results": results}


# --------------------------------------------------------------------------------------------
# Cycle de vie des profils Hermes
# --------------------------------------------------------------------------------------------

PROFILE_RE = re.compile(r"[a-z0-9][a-z0-9-]{1,40}")
BOT_TOKEN_RE = re.compile(r"\d{6,12}:[A-Za-z0-9_-]{30,50}")
PROFILE_BACKUP_EXCLUDES = (".cache", "cache", ".venv*", "venv", "node_modules", "__pycache__", ".npm", ".bun",
                           "lazy-packages", "chrome-cft", "core.*", ".models_dev_cache_*.tmp", "audio_cache")


class ProfilesMixin:
    """Cycle de vie des profils Hermes côté hôte."""

    def _cell(self, cell) -> dict:
        cells = self.cfg["cells"]
        if not isinstance(cell, str) or cell not in cells:
            raise HostdError("invalid_args", "cellule inconnue")
        c = cells[cell]
        data = os.path.realpath(cell_data_dir(self.cfg, cell))
        if not os.path.isdir(data):
            raise HostdError("unavailable", f"données de la cellule {cell} introuvables")
        return {**c, "id": cell, "data": data}

    def _profile(self, args) -> tuple[dict, str]:
        c = self._cell(args.get("cell"))
        p = args.get("profile")
        if not isinstance(p, str) or not PROFILE_RE.fullmatch(p) or p == "default":
            raise HostdError("invalid_args", "profil invalide")
        try:
            st = os.lstat(os.path.join(c["data"], "profiles", p))
        except FileNotFoundError:
            raise HostdError("not_found", "profil introuvable") from None
        if not stat.S_ISDIR(st.st_mode):
            raise HostdError("not_allowed", "le profil n'est pas un dossier (lien refusé)")
        return c, p

    def op_profile_backup(self, args):
        _keys(args, required=("cell", "profile"))
        c, p = self._profile(args)
        out_dir = self.paths["backups_dir"]
        os.makedirs(out_dir, mode=0o700, exist_ok=True)
        out = os.path.join(out_dir, f"profile-{c['id']}-{p}-{self.now().strftime('%Y%m%dT%H%M%SZ')}.tgz")
        part = out + ".part"
        argv = ["nice", "-n", "19", "ionice", "-c3", "tar", "-czf", part]
        argv += [f"--exclude={e}" for e in PROFILE_BACKUP_EXCLUDES]
        argv += ["-C", os.path.join(c["data"], "profiles"), "--", p]
        cp = self.run(argv, 900)
        if cp.returncode not in (0, 1) or not os.path.isfile(part):  # 1 = fichiers modifiés pendant la lecture
            raise HostdError("command_failed", f"archive impossible (code {cp.returncode})")
        os.chmod(part, 0o600)
        os.replace(part, out)
        return {"path": out, "bytes": os.path.getsize(out), "warning": "fichiers modifiés pendant l'archivage"
                if cp.returncode == 1 else None}

    def op_profile_set_bot_token(self, args):
        _keys(args, required=("cell", "profile", "token"))
        token = args["token"]
        if not isinstance(token, str) or not BOT_TOKEN_RE.fullmatch(token):
            raise HostdError("invalid_args", "jeton de bot invalide")
        c, p = self._profile(args)
        try:
            d = _Dir(c["data"], ["profiles", p])
        except OSError:
            raise HostdError("not_allowed", "dossier de profil inaccessible") from None
        with d, self.write_lock:
            lines = []
            if d.exists(".env"):
                raw, _ = self._read_at(d, ".env", 262144)
                lines = raw.decode("utf-8", "replace").splitlines()
            rx = re.compile(r"\s*(export\s+)?TELEGRAM_BOT_TOKEN\s*=")
            new = [ln for ln in lines if not rx.match(ln)]
            replaced = len(new) != len(lines)
            new.append(f"TELEGRAM_BOT_TOKEN={token}")
            lock_fd = self._env_lock(d)
            try:
                self._write_file_at(d, ".env", ("\n".join(new) + "\n").encode("utf-8"), c["uid"], c["gid"], 0o600)
            finally:
                if lock_fd is not None:
                    os.close(lock_fd)
        return {"message": "jeton du bot enregistré" + (" (remplacé)" if replaced else " (ajouté)"),
                "replaced": replaced, "restartRequired": True,
                "note": "pris en compte au prochain redémarrage de la gateway de la cellule"}

    @staticmethod
    def _env_lock(d: "_Dir"):
        """Verrou .env.lock de Hermes (flock) le temps de l'écriture, si présent ; meilleur effort."""
        try:
            import fcntl
        except ImportError:
            return None
        try:
            fd = d.open(".env.lock", os.O_RDWR)
        except OSError:
            return None
        for _ in range(50):
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return fd
            except OSError:
                time.sleep(0.1)
        os.close(fd)
        raise HostdError("busy", ".env du profil verrouillé par Hermes, réessayer")

    def op_profile_sleep(self, args):
        _keys(args, required=("cell", "profile", "sleeping"))
        sleeping = _bool(args, "sleeping")
        c, p = self._profile(args)
        sentinel = os.path.join(c["data"], "profiles", p, "ESTOP")
        base = ["docker", "exec", "-u", "hermes", c["container"], "hermes", "-p", p]
        if sleeping:
            self.run_ok(base + ["pause", "--reason", "Cockpit : profil mis en sommeil depuis le cockpit"], 60)
        else:
            if os.path.lexists(os.path.join(c["data"], "ESTOP")):
                # `hermes resume` retire aussi le ESTOP racine de la cellule : on ne lève pas une pause globale.
                raise HostdError("global_pause", "pause globale active sur la cellule : réveil individuel refusé")
            self.run_ok(base + ["resume"], 60)
        engaged = os.path.lexists(sentinel)
        if engaged != sleeping:
            raise HostdError("command_failed", "état ESTOP du profil inattendu après la commande")
        return {"cell": c["id"], "profile": p, "sleeping": engaged,
                "suspended": ["cron", "kanban", "gateway_turns"] if engaged else [],
                "note": "ESTOP natif Hermes (profil) : plus de nouvelles exécutions cron, plus de dispatch kanban, "
                        "plus de nouveaux tours de gateway ; le travail en cours n'est pas interrompu."}


# --------------------------------------------------------------------------------------------
# Activité des agents en temps réel (kanban + sessions, SQLite en lecture seule)
# --------------------------------------------------------------------------------------------

KANBAN_LIVE_STATUSES = ("running", "claimed", "review", "in_progress")
KANBAN_EVENT_TEXT = {
    "created": "a créé la tâche", "claimed": "a pris la tâche", "spawned": "a lancé un travailleur sur",
    "completed": "a terminé", "review_requested": "demande une relecture de", "review_reopened": "a rouvert",
    "changes_requested": "demande des corrections sur", "commented": "a commenté", "blocked": "est bloqué sur",
    "unblocked": "a débloqué", "crashed": "a planté sur", "gave_up": "a abandonné", "promoted": "a promu",
    "dependency_wait": "attend une dépendance pour", "protocol_violation": "a enfreint le protocole sur",
    "unlinked": "a délié",
}
SESSION_FEED_TEXT = {"cron": "tâche planifiée lancée", "subagent": "sous-agent lancé",
                     "api_server": "dialogue API ouvert", "peer": "dialogue entre agents ouvert",
                     "kanban": "session kanban ouverte"}
AGENT_NAME_RE = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")


def _ro_connect(path: str):
    """Ouverture SQLite en lecture seule stricte (jamais d'écriture, attente de verrou courte)."""
    import pathlib
    import sqlite3
    uri = pathlib.Path(os.path.abspath(path)).as_uri() + "?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=0.2, check_same_thread=False)
    conn.execute("PRAGMA query_only = 1")
    return conn


class ActivityMixin:
    """`activity_now` : qui travaille, qui délègue à qui, et le fil des 15 dernières minutes."""

    def op_activity_now(self, args):
        _keys(args)
        return self.cache.get("activity", self.ttl("activity"), self._activity)

    def _activity_cells(self) -> list[tuple[str, str]]:
        """(cellule, dossier de données) : les cellules configurées ; à défaut, celles trouvées dans cells_dir."""
        if self.cfg["cells"]:
            return [(c, cell_data_dir(self.cfg, c)) for c in sorted(self.cfg["cells"])]
        base = self.paths["cells_dir"]
        try:
            names = sorted(os.listdir(base))
        except OSError:
            return []
        out = []
        for name in names:
            data = os.path.join(base, name, "data")
            if name != "_shared" and CELL_NAME_RE.fullmatch(name) and os.path.isdir(data):
                out.append((name, data))
                if len(out) >= MAX_CELLS:
                    break
        return out

    @staticmethod
    def _ms(ts) -> int | None:
        try:
            return int(float(ts) * 1000) if ts is not None else None
        except (TypeError, ValueError):
            return None

    @staticmethod
    def _actor(name) -> str | None:
        return name if isinstance(name, str) and AGENT_NAME_RE.fullmatch(name) else None

    def _scan_sessions(self, db: str, now: float) -> dict | None:
        """Une seule ouverture par base et par cycle ; aucune lecture de message."""
        try:
            conn = _ro_connect(db)
        except Exception:
            return None
        try:
            last = conn.execute("SELECT max(coalesce(last_activity_at, started_at)) FROM sessions").fetchone()[0]
            rows = conn.execute(
                "SELECT id, source, parent_session_id, started_at, coalesce(last_activity_at, started_at), ended_at, "
                "origin_json FROM sessions WHERE coalesce(last_activity_at, started_at) > ? "
                "ORDER BY coalesce(last_activity_at, started_at) DESC LIMIT 200", (now - 900,)).fetchall()
            recent, local_parents = [], set()
            for sid, src, parent, started, act, ended, origin in rows:
                rec = {"id": sid, "source": src or "", "parent": parent, "started": started, "last": act,
                       "ended": ended, "active": ended is None and act is not None and now - act < 90,
                       "peer": None}
                if rec["active"] and src == "subagent" and parent:
                    if conn.execute("SELECT 1 FROM sessions WHERE id = ?", (parent,)).fetchone():
                        local_parents.add(parent)
                if rec["active"] and src in ("api_server", "peer") and origin:
                    try:
                        o = json.loads(origin)
                    except ValueError:
                        o = None
                    if isinstance(o, dict):
                        for k in ("peer_profile", "from_profile", "caller_profile", "peer", "user_name"):
                            if isinstance(o.get(k), str):
                                rec["peer"] = o[k]
                                break
                recent.append(rec)
            return {"last": last, "recent": recent, "local_parents": local_parents}
        except Exception:
            return None
        finally:
            conn.close()

    def _scan_kanban(self, db: str, now: float) -> dict | None:
        try:
            conn = _ro_connect(db)
        except Exception:
            return None
        try:
            tasks = conn.execute(
                "SELECT id, title, assignee, created_by, status, created_at, started_at, claim_expires, "
                "last_heartbeat_at FROM tasks WHERE status IN (?, ?, ?, ?) AND (created_at > ? OR claim_expires > ? "
                "OR last_heartbeat_at > ?) ORDER BY created_at DESC LIMIT 100",
                (*KANBAN_LIVE_STATUSES, now - 7 * 86400, now - 180, now - 180)).fetchall()
            events = conn.execute(
                "SELECT e.task_id, e.kind, e.payload, e.created_at, t.title, t.assignee, t.created_by "
                "FROM task_events e LEFT JOIN tasks t ON t.id = e.task_id "
                "WHERE e.created_at > ? AND e.kind != 'heartbeat' ORDER BY e.created_at DESC LIMIT 100",
                (now - 900,)).fetchall()
            # Exécutant d'origine (assigné à la création) : l'assigné courant bascule vers le demandeur en relecture.
            origin: dict = {}
            ids = list(dict.fromkeys([t[0] for t in tasks] + [e[0] for e in events]))[:200]
            if ids:
                marks = ",".join("?" * len(ids))
                for tid, payload in conn.execute(
                        f"SELECT task_id, payload FROM task_events WHERE kind = 'created' AND task_id IN ({marks})", ids):
                    try:
                        pl = json.loads(payload) if payload else {}
                    except ValueError:
                        pl = {}
                    if isinstance(pl, dict) and isinstance(pl.get("assignee"), str):
                        origin[tid] = pl["assignee"]
            return {"tasks": tasks, "events": events, "origin": origin}
        except Exception:
            return None
        finally:
            conn.close()

    def _activity(self) -> dict:
        now = self.now().timestamp()
        agents: dict = {}
        links: list = []
        feed: list = []
        owner: dict = {}       # id de session récente → clé d'agent
        pending: list = []     # sous-agents dont le parent n'est pas dans la même base
        peers: list = []
        for cell, data in self._activity_cells():
            profiles = []
            pdir = os.path.join(data, "profiles")
            try:
                for p in sorted(os.listdir(pdir)):
                    if PROFILE_RE.fullmatch(p) and p != "default" and os.path.isfile(os.path.join(pdir, p, "state.db")):
                        profiles.append((p, os.path.join(pdir, p, "state.db"), os.path.join(pdir, p, "ESTOP")))
            except OSError:
                pass
            if os.path.isfile(os.path.join(data, "state.db")):
                profiles.append(("default", os.path.join(data, "state.db"), os.path.join(data, "ESTOP")))
            for p, db, estop in profiles:
                key = f"{cell}/{p}"
                scan = self._scan_sessions(db, now)
                sleeping = os.path.lexists(estop)
                if scan is None:
                    agents[key] = {"state": "sleeping" if sleeping else "unknown", "since": None, "activeSessions": 0,
                                   "lastActivityAt": None, "currentTask": None}
                    continue
                active = [r for r in scan["recent"] if r["active"]]
                for r in scan["recent"]:
                    owner[r["id"]] = key
                if sleeping:
                    state = "sleeping"
                    try:
                        since = int(os.lstat(estop).st_mtime * 1000)
                    except OSError:
                        since = None
                elif active:
                    state, since = "working", self._ms(min(r["started"] for r in active))
                else:
                    state, since = "idle", self._ms(scan["last"])
                agents[key] = {"state": state, "since": since, "activeSessions": len(active),
                               "lastActivityAt": self._ms(scan["last"]), "currentTask": None}
                for r in scan["recent"]:
                    src = r["source"]
                    if r["active"] and src == "subagent" and r["parent"]:
                        if r["parent"] in scan["local_parents"]:
                            links.append(self._delegate_link(r, key, key))
                        else:
                            pending.append((r, key))
                    elif r["active"] and src in ("api_server", "peer") and r["peer"]:
                        peers.append((r, key, cell))
                    if src in SESSION_FEED_TEXT and r["started"] and now - r["started"] < 900:
                        feed.append({"ts": self._ms(r["started"]), "cell": cell, "actor": p, "target": None,
                                     "kind": "cron" if src == "cron" else ("delegate" if src == "subagent" else
                                                                         ("peer" if src in ("api_server", "peer")
                                                                          else "session")),
                                     "text": SESSION_FEED_TEXT[src]})
            kan = self._scan_kanban(os.path.join(data, "kanban.db"), now) \
                if os.path.isfile(os.path.join(data, "kanban.db")) else None
            if kan:
                self._kanban_activity(cell, kan, now, agents, links, feed)
        for r, key in pending:
            parent_key = owner.get(r["parent"])
            if parent_key:
                links.append(self._delegate_link(r, parent_key, key))
        known = {k.split("/", 1)[1]: k for k in agents}
        for r, key, cell in peers:
            src_key = f"{cell}/{r['peer']}" if f"{cell}/{r['peer']}" in agents else known.get(r["peer"])
            if src_key and src_key != key:
                links.append({"id": f"peer:{r['id']}", "from": src_key, "to": key, "kind": "peer",
                              "title": "dialogue entre agents", "status": "running", "since": self._ms(r["started"]),
                              "live": True})
        feed.sort(key=lambda f: f["ts"] or 0, reverse=True)
        links.sort(key=lambda l: (not l["live"], -(l["since"] or 0)))
        return {"asOf": ms(self.now()), "agents": agents, "links": links[:200], "feed": feed[:100]}

    def _delegate_link(self, r: dict, parent_key: str, child_key: str) -> dict:
        return {"id": f"delegate:{r['id']}", "from": parent_key, "to": child_key, "kind": "delegate",
                "title": "sous-agent", "status": "running", "since": self._ms(r["started"]), "live": True}

    def _kanban_activity(self, cell, kan, now, agents, links, feed):
        current: dict = {}
        origin = kan.get("origin") or {}
        titles: dict = {}
        for tid, title, assignee, created_by, status, created, started, claim_exp, hb in kan["tasks"]:
            live = bool((hb and now - hb < 180) or (claim_exp and claim_exp > now - 180))
            holder, requester = self._actor(assignee), self._actor(created_by)
            # Exécutant = assigné à la création (en relecture, l'assigné courant redevient le demandeur).
            worker = self._actor(origin.get(tid)) or holder
            if worker == requester and holder and holder != requester:
                worker = holder
            t = clean_line(title or "", 120)
            titles[tid] = t
            # Sens : demandeur → exécutant pendant le travail ; exécutant → demandeur quand il rend son travail.
            frm, to = (worker, requester) if status == "review" else (requester, worker)
            links.append({"id": f"kanban:{cell}:{tid}", "from": f"{cell}/{frm}" if frm else None,
                          "to": f"{cell}/{to}" if to else None, "kind": "kanban", "title": t,
                          "status": status, "since": self._ms(started or created), "live": live})
            # Tâche en cours : celui qui la tient maintenant (l'exécutant, ou le demandeur qui relit).
            if holder and live and status in ("running", "claimed", "in_progress", "review"):
                prev = current.get(holder)
                if not prev or (started or created or 0) > prev[0]:
                    current[holder] = (started or created or 0, {"id": tid, "title": t})
        for prof, (_, task) in current.items():
            key = f"{cell}/{prof}"
            if key in agents:
                agents[key]["currentTask"] = task
        for tid, kind, payload, created, title, assignee, created_by in kan["events"]:
            actor = self._actor(assignee)
            target = None
            if kind == "created":
                actor, target = self._actor(created_by), self._actor(assignee)
            elif kind in ("completed", "review_requested", "blocked", "gave_up", "crashed"):
                target = self._actor(created_by)  # le travailleur rend compte au demandeur
            elif kind in ("commented", "changes_requested", "review_reopened"):
                try:
                    pl = json.loads(payload) if payload else {}
                except ValueError:
                    pl = {}
                author = self._actor(pl.get("author")) if isinstance(pl, dict) else None
                actor = author or self._actor(created_by)
                # Destinataire : l'autre partie de la tâche (l'exécutant écrit au demandeur, et inversement).
                holder, requester = self._actor(assignee), self._actor(created_by)
                worker = self._actor(origin.get(tid)) or holder
                target = requester if actor in (holder, worker) and requester != actor else (worker if worker != actor else holder)
            if kind in ("review_requested", "blocked", "gave_up", "crashed"):
                # Le travailleur est l'exécutant d'origine (l'assigné courant a pu basculer vers le demandeur).
                actor = self._actor(origin.get(tid)) or actor
            elif kind == "completed":
                # Clôture par celui qui tient la tâche : l'exécutant, ou le demandeur qui valide après relecture.
                holder, worker = self._actor(assignee), self._actor(origin.get(tid))
                actor = holder or actor
                target = worker if worker and worker != actor else self._actor(created_by)
            if target == actor:
                target = None  # tâche que l'agent mène pour lui-même : pas de destinataire
            verb = KANBAN_EVENT_TEXT.get(kind, kind.replace("_", " "))
            feed.append({"ts": self._ms(created), "cell": cell, "actor": actor, "target": target,
                         "kind": clean_line(kind, 40),
                         "text": f"{verb} « {clean_line(title or tid, 120)} »"})
            # Échange en cours : un agent écrit à un autre sur une tâche dans les 3 dernières minutes.
            if (kind in ("commented", "changes_requested", "review_requested", "completed")
                    and actor and target and actor != target and created and now - created < 180):
                lid = f"talk:{cell}:{tid}:{actor}>{target}"
                if not any(l["id"] == lid for l in links):
                    topic = titles.get(tid) or clean_line(title or tid, 100)
                    links.append({"id": lid, "from": f"{cell}/{actor}", "to": f"{cell}/{target}", "kind": "peer",
                                  "title": clean_line(f"échange sur « {topic} »", 140),
                                  "status": clean_line(kind, 40), "since": self._ms(created), "live": True})


class Hostd(FilesMixin, StorageMixin, ProfilesMixin, ActivityMixin):
    def __init__(self, cfg: dict, *, now=None, sleep=time.sleep, http_post=None, force_mini_yaml=False):
        self.cfg = cfg
        self.paths = cfg["paths"]
        self.features = frozenset(cfg["features"])
        self.now = now or (lambda: datetime.now(timezone.utc))
        self.sleep = sleep
        self.http_post = http_post or self._http_post
        self.force_mini_yaml = force_mini_yaml
        self.cache = TTLCache()
        self.audit = AuditLog(cfg["log_path"])
        self.sem = threading.BoundedSemaphore(cfg["max_concurrent"])
        self.write_lock = threading.Lock()
        self._cpu_prev = None
        self._cpu_lock = threading.Lock()
        self._notify_times: list[float] | None = None
        self._downloads: dict[str, dict] = {}  # téléchargements en cours : fichier contrôlé, taille figée
        self._downloads_lock = threading.Lock()
        self.upload_sem = threading.BoundedSemaphore(cfg["fs"]["max_concurrent_uploads"])
        self._storage_lock = threading.Lock()
        self._storage_data = None
        self._storage_mono = 0.0
        self._storage_running = False
        self.child_env = {"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
                          "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8", "HOME": "/root",
                          "SYSTEMD_COLORS": "0", "SYSTEMD_PAGER": ""}
        self.ops = {
            # cœur (toujours actif)
            "capabilities": self.op_capabilities,
            "health": self.op_health,
            "containers": self.op_containers,
            "services": self.op_services,
            "logs": self.op_logs,
            "container_action": self.op_container_action,
            "org_read": self.op_org_read,
            "org_write": self.op_org_write,
            "profile_backup": self.op_profile_backup,
            "profile_set_bot_token": self.op_profile_set_bot_token,
            "profile_sleep": self.op_profile_sleep,
            "activity_now": self.op_activity_now,
            # fonction « notify »
            "notify": self.op_notify,
            # fonction « files » : explorateur et corbeille
            "fs_zones": self.op_fs_zones,
            "fs_list": self.op_fs_list,
            "fs_read": self.op_fs_read,
            "fs_write_text": self.op_fs_write_text,
            "fs_mkdir": self.op_fs_mkdir,
            "fs_rename": self.op_fs_rename,
            "fs_move": self.op_fs_move,
            "fs_upload": self.op_fs_upload,
            "fs_download": self.op_fs_download,
            "fs_trash": self.op_fs_trash,
            "trash_list": self.op_trash_list,
            "trash_restore": self.op_trash_restore,
            "trash_empty": self.op_trash_empty,
            # fonction « storage »
            "storage": self.op_storage,
            "cleanup_preview": self.op_cleanup_preview,
            "cleanup_run": self.op_cleanup_run,
        }
        missing = set(OP_FEATURE) - set(self.ops)
        if missing:  # pragma: no cover - garde-fou de cohérence du catalogue
            raise RuntimeError(f"opérations sans implémentation : {sorted(missing)}")

    # ---- sous-processus --------------------------------------------------------------------

    def run(self, argv: list[str], timeout: float) -> subprocess.CompletedProcess:
        if not isinstance(argv, list) or not argv or not all(isinstance(a, str) for a in argv):
            raise HostdError("internal_error", "commande mal formée")
        try:
            return subprocess.run(argv, capture_output=True, text=True, encoding="utf-8", errors="replace",
                                  timeout=timeout, check=False, stdin=subprocess.DEVNULL, env=self.child_env)
        except FileNotFoundError:
            raise HostdError("unavailable", f"commande absente : {os.path.basename(argv[0])}") from None
        except subprocess.TimeoutExpired:
            raise HostdError("timeout", f"délai dépassé pour {os.path.basename(argv[0])}") from None

    def run_ok(self, argv, timeout) -> str:
        cp = self.run(argv, timeout)
        if cp.returncode != 0:
            tail = (cp.stderr or cp.stdout or "").strip().splitlines()
            err = clean_line(tail[-1], 300) if tail else ""
            raise HostdError("command_failed", f"{os.path.basename(argv[0])} a échoué (code {cp.returncode})"
                             + (f" : {err}" if err else ""))
        return cp.stdout or ""

    def ttl(self, name):
        return self.cfg["cache_ttl_s"].get(name, 0)

    # ---- dispatch ------------------------------------------------------------------------

    def _envelope(self, raw: bytes, ctx: dict) -> None:
        """Contrôle l'enveloppe {op, args, actor, request_id} ; remplit ctx au fil de la validation."""
        if len(raw) > self.cfg["max_upload_line_bytes"] or (
                len(raw) > self.cfg["max_request_bytes"] and not _LARGE_OP_RE.search(raw[:4096])):
            raise HostdError("request_too_large", "requête trop volumineuse")
        try:
            req = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise HostdError("bad_request", "JSON invalide") from None
        if not isinstance(req, dict):
            raise HostdError("bad_request", "la requête doit être un objet JSON")
        if set(req) - {"op", "args", "actor", "request_id"}:
            raise HostdError("bad_request", "champ(s) inconnu(s) dans la requête")
        rid = req.get("request_id")
        if rid is None:
            rid = uuid.uuid4().hex
        elif not isinstance(rid, str) or not REQUEST_ID_RE.fullmatch(rid):
            raise HostdError("bad_request", "request_id invalide")
        ctx["rid"] = rid
        actor = req.get("actor", "inconnu")
        if not isinstance(actor, str) or not ACTOR_RE.fullmatch(actor):
            raise HostdError("bad_request", "actor invalide")
        ctx["actor"] = actor
        op = req.get("op")
        if not isinstance(op, str) or not OP_RE.fullmatch(op):
            raise HostdError("bad_request", "op invalide")
        ctx["op"] = op
        ctx["args"] = req.get("args", {})
        # 64 Ko par requête ; l'envoi (morceaux de 8 Mo en base64) et l'éditeur de texte ont droit à 12 Mo
        if op not in LARGE_OPS and len(raw) > self.cfg["max_request_bytes"]:
            raise HostdError("request_too_large", "requête trop volumineuse")
        if op not in self.ops:
            raise HostdError("unknown_op", f"opération inconnue : {op}")
        feature = OP_FEATURE.get(op)
        if feature is not None and feature not in self.features:
            raise HostdError("disabled", f"fonction désactivée sur ce serveur : {feature}")
        if not isinstance(ctx["args"], dict):
            raise HostdError("invalid_args", "args doit être un objet")

    def _journal(self, ctx: dict, ok: bool, error, t0: float, peer, **extra) -> None:
        entry = {"ts": self.now().strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z", "request_id": ctx["rid"],
                 "actor": ctx["actor"], "op": ctx["op"], "args": sanitize_args(ctx["op"], ctx["args"]), "ok": ok,
                 "duration_ms": round((time.monotonic() - t0) * 1000, 1), "error": error, **extra}
        if peer:
            entry["peer"] = peer
        self.audit.write(entry)

    def error_response(self, code: str, message: str, peer=None) -> bytes:
        ctx = {"rid": None, "actor": None, "op": None, "args": None}
        self._journal(ctx, False, code, time.monotonic(), peer)
        return (json.dumps({"ok": False, "error": code, "message": message}, ensure_ascii=False) + "\n").encode()

    def handle_connection(self, raw: bytes, peer: dict | None = None) -> bytes:
        """Traite la ligne de requête d'une connexion et renvoie la réponse (une ligne JSON)."""
        t0 = time.monotonic()
        ctx = {"rid": None, "actor": None, "op": None, "args": None}
        resp: dict
        try:
            self._envelope(raw, ctx)
            op, args = ctx["op"], ctx["args"]
            if not self.sem.acquire(timeout=2):
                raise HostdError("busy", "trop de requêtes simultanées")
            try:
                data = self.ops[op](args)
            finally:
                self.sem.release()
            resp = {"ok": True, "data": data}
            line = self._encode(resp, ctx)  # dans le filet : une valeur sans forme JSON donne une erreur lisible
        except HostdError as exc:
            resp = {"ok": False, "error": exc.code, "message": mask_secrets(exc.message), **exc.extra}
            line = self._encode(resp, ctx)
        except Exception as exc:
            resp = {"ok": False, "error": "internal_error", "message": "erreur interne"}
            line = self._encode(resp, ctx)
            print(f"cockpit-hostd: erreur interne {type(exc).__name__}", file=sys.stderr)
        self._journal(ctx, resp["ok"], None if resp["ok"] else resp.get("error"), t0, peer)
        return line

    @staticmethod
    def _encode(resp: dict, ctx: dict) -> bytes:
        if ctx["rid"]:
            resp["request_id"] = ctx["rid"]
        return (json.dumps(resp, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode()

    def handle_raw(self, raw: bytes, peer: dict | None = None) -> bytes:
        """Requête sans socket : utilisée par les tests."""
        return self.handle_connection(raw, peer)

    # ---- capacités -------------------------------------------------------------------------

    def op_capabilities(self, args):
        _keys(args)
        return {"version": VERSION, "edition": EDITION, "features": sorted(self.features),
                "telegram": "notify" in self.features and self._telegram_creds() is not None,
                "cells": sorted(self.cfg["cells"])}

    # ---- health ----------------------------------------------------------------------------

    def _proc(self, name):
        return os.path.join(self.paths["proc"], name)

    def _cpu_sample(self):
        with open(self._proc("stat"), encoding="ascii") as fh:
            first = fh.readline().split()
        if not first or first[0] != "cpu":
            raise HostdError("io_error", "format /proc/stat inattendu")
        vals = [int(x) for x in first[1:]] + [0] * 8
        user, nice, system, idle, iowait, irq, softirq, steal = vals[:8]
        total = user + nice + system + idle + iowait + irq + softirq + steal
        return time.monotonic(), total, idle + iowait, steal

    def _cpu(self):
        with self._cpu_lock:
            prev = self._cpu_prev
            cur = self._cpu_sample()
            if prev is None or not 0.2 <= cur[0] - prev[0] <= 120 or cur[1] <= prev[1]:
                prev = cur
                self.sleep(0.5)
                cur = self._cpu_sample()
            self._cpu_prev = cur
        dt = cur[1] - prev[1]
        if dt <= 0:
            return None, None
        cpu = 100.0 * (1 - (cur[2] - prev[2]) / dt)
        steal = 100.0 * (cur[3] - prev[3]) / dt
        return round(max(0.0, min(100.0, cpu)), 1), round(max(0.0, min(100.0, steal)), 2)

    def _disk(self):
        path = self.paths["disk"]
        if hasattr(os, "statvfs"):
            st = os.statvfs(path)
            used = (st.f_blocks - st.f_bfree) * st.f_frsize
            avail = st.f_bavail * st.f_frsize
        else:
            du = shutil.disk_usage(path)
            used, avail = du.used, du.free
        return round(100.0 * used / (used + avail), 1) if used + avail else None

    def _health(self):
        mem = {}
        with open(self._proc("meminfo"), encoding="ascii") as fh:
            for line in fh:
                k, _, v = line.partition(":")
                parts = v.split()
                if parts:
                    mem[k.strip()] = int(parts[0])  # kB
        with open(self._proc("loadavg"), encoding="ascii") as fh:
            la = fh.read().split()
        with open(self._proc("uptime"), encoding="ascii") as fh:
            up = float(fh.read().split()[0])
        cpu, steal = self._cpu()
        disk = self.cache.get("disk", self.ttl("disk"), self._disk)
        return {
            "cpuPct": cpu,
            "memTotalMb": mem.get("MemTotal", 0) // 1024,
            "memAvailableMb": mem.get("MemAvailable", 0) // 1024,
            "swapUsedMb": max(0, mem.get("SwapTotal", 0) - mem.get("SwapFree", 0)) // 1024,
            "load1": float(la[0]), "load5": float(la[1]), "load15": float(la[2]),
            "diskPct": disk,
            "stealPct": steal,
            "uptimeS": int(up),
            "asOf": ms(self.now()),
        }

    def op_health(self, args):
        _keys(args)
        try:
            return self.cache.get("health", self.ttl("health"), self._health)
        except (OSError, ValueError, IndexError) as exc:
            raise HostdError("io_error", f"lecture de /proc impossible ({type(exc).__name__})") from None

    # ---- conteneurs ------------------------------------------------------------------------

    def allowed_actions(self, name: str) -> list[str]:
        prot = self.cfg["containers"]["protected"]
        if any(p in name for p in prot):
            return []
        return [a for a in ACTIONS if a in self.cfg["containers"]["actionable"].get(name, [])]

    def _containers(self):
        ps = self.run_ok(["docker", "ps", "-a", "--no-trunc", "--format", "{{json .}}"], 10)
        stats = {}
        try:
            out = self.run_ok(["docker", "stats", "--no-stream", "--format", "{{json .}}"], 15)
            for line in out.splitlines():
                try:
                    s = json.loads(line)
                except ValueError:
                    continue
                name = s.get("Name")
                if isinstance(name, str):
                    use, _, lim = (s.get("MemUsage") or "").partition("/")
                    stats[name] = {"cpuPct": parse_pct(s.get("CPUPerc", "")), "memMb": parse_size_mb(use),
                                   "memLimitMb": parse_size_mb(lim)}
        except HostdError:
            stats = {}
        result = []
        for line in ps.splitlines():
            try:
                c = json.loads(line)
            except ValueError:
                continue
            name = (c.get("Names") or "").split(",")[0]
            if not name:
                continue
            text = c.get("Status") or ""
            health = "none"
            m = re.search(r"\((healthy|unhealthy|health: starting)\)", text)
            if m:
                health = "starting" if "starting" in m.group(1) else m.group(1)
            st = stats.get(name, {})
            result.append({
                "name": name,
                "status": c.get("State") or ("running" if text.startswith("Up") else "unknown"),
                "statusText": clean_line(text, 200),
                "health": health,
                "image": clean_line(c.get("Image") or "", 200),
                "cpuPct": st.get("cpuPct"),
                "memMb": st.get("memMb"),
                "memLimitMb": st.get("memLimitMb"),
                "actions": self.allowed_actions(name),
            })
        result.sort(key=lambda x: x["name"])
        return result

    def op_containers(self, args):
        _keys(args)
        return self.cache.get("containers", self.ttl("containers"), self._containers)

    def op_container_action(self, args):
        _keys(args, required=("name", "action"))
        name = _pattern(args, "name", CONTAINER_RE, "nom de conteneur")
        action = args["action"]
        if action not in ACTIONS:
            raise HostdError("invalid_args", "action doit être start, stop ou restart")
        if action not in self.allowed_actions(name):
            raise HostdError("not_allowed", f"action {action} non autorisée pour {name}")
        self.run_ok(["docker", action, name], 120)
        self.cache.invalidate("containers")
        verbe = {"start": "démarré", "stop": "arrêté", "restart": "redémarré"}[action]
        return {"message": f"conteneur {name} {verbe}"}

    # ---- services --------------------------------------------------------------------------

    @staticmethod
    def _parse_show(out: str) -> dict:
        props = {}
        for line in out.splitlines():
            k, sep, v = line.partition("=")
            if sep:
                props[k.strip()] = v.strip()
        return props

    @staticmethod
    def _systemd_ts(value: str | None) -> str | None:
        """« Tue 2026-10-20 10:00:00 UTC » → ISO UTC ; vide ou n/a → None."""
        if not value or value in ("n/a", "0"):
            return None
        m = re.search(r"(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.\d+)? UTC", value)
        return f"{m.group(1)}T{m.group(2)}Z" if m else None

    def _services(self):
        out = []
        for unit in self.cfg["services"]["readable"]:
            try:
                props = self._parse_show(self.run_ok(
                    ["systemctl", "show", "--timestamp=utc", "-p", "LoadState", "-p", "ActiveState",
                     "-p", "SubState", "-p", "ActiveEnterTimestamp", "--", unit], 10))
            except HostdError:
                out.append({"name": unit, "active": False, "state": "unknown", "subState": None, "since": None})
                continue
            state = props.get("ActiveState") or "unknown"
            if props.get("LoadState") == "not-found":
                state = "not-found"
            out.append({"name": unit, "active": state == "active", "state": state,
                        "subState": props.get("SubState") or None,
                        "since": self._systemd_ts(props.get("ActiveEnterTimestamp")) if state == "active" else None})
        return out

    def op_services(self, args):
        _keys(args)
        return self.cache.get("services", self.ttl("services"), self._services)

    # ---- journaux --------------------------------------------------------------------------

    def op_logs(self, args):
        _keys(args, required=("unit",), optional=("lines",))
        unit = args["unit"]
        if not isinstance(unit, str) or unit not in self.cfg["logs"]["units"]:
            raise HostdError("not_allowed", "unité non autorisée")
        n = _int(args, "lines", 1, self.cfg["logs"]["max_lines"], 100)
        out = self.run_ok(["journalctl", "-u", unit, "-n", str(n), "--no-pager", "-o", "short-iso"], 15)
        lines = [clean_line(x) for x in out.splitlines()][-n:]
        return {"unit": unit, "lines": lines, "asOf": ms(self.now())}

    # ---- corbeille (outil commun) ----------------------------------------------------------

    def trash(self, path: str) -> None:
        """Met un élément à la corbeille (`trash`, sinon `trash-put`). Jamais d'effacement : sans corbeille,
        l'élément reste en place et l'opération échoue."""
        for binary in (self.paths["trash_bin"], self.paths["trash_put_bin"]):
            try:
                cp = self.run([binary, path], 60)
            except HostdError:
                continue
            if cp.returncode == 0 and not os.path.lexists(path):
                return
        raise HostdError("unavailable", "corbeille indisponible")

    # ---- notification Telegram -------------------------------------------------------------

    @staticmethod
    def _read_env(path: str | None) -> dict:
        if not path:
            return {}
        try:
            raw = read_small_file(path, 16384).decode("utf-8", errors="replace")
        except (OSError, HostdError):
            return {}
        env = {}
        for line in raw.splitlines():
            s = line.strip()
            if not s or s.startswith("#"):
                continue
            if s.startswith("export "):
                s = s[7:].lstrip()
            k, sep, v = s.partition("=")
            if not sep:
                continue
            v = v.strip()
            if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
                v = v[1:-1]
            env[k.strip()] = v
        return env

    def _telegram_creds(self):
        """(jeton, chat) lus dans paths.telegram_env ; clés TELEGRAM_ALERT_* acceptées en repli. Jamais exposés."""
        env = self._read_env(self.paths.get("telegram_env"))
        for tk, ck in (("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"),
                       ("TELEGRAM_ALERT_BOT_TOKEN", "TELEGRAM_ALERT_CHAT_ID")):
            token, chat = env.get(tk, ""), env.get(ck, "")
            if re.fullmatch(r"\d{3,15}:[A-Za-z0-9_-]{20,}", token) and re.fullmatch(r"-?\d{1,20}", chat):
                return token, chat
        return None

    def _rate_file(self):
        d = self.paths.get("state_dir")
        return os.path.join(d, "notify-rate.json") if d else None

    def _load_notify_times(self):
        if self._notify_times is None:
            self._notify_times = []
            p = self._rate_file()
            try:
                if p and os.path.exists(p):
                    data = json.loads(read_small_file(p, 65536))
                    self._notify_times = [float(x) for x in data if isinstance(x, (int, float))]
            except (OSError, ValueError, HostdError):
                self._notify_times = []
        return self._notify_times

    def _save_notify_times(self):
        p = self._rate_file()
        if not p or not os.path.isdir(os.path.dirname(p)):
            return
        try:
            atomic_write(p, json.dumps(self._notify_times).encode(), 0o600, 0, 0)
        except (OSError, HostdError):
            pass

    @staticmethod
    def _http_post(url: str, data: bytes, timeout: float) -> tuple[int, bytes]:
        req = urllib.request.Request(url, data=data, method="POST",
                                     headers={"Content-Type": "application/x-www-form-urlencoded",
                                              "User-Agent": f"cockpit-hostd/{VERSION}"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.status, resp.read(65536)
        except urllib.error.HTTPError as exc:
            return exc.code, exc.read(65536) if exc.fp else b""

    def op_notify(self, args):
        _keys(args, required=("text",))
        text = _text(args, "text", 1000, multiline=True, allow_empty=False)
        creds = self._telegram_creds()
        if not creds:
            raise HostdError("unavailable", "identifiants Telegram introuvables (paths.telegram_env)")
        token, chat = creds
        now = self.now().timestamp()
        with self.write_lock:
            times = [t for t in self._load_notify_times() if now - t < 3600]
            if len(times) >= self.cfg["notify"]["max_per_hour"]:
                self._notify_times = times
                raise HostdError("rate_limited", f"limite de {self.cfg['notify']['max_per_hour']} messages par heure atteinte")
            times.append(now)
            self._notify_times = times
            self._save_notify_times()
        url = f"{self.cfg['notify']['api_base'].rstrip('/')}/bot{token}/sendMessage"
        body = urllib.parse.urlencode({"chat_id": chat, "text": f"[Cockpit] {text}",
                                       "disable_web_page_preview": "true"}).encode()
        try:
            status, payload = self.http_post(url, body, self.cfg["notify"]["timeout_s"])
        except Exception as exc:  # le message d'exception pourrait contenir l'URL : on ne garde que le type
            raise HostdError("telegram_error", f"envoi Telegram impossible ({type(exc).__name__})") from None
        try:
            resp = json.loads(payload.decode("utf-8", errors="replace") or "{}")
        except ValueError:
            resp = {}
        if status != 200 or not resp.get("ok"):
            desc = resp.get("description") if isinstance(resp.get("description"), str) else ""
            raise HostdError("telegram_error", f"Telegram a refusé le message (HTTP {status})"
                             + (f" : {clean_line(desc.replace(token, '***'), 200)}" if desc else ""))
        return {"message": "message envoyé sur Telegram"}

    # ---- organisation ----------------------------------------------------------------------

    def op_org_read(self, args):
        _keys(args)
        path = self.paths["org_file"]
        try:
            raw = read_small_file(path, 262144)
        except FileNotFoundError:
            raise HostdError("not_found", "organisation.yaml introuvable") from None
        except OSError as exc:
            raise HostdError("io_error", f"lecture impossible ({type(exc).__name__})") from None
        sha = hashlib.sha256(raw).hexdigest()
        try:
            doc, _ = yaml_load(raw.decode("utf-8"), self.force_mini_yaml)
        except (UnicodeDecodeError, MiniYamlError) as exc:
            raise HostdError("invalid_org", f"organisation.yaml illisible : {exc}", sha256=sha) from None
        if not json_safe(doc):
            raise HostdError("invalid_org", "organisation.yaml illisible : " + NOT_JSON_MESSAGE, sha256=sha)
        return {"org": doc, "sha256": sha, "path": path}

    _PREV_RE = re.compile(r"organisation\.yaml\.prev-\d{8}T\d{6}Z(?:-\d+)?")

    def op_org_write(self, args):
        _keys(args, required=("content", "expected_sha256"))
        content = args["content"]
        if not isinstance(content, str) or not content.strip():
            raise HostdError("invalid_args", "content doit être un texte non vide")
        if "\x00" in content:
            raise HostdError("invalid_args", "content contient un caractère nul")
        data = content.encode("utf-8")
        if len(data) > 262144:
            raise HostdError("invalid_args", "content dépasse 256 Ko")
        expected = _pattern(args, "expected_sha256", SHA256_RE, "expected_sha256")
        try:
            doc, parser = yaml_load(content, self.force_mini_yaml)
        except MiniYamlError as exc:
            raise HostdError("invalid_org", f"YAML invalide : {exc}") from None
        errors = validate_org(doc)
        if errors:
            raise HostdError("invalid_org", "organisation invalide : " + " ; ".join(errors[:20]), errors=errors[:50])
        path = self.paths["org_file"]
        directory = os.path.dirname(path)
        if not os.path.isdir(directory):
            raise HostdError("unavailable", "dossier de l'organisation introuvable")
        with self.write_lock:
            try:
                current = read_small_file(path, 262144)
            except FileNotFoundError:
                current = None
            cur_sha = hashlib.sha256(current or b"").hexdigest()
            if not hmac.compare_digest(cur_sha, expected):
                raise HostdError("conflict", "organisation.yaml a changé depuis la lecture", current_sha256=cur_sha)
            prev_name = None
            if current is not None:
                stamp = self.now().strftime("%Y%m%dT%H%M%SZ")
                prev_name = f"organisation.yaml.prev-{stamp}"
                k = 2
                while os.path.lexists(os.path.join(directory, prev_name)):
                    prev_name = f"organisation.yaml.prev-{stamp}-{k}"
                    k += 1
                atomic_write(os.path.join(directory, prev_name), current, 0o644, 0, 0)
            atomic_write(path, data, 0o644, 0, 0)
            pruned = self._prune_prev(directory)
        return {"message": "organisation enregistrée", "sha256": hashlib.sha256(data).hexdigest(),
                "previous": prev_name, "pruned": pruned, "parser": parser}

    def _prune_prev(self, directory) -> int:
        keep = self.cfg["org"]["keep_prev"]
        prevs = sorted(n for n in os.listdir(directory) if self._PREV_RE.fullmatch(n))
        n = 0
        for name in prevs[:-keep] if len(prevs) > keep else []:
            try:
                self.trash(os.path.join(directory, name))
                n += 1
            except (HostdError, OSError):
                break  # corbeille indisponible : on garde les anciennes versions plutôt que d'effacer
        return n


# --------------------------------------------------------------------------------------------
# Serveur socket unix
# --------------------------------------------------------------------------------------------

class RequestTooLarge(Exception):
    pass


def read_request_line(rfile, max_bytes: int, upload_max: int) -> bytes:
    """Lit la première ligne. Au-delà de max_bytes, seule une requête de LARGE_OPS (op placée avant args)
    peut aller jusqu'à upload_max."""
    line = rfile.readline(max_bytes + 1)
    if len(line) > max_bytes and not line.endswith(b"\n"):
        if not _LARGE_OP_RE.search(line[:4096]):
            raise RequestTooLarge()
        line += rfile.readline(upload_max - len(line) + 1)
        if len(line) > upload_max and not line.endswith(b"\n"):
            raise RequestTooLarge()
    return line.rstrip(b"\r\n")


def peer_credentials(sock: socket.socket) -> dict | None:
    if not hasattr(socket, "SO_PEERCRED"):
        return None
    try:
        pid, uid, gid = struct.unpack("3i", sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED,
                                                           struct.calcsize("3i")))
        return {"pid": pid, "uid": uid, "gid": gid}
    except OSError:
        return None


def make_server(hostd: Hostd, socket_path: str):
    """Crée le serveur (Linux uniquement : AF_UNIX requis)."""
    import socketserver

    if not hasattr(socket, "AF_UNIX"):
        raise RuntimeError("AF_UNIX indisponible sur cette plateforme")

    cfg = hostd.cfg

    class Handler(socketserver.BaseRequestHandler):
        def handle(self):
            sock = self.request
            sock.settimeout(cfg["request_timeout_s"])
            peer = peer_credentials(sock)
            rfile = sock.makefile("rb")
            try:
                try:
                    raw = read_request_line(rfile, cfg["max_request_bytes"], cfg["max_upload_line_bytes"])
                except RequestTooLarge:
                    resp = hostd.error_response("request_too_large", "requête trop volumineuse", peer)
                except (socket.timeout, OSError):
                    return
                else:
                    resp = hostd.handle_connection(raw, peer)
                if resp:
                    try:
                        sock.sendall(resp)
                    except OSError:
                        pass
            finally:
                rfile.close()

    class Server(socketserver.ThreadingUnixStreamServer):
        daemon_threads = True
        request_queue_size = 32

    return Server(socket_path, Handler)


def prepare_socket(socket_path: str, gid: int) -> None:
    d = os.path.dirname(socket_path)
    os.makedirs(d, mode=0o750, exist_ok=True)
    os.chmod(d, 0o750)
    if is_root():
        os.chown(d, 0, gid)
    if os.path.lexists(socket_path):
        if not stat.S_ISSOCK(os.lstat(socket_path).st_mode):
            raise RuntimeError(f"{socket_path} existe et n'est pas un socket")
        os.unlink(socket_path)  # socket orphelin d'une exécution précédente


def serve(cfg: dict) -> int:
    import signal

    hostd = Hostd(cfg)
    path = cfg["socket_path"]
    prepare_socket(path, cfg["socket_gid"])
    old = os.umask(0o117)
    try:
        server = make_server(hostd, path)
    finally:
        os.umask(old)
    os.chmod(path, 0o660)
    if is_root():
        os.chown(path, 0, cfg["socket_gid"])

    def stop(_sig, _frm):
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    print(f"cockpit-hostd {VERSION} : écoute sur {path}", file=sys.stderr, flush=True)
    try:
        server.serve_forever(poll_interval=1.0)
    finally:
        server.server_close()
        if os.path.lexists(path) and stat.S_ISSOCK(os.lstat(path).st_mode):
            os.unlink(path)
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="cockpit_hostd", description="Démon hôte du cockpit Hermes")
    ap.add_argument("--config", help="chemin de config.json (défaut : $COCKPIT_HOSTD_CONFIG ou /etc/cockpit-hostd/config.json)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("serve", help="lance le démon")
    v = sub.add_parser("validate-org", help="valide un organisation.yaml")
    v.add_argument("path")
    v.add_argument("--mini", action="store_true", help="force le mini-parseur YAML")
    sub.add_parser("check-config", help="valide la configuration")
    a = ap.parse_args(argv)
    if a.cmd == "validate-org":
        with open(a.path, "rb") as fh:
            raw = fh.read()
        try:
            doc, parser = yaml_load(raw.decode("utf-8"), a.mini)
        except MiniYamlError as exc:
            print(f"YAML invalide : {exc}")
            return 1
        errors = validate_org(doc)
        print(json.dumps({"valid": not errors, "errors": errors, "parser": parser,
                          "sha256": hashlib.sha256(raw).hexdigest()}, ensure_ascii=False, indent=2))
        return 0 if not errors else 1
    try:
        cfg = load_config(a.config)
    except ConfigError as exc:
        print(f"configuration invalide : {exc}", file=sys.stderr)
        return 2
    if a.cmd == "check-config":
        print("configuration valide")
        return 0
    return serve(cfg)


if __name__ == "__main__":
    sys.exit(main())
