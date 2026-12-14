# Journal du cockpit (édition élève)

## 2026-12-14 : raccordement aux cellules Hermes 1.0 (jeton de déploiement)

- Symptôme : avec des cellules Hermes v1.0.3, toutes les lectures du cockpit (`/api/profiles`, SOUL, sessions, discussion) répondaient 401 `invalid_or_expired_session`.
- Cause : Hermes 1.0 lie la clé des jetons `basic` au mot de passe et refuse un jeton sans `sid` ; la Webapp de la gateway (servie par l'image Hostinger sur le port 4860) n'accepte en plus que le cookie de connexion ou le jeton de déploiement `HERMES_DASHBOARD_SESSION_TOKEN`.
- Correctif : `cells.json` porte un champ `token` (jeton de déploiement généré par le kit pour chaque cellule) que le gateway présente tel quel (`cellBearer`) ; sans lui, jeton signé de l'ancien format, qui porte désormais `sid` et `jti`. Nouvelle commande `bun src/cli.ts cells-check`, utilisée par `ottho-hermes verify`.
- Preuve : sonde depuis le réseau `cockpit-bus` sur Hermes v1.0.3 (image officielle et image Hostinger) : jeton signé 401, jeton de déploiement 200 sur `/api/profiles`, `/api/profiles/<p>/soul`, `/api/sessions` et ouverture de `/api/ws`. Tests : passerelle 79/79, `tsc` sans erreur.

## 2026-11-06 — la fonction « brainos » devient « galaxy »

- Le second cerveau de Jeff s'appelle désormais Galaxy : la fonction activable `brainos` est renommée `galaxy` (passerelle, client web, hostd, docs, `.env.example`).
- L'ancien nom reste accepté : `COCKPIT_FEATURES=…,brainos` et `"features": ["brainos"]` dans la config hostd sont lus comme `galaxy`. Les installations d'élèves déjà en place n'ont rien à changer.
- La fonction reste inactive dans cette édition. Tests : passerelle 77/77, hostd OK.
