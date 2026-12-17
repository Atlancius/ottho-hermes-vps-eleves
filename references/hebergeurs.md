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

## OVHcloud (VPS)

Établi d'après la documentation OVHcloud consultée le 17/12/2026 ; pas encore éprouvé sur un VPS OVHcloud réel. Un VPS OVHcloud se reconnaît à son DNS inverse (`network.reverse_dns` de l'analyse en `*.ovh.net`, `*.ovh.ca` ou `*.ovh.us`) ou à l'espace client OVHcloud de la personne.

| Point | Ce qu'il faut faire |
|---|---|
| Gamme | un VPS **standard**. Les VPS « Local Zone » ne permettent pas Docker : le parcours ne peut pas s'y installer. |
| Connexion | compte `ubuntu` (Ubuntu) ou `debian` (Debian), root désactivé ; mot de passe initial reçu par lien sécurisé dans l'e-mail de livraison, à changer à la première connexion. Copie ta clé SSH (`ssh-copy-id ubuntu@<ip>`) avant la phase 1. Si `sudo` demande un mot de passe, la phase 1 pose le droit temporaire (retiré en fin de parcours). |
| Edge Network Firewall | facultatif, à activer dans l'espace client (OVHcloud peut aussi l'activer seul pendant une attaque DDoS : règle-le même si tu ne l'actives pas). Espace client : Network, Adresses IP publiques, Edge Network Firewall. 20 règles par IP, **IPv4 seulement**, trafic entrant seulement. Si tu l'actives, mets dans cet ordre : 0 autoriser TCP `established`, 1 autoriser UDP port source 53, 2 autoriser ICMP, puis TCP 22 (ou ton port SSH), 80 et 443, et en dernier (19) refuser IPv4. Sans les trois premières, les réponses de Telegram, des fournisseurs de modèles et de Docker Hub sont bloquées : les agents se taisent. |
| Anti-DDoS | actif par défaut, rien à régler. |
| IPv6 | pas toujours configurée sur le serveur : si `network.ipv6_global` est vide, ne crée **aucun** enregistrement AAAA. Pour l'activer (facultatif) : guide « Configurer l'IPv6 sur un VPS » d'OVHcloud (fichier Netplan à part, `netplan try` puis `netplan apply`). |
| Retour arrière | option **Snapshot** de l'espace client (payante) à prendre avant la phase 4 ; la sauvegarde automatique hebdomadaire ne suffit pas pour un retour immédiat. |
| Accès de secours | console KVM de l'espace client (VPS, bouton KVM) si SSH est coupé. |
| Domaine chez OVHcloud | Espace client : Web Cloud, Noms de domaine, ton domaine, Zone DNS, Ajouter une entrée de type **A** (sous-domaine vers l'IP du VPS) ; propagation de quelques minutes à quelques heures. |

Sources : [premiers pas avec un VPS](https://docs.ovhcloud.com/en/guides/bare-metal-cloud/virtual-private-servers/starting-with-a-vps), [sécuriser un VPS](https://docs.ovhcloud.com/en/guides/bare-metal-cloud/virtual-private-servers/secure-your-vps), [Edge Network Firewall](https://github.com/ovh/docs/blob/develop/pages/bare_metal_cloud/dedicated_servers/firewall_network/guide.en-gb.md), [FAQ VPS](https://docs.ovhcloud.com/en/guides/bare-metal-cloud/virtual-private-servers/vps-faq), [IPv6 sur VPS](https://docs.ovhcloud.com/en/guides/bare-metal-cloud/virtual-private-servers/configure-ipv6).
