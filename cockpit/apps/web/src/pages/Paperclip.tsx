import { useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { patch, post, toApiError } from "../api";
import { Avatar } from "../components/Avatar";
import { IconExternal, IconPlus } from "../components/icons";
import { Badge, EmptyState, ErrorNote, Eyebrow, Loading, Modal, PageHeader, Skeleton, Tabs, TechDetails, Unavailable } from "../components/ui";
import { arrayOf } from "../files/fs";
import { useApi, useNow, useOrgIndex } from "../hooks";
import { useTabParam } from "../tabs";
import type { State } from "../types";
import { ago, fmtDate } from "../util";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
/** publicUrl : adresse publique de l'interface native de Paperclip (COCKPIT_PAPERCLIP_HOST), ou null. */
type Overview = { agents: Obj[]; issues: unknown; runs: unknown; costs: unknown; asOf: number | null; publicUrl?: string | null };

const TABS = ["agents", "taches", "approbations", "routines", "runs", "couts"] as const;
const ISSUE_STATUS: Record<string, string> = { backlog: "En réserve", todo: "À faire", in_progress: "En cours", in_review: "En relecture", blocked: "Bloquée", done: "Terminée", cancelled: "Annulée" };
const PC_STATUS: Record<string, string> = { running: "Au travail", active: "Actif", idle: "Disponible", paused: "En pause", pending: "En attente", error: "En erreur", failed: "En échec" };
const PRIORITY: Record<string, string> = { low: "Basse", medium: "Moyenne", high: "Haute", urgent: "Urgente" };

function agentTone(st: string): State {
  if (/error|failed/.test(st)) return "error";
  if (/paused|pending/.test(st)) return "warn";
  if (/idle|running|active|working/.test(st)) return "ok";
  return "unknown";
}
function runTone(st: string): State {
  if (/fail|error|timed_out|cancel/.test(st)) return "error";
  if (/run|queued|pending/.test(st)) return "warn";
  if (/succe|done|ok|complete/.test(st)) return "ok";
  return "unknown";
}

export function PaperclipPage() {
  const ov = useApi<Overview>("/api/paperclip/overview", 30_000);
  const [tab, setTab] = useTabParam(TABS, "agents");
  const now = useNow(15_000);
  const orgIdx = useOrgIndex();
  const pcAgents = (ov.data?.agents ?? []).filter(isObj);
  const agentName = (id: unknown) => s(pcAgents.find((a) => a.id === id)?.name) || (id ? `${s(id).slice(0, 8)}…` : "—");

  return (
    <div className="page page-wide pc-page">
      <PageHeader eyebrow="Production · atelier" eyebrowDot="#858D72" title="Paperclip" sub="L'atelier de feutrine : ses agents, leurs tâches, les approbations qui t'attendent, les routines et ce que tout cela coûte.">
        {ov.data && <span className="faint small">relevé {ago(ov.data.asOf, now)}</span>}
        {ov.data?.publicUrl && (
          <a className="btn btn-ghost btn-sm" href={ov.data.publicUrl} target="_blank" rel="noopener noreferrer">
            Ouvrir Paperclip natif <IconExternal size={14} />
            <span className="sr-only">(nouvel onglet)</span>
          </a>
        )}
      </PageHeader>
      {ov.loading && !ov.data && <PcSkeleton />}
      {ov.unavailable ? <Unavailable what="Pilotage des agents, tâches, approbations et coûts Paperclip (fonction paperclip)." /> : ov.error && <ErrorNote error={ov.error} onRetry={() => void ov.reload()} />}
      {ov.data && (
        <>
          <PcStats agents={pcAgents} issues={arrayOf(ov.data.issues).filter(isObj)} costs={ov.data.costs} />
          <Tabs
            accent="#BC784F"
            label="Sections Paperclip"
            active={tab}
            onChange={setTab}
            tabs={[
              { id: "agents", label: "Agents" },
              { id: "taches", label: "Tâches" },
              { id: "approbations", label: "Approbations" },
              { id: "routines", label: "Routines" },
              { id: "runs", label: "Runs" },
              { id: "couts", label: "Coûts" },
            ]}
          />
          <div role="tabpanel" aria-labelledby={`tab-${tab}`} className="stack">
            {tab === "agents" && <AgentsTab agents={pcAgents} orgIdx={orgIdx} now={now} reload={ov.reload} />}
            {tab === "taches" && <IssuesTab issues={arrayOf(ov.data.issues).filter(isObj)} agents={pcAgents} agentName={agentName} reload={ov.reload} />}
            {tab === "approbations" && <ApprovalsTab />}
            {tab === "routines" && <RoutinesTab agentName={agentName} />}
            {tab === "runs" && <RunsTab runs={arrayOf(ov.data.runs).filter(isObj)} agentName={agentName} now={now} />}
            {tab === "couts" && <CostsTab costs={ov.data.costs} />}
          </div>
        </>
      )}
    </div>
  );
}

function PcSkeleton() {
  return (
    <div className="stack">
      <div className="pc-stats">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} h={96} r={18} />
        ))}
      </div>
      <Skeleton h={320} r={20} />
    </div>
  );
}

