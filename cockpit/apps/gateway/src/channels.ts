import { env } from "./config";
import { db } from "./db";

// Canaux ouverts (chat, WebSocket des écrans natifs, flux d'activité), rattachés à la session qui les a ouverts :
// une déconnexion ou une session expirée les ferme aussi, pas seulement les requêtes suivantes.

const open = new Map<string, Set<() => void>>();
const TOUCH_MS = 30_000;

export function sessionAlive(idHash: string): boolean {
  const row = db.query<{ expires_at: number; last_seen: number }, [string]>("SELECT expires_at, last_seen FROM sessions WHERE id_hash = ?").get(idHash);
  const now = Date.now();
  return !!row && row.expires_at > now && now - row.last_seen <= env.COCKPIT_SESSION_IDLE_MIN * 60_000;
}

/** Une activité (requête, message tapé dans un canal) repousse l'expiration pour inactivité. */
export function touchSession(idHash: string): void {
  const now = Date.now();
  db.query("UPDATE sessions SET last_seen = ? WHERE id_hash = ? AND last_seen < ?").run(now, idHash, now - TOUCH_MS);
}

/** Enregistre un canal ; retourne la fonction à appeler quand il se ferme de lui-même. */
export function trackChannel(idHash: string, close: () => void): () => void {
  const set = open.get(idHash) ?? new Set();
  open.set(idHash, set.add(close));
  return () => { set.delete(close); if (!set.size && open.get(idHash) === set) open.delete(idHash); };
}

export function closeChannels(idHash: string): void {
  const set = open.get(idHash);
  open.delete(idHash);
  for (const close of set ?? []) try { close(); } catch { /* déjà fermé */ }
}

/** Ferme les canaux des sessions expirées ou retirées hors de ce processus (reset-account). */
export function sweepChannels(): void {
  for (const idHash of [...open.keys()]) if (!sessionAlive(idHash)) closeChannels(idHash);
}
