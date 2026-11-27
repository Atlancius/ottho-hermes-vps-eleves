import { useMemo, useState, type CSSProperties } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { LifecycleActions } from "../components/AgentLifecycle";
import { AgentWizard } from "../components/AgentWizard";
import { AppearanceRow, AppearanceSection } from "../components/AppearancePicker";
import { useAppearance } from "../appearance";
import { Avatar, agentStateOf } from "../components/Avatar";
import { hasFeature } from "../capabilities";
import { cellColor, cellLabel, isKnownCell, PAPERCLIP_COLOR, useCells } from "../cells";
import { IconChat, IconChevronRight, IconExternal, IconPlus, IconTelegram } from "../components/icons";
import { useShell } from "../components/Layout";
import { AgentDot, Badge, CellChip, EmptyState, ErrorNote, Eyebrow, FilterPills, Loading, PageHeader, Pill, Skeleton, Tabs, TechDetails } from "../components/ui";
import { SoulEditor } from "../components/SoulEditor";
import { useTabParam } from "../tabs";
import { useApi, useNow } from "../hooks";
import type { Agent, AgentDetail, AgentState, Org } from "../types";
import { AGENT_STATE_LABEL, ago, cx, fmtDate, nativeLink, originLabel, ROLE_LABEL } from "../util";

/** Identifiant de cellule, « paperclip » ou « all ». */
type CellFilter = string;
type StateFilter = "all" | AgentState;

function inCell(a: Agent, f: CellFilter): boolean {
  if (f === "all") return true;
  if (f === "paperclip") return a.kind === "paperclip";
  return a.kind !== "paperclip" && a.cell === f;
}

function AgentCard({ agent, dim, compact, accent }: { agent: Agent; dim?: boolean; compact?: boolean; accent?: boolean }) {
  const state = agentStateOf(agent);
  return (
    <Link
      to={`/agents/${encodeURIComponent(agent.id)}`}
      className={cx("agent-card", dim && "is-dim", state === "sleeping" && "is-sleeping", state === "error" && "is-error", compact && "is-compact", accent && "is-accent")}
      aria-label={`${agent.name}, ${AGENT_STATE_LABEL[state]}`}
    >
      <Avatar agent={agent} size={compact ? 34 : 42} />
      <span className="agent-card-body">
        <span className="agent-name">{agent.name}</span>
        <span className="agent-sub">
          <span className={cx("agent-state", `st-${state}`)}>{AGENT_STATE_LABEL[state]}</span>
          {!compact && <span className="mono faint">{agent.id}</span>}
        </span>
      </span>
      {agent.bot && !compact && (
        <span className="agent-flag" title="Bot Telegram dédié">
          <IconTelegram size={13} />
        </span>
      )}
    </Link>
  );
}

