#!/usr/bin/env python3
"""Petit client de test de cockpit-hostd.

Exemples :
    python3 client.py capabilities
    python3 client.py health
    python3 client.py logs '{"unit": "docker", "lines": 20}'
    python3 client.py --socket /run/cockpit-hostd/hostd.sock containers
"""

import argparse
import json
import os
import socket
import sys
import uuid


def call(socket_path: str, op: str, args: dict, actor: str = "cli", timeout: float = 35.0) -> dict:
    req = {"op": op, "args": args, "actor": actor, "request_id": uuid.uuid4().hex}
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
        s.settimeout(timeout)
        s.connect(socket_path)
        s.sendall((json.dumps(req, ensure_ascii=False) + "\n").encode("utf-8"))
        buf = bytearray()
        while True:
            chunk = s.recv(65536)
            if not chunk:
                break
            buf += chunk
            if b"\n" in chunk:
                break
    return json.loads(buf.decode("utf-8"))


def main() -> int:
    ap = argparse.ArgumentParser(description="Client de test de cockpit-hostd")
    ap.add_argument("--socket", default=os.environ.get("COCKPIT_HOSTD_SOCKET", "/run/cockpit-hostd/hostd.sock"))
    ap.add_argument("--actor", default="cli")
    ap.add_argument("op")
    ap.add_argument("args", nargs="?", default="{}", help="arguments JSON (défaut : {})")
    a = ap.parse_args()
    if not hasattr(socket, "AF_UNIX"):
        print("AF_UNIX indisponible sur cette plateforme", file=sys.stderr)
        return 2
    try:
        args = json.loads(a.args)
    except ValueError:
        print("arguments JSON invalides", file=sys.stderr)
        return 2
    resp = call(a.socket, a.op, args, a.actor)
    print(json.dumps(resp, ensure_ascii=False, indent=2))
    return 0 if resp.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
