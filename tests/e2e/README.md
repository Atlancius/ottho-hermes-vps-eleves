# Test de bout en bout du kit (distribution WSL jetable)

Sur un PC Windows avec WSL 2, sans toucher à aucun serveur réel :

```powershell
wsl --install Ubuntu-26.04 --name ottho-test --no-launch
wsl -d ottho-test -u root -- bash "/mnt/d/Projets Dev/ottho-hermes-vps/tests/e2e/run.sh"
```

`run.sh` installe le kit depuis le dépôt, enregistre `tests/fixtures/plan-wsl.json` (deux cellules, organisation Maître → cadres → équipe, Paperclip), puis enchaîne `prepare --install-docker`, `deploy`, `security --ssh-keys-ok` (avec un serveur SSH et une clé de test), `paperclip` et `verify`.

Résultat attendu de `verify` : tous les contrôles de cellules, d'agents, de liens peer, de Traefik, de pare-feu, de fail2ban et de SSH au vert. Restent en échec, par construction :

- `Telegram : non configuré` pour chaque agent avec bot (aucun jeton réel dans un test automatique) ;
- `https paperclip` (le domaine de test n'existe pas, aucun certificat possible).

Le test réel avec Telegram et un fournisseur de modèle se fait sur un VPS de test avec de vrais secrets saisis à la main (`secret telegram`, `secret model`), puis `verify --deep` et un message à chaque bot.

Nettoyage : `wsl --unregister ottho-test` (supprime la distribution de test et tout son contenu).
