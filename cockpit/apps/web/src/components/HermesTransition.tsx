// Écran de transition d'onglet « Hermès porte le courrier » : une scène en mosaïque de glyphes sur un seul canvas.
//
//   GRAND robot Hermès pixel (pixelRobotFrames.ts, 44 x 52, 8 images) qui marche sur place à ~9 images/s,
//   chaque pixel rendu par un glyphe coloré (chiffres, lettres, katakana), lueur laiton + turquoise ;
//   décor en parallaxe : Mercure au fond, bâtiments du QG (un par cellule du registre, avec son nom et sa couleur,
//   plus l'atelier si Paperclip est actif ; trois bâtiments anonymes si aucune cellule n'est connue),
//   sol qui défile sous ses pas, pluie de « télégrammes » discrète, voile sur les bords.
//   Sous la scène : une phrase qui se décode lettre par lettre (glyphes violets → lettres orange), curseur bloc,
//   barre à segments, méta `hermes//0x…//<jour en toutes lettres>` dont le compteur défile.
//
// Durée : au moins 1,3 s, puis tant que la page entrante affiche encore un squelette ou un chargement (7 s au plus),
// puis fondu de 420 ms (Web Animations : non coupé par la règle globale « réduire les animations »).
// Un clic ou Échap sur la scène l'écourte. La coque (menu) reste cliquable : une nouvelle navigation relance la scène.
// Performances : un canvas, requestAnimationFrame, densité d'écran (2 au plus), images du robot et décor
// pré-rendus à chaque redimensionnement, boucle suspendue onglet masqué.
// « Réduire les animations » : image fixe, texte affiché d'emblée, fondu court.

import { useEffect, useMemo, useRef, useState } from "react";
import { hasFeature } from "../capabilities";
import { CELL_PALETTE, getCells, PAPERCLIP_COLOR } from "../cells";
import { useMediaQuery } from "../hooks";
import { PX_FRAMES, PX_H, PX_PALETTE, PX_W } from "../pixelRobotFrames";

