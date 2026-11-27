import { useSearchParams } from "react-router-dom";

/** Onglet courant dans l'URL (?tab=…), pour pouvoir partager ou recharger la vue. */
export function useTabParam<T extends string>(allowed: readonly T[], fallback: T): [T, (t: T) => void] {
  const [params, setParams] = useSearchParams();
  const raw = params.get("tab");
  const tab = (allowed as readonly string[]).includes(raw ?? "") ? (raw as T) : fallback;
  const set = (t: T) => {
    const p = new URLSearchParams(params);
    if (t === fallback) p.delete("tab");
    else p.set("tab", t);
    setParams(p, { replace: true });
  };
  return [tab, set];
}
