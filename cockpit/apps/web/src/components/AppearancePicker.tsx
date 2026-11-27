// Choix du robot d'un agent : section « Apparence » de la fiche agent et ligne du mode « Apparence » de la page Agents.
// Groupe de boutons radio (flèches pour parcourir, Espace / Entrée ou clic pour choisir). Au clavier, la flèche
// sélectionne comme un radio natif mais l'enregistrement attend 450 ms de calme : parcourir les 9 modèles
// n'envoie qu'une seule requête. Mise à jour optimiste par le store partagé (src/appearance.ts), annulée si refus.

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { defaultModelFor, ROBOT_MODELS, useAppearance, type RobotModel, type RobotModelInfo } from "../appearance";
import { KitImg } from "../design/kit";
import { toApiError } from "../api";
import { cx } from "../util";
import { RobotBust } from "./Avatar";
import { IconCheck } from "./icons";
import { useToast } from "./ui";

type AgentLike = { id: string; name: string; role?: string | null; kind?: string | null };

const INFO = new Map(ROBOT_MODELS.map((m) => [m.id, m]));
export const modelInfo = (id: RobotModel): RobotModelInfo => INFO.get(id)!;
export const familyLabel = (m: RobotModelInfo) => (m.family === "manga" ? "Kit manga" : m.id.startsWith("f") ? "Premier kit · feutrine" : "Premier kit");

/** Choix d'un agent avec enregistrement différé au clavier et toast de confirmation. */
function useModelChoice(agent: AgentLike) {
  const ap = useAppearance();
  const toast = useToast();
  const current = ap.modelOf(agent);
  const custom = ap.isCustom(agent.id);
  const def = defaultModelFor(agent);
  const [pending, setPending] = useState<RobotModel | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const commit = (m: RobotModel | null) => {
    window.clearTimeout(timer.current);
    setPending(null);
    const target = m ?? def;
    if (m !== null && m === current) return; // déjà ce robot (y compris le défaut sans choix explicite)
    if (m === null && !custom) return;
    ap.set(agent.id, m).then(
      () => toast(m === null ? `${agent.name} revient au modèle par défaut (${modelInfo(def).label}).` : `${agent.name} prend le robot ${modelInfo(target).label}.`, "ok"),
      (e) => toast(`Apparence non enregistrée : ${toApiError(e).message}`, "error"),
    );
  };
  const preview = (m: RobotModel) => {
    setPending(m);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => commit(m), 450);
  };
  return { shown: pending ?? current, current, custom, def, commit, preview };
}

function ModelRadios({ value, def, onCommit, onPreview, label, variant }: { value: RobotModel; def: RobotModel; onCommit: (m: RobotModel) => void; onPreview: (m: RobotModel) => void; label: string; variant: "tiles" | "chips" }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKey = (e: KeyboardEvent, i: number) => {
    const cols = variant === "tiles" ? 3 : 1;
    const n = ROBOT_MODELS.length;
    const delta: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols };
    let j: number | null = null;
    if (e.key in delta) j = (i + delta[e.key] + n) % n;
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = n - 1;
    else if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      onCommit(ROBOT_MODELS[i].id);
      return;
    }
    if (j === null) return;
    e.preventDefault();
    refs.current[j]?.focus();
    onPreview(ROBOT_MODELS[j].id);
  };
  return (
    <div role="radiogroup" aria-label={label} className={cx("ap-radios", `ap-${variant}`)}>
      {ROBOT_MODELS.map((m, i) => {
        const on = m.id === value;
        const name = `${m.label}, ${familyLabel(m).toLowerCase()}${m.id === def ? ", modèle par défaut" : ""}`;
        return (
          <button
            key={m.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={variant === "chips" ? name : undefined}
            title={variant === "chips" ? name : undefined}
            tabIndex={on ? 0 : -1}
            className={cx("ap-opt", on && "is-on", m.family === "manga" ? "is-manga" : "is-classic", i === 3 && "is-first-classic")}
            onClick={() => onCommit(m.id)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {variant === "tiles" ? (
              <>
                <span className="ap-tile-img" aria-hidden="true">
                  <KitImg robot={m.id} size={92} />
                </span>
                <span className="ap-tile-text">
                  <span className="ap-tile-label">{m.label}</span>
                  <span className="ap-tile-family">{familyLabel(m)}</span>
                </span>
                {m.id === def && <span className="ap-default">par défaut</span>}
                {on && (
                  <span className="ap-check" aria-hidden="true">
                    <IconCheck size={13} />
                  </span>
                )}
              </>
            ) : (
              <>
                <RobotBust robot={m.id} size={28} />
                {m.id === def && <span className="ap-chip-default" aria-hidden="true" />}
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Section « Apparence » de la fiche agent : grille des 9 modèles et grand aperçu. */
export function AppearanceSection({ agent, accent }: { agent: AgentLike; accent?: string }) {
  const c = useModelChoice(agent);
  const info = modelInfo(c.shown);
  return (
    <section className="card card-lg ap-section" aria-labelledby="apparence" style={accent ? ({ "--cell": accent } as CSSProperties) : undefined}>
      <div className="ap-preview">
        <div className="ap-stage" aria-hidden="true">
          <KitImg key={c.shown} robot={c.shown} size={250} className="ap-stage-img" eager />
          <span className="ap-stage-floor" />
        </div>
        <div className="ap-preview-text">
          <span className="ap-preview-label">{info.label}</span>
          <span className="faint small">
            {familyLabel(info)}
            {info.mini ? " · mini" : ""}
          </span>
          <span className="small muted" aria-live="polite">
            {c.custom || c.shown !== c.def ? "Choisi pour " + agent.name : "Modèle par défaut de " + agent.name}
          </span>
        </div>
      </div>
      <div className="stack ap-main">
        <div className="row-between">
          <h2 className="card-title" id="apparence">
            Apparence
          </h2>
          <button type="button" className="btn btn-ghost btn-sm" disabled={!c.custom} onClick={() => c.commit(null)}>
            Revenir au modèle par défaut
          </button>
        </div>
        <p className="muted small">
          Le robot de {agent.name} dans le QG, les avatars et les listes. Par défaut : {modelInfo(c.def).label} (Maître et cadres en M01, les autres en M02).
        </p>
        <ModelRadios value={c.shown} def={c.def} onCommit={(m) => c.commit(m)} onPreview={c.preview} label={`Robot de ${agent.name}`} variant="tiles" />
      </div>
    </section>
  );
}

/** Ligne du mode « Apparence » de la page Agents : avatar, modèle actuel, 9 vignettes. */
export function AppearanceRow({ agent, avatar }: { agent: AgentLike; avatar: ReactNode }) {
  const c = useModelChoice(agent);
  const info = modelInfo(c.shown);
  return (
    <li className="ap-row">
      <div className="ap-row-who">
        {avatar}
        <span className="ap-row-text">
          <span className="agent-name">{agent.name}</span>
          <span className="faint small">
            {info.label}
            {c.custom ? "" : " · par défaut"}
          </span>
        </span>
        <button type="button" className="btn btn-quiet btn-sm ap-row-reset" disabled={!c.custom} onClick={() => c.commit(null)} aria-label={`Revenir au modèle par défaut pour ${agent.name}`} title="Revenir au modèle par défaut">
          Défaut
        </button>
      </div>
      <ModelRadios value={c.shown} def={c.def} onCommit={(m) => c.commit(m)} onPreview={c.preview} label={`Robot de ${agent.name}`} variant="chips" />
    </li>
  );
}
