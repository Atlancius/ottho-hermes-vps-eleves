// Commandes d'administration du cockpit, à lancer dans le conteneur :
//   docker exec cockpit-gateway bun src/cli.ts enroll-link
// enroll-link : si aucun compte n'existe, crée (ou remplace) le lien d'enrôlement à usage unique (24 h) et
// l'écrit SEUL sur la sortie standard. Code 3 si un compte existe déjà. Le lien n'est écrit nulle part ailleurs.
import { isEnrolled, rotateEnrollToken } from "./enroll";

const USAGE = "usage : bun src/cli.ts enroll-link";

function main(argv: string[]): number {
  const cmd = argv[0];
  if (cmd === "enroll-link") {
    if (isEnrolled()) {
      process.stderr.write("Un compte existe déjà : enrôlement refusé.\n");
      return 3;
    }
    process.stdout.write(rotateEnrollToken() + "\n");
    return 0;
  }
  process.stderr.write(USAGE + "\n");
  return 2;
}

process.exitCode = main(process.argv.slice(2));
