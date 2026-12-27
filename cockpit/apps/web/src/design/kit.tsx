// Kit graphique des robots (exporté dans public/kit-manga par assets-src/manga-chibi/tools/build_kit.py).
//   Kit manga « Hermes Manga Chibi » (assets-src/manga-chibi) :
//     M01 ivoire / orange : par défaut le Maître et les chefs (cadres), attentif, assuré ;
//     M02 prune / menthe  : par défaut les agents (équipes, perso, système), accueillant, salue ;
//     M03 mini corail     : sous-agents et états vides « doux », curieux.
//   Premier kit du cockpit (assets-src/kit-classique) : S01 à S03 lisses, F01 à F03 en feutrine.
// Chaque agent peut recevoir n'importe lequel des 9 (src/appearance.ts).
// Deux cadrages : « entier » (robot complet, marges serrées) et « buste » (carré tête + épaules, pour les avatars).

import type { CSSProperties } from "react";
import type { RobotModel } from "../appearance";
import { cx } from "../util";

export type KitRobot = RobotModel;
export type KitForm = "entier" | "buste";

const DIR = "/kit-manga";
/** Largeur / hauteur du cadrage « entier » (sortie de build_kit.py). */
export const KIT_RATIO: Record<KitRobot, number> = {
  m01: 0.5885, m02: 0.6641, m03: 0.6384,
  s01: 0.8445, s02: 0.8679, s03: 0.8728,
  f01: 0.7637, f02: 0.7234, f03: 0.7673,
};
const SIZES: Record<KitForm, number[]> = { entier: [192, 512, 1024], buste: [96, 192, 512] };

/** Fichier le plus petit qui couvre `px` pixels d'écran (côté le plus long) à la densité de l'écran. */
export function kitSrc(robot: KitRobot, form: KitForm, px = 192): string {
  const dpr = typeof window === "undefined" ? 2 : Math.min(window.devicePixelRatio || 1, 3);
  const need = px * dpr;
  const s = SIZES[form].find((v) => v >= need) ?? SIZES[form][SIZES[form].length - 1];
  return `${DIR}/${robot}${form === "buste" ? "-buste" : ""}-${s}.webp`;
}

export function kitSrcSet(robot: KitRobot, form: KitForm): string {
  return SIZES[form]
    .map((s) => {
      const w = form === "entier" ? Math.round(s * KIT_RATIO[robot]) : s;
      return `${DIR}/${robot}${form === "buste" ? "-buste" : ""}-${s}.webp ${w}w`;
    })
    .join(", ");
}

/**
 * Image du kit. `size` = hauteur affichée en px (le cadrage « entier » en déduit sa largeur).
 * Décorative par défaut (alt vide) : passer `alt` quand le robot porte du sens.
 */
export function KitImg({ robot, form = "entier", size, className, alt = "", style, eager }: { robot: KitRobot; form?: KitForm; size: number; className?: string; alt?: string; style?: CSSProperties; eager?: boolean }) {
  const w = form === "entier" ? Math.round(size * KIT_RATIO[robot]) : size;
  return (
    <img
      className={cx("kit-img", className)}
      src={kitSrc(robot, form, size)}
      srcSet={kitSrcSet(robot, form)}
      sizes={`${w}px`}
      width={w}
      height={size}
      alt={alt}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      draggable={false}
      style={style}
    />
  );
}
