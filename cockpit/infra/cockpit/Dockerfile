# Image de cockpit-gateway. Contexte de construction : la racine du dossier cockpit/ (voir docker-compose.yml).
# Étape 1 : construction du client web (bun n'est nécessaire que dans l'image, jamais sur l'hôte).
FROM oven/bun:1.4.5-alpine AS web
WORKDIR /src/apps/web
COPY apps/web/package.json apps/web/bun.lock ./
RUN bun install --frozen-lockfile
COPY apps/web/ ./
RUN bun run build

# Étape 2 : gateway (code dans l'image, données dans un volume, racine du conteneur en lecture seule).
FROM oven/bun:1.4.5-alpine
WORKDIR /app/gateway
COPY apps/gateway/package.json apps/gateway/bun.lock ./
RUN bun install --frozen-lockfile --production
COPY apps/gateway/src ./src
COPY --from=web /src/apps/web/dist /app/web/dist
# Pas de cache de transpilation sur disque : la racine du conteneur est en lecture seule.
ENV NODE_ENV=production COCKPIT_STATIC_DIR=/app/web/dist COCKPIT_DATA_DIR=/data BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
USER 10050:10050
EXPOSE 8787
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s CMD wget -q -O /dev/null http://127.0.0.1:8787/api/health || exit 1
# Administration : docker exec cockpit-gateway bun src/cli.ts enroll-link (ou reset-account, cells-check)
CMD ["bun", "src/index.ts"]
