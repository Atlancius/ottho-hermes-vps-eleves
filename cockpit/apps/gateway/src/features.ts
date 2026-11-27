import { env } from "./config";
import { hostd } from "./hostd";
import { paperclipEnabled } from "./paperclip";

// Fonctions activables (COCKPIT_FEATURES, liste séparée par des virgules).
// Défaut si la variable est absente ou vide : files, storage, + paperclip si COCKPIT_PAPERCLIP_URL est défini,
// + notify si cockpit-hostd signale un bot Telegram configuré.
export const FEATURES = ["paperclip", "files", "storage", "publication", "galaxy", "sas", "console", "heavy", "alignment", "backups", "notify"] as const;
export type Feature = (typeof FEATURES)[number];
/** Fonctions livrées dans cette édition ; les autres noms sont acceptés mais restent toujours désactivés. */
export const AVAILABLE: ReadonlySet<Feature> = new Set<Feature>(["paperclip", "files", "storage", "notify"]);

const isFeature = (s: string): s is Feature => (FEATURES as readonly string[]).includes(s);

/** Analyse COCKPIT_FEATURES : null = variable absente ou vide (défaut). */
export function parseFeatureList(raw: string | undefined): Set<Feature> | null {
  if (raw === undefined || !raw.trim()) return null;
  const out = new Set<Feature>();
  for (const part of raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    // Ancien nom accepté : « brainos » est devenu « galaxy » le 2026-11-06.
    if (part === "brainos") { out.add("galaxy"); continue; }
    if (isFeature(part)) out.add(part);
    else console.warn(`COCKPIT_FEATURES : fonction inconnue ignorée (${JSON.stringify(part.slice(0, 30))})`);
  }
  return out;
}

const explicit = parseFeatureList(env.COCKPIT_FEATURES);
let telegram = false;

/** Fonctions effectivement actives (demandées, livrées et utilisables). */
export function resolveFeatures(list: Set<Feature> | null, ctx: { paperclipConfigured: boolean; telegram: boolean }): Set<Feature> {
  const wanted = list ?? new Set<Feature>(["files", "storage", ...(ctx.paperclipConfigured ? ["paperclip" as const] : []), ...(ctx.telegram ? ["notify" as const] : [])]);
  const out = new Set<Feature>();
  for (const f of wanted) {
    if (!AVAILABLE.has(f)) continue;
    if (f === "paperclip" && !ctx.paperclipConfigured) continue;
    out.add(f);
  }
  return out;
}

let active = resolveFeatures(explicit, { paperclipConfigured: paperclipEnabled(), telegram });

export function enabled(f: Feature): boolean { return active.has(f); }

export function capabilities(): Record<Feature, boolean> {
  return Object.fromEntries(FEATURES.map((f) => [f, active.has(f)])) as Record<Feature, boolean>;
}

/** Interroge cockpit-hostd (bot Telegram configuré ?) ; relancé périodiquement, sans jamais bloquer. */
export async function refreshFeatures(): Promise<void> {
  const r = await hostd<{ telegram?: boolean }>("capabilities", {}, 5_000);
  telegram = r.ok && r.data?.telegram === true;
  active = resolveFeatures(explicit, { paperclipConfigured: paperclipEnabled(), telegram });
}

/** Préfixes d'API par fonction : une fonction coupée répond 501 {error:"disabled"}. */
export const ROUTE_FEATURES: Array<[RegExp, Feature]> = [
  [/^\/api\/(files|trash)(\/|$)/, "files"],
  [/^\/api\/storage(\/|$)/, "storage"],
  [/^\/api\/paperclip(\/|$)/, "paperclip"],
  [/^\/api\/publication(\/|$)/, "publication"],
  [/^\/api\/galaxy(\/|$)/, "galaxy"],
  [/^\/api\/sas(\/|$)/, "sas"],
  [/^\/api\/console(\/|$)/, "console"],
  [/^\/api\/(heavy|restic)(\/|$)/, "heavy"],
  [/^\/api\/alignment(\/|$)/, "alignment"],
  [/^\/api\/host\/(backups|crons)(\/|$)/, "backups"],
];

export function featureOfPath(path: string): Feature | null {
  for (const [re, f] of ROUTE_FEATURES) if (re.test(path)) return f;
  return null;
}
