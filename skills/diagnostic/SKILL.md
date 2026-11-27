---
name: diagnostic
description: Diagnostic en lecture seule du VPS et de l'installation Hermes, avec ou sans terminal - mesures du serveur, cellules, agents, sauvegardes, sources datées, rien n'est modifié. Marche aussi dans ChatGPT avec les connecteurs disponibles (Hostinger, GitHub). Déclencheurs - diagnostique mon VPS, est-ce que tout va bien, état réel de mon serveur, audit en lecture seule.
---

# Diagnostic (lecture seule)

Règles : [regles.md](../../references/regles.md). Rien n'est modifié, aucun message n'est envoyé à un agent, aucun service n'est relancé. Le but : un constat sourcé et daté, ou un diagnostic partiel qui dit exactement ce qui manque.

## 1. Outils réellement disponibles

Fais l'inventaire avant de conclure quoi que ce soit, et dis-le à la personne en une ligne :

- **Terminal** (ordinateur avec SSH vers le VPS, ou terminal sur le VPS) : le lanceur `bash .ottho-hermes/vps` (`vps.sh`) ; s'il manque, crée-le comme à l'étape 0 du skill `start`.
- **Connecteurs** (ChatGPT, ou tout agent sans terminal) : inventaire et métriques du VPS (connecteur Hostinger), dépôt de code (connecteur GitHub). Respecte leurs permissions ; n'ajoute ni connecteur, ni compte, ni secret sans le demander.
- **Rien de tout ça** : dis-le. Donne les commandes à lancer elle-même (`vps.sh run status`, `vps.sh run verify`) et demande-lui de coller la sortie (jamais un secret).

Un outil qui manque donne un diagnostic **partiel**, jamais un résultat inventé.

## 2. Identifier la bonne cible

- Cible : `target` de `.ottho-hermes/state.json`, ou le VPS désigné par la personne. Avec un connecteur Hostinger, retrouve-le dans l'inventaire de son compte et fais-lui confirmer (nom, IP) avant de lire quoi que ce soit.
- Un nom de conteneur ne prouve pas un rôle. Le rôle d'un agent se confirme par son profil, sa cellule (`hermes-<cellule>`) et l'organigramme du kit (`/docker/cells/_shared/org/organisation.yaml`).

## 3. Lectures utiles, bornées

Avec le terminal, dans cet ordre, en t'arrêtant dès que la question est tranchée :

| Question | Lecture |
|---|---|
| État général | `vps.sh run status` |
| Contrôle complet | `vps.sh run verify` (`--json` pour le détail) |
| Ressources et existant | `vps.sh run analyse --pretty` |
| Secrets présents (oui/non) | `vps.sh run secret list` |
| Bots Telegram | `vps.sh run telegram-test` |
| Une cellule précise | `vps.sh raw sudo -n docker logs --tail 80 hermes-<cellule>` |
| Journal du kit | `vps.sh raw sudo -n tail -n 80 /var/log/ottho-hermes/kit.log` |

Avec un connecteur Hostinger : état du VPS, CPU, RAM, disque, sauvegardes et instantanés (date, dernière restauration possible). Avec GitHub : version du plugin et du kit installés.

Interdit, même pour « voir » : `.env`, `auth.json`, `docker inspect` complet, `env`, `git remote -v` avec jeton, configurations SSH complètes, journaux bruts sans filtre. Une sortie qui contient un secret ne se recopie pas : signale-le et propose la révocation à son propriétaire.

## 4. Distinguer les sources

Pour chaque constat, dis d'où il vient et quand :

- **mesure** (commande ou connecteur, horodatée) ;
- **déclaration** (ce qu'un agent ou un fichier affirme) : à confirmer par une mesure ;
- **ancien** (cache, vieille session, message d'hier) : ne prouve pas l'état présent.

Une commande qui réussit ne prouve pas que le service marche. La preuve d'un agent, c'est `verify` au vert **et** un vrai message Telegram qui reçoit une réponse (c'est la personne qui l'envoie).

## 5. Restitution

En 10 lignes maximum : ce qui marche (preuve), ce qui ne marche pas (preuve), ce qui n'a pas pu être vérifié (outil manquant), la prochaine action. Une panne → skill `depannage`. Une modification souhaitée → skill `changement` (on prépare un plan, on ne modifie pas d'ici).
