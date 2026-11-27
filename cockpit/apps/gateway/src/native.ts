import { createHash, randomBytes } from "node:crypto";
import { env, secureCookies } from "./config";
import { knownCell } from "./cells";
import { db } from "./db";

// Origine séparée pour les écrans natifs (revue sécurité H1).
// Le cockpit (origine principale) délivre un ticket à usage unique (60 s) ; l'hôte natif l'échange contre un cookie
// host-only à lui. Un script servi par un dashboard ne voit donc ni le DOM ni l'API du cockpit (autre origine,
// pas de CORS, mutations protégées par X-Cockpit). La session native vit tant que la session parente est valide.

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const NATIVE_COOKIE = "cockpit_nsid";
const tickets = new Map<string, { parent: string; username: string; next: string; exp: number }>();
const nsessions = new Map<string, { parent: string; username: string; exp: number }>();

export const nativeHost = (() => { try { return env.COCKPIT_NATIVE_ORIGIN ? new URL(env.COCKPIT_NATIVE_ORIGIN).host : ""; } catch { return ""; } })();
export const mainHost = (() => { try { return new URL(env.COCKPIT_PUBLIC_ORIGIN).host; } catch { return ""; } })();
export const nativeEnabled = () => !!nativeHost;

export function isSafeNext(next: string): boolean {
  const m = /^\/c\/([a-z][a-z0-9-]{0,30})(\/[^\s"'<>\\]*)?(\?[^\s"'<>\\]*)?$/.exec(next);
  return !!m && knownCell(m[1]) && !next.includes("//") && !next.includes("..");
}

export function issueTicket(parentIdHash: string, username: string, next: string): string {
  const now = Date.now();
  for (const [k, v] of tickets) if (v.exp < now) tickets.delete(k);
  const t = randomBytes(24).toString("base64url");
  tickets.set(sha(t), { parent: parentIdHash, username, next, exp: now + 60_000 });
  return `${env.COCKPIT_NATIVE_ORIGIN}/_native/auth?ticket=${t}`;
}

function parentAlive(idHash: string): boolean {
  const row = db.query<{ expires_at: number; last_seen: number }, [string]>("SELECT expires_at, last_seen FROM sessions WHERE id_hash = ?").get(idHash);
  const now = Date.now();
  return !!row && row.expires_at > now && now - row.last_seen <= env.COCKPIT_SESSION_IDLE_MIN * 60_000;
}

/** Échange du ticket : pose le cookie de l'hôte natif et redirige vers l'écran demandé. */
export function redeemTicket(req: Request): Response {
  const url = new URL(req.url);
  const t = url.searchParams.get("ticket") ?? "";
  const rec = tickets.get(sha(t));
  tickets.delete(sha(t));
  if (!rec || rec.exp < Date.now() || !parentAlive(rec.parent)) return new Response("Ticket invalide ou expiré : rouvre l'écran depuis le cockpit.", { status: 403 });
  const sid = randomBytes(32).toString("base64url");
  nsessions.set(sha(sid), { parent: rec.parent, username: rec.username, exp: Date.now() + env.COCKPIT_SESSION_MAX_H * 3600_000 });
  const cookie = `${NATIVE_COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Strict${secureCookies ? "; Secure" : ""}; Max-Age=${env.COCKPIT_SESSION_MAX_H * 3600}`;
  return new Response(null, { status: 302, headers: { Location: rec.next, "Set-Cookie": cookie, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

export function readNativeSession(req: Request): { username: string } | null {
  const raw = req.headers.get("cookie") ?? "";
  const m = raw.split(/;\s*/).find((p) => p.startsWith(`${NATIVE_COOKIE}=`));
  if (!m) return null;
  const key = sha(m.slice(NATIVE_COOKIE.length + 1));
  const s = nsessions.get(key);
  if (!s || s.exp < Date.now() || !parentAlive(s.parent)) { nsessions.delete(key); return null; }
  return { username: s.username };
}

/** En-têtes des réponses natives : cadrage autorisé uniquement par le cockpit. */
export function nativeFrameHeaders(h: Headers): void {
  h.delete("x-frame-options");
  h.set("content-security-policy", `frame-ancestors ${env.COCKPIT_PUBLIC_ORIGIN}`);
  h.set("referrer-policy", "no-referrer");
}
