import { useId, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Avatar } from "../components/Avatar";
import { KitImg } from "../design/kit";
import { IconArrowRight, IconChat, IconHome, IconSearch, IconSend, IconSparkle, IconTelegram } from "../components/icons";
import { Badge, EmptyState, ErrorNote, Eyebrow, FilterPills, Loading, PageHeader } from "../components/ui";
import { useCapabilities, type Feature } from "../capabilities";
import { cellLabel } from "../cells";
import { useShell } from "../components/Layout";
import { useApi, useNow } from "../hooks";
import type { AuditEntry, Session } from "../types";
import { ago, cx, fmtTime, originLabel, toMs } from "../util";

// ---------------------------------------------------------------------------
// Journal
// ---------------------------------------------------------------------------

const FAMILY: Record<string, string> = {
  auth: "Connexion",
  login: "Connexion",
  enroll: "Connexion",
  reauth: "Connexion",
  container: "Conteneurs",
  agent: "Agents",
  org: "Agents",
  soul: "Agents",
  appearance: "Agents",
  chat: "Conversations",
  proxy: "Écrans natifs",
  fs: "Fichiers",
  file: "Fichiers",
  files: "Fichiers",
  trash: "Fichiers",
  cleanup: "Fichiers",
  paperclip: "Paperclip",
};

const ACTION_LABEL: Record<string, string> = {
  "auth.login": "Connexion",
  "auth.logout": "Déconnexion",
  "auth.reauth": "Re-confirmation TOTP",
  "container.restart": "Conteneur redémarré",
  "container.stop": "Conteneur arrêté",
  "container.start": "Conteneur démarré",
  agent_create: "Agent créé",
  agent_delete: "Agent supprimé",
  agent_sleep: "Agent mis en sommeil",
  agent_wake: "Agent réveillé",
  org_write: "Organisation modifiée",
  enroll_token_created: "Lien d'enrôlement créé",
  org_daily_check: "Contrôle quotidien de l'organisation",
};

function family(action: string): string {
  const k = action.split(/[._]/)[0];
  return FAMILY[k] ?? "Autres";
}

const isOk = (r: string) => /^(ok|success|succès|asked)$/i.test(r);
const dayFmt = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long" });

