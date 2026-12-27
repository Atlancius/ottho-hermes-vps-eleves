import { env } from "./config";
import { hostd } from "./hostd";

// Fonctions activables (COCKPIT_FEATURES, liste séparée par des virgules).
// Défaut si la variable est absente ou vide : files, storage, + notify si cockpit-hostd signale un bot
// Telegram configuré.
export const FEATURES = ["files", "storage", "notify"] as const;
export type Feature = (typeof FEATURES)[number];

const isFeature = (s: string): s is Feature => (FEATURES as readonly string[]).includes(s);

/** Analyse COCKPIT_FEATURES : null = variable absente ou vide (défaut). */
export function parseFeatureList(raw: string | undefined): Set<Feature> | null {
  if (raw === undefined || !raw.trim()) return null;
  const out = new Set<Feature>();
  for (const part of raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    if (isFeature(part)) out.add(part);
    else console.warn(`COCKPIT_FEATURES : fonction inconnue ignorée (${JSON.stringify(part.slice(0, 30))})`);
  }
  return out;
}

const explicit = parseFeatureList(env.COCKPIT_FEATURES);

/** Fonctions effectivement actives. */
export function resolveFeatures(list: Set<Feature> | null, ctx: { telegram: boolean }): Set<Feature> {
  return list ?? new Set<Feature>(["files", "storage", ...(ctx.telegram ? ["notify" as const] : [])]);
}

let active = resolveFeatures(explicit, { telegram: false });

export function enabled(f: Feature): boolean { return active.has(f); }

export function capabilities(): Record<Feature, boolean> {
  return Object.fromEntries(FEATURES.map((f) => [f, active.has(f)])) as Record<Feature, boolean>;
}

/** Interroge cockpit-hostd (bot Telegram configuré ?) ; relancé périodiquement, sans jamais bloquer. */
export async function refreshFeatures(): Promise<void> {
  const r = await hostd<{ telegram?: boolean }>("capabilities", {}, 5_000);
  active = resolveFeatures(explicit, { telegram: r.ok && r.data?.telegram === true });
}

/** Préfixes d'API par fonction : une fonction coupée répond 501 {error:"disabled"}. */
export const ROUTE_FEATURES: Array<[RegExp, Feature]> = [
  [/^\/api\/(files|trash)(\/|$)/, "files"],
  [/^\/api\/storage(\/|$)/, "storage"],
];

export function featureOfPath(path: string): Feature | null {
  for (const [re, f] of ROUTE_FEATURES) if (re.test(path)) return f;
  return null;
}
