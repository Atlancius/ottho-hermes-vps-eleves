# Cockpit Hermes — édition apprenant

Cockpit web pour voir et piloter un système d'agents [Hermes Agent](https://github.com/NousResearch/hermes-agent) installé sur ton VPS : 1 à 8 **cellules** Hermes (conteneurs `hermes-<cellule>`), un **Maître** qui délègue à des **cadres** et à leurs **équipes**, et, si tu l'utilises, **Paperclip**.

Ce document est le **contrat d'installation** suivi par le plugin Claude Code `ottho-hermes-vps`. Contrat d'API détaillé : `docs/architecture/contrat-api.md`.

## Ce que contient le dépôt

| Dossier | Rôle |
|---|---|
| `apps/gateway/` | Serveur (Bun + Hono, SQLite) : connexion par mot de passe + TOTP, agrégation, proxy des écrans natifs des cellules, chat, CLI d'administration (`src/cli.ts`) |
| `apps/web/` | Client (React + Vite, QG en 3D avec Three.js) ; construit dans l'image Docker |
| `apps/hostd/` | `cockpit-hostd`, démon hôte root à catalogue fermé (Python, bibliothèque standard) ; voir son `README.md` |
| `infra/cockpit/` | `Dockerfile` (multi-étapes), `docker-compose.yml`, variante `docker-compose.traefik-net.yml`, `.env.example`, `cells.example.json` |
| `infra/org/organisation.example.yaml` | Organisation d'exemple (Maître, deux cadres, une équipe) |
| `infra/hooks/` | Hook Hermes facultatif `team_perimeter.py` : un chef ne modifie que les profils de son équipe |

## Ce que l'installation doit fournir sur le VPS

1. **Cellules Hermes** : pour chaque cellule `<id>` (`^[a-z][a-z0-9-]{0,30}$`, 8 au plus) un conteneur `hermes-<id>`, ses données dans `/docker/cells/<id>/data` (montées sur `/opt/data`), son dashboard natif joignable sur le réseau Docker interne `cockpit-bus` avec l'authentification `basic` de Hermes (`HERMES_DASHBOARD_BASIC_AUTH_USERNAME` / `_PASSWORD` / `_SECRET`).
2. **Organisation** : `/docker/cells/_shared/org/organisation.yaml` (modèle : `infra/org/organisation.example.yaml`). Le Maître est l'agent qui a `role: maitre`. Monter ce fichier **par dossier** dans les cellules si un hook le lit (écriture atomique).
3. **Traefik v3** avec Let's Encrypt (point d'entrée `websecure`, résolveur `letsencrypt` par défaut). Aucun fichier de configuration dynamique n'est requis : les middlewares du cockpit sont définis en étiquettes Docker.
4. **DNS** : deux noms vers le VPS, `COCKPIT_HOSTNAME` (cockpit) et `COCKPIT_NATIVE_HOSTNAME` (écrans natifs, origine séparée obligatoire pour la sécurité).
5. **cockpit-hostd** installé et actif (voir `apps/hostd/README.md`), configuration générée sur le modèle `apps/hostd/config.learner.example.json` : une zone de fichiers par cellule (`/docker/cells/<id>/data`, uid/gid de la cellule), `cells` avec uid/gid/conteneur, `features` (`files`, `storage`, `notify` par défaut). Socket `/run/cockpit-hostd/hostd.sock`, groupe gid **10050**.
6. Le paquet `trash-cli` sur l'hôte (corbeille : rien n'est supprimé définitivement depuis le cockpit).

## Contrat de configuration du gateway

### `secrets/cells.json` (obligatoire, lisible par l'uid 10050 seulement, `chmod 600`)

```json
{
  "admin": { "url": "http://172.31.20.10:9119", "username": "cockpit", "key_hex": "<HERMES_DASHBOARD_BASIC_AUTH_SECRET en hexadécimal>",
             "token": "<HERMES_DASHBOARD_SESSION_TOKEN de la cellule, Hermes ≥ 1.0>",
             "label": "ADMIN", "color": "#F2E5CF", "container": "hermes-admin" }
}
```

