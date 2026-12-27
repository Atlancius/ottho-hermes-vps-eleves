# Créer les bots Telegram (à faire par la personne)

Un bot par agent qui parle à la personne (maître, cadres, agents perso). Les équipiers n'en ont pas.

## Créer un bot

1. Dans Telegram, ouvre **@BotFather** (badge bleu officiel), envoie `/newbot`.
2. Nom affiché : par exemple « Maître de Camille ». Identifiant : doit finir par `bot` et être unique (ex. `camille_maitre_bot`).
3. BotFather répond avec un **jeton** (`123456789:AA…`). C'est un mot de passe : **ne le colle jamais dans le chat de ton agent (Claude ou ChatGPT)**. Garde-le dans BotFather (`/mybots` → le bot → API Token) jusqu'à la saisie.
4. Recommandé : `/setprivacy` → Enable (le bot ne lit pas tous les messages d'un groupe), `/setjoingroups` → Disable (personne ne peut l'ajouter à un groupe).

## Trouver ton identifiant Telegram

Écris à **@userinfobot** : il répond ton identifiant numérique (ex. `123456789`). Ce n'est pas un secret, mais c'est lui qui verrouille le bot : seuls les identifiants déclarés peuvent parler à l'agent.

## Saisir le jeton sur le serveur

Ton agent te donne la commande exacte (`vps.sh cmd secret telegram <agent>`). Tu la lances dans **ton** terminal ; le jeton est demandé en saisie masquée, vérifié auprès de Telegram (le nom du bot s'affiche), puis enregistré dans le profil de l'agent. La cellule redémarre seule.

## Tester

- `/start` puis un message à chaque bot : il doit répondre.
- Côté serveur : `bash .ottho-hermes/vps run telegram-test` (jeton valide, accès réservé, bot connecté à la gateway).

## Problèmes fréquents

| Symptôme | Cause | Solution |
|---|---|---|
| Le bot ne répond pas, `telegram-test` dit « absent » | jeton pas saisi ou cellule pas relancée | refaire `secret telegram <agent>` |
| « duplicate_credential » | le même jeton sur deux agents | un bot distinct par agent |
| Le bot répond « non autorisé » ou rien | ton identifiant n'est pas dans la liste | refaire la saisie avec le bon identifiant (@userinfobot) |
| `chat not found` au test d'envoi | tu n'as jamais écrit au bot | envoie `/start` au bot d'abord |
| Jeton exposé | collé dans un chat, une capture… | BotFather → `/revoke`, puis nouvelle saisie |
