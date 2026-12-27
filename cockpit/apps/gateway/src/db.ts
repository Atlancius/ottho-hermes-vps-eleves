import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { env } from "./config";

mkdirSync(env.COCKPIT_DATA_DIR, { recursive: true });
export const db = new Database(join(env.COCKPIT_DATA_DIR, "cockpit.sqlite"), { create: true, strict: true });
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, pw_hash TEXT NOT NULL,
  totp_secret TEXT NOT NULL, totp_last_step INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS enroll (
  token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, used_at INTEGER,
  pending_username TEXT, pending_pw_hash TEXT, pending_totp_secret TEXT);
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  ip TEXT, ua TEXT, totp_fresh_until INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
  target TEXT, result TEXT NOT NULL, ip TEXT);
CREATE TABLE IF NOT EXISTS login_attempts (ip TEXT NOT NULL, ts INTEGER NOT NULL, ok INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_attempts ON login_attempts(ip, ts);
CREATE TABLE IF NOT EXISTS alerts_read (alert_id TEXT PRIMARY KEY, read_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS agent_appearance (agent_id TEXT PRIMARY KEY, model TEXT NOT NULL, updated_at INTEGER);
`);

/** Durée de conservation du journal et des alertes lues. */
export const RETENTION_DAYS = 180;

/** Retire les sessions finies, les enrôlements expirés (avec leur mot de passe en attente) et l'ancien journal. */
export function purge(now = Date.now()): void {
  const old = now - RETENTION_DAYS * 86_400_000;
  db.transaction(() => {
    db.query("DELETE FROM sessions WHERE expires_at < ?").run(now);
    db.query("DELETE FROM enroll WHERE expires_at < ?").run(now);
    db.query("DELETE FROM audit WHERE ts < ?").run(old);
    db.query("DELETE FROM alerts_read WHERE read_at < ?").run(old);
  })();
}

export function audit(actor: string, action: string, target: string | null, result: string, ip: string | null) {
  db.query("INSERT INTO audit (ts, actor, action, target, result, ip) VALUES (?, ?, ?, ?, ?, ?)").run(
    Date.now(), actor, action, target, result.slice(0, 500), ip);
}
