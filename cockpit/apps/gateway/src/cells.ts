import { createHmac, randomBytes } from "node:crypto";
import { type CellEntry, type CellId, type CellMeta, type CellSecret, loadCells } from "./config";

let cells: Map<CellId, CellEntry> = loadCells();
export function reloadCells() { cells = loadCells(); }
/** Remplace le registre (tests). */
export function setCellsForTest(m: Map<CellId, CellEntry>) { cells = m; }
export function cell(id: string): CellSecret | undefined { return cells.get(id)?.secret; }
export function knownCell(id: string | undefined | null): id is CellId { return !!id && cells.has(id); }
/** Identifiants des cellules configurées, dans l'ordre de cells.json. */
export function cellIds(): CellId[] { return [...cells.keys()]; }

/**
 * Libellé et couleur d'une cellule : cells.json s'il les précise, sinon organisation.yaml, sinon les défauts
 * (identifiant en majuscules, palette fixe).
 */
export function cellMeta(id: CellId, orgCells?: Record<string, { label?: string; color?: string }> | null): CellMeta {
  const e = cells.get(id);
  const o = orgCells?.[id];
  const okColor = (c: unknown): c is string => typeof c === "string" && /^#[0-9A-Fa-f]{6}$/.test(c);
  if (!e) return { id, index: -1, label: (typeof o?.label === "string" && o.label) || id.toUpperCase(), color: okColor(o?.color) ? o.color : "#7C8AA0", container: `hermes-${id}` };
  return {
    ...e.meta,
    label: e.explicit.label ? e.meta.label : (typeof o?.label === "string" && o.label) || e.meta.label,
    color: e.explicit.color ? e.meta.color : okColor(o?.color) ? o.color : e.meta.color,
  };
}

export function allCellMeta(orgCells?: Record<string, { label?: string; color?: string }> | null): CellMeta[] {
  return cellIds().map((id) => cellMeta(id, orgCells));
}

/** Identifiant de connexion (`sid`) propre à ce processus : les jetons signés en portent un (exigé depuis Hermes 1.0). */
const SESSION_ID = randomBytes(16).toString("base64url");

/**
 * Jeton d'accès signé du fournisseur natif `basic` de Hermes (dashboard_auth/basic), pour une cellule
 * Hermes < 1.0 : base64url(json{sub,jti,sid,kind:"access",exp} + HMAC-SHA256(json)), avec padding, 60 s.
 */
export function mintCellToken(c: CellSecret, ttlS = 60): string {
  const raw = Buffer.from(JSON.stringify({
    sub: c.username, jti: randomBytes(16).toString("base64url"), sid: SESSION_ID,
    kind: "access", exp: Math.floor(Date.now() / 1000) + ttlS,
  }));
  const sig = createHmac("sha256", Buffer.from(c.key_hex, "hex")).update(raw).digest();
  return Buffer.concat([raw, sig]).toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
}

/**
 * Jeton présenté à une cellule (en-tête Bearer, `?token=` du WebSocket). Hermes ≥ 1.0 : le jeton de déploiement
 * (HERMES_DASHBOARD_SESSION_TOKEN), seul accepté par la Webapp de la gateway (image Hostinger) ; sinon un
 * jeton signé.
 */
export function cellBearer(c: CellSecret): string {
  return c.token ?? mintCellToken(c);
}

export async function cellApi<T = unknown>(id: CellId, path: string, init: RequestInit = {}, timeoutMs = 8000): Promise<{ ok: boolean; status: number; data: T | null; ms: number }> {
  const c = cells.get(id)?.secret;
  if (!c) return { ok: false, status: 0, data: null, ms: 0 };
  const t0 = performance.now();
  try {
    const res = await fetch(c.url + path, {
      ...init,
      headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${cellBearer(c)}`, Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const ms = Math.round(performance.now() - t0);
    const text = await res.text();
    let data: T | null = null;
    try { data = text ? (JSON.parse(text) as T) : null; } catch { data = null; }
    return { ok: res.ok, status: res.status, data, ms };
  } catch {
    return { ok: false, status: 0, data: null, ms: Math.round(performance.now() - t0) };
  }
}

const cache = new Map<string, { at: number; v: Awaited<ReturnType<typeof cellApi>> }>();
export function clearCellCache() { cache.clear(); }
export async function cellApiCached<T = unknown>(id: CellId, path: string, ttlMs: number) {
  const key = `${id}${path}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.v as Awaited<ReturnType<typeof cellApi<T>>>;
  const v = await cellApi<T>(id, path);
  cache.set(key, { at: Date.now(), v });
  return v;
}
