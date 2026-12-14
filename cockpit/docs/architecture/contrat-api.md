# Contrat d'API du cockpit (édition apprenant)

Source unique pour le client web (`apps/web`), le serveur (`apps/gateway`) et le démon hôte (`apps/hostd`). Ce fichier ne fixe que les interfaces ; l'installation est décrite dans `README.md`.

## Conventions

- JSON UTF-8. Heures en millisecondes epoch (`number`) ou ISO 8601 UTC (`string`, suffixe `Z`) quand c'est indiqué.
- Session : cookie `cockpit_sid` (HttpOnly, Secure, SameSite=Strict, Path=/). Toute requête qui modifie quelque chose (POST/PUT/PATCH/DELETE) porte l'en-tête `X-Cockpit: 1` (protection CSRF), sinon 403.
- Erreur : `{"error": "<code>", "message": "<phrase en français>"}` avec le code HTTP adapté. `401` = non connecté, `403` = refusé, `428` = code TOTP récent exigé (re-confirmation).
- **Honnêteté des états** : tout état porte sa source et son heure (`asOf`). État inconnu ou trop ancien → `"unknown"`, jamais un état normal.
- État d'une chose : `"ok" | "warn" | "error" | "unknown"`. État d'un agent : `"working" | "idle" | "sleeping" | "error" | "unknown"`.
- **Fonction coupée** (`COCKPIT_FEATURES`) : toute route qui en dépend répond `501 {"error": "disabled", "feature": "<nom>", "message": "…"}`.

## Configuration du client — cellules et fonctions

| Méthode | Chemin | Réponse |
|---|---|---|
| GET | `/api/capabilities` | `{paperclip, files, storage, publication, galaxy, sas, console, heavy, alignment, backups, notify}` : booléens (seuls `paperclip`, `files`, `storage`, `notify` peuvent valoir `true` dans cette édition) |
| GET | `/api/cells` | `Array<{id, label, color, container}>` dans l'ordre de `cells.json` (1 à 8 cellules) |

Routes par fonction : `files` → `/api/files/*`, `/api/trash*` ; `storage` → `/api/storage*` ; `paperclip` → `/api/paperclip/*` ; `notify` → messages Telegram (aucune route). Les préfixes des autres éditions (`/api/publication`, `/api/galaxy`, `/api/sas`, `/api/console`, `/api/heavy`, `/api/restic`, `/api/alignment`, `/api/host/backups`, `/api/host/crons`) répondent toujours `disabled`.

## Authentification — `/api/auth`

| Méthode | Chemin | Corps | Réponse |
|---|---|---|---|
| GET | `/api/auth/state` | — | `{enrolled: bool, authenticated: bool, user?: {username}, totpFreshUntil?: number}` |
| POST | `/api/auth/enroll` | `{token, username, password}` | `{otpauthUri, secretBase32}` (compte en attente de confirmation) |
| POST | `/api/auth/enroll/confirm` | `{token, code}` | `{ok: true}` + cookie de session |
| POST | `/api/auth/login` | `{username, password, code}` | `{ok: true}` + cookie |
| POST | `/api/auth/reauth` | `{code}` | `{totpFreshUntil}` (valable 5 min) |
| POST | `/api/auth/logout` | — | `{ok: true}` |

Mot de passe ≥ 12 caractères. Enrôlement possible une seule fois, avec un jeton à usage unique valable 24 h (lien `/enroll?token=…`) obtenu par `docker exec cockpit-gateway bun src/cli.ts enroll-link` (code de sortie 3 si un compte existe déjà) ; si `notify` est actif, un lien est aussi envoyé sur Telegram au démarrage.

## Vue d'ensemble — `/api/overview`

```ts
type Overview = {
  generatedAt: number;
  host: { status: State; summary: string; asOf: number|null; cpuPct?: number; memAvailableMb?: number; load5?: number; diskPct?: number; stealPct?: number } ;
  cells: Array<{ id: string; label: string; color: string; status: State; summary: string; asOf: number|null;
                 dashboard: { ok: boolean; latencyMs: number|null }; agents: number }>;
  paperclip: { status: State; summary: string; asOf: number|null } | null;   // null si la fonction paperclip est coupée
  anomalies: Anomaly[];          // triées : error puis warn, plus récentes d'abord
  nextStep: { title: string; detail: string; link: string } | null;   // carte « prochaine étape »
};
type Anomaly = { id: string; severity: "error"|"warn"; title: string; detail: string; source: string; link: string; ts: number };
```

## Organisation et agents

