import { serverNow } from "./clock";
import type { AgentRole, AgentState, State, Ts } from "./types";

export function toMs(v: Ts | null | undefined): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const n = Date.parse(v);
  return Number.isNaN(n) ? null : n;
}

/**
 * « il y a 3 min » ; null → « inconnu ».
 * `now` est l'heure du serveur (clock.ts) : une date dans le futur (horloges décalées) devient « à l'instant ».
 */
export function ago(v: Ts | null | undefined, now = serverNow()): string {
  const ms = toMs(v);
  if (ms === null) return "inconnu";
  const s = Math.round((now - ms) / 1000);
  if (s < 10) return "à l'instant";
  if (s < 60) return `il y a ${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `il y a ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `il y a ${h} h`;
  return `il y a ${Math.floor(h / 24)} j`;
}

const dtf = new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeStyle: "medium" });
const tf = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" });

export function fmtDate(v: Ts | null | undefined): string {
  const ms = toMs(v);
  return ms === null ? "inconnue" : dtf.format(ms);
}

export function fmtTime(v: Ts | null | undefined): string {
  const ms = toMs(v);
  return ms === null ? "?" : tf.format(ms);
}

export function fmtNum(v: number | null | undefined, digits = 0, suffix = ""): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "?";
  return `${v.toLocaleString("fr-FR", { maximumFractionDigits: digits, minimumFractionDigits: digits })}${suffix}`;
}

export function fmtMb(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "?";
  return v >= 1024 ? `${fmtNum(v / 1024, 1)} Go` : `${fmtNum(v)} Mo`;
}

export function fmtDuration(s: number | null | undefined): string {
  if (s === null || s === undefined || !Number.isFinite(s)) return "?";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} j ${h} h`;
  if (h > 0) return m ? `${h} h ${m} min` : `${h} h`;
  return `${m} min`;
}

export const STATE_LABEL: Record<State, string> = {
  ok: "Tout va bien",
  warn: "À surveiller",
  error: "En panne",
  unknown: "État inconnu",
};

export const AGENT_STATE_LABEL: Record<AgentState, string> = {
  working: "Au travail",
  idle: "Disponible",
  sleeping: "En sommeil",
  error: "En erreur",
  unknown: "État inconnu",
};

export const ROLE_LABEL: Record<AgentRole, string> = {
  maitre: "Maître",
  cadre: "Cadre",
  equipe: "Équipe",
  perso: "Perso",
  systeme: "Système",
};

const ORIGINS: Record<string, string> = {
  telegram: "Telegram",
  cockpit: "Cockpit",
  web: "Cockpit",
  // Conversations ouvertes par le chat du cockpit ou l'écran natif (canal JSON-RPC de Hermes).
  tui: "Cockpit",
  dashboard: "Cockpit",
  cli: "Terminal",
  cron: "Tâche planifiée",
  api: "API",
  kanban: "Kanban",
};

export function originLabel(src: string | null | undefined): string {
  if (!src) return "inconnue";
  return ORIGINS[src.toLowerCase()] ?? src;
}

/** Lien vers un écran natif encapsulé dans le cockpit. */
export function nativeLink(cell: string, path: string): string {
  return `/native/${encodeURIComponent(cell)}?path=${encodeURIComponent(path)}`;
}

/** Chemin natif validé : doit commencer par un seul « / ». */
export function safeNativePath(p: string | null): string {
  if (!p || !p.startsWith("/") || p.startsWith("//") || p.includes("\\")) return "/";
  return p;
}

/** Page à rouvrir après la connexion : une page du cockpit, jamais un autre site (`//hôte`, `/\hôte`, `/<tabulation>/hôte`). */
export function safeNext(p: string | null, origin = window.location.origin): string {
  try {
    const u = new URL(p?.startsWith("/") ? p : "/", origin);
    return u.origin !== origin || /^\/(\/|login|enroll)/.test(u.pathname) ? "/" : u.pathname + u.search + u.hash;
  } catch {
    return "/";
  }
}

export function cx(...c: Array<string | false | null | undefined>): string {
  return c.filter(Boolean).join(" ");
}

/** Pseudo-aléatoire déterministe dans [0, 1[ (mulberry32) : décor stable d'un rendu à l'autre. */
export function seeded(n: number): number {
  let t = (n + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
