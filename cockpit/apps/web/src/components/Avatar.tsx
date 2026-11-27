import type { CSSProperties } from "react";
import { modelOf, useAppearance, type RobotModel } from "../appearance";
import { kitSrc, kitSrcSet, type KitRobot } from "../design/kit";
import type { Agent } from "../types";
import { cellColor, PAPERCLIP_COLOR } from "../cells";
import { AGENT_STATE_LABEL, cx } from "../util";

// Le robot de chaque agent vient de l'apparence (src/appearance.ts) : choix fait dans la fiche agent ou la page Agents,
// sinon la règle par défaut (Maître et cadres → M01, autres → M02). Même store que le QG 3D : un changement se voit partout.
// La couleur de l'anneau reste celle de la cellule (identité), ou la sauge de Paperclip.

type AvatarAgent = Pick<Agent, "id" | "role" | "kind" | "status"> & { cell?: string; live?: Agent["live"]; name?: string };

/** Robot d'un agent hors composant React (instantané du store) ; dans un composant, préférer `useAppearance().modelOf`. */
export function robotFor(a: Pick<Agent, "id" | "role" | "kind">): KitRobot {
  return modelOf(a);
}

export function ringOf(a: Pick<AvatarAgent, "kind" | "cell">): string {
  return a.kind === "paperclip" ? PAPERCLIP_COLOR : cellColor(a.cell);
}

export function agentStateOf(a: Pick<Agent, "status"> & { live?: Agent["live"] }) {
  return a.status === "sleeping" ? "sleeping" : a.live?.state ?? "unknown";
}

/** Buste rond d'un robot, sans état (aperçus, sélecteurs). */
export function RobotBust({ robot, size = 40, ring = "#7C8F94" }: { robot: RobotModel; size?: number; ring?: string }) {
  return (
    <span className={cx("avatar", `avatar-${robot}`)} style={{ "--ring": ring, "--size": `${size}px` } as CSSProperties}>
      <span className="avatar-clip">
        <img src={kitSrc(robot, "buste", size)} srcSet={kitSrcSet(robot, "buste")} sizes={`${size}px`} alt="" loading="lazy" decoding="async" draggable={false} width={size} height={size} />
      </span>
    </span>
  );
}

export function Avatar({ agent, size = 40, showState = true }: { agent: AvatarAgent; size?: number; showState?: boolean }) {
  const appearance = useAppearance();
  const robot = appearance.modelOf(agent);
  const state = agentStateOf(agent);
  return (
    <span className={cx("avatar", `avatar-${robot}`, agent.status === "sleeping" && "avatar-sleep")} style={{ "--ring": ringOf(agent), "--size": `${size}px` } as CSSProperties}>
      <span className="avatar-clip">
        <img src={kitSrc(robot, "buste", size)} srcSet={kitSrcSet(robot, "buste")} sizes={`${size}px`} alt="" loading="lazy" decoding="async" draggable={false} width={size} height={size} />
      </span>
      {showState && <span className={cx("avatar-dot", `st-${state}`)} role="img" aria-label={AGENT_STATE_LABEL[state]} />}
    </span>
  );
}
