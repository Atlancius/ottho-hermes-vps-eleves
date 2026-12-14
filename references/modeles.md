# Fournisseurs et modèles

Hermes fonctionne avec beaucoup de fournisseurs. Le plan indique pour chaque agent `model.provider` (identifiant Hermes du fournisseur) et `model.model` (identifiant du modèle chez ce fournisseur).

**Ne jamais inventer un identifiant de modèle.** Avant d'écrire le plan, vérifie la liste à jour sur la page officielle du fournisseur (outil de lecture web) et montre à la personne le prix au million de jetons. Les modèles changent vite.

| Fournisseur (`provider`) | Clé à saisir (`secret model …`) | Pour qui | Liste des modèles |
|---|---|---|---|
| `openrouter` | `OPENROUTER_API_KEY` | le plus simple : une clé, des centaines de modèles, budget plafonnable | https://openrouter.ai/models |
| `anthropic` | `ANTHROPIC_API_KEY` | modèles Claude en direct | https://docs.claude.com/en/docs/about-claude/models |
| `openai` | `OPENAI_API_KEY` | modèles OpenAI par API | https://platform.openai.com/docs/models |
| `openai-codex` | connexion `secret login <agent> openai-codex` | abonnement ChatGPT (pas de clé, une connexion par agent) | dans `hermes model` |
| `deepseek` | `DEEPSEEK_API_KEY` | économique | https://api-docs.deepseek.com/quick_start/pricing |
| `hostinger-router` | `AI_ROUTER_API_KEY` (ancien nom `NEXOS_API_KEY` : enregistré sous le nouveau) | VPS Hostinger avec crédits « AI Router » (image Hostinger uniquement) | hPanel → AI Router |

Liste complète et noms des variables : https://hermes-agent.nousresearch.com/docs/integrations/providers

## Choisir par rôle

| Rôle | Besoin | Conseil |
|---|---|---|
| Maître | raisonnement, fiabilité, suivi d'instructions | le meilleur modèle du budget |
| Cadre | bon modèle polyvalent | gamme intermédiaire |
| Équipier | tâches cadrées, volume | modèle rapide et économique |

## Garder la maîtrise du coût

- Plafonne le budget chez le fournisseur (OpenRouter : limite de crédit par clé).
- Un agent qui n'a rien à faire ne coûte rien : pas de tâches planifiées inutiles.
- Le test de la phase 7 (`verify --deep`) envoie un court message à chaque agent : quelques centimes au plus.
