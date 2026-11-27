import { useCallback, useState } from "react";

export type ThemeChoice = "light" | "dark" | "auto";
const KEY = "cockpit-theme";

export function readTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "light" || v === "dark" || v === "auto") return v;
  } catch {
    /* stockage indisponible : thème par défaut */
  }
  return "dark";
}

export function applyTheme(t: ThemeChoice): void {
  const el = document.documentElement;
  if (t === "auto") el.removeAttribute("data-theme");
  else el.setAttribute("data-theme", t);
}

export function useTheme(): [ThemeChoice, (t: ThemeChoice) => void] {
  const [theme, setTheme] = useState<ThemeChoice>(readTheme);
  const set = useCallback((t: ThemeChoice) => {
    setTheme(t);
    applyTheme(t);
    try {
      localStorage.setItem(KEY, t);
    } catch {
      /* ignoré */
    }
  }, []);
  return [theme, set];
}
