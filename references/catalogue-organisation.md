# Catalogue pour composer l'organisation Maître → cadres → équipe

Propose, ne force pas : la personne choisit les cadres utiles à **son** activité. Démarrer petit (un maître, 1 à 3 cadres, 0 à 2 équipiers par cadre) : chaque agent coûte des appels de modèle et de la mémoire.

## Le maître (toujours un seul)

Pilote l'organisation, répartit le travail, vérifie, rend compte. Il a un bot Telegram : c'est l'agent à qui la personne parle d'abord. Modèle le plus fiable du budget.

## Cadres proposés

| Cadre | Mission type (à adapter avec la personne) | Équipiers possibles |
|---|---|---|
| Veille | Surveiller le marché, les concurrents, les outils ; synthèse hebdomadaire sourcée | Chercheur, Rédacteur de synthèse |
| Contenu | Proposer et rédiger posts, articles, newsletters (brouillons, jamais publiés seuls) | Rédacteur, Correcteur |
| Commercial | Suivre les prospects, préparer relances et propositions (brouillons) | Recherche de prospects, Rédacteur de relances |
| Support client | Préparer des réponses aux questions fréquentes, repérer les problèmes récurrents | Rédacteur de réponses |
| Admin et finances | Rappels d'échéances, tableaux de suivi, préparation de documents | Assistant administratif |
| Projets | Découper un projet en tâches, suivre l'avancement, relancer | Planificateur |
| Sécurité | Contrôler chaque jour l'état du serveur (lecture seule) et signaler les écarts | - |
| Mises à jour | Suivre les nouvelles versions de Hermes et des images, proposer (jamais appliquer seul) | - |

Un équipier n'a pas de bot : il reçoit le travail de son cadre par le Kanban et lui rend compte par la carte.

## Agents personnels (hors hiérarchie)

Pour un usage privé (coach, histoires, apprentissage d'une langue) : rôle `perso`, idéalement dans une cellule à part pour isoler leur mémoire de celle du travail.

## Placer les agents dans les cellules

| Topologie | Quand | Placement |
|---|---|---|
| Une cellule | VPS de 4 Go, premier essai | tout le monde dans `organisation` |
| Deux cellules (recommandé dès 8 Go) | séparer la direction des équipes | `direction` : maître (+ Sécurité, Mises à jour) ; `equipes` : cadres métier et leurs équipiers |
| + cellule perso | agents privés | `perso` : agents `perso` |

Règle : un équipier vit dans la cellule de son cadre (ils partagent le Kanban). Un cadre peut être dans une autre cellule que le maître : le kit relie alors les deux cellules (`hermes peer`).

**La cellule est la vraie frontière de sécurité.** Les agents d'une même cellule partagent le même utilisateur système : si l'un est piégé par un contenu (page web, mail), il peut lire les secrets des autres agents de sa cellule. Le hook et les garde-fous réduisent ce risque sans l'annuler. Donc :
- un agent qui lit des contenus extérieurs (veille web, mails, documents reçus) va dans une cellule à part, sans les bots les plus sensibles ;
- le maître reste dans une cellule qui ne lit pas de contenus extérieurs ;
- les agents personnels sont toujours dans leur propre cellule.

## Identifiants

- `profile` : minuscules et chiffres seulement (`veille`, `redacteur2`), pas de tiret ni d'accent, jamais `default`.
- `id` : comme le profil en général.
- `name` : libre, affiché (« Veille », « Rédacteur »).
- `mission` : 1 à 3 phrases concrètes, écrites avec la personne. Elle devient la section « Mission » du SOUL et la description utilisée par le Kanban pour router les tâches.

## Mémoire à prévoir (ordre de grandeur, à confirmer par l'analyse)

| | Mémoire par cellule |
|---|---|
| Base d'une cellule (gateway + dashboard) | 600 à 900 Mo |
| Par agent actif en même temps | + 150 à 300 Mo |
| Paperclip | 1,2 à 1,6 Go |
| Cockpit | 0,3 Go |

Garde au moins 1 Go libre pour le système. Sur 4 Go : une cellule de 2 à 2,5 Go, pas de Paperclip. Sur 8 Go : deux cellules (1,5 + 2,5 Go) et Paperclip.
