---
name: analyse
description: Phase 1 du parcours Ottho Hermes VPS - choisit la cible (SSH depuis l'ordinateur ou directement sur le VPS, tout hébergeur), vérifie l'accès root ou sudo, installe le kit et analyse le serveur en lecture seule (ressources, réseau, hébergeur, Docker, Hermes, Traefik, Paperclip, pare-feu, SSH). Déclencheurs - analyser mon VPS, phase 1.
---

# Phase 1 : analyser l'environnement cible

Règles : [regles.md](../../references/regles.md). État : `.ottho-hermes/state.json` ([etat.md](../../references/etat.md)). Cette phase ne modifie rien sur le serveur, sauf l'installation du kit dans `/opt/ottho-hermes` (avec l'accord de la personne).

## 1. Où tourne l'agent (Claude Code, Codex ou ChatGPT) ?

Demande (question à choix) :
- **Sur mon ordinateur, le VPS est joint en SSH** (recommandé, cas courant avec ChatGPT) → `target.mode = "ssh"`.
- **Directement sur le VPS** : l'agent est installé sur le serveur et la personne y est connectée (session SSH, connexion distante de l'application ChatGPT, Codex ou Claude, VS Code Remote) → `target.mode = "local"`.

En mode `local`, vérifie que tu es bien sur un serveur Linux (`uname -a`, `cat /etc/os-release`), sinon reviens au mode SSH.

## 2. Connexion SSH (mode ssh)

1. Demande l'alias SSH ou `utilisateur@adresse`. Aide-la à le retrouver : `cat ~/.ssh/config` (noms `Host` seulement) ; l'IP et l'utilisateur sont dans l'e-mail ou la console de son hébergeur (Hostinger : hPanel → VPS → Aperçu ; OVHcloud : e-mail de livraison, compte `ubuntu` ou `debian`, root désactivé ; ailleurs souvent `root`, `ubuntu` ou `debian`). Port SSH différent de 22 : `ssh://utilisateur@adresse:port`, ou un alias avec `Port` dans `~/.ssh/config`.
2. Écris `target.host` dans l'état, puis : `bash .ottho-hermes/vps check`.
3. `SSH_KO` : la connexion par clé ne marche pas, et la ligne dit la cause probable. Guide-la, une commande à la fois, dans **son** terminal (elle seule tape le mot de passe du serveur ou la phrase de passe), puis relance `check` :
   - **serveur encore inconnu de l'ordinateur** : `ssh utilisateur@adresse`, comparer l'empreinte affichée avec celle de la console de l'hébergeur, répondre `yes` ;
   - **pas encore de clé** : `ssh-keygen -t ed25519 -C "ottho-hermes"` (Entrée partout, ou une phrase de passe) ;
   - **clé pas encore sur le serveur** : `ssh-copy-id utilisateur@adresse` sous macOS, Linux ou Git Bash. Windows PowerShell : `type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh utilisateur@adresse "mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"` ;
   - **clé protégée par une phrase de passe** : la charger dans l'agent SSH, voir ci-dessous ;
   - **clé du serveur changée** : normal seulement si le VPS vient d'être réinstallé. Dans ce cas : `ssh-keygen -R <adresse>`, puis une première connexion. Sinon, arrête-toi et fais-lui contacter l'hébergeur.

   Ne passe jamais un mot de passe ou une phrase de passe en argument d'une commande.
4. Première ligne de `check` = uid : `0` → `user_is_root: true`, `sudo: "root"`.

### Clé avec phrase de passe : l'agent SSH

Le parcours ne peut pas taper la phrase de passe. L'agent SSH la demande une fois à la personne, puis garde la clé en mémoire. Si la clé porte un autre nom que `id_ed25519`, adapte le chemin.

**Windows.** Une seule fois, dans un PowerShell ouvert en tant qu'administrateur :

```powershell
Get-Service ssh-agent | Set-Service -StartupType Automatic
Start-Service ssh-agent
```

Puis dans un PowerShell normal (Windows garde la clé après un redémarrage ; `vps.sh` utilise alors tout seul le `ssh` de Windows) :

```powershell
ssh-add $env:USERPROFILE\.ssh\id_ed25519
```

**macOS** (la phrase de passe va dans le trousseau ; à relancer après un redémarrage) :

```bash
ssh-add --apple-use-keychain ~/.ssh/id_ed25519
```

**Linux.** Avec un bureau, l'agent tourne déjà en général :

```bash
ssh-add ~/.ssh/id_ed25519
```

Si la réponse est « Could not open a connection to your authentication agent », lance d'abord `eval "$(ssh-agent -s)"`, puis `ssh-add`, puis **relance Claude Code ou Codex depuis ce même terminal** : l'agent SSH n'est visible que de là.

