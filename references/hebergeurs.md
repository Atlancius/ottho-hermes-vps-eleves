# Tout hébergeur : ce qu'il faut savoir avant de commencer

Le kit ne dépend d'aucun hébergeur. Il lui faut un VPS **Ubuntu 22.04+ ou Debian 12+**, un accès SSH en root ou par un compte sudo, et un accès Internet sortant (images Docker, fournisseur de modèles, Telegram). Docker est installé par `prepare --install-docker` depuis le dépôt officiel Docker ; aucun panneau (Docker Manager, Coolify, Plesk…) n'est nécessaire. Spécificités Hostinger (facultatives) : [hostinger.md](hostinger.md).

## Les quatre choses à régler chez ton hébergeur

| Sujet | Pourquoi | Où |
|---|---|---|
| Accès de secours (console série, VNC, KVM) | si SSH est coupé (clé perdue, pare-feu mal réglé), c'est le seul moyen de rentrer | console du fournisseur ; à repérer **avant** la phase 5 |
| Instantané ou sauvegarde | retour arrière complet avant la phase 4 | console du fournisseur (souvent payant, parfois gratuit) ; à défaut, les sauvegardes du kit dans `/opt/ottho-hermes/backups/` |
| Pare-feu en amont (pare-feu cloud, groupe de sécurité) | s'il existe, il filtre **avant** UFW : SSH, 80 et 443 doivent y être ouverts pour les certificats et le cockpit | console du fournisseur ; le kit règle UFW sur le serveur, jamais ce pare-feu (sauf hPanel, en option) |
| DNS (seulement avec un domaine) | Let's Encrypt doit joindre le serveur par son nom | chez ton registraire, quel qu'il soit |

## Domaine et DNS

- **Sans domaine** : `traefik.mode: "none"` dans le plan, pas de cockpit ni de Paperclip. Tes agents marchent sur Telegram (ils n'ont besoin d'aucun port entrant). Tu pourras ajouter un domaine plus tard (`changement`).
- **Avec un domaine** : un enregistrement **A** par sous-domaine (cockpit, écrans natifs, Paperclip) vers l'IP publique du serveur (`network.source_ip` de l'analyse ; si elle est privée, le serveur est derrière un NAT : prends l'IP publique dans la console de l'hébergeur). Si le serveur a une IPv6 (`network.ipv6_global`), un enregistrement **AAAA** doit lui aussi viser ce serveur, ou ne pas exister : un AAAA vers une autre machine fait échouer le certificat.
- Contrôle avant la phase 5 : `nslookup <sous-domaine>` (ou `dig +short`) depuis ton ordinateur.

## Selon le cas

| Situation | Conseil |
|---|---|
| Connexion en root interdite, compte `ubuntu` / `debian` avec sudo | normal chez beaucoup d'hébergeurs : le kit passe par `sudo -n` (phase 1, droit temporaire si besoin) |
| Port SSH différent de 22 | détecté et gardé ouvert par le kit (configuration, `ssh.socket`, session en cours) |
| IPv6 seulement, ou sortie IPv4 filtrée | non testé par ce parcours : préfère un VPS avec une IPv4 publique |
| Docker déjà installé par l'hébergeur (image « Docker ») | réutilisé s'il est assez récent (Engine ≥ 28, Compose ≥ 2.33), sinon `prepare --install-docker` le remplace par le paquet officiel |
| Autre panneau déjà présent (Coolify, Dokploy, CapRover…) | Traefik existant réutilisé s'il est configuré en ligne de commande (`traefik.mode: "reuse"`) ; Docker Swarm : `live-restore` reste désactivé |
| Moins de 4 Go de RAM | une seule cellule, pas de Paperclip, `prepare --swap 2` |
