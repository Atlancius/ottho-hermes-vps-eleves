# cockpit-hostd, édition apprenant

Démon hôte (root) du cockpit Hermes. C'est le seul composant du cockpit qui agit sur l'hôte : il expose un **catalogue fermé** d'opérations sur un socket unix local, et le gateway (`apps/gateway`) est son unique client.

- Python 3.12+, bibliothèque standard uniquement. PyYAML est utilisé s'il est présent, sinon un mini-parseur YAML strict prend le relais.
- Cible : un VPS avec 1 à 8 cellules Hermes, conteneurs `hermes-<cellule>`, données dans `/docker/cells/<cellule>/data`, organisation dans `/docker/cells/_shared/org/organisation.yaml`.
- Version : `5.0.0-apprenant` (opération `capabilities`).

## Protocole

Socket `/run/cockpit-hostd/hostd.sock` : `root:cockpit`, 0660, dossier 0750. Le groupe `cockpit` a le gid **10050**, qui est aussi l'uid/gid du conteneur du gateway. Une requête par connexion, une ligne JSON :

```json
{"op": "health", "args": {}, "actor": "operateur", "request_id": "6f1c…"}
```

Réponse sur une ligne : `{"ok": true, "data": …, "request_id": "…"}` ou `{"ok": false, "error": "<code>", "message": "<français>", "request_id": "…"}`.

- Champs admis : `op`, `args` (objet), `actor` (`[A-Za-z0-9_.@-]{1,64}`, l'identifiant du compte du cockpit), `request_id` (`[A-Za-z0-9_-]{1,64}`, généré s'il manque). Tout autre champ → `bad_request`.
- Requête ≤ 64 Ko, délai de lecture 30 s, 8 traitements simultanés au plus (`busy` au-delà).
- Exceptions `fs_upload` et `fs_write_text` : ligne jusqu'à 12 Mo (morceau de 8 Mo en base64, texte de 5 Mo), `"op"` placé avant `"args"`. Deux requêtes de ce type à la fois.
- Dates `asOf` en millisecondes epoch ; autres horodatages en ISO 8601 UTC (`…Z`).

Codes d'erreur : `unknown_op`, `disabled`, `bad_request`, `invalid_args`, `request_too_large`, `too_large_use_upload`, `not_allowed`, `not_found`, `conflict`, `invalid_org`, `rate_limited`, `busy`, `unavailable`, `command_failed`, `timeout`, `io_error`, `telegram_error`, `internal_error`, `read_only`, `secret`, `secret_content`, `exists`, `cross_owner`, `cross_device`, `bad_offset` (avec `expected_offset`), `size_mismatch`, `too_large`, `no_space`, `global_pause`.

### Fonctions désactivées

- Opération du catalogue dont la fonction n'est pas activée : `{"ok": false, "error": "disabled", "message": "fonction désactivée sur ce serveur : <fonction>"}`.
- Toute autre opération : `unknown_op`.

## Sécurité

