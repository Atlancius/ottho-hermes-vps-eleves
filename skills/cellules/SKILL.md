---
name: cellules
description: Phase 2 du parcours Ottho Hermes VPS - propose la structuration en un ou plusieurs conteneurs Hermes isolés (cellules) selon la RAM, choisit l'image (catalogue Hostinger ou officielle NousResearch), le domaine et prépare les bots Telegram. Déclencheurs - combien de dockers Hermes, structurer mes cellules, phase 2.
---

# Phase 2 — Structurer les conteneurs Hermes (cellules)

Règles : [regles.md](../../references/regles.md). Lis `state.json` (`analysis`). Rien n'est modifié sur le serveur dans cette phase.

## Explique d'abord (4 lignes)

Une **cellule** est un conteneur Hermes isolé : son propre utilisateur, son volume de données, ses secrets, sa limite mémoire, son réseau. Tous ses agents (profils) partagent une seule passerelle qui gère leurs bots Telegram. Séparer en cellules évite qu'un agent compromis ou en erreur touche les autres. Aucune cellule n'a accès à Docker ni au root du serveur.

## 1. Topologie

Propose selon `analysis.ram_mb` (détails : [catalogue-organisation.md](../../references/catalogue-organisation.md)) :

| RAM | Proposition par défaut |
|---|---|
| < 3,5 Go | 1 cellule `organisation` (1 800 Mo), pas de Paperclip |
| 3,5 à 7 Go | 1 cellule `organisation` (2 500 Mo) ; Paperclip possible mais serré |
| ≥ 7 Go | 2 cellules : `direction` (1 500 Mo : maître + cadres système) et `equipes` (2 500 Mo : cadres métier et leurs équipes) ; + `perso` (1 000 Mo) si agents privés |

Demande (question à choix, la recommandation en premier) et laisse-la ajuster noms et mémoire. Contrôle : somme des limites + Paperclip (1 600) + cockpit (300) + 1 000 de marge ≤ RAM totale ; sinon réduis ou propose `prepare --swap 2` (fichier d'échange) en phase 4.

Pour chaque cellule : `id` (minuscules, chiffres, tirets), `label` (affiché), `mem_limit_mb`, `subnet` : `172.31.<n>.0/24` avec n = 1, 2, 3… en vérifiant qu'aucun réseau Docker existant ne l'utilise (analyse : `docker.networks`, inspecter si besoin avec `vps.sh raw docker network inspect <nom> --format '{{json .IPAM.Config}}'`).

## 2. Image Hermes

- **Hostinger** détecté : image du catalogue Docker Manager `ghcr.io/hostinger/hvps-hermes-agent`, tag `latest` (figée par empreinte au premier déploiement) ; elle ajoute le fournisseur Hostinger AI Router. `provider: "hostinger"`.
- **Autre hébergeur** : image officielle `nousresearch/hermes-agent` avec une version précise. Vérifie la dernière version publiée (https://github.com/NousResearch/hermes-agent/releases) ; préfère une version sortie depuis au moins quelques jours à celle du jour même. `provider: "generic"`.

Si un Hermes existe déjà (analyse `hermes`) : on ne le touche pas. Les nouvelles cellules sont indépendantes ; explique ce que deviendra l'ancien (laissé tel quel, ou arrêté par elle plus tard).

## 3. Domaine et Traefik

- Hostinger : `base_domain = analysis.traefik_host` (ex. `srv123456.hstgr.cloud`) ; les sous-domaines y pointent déjà.
- Sinon : demande son domaine. Pour chaque sous-domaine prévu (cockpit, natif, paperclip), il faudra un enregistrement DNS **A** vers l'IP du serveur (fais-le vérifier avant la phase 5).
- `traefik.mode` : `reuse` si un Traefik tourne (reprends `certresolver` de l'analyse, `entrypoint` = `websecure`), sinon `install` (demande l'e-mail pour Let's Encrypt → `acme_email`).

## 4. Bots Telegram à préparer

Explique : un bot par agent qui lui parle (maître, cadres, agents perso). Le nombre exact sera fixé en phase 3. Donne le guide [telegram.md](../../references/telegram.md) (création via @BotFather, identifiant via @userinfobot) et précise : **ne colle aucun jeton ici**, tu les saisiras toi-même en phase 4. Elle peut créer les bots maintenant ou en phase 4.

## 5. Enregistrer

`choices.cells` (liste), `choices.hermes_image`, `choices.hermes_tag`, `choices.provider`, `choices.base_domain`, `choices.traefik`, `choices.acme_email` si `install` ; `done += ["cellules"]`, `phase = 3`.
