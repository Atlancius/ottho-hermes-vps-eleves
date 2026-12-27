// Commandes d'administration du cockpit, à lancer dans le conteneur :
//   docker exec cockpit-gateway bun src/cli.ts enroll-link
// enroll-link : si aucun compte n'existe, crée (ou remplace) le lien d'enrôlement à usage unique (24 h) et
// l'écrit SEUL sur la sortie standard. Code 3 si un compte existe déjà. Le lien n'est écrit nulle part ailleurs.
// reset-account : mot de passe ou téléphone perdu. Retire le compte et ferme ses sessions, puis écrit un lien
// d'enrôlement neuf SEUL sur la sortie standard. Agents, conversations et fichiers ne sont pas touchés. Code 3 si
// aucun compte n'existe. Réservé à l'administrateur du serveur : aucune route web ne le fait.
// cells-check : pour chaque cellule de cells.json, code HTTP de /api/profiles appelé comme le fait le cockpit
// (JSON {cellule: code}) ; code 0 si toutes répondent 200. Aucun secret n'est affiché.
import { cellApi, cellIds } from "./cells";
import { isEnrolled, resetAccount, rotateEnrollToken } from "./enroll";

const USAGE = "usage : bun src/cli.ts enroll-link | reset-account | cells-check";

async function cellsCheck(): Promise<number> {
  const out: Record<string, number> = {};
  for (const id of cellIds()) out[id] = (await cellApi(id, "/api/profiles")).status;
  process.stdout.write(JSON.stringify(out) + "\n");
  return Object.keys(out).length > 0 && Object.values(out).every((s) => s === 200) ? 0 : 1;
}

async function main(argv: string[]): Promise<number> {
  const cmd = argv[0];
  if (cmd === "enroll-link") {
    if (isEnrolled()) {
      process.stderr.write("Un compte existe déjà : enrôlement refusé.\n");
      return 3;
    }
    process.stdout.write(rotateEnrollToken() + "\n");
    return 0;
  }
  if (cmd === "reset-account") {
    if (!resetAccount()) {
      process.stderr.write("Aucun compte à réinitialiser : utilise enroll-link.\n");
      return 3;
    }
    process.stdout.write(rotateEnrollToken() + "\n");
    return 0;
  }
  if (cmd === "cells-check") return cellsCheck();
  process.stderr.write(USAGE + "\n");
  return 2;
}

process.exitCode = await main(process.argv.slice(2));