const MIN_MS = 1300;
const MAX_MS = 7000;
const FADE_MS = 420;
const FRAME_MS = 110; // ~9 images/s
const GLYPHS = "0123456789ABCDEFHKMNRSTXZ#%&@$+=ｱｲｳｴｵｶｷｸｹｺｻｼｽｾﾀﾁﾂﾃﾄﾅﾆﾇﾈﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜ";
const RAIN = "01→↗✉@#:/+·ｱｶｻﾀﾅﾊﾏﾔﾗﾜ0123456789";
const SCRAMBLE = "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄ#%&@$+=<>/※◆◇░▒";
const DAYS = ["", "premier", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize", "dix-sept", "dix-huit", "dix-neuf", "vingt", "vingt et un", "vingt-deux", "vingt-trois", "vingt-quatre", "vingt-cinq", "vingt-six", "vingt-sept", "vingt-huit", "vingt-neuf", "trente", "trente et un"];

type Pal = {
  bg: string;
  bgMid: string;
  rain: string;
  rainHead: string;
  rainAlpha: number;
  planet: string;
  planetDark: string;
  planetLit: string;
  bldMix: number;
  ground: string;
  groundHi: string;
  glowA: string;
  glowB: string;
  shadow: string;
  vignette: string;
  outlineAlpha: number;
};
const DARK: Pal = {
  bg: "#060b12",
  bgMid: "#111a2a",
  rain: "#9fd7df",
  rainHead: "#f1d395",
  rainAlpha: 0.36,
  planet: "#a9a3bf",
  planetDark: "#6c6687",
  planetLit: "#d9d4ea",
  bldMix: 0.42,
  ground: "#4b4560",
  groundHi: "#e4be70",
  glowA: "rgba(228,190,112,0.55)",
  glowB: "rgba(107,229,212,0.30)",
  shadow: "rgba(0,0,0,0.45)",
  vignette: "rgba(2,5,9,0.78)",
  outlineAlpha: 0.9,
};
const LIGHT: Pal = {
  bg: "#e7ecef",
  bgMid: "#f7f9f9",
  rain: "#4f7a84",
  rainHead: "#a3741f",
  rainAlpha: 0.26,
  planet: "#a39dbb",
  planetDark: "#7b7597",
  planetLit: "#cfcadf",
  bldMix: 0.2,
  ground: "#8d86a0",
  groundHi: "#b8862f",
  glowA: "rgba(213,166,75,0.45)",
  glowB: "rgba(47,127,137,0.22)",
  shadow: "rgba(10,40,48,0.22)",
  vignette: "rgba(200,212,216,0.7)",
  outlineAlpha: 1,
};
// Bâtiments du QG : couleur d'identité de la cellule, largeur et hauteur en cases, forme de toit.
type Roof = "dome" | "flat" | "peak" | "saw";
type Building = { label: string; color: string; w: number; h: number; roof: Roof };
/** Silhouettes attribuées aux cellules dans l'ordre du registre (cycle déterministe). */
const SHAPES: ReadonlyArray<Omit<Building, "label" | "color">> = [
  { w: 15, h: 22, roof: "dome" },
  { w: 19, h: 28, roof: "flat" },
  { w: 13, h: 17, roof: "peak" },
  { w: 14, h: 21, roof: "flat" },
  { w: 16, h: 25, roof: "peak" },
  { w: 18, h: 19, roof: "dome" },
];
const ATELIER: Omit<Building, "label" | "color"> = { w: 17, h: 15, roof: "saw" };

/** Un bâtiment par cellule (assez large pour son enseigne), plus l'atelier ; trois anonymes sans cellule. */
function buildings(): Building[] {
  const cells = getCells();
  const list: Building[] = cells.length
    ? cells.map((c, i) => ({ label: c.label.toUpperCase(), color: c.color, ...SHAPES[i % SHAPES.length] }))
    : CELL_PALETTE.slice(0, 3).map((color, i) => ({ label: "", color, ...SHAPES[i] }));
  if (hasFeature("paperclip")) list.push({ label: "ATELIER", color: PAPERCLIP_COLOR, ...ATELIER });
  return list.map((b) => ({ ...b, w: Math.max(b.w, Math.min(26, b.label.length + 4)) }));
}

const hash = (a: number, b: number, c = 0) => {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const pick = (set: string, r: number) => set[Math.floor(r * set.length) % set.length];
function mix(hex: string, to: string, t: number): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [a, b] = [p(hex), p(to)];
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(",")})`;
}

function canvasOf(w: number, h: number, dpr: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.ceil(w * dpr));
  c.height = Math.max(1, Math.ceil(h * dpr));
  const ctx = c.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return [c, ctx];
}

/** Images du robot en mosaïque de glyphes, avec leur lueur ; `cell` = taille d'une case en px CSS. */
function robotFrames(cell: number, dpr: number, pal: Pal, font: string) {
  const pad = Math.round(cell * 6);
  const w = PX_W * cell + pad * 2;
  const h = PX_H * cell + pad * 2;
  return PX_FRAMES.map((rows, f) => {
    const [raw, r] = canvasOf(w, h, dpr);
    r.font = `700 ${Math.round(cell * 1.32)}px ${font}`;
    r.textAlign = "center";
    r.textBaseline = "middle";
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        const k = row[x];
        const col = PX_PALETTE[k];
        if (!col) continue;
        const px = pad + x * cell;
        const py = pad + y * cell;
        if (k === "k") {
          r.globalAlpha = pal.outlineAlpha;
          r.fillStyle = col;
          r.fillRect(px, py, cell, cell);
          continue;
        }
        r.globalAlpha = 0.26;
        r.fillStyle = col;
        r.fillRect(px, py, cell, cell);
        r.globalAlpha = 1;
        r.fillText(pick(GLYPHS, hash(x, y, f >> 1)), px + cell / 2, py + cell / 2 + 0.5);
      }
    });
    r.globalAlpha = 1;
    const [out, o] = canvasOf(w, h, dpr);
    o.setTransform(1, 0, 0, 1, 0, 0);
    o.shadowColor = pal.glowB;
    o.shadowBlur = cell * 7 * dpr;
    o.drawImage(raw, 0, 0);
    o.shadowColor = pal.glowA;
    o.shadowBlur = cell * 3 * dpr;
    o.drawImage(raw, 0, 0);
    o.shadowBlur = 0;
    o.drawImage(raw, 0, 0);
    return { canvas: out, w, h, pad };
  });
}

/** Mercure en glyphes : disque gris-lavande, cratères, bord éclairé, halo. */
function planet(radius: number, cell: number, dpr: number, pal: Pal, font: string) {
  const size = radius * 2 + cell * 8;
  const [c, ctx] = canvasOf(size, size, dpr);
  const cx = size / 2;
  ctx.font = `600 ${Math.round(cell * 1.3)}px ${font}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // Halo : disque dégradé vers la transparence (même teinte), jamais un carré.
  const halo = size / 2;
  const g = ctx.createRadialGradient(cx, cx, radius * 0.7, cx, cx, halo);
  g.addColorStop(0, pal.planetLit + "55");
  g.addColorStop(1, pal.planetLit + "00");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cx, halo, 0, Math.PI * 2);
  ctx.fill();
  const n = Math.ceil((radius * 2) / cell);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = (i + 0.5) * cell - radius;
      const y = (j + 0.5) * cell - radius;
      const d = Math.hypot(x, y) / radius;
      if (d > 1) continue;
      const crater = hash(Math.floor(i / 3), Math.floor(j / 3), 7) > 0.78 || hash(i, j, 3) > 0.93;
      const lit = (x * -0.7 + y * -0.7) / radius > 0.35;
      ctx.globalAlpha = d > 0.9 ? 0.55 : 0.9;
      ctx.fillStyle = crater ? pal.planetDark : lit ? pal.planetLit : pal.planet;
      ctx.fillText(pick(GLYPHS, hash(i, j, 11)), cx + x, cx + y);
    }
  }
  ctx.globalAlpha = 1;
  return { canvas: c, size };
}