| Méthode | Chemin | Réponse |
|---|---|---|
| GET | `/api/org` | `{cells: {<id>: {label, color}}, teams: [...], agents: Agent[], gaps: Gap[], maitre: string\|null}` (Maître = agent `role: maitre`) |
| GET | `/api/agents/:id` | `Agent & {details: {soulPreview: string|null, model: string|null, sessions: Session[], nativeBase: string}}` |
| GET | `/api/agents/:id/sessions` | `Session[]` |
| GET | `/api/agents/:id/sessions/:sid/messages` | `{messages: Array<{id, role: "user"|"assistant"|"tool"|"system", content: string, ts: number, origin: string|null}>}` |

```ts
type Agent = { id: string; kind: "hermes"|"paperclip"; cell?: string; profile?: string; paperclip_id?: string;
  role: "maitre"|"cadre"|"equipe"|"perso"|"systeme"|"paperclip"; name: string; status: "active"|"sleeping";
  reports_to: string|null; bot: boolean; chat: boolean;
  live: { state: AgentState; lastActivityAt: number|null; source: string; asOf: number } };
type Session = { id: string; source: string; title: string|null; lastActivityAt: number|null; messageCount: number; ended: boolean };
type Gap = { kind: "missing_in_org"|"missing_profile"; cell: string; profile: string };
```

## Écrans natifs (proxy)

- `/c/<cellule>/…` → dashboard Hermes natif d'une cellule de `cells.json` (identifiant `^[a-z][a-z0-9-]{0,30}$`, 404 sinon), authentifié par le cockpit avec le jeton de déploiement de la cellule (Hermes ≥ 1.0) ou un jeton HMAC de 60 s (Hermes < 1.0). Routes natives utiles : `/chat?profile=<p>&resume=<sid>`, `/sessions`, `/profiles`, `/skills?profile=<p>`, `/config?profile=<p>`, `/logs`, `/cron`, `/kanban`.
- Refusés par le proxy (403) : `/api/env*`, `/api/hermes/update*`, `/api/local-models*`, `/api/gateway/migrate*`, installation de plugins, `DELETE /api/profiles/*`.

## Serveur (hôte) — via `cockpit-hostd`

| Méthode | Chemin | Réponse / effet |
|---|---|---|
| GET | `/api/host` | `{status, summary, asOf, cpuPct, memTotalMb, memAvailableMb, swapUsedMb, load1, load5, load15, diskPct, stealPct, uptimeS}` |
| GET | `/api/host/containers` | `Array<{name, status, health, image, cpuPct, memMb, memLimitMb, actions: ("start"|"stop"|"restart")[]}>` |
| POST | `/api/host/containers/:name/:action` | `428` sans TOTP récent ; `{ok, message}` |
| GET | `/api/host/services` | `Array<{name, active: bool, since: string|null}>` |
| GET | `/api/host/logs?unit=…` | `{lines: string[]}` (unités listées seulement) |

## Alertes et journal

