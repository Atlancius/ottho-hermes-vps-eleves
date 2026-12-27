import { createHash, randomBytes } from "node:crypto";
import { env, secureCookies } from "./config";
import { knownCell } from "./cells";
import { sessionAlive, touchSession } from "./channels";

// Origine séparée pour les écrans natifs (revue sécurité H1).
// Le cockpit (origine principale) délivre un ticket à usage unique (60 s) ; l'hôte natif l'échange contre un cookie
// host-only à lui. Un script servi par un dashboard ne voit donc ni le DOM ni l'API du cockpit (autre origine,
// pas de CORS, mutations protégées par X-Cockpit). La session native vit tant que la session parente est valide.

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const NATIVE_COOKIE = "cockpit_nsid";
const tickets = new Map<string, { parent: string; username: string; next: string; exp: number }>();
const nsessions = new Map<string, { parent: string; username: string; exp: number }>();

const originOf = (s: string) => { try { return new URL(s).origin; } catch { return ""; } };
export const nativeOrigin = originOf(env.COCKPIT_NATIVE_ORIGIN);
export const publicOrigin = originOf(env.COCKPIT_PUBLIC_ORIGIN);
export const nativeHost = (() => { try { return env.COCKPIT_NATIVE_ORIGIN ? new URL(env.COCKPIT_NATIVE_ORIGIN).host : ""; } catch { return ""; } })();
export const nativeEnabled = () => !!nativeHost;

export function isSafeNext(next: string): boolean {
  const m = /^\/c\/([a-z][a-z0-9-]{0,30})(\/[^\s"'<>\\]*)?(\?[^\s"'<>\\]*)?$/.exec(next);
  return !!m && knownCell(m[1]) && !next.includes("//") && !next.includes("..");
}

export function issueTicket(parentIdHash: string, username: string, next: string): string {
  const now = Date.now();
  for (const m of [tickets, nsessions]) for (const [k, v] of m) if (v.exp < now) m.delete(k);
  const t = randomBytes(24).toString("base64url");
  tickets.set(sha(t), { parent: parentIdHash, username, next, exp: now + 60_000 });
  return `${env.COCKPIT_NATIVE_ORIGIN}/_native/auth?ticket=${t}`;
}

/** Échange du ticket : pose le cookie de l'hôte natif et redirige vers l'écran demandé. */
export function redeemTicket(req: Request): Response {
  const url = new URL(req.url);
  const t = url.searchParams.get("ticket") ?? "";
  const rec = tickets.get(sha(t));
  tickets.delete(sha(t));
  if (!rec || rec.exp < Date.now() || !sessionAlive(rec.parent)) return new Response("Ticket invalide ou expiré : rouvre l'écran depuis le cockpit.", { status: 403 });
  const sid = randomBytes(32).toString("base64url");
  nsessions.set(sha(sid), { parent: rec.parent, username: rec.username, exp: Date.now() + env.COCKPIT_SESSION_MAX_H * 3600_000 });
  const cookie = `${NATIVE_COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Strict${secureCookies ? "; Secure" : ""}; Max-Age=${env.COCKPIT_SESSION_MAX_H * 3600}`;
  return new Response(null, { status: 302, headers: { Location: rec.next, "Set-Cookie": cookie, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

export function readNativeSession(req: Request): { username: string; session: string } | null {
  const raw = req.headers.get("cookie") ?? "";
  const m = raw.split(/;\s*/).find((p) => p.startsWith(`${NATIVE_COOKIE}=`));
  if (!m) return null;
  const key = sha(m.slice(NATIVE_COOKIE.length + 1));
  const s = nsessions.get(key);
  if (!s || s.exp < Date.now() || !sessionAlive(s.parent)) { nsessions.delete(key); return null; }
  touchSession(s.parent); // travailler dans l'écran natif compte comme une activité
  return { username: s.username, session: s.parent };
}

/** En-têtes des réponses natives : cadrage autorisé uniquement par le cockpit. */
export function nativeFrameHeaders(h: Headers): void {
  h.delete("x-frame-options");
  h.set("content-security-policy", `frame-ancestors ${env.COCKPIT_PUBLIC_ORIGIN}`);
  h.set("referrer-policy", "no-referrer");
}
