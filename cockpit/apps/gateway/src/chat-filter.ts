// Filtre du chat du cockpit (fonctions pures, testées dans test/unit.test.ts) : décide, trame par trame, ce qui
// passe entre le navigateur et le canal JSON-RPC natif de Hermes (`/api/ws`). Voir chat.ts pour le relais.

export type ChatState = {
  profile: string;
  /** Identifiants de session « vivants » (runtime) ouverts par CETTE connexion. */
  sessions: Set<string>;
  /** Appels en cours : id JSON-RPC → méthode (pour lire les réponses de session.create / resume). */
  calls: Map<string | number, string>;
  /** Questions posées par l'agent (approbation, clarification) en attente de réponse : id → méthode. */
  asks: Map<string, string>;
};

export const newChatState = (profile: string): ChatState => ({ profile, sessions: new Set(), calls: new Map(), asks: new Map() });

const MAX_FRAME = 256 * 1024;
const MAX_PROMPT = 32_000;
const SID = /^[\w.:-]{4,80}$/;
/** Questions de l'agent auxquelles le cockpit sait répondre ; les autres (mot de passe sudo, secrets, coffre…) sont déclinées. */
const ASKS = new Set(["approval", "clarify"]);
/** Approbation : « toujours » (liste blanche permanente) reste réservé à l'écran natif. */
const CHOICES = new Set(["once", "session", "deny"]);

type Frame = { jsonrpc?: string; id?: string | number | null; method?: string; params?: unknown; result?: unknown; error?: unknown };
export type Out = { up?: string; down?: string; audit?: [string, string] };

const rpcError = (id: unknown, code: number, message: string) => JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.length <= max ? v : undefined);

function parse(text: string): Frame | null {
  if (text.length > MAX_FRAME) return null;
  try {
    const f = JSON.parse(text) as unknown;
    return f && typeof f === "object" && !Array.isArray(f) ? (f as Frame) : null;
  } catch {
    return null;
  }
}

/** Paramètres réécrits pour chaque méthode autorisée ; `null` = refus. */
function sanitize(st: ChatState, method: string, p: Record<string, unknown>): Record<string, unknown> | string {
  const own = (): string | null => {
    const sid = str(p.session_id, 80);
    return sid && st.sessions.has(sid) ? sid : null;
  };
  switch (method) {
    case "gateway.ping":
      return {};
    case "client.capabilities":
      return { server_requests: true };
    case "session.create": {
      const title = str(p.title, 200);
      return { profile: st.profile, close_on_disconnect: false, ...(title ? { title } : {}) };
    }
    case "session.resume": {
      const sid = str(p.session_id, 80);
      if (!sid || !SID.test(sid)) return "Identifiant de conversation invalide.";
      return { session_id: sid, profile: st.profile };
    }
    case "prompt.submit": {
      const sid = own();
      if (!sid) return "Conversation inconnue sur cette connexion.";
      const text = typeof p.text === "string" ? p.text.trim() : "";
      if (!text) return "Message vide.";
      if (text.length > MAX_PROMPT) return `Message trop long (${MAX_PROMPT} caractères au plus).`;
      return { session_id: sid, profile: st.profile, text };
    }
    case "session.interrupt":
    case "session.history": {
      const sid = own();
      return sid ? { session_id: sid, profile: st.profile } : "Conversation inconnue sur cette connexion.";
    }
    case "session.title": {
      const sid = own();
      if (!sid) return "Conversation inconnue sur cette connexion.";
      const title = str(p.title, 200);
      return { session_id: sid, ...(title !== undefined ? { title } : {}) };
    }
    default:
      return "Action refusée par le cockpit.";
  }
}

/** Trame navigateur → cellule. */
export function fromClient(st: ChatState, text: string): Out {
  const f = parse(text);
  if (!f) return {};
  // Réponse à une question de l'agent (approbation, clarification).
  if (f.method === undefined && typeof f.id === "string") {
    const ask = st.asks.get(f.id);
    if (!ask) return {};
    st.asks.delete(f.id);
    if (f.error !== undefined) return { up: rpcError(f.id, -32601, "déclinée par le cockpit") };
    const r = obj(f.result);
    if (ask === "approval") {
      const choice = typeof r.choice === "string" && CHOICES.has(r.choice) ? r.choice : "deny";
      return { up: JSON.stringify({ jsonrpc: "2.0", id: f.id, result: { choice } }), audit: ["chat_approval", choice] };
    }
    const answers: Record<string, string | null> = {};
    for (const [k, v] of Object.entries(obj(r.answers)).slice(0, 10)) {
      if (/^[\w-]{1,64}$/.test(k)) answers[k] = typeof v === "string" ? v.slice(0, 4000) : null;
    }
    return { up: JSON.stringify({ jsonrpc: "2.0", id: f.id, result: { answers } }), audit: ["chat_clarify", `${Object.keys(answers).length} réponse(s)`] };
  }
  if (typeof f.method !== "string" || (typeof f.id !== "string" && typeof f.id !== "number")) return {};
  const params = sanitize(st, f.method, obj(f.params));
  if (typeof params === "string") return { down: rpcError(f.id, -32601, params) };
  st.calls.set(f.id, f.method);
  if (st.calls.size > 500) st.calls.delete(st.calls.keys().next().value as string | number);
  const out: Out = { up: JSON.stringify({ jsonrpc: "2.0", id: f.id, method: f.method, params }) };
  if (f.method === "prompt.submit") out.audit = ["chat_prompt", `${String(params.session_id)} · ${String(params.text).length} car.`];
  return out;
}

/** Trame cellule → navigateur. */
export function fromUpstream(st: ChatState, text: string): Out {
  const f = parse(text);
  if (!f) return {};
  // Question de l'agent au client (serveur → client).
  if (typeof f.method === "string" && f.method !== "event" && typeof f.id === "string") {
    const sid = str(obj(f.params).session_id, 80);
    if (ASKS.has(f.method) && sid && st.sessions.has(sid)) {
      st.asks.set(f.id, f.method);
      return { down: text };
    }
    return { up: rpcError(f.id, -32601, "non pris en charge par le cockpit") };
  }
  // Réponse à un appel du navigateur.
  if (f.method === undefined && f.id !== undefined && f.id !== null) {
    const m = st.calls.get(f.id);
    if (!m) return {};
    st.calls.delete(f.id);
    if ((m === "session.create" || m === "session.resume") && f.error === undefined) {
      const res = obj(f.result);
      const sid = str(res.session_id, 80);
      if (sid) st.sessions.add(sid);
      // Reprise : les questions de l'agent restées sans réponse reviennent dans `open_requests`.
      if (sid && Array.isArray(res.open_requests)) {
        for (const r of res.open_requests.slice(0, 20)) {
          const q = obj(r);
          if (typeof q.id === "string" && typeof q.method === "string" && ASKS.has(q.method)) st.asks.set(q.id, q.method);
        }
      }
      return { down: text, audit: m === "session.create" ? ["chat_open", sid ?? "?"] : undefined };
    }
    return { down: text };
  }
  if (f.method === "event") {
    const p = obj(f.params);
    if (p.type === "gateway.ready") return { down: text };
    if (p.type === "request.cancel") {
      const id = str(obj(p.payload).id, 80);
      if (id && st.asks.delete(id)) return { down: text };
      return {};
    }
    const sid = str(p.session_id, 80);
    return sid && st.sessions.has(sid) ? { down: text } : {};
  }
  return {};
}

