// Univers de la connexion : le QG vu de loin.
// Un soleil de laiton (Hermès) et des planètes en orbite avec les bustes du kit manga.
// Avant connexion, le registre des cellules est vide : trois planètes anonymes aux couleurs de la palette.
// Si les cellules sont connues, une orbite par cellule (8 au plus, dans l'ordre du registre), plus Paperclip
// en lune quand la fonction est active ; rayons et tailles ramenés dans le cadre existant.
// Purement décoratif (aria-hidden) ; figé si l'utilisateur réduit les animations.

import type { CSSProperties } from "react";
import { useCapabilities } from "../capabilities";
import { CELL_PALETTE, PAPERCLIP_COLOR, useCells, type CellInfo } from "../cells";
import { useMediaQuery } from "../hooks";
import { seeded } from "../util";

type Planet = { id: string; label: string; color: string; robot: string; r: number; size: number; speed: number; phase: number };

const ROBOTS = ["/kit-manga/m01-buste-192.webp", "/kit-manga/m02-buste-192.webp", "/kit-manga/m03-buste-192.webp"] as const;
const MAX_CELLS = 8;
/** Orbites du plus proche au plus lointain : même étendue quel que soit leur nombre. */
const R_MIN = 150;
const R_MAX = 430;

function planets(cells: CellInfo[], paperclip: boolean): Planet[] {
  const bodies: Array<{ id: string; label: string; color: string }> = cells.length
    ? cells.slice(0, MAX_CELLS).map((c) => ({ id: `c-${c.id}`, label: c.label.toUpperCase(), color: c.color }))
    : CELL_PALETTE.slice(0, 3).map((color, i) => ({ id: `p${i}`, label: "", color }));
  if (cells.length && paperclip) bodies.push({ id: "pc", label: "PAPERCLIP", color: PAPERCLIP_COLOR });
  const n = bodies.length;
  const step = n > 1 ? (R_MAX - R_MIN) / (n - 1) : 0;
  // Taille bornée par l'écart entre orbites (pas de planètes qui se recouvrent trop) ; les lointaines plus petites.
  const big = Math.max(30, Math.min(60, n > 1 ? step * 0.95 : 60));
  return bodies.map((b, i) => ({
    ...b,
    robot: ROBOTS[i % ROBOTS.length],
    r: n > 1 ? R_MIN + step * i : (R_MIN + R_MAX) / 2,
    size: Math.round(big * (1 - (0.25 * i) / Math.max(1, n - 1))),
    speed: 140 + i * (240 / Math.max(1, n - 1)),
    phase: Math.round((200 + i * 137.5) % 360),
  }));
}

const STARS = Array.from({ length: 150 }, (_, i) => ({
  x: seeded(i * 5 + 1) * 1600,
  y: seeded(i * 5 + 2) * 1000,
  r: 0.4 + seeded(i * 5 + 3) * 1.2,
  d: 2 + seeded(i * 5 + 4) * 5,
  o: 0.15 + seeded(i * 5 + 5) * 0.6,
}));

export function Orrery() {
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const cells = useCells();
  const { paperclip } = useCapabilities();
  const list = planets(cells, paperclip);
  const narrow = useMediaQuery("(max-width: 980px)");
  const cx = 560;
  const cy = 500;
  return (
    <div className="orrery" aria-hidden="true">
      <svg viewBox={narrow ? "110 250 900 500" : "0 0 1600 1000"} preserveAspectRatio={narrow ? "xMidYMid meet" : "xMidYMid slice"}>
        <defs>
          <radialGradient id="or-sun" cx="50%" cy="42%" r="60%">
            <stop offset="0%" stopColor="#FFF1CC" />
            <stop offset="45%" stopColor="#E9C57C" />
            <stop offset="100%" stopColor="#7A5A22" />
          </radialGradient>
          <radialGradient id="or-glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#E4BE70" stopOpacity="0.38" />
            <stop offset="40%" stopColor="#E4BE70" stopOpacity="0.1" />
            <stop offset="100%" stopColor="#E4BE70" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="or-nebula" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#80C9C5" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#80C9C5" stopOpacity="0" />
          </radialGradient>
          {list.map((p) => (
            <clipPath key={p.id} id={`or-clip-${p.id}`}>
              <circle r={p.size / 2} />
            </clipPath>
          ))}
        </defs>

        <ellipse cx="1180" cy="230" rx="520" ry="300" fill="url(#or-nebula)" />
        <g className="or-stars">
          {STARS.map((s, i) => (
            <circle key={i} cx={s.x} cy={s.y} r={s.r} style={{ "--o": s.o, animationDuration: `${s.d}s`, animationDelay: `${-(i % 7)}s` } as CSSProperties} />
          ))}
        </g>

        {/* Plan incliné du système */}
        {list.map((p) => (
          <ellipse key={p.id} className="or-orbit" cx={cx} cy={cy} rx={p.r} ry={p.r * 0.42} style={{ "--c": p.color } as CSSProperties} />
        ))}

        <circle cx={cx} cy={cy} r="210" fill="url(#or-glow)" />
        <circle cx={cx} cy={cy} r="46" fill="url(#or-sun)" className="or-sun" />
        <path transform={`translate(${cx - 20} ${cy - 16}) scale(1.7)`} className="or-wing" d="M2 18c5.4-1 10-4.6 12.6-10.8 1-2.4 3.5-4.1 5.3-4.1-.4 3.2-1.8 5.9-3.9 8M5.7 15c2.7.2 6-.4 8.7-2.5M9.3 11.7c2.3-.1 4.8-.9 6.7-2.6" />

        {list.map((p) => (
          <PlanetOnEllipse key={p.id} p={p} cx={cx} cy={cy} still={still} />
        ))}
      </svg>
    </div>
  );
}

function PlanetOnEllipse({ p, cx, cy, still }: { p: Planet; cx: number; cy: number; still: boolean }) {
  const rx = p.r;
  const ry = p.r * 0.42;
  // Ellipse parcourue dans le sens horaire depuis le point le plus à gauche.
  const path = `M ${cx - rx} ${cy} a ${rx} ${ry} 0 1 1 ${rx * 2} 0 a ${rx} ${ry} 0 1 1 ${-rx * 2} 0`;
  const a = ((p.phase + 180) * Math.PI) / 180;
  const sx = cx + rx * Math.cos(a);
  const sy = cy + ry * Math.sin(a);
  return (
    <g className="or-planet" transform={still ? `translate(${sx} ${sy})` : undefined} style={{ "--c": p.color } as CSSProperties}>
      {!still && <animateMotion dur={`${p.speed}s`} begin={`-${((p.phase / 360) * p.speed).toFixed(1)}s`} repeatCount="indefinite" path={path} />}
      <circle r={p.size / 2 + 7} className="or-halo" />
      <circle r={p.size / 2} className="or-disc" />
      <image href={p.robot} x={-p.size / 2} y={-p.size / 2} width={p.size} height={p.size} clipPath={`url(#or-clip-${p.id})`} preserveAspectRatio="xMidYMid slice" />
      {p.label && (
        <text y={p.size / 2 + 26} className="or-label">
          {p.label}
        </text>
      )}
    </g>
  );
}
