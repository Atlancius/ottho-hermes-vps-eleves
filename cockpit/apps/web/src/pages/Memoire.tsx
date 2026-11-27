import { useId } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Avatar } from "../components/Avatar";
import { CellChip, ErrorNote, PageHeader, Skeleton, Unavailable } from "../components/ui";
import { FileBrowser } from "../files/FileBrowser";
import { useApi } from "../hooks";
import type { Org } from "../types";
import { cellLabel, cellRank, useCells } from "../cells";
import { useZones } from "./Fichiers";

/** Mémoire d'un agent Hermes : /profiles/<profil>/memories dans la zone de sa cellule. */
export function MemoirePage() {
  const org = useApi<Org>("/api/org");
  const { zones, loading: zLoading, error: zError, unavailable } = useZones();
  const [params, setParams] = useSearchParams();
  const selectId = useId();
  const cells = useCells();
  const agents = (org.data?.agents ?? [])
    .filter((a) => a.kind === "hermes" && a.cell && a.profile)
    .sort((a, b) => cellRank(a.cell) - cellRank(b.cell) || a.name.localeCompare(b.name, "fr"));
  const agent = agents.find((a) => a.id === params.get("agent")) ?? agents.find((a) => a.role === "maitre") ?? agents[0];
  const zone = agent ? zones.find((z) => z.id === agent.cell) : undefined;
  const root = agent ? `/profiles/${agent.profile}/memories` : "/";

  return (
    <div className="page">
      <PageHeader eyebrow="Connaissance" title="Mémoire" sub="Ce que chaque agent retient d'une session à l'autre. Tu peux relire, corriger, ajouter ou mettre à la corbeille ses fichiers de mémoire." />
      {(org.loading || zLoading) && !agent && <Skeleton h={110} r={20} />}
      {org.error && <ErrorNote error={org.error} onRetry={() => void org.reload()} />}
      {unavailable ? <Unavailable what="Mémoire des agents : lecture et édition des fichiers de mémoire (fonction files)." /> : zError && <ErrorNote error={zError} />}

      {agents.length > 0 && (
        <div className="card card-lg mem-head">
          {agent && <Avatar agent={agent} size={64} />}
          <div className="stack-sm grow">
            <label htmlFor={selectId} className="field-label">
              Mémoire de
            </label>
            <select
              id={selectId}
              className="input"
              value={agent?.id ?? ""}
              onChange={(e) => {
                const p = new URLSearchParams(params);
                p.set("agent", e.target.value);
                setParams(p, { replace: true });
              }}
            >
              {cells.map(({ id: c, label }) => (
                <optgroup key={c} label={label}>
                  {agents.filter((a) => a.cell === c).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.profile})
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
          {agent && (
            <dl className="kv mem-scope">
              <dt>Portée</dt>
              <dd>Individuelle : propre au profil <span className="mono">{agent.profile}</span></dd>
              <dt>Cellule</dt>
              <dd>
                <CellChip cell={agent.cell} />
              </dd>
              <dt>Fiche</dt>
              <dd>
                <Link to={`/agents/${encodeURIComponent(agent.id)}`}>{agent.name}</Link>
              </dd>
            </dl>
          )}
        </div>
      )}

      {agent && zones.length > 0 && !zone && <ErrorNote error={`Aucune zone de fichiers pour la cellule ${cellLabel(agent.cell)}.`} />}
      {agent && zone && (
        <section className="stack" aria-label={`Mémoire de ${agent.name}`}>
          <h2 className="h2">Fichiers de mémoire</h2>
          <FileBrowser key={`${zone.id}:${root}`} zone={zone} zones={[zone]} rootPath={root} rootLabel={`Mémoire de ${agent.name}`} emptyText="Aucune mémoire enregistrée pour cet agent. Crée un fichier pour en ajouter une." />
        </section>
      )}
    </div>
  );
}
