#!/usr/bin/env bash
# Test de bout en bout du kit dans une distribution Linux jetable (voir README.md). À lancer en root.
set -uo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
[ "$(id -u)" -eq 0 ] || { echo "Lance en root." >&2; exit 1; }

T="/tmp/ottho-kit-e2e-$(date +%s%N)"
mkdir -m 700 "$T"
cp -r "$REPO/kit" "$T/"
bash "$T/kit/steps/install-kit.sh" "$T" || exit 1

ottho-hermes plan-set <"$REPO/tests/fixtures/plan-wsl.json" || exit 1
ottho-hermes prepare --install-docker || exit 1
ottho-hermes deploy || exit 1

# Serveur SSH et clé de test, pour exercer le durcissement SSH sans risque.
export DEBIAN_FRONTEND=noninteractive
command -v sshd >/dev/null || { apt-get update -qq && apt-get install -y -qq openssh-server >/dev/null && systemctl enable --now ssh >/dev/null 2>&1; }
install -d -m 700 /root/.ssh
[ -f /root/.ssh/e2e_ed25519 ] || ssh-keygen -q -t ed25519 -N "" -f /root/.ssh/e2e_ed25519
grep -qf /root/.ssh/e2e_ed25519.pub /root/.ssh/authorized_keys 2>/dev/null || cat /root/.ssh/e2e_ed25519.pub >>/root/.ssh/authorized_keys
chmod 600 /root/.ssh/authorized_keys
ottho-hermes security --restart-traefik --ssh-keys-ok || exit 1
ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -i /root/.ssh/e2e_ed25519 root@127.0.0.1 true \
  && echo "SSH par clé : OK après durcissement" || { echo "SSH par clé : ÉCHEC" >&2; exit 1; }

# Paperclip : compte administrateur de test saisi par un pseudo-terminal (comme une personne).
pw="E2e-$(date +%s)-Paperclip"
printf 'Admin E2E\nadmin@ottho-test.example\n%s\n%s\n' "$pw" "$pw" | script -qec "ottho-hermes secret paperclip" /dev/null >/dev/null
unset pw
ottho-hermes paperclip || exit 1

ottho-hermes verify
echo "Attendu : seuls « Telegram : non configuré » et « https paperclip » restent en échec."