- **Catalogue fermé** : dictionnaire `op → handler` ; arguments contrôlés un par un (clés inconnues refusées, types stricts, `re.fullmatch`, listes blanches).
- **Aucun shell** : `subprocess.run([...], timeout=…, stdin=DEVNULL)`, environnement minimal ; arguments validés avant usage, et placés après `--` pour `systemctl`.
- **Écritures atomiques** : temporaire dans le même dossier, `fsync`, `os.replace`, `fsync` du dossier ; liens symboliques refusés.
- **Corbeille, jamais de suppression** : ce qui doit disparaître va dans la corbeille de root (format freedesktop, lue par `trash-cli`) ; si c'est impossible, l'opération échoue et rien n'est effacé. Seul `trash_empty` vide la corbeille (le gateway exige une re-confirmation).
- **Aucun chemin suivi deux fois** : lecture, écriture, mise à la corbeille et restauration ouvrent chaque dossier l'un après l'autre sans suivre de lien, puis agissent sur les descripteurs ouverts. Un agent qui remplace un dossier par un lien pendant l'opération ne fait rien sortir de sa zone.
- **Secrets masqués** : sorties de commandes, journaux et messages d'erreur passent par `mask_secrets` (`*KEY=`, `*TOKEN=`, `PASSWORD=`, `bot<chiffres>:…`, `Authorization:`, `Bearer`, identifiants d'URL, préfixes `sk-`, `ghp_`, `xox*`, `AKIA`…). Fichiers secrets exclus de l'explorateur. Jeton Telegram jamais journalisé ni renvoyé.
- **Journal** `/var/log/cockpit-hostd.log` (0640, JSON par ligne, ajout seul) : `ts`, `request_id`, `actor`, `op`, `args` assainis (longueurs à la place des contenus, `"token":"***"`), `ok`, `duration_ms`, `error`, `peer` (pid/uid/gid via `SO_PEERCRED`).
- **Configuration fermée par défaut** : sans fichier, aucune action ni lecture en liste blanche ; configuration invalide ou clé inconnue → refus de démarrer (`ExecStartPre … check-config`).
- **Sobriété** : `Nice=10`, `CPUQuota=25%`, `MemoryMax=128M`, caches de lecture.

## Catalogue

