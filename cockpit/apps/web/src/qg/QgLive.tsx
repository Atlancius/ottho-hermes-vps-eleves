// QG 3D autonome : embarque ses abonnements (GET /api/org toutes les 15 s, activité temps réel
// en SSE ou interrogation), le mode démo et, en variante « full », la légende et le fil d'activité.
// Variante « home » (Accueil) : agence entière cadrée, contrôles réduits, pas de légende.

import { useCallback, useMemo, useState, type CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import { mockActive } from "../api";
import { useCapabilities } from "../capabilities";
import { useCells } from "../cells";
import { useApi, useNow } from "../hooks";
import type { AgentState, Org, Team } from "../types";
import { ago } from "../util";
import { resolveActivity, useActivityFeed, type LiveActivity, type LiveLink } from "./activity";
import { ORG_REFRESH_MS } from "./constants";
import { demoActivity } from "./demoActivity";
import type { QgVariant } from "./engine";
import { QgLegend } from "./Legend";
import { applyActivity, buildViews, buildZones } from "./model";
import { isLiteDevice, QgScene as QgSceneView, readEffectsPref, writeEffectsPref } from "./QgScene";
import "./qg.css";

export type QgSceneProps = {
  variant?: QgVariant;
  /** Hauteur de la scène (nombre en px ou valeur CSS). Par défaut : 72 vh plafonnés (full), 420 px (home). */
  height?: number | string;
  /** Clic sur un robot (après le zoom). Par défaut : ouverture de /agents/:id. */
  onSelectAgent?: (agentId: string) => void;
  /** Progression du chargement des robots 3D (0 → 1), pour un écran de chargement. */
  onProgress?: (p: number) => void;
};

const NO_TEAMS: Team[] = [];
const NO_LINKS: LiveLink[] = [];

export function QgLive({ variant = "full", height, onSelectAgent, onProgress }: QgSceneProps) {
  const { data, error } = useApi<Org>("/api/org", ORG_REFRESH_MS);
  const now = useNow(2_000);
  const navigate = useNavigate();
  const [demo, setDemo] = useState<boolean>(mockActive);
  const lite = useMemo(isLiteDevice, []);
  const [effects, setEffects] = useState<boolean>(() => readEffectsPref());
  const [autoOff, setAutoOff] = useState(false);
  const { raw, status } = useActivityFeed(!demo);
  // Fil d'activité repliable : ouvert sur la page QG (écran large), replié sur l'Accueil et sur téléphone.
  const [feedOpen, setFeedOpen] = useState<boolean>(() => variant === "full" && window.innerWidth >= 760);

  const activity: LiveActivity | null = useMemo(() => {
    if (demo) return demoActivity(data, now);
    return raw ? resolveActivity(raw, data) : null;
  }, [demo, data, now, raw]);

  // Registre des cellules et fonctions actives : relus en direct (une cellule ajoutée apparaît sans recharger).
  const cells = useCells();
  const { paperclip } = useCapabilities();
  const views = useMemo(() => applyActivity(buildViews(data, now, !!error), activity, now), [data, now, error, activity, cells]);
  const zones = useMemo(() => buildZones(data, views, paperclip), [data, views, paperclip, cells]);
  const teams = data?.teams ?? NO_TEAMS;

  // Liens stables tant que leur ensemble ne change pas (évite de relancer les fondus).
  const linkKey = activity ? activity.links.map((l) => `${l.id}:${l.from}>${l.to ?? "~"}:${l.title}`).join("|") : "";
  const links = useMemo(() => activity?.links ?? NO_LINKS, [linkKey]);

  const counts = useMemo(() => {
    const c: Record<AgentState, number> = { working: 0, idle: 0, sleeping: 0, error: 0, unknown: 0 };
    for (const v of views) c[v.state]++;
    return c;
  }, [views]);

  const onSelect = useCallback((id: string) => (onSelectAgent ? onSelectAgent(id) : navigate(`/agents/${encodeURIComponent(id)}`)), [navigate, onSelectAgent]);

  const toggleEffects = (on: boolean) => {
    setEffects(on);
    setAutoOff(false);
    writeEffectsPref(on);
  };

  const liveText = demo
    ? `Activité simulée · ${links.length} échange${links.length > 1 ? "s" : ""} en cours`
    : status === "live"
      ? `Temps réel · ${links.length} échange${links.length > 1 ? "s" : ""} en cours${activity ? ` · vu ${ago(activity.asOf, now)}` : ""}`
      : status === "polling"
        ? `Activité relue toutes les 5 s · ${links.length} en cours`
        : status === "unavailable"
          ? "Flux d'activité indisponible : états de l'organisation seulement"
          : "Connexion au flux d'activité…";

  const freshness = error ? `Organisation illisible : ${error.message} Robots en état inconnu.` : data ? `Organisation à jour (rafraîchie toutes les 15 s)` : "Lecture de l'organisation…";

  const style = height !== undefined ? ({ "--qg-h": typeof height === "number" ? `${height}px` : height } as CSSProperties) : undefined;

  return (
    <div className={`qg qg-${variant}`} style={style}>
      <QgSceneView views={views} teams={teams} zones={zones} now={now} onSelect={onSelect} links={links} variant={variant} effects={effects && !autoOff} onEffectsAuto={() => setAutoOff(true)} onProgress={onProgress}>
        {activity?.demo && <div className="qg-demo-badge">Démo · activité simulée</div>}
        {activity && activity.feed.length > 0 && (
          <div className={`qg-feed${feedOpen ? "" : " is-closed"}`}>
            <button type="button" className="qg-feed-head" aria-expanded={feedOpen} onClick={() => setFeedOpen((o) => !o)}>
              <span>Fil d'activité · {activity.feed.length}</span>
              <span aria-hidden="true">{feedOpen ? "▾" : "▸"}</span>
            </button>
            {feedOpen && (
              <ol aria-label="Fil d'activité">
                {activity.feed.slice(0, 5).map((f, i) => (
                  <li key={`${f.ts}-${i}`}>
                    <span className="qg-feed-time">{ago(f.ts, now)}</span>
                    <span className="qg-feed-text">{f.text}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </QgSceneView>
      {variant === "full" && (
        <QgLegend
          collapsible
          zones={zones}
          freshness={freshness}
          counts={counts}
          live={liveText}
          demo={{ checked: demo, onChange: setDemo, disabled: mockActive, hint: mockActive ? "mode démo du cockpit" : undefined }}
          effects={{ checked: effects && !autoOff && !lite, onChange: toggleEffects, disabled: lite, hint: lite ? "coupés sur cet appareil" : autoOff ? "coupés : GPU trop lent" : undefined }}
        />
      )}
    </div>
  );
}
