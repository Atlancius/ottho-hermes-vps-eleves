#!/usr/bin/env python3
"""Pare-feu géré Hostinger (hPanel) via l'API publique : SSH, HTTP et HTTPS autorisés, le reste refusé.

Jeton : /root/.config/ottho-hermes/hostinger.env (HOSTINGER_API_TOKEN=..., 600), saisi par
`sudo ottho-hermes secret hostinger`. Le jeton n'est jamais affiché.
Ordre sûr : les règles sont créées AVANT l'activation (un pare-feu vide bloque tout, SSH compris).
Si un autre pare-feu est déjà actif sur le VPS, rien n'est modifié : on vérifie seulement ses règles.
API : https://developers.hostinger.com (VPS > Firewall, VPS > Virtual machine).
"""
import argparse
import json
import socket
import subprocess
import sys
import urllib.error
import urllib.request

API = "https://developers.hostinger.com/api/vps/v1"
TOKEN_FILE = "/root/.config/ottho-hermes/hostinger.env"
NAME = "ottho-hermes"


def token():
    with open(TOKEN_FILE, encoding="utf-8") as fh:
        for line in fh:
            if line.startswith("HOSTINGER_API_TOKEN="):
                return line.split("=", 1)[1].strip()
    sys.exit("HOSTINGER_API_TOKEN absent du fichier de jeton.")


def call(method, path, body=None):
    req = urllib.request.Request(API + path, method=method,
                                 headers={"Authorization": f"Bearer {TOKEN}", "Accept": "application/json",
                                          "Content-Type": "application/json"},
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        detail = e.read()[:300].decode(errors="replace")
        sys.exit(f"API Hostinger {method} {path} : HTTP {e.code} {detail}")


def public_ip():
    out = subprocess.run(["ip", "-4", "route", "get", "1.1.1.1"], capture_output=True, text=True).stdout
    parts = out.split()
    return parts[parts.index("src") + 1] if "src" in parts else None


def items(resp):
    return resp.get("data", resp) if isinstance(resp, dict) else resp


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ssh-port", default="22", help="port(s) SSH, séparés par des virgules")
    args = ap.parse_args()
    ip = public_ip()
    vms = items(call("GET", "/virtual-machines"))
    vm = next((v for v in vms if any(a.get("address") == ip for a in v.get("ipv4") or [])), None)
    if not vm:
        host = socket.gethostname()
        vm = next((v for v in vms if v.get("hostname") == host), None)
    if not vm:
        sys.exit("VPS introuvable dans le compte Hostinger de ce jeton (IP et nom d'hôte comparés).")
    vm_id = vm["id"]
    print(f"VPS Hostinger identifié (id {vm_id}).")
    ssh_ports = [p for p in args.ssh_port.split(",") if p.isdigit()] or ["22"]
    wanted = {(p, "SSH") for p in ssh_ports} | {("80", "HTTP"), ("443", "HTTPS")}
    active = vm.get("firewall_group_id")
    fws = items(call("GET", "/firewall"))
    if active:
        fw = next((f for f in fws if f.get("id") == active), None)
        if fw is None:
            fw = call("GET", f"/firewall/{active}")
            fw = fw.get("data", fw)
        if fw.get("name") != NAME:
            ports = {str(r.get("port")) for r in fw.get("rules") or [] if r.get("action", "accept") == "accept"}
            missing = [p for p, _ in wanted if p not in ports]
            print(f"Un pare-feu Hostinger est déjà actif (« {fw.get('name')} ») : il n'est pas modifié.")
            if missing:
                print(f"Attention : ports non autorisés dans ce pare-feu : {', '.join(missing)}.")
                return 1
            print("Il autorise bien SSH, HTTP et HTTPS.")
            return 0
    fw = next((f for f in fws if f.get("name") == NAME), None)
    if not fw:
        fw = call("POST", "/firewall", {"name": NAME})
        print("Pare-feu « ottho-hermes » créé.")
    fw_id = fw["id"]
    present = {str(r.get("port")) for r in (fw.get("rules") or []) if r.get("action", "accept") == "accept"}
    for port, label in sorted(wanted):
        if port not in present:
            call("POST", f"/firewall/{fw_id}/rules",
                 {"protocol": "TCP", "port": port, "source": "any", "source_detail": "any"})
            print(f"Règle ajoutée : TCP {port} ({label}).")
    # Relecture : on n'active jamais un pare-feu dont la règle SSH serait absente.
    fw = call("GET", f"/firewall/{fw_id}")
    fw = fw.get("data", fw)
    ports = {str(r.get("port")) for r in fw.get("rules") or [] if r.get("action", "accept") == "accept"}
    if not set(ssh_ports) <= ports:
        sys.exit("La règle SSH n'apparaît pas dans le pare-feu Hostinger : activation annulée par sécurité.")
    print(f"Règles en place : TCP {', '.join(sorted(ports))}.")
    if active != fw_id:
        call("POST", f"/firewall/{fw_id}/activate/{vm_id}")
        print("Activation demandée (effective en 1 à 2 minutes).")
    elif not fw.get("is_synced", True):
        call("POST", f"/firewall/{fw_id}/sync")
        print("Synchronisation demandée.")
    else:
        print("Pare-feu déjà actif et synchronisé.")
    return 0


TOKEN = None
if __name__ == "__main__":
    TOKEN = token()
    sys.exit(main())
