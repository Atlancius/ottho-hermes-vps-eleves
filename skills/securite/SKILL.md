---
name: securite
description: Phase 5 du parcours Ottho Hermes VPS - durcit le serveur sans risque de blocage, chez tout hébergeur - Traefik épinglé et journalisé avec TLS strict (si domaine), pare-feu UFW (et pare-feu hPanel en option sur Hostinger), fail2ban, SSH par clé uniquement, mises à jour de sécurité automatiques, réglages noyau, audit des conteneurs. Déclencheurs - sécuriser mon VPS, traefik, pare-feu, phase 5.
---

# Phase 5 : sécurité

Règles : [regles.md](../../references/regles.md). Prérequis : phase 4 faite. Commandes : `bash .ottho-hermes/vps` (`vps.sh`).

## 1. Simulation d'abord

`vps.sh run security --dry-run` puis résume, partie par partie, ce qui va changer et ce qui peut couper :

| Partie | Effet | Coupure possible |
|---|---|---|
| `traefik` | version épinglée, journal d'accès JSON, santé locale, TLS ≥ 1.2 strict, en-têtes de sécurité ; installé si absent ; rien avec `traefik.mode: "none"` | Traefik relancé : quelques secondes sans HTTPS |
| `ufw` | entrant refusé, TCP et UDP, sauf SSH, 80, 443 (la règle SSH est posée **avant** l'activation) | les autres services qui écoutent sur Internet, s'il y en a : la simulation les liste |
| `fail2ban` | bannit les IP qui échouent en SSH et sur les connexions des sites du kit | non |
| `ssh` | connexion par clé uniquement | non, si une clé fonctionne (contrôle ci-dessous) |
| `updates` | mises à jour de sécurité quotidiennes | non |
| `sysctl` | réglages réseau du noyau | non |
| `docker` | audit : conteneur privilégié, socket Docker monté, ports publiés | non (constat) |
| `hostinger` | pare-feu hPanel, facultatif, Hostinger seulement (ailleurs, un pare-feu amont se règle dans la console de l'hébergeur : SSH, 80 et 443 ouverts) | non |

Domaine personnel (hors Hostinger) : vérifie avant tout que chaque sous-domaine pointe vers le serveur (`nslookup <sous-domaine>` ou `dig +short`, A et AAAA) et qu'un éventuel pare-feu de l'hébergeur laisse passer 80 et 443, sinon les certificats échoueront.

## 2. Appliquer

Après accord : `vps.sh run security --restart-traefik`. Ajoute `--admin-ip <son IP publique>` si elle a une IP fixe (jamais bannie).

Le kit ouvre au pare-feu **tous** les ports SSH réellement utilisés (configuration, `ssh.socket`, connexion en cours). S'il trouve d'autres services qui écoutent sur Internet (panneau d'administration, VPN, application installée à la main…), il s'arrête sans rien modifier et les liste. Demande-lui pour chacun s'il doit rester joignable, puis relance avec `--allow-port <n>` pour un service TCP, `--allow-port <n>/udp` pour un service UDP (un par port à garder), ou `--close-others` pour fermer les autres. Exemples :
- `51820/udp (?)` : WireGuard, un VPN. Si elle se connecte au serveur par ce VPN, le fermer lui coupe l'accès : `--allow-port 51820/udp` ;
- `443/udp` : HTTP/3 d'un serveur web. Le fermer ne coupe rien, les navigateurs repassent en HTTPS classique ;
- `123/udp (ntpd)` : serveur d'heure. L'horloge du serveur reste à l'heure même fermé.

Un Traefik existant que le kit ne sait pas adapter sans risque (configuration par fichier statique, commande sous forme de texte) est laissé intact : le script s'arrête et explique ; l'adaptation se fait alors à la main, avec elle.

Ports publiés directement par Docker signalés : ils échappent à UFW. Explique lequel et propose de retirer la section `ports` du service (accès par Traefik en HTTPS), avec sauvegarde, seulement s'il appartient à un projet qu'elle veut garder fermé. Ne touche pas un service qu'elle ne connaît pas sans son accord.

## 3. SSH par clé uniquement (sans se bloquer)

1. Vérifie qu'une connexion par clé marche **maintenant** : `vps.sh check` (sans mot de passe) en mode SSH ; en mode local, demande-lui de tester `ssh <hôte> true` depuis son ordinateur.
2. Préviens : après ce réglage, plus de connexion par mot de passe. La console de secours de l'hébergeur (hPanel → Terminal du navigateur sur Hostinger, console série ou VNC ailleurs) reste un accès de secours : vérifie qu'elle sait l'ouvrir.
3. Après accord : `vps.sh run security --only ssh --ssh-keys-ok`, puis reteste immédiatement `vps.sh check`. Échec : `sudo rm /etc/ssh/sshd_config.d/10-ottho-hermes.conf && sudo systemctl reload ssh` depuis la session encore ouverte ou la console de secours de l'hébergeur.

## 4. Pare-feu Hostinger (facultatif, Hostinger seulement)

Explique l'intérêt (filtrage en amont, y compris des ports Docker). Si oui : jeton API créé dans hPanel → Profil → API, saisi par elle (`vps.sh cmd secret hostinger`), puis `vps.sh run security --only hostinger`. Attends 2 minutes et reteste `vps.sh check`.

## 5. Contrôle

`vps.sh run verify` : sections pare-feu, fail2ban, ssh, mises à jour, traefik sans ✘. Les ✘ restants : applique la correction affichée ou `ottho-hermes-vps:depannage`.

## 6. Enregistrer

`done += ["securite"]`, `phase = 6`, `choices.security` (SSH clé seule oui/non, pare-feu Hostinger oui/non, IP d'admin).
