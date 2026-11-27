// Types du contrat d'API v1 (docs/architecture/contrat-api.md). À garder alignés sur ce fichier.

export type State = "ok" | "warn" | "error" | "unknown";
export type AgentState = "working" | "idle" | "sleeping" | "error" | "unknown";
/** Identifiant de cellule (cells.json) : ^[a-z][a-z0-9-]{0,30}$, 1 à 8 cellules. */
export type CellId = string;
/** Heure : millisecondes epoch ou ISO 8601 UTC selon l'endpoint. */
export type Ts = number | string;

export type AuthState = {
  enrolled: boolean;
  authenticated: boolean;
  user?: { username: string };
  totpFreshUntil?: number;
};

export type EnrollStart = { otpauthUri: string; secretBase32: string };

export type Anomaly = {
  id: string;
  severity: "error" | "warn";
  title: string;
  detail: string;
  source: string;
  link: string;
  ts: Ts;
};

export type Overview = {
  generatedAt: number;
  host: {
    status: State;
    summary: string;
    asOf: number | null;
    cpuPct?: number;
    memAvailableMb?: number;
    load5?: number;
    diskPct?: number;
    stealPct?: number;
  };
  cells: Array<{
    id: CellId;
    label: string;
    color: string;
    status: State;
    summary: string;
    asOf: number | null;
    dashboard: { ok: boolean; latencyMs: number | null };
    agents: number;
  }>;
  /** null quand la fonction `paperclip` est coupée. */
  paperclip: { status: State; summary: string; asOf: number | null } | null;
  anomalies: Anomaly[];
  nextStep: { title: string; detail: string; link: string } | null;
};

export type AgentRole = "maitre" | "cadre" | "equipe" | "perso" | "systeme" | "paperclip";

export type Agent = {
  id: string;
  kind: "hermes" | "paperclip";
  cell?: string;
  profile?: string;
  paperclip_id?: string;
  role: AgentRole;
  name: string;
  status: "active" | "sleeping";
  reports_to: string | null;
  bot: boolean;
  chat: boolean;
  note?: string;
  live: { state: AgentState; lastActivityAt: number | null; source: string; asOf: number };
};

export type Session = {
  id: string;
  source: string;
  title: string | null;
  lastActivityAt: number | null;
  messageCount: number;
  ended: boolean;
};

export type AgentDetail = Agent & {
  details: {
    soulPreview: string | null;
    model: string | null;
    sessions: Session[];
    nativeBase: string;
  };
};

export type Gap = { kind: "missing_in_org" | "missing_profile"; cell: string; profile: string };

export type Team = { id: string; lead: string; members: string[] };

export type Org = {
  /** Cellules de cells.json (libellé, couleur). */
  cells: Record<string, { label: string; color: string }>;
  teams: Team[];
  agents: Agent[];
  gaps: Gap[];
  /** Identifiant du Maître (agent `role: maitre`), s'il existe. */
  maitre?: string | null;
};

export type Host = {
  status: State;
  summary: string;
  asOf: number | null;
  cpuPct: number | null;
  memTotalMb: number | null;
  memAvailableMb: number | null;
  swapUsedMb: number | null;
  load1: number | null;
  load5: number | null;
  load15: number | null;
  diskPct: number | null;
  stealPct: number | null;
  uptimeS: number | null;
};

export type ContainerAction = "start" | "stop" | "restart";

export type Container = {
  name: string;
  status: string;
  health: string | null;
  image: string;
  cpuPct: number | null;
  memMb: number | null;
  memLimitMb: number | null;
  actions: ContainerAction[];
};

export type Service = { name: string; active: boolean; since: string | null };

export type Alert = {
  id: string;
  kind?: "anomaly";
  severity: "error" | "warn" | "info";
  title: string;
  detail: string;
  source: string;
  link: string;
  ts: Ts;
  read: boolean;
};

export type AuditEntry = {
  ts: Ts;
  actor: string;
  action: string;
  target: string;
  result: string;
  ip: string;
};

export type SearchResult = {
  type: "agent" | "session" | "page" | "container";
  title: string;
  subtitle: string;
  link: string;
};

export type PaperclipOverview = {
  agents: unknown[];
  issues: unknown[];
  runs: unknown[];
  costs: Record<string, unknown>;
  asOf: Ts | null;
};

export type Message = {
  id: string;
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  ts: number;
  origin: string | null;
};
