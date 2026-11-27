// Modèle de vue du QG : traduit l'organisation (GET /api/org) en robots à afficher.
// Lecture seule : rien ici ne modifie l'organisation.

import { CELL_PALETTE, getCells } from "../cells";
import type { Agent, AgentState, Org, Team } from "../types";
import { toMs } from "../util";
import { ATELIER_COLOR, ATELIER_NAME, ATELIER_ZONE, FELT_VARIANTS, OTHER_COLOR, OTHER_NAME, OTHER_SHELL, OTHER_ZONE, STALE_AFTER_MS, type FeltVariant } from "./constants";
import type { ZoneSpec } from "./layout";

export type SoftVariant = "s01" | "s02" | "s03";
export type RobotKind = SoftVariant | FeltVariant["id"];

export type AgentView = {
  id: string;
  name: string;
  kind: Agent["kind"];
  role: Agent["role"];
  /** Zone du QG : identifiant d'une cellule connue, ATELIER_ZONE (Paperclip) ou OTHER_ZONE. */
  zone: string;
  family: "soft" | "felt";
  variant: RobotKind;
  /** Couleur de coque (Soft 3D) ou de feutrine (Paperclip). */
  color: string;
  felt: FeltVariant | null;
  state: AgentState;
  /** Profil désactivé dans l'organisation (status: sleeping). */
  orgSleeping: boolean;
  lastActivityAt: number | null;
  asOf: number | null;
  source: string;
  /** Tâche en cours (flux d'activité), affichée au survol. */
  task: string | null;
};

const AGENT_STATES: readonly AgentState[] = ["working", "idle", "sleeping", "error", "unknown"];

function isAgentState(v: unknown): v is AgentState {
  return typeof v === "string" && (AGENT_STATES as readonly string[]).includes(v);
}

export type CellSpec = { id: string; label: string; color: string };

/**
 * Cellules affichées, dans l'ordre du registre (cells.ts) ; puis celles que l'organisation déclare en plus
 * (registre pas encore relu), avec leur couleur ou, à défaut, celle de la palette.
 */
export function qgCells(org: Org | undefined): CellSpec[] {
  const out: CellSpec[] = getCells().map((c) => ({ id: c.id, label: c.label, color: c.color }));
  const seen = new Set(out.map((c) => c.id));
  for (const [id, c] of Object.entries(org?.cells ?? {})) {
    if (seen.has(id)) continue;
    seen.add(id);
    const color = /^#[0-9A-Fa-f]{6}$/.test(c?.color ?? "") ? c.color : CELL_PALETTE[out.length % CELL_PALETTE.length];
    out.push({ id, label: c?.label || id.toUpperCase(), color });
  }
  return out;
}

/**
 * État affiché : toujours issu de live.state et live.asOf.
 * - asOf absent, illisible ou de plus de 5 min → « unknown » ;
 * - état hors contrat → « unknown » ;
 * - API en échec (forceUnknown) → « unknown » ;
 * - profil désactivé dans l'organisation (status: sleeping) → « sleeping ».
 */
export function effectiveState(a: Agent, now: number, forceUnknown = false): AgentState {
  if (a.status === "sleeping") return "sleeping";
  if (forceUnknown || !a.live) return "unknown";
  const asOf = toMs(a.live.asOf);
  if (asOf === null || now - asOf > STALE_AFTER_MS) return "unknown";
  return isAgentState(a.live.state) ? a.live.state : "unknown";
}

function softVariant(role: Agent["role"]): SoftVariant {
  if (role === "maitre") return "s01";
  if (role === "cadre" || role === "systeme") return "s02";
  return "s03";
}

