// Textures dessinées en canvas : écrans faciaux Soft 3D, visages brodés Feutrine,
// bruit de feutrine, poches cousues, indicateurs au-dessus de la tête, étiquettes de zone.

import { CanvasTexture, RepeatWrapping, SRGBColorSpace } from "three";
import type { AgentState } from "../types";
import { FELT, SOFT, type FeltVariant } from "./constants";
import type { ResourceCache } from "./resources";

type Ctx = CanvasRenderingContext2D;

function canvas(w: number, h: number): { c: HTMLCanvasElement; ctx: Ctx } {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D indisponible");
  return { c, ctx };
}

function toTexture(c: HTMLCanvasElement, color = true): CanvasTexture {
  const t = new CanvasTexture(c);
  if (color) t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function ellipse(ctx: Ctx, cx: number, cy: number, rx: number, ry: number): void {
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
}

/** Générateur pseudo-aléatoire déterministe (même bruit à chaque chargement). */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Soft 3D : écran facial anthracite, yeux aqua selon l'état
// ---------------------------------------------------------------------------

function drawSoftEyes(ctx: Ctx, w: number, h: number, state: AgentState, glowOnly: boolean): void {
  const eye = state === "error" ? SOFT.eyeError : SOFT.eye;
  const lx = 0.34 * w;
  const rx = 0.66 * w;
  const cy = 0.47 * h;
  ctx.fillStyle = eye;
  ctx.strokeStyle = eye;
  ctx.lineCap = "round";

  switch (state) {
    case "working": {
      // Yeux ovales attentifs + petit sourire.
      for (const x of [lx, rx]) {
        ellipse(ctx, x, cy, 0.062 * w, 0.17 * h);
        ctx.fill();
      }
      if (!glowOnly) {
        ctx.fillStyle = "rgba(255,255,255,0.55)";
        for (const x of [lx, rx]) {
          ellipse(ctx, x - 0.02 * w, cy - 0.07 * h, 0.014 * w, 0.03 * h);
          ctx.fill();
        }
      }
      ctx.lineWidth = 0.028 * h;
      ctx.beginPath();
      ctx.arc(0.5 * w, 0.62 * h, 0.05 * w, 0.18 * Math.PI, 0.82 * Math.PI);
      ctx.stroke();
      break;
    }
    case "idle": {
      // Yeux mi-clos : moitié basse de l'ovale, paupière droite.
      for (const x of [lx, rx]) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x - 0.08 * w, cy - 0.01 * h, 0.16 * w, 0.3 * h);
        ctx.clip();
        ellipse(ctx, x, cy, 0.062 * w, 0.15 * h);
        ctx.fill();
        ctx.restore();
        ctx.lineWidth = 0.035 * h;
        ctx.beginPath();
        ctx.moveTo(x - 0.07 * w, cy - 0.01 * h);
        ctx.lineTo(x + 0.07 * w, cy - 0.01 * h);
        ctx.stroke();
      }
      ctx.lineWidth = 0.024 * h;
      ctx.beginPath();
      ctx.arc(0.5 * w, 0.64 * h, 0.035 * w, 0.2 * Math.PI, 0.8 * Math.PI);
      ctx.stroke();
      break;
    }
    case "error": {
      // Yeux d'alerte : ovales serrés, sourcils obliques, bouche plate. Teinte rouge contenue.
      for (const x of [lx, rx]) {
        ellipse(ctx, x, cy + 0.03 * h, 0.05 * w, 0.12 * h);
        ctx.fill();
      }
      ctx.lineWidth = 0.035 * h;
      ctx.beginPath();
      ctx.moveTo(lx - 0.07 * w, cy - 0.2 * h);
      ctx.lineTo(lx + 0.06 * w, cy - 0.12 * h);
      ctx.moveTo(rx + 0.07 * w, cy - 0.2 * h);
      ctx.lineTo(rx - 0.06 * w, cy - 0.12 * h);
      ctx.moveTo(0.46 * w, 0.68 * h);
      ctx.lineTo(0.54 * w, 0.68 * h);
      ctx.stroke();
      break;
    }
    case "unknown": {
      ctx.fillStyle = SOFT.eyeUnknown;
      ctx.font = `700 ${Math.round(0.56 * h)}px Inter, system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("?", 0.5 * w, 0.52 * h);
      break;
    }
    case "sleeping":
      // Écran éteint : rien d'allumé.
      break;
  }
}

/** Écran Soft 3D : map (anthracite + yeux) et emissiveMap (yeux seuls). Alpha = visière arrondie. */
export function softFaceTextures(res: ResourceCache, state: AgentState): { map: CanvasTexture; emissive: CanvasTexture } {
  const w = res.lite ? 288 : 480;
  const h = Math.round(w / 1.5);
  const map = res.texture(`soft-face-map:${state}`, () => {
    const { c, ctx } = canvas(w, h);
    const bg = state === "sleeping" ? SOFT.screenOff : state === "error" ? SOFT.screenError : SOFT.screen;
    roundRect(ctx, 2, 2, w - 4, h - 4, h * 0.34);
    ctx.fillStyle = bg;
    ctx.fill();
    drawSoftEyes(ctx, w, h, state, false);
    return toTexture(c);
  });
  const emissive = res.texture(`soft-face-glow:${state}`, () => {
    const { c, ctx } = canvas(w, h);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    ctx.globalAlpha = state === "unknown" ? 0.55 : 1;
    drawSoftEyes(ctx, w, h, state, true);
    return toTexture(c);
  });
  return { map, emissive };
}

// ---------------------------------------------------------------------------
// Feutrine : visage brodé
// ---------------------------------------------------------------------------

function stitchStroke(ctx: Ctx, h: number, color: string, width = 0.022): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width * h;
  ctx.setLineDash([0.055 * h, 0.035 * h]);
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.setLineDash([]);
}

export function feltFaceTexture(res: ResourceCache, v: FeltVariant, state: AgentState): CanvasTexture {
  return res.texture(`felt-face:${v.id}:${state}`, () => {
    const w = res.lite ? 256 : 448;
    const h = Math.round(w * 0.8);
    const { c, ctx } = canvas(w, h);
    const panel = v.id === "f01";

    // Fond : panneau rectangulaire (F01) ou ovale (F02, F03), bord cousu.
    if (panel) roundRect(ctx, 3, 3, w - 6, h - 6, h * 0.26);
    else ellipse(ctx, w / 2, h / 2, w / 2 - 3, h / 2 - 3);
    ctx.fillStyle = v.face;
    ctx.fill();
    if (panel) roundRect(ctx, 0.06 * h, 0.06 * h, w - 0.12 * h, h - 0.12 * h, h * 0.2);
    else ellipse(ctx, w / 2, h / 2, w / 2 - 0.07 * h, h / 2 - 0.07 * h);
    stitchStroke(ctx, h, panel ? FELT.thread : "#B9A27F");

    const lx = 0.34 * w;
    const rx = 0.66 * w;
    const cy = 0.5 * h;
    const erx = panel ? 0.085 * w : 0.095 * w;
    const ery = panel ? 0.17 * h : 0.21 * h;
    const iris = panel ? FELT.eyeWhite : FELT.pupil;
    const pupil = panel ? FELT.pupil : "#0E1428";

    if (state === "sleeping") {
      // Yeux fermés, fil gris.
      ctx.strokeStyle = FELT.closed;
      ctx.lineWidth = 0.04 * h;
      ctx.lineCap = "round";
      for (const x of [lx, rx]) {
        ctx.beginPath();
        ctx.arc(x, cy - 0.02 * h, erx * 0.9, 0.12 * Math.PI, 0.88 * Math.PI);
        ctx.stroke();
      }
      return toTexture(c);
    }

    for (const x of [lx, rx]) {
      ellipse(ctx, x, cy, erx, ery);
      ctx.fillStyle = iris;
      ctx.fill();
      ellipse(ctx, x, cy, erx, ery);
      stitchStroke(ctx, h, panel ? "#C9BFA8" : "#3A3F5C", 0.014);
      ellipse(ctx, x + 0.01 * w, cy + 0.03 * h, erx * 0.5, ery * 0.5);
      ctx.fillStyle = pupil;
      ctx.fill();
      ellipse(ctx, x - erx * 0.32, cy - ery * 0.35, erx * 0.2, ery * 0.16);
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.fill();
    }

    if (state === "idle") {
      // Paupières mi-closes, dans la couleur du visage, ourlet cousu.
      for (const x of [lx, rx]) {
        ctx.fillStyle = v.face;
        ctx.fillRect(x - erx * 1.25, cy - ery * 1.3, erx * 2.5, ery * 1.25);
        ctx.beginPath();
        ctx.moveTo(x - erx * 1.05, cy - ery * 0.05);
        ctx.lineTo(x + erx * 1.05, cy - ery * 0.05);
        ctx.strokeStyle = panel ? FELT.thread : "#6B5A44";
        ctx.lineWidth = 0.03 * h;
        ctx.lineCap = "round";
        ctx.stroke();
      }
    }
    if (state === "error") {
      // Sourcils inquiets brodés.
      ctx.strokeStyle = panel ? FELT.thread : "#6B5A44";
      ctx.lineWidth = 0.03 * h;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(lx - erx, cy - ery * 1.35);
      ctx.lineTo(lx + erx * 0.8, cy - ery * 1.15);
      ctx.moveTo(rx + erx, cy - ery * 1.35);
      ctx.lineTo(rx - erx * 0.8, cy - ery * 1.15);
      ctx.stroke();
    }
    return toTexture(c);
  });
}

/** Bruit de feutrine (fibres) : sert de map (multipliée par la couleur) et de bumpMap. */
export function feltNoiseTexture(res: ResourceCache): CanvasTexture {
  return res.texture("felt-noise", () => {
    const size = res.lite ? 96 : 192;
    const { c, ctx } = canvas(size, size);
    const img = ctx.createImageData(size, size);
    const rnd = prng(20261020);
    for (let i = 0; i < size * size; i++) {
      const v = 214 + Math.floor(rnd() * 41);
      img.data[i * 4] = v;
      img.data[i * 4 + 1] = v;
      img.data[i * 4 + 2] = v;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    // Fibres courtes, claires et sombres.
    for (let i = 0; i < size * 3; i++) {
      const x = rnd() * size;
      const y = rnd() * size;
      const a = rnd() * Math.PI;
      const l = 2 + rnd() * 5;
      ctx.strokeStyle = rnd() > 0.5 ? "rgba(255,255,255,0.35)" : "rgba(80,80,80,0.18)";
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      ctx.stroke();
    }
    const t = toTexture(c);
    t.wrapS = RepeatWrapping;
    t.wrapT = RepeatWrapping;
    t.repeat.set(2, 2);
    return t;
  });
}

/** Poche ou ventre cousu (feutrine). */
export function patchTexture(res: ResourceCache, color: string, shape: "rect" | "oval"): CanvasTexture {
  return res.texture(`felt-patch:${color}:${shape}`, () => {
    const w = res.lite ? 128 : 256;
    const h = Math.round(w * 0.85);
    const { c, ctx } = canvas(w, h);
    if (shape === "rect") roundRect(ctx, 2, 2, w - 4, h - 4, h * 0.18);
    else ellipse(ctx, w / 2, h / 2, w / 2 - 2, h / 2 - 2);
    ctx.fillStyle = color;
    ctx.fill();
    if (shape === "rect") roundRect(ctx, 0.08 * h, 0.08 * h, w - 0.16 * h, h - 0.16 * h, h * 0.12);
    else ellipse(ctx, w / 2, h / 2, w / 2 - 0.08 * h, h / 2 - 0.08 * h);
    stitchStroke(ctx, h, "#7A5A3E", 0.03);
    if (shape === "rect") {
      ctx.strokeStyle = "#5C3F2B";
      ctx.lineWidth = 0.045 * h;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(0.62 * w, 0.32 * h);
      ctx.lineTo(0.62 * w, 0.58 * h);
      ctx.moveTo(0.74 * w, 0.32 * h);
      ctx.lineTo(0.74 * w, 0.58 * h);
      ctx.stroke();
    }
    return toTexture(c);
  });
}

// ---------------------------------------------------------------------------
// Indicateurs et étiquettes
// ---------------------------------------------------------------------------

export type IndicatorKind = "error" | "unknown" | "z";

export function indicatorTexture(res: ResourceCache, kind: IndicatorKind): CanvasTexture {
  return res.texture(`indicator:${kind}`, () => {
    const s = 128;
    const { c, ctx } = canvas(s, s);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (kind === "z") {
      ctx.font = `italic 700 ${Math.round(s * 0.62)}px Inter, system-ui, sans-serif`;
      ctx.lineWidth = s * 0.06;
      ctx.strokeStyle = "rgba(20,22,26,0.55)";
      ctx.strokeText("z", s / 2, s / 2);
      ctx.fillStyle = "#C9D2DE";
      ctx.fillText("z", s / 2, s / 2);
      return toTexture(c);
    }
    ellipse(ctx, s / 2, s / 2, s * 0.44, s * 0.44);
    ctx.fillStyle = kind === "error" ? "#C24A3F" : "#6E6E76";
    ctx.fill();
    ctx.lineWidth = s * 0.05;
    ctx.strokeStyle = "rgba(255,255,255,0.85)";
    ctx.stroke();
    ctx.fillStyle = "#FFFFFF";
    ctx.font = `800 ${Math.round(s * 0.56)}px Inter, system-ui, sans-serif`;
    ctx.fillText(kind === "error" ? "!" : "?", s / 2, s / 2 + s * 0.03);
    return toTexture(c);
  });
}

const DISPLAY_FONT = `"Funnel Display Variable", "Funnel Sans Variable", Inter, system-ui, sans-serif`;

/**
 * Plaque de département : nom en capitales, gros et gras, sur fond couleur de cellule, double liseré.
 * « ATELIER · Paperclip » s'écrit sur deux lignes (nom, puis sous-titre plus petit).
 */
export function plaqueTexture(res: ResourceCache, text: string, bg: string, ink: string): { texture: CanvasTexture; aspect: number } {
  const texture = res.texture(`plaque2:${text}:${bg}:${ink}`, () => {
    const [main, sub] = text.split(" · ");
    const h = sub ? 176 : 128;
    const probe = canvas(8, 8).ctx;
    const fMain = `800 ${Math.round(128 * 0.56)}px ${DISPLAY_FONT}`;
    const fSub = `650 ${Math.round(128 * 0.3)}px ${DISPLAY_FONT}`;
    probe.font = fMain;
    let tw = probe.measureText(main).width * 1.06;
    if (sub) {
      probe.font = fSub;
      tw = Math.max(tw, probe.measureText(sub).width);
    }
    const w = Math.ceil(tw + 128 * 0.9);
    const { c, ctx } = canvas(w, h);
    roundRect(ctx, 0, 0, w, h, 128 * 0.2);
    ctx.fillStyle = bg;
    ctx.fill();
    // Léger dégradé (bombé) et double liseré pour détacher la plaque du mur.
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "rgba(255,255,255,0.16)");
    grad.addColorStop(1, "rgba(0,0,0,0.14)");
    ctx.fillStyle = grad;
    ctx.fill();
    roundRect(ctx, 128 * 0.07, 128 * 0.07, w - 128 * 0.14, h - 128 * 0.14, 128 * 0.14);
    ctx.strokeStyle = ink === "#FFFFFF" ? "rgba(255,255,255,0.6)" : "rgba(0,0,0,0.32)";
    ctx.lineWidth = 128 * 0.035;
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = fMain;
    if ("letterSpacing" in ctx) (ctx as Ctx & { letterSpacing: string }).letterSpacing = "3px";
    ctx.fillText(main, w / 2, sub ? h * 0.4 : h * 0.54);
    if (sub) {
      ctx.font = fSub;
      ctx.globalAlpha = 0.85;
      ctx.fillText(sub, w / 2, h * 0.76);
      ctx.globalAlpha = 1;
    }
    return toTexture(c);
  });
  const img = texture.image as HTMLCanvasElement;
  return { texture, aspect: img.width / img.height };
}

/** Contenu d'écran d'ordinateur (lignes de code et tableau), défilé en boucle par le moteur. */
export function screenTexture(res: ResourceCache, variant: number): CanvasTexture {
  return res.texture(`screen-content:${variant}`, () => {
    const w = 128;
    const h = 256;
    const { c, ctx } = canvas(w, h);
    ctx.fillStyle = "#14202B";
    ctx.fillRect(0, 0, w, h);
    const rnd = prng(31 + variant * 17);
    const palette = variant % 2 ? ["#7FE3E0", "#D8C29A", "#E9EEF2", "#E98569"] : ["#9FD8D4", "#F2E5CF", "#7C8AA0", "#D8C29A"];
    let y = 6;
    while (y < h - 6) {
      if (rnd() < 0.14) {
        // Petit bloc graphique (barres).
        for (let k = 0; k < 6; k++) {
          const bh = 6 + rnd() * 18;
          ctx.fillStyle = palette[k % palette.length];
          ctx.globalAlpha = 0.85;
          ctx.fillRect(10 + k * 17, y + 26 - bh, 11, bh);
        }
        ctx.globalAlpha = 1;
        y += 34;
        continue;
      }
      const indent = 8 + Math.floor(rnd() * 4) * 8;
      let x = indent;
      const words = 1 + Math.floor(rnd() * 4);
      for (let k = 0; k < words && x < w - 10; k++) {
        const len = 8 + rnd() * 30;
        ctx.fillStyle = palette[Math.floor(rnd() * palette.length)];
        ctx.globalAlpha = 0.55 + rnd() * 0.4;
        ctx.fillRect(x, y, Math.min(len, w - 8 - x), 4);
        x += len + 5;
      }
      ctx.globalAlpha = 1;
      y += 9;
    }
    const t = toTexture(c);
    t.wrapS = RepeatWrapping;
    t.wrapT = RepeatWrapping;
    t.repeat.set(1, 0.5);
    return t;
  });
}

/** Logo Hermes au sol du hall : cercle or champagne, paire d'ailettes, nom. Fond transparent. */
export function logoTexture(res: ResourceCache, ink: string, gold: string = SOFT.gold): CanvasTexture {
  return res.texture(`logo:${ink}:${gold}`, () => {
    const s = 512;
    const { c, ctx } = canvas(s, s);
    const cx = s / 2;
    const cy = s * 0.44;
    ctx.strokeStyle = gold;
    ctx.lineWidth = s * 0.022;
    ctx.beginPath();
    ctx.arc(cx, cy, s * 0.33, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = s * 0.008;
    ctx.beginPath();
    ctx.arc(cx, cy, s * 0.3, 0, Math.PI * 2);
    ctx.stroke();
    // Ailettes : trois plumes de chaque côté d'un disque central.
    ctx.fillStyle = gold;
    for (const side of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        ctx.save();
        ctx.translate(cx + side * s * 0.07, cy - s * 0.02 + k * s * 0.045);
        ctx.rotate(side * (-0.5 + k * 0.28));
        ctx.beginPath();
        ctx.ellipse(side * s * (0.11 - k * 0.012), 0, s * (0.12 - k * 0.022), s * 0.026, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
    ctx.beginPath();
    ctx.arc(cx, cy + s * 0.02, s * 0.06, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = ink;
    ctx.font = `800 ${Math.round(s * 0.085)}px ${DISPLAY_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if ("letterSpacing" in ctx) (ctx as Ctx & { letterSpacing: string }).letterSpacing = "10px";
    ctx.fillText("HERMES", cx, s * 0.9);
    return toTexture(c);
  });
}

