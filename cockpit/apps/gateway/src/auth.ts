import { createHash, randomBytes } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import { closeChannels } from "./channels";
import { env, secureCookies } from "./config";
import { audit, db } from "./db";
import { isEnrolled } from "./enroll";
import { notify } from "./notify";
import { newTotpSecret, otpauthUri, verifyTotp } from "./totp";

const COOKIE = "cockpit_sid";
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const token = () => randomBytes(32).toString("base64url");

export type SessionInfo = { idHash: string; userId: number; username: string; totpFreshUntil: number };
type UserRow = { id: number; username: string; pw_hash: string; totp_secret: string; totp_last_step: number };

/** Adresse du navigateur, déjà résolue par le serveur (voir net.ts). */
export function clientIp(c: Context): string {
  return (c.env as { ip?: string } | undefined)?.ip ?? "";
}

// ---------- Enrôlement (une seule fois) ----------
// Lien obtenu seulement par `bun src/cli.ts enroll-link`, dans un terminal du serveur : jamais par messagerie, où
// l'agent qui partage le bot pourrait le relire.

const EnrollBody = z.object({ token: z.string().min(20).max(100), username: z.string().min(3).max(40).regex(/^[\w.-]+$/), password: z.string().min(12).max(200) });
const ConfirmBody = z.object({ token: z.string().min(20).max(100), code: z.string().regex(/^\d{6}$/) });
const LoginBody = z.object({ username: z.string().min(1).max(40).regex(/^[\w.-]+$/), password: z.string().min(1).max(200), code: z.string().regex(/^\d{6}$/) });
const ReauthBody = z.object({ code: z.string().regex(/^\d{6}$/) });

function liveEnroll(t: string) {
  return db.query<{ token_hash: string; pending_username: string | null; pending_pw_hash: string | null; pending_totp_secret: string | null }, [string, number]>(
    "SELECT token_hash, pending_username, pending_pw_hash, pending_totp_secret FROM enroll WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?",
  ).get(sha256(t), Date.now());
}

// ---------- Limitation de débit et blocage progressif ----------

const failures = (ip?: string) => db.query<{ n: number }, [number, string | null]>(
  "SELECT COUNT(*) AS n FROM login_attempts WHERE ts > ?1 AND ok = 0 AND ip = COALESCE(?2, ip)").get(Date.now() - 15 * 60_000, ip ?? null)?.n ?? 0;
const tooManyAttempts = (ip: string) => failures(ip) >= 5;
/** Compte l'essai comme raté AVANT de le vérifier : des essais envoyés tous en même temps sont ainsi tous comptés. */
function openAttempt(ip: string): number {
  db.query("DELETE FROM login_attempts WHERE ts < ?").run(Date.now() - 24 * 3600_000);
  return (db.query("INSERT INTO login_attempts (ip, ts, ok) VALUES (?, ?, 0) RETURNING rowid AS id").get(ip, Date.now()) as { id: number }).id;
}
const attemptOk = (id: number) => db.query("UPDATE login_attempts SET ok = 1 WHERE rowid = ?").run(id);
const forgetAttempt = (id: number) => db.query("DELETE FROM login_attempts WHERE rowid = ?").run(id);

let turn: Promise<unknown> = Promise.resolve(), waiting = 0;
/**
 * Frein commun à toutes les adresses. Une attaque répartie sur beaucoup d'adresses échappe au compte par adresse : au-delà
 * de 30 échecs en 15 minutes, les essais passent un par un, espacés de `pauseMs`. Une adresse qui s'est déjà connectée
 * depuis 24 h (celle du propriétaire) n'attend pas. Faux : trop d'essais en attente, réessayer plus tard.
 */
export async function sharedBrake(ip: string, pauseMs = 2000): Promise<boolean> {
  if (failures() < 30 || db.query("SELECT 1 FROM login_attempts WHERE ip = ? AND ok = 1").get(ip)) return true;
  if (waiting >= 20) return false;
  waiting++;
  turn = turn.then(() => Bun.sleep(pauseMs));
  await turn;
  waiting--;
  return true;
}

// ---------- Sessions ----------

/** Accepte un code TOTP une seule fois, même si deux requêtes simultanées le présentent. */
function spendTotpStep(userId: number, step: number): boolean {
  return db.query("UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?").run(step, userId, step).changes === 1;
}

function createSession(c: Context, userId: number, totpFresh: boolean): void {
  const t = token();
  const now = Date.now();
  db.query("INSERT INTO sessions (id_hash, user_id, created_at, last_seen, expires_at, ip, ua, totp_fresh_until) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
    sha256(t), userId, now, now, now + env.COCKPIT_SESSION_MAX_H * 3600_000, clientIp(c), (c.req.header("user-agent") ?? "").slice(0, 200),
    totpFresh ? now + env.COCKPIT_TOTP_FRESH_S * 1000 : 0);
  setCookie(c, COOKIE, t, { httpOnly: true, secure: secureCookies, sameSite: "Strict", path: "/", maxAge: env.COCKPIT_SESSION_MAX_H * 3600 });
}

