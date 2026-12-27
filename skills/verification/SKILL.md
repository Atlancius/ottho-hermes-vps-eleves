---
name: verification
description: Phase 7 du parcours Ottho Hermes VPS - contrôle complet de l'installation par leur effet réel (santé des cellules, garde-fous testés, hook, liens peer, Telegram, TLS, pare-feu, fail2ban, SSH, Paperclip), correction des écarts et test de bout en bout sur Telegram ; retire le droit sudo temporaire. Déclencheurs - vérifier mon installation, tout fonctionne, phase 7.
---

# Phase 7 : vérification complète

Règles : [regles.md](../../references/regles.md). Commandes : `bash .ottho-hermes/vps` (`vps.sh`).

Objectif : zéro ✘, chaque ! expliqué, et une preuve réelle côté Telegram. Une commande qui réussit n'est pas une preuve suffisante.

## 1. Contrôle automatique

`vps.sh run verify`. Il teste :
- système (disque, mémoire, redémarrage en attente), Docker (réglages du démon, ports publiés, conteneurs privilégiés, socket Docker) ;
- chaque cellule : santé, gateway unique servant tous les profils, aucun dashboard exposé, hook qui **bloque vraiment** une écriture hors périmètre, Kanban ;
- chaque agent : SOUL, approbations `smart`, verdict de refus réel sur `rm -rf /` et sur la lecture d'un `.env` (liste deny du kit), hook autorisé, bot Telegram connecté ;
- organisation, liens entre cellules (pair enregistré, serveur API joignable et protégé par clé), agents et cellules présents sur le serveur mais absents du plan (« hors plan ») ;
- bord public : Traefik épinglé et journalisé, HTTPS valide, HSTS, redirection HTTP→HTTPS (rien à contrôler sans domaine, `traefik.mode: "none"`) ;
- pare-feu, fail2ban, SSH, mises à jour ; Paperclip ; cockpit (s'il est installé : sain, service hôte, chaque cellule réellement jointe par le cockpit).

## 2. Corriger

Pour chaque ✘ : explique-le en une phrase, applique la correction affichée (après accord si elle modifie le serveur), relance `verify`. Boucle au plus 3 fois par problème ; au-delà, `ottho-hermes-vps:depannage` puis demande-lui si on continue.

Les ! acceptables (ex. redémarrage en attente, SSH par mot de passe gardé volontairement) sont notés dans `notes` avec la raison.

## 3. Test de bout en bout

1. `vps.sh run verify --deep` : envoie un court message à chaque agent et vérifie qu'il répond (coût : quelques centimes).
2. Sur Telegram, elle demande au maître : « Confie à <cadre> une tâche simple : <exemple tiré de sa mission>, et préviens-moi quand c'est fait. » Suis la carte côté serveur : `vps.sh raw sudo -n docker exec -u hermes hermes-<cellule du cadre> hermes kanban list` (même cellule) ou attends le compte rendu (autre cellule, par `hermes peer`).
3. La boucle est prouvée quand le maître rapporte le résultat du cadre.

## 4. Retirer le droit temporaire

Si `target.sudo = "temporaire"` : elle lance elle-même `ssh -t <hôte> sudo rm /etc/sudoers.d/ottho-hermes-temp`. Explique qu'ensuite, pour utiliser le kit, il faudra relancer la commande de la phase 1 (ou passer par root par clé). Mets `target.sudo = "retire"`.

À faire seulement si la phase 8 (cockpit) est faite ou refusée ; sinon, retire-le à la fin de la phase 8.

## 5. Enregistrer

`done += ["verification"]`, `phase = 8`, résumé du bilan (`ok/warn/fail`) dans `notes`.