// ---------------------------------------------------------------------------
// Sols, lueurs et ombres de contact (v3)
// ---------------------------------------------------------------------------

function shade(hex: string, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  const f = (c: number) => Math.max(0, Math.min(255, Math.round(c * k)));
  return `rgb(${f((n >> 16) & 255)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

/** Parquet à lames décalées, veinage léger (hall). */
export function woodTexture(res: ResourceCache, base: string): CanvasTexture {
  return res.texture(`wood:${base}`, () => {
    const s = res.lite ? 256 : 512;
    const { c, ctx } = canvas(s, s);
    const rnd = prng(7);
    const rows = 8;
    const rh = s / rows;
    for (let r = 0; r < rows; r++) {
      let x = -(r % 2) * (s / 3);
      while (x < s) {
        const len = s * (0.45 + rnd() * 0.4);
        ctx.fillStyle = shade(base, 0.9 + rnd() * 0.2);
        ctx.fillRect(x, r * rh, len, rh);
        // Veinage.
        ctx.strokeStyle = "rgba(60,35,15,0.10)";
        ctx.lineWidth = 1;
        for (let g = 0; g < 5; g++) {
          const y = r * rh + rh * (0.15 + rnd() * 0.7);
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.bezierCurveTo(x + len * 0.3, y + (rnd() - 0.5) * 6, x + len * 0.7, y + (rnd() - 0.5) * 6, x + len, y);
          ctx.stroke();
        }
        ctx.fillStyle = "rgba(30,18,8,0.35)";
        ctx.fillRect(x, r * rh, 1.5, rh);
        x += len;
      }
      ctx.fillStyle = "rgba(30,18,8,0.30)";
      ctx.fillRect(0, r * rh, s, 1.5);
    }
    const t = toTexture(c);
    t.wrapS = RepeatWrapping;
    t.wrapT = RepeatWrapping;
    return t;
  });
}

/** Moquette : bruit de fibres et léger motif de dalles. */
export function carpetTexture(res: ResourceCache, base: string): CanvasTexture {
  return res.texture(`carpet:${base}`, () => {
    const s = res.lite ? 128 : 256;
    const { c, ctx } = canvas(s, s);
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, s, s);
    const rnd = prng(11);
    for (let i = 0; i < s * s * 0.25; i++) {
      ctx.fillStyle = rnd() > 0.5 ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.06)";
      ctx.fillRect(rnd() * s, rnd() * s, 1, 1);
    }
    // Dalles de 50 cm suggérées, motif en chevrons très discret.
    ctx.strokeStyle = "rgba(0,0,0,0.07)";
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, s - 2, s - 2);
    ctx.strokeStyle = "rgba(255,255,255,0.05)";
    ctx.lineWidth = 1;
    for (let k = -s; k < s; k += s / 8) {
      ctx.beginPath();
      ctx.moveTo(k, 0);
      ctx.lineTo(k + s, s);
      ctx.stroke();
    }
    const t = toTexture(c);
    t.wrapS = RepeatWrapping;
    t.wrapT = RepeatWrapping;
    return t;
  });
}

/** Disque radial (lueurs, particules, ombres de contact). color = rgb « r,g,b ». */
export function radialTexture(res: ResourceCache, kind: "glow" | "shadow"): CanvasTexture {
  return res.texture(`radial:${kind}`, () => {
    const s = 128;
    const { c, ctx } = canvas(s, s);
    const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    if (kind === "glow") {
      g.addColorStop(0, "rgba(255,255,255,1)");
      g.addColorStop(0.35, "rgba(255,255,255,0.55)");
      g.addColorStop(1, "rgba(255,255,255,0)");
    } else {
      g.addColorStop(0, "rgba(0,0,0,0.55)");
      g.addColorStop(0.55, "rgba(0,0,0,0.22)");
      g.addColorStop(1, "rgba(0,0,0,0)");
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    return toTexture(c, kind === "glow");
  });
}

/** Anneau lumineux au sol (robot au travail). */
export function ringTexture(res: ResourceCache): CanvasTexture {
  return res.texture("ring-glow", () => {
    const s = 128;
    const { c, ctx } = canvas(s, s);
    const g = ctx.createRadialGradient(s / 2, s / 2, s * 0.18, s / 2, s / 2, s / 2);
    g.addColorStop(0, "rgba(255,255,255,0)");
    g.addColorStop(0.55, "rgba(255,255,255,0.9)");
    g.addColorStop(0.7, "rgba(255,255,255,0.35)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    return toTexture(c);
  });
}
