# Spécificités d'un VPS Hostinger (facultatives)

Tout ce qui suit est un **plus** sur Hostinger : le parcours marche à l'identique chez n'importe quel hébergeur ([hebergeurs.md](hebergeurs.md)).

## Reconnaître un VPS Hostinger

L'analyse le détecte par des signaux forts : DNS inverse `*.hstgr.cloud`, fabricant Hostinger (DMI), variable `TRAEFIK_HOST` en `*.hstgr.cloud` des projets du catalogue, images `ghcr.io/hostinger/hvps-*` d'un projet Docker Manager (pas celles que le kit installe lui-même, comme Paperclip). Un nom d'hôte `srvNNNNNN` seul n'est qu'un indice (`weak_signals`) : d'autres hébergeurs l'utilisent. En cas de doute, demande à la personne.

## Ce que le kit réutilise du catalogue Docker Manager

| Élément | Image ou convention | Comportement du kit |
|---|---|---|
| Traefik | projet catalogue `traefik-xxxx`, réseau hôte, entrées `web`/`websecure`, résolveur `letsencrypt` | réutilisé (`traefik.mode: reuse`) : version épinglée, journal d'accès, santé, options TLS ajoutés avec sauvegarde |
| Hermes Agent | `ghcr.io/hostinger/hvps-hermes-agent` (Hermes officiel + fournisseur Hostinger AI Router + recherche Oxylabs ; `latest` suit Hostinger, la version de Hermes peut changer à une nouvelle installation ; seule l'image officielle fige la version) | base des cellules, figée par empreinte ; depuis Hermes 1.0, l'image sert la Webapp de la gateway sur le port 4860 (et non plus le dashboard autonome) avec `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `DASHBOARD_AUTH_SECRET` générés ; le cockpit s'y connecte avec le jeton de déploiement de la cellule ; l'entrée `ottho-uid-first` du kit garde l'uid de la cellule quand le conteneur est recréé |
| Paperclip | `ghcr.io/hostinger/hvps-paperclip` (crée le compte admin au premier démarrage, ferme l'inscription) | projet catalogue existant réutilisé ; sinon installé dans `/docker/paperclip` avec la même image |
| Noms d'hôte | `<app>-<4 caractères>.srvNNNNNN.hstgr.cloud` | déjà résolus vers le VPS : aucun DNS à créer |

Un Hermes déjà installé par le catalogue (`/docker/hermes-agent-xxxx`, un seul conteneur au dashboard public) n'est **pas** modifié. Propose à la personne de le laisser tel quel, ou de l'arrêter elle-même depuis hPanel une fois les cellules en service (ses données restent dans son dossier).

## Hostinger AI Router

Clé à saisir : `vps.sh cmd secret model AI_ROUTER_API_KEY` (l'ancien nom `NEXOS_API_KEY` est accepté et enregistré sous `AI_ROUTER_API_KEY`, seul nom lu par Hermes 1.0 dans un profil). Fournisseur du plan : `hostinger-router`.

## Pare-feu géré (hPanel)

En plus d'UFW, Hostinger propose un pare-feu en amont du serveur (il filtre aussi les ports publiés par Docker). Facultatif :

1. hPanel → Profil → API → créer un jeton (portée VPS).
2. La personne le saisit elle-même : `vps.sh cmd secret hostinger`.
3. `vps.sh run security --only hostinger` : crée le pare-feu « ottho-hermes » (SSH, 80, 443), vérifie la règle SSH, **puis** l'active. Un pare-feu déjà actif n'est jamais remplacé.

## Accès au serveur

- hPanel → VPS → Terminal du navigateur : utile si SSH est coupé.
- Si la connexion SSH tombe d'un coup : vérifier d'abord un VPN (certaines IP de VPN sont bloquées), puis hPanel → VPS → Utilisation (CPU bridé).
- Instantané avant les grosses étapes : hPanel → VPS → Instantanés (un clic, gratuit sur la plupart des offres). Conseille-le avant la phase 4.