| op | fonction | args | effet / data |
|---|---|---|---|
| `capabilities` | cœur | aucun | `{version, edition: "apprenant", features: [triées], telegram: bool, cells: [triées]}` |
| `health` | cœur | aucun | `{cpuPct, memTotalMb, memAvailableMb, swapUsedMb, load1, load5, load15, diskPct, stealPct, uptimeS, asOf}` (cache 5 s) |
| `containers` | cœur | aucun | `[{name, status, statusText, health, image, cpuPct, memMb, memLimitMb, actions}]` (cache 10 s) |
| `services` | cœur | aucun | `[{name, active, state, subState, since}]` pour `services.readable` (cache 10 s) |
| `logs` | cœur | `{unit, lines?≤300}` | `{unit, lines, asOf}` pour `logs.units`, lignes masquées |
| `container_action` | cœur | `{name, action: start\|stop\|restart}` | `docker <action> <name>` si `containers.actionable` le permet ; noms contenant une entrée de `containers.protected` toujours refusés |
| `org_read` | cœur | aucun | `{org, sha256, path}` |
| `org_write` | cœur | `{content, expected_sha256}` | validation complète, `conflict` (+ `current_sha256`) si le fichier a changé ; version précédente gardée en `organisation.yaml.prev-<horodatage>` (10 dernières, les plus anciennes à la corbeille) |
| `profile_backup` | cœur | `{cell, profile}` | `{path, bytes, warning}` : archive `tar.gz` du profil sans caches dans `paths.backups_dir` (root 0600, synchrone) |
| `profile_set_bot_token` | cœur | `{cell, profile, token}` | réécrit la seule ligne `TELEGRAM_BOT_TOKEN=` du `.env` du profil (uid/gid de la cellule, 0600, verrou `.env.lock`) ; pris en compte au prochain redémarrage de la cellule |
| `profile_sleep` | cœur | `{cell, profile, sleeping: bool}` | ESTOP natif Hermes (`hermes -p <profil> pause` / `resume` dans `hermes-<cellule>`) ; réveil refusé (`global_pause`) si la cellule entière est en pause |
| `activity_now` | cœur | aucun | `{asOf, agents, links, feed}` : qui travaille, qui délègue à qui, fil des 15 dernières minutes (SQLite en lecture seule, cache 2 s) |
| `notify` | `notify` | `{text: 1..1000}` | message Telegram préfixé `[Cockpit] ` ; réponse `{"message": "message envoyé sur Telegram"}` ; 20 messages par heure (persisté dans `state_dir/notify-rate.json`) |
| `fs_zones` | `files` | aucun | `[{id, label, path, write, available}]` |
| `fs_list` | `files` | `{zone, path?}` | `{zone, path, writable, entries: [{name, type, size, mtime, secret: false}], truncated}` (5000 entrées max) |
| `fs_read` | `files` | `{zone, path, max?≤5 Mo}` | texte `{encoding: "utf-8", content, sha256, editable, masked}` ou binaire `{encoding: "base64", content, mime}` ; `truncated` |
| `fs_download` | `files` | `{zone, path, offset?, id?}` | contenu exact, un morceau de 1 Mo par requête : `{id, name, size, offset, mime, data_b64, final}`. Le premier appel (sans `id`) contrôle tout le fichier ; `secret_content` si c'est un texte qui contient un secret, `too_large` si c'est un texte de plus de 100 Mo ; les appels suivants présentent l'`id` et sont refusés (`conflict`) si le fichier a changé |
| `fs_write_text` | `files` | `{zone, path, content, expected_sha256?, create?}` | écriture atomique ≤ 5 Mo, droits du fichier conservés. Fichier neuf : `create: true`, `exists` si le nom est pris. Fichier existant : `expected_sha256` obligatoire, `conflict` si l'empreinte a changé ; `secret_content` si le fichier actuel contient un secret |
| `fs_mkdir` | `files` | `{zone, path}` | dossier 0755 |
| `fs_rename` | `files` | `{zone, from, to}` | renommage dans la zone, destination existante refusée |
| `fs_move` | `files` | `{zone, from, to_zone, to}` | entre zones de même uid/gid (`cross_owner`) et même disque (`cross_device`) |
| `fs_upload` | `files` | `{zone, path, offset, data_b64, final, size?}` | morceaux ≤ 8 Mo dans un temporaire caché, renommé au morceau final ; 2 Go max ; 1 Go doit rester libre |
| `fs_trash` | `files` | `{zone, path}` | mise à la corbeille ; `cross_device` si elle est sur un autre disque que la zone |
| `trash_list` | `files` | aucun | `[{name, originalPath, deletedAt, type, size}]` (corbeille de root, secrets exclus) |
| `trash_restore` | `files` | `{name}` | remet l'élément à son emplacement d'origine s'il est libre et dans une zone modifiable (sinon `not_allowed` : `sudo trash-restore` dans le terminal) |
| `trash_empty` | `files` | aucun | `trash-empty` |
| `storage` | `storage` | aucun | occupation des zones, de la corbeille et de `/var/log` (`du` en tâche de fond, 10 min), `docker system df`, disque |
| `cleanup_preview` | `storage` | aucun | `{items: [{id, label, count, bytes, available}]}` : cache de build Docker, images orphelines, journaux archivés, corbeille |
| `cleanup_run` | `storage` | `{items: [...]}` | uniquement `docker builder prune -f`, `docker image prune -f`, journaux archivés → corbeille, `trash-empty` ; `{results: [{id, ok, message}]}` |

Explorateur (`files`) : écritures avec l'uid/gid de la zone (jamais de fichier root dans une zone ; zone en écriture avec uid 0 refusée par la configuration) ; `..` et `\` refusés ; liens résolus puis contrôlés, puis descripteurs `O_NOFOLLOW` composant par composant sous Linux. Zone `write: false` → `{"error": "read_only", "message": "Zone en lecture seule."}`. Secrets exclus même par chemin direct : `.env*`, `auth.json`, `*.pem`, `*.key`, `*.p12`, `*.p8`, `id_rsa*`, `*token*.json`, `.netrc`, dossiers `keys/`, `secrets/`, `.ssh/`, `mcp-tokens/`…, et les préfixes `fs.secret_prefixes`.

## Configuration

