// Mode démo : données fictives et neutres, conformes au contrat d'API v1.
// Chargé dynamiquement uniquement si le mode démo est actif (voir api.ts) ;
// il n'est jamais utilisé par défaut, ni sur le vrai domaine.
//
// Paramètres de démo (mémorisés pour l'onglet, comme ?mockslow) :
// - ?mockcells=N (1 à 8, 3 par défaut ; ?mockcells=0 efface) : nombre de cellules ;
// - ?mockfeatures=a,b,c (files,storage,paperclip,notify par défaut ; « none » = tout coupé ;
//   ?mockfeatures= efface) : fonctions activées.

import type { ActivityItem, ActivityLink } from "./activity";
import type { Agent, AgentDetail, AgentState, Alert, Anomaly, AuditEntry, AuthState, Container, Gap, Host, Org, Overview, SearchResult, Service, Session, Team } from "./types";
import { isRobotModel, type RobotModel } from "./appearance";
import { demoSlowMs, type Method } from "./api";
import { FEATURES, type Capabilities, type Feature } from "./capabilities";
import { CELL_PALETTE, type CellInfo } from "./cells";
import { initL6, pcAgents, pcIssues, pcRuns, PC_IDS, routeL6 } from "./mockL6";
import { noteServerDateHeader } from "./clock";
import { mockNow } from "./mockClock";
import { routeL7, type OrgHooks } from "./mockL7";

const MIN = 60_000;
const now = mockNow;

// --- Paramètres de démo -----------------------------------------------------------

/** Lit un paramètre d'URL et le mémorise pour l'onglet ; une valeur vide (ou `clear`) l'efface. */
function demoParam(name: string, key: string, clear?: string): string | null {
  const q = new URLSearchParams(window.location.search).get(name);
  try {
    if (q !== null) {
      if (q === "" || q === clear) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, q);
    }
    return sessionStorage.getItem(key);
  } catch {
    return q === "" || q === clear ? null : q;
  }
}

const CELL_IDS = ["admin", "business", "perso", "support", "studio", "labo", "veille", "archives"] as const;
const cellCount = Math.max(1, Math.min(8, Math.trunc(Number(demoParam("mockcells", "cockpit-mockcells", "0") ?? 3)) || 3));
const CELLS: CellInfo[] = CELL_IDS.slice(0, cellCount).map((id, i) => ({ id, label: id.toUpperCase(), color: CELL_PALETTE[i], container: `hermes-${id}` }));

/** Fonctions livrées dans cette édition : les autres restent toujours coupées. */
const AVAILABLE: readonly Feature[] = ["paperclip", "files", "storage", "notify"];
const FEATURE_SET: ReadonlySet<Feature> = (() => {
  const raw = (demoParam("mockfeatures", "cockpit-mockfeatures") ?? "files,storage,paperclip,notify").toLowerCase();
  if (raw.trim() === "none") return new Set<Feature>();
  return new Set(raw.split(",").map((s) => s.trim()).filter((s): s is Feature => (AVAILABLE as readonly string[]).includes(s)));
})();
const on = (f: Feature) => FEATURE_SET.has(f);
const CAPABILITIES = Object.fromEntries(FEATURES.map((f) => [f, on(f)])) as Capabilities;

/** Fonction dont dépend une route (même découpage que le gateway) ; null = route toujours servie. */
function featureOfPath(p: string): Feature | null {
  if (/^\/api\/(files|trash)(\/|$)/.test(p)) return "files";
  if (/^\/api\/(heavy|restic)(\/|$)/.test(p)) return "heavy";
  if (/^\/api\/host\/(backups|crons)(\/|$)/.test(p)) return "backups";
  const seg = p.split("/")[2] ?? "";
  return (FEATURES as readonly string[]).includes(seg) ? (seg as Feature) : null;
}

// --- Organisation générée à partir des cellules -------------------------------------

type OrgAgent = Omit<Agent, "live">;

const hasCell = (id: string) => CELLS.some((c) => c.id === id);
const FIRST = CELLS[0].id;
/** Deuxième cellule (ou la première s'il n'y en a qu'une) : celle de l'équipe Rédaction. */
const WORK = (CELLS[1] ?? CELLS[0]).id;
const pick = (...ids: string[]) => ids.find(hasCell) ?? FIRST;
const MAITRE = "maitre";

