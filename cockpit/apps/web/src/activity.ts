// Fil d'activité en direct : SSE GET /api/activity/stream, événement « activity »
// → { feed: [{ ts, cell, actor, target, kind, text }], links: [...] }.
// Reconnexion automatique (EventSource) ; en mode démo, flux simulé localement.

import { useEffect, useState } from "react";
import { mockActive } from "./api";
import { serverNow } from "./clock";

export type ActivityItem = { ts: number | string; cell: string | null; actor: string | null; target: string | null; kind: string; text: string };
export type ActivityLink = { from?: string; to?: string; actor?: string; target?: string; kind?: string; since?: number | string; cell?: string | null };
export type AgentPulse = { state?: string; lastActivityAt?: number | null; currentTask?: string | null };
export type ActivityState = { feed: ActivityItem[]; links: ActivityLink[]; agents: Record<string, AgentPulse>; received: boolean; status: "connecting" | "live" | "down" };

const MAX = 40;

function merge(prev: ActivityItem[], next: ActivityItem[]): ActivityItem[] {
  const seen = new Set<string>();
  const out: ActivityItem[] = [];
  for (const it of [...next, ...prev]) {
    const k = `${it.ts}|${it.actor}|${it.text}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(it);
  }
  const t = (x: ActivityItem) => (typeof x.ts === "number" ? x.ts : Date.parse(x.ts) || 0);
  return out.sort((a, b) => t(b) - t(a)).slice(0, MAX);
}

export function useActivity(enabled = true): ActivityState {
  const [state, setState] = useState<ActivityState>({ feed: [], links: [], agents: {}, received: false, status: "connecting" });

  useEffect(() => {
    if (!enabled) return;
    if (mockActive) {
      // Démo : fil simulé, construit sur l'organisation générée par mock.ts (chargé seulement en démo).
      let cancelled = false;
      let timer = 0;
      void import("./mock").then(({ demoActivityFeed }) => {
        if (cancelled) return;
        const { items, links } = demoActivityFeed();
        if (!items.length) {
          setState({ feed: [], agents: {}, received: true, links, status: "live" });
          return;
        }
        let i = 0;
        const t0 = serverNow();
        const first = Math.min(7, items.length);
        const initial = items.slice(0, first).map((d, k) => ({ ...d, ts: t0 - (k * 4 + 1) * 60_000 }));
        setState({ feed: initial, agents: {}, received: true, links, status: "live" });
        timer = window.setInterval(() => {
          const d = items[(first + i++) % items.length];
          setState((s) => ({ ...s, feed: merge(s.feed, [{ ...d, ts: serverNow() }]) }));
        }, 7_000);
      });
      return () => {
        cancelled = true;
        window.clearInterval(timer);
      };
    }
    let es: EventSource | null = null;
    try {
      es = new EventSource("/api/activity/stream", { withCredentials: true });
    } catch {
      setState((s) => ({ ...s, status: "down" }));
      return;
    }
    const onActivity = (ev: MessageEvent) => {
      try {
        const d = JSON.parse(String(ev.data)) as { feed?: ActivityItem[]; links?: ActivityLink[]; agents?: Record<string, AgentPulse> };
        setState((s) => ({
          feed: Array.isArray(d.feed) ? merge(s.feed, d.feed) : s.feed,
          links: Array.isArray(d.links) ? d.links : s.links,
          agents: d.agents && typeof d.agents === "object" ? d.agents : s.agents,
          received: true,
          status: "live",
        }));
      } catch {
        /* événement illisible ignoré */
      }
    };
    es.addEventListener("activity", onActivity as EventListener);
    es.onopen = () => setState((s) => ({ ...s, status: "live" }));
    es.onerror = () => setState((s) => ({ ...s, status: es && es.readyState === EventSource.CLOSED ? "down" : "connecting" }));
    return () => {
      es?.removeEventListener("activity", onActivity as EventListener);
      es?.close();
    };
  }, [enabled]);

  return state;
}
