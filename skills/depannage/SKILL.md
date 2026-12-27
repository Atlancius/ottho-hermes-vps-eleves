---
name: depannage
description: Diagnostic et correction des pannes du parcours Ottho Hermes VPS - SSH refusé, sudo, Docker, cellule malsaine, bot Telegram muet, modèle qui ne répond pas, certificat HTTPS, Traefik, fail2ban qui bannit, Paperclip, cockpit. Déclencheurs - ça ne marche pas, erreur, mon bot ne répond pas, dépannage.
---

# Dépannage

Règles : [regles.md](../../references/regles.md). Méthode : une seule cause à la fois. Preuve d'abord (journal, contrôle), correction minimale et réversible ensuite, puis nouveau contrôle. Jamais de redémarrage global à l'aveugle, jamais de suppression de données.

Commandes : `bash .ottho-hermes/vps` (`vps.sh`). Journal du kit : `vps.sh raw sudo -n tail -n 80 /var/log/ottho-hermes/kit.log`. Suivi d'une étape longue : `vps.sh run logs <prepare|deploy|security|paperclip|cockpit>`.

| Symptôme | Preuve à lire | Cause fréquente | Correction |
|---|---|---|---|
| `SSH_KO` | la cause écrite sur la ligne `SSH_KO`, puis `ssh -v <hôte> true` (dans son terminal) | clé non copiée, phrase de passe non chargée, serveur encore inconnu, mauvais utilisateur, VPN bloqué par l'hébergeur, pare-feu amont de l'hébergeur | phase 1, étape 2 ; couper le VPN ; console de secours de l'hébergeur (hPanel sur Hostinger) |
| « Python 3.8 ou plus est requis » alors qu'il est installé (Windows) | `py -3 --version` et `python --version` | raccourci du Microsoft Store, ou terminal ouvert avant l'installation | réinstaller depuis python.org en cochant « Add python.exe to PATH », ouvrir un nouveau terminal |
| `sudo: a password is required` | `vps.sh check` → `SUDO_KO` | droit sudo sans mot de passe absent ou retiré | phase 1, étape 3 |
| `prepare` : Docker trop ancien | sortie de `prepare` | paquet de la distribution | `vps.sh run prepare --install-docker` (accord) ; si des conteneurs tournent, il les liste et demande en plus `--restart-docker` |
| Cellule `unhealthy` | `vps.sh raw sudo -n docker logs --tail 80 hermes-<cellule>` | mémoire insuffisante (OOM), config invalide | augmenter `mem_limit_mb` (plan) puis `deploy --only <cellule>` ; `prepare --swap 2` |
| « Sous-réseau déjà utilisé » | `docker network ls` | conflit avec un autre projet | changer `subnet` de la cellule dans le plan |
| Bot muet | `vps.sh run telegram-test` | jeton absent, identifiant non autorisé, doublon de jeton | `secret telegram <agent>` ; un bot par agent |
| Bot répond « erreur » | `docker logs` de la cellule | clé de modèle absente, identifiant de modèle inconnu, quota/crédit épuisé | `secret list` ; corriger `model` dans le plan puis `deploy` ; recharger le crédit |
| `rm -rf /` non refusé | `verify` | configuration du profil écrasée à la main | `deploy` (réapplique les garde-fous) |
| Hook « à réautoriser » | `verify` | hook modifié (mise à jour du kit) | `deploy` |
| Lien peer en échec | `verify` (serveur API ≠ 401) | cellule cible pas relancée, réseau agent-bus absent | `prepare` puis `deploy` |
| HTTPS en échec | `verify` → `https … → ssl/net` | DNS pas encore propagé (domaine perso), AAAA vers une autre machine, limite Let's Encrypt, port 80 fermé (UFW ou pare-feu amont de l'hébergeur) | vérifier les enregistrements A et AAAA, UFW 80/443, la console de l'hébergeur, attendre ; `docker logs` de Traefik |
| `security` s'arrête : « Services qui écoutent sur Internet… » | message de `security` | un service hors Docker écoute déjà, en TCP ou en UDP (panneau, VPN, appli) | lui demander s'il doit rester joignable : `--allow-port <n>` (ou `<n>/udp`) ou `--close-others` |
| « hors plan » : agent ou cellule présent sur le serveur, absent du plan | `verify` | retiré du plan sans être mis à l'écart, ou créé depuis le cockpit | le garder : l'ajouter au plan ; sinon skill `changement`, « Retirer un agent ou une cellule » |
| Un agent demande trop d'accords, ou lance sans demander une commande qui aurait dû être soumise | journal de la cellule | modèle relecteur trop prudent ou trop économique | [modeles.md](../../references/modeles.md), « Le modèle relit aussi les commandes à risque » |
| `security` : « adaptation automatique impossible » (Traefik) | message de `security` | Traefik configuré par fichier statique ou commande en texte | adapter à la main avec elle (ajouter journal d'accès et `--ping`), rien n'a été modifié |
| `prepare` : « Sous-réseau … en conflit » | message de `prepare` | chevauchement avec un réseau Docker ou une route (VPN, réseau privé du fournisseur) | choisir un autre `subnet` dans le plan |
| Sites coupés après la sécurité | `vps.sh raw sudo -n docker ps` | Traefik relancé avec une erreur | restaurer le compose sauvegardé dans `/opt/ottho-hermes/backups/<date>/…` puis `docker compose up -d` dans son dossier |
| Banni par fail2ban | elle ne peut plus se connecter depuis son IP | trop d'échecs de connexion | depuis la console de secours de l'hébergeur : `fail2ban-client set sshd unbanip <ip>` ; ajouter `--admin-ip` en phase 5 |
| SSH bloqué après `--ssh-keys-ok` | `ssh -v <hôte> true` : clé refusée | clé non chargée côté ordinateur | console de secours de l'hébergeur : `rm /etc/ssh/sshd_config.d/10-ottho-hermes.conf && systemctl reload ssh` |
| Paperclip `unhealthy` | `docker logs --tail 80 paperclip` | premier démarrage long, mémoire | attendre 4 min ; augmenter `paperclip.mem_limit_mb` |
| Journal Hermes : « API server is network-accessible … terminal backend is 'local' » | `docker logs` d'une cellule reliée | avertissement normal des cellules reliées par `hermes peer` | rien à faire : port interne seulement, clé obligatoire, garde-fous actifs (risque accepté) |
| Journal Hermes : « Plugin 'basic' tried to register dashboard-auth provider … ignoring it » | `docker logs` | message d'information du dashboard interne | rien à faire |
| Cockpit : lien d'inscription expiré | - | lien valable 24 h, une seule fois | `vps.sh cmd cockpit-enroll` (elle le lance) |
| Cockpit : mot de passe ou téléphone perdu | - | un seul compte, sans récupération en ligne | `vps.sh cmd cockpit-reset` (elle le lance, puis tape OUI) : compte retiré, sessions fermées, lien neuf ; agents et fichiers intacts |
| Cockpit vide (ni profils, ni SOUL, ni discussion) ; `verify` : « cellules injoignables par le cockpit … 401 » | `verify` | cellules passées à Hermes 1.0 avec un kit antérieur à 1.4.0 (jetons signés refusés, Webapp de l'image Hostinger) | mettre le kit à jour (`vps.sh upload`), `vps.sh run deploy` (ajoute le jeton de déploiement) puis `vps.sh run cockpit` |
| Cellule Hostinger `unhealthy` après `deploy --update-images` ; journal : « Permission denied » sur `/opt/data/…` | `docker logs` de la cellule | kit antérieur à 1.4.0 : conteneur recréé avec l'uid de construction de l'image | kit 1.4.0 (`vps.sh upload`) puis `vps.sh run deploy` : l'entrée `ottho-uid-first` remet les fichiers au bon uid |
| Modèle Hostinger AI Router « logged out » | `docker exec -u hermes hermes-<cellule> hermes -p <profil> auth status hostinger-router` | clé saisie sous `NEXOS_API_KEY` (lue seulement avant Hermes 1.0) | `vps.sh cmd secret model AI_ROUTER_API_KEY` |
| `upload` : « Dossier source invalide » | sortie de `upload` | kit antérieur à 1.4.0 installé depuis un clone Linux ou macOS (bit d'exécution absent) | mettre le plugin à jour |

Retour arrière général : chaque fichier modifié par le kit est sauvegardé dans `/opt/ottho-hermes/backups/<horodatage>/<chemin d'origine>`. Restaurer = recopier le fichier, puis relancer le service concerné (`docker compose up -d` dans son dossier). L'instantané du VPS (hPanel sur Hostinger, console de l'hébergeur ailleurs) reste le filet complet.

Après correction : `vps.sh run verify`, et un vrai message Telegram si un agent était en cause.