export function readSession(c: Context): SessionInfo | null {
  const t = getCookie(c, COOKIE);
  if (!t) return null;
  const now = Date.now();
  const row = db.query<{ id_hash: string; user_id: number; username: string; last_seen: number; expires_at: number; totp_fresh_until: number }, [string]>(
    "SELECT s.id_hash, s.user_id, u.username, s.last_seen, s.expires_at, s.totp_fresh_until FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?",
  ).get(sha256(t));
  if (!row) return null;
  if (row.expires_at < now || now - row.last_seen > env.COCKPIT_SESSION_IDLE_MIN * 60_000) {
    db.query("DELETE FROM sessions WHERE id_hash = ?").run(row.id_hash);
    return null;
  }
  if (now - row.last_seen > 30_000) db.query("UPDATE sessions SET last_seen = ? WHERE id_hash = ?").run(now, row.id_hash);
  return { idHash: row.id_hash, userId: row.user_id, username: row.username, totpFreshUntil: row.totp_fresh_until };
}

export const requireSession: MiddlewareHandler = async (c, next) => {
  const s = readSession(c);
  if (!s) return c.json({ error: "unauthenticated", message: "Connexion requise." }, 401);
  c.set("session" as never, s as never);
  await next();
};

/** Re-confirmation TOTP récente (< 5 min) exigée pour les actions sensibles. */
export function requireFreshTotp(c: Context): Response | null {
  const s = c.get("session" as never) as SessionInfo | undefined;
  if (!s || s.totpFreshUntil < Date.now()) return c.json({ error: "totp_required", message: "Code TOTP requis pour cette action." }, 428);
  return null;
}

/** CSRF : toute mutation porte X-Cockpit: 1 (impossible à poser depuis un autre site sans CORS). */
export const requireCsrfHeader: MiddlewareHandler = async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method) && c.req.header("x-cockpit") !== "1") {
    return c.json({ error: "csrf", message: "En-tête X-Cockpit manquant." }, 403);
  }
  await next();
};

// ---------- Routes ----------

