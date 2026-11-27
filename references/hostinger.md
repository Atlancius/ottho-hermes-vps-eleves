# Spécificités d'un VPS Hostinger

## Reconnaître un VPS Hostinger

L'analyse le détecte par : nom d'hôte `srvNNNNNN`, DNS inverse `*.hstgr.cloud`, projets Docker Manager `/docker/<app>-<4 lettres>`, images `ghcr.io/hostinger/hvps-*`, variable `TRAEFIK_HOST` des projets du catalogue. En cas de doute, demande à la personne.

## Ce que le kit réutilise du catalogue Docker Manager

| Élément | Image ou convention | Comportement du kit |
|---|---|---|
| Traefik | projet catalogue `traefik-xxxx`, réseau hôte, entrées `web`/`websecure`, résolveur `letsencrypt` | réutilisé (`traefik.mode: reuse`) : version épinglée, journal d'accès, santé, options TLS ajoutés avec sauvegarde |
| Hermes Agent | `ghcr.io/hostinger/hvps-hermes-agent` (Hermes officiel + fournisseur Hostinger AI Router + recherche Oxylabs) | base des cellules, figée par empreinte ; dashboard interne avec `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `DASHBOARD_AUTH_SECRET` générés |
| Paperclip | `ghcr.io/hostinger/hvps-paperclip` (crée le compte admin au premier démarrage, ferme l'inscription) | projet catalogue existant réutilisé ; sinon installé dans `/docker/paperclip` avec la même image |
| Noms d'hôte | `<app>-<4 caractères>.srvNNNNNN.hstgr.cloud` | déjà résolus vers le VPS : aucun DNS à créer |

Un Hermes déjà installé par le catalogue (`/docker/hermes-agent-xxxx`, un seul conteneur au dashboard public) n'est **pas** modifié. Propose à la personne de le laisser tel quel, ou de l'arrêter elle-même depuis hPanel une fois les cellules en service (ses données restent dans son dossier).

## Pare-feu géré (hPanel)

En plus d'UFW, Hostinger propose un pare-feu en amont du serveur (il filtre aussi les ports publiés par Docker). Facultatif :

1. hPanel → Profil → API → créer un jeton (portée VPS).
2. La personne le saisit elle-même : `vps.sh cmd secret hostinger`.
3. `vps.sh run security --only hostinger` : crée le pare-feu « ottho-hermes » (SSH, 80, 443), vérifie la règle SSH, **puis** l'active. Un pare-feu déjà actif n'est jamais remplacé.

## Accès au serveur

- hPanel → VPS → Terminal du navigateur : utile si SSH est coupé.
- Si la connexion SSH tombe d'un coup : vérifier d'abord un VPN (certaines IP de VPN sont bloquées), puis hPanel → VPS → Utilisation (CPU bridé).
- Instantané avant les grosses étapes : hPanel → VPS → Instantanés (un clic, gratuit sur la plupart des offres). Conseille-le avant la phase 4.
