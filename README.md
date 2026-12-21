# Ottho Hermes VPS

Plugin pour **Claude Code**, **Codex** et **ChatGPT** : il t'accompagne pas à pas pour installer sur **ton** VPS une organisation d'agents [Hermes Agent](https://hermes-agent.nousresearch.com) (Nous Research) qui te parlent sur Telegram, avec un vrai niveau de sécurité et une vérification complète à la fin.

N'importe quel hébergeur convient (OVHcloud, Hostinger, Hetzner, Scaleway, Contabo, DigitalOcean, Ionos…) : un VPS Ubuntu ou Debian avec un accès SSH suffit. Sur Hostinger, le kit sait en plus réutiliser le catalogue Docker Manager et le pare-feu hPanel ; sur OVHcloud, lis d'abord la section dédiée de [references/hebergeurs.md](references/hebergeurs.md) (gamme, Edge Network Firewall, IPv6). Version de Hermes proposée par défaut : **v1.0.8** (image officielle `nousresearch/hermes-agent`, figée par empreinte).

```
Toi (Telegram)
   │
   ▼
Maître ── pilote, vérifie, te rend compte
├── Cadre « Veille »   (bot Telegram) ── Équipier « Rédacteur »
├── Cadre « Contenu »  (bot Telegram)
└── Cadre « Sécurité » (bot Telegram)
```

## Ce que fait le parcours

| Phase | Résultat |
|---|---|
| 1. Analyse | connexion au serveur (SSH depuis ton ordinateur, ou directement sur le VPS), lecture seule de l'existant : ressources, Docker, Hermes, Traefik, Paperclip, pare-feu, réseau (IP, IPv6), hébergeur détecté |
| 2. Cellules | un ou plusieurs conteneurs Hermes isolés, selon ta RAM ; image officielle Hermes v1.0.8 (ou, sur Hostinger, celle du catalogue Docker Manager) |
| 3. Organisation | ton Maître, tes cadres et leurs équipes, leurs missions, les modèles d'IA par rôle |
| 4. Déploiement | cellules, agents, garde-fous, bots Telegram ; tu saisis toi-même les secrets |
| 5. Sécurité | Traefik (HTTPS strict, si tu as un domaine), pare-feu UFW (+ pare-feu hPanel en option sur Hostinger), fail2ban, SSH par clé, mises à jour automatiques |
| 6. Paperclip | **facultatif** : proposé, jamais imposé ; un refus n'installe rien et la question revient à chaque reprise du parcours ; derrière HTTPS, inscription fermée |
| 7. Vérification | tous les contrôles par leur effet réel + un aller-retour sur Telegram |
| 8. Cockpit | l'interface web Cockpit Hermes pour voir et piloter tes agents (avec un domaine) |

Durée : 1 h à 2 h. Tu peux t'arrêter et reprendre à tout moment.

## Prérequis

- Un VPS Linux **Ubuntu 22.04+ ou Debian 12+** chez l'hébergeur de ton choix, 4 Go de RAM minimum (8 Go conseillés pour plusieurs cellules et Paperclip), 20 Go de disque libre, accès SSH par root ou par un compte sudo. Docker est installé par le kit s'il manque (pas de Docker Manager ni de panneau requis).
- Claude Code ou Codex (ChatGPT), sur ton ordinateur (Windows, macOS, Linux) ou directement sur le VPS (connecté en SSH). Sous Windows : Git for Windows (il fournit `bash`).
- Telegram sur ton téléphone.
- Un fournisseur de modèles : clé API (OpenRouter, Anthropic, OpenAI, DeepSeek…), abonnement ChatGPT, ou crédits Hostinger AI Router (image Hostinger).
- **Facultatif** : un nom de domaine dont tu gères le DNS (n'importe quel registraire), pour le cockpit et Paperclip en HTTPS. Sans domaine, tes agents fonctionnent sur Telegram (`traefik.mode: "none"`). Sur Hostinger, le sous-domaine `srvNNNNNN.hstgr.cloud` est déjà prêt.
- Si ton hébergeur filtre en amont (pare-feu cloud, groupe de sécurité), SSH, 80 et 443 doivent y être ouverts. Guide par hébergeur : [references/hebergeurs.md](references/hebergeurs.md).

## Installation

Dans ton terminal, sur ton ordinateur ou sur le VPS :

**Claude Code**

```bash
claude plugin marketplace add https://github.com/Atlancius/ottho-hermes-vps-eleves.git && claude plugin install ottho-hermes-vps@ottho
```

Puis lance `claude` dans le dossier de ton choix et tape `/ottho-hermes-vps:start`.

**Codex (ChatGPT)**

```bash
codex plugin marketplace add https://github.com/Atlancius/ottho-hermes-vps-eleves.git && codex plugin add ottho-hermes-vps@ottho
```

Puis lance Codex en accès complet dans le dossier de ton choix (le parcours utilise `ssh`, `sudo` et `docker`, bloqués par le bac à sable par défaut ; chaque action sur le serveur reste annoncée et validée) :

```bash
codex --sandbox danger-full-access --ask-for-approval on-request
```

Dans l'application Codex : permissions « Accès complet ». Ensuite, demande « Installe mon équipe d'agents Hermes sur mon VPS » (ou mentionne le skill `ottho-hermes-vps:start`).

**ChatGPT**

Importe le zip `ottho-hermes-vps-<version>-chatgpt.zip` (fourni par ton formateur) comme plugin dans ChatGPT. Utilise ChatGPT avec accès à ton ordinateur (application avec terminal, accès complet pour ce dossier) : le parcours lance `ssh` depuis ton PC vers le VPS. Ensuite, demande « Installe mon équipe d'agents Hermes sur mon VPS » (ou `$start`). Dans un ChatGPT sans accès à ta machine, l'agent te le dira : il ne peut pas joindre ton serveur pour installer, mais le skill `diagnostic` peut tout de même lire ton VPS avec le connecteur Hostinger.

**Sur le VPS directement** : connecte-toi en SSH (ou ouvre le serveur dans l'application ChatGPT, Codex ou Claude en connexion distante), installe l'agent et le plugin là-bas, puis choisis « directement sur le VPS » à la phase 1.

Autres skills : `statut` (où j'en suis), `diagnostic` (état réel du serveur, lecture seule), `depannage` (un problème), `changement` (modifier ton installation plus tard : plan, sauvegarde, accord, vérification), et chaque phase séparément (`securite`, `verification`…). Sous Claude Code : `/ottho-hermes-vps:<skill>`.

## Sécurité : ce que le kit garantit

- **Aucun secret dans la conversation.** Jetons Telegram, clés et mots de passe sont saisis par toi, dans ton terminal, en saisie masquée, et vont directement dans des fichiers protégés (600) du serveur.
- **Agents isolés** : chaque cellule a son utilisateur, son volume, ses secrets, sa limite mémoire et son réseau. Aucune n'a le socket Docker ni le root du serveur. Les dashboards Hermes ne sont jamais publiés sur Internet.
- **Garde-fous Hermes actifs et testés** : approbations `smart`, tâches planifiées et requêtes uniques en refus, liste de commandes interdites commune (testée sur `rm -rf /`), masquage des secrets, hook qui empêche un agent de modifier un autre agent hors de sa branche ou d'écrire hors de l'organigramme (testé). Ces garde-fous sont un filet : la vraie frontière est la cellule, d'où le conseil de placer à part les agents qui lisent des contenus extérieurs.
- **Bots verrouillés** : seuls tes identifiants Telegram peuvent parler à tes agents.
- **Bord public durci** : une seule entrée HTTPS (Traefik), TLS ≥ 1.2, en-têtes de sécurité, limitation de débit, fail2ban, pare-feu, SSH par clé.
- **Réversible** : images figées par empreinte, chaque fichier modifié sauvegardé dans `/opt/ottho-hermes/backups/`, étapes rejouables. Fais un instantané du VPS avant la phase 4 (hPanel sur Hostinger, console de ton hébergeur ailleurs).

## Sur le serveur

Le kit s'installe dans `/opt/ottho-hermes` et ajoute la commande `ottho-hermes` (en root) : `analyse`, `prepare`, `deploy`, `secret`, `telegram-test`, `security`, `paperclip`, `cockpit`, `verify`, `status`, `logs`. Les cellules vivent dans `/docker/cells/<cellule>/`, l'organisation dans `/docker/cells/_shared/org/organisation.yaml`.

## Contenu du dépôt

| Dossier | Rôle |
|---|---|
| `skills/` | le parcours interactif (une phase par skill) |
| `references/` | règles, format du plan, catalogue d'organisation, Telegram, modèles, hébergeurs (tout VPS, OVHcloud), Hostinger |
| `scripts/vps.sh` | pont entre l'agent (Claude Code ou Codex) et le serveur (SSH ou local) ; `link` crée le lanceur `.ottho-hermes/vps` |
| `kit/` | le kit serveur : étapes, modèles Docker, SOUL, garde-fous, hook |
| `cockpit/` | l'interface Cockpit Hermes (édition apprenant) |
| `.claude-plugin/`, `.codex-plugin/`, `.agents/plugins/`, `plugin.json`, `skills/*/agents/openai.yaml` | manifestes pour Claude Code, Codex et ChatGPT ; `scripts/build-chatgpt-zip.py` fabrique le zip ChatGPT |
| `assets/` | logo et visuel |
| `tests/` | tests automatiques (plan, modèles, hook, compatibilité Hermes 1.0) : `python -m unittest discover -s tests` ; bout en bout : `tests/e2e/` |

## Compatibilité Hermes

| Hermes | État |
|---|---|
| v1.0.8 (défaut) | testé de bout en bout par le kit 2.1.2 le 21/12/2026 (image officielle, avec et sans domaine, Paperclip, cockpit, mise à jour depuis v1.0.6), voir `tests/e2e/` et l'historique |
| v1.0.6 | testé de bout en bout par les kits 2.0.0 et 2.1.0 (image officielle) et 2.1.2 (image Hostinger du 21/12/2026) |
| v1.0.3 | testé de bout en bout par le kit 1.4.x (image officielle et image Hostinger du 14/12/2026) |
| v1.0.0 à v1.0.5, v1.0.7 | même fonctionnement attendu (mêmes interfaces) ; préfère v1.0.8 |
| v0.22 / v0.23 | plan accepté (version figée) ; le cockpit garde pour elles le jeton signé de l'ancien format (non retesté avec le kit 1.4.0) |

Pour passer une installation existante à v1.0.8 : lis les notes de version, mets `hermes.tag` à `v1.0.8` dans le plan (image officielle) ou garde `latest` (image Hostinger), puis `deploy --update-images` et `verify`. Le kit 1.4.0 ajoute le jeton de déploiement des cellules et relance le raccordement du cockpit tout seul.

## Mettre à jour vers 2.1.2

Mets le plugin à jour (`claude plugin update ottho-hermes-vps@ottho`, ou `codex plugin marketplace upgrade ottho`), puis relance le skill `start` : il reprend ton état et propose `vps.sh upload` (kit 2.1.2 sur le serveur). Ton plan reste valable et garde sa version de Hermes : pour passer à la v1.0.8, change `hermes.tag` puis lance `deploy --update-images` (section précédente). Depuis la 1.x : rien ne change pour Paperclip (installé ou refusé, ton choix est gardé). Depuis la 2.0.0 (sept phases, sans Paperclip) : `start` te propose la phase 6, Paperclip, et n'installe rien si tu refuses. Après la mise à jour : `deploy`, `cockpit` si tu l'as, puis `verify`. Depuis la 2.1.0, avec un Traefik installé par le kit (`traefik.mode: install`) : relance aussi la phase 5, `security`, qui passe Traefik en v3.7.23 (relance de quelques secondes), puis `verify`. Si tu réutilises ton propre Traefik (`reuse`), mets-le toi-même à jour en v3.7.23 ou plus récent.

## Historique

- **2.1.2 (21/12/2026)** : **Hermes v1.0.8** proposé par défaut au lieu de v1.0.6 (versions « patch » v1.0.7 et v1.0.8, aucune rupture annoncée). Campagne de bout en bout rejouée en entier, avec le même bilan qu'en v1.0.6 dans chaque scénario ; deux essais ajoutés : cockpit devant des cellules v1.0.8, et mise à jour d'une installation v1.0.6 par `deploy --update-images` (données gardées, même bilan avant et après). Une installation existante ne change pas de version toute seule. L'image du catalogue Hostinger contient Hermes v1.0.6 au 21/12/2026.
- **2.1.1 (21/12/2026)** : Traefik installé par le kit en **v3.7.23** au lieu de v3.7.15. La v3.7.15 est touchée par des avis de sécurité de gravité haute publiés du 9 au 18/12/2026 (GHSA-7vpc-68c2-vjw4, GHSA-jh7r-pf92-7jp8, GHSA-m3gr-xf9r-m4pm, GHSA-h422-c34x-hh7w, GHSA-mr26-95m4-7g93 : déni de service par poignée TLS, middleware Compress, options TLS partagées, plugins WASM), corrigés en v3.7.21 et v3.7.23. Rien d'autre ne change : Hermes v1.0.6 reste la version proposée.
- **2.1.0 (17/12/2026)** : Paperclip revient, **en option**. La phase 6 le propose, un refus n'installe rien, et la question revient à chaque reprise du parcours ; numérotation des 8 phases de la 1.x rétablie (vérification 7, cockpit 8), `secret paperclip` et `ottho-hermes paperclip` rétablis. Le cockpit ne l'affiche pas (Paperclip garde sa propre interface). Tout le reste de la 2.0.0 est gardé : Hermes v1.0.6, OVHcloud, `verify` plus patient, organisation 1.x nettoyée.
- **2.0.0 (17/12/2026)** : version allégée, remplacée le jour même par la 2.1.0.
  - Paperclip retiré du parcours, du kit (`ottho-hermes paperclip`, `secret paperclip`, contrôles `verify`), du cockpit (page, API, scène QG) et de la documentation : 7 phases au lieu de 8, moins de mémoire à prévoir.
  - Hermes v1.0.6 par défaut (sortie le 16/12/2026 ; versions « patch » depuis v1.0.3, interfaces utilisées par le kit inchangées).
  - `verify` juste après `deploy` : en v1.0.6, le serveur API d'une cellule relancée n'écoute qu'après le chargement de ses profils ; une connexion refusée sur un lien entre cellules est relue toutes les 5 s, 60 s au plus (avant : échec à tort « canal : sans clé 0, avec clé 0 »). De même, une cellule « starting » (conteneur relancé, VPS redémarré : 60 à 75 s en v1.0.6) est relue 120 s au plus avant de conclure ; `status` reste instantané.
  - Installation 1.x : les agents Paperclip qu'un cockpit aurait ajoutés à `organisation.yaml` sont retirés par `deploy` (ancienne version sauvegardée).
  - OVHcloud documenté : compte `ubuntu` ou `debian`, Edge Network Firewall (règles de sortie indispensables), gamme Local Zone sans Docker, IPv6, Snapshot.
  - Plus aucun tiret cadratin dans les textes, les SOUL et les sorties du kit.
- **1.4.1 (14/12/2026)** : `verify` lancé juste après `deploy` concluait à tort « gateway : starting » sur une cellule saine dont la gateway finissait de démarrer. L'état « starting » est désormais relu toutes les 5 s pendant 40 s au plus ; tout autre état conclut aussitôt. Défaut trouvé par la campagne de bout en bout de la version Academy du parcours.
- **1.4.0 (14/12/2026)** : compatibilité Hermes v1.0.x (v1.0.3 par défaut) et portabilité tout hébergeur.
  - Cockpit : Hermes 1.0 refuse les jetons signés de l'ancien format (`sid` obligatoire, clé liée au mot de passe) et la Webapp de la gateway (image Hostinger) n'accepte plus que la connexion par cookie ou le jeton de déploiement ; le kit génère `HERMES_DASHBOARD_SESSION_TOKEN` par cellule et le cockpit le présente. Nouveau contrôle `verify` : le cockpit joint réellement chaque cellule.
  - Image Hostinger : un conteneur recréé (`deploy --update-images`, changement de compose) perdait l'accès à ses fichiers (uid de construction réappliqué par l'entrée de l'image, plus de réattribution par Hermes 1.0) ; entrée `ottho-uid-first` ajoutée, tag de l'image de cellule lié au contenu du kit.
  - Hostinger AI Router : la clé est enregistrée sous `AI_ROUTER_API_KEY` (seul nom lu par Hermes 1.0 dans un profil).
  - `verify` prouve aussi la liste deny du kit (lecture d'un `.env` refusée) : depuis Hermes 1.0, `rm -rf /` est refusé par Hermes lui-même.
  - Portabilité : kit installable depuis un clone Linux ou macOS (bit d'exécution), Ubuntu et Debian récents acceptés (versions intermédiaires comprises), parcours sans domaine (`traefik.mode: "none"`), détection Hostinger par signaux forts seulement, IP de sortie et IPv6 dans l'analyse, messages et skills sans hypothèse Hostinger, guide [hébergeurs](references/hebergeurs.md).
- **1.3.0** : skills `diagnostic` et `changement`, utilisables aussi dans ChatGPT.
- **1.2.0** : plugin importable dans ChatGPT, parcours lancé depuis le PC en SSH.
- **1.1.0** : fonctionne aussi avec Codex, sur l'ordinateur ou sur le VPS.
- **1.0.0** : première version.

## Licence

L'usage d'Ottho Hermes VPS est régi par le fichier `LICENSE` de ce dépôt.