function PcStats({ agents, issues, costs }: { agents: Obj[]; issues: Obj[]; costs: unknown }) {
  const open = issues.filter((i) => !/done|cancel/.test(s(i.status))).length;
  const blocked = issues.filter((i) => s(i.status) === "blocked").length;
  const c = isObj(costs) ? costs : {};
  const spend = typeof c.spendCents === "number" ? c.spendCents / 100 : null;
  const budget = typeof c.budgetCents === "number" ? c.budgetCents / 100 : null;
  const pct = spend !== null && budget ? Math.min(100, (spend / budget) * 100) : null;
  const money = (v: number) => `${v.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;
  return (
    <div className="pc-stats">
      <div className="card pc-stat felt-f01">
        <span className="eyebrow">Agents</span>
        <strong>{agents.length}</strong>
        <span className="faint small">{agents.filter((a) => /error/.test(s(a.status))).length} en erreur</span>
      </div>
      <div className="card pc-stat felt-f02">
        <span className="eyebrow">Tâches ouvertes</span>
        <strong>{open}</strong>
        <span className="faint small">{blocked} bloquée(s)</span>
      </div>
      <div className="card pc-stat felt-f03">
        <span className="eyebrow">Dépense du mois</span>
        <strong>{spend !== null ? money(spend) : "—"}</strong>
        {pct !== null && (
          <span className="mini-bar" aria-hidden="true">
            <span style={{ width: `${pct}%` }} />
          </span>
        )}
        <span className="faint small">{budget !== null ? `sur ${money(budget)} de budget` : "budget inconnu"}</span>
      </div>
    </div>
  );
}

function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (key: string, fn: () => Promise<unknown>, ok: string, after?: () => void) => {
    setBusy(key);
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text: ok });
      after?.();
    } catch (e) {
      setMsg({ ok: false, text: toApiError(e).message });
    } finally {
      setBusy(null);
    }
  };
  const note = msg ? (
    msg.ok ? (
      <div className="note note-ok note-compact" role="status">
        <span>{msg.text}</span>
      </div>
    ) : (
      <ErrorNote error={msg.text} compact />
    )
  ) : null;
  return { busy, run, note };
}

function AgentsTab({ agents, orgIdx, now, reload }: { agents: Obj[]; orgIdx: ReturnType<typeof useOrgIndex>; now: number; reload: () => Promise<void> }) {
  const { busy, run, note } = useAction();
  const byPc = new Map([...orgIdx.values()].filter((a) => a.paperclip_id).map((a) => [a.paperclip_id!, a]));
  const ACTIONS: Array<{ a: string; label: string; when: (st: string) => boolean }> = [
    { a: "pause", label: "Mettre en pause", when: (st) => !/paused/.test(st) },
    { a: "resume", label: "Reprendre", when: (st) => /paused/.test(st) },
    { a: "wakeup", label: "Réveiller", when: (st) => !/paused/.test(st) },
    { a: "clear-error", label: "Effacer l'erreur", when: (st) => /error/.test(st) },
  ];
  return (
    <section className="stack" aria-label="Agents Paperclip">
      {note}
      {agents.length === 0 && <div className="card"><EmptyState robot="m03" title="Aucun agent dans l'atelier">Les agents Paperclip apparaîtront ici dès qu'ils seront créés.</EmptyState></div>}
      <ul className="list card">
        {agents.map((a) => {
          const id = s(a.id);
          const st = s(a.status) || "unknown";
          const org = byPc.get(id);
          return (
            <li key={id} className="list-row">
              {org ? <Avatar agent={org} size={40} /> : <Avatar agent={{ id, kind: "paperclip", role: "paperclip", status: "active" }} size={40} showState={false} />}
              <div className="list-main">
                <span className="list-title">{org ? <Link to={`/agents/${encodeURIComponent(org.id)}`}>{s(a.name)}</Link> : s(a.name)}</span>
                <span className="small">
                  <Badge tone={agentTone(st)}>{PC_STATUS[st] ?? st}</Badge> <span className="muted">dernier battement {ago(a.lastHeartbeatAt as number | null, now)}</span>
                </span>
              </div>
              <div className="btn-row">
                {ACTIONS.filter((x) => x.when(st)).map((x) => (
                  <button key={x.a} type="button" className={x.a === "pause" ? "btn btn-danger-ghost btn-sm" : "btn btn-ghost btn-sm"} disabled={busy !== null} onClick={() => void run(`${id}:${x.a}`, () => post(`/api/paperclip/agents/${id}/${x.a}`), `${s(a.name)} : ${x.label.toLowerCase()} demandé.`, () => void reload())}>
                    {busy === `${id}:${x.a}` ? "…" : x.label}
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="muted small">La mise en pause demande ton code TOTP.</p>
    </section>
  );
}

function IssuesTab({ issues, agents, agentName, reload }: { issues: Obj[]; agents: Obj[]; agentName: (id: unknown) => string; reload: () => Promise<void> }) {
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState<string>("open");
  const shown = useMemo(() => issues.filter((i) => (filter === "all" ? true : filter === "open" ? !/done|cancel/.test(s(i.status)) : s(i.status) === filter)), [issues, filter]);
  return (
    <section className="stack" aria-label="Tâches Paperclip">
      <div className="row-between">
        <div className="pills" role="group" aria-label="Filtrer les tâches">
          {[["open", "Ouvertes"], ["in_progress", "En cours"], ["blocked", "Bloquées"], ["done", "Terminées"], ["all", "Toutes"]].map(([k, l]) => (
            <button key={k} type="button" className={`pill ${filter === k ? "is-on" : ""}`} aria-pressed={filter === k} onClick={() => setFilter(k)}>
              {l}
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => setCreating(true)}>
          <IconPlus size={14} /> Nouvelle tâche
        </button>
      </div>
      {shown.length === 0 && <div className="card"><EmptyState compact robot="m03" title="Aucune tâche dans ce filtre">Change de filtre ou crée une nouvelle tâche pour un agent de l'atelier.</EmptyState></div>}
      <ul className="list card">
        {shown.map((i) => (
          <li key={s(i.id)} className="list-row">
            <div className="list-main">
              <button type="button" className="linklike list-title" onClick={() => setOpen(s(i.id))}>
                {s(i.identifier) && <span className="mono small muted">{s(i.identifier)} </span>}
                {s(i.title) || "Sans titre"}
              </button>
              <span className="small muted">
                {ISSUE_STATUS[s(i.status)] ?? s(i.status)} · priorité {PRIORITY[s(i.priority)] ?? (s(i.priority) || "—")} · {agentName(i.assigneeAgentId)}
              </span>
            </div>
            <Badge tone={/done/.test(s(i.status)) ? "ok" : /blocked/.test(s(i.status)) ? "error" : "neutral"}>{ISSUE_STATUS[s(i.status)] ?? (s(i.status) || "?")}</Badge>
          </li>
        ))}
      </ul>
      {open && <IssueModal id={open} agents={agents} agentName={agentName} onClose={() => setOpen(null)} onChanged={() => void reload()} />}
      {creating && <NewIssueModal agents={agents} onClose={() => setCreating(false)} onCreated={() => { setCreating(false); void reload(); }} />}
    </section>
  );
}

function NewIssueModal({ agents, onClose, onCreated }: { agents: Obj[]; onClose: () => void; onCreated: () => void }) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [assignee, setAssignee] = useState("");
  const [priority, setPriority] = useState("medium");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const id = useId();
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await post("/api/paperclip/issues", { title: title.trim(), ...(description.trim() ? { description: description.trim() } : {}), ...(assignee ? { assigneeAgentId: assignee } : {}), priority });
      onCreated();
    } catch (e) {
      setErr(toApiError(e).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title="Nouvelle tâche Paperclip"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Annuler
          </button>
          <button type="submit" form={`${id}-f`} className="btn btn-primary" disabled={busy || title.trim().length < 3}>
            {busy ? "Création…" : "Créer"}
          </button>
        </>
      }
    >
      <form id={`${id}-f`} className="stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <div className="field">
          <label htmlFor={`${id}-t`}>Titre (3 à 200 caractères)</label>
          <input id={`${id}-t`} className="input" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </div>
        <div className="field">
          <label htmlFor={`${id}-d`}>Description</label>
          <textarea id={`${id}-d`} className="input textarea" rows={5} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="grid-2">
          <div className="field">
            <label htmlFor={`${id}-a`}>Assignée à</label>
            <select id={`${id}-a`} className="input" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value="">Personne</option>
              {agents.map((a) => (
                <option key={s(a.id)} value={s(a.id)}>
                  {s(a.name)}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}-p`}>Priorité</label>
            <select id={`${id}-p`} className="input" value={priority} onChange={(e) => setPriority(e.target.value)}>
              {Object.entries(PRIORITY).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </div>
        </div>
        {err && <ErrorNote error={err} compact />}
      </form>
    </Modal>
  );
}

