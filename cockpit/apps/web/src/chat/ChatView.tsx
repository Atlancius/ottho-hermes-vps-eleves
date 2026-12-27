import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Avatar } from "../components/Avatar";
import { IconAlert, IconCheck, IconPause, IconRefresh, IconSend, IconWrench } from "../components/icons";
import { Badge, EmptyState, ErrorNote, Skeleton } from "../components/ui";
import { useAppearance } from "../appearance";
import { Markdown } from "../markdown";
import type { Agent } from "../types";
import { cx, fmtTime } from "../util";
import type { ChatAsk } from "./asks";
import { type ChatItem, useHermesChat } from "./useHermesChat";

const CHOICE_LABEL: Record<string, string> = { once: "Autoriser une fois", session: "Autoriser pour la conversation", deny: "Refuser" };

/** Conversation en direct avec un agent Hermes : transcription, questions de l'agent, zone de saisie. */
export function ChatView({ agent, session, initialPrompt, onStored, onTitle }: { agent: Agent; session: string; initialPrompt?: string | null; onStored?: (id: string) => void; onTitle?: (t: string) => void }) {
  const chat = useHermesChat({ agentId: agent.id, session, initialPrompt, onStored });
  const appearance = useAppearance();
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [text, setText] = useState("");
  const fieldId = useId();
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (chat.title) onTitle?.(chat.title);
  }, [chat.title, onTitle]);

  // Défilement collé en bas tant que l'utilisateur n'est pas remonté lire plus haut.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [chat.items, chat.asks, chat.status]);

  // Hauteur de la zone de saisie : suit le texte, jusqu'à 8 lignes.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    // Vide : hauteur d'une ligne (Chrome compte le texte indicatif replié dans scrollHeight).
    if (text) el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const send = async () => {
    const t = text.trim();
    if (!t || !chat.ready) return;
    setText("");
    stick.current = true;
    if (!(await chat.submit(t))) setText(t);
  };

  const loadingFirst = !chat.ready && chat.items.length === 0 && chat.link !== "closed";

  return (
    <div className="transcript chat">
      <div
        className="transcript-scroll"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        aria-live="polite"
        aria-busy={chat.running}
      >
        {loadingFirst && session !== "new" && (
          <div className="stack-sm">
            <Skeleton h={56} w="60%" r={16} />
            <Skeleton h={80} w="70%" r={16} />
          </div>
        )}
        {chat.ready && chat.items.length === 0 && !initialPrompt && (
          <EmptyState robot={appearance.modelOf(agent)} title={`Écris à ${agent.name}`}>
            La conversation est ouverte. Elle restera dans le Salon, avec celles de Telegram.
          </EmptyState>
        )}
        {chat.items.map((it) => (
          <Item key={it.key} it={it} agent={agent} />
        ))}
        {chat.asks.map((a) => (
          <AskCard key={a.id} ask={a} onAnswer={chat.answer} />
        ))}
        {chat.running && (
          <div className="chat-status" role="status">
            <span className="spinner" aria-hidden="true" />
            <span>{chat.status ?? `${agent.name} travaille…`}</span>
          </div>
        )}
        {chat.error && <ErrorNote error={chat.error} compact onRetry={chat.link === "closed" ? chat.retry : undefined} />}
      </div>

      {chat.link !== "open" && (
        <div className={cx("chat-link", chat.link === "closed" && "is-off")} role="status">
          {chat.link === "closed" ? (
            <>
              <IconAlert size={14} /> Connexion à {agent.name} perdue.
              <button type="button" className="btn btn-ghost btn-sm" onClick={chat.retry}>
                <IconRefresh size={14} /> Reconnecter
              </button>
            </>
          ) : (
            <>
              <span className="spinner" aria-hidden="true" /> {chat.link === "connecting" ? `Connexion à ${agent.name}…` : "Reconnexion…"}
            </>
          )}
        </div>
      )}

      <form
        className="composer composer-dock is-live"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <label htmlFor={fieldId} className="sr-only">
          Message pour {agent.name}
        </label>
        <textarea
          id={fieldId}
          ref={field}
          className="composer-field"
          rows={1}
          placeholder={chat.ready ? `Message pour ${agent.name}…` : "Ouverture de la conversation…"}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          disabled={chat.link === "closed"}
          autoFocus
        />
        {chat.running && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={chat.interrupt} title="Arrêter le tour en cours">
            <IconPause size={14} /> <span className="hide-sm">Arrêter</span>
          </button>
        )}
        <button type="submit" className="btn btn-primary" disabled={!chat.ready || !text.trim()}>
          <IconSend size={15} /> <span className="hide-sm">Envoyer</span>
        </button>
      </form>
    </div>
  );
}

