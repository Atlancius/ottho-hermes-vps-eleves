import type { CellId } from "./config";
import { allCellMeta, cellApi, cellApiCached, cellIds, knownCell } from "./cells";
import { enabled } from "./features";
import { hostdCached } from "./hostd";
import { paperclipAgents } from "./paperclip";

export type State = "ok" | "warn" | "error" | "unknown";
export type AgentState = "working" | "idle" | "sleeping" | "error" | "unknown";
export type Anomaly = { id: string; severity: "error" | "warn"; title: string; detail: string; source: string; link: string; ts: number };

type OrgAgent = {
  id: string; kind: "hermes" | "paperclip"; cell?: CellId; profile?: string; paperclip_id?: string;
  role: string; name: string; status: "active" | "sleeping"; reports_to: string | null; bot: boolean; chat: boolean; note?: string;
};
type Org = { version: number; cells: Record<string, { label: string; color: string }>; agents: OrgAgent[]; teams: Array<{ id: string; lead: string; members: string[] }> };

type NativeSession = { id: string; source?: string; title?: string | null; display_name?: string | null; started_at?: number; ended_at?: number | null; last_activity_at?: number | null; message_count?: number };
type NativeStatus = { gateway_running?: boolean; gateway_state?: string; gateway_platforms?: Record<string, { state?: string; needs_attention?: boolean; error_message?: string | null }>; active_sessions?: number; version?: string };

const sec = (v: unknown) => (typeof v === "number" ? Math.round(v * 1000) : null);

// ---------- Organisation ----------

export async function loadOrg(): Promise<{ org: Org | null; sha256: string | null; asOf: number }> {
  const r = await hostdCached<{ org: Org; sha256: string }>("org_read", 10_000);
  return r.ok ? { org: r.data.org, sha256: r.data.sha256, asOf: Date.now() } : { org: null, sha256: null, asOf: Date.now() };
}

export async function sessionsOf(cellId: CellId, profile: string, limit = 20) {
  const r = await cellApiCached<{ sessions: NativeSession[] }>(cellId, `/api/sessions?profile=${encodeURIComponent(profile)}&limit=${limit}`, 10_000);
  if (!r.ok || !r.data) return null;
  return r.data.sessions.map((s) => ({
    id: s.id, source: s.source ?? "inconnu", title: s.title ?? s.display_name ?? null,
    lastActivityAt: sec(s.last_activity_at) ?? sec(s.ended_at) ?? sec(s.started_at),
    messageCount: s.message_count ?? 0, ended: !!s.ended_at,
  }));
}

async function statusOf(cellId: CellId) {
  return cellApiCached<NativeStatus>(cellId, "/api/status", 10_000);
}

type HostdActivity = { asOf: number; agents: Record<string, { state?: string; lastActivityAt?: number | null; currentTask?: { id: string; title: string } | null }> };
const ACT_STATES: readonly AgentState[] = ["working", "idle", "sleeping", "error", "unknown"];

/** Activité temps réel lue par cockpit-hostd (sessions + kanban de chaque profil) : même source que le QG. */
async function activityNow(): Promise<HostdActivity | null> {
  const r = await hostdCached<HostdActivity>("activity_now", 3_000);
  return r.ok && r.data && typeof r.data === "object" && r.data.agents ? r.data : null;
}

async function liveOf(a: OrgAgent, pcAgents: Awaited<ReturnType<typeof paperclipAgents>>, act: HostdActivity | null = null): Promise<{ state: AgentState; lastActivityAt: number | null; source: string; asOf: number; task?: string | null }> {
  const asOf = Date.now();
  if (a.status === "sleeping") return { state: "sleeping", lastActivityAt: null, source: "organisation.yaml", asOf };
  if (a.kind === "paperclip") {
    const p = pcAgents?.find((x) => x.id === a.paperclip_id);
    if (!p) return { state: "unknown", lastActivityAt: null, source: "paperclip", asOf };
    const st = (p.status ?? "").toLowerCase();
    const state: AgentState = st === "running" ? "working" : st === "error" || st === "failed" ? "error" : st === "paused" ? "sleeping" : st ? "idle" : "unknown";
    return { state, lastActivityAt: p.lastHeartbeatAt, source: "paperclip /org", asOf };
  }
  if (!a.cell || !a.profile || !knownCell(a.cell)) return { state: "unknown", lastActivityAt: null, source: "aucune source", asOf };
  // Source principale : l'activité hostd (sessions de travail kanban, sous-agents et dialogues compris).
  const h = act?.agents[`${a.cell}/${a.profile}`];
  if (h && typeof h.state === "string" && (ACT_STATES as readonly string[]).includes(h.state)) {
    const st = await statusOf(a.cell);
    if (st.ok && st.data?.gateway_running === false) return { state: "error", lastActivityAt: h.lastActivityAt ?? null, source: "gateway arrêtée", asOf };
    return { state: h.state as AgentState, lastActivityAt: h.lastActivityAt ?? null, source: "activité (sessions + kanban)", asOf: act!.asOf || asOf, task: h.currentTask?.title ?? null };
  }
  // Repli : tableau de bord natif de la cellule (5 dernières sessions).
  const [st, ss] = await Promise.all([statusOf(a.cell), sessionsOf(a.cell, a.profile, 5)]);
  if (!st.ok || !ss) return { state: "unknown", lastActivityAt: null, source: `dashboard ${a.cell} injoignable`, asOf };
  if (st.data?.gateway_running === false) return { state: "error", lastActivityAt: null, source: "gateway arrêtée", asOf };
  const last = ss.map((s) => s.lastActivityAt ?? 0).reduce((m, v) => Math.max(m, v), 0) || null;
  const busy = ss.some((s) => !s.ended && s.lastActivityAt && asOf - s.lastActivityAt < 120_000);
  return { state: busy ? "working" : "idle", lastActivityAt: last, source: "sessions (last_activity_at)", asOf };
}

