// Écran de chargement « Hermès » — un seul composant pour tous les temps d'attente.
//
//   <HermesLoader />                                   scène plein cadre (pluie de télégrammes, robot messager, légende décodée)
//   <HermesLoader variant="sobre" />                   attente courte : rien pendant 600 ms, puis fondu de 300 ms
//   <HermesLoader layout="fullscreen" leaving onLeft/> démarrage de l'app, sortie en rideau vers la coque
//   <HermesLoader layout="overlay" progress={0.4} />   par-dessus un conteneur position: relative (ex. scène 3D du QG)
//
// `progress` (0 → 1) remplit la barre à segments ; sans valeur, la barre est indéterminée (comète).
// `leaving` joue la sortie (rideau en plein écran, fondu sinon) puis appelle `onLeft` : c'est au parent de démonter.
// « Réduire les animations » : aucune pluie animée, robot immobile, légende affichée d'emblée.

import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { KitImg, type KitRobot } from "../design/kit";
import { useMediaQuery } from "../hooks";
import { cx } from "../util";

export type HermesLoaderProps = {
  /** Légende décodée lettre par lettre. */
  label?: string;
  /** Ligne mono sous la légende (étape en cours, fichier…). */
  meta?: string;
  /** Progression réelle 0 → 1 ; absente = indéterminée. */
  progress?: number;
  variant?: "scene" | "sobre";
  layout?: "fullscreen" | "inline" | "overlay";
  robot?: KitRobot;
  /** Délai d'apparition en ms (défaut : 600 en sobre, 0 en scène). */
  delay?: number;
  leaving?: boolean;
  onLeft?: () => void;
  className?: string;
};

const SEGMENTS = 16;
const SCRAMBLE = "ABCDEFHKMNRSTXZ0123456789@#%&+=/<>";
const RAIN = "0123456789@→↗↘·:/#+✉☿⌁▸◦·→@01";

