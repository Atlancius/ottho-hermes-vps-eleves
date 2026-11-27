import { useCallback, useEffect, useRef, useState } from "react";

// Chat en direct avec un agent Hermes, par le canal JSON-RPC natif de sa cellule (`/api/ws`), relayé et filtré
// par le serveur du cockpit (`/api/chat/ws`). Même protocole que l'interface de chat officielle de Hermes :
// session.create / session.resume, prompt.submit, puis des événements (message.delta, tool.start…).

export type ChatItem =
  | { kind: "user"; key: string; text: string; ts: number; queued?: boolean }
  | { kind: "agent"; key: string; text: string; ts: number; streaming: boolean; error?: string; interrupted?: boolean }
  | { kind: "tool"; key: string; name: string; label: string; running: boolean; summary?: string; durationS?: number };

export type ChatAsk =
  | { kind: "approval"; id: string; command: string; description: string; choices: string[] }
  | { kind: "clarify"; id: string; questions: Array<{ qid: string; question: string; choices: string[] }> };

export type ChatLink = "connecting" | "open" | "reconnecting" | "closed";

type Frame = { id?: string | number | null; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message?: string } };
type Pending = { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void };

const MAX_RETRIES = 6;
const PING_MS = 20_000;
const MAX_ITEMS = 400;

