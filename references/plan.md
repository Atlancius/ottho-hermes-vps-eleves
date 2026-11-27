# Plan d'installation : `.ottho-hermes/plan.json`

Le plan décrit **tout** ce que le kit déploie. Il ne contient **aucun secret** (le serveur refuse un plan avec un champ `token`, `password`, `secret` ou `api_key`). Il est validé sur l'ordinateur puis sur le serveur :

```bash
bash .ottho-hermes/vps plan validate
bash .ottho-hermes/vps plan derive     # équipes, liens, adresses
bash .ottho-hermes/vps plan org-yaml   # organigramme généré
```

## Exemple complet (deux cellules)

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
| `provider` | `hostinger` ou `generic` |
| `base_domain` | Hostinger : `srvNNNNNN.hstgr.cloud` (les sous-domaines y pointent déjà). Ailleurs : un domaine à toi, avec un enregistrement DNS A par sous-domaine vers l'IP du serveur |
| `hermes.tag` | une version (`v0.22.2`) ; `latest` seulement pour l'image Hostinger, figée par empreinte au déploiement |
| `cells` | 1 à 8 ; `id` en minuscules (`a-z0-9-`) ; `subnet` privé, sans chevauchement ; `mem_limit_mb` 512 à 16384 |
| `agents.profile` | minuscules et chiffres seulement (contrainte Hermes), unique par cellule, jamais `default` |
| `role` | `maitre` (exactement un), `cadre` (rend compte au maître), `equipe` (rend compte à un cadre, **même cellule** que lui), `perso` (hors hiérarchie) |
| `model` | `provider` = identifiant Hermes du fournisseur (`openrouter`, `anthropic`, `openai`, `openai-codex`, `deepseek`, `hostinger-router` avec l'image Hostinger…) ; `model` = identifiant **vérifié** chez ce fournisseur, jamais inventé |
| `traefik.mode` | `reuse` (un Traefik tourne déjà, ex. catalogue Hostinger) ou `install` (exige `acme_email`) |
| `paperclip.hostname`, `cockpit.*` | sous-domaine simple ; sur Hostinger, suffixe aléatoire de 4 caractères comme le catalogue (`cockpit-a1b2`) |

## Ce que le kit en déduit

- Une cellule = un conteneur `hermes-<id>` (uid dédié, volume `/docker/cells/<id>/data`, limite mémoire, réseau propre), une seule gateway qui sert tous ses bots.
- Équipes = un cadre et ses équipiers ; le hook de périmètre empêche un agent de modifier un profil hors de sa branche.
- Un cadre dans une autre cellule que le maître : chaque cellule concernée ouvre un serveur API (port 8642, réseau interne `agent-bus`) ; chaque profil joignable y a sa propre clé, et le maître lui écrit avec `hermes peer dm <profil>`. D'où la règle : un nom de profil est unique sur tout le serveur.
- Dans une même cellule : le Kanban de la cellule sert de bus entre maître, cadres et équipiers.