function hermes(id: string, cell: string, role: Agent["role"], name: string, reportsTo: string | null, extra: Partial<OrgAgent> = {}): OrgAgent {
  return { id, kind: "hermes", cell, profile: id, role, name, status: "active", reports_to: reportsTo, bot: role === "maitre" || role === "cadre", chat: role !== "equipe" && role !== "systeme", ...extra };
}

function buildOrg(): { agents: OrgAgent[]; teams: Team[] } {
  const agents: OrgAgent[] = [hermes(MAITRE, FIRST, "maitre", "Maître", null)];
  const teams: Team[] = [];
  const cadre = (id: string, cell: string, name: string, extra?: Partial<OrgAgent>) => agents.push(hermes(id, cell, "cadre", name, MAITRE, extra));
  const team = (lead: string, cell: string, members: Array<[string, string]>) => {
    for (const [id, name] of members) agents.push(hermes(id, cell, "equipe", name, lead));
    teams.push({ id: `equipe-${lead}`, lead, members: members.map(([id]) => id) });
  };

  cadre("redaction", WORK, "Rédaction");
  team("redaction", WORK, [["redacteur", "Rédacteur"], ["relecteur", "Relecteur"]]);
  cadre("veille", pick("veille", "business"), "Veille");
  cadre("support-client", pick("support", "business"), "Support client");
  cadre("comptabilite", FIRST, "Comptabilité");
  cadre("planning", FIRST, "Planning", { status: "sleeping", note: "En pause : le planning de la semaine est bouclé." });
  if (hasCell("studio")) {
    cadre("studio-graphique", "studio", "Studio graphique");
    team("studio-graphique", "studio", [["illustrateur", "Illustrateur"]]);
  }
  if (hasCell("labo")) cadre("essais", "labo", "Essais");
  if (hasCell("archives")) cadre("archiviste", "archives", "Archiviste", { status: "sleeping", note: "Réveillé à la demande, une fois par mois." });
  if (hasCell("perso")) {
    agents.push(hermes("carnet", "perso", "perso", "Carnet", null, { bot: true }));
    agents.push(hermes("lectures", "perso", "perso", "Lectures", null));
  }
  if (on("paperclip")) {
    agents.push({ id: "prospection", kind: "paperclip", paperclip_id: PC_IDS.prospection, role: "cadre", name: "Prospection", status: "active", reports_to: MAITRE, bot: false, chat: true });
    agents.push({ id: "analyste", kind: "paperclip", paperclip_id: PC_IDS.analyste, role: "paperclip", name: "Analyste", status: "active", reports_to: MAITRE, bot: false, chat: false });
  }
  for (const c of CELLS) agents.push(hermes(`${c.id}-default`, c.id, "systeme", `${c.label} (racine)`, null, { profile: "default" }));
  return { agents, teams };
}

const { agents: ORG_AGENTS, teams: TEAMS } = buildOrg();

const GAPS: Gap[] = [{ kind: "missing_in_org", cell: WORK, profile: "brouillon-test" }];

/** États en direct, stables d'un rechargement à l'autre (agents absents : « idle »). */
const LIVE: Record<string, AgentState> = {
  maitre: "working",
  redaction: "working",
  redacteur: "working",
  relecteur: "idle",
  veille: "error",
  "support-client": "working",
  comptabilite: "idle",
  planning: "sleeping",
  "studio-graphique": "working",
  illustrateur: "idle",
  essais: "idle",
  archiviste: "sleeping",
  carnet: "idle",
  lectures: "idle",
  prospection: "working",
  analyste: "idle",
};
const liveState = (id: string): AgentState => LIVE[id] ?? "idle";

function withLive(a: OrgAgent, i: number): Agent {
  const state = liveState(a.id);
  const t = now();
  return {
    ...a,
    live: {
      state,
      lastActivityAt: state === "unknown" ? null : t - (i * 7 + 2) * MIN,
      source: a.kind === "paperclip" ? "paperclip-api" : `state.db (${a.cell})`,
      asOf: t - 20_000,
    },
  };
}

function agents(): Agent[] {
  return ORG_AGENTS.map(withLive);
}

