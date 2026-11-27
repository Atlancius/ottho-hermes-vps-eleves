import { useEffect, useState } from "react";
import type { ThemeMode } from "./constants";

export type QgTheme = { mode: ThemeMode; background: string };

function luminance(css: string): number | null {
  const m = css.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  let r: number;
  let g: number;
  let b: number;
  if (m) {
    const hex = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
    r = parseInt(hex.slice(0, 2), 16);
    g = parseInt(hex.slice(2, 4), 16);
    b = parseInt(hex.slice(4, 6), 16);
  } else {
    const rgb = css.match(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i);
    if (!rgb) return null;
    r = Number(rgb[1]);
    g = Number(rgb[2]);
    b = Number(rgb[3]);
  }
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function normalizeColor(css: string): string {
  const v = css.trim();
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) return v;
  const rgb = v.match(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i);
  if (rgb) return `#${[rgb[1], rgb[2], rgb[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("")}`;
  return "#0b0b0c";
}

/** Fond de scène lu dans les variables CSS du cockpit (--bg), clair ou sombre selon sa luminance. */
export function readQgTheme(): QgTheme {
  const style = getComputedStyle(document.documentElement);
  const raw = style.getPropertyValue("--bg") || style.backgroundColor || "#0b0b0c";
  const background = normalizeColor(raw);
  const lum = luminance(background);
  return { mode: lum !== null && lum > 0.5 ? "light" : "dark", background };
}

/** Suit les changements de thème (attribut data-theme et prefers-color-scheme). */
export function useQgTheme(): QgTheme {
  const [theme, setTheme] = useState<QgTheme>(readQgTheme);
  useEffect(() => {
    const update = () =>
      setTheme((prev) => {
        const next = readQgTheme();
        return next.mode === prev.mode && next.background === prev.background ? prev : next;
      });
    const mo = new MutationObserver(update);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    mq.addEventListener("change", update);
    update();
    return () => {
      mo.disconnect();
      mq.removeEventListener("change", update);
    };
  }, []);
  return theme;
}
