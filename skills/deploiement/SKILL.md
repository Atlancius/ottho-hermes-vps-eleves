---
name: deploiement
description: Phase 4 du parcours Ottho Hermes VPS - envoie le plan, prépare le socle Docker, déploie les cellules Hermes et l'organisation (profils, SOUL, garde-fous, hook, Kanban, liens peer), fait saisir les secrets par la personne puis teste les bots Telegram pour de vrai. Déclencheurs - déployer mes agents, installer les cellules, phase 4.
---

# Phase 4 : déploiement propre sur le VPS

Règles : [regles.md](../../references/regles.md). Prérequis : phases 1 à 3 faites, `.ottho-hermes/plan.json` valide. Toutes les commandes passent par `bash .ottho-hermes/vps` (raccourci ci-dessous : `vps.sh`).

Avant de commencer : rappelle l'instantané du VPS (hPanel ou fournisseur) et annonce la durée (10 à 20 minutes, surtout des téléchargements).

## 1. Envoyer le plan

`vps.sh push-plan` (validation locale puis sur le serveur). Erreur : corrige le plan (phase 3) et recommence.

## 2. Socle (`prepare`)

Explique ce qui va se passer, puis après accord : `vps.sh run prepare` avec, selon l'analyse :
- `--install-docker` si Docker est absent ou trop ancien (dépôt officiel Docker). Remplacer un Docker trop ancien **arrête tous les conteneurs en marche** pendant quelques minutes, même ceux que le kit n'a pas créés : le script les liste et s'arrête, sans rien modifier, tant que `--restart-docker` n'est pas ajouté. Montre-lui la liste avant de demander son accord ;
- `--swap 2` si la RAM est juste (< 4 Go) et qu'il n'y a pas de swap ;
- `--restart-docker` seulement si elle accepte une coupure de quelques secondes des conteneurs existants (sinon les réglages s'appliqueront au prochain redémarrage).

Le script crée les réseaux internes (sans Internet) et installe le hook de périmètre. Lis la sortie : chaque ligne ✔ ou !. Un ✘ arrête tout : applique `ottho-hermes-vps:depannage`.

## 3. Cellules et organisation (`deploy`)

`vps.sh run deploy`. Il télécharge l'image, la fige par empreinte, construit l'image des cellules, démarre chaque cellule, crée les profils, écrit les SOUL, applique les garde-fous, le hook, le Kanban et les liens entre cellules, puis relance chaque cellule.
- Connexion coupée en cours : rien n'est perdu, l'étape continue sur le serveur. Reprends le suivi avec `vps.sh run logs deploy`.
- `SOUL modifié … conservé` : normal si quelqu'un a édité un SOUL ; `--force-souls` seulement si elle veut repartir du modèle.
- « Hors plan » en fin de sortie : un agent ou une cellule existe sur le serveur mais plus dans le plan. Il reste en place ; demande-lui s'il faut le garder (l'ajouter au plan) ou le retirer (skill `ottho-hermes-vps:changement`).

## 4. Secrets (la personne les saisit elle-même)

Explique pourquoi : un jeton ou une clé collé dans un chat peut fuiter ; la saisie se fait dans son terminal, masquée, directement vers le serveur.

1. **Clé du fournisseur de modèle** : affiche la commande avec `vps.sh cmd secret model <VARIABLE>` (variable selon [modeles.md](../../references/modeles.md), ex. `OPENROUTER_API_KEY`) et demande-lui de la lancer dans un terminal (Windows : PowerShell ou Terminal ; macOS : Terminal). Pour l'abonnement ChatGPT : `vps.sh cmd secret login <agent> openai-codex`, une fois par agent.
2. **Bots Telegram** : pour chaque agent avec bot, `vps.sh cmd secret telegram <agent>` ; elle colle le jeton de BotFather (invisible à l'écran) puis son identifiant Telegram.
3. Contrôle sans voir les valeurs : `vps.sh run secret list` (tout doit être à « oui »).

Si elle colle un secret dans le chat : ne le répète pas, demande la révocation (BotFather `/revoke` ou console du fournisseur) puis une nouvelle saisie.

## 5. Tests réels

1. `vps.sh run telegram-test` : chaque bot ✔ (jeton valide, accès réservé, connecté à la gateway).
2. `vps.sh run telegram-test --send` : chaque bot lui envoie un message de test (si « écris d'abord /start », elle envoie `/start` au bot puis on relance).
3. **Aller-retour** : elle écrit au maître « Présente-toi et liste ton équipe ». Il doit répondre avec l'organisation réelle. Fais de même avec un cadre. Si un agent ne répond pas : `vps.sh raw sudo -n docker logs --tail 60 hermes-<cellule>` (lis l'erreur : clé de modèle absente, identifiant de modèle inconnu, quota…), corrige, reteste.

La phase n'est terminée que lorsque le maître et chaque cadre ont répondu sur Telegram.

## 6. Enregistrer

`done += ["deploiement"]`, `phase = 5`, note dans `notes` les éventuels avertissements restants.