export function registerAuthRoutes(app: import("hono").Hono) {
  app.get("/api/auth/state", (c) => {
    const s = readSession(c);
    return c.json({ enrolled: isEnrolled(), authenticated: !!s, ...(s ? { user: { username: s.username }, totpFreshUntil: s.totpFreshUntil } : {}) });
  });

  app.post("/api/auth/enroll", async (c) => {
    const ip = clientIp(c);
    if (tooManyAttempts(ip)) return c.json({ error: "rate_limited", message: "Trop d'essais, réessaie dans 15 minutes." }, 429);
    const body = EnrollBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", message: "Identifiant (3 à 40 car.) et mot de passe (≥ 12 car.) requis." }, 400);
    if (isEnrolled()) return c.json({ error: "already_enrolled", message: "Le compte existe déjà." }, 409);
    const row = liveEnroll(body.data.token);
    if (!row) { openAttempt(ip); return c.json({ error: "bad_token", message: "Lien d'enrôlement invalide ou expiré." }, 403); }
    const secret = newTotpSecret();
    const pwHash = await Bun.password.hash(body.data.password, { algorithm: "argon2id", memoryCost: 19456, timeCost: 2 });
    db.query("UPDATE enroll SET pending_username = ?, pending_pw_hash = ?, pending_totp_secret = ? WHERE token_hash = ?").run(body.data.username, pwHash, secret, row.token_hash);
    return c.json({ otpauthUri: otpauthUri(secret, body.data.username, env.COCKPIT_TOTP_ISSUER), secretBase32: secret });
  });

  app.post("/api/auth/enroll/confirm", async (c) => {
    const ip = clientIp(c);
    if (tooManyAttempts(ip)) return c.json({ error: "rate_limited", message: "Trop d'essais, réessaie dans 15 minutes." }, 429);
    const body = ConfirmBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", message: "Code à 6 chiffres requis." }, 400);
    const row = liveEnroll(body.data.token);
    if (!row || !row.pending_username || !row.pending_pw_hash || !row.pending_totp_secret || isEnrolled()) {
      return c.json({ error: "bad_token", message: "Enrôlement introuvable ou déjà fait." }, 403);
    }
    const step = verifyTotp(row.pending_totp_secret, body.data.code, 0);
    if (step === null) { openAttempt(ip); return c.json({ error: "bad_code", message: "Code incorrect : vérifie l'heure du téléphone." }, 403); }
    const userId = db.transaction(() => {
      const r = db.query("INSERT INTO users (username, pw_hash, totp_secret, totp_last_step, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id").get(
        row.pending_username, row.pending_pw_hash, row.pending_totp_secret, step, Date.now()) as { id: number };
      db.query("UPDATE enroll SET used_at = ?, pending_pw_hash = NULL, pending_totp_secret = NULL WHERE token_hash = ?").run(Date.now(), row.token_hash);
      return r.id;
    })();
    attemptOk(openAttempt(ip));
    createSession(c, userId, true);
    audit(row.pending_username, "enroll", null, "ok", ip);
    notify(`Compte du cockpit créé (${row.pending_username}) depuis ${ip || "IP inconnue"}.`);
    return c.json({ ok: true });
  });

  app.post("/api/auth/login", async (c) => {
    const ip = clientIp(c);
    const body = LoginBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", message: "Identifiant, mot de passe et code à 6 chiffres requis." }, 400);
    if (tooManyAttempts(ip)) {
      audit("anonymous", "login", null, "rate_limited", ip);
      return c.json({ error: "rate_limited", message: "Trop d'essais, réessaie dans 15 minutes." }, 429);
    }
    const attempt = openAttempt(ip);
    if (!(await sharedBrake(ip))) {
      forgetAttempt(attempt); // cet essai n'a pas été vérifié : il ne doit pas bloquer l'adresse
      return c.json({ error: "rate_limited", message: "Beaucoup d'essais de connexion en ce moment : réessaie dans une minute." }, 429);
    }
    const user = db.query<UserRow, [string]>("SELECT id, username, pw_hash, totp_secret, totp_last_step FROM users WHERE username = ?").get(body.data.username);
    // Toujours vérifier un hachage, même pour un identifiant inconnu (pas d'oracle temporel).
    const pwOk = await Bun.password.verify(body.data.password, user?.pw_hash ?? DUMMY_HASH);
    const step = user && pwOk ? verifyTotp(user.totp_secret, body.data.code, user.totp_last_step) : null;
    if (!user || !pwOk || step === null || !spendTotpStep(user.id, step)) {
      audit(body.data.username, "login", null, "refused", ip);
      await Bun.sleep(400 + Math.random() * 400);
      return c.json({ error: "bad_credentials", message: "Identifiant, mot de passe ou code incorrect." }, 401);
    }
    attemptOk(attempt);
    createSession(c, user.id, true);
    audit(user.username, "login", null, "ok", ip);
    notify(`Nouvelle connexion au cockpit : ${user.username} depuis ${ip || "IP inconnue"} (${(c.req.header("user-agent") ?? "").slice(0, 80)}).`);
    return c.json({ ok: true });
  });

  app.post("/api/auth/reauth", requireSession, async (c) => {
    const s = c.get("session" as never) as SessionInfo;
    const ip = clientIp(c);
    const body = ReauthBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", message: "Code à 6 chiffres requis." }, 400);
    // Compté par session, pas par adresse : changer d'adresse ne donne pas d'essais en plus à qui aurait volé un cookie.
    const who = `session ${s.idHash.slice(0, 16)}`;
    if (tooManyAttempts(who)) return c.json({ error: "rate_limited", message: "Trop d'essais, réessaie dans 15 minutes." }, 429);
    const attempt = openAttempt(who);
    const user = db.query<UserRow, [number]>("SELECT id, username, pw_hash, totp_secret, totp_last_step FROM users WHERE id = ?").get(s.userId);
    const step = user ? verifyTotp(user.totp_secret, body.data.code, user.totp_last_step) : null;
    if (!user || step === null || !spendTotpStep(user.id, step)) { audit(s.username, "reauth", null, "refused", ip); return c.json({ error: "bad_code", message: "Code incorrect." }, 403); }
    attemptOk(attempt);
    const until = Date.now() + env.COCKPIT_TOTP_FRESH_S * 1000;
    db.query("UPDATE sessions SET totp_fresh_until = ? WHERE id_hash = ?").run(until, s.idHash);
    audit(s.username, "reauth", null, "ok", ip);
    return c.json({ totpFreshUntil: until });
  });

  app.post("/api/auth/logout", (c) => {
    const s = readSession(c);
    if (s) {
      db.query("DELETE FROM sessions WHERE id_hash = ?").run(s.idHash);
      closeChannels(s.idHash);
      audit(s.username, "logout", null, "ok", clientIp(c));
    }
    deleteCookie(c, COOKIE, { path: "/", secure: secureCookies });
    return c.json({ ok: true });
  });
}

const DUMMY_HASH = await Bun.password.hash("dummy-password-for-timing", { algorithm: "argon2id", memoryCost: 19456, timeCost: 2 });
