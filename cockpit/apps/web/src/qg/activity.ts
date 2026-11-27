// Activité en temps réel du QG : GET /api/activity et flux SSE GET /api/activity/stream (événement « activity »).
// Format (gateway) :
//   {asOf, agents: {"<cell>/<profile>": {state, since, activeSessions, lastActivityAt, currentTask: {id, title}|null}},
//    links: [{id, from, to, kind: "kanban"|"delegate"|"peer"|"cron", title, status, since, live}],
//    feed: [{ts, cell, actor, target, kind, text}]}
// Toute entrée est une donnée externe : validée champ par champ, le reste est ignoré.
// Les identifiants "<cell>/<profile>" sont traduits en identifiants d'agents de /api/org.

import { useEffect, useRef, useState } from "react";
import { api, ApiError, mockActive } from "../api";
import type { Agent, AgentState, Org } from "../types";
import { toMs } from "../util";

export type LinkKind = "kanban" | "delegate" | "peer" | "cron";

export type RawActivity = {
  asOf: number;
  agents: Record<string, { state: AgentState | null; since: number | null; activeSessions: number; lastActivityAt: number | null; currentTask: { id: string; title: string } | null }>;
  links: Array<{ id: string; from: string; to: string; kind: LinkKind; title: string; status: string; since: number | null; live: boolean }>;
  feed: Array<{ ts: number; cell: string; actor: string; target: string; kind: string; text: string }>;
};

/** Activité traduite en identifiants d'agents. */
export type LiveLink = {
  id: string;
  from: string;
  /** Agent destinataire, ou null pour un sous-agent temporaire (délégation). */
  to: string | null;
  toLabel: string;
  kind: LinkKind;
  title: string;
  status: string;
  since: number | null;
};

export type LiveActivity = {
  asOf: number;
  demo: boolean;
  agents: Record<string, { state: AgentState | null; task: string | null; lastActivityAt: number | null }>;
  links: LiveLink[];
  feed: Array<{ ts: number; cell: string; text: string; kind: string }>;
};

const STATES: readonly AgentState[] = ["working", "idle", "sleeping", "error", "unknown"];
const KINDS: readonly LinkKind[] = ["kanban", "delegate", "peer", "cron"];
const MAX_LINKS = 60;
const MAX_FEED = 30;

const str = (v: unknown, max = 200): string | null => (typeof v === "string" && v.length > 0 ? v.slice(0, max) : null);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Validation défensive du format du gateway. Renvoie null si l'enveloppe est illisible. */
export function parseActivity(input: unknown): RawActivity | null {
  if (!isObj(input)) return null;
  const asOf = toMs(typeof input.asOf === "number" || typeof input.asOf === "string" ? input.asOf : null);
  if (asOf === null) return null;
  const agents: RawActivity["agents"] = {};
  if (isObj(input.agents)) {
    for (const [k, v] of Object.entries(input.agents).slice(0, 200)) {
      if (!isObj(v)) continue;
      const task = isObj(v.currentTask) ? { id: str(v.currentTask.id, 80) ?? "", title: str(v.currentTask.title) ?? "" } : null;
      agents[k.slice(0, 120)] = {
        state: typeof v.state === "string" && (STATES as readonly string[]).includes(v.state) ? (v.state as AgentState) : null,
        since: toMs(typeof v.since === "number" || typeof v.since === "string" ? v.since : null),
        activeSessions: typeof v.activeSessions === "number" && Number.isFinite(v.activeSessions) ? v.activeSessions : 0,
        lastActivityAt: toMs(typeof v.lastActivityAt === "number" || typeof v.lastActivityAt === "string" ? v.lastActivityAt : null),
        currentTask: task && task.title ? task : null,
      };
    }
  }
  const links: RawActivity["links"] = [];
  if (Array.isArray(input.links)) {
    for (const l of input.links.slice(0, MAX_LINKS)) {
      if (!isObj(l)) continue;
      const id = str(l.id, 120);
      const from = str(l.from, 120);
      const to = str(l.to, 120);
      const kind = typeof l.kind === "string" && (KINDS as readonly string[]).includes(l.kind) ? (l.kind as LinkKind) : null;
      if (!id || !from || !to || !kind) continue;
      links.push({ id, from, to, kind, title: str(l.title) ?? "", status: str(l.status, 40) ?? "", since: toMs(typeof l.since === "number" || typeof l.since === "string" ? l.since : null), live: l.live === true });
    }
  }
  const feed: RawActivity["feed"] = [];
  if (Array.isArray(input.feed)) {
    for (const f of input.feed.slice(0, MAX_FEED)) {
      if (!isObj(f)) continue;
      const ts = toMs(typeof f.ts === "number" || typeof f.ts === "string" ? f.ts : null);
      const text = str(f.text, 240);
      if (ts === null || !text) continue;
      feed.push({ ts, cell: str(f.cell, 40) ?? "", actor: str(f.actor, 120) ?? "", target: str(f.target, 120) ?? "", kind: str(f.kind, 40) ?? "", text });
    }
  }
  return { asOf, agents, links, feed };
}

