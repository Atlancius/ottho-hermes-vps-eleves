# État local du parcours : `.ottho-hermes/state.json`

Fichier dans le dossier où la personne lance son agent (Claude Code ou Codex), à côté du lanceur `.ottho-hermes/vps`. **Aucun secret.** Ajoute `.ottho-hermes/` au `.gitignore` s'il y a un dépôt Git (le plan contient son e-mail Let's Encrypt).

```json
{
  "version": 1,
  "created_at": "2026-10-21T10:00:00Z",
  "target": {
    "mode": "ssh",
    "host": "mon-vps",
    "user_is_root": false,
    "sudo": "nopasswd"
  },
  "phase": 1,
  "done": [],
  "analysis": {},
  "choices": {},
  "notes": []
}
```

| Champ | Valeurs |
|---|---|
| `target.mode` | `ssh` (l'agent tourne sur l'ordinateur, le serveur est joint par SSH) ou `local` (l'agent tourne sur le serveur) |
| `target.host` | alias de `~/.ssh/config` ou `utilisateur@adresse` ; vide en mode `local` |
| `target.user_is_root` | `true` si la connexion se fait en root |
| `target.sudo` | `root`, `nopasswd` (sudo sans mot de passe) ou `temporaire` (droit ajouté pour l'installation, retiré en phase 7) ou `retire` (droit temporaire retiré : le redonner par la phase 1, étape 3, avant de relancer le kit) |
| `phase` | prochaine phase à faire (1 à 8) |
| `done` | phases terminées : `analyse`, `cellules`, `organisation`, `deploiement`, `securite`, `paperclip`, `verification`, `cockpit` |
| `analysis` | résumé de l'analyse (RAM, disque, Hostinger, Traefik, Hermes et Paperclip existants) |
| `choices` | décisions prises avec la personne (topologie, bots, modèles, Paperclip oui/non, domaine) |

Le plan d'installation (ce qui sera déployé) est un fichier à part : `.ottho-hermes/plan.json`, voir [plan.md](plan.md).

Lecture et écriture : avec l'outil d'édition de fichiers (pas besoin de commande). Écris l'état à chaque fin d'étape, jamais au milieu d'une action.
