---
name: statut
description: État du parcours Ottho Hermes VPS et du serveur sans rien modifier - phases faites, cellules, agents, bots Telegram, secrets présents (oui/non), résumé des contrôles. Déclencheurs - où en est mon installation, état de mes agents, statut.
---

# Statut (lecture seule)

Règles : [regles.md](../../references/regles.md). Rien n'est modifié.

1. Lis `.ottho-hermes/state.json` : phases faites, phase suivante, cible. Absent : propose le skill `start` (Claude Code : `/ottho-hermes-vps:start`).
2. Si le kit est installé (phase 1 faite), avec `bash .ottho-hermes/vps` (`vps.sh` ; lanceur absent : crée-le comme à l'étape 0 du skill `start`) :
   - `vps.sh run status` : santé des cellules et des agents ;
   - `vps.sh run secret list` : secrets présents par agent (oui/non) ;
   - `vps.sh run telegram-test` : bots.
3. Résume en 8 lignes maximum : ce qui marche, ce qui manque, la prochaine action (avec le skill à lancer).