| Méthode | Chemin | Réponse |
|---|---|---|
| GET | `/api/alerts` | `Array<{id, kind: "anomaly", severity, title, detail, source, link, ts, read: bool}>` (anomalies de la vue d'ensemble) |
| POST | `/api/alerts/:id/read` | `{ok}` |
| GET | `/api/audit?limit=` | `Array<{ts, actor, action, target, result, ip}>` |

## Recherche

- GET `/api/search?q=` → `Array<{type: "agent"|"session"|"page"|"container", title, subtitle, link}>` (pages des fonctions coupées exclues).

## Paperclip (fonction `paperclip`)

- GET `/api/paperclip/overview` → `{agents: [...], issues: [...], runs: [...], costs: {...}, asOf, publicUrl: string|null}`.

## Protocole `cockpit-hostd`

Socket unix `/run/cockpit-hostd/hostd.sock`. Une requête par connexion : une ligne JSON `{"op": "<nom>", "args": {...}, "actor": "<compte enrôlé du cockpit>", "request_id": "<uuid>"}`, réponse une ligne JSON `{"ok": true, "data": ...}` ou `{"ok": false, "error": "<code>", "message": "..."}`. Toute opération est journalisée (`/var/log/cockpit-hostd.log`, JSON par ligne). Opérations inconnues → `unknown_op` ; opération d'une fonction coupée ou d'une autre édition → `disabled`. Opération `capabilities` → `{version, edition, features, telegram, cells}`. Catalogue fermé : voir `apps/hostd/README.md`.

## Consignes, fichiers, stockage

### Consignes (SOUL)
- GET `/api/agents/:id/soul` → `{content, exists, sha256, asOf}` ; PUT `{content, expectedSha256}` → `{ok, sha256}` ou **409** `{error:"conflict", current, sha256}`.

### Fichiers (fonction `files`) et stockage (fonction `storage`)
| Route | Réponse |
|---|---|
| GET `/api/files/zones` | `[{id, label, path, write, available}]` |
| GET `/api/files/list?zone&path` | `{zone, path, write, entries:[{name, path, type:"dir"|"file", size, mtime, mime}], truncated}` (secrets exclus) |
| GET `/api/files/read?zone&path` | `{name, path, mime, encoding:"utf8"|"base64", content, size, sha256, truncated, masked, editable}` |
| PUT `/api/files/text` `{zone, path, content, expectedSha256?}` | `{sha256, message}` ; 409 si conflit ; ≈ 60 Ko max (au-delà : téléversement) |
| POST `/api/files/mkdir|rename|move|trash` | `{message}` |
| POST `/api/files/upload?zone&path&offset&final=0|1` (corps brut ≤ 8 Mo) | `{received}` puis fichier final |
| GET `/api/files/download?zone&path` | fichier |
| GET `/api/trash` · POST `/api/trash/restore {name}` · POST `/api/trash/empty` (TOTP) | |
| GET `/api/storage` | `{state:"computing"|"ready", zones, trash, varLog, docker, disk, asOf}` |
| GET `/api/storage/cleanup` | `[{id, label, description, estimatedBytes}]` ; POST `{items}` (TOTP) → `{freedBytes, results}` |

### Paperclip : pilotage
- GET `/api/paperclip/overview|approvals|routines`, `/api/paperclip/issues/:id`, `/api/paperclip/runs/:id/log`.
- POST `/api/paperclip/issues`, PATCH `/api/paperclip/issues/:id`, POST `/api/paperclip/issues/:id/comments`, POST `/api/paperclip/approvals/:id/approve|reject|request-revision` (TOTP), POST `/api/paperclip/agents/:id/pause (TOTP)|resume|wakeup|clear-error`, POST `/api/paperclip/routines/:id/run`.

## Cycle de vie des agents et activité

- POST `/api/lifecycle/agents` (TOTP) `{cell, profile, name, role, reportsTo, template, soul, description?, chat, botToken?}` → `{ok, steps}` ; GET `/api/lifecycle/templates?cell=<id>`.
- POST `/api/lifecycle/agents/:id/sleep` `{sleeping}` (TOTP) ; PATCH `/api/lifecycle/agents/:id` (TOTP) ; DELETE `/api/lifecycle/agents/:id` `{confirm: <id>}` (TOTP, sauvegarde du profil avant ; Maître et profils système protégés).
- GET `/api/activity` et `/api/activity/stream` (SSE) : activité temps réel lue par `cockpit-hostd` (`activity_now`).
- GET/PUT `/api/appearance[/:agentId]` : robot affiché pour chaque agent.

## Chat en direct avec les agents Hermes

Remplace l'écran natif (terminal Hermes) dans Salons et Demander, pour tout agent `kind: "hermes"` avec `chat: true`.

- WebSocket `/api/chat/ws?agent=<id>` : session cockpit exigée, `Origin` = origine publique du cockpit (sinon 403), agent inconnu ou sans conversation → 404.
- Le serveur ouvre le canal JSON-RPC natif de la cellule (`/api/ws?token=<jeton de déploiement>` depuis Hermes 1.0, jeton signé de 60 s avant ; vérifié sur v0.22.2 et v1.0.3) et relaie ligne par ligne, avec filtre (`apps/gateway/src/chat-filter.ts`) :
  - client → cellule, liste blanche : `gateway.ping`, `client.capabilities`, `session.create` (profil imposé, autres paramètres retirés), `session.resume`, `prompt.submit` (texte seul, 32 000 caractères max), `session.interrupt`, `session.history`, `session.title`. Les appels sur une conversation non ouverte par la connexion sont refusés. Tout le reste répond `-32601` sans atteindre la cellule.
  - questions de l'agent (requêtes serveur → client) : `approval` et `clarify` relayées ; « always » est rabattu sur « deny » (liste blanche permanente réservée à l'écran natif). `sudo`, `secret`, `vault.*`… sont déclinées par le cockpit.
  - événements : seulement ceux des conversations de la connexion (plus `gateway.ready`, `request.cancel`).
- Audit : `chat_open`, `chat_prompt` (longueur, jamais le texte), `chat_approval`, `chat_clarify`.
- Demander : `/salons?agent=<id du Maître>&session=new&q=<texte>` ouvre une conversation et envoie `q` aussitôt.
