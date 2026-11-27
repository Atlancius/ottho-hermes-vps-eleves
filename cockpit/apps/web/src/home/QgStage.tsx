// Scène 3D du QG avec son écran de chargement Hermès : d'abord le code (Suspense), puis les modèles 3D
// (progression réelle remontée par la scène). Le voile se retire en fondu quand tout est prêt.

import { lazy, Suspense, useEffect, useState } from "react";
import { withDemoDelay } from "../api";
import { HermesLoader } from "../components/HermesLoader";

const QgScene = lazy(withDemoDelay(() => import("../qg").then((m) => ({ default: m.QgScene }))));

const LABEL = "Le QG se met en place…";

type Props = { variant: "home" | "full"; height?: number; onSelectAgent?: (id: string) => void };

export function QgStage({ variant, height, onSelectAgent }: Props) {
  const [progress, setProgress] = useState(0);
  const [gone, setGone] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  // Filet de sécurité : si un modèle ne répond pas, la scène bascule sur son repli ; on ne bloque pas l'écran.
  useEffect(() => {
    const t = window.setTimeout(() => setTimedOut(true), 15_000);
    return () => window.clearTimeout(t);
  }, []);
  const ready = progress >= 1 || timedOut;
  return (
    <Suspense fallback={<HermesLoader layout="overlay" robot="m03" label={LABEL} meta="Scène 3D" />}>
      <QgScene variant={variant} height={height} onSelectAgent={onSelectAgent} onProgress={setProgress} />
      {!gone && (
        <HermesLoader
          layout="overlay"
          robot="m03"
          label={LABEL}
          meta={`Robots · ${Math.round(Math.min(1, progress) * 100)} %`}
          progress={progress}
          leaving={ready}
          onLeft={() => setGone(true)}
        />
      )}
    </Suspense>
  );
}
