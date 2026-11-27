// Point d'entrée du QG 3D.
// <QgScene variant="home" | "full" height? onSelectAgent? /> : composant autonome (organisation + activité temps réel).
// QgSceneView : scène seule, pilotée par props (robots, liens), sans abonnement réseau.
export { QgLive as QgScene, type QgSceneProps } from "./QgLive";
export { QgScene as QgSceneView } from "./QgScene";
export { QgLegend } from "./Legend";
export { parseActivity, resolveActivity, useActivityFeed, type LiveActivity, type LiveLink, type RawActivity } from "./activity";
export { demoActivity } from "./demoActivity";
export type { QgVariant } from "./engine";