const asText = (v: unknown): string => {
  if (typeof v === "string") return v;
  // Contenu multimodal (liste de parties) : on garde le texte.
  if (Array.isArray(v)) return v.map((p) => (p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string" ? (p as { text: string }).text : "")).join("");
  return "";
};

function toolLabel(p: Record<string, unknown>): string {
  const labels = Array.isArray(p.labels) ? (p.labels as Array<{ text?: string }>) : [];
  const fromLabel = labels.map((l) => l.text).filter(Boolean).join(" · ");
  const ctx = typeof p.context === "string" ? p.context : typeof p.preview === "string" ? p.preview : "";
  return (fromLabel || ctx || "").slice(0, 160);
}

/** Transcription stockée (session.resume) → bulles. Les lignes masquées et les messages système sont omis. */
function fromHistory(messages: unknown): ChatItem[] {
  if (!Array.isArray(messages)) return [];
  const out: ChatItem[] = [];
  messages.forEach((raw, i) => {
    const m = raw as Record<string, unknown>;
    if (m.display_kind === "hidden") return;
    const ts = typeof m.timestamp === "number" ? (m.timestamp < 1e12 ? m.timestamp * 1000 : m.timestamp) : 0;
    const key = `h${String(m.row_id ?? i)}`;
    const text = (typeof m.text === "string" ? m.text : asText(m.content)).trim();
    if (m.role === "user" && text) out.push({ kind: "user", key, text, ts });
    else if (m.role === "assistant" && text) out.push({ kind: "agent", key, text, ts, streaming: false });
    else if (m.role === "tool") out.push({ kind: "tool", key, name: String(m.name ?? "outil"), label: toolLabel(m), running: false });
  });
  return out;
}

export function useHermesChat({ agentId, session, initialPrompt, onStored }: { agentId: string; session: string; initialPrompt?: string | null; onStored?: (storedId: string) => void }) {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [asks, setAsks] = useState<ChatAsk[]>([]);
  const [link, setLink] = useState<ChatLink>("connecting");
  const [ready, setReady] = useState(false);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const pending = useRef(new Map<number, Pending>());
  const seq = useRef(0);
  const sid = useRef<string | null>(null); // identifiant « vivant » côté Hermes
  const stored = useRef<string | null>(session === "new" ? null : session); // identifiant stocké (URL, liste)
  const initial = useRef(initialPrompt?.trim() || null);
  const onStoredRef = useRef(onStored);
  onStoredRef.current = onStored;
  const [attempt, setAttempt] = useState(0);
  const retries = useRef(0);

  const push = useCallback((fn: (prev: ChatItem[]) => ChatItem[]) => setItems((prev) => fn(prev).slice(-MAX_ITEMS)), []);

  const call = useCallback((method: string, params: Record<string, unknown> = {}) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("Connexion à l'agent fermée."));
    const id = ++seq.current;
    ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    return new Promise<Record<string, unknown>>((resolve, reject) => pending.current.set(id, { resolve, reject }));
  }, []);

  const submit = useCallback(
    async (text: string) => {
      const t = text.trim();
      if (!t || !sid.current) return false;
      const key = `u${Date.now()}`;
      push((p) => [...p, { kind: "user", key, text: t, ts: Date.now() }]);
      setError(null);
      try {
        const r = await call("prompt.submit", { session_id: sid.current, text: t });
        if (r.status === "queued") push((p) => p.map((it) => (it.key === key && it.kind === "user" ? { ...it, queued: true } : it)));
        else setRunning(true);
        return true;
      } catch (e) {
        setError((e as Error).message);
        return false;
      }
    },
    [call, push],
  );

  const interrupt = useCallback(() => {
    if (sid.current) void call("session.interrupt", { session_id: sid.current }).catch(() => undefined);
  }, [call]);

  const answer = useCallback((id: string, result: Record<string, unknown>) => {
    wsRef.current?.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
    setAsks((a) => a.filter((x) => x.id !== id));
  }, []);

  useEffect(() => {
    let alive = true;
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${window.location.host}/api/chat/ws?agent=${encodeURIComponent(agentId)}`);
    wsRef.current = ws;
    setLink(attempt === 0 ? "connecting" : "reconnecting");
    let ping: number | undefined;

    const onAsk = (id: string, method: string, p: Record<string, unknown>) => {
      if (method === "approval") {
        const choices = Array.isArray(p.choices) ? (p.choices as string[]).filter((c) => c !== "always") : ["once", "deny"];
        setAsks((a) => [...a.filter((x) => x.id !== id), { kind: "approval", id, command: String(p.command ?? ""), description: String(p.description ?? ""), choices }]);
      } else if (method === "clarify") {
        const qs = Array.isArray(p.questions) ? (p.questions as Array<Record<string, unknown>>) : [];
        setAsks((a) => [...a.filter((x) => x.id !== id), { kind: "clarify", id, questions: qs.map((q) => ({ qid: String(q.qid ?? ""), question: String(q.question ?? ""), choices: Array.isArray(q.choices) ? (q.choices as string[]) : [] })) }]);
      }
    };

    const onEvent = (type: string, p: Record<string, unknown>) => {
      switch (type) {
        case "message.start":
          // La bulle naît avec le premier texte : un tour qui commence par un outil n'affiche pas de bulle vide.
          setRunning(true);
          break;
        case "message.delta": {
          const d = typeof p.text === "string" ? p.text : "";
          if (!d) break;
          push((prev) => {
            const last = prev[prev.length - 1];
            if (last?.kind === "agent" && last.streaming) return [...prev.slice(0, -1), { ...last, text: last.text + d }];
            return [...prev, { kind: "agent", key: `a${Date.now()}`, text: d, ts: Date.now(), streaming: true }];
          });
          break;
        }
        case "message.complete": {
          const full = asText(p.text);
          const err = typeof p.error === "string" && p.error ? p.error : typeof p.failure_reason === "string" && p.status === "error" ? p.failure_reason : undefined;
          push((prev) => {
            const idx = prev.map((x) => x.kind === "agent" && x.streaming).lastIndexOf(true);
            if (idx < 0) return full || err ? [...prev, { kind: "agent", key: `a${Date.now()}`, text: full, ts: Date.now(), streaming: false, error: err, interrupted: p.status === "interrupted" }] : prev;
            const cur = prev[idx] as Extract<ChatItem, { kind: "agent" }>;
            // Texte écrit avant un outil : bulle close telle quelle ; la réponse finale va dans la dernière.
            const next = prev.map((x) => (x.kind === "agent" && x.streaming ? { ...x, streaming: false } : x));
            next[idx] = { ...cur, text: full || cur.text, streaming: false, error: err, interrupted: p.status === "interrupted" };
            return next;
          });
          setRunning(false);
          setStatus(null);
          push((prev) => prev.map((x) => (x.kind === "user" && x.queued ? { ...x, queued: false } : x)));
          break;
        }
        case "tool.start":
          push((prev) => [...prev, { kind: "tool", key: `t${String(p.tool_id)}`, name: String(p.name ?? "outil"), label: toolLabel(p), running: true }]);
          break;
        case "tool.complete":
          push((prev) => prev.map((x) => (x.kind === "tool" && x.key === `t${String(p.tool_id)}` ? { ...x, running: false, summary: typeof p.summary === "string" ? p.summary : undefined, durationS: typeof p.duration_s === "number" ? p.duration_s : undefined } : x)));
          break;
        case "status.update":
          if (typeof p.text === "string") setStatus(p.text.slice(0, 200));
          break;
        case "session.title":
          if (typeof p.title === "string") setTitle(p.title);
          break;
        case "session.info":
          if (typeof p.title === "string" && p.title) setTitle(p.title);
          if (typeof p.running === "boolean") setRunning(p.running);
          break;
        case "error":
          setError(typeof p.message === "string" ? p.message : "Erreur de l'agent.");
          setRunning(false);
          break;
      }
    };

    const open = async () => {
      try {
        void call("client.capabilities", { server_requests: true }).catch(() => undefined);
        let r: Record<string, unknown>;
        if (stored.current) {
          r = await call("session.resume", { session_id: stored.current });
          setItems(fromHistory(r.messages));
          const inflight = r.inflight as { assistant?: string; streaming?: boolean } | undefined;
          if (r.running && inflight?.assistant) push((p) => [...p, { kind: "agent", key: `a${Date.now()}`, text: inflight.assistant ?? "", ts: Date.now(), streaming: true }]);
          setRunning(!!r.running);
          for (const q of Array.isArray(r.open_requests) ? (r.open_requests as Array<Record<string, unknown>>) : []) {
            if (typeof q.id === "string" && typeof q.method === "string") onAsk(q.id, q.method, (q.params as Record<string, unknown>) ?? {});
          }
        } else {
          r = await call("session.create", {});
          const st = typeof r.stored_session_id === "string" ? r.stored_session_id : null;
          if (st) {
            stored.current = st;
            onStoredRef.current?.(st);
          }
        }
        sid.current = typeof r.session_id === "string" ? r.session_id : null;
        const info = (r.info ?? {}) as Record<string, unknown>;
        if (typeof info.title === "string" && info.title) setTitle(info.title);
        if (!alive) return;
        retries.current = 0;
        setReady(true);
        setError(null);
        if (initial.current && sid.current) {
          const t = initial.current;
          initial.current = null;
          void submit(t);
        }
      } catch (e) {
        if (alive) setError((e as Error).message || "Ouverture de la conversation impossible.");
      }
    };

    ws.onopen = () => {
      setLink("open");
      ping = window.setInterval(() => void call("gateway.ping").catch(() => undefined), PING_MS);
    };
    ws.onmessage = (ev) => {
      for (const line of String(ev.data).split("\n")) {
        if (!line.trim()) continue;
        let f: Frame;
        try {
          f = JSON.parse(line) as Frame;
        } catch {
          continue;
        }
        if (f.method === "event") {
          const type = String(f.params?.type ?? "");
          if (type === "gateway.ready") void open();
          else if (type === "request.cancel") {
            const id = (f.params?.payload as { id?: string } | undefined)?.id;
            if (id) setAsks((a) => a.filter((x) => x.id !== id));
          } else onEvent(type, (f.params?.payload as Record<string, unknown>) ?? {});
        } else if (typeof f.method === "string" && typeof f.id === "string") {
          onAsk(f.id, f.method, f.params ?? {});
        } else if (typeof f.id === "number") {
          const p = pending.current.get(f.id);
          if (!p) continue;
          pending.current.delete(f.id);
          if (f.error) p.reject(new Error(f.error.message || "Refusé."));
          else p.resolve(f.result ?? {});
        }
      }
    };
    ws.onclose = (ev) => {
      window.clearInterval(ping);
      for (const p of pending.current.values()) p.reject(new Error("Connexion à l'agent fermée."));
      pending.current.clear();
      if (!alive) return;
      setReady(false);
      sid.current = null;
      // 4xxx : refus explicite (session, origine, agent) ; inutile de réessayer en boucle.
      if (ev.code >= 4000 || ev.code === 1008 || retries.current >= MAX_RETRIES) {
        setLink("closed");
        if (ev.code === 4502) setError("La cellule a refusé la connexion.");
        return;
      }
      setLink("reconnecting");
      const delay = Math.min(1000 * 2 ** retries.current++, 15_000);
      window.setTimeout(() => alive && setAttempt((n) => n + 1), delay);
    };
    return () => {
      alive = false;
      window.clearInterval(ping);
      ws.close(1000);
    };
  }, [agentId, attempt, call, push, submit]);

  const retry = useCallback(() => {
    retries.current = 0;
    setAttempt((n) => n + 1);
  }, []);

  return { items, asks, link, ready, running, status, error, title, submit, interrupt, answer, retry, storedId: stored.current };
}