Fichier `/etc/cockpit-hostd/config.json` (root:root 0600). Les clés absentes reprennent les valeurs par défaut ; une clé inconnue (y compris dans `paths`) fait échouer `check-config`. Exemples : `config.learner.example.json` (ce que génère le plugin pour 2 cellules) et `config.example.json` (exemple complet commenté, 3 cellules).

### `features`

Liste de noms pris dans `files, storage, notify` (constante `FEATURES`). Défaut si la clé est absente : `["files", "storage", "notify"]`. Nom inconnu ou doublon → erreur de configuration.

| fonction | opérations |
|---|---|
| `files` | `fs_*`, `trash_list`, `trash_restore`, `trash_empty` |
| `storage` | `storage`, `cleanup_preview`, `cleanup_run` |
| `notify` | `notify` |

Les opérations du cœur sont toujours actives.

### `cells`

```json
"cells": {
  "admin":    {"uid": 10001, "gid": 10001, "container": "hermes-admin"},
  "business": {"uid": 10002, "gid": 10002, "container": "hermes-business", "data_dir": "/docker/cells/business/data"}
}
```

- Identifiant : `^[a-z][a-z0-9-]{0,30}$` (constante `CELL_NAME_RE`), 8 cellules au plus.
- Clés : exactement `uid`, `gid` (entiers > 0), `container` ; `data_dir` facultatif (chemin absolu), défaut `<paths.cells_dir>/<cellule>/data`.
- Les profils sont lus dans `<data_dir>/profiles/<profil>` (profil `^[a-z0-9][a-z0-9-]{1,40}$`, `default` refusé, lien refusé).
- `activity_now` parcourt les cellules configurées ; sans cellule configurée, il examine les sous-dossiers de `cells_dir` dont le nom respecte `CELL_NAME_RE`, hors `_shared`, qui contiennent `data/` (8 au plus).

### `paths`

| clé | défaut |
|---|---|
| `proc` | `/proc` |
| `disk` | `/` |
| `org_file` | `/docker/cells/_shared/org/organisation.yaml` |
| `cells_dir` | `/docker/cells` |
| `state_dir` | `/var/lib/cockpit-hostd` |
| `trash_bin` / `trash_put_bin` / `trash_empty_bin` | `trash` / `trash-put` / `trash-empty` (commandes du `PATH`) |
| `trash_home` | `/root/.local/share/Trash` |
| `var_log` | `/var/log` |
| `telegram_env` | `/etc/cockpit-hostd/telegram.env` |
| `backups_dir` | `/var/backups/cockpit` (créé en 0700 au premier `profile_backup`) |

Tous les chemins doivent être absolus (sauf les trois commandes de corbeille).

### Autres clés

`socket_path`, `socket_gid` (10050), `log_path`, `max_concurrent`, `request_timeout_s`, `max_request_bytes`, `max_upload_line_bytes`, `containers.actionable` (`{nom: [start|stop|restart]}`), `containers.protected` (défaut `["traefik"]`), `services.readable`, `logs.units`, `logs.max_lines` (≤ 300), `zones` (`{id: {label, path, write, uid, gid}}`, aucune par défaut), `fs.*` (limites et `secret_prefixes`), `org.keep_prev`, `notify.{max_per_hour, api_base (https), timeout_s}`, `cache_ttl_s`.

### Telegram (`notify`, facultatif)

Fichier `paths.telegram_env`, root:root 0600 :

```bash
TELEGRAM_BOT_TOKEN=123456789:AA…
TELEGRAM_CHAT_ID=-1001234567890
```

`ottho-hermes cockpit` l'écrit à partir du bot du Maître et de son premier compte autorisé : c'est ce qui envoie l'alerte à chaque connexion au cockpit. Après un changement de jeton, relancer `sudo ottho-hermes cockpit`.

Les clés `TELEGRAM_ALERT_BOT_TOKEN` / `TELEGRAM_ALERT_CHAT_ID` du même fichier sont acceptées en repli. Fichier absent ou invalide : `notify` répond `unavailable` et `capabilities.telegram` vaut `false`.

