// Client API commun du cockpit.
// - cookie de session même origine (credentials: "same-origin")
// - en-tête X-Cockpit: 1 sur toute mutation (protection CSRF exigée par le serveur)
// - 401 → redirection vers /login (sauf appels d'authentification)
// - 428 → modale de re-confirmation TOTP, puis rejeu de l'appel (une seule fois)
// - erreurs traduites en français
// - en-tête Date de chaque réponse transmis à l'horloge serveur (clock.ts)

import { noteServerDateHeader } from "./clock";

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export class ApiError extends Error {
  status: number;
  code: string;
  /** Corps JSON complet de la réponse d'erreur (ex. 409 : contenu actuel). */
  body: Record<string, unknown> | null;

  constructor(status: number, code: string, message: string, body: Record<string, unknown> | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.body = body;
  }

  /** Endpoint pas encore livré côté serveur (lot à venir). */
  get notAvailable(): boolean {
    return this.status === 404 || this.status === 501;
  }
}

export type ApiOptions = {
  method?: Method;
  body?: unknown;
  signal?: AbortSignal;
  /** Ne pas rediriger vers /login sur 401 (formulaires de connexion). */
  noAuthRedirect?: boolean;
  /** Ne pas ouvrir la modale TOTP sur 428 (l'appel de re-confirmation lui-même). */
  noReauth?: boolean;
  /** Corps binaire envoyé tel quel (téléversement par morceaux). */
  raw?: Blob | ArrayBuffer;
};

// ---------------------------------------------------------------------------
// Mode démo : ?mock=1 (mémorisé pour l'onglet) ou VITE_MOCK=1 au build.
// Par sécurité, ?mock=1 n'est accepté qu'en développement ou sur un hôte local :
// sur le vrai domaine, le cockpit n'affiche jamais de données fictives.
// ---------------------------------------------------------------------------

const MOCK_KEY = "cockpit-mock";

function isLocalHost(): boolean {
  const h = window.location.hostname;
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1" || h.endsWith(".localhost");
}

export const mockActive: boolean = (() => {
  if (import.meta.env.VITE_MOCK === "1") return true;
  if (!import.meta.env.DEV && !isLocalHost()) return false;
  const param = new URLSearchParams(window.location.search).get("mock");
  try {
    if (param === "1") {
      sessionStorage.setItem(MOCK_KEY, "1");
      return true;
    }
    if (param === "0") {
      sessionStorage.removeItem(MOCK_KEY);
      return false;
    }
    return sessionStorage.getItem(MOCK_KEY) === "1";
  } catch {
    return param === "1";
  }
})();

/**
 * Démo uniquement : ?mockslow=<ms> ralentit chaque réponse fictive et chaque page chargée à la demande,
 * pour observer les écrans de chargement (mémorisé pour l'onglet, ?mockslow=0 l'efface). Toujours 0 hors démo.
 */
export const demoSlowMs: () => number = (() => {
  if (!mockActive) return () => 0;
  let v = 0;
  try {
    const q = new URLSearchParams(window.location.search).get("mockslow");
    if (q !== null) sessionStorage.setItem("cockpit-mockslow", String(Math.max(0, Math.min(20_000, Number(q) || 0))));
    v = Number(sessionStorage.getItem("cockpit-mockslow") ?? 0) || 0;
  } catch {
    v = 0;
  }
  return () => v;
})();

/** Démo uniquement : retarde un import dynamique de `demoSlowMs()` (React.lazy), sans effet hors démo. */
export function withDemoDelay<T>(load: () => Promise<T>): () => Promise<T> {
  return () => {
    const ms = demoSlowMs();
    return ms ? new Promise<T>((r, j) => window.setTimeout(() => void load().then(r, j), ms)) : load();
  };
}

// ---------------------------------------------------------------------------
// Re-confirmation TOTP : la modale (ReauthProvider) enregistre son gestionnaire ici.
// Plusieurs 428 simultanés partagent la même demande.
// ---------------------------------------------------------------------------

type ReauthHandler = () => Promise<boolean>;
let reauthHandler: ReauthHandler | null = null;
let pendingReauth: Promise<boolean> | null = null;

export function setReauthHandler(h: ReauthHandler | null): void {
  reauthHandler = h;
}

