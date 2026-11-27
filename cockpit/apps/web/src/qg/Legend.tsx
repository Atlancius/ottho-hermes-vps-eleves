import { useState } from "react";
import type { AgentState } from "../types";
import { AGENT_STATE_LABEL } from "../util";
import { FELT_VARIANTS, STATE_TONE } from "./constants";
import type { ZoneSpec } from "./layout";

const STATE_HINT: Record<AgentState, string> = {
  working: "yeux attentifs, travaille à son poste",
  idle: "yeux mi-clos, respire lentement",
  sleeping: "écran éteint, assis et grisé",
  error: "alerte, tête basse",
  unknown: "« ? » : pas d'état frais (plus de 5 min)",
};

const ORDER: AgentState[] = ["working", "idle", "sleeping", "error", "unknown"];

type Toggle = { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; hint?: string };

export function QgLegend({ zones, freshness, counts, demo, effects, live, collapsible }: { zones: ZoneSpec[]; freshness: string; counts: Record<AgentState, number>; demo?: Toggle; effects?: Toggle; live?: string; collapsible?: boolean }) {
  const [open, setOpen] = useState<boolean>(() => !collapsible || window.innerWidth >= 1500);
  return (
    <aside className={`qg-legend${collapsible && !open ? " is-closed" : ""}`} aria-label="Légende du QG">
      {collapsible && (
        <button type="button" className="qg-legend-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <span>{live ?? freshness}</span>
          <span aria-hidden="true">{open ? "▾" : "▸"}</span>
        </button>
      )}
      {(!collapsible || open) && <QgLegendBody zones={zones} freshness={freshness} counts={counts} demo={demo} effects={effects} live={collapsible ? undefined : live} />}
    </aside>
  );
}

function QgLegendBody({ zones, freshness, counts, demo, effects, live }: { zones: ZoneSpec[]; freshness: string; counts: Record<AgentState, number>; demo?: Toggle; effects?: Toggle; live?: string }) {
  return (
    <>
      <div className="qg-legend-fresh">{freshness}</div>
      {live && <div className="qg-legend-live">{live}</div>}
      <ul className="qg-legend-list">
        {ORDER.map((s) => (
          <li key={s}>
            <span className="qg-swatch" style={{ background: STATE_TONE[s] }} aria-hidden="true" />
            <span>
              <strong>{AGENT_STATE_LABEL[s]}</strong> <span className="muted">({counts[s]})</span>
              <span className="qg-legend-hint"> — {STATE_HINT[s]}</span>
            </span>
          </li>
        ))}
      </ul>
      <ul className="qg-legend-cells">
        {zones
          .filter((z) => z.style !== "atelier")
          .map((z) => (
            <li key={z.id}>
              <span className="qg-swatch qg-swatch-sq" style={{ background: z.color }} aria-hidden="true" />
              {z.label}
            </li>
          ))}
        {zones.some((z) => z.style === "atelier") && (
          <li>
            <span className="qg-felt" aria-hidden="true">
              {FELT_VARIANTS.map((f) => (
                <span key={f.id} className="qg-swatch qg-swatch-sq" style={{ background: f.body }} />
              ))}
            </span>
            Paperclip (feutrine)
          </li>
        )}
      </ul>
      {(demo || effects) && (
        <div className="qg-legend-toggles">
          {demo && (
            <label className="qg-toggle">
              <input type="checkbox" checked={demo.checked} disabled={demo.disabled} onChange={(e) => demo.onChange(e.target.checked)} />
              Simuler l'activité
              {demo.hint && <span className="qg-legend-hint"> — {demo.hint}</span>}
            </label>
          )}
          {effects && (
            <label className="qg-toggle">
              <input type="checkbox" checked={effects.checked} disabled={effects.disabled} onChange={(e) => effects.onChange(e.target.checked)} />
              Effets visuels
              {effects.hint && <span className="qg-legend-hint"> — {effects.hint}</span>}
            </label>
          )}
        </div>
      )}
    </>
  );
}
