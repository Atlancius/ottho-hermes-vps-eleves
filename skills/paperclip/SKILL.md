---
name: paperclip
description: Phase 6 du parcours Ottho Hermes VPS - demande si la personne veut Paperclip (orchestration d'agents par objectifs et budgets) et le déploie proprement derrière Traefik, chez tout hébergeur, avec l'image publique hvps-paperclip figée par empreinte, compte admin saisi par elle, inscription fermée. Déclencheurs - installer paperclip, phase 6.
---

# Phase 6 : Paperclip (facultatif)

Règles : [regles.md](../../references/regles.md). Prérequis : phases 4 et 5. Commandes : `bash .ottho-hermes/vps` (`vps.sh`).

## 1. Expliquer et demander

Paperclip (https://paperclip.ing) organise des agents comme une petite entreprise : objectifs, tâches, budgets, tableau de bord web. Il complète Hermes (agents permanents sur Telegram) pour des missions ciblées. Il consomme 1,2 à 1,6 Go de mémoire.

- RAM disponible < 2 Go après les cellules : déconseille-le.
- Sans domaine (`traefik.mode: "none"`) : Paperclip n'est pas possible (HTTPS obligatoire) ; propose d'ajouter un domaine avec le skill `changement`, ou passe la phase.
- Demande : « On installe Paperclip ? » (rien n'est installé sans un oui). Non : `choices.paperclip = false`, `done += ["paperclip"]`, `phase = 7`, fin de la phase. Dis-lui que la question reviendra à chaque reprise du parcours (skill `start`) et qu'elle peut l'installer plus tard avec ce skill.

## 2. Préparer le plan

- Paperclip du catalogue Hostinger déjà présent (analyse `paperclip`) : il est **réutilisé** (données conservées). `paperclip.hostname` = nom de son projet (ex. `paperclip-wbam`).
- Sinon : `paperclip.hostname` = `paperclip-<4 caractères>` sur Hostinger, ou le sous-domaine choisi (DNS A vers le serveur) ailleurs.
- `paperclip.enabled: true`, `mem_limit_mb: 1600` (1 200 si la RAM est juste). Valide le plan puis `vps.sh push-plan`.

## 3. Compte administrateur (nouvelle installation seulement)

Elle lance elle-même : `vps.sh cmd secret paperclip` (nom, e-mail, mot de passe d'au moins 12 caractères, saisie masquée). Le mot de passe ne sert qu'au premier démarrage, puis il est retiré de l'environnement du conteneur.

## 4. Déployer

`vps.sh run paperclip --dry-run`, résume, puis après accord `vps.sh run paperclip`. Le premier démarrage prend jusqu'à 4 minutes (base de données intégrée, création du compte, fermeture de l'inscription).

## 5. Tester pour de vrai

1. Elle ouvre `https://<paperclip.hostname>.<base_domain>` et se connecte avec son e-mail.
2. Elle vérifie qu'un visiteur ne peut pas créer de compte (page de connexion sans inscription).
3. `vps.sh run verify` : section paperclip sans ✘ (sain, image figée, inscription fermée, HTTPS).

Ensuite, dans Paperclip : créer son entreprise, puis ses premiers agents (fournisseur de modèle dans les réglages de Paperclip). Paperclip se pilote par sa propre interface : le cockpit (phase 8) ne l'affiche pas.

## 6. Enregistrer

`choices.paperclip = true`, `done += ["paperclip"]`, `phase = 7`.
