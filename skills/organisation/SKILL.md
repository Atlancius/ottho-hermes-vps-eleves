---
name: organisation
description: Phase 3 du parcours Ottho Hermes VPS - compose avec la personne une organisation d'agents Hermes Maître → cadres → équipe (missions, bots Telegram, modèles par rôle, placement dans les cellules) et écrit le plan d'installation validé. Déclencheurs - organiser mes agents, maître cadres équipe, phase 3.
---

# Phase 3 : organisation Maître → cadres → équipe

Règles : [regles.md](../../references/regles.md). Lis `state.json` (`choices.cells`…). Catalogue : [catalogue-organisation.md](../../references/catalogue-organisation.md). Modèles : [modeles.md](../../references/modeles.md). Rien n'est modifié sur le serveur.

## Explique (5 lignes)

- **Le maître** : ton seul interlocuteur principal. Il répartit le travail, vérifie, te rend compte. Il ne fait pas le travail des cadres.
- **Les cadres** : un domaine chacun (veille, contenu, commercial…). Ils ont un bot Telegram et pilotent leur équipe.
- **L'équipe** : des équipiers sans bot, qui reçoivent des tâches précises de leur cadre par le Kanban.
- Pour une pointe de travail, un agent peut créer des renforts éphémères (`delegate_task`) qui disparaissent après.
- Un garde-fou technique (hook) empêche chacun de modifier un agent hors de sa branche, et personne ne peut toucher aux configurations.

## 1. Comprendre le besoin (2 questions maximum)

1. Son activité et ce qu'elle veut déléguer en premier (3 exemples concrets de tâches).
2. Son prénom (le SOUL des agents la nomme) et la langue des agents.

## 2. Proposer l'organisation

Propose une organisation de départ **petite** (maître + 1 à 3 cadres + 0 à 2 équipiers par cadre), tirée du catalogue et de ses exemples, sous forme d'organigramme texte :

```
Maître (bot) ── cellule direction
├── Veille (bot) ── cellule equipes
│   └── Rédacteur ── cellule equipes
└── Contenu (bot) ── cellule equipes
```

Pour chaque agent : `name`, `profile` (minuscules et chiffres seulement), rôle, cellule, bot oui/non, **mission** en 1 à 3 phrases concrètes. Fais-la valider ou corriger, agent par agent si besoin. Respecte : un seul maître ; un équipier dans la cellule de son cadre ; un nom de profil unique sur tout le serveur, même entre deux cellules ; jamais `default`.

Placement et sécurité (explique-le en une phrase) : les agents d'une même cellule peuvent lire les secrets les uns des autres s'ils sont piégés par un contenu. Un agent qui lit des pages web, des mails ou des documents reçus va donc dans une autre cellule que le maître ; les agents personnels ont leur propre cellule. Sur un VPS de 4 Go (une seule cellule), dis-le clairement et propose de limiter les outils web aux cadres qui en ont besoin.

Agents personnels hors hiérarchie : rôle `perso`, cellule `perso` de préférence.

## 3. Modèles

1. Demande quel fournisseur elle a (ou veut) : OpenRouter, Anthropic, OpenAI, abonnement ChatGPT (`openai-codex`), DeepSeek, Hostinger AI Router (image Hostinger seulement).
2. **Vérifie en ligne** la liste à jour des modèles et leurs prix chez ce fournisseur (page de [modeles.md](../../references/modeles.md)). Jamais d'identifiant de mémoire.
3. Propose un modèle par rôle (maître : le plus fiable ; cadres : intermédiaire ; équipiers : économique), avec l'ordre de grandeur du coût. Elle choisit.
4. **Préviens-la avant un modèle très économique** : le modèle d'un agent relit aussi ses propres commandes à risque, et certains petits modèles en approuvent de dangereuses. Pour un agent qui lance des commandes ou lit des contenus extérieurs (web, mails, documents), propose un modèle de gamme intermédiaire, ou un relecteur séparé et plus fiable : chiffres et réglages dans [modeles.md](../../references/modeles.md), « Le modèle relit aussi les commandes à risque ». Note son choix dans `choices.models`.

## 4. Écrire et valider le plan

Écris `.ottho-hermes/plan.json` au format de [plan.md](../../references/plan.md), à partir de `choices` (phases 1-2) et de cette phase :
- `owner_name`, `language`, `timezone` (fuseau de la personne, ex. `Europe/Paris`) ;
- `paperclip.enabled: false` pour l'instant (décidé en phase 6) ; avec un domaine, `cockpit.enabled: true` avec `hostname` et `native_hostname` : sur Hostinger `cockpit-<4 caractères aléatoires>` et `natif-<mêmes 4 caractères>` ; ailleurs les sous-domaines choisis par la personne. Sans domaine (`traefik.mode: "none"`) : `cockpit.enabled: false`.
- **Aucun secret** dans le plan.

Puis :

```bash
bash .ottho-hermes/vps plan validate
bash .ottho-hermes/vps plan org-yaml
```

Corrige jusqu'à `ok`. Montre l'organigramme généré et, pour le maître, un extrait du SOUL : `bash .ottho-hermes/vps plan soul <id_maître>`.

## 5. Liste des bots à créer

Liste les agents avec `bot: true` et le nom de bot conseillé pour chacun (ex. `camille_veille_bot`). Rappelle [telegram.md](../../references/telegram.md) : création chez @BotFather, jetons gardés hors du chat.

## 6. Enregistrer

`choices.organisation` (résumé), `choices.models`, `done += ["organisation"]`, `phase = 4`.