const agentName = (id: string) => ORG_AGENTS.find((a) => a.id === id)?.name ?? id;

const SESSION_TITLES = [
  "Point du matin",
  "Relecture du brouillon de la newsletter",
  "Synthèse de la veille du jour",
  "Correction d'un lien cassé",
  "Classement des demandes entrantes",
  "Préparation du planning de la semaine",
];
const SOURCES = ["telegram", "cockpit", "cli", "cron", "telegram"];

function sessionsFor(id: string): Session[] {
  const a = ORG_AGENTS.find((x) => x.id === id);
  if (!a || a.status === "sleeping") return [];
  const n = (id.length % 4) + 2;
  const t = now();
  return Array.from({ length: n }, (_, i) => ({
    id: `${id.slice(0, 6)}-${(1000 + i * 37).toString(36)}`,
    source: SOURCES[(i + id.length) % SOURCES.length],
    title: i === n - 1 ? null : SESSION_TITLES[(i + id.length) % SESSION_TITLES.length],
    lastActivityAt: t - (i * 95 + 4) * MIN,
    messageCount: 4 + ((i * 7 + id.length) % 40),
    ended: i > 0,
  }));
}

// --- Fil d'activité de l'accueil (activity.ts) ---------------------------------------

/** Fil de démonstration de l'accueil : n'emploie que des agents de l'organisation générée. */
export function demoActivityFeed(): { items: Array<Omit<ActivityItem, "ts">>; links: ActivityLink[] } {
  const exists = (id: string) => ORG_AGENTS.some((a) => a.id === id);
  const cellOf = (id: string) => ORG_AGENTS.find((a) => a.id === id)?.cell ?? null;
  const all: Array<Omit<ActivityItem, "ts" | "cell">> = [
    { actor: MAITRE, target: "redaction", kind: "delegation", text: "confie le brouillon de la newsletter à Rédaction" },
    { actor: "redaction", target: "redacteur", kind: "delegation", text: "demande une deuxième version de l'introduction" },
    { actor: "redacteur", target: null, kind: "tool", text: "rédige la section « Nouveautés du mois » (révision 2)" },
    { actor: "relecteur", target: "redaction", kind: "review", text: "relit le brouillon : deux phrases à raccourcir" },
    { actor: MAITRE, target: "veille", kind: "delegation", text: "confie la veille du jour à Veille" },
    { actor: "support-client", target: null, kind: "message", text: "trie 12 demandes entrantes, 2 à valider" },
    { actor: "comptabilite", target: null, kind: "check", text: "rapproche les factures de la semaine : rien d'anormal" },
    { actor: "veille", target: null, kind: "error", text: "échec de l'appel au modèle (quota dépassé)" },
    { actor: "studio-graphique", target: "illustrateur", kind: "delegation", text: "commande l'illustration de couverture" },
    { actor: "prospection", target: null, kind: "run", text: "termine le run « relances contacts » en 4 min" },
    { actor: "carnet", target: null, kind: "message", text: "range 3 notes dans le carnet du jour" },
    { actor: "redaction", target: "relecteur", kind: "delegation", text: "envoie la révision 2 en relecture" },
  ];
  const items = all.filter((d) => exists(d.actor ?? "") && (!d.target || exists(d.target))).map((d) => ({ ...d, cell: cellOf(d.actor ?? "") }));
  const links: ActivityLink[] = [
    { actor: "redaction", target: "redacteur", kind: "delegation", cell: cellOf("redaction") },
    { actor: MAITRE, target: "veille", kind: "delegation", cell: cellOf(MAITRE) },
  ];
  return { items, links };
}

// --- État mutable de la démo ---------------------------------------------------

let totpFreshUntil = 0;
const USER = "eleve";

