#!/usr/bin/env python3
"""Analyse en lecture seule du serveur cible. Sortie : un JSON sur stdout (aucune valeur secrète).

Usage : sudo python3 analyse.py [--pretty]
Rien n'est modifié : uniquement des lectures de fichiers système et des commandes d'inspection.
"""
import glob
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import sys

TIMEOUT = 20


def run(cmd, timeout=TIMEOUT):
    """Commande d'inspection ; renvoie (code, stdout) sans jamais lever."""
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return p.returncode, p.stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return 127, ""


def read(path, default=""):
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            return fh.read().strip()
    except OSError:
        return default


def env_keys(path):
    """Noms des variables d'un fichier .env, jamais les valeurs."""
    keys = []
    for line in read(path).splitlines():
        m = re.match(r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=", line)
        if m:
            keys.append(m.group(1))
    return keys


def env_value_public(path, key):
    """Valeur d'une variable NON secrète (ex. TRAEFIK_HOST). Refuse tout nom qui ressemble à un secret."""
    if re.search(r"(KEY|TOKEN|SECRET|PASS|PWD|AUTH)", key, re.I):
        return None
    for line in read(path).splitlines():
        m = re.match(rf"^\s*{re.escape(key)}\s*=\s*(.*)$", line)
        if m:
            return m.group(1).strip().strip("'\"")
    return None


def system():
    osr = {}
    for line in read("/etc/os-release").splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            osr[k] = v.strip('"')
    mem = {}
    for line in read("/proc/meminfo").splitlines():
        k, _, rest = line.partition(":")
        mem[k] = int(rest.split()[0]) // 1024 if rest.split() else 0
    du = shutil.disk_usage("/")
    load = read("/proc/loadavg").split()[:3]
    return {
        "os_id": osr.get("ID"),
        "os_version": osr.get("VERSION_ID"),
        "os_pretty": osr.get("PRETTY_NAME"),
        "kernel": platform.release(),
        "arch": platform.machine(),
        "cpus": os.cpu_count(),
        "mem_total_mb": mem.get("MemTotal"),
        "mem_available_mb": mem.get("MemAvailable"),
        "swap_total_mb": mem.get("SwapTotal"),
        "disk_total_gb": round(du.total / 1e9, 1),
        "disk_free_gb": round(du.free / 1e9, 1),
        "disk_used_pct": round(100 * du.used / du.total),
        "load": load,
        "hostname": socket.gethostname(),
        "python": platform.python_version(),
        "systemd": os.path.isdir("/run/systemd/system"),
        "timezone": read("/etc/timezone") or os.path.realpath("/etc/localtime").split("zoneinfo/")[-1],
    }


def public_ip():
    code, out = run(["ip", "-4", "route", "get", "1.1.1.1"])
    m = re.search(r"\bsrc (\d+\.\d+\.\d+\.\d+)", out)
    return m.group(1) if code == 0 and m else None


def is_private(ip):
    import ipaddress
    try:
        return ipaddress.ip_address(ip).is_private if ip else None
    except ValueError:
        return None


def ipv6_global():
    """Le serveur a-t-il une IPv6 publique ? (un enregistrement AAAA erroné fait échouer Let's Encrypt)."""
    code, out = run(["ip", "-6", "addr", "show", "scope", "global"])
    return code == 0 and "inet6" in out


def reverse_dns(ip):
    if not ip:
        return None
    try:
        socket.setdefaulttimeout(5)
        return socket.gethostbyaddr(ip)[0]
    except (OSError, socket.herror):
        return None


def docker_info():
    if not shutil.which("docker"):
        return {"installed": False}
    code, ver = run(["docker", "version", "--format", "{{.Server.Version}}"])
    if code != 0:
        return {"installed": True, "running": False}
    _, comp = run(["docker", "compose", "version", "--short"])
    daemon = {}
    try:
        daemon = json.loads(read("/etc/docker/daemon.json") or "{}")
    except ValueError:
        daemon = {"_invalid": True}
    _, ps = run(["docker", "ps", "-a", "--format", "{{json .}}"])
    containers = []
    for line in ps.splitlines():
        try:
            c = json.loads(line)
        except ValueError:
            continue
        containers.append({
            "name": c.get("Names"),
            "image": c.get("Image"),
            "state": c.get("State"),
            "status": c.get("Status"),
            "ports": c.get("Ports"),
        })
    details = {}
    if containers:
        _, raw = run(["docker", "inspect"] + [c["name"] for c in containers], timeout=40)
        try:
            for d in json.loads(raw or "[]"):
                name = d["Name"].lstrip("/")
                labels = d.get("Config", {}).get("Labels") or {}
                details[name] = {
                    "compose_project": labels.get("com.docker.compose.project"),
                    "compose_dir": labels.get("com.docker.compose.project.working_dir"),
                    "network_mode": d.get("HostConfig", {}).get("NetworkMode"),
                    "networks": sorted((d.get("NetworkSettings", {}).get("Networks") or {}).keys()),
                    "docker_sock": any("docker.sock" in (m.get("Source") or "") for m in d.get("Mounts", [])),
                    "privileged": bool(d.get("HostConfig", {}).get("Privileged")),
                    "user": d.get("Config", {}).get("User") or "",
                    "mounts": [m.get("Destination") for m in d.get("Mounts", [])],
                    "traefik_labels": sorted(k for k in labels if k.startswith("traefik.")),
                    "env_keys": sorted({e.split("=", 1)[0] for e in (d.get("Config", {}).get("Env") or [])}),
                }
        except (ValueError, KeyError):
            pass
    for c in containers:
        c.update(details.get(c["name"], {}))
    _, nets = run(["docker", "network", "ls", "--format", "{{.Name}}|{{.Driver}}|{{.Internal}}"])
    networks = []
    for line in nets.splitlines():
        n, d, i = (line.split("|") + ["", ""])[:3]
        networks.append({"name": n, "driver": d, "internal": i == "true"})
    return {
        "installed": True,
        "running": True,
        "version": ver,
        "compose": comp or None,
        "daemon_json": {k: daemon.get(k) for k in ("live-restore", "no-new-privileges", "log-driver", "log-opts", "userns-remap", "iptables") if k in daemon},
        "containers": containers,
        "networks": networks,
    }


KIT_DIRS = ("/docker/cells/", "/docker/paperclip", "/docker/cockpit", "/docker/traefik")


def hostinger(dock, ip, rdns, hostname):
    """VPS Hostinger ou non. Seuls des signaux forts décident (DNS inverse, DMI, projets du catalogue Docker
    Manager) : un nom d'hôte « srvNNNN » existe chez d'autres hébergeurs, et l'image Paperclip publique de
    Hostinger est aussi installée par le kit sur n'importe quel VPS (elle ne prouve donc rien)."""
    strong, weak = [], []
    if re.match(r"^srv\d{5,}", hostname or ""):
        weak.append("hostname srvNNNN")
    if rdns and rdns.endswith(".hstgr.cloud"):
        strong.append("reverse DNS *.hstgr.cloud")
    vendor = (read("/sys/class/dmi/id/sys_vendor") + " " + read("/sys/class/dmi/id/product_name")).strip()
    if re.search(r"hostinger", vendor, re.I):
        strong.append("DMI Hostinger")
    if any("ghcr.io/hostinger/" in (c.get("image") or "") and not (c.get("compose_dir") or "").startswith(KIT_DIRS)
           for c in dock.get("containers", [])):
        strong.append("images ghcr.io/hostinger (catalogue Docker Manager)")
    traefik_host = None
    projects = []
    for env in glob.glob("/docker/*/.env"):
        th = env_value_public(env, "TRAEFIK_HOST")
        if th:
            traefik_host = traefik_host or th
            if th.endswith(".hstgr.cloud"):
                strong.append("TRAEFIK_HOST *.hstgr.cloud")
        d = os.path.dirname(env)
        if re.match(r"^.+-[a-z0-9]{4}$", os.path.basename(d)):
            projects.append(os.path.basename(d))
    if not traefik_host and rdns and rdns.endswith(".hstgr.cloud"):
        traefik_host = rdns
    return {
        "detected": bool(strong),
        "signals": sorted(set(strong)),
        "weak_signals": sorted(set(weak)),
        "traefik_host": traefik_host,
        "docker_manager_projects": sorted(projects),
    }


def hermes(dock):
    out = []
    for c in dock.get("containers", []):
        img = (c.get("image") or "").lower()
        if "hermes" not in img and not (c.get("name") or "").startswith("hermes"):
            continue
        item = {"container": c["name"], "image": c.get("image"), "state": c.get("state"),
                "compose_dir": c.get("compose_dir"), "docker_sock": c.get("docker_sock")}
        if c.get("state") == "running":
            code, ver = run(["docker", "exec", c["name"], "hermes", "--version"])
            item["version"] = ver.splitlines()[0] if code == 0 and ver else None
            code, prof = run(["docker", "exec", "-u", "hermes", c["name"], "hermes", "profile", "list"])
            item["profiles_raw"] = prof[:2000] if code == 0 else None
            code, gw = run(["docker", "exec", "-u", "hermes", c["name"], "hermes", "gateway", "list"])
            item["gateways_raw"] = gw[:2000] if code == 0 else None
        if c.get("compose_dir"):
            item["env_keys"] = env_keys(os.path.join(c["compose_dir"], ".env"))
        out.append(item)
    return out


def role_of(c, needle):
    return needle in (c.get("image") or "").lower() or needle in (c.get("name") or "").lower()


def traefik(dock):
    for c in dock.get("containers", []):
        if not role_of(c, "traefik"):
            continue
        code, cmd = run(["docker", "inspect", "-f", "{{json .Config.Cmd}}|{{json .Args}}", c["name"]])
        args = " ".join(re.findall(r'"([^"]+)"', cmd)) if code == 0 else ""
        resolvers = sorted(set(re.findall(r"--certificatesresolvers\.([A-Za-z0-9_-]+)\.", args)))
        eps = sorted(set(re.findall(r"--entrypoints\.([A-Za-z0-9_-]+)\.address", args)))
        file_dir = re.search(r"--providers\.file\.directory=(\S+)", args)
        return {
            "container": c["name"], "image": c.get("image"), "state": c.get("state"),
            "compose_dir": c.get("compose_dir"), "network_mode": c.get("network_mode"),
            "networks": c.get("networks"), "certresolvers": resolvers, "entrypoints": eps,
            "file_provider_dir": file_dir.group(1) if file_dir else None,
            "access_log": "--accesslog" in args, "ping": "--ping" in args,
            "api_insecure": "--api.insecure=true" in args,
        }
    return None


def paperclip(dock):
    for c in dock.get("containers", []):
        if role_of(c, "paperclip"):
            return {"container": c["name"], "image": c.get("image"), "state": c.get("state"),
                    "compose_dir": c.get("compose_dir"), "ports": c.get("ports")}
    return None


def listening():
    ports = []
    for proto, line in [(p, l) for p, opt in (("tcp", "-tlnp"), ("udp", "-ulnp")) for l in run(["ss", "-H", opt])[1].splitlines()]:
        parts = line.split()
        if len(parts) < 4:
            continue
        local = parts[3]
        proc = re.search(r'users:\(\("([^"]+)"', line)
        host, _, port = local.rpartition(":")
        ports.append({"proto": proto, "addr": host.strip("[]"), "port": int(port) if port.isdigit() else port,
                      "process": proc.group(1) if proc else None,
                      "public": host.strip("[]") not in ("127.0.0.1", "::1", "127.0.0.53", "127.0.0.54")})
    return ports


def firewall():
    res = {"ufw": None, "fail2ban": None, "nft": shutil.which("nft") is not None}
    if shutil.which("ufw"):
        code, out = run(["ufw", "status", "verbose"])
        res["ufw"] = {"active": "Status: active" in out, "rules": [l for l in out.splitlines() if "ALLOW" in l or "DENY" in l or "LIMIT" in l][:40],
                      "default": next((l for l in out.splitlines() if l.startswith("Default:")), None)}
    if shutil.which("fail2ban-client"):
        code, out = run(["fail2ban-client", "status"])
        jails = re.search(r"Jail list:\s*(.*)", out)
        res["fail2ban"] = {"running": code == 0, "jails": [j.strip() for j in jails.group(1).split(",")] if jails else []}
    return res


def ssh():
    code, out = run(["sshd", "-T"])
    conf = {}
    for line in out.splitlines():
        k, _, v = line.partition(" ")
        if k in ("port", "permitrootlogin", "passwordauthentication", "pubkeyauthentication",
                 "kbdinteractiveauthentication", "maxauthtries", "x11forwarding", "allowusers", "allowgroups"):
            conf[k] = v
    users = []
    for line in read("/etc/passwd").splitlines():
        f = line.split(":")
        if len(f) < 7:
            continue
        name, uid, home, shell = f[0], int(f[2]), f[5], f[6]
        if (uid == 0 or uid >= 1000) and not shell.endswith(("nologin", "false")):
            ak = os.path.join(home, ".ssh", "authorized_keys")
            nkeys = len([l for l in read(ak).splitlines() if l.strip() and not l.startswith("#")])
            users.append({"user": name, "uid": uid, "authorized_keys": nkeys})
    sudo = read("/etc/group")
    sudoers = []
    for line in sudo.splitlines():
        f = line.split(":")
        if len(f) == 4 and f[0] in ("sudo", "wheel", "admin") and f[3]:
            sudoers += f[3].split(",")
    return {"config": conf, "login_users": users, "sudo_users": sorted(set(sudoers)),
            "session_via_ssh": bool(os.environ.get("SSH_CONNECTION") or os.environ.get("SUDO_USER"))}


def updates():
    return {
        "unattended_upgrades": os.path.exists("/usr/bin/unattended-upgrade"),
        "auto_enabled": "1" in read("/etc/apt/apt.conf.d/20auto-upgrades"),
        "reboot_required": os.path.exists("/var/run/reboot-required"),
    }


def kit_state():
    plan = "/opt/ottho-hermes/plan.json"
    return {"kit_installed": os.path.isdir("/opt/ottho-hermes/kit"),
            "plan_present": os.path.exists(plan),
            "cells_dir": sorted(os.path.basename(p) for p in glob.glob("/docker/cells/*") if os.path.isdir(p)),
            "cockpit_dir": os.path.isdir("/docker/cockpit")}


def main():
    if os.geteuid() != 0:
        print(json.dumps({"error": "lancer en root (sudo) pour une analyse complète"}))
        sys.exit(2)
    sysinfo = system()
    ip = public_ip()
    rdns = reverse_dns(ip)
    dock = docker_info()
    report = {
        "schema": 1,
        "system": sysinfo,
        # Adresse de sortie : à mettre dans les enregistrements DNS A (domaine hors Hostinger). Derrière un NAT
        # (adresse privée), l'IP publique se lit dans la console de l'hébergeur.
        "network": {"public_ip_present": bool(ip), "source_ip": ip, "source_ip_private": is_private(ip),
                    "ipv6_global": ipv6_global(), "reverse_dns": rdns},
        "hostinger": hostinger(dock, ip, rdns, sysinfo["hostname"]),
        "docker": dock,
        "hermes": hermes(dock) if dock.get("running") else [],
        "traefik": traefik(dock) if dock.get("running") else None,
        "paperclip": paperclip(dock) if dock.get("running") else None,
        "listening": listening(),
        "firewall": firewall(),
        "ssh": ssh(),
        "updates": updates(),
        "kit": kit_state(),
    }
    print(json.dumps(report, indent=2 if "--pretty" in sys.argv else None, ensure_ascii=False))


if __name__ == "__main__":
    main()
