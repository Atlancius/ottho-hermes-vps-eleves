import { createHash, randomBytes } from "node:crypto";
import { env } from "./config";
import { audit, db } from "./db";

// Enrôlement du compte unique du cockpit : lien à usage unique valable 24 h.
// Le lien s'obtient par `bun src/cli.ts enroll-link` (voir cli.ts) ou, si Telegram est configuré, par message.

export const ENROLL_TTL_MS = 24 * 3600_000;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export const isEnrolled = () => !!db.query("SELECT 1 FROM users LIMIT 1").get();

export function hasLiveEnrollToken(): boolean {
  return !!db.query("SELECT 1 FROM enroll WHERE used_at IS NULL AND expires_at > ?").get(Date.now());
}

/** Crée un jeton neuf et invalide les précédents non utilisés. Retourne l'URL complète (à ne jamais journaliser). */
export function rotateEnrollToken(): string {
  const t = randomBytes(32).toString("base64url");
  const now = Date.now();
  db.transaction(() => {
    db.query("UPDATE enroll SET expires_at = ? WHERE used_at IS NULL AND expires_at > ?").run(now - 1, now);
    db.query("INSERT INTO enroll (token_hash, expires_at) VALUES (?, ?)").run(sha256(t), now + ENROLL_TTL_MS);
  })();
  audit("system", "enroll_token_created", null, "ok", null);
  return `${env.COCKPIT_PUBLIC_ORIGIN.replace(/\/+$/, "")}/enroll?token=${t}`;
}
