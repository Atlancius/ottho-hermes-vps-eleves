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
| Équipier | tâches cadrées, volume | modèle rapide et économique, sauf s'il lance des commandes ou lit des contenus extérieurs (section suivante) |

## Le modèle relit aussi les commandes à risque

Le kit règle les approbations sur `smart` : avant de lancer une commande signalée comme risquée, Hermes la fait relire par un modèle, qui l'accepte, la refuse ou te demande. Par défaut, ce relecteur est **le modèle de l'agent lui-même**. Un modèle très économique relit donc ses propres commandes, et il en laisse passer.

Mesure publiée par Hermes le 27/12/2026 ([PR 177317](https://github.com/NousResearch/hermes-agent/pull/177317)), sur 219 relectures de commandes dangereuses : DeepSeek V4.1 Flash en approuvait 74, Gemini 3.8 Flash 11, Claude Sonnet 5.6 et GPT-6.2 Sol aucune (ce dernier demandait en revanche un accord pour beaucoup de commandes ordinaires). Le correctif d'Hermes est postérieur à la v1.0.8. Le kit ajoute à chaque agent des consignes de relecture plus concrètes, inspirées de ce correctif ; leur effet sur chaque modèle n'a pas été mesuré.

Ce qui ne dépend pas du modèle : la liste de commandes interdites, le hook de périmètre et surtout la cellule, qui limite les dégâts à ses propres fichiers.

Pour un agent au modèle économique qui lance des commandes ou lit des contenus extérieurs, au choix :
- lui donner un modèle de gamme intermédiaire dans le plan (`agents[].model`) ;
- garder son modèle et confier la relecture à un modèle plus fiable, par exemple celui du maître. La clé de ce fournisseur doit être présente dans la cellule. Une relecture coûte très peu (réponse d'un mot) :

  ```bash
  bash .ottho-hermes/vps raw sudo -n docker exec -u hermes hermes-<cellule> hermes -p <profil> config set auxiliary.approval.provider <fournisseur>
  bash .ottho-hermes/vps raw sudo -n docker exec -u hermes hermes-<cellule> hermes -p <profil> config set auxiliary.approval.model <identifiant du modèle>
  bash .ottho-hermes/vps run deploy --only <cellule>
  ```

  `deploy` garde ce réglage et relance la cellule. La liste interdite refuse à un agent de le changer lui-même.

## Garder la maîtrise du coût

- Plafonne le budget chez le fournisseur (OpenRouter : limite de crédit par clé).
- Un agent qui n'a rien à faire ne coûte rien : pas de tâches planifiées inutiles.
- Le test de la phase 7 (`verify --deep`) envoie un court message à chaque agent : quelques centimes au plus.