function askReauth(): Promise<boolean> {
  if (!reauthHandler) return Promise.resolve(false);
  if (!pendingReauth) {
    pendingReauth = reauthHandler().finally(() => {
      pendingReauth = null;
    });
  }
  return pendingReauth;
}

// ---------------------------------------------------------------------------

const DEFAULT_MESSAGES: Record<number, string> = {
  400: "Requête invalide.",
  401: "Session expirée : reconnecte-toi.",
  403: "Action refusée.",
  404: "Introuvable.",
  409: "Conflit : l'état a changé entre-temps, recharge la page.",
  423: "Ressource verrouillée pour le moment.",
  428: "Re-confirmation par code TOTP requise.",
  429: "Trop de tentatives : réessaie dans un moment.",
  500: "Erreur interne du serveur.",
  501: "Pas encore disponible.",
  502: "Le service visé ne répond pas.",
  503: "Service momentanément indisponible.",
  504: "Le service visé a mis trop de temps à répondre.",
};

function defaultMessage(status: number): string {
  return DEFAULT_MESSAGES[status] ?? (status >= 500 ? "Erreur du serveur." : `Erreur ${status}.`);
}

type RawResponse = { status: number; body: unknown };

async function rawFetch(method: Method, path: string, body: unknown, signal?: AbortSignal, raw?: Blob | ArrayBuffer): Promise<RawResponse> {
  if (mockActive) {
    const { mockFetch } = await import("./mock");
    if (signal?.aborted) throw new DOMException("Annulé", "AbortError");
    return mockFetch(method, path, raw ?? body);
  }
  const headers: Record<string, string> = { Accept: "application/json" };
  if (method !== "GET") headers["X-Cockpit"] = "1";
  let payload: BodyInit | undefined;
  if (raw !== undefined) {
    headers["Content-Type"] = "application/octet-stream";
    payload = raw;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: payload, credentials: "same-origin", signal, cache: "no-store" });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiError(0, "network", "Serveur injoignable : vérifie ta connexion.");
  }
  noteServerDateHeader(res.headers.get("Date"));
  let parsed: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  return { status: res.status, body: parsed };
}

function redirectToLogin(): void {
  const here = window.location.pathname + window.location.search;
  if (window.location.pathname.startsWith("/login") || window.location.pathname.startsWith("/enroll")) return;
  window.location.assign(`/login?next=${encodeURIComponent(here)}`);
}

export async function api<T>(path: string, opts: ApiOptions = {}): Promise<T> {
  const method = opts.method ?? "GET";
  let attempt = 0;
  for (;;) {
    const { status, body } = await rawFetch(method, path, opts.body, opts.signal, opts.raw);
    if (status >= 200 && status < 300) return body as T;

    if (status === 428 && !opts.noReauth && attempt === 0) {
      attempt++;
      const ok = await askReauth();
      if (ok) continue; // rejeu de l'appel initial
      throw new ApiError(428, "reauth_cancelled", "Action annulée : re-confirmation TOTP non faite.");
    }

    const b = (body ?? {}) as { error?: unknown; message?: unknown };
    const code = typeof b.error === "string" ? b.error : `http_${status}`;
    const message = typeof b.message === "string" && b.message ? b.message : defaultMessage(status);

    if (status === 401 && !opts.noAuthRedirect) redirectToLogin();
    throw new ApiError(status, code, message, body && typeof body === "object" ? (body as Record<string, unknown>) : null);
  }
}

export function put<T>(path: string, body: unknown, opts: Omit<ApiOptions, "method" | "body"> = {}): Promise<T> {
  return api<T>(path, { ...opts, method: "PUT", body });
}

export function patch<T>(path: string, body: unknown, opts: Omit<ApiOptions, "method" | "body"> = {}): Promise<T> {
  return api<T>(path, { ...opts, method: "PATCH", body });
}

export function isAbort(e: unknown): boolean {
  return (e as { name?: string } | null)?.name === "AbortError";
}

/** Chaîne de requête, valeurs vides ignorées. */
export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

export function post<T>(path: string, body?: unknown, opts: Omit<ApiOptions, "method" | "body"> = {}): Promise<T> {
  return api<T>(path, { ...opts, method: "POST", body: body ?? {} });
}

export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  if (e instanceof Error) return new ApiError(0, "client", e.message);
  return new ApiError(0, "client", "Erreur inattendue.");
}