export function JournalPage() {
  const { data, error, loading, reload } = useApi<AuditEntry[]>("/api/audit?limit=200", 30_000);
  const [filter, setFilter] = useState("");
  const [fam, setFam] = useState("all");
  const [res, setRes] = useState<"all" | "ok" | "ko">("all");
  const filterId = useId();
  const now = useNow(30_000);
  const list = useMemo(() => (Array.isArray(data) ? data : []), [data]);

  const fams = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of list) m.set(family(r.action), (m.get(family(r.action)) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [list]);

  const rows = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return list.filter(
      (r) =>
        (fam === "all" || family(r.action) === fam) &&
        (res === "all" || (res === "ok" ? isOk(r.result) : !isOk(r.result))) &&
        (!f || [r.actor, r.action, r.target, r.result, r.ip].some((v) => String(v ?? "").toLowerCase().includes(f))),
    );
  }, [list, filter, fam, res]);

  const groups = useMemo(() => {
    const g: Array<{ day: string; rows: AuditEntry[] }> = [];
    for (const r of rows) {
      const ms = toMs(r.ts);
      const day = ms === null ? "Date inconnue" : dayFmt.format(ms);
      const last = g[g.length - 1];
      if (last && last.day === day) last.rows.push(r);
      else g.push({ day, rows: [r] });
    }
    return g;
  }, [rows]);

  const refused = list.filter((r) => !isOk(r.result)).length;

  return (
    <div className="page">
      <PageHeader eyebrow="Système" title="Journal" sub="Chaque action passée par le cockpit, signée, horodatée et rangée du plus récent au plus ancien.">
        <div className="input-icon journal-search">
          <IconSearch size={16} />
          <label htmlFor={filterId} className="sr-only">
            Filtrer le journal
          </label>
          <input id={filterId} className="input" placeholder="Action, cible, IP…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
      </PageHeader>

      <div className="row-between">
        <FilterPills
          label="Filtrer par famille"
          active={fam}
          onChange={setFam}
          items={[{ id: "all", label: "Toutes", count: list.length }, ...fams.map(([k, n]) => ({ id: k, label: k, count: n }))]}
        />
        <FilterPills
          label="Filtrer par résultat"
          active={res}
          onChange={setRes}
          items={[
            { id: "all", label: "Tous résultats" },
            { id: "ok", label: "Réussies", count: list.length - refused },
            { id: "ko", label: "Refusées", count: refused },
          ]}
        />
      </div>

      {loading && !data && <Loading />}
      {error && <ErrorNote error={error} onRetry={() => void reload()} />}
      {data && rows.length === 0 && (
        <div className="card">
          <EmptyState robot="m03" title={list.length ? "Aucune action ne correspond" : "Journal vide"}>
            {list.length ? "Change de famille ou efface la recherche." : "Les actions faites depuis le cockpit apparaîtront ici."}
          </EmptyState>
        </div>
      )}
      {groups.map((g) => (
        <section key={g.day} className="section" aria-label={g.day}>
          <Eyebrow dot="var(--champagne)">{g.day}</Eyebrow>
          <div className="card table-wrap">
            <table className="table journal-table">
              <thead>
                <tr>
                  <th scope="col">Heure</th>
                  <th scope="col">Action</th>
                  <th scope="col">Cible</th>
                  <th scope="col">Qui</th>
                  <th scope="col">Résultat</th>
                  <th scope="col">IP</th>
                </tr>
              </thead>
              <tbody>
                {g.rows.map((r, i) => (
                  <tr key={`${String(r.ts)}-${i}`}>
                    <td data-label="Heure" className="nowrap">
                      <span className="tabular strong">{fmtTime(r.ts)}</span> <span className="faint small">{ago(r.ts, now)}</span>
                    </td>
                    <td data-label="Action">
                      <span className="stack-sm" style={{ gap: 1 }}>
                        <span>{ACTION_LABEL[r.action] ?? r.action}</span>
                        <span className="mono faint small">{r.action}</span>
                      </span>
                    </td>
                    <td data-label="Cible" className="mono small break">
                      {r.target}
                    </td>
                    <td data-label="Qui">{r.actor}</td>
                    <td data-label="Résultat">
                      <Badge tone={isOk(r.result) ? "ok" : "error"}>{isOk(r.result) ? (r.result === "asked" ? "demandée" : "réussie") : /^ko$/i.test(r.result) ? "refusée" : r.result}</Badge>
                    </td>
                    <td data-label="IP" className="mono small faint">
                      {r.ip}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Demander : ouvre le Salon du Maître
// ---------------------------------------------------------------------------

const SUGGESTIONS = [
  "Fais le point sur le travail de l'équipe aujourd'hui",
  "Qu'est-ce qui a échoué cette nuit ?",
  "Résume l'activité de chaque cellule",
  "Propose un plan pour la semaine prochaine",
];

export function DemanderPage() {
  const [params] = useSearchParams();
  const [text, setText] = useState(params.get("q") ?? "");
  const navigate = useNavigate();
  // Le Maître : l'agent `role: maitre` de organisation.yaml.
  const { org } = useShell();
  const master = org?.agents.find((a) => a.id === org.maitre) ?? org?.agents.find((a) => a.role === "maitre");
  const MASTER = encodeURIComponent(master?.id ?? "");
  const fieldId = useId();
  const sessions = useApi<Session[]>(master ? `/api/agents/${MASTER}/sessions` : null, 60_000);
  const now = useNow(30_000);
  const recent = (Array.isArray(sessions.data) ? [...sessions.data] : []).sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)).slice(0, 6);

  // La demande part telle quelle : le Salon ouvre une nouvelle conversation avec le Maître et l'envoie aussitôt.
  const go = (value?: string) => {
    if (!master) return;
    const q = (value ?? text).trim();
    navigate(`/salons?agent=${MASTER}&session=new${q ? `&q=${encodeURIComponent(q)}` : ""}`);
  };

  return (
    <div className="page page-narrow ask-page">
      <section className="card card-lg ask-hero" aria-labelledby="ask-title">
        <div className="ask-top">
          <div className="stack-sm">
            <Eyebrow dot>Au Maître, qui délègue</Eyebrow>
            <h1 className="hero-title" id="ask-title">
              Demander
            </h1>
          </div>
          <div className="ask-master">
            {master ? <Avatar agent={master} size={64} /> : <KitImg robot="m01" form="buste" size={64} />}
            <div className="stack-sm" style={{ gap: 0 }}>
              <span className="strong">{master?.name ?? "Maître"}</span>
              <span className="faint small">{master?.cell ? `cellule ${cellLabel(master.cell)} · ` : ""}{master ? "répond ici" : "aucun agent avec role: maitre dans organisation.yaml"}</span>
            </div>
          </div>
        </div>
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            go();
          }}
        >
          <IconSparkle size={18} />
          <label htmlFor={fieldId} className="sr-only">
            Ta demande
          </label>
          <textarea
            id={fieldId}
            className="composer-field"
            rows={2}
            placeholder="Ta demande, en une phrase…"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                go();
              }
            }}
            autoFocus
          />
          <button type="submit" className="btn btn-primary" disabled={!master}>
            <IconSend size={15} /> Envoyer
          </button>
        </form>
        <div className="ask-suggestions" role="group" aria-label="Exemples de demandes">
          {SUGGESTIONS.map((s) => (
            <button key={s} type="button" className="suggestion" disabled={!master} onClick={() => go(s)}>
              {s}
            </button>
          ))}
        </div>
        <p className="faint small">Entrée pour envoyer, Maj Entrée pour aller à la ligne. Ta demande part au Maître dans une nouvelle conversation, que tu suis en direct dans son Salon.</p>
      </section>

      <section className="section" aria-labelledby="ask-recent">
        <div className="row-between">
          <h2 className="h2" id="ask-recent">
            Tes dernières conversations
          </h2>
          <Link className="btn btn-ghost btn-sm" to={`/salons?agent=${MASTER}`}>
            <IconChat size={15} /> Tout le Salon
          </Link>
        </div>
        {sessions.loading && !sessions.data && <Loading />}
        {sessions.error && <ErrorNote error={sessions.error} onRetry={() => void sessions.reload()} compact />}
        {sessions.data && recent.length === 0 && (
          <div className="card">
            <EmptyState robot="m02" title="Aucune conversation pour l'instant">
              Ta première demande au Maître apparaîtra ici.
            </EmptyState>
          </div>
        )}
        {recent.length > 0 && (
          <ul className="list card">
            {recent.map((s) => (
              <li key={s.id}>
                <Link className="list-row list-link" to={`/salons?agent=${MASTER}&session=${encodeURIComponent(s.id)}`}>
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
                  <IconArrowRight size={16} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 404
// ---------------------------------------------------------------------------

export function NotFoundPage() {
  return (
    <div className="page page-narrow">
      <section className="card card-lg lost">
        <KitImg robot="m03" size={190} className="lost-robot" />
        <div className="stack">
          <Eyebrow dot="var(--warn)">Erreur 404</Eyebrow>
          <h1 className="hero-title">Ce message s'est perdu en route.</h1>
          <p className="lead">Cette adresse ne mène à aucune page du cockpit. Le lien est peut-être ancien, ou la page a changé de nom.</p>
          <div className="btn-row">
            <Link to="/" className="btn btn-primary btn-lg">
              <IconHome size={16} /> Retour à l'accueil
            </Link>
            <Link to="/journal" className="btn btn-ghost btn-lg">
              Voir le journal
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page d'une fonction coupée (COCKPIT_FEATURES)
// ---------------------------------------------------------------------------

/** Affiche la page seulement si l'une des fonctions est activée ; sinon une explication. */
export function FeatureGate({ feature, children }: { feature: Feature | Feature[]; children: ReactNode }) {
  const caps = useCapabilities();
  const list = Array.isArray(feature) ? feature : [feature];
  if (list.some((f) => caps[f])) return <>{children}</>;
  return (
    <div className="page page-narrow">
      <section className="card card-lg lost">
        <KitImg robot="m02" size={170} className="lost-robot" />
        <div className="stack">
          <Eyebrow dot="var(--warn)">Fonction désactivée</Eyebrow>
          <h1 className="hero-title">Cette page n'est pas activée sur ton cockpit.</h1>
          <p className="lead">
            Ajoute <code className="mono">{list.join(" ou ")}</code> à <code className="mono">COCKPIT_FEATURES</code> dans le fichier <code className="mono">.env</code> du cockpit, puis redémarre-le.
          </p>
          <div className="btn-row">
            <Link to="/" className="btn btn-primary btn-lg">
              <IconHome size={16} /> Retour à l'accueil
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