/**
 * Bandeau des bâtiments du QG (répété en boucle), base posée sur le sol. Au moins aussi large que l'écran
 * (`minCells` cases) : avec peu de bâtiments, l'écart entre eux grandit au lieu de répéter le motif.
 */
function skyline(cell: number, dpr: number, pal: Pal, font: string, list: Building[], minCells: number) {
  const natural = list.reduce((n, b) => n + b.w, 0) + 6;
  const gap = Math.max(5, Math.ceil((minCells - natural) / Math.max(1, list.length)));
  const tileCells = natural + gap * list.length;
  const hCells = Math.max(...list.map((b) => b.h)) + 8;
  const w = tileCells * cell;
  const h = hCells * cell;
  const [c, ctx] = canvasOf(w, h, dpr);
  ctx.font = `600 ${Math.round(cell * 1.25)}px ${font}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  let x0 = 3;
  const put = (cx: number, cy: number, color: string, ch: string, alpha = 1) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.fillText(ch, (cx + 0.5) * cell, (cy + 0.5) * cell);
  };
  list.forEach((b, bi) => {
    const body = mix(b.color, pal.bg, pal.bldMix);
    const top = hCells - b.h;
    for (let y = top; y < hCells; y++) {
      for (let x = x0; x < x0 + b.w; x++) {
        const edge = x === x0 || x === x0 + b.w - 1 || y === top;
        const win = !edge && (x - x0) % 3 === 1 && (y - top) % 3 === 2 && y < hCells - 2;
        if (win) {
          const on = hash(x, y, bi) > 0.35;
          put(x, y, on ? "#FFC65A" : mix(b.color, pal.bg, 0.7), on ? "▪" : "·", on ? 0.95 : 0.6);
        } else {
          put(x, y, body, pick(GLYPHS, hash(x, y, 20 + bi)), edge ? 0.85 : 0.5);
        }
      }
    }
    // Toit
    const mid = x0 + Math.floor(b.w / 2);
    if (b.roof === "dome") for (let k = 0; k < 4; k++) for (let x = mid - 4 + k; x <= mid + 4 - k; x++) put(x, top - 1 - k, body, "◆", 0.8);
    if (b.roof === "peak") for (let k = 0; k < Math.ceil(b.w / 2); k++) for (let x = x0 + k; x < x0 + b.w - k; x++) put(x, top - 1 - k, body, "^", 0.8);
    if (b.roof === "saw") for (let x = x0; x < x0 + b.w; x++) if ((x - x0) % 4 < 3) put(x, top - 1 - ((x - x0) % 4 === 1 ? 1 : 0), body, "/", 0.8);
    if (b.roof === "flat") for (let k = 0; k < 4; k++) put(x0 + b.w - 3, top - 1 - k, body, "|", 0.85);
    // Enseigne : le nom de la cellule, lettres pleines dans sa couleur.
    const label = b.label;
    const lx = x0 + Math.floor((b.w - label.length) / 2);
    for (let k = 0; k < label.length && k < b.w - 2; k++) put(lx + k, top + 1, b.color, label[k], 1);
    x0 += b.w + gap;
    // Petit arbre de glyphes entre deux bâtiments
    const tx = x0 - Math.ceil(gap / 2) - 1;
    put(tx, hCells - 1, mix("#858D72", pal.bg, 0.3), "|", 0.9);
    put(tx, hCells - 2, mix("#9ad3a0", pal.bg, 0.3), "♣", 0.9);
  });
  ctx.globalAlpha = 1;
  return { canvas: c, w, h };
}

/** Bandeau du sol (répété) : liseré laiton, dalles de glyphes qui pâlissent vers le bas. */
function groundTile(cell: number, dpr: number, pal: Pal, font: string) {
  const cols = 48;
  const rows = 5;
  const [c, ctx] = canvasOf(cols * cell, rows * cell, dpr);
  ctx.font = `600 ${Math.round(cell * 1.25)}px ${font}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      ctx.globalAlpha = y === 0 ? 0.95 : 0.7 - y * 0.12;
      ctx.fillStyle = y === 0 ? pal.groundHi : pal.ground;
      const ch = y === 0 ? (x % 4 === 3 ? "·" : "=") : y === 1 && x % 8 === 0 ? "|" : pick(".:;'`,", hash(x, y, 5));
      ctx.fillText(ch, (x + 0.5) * cell, (y + 0.5) * cell);
    }
  }
  ctx.globalAlpha = 1;
  return { canvas: c, w: cols * cell, h: rows * cell };
}

