---
name: changement
description: Préparer puis appliquer proprement une modification après l'installation (ajouter ou retirer un agent, changer un modèle, ouvrir un port, mettre à jour une image) - plan écrit, sauvegarde, retour arrière, contrôle hors ligne du plan, accord explicite, un seul lot, vérification. Déclencheurs - je veux modifier, ajouter un agent, changer le modèle, mettre à jour mon installation.
---

# Changement préparé

Règles : [regles.md](../../references/regles.md). Un changement se fait en deux temps séparés : **préparer** (rien ne bouge sur le serveur) puis, seulement après l'accord explicite de la personne sur ce plan précis, **appliquer**. Une demande de diagnostic ou d'avis n'autorise aucune modification.

## 1. Constater l'état actuel

Commence par le skill `diagnostic` sur la partie concernée, en lecture bornée. Note :

- la cible exacte (hôte, cellule, agent, fichier) ;
- l'empreinte de ce qui va changer : `vps.sh raw sudo -n sha256sum <fichiers concernés>`, puis une empreinte unique de cette sortie (`… | sha256sum` ; macOS sans `sha256sum` : `… | shasum -a 256`) ;
- l'heure de la mesure (UTC) ;
- la sauvegarde disponible : instantané hPanel ou du fournisseur (date), copies du kit dans `/opt/ottho-hermes/backups/`.

## 2. Écrire le plan

Écris `.ottho-hermes/changements/<date>-<sujet>.json` (aucun secret) :

```json
{
  "objective": "Ajouter l'équipier Rédacteur sous le cadre Veille",
  "target": {"host": "mon-vps", "environment": "production"},
  "observed_at": "2026-10-22T14:05:00Z",
  "expected_fingerprint": "<64 caractères hexadécimaux>",
  "evidence": ["vps.sh run status du 22/10 14:04 UTC : 2 cellules saines"],
  "diff": "plan.json : ajout de l'agent redacteur (cellule equipes, reports_to veille)",
  "backup": {"reference": "instantané hPanel du 22/10 13:50", "restore_procedure": "hPanel → Sauvegardes → Restaurer l'instantané", "restore_verified": false},
  "checks": ["vps.sh run verify sans échec", "message Telegram au cadre Veille, réponse reçue"],
  "stop_conditions": ["cellule equipes unhealthy après 3 minutes", "verify en échec"],
  "rollback": "remettre plan.json précédent puis vps.sh run deploy --only equipes",
  "authorization": {"by": "la personne, dans la conversation", "scope": "deploy de la seule cellule equipes"},
  "operations": [{"action": "push-plan", "resource": ".ottho-hermes/plan.json"}, {"action": "deploy --only equipes", "resource": "cellule equipes"}]
}
```

`environment` : `test` (serveur jetable) ou `production` (son vrai VPS). Contrôle la structure hors ligne :

```bash
bash .ottho-hermes/vps change-check .ottho-hermes/changements/<fichier>.json
```

`STRUCTURE_OK` ne vaut ni accord ni preuve : il dit seulement que rien ne manque. Le contrôle refuse un plan de plus de 15 minutes (refais la mesure), une valeur de remplissage, et une opération à risque (pare-feu, SSH, suppression, restauration, recréation) sans restauration vérifiée.

## 3. Faire valider

Montre le plan en clair : ce qui change, ce qui peut couper et combien de temps, comment revenir en arrière, comment on saura que c'est réussi. Attends un « oui » explicite sur **ce** plan. Toute opération absente du plan (suppression, restauration d'instantané, achat, changement de pare-feu, rotation de secret) demande un nouvel accord.

## 4. Appliquer

1. Juste avant : refais la mesure d'empreinte. Différente du plan → arrête, l'état a changé : refais le plan.
2. Applique les opérations du plan, un seul lot, rien d'autre. Ne contourne jamais un refus (droits, garde-fou, connecteur) par un accès root ou un détour.
3. Condition d'arrêt atteinte → retour arrière ciblé (seulement ce que le lot a touché), puis constat.
4. Vérifie les critères du plan (`verify`, message Telegram par la personne).

## Retirer un agent ou une cellule

Enlever un agent du plan ne l'arrête pas : son profil reste sur le serveur, son bot répond encore et ses clés restent valables. `deploy` et `verify` le signalent (« hors plan »), rien ne part tout seul. Le retrait est une commande à part : elle arrête, archive, puis met à l'écart, sans rien supprimer. Mêmes règles que tout changement (plan écrit, accord, vérification), dans cet ordre :

1. **Décider du reste** : à qui vont ses tâches en cours et ses équipiers (`reports_to`) ? Retirer un cadre demande de rattacher ou de retirer son équipe ; le maître ne se retire pas, il se remplace.
2. **Plan** : enlève l'agent (ou la cellule et tous ses agents) de `.ottho-hermes/plan.json`, puis `bash .ottho-hermes/vps plan validate` et `vps.sh push-plan`.
3. **Simulation** : `vps.sh run retire agent <profil> --dry-run` ou `vps.sh run retire cellule <id> --dry-run`. Montre-lui le résultat. Pour un agent, sa cellule s'arrête une à deux minutes : les autres agents de cette cellule ne répondent pas pendant ce temps.
4. **Retrait**, après accord : la même commande sans `--dry-run`. L'archive va dans `/opt/ottho-hermes/backups/<date>/`, le dossier dans `/docker/_retires/` ; les deux contiennent ses secrets et ne sont lisibles que par root.
5. **Révocation, par la personne elle-même** : une archive n'annule pas une clé.
   - bot Telegram : @BotFather, `/revoke` (nouveau jeton, l'ancien ne marche plus) ou `/deletebot` ;
   - clé de modèle qui ne servait qu'à lui, ou connexion OAuth : console du fournisseur ;
   - tout autre accès donné à cet agent (messagerie, dépôt, API) : console du service.
6. **Organisation** : `vps.sh run deploy` met à jour l'organigramme et les SOUL des autres. S'il annonce un `organisation.yaml` modifié et conservé (édité dans le cockpit), retire l'agent dans le cockpit, ou relance avec `--rewrite-org` si elle accepte de perdre ces modifications. Cellule retirée et cockpit installé : `vps.sh run cockpit`.
7. **Preuve** : `vps.sh run verify` sans ligne « hors plan » pour lui, et son bot ne répond plus sur Telegram.

Revenir en arrière : `retire` affiche la commande qui remet le dossier en place ; remets ensuite l'élément dans le plan, `push-plan`, `deploy`, et saisis de nouveaux secrets si les anciens ont été révoqués. Un agent créé depuis le cockpit est lui aussi « hors plan » : pour le garder, ajoute-le au plan avec le même `profile`.

## 5. Clore

Dis séparément : préparé, appliqué, vérifié (avec la preuve de chaque). Note le changement dans `.ottho-hermes/state.json` (`notes`) avec la date et le fichier de plan. Garde le plan : il sert d'historique.