## 3. Droits d'administration

Le kit a besoin de root sans mot de passe interactif (l'agent ne peut pas taper le mot de passe sudo).
- `SUDO_OK` ou root → continue.
- `SUDO_KO` : propose, au choix :
  - **Droit temporaire** (recommandé), même méthode sous Windows, macOS et Linux. Elle ouvre une session sur le serveur dans son terminal : `ssh <hôte>`. Puis, **dans cette session**, elle colle ces lignes une par une (la première demande son mot de passe sudo) :

    ```bash
    echo "$USER ALL=(root) NOPASSWD: ALL" | sudo tee /etc/sudoers.d/ottho-hermes-temp
    sudo chmod 440 /etc/sudoers.d/ottho-hermes-temp
    sudo visudo -cf /etc/sudoers.d/ottho-hermes-temp
    exit
    ```

    La troisième doit répondre `parsed OK` ; sinon, avant de fermer la session : `sudo rm /etc/sudoers.d/ottho-hermes-temp`. Vérifie avec `check` (`SUDO_OK`) et note `sudo: "temporaire"` : ce droit sera retiré en phase 7.
  - **Connexion root par clé** si le serveur l'autorise déjà (cas Hostinger et de nombreux hébergeurs) : change `target.host` en `root@adresse`.
- `PY_KO` : `vps.sh raw sudo -n apt-get install -y python3` (accord demandé).
- OS hors Ubuntu 22.04+ / Debian 12+ : arrête-toi et explique que le kit ne le prend pas en charge.

## 4. Installer le kit

Explique : le kit est copié dans `/opt/ottho-hermes` (appartient à root), il ajoute la commande `ottho-hermes`, ne démarre rien. Après accord : `vps.sh upload`, puis `vps.sh run version`.

## 5. Analyse (lecture seule)

`vps.sh run analyse --pretty` puis explique le résultat en langage simple, en 10 lignes maximum :

| Point | Ce qu'il faut en dire |
|---|---|
| `system` | RAM totale/disponible, disque libre, CPU. Moins de 3,5 Go de RAM : une seule cellule, pas de Paperclip. Disque libre < 15 Go : alerte. |
| `network` | `source_ip` (IP à mettre dans les DNS A si elle est publique ; `source_ip_private: true` = NAT, l'IP publique est dans la console de l'hébergeur), `ipv6_global` (un AAAA éventuel doit viser ce serveur). Voir [hebergeurs.md](../../references/hebergeurs.md). |
| `hostinger.detected` | VPS Hostinger ou non (signaux forts seulement ; `weak_signals` n'est qu'un indice). Si oui, le kit **peut** utiliser les images du catalogue Docker Manager ([hostinger.md](../../references/hostinger.md)) et `hostinger.traefik_host` comme domaine de base. Sinon : parcours générique, identique en tout point. DNS inverse en `*.ovh.net`, `*.ovh.ca` ou `*.ovh.us` : VPS OVHcloud, applique la section OVHcloud de [hebergeurs.md](../../references/hebergeurs.md) (gamme Local Zone refusée, Edge Network Firewall, IPv6, Snapshot). |
| `docker` | installé ? version ≥ 28 et Compose ≥ 2.33 ? Conteneurs en place et ports publiés. |
| `hermes` | Hermes déjà présent ? (conteneur du catalogue, installation du cours, version, profils). Rien ne sera supprimé. |
| `traefik` | présent ? mode réseau, résolveur ACME, journal d'accès. Détermine `traefik.mode` (`reuse` ou `install`). |
| `paperclip` | présent ? |
| `listening` | services qui écoutent, TCP et UDP (`proto`). `public: true` hors 22/80/443 = à expliquer : la phase 5 demandera lesquels garder. |
| `firewall`, `ssh`, `updates` | état actuel : sera traité en phase 5. |
| `kit` | installation précédente du kit (`plan_present`, `cells_dir`) : on reprend, on n'écrase pas. |

Signale tout ce qui bloque (OS, RAM, disque, Docker trop ancien sans accord de mise à jour) et ce qui sera réutilisé.

## 6. Enregistrer

Dans `state.json` : `target`, `analysis` (résumé : `ram_mb`, `disk_free_gb`, `cpus`, `hostinger`, `traefik_host`, `source_ip`, `ipv6`, `traefik` {container, network_mode, certresolver, compose_dir}, `paperclip` existant, `hermes` existants, `docker_ok`), `done += ["analyse"]`, `phase = 2`.

Conseille maintenant un **instantané** du VPS (Hostinger : hPanel → VPS → Instantanés ; ailleurs : console de l'hébergeur, voir [hebergeurs.md](../../references/hebergeurs.md)) et repère l'**accès de secours** (console série ou VNC) : retour arrière complet si besoin.
