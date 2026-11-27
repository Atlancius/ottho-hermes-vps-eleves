# Ottho Hermes VPS

Plugin pour **Claude Code**, **Codex** et **ChatGPT** : il t'accompagne pas à pas pour installer sur **ton** VPS une organisation d'agents [Hermes Agent](https://hermes-agent.nousresearch.com) (Nous Research) qui te parlent sur Telegram, avec un vrai niveau de sécurité et une vérification complète à la fin.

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
| 1. Analyse | connexion au serveur (SSH depuis ton ordinateur, ou directement sur le VPS), lecture seule de l'existant : ressources, Hostinger, Docker, Hermes, Traefik, Paperclip, pare-feu |
| 2. Cellules | un ou plusieurs conteneurs Hermes isolés, selon ta RAM ; sur Hostinger, les images du catalogue Docker Manager |
| 3. Organisation | ton Maître, tes cadres et leurs équipes, leurs missions, les modèles d'IA par rôle |
| 4. Déploiement | cellules, agents, garde-fous, bots Telegram ; tu saisis toi-même les secrets |
| 5. Sécurité | Traefik (HTTPS strict), pare-feu UFW (+ pare-feu Hostinger en option), fail2ban, SSH par clé, mises à jour automatiques |
| 6. Paperclip | en option, derrière HTTPS, inscription fermée |
| 7. Vérification | tous les contrôles par leur effet réel + un aller-retour sur Telegram |
| 8. Cockpit | l'interface web Cockpit Hermes pour voir et piloter tes agents |

Durée : 1 h à 2 h. Tu peux t'arrêter et reprendre à tout moment.

## Prérequis

- Un VPS Linux **Ubuntu 22.04+ ou Debian 12+**, 4 Go de RAM minimum (8 Go conseillés pour plusieurs cellules et Paperclip), accès SSH.
- Claude Code ou Codex (ChatGPT), sur ton ordinateur ou directement sur le VPS (connecté en SSH). Sous Windows : Git for Windows (il fournit `bash`).
- Telegram sur ton téléphone.
- Un fournisseur de modèles : clé API (OpenRouter, Anthropic, OpenAI, DeepSeek…), abonnement ChatGPT, ou crédits Hostinger AI Router.
- Hors Hostinger : un nom de domaine dont tu peux gérer le DNS.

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
- **Réversible** : images figées par empreinte, chaque fichier modifié sauvegardé dans `/opt/ottho-hermes/backups/`, étapes rejouables. Sur Hostinger, fais un instantané avant la phase 4.

## Sur le serveur

Le kit s'installe dans `/opt/ottho-hermes` et ajoute la commande `ottho-hermes` (en root) : `analyse`, `prepare`, `deploy`, `secret`, `telegram-test`, `security`, `paperclip`, `cockpit`, `verify`, `status`, `logs`. Les cellules vivent dans `/docker/cells/<cellule>/`, l'organisation dans `/docker/cells/_shared/org/organisation.yaml`.

## Contenu du dépôt

| Dossier | Rôle |
|---|---|
| `skills/` | le parcours interactif (une phase par skill) |
| `references/` | règles, format du plan, catalogue d'organisation, Telegram, modèles, Hostinger |
| `scripts/vps.sh` | pont entre l'agent (Claude Code ou Codex) et le serveur (SSH ou local) ; `link` crée le lanceur `.ottho-hermes/vps` |
| `kit/` | le kit serveur : étapes, modèles Docker, SOUL, garde-fous, hook |
| `cockpit/` | l'interface Cockpit Hermes (édition apprenant) |
| `.claude-plugin/`, `.codex-plugin/`, `.agents/plugins/`, `plugin.json`, `skills/*/agents/openai.yaml` | manifestes pour Claude Code, Codex et ChatGPT ; `scripts/build-chatgpt-zip.py` fabrique le zip ChatGPT |
| `assets/` | logo et visuel |
| `tests/` | tests automatiques (plan, modèles, hook) : `python -m unittest discover -s tests` |

## Licence

L'usage d'Ottho Hermes VPS est régi par le fichier `LICENSE` de ce dépôt.