export function HermesLoader({ label = "Hermès prépare ton cockpit…", meta, progress, variant = "scene", layout = "inline", robot = "m03", delay, leaving, onLeft, className }: HermesLoaderProps) {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const wait = delay ?? (variant === "sobre" ? 600 : 0);
  const sobre = variant === "sobre";
  const p = progress === undefined ? undefined : Math.max(0, Math.min(1, progress));
  const leftRef = useRef(false);

  // Sortie : l'animation CSS appelle onLeft ; filet de sécurité si l'animation n'a pas lieu (onglet masqué…).
  useEffect(() => {
    if (!leaving) return;
    leftRef.current = false;
    const t = window.setTimeout(() => {
      if (!leftRef.current) {
        leftRef.current = true;
        onLeft?.();
      }
    }, 900);
    return () => window.clearTimeout(t);
  }, [leaving, onLeft]);

  return (
    <div
      className={cx("hl", `hl-${variant}`, `hl-${layout}`, leaving && "is-leaving", className)}
      role="status"
      aria-live="polite"
      aria-busy={!leaving}
      style={{ "--hl-delay": `${wait}ms` } as CSSProperties}
      onAnimationEnd={(e) => {
        if (leaving && e.target === e.currentTarget && e.animationName.startsWith("hl-leave") && !leftRef.current) {
          leftRef.current = true;
          onLeft?.();
        }
      }}
    >
      {!sobre && <GlyphRain still={reduced} />}
      {!sobre && <div className="hl-veil" aria-hidden="true" />}
      <div className="hl-center">
        {sobre ? (
          <span className="hl-mini" aria-hidden="true">
            <KitImg robot={robot} form="buste" size={48} eager />
          </span>
        ) : (
          <Messenger robot={robot} still={reduced} />
        )}
        <p className="hl-caption">
          <span className="sr-only">{label}</span>
          <Decoded text={label} still={reduced} startAfter={wait} />
          <span className="hl-cursor" aria-hidden="true" />
        </p>
        <div className="hl-meta">
          <SegmentBar progress={p} small={sobre} />
          {(meta || p !== undefined) && (
            <span className="hl-meta-text">
              {meta}
              {meta && p !== undefined && " · "}
              {p !== undefined && <span className="tabular">{Math.round(p * 100)} %</span>}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/** Attente sur une ligne (cartes, modales) : invisible 600 ms, puis segments en comète et légende décodée. */
export function HermesLine({ label = "Chargement…", delay = 600 }: { label?: string; delay?: number }) {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  return (
    <div className="loading hl-line" role="status" aria-live="polite" style={{ "--hl-delay": `${delay}ms` } as CSSProperties}>
      <span className="hl-bar is-indeterminate" aria-hidden="true">
        {Array.from({ length: 5 }, (_, i) => (
          <i key={i} style={{ "--i": i } as CSSProperties} />
        ))}
      </span>
      <span className="sr-only">{label}</span>
      <Decoded text={label} still={reduced} startAfter={delay} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Robot messager : vol doux, faisceau d'orbite et enveloppe qui fait le tour.
// ---------------------------------------------------------------------------

function Messenger({ robot, still }: { robot: KitRobot; still: boolean }) {
  // Orbite elliptique autour du robot ; l'enveloppe passe derrière lui (moitié haute) puis devant (moitié basse) :
  // deux copies synchronisées, chacune découpée sur sa moitié.
  const id = useId().replace(/:/g, "");
  const path = "M 20 112 a 110 34 0 1 1 220 0 a 110 34 0 1 1 -220 0";
  const envelope = (
    <g className="hl-envelope">
      {!still && <animateMotion dur="3.6s" repeatCount="indefinite" path={path} rotate="0" />}
      <g transform={still ? "translate(236 120)" : undefined}>
        <rect x="-9" y="-6" width="18" height="12" rx="2.2" className="hl-env-body" />
        <path d="M -8.5 -5 L 0 1.6 L 8.5 -5" className="hl-env-flap" />
      </g>
    </g>
  );
  return (
    <div className="hl-stage" aria-hidden="true">
      <svg className="hl-orbit hl-orbit-back" viewBox="0 0 260 200">
        <defs>
          <clipPath id={`${id}-b`}>
            <rect x="0" y="0" width="260" height="112" />
          </clipPath>
        </defs>
        <path d={path} className="hl-orbit-path" />
        <g clipPath={`url(#${id}-b)`}>{envelope}</g>
      </svg>
      <span className="hl-flight">
        <KitImg robot={robot} size={190} eager className="hl-robot" />
      </span>
      <span className="hl-shadow" />
      <svg className="hl-orbit hl-orbit-front" viewBox="0 0 260 200">
        <defs>
          <clipPath id={`${id}-f`}>
            <rect x="0" y="112" width="260" height="88" />
          </clipPath>
        </defs>
        <path d={path} className="hl-orbit-path hl-orbit-path-front" clipPath={`url(#${id}-f)`} />
        <g clipPath={`url(#${id}-f)`}>{envelope}</g>
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Légende décodée : glyphes brouillés couleur laiton qui se fixent un à un.
// ---------------------------------------------------------------------------

export function Decoded({ text, still, startAfter }: { text: string; still: boolean; startAfter: number }) {
  const [shown, setShown] = useState(still ? text.length : 0);
  const [, setTick] = useState(0);
  useEffect(() => {
    if (still) {
      setShown(text.length);
      return;
    }
    setShown(0);
    let n = 0;
    let frames = 0;
    let iv: number | undefined;
    // Phase brouillée de ~200 ms, puis trois lettres toutes les 80 ms : ~0,7 s pour une légende de 27 signes.
    const start = window.setTimeout(() => {
      iv = window.setInterval(() => {
        frames++;
        if (frames > 5) n = Math.min(text.length, n + 1 + (frames % 2 === 0 ? 1 : 0));
        setShown(n);
        setTick((t) => t + 1);
        if (n >= text.length) window.clearInterval(iv);
      }, 40);
    }, Math.max(0, startAfter - 120));
    return () => {
      window.clearTimeout(start);
      if (iv) window.clearInterval(iv);
    };
  }, [text, still, startAfter]);

  const chars = Array.from(text);
  return (
    <span className="hl-decoded" aria-hidden="true">
      {chars.map((c, i) =>
        i < shown || c === " " ? (
          <span key={i}>{c}</span>
        ) : (
          <span key={i} className="hl-scr">
            {SCRAMBLE[Math.floor(Math.random() * SCRAMBLE.length)]}
          </span>
        ),
      )}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Barre à segments : progression réelle ou comète indéterminée.
// ---------------------------------------------------------------------------

function SegmentBar({ progress, small }: { progress?: number; small?: boolean }) {
  const count = small ? 10 : SEGMENTS;
  const lit = progress === undefined ? 0 : Math.round(progress * count);
  return (
    <span
      className={cx("hl-bar", progress === undefined && "is-indeterminate")}
      role="progressbar"
      aria-label="Chargement"
      aria-valuemin={progress === undefined ? undefined : 0}
      aria-valuemax={progress === undefined ? undefined : 100}
      aria-valuenow={progress === undefined ? undefined : Math.round(progress * 100)}
    >
      {Array.from({ length: count }, (_, i) => (
        <i key={i} className={i < lit ? "on" : undefined} style={{ "--i": i, "--n": count } as CSSProperties} />
      ))}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Pluie de télégrammes (canvas) : chiffres, flèches, @, ✉, ☿ — discrets, couleurs du thème.
// ---------------------------------------------------------------------------

type Drop = { y: number; speed: number; len: number; glyphs: string[]; active: boolean; wait: number };

function GlyphRain({ still }: { still: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const CELL_W = 18;
    const CELL_H = 21;
    let w = 0;
    let h = 0;
    let drops: Drop[] = [];
    let raf = 0;
    let last = 0;
    const glyph = () => RAIN[Math.floor(Math.random() * RAIN.length)];
    const colors = () => {
      const cs = getComputedStyle(canvas);
      return { head: cs.getPropertyValue("--hl-rain-head").trim() || "#f1d395", trail: cs.getPropertyValue("--hl-rain").trim() || "#9fd7df" };
    };
    let col = colors();

    const makeDrop = (rows: number, scatter: boolean): Drop => ({
      y: scatter ? Math.random() * rows : -Math.random() * rows * 0.6,
      speed: 0.12 + Math.random() * 0.32,
      len: 5 + Math.floor(Math.random() * 12),
      glyphs: Array.from({ length: rows + 20 }, glyph),
      active: Math.random() < 0.5,
      wait: Math.random() * 120,
    });

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const r = canvas.getBoundingClientRect();
      w = Math.max(1, r.width);
      h = Math.max(1, r.height);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = `500 12.5px ${getComputedStyle(canvas).fontFamily}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      const cols = Math.ceil(w / CELL_W);
      const rows = Math.ceil(h / CELL_H);
      drops = Array.from({ length: cols }, () => makeDrop(rows, true));
      col = colors();
    };

    const draw = () => {
      ctx.clearRect(0, 0, w, h);
      const rows = Math.ceil(h / CELL_H);
      for (let c = 0; c < drops.length; c++) {
        const d = drops[c];
        if (!d.active) continue;
        const head = Math.floor(d.y);
        for (let k = 0; k < d.len; k++) {
          const row = head - k;
          if (row < 0 || row > rows) continue;
          const a = k === 0 ? 0.95 : (1 - k / d.len) * 0.55;
          ctx.globalAlpha = a;
          ctx.fillStyle = k === 0 ? col.head : col.trail;
          ctx.fillText(d.glyphs[row % d.glyphs.length], c * CELL_W + CELL_W / 2, row * CELL_H);
        }
      }
      ctx.globalAlpha = 1;
    };

    const step = (t: number) => {
      raf = requestAnimationFrame(step);
      if (t - last < 33) return; // ~30 images/s suffisent à une pluie lente
      last = t;
      const rows = Math.ceil(h / CELL_H);
      for (const d of drops) {
        if (!d.active) {
          d.wait -= 1;
          if (d.wait <= 0) Object.assign(d, makeDrop(rows, false), { active: true });
          continue;
        }
        d.y += d.speed;
        if (Math.random() < 0.04) d.glyphs[Math.floor(Math.random() * d.glyphs.length)] = glyph();
        if (d.y - d.len > rows) Object.assign(d, makeDrop(rows, false), { active: Math.random() < 0.5 });
      }
      draw();
    };

    resize();
    draw();
    const ro = new ResizeObserver(() => {
      resize();
      draw();
    });
    ro.observe(canvas);
    const onVis = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden && !still) raf = requestAnimationFrame(step);
    };
    // Le thème peut changer pendant l'attente : relire les couleurs.
    const mo = new MutationObserver(() => {
      col = colors();
      draw();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    if (!still) raf = requestAnimationFrame(step);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [still]);
  return <canvas ref={ref} className="hl-rain" aria-hidden="true" />;
}
