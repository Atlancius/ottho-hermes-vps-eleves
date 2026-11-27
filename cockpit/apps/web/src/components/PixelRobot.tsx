// Robot Hermès en pixel art (8/16 bits) pour les micro-chargements ; même dessin que la grande scène de transition
// d'onglet (HermesTransition.tsx). L'écran Hermès (HermesLoader) reste celui des chargements principaux.
//
//   <PixelRobot scale={1} />              robot qui marche sur place (8 images, ailettes qui battent, rebond)
//   <PixelLine label="Lecture…" />        micro-chargement : robot en petit + texte court (invisible 300 ms)
//
// Les images viennent de pixelRobotFrames.ts (grilles générées par assets-src/pixel-robot/compose.py) :
// elles sont peintes une fois dans une planche (canvas, 1 px par pixel), puis affichées en arrière-plan CSS
// agrandi d'un facteur entier, `image-rendering: pixelated` : net à toutes les tailles, aucune boucle JS.
// « Réduire les animations » : robot immobile.

import type { CSSProperties } from "react";
import { useMediaQuery } from "../hooks";
import { PX_FRAMES, PX_H, PX_PALETTE, PX_W } from "../pixelRobotFrames";
import { cx } from "../util";

export const PX_FRAME_COUNT = PX_FRAMES.length;
/** Image affichée quand le robot ne marche pas (passage : pieds presque joints). */
const STILL_FRAME = 2;

let sheetUrl: string | null = null;

/** Planche des 6 images côte à côte, 1 px par pixel (data: URL, autorisée par la CSP img-src). */
export function pixelSheet(): string {
  if (sheetUrl !== null) return sheetUrl;
  try {
    const c = document.createElement("canvas");
    c.width = PX_W * PX_FRAMES.length;
    c.height = PX_H;
    const ctx = c.getContext("2d");
    if (!ctx) return (sheetUrl = "");
    PX_FRAMES.forEach((rows, f) => {
      rows.forEach((row, y) => {
        for (let x = 0; x < row.length; x++) {
          const col = PX_PALETTE[row[x]];
          if (!col) continue;
          ctx.fillStyle = col;
          ctx.fillRect(f * PX_W + x, y, 1, 1);
        }
      });
    });
    sheetUrl = c.toDataURL("image/png");
  } catch {
    sheetUrl = "";
  }
  return sheetUrl;
}

export function PixelRobot({ scale = 3, walking = true, className, frame }: { scale?: number; walking?: boolean; className?: string; frame?: number }) {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const s = Math.max(1, Math.round(scale));
  const still = !walking || reduced || frame !== undefined;
  const f = frame ?? STILL_FRAME;
  return (
    <span
      className={cx("px-robot", !still && "is-walking", className)}
      aria-hidden="true"
      style={
        {
          "--px-w": `${PX_W * s}px`,
          "--px-h": `${PX_H * s}px`,
          "--px-sheet": `${PX_W * s * PX_FRAMES.length}px`,
          "--px-frames": PX_FRAMES.length,
          backgroundImage: `url(${pixelSheet()})`,
          backgroundPosition: still ? `${-f * PX_W * s}px 0` : undefined,
        } as CSSProperties
      }
    />
  );
}

/** Micro-chargement : le robot marche sur place en petit, avec un texte court. Invisible pendant `delay` ms. */
export function PixelLine({ label = "Chargement…", delay = 300, scale = 1 }: { label?: string; delay?: number; scale?: number }) {
  return (
    <div className="loading px-line" role="status" aria-live="polite" style={{ "--px-delay": `${delay}ms` } as CSSProperties}>
      <span className="px-line-bot">
        <PixelRobot scale={scale} />
        <span className="px-line-floor" aria-hidden="true" />
      </span>
      <span className="px-line-text">{label}</span>
    </div>
  );
}

/** Nom de page affiché pendant la traversée (chemin → libellé du menu). */
export function pageLabelOf(pathname: string, items: Array<{ to: string; label: string }>): string {
  if (pathname === "/") return items.find((i) => i.to === "/")?.label ?? "Accueil";
  if (pathname.startsWith("/native/")) return "Écran natif";
  const hit = items.filter((i) => i.to !== "/" && (pathname === i.to || pathname.startsWith(i.to + "/"))).sort((a, b) => b.to.length - a.to.length)[0];
  if (!hit) return "Cockpit";
  return pathname === hit.to ? hit.label : `${hit.label} · fiche`;
}