export function AgentsPage() {
  const { data, error, loading, reload } = useApi<Org>("/api/org", 30_000);
  const [params, setParams] = useSearchParams();
  const raw = params.get("cell");
  const cells = useCells();
  const cellF: CellFilter = raw === "paperclip" || isKnownCell(raw) ? (raw as CellFilter) : "all";
  const rawS = params.get("etat");
  const stateF: StateFilter = ["working", "idle", "sleeping", "error", "unknown"].includes(rawS ?? "") ? (rawS as AgentState) : "all";
  const [wizard, setWizard] = useState(params.get("nouveau") === "1");
  const view: "org" | "apparence" = params.get("vue") === "apparence" ? "apparence" : "org";

  const setParam = (k: string, v: string | null) => {
    const p = new URLSearchParams(params);
    if (v === null) p.delete(k);
    else p.set(k, v);
    setParams(p, { replace: true });
  };

  const agents = data?.agents ?? [];
  const working = agents.filter((a) => agentStateOf(a) === "working").length;
  const errors = agents.filter((a) => agentStateOf(a) === "error").length;

  return (
    <div className="page page-wide">
      <PageHeader
        eyebrow="Organisation"
        title="L'équipe au complet."
        sub={data ? orgSummary(agents, cells.length) : "Lecture de l'organisation…"}
      >
        {data && <Pill label="Au travail ·" value={working} />}
        {data && errors > 0 && <Pill dot="error" label="En erreur ·" value={errors} />}
        <button type="button" className="btn btn-primary" disabled={!data} onClick={() => setWizard(true)}>
          <IconPlus /> Nouvel agent
        </button>
      </PageHeader>

      {loading && !data && <OrgSkeleton />}
      {error && <ErrorNote error={error} onRetry={() => void reload()} />}
      {data && (
        <>
          <div className="filters-bar">
            <div className="segmented" role="group" aria-label="Affichage">
              <button type="button" className={cx("seg", view === "org" && "is-on")} aria-pressed={view === "org"} onClick={() => setParam("vue", null)}>
                Organigramme
              </button>
              <button type="button" className={cx("seg", view === "apparence" && "is-on")} aria-pressed={view === "apparence"} onClick={() => setParam("vue", "apparence")}>
                Apparence
              </button>
            </div>
            <FilterPills
              label="Filtrer par cellule"
              active={cellF}
              onChange={(f) => setParam("cell", f === "all" ? null : f)}
              items={[
                { id: "all", label: "Toutes", count: agents.length },
                ...cells.map((c) => ({ id: c.id, label: c.label, count: agents.filter((a) => inCell(a, c.id)).length, color: c.color })),
                ...(agents.some((a) => a.kind === "paperclip") ? [{ id: "paperclip", label: "Paperclip", count: agents.filter((a) => a.kind === "paperclip").length, color: PAPERCLIP_COLOR }] : []),
              ]}
            />
            <FilterPills
              label="Filtrer par état"
              active={stateF}
              onChange={(f) => setParam("etat", f === "all" ? null : f)}
              items={[
                { id: "all", label: "Tous états" },
                ...(["working", "idle", "error", "sleeping", "unknown"] as const).map((s) => ({ id: s as StateFilter, label: AGENT_STATE_LABEL[s], count: agents.filter((a) => agentStateOf(a) === s).length })),
              ]}
            />
          </div>
          {view === "org" ? (
            <OrgView org={data} dim={(a) => !inCell(a, cellF) || (stateF !== "all" && agentStateOf(a) !== stateF)} />
          ) : (
            <AppearanceBoard agents={agents.filter((a) => inCell(a, cellF) && (stateF === "all" || agentStateOf(a) === stateF))} />
          )}
          <AgentWizard open={wizard} onClose={() => { setWizard(false); setParam("nouveau", null); void reload(); }} org={data} initialCell={cellF !== "all" && cellF !== "paperclip" ? cellF : undefined} />
        </>
      )}
    </div>
  );
}

/** Mode « Apparence » : affecter vite un robot à plusieurs agents, une ligne par agent avec les 9 vignettes. */
function AppearanceBoard({ agents }: { agents: Agent[] }) {
  const ap = useAppearance();
  const custom = agents.filter((a) => ap.isCustom(a.id)).length;
  if (!agents.length) return <EmptyState compact title="Aucun agent pour ces filtres" />;
  return (
    <section className="ap-board" aria-labelledby="ap-board-title">
      <div className="row-between">
        <h2 className="card-title" id="ap-board-title">
          Robot de chaque agent
        </h2>
        <span className="faint small">
          {agents.length} agents · {custom} choix personnalisé{custom > 1 ? "s" : ""}
        </span>
      </div>
      <p className="muted small">Clique une vignette pour changer le robot ; flèches pour parcourir au clavier. Le point laiton marque le modèle par défaut.</p>
      <ul className="ap-rows">
        {agents.map((a) => (
          <AppearanceRow key={a.id} agent={a} avatar={<Avatar agent={a} size={40} showState={false} />} />
        ))}
      </ul>
    </section>
  );
}

function OrgSkeleton() {
  return (
    <div className="stack">
      <Loading label="Lecture de l'organisation…" />
      <Skeleton h={34} w="60%" r={999} />
      <Skeleton h={96} w="min(420px, 100%)" r={20} />
      <div className="org-columns">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} h={260} r={20} />
        ))}
      </div>
    </div>
  );
}

function orgSummary(agents: Agent[], nCells: number): string {
  const hermes = agents.filter((a) => a.kind === "hermes").length;
  const pc = agents.filter((a) => a.kind === "paperclip").length;
  const where = `${hermes} Hermes répartis dans ${nCells} cellule${nCells > 1 ? "s" : ""}`;
  return `${agents.length} agent${agents.length > 1 ? "s" : ""} : ${where}${pc ? ` et ${pc} dans l'atelier Paperclip` : ""}.`;
}

