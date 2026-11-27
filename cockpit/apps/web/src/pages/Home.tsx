import type { CSSProperties } from "react";
import { Link } from "react-router-dom";
import { useActivity, type ActivityItem, type AgentPulse } from "../activity";
import { Avatar } from "../components/Avatar";
import { KitImg } from "../design/kit";
import { IconArrowRight, IconChevronRight, IconOrbit } from "../components/icons";
import { useShell } from "../components/Layout";
import { Dot, EmptyState, ErrorNote, Eyebrow, Pill, Skeleton } from "../components/ui";
import { HomeScene } from "../home/HomeScene";
import { countStates, StateLegend } from "../home/states";
import { useNow, useOrgIndex } from "../hooks";
import type { Agent, Overview, State } from "../types";
import { cellLabel, cellStyle, PAPERCLIP_COLOR } from "../cells";
import { ago, cx, fmtNum, fmtTime, STATE_LABEL } from "../util";

const dayFmt = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long" });
const hmFmt = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" });

function headline(ov: Overview): string {
  const n = ov.anomalies.length;
  if (n === 0) return ov.nextStep ? "Une décision t'attend." : "Tout tourne.";
  if (n === 1) return "Une chose à régler.";
  return `${n} choses à régler.`;
}

export function HomePage() {
  const { overview: data, overviewError, reloadOverview, org } = useShell();
  const now = useNow(5_000);
  const agents = org?.agents ?? [];
  const counts = countStates(agents);
  const active = agents.filter((a) => a.status !== "sleeping").length;

  return (
    <div className="page page-wide home">
      <header className="home-head">
        <div className="page-head-main">
          <Eyebrow dot>
            QG · {dayFmt.format(now)} · {hmFmt.format(now)}
          </Eyebrow>
          {data ? <h1 className="hero-title">{headline(data)}</h1> : <Skeleton h={58} w="min(520px, 80%)" r={14} />}
        </div>
        <div className="status-pills">
          <Pill label="Agents ·" value={`${active} actifs sur ${agents.length || "…"}`} to="/agents" />
          <Pill label="Au travail ·" value={counts.working} to="/qg" />
          {data && <Pill dot={data.anomalies.length ? (data.anomalies.some((a) => a.severity === "error") ? "error" : "warn") : "ok"} label="Anomalies ·" value={data.anomalies.length} />}
        </div>
      </header>

      {overviewError && !data && <ErrorNote error={overviewError} onRetry={() => void reloadOverview()} />}

      <div className="home-stage">
        <section className="card card-lg scene-card" aria-labelledby="scene-title">
          <div className="scene-head">
            <div className="stack-sm">
              <Eyebrow dot="var(--st-working)" id="scene-title">
                En direct · le QG en 3D
              </Eyebrow>
              <StateLegend counts={counts} />
            </div>
            <Link to="/qg" className="btn btn-ghost btn-sm">
              <IconOrbit size={15} /> Plein écran
            </Link>
          </div>
          <HomeScene />
        </section>
        <ActivityFeed />
      </div>

      {!data && !overviewError && (
        <div className="grid-2">
          <Skeleton h={240} r={26} />
          <Skeleton h={240} r={26} />
        </div>
      )}

      {data && (
        <>
          <div className="home-duo">
            <section className="card card-lg next-card" aria-labelledby="next-step">
              <Eyebrow dot={data.nextStep ? "var(--error)" : "var(--ok)"} id="next-step">
                {data.nextStep ? "Ta prochaine étape" : "Rien n'attend ta décision"}
              </Eyebrow>
              <h2 className="next-title">{data.nextStep ? data.nextStep.title : "Les agents travaillent, tu peux souffler."}</h2>
              <p className="lead">{data.nextStep ? data.nextStep.detail : "Le cockpit te préviendra dès qu'une anomalie apparaît."}</p>
              <div className="btn-row">
                {data.nextStep?.link?.startsWith("/") && (
                  <Link className="btn btn-primary btn-lg" to={data.nextStep.link}>
                    J'y vais <IconArrowRight />
                  </Link>
                )}
                <Link className="btn btn-ghost btn-lg" to="/demander">
                  Demander au Maître
                </Link>
              </div>
              <KitImg robot="m01" size={200} className="next-robot" />
            </section>

            <section className="card card-lg" aria-labelledby="anomalies">
              <div className="card-head">
                <h2 className="card-title" id="anomalies">
                  File des anomalies
                </h2>
                <span className="badge">{data.anomalies.length === 0 ? "vide" : `${data.anomalies.length} en cours`}</span>
              </div>
              {data.anomalies.length === 0 ? (
                <EmptyState compact robot="m02" title="Aucune anomalie">
                  Serveur et cellules sont au vert.
                </EmptyState>
              ) : (
                <ol className="anomaly-list">
                  {data.anomalies.map((a, i) => {
                    const inner = (
                      <>
                        <span className={cx("anomaly-index", `tone-${a.severity}`)}>{i + 1}</span>
                        <span className="anomaly-text">
                          <span className="anomaly-title">{a.title}</span>
                          <span className="anomaly-detail">{a.detail}</span>
                          <span className="anomaly-meta">
                            <Dot state={a.severity} /> {a.source} · {ago(a.ts, now)}
                          </span>
                        </span>
                        <IconChevronRight size={16} />
                      </>
                    );
                    return (
                      <li key={a.id}>
                        {a.link?.startsWith("/") ? (
                          <Link to={a.link} className={cx("anomaly", i === 0 && "is-first")}>
                            {inner}
                          </Link>
                        ) : (
                          <div className="anomaly">{inner}</div>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          </div>

          <section className="section" aria-labelledby="etat">
            <div className="row-between">
              <h2 className="h2" id="etat">
                Cellules et services
              </h2>
              <span className="faint small">relevé {ago(data.generatedAt, now)}</span>
            </div>
            <div className="tiles tiles-compact">
              {data.cells.map((c) => (
                <CellTile key={c.id} cell={c} agents={agents.filter((a) => a.kind !== "paperclip" && a.cell === c.id)} now={now} />
              ))}
              {data.paperclip && <ServiceTile title="Paperclip" color={PAPERCLIP_COLOR} state={data.paperclip.status} summary={data.paperclip.summary} asOf={data.paperclip.asOf} now={now} to="/paperclip" />}
              <ServiceTile
                title="Serveur"
                state={data.host.status}
                summary={`CPU ${fmtNum(data.host.cpuPct)} % · disque ${fmtNum(data.host.diskPct)} % · charge ${fmtNum(data.host.load5, 2)}`}
                asOf={data.host.asOf}
                now={now}
                to="/serveur"
              />
            </div>
          </section>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

const KIND_LABEL: Record<string, string> = {
  delegation: "délègue",
  tool: "outil",
  review: "relecture",
  message: "message",
  check: "contrôle",
  error: "erreur",
  run: "run",
};

function ActivityFeed() {
  const { feed, links, agents, received, status } = useActivity();
  const idx = useOrgIndex();
  const now = useNow(15_000);
  const nameOf = (id: string | null) => (id ? idx.get(id)?.name ?? id : null);
  return (
    <section className="card card-lg feed-card" aria-labelledby="feed-title">
      <div className="card-head">
        <h2 className="card-title" id="feed-title">
          Fil d'activité
        </h2>
        <span className={cx("live-badge", `is-${status}`)}>
          <span className="live-dot" aria-hidden="true" />
          {status === "live" ? "en direct" : status === "connecting" ? "connexion…" : "coupé"}
        </span>
      </div>
      {links.length > 0 && (
        <div className="feed-links" aria-label="Échanges en cours">
          {links.slice(0, 4).map((l, i) => {
            const a = nameOf(l.actor ?? l.from ?? null);
            const b = nameOf(l.target ?? l.to ?? null);
            return (
              <span key={i} className="feed-link">
                <span className="strong">{a}</span>
                <IconArrowRight size={12} />
                <span className="strong">{b}</span>
              </span>
            );
          })}
        </div>
      )}
      {status === "down" && feed.length === 0 && (
        <EmptyState compact robot="m03" title="Fil indisponible">
          Le flux d'activité ne répond pas. Il se reconnecte tout seul dès que le serveur revient.
        </EmptyState>
      )}
      {feed.length === 0 && received && (
        <QuietFeed agents={agents} idx={idx} now={now} />
      )}
      {status !== "down" && feed.length === 0 && !received && (
        <div className="stack-sm">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} h={44} r={12} />
          ))}
        </div>
      )}
      <ol className="feed" aria-live="polite">
        {feed.slice(0, 14).map((it) => (
          <FeedRow key={`${it.ts}|${it.actor}|${it.text}`} it={it} agent={it.actor ? idx.get(it.actor) : undefined} target={nameOf(it.target)} now={now} />
        ))}
      </ol>
    </section>
  );
}

// Aucun échange en cours : on montre qui a travaillé en dernier, plutôt qu'un fil vide.
function QuietFeed({ agents, idx, now }: { agents: Record<string, AgentPulse>; idx: Map<string, Agent>; now: number }) {
  const recent = Object.entries(agents)
    .map(([key, a]) => ({ key, id: key.split("/").pop() ?? key, cell: key.includes("/") ? key.split("/")[0] : null, at: typeof a.lastActivityAt === "number" ? a.lastActivityAt : 0, task: a.currentTask ?? null }))
    .filter((r) => r.at > 0)
    .sort((a, b) => b.at - a.at)
    .slice(0, 6);
  return (
    <div className="stack-sm">
      <p className="muted small">Aucun échange en ce moment. Dernières activités :</p>
      <ol className="feed">
        {recent.map((r) => {
          const agent = idx.get(r.id);
          return (
            <li key={r.key} className="feed-row is-quiet">
              {agent ? <Avatar agent={agent} size={30} showState={false} /> : <span className="feed-bullet" aria-hidden="true" />}
              <div className="feed-text">
                <p>
                  <span className="strong">{agent?.name ?? r.id}</span> {r.task ? r.task : "a travaillé pour la dernière fois"}
                </p>
                <span className="feed-meta">
                  {r.cell && <span className="feed-cell" style={cellStyle(r.cell)}>{cellLabel(r.cell)}</span>}
                  <span title={fmtTime(r.at)}>{ago(r.at, now)}</span>
                </span>
              </div>
            </li>
          );
        })}
        {recent.length === 0 && <li className="muted small">Aucune activité récente.</li>}
      </ol>
    </div>
  );
}

function FeedRow({ it, agent, target, now }: { it: ActivityItem; agent: Agent | undefined; target: string | null; now: number }) {
  return (
    <li className={cx("feed-row", it.kind === "error" && "is-error")}>
      {agent ? <Avatar agent={agent} size={30} showState={false} /> : <span className="feed-bullet" aria-hidden="true" />}
      <div className="feed-text">
        <p>
          <span className="strong">{agent?.name ?? it.actor ?? "Système"}</span> {it.text}
          {target && it.kind === "delegation" && !it.text.includes(target) ? <span className="muted"> → {target}</span> : null}
        </p>
        <span className="feed-meta">
          {it.cell && <span className="feed-cell" style={cellStyle(it.cell)}>{cellLabel(it.cell)}</span>}
          <span>{KIND_LABEL[it.kind] ?? it.kind}</span>
          <span title={fmtTime(it.ts)}>{ago(it.ts, now)}</span>
        </span>
      </div>
    </li>
  );
}

function stateWord(s: State) {
  return STATE_LABEL[s];
}

function CellTile({ cell, agents, now }: { cell: Overview["cells"][number]; agents: Agent[]; now: number }) {
  const counts = countStates(agents);
  return (
    <Link to={`/agents?cell=${cell.id}`} className="card tile cell-tile" style={{ "--cell": cell.color } as CSSProperties}>
      <div className="tile-top">
        <span className="tile-planet" aria-hidden="true" />
        <span className="tile-name">{cell.label}</span>
        <span className={cx("badge", `badge-${cell.status}`)}>{stateWord(cell.status)}</span>
      </div>
      <p className="tile-summary">{cell.summary}</p>
      <div className="tile-meta">
        <span className="tile-states">
          <span>{cell.agents} agents</span>
          {counts.working > 0 && (
            <span className="row" style={{ gap: 5 }}>
              <span className="agent-dot st-working" aria-hidden="true" />
              {counts.working}
            </span>
          )}
          {counts.error > 0 && (
            <span className="row" style={{ gap: 5 }}>
              <span className="agent-dot st-error" aria-hidden="true" />
              {counts.error}
            </span>
          )}
        </span>
        <span>{cell.dashboard.ok ? (cell.dashboard.latencyMs !== null ? `${cell.dashboard.latencyMs} ms` : "joignable") : "injoignable"} · {ago(cell.asOf, now)}</span>
      </div>
    </Link>
  );
}

function ServiceTile({ title, state, summary, asOf, now, to, color }: { title: string; state: State; summary: string; asOf: number | null; now: number; to: string; color?: string }) {
  return (
    <Link to={to} className="card tile service-tile" style={color ? ({ "--cell": color } as CSSProperties) : undefined}>
      <div className="tile-top">
        <span className={cx("tile-planet", !color && "is-neutral")} aria-hidden="true" />
        <span className="tile-name">{title}</span>
        <span className={cx("badge", `badge-${state}`)}>{stateWord(state)}</span>
      </div>
      <p className="tile-summary">{summary}</p>
      <div className="tile-meta">
        <span>vu {ago(asOf, now)}</span>
        <IconChevronRight size={14} />
      </div>
    </Link>
  );
}