let orgCache: { at: number; v: Awaited<ReturnType<typeof computeOrg>> } | null = null;
export function resetOrgCache() { orgCache = null; }
export async function orgWithLive() {
  // 5 s : les états suivent l'activité réelle (le QG, lui, suit le flux SSE toutes les 4 s).
  if (orgCache && Date.now() - orgCache.at < 5_000) return orgCache.v;
  const v = await computeOrg();
  orgCache = { at: Date.now(), v };
  return v;
}

async function computeOrg() {
  const { org, asOf } = await loadOrg();
  if (!org) return null;
  const [pc, act] = await Promise.all([enabled("paperclip") ? paperclipAgents() : Promise.resolve(null), activityNow()]);
  const agents = await Promise.all(org.agents.map(async (a) => ({ ...a, live: await liveOf(a, pc, act) })));
  // Écarts : profils réels absents de l'organisation, ou l'inverse.
  const gaps: Array<{ kind: "missing_in_org" | "missing_profile"; cell: string; profile: string }> = [];
  for (const cid of cellIds()) {
    const r = await cellApiCached<{ profiles: Array<{ name: string }> }>(cid, "/api/profiles", 30_000);
    if (!r.ok || !r.data) continue;
    const real = new Set(r.data.profiles.map((p) => p.name));
    const declared = new Set(org.agents.filter((a) => a.kind === "hermes" && a.cell === cid).map((a) => a.profile!));
    for (const p of real) if (!declared.has(p)) gaps.push({ kind: "missing_in_org", cell: cid, profile: p });
    for (const p of declared) if (!real.has(p)) gaps.push({ kind: "missing_profile", cell: cid, profile: p });
  }
  // Cellules : celles de cells.json (libellé et couleur : cells.json, sinon organisation.yaml, sinon défauts).
  const cells = Object.fromEntries(allCellMeta(org.cells).map((m) => [m.id, { label: m.label, color: m.color }]));
  const maitre = agents.find((a) => a.role === "maitre")?.id ?? null;
  return { cells, teams: org.teams ?? [], agents, gaps, maitre, asOf };
}

// ---------- Vue d'ensemble ----------

