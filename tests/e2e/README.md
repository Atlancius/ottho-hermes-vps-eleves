# Test de bout en bout du kit (distribution WSL jetable)

Sur un PC Windows avec WSL 2, sans toucher à aucun serveur réel. Une distribution neuve par campagne de tests :

```powershell
wsl --install Ubuntu-26.04 --name ottho-test-v1 --no-launch
```

Trois scénarios, dans cet ordre (les suivants remettent d’abord la distribution à zéro, sans rien supprimer) :

```powershell
# 1. Tout hébergeur (OVH, Hetzner, Scaleway…) : image officielle nousresearch/hermes-agent:v1.0.8, Traefik installé par le kit
wsl -d ottho-test-v1 -u root --exec env OH_E2E_PLAN=plan-wsl.json bash "/mnt/d/Projets Dev/ottho-hermes-vps/tests/e2e/run.sh"
# 2. Hostinger : image ghcr.io/hostinger/hvps-hermes-agent:latest, Traefik « catalogue » réutilisé, cockpit
wsl -d ottho-test-v1 -u root --exec env OH_E2E_RESET=1 OH_E2E_PLAN=plan-wsl-hostinger.json bash "/mnt/d/Projets Dev/ottho-hermes-vps/tests/e2e/run.sh"
# 3. Sans domaine (agents sur Telegram seulement, traefik.mode « none »)
wsl -d ottho-test-v1 -u root --exec env OH_E2E_RESET=1 OH_E2E_PLAN=plan-wsl-sans-domaine.json bash "/mnt/d/Projets Dev/ottho-hermes-vps/tests/e2e/run.sh"
```

WSL arrête une distribution dès qu'aucune commande `wsl` n'y tourne : pour inspecter entre deux commandes, garder une session ouverte (`wsl -d ottho-test-v1 -u root --exec sleep 86400` dans un autre terminal).

**Une autre distribution WSL tourne ?** Toutes les distributions WSL 2 partagent le même réseau : le Docker, le pare-feu et fail2ban du test s'appliqueraient aussi à elle (par exemple à l'application de bureau Nod, qui a son propre Docker dans WSL). Dans ce cas, lance `run.sh` dans une machine virtuelle à l'intérieur de la distribution de test : image cloud officielle Ubuntu 26.04 (empreinte vérifiée), QEMU avec KVM (`/dev/kvm` est disponible sous WSL 2), réseau utilisateur (`-netdev user`), 4 Go de RAM et 3 Go de swap, disque en `cache=none`. Les trois scénarios y donnent les mêmes bilans. Surveille la mémoire engagée de Windows pendant la campagne.

`run.sh` installe le kit depuis le dépôt (fichiers ramenés en 644, comme un plugin cloné sous Linux ou macOS), enregistre le plan, puis enchaîne `prepare --install-docker`, `deploy`, `security --ssh-keys-ok` (avec un serveur SSH et une clé de test), `paperclip` et `cockpit` si le plan les active, **recrée les conteneurs des cellules** (comme `deploy --update-images`), rejoue `deploy` et termine par `verify`. Le scénario Hostinger démarre d'abord un Traefik semblable à celui du catalogue Docker Manager (`/docker/traefik-e2e`, image non épinglée) que le kit doit réutiliser.

Résultat attendu de `verify` : tous les contrôles de cellules, d'agents (dont la liste deny du kit), de liens peer, de Traefik, de pare-feu, de fail2ban, de SSH, de Paperclip et du cockpit (dont « cellules jointes par le cockpit ») au vert. Restent en échec, par construction :

- `Telegram : non configuré` pour chaque agent avec bot (aucun jeton réel dans un test automatique) ;
- les contrôles HTTPS des sous-domaines de test (`https paperclip`, et dans le scénario Hostinger `https cockpit`, `https écrans natifs` et `/api/org sans connexion`) : les domaines de test n'existent pas, aucun certificat possible. Le scénario sans domaine n'en a aucun.

Le test réel avec Telegram et un fournisseur de modèle se fait sur un VPS de test avec de vrais secrets saisis à la main (`secret telegram`, `secret model`), puis `verify --deep` et un message à chaque bot.

Nettoyage, quand la campagne est relue : `wsl --unregister ottho-test-v1` (supprime la distribution de test et tout son contenu).

## Dernière campagne

21/12/2026, kit 2.1.2, Hermes v1.0.8, distribution `ottho-test-v3`, dans une machine virtuelle KVM isolée (Ubuntu 26.04.1, noyau 7.0, 4 Go de RAM, Docker 29.10.2, Compose 5.8.1) : tout hébergeur 61 ok, 1 avertissement, 5 échecs (4 Telegram, HTTPS Paperclip de test) ; Hostinger 64 ok, 3 avertissements, 8 échecs (image du catalogue : Hermes v1.0.6) ; sans domaine 33 ok, 0 avertissement, 2 échecs. En plus : plan Hostinger avec l'image officielle v1.0.8 (cockpit et Paperclip) 64 ok, 3 avertissements, 8 échecs, « cellules jointes par le cockpit » au vert ; mise à jour v1.0.6 vers v1.0.8 par `deploy --update-images` 58 ok, 0 avertissement, 4 échecs (Telegram) avant comme après, fichier témoin intact.

17/12/2026, kit 2.1.0 (Paperclip en option), Hermes v1.0.6 : tout hébergeur 61 ok, 1 avertissement, 5 échecs (4 Telegram, HTTPS Paperclip de test) ; Hostinger 64 ok, 3 avertissements, 8 échecs ; sans domaine 33 ok, 0 avertissement, 2 échecs. Avant, kit 2.0.0, Hermes v1.0.6, distribution `ottho-test-v2` (Ubuntu 26.04, Docker 29.10.2) : tout hébergeur 54 ok, 0 avertissement, 4 échecs (Telegram) ; Hostinger 61 ok, 2 avertissements, 7 échecs (4 Telegram, 3 HTTPS de test) ; sans domaine 33 ok, 0 avertissement, 2 échecs (Telegram). Voir la section « Historique » du README et les résultats détaillés notés dans FORMATEUR.md (« Ce qui est testé »).