function Item({ it, agent }: { it: ChatItem; agent: Agent }) {
  if (it.kind === "tool") {
    return (
      <div className={cx("chat-tool", it.running && "is-running")}>
        {it.running ? <span className="spinner" aria-hidden="true" /> : <IconWrench size={12} />}
        <span className="mono">{it.name}</span>
        {it.label && <span className="chat-tool-label">{it.label}</span>}
        {it.durationS !== undefined && <span className="faint">{it.durationS < 1 ? "<1 s" : `${Math.round(it.durationS)} s`}</span>}
      </div>
    );
  }
  if (it.kind === "user") {
    return (
      <div className="msg is-me">
        <div className="msg-bubble">
          <p className="chat-plain">{it.text}</p>
          <span className="msg-meta">
            {it.ts ? fmtTime(it.ts) : ""}
            {it.queued && <Badge>en file</Badge>}
          </span>
        </div>
      </div>
    );
  }
  return (
    <div className="msg is-agent">
      <Avatar agent={agent} size={28} showState={false} />
      <div className={cx("msg-bubble", it.error && "is-error")}>
        {it.text ? <Markdown source={it.text} /> : it.streaming ? <span className="chat-dots" aria-label="En train d'écrire" /> : null}
        {it.streaming && it.text && <span className="chat-caret" aria-hidden="true" />}
        {it.error && (
          <p className="chat-error">
            <IconAlert size={13} /> {it.error}
          </p>
        )}
        <span className="msg-meta">
          {it.ts ? fmtTime(it.ts) : ""}
          {it.interrupted && " · interrompu"}
        </span>
      </div>
    </div>
  );
}

export function AskCard({ ask, onAnswer }: { ask: ChatAsk; onAnswer: (id: string, result: Record<string, unknown>) => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  if (ask.kind === "approval") {
    return (
      <div className="card chat-ask" role="group" aria-label="Approbation demandée">
        <div className="row" style={{ gap: 8 }}>
          <IconAlert size={16} />
          <strong>L'agent demande ton accord</strong>
        </div>
        {ask.description && <p className={cx("muted small", ask.planned && "chat-plan")}>{ask.description}</p>}
        {ask.jobs.length > 0 && (
          <>
            <strong className="small">{ask.jobs.length > 1 ? `Ton accord crée ces ${ask.jobs.length} tâches planifiées :` : "Ton accord crée cette tâche planifiée :"}</strong>
            <ol className="chat-jobs small">
              {ask.jobs.map((j, i) => (
                <li key={i} value={j.index}>
                  <strong>{j.name}</strong>
                  {j.summary && <span className="muted chat-plan">{j.summary}</span>}
                </li>
              ))}
            </ol>
          </>
        )}
        {ask.command && <pre className="pre chat-cmd">{ask.command}</pre>}
        <div className="btn-row">
          {ask.choices.map((c) => (
            <button key={c} type="button" className={cx("btn btn-sm", c === "deny" ? "btn-ghost" : "btn-primary")} onClick={() => onAnswer(ask.id, { choice: c })}>
              {c !== "deny" && <IconCheck size={13} />} {CHOICE_LABEL[c] ?? c}
            </button>
          ))}
        </div>
      </div>
    );
  }
  return (
    <form
      className="card chat-ask"
      onSubmit={(e) => {
        e.preventDefault();
        onAnswer(ask.id, { answers });
      }}
    >
      <strong>L'agent te pose {ask.questions.length > 1 ? "des questions" : "une question"}</strong>
      {ask.questions.map((q) => (
        <label key={q.qid} className="stack-sm">
          <span>{q.question}</span>
          {q.choices.length ? (
            <div className="btn-row">
              {q.choices.map((c) => (
                <button key={c} type="button" className={cx("btn btn-sm", answers[q.qid] === c ? "btn-primary" : "btn-ghost")} onClick={() => setAnswers((a) => ({ ...a, [q.qid]: c }))}>
                  {c}
                </button>
              ))}
            </div>
          ) : (
            <input className="input" value={answers[q.qid] ?? ""} onChange={(e) => setAnswers((a) => ({ ...a, [q.qid]: e.target.value }))} />
          )}
        </label>
      ))}
      <div className="btn-row">
        <button type="submit" className="btn btn-primary btn-sm">
          <IconSend size={13} /> Répondre
        </button>
      </div>
    </form>
  );
}