function OrgView({ org, dim }: { org: Org; dim: (a: Agent) => boolean }) {
  const cells = useCells();
  const { masters, columns, teams, perso, systeme, orphans } = useMemo(() => {
    const agents = org.agents;
    const byId = new Map(agents.map((a) => [a.id, a]));
    const placed = new Set<string>();
    const masters = agents.filter((a) => a.role === "maitre");
    masters.forEach((m) => placed.add(m.id));
    const masterIds = new Set(masters.map((m) => m.id));
    const directs = agents.filter((a) => a.reports_to && masterIds.has(a.reports_to) && a.role !== "perso" && a.role !== "systeme");
    directs.forEach((d) => placed.add(d.id));
    const teams = new Map<string, Agent[]>();
    for (const lead of directs) {
      const ids = new Set<string>();
      agents.filter((a) => a.reports_to === lead.id).forEach((a) => ids.add(a.id));
      org.teams.filter((t) => t.lead === lead.id).forEach((t) => t.members.forEach((m) => ids.add(m)));
      const members = [...ids].map((id) => byId.get(id)).filter((a): a is Agent => !!a && !masterIds.has(a.id));
      members.forEach((m) => placed.add(m.id));
      if (members.length) teams.set(lead.id, members.sort((a, b) => a.name.localeCompare(b.name, "fr")));
    }
    const sortAgents = (l: Agent[]) => [...l].sort((a, b) => Number(a.status === "sleeping") - Number(b.status === "sleeping") || (teams.get(b.id)?.length ?? 0) - (teams.get(a.id)?.length ?? 0) || a.name.localeCompare(b.name, "fr"));
    const columns = [...cells.map((c) => c.id), "paperclip"].map((c) => ({ id: c, agents: sortAgents(directs.filter((a) => (c === "paperclip" ? a.kind === "paperclip" : a.kind !== "paperclip" && a.cell === c))) })).filter((c) => c.agents.length);
    const perso = agents.filter((a) => a.role === "perso" && !placed.has(a.id));
    perso.forEach((a) => placed.add(a.id));
    const systeme = agents.filter((a) => a.role === "systeme" && !placed.has(a.id));
    systeme.forEach((a) => placed.add(a.id));
    const orphans = agents.filter((a) => !placed.has(a.id));
    return { masters, columns, teams, perso, systeme, orphans };
  }, [org, cells]);

  const teamName = (leadId: string) => org.teams.find((t) => t.lead === leadId)?.id;

  return (
    <>
      {org.gaps.length > 0 && (
        <div className="note note-warn" role="status">
          <strong>
            {org.gaps.length} écart{org.gaps.length > 1 ? "s" : ""} entre l'organisation et les cellules
          </strong>
          <ul className="gap-list">
            {org.gaps.map((g, i) => (
              <li key={i}>
                Profil <span className="mono">{g.profile}</span> {g.kind === "missing_in_org" ? "présent dans la cellule" : "déclaré dans l'organisation mais introuvable dans la cellule"} {cellLabel(g.cell)}
                {g.kind === "missing_in_org" ? " mais absent de l'organisation." : "."}
              </li>
            ))}
          </ul>
        </div>
      )}

      <section className="org" aria-label="Organigramme">
        <div className="org-top">
          {masters.map((m) => (
            <div key={m.id} className="org-master">
              <Eyebrow dot>Maître · délègue à {columns.reduce((n, c) => n + c.agents.length, 0)} cadres</Eyebrow>
              <AgentCard agent={m} dim={dim(m)} accent />
            </div>
          ))}
        </div>
        {columns.length > 0 && <div className="org-bus" aria-hidden="true" />}
        <div className="org-columns">
          {columns.map((c) => {
            const color = c.id === "paperclip" ? PAPERCLIP_COLOR : cellColor(c.id);
            return (
              <div key={c.id} className="org-col" style={{ "--cell": color } as CSSProperties}>
                <div className="org-col-head">
                  {c.id === "paperclip" ? <span className="chip-cell cell-paperclip">Atelier Paperclip</span> : <CellChip cell={c.id} />}
                  <span className="faint small">{c.agents.length}</span>
                </div>
                <ul className="org-list">
                  {c.agents.map((d) => {
                    const team = teams.get(d.id) ?? [];
                    return (
                      <li key={d.id}>
                        <AgentCard agent={d} dim={dim(d)} />
                        {team.length > 0 && (
                          <div className="org-team">
                            <span className="eyebrow">
                              Équipe {teamName(d.id) ?? ""} · {team.length}
                            </span>
                            <ul>
                              {team.map((m) => (
                                <li key={m.id}>
                                  <AgentCard agent={m} dim={dim(m)} compact />
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>
      </section>

      <div className="org-annex">
        {perso.length > 0 && (
          <section className="org-space" aria-labelledby="perso-space" style={{ "--cell": cellColor(perso[0]?.cell) } as CSSProperties}>
            <div className="org-col-head">
              <h2 className="card-title" id="perso-space">
                Espace perso
              </h2>
              <span className="faint small">séparé du reste · {perso.length}</span>
            </div>
            <ul className="org-grid">
              {perso.map((a) => (
                <li key={a.id}>
                  <AgentCard agent={a} dim={dim(a)} />
                </li>
              ))}
            </ul>
          </section>
        )}
        {systeme.length > 0 && (
          <section className="org-space is-system" aria-labelledby="sys-space">
            <div className="org-col-head">
              <h2 className="card-title" id="sys-space">
                Profils racine et système
              </h2>
              <span className="faint small">{systeme.length}</span>
            </div>
            <ul className="org-grid">
              {systeme.map((a) => (
                <li key={a.id}>
                  <AgentCard agent={a} dim={dim(a)} compact />
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      {orphans.length > 0 && (
        <section className="org-space" aria-labelledby="orphans">
          <div className="org-col-head">
            <h2 className="card-title" id="orphans">
              Hors organigramme
            </h2>
            <span className="faint small">{orphans.length}</span>
          </div>
          <ul className="org-grid">
            {orphans.map((a) => (
              <li key={a.id}>
                <AgentCard agent={a} dim={dim(a)} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <TechDetails data={org} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Fiche agent
// ---------------------------------------------------------------------------

const DETAIL_TABS = ["fiche", "consignes", "terminal", "memoire"] as const;

export function AgentDetailPage() {
  const { id = "" } = useParams();
  const { data, error, loading, reload } = useApi<AgentDetail>(`/api/agents/${encodeURIComponent(id)}`, 30_000);
  const { org } = useShell();
  const now = useNow(15_000);
  const [tab, setTab] = useTabParam(DETAIL_TABS, "fiche");
  const appearance = useAppearance();

  if (loading && !data) {
    return (
      <div className="page">
        <Loading label="Ouverture de la fiche…" />
        <Skeleton h={14} w={160} />
        <Skeleton h={200} r={26} />
        <div className="grid-2">
          <Skeleton h={220} r={20} />
          <Skeleton h={220} r={20} />
        </div>
      </div>
    );
  }
  if (error && !data) {
    return (
      <div className="page page-narrow">
        <div className="card card-lg">
          <EmptyState robot="m03" title={error.status === 404 ? "Cet agent n'existe pas" : "Fiche illisible"} action={<Link to="/agents" className="btn btn-primary">Retour aux agents</Link>}>
            {error.status === 404 ? `Aucun agent « ${id} » dans l'organisation. Il a peut-être été supprimé ou renommé.` : error.message}
          </EmptyState>
          {error.status !== 404 && (
            <button type="button" className="btn btn-ghost" onClick={() => void reload()}>
              Réessayer
            </button>
          )}
        </div>
      </div>
    );
  }
  if (!data) return null;

  const a = data;
  const boss = a.reports_to ? org?.agents.find((x) => x.id === a.reports_to) : undefined;
  const reports = org?.agents.filter((x) => x.reports_to === a.id) ?? [];
  const state = agentStateOf(a);
  const cell = a.kind === "hermes" ? a.cell : undefined;
  const isHermes = a.kind === "hermes" && !!cell && !!a.profile;
  const profile = a.profile ?? "";
  const color = cell ? cellColor(cell) : PAPERCLIP_COLOR;
  const natives = cell
    ? [
        { label: "Conversation native", path: `/chat?profile=${encodeURIComponent(profile)}` },
        { label: "Compétences", path: `/skills?profile=${encodeURIComponent(profile)}` },
        { label: "Configuration", path: `/config?profile=${encodeURIComponent(profile)}` },
        { label: "Sessions", path: "/sessions" },
        { label: "Journaux", path: "/logs" },
        { label: "Tâches planifiées", path: "/cron" },
      ]
    : [];

  return (
    <div className="page">
      <nav className="crumbs" aria-label="Fil d'Ariane">
        <Link to="/agents">Agents</Link>
        <IconChevronRight size={13} />
        {cell && (
          <>
            <Link to={`/agents?cell=${cell}`}>{cellLabel(cell)}</Link>
            <IconChevronRight size={13} />
          </>
        )}
        <span aria-current="page">{a.name}</span>
      </nav>

      <header className="card card-lg agent-hero" style={{ "--cell": color } as CSSProperties}>
        <Avatar agent={a} size={112} />
        <div className="stack-sm agent-hero-main">
          <Eyebrow dot={color}>
            {ROLE_LABEL[a.role]}
            {cell ? ` · cellule ${cellLabel(cell)}` : a.kind === "paperclip" ? " · atelier Paperclip" : ""}
          </Eyebrow>
          <h1 className="hero-title">{a.name}</h1>
          <div className="row-wrap">
            <span className={cx("state-pill", `st-${state}`)}>
              <AgentDot state={state} /> {AGENT_STATE_LABEL[state]}
            </span>
            {a.kind === "paperclip" ? <Badge tone="paperclip">Paperclip</Badge> : <CellChip cell={cell} />}
            <span className="mono faint small">{a.id}</span>
            {a.details.model && <Badge>{a.details.model}</Badge>}
            {a.bot && (
              <Badge>
                <IconTelegram size={12} /> bot Telegram
              </Badge>
            )}
          </div>
          {a.note && <p className="muted small">{a.note}</p>}
        </div>
        <div className="agent-hero-actions">
          {a.chat && (
            <Link className="btn btn-primary" to={`/salons?agent=${encodeURIComponent(a.id)}&session=new`}>
              <IconChat size={15} /> Nouvelle conversation
            </Link>
          )}
          <LifecycleActions agent={a} org={org} onChanged={() => void reload()} />
        </div>
      </header>

      {isHermes && (
        <Tabs
          label="Sections de la fiche"
          active={tab}
          onChange={setTab}
          accent={color}
          tabs={[
            { id: "fiche", label: "Fiche" },
            { id: "consignes", label: "Consignes" },
            { id: "terminal", label: "Terminal du conteneur" },
            ...(hasFeature("files") ? [{ id: "memoire" as const, label: "Mémoire" }] : []),
          ]}
        />
      )}
      {tab === "consignes" && isHermes && <SoulEditor agentId={a.id} name={a.name} />}
      {tab === "terminal" && isHermes && cell && (
        <section className="card card-lg stack" aria-label="Terminal du conteneur">
          <h2 className="h3">Pas de shell dans les cellules</h2>
          <p className="muted">
            Le cockpit n'ouvre pas de terminal dans un conteneur de cellule. Pour agir sur les fichiers ou suivre les journaux de <strong>{a.name}</strong>, passe par les écrans natifs de la cellule {cellLabel(cell)}.
          </p>
          <div className="btn-row">
            <Link className="btn btn-primary" to={nativeLink(cell, "/files")}>
              Fichiers de la cellule
            </Link>
            <Link className="btn btn-ghost" to={nativeLink(cell, "/logs")}>
              Journaux de la cellule
            </Link>
          </div>
        </section>
      )}
      {tab === "memoire" && isHermes && hasFeature("files") && (
        <section className="card card-lg stack" aria-label="Mémoire">
          <h2 className="h3">Mémoire de {a.name}</h2>
          <p className="muted">
            Les fichiers de mémoire du profil <span className="mono">{a.profile}</span> : lecture, édition, ajout et mise à la corbeille.
          </p>
          <Link className="btn btn-primary align-start" to={`/memoire?agent=${encodeURIComponent(a.id)}`}>
            Ouvrir la mémoire
          </Link>
        </section>
      )}
      {(tab === "fiche" || !isHermes) && (
        <>
          <div className="grid-2">
            <section className="card stack" aria-labelledby="live">
              <h2 className="card-title" id="live">
                État en direct
              </h2>
              <div className={cx("live-state", `st-${state}`)}>
                <AgentDot state={state} />
                <span>{AGENT_STATE_LABEL[state]}</span>
              </div>
              <dl className="kv">
                <dt>Dernière activité</dt>
                <dd>{a.live.lastActivityAt ? `${ago(a.live.lastActivityAt, now)} · ${fmtDate(a.live.lastActivityAt)}` : "inconnue"}</dd>
                <dt>Source</dt>
                <dd className="mono small">{a.live.source}</dd>
                <dt>Relevé</dt>
                <dd>{ago(a.live.asOf, now)}</dd>
              </dl>
            </section>

            <section className="card stack" aria-labelledby="fiche">
              <h2 className="card-title" id="fiche">
                Identité
              </h2>
              <dl className="kv">
                <dt>Rattachement</dt>
                <dd>{a.reports_to ? boss ? <Link to={`/agents/${encodeURIComponent(boss.id)}`}>{boss.name}</Link> : <span className="mono">{a.reports_to}</span> : "Aucun (racine)"}</dd>
                {reports.length > 0 && (
                  <>
                    <dt>Lui rendent compte</dt>
                    <dd className="row-wrap">
                      {reports.map((r) => (
                        <Link key={r.id} to={`/agents/${encodeURIComponent(r.id)}`} className="mini-agent">
                          <Avatar agent={r} size={22} showState={false} /> {r.name}
                        </Link>
                      ))}
                    </dd>
                  </>
                )}
                {a.profile && (
                  <>
                    <dt>Profil Hermes</dt>
                    <dd className="mono">{a.profile}</dd>
                  </>
                )}
                {a.paperclip_id && (
                  <>
                    <dt>Identifiant Paperclip</dt>
                    <dd className="mono small">{a.paperclip_id}</dd>
                  </>
                )}
                <dt>Modèle</dt>
                <dd className="mono small">{a.details.model ?? "inconnu"}</dd>
                <dt>Canal Telegram</dt>
                <dd>{a.bot ? "Bot dédié" : "Aucun"}</dd>
                <dt>Conversation cockpit</dt>
                <dd>{a.chat ? "Oui, dans les Salons" : "Non"}</dd>
              </dl>
            </section>
          </div>

          <AppearanceSection agent={a} accent={color} />

          {(natives.length > 0 || a.kind === "paperclip") && (
            <section className="section" aria-labelledby="natifs">
              <h2 className="h3" id="natifs">
                Écrans natifs
              </h2>
              <div className="native-grid">
                {cell &&
                  natives.map((n) => (
                    <Link key={n.label} className="native-tile" to={nativeLink(cell, n.path)}>
                      <span>{n.label}</span>
                      <IconExternal size={14} />
                    </Link>
                  ))}
                {a.kind === "paperclip" && (
                  <Link className="native-tile" to="/paperclip">
                    <span>Pilotage Paperclip</span>
                    <IconChevronRight size={14} />
                  </Link>
                )}
              </div>
            </section>
          )}

          <section className="section" aria-labelledby="sessions">
            <div className="row-between">
              <h2 className="h3" id="sessions">
                Sessions récentes
              </h2>
              <span className="faint small">{a.details.sessions.length}</span>
            </div>
            {a.details.sessions.length === 0 ? (
              <div className="card">
                <EmptyState compact robot={appearance.modelOf(a)} title="Aucune session récente">
                  {a.chat ? "Démarre une conversation pour lui confier une tâche." : "Cet agent travaille sans conversation directe."}
                </EmptyState>
              </div>
            ) : (
              <ul className="list card">
                {a.details.sessions.map((s) => {
                  const inner = (
                    <>
                      <span className={cx("origin", `origin-${s.source}`)} aria-hidden="true">
                        {s.source === "telegram" ? <IconTelegram size={15} /> : <IconChat size={15} />}
                      </span>
                      <span className="list-main">
                        <span className="list-title">{s.title ?? "Sans titre"}</span>
                        <span className="list-meta">
                          {originLabel(s.source)} · {s.messageCount} messages · {ago(s.lastActivityAt, now)}
                        </span>
                      </span>
                      {!s.ended && <Badge tone="ok">en cours</Badge>}
                      {a.chat && cell && <IconChevronRight size={16} />}
                    </>
                  );
                  return (
                    <li key={s.id}>
                      {a.chat && cell ? (
                        <Link className="list-row list-link" to={`/salons?agent=${encodeURIComponent(a.id)}&session=${encodeURIComponent(s.id)}`}>
                          {inner}
                        </Link>
                      ) : (
                        <div className="list-row">{inner}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {a.details.soulPreview && (
            <section className="section" aria-labelledby="soul">
              <div className="row-between">
                <h2 className="h3" id="soul">
                  Aperçu des consignes
                </h2>
                {isHermes && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setTab("consignes")}>
                    Modifier
                  </button>
                )}
              </div>
              <pre className="pre card soul-preview">{a.details.soulPreview}</pre>
            </section>
          )}

          <TechDetails data={data} />
        </>
      )}
    </div>
  );
}