type Drop = { y: number; speed: number; len: number; active: boolean; wait: number; seed: number };

function frenchDay(d = new Date()): string {
  const wd = new Intl.DateTimeFormat("fr-FR", { weekday: "long" }).format(d);
  const mo = new Intl.DateTimeFormat("fr-FR", { month: "long" }).format(d);
  return `${wd} ${DAYS[d.getDate()]} ${mo}`;
}

export function HermesTransition({ label, path }: { label: string; path: string }) {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [done, setDone] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const charsRef = useRef<Array<HTMLSpanElement | null>>([]);
  const segRef = useRef<Array<HTMLElement | null>>([]);
  const hexRef = useRef<HTMLSpanElement>(null);
  const skipRef = useRef(false);
  const sentence = `Hermès porte le courrier vers ${label}`;
  const chars = useMemo(() => Array.from(sentence), [sentence]);
  // Mots insécables (les lettres sont des <span> séparés) : la phrase ne passe à la ligne qu'entre deux mots.
  const words = useMemo(() => {
    const out: Array<{ start: number; text: string[] }> = [];
    let i = 0;
    for (const w of sentence.split(" ")) {
      out.push({ start: i, text: Array.from(w) });
      i += Array.from(w).length + 1;
    }
    return out;
  }, [sentence]);
  const day = useMemo(() => frenchDay(), []);
  const seed = useMemo(() => Math.floor(Math.random() * 0xffff), []);

  useEffect(() => {
    const root = rootRef.current;
    const view = viewRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!root || !view || !canvas || !ctx) return;
    const t0 = performance.now();
    const font = getComputedStyle(root).getPropertyValue("--font-mono").trim() || "ui-monospace, monospace";
    const light = getComputedStyle(document.documentElement).colorScheme.includes("light");
    const pal = light ? LIGHT : DARK;
    const city = buildings();
    let raf = 0;
    let leaving = false;
    let lastHex = -1;
    let W = 0;
    let H = 0;
    let dpr = 1;
    let cell = 5;
    let groundY = 0;
    let frames: ReturnType<typeof robotFrames> = [];
    let moon: ReturnType<typeof planet> | null = null;
    let sky: ReturnType<typeof skyline> | null = null;
    let soil: ReturnType<typeof groundTile> | null = null;
    let vignette: HTMLCanvasElement | null = null;
    let drops: Drop[] = [];
    const RAIN_CELL = 14;

    let lastSize = "";
    const layout = () => {
      const rect = view.getBoundingClientRect();
      const key = `${Math.round(rect.width)}x${Math.round(window.innerHeight - Math.max(rect.top, 0))}`;
      if (key === lastSize) return;
      lastSize = key;
      const visible = Math.max(320, Math.min(rect.height, window.innerHeight - Math.max(rect.top, 0)));
      view.style.height = `${Math.round(visible)}px`;
      W = Math.max(1, rect.width);
      H = Math.round(visible);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      // Robot : ~45 % de la hauteur utile, jamais plus de 62 % de la largeur ; cases entières de 3 à 7 px.
      cell = Math.max(3, Math.min(7, Math.round((H * 0.46) / PX_H), Math.floor((W * 0.62) / PX_W)));
      // Robot + légende (~170 px) centrés verticalement, jamais collés au haut.
      groundY = Math.round(Math.max(H * 0.12, (H - PX_H * cell - 170) / 2) + PX_H * cell);
      frames = robotFrames(cell, dpr, pal, font);
      moon = planet(Math.round(Math.min(W, H) * 0.15), Math.max(3, cell - 1), dpr, pal, font);
      sky = skyline(cell, dpr, pal, font, city, Math.ceil(W / cell));
      soil = groundTile(cell, dpr, pal, font);
      const [v, vc] = canvasOf(W, H, dpr);
      const g = vc.createRadialGradient(W / 2, H * 0.45, Math.min(W, H) * 0.25, W / 2, H * 0.45, Math.max(W, H) * 0.75);
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(1, pal.vignette);
      vc.fillStyle = g;
      vc.fillRect(0, 0, W, H);
      vignette = v;
      const cols = Math.ceil(W / RAIN_CELL);
      const rows = Math.ceil(H / RAIN_CELL);
      drops = Array.from({ length: cols }, (_, i) => ({ y: hash(i, 1, seed) * rows, speed: 0.08 + hash(i, 2, seed) * 0.22, len: 4 + Math.floor(hash(i, 3, seed) * 10), active: hash(i, 4, seed) < 0.55, wait: hash(i, 5, seed) * 60, seed: i }));
      if (captionRef.current) captionRef.current.style.top = `${groundY + cell * 7}px`;
    };

    const draw = (t: number) => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const bg = ctx.createRadialGradient(W / 2, H * 0.42, 0, W / 2, H * 0.42, Math.max(W, H) * 0.7);
      bg.addColorStop(0, pal.bgMid);
      bg.addColorStop(1, pal.bg);
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);
      // Vitesses : le pied posé reste fixe par rapport au sol (≈ 20 pixels du robot par seconde).
      const vGround = (20.5 * cell) / 1000;
      // Mercure, presque immobile.
      if (moon) ctx.drawImage(moon.canvas, W * 0.8 - moon.size / 2 - ((t * vGround * 0.03) % W), H * 0.2 - moon.size / 2, moon.size, moon.size);
      // Pluie de télégrammes.
      ctx.font = `500 11px ${font}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      const rows = Math.ceil(H / RAIN_CELL);
      for (let c = 0; c < drops.length; c++) {
        const d = drops[c];
        if (!d.active) continue;
        const head = Math.floor(d.y);
        for (let k = 0; k < d.len; k++) {
          const row = head - k;
          if (row < 0 || row > rows) continue;
          ctx.globalAlpha = (k === 0 ? 1 : (1 - k / d.len) * 0.6) * pal.rainAlpha;
          ctx.fillStyle = k === 0 ? pal.rainHead : pal.rain;
          ctx.fillText(pick(RAIN, hash(c, row, Math.floor(t / 400))), c * RAIN_CELL + RAIN_CELL / 2, row * RAIN_CELL);
        }
      }
      ctx.globalAlpha = 1;
      // Bâtiments du QG (parallaxe lente), base sur la ligne de sol.
      if (sky) {
        const off = (t * vGround * 0.35) % sky.w;
        for (let x = -off; x < W; x += sky.w) ctx.drawImage(sky.canvas, x, groundY - sky.h + cell, sky.w, sky.h);
      }
      // Sol qui défile sous les pas.
      if (soil) {
        const off = (t * vGround) % soil.w;
        for (let x = -off; x < W; x += soil.w) ctx.drawImage(soil.canvas, x, groundY, soil.w, soil.h);
      }
      // Robot : ombre portée puis image courante.
      const f = frames[reduced ? 1 : Math.floor(t / FRAME_MS) % frames.length];
      if (f) {
        ctx.fillStyle = pal.shadow;
        ctx.beginPath();
        ctx.ellipse(W / 2, groundY + cell * 0.6, PX_W * cell * 0.36, cell * 1.3, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.drawImage(f.canvas, Math.round(W / 2 - f.w / 2), Math.round(groundY - PX_H * cell - f.pad + cell * 0.5), f.w, f.h);
      }
      if (vignette) ctx.drawImage(vignette, 0, 0, W, H);
    };

    const stepRain = () => {
      const rows = Math.ceil(H / RAIN_CELL);
      for (const d of drops) {
        if (!d.active) {
          d.wait -= 1;
          if (d.wait <= 0) Object.assign(d, { active: true, y: -Math.random() * 8, speed: 0.08 + Math.random() * 0.22 });
          continue;
        }
        d.y += d.speed;
        if (d.y - d.len > rows) Object.assign(d, { active: Math.random() < 0.55, wait: Math.random() * 60, y: -2 });
      }
    };

    const routeBusy = () => {
      const route = root.parentElement?.querySelector(":scope > .route");
      return !!route?.querySelector(".skeleton, .px-line, .page-loading");
    };

    // Légende : glyphes violets brouillés → lettres orange fixées une à une.
    const n = chars.length;
    const decodeMs = Math.min(950, 34 * n);
    const caption = (t: number) => {
      const locked = reduced ? n : Math.floor(Math.max(0, t - 140) / (decodeMs / n));
      const tick = Math.floor(t / 55);
      for (let i = 0; i < n; i++) {
        const el = charsRef.current[i];
        if (!el) continue;
        const ch = chars[i];
        if (ch === " ") continue;
        if (i < locked) {
          if (el.dataset.s !== "1") {
            el.textContent = ch;
            el.className = "ht-ch is-set";
            el.dataset.s = "1";
          }
        } else {
          el.textContent = pick(SCRAMBLE, hash(i, tick, seed));
          if (el.dataset.s !== "0") {
            el.className = "ht-ch";
            el.dataset.s = "0";
          }
        }
      }
      const segs = segRef.current.length;
      const busy = t >= MIN_MS && routeBusy();
      const lit = leaving ? segs : Math.min(segs - 1, Math.floor((t / MIN_MS) * (segs - 1)));
      const comet = busy && !leaving ? Math.floor(t / 70) % segs : -1;
      segRef.current.forEach((s, i) => s && (s.className = i < lit || i === comet ? "on" : ""));
      const hex = (seed + Math.floor(t / 16) * 13) & 0xffff;
      if (hex !== lastHex && hexRef.current) {
        hexRef.current.textContent = `0x${hex.toString(16).toUpperCase().padStart(4, "0")}`;
        lastHex = hex;
      }
    };

    const leave = (fast = false) => {
      if (leaving) return;
      leaving = true;
      const a = root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: fast || reduced ? 160 : FADE_MS, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)", fill: "forwards" });
      a.onfinish = () => setDone(true);
    };

    let lastRain = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const t = now - t0;
      if (now - lastRain > 33) {
        stepRain();
        lastRain = now;
      }
      draw(t);
      caption(t);
      if (!leaving && (skipRef.current || (t >= MIN_MS && (!routeBusy() || t >= MAX_MS)))) leave(skipRef.current);
    };

    layout();
    let ro: ResizeObserver | null = null;
    let iv: number | undefined;
    if (reduced) {
      // Image fixe, texte direct, sortie dès que la page est prête (au moins 650 ms), fondu court.
      draw(0);
      caption(MIN_MS);
      iv = window.setInterval(() => {
        const t = performance.now() - t0;
        if (!leaving && (skipRef.current || (t >= 650 && (!routeBusy() || t >= MAX_MS)))) leave(true);
      }, 100);
    } else {
      raf = requestAnimationFrame(loop);
      ro = new ResizeObserver(() => layout());
      ro.observe(view);
    }
    const onVis = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden && !reduced) raf = requestAnimationFrame(loop);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") skipRef.current = true;
      if (reduced && skipRef.current) leave(true);
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(raf);
      if (iv) window.clearInterval(iv);
      ro?.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("keydown", onKey);
    };
  }, [chars, reduced, seed]);

  if (done) return null;
  return (
    <div
      ref={rootRef}
      className="ht"
      aria-hidden="true"
      onPointerDown={() => {
        skipRef.current = true;
      }}
    >
      <div ref={viewRef} className="ht-view">
        <canvas ref={canvasRef} className="ht-canvas" />
        <div ref={captionRef} className="ht-caption">
          <p className="ht-sentence">
            {words.map((w, wi) => (
              <span key={wi} className="ht-word">
                {w.text.map((_, k) => (
                  <span
                    key={k}
                    ref={(el) => {
                      charsRef.current[w.start + k] = el;
                    }}
                    className="ht-ch"
                  >
                    ·
                  </span>
                ))}
                {wi === words.length - 1 && <span className="ht-cursor" />}
              </span>
            )).flatMap((el, i) => (i === 0 ? [el] : [" ", el]))}
          </p>
          <span className="ht-bar">
            {Array.from({ length: 18 }, (_, i) => (
              <i
                key={i}
                ref={(el) => {
                  segRef.current[i] = el;
                }}
              />
            ))}
          </span>
          <span className="ht-meta">
            hermes//<span ref={hexRef}>0x0000</span>//{day}
          </span>
          <span className="ht-path">{path}</span>
        </div>
      </div>
    </div>
  );
}
