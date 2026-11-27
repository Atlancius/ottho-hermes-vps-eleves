import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, toApiError } from "./api";
import { onClockChange, serverNow } from "./clock";
import type { Org } from "./types";

export type ApiState<T> = {
  data: T | undefined;
  error: ApiError | undefined;
  loading: boolean;
  /** Endpoint absent ou fonction désactivée (404/501) : la page affiche « Fonction désactivée ». */
  unavailable: boolean;
  reload: () => Promise<void>;
};

/**
 * Charge un endpoint GET. Avec intervalMs, rafraîchit périodiquement,
 * en pause quand l'onglet est masqué, et recharge dès qu'il redevient visible.
 * En cas d'échec d'un rafraîchissement, les dernières données restent affichées.
 */
export function useApi<T>(path: string | null, intervalMs?: number): ApiState<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<ApiError | undefined>(undefined);
  const [loading, setLoading] = useState<boolean>(!!path);
  const seq = useRef(0);

  const load = useCallback(async () => {
    if (!path) return;
    const id = ++seq.current;
    try {
      const d = await api<T>(path);
      if (id !== seq.current) return;
      setData(d);
      setError(undefined);
    } catch (e) {
      if (id !== seq.current) return;
      setError(toApiError(e));
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    setData(undefined);
    setError(undefined);
    setLoading(!!path);
    void load();
  }, [load, path]);

  useEffect(() => {
    if (!intervalMs || !path) return;
    let timer: number | undefined;
    const stop = () => {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    };
    const start = () => {
      stop();
      timer = window.setInterval(() => {
        if (document.visibilityState === "visible") void load();
      }, intervalMs);
    };
    const onVis = () => {
      if (document.visibilityState === "visible") {
        void load();
        start();
      } else stop();
    };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [intervalMs, load, path]);

  return { data, error, loading, unavailable: !!error?.notAvailable, reload: load };
}

/** Heure du serveur qui force un re-rendu (« vu il y a … » reste juste malgré une horloge locale décalée). */
export function useNow(stepMs = 10_000): number {
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const tick = () => setNow(serverNow());
    const t = window.setInterval(tick, stepMs);
    const off = onClockChange(tick);
    return () => {
      window.clearInterval(t);
      off();
    };
  }, [stepMs]);
  return now;
}

// Organisation partagée (avatars de la recherche, des notifications…) : un seul appel par minute.
let orgCache: { at: number; promise: Promise<Org> } | null = null;

export function loadOrg(force = false): Promise<Org> {
  if (!force && orgCache && Date.now() - orgCache.at < 60_000) return orgCache.promise;
  const promise = api<Org>("/api/org");
  orgCache = { at: Date.now(), promise };
  promise.catch(() => {
    orgCache = null;
  });
  return promise;
}

export function useOrgIndex(): Map<string, Org["agents"][number]> {
  const [idx, setIdx] = useState<Map<string, Org["agents"][number]>>(() => new Map());
  useEffect(() => {
    let alive = true;
    loadOrg()
      .then((o) => {
        if (alive) setIdx(new Map(o.agents.map((a) => [a.id, a])));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return idx;
}

export function useMediaQuery(q: string): boolean {
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [q]);
  return m;
}
