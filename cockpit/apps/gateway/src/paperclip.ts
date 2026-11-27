import { env, loadPaperclipKey } from "./config";

// Client Paperclip (clé de board « cockpit »). Lecture en L2, pilotage complet en L5.
const key = loadPaperclipKey();
export const paperclipEnabled = () => !!(env.COCKPIT_PAPERCLIP_URL && key && env.COCKPIT_PAPERCLIP_COMPANY);

export async function paperclipGet<T = unknown>(path: string, timeoutMs = 8000): Promise<T | null> {
  if (!paperclipEnabled()) return null;
  try {
    const res = await fetch(env.COCKPIT_PAPERCLIP_URL + path, { headers: { Authorization: `Bearer ${key}`, Accept: "application/json", ...(env.COCKPIT_PAPERCLIP_HOST ? { Host: env.COCKPIT_PAPERCLIP_HOST } : {}) }, signal: AbortSignal.timeout(timeoutMs) });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

let cache: { at: number; v: Array<{ id: string; name: string; status: string | null; lastHeartbeatAt: number | null }> | null } | null = null;
export async function paperclipAgents() {
  if (cache && Date.now() - cache.at < 15_000) return cache.v;
  const raw = await paperclipGet<Array<{ id: string; name: string; status?: string; lastHeartbeatAt?: string | null }>>(`/api/companies/${env.COCKPIT_PAPERCLIP_COMPANY}/agents`);
  const v = raw ? raw.map((a) => ({ id: a.id, name: a.name, status: a.status ?? null, lastHeartbeatAt: a.lastHeartbeatAt ? Date.parse(a.lastHeartbeatAt) : null })) : null;
  cache = { at: Date.now(), v };
  return v;
}

/** Écriture vers Paperclip (pilotage L5). Retourne {ok, status, data}. */
export async function paperclipSend<T = unknown>(method: string, path: string, body?: unknown, timeoutMs = 15000): Promise<{ ok: boolean; status: number; data: T | null }> {
  if (!paperclipEnabled()) return { ok: false, status: 501, data: null };
  try {
    const res = await fetch(env.COCKPIT_PAPERCLIP_URL + path, {
      method,
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json", "Content-Type": "application/json", ...(env.COCKPIT_PAPERCLIP_HOST ? { Host: env.COCKPIT_PAPERCLIP_HOST } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let data: T | null = null;
    try { data = text ? (JSON.parse(text) as T) : null; } catch { data = null; }
    cache = null;
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 502, data: null };
  }
}
