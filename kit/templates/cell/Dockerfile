# Image des cellules Hermes (kit Ottho Hermes VPS).
# Base épinglée par empreinte (jamais "latest") : image officielle NousResearch, ou image Hostinger
# du catalogue Docker Manager sur un VPS Hostinger. L'entrée de la base est conservée telle quelle.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
USER root
# Le hook de périmètre et les scripts du kit lisent organisation.yaml : PyYAML dans le venv de Hermes.
RUN /opt/hermes/.venv/bin/python -c "import yaml" 2>/dev/null \
 || { /opt/hermes/.venv/bin/python -m ensurepip --upgrade >/dev/null 2>&1 || true; \
      /opt/hermes/.venv/bin/python -m pip install --no-cache-dir --disable-pip-version-check "pyyaml>=6.0.2,<7"; } \
 && /opt/hermes/.venv/bin/python -c "import yaml"
# Image Hostinger seulement (voir compose.hostinger.yml) : uid de la cellule posé avant l'entrée de l'image.
COPY ottho-uid-first.sh /usr/local/sbin/ottho-uid-first
RUN chmod 755 /usr/local/sbin/ottho-uid-first
LABEL org.opencontainers.image.title="ottho-hermes-cell" \
      org.opencontainers.image.description="Cellule Hermes Agent installée par le kit Ottho Hermes VPS"