type Health = { cpuPct: number; memTotalMb: number; memAvailableMb: number; swapUsedMb: number; load1: number; load5: number; load15: number; diskPct: number; stealPct: number; uptimeS: number; asOf: number };
type Container = { name: string; status: string; health: string | null; image: string; cpuPct: number | null; memMb: number | null; memLimitMb: number | null };
export async function overview() {
  const now = Date.now();
  const anomalies: Anomaly[] = [];
  const add = (a: Omit<Anomaly, "ts"> & { ts?: number }) => anomalies.push({ ts: now, ...a });

  const [h, ctr, org] = await Promise.all([hostdCached<Health>("health", 5_000), hostdCached<Container[]>("containers", 10_000), orgWithLive()]);
  const metas = allCellMeta(org?.cells);
  const watched = new Set([...metas.map((m) => m.container), "traefik", "cockpit-gateway"]);

  let host: Record<string, unknown> = { status: "unknown" as State, summary: "Démon hôte injoignable : état du serveur inconnu.", asOf: null };
  if (h.ok) {
    const d = h.data;
    let status: State = "ok"; const notes: string[] = [];
    if (d.memAvailableMb < 800) { status = "warn"; notes.push(`RAM disponible basse (${d.memAvailableMb} Mo)`); }
    if (d.diskPct > 85) { status = "warn"; notes.push(`disque à ${d.diskPct} %`); }
    if (d.load5 > 4) { status = "warn"; notes.push(`charge élevée (${d.load5.toFixed(1)})`); }
    if (d.stealPct > 25) { status = "warn"; notes.push(`CPU bridé par l'hébergeur (steal ${d.stealPct.toFixed(0)} %)`); }
    host = { status, summary: notes.length ? notes.join(", ") : `Serveur en forme : charge ${d.load5.toFixed(1)}, ${d.memAvailableMb} Mo libres, disque ${d.diskPct} %.`, ...d };
    for (const n of notes) add({ id: `host:${n.split(" ")[0]}`, severity: "warn", title: "Serveur", detail: n, source: "cockpit-hostd health", link: "/serveur" });
  } else {
    add({ id: "hostd:down", severity: "warn", title: "Démon hôte injoignable", detail: "cockpit-hostd ne répond pas : santé du serveur inconnue.", source: "cockpit-gateway", link: "/serveur" });
  }

  if (ctr.ok) {
    for (const c of ctr.data) {
      const st = c.status.toLowerCase();
      const down = !(st === "running" || st.startsWith("up"));
      if (c.health === "unhealthy" || (down && (watched.has(c.name) || (enabled("paperclip") && /^paperclip/.test(c.name))))) {
        add({ id: `ctr:${c.name}`, severity: "error", title: `Conteneur ${c.name}`, detail: `${c.status}${c.health ? ` (${c.health})` : ""}`, source: "docker ps", link: "/serveur" });
      }
    }
  }

  const cells = await Promise.all(metas.map(async (m) => {
    const id = m.id;
    const meta = { label: m.label, color: m.color };
    const st = await statusOf(id);
    const prof = await cellApiCached<{ profiles: unknown[] }>(id, "/api/profiles", 30_000);
    if (!st.ok || !st.data) {
      add({ id: `cell:${id}:dash`, severity: "error", title: `Cellule ${meta.label}`, detail: "Dashboard natif injoignable.", source: `dashboard ${id}`, link: `/native/${id}?path=/` });
      return { id, ...meta, status: "error" as State, summary: "Dashboard injoignable.", asOf: now, dashboard: { ok: false, latencyMs: st.ms }, agents: 0 };
    }
    const d = st.data; let status: State = "ok"; const notes: string[] = [];
    if (d.gateway_running === false) { status = "error"; notes.push("gateway arrêtée"); }
    for (const [plat, ps] of Object.entries(d.gateway_platforms ?? {})) {
      if (ps.needs_attention) { if (status === "ok") status = "warn"; notes.push(`${plat} : ${ps.state ?? "?"}`); }
    }
    for (const n of notes) add({ id: `cell:${id}:${n}`, severity: status === "error" ? "error" : "warn", title: `Cellule ${meta.label}`, detail: n, source: `/api/status ${id}`, link: `/native/${id}?path=/` });
    return { id, ...meta, status, summary: notes.length ? notes.join(", ") : `Gateway active, ${d.active_sessions ?? 0} session(s) active(s).`, asOf: now,
      dashboard: { ok: true, latencyMs: st.ms }, agents: prof.data?.profiles?.length ?? 0 };
  }));

  if (!org) add({ id: "org:missing", severity: "error", title: "Organisation illisible", detail: "organisation.yaml absent ou invalide : corrige le fichier sur le serveur.", source: "cockpit-hostd org_read", link: "/agents" });
  for (const g of org?.gaps ?? []) {
    add({ id: `org:${g.kind}:${g.cell}:${g.profile}`, severity: "warn", title: "Écart d'organisation",
      detail: g.kind === "missing_in_org" ? `Le profil ${g.profile} (${g.cell}) existe mais n'est pas dans organisation.yaml.` : `${g.profile} (${g.cell}) est déclaré mais le profil n'existe pas.`,
      source: "organisation.yaml ↔ /api/profiles", link: "/agents" });
  }
  for (const a of org?.agents ?? []) {
    if (a.live.state === "error") add({ id: `agent:${a.id}:error`, severity: "error", title: `Agent ${a.name}`, detail: `En erreur (${a.live.source}).`, source: a.live.source, link: `/agents/${a.id}` });
  }

  const pc = enabled("paperclip") ? await paperclipAgents() : null;
  const paperclip = !enabled("paperclip") ? null : pc === null
    ? { status: "unknown" as State, summary: "Paperclip non relié ou injoignable.", asOf: null }
    : { status: (pc.some((a) => /error|failed/i.test(a.status ?? "")) ? "warn" : "ok") as State, summary: `${pc.length} agent(s) Paperclip.`, asOf: now };

  anomalies.sort((a, b) => (a.severity === b.severity ? b.ts - a.ts : a.severity === "error" ? -1 : 1));
  const first = anomalies[0];
  return {
    generatedAt: now, host, cells, paperclip, anomalies,
    nextStep: first ? { title: first.title, detail: first.detail, link: first.link } : null,
  };
}

export async function agentMessages(cellId: CellId, profile: string, sid: string) {
  const r = await cellApi<{ messages?: Array<{ id: number | string; role: string; content: unknown; timestamp?: number }> }>(
    cellId, `/api/sessions/${encodeURIComponent(sid)}/messages?profile=${encodeURIComponent(profile)}`);
  if (!r.ok || !r.data) return null;
  return (r.data.messages ?? []).map((m) => ({
    id: m.id, role: m.role, content: typeof m.content === "string" ? m.content : JSON.stringify(m.content), ts: sec(m.timestamp), origin: null,
  }));
}