export function buildViews(org: Org | undefined, now: number, forceUnknown: boolean): AgentView[] {
  if (!org) return [];
  const cells = new Map(qgCells(org).map((c) => [c.id, c]));
  let paperclipIndex = 0;
  return org.agents.map((a): AgentView => {
    const asOf = toMs(a.live?.asOf ?? null);
    const lastActivityAt = toMs(a.live?.lastActivityAt ?? null);
    const base = {
      id: a.id,
      name: a.name,
      kind: a.kind,
      role: a.role,
      state: effectiveState(a, now, forceUnknown),
      orgSleeping: a.status === "sleeping",
      lastActivityAt,
      asOf,
      source: a.live?.source ?? "inconnue",
      task: null,
    };
    if (a.kind === "paperclip") {
      const felt = FELT_VARIANTS[paperclipIndex % FELT_VARIANTS.length];
      paperclipIndex++;
      return { ...base, zone: ATELIER_ZONE, family: "felt", variant: felt.id, color: felt.body, felt };
    }
    const cell = a.cell ? cells.get(a.cell) : undefined;
    return { ...base, zone: cell?.id ?? OTHER_ZONE, family: "soft", variant: softVariant(a.role), color: cell?.color ?? OTHER_SHELL, felt: null };
  });
}

/**
 * Zones du QG : une par cellule (même vide), « hors cellule » si des agents Hermes n'en ont pas,
 * atelier Paperclip si la fonction est active ou si des agents Paperclip existent.
 * Une cellule peuplée uniquement d'agents personnels (rôle « perso ») devient un coin salon.
 */
export function buildZones(org: Org | undefined, views: AgentView[], paperclip: boolean): ZoneSpec[] {
  const zones: ZoneSpec[] = qgCells(org).map((c) => {
    const members = views.filter((v) => v.zone === c.id);
    const lounge = members.length > 0 && members.every((v) => v.role === "perso");
    return { id: c.id, label: c.label.toUpperCase(), color: c.color, style: lounge ? "lounge" : "office" };
  });
  if (views.some((v) => v.zone === OTHER_ZONE)) zones.push({ id: OTHER_ZONE, label: OTHER_NAME, color: OTHER_COLOR, style: "office" });
  if (paperclip || views.some((v) => v.zone === ATELIER_ZONE)) zones.push({ id: ATELIER_ZONE, label: ATELIER_NAME, color: ATELIER_COLOR, style: "atelier" });
  return zones;
}

/** Clé de structure : change seulement si la disposition du QG doit être recalculée. */
export function layoutKey(views: AgentView[], teams: Team[], zones: ZoneSpec[]): string {
  const a = views.map((v) => `${v.id}:${v.zone}:${v.role}`).join("|");
  const t = teams.map((x) => `${x.id}>${x.lead}:${x.members.join(",")}`).join("|");
  const z = zones.map((x) => `${x.id}:${x.style}:${x.label}:${x.color}`).join("|");
  return `${a}#${t}#${z}`;
}

/** Clé visuelle d'un robot : il est reconstruit quand elle change. */
export function visualKey(v: AgentView): string {
  return `${v.variant}:${v.color}:${v.state}`;
}

/**
 * Superpose l'activité temps réel (plus fraîche que /api/org) aux robots : état et tâche en cours.
 * Mêmes règles d'honnêteté : activité de plus de 5 min ignorée, profil désactivé toujours en sommeil.
 */
export function applyActivity(views: AgentView[], activity: { asOf: number; agents: Record<string, { state: AgentState | null; task: string | null; lastActivityAt: number | null }> } | null, now: number): AgentView[] {
  if (!activity || now - activity.asOf > STALE_AFTER_MS) return views;
  return views.map((v) => {
    const a = activity.agents[v.id];
    if (!a || v.orgSleeping) return v;
    const fresher = v.asOf === null || activity.asOf >= v.asOf;
    return {
      ...v,
      state: fresher && a.state ? a.state : v.state,
      task: a.task,
      asOf: fresher ? activity.asOf : v.asOf,
      lastActivityAt: a.lastActivityAt ?? v.lastActivityAt,
    };
  });
}
