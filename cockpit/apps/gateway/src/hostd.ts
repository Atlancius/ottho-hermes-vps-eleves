import { Socket } from "node:net";
import { randomUUID } from "node:crypto";
import { env } from "./config";
import { db } from "./db";

export type HostdResult<T = unknown> = { ok: true; data: T } | { ok: false; error: string; message?: string };

/** Acteur transmis à hostd (journal côté hôte) : le compte enrôlé du cockpit, sinon « system ». */
let actorCache: { at: number; v: string } | null = null;
export function hostdActor(): string {
  if (actorCache && Date.now() - actorCache.at < 30_000) return actorCache.v;
  const row = db.query<{ username: string }, []>("SELECT username FROM users ORDER BY id LIMIT 1").get();
  const v = row && /^[A-Za-z0-9_.@-]{1,64}$/.test(row.username) ? row.username : "system";
  actorCache = { at: Date.now(), v };
  return v;
}

/** Une requête JSON par connexion au démon hôte (catalogue fermé côté hostd). */
export function hostd<T = unknown>(op: string, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<HostdResult<T>> {
  return new Promise((resolve) => {
    let buf = "";
    let done = false;
    const finish = (r: HostdResult<T>) => { if (!done) { done = true; sock.destroy(); resolve(r); } };
    // Gestionnaire d'erreur posé AVANT la connexion : un socket absent (hostd arrêté) ne doit jamais faire tomber le gateway.
    const sock = new Socket();
    sock.on("error", () => finish({ ok: false, error: "unreachable", message: "cockpit-hostd injoignable" }));
    sock.setEncoding("utf8");
    sock.setTimeout(timeoutMs, () => finish({ ok: false, error: "timeout", message: "cockpit-hostd ne répond pas" }));
    sock.on("connect", () => sock.write(JSON.stringify({ op, args, actor: hostdActor(), request_id: randomUUID() }) + "\n"));
    sock.on("data", (chunk) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl >= 0) {
        try { finish(JSON.parse(buf.slice(0, nl))); } catch { finish({ ok: false, error: "bad_response" }); }
      }
    });
    sock.on("end", () => { if (!done) { try { finish(JSON.parse(buf)); } catch { finish({ ok: false, error: "bad_response" }); } } });
    try {
      sock.connect({ path: env.COCKPIT_HOSTD_SOCKET });
    } catch {
      finish({ ok: false, error: "unreachable", message: "cockpit-hostd injoignable" });
    }
  });
}

const cache = new Map<string, { at: number; value: HostdResult }>();
/** Après une écriture, oublie les lectures en cache concernées (sinon l'écran montre l'ancien état). */
export function invalidate(...ops: string[]) {
  for (const k of [...cache.keys()]) if (ops.some((op) => k.startsWith(op))) cache.delete(k);
}
export async function hostdCached<T = unknown>(op: string, ttlMs: number, args: Record<string, unknown> = {}): Promise<HostdResult<T>> {
  const key = op + JSON.stringify(args);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as HostdResult<T>;
  const value = await hostd<T>(op, args);
  cache.set(key, { at: Date.now(), value });
  return value;
}
