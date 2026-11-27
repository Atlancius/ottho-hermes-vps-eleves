# infra — fichiers de déploiement

Rien de secret dans ce dossier. Les secrets vivent seulement sur l'hôte : `infra/cockpit/secrets/` (lisible par l'uid 10050 seulement), `/etc/cockpit-hostd/` (root), les `.env` des cellules.

| Fichier | Destination sur l'hôte |
|---|---|
| `cockpit/Dockerfile`, `cockpit/docker-compose.yml`, `cockpit/docker-compose.traefik-net.yml`, `cockpit/.env.example` | dossier du cockpit copié sur le VPS (le contexte de construction est la racine `cockpit/`) |
| `cockpit/cells.example.json` | modèle de `infra/cockpit/secrets/cells.json` |
| `org/organisation.example.yaml` | modèle de `/docker/cells/_shared/org/organisation.yaml` (écrit ensuite par cockpit-hostd ou à la main) |
| `hooks/team_perimeter.py` | facultatif : `/docker/cells/<cellule>/data/hooks/team_perimeter.py` (root, immuable), avec l'organisation montée en lecture seule sur `/opt/org` |
| `../apps/hostd/` | `/usr/local/lib/cockpit-hostd/`, `/etc/cockpit-hostd/config.json`, service `cockpit-hostd` (voir son README) |

Installation, variables et mise à jour : voir `../README.md`.

Tests du hook : `HOOK=hooks/team_perimeter.py ORG=org/organisation.example.yaml sh hooks/test_team_perimeter.sh` (Python 3 avec PyYAML).