const containers: Container[] = [
  ...CELLS.map((c, i): Container => ({
    name: c.container,
    status: "running",
    health: CELLS.length >= 2 && i === CELLS.length - 1 ? "unhealthy" : "healthy",
    image: "hermes-agent:0.9.2",
    cpuPct: [3.2, 18.7, 0.8, 2.4, 6.1, 1.3, 4.9, 0.4][i],
    memMb: [612, 1420, 388, 455, 702, 330, 590, 210][i],
    memLimitMb: i === 1 ? 3072 : 2048,
    actions: ["stop", "restart"],
  })),
  ...(on("paperclip") ? [{ name: "paperclip", status: "running", health: "healthy", image: "paperclip:2026.10", cpuPct: 4.5, memMb: 820, memLimitMb: 2048, actions: ["stop", "restart"] } satisfies Container] : []),
  { name: "traefik", status: "running", health: null, image: "traefik:v3.2", cpuPct: 0.3, memMb: 64, memLimitMb: null, actions: ["restart"] },
  { name: "cockpit-gateway", status: "running", health: "healthy", image: "cockpit-gateway:0.7.0", cpuPct: 0.9, memMb: 96, memLimitMb: 512, actions: [] },
];

/** Alertes lues (les alertes sont les anomalies de la vue d'ensemble, comme sur le gateway). */
const readAlerts = new Set<string>();

const audit: AuditEntry[] = [
  { ts: new Date(now() - 3 * MIN).toISOString(), actor: USER, action: "auth.login", target: "cockpit", result: "ok", ip: "100.64.0.12" },
  { ts: new Date(now() - 70 * MIN).toISOString(), actor: USER, action: "soul_write", target: MAITRE, result: "ok", ip: "100.64.0.12" },
  { ts: new Date(now() - 5 * 60 * MIN).toISOString(), actor: USER, action: "container.restart", target: `hermes-${WORK}`, result: "ok", ip: "100.64.0.12" },
  { ts: new Date(now() - 9 * 60 * MIN).toISOString(), actor: USER, action: "auth.reauth", target: "cockpit", result: "ko", ip: "100.64.0.12" },
  { ts: new Date(now() - 26 * 60 * MIN).toISOString(), actor: USER, action: "agent_sleep", target: "planning", result: "ok", ip: "100.64.0.12" },
];

function pushAudit(action: string, target: string, result = "ok") {
  audit.unshift({ ts: new Date(now()).toISOString(), actor: USER, action, target, result, ip: "127.0.0.1" });
}

// Cycle de vie (assistant) : l'organisation fictive est modifiable.
const ORG_HOOKS: OrgHooks = {
  cells: () => CELLS.map((c) => c.id),
  agents: () => ORG_AGENTS,
  add: (a) => {
    ORG_AGENTS.push({ id: a.id, kind: "hermes", cell: a.cell, profile: a.profile, role: a.role as Agent["role"], name: a.name, status: "active", reports_to: a.reports_to, bot: a.bot, chat: a.chat });
    LIVE[a.id] = "idle";
    if (a.role === "equipe" && a.reports_to) {
      const t = TEAMS.find((x) => x.lead === a.reports_to);
      if (t) t.members.push(a.id);
      else TEAMS.push({ id: `equipe-${a.reports_to}`, lead: a.reports_to, members: [a.id] });
    }
  },
  update: (id, patch) => {
    const a = ORG_AGENTS.find((x) => x.id === id);
    if (a) Object.assign(a, patch);
    if (patch.status === "sleeping") LIVE[id] = "sleeping";
    if (patch.status === "active") LIVE[id] = "idle";
  },
  remove: (id) => {
    const i = ORG_AGENTS.findIndex((x) => x.id === id);
    if (i >= 0) ORG_AGENTS.splice(i, 1);
    for (const t of TEAMS) t.members = t.members.filter((m) => m !== id);
    for (let k = TEAMS.length - 1; k >= 0; k--) if (!TEAMS[k].members.length) TEAMS.splice(k, 1);
  },
};

const MESSAGES = [
  { role: "user", content: "Fais le point sur les tâches du jour, s'il te plaît." },
  { role: "assistant", content: "Quatre tâches prévues. La synthèse de veille est en retard : l'agent Veille a dépassé son quota de modèle. Le brouillon de la newsletter attend la relecture : Relecteur a signalé deux phrases trop longues." },
  { role: "user", content: "Corrige les deux phrases et renvoie-le en relecture." },
  { role: "tool", content: "redaction.revise(doc=newsletter, revision=2)" },
  { role: "assistant", content: "Révision 2 envoyée à Relecteur. Je te préviens dès qu'elle est validée." },
] as const;

