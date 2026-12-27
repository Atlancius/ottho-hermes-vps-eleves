# Plan d'installation : `.ottho-hermes/plan.json`

Le plan décrit **tout** ce que le kit déploie. Il ne contient **aucun secret** (le serveur refuse un plan avec un champ `token`, `password`, `secret` ou `api_key`). Il est validé sur l'ordinateur puis sur le serveur :

```bash
bash .ottho-hermes/vps plan validate
bash .ottho-hermes/vps plan derive     # équipes, liens, adresses
bash .ottho-hermes/vps plan org-yaml   # organigramme généré
```

## Exemple minimal (tout hébergeur, sans domaine : agents sur Telegram)

```json
{
  "schema": 1,
  "provider": "generic",
  "owner_name": "Camille",
  "timezone": "Europe/Paris",
  "hermes": { "image": "nousresearch/hermes-agent", "tag": "v1.0.8" },
  "traefik": { "mode": "none" },
  "cells": [ { "id": "organisation", "subnet": "172.31.1.0/24", "mem_limit_mb": 2500 } ],
  "agents": [
    { "id": "maitre", "profile": "maitre", "cell": "organisation", "role": "maitre", "name": "Maître",
      "mission": "Piloter l'organisation et me rendre compte chaque matin.", "reports_to": null,
      "model": { "provider": "openrouter", "model": "<identifiant vérifié chez le fournisseur>" } }
  ],
  "paperclip": { "enabled": false },
  "cockpit": { "enabled": false }
}
```

Avec un domaine à toi (n'importe quel registraire) : `base_domain`, `acme_email`, `traefik.mode: "install"` (ou `reuse` si un Traefik tourne déjà), puis cockpit et Paperclip si tu les veux.

## Exemple complet (deux cellules, VPS Hostinger)

```json
{
  "schema": 1,
  "provider": "hostinger",
  "base_domain": "srv123456.hstgr.cloud",
  "acme_email": "moi@exemple.fr",
  "owner_name": "Camille",
  "timezone": "Europe/Paris",
  "language": "français",
  "hermes": { "image": "ghcr.io/hostinger/hvps-hermes-agent", "tag": "latest" },
  "traefik": { "mode": "reuse", "entrypoint": "websecure", "certresolver": "letsencrypt" },
  "network": {
    "bus_name": "cockpit-bus", "bus_subnet": "172.31.20.0/24",
    "agent_bus_name": "agent-bus", "agent_bus_subnet": "172.31.30.0/24"
  },
  "cells": [
    { "id": "direction", "label": "DIRECTION", "subnet": "172.31.1.0/24", "mem_limit_mb": 1500 },
    { "id": "equipes", "label": "ÉQUIPES", "subnet": "172.31.2.0/24", "mem_limit_mb": 2500 }
  ],
  "agents": [
    { "id": "maitre", "profile": "maitre", "cell": "direction", "role": "maitre", "name": "Maître",
      "mission": "Piloter l'organisation et me rendre compte chaque matin.", "reports_to": null, "bot": true,
      "model": { "provider": "openrouter", "model": "<identifiant vérifié chez le fournisseur>" } },
    { "id": "veille", "profile": "veille", "cell": "equipes", "role": "cadre", "name": "Veille",
      "mission": "Surveiller mon marché et résumer les nouveautés utiles.", "reports_to": "maitre", "bot": true,
      "model": { "provider": "openrouter", "model": "<…>" } },
    { "id": "redacteur", "profile": "redacteur", "cell": "equipes", "role": "equipe", "name": "Rédacteur",
      "mission": "Rédiger les synthèses demandées par Veille.", "reports_to": "veille", "bot": false,
      "model": { "provider": "openrouter", "model": "<…>" } }
  ],
  "paperclip": { "enabled": true, "hostname": "paperclip-a1b2", "mem_limit_mb": 1600 },
  "cockpit": { "enabled": true, "hostname": "cockpit-a1b2", "native_hostname": "natif-a1b2" }
}
```

## Règles de validation (résumé)

| Élément | Règle |
|---|---|
| `provider` | `generic` (tout hébergeur, image officielle) ou `hostinger` (catalogue Docker Manager, pare-feu hPanel en option) |
| `base_domain` | tout hébergeur : un domaine à toi, avec un enregistrement DNS A par sous-domaine vers l'IP du serveur (et un AAAA correct ou absent si le serveur a une IPv6). Hostinger : `srvNNNNNN.hstgr.cloud` (les sous-domaines y pointent déjà). Facultatif avec `traefik.mode: "none"` |
| `hermes.tag` | une version (`v1.0.8` par défaut, image `nousresearch/hermes-agent`) ; `latest` seulement pour l'image Hostinger, figée par empreinte au déploiement |
| `cells` | 1 à 8 ; `id` en minuscules (`a-z0-9-`) ; `subnet` privé, sans chevauchement ; `mem_limit_mb` 512 à 16384 |
| `agents.profile` | minuscules et chiffres seulement (contrainte Hermes), unique sur tout le serveur (même entre deux cellules), jamais `default` |
| `agents.status` | facultatif : `active` (défaut) ou `sleeping` (agent en sommeil, simple indication dans l'organigramme) |
| `role` | `maitre` (exactement un), `cadre` (rend compte au maître), `equipe` (rend compte à un cadre, **même cellule** que lui), `perso` (hors hiérarchie) |
| `model` | `provider` = identifiant Hermes du fournisseur (`openrouter`, `anthropic`, `openai`, `openai-codex`, `deepseek`, `hostinger-router` avec l'image Hostinger…) ; `model` = identifiant **vérifié** chez ce fournisseur, jamais inventé |
| `traefik.mode` | `install` (le kit installe Traefik, exige `acme_email`), `reuse` (un Traefik tourne déjà, ex. catalogue Hostinger) ou `none` (aucune entrée web : ni cockpit ni Paperclip, pas de domaine) |
| `paperclip.hostname`, `cockpit.*` | sous-domaine simple ; sur Hostinger, suffixe aléatoire de 4 caractères comme le catalogue (`cockpit-a1b2`) |

## Ce que le kit en déduit

- Une cellule = un conteneur `hermes-<id>` (uid dédié, volume `/docker/cells/<id>/data`, limite mémoire, réseau propre), une seule gateway qui sert tous ses bots.
- L'uid et l'adresse interne d'une cellule sont attribués à son premier déploiement et gardés dans `/opt/ottho-hermes/state/cells.json` : l'ordre du plan ne compte pas. Une nouvelle cellule prend le premier numéro libre, jamais celui d'une cellule dont le dossier existe encore, même mise à l'écart.
- Retirer un agent ou une cellule du plan ne l'arrête pas : `deploy` et `verify` le signalent, `ottho-hermes retire` l'archive et le met à l'écart (skill `changement`).
- Équipes = un cadre et ses équipiers ; le hook de périmètre empêche un agent de modifier un profil hors de sa branche.
- Un cadre dans une autre cellule que le maître : chaque cellule concernée ouvre un serveur API (port 8642, réseau interne `agent-bus`) ; chaque profil joignable y a sa propre clé, et le maître lui écrit avec `hermes peer dm <profil>`. D'où la règle : un nom de profil est unique sur tout le serveur.
- Dans une même cellule : le Kanban de la cellule sert de bus entre maître, cadres et équipiers.