/** Index "<cell>/<profile>" (et variantes Paperclip) → identifiant d'agent. */
export function agentKeyIndex(agents: Agent[]): Map<string, string> {
  const idx = new Map<string, string>();
  for (const a of agents) {
    idx.set(a.id, a.id);
    if (a.cell && a.profile) idx.set(`${a.cell}/${a.profile}`, a.id);
    if (a.kind === "paperclip") {
      idx.set(`paperclip/${a.id}`, a.id);
      if (a.paperclip_id) idx.set(`paperclip/${a.paperclip_id}`, a.id);
    }
  }
  return idx;
}

export function resolveActivity(raw: RawActivity, org: Org | undefined, demo = false): LiveActivity {
  const idx = agentKeyIndex(org?.agents ?? []);
  const agents: LiveActivity["agents"] = {};
  for (const [k, v] of Object.entries(raw.agents)) {
    const id = idx.get(k);
    if (id) agents[id] = { state: v.state, task: v.currentTask?.title ?? null, lastActivityAt: v.lastActivityAt };
  }
  const links: LiveLink[] = [];
  for (const l of raw.links) {
    if (!l.live) continue;
    const from = idx.get(l.from);
    if (!from) continue;
    const to = idx.get(l.to) ?? null;
    // Destinataire inconnu de l'organisation : seul un sous-agent temporaire (délégation) a un sens.
    if (!to && l.kind !== "delegate") continue;
    if (to === from) continue;
    links.push({ id: l.id, from, to, toLabel: l.to.split("/").pop() ?? l.to, kind: l.kind, title: l.title, status: l.status, since: l.since });
  }
  return { asOf: raw.asOf, demo, agents, links, feed: raw.feed.map((f) => ({ ts: f.ts, cell: f.cell, text: f.text, kind: f.kind })) };
}

// ---------------------------------------------------------------------------
// Abonnement : SSE d'abord, sinon interrogation toutes les 5 s, en pause onglet masqué.
// ---------------------------------------------------------------------------

export type ActivityStatus = "live" | "polling" | "unavailable" | "demo" | "connecting";

export function useActivityFeed(enabled: boolean): { raw: RawActivity | null; status: ActivityStatus } {
  const [raw, setRaw] = useState<RawActivity | null>(null);
  const [status, setStatus] = useState<ActivityStatus>("connecting");
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    if (!enabled || mockActive) {
      setStatus(mockActive ? "demo" : "unavailable");
      return;
    }
    let es: EventSource | null = null;
    let poll: number | undefined;
    let stopped = false;

    const accept = (data: unknown) => {
      const parsed = parseActivity(data);
      if (parsed && alive.current) setRaw(parsed);
      return !!parsed;
    };
    const pollOnce = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const d = await api<unknown>("/api/activity");
        if (accept(d)) setStatus("polling");
      } catch (e) {
        if (e instanceof ApiError && e.notAvailable) {
          setStatus("unavailable");
          if (poll !== undefined) window.clearInterval(poll);
          poll = undefined;
        }
      }
    };
    const startPolling = () => {
      if (stopped || poll !== undefined) return;
      void pollOnce();
      poll = window.setInterval(() => void pollOnce(), 5000);
    };
    const openStream = () => {
      if (stopped || typeof EventSource === "undefined") return startPolling();
      es = new EventSource("/api/activity/stream", { withCredentials: true });
      es.addEventListener("activity", (ev) => {
        try {
          if (accept(JSON.parse((ev as MessageEvent<string>).data))) setStatus("live");
        } catch {
          /* message illisible : ignoré */
        }
      });
      es.onerror = () => {
        // Flux indisponible (404, coupure) : repli sur l'interrogation périodique.
        es?.close();
        es = null;
        startPolling();
      };
    };
    const onVis = () => {
      if (document.visibilityState === "hidden") {
        es?.close();
        es = null;
      } else if (!es && poll === undefined) openStream();
    };
    openStream();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      alive.current = false;
      stopped = true;
      es?.close();
      if (poll !== undefined) window.clearInterval(poll);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [enabled]);

  return { raw, status };
}
