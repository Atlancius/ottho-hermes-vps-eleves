import { BlockList, isIP } from "node:net";
import { env } from "./config";

// Adresse réelle du navigateur. X-Forwarded-For n'est lu que si la connexion vient d'un proxy déclaré
// (COCKPIT_TRUSTED_PROXIES) : les cellules sont sur le même réseau Docker et pourraient sinon inventer une adresse
// à chaque essai de mot de passe.

const plain = (ip: string) => ip.trim().replace(/^::ffff:(?=\d+\.)/i, "");
const family = (ip: string) => (isIP(ip) === 6 ? "ipv6" : "ipv4");

/** Liste d'adresses ou de réseaux (CIDR) séparés par des virgules ; une entrée invalide est signalée et ignorée. */
export function parseProxies(raw: string): BlockList {
  const list = new BlockList();
  for (const entry of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [ip = "", bits] = entry.split("/");
    const max = isIP(ip) === 6 ? 128 : 32;
    const n = bits === undefined ? max : /^\d{1,3}$/.test(bits) ? Number(bits) : -1;
    if (!isIP(ip) || n < 0 || n > max) { console.warn(`COCKPIT_TRUSTED_PROXIES : entrée ignorée (${JSON.stringify(entry.slice(0, 50))})`); continue; }
    list.addSubnet(ip, n, family(ip));
  }
  return list;
}

const proxies = parseProxies(env.COCKPIT_TRUSTED_PROXIES);

export function clientAddress(headers: Headers, peer: string | undefined, trusted = proxies): string {
  const ip = plain(peer ?? "");
  if (!isIP(ip) || !trusted.check(ip, family(ip))) return ip;
  // Traefik ajoute l'adresse réelle à droite : seule la dernière entrée est fiable.
  const last = plain(headers.get("x-forwarded-for")?.split(",").pop() ?? "");
  return isIP(last) ? last : ip;
}

/**
 * Requête émise par une page de `expected` : exigé pour toute mutation et tout WebSocket relayés vers un écran natif.
 * Le cookie natif part aussi depuis un autre sous-domaine du même site : il ne suffit pas à prouver l'origine.
 */
export function fromOwnPage(req: Request, expected: string): boolean {
  const origin = req.headers.get("origin");
  if (origin && origin !== "null") return origin === expected;
  // Formulaire d'une page en « no-referrer » : le navigateur envoie « Origin: null », mais garde Sec-Fetch-Site.
  return req.headers.get("sec-fetch-site") === "same-origin";
}
