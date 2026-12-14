import { readFileSync } from "node:fs";
import { z } from "zod";

// Toute la configuration vient de l'environnement ; les secrets viennent de fichiers montés en lecture seule.
const Env = z.object({
  COCKPIT_PORT: z.coerce.number().int().default(8787),
  COCKPIT_HOST: z.string().default("0.0.0.0"),
  COCKPIT_DATA_DIR: z.string().default("./data"),
  COCKPIT_STATIC_DIR: z.string().default("../web/dist"),
  COCKPIT_PUBLIC_ORIGIN: z.string().url().default("http://127.0.0.1:8787"),
  COCKPIT_NATIVE_ORIGIN: z.string().default(""),
  COCKPIT_CELLS_FILE: z.string().default("/run/secrets/cells.json"),
  COCKPIT_HOSTD_SOCKET: z.string().default("/run/cockpit-hostd/hostd.sock"),
  COCKPIT_PAPERCLIP_URL: z.string().default(""),
  COCKPIT_PAPERCLIP_KEY_FILE: z.string().default("/run/secrets/paperclip.env"),
  COCKPIT_PAPERCLIP_COMPANY: z.string().default(""),
  COCKPIT_PAPERCLIP_HOST: z.string().default(""),
  COCKPIT_TRUST_PROXY: z.enum(["0", "1"]).default("1"),
  /** Coupe-circuit des notifications Telegram (instances de test). */
  COCKPIT_NOTIFY: z.enum(["0", "1"]).default("1"),
  /** Liste de fonctions activées, séparées par des virgules (voir features.ts). Vide ou absente : défaut. */
  COCKPIT_FEATURES: z.string().optional(),
  COCKPIT_TOTP_ISSUER: z.string().min(1).max(60).default("Cockpit Hermes"),
  /** Heure locale (fuseau TZ) du contrôle quotidien de l'organisation, HH:MM. */
  COCKPIT_ORG_CHECK_AT: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default("07:30"),
  COCKPIT_SESSION_IDLE_MIN: z.coerce.number().int().default(120),
  COCKPIT_SESSION_MAX_H: z.coerce.number().int().default(12),
  // Durée de validité de la re-confirmation TOTP (5 min). Réduite seulement sur les instances de test jetables.
  COCKPIT_TOTP_FRESH_S: z.coerce.number().int().min(5).max(900).default(300),
});

export const env = Env.parse(process.env);
export const secureCookies = env.COCKPIT_PUBLIC_ORIGIN.startsWith("https://");

// ---------- Cellules (cells.json) ----------
// { "<id>": { "url", "username", "key_hex", "token"?, "label"?, "color"?, "container"? } } : 1 à 8 cellules.
// token : jeton de déploiement de la cellule (HERMES_DASHBOARD_SESSION_TOKEN, Hermes ≥ 1.0), accepté tel quel
// par le dashboard comme par la Webapp de la gateway ; key_hex : clé des jetons signés (Hermes < 1.0).

export const CELL_ID_RE = /^[a-z][a-z0-9-]{0,30}$/;
export const MAX_CELLS = 8;
/** Palette par défaut, dans l'ordre des cellules du fichier. */
export const CELL_PALETTE = ["#F2E5CF", "#E98569", "#80C9C5", "#7C8AA0", "#B8A1E3", "#9CCB86", "#E3C16F", "#E58FB5"] as const;

const Cell = z.object({
  url: z.string().url(),
  username: z.string().min(1),
  key_hex: z.string().regex(/^[0-9a-f]{32,}$/),
  token: z.string().regex(/^[A-Za-z0-9_-]{32,256}$/).optional(),
  label: z.string().min(1).max(24).optional(),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  container: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/).optional(),
});
export type CellId = string;
export type CellSecret = { url: string; username: string; key_hex: string; token?: string };
export type CellMeta = { id: CellId; label: string; color: string; container: string; index: number };
export type CellEntry = { secret: CellSecret; meta: CellMeta; explicit: { label: boolean; color: boolean } };

/** Lit cells.json ; les entrées invalides sont ignorées (avec un avertissement sans secret). */
export function parseCells(raw: unknown): Map<CellId, CellEntry> {
  const out = new Map<CellId, CellEntry>();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (out.size >= MAX_CELLS) { console.warn(`cells.json : plus de ${MAX_CELLS} cellules, ${id} ignorée`); continue; }
    if (!CELL_ID_RE.test(id)) { console.warn(`cells.json : identifiant de cellule invalide ignoré (${JSON.stringify(id.slice(0, 40))})`); continue; }
    const p = Cell.safeParse(v);
    if (!p.success) { console.warn(`cells.json : cellule ${id} invalide (${p.error.issues.map((i) => i.path.join(".")).join(", ")})`); continue; }
    const index = out.size;
    out.set(id, {
      secret: { url: p.data.url.replace(/\/+$/, ""), username: p.data.username, key_hex: p.data.key_hex, token: p.data.token },
      meta: { id, index, label: p.data.label ?? id.toUpperCase(), color: p.data.color ?? CELL_PALETTE[index % CELL_PALETTE.length]!, container: p.data.container ?? `hermes-${id}` },
      explicit: { label: !!p.data.label, color: !!p.data.color },
    });
  }
  return out;
}

export function loadCells(): Map<CellId, CellEntry> {
  try {
    return parseCells(JSON.parse(readFileSync(env.COCKPIT_CELLS_FILE, "utf8")));
  } catch {
    console.warn(`cells.json illisible (${env.COCKPIT_CELLS_FILE}) : aucune cellule`);
    return new Map();
  }
}

export function loadPaperclipKey(): string {
  try {
    const line = readFileSync(env.COCKPIT_PAPERCLIP_KEY_FILE, "utf8").split("\n").find((l) => l.startsWith("PAPERCLIP_COCKPIT_API_KEY="));
    return line ? line.slice("PAPERCLIP_COCKPIT_API_KEY=".length).trim() : "";
  } catch {
    return "";
  }
}