- `url`, `username` (= `HERMES_DASHBOARD_BASIC_AUTH_USERNAME`), `key_hex` (= `HERMES_DASHBOARD_BASIC_AUTH_SECRET`, au moins 32 caractères hexadécimaux) sont obligatoires.
- `label` (défaut : identifiant en majuscules), `color` (`#RRGGBB`, défaut : palette fixe dans l'ordre du fichier), `container` (défaut `hermes-<id>`) sont facultatifs. Libellé et couleur peuvent aussi venir du bloc `cells:` de `organisation.yaml` (cells.json reste prioritaire).
- `token` (facultatif, Hermes ≥ 1.0) : jeton de déploiement de la cellule (`HERMES_DASHBOARD_SESSION_TOKEN`, 32 à 256 caractères `A-Za-z0-9_-`). S'il est présent, le gateway le présente tel quel (en-tête Bearer, `?token=` du WebSocket) : c'est le seul accès machine accepté par la Webapp de la gateway Hermes 1.0 (image Hostinger), et il marche aussi avec le dashboard autonome. Le kit l'écrit avec `kit/lib/cockpit_cells.py`.
- Sans `token` (Hermes < 1.0), le gateway signe pour chaque requête un jeton HMAC de 60 s avec `key_hex` (claims `sub`, `jti`, `sid`, `kind`, `exp`). Le navigateur ne voit jamais ces secrets.
- Contrôle : `docker exec cockpit-gateway bun src/cli.ts cells-check` (code HTTP de `/api/profiles` par cellule, 200 attendu).

### `secrets/paperclip.env` (facultatif)

`PAPERCLIP_COCKPIT_API_KEY=<clé de board Paperclip>`. Sans ce fichier, ou sans `COCKPIT_PAPERCLIP_URL`, Paperclip reste désactivé.

### `.env` du dossier `infra/cockpit/` (modèle `.env.example`)

| Variable | Défaut | Rôle |
|---|---|---|
| `COCKPIT_VERSION` | (obligatoire) | Étiquette de l'image `cockpit-gateway` |
| `COCKPIT_HOSTNAME` | (obligatoire) | Domaine du cockpit |
| `COCKPIT_NATIVE_HOSTNAME` | (obligatoire) | Domaine des écrans natifs (origine séparée) |
| `COCKPIT_BUS_NETWORK` | `cockpit-bus` | Réseau Docker externe partagé avec les cellules |
| `COCKPIT_IP` | `172.31.20.2` | Adresse fixe du gateway sur ce réseau |
| `COCKPIT_FEATURES` | vide | Fonctions (voir ci-dessous) |
| `COCKPIT_PAPERCLIP_URL` / `_HOST` / `_COMPANY` | vides | URL interne de Paperclip, nom d'hôte public, identifiant de company ; vide = désactivé |
| `TRAEFIK_ENTRYPOINT` | `websecure` | Point d'entrée HTTPS de Traefik |
| `TRAEFIK_CERTRESOLVER` | `letsencrypt` | Résolveur de certificats |
| `COCKPIT_TRAEFIK_NETWORK` | vide | Vide = Traefik en mode réseau hôte (Traefik du catalogue Hostinger) ; sinon nom du réseau Docker de Traefik (ex. `traefik-proxy`) et utiliser le fichier `docker-compose.traefik-net.yml` |
| `TZ` | `Europe/Paris` | Fuseau horaire (contrôle quotidien) |
| `COCKPIT_ORG_CHECK_AT` | `07:30` | Heure locale du contrôle quotidien organisation ↔ profils réels (journal, et Telegram si `notify`) |
| `COCKPIT_TOTP_ISSUER` | `Cockpit Hermes` | Nom affiché dans l'application d'authentification |

### Fonctions (`COCKPIT_FEATURES`)

Liste séparée par des virgules parmi `paperclip, files, storage, publication, galaxy, sas, console, heavy, alignment, backups, notify`.

- **Vide (défaut)** : `files,storage`, plus `paperclip` si `COCKPIT_PAPERCLIP_URL` est défini, plus `notify` si cockpit-hostd signale un bot Telegram configuré.
- Fonctions livrées dans cette édition : `paperclip` (page Paperclip), `files` (explorateur, corbeille, mémoire des agents), `storage` (occupation disque, nettoyages guidés), `notify` (messages Telegram via hostd). Les autres noms sont acceptés mais restent inactifs.
- Une fonction coupée disparaît du menu, de l'accueil, de la palette de commandes et des anomalies ; ses routes répondent `501 {"error":"disabled"}`. `GET /api/capabilities` (connecté) renvoie l'état de chaque fonction.

## Construire et déployer

```bash
# Sur le VPS, dans le dossier cockpit/ copié par le plugin (bun n'est PAS nécessaire sur l'hôte)
cd infra/cockpit
cp .env.example .env                      # puis adapter
install -d -m 0750 -o 10050 -g 10050 data secrets
install -m 0600 -o 10050 -g 10050 /chemin/vers/cells.json secrets/cells.json
docker network inspect cockpit-bus >/dev/null 2>&1 || docker network create --internal --subnet 172.31.20.0/24 cockpit-bus
docker compose build                      # Dockerfile multi-étapes : client web construit dans l'image
docker compose up -d                      # Traefik en mode hôte (COCKPIT_TRAEFIK_NETWORK vide)
# Traefik sur un réseau Docker : docker compose -f docker-compose.yml -f docker-compose.traefik-net.yml up -d
docker compose ps && docker logs --tail 20 cockpit-gateway
```

### Premier accès (enrôlement)

```bash
docker exec cockpit-gateway bun src/cli.ts enroll-link
```

- Affiche **uniquement** l'URL `https://<COCKPIT_HOSTNAME>/enroll?token=…`, valable 24 h, à usage unique ; relancer la commande crée un nouveau lien et annule le précédent.
- Code de sortie `3` si un compte existe déjà (un seul compte par cockpit).
- Sur la page : identifiant, mot de passe (12 caractères minimum), puis QR code à scanner dans une application TOTP et code à 6 chiffres.
- Si `notify` est actif, un lien est aussi envoyé sur Telegram au premier démarrage.

### Mise à jour et retour arrière

Nouvelle version : changer `COCKPIT_VERSION` dans `.env`, puis `docker compose build && docker compose up -d`. Retour arrière : remettre l'ancienne valeur et `docker compose up -d` (l'ancienne image reste sur l'hôte). Les cellules ne sont jamais redémarrées par une mise à jour du cockpit ; les données (`data/cockpit.sqlite`) survivent.

## Développement et tests

```bash
cd apps/gateway && bun install && bun run typecheck && bun test
cd apps/web && bun install && bun run typecheck && bun run build
cd apps/hostd && python -m unittest discover -s tests && python -m py_compile cockpit_hostd.py client.py
cd infra/hooks && HOOK=team_perimeter.py ORG=../org/organisation.example.yaml sh test_team_perimeter.sh
```

Mode démo du client (données fictives, aucune action réelle), sur un hôte local uniquement : `cd apps/web && bun run dev`, puis `http://localhost:5173/?mock=1`. Paramètres : `&mockcells=1..8` (nombre de cellules, 3 par défaut), `&mockfeatures=files,storage,paperclip,notify` (ou `none`).

## Sécurité, en bref

- Un seul compte, mot de passe argon2id + TOTP ; re-confirmation TOTP (5 min) pour les actions sensibles (arrêt de conteneur, création ou suppression d'agent, vidage de corbeille…).
- Cookies `HttpOnly`, `Secure`, `SameSite=Strict` ; en-tête `X-Cockpit: 1` exigé sur toute mutation (CSRF) ; limites de débit dans Traefik et dans le gateway.
- Écrans natifs servis sur une origine séparée par ticket à usage unique ; le proxy refuse `/api/env`, les mises à jour, les plugins, la suppression de profils et la lecture des fichiers secrets.
- Le gateway n'a aucun droit sur l'hôte : tout passe par `cockpit-hostd` (catalogue fermé, aucun shell, journal de chaque opération).
- Jamais de secret dans ce dépôt ni dans `.env` : uniquement dans `secrets/` (uid 10050, `chmod 600`) et `/etc/cockpit-hostd/`.
