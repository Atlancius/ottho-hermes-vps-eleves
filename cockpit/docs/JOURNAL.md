# Journal du cockpit (édition élève)

## 2026-11-06 — la fonction « brainos » devient « galaxy »

- Le second cerveau de Jeff s'appelle désormais Galaxy : la fonction activable `brainos` est renommée `galaxy` (passerelle, client web, hostd, docs, `.env.example`).
- L'ancien nom reste accepté : `COCKPIT_FEATURES=…,brainos` et `"features": ["brainos"]` dans la config hostd sont lus comme `galaxy`. Les installations d'élèves déjà en place n'ont rien à changer.
- La fonction reste inactive dans cette édition. Tests : passerelle 77/77, hostd OK.
