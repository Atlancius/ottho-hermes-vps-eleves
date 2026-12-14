#!/usr/bin/env bash
# Installe le kit depuis un dossier téléversé (contenant kit/ et éventuellement cockpit/).
# Le kit installé appartient à root et n'est modifiable que par root.
set -Eeuo pipefail
SRC="${1:-}"
OH_ROOT=/opt/ottho-hermes

[ "$(id -u)" -eq 0 ] || { echo "Lance en root (sudo)." >&2; exit 1; }
# -f et non -x : un dépôt cloné sous Linux ou macOS (plugin installé par Git) n'a pas toujours le bit
# d'exécution ; les droits sont posés plus bas (replace_dir), quel que soit le système d'origine.
[ -n "$SRC" ] && [ -f "$SRC/kit/VERSION" ] && [ -f "$SRC/kit/bin/ottho-hermes" ] || {
  echo "Dossier source invalide : $SRC (attendu : kit/VERSION et kit/bin/ottho-hermes)." >&2; exit 1; }
command -v python3 >/dev/null || { echo "python3 est requis (apt-get install -y python3)." >&2; exit 1; }

# Aucun fichier sensible ne doit entrer dans le kit (il serait lisible par tous dans /opt/ottho-hermes).
leak="$(find "$SRC" \( -name '.env' -o \( -name '.env.*' -a -not -name '.env.example' \) -o -name '*.pem' -o -name '*.key' -o -name '*.sqlite*' \) -not -path '*/node_modules/*' -print -quit)"
[ -z "$leak" ] || { echo "Fichier sensible dans le dossier téléversé, installation refusée : $leak" >&2; exit 1; }

install -d -m 755 -o root -g root "$OH_ROOT" "$OH_ROOT/backups"
chmod 700 "$OH_ROOT/backups"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"

replace_dir() { # source destination
  local src="$1" dest="$2" tmp
  tmp="$(mktemp -d "$OH_ROOT/.install.XXXXXX")"
  cp -a "$src/." "$tmp/"
  chown -R root:root "$tmp"
  find "$tmp" -type d -exec chmod 755 {} +
  find "$tmp" -type f -exec chmod 644 {} +
  find "$tmp" -type f \( -name '*.sh' -o -name '*.py' -o -path '*/bin/*' \) -exec chmod 755 {} +
  if [ -d "$dest" ]; then
    rm -rf "$dest.prev"
    mv "$dest" "$dest.prev"
  fi
  mv "$tmp" "$dest"
}

replace_dir "$SRC/kit" "$OH_ROOT/kit"
if [ -d "$SRC/cockpit" ]; then
  # node_modules et builds locaux ne font jamais partie du kit.
  rm -rf "$SRC/cockpit/apps/web/node_modules" "$SRC/cockpit/apps/gateway/node_modules" "$SRC/cockpit/apps/web/dist"
  replace_dir "$SRC/cockpit" "$OH_ROOT/cockpit-src"
fi
ln -sfn "$OH_ROOT/kit/bin/ottho-hermes" /usr/local/sbin/ottho-hermes
install -d -m 750 /var/log/ottho-hermes
printf '%s %s installé\n' "$stamp" "$(cat "$OH_ROOT/kit/VERSION")" >>/var/log/ottho-hermes/kit.log

# Le dossier téléversé (appartenant à l'utilisateur) est supprimé : seule la copie root fait foi.
case "$SRC" in
  /tmp/ottho-kit*) rm -rf "$SRC" ;;
esac
echo "Kit $(cat "$OH_ROOT/kit/VERSION") installé dans $OH_ROOT/kit (commande : ottho-hermes)."