// --- Construction des réponses ---------------------------------------------------

initL6(CELLS);

const cellAgentCount = (c: string) => ORG_AGENTS.filter((a) => a.kind === "hermes" && a.cell === c).length;

function anomalies(t: number): Anomaly[] {
  const out: Anomaly[] = [];
  for (const a of ORG_AGENTS) {
    if (liveState(a.id) !== "error") continue;
    out.push({ id: `agent:${a.id}:error`, severity: "error", title: `Agent ${a.name}`, detail: "3 échecs d'appel au modèle (quota dépassé).", source: a.kind === "paperclip" ? "paperclip-api" : `state.db (${a.cell})`, link: `/agents/${a.id}`, ts: t - 12 * MIN });
  }
  for (const c of containers) {
    const down = !(c.status === "running" || c.status.startsWith("up"));
    if (c.health === "unhealthy" || (down && (c.name.startsWith("hermes-") || c.name === "traefik" || c.name === "cockpit-gateway" || c.name === "paperclip"))) {
      out.push({ id: `ctr:${c.name}`, severity: "error", title: `Conteneur ${c.name}`, detail: c.health === "unhealthy" ? "Contrôle de santé en échec depuis 9 min." : `${c.status}`, source: "docker ps", link: "/serveur", ts: t - 9 * MIN });
    }
  }
  for (const g of GAPS) {
    out.push({ id: `org:${g.kind}:${g.cell}:${g.profile}`, severity: "warn", title: "Écart d'organisation", detail: `Le profil ${g.profile} (${g.cell}) existe mais n'est pas dans organisation.yaml.`, source: "organisation.yaml ↔ /api/profiles", link: "/agents", ts: t - 5 * 60 * MIN });
  }
  return out.sort((a, b) => (a.severity === b.severity ? Number(b.ts) - Number(a.ts) : a.severity === "error" ? -1 : 1));
}

function overview(): Overview {
  const t = now();
  const list = anomalies(t);
  const first = list[0];
  const errorAgent = ORG_AGENTS.find((a) => liveState(a.id) === "error");
  return {
    generatedAt: t,
    host: { status: "ok", summary: "Serveur en forme : charge faible, disque à 61 %.", asOf: t - 15_000, cpuPct: 23, memAvailableMb: 5210, load5: 0.84, diskPct: 61, stealPct: 0.4 },
    cells: CELLS.map((c, i) => {
      const ctr = containers.find((x) => x.name === c.container);
      const base = { id: c.id, label: c.label, color: c.color, asOf: t - 18_000, agents: cellAgentCount(c.id) };
      if (ctr && (ctr.health === "unhealthy" || ctr.status !== "running")) return { ...base, status: "warn" as const, summary: ctr.status !== "running" ? "Conteneur arrêté." : "Conteneur en santé dégradée, tableau de bord lent.", dashboard: { ok: ctr.status === "running", latencyMs: ctr.status === "running" ? 940 : null } };
      const broken = ORG_AGENTS.filter((a) => a.cell === c.id && liveState(a.id) === "error");
      if (broken.length) return { ...base, status: "warn" as const, summary: `${broken.map((a) => a.name).join(", ")} en erreur, les autres travaillent.`, dashboard: { ok: true, latencyMs: 61 } };
      return { ...base, status: "ok" as const, summary: `Gateway active, ${(i % 3) + 1} session(s) active(s).`, dashboard: { ok: true, latencyMs: 38 + i * 6 } };
    }),
    paperclip: on("paperclip") ? { status: pcAgents.some((a) => /error|failed/i.test(a.status)) ? "warn" : "ok", summary: `${pcAgents.length} agent(s) Paperclip.`, asOf: t - 60_000 } : null,
    anomalies: list,
    nextStep: !first
      ? null
      : errorAgent && first.id === `agent:${errorAgent.id}:error`
        ? { title: `Débloquer ${errorAgent.name}`, detail: "Le quota du modèle est dépassé : vérifie la clé ou bascule le profil sur le modèle de secours.", link: first.link }
        : { title: first.title, detail: first.detail, link: first.link },
  };
}

