// F09 — QG 3D en plein écran : QgScene (variante « full ») du module QG, avec sa légende et son fil d'activité.
// Vue en lecture seule : elle ne modifie jamais l'organisation.

import { useMemo } from "react";
import { agentStateOf } from "../components/Avatar";
import { useShell } from "../components/Layout";
import { PageHeader, Pill } from "../components/ui";
import { QgStage } from "../home/QgStage";


export default function QgPage() {
  const { org } = useShell();
  const counts = useMemo(() => {
    const c = { working: 0, error: 0 };
    for (const a of org?.agents ?? []) {
      const s = agentStateOf(a);
      if (s === "working") c.working++;
      if (s === "error") c.error++;
    }
    return c;
  }, [org]);

  return (
    <div className="page page-wide qg-page">
      <PageHeader eyebrow="Organisation" eyebrowDot="var(--st-working)" title="Le QG en direct" sub="Chaque robot est un agent, à son poste, dans le plateau de sa cellule. Son allure dit son état ; clique-le pour ouvrir sa fiche.">
        {org && <Pill label="Au travail ·" value={counts.working} />}
        {org && counts.error > 0 && <Pill dot="error" label="En erreur ·" value={counts.error} />}
      </PageHeader>
      <ul className="qg-hints" aria-label="Commandes">
        <li>
          <kbd className="kbd">Glisser</kbd> tourner
        </li>
        <li>
          <kbd className="kbd">Maj + glisser</kbd> déplacer
        </li>
        <li>
          <kbd className="kbd">Molette</kbd> zoomer
        </li>
        <li>
          <kbd className="kbd">Clic</kbd> ouvrir la fiche
        </li>
      </ul>
      <div className="qg-host">
        <QgStage variant="full" />
      </div>
    </div>
  );
}
