import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { mockActive } from "../api";
import { Avatar, agentStateOf } from "../components/Avatar";
import { cellColor, cellLabel, PAPERCLIP_COLOR, useCells } from "../cells";
import { useAppearance } from "../appearance";
import { KitImg } from "../design/kit";
import { IconChat, IconChevronLeft, IconExternal, IconPlus, IconSearch, IconTelegram } from "../components/icons";
import { useShell } from "../components/Layout";
import { Badge, EmptyState, ErrorNote, Skeleton } from "../components/ui";
import { useApi, useNow } from "../hooks";
import { openNative } from "../native";
import { ChatView } from "../chat/ChatView";
import type { Agent, Message, Session } from "../types";
import { AGENT_STATE_LABEL, ago, cx, fmtTime, originLabel } from "../util";

export function chatSrc(cell: string, profile: string, sid?: string | null): string {
  const q = new URLSearchParams({ profile });
  if (sid) q.set("resume", sid);
  // Le serveur masque alors le menu, la barre et le panneau de droite de Hermes : seule la conversation reste.
  q.set("embed", "cockpit");
  return `/c/${encodeURIComponent(cell)}/chat?${q.toString()}`;
}

export function SalonsPage() {
  const { org } = useShell();
  const [params, setParams] = useSearchParams();
  const agentId = params.get("agent");
  const session = params.get("session");
  const [filter, setFilter] = useState("");
  const cells = useCells();
  const groups = [...cells.map((c) => c.id), "paperclip"];
  const now = useNow(30_000);
  // Une nouvelle conversation reçoit son identifiant stocké après création : l'URL le prend, mais la vue
  // de chat ne doit pas se recharger pour autant (même conversation). Chaque « Nouvelle » repart de zéro.
  const [newNonce, setNewNonce] = useState(0);
  const [listBump, setListBump] = useState(0);
  const adopted = useRef<{ key: string; sid: string } | null>(null);

  const chatAgents = useMemo(
    () =>
      (org?.agents ?? [])
        .filter((a) => a.chat)
        .sort((a, b) => Number(b.role === "maitre") - Number(a.role === "maitre") || a.name.localeCompare(b.name, "fr")),
    [org],
  );
  const agent = chatAgents.find((a) => a.id === agentId);
  const shown = chatAgents.filter((a) => !filter.trim() || a.name.toLowerCase().includes(filter.trim().toLowerCase()));

  const set = (next: { agent?: string | null; session?: string | null }) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === undefined) p.delete(k);
      else p.set(k, v);
    }
    p.delete("q");
    if (next.session === "new") setNewNonce((n) => n + 1);
    setParams(p);
  };

  const convKey = session === "new" ? `${agentId}:new:${newNonce}` : adopted.current?.sid === session ? adopted.current.key : `${agentId}:${session}`;
  const onStored = useCallback(
    (sid: string) => {
      adopted.current = { key: convKey, sid };
      const p = new URLSearchParams(window.location.search);
      p.set("session", sid);
      p.delete("q");
      setParams(p, { replace: true });
      setListBump((n) => n + 1);
    },
    // Appelé pendant que l'URL vaut encore session=new : convKey est alors celui de la nouvelle conversation.
    [convKey, setParams],
  );

  const stage = agent && session ? "conv" : agent ? "sessions" : "agents";
  const ask = params.get("q");

  return (
    <div className="salons" data-stage={stage}>
      <section className="pane pane-agents" aria-labelledby="salons-agents">
        <div className="pane-head">
          <h1 className="pane-h1" id="salons-agents">
            Salons
          </h1>
          <span className="faint small">{chatAgents.length || ""}</span>
        </div>
        <div className="pane-search input-icon">
          <IconSearch size={15} />
          <input className="input" placeholder="Trouver un agent" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Trouver un agent" />
        </div>
        {!org && (
          <div className="stack-sm pad">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Skeleton key={i} h={48} r={12} />
            ))}
          </div>
        )}
        <div className="thread-scroll">
          {groups.map((g) => {
            const list = shown.filter((a) => (g === "paperclip" ? a.kind === "paperclip" : a.kind !== "paperclip" && a.cell === g));
            if (!list.length) return null;
            return (
              <div key={g} className="thread-group" style={{ "--cell": g === "paperclip" ? PAPERCLIP_COLOR : cellColor(g) } as CSSProperties}>
                <div className="thread-group-head">
                  <span className="pill-swatch" aria-hidden="true" />
                  {g === "paperclip" ? "Paperclip" : cellLabel(g)}
                </div>
                <ul className="thread-list">
                  {list.map((a) => {
                    const st = agentStateOf(a);
                    return (
                      <li key={a.id}>
                        <button type="button" className={cx("thread", a.id === agentId && "is-active")} aria-current={a.id === agentId ? "true" : undefined} onClick={() => set({ agent: a.id, session: null })}>
                          <Avatar agent={a} size={34} />
                          <span className="thread-text">
                            <span className="thread-title">{a.name}</span>
                            <span className={cx("thread-sub", `st-${st}`)}>{AGENT_STATE_LABEL[st]}</span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
          {org && shown.length === 0 && <p className="muted small pad">Aucun agent ne porte ce nom.</p>}
        </div>
      </section>

      <section className="pane pane-sessions" aria-label="Conversations de l'agent">
        {agent ? (
          <SessionsPane agent={agent} session={session} now={now} bump={listBump} onBack={() => set({ agent: null, session: null })} onPick={(sid) => set({ session: sid })} />
        ) : (
          <div className="pane-empty">
            <IconChat size={22} />
            <p>Choisis un agent pour voir ses conversations, celles de Telegram comme celles du cockpit.</p>
          </div>
        )}
      </section>

      <section className="pane pane-conv" aria-label="Conversation">
        {agent && session ? (
          <Conversation key={convKey} agent={agent} session={session} ask={session === "new" ? ask : null} onStored={onStored} onBack={() => set({ session: null })} />
        ) : (
          <div className="conv-empty">
            <KitImg robot="m02" size={132} className="conv-robot" />
            <h2 className="h3">{agent ? `Parle avec ${agent.name}` : "Un salon par agent"}</h2>
            <p className="muted">{agent ? "Reprends une conversation à gauche ou démarre-en une nouvelle." : "Choisis un agent, puis une conversation. Tout ce qui se dit sur Telegram se retrouve ici."}</p>
            {agent && agent.kind === "hermes" && (
              <button type="button" className="btn btn-primary" onClick={() => set({ session: "new" })}>
                <IconPlus size={15} /> Nouvelle conversation
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

function SessionsPane({ agent, session, now, bump, onBack, onPick }: { agent: Agent; session: string | null; now: number; bump: number; onBack: () => void; onPick: (sid: string) => void }) {
  const { data, error, loading, unavailable, reload } = useApi<Session[]>(`/api/agents/${encodeURIComponent(agent.id)}/sessions`, 30_000);
  useEffect(() => {
    if (bump) void reload();
    // reload change à chaque rendu de useApi ; seul le signal compte ici.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bump]);
  const sessions = Array.isArray(data) ? [...data].sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)) : [];
  const canNew = agent.kind === "hermes" && !!agent.cell;
  return (
    <>
      <div className="pane-head">
        <button type="button" className="icon-btn only-mobile" onClick={onBack} aria-label="Retour à la liste des agents">
          <IconChevronLeft />
        </button>
        <div className="pane-title">
          <span className="strong">{agent.name}</span>
          <span className="faint small">{sessions.length ? `${sessions.length} conversations` : "Conversations"}</span>
        </div>
        {canNew && (
          <button type="button" className={cx("btn btn-primary btn-sm", session === "new" && "is-on")} onClick={() => onPick("new")}>
            <IconPlus size={14} /> Nouvelle
          </button>
        )}
      </div>
      {loading && !data && (
        <div className="stack-sm pad">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} h={58} r={12} />
          ))}
        </div>
      )}
      {unavailable ? (
        <div className="pane-empty">
          <p>{agent.kind === "paperclip" ? "Les conversations avec les agents Paperclip se font dans Paperclip." : "Conversations pas encore disponibles."}</p>
        </div>
      ) : (
        error && (
          <div className="pad">
            <ErrorNote error={error} onRetry={() => void reload()} compact />
          </div>
        )
      )}
      {data && sessions.length === 0 && (
        <div className="pane-empty">
          <p>Aucune conversation pour l'instant.</p>
          {canNew && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onPick("new")}>
              Démarrer la première
            </button>
          )}
        </div>
      )}
      <ul className="thread-list thread-scroll">
        {sessions.map((s) => (
          <li key={s.id}>
            <button type="button" className={cx("thread thread-session", s.id === session && "is-active")} aria-current={s.id === session ? "true" : undefined} onClick={() => onPick(s.id)}>
              <span className={cx("origin", `origin-${s.source}`)} aria-hidden="true">
                {s.source === "telegram" ? <IconTelegram size={14} /> : <IconChat size={14} />}
              </span>
              <span className="thread-text">
                <span className="thread-title">{s.title ?? "Sans titre"}</span>
                <span className="thread-sub">
                  {originLabel(s.source)} · {s.messageCount} messages · {ago(s.lastActivityAt, now)}
                </span>
              </span>
              {!s.ended && <span className="live-pip" title="En cours" />}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function Conversation({ agent, session, ask, onStored, onBack }: { agent: Agent; session: string; ask: string | null; onStored: (sid: string) => void; onBack: () => void }) {
  const canChat = agent.kind === "hermes" && !!agent.cell && !!agent.profile;
  const [title, setTitle] = useState<string | null>(null);
  const [sid, setSid] = useState(session);
  const native = canChat ? chatSrc(agent.cell!, agent.profile!, sid === "new" ? null : sid) : null;
  const color = cellColor(agent.cell, "var(--line-strong)");
  const stored = useCallback(
    (id: string) => {
      setSid(id);
      onStored(id);
    },
    [onStored],
  );

  return (
    <div className="conv" style={{ "--cell": color } as CSSProperties}>
      <div className="pane-head conv-head">
        <button type="button" className="icon-btn only-mobile" onClick={onBack} aria-label="Retour aux conversations">
          <IconChevronLeft />
        </button>
        <Avatar agent={agent} size={34} />
        <div className="pane-title">
          <span className="strong">{agent.name}</span>
          <span className="faint small">{title ?? (sid === "new" ? "Nouvelle conversation" : "Conversation")}</span>
        </div>
        {native && !mockActive && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void openNative(native)} title="Écran natif de Hermes (terminal), pour les commandes avancées">
            <IconExternal size={14} /> <span className="hide-sm">Écran natif</span>
          </button>
        )}
      </div>
      {!canChat ? (
        <div className="conv-empty">
          <p className="muted">La conversation avec les agents Paperclip se fait dans Paperclip.</p>
          <Link className="btn btn-ghost" to="/paperclip">
            Voir Paperclip
          </Link>
        </div>
      ) : mockActive ? (
        <Transcript agent={agent} session={session} />
      ) : (
        <ChatView agent={agent} session={session} initialPrompt={ask} onStored={stored} onTitle={setTitle} />
      )}
    </div>
  );
}

/** Mode démo : relecture de la conversation (messages de l'API), à la place de l'écran natif. */
function Transcript({ agent, session }: { agent: Agent; session: string }) {
  const { data, loading } = useApi<{ messages: Message[] }>(session === "new" ? null : `/api/agents/${encodeURIComponent(agent.id)}/sessions/${encodeURIComponent(session)}/messages`);
  const msgs = data?.messages ?? [];
  const appearance = useAppearance();
  return (
    <div className="transcript">
      <div className="transcript-scroll">
        {session === "new" && (
          <EmptyState robot={appearance.modelOf(agent)} title={`Nouvelle conversation avec ${agent.name}`}>
            Mode démo : l'écran natif de la cellule s'ouvrirait ici, prêt à recevoir ton premier message.
          </EmptyState>
        )}
        {loading && (
          <div className="stack-sm">
            <Skeleton h={60} w="70%" r={16} />
            <Skeleton h={80} w="60%" r={16} />
          </div>
        )}
        {msgs.map((m) =>
          m.role === "tool" ? (
            <div key={m.id} className="msg-tool mono">
              {m.content}
            </div>
          ) : (
            <div key={m.id} className={cx("msg", m.role === "user" ? "is-me" : "is-agent")}>
              {m.role !== "user" && <Avatar agent={agent} size={28} showState={false} />}
              <div className="msg-bubble">
                <p>{m.content}</p>
                <span className="msg-meta">
                  {fmtTime(m.ts)}
                  {m.origin === "telegram" && (
                    <>
                      {" "}
                      · <IconTelegram size={11} /> Telegram
                    </>
                  )}
                </span>
              </div>
            </div>
          ),
        )}
      </div>
      <div className="composer composer-dock" aria-disabled="true">
        <input className="composer-field" placeholder="Mode démo : l'envoi se fait dans l'écran natif" disabled aria-label="Message" />
        <Badge>démo</Badge>
      </div>
    </div>
  );
}