## Installation (VPS, root)

```bash
# 1. Groupe d'accès au socket : gid 10050, celui du conteneur du gateway
getent group cockpit || groupadd -g 10050 cockpit

# 2. Code
install -d -m 0755 /usr/local/lib/cockpit-hostd
install -m 0755 cockpit_hostd.py client.py /usr/local/lib/cockpit-hostd/
install -m 0644 README.md /usr/local/lib/cockpit-hostd/

# 3. Configuration (root:root 0600) et Telegram facultatif
install -d -m 0750 /etc/cockpit-hostd
install -m 0600 -o root -g root config.learner.example.json /etc/cockpit-hostd/config.json   # à adapter
# install -m 0600 -o root -g root telegram.env /etc/cockpit-hostd/telegram.env
python3 -I /usr/local/lib/cockpit-hostd/cockpit_hostd.py --config /etc/cockpit-hostd/config.json check-config
python3 -I /usr/local/lib/cockpit-hostd/cockpit_hostd.py validate-org /docker/cells/_shared/org/organisation.yaml

# 4. Service
install -m 0644 cockpit-hostd.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now cockpit-hostd
ls -la /run/cockpit-hostd/        # attendu : dossier 0750 root:cockpit, socket 0660 root:cockpit

# 5. Vérification
python3 /usr/local/lib/cockpit-hostd/client.py capabilities
python3 /usr/local/lib/cockpit-hostd/client.py health
tail -n 3 /var/log/cockpit-hostd.log
```

Journal : `ottho-hermes cockpit` pose `/etc/logrotate.d/cockpit-hostd` (chaque semaine ou à 20 Mo, 12 fichiers gardés). À la main, en écrire l'équivalent : le démon rouvre le fichier à chaque écriture, aucune relance n'est nécessaire.

Côté gateway : monter `/run/cockpit-hostd` (le dossier, pas le socket seul) et donner le gid 10050 au conteneur.

Prérequis de l'hôte : `trash-cli` (`trash`, `trash-put`, `trash-empty`) dans le `PATH` de root, `ionice` (util-linux) pour `storage`, systemd ≥ 248 (`systemctl show --timestamp=utc`). `organisation.yaml` doit être monté **par dossier** dans les cellules : l'écriture atomique change l'inode.

## Mini-parseur YAML

Utilisé quand PyYAML manque. Il couvre le sous-ensemble d'`organisation.yaml` (mappings et listes en bloc ou en ligne, chaînes quotées, `null`, booléens, nombres, commentaires) et **refuse** le reste (ancres, alias, étiquettes, scalaires bloc, tabulations, clés en double, valeurs que PyYAML lirait autrement qu'une chaîne) : un document accepté est lu à l'identique avec PyYAML. Une date sans guillemets (`cree: 2026-11-06`) reste une chaîne dans les deux cas.

## Tests

```bash
cd apps/hostd && python -m unittest discover -s tests -v
```

Commandes système simulées (`subprocess.run` remplacé) ; le serveur socket unix n'est testé que là où `AF_UNIX` existe.

## Limites connues

- Le limiteur de `notify` est par démon (un seul démon par hôte).
- `fs_rename`/`fs_move` : l'absence de la destination est vérifiée juste avant `rename` ; une course très courte reste possible.
- Un envoi interrompu laisse un `.cockpit-upload-*` caché, écrasé au prochain envoi du même chemin.
- `trash_list` ne lit que la corbeille de root. Les zones et `paths.trash_home` doivent être sur le même disque, sinon la mise à la corbeille est refusée.
- `fs_download` : un fichier qui contient un octet nul est tenu pour binaire et rendu tel quel, sans recherche de secret (comme à l'aperçu).
- `profile_backup` et `cleanup_run` sont synchrones : prévoir un délai de réponse long côté gateway.