function IssueModal({ id, agents, agentName, onClose, onChanged }: { id: string; agents: Obj[]; agentName: (id: unknown) => string; onClose: () => void; onChanged: () => void }) {
  const { data, error, loading, reload } = useApi<{ issue: Obj; comments: unknown; approvals: unknown }>(`/api/paperclip/issues/${encodeURIComponent(id)}`);
  const [comment, setComment] = useState("");
  const { busy, run, note } = useAction();
  const fid = useId();
  const issue = data?.issue;
  const comments = arrayOf(data?.comments).filter(isObj);
  const change = (body: Obj, label: string) => void run("patch", () => patch(`/api/paperclip/issues/${encodeURIComponent(id)}`, body), label, () => { void reload(); onChanged(); });
  return (
    <Modal open onClose={onClose} title={issue ? s(issue.title) || "Tâche" : "Tâche"} wide>
      <div className="stack">
        {loading && !data && <Loading />}
        {error && <ErrorNote error={error} compact />}
        {issue && (
          <>
            <div className="grid-2">
              <div className="field">
                <label htmlFor={`${fid}-s`}>Statut</label>
                <select id={`${fid}-s`} className="input" value={s(issue.status)} disabled={busy !== null} onChange={(e) => change({ status: e.target.value }, "Statut mis à jour.")}>
                  {!ISSUE_STATUS[s(issue.status)] && <option value={s(issue.status)}>{s(issue.status)}</option>}
                  {Object.entries(ISSUE_STATUS).map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor={`${fid}-a`}>Assignée à</label>
                <select id={`${fid}-a`} className="input" value={s(issue.assigneeAgentId)} disabled={busy !== null} onChange={(e) => change({ assigneeAgentId: e.target.value || null }, "Assignation mise à jour.")}>
                  <option value="">Personne</option>
                  {agents.map((a) => (
                    <option key={s(a.id)} value={s(a.id)}>
                      {s(a.name)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {note}
            {s(issue.description) && <pre className="pre card">{s(issue.description)}</pre>}
            <section className="stack-sm" aria-label="Commentaires">
              <Eyebrow>Commentaires ({comments.length})</Eyebrow>
              {comments.length === 0 && <p className="muted small">Aucun commentaire.</p>}
              <ul className="list card">
                {comments.map((c, i) => (
                  <li key={s(c.id) || i} className="list-row">
                    <div className="list-main">
                      <span className="small muted">
                        {c.authorAgentId ? agentName(c.authorAgentId) : s(c.authorUserId) || s(c.author) || "—"} · {fmtDate((c.createdAt ?? null) as string | null)}
                      </span>
                      <span className="pre-wrap">{s(c.body)}</span>
                    </div>
                  </li>
                ))}
              </ul>
              <form className="stack-sm" onSubmit={(e) => { e.preventDefault(); if (comment.trim()) void run("comment", () => post(`/api/paperclip/issues/${encodeURIComponent(id)}/comments`, { body: comment.trim() }), "Commentaire ajouté.", () => { setComment(""); void reload(); }); }}>
                <label htmlFor={`${fid}-c`} className="sr-only">
                  Nouveau commentaire
                </label>
                <textarea id={`${fid}-c`} className="input textarea" rows={3} placeholder="Ajouter un commentaire…" value={comment} onChange={(e) => setComment(e.target.value)} />
                <button type="submit" className="btn btn-primary btn-sm" disabled={!comment.trim() || busy !== null}>
                  {busy === "comment" ? "Envoi…" : "Commenter"}
                </button>
              </form>
            </section>
            <TechDetails data={data} />
          </>
        )}
      </div>
    </Modal>
  );
}

function ApprovalsTab() {
  const { data, error, loading, reload } = useApi<unknown>("/api/paperclip/approvals", 30_000);
  const [decision, setDecision] = useState<{ id: string; d: "approve" | "reject" | "request-revision"; label: string } | null>(null);
  const [noteText, setNoteText] = useState("");
  const { busy, run, note } = useAction();
  const items = arrayOf(data).filter(isObj);
  const pending = items.filter((a) => /pending|revision/.test(s(a.status)) || !s(a.status));
  const done = items.filter((a) => !pending.includes(a));
  const LABEL = { approve: "Approuver", reject: "Rejeter", "request-revision": "Demander une révision" } as const;
  const nid = useId();
  return (
    <section className="stack" aria-label="Approbations">
      {note}
      {loading && !data && <Loading />}
      {error && <ErrorNote error={error} onRetry={() => void reload()} compact />}
      {data !== undefined && pending.length === 0 && <div className="card"><EmptyState compact robot="m03" title="Rien à approuver">Quand un agent te demande ton accord, la demande apparaît ici.</EmptyState></div>}
      {pending.length > 0 && (
        <ul className="list card">
          {pending.map((a) => (
            <li key={s(a.id)} className="list-row">
              <div className="list-main">
                <span className="list-title">{s(a.title) || s(a.type) || "Approbation"}</span>
                <span className="small muted">
                  {s(a.status) || "en attente"} · {fmtDate((a.createdAt ?? null) as string | null)}
                </span>
                {isObj(a.payload) && <TechDetails data={a.payload} label="Contenu demandé" />}
              </div>
              <div className="btn-row">
                {(["approve", "request-revision", "reject"] as const).map((d) => (
                  <button key={d} type="button" className={d === "approve" ? "btn btn-primary btn-sm" : d === "reject" ? "btn btn-danger-ghost btn-sm" : "btn btn-ghost btn-sm"} onClick={() => { setNoteText(""); setDecision({ id: s(a.id), d, label: s(a.title) || s(a.type) || "Approbation" }); }}>
                    {LABEL[d]}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      {done.length > 0 && (
        <details className="tech">
          <summary>Déjà traitées ({done.length})</summary>
          <ul className="list">
            {done.map((a) => (
              <li key={s(a.id)} className="list-row small">
                <span className="grow">{s(a.title) || s(a.type)}</span>
                <Badge tone={/approved/.test(s(a.status)) ? "ok" : /rejected/.test(s(a.status)) ? "error" : "neutral"}>{s(a.status)}</Badge>
              </li>
            ))}
          </ul>
        </details>
      )}
      <Modal
        open={!!decision}
        onClose={() => setDecision(null)}
        title={decision ? `${LABEL[decision.d]} : ${decision.label}` : ""}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setDecision(null)}>
              Annuler
            </button>
            <button
              type="button"
              className={decision?.d === "reject" ? "btn btn-danger" : "btn btn-primary"}
              disabled={busy !== null}
              onClick={() => decision && void run("decide", () => post(`/api/paperclip/approvals/${decision.id}/${decision.d}`, noteText.trim() ? { decisionNote: noteText.trim() } : {}), "Décision enregistrée.", () => { setDecision(null); void reload(); })}
            >
              {busy ? "Envoi…" : decision ? LABEL[decision.d] : ""}
            </button>
          </>
        }
      >
        <div className="field">
          <label htmlFor={nid}>Note de décision (facultative, transmise à l'agent)</label>
          <textarea id={nid} className="input textarea" rows={4} value={noteText} onChange={(e) => setNoteText(e.target.value)} />
          <span className="muted small">Ton code TOTP sera demandé.</span>
        </div>
      </Modal>
    </section>
  );
}

function RoutinesTab({ agentName }: { agentName: (id: unknown) => string }) {
  const { data, error, loading, reload } = useApi<unknown>("/api/paperclip/routines", 60_000);
  const { busy, run, note } = useAction();
  const items = arrayOf(data).filter(isObj);
  return (
    <section className="stack" aria-label="Routines">
      {note}
      {loading && !data && <Loading />}
      {error && <ErrorNote error={error} onRetry={() => void reload()} compact />}
      {data !== undefined && items.length === 0 && <p className="muted">Aucune routine.</p>}
      <ul className="list card">
        {items.map((r) => (
          <li key={s(r.id)} className="list-row">
            <div className="list-main">
              <span className="list-title">{s(r.title) || s(r.name) || "Routine"}</span>
              <span className="small muted">
                {[s(r.cronExpression) || s(r.schedule), r.assigneeAgentId || r.agentId ? agentName(r.assigneeAgentId ?? r.agentId) : "", s(r.status)].filter(Boolean).join(" · ")}
              </span>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void run(s(r.id), () => post(`/api/paperclip/routines/${s(r.id)}/run`), "Routine lancée.")}>
              {busy === s(r.id) ? "Lancement…" : "Lancer"}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RunsTab({ runs, agentName, now }: { runs: Obj[]; agentName: (id: unknown) => string; now: number }) {
  const [log, setLog] = useState<string | null>(null);
  return (
    <section className="stack" aria-label="Runs récents">
      {runs.length === 0 && <p className="muted">Aucun run récent.</p>}
      <ul className="list card">
        {runs.slice(0, 50).map((r) => {
          const st = s(r.status) || "unknown";
          return (
            <li key={s(r.id)} className="list-row">
              <div className="list-main">
                <span className="list-title">{agentName(r.agentId)}</span>
                <span className="small muted">
                  <Badge tone={runTone(st)}>{st}</Badge> {r.startedAt || r.createdAt ? ago((r.startedAt ?? r.createdAt) as string, now) : ""}
                  {s(r.invocationSource) ? ` · ${s(r.invocationSource)}` : ""}
                </span>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLog(s(r.id))}>
                Journal
              </button>
            </li>
          );
        })}
      </ul>
      {log && <RunLog id={log} onClose={() => setLog(null)} />}
    </section>
  );
}

function logText(r: unknown): string {
  if (typeof r === "string") return r;
  if (isObj(r) && typeof r.content === "string") return r.content;
  if (isObj(r) && typeof r.log === "string") return r.log;
  if (Array.isArray(r)) return r.map((x) => (typeof x === "string" ? x : isObj(x) ? s(x.message) || s(x.chunk) || JSON.stringify(x) : String(x))).join(String.fromCharCode(10));
  return JSON.stringify(r, null, 2);
}

function RunLog({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, error, loading } = useApi<unknown>(`/api/paperclip/runs/${encodeURIComponent(id)}/log`);
  return (
    <Modal open onClose={onClose} title={`Journal du run ${id.slice(0, 8)}…`} wide>
      {loading && <Loading />}
      {error && <ErrorNote error={error} compact />}
      {data !== undefined && <pre className="pre log">{logText(data) || "Journal vide."}</pre>}
    </Modal>
  );
}

function CostsTab({ costs }: { costs: unknown }) {
  if (!isObj(costs)) return <p className="muted">Coûts indisponibles.</p>;
  const money = (k: string, v: unknown) => (typeof v === "number" ? (/cents/i.test(k) ? `${(v / 100).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} $` : /usd|cost|spend|budget/i.test(k) ? `${v.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} $` : v.toLocaleString("fr-FR")) : typeof v === "string" ? v : JSON.stringify(v));
  return (
    <section className="stack" aria-label="Coûts">
      <dl className="kv card">
        {Object.entries(costs).map(([k, v]) => (
          <div key={k} className="kv-row">
            <dt className="mono small">{k}</dt>
            <dd>{money(k, v)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
