// Scène 3D de l'Accueil : QgScene (variante « home ») du module QG, chargée en différé (Three.js ≈ 750 Ko).

import { useMediaQuery } from "../hooks";
import { useTransitionNavigate } from "../transition";
import { QgStage } from "./QgStage";

export function HomeScene() {
  const narrow = useMediaQuery("(max-width: 640px)");
  const go = useTransitionNavigate();
  return (
    <div className="home-scene">
      <QgStage variant="home" height={narrow ? 380 : 540} onSelectAgent={(id) => go(`/agents/${encodeURIComponent(id)}`)} />
    </div>
  );
}
