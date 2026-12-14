#!/bin/sh
# Entrée des cellules sur l'image Hostinger (kit Ottho Hermes VPS), puis l'entrée d'origine de l'image.
#
# L'entrée Hostinger commence par « chown -R hermes:hermes /opt/data ». Dans un conteneur neuf (recréé par
# deploy, --update-images, changement de compose), l'utilisateur hermes a encore l'uid de construction (10000) :
# tout le volume passe à cet uid. Depuis Hermes 1.0, Hermes remappe ensuite hermes vers HERMES_UID sans
# reparcourir un volume déjà marqué comme réattribué : la cellule tourne sous HERMES_UID avec des fichiers
# qu'elle ne peut plus écrire (Permission denied sur kanban.db, runtime/, pending_messages…).
# Ce script donne d'abord à hermes l'uid et le gid de la cellule ; le chown de l'image vise alors le bon uid.
set -eu
uid="${HERMES_UID:-}"; gid="${HERMES_GID:-${HERMES_UID:-}}"
if [ -n "$uid" ] && { [ "$(id -u hermes)" != "$uid" ] || [ "$(id -g hermes)" != "$gid" ]; }; then
  home="$(getent passwd hermes | cut -d: -f6)"
  # Dossier personnel provisoire : usermod ne parcourt pas le volume (le chown de l'image s'en charge).
  tmp="$(mktemp -d /tmp/ottho-uid.XXXXXX)"
  usermod -d "$tmp" hermes
  rc=0
  groupmod -o -g "$gid" hermes && usermod -o -u "$uid" -g "$gid" hermes || rc=$?
  usermod -d "$home" hermes
  rmdir "$tmp"
  [ "$rc" -eq 0 ] || exit "$rc"
fi
exec "$@"