function host(): Host {
  return { status: "ok", summary: "Serveur en forme.", asOf: now() - 15_000, cpuPct: 23 + Math.round(Math.random() * 6), memTotalMb: 16_000, memAvailableMb: 5210, swapUsedMb: 120, load1: 0.62, load5: 0.84, load15: 0.91, diskPct: 61, stealPct: 0.4, uptimeS: 1_209_600 + 3_600 * 5 };
}

const services: Service[] = [
  { name: "docker.service", active: true, since: new Date(now() - 14 * 86_400_000).toISOString() },
  { name: "cockpit-hostd.service", active: true, since: new Date(now() - 2 * 3_600_000).toISOString() },
  { name: "ssh.service", active: true, since: new Date(now() - 14 * 86_400_000).toISOString() },
  { name: "cron.service", active: true, since: new Date(now() - 14 * 86_400_000).toISOString() },
  { name: "fail2ban.service", active: false, since: null },
];

function pages(): SearchResult[] {
  return [
    { type: "page", title: "Accueil", subtitle: "Prochaine étape et anomalies", link: "/" },
    { type: "page", title: "Demander", subtitle: "Confier une tâche au Maître", link: "/demander" },
    { type: "page", title: "Agents", subtitle: "Organigramme", link: "/agents" },
    { type: "page", title: "Salons", subtitle: "Conversations", link: "/salons" },
    { type: "page", title: "QG", subtitle: "Les agents en 3D", link: "/qg" },
    ...(on("paperclip") ? [{ type: "page" as const, title: "Paperclip", subtitle: "Tâches, approbations, budget", link: "/paperclip" }] : []),
    ...(on("files") ? [{ type: "page" as const, title: "Mémoire", subtitle: "Mémoires des agents", link: "/memoire" }] : []),
    { type: "page", title: "Serveur", subtitle: "Hôte, conteneurs, services", link: "/serveur" },
    ...(on("files") || on("storage") ? [{ type: "page" as const, title: "Fichiers", subtitle: "Explorateur, corbeille, stockage", link: "/fichiers" }] : []),
    { type: "page", title: "Journal", subtitle: "Actions tracées", link: "/journal" },
  ];
}

function search(q: string): SearchResult[] {
  const s = q.trim().toLowerCase();
  if (!s) return [];
  const res: SearchResult[] = [];
  for (const a of ORG_AGENTS) {
    if (a.name.toLowerCase().includes(s) || a.id.includes(s)) {
      res.push({ type: "agent", title: a.name, subtitle: `${a.kind === "paperclip" ? "Paperclip" : (a.cell ?? "").toUpperCase()} · ${a.id}`, link: `/agents/${a.id}` });
    }
  }
  for (const c of containers) if (c.name.includes(s)) res.push({ type: "container", title: c.name, subtitle: `Conteneur · ${c.status}`, link: "/serveur" });
  for (const p of pages()) if (p.title.toLowerCase().includes(s)) res.push(p);
  if ("relecture".includes(s) || "newsletter".includes(s)) res.push({ type: "session", title: "Relecture du brouillon de la newsletter", subtitle: `${agentName("redaction")} · Telegram`, link: "/salons?agent=redaction" });
  return res.slice(0, 12);
}

// --- Routeur ---------------------------------------------------------------------

type R = { status: number; body: unknown };
const ok = (body: unknown): R => ({ status: 200, body });
const err = (status: number, error: string, message: string): R => ({ status, body: { error, message } });
const needTotp = (): R | null => (totpFreshUntil > now() ? null : err(428, "totp_required", "Re-confirmation par code TOTP requise."));

const appearance: Record<string, RobotModel> = {};
const TOTP_DEMO_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

