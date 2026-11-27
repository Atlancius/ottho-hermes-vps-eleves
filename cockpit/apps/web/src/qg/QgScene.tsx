import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useAppearance } from "../appearance";
import { useMediaQuery } from "../hooks";
import type { Team } from "../types";
import { AGENT_STATE_LABEL, ago, ROLE_LABEL } from "../util";
import type { LiveLink } from "./activity";
import { STATE_TONE } from "./constants";
import { QgEngine, type QgVariant } from "./engine";
import type { ZoneSpec } from "./layout";
import type { AgentView } from "./model";
import { useQgTheme } from "./useQgTheme";

/** Version allégée : petit écran ou petite machine (pas d'ombres ni d'effets, pixelRatio 1, géométries moins segmentées). */
export function isLiteDevice(): boolean {
  const cores = typeof navigator.hardwareConcurrency === "number" ? navigator.hardwareConcurrency : 8;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return window.innerWidth < 900 || cores <= 4 || (typeof mem === "number" && mem <= 4);
}

const EFFECTS_KEY = "cockpit-qg-effects";

export function readEffectsPref(): boolean {
  try {
    return localStorage.getItem(EFFECTS_KEY) !== "0";
  } catch {
    return true;
  }
}

export function writeEffectsPref(on: boolean): void {
  try {
    localStorage.setItem(EFFECTS_KEY, on ? "1" : "0");
  } catch {
    /* préférence non mémorisée */
  }
}

type Props = {
  views: AgentView[];
  teams: Team[];
  /** Zones à dessiner (cellules du registre, atelier, hors cellule), voir buildZones. */
  zones: ZoneSpec[];
  now: number;
  onSelect: (agentId: string) => void;
  /** Liens vivants (flux d'activité ou démo). */
  links?: LiveLink[];
  variant?: QgVariant;
  /** Post-traitement (GTAO, bloom) ; coupé d'office en version allégée. */
  effects?: boolean;
  onEffectsAuto?: (on: boolean) => void;
  /** Progression du chargement des robots 3D (0 → 1), pour un écran de chargement. 1 aussi en cas d'échec (repli). */
  onProgress?: (p: number) => void;
  /** Contenu superposé (légende, fil d'activité, bandeau démo). */
  children?: ReactNode;
};

const NO_LINKS: LiveLink[] = [];

/** Scène 3D seule : reçoit robots et liens, sans abonnement réseau (voir QgLive pour la version autonome). */
export function QgScene({ views, teams, zones, now, onSelect, links = NO_LINKS, variant = "full", effects = true, onEffectsAuto, onProgress, children }: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<QgEngine | null>(null);
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const autoRef = useRef(onEffectsAuto);
  autoRef.current = onEffectsAuto;
  const progressRef = useRef(onProgress);
  progressRef.current = onProgress;
  const [hovered, setHovered] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const theme = useQgTheme();
  const lite = useMemo(isLiteDevice, []);
  const initial = useRef({ reducedMotion, theme, effects });
  // Modèle de robot par agent (store partagé, mis à jour en direct depuis les fiches).
  const appearance = useAppearance();
  const { assignments, ready: appearanceReady } = appearance;
  const appearanceRef = useRef({ assignments, ready: appearanceReady });
  appearanceRef.current = { assignments, ready: appearanceReady };

  useEffect(() => {
    const stage = stageRef.current;
    const label = labelRef.current;
    const overlay = overlayRef.current;
    if (!stage || !label || !overlay) return;
    let engine: QgEngine;
    try {
      engine = new QgEngine(stage, {
        lite,
        variant,
        effects: initial.current.effects,
        reducedMotion: initial.current.reducedMotion,
        theme: initial.current.theme.mode,
        background: initial.current.theme.background,
        label,
        overlay,
        onHover: setHovered,
        onSelect: (id) => selectRef.current(id),
        onEffectsAuto: (on) => autoRef.current?.(on),
        onProgress: (p) => progressRef.current?.(p),
      });
    } catch (e) {
      setFailed(e instanceof Error ? e.message : "WebGL indisponible");
      progressRef.current?.(1);
      return;
    }
    engineRef.current = engine;
    engine.setAppearance(appearanceRef.current.assignments, appearanceRef.current.ready);
    if (import.meta.env.DEV) (window as unknown as { __qg?: QgEngine }).__qg = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
      if (import.meta.env.DEV) delete (window as unknown as { __qg?: QgEngine }).__qg;
    };
  }, [lite, variant]);

  useEffect(() => {
    engineRef.current?.setAppearance(assignments, appearanceReady);
  }, [assignments, appearanceReady]);

  useEffect(() => {
    engineRef.current?.setData(views, teams, now, zones);
  }, [views, teams, now, zones]);

  useEffect(() => {
    engineRef.current?.setActivity(links);
  }, [links]);

  useEffect(() => {
    engineRef.current?.setReducedMotion(reducedMotion);
  }, [reducedMotion]);

  useEffect(() => {
    engineRef.current?.setTheme(theme.mode, theme.background);
  }, [theme]);

  useEffect(() => {
    engineRef.current?.setEffects(effects);
  }, [effects]);

  const hv = hovered ? views.find((v) => v.id === hovered) : undefined;

  return (
    <div className={`qg-stage qg-stage-${variant}`} ref={stageRef}>
      {failed && (
        <div className="qg-fallback" role="status">
          <strong>La vue 3D n'est pas disponible sur cet appareil.</strong>
          <span className="muted small">
            Les états restent consultables sur la page <Link to="/agents">Agents</Link>. ({failed})
          </span>
        </div>
      )}
      <div className="qg-overlay" ref={overlayRef} aria-hidden="true" />
      <div className="qg-label" ref={labelRef} hidden aria-hidden="true">
        {hv && (
          <>
            <span className="qg-label-name">{hv.name}</span>
            <span className="qg-label-meta">
              <span className="qg-swatch" style={{ background: STATE_TONE[hv.state] }} />
              {AGENT_STATE_LABEL[hv.state]} · {hv.kind === "paperclip" ? "Paperclip" : ROLE_LABEL[hv.role]} · vu {ago(hv.asOf, now)}
            </span>
            {hv.task && <span className="qg-label-task">{hv.task}</span>}
          </>
        )}
      </div>
      {!failed && (
        <div className="qg-tools">
          {variant === "full" && (
            <>
              <button type="button" className="btn btn-sm qg-tool" onClick={() => engineRef.current?.zoomBy(1.25)} aria-label="Zoomer">
                +
              </button>
              <button type="button" className="btn btn-sm qg-tool" onClick={() => engineRef.current?.zoomBy(0.8)} aria-label="Dézoomer">
                −
              </button>
            </>
          )}
          <button type="button" className="btn btn-sm" onClick={() => engineRef.current?.resetView()}>
            Recentrer
          </button>
        </div>
      )}
      {children}
    </div>
  );
}
