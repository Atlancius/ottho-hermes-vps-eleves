# Journal du cockpit (édition élève)

## 2026-12-27 : corrections de sécurité et de fiabilité

Fichiers :

- Corbeille : la restauration pouvait écrire hors d'une zone (dossier d'origine remplacé par un lien). Mise à la corbeille et restauration passent par des descripteurs ouverts sans suivre de lien, et seulement vers une zone modifiable.
- « Nouveau fichier » écrasait un fichier du même nom. Création exclusive (`create`), le cockpit affiche que le nom est pris ; un fichier existant ne s'enregistre plus sans l'empreinte lue.
- Téléchargement : coupé à 5 Mo et secrets remplacés par `***` sans le dire. Contenu exact par morceaux de 1 Mo ; un texte qui contient un secret est refusé avec un message.
- Un enregistrement remettait les droits à 0644. Ils sont conservés.
- Le masquage des secrets pouvait bloquer le démon sur un fichier construit pour cela (temps quadratique). Expressions réécrites, 0 écart sur 400 000 textes tirés au hasard.

Accès :

- Écrans natifs : une écriture ou un WebSocket venu d'un autre site était accepté. L'origine est contrôlée.
- La déconnexion laissait ouverts le chat, le terminal natif et le flux d'activité. Ils se ferment.
- Une cellule pouvait inventer son adresse (`X-Forwarded-For`) et échapper au blocage des essais de connexion. Seul Traefik est cru (`COCKPIT_TRUSTED_PROXIES`, remplace `COCKPIT_TRUST_PROXY`).
- Un code TOTP présenté deux fois en même temps ouvrait deux sessions.
- Des essais de connexion envoyés tous en même temps échappaient au blocage après 5 échecs (20 essais sur 20 vérifiés). Chaque essai est compté avant d'être vérifié.
- Attaque répartie sur beaucoup d'adresses : au-delà de 30 échecs en 15 minutes, les essais passent un par un, toutes les 2 secondes. Une adresse déjà connectée depuis 24 h n'attend pas. La re-confirmation par code se compte par session.
- Le lien d'inscription n'est plus envoyé sur Telegram : l'agent qui tient le bot pouvait le lire.
- Nouvelle commande `reset-account` (`sudo ottho-hermes cockpit-reset`) pour un mot de passe ou un téléphone perdu.
- L'alerte Telegram à chaque connexion était annoncée mais jamais réglée par l'installation. Le kit la règle avec le bot du Maître et envoie un message d'essai.

Agents :

- Suppression refusée par Hermes : l'agent disparaissait quand même de l'organisation. Il y reste, avec le message d'erreur.
- Création : identifiant ou rattachement refusé avant de créer le profil dans Hermes.
- Demande d'accord d'Hermes 1.1 (tâches planifiées groupées) : chaque tâche est affichée avant l'accord.
- Une date sans guillemets dans `organisation.yaml` faisait échouer les lectures.

Interface : à l'ouverture d'une fenêtre, le champ à remplir a le focus (Entrée fermait la fenêtre au lieu de valider).

Divers : `%` isolé dans une adresse (400 au lieu de 500), purge des sessions et du journal, rotation de `/var/log/cockpit-hostd.log`, fonctions d'une autre édition retirées (elles étaient toujours inactives), ancien hook `infra/hooks/` retiré (celui du kit le remplace), dépendances mises à jour (0 avis `bun audit`), image Bun 1.4.5.

Limite documentée : toutes les cellules partagent la même origine native (voir `README.md`, Sécurité).

## 2026-12-14 : raccordement aux cellules Hermes 1.0 (jeton de déploiement)

- Symptôme : avec des cellules Hermes v1.0.3, toutes les lectures du cockpit (`/api/profiles`, SOUL, sessions, discussion) répondaient 401 `invalid_or_expired_session`.
- Cause : Hermes 1.0 lie la clé des jetons `basic` au mot de passe et refuse un jeton sans `sid` ; la Webapp de la gateway (servie par l'image Hostinger sur le port 4860) n'accepte en plus que le cookie de connexion ou le jeton de déploiement `HERMES_DASHBOARD_SESSION_TOKEN`.
- Correctif : `cells.json` porte un champ `token` (jeton de déploiement généré par le kit pour chaque cellule) que le gateway présente tel quel (`cellBearer`) ; sans lui, jeton signé de l'ancien format, qui porte désormais `sid` et `jti`. Nouvelle commande `bun src/cli.ts cells-check`, utilisée par `ottho-hermes verify`.
- Preuve : sonde depuis le réseau `cockpit-bus` sur Hermes v1.0.3 (image officielle et image Hostinger) : jeton signé 401, jeton de déploiement 200 sur `/api/profiles`, `/api/profiles/<p>/soul`, `/api/sessions` et ouverture de `/api/ws`. Tests : passerelle 79/79, `tsc` sans erreur.

## 2026-11-06 : fonction renommée

- Une fonction activable, inactive dans cette édition, change de nom. L'ancien nom reste accepté dans les configurations déjà en place. Tests : passerelle 77/77, hostd OK. (Fonction retirée le 2026-12-27.)