function route(method: Method, path: string, body: unknown): R {
  const url = new URL(path, "http://mock.local");
  const p = url.pathname;
  const b = (body ?? {}) as Record<string, unknown>;

  // Fonction coupée : 501 {error:"disabled"} avant toute route, comme le gateway.
  const feature = featureOfPath(p);
  if (feature && !on(feature)) return { status: 501, body: { error: "disabled", feature, message: "Fonction désactivée sur ce cockpit." } };

  // Apparence des agents (mémoire de l'onglet, comme le serveur : agent connu, modèle parmi les 9 ou null).
  if (p === "/api/appearance" && method === "GET") return ok({ assignments: { ...appearance } });
  const ap = p.match(/^\/api\/appearance\/([^/]+)$/);
  if (ap && method === "PUT") {
    const id = decodeURIComponent(ap[1]);
    if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(id)) return err(400, "invalid", "Identifiant d'agent invalide.");
    const keys = Object.keys(b);
    if (keys.length !== 1 || keys[0] !== "model" || !(b.model === null || isRobotModel(b.model))) return err(400, "invalid", "Modèle de robot inconnu.");
    if (!ORG_AGENTS.some((a) => a.id === id)) return err(404, "not_found", "Agent inconnu.");
    if (b.model === null) delete appearance[id];
    else appearance[id] = b.model;
    pushAudit("appearance_set", `${id} ${b.model ?? "défaut"}`);
    return ok({ ok: true, agentId: id, model: b.model });
  }

  const l7 = routeL7(method, url, body, needTotp, pushAudit, ORG_HOOKS);
  if (l7) return l7;
  const l6 = routeL6(method, url, body, needTotp, pushAudit);
  if (l6) return l6;

  if (method === "GET") {
    if (p === "/api/auth/state") {
      // ?mockauth=out : écran de connexion ; ?mockauth=new : compte pas encore enrôlé.
      const mode = new URLSearchParams(window.location.search).get("mockauth");
      const s: AuthState = mode === "new" ? { enrolled: false, authenticated: false } : mode === "out" ? { enrolled: true, authenticated: false } : { enrolled: true, authenticated: true, user: { username: USER }, totpFreshUntil };
      return ok(s);
    }
    if (p === "/api/capabilities") return ok({ ...CAPABILITIES });
    if (p === "/api/cells") return ok(CELLS.map((c) => ({ ...c })));
    if (p === "/api/overview") return ok(overview());
    if (p === "/api/org") {
      const o: Org = { cells: Object.fromEntries(CELLS.map((c) => [c.id, { label: c.label, color: c.color }])), teams: TEAMS, agents: agents(), gaps: GAPS, maitre: ORG_AGENTS.find((a) => a.role === "maitre")?.id ?? null };
      return ok(o);
    }
    let m = p.match(/^\/api\/agents\/([^/]+)$/);
    if (m) {
      const a = agents().find((x) => x.id === decodeURIComponent(m![1]));
      if (!a) return err(404, "not_found", "Agent introuvable.");
      const d: AgentDetail = {
        ...a,
        details: {
          soulPreview: a.kind === "paperclip" ? null : `# ${a.name}\n\nTu es ${a.name}, ${a.role === "maitre" ? "le maître de ce système Hermes" : "un agent de ce système Hermes"}.\nTu réponds en français, de façon directe et vérifiable.\nTu n'envoies rien à l'extérieur sans validation.`,
          model: a.kind === "paperclip" ? null : a.role === "maitre" ? "claude-opus-5" : "claude-sonnet-5",
          sessions: sessionsFor(a.id),
          nativeBase: a.cell ? `/c/${a.cell}` : "/p",
        },
      };
      return ok(d);
    }
    m = p.match(/^\/api\/agents\/([^/]+)\/sessions$/);
    if (m) {
      const a = ORG_AGENTS.find((x) => x.id === decodeURIComponent(m![1]));
      if (!a) return err(404, "not_found", "Agent introuvable.");
      if (a.kind === "paperclip") return err(501, "not_implemented", "Sessions Paperclip : pas encore disponibles.");
      return ok(sessionsFor(a.id));
    }
    m = p.match(/^\/api\/agents\/([^/]+)\/sessions\/([^/]+)\/messages$/);
    if (m) {
      const t0 = now() - 40 * MIN;
      return ok({ messages: MESSAGES.map((x, i) => ({ id: `m${i}`, role: x.role, content: x.content, ts: t0 + i * 3 * MIN, origin: i === 0 ? "telegram" : null })) });
    }
    if (p === "/api/host") return ok(host());
    if (p === "/api/host/containers") return ok(containers);
    if (p === "/api/host/services") return ok(services);
    if (p === "/api/host/logs") {
      const unit = url.searchParams.get("unit") ?? "";
      if (!services.some((s) => s.name === unit)) return err(403, "unit_not_allowed", "Unité non autorisée.");
      return ok({ lines: Array.from({ length: 12 }, (_, i) => `${new Date(now() - (12 - i) * MIN).toISOString()} ${unit}[812]: événement de démonstration n°${i + 1}`) });
    }
    if (p === "/api/alerts") return ok(anomalies(now()).map((a): Alert => ({ ...a, kind: "anomaly", read: readAlerts.has(a.id) })));
    if (p === "/api/audit") return ok(audit.slice(0, Number(url.searchParams.get("limit") ?? 200)));
    if (p === "/api/search") return ok(search(url.searchParams.get("q") ?? ""));
    if (p === "/api/paperclip/overview") {
      return ok({ agents: pcAgents, issues: pcIssues, runs: pcRuns, costs: { spendCents: 1840, budgetCents: 6000, monthUtc: new Date(now()).toISOString().slice(0, 7) }, asOf: now() - 60_000, publicUrl: "https://paperclip.exemple.test" });
    }
    return err(404, "not_found", "Introuvable.");
  }

  // Mutations
  if (p === "/api/auth/login") return ok({ ok: true });
  if (p === "/api/auth/logout") return ok({ ok: true });
  if (p === "/api/auth/enroll") {
    if (typeof b.password !== "string" || b.password.length < 12) return err(400, "weak_password", "Mot de passe trop court (12 caractères minimum).");
    return ok({ otpauthUri: `otpauth://totp/Cockpit%20Hermes:${encodeURIComponent(String(b.username ?? USER))}?secret=${TOTP_DEMO_SECRET}&issuer=Cockpit%20Hermes`, secretBase32: TOTP_DEMO_SECRET });
  }
  if (p === "/api/auth/enroll/confirm") return /^\d{6}$/.test(String(b.code ?? "")) ? ok({ ok: true }) : err(400, "bad_code", "Code invalide.");
  if (p === "/api/auth/reauth") {
    if (!/^\d{6}$/.test(String(b.code ?? ""))) return err(400, "bad_code", "Code invalide.");
    totpFreshUntil = now() + 5 * MIN;
    pushAudit("auth.reauth", "cockpit");
    return ok({ totpFreshUntil });
  }
  if (p === "/api/alerts/read-all") {
    const ids = Array.isArray(b.ids) ? (b.ids as unknown[]).map(String) : anomalies(now()).map((a) => a.id);
    for (const id of ids) readAlerts.add(id);
    return ok({ ok: true });
  }
  let m = p.match(/^\/api\/alerts\/([^/]+)\/read$/);
  if (m) {
    readAlerts.add(decodeURIComponent(m[1]));
    return ok({ ok: true });
  }
  m = p.match(/^\/api\/host\/containers\/([^/]+)\/(start|stop|restart)$/);
  if (m) {
    const t = needTotp();
    if (t) return t;
    const c = containers.find((x) => x.name === decodeURIComponent(m![1]));
    if (!c) return err(404, "not_found", "Conteneur introuvable.");
    const action = m[2];
    if (!c.actions.includes(action as Container["actions"][number])) return err(403, "action_not_allowed", "Action non autorisée sur ce conteneur.");
    if (action === "stop") {
      c.status = "exited";
      c.health = null;
      c.cpuPct = null;
      c.memMb = null;
      c.actions = ["start"];
    } else {
      c.status = "running";
      c.health = c.name.startsWith("hermes-") || c.name === "paperclip" ? "healthy" : null;
      c.cpuPct = 1.5;
      c.memMb = 300;
      c.actions = c.name === "traefik" ? ["restart"] : ["stop", "restart"];
    }
    pushAudit(`container.${action}`, c.name);
    return ok({ ok: true, message: `${c.name} : ${action === "stop" ? "arrêté" : action === "start" ? "démarré" : "redémarré"}.` });
  }
  return err(404, "not_found", "Introuvable.");
}

export async function mockFetch(method: Method, path: string, body: unknown): Promise<R> {
  // ?mockslow=<ms> (démo uniquement) : ralentit chaque réponse pour observer les écrans de chargement.
  await new Promise((r) => setTimeout(r, 120 + Math.random() * 180 + demoSlowMs()));
  noteServerDateHeader(new Date(now()).toUTCString());
  return route(method, path, body);
}
