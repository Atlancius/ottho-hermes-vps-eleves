---
name: cockpit
description: Phase 8 du parcours Ottho Hermes VPS - installe l'interface web Cockpit Hermes (édition apprenant) derrière Traefik en HTTPS - construction de l'image, démon hôte au catalogue fermé, connexion aux dashboards internes des cellules, Paperclip si présent, création du compte avec mot de passe et TOTP par la personne. Déclencheurs - installer le cockpit, interface web de mes agents, phase 8.
---

# Phase 8 — Cockpit Hermes

Règles : [regles.md](../../references/regles.md). Prérequis : phases 4, 5 (Traefik) et 7. Commandes : `bash .ottho-hermes/vps` (`vps.sh`).

## 1. Expliquer (4 lignes)

Le cockpit est une page web privée pour voir et piloter tes agents : organisation, discussions, consignes (SOUL), santé du serveur, fichiers des cellules (Paperclip garde sa propre interface : il n'est pas affiché dans le cockpit de cette version). Une seule adresse publique, protégée par identifiant, mot de passe et code à usage unique (application d'authentification). Il passe par les dashboards internes des cellules (jamais publiés) et par un petit service hôte au catalogue d'actions fermé. L'arrêter n'arrête ni les agents ni Telegram.

## 2. Vérifier le plan

`cockpit.enabled: true`, `cockpit.hostname` et `cockpit.native_hostname` (deux sous-domaines : l'interface et les écrans natifs isolés). Il faut un domaine et Traefik (`traefik.mode` `install` ou `reuse`) : sans domaine (`none`), propose d'en ajouter un avec le skill `changement` ou passe cette phase. Hors Hostinger : enregistrements DNS A (et AAAA correct ou absent) vers le serveur. Si modifié : `vps.sh push-plan`.

## 3. Installer

`vps.sh run cockpit --dry-run`, résume, puis après accord `vps.sh run cockpit`. Étapes : construction de l'interface et de l'image (2 à 5 minutes, CPU limité pour ne pas gêner les agents), installation du service hôte `cockpit-hostd`, raccordement des cellules (identifiants internes lus sur le serveur, jamais affichés), démarrage derrière Traefik.

Suivi après coupure : `vps.sh run logs cockpit`.

## 4. Créer son compte (la personne, dans son terminal)

1. Elle installe une application d'authentification sur son téléphone si elle n'en a pas (Google Authenticator, Microsoft Authenticator, 2FAS, Aegis…).
2. Elle lance : `vps.sh cmd cockpit-enroll`. La commande affiche un **lien d'inscription unique valable 24 h**. Ce lien est personnel : ne le colle pas dans le chat.
3. Elle l'ouvre, choisit identifiant et mot de passe (12 caractères minimum), scanne le QR code, entre le code à 6 chiffres. Un seul compte est possible.

## 5. Tester pour de vrai

1. Connexion au cockpit : page d'accueil avec ses cellules et ses agents.
2. Page Agents : l'organisation Maître → cadres → équipe est celle du plan.
3. Ouvrir la discussion avec le maître depuis le cockpit et lui écrire : il répond.
4. `vps.sh run verify` : section cockpit sans ✘ (sain, service hôte actif, chaque cellule jointe par le cockpit, API fermée sans connexion).

## 6. Fin du parcours

`done += ["cockpit"]`. Si le droit sudo temporaire est encore là (`target.sudo = "temporaire"`), applique l'étape 4 de `ottho-hermes-vps:verification` pour le retirer. Puis donne le mode d'emploi final du skill `ottho-hermes-vps:start` (section « Fin du parcours »).
