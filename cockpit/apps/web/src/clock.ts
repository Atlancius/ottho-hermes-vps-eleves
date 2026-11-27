// Heure du serveur.
// L'horloge du poste peut dériver de plusieurs minutes : tous les « il y a … » se calculent sur l'heure du serveur,
// estimée à partir de l'en-tête Date des réponses de l'API (résolution 1 s) et de Overview.generatedAt (ms).

let offsetMs = 0;
let seenHeader = false;
const listeners = new Set<() => void>();

/** Seuil sous lequel on ignore l'écart (latence réseau, arrondi de l'en-tête Date). */
const NOISE_MS = 1_500;

function setOffset(next: number): void {
  if (Math.abs(next - offsetMs) < NOISE_MS && offsetMs !== 0) return;
  offsetMs = Math.abs(next) < NOISE_MS ? 0 : next;
  listeners.forEach((l) => l());
}

/** En-tête Date d'une réponse HTTP (heure à la seconde, tronquée). */
export function noteServerDateHeader(header: string | null): void {
  if (!header) return;
  const ms = Date.parse(header);
  if (!Number.isFinite(ms)) return;
  seenHeader = true;
  // L'en-tête est tronqué à la seconde : +500 ms en moyenne.
  setOffset(ms + 500 - Date.now());
}

/**
 * Horodatage émis par le serveur (ex. Overview.generatedAt), utilisé seulement si aucun en-tête Date
 * n'a été lu (proxy qui le retire) : il peut dater d'un cache de quelques secondes.
 */
export function noteServerTime(ms: number | null | undefined): void {
  if (seenHeader || typeof ms !== "number" || !Number.isFinite(ms)) return;
  setOffset(ms - Date.now());
}

/** Heure actuelle du serveur en millisecondes epoch. */
export function serverNow(): number {
  return Date.now() + offsetMs;
}

/** Écart serveur − navigateur en millisecondes (positif : le PC retarde). */
export function clockOffset(): number {
  return offsetMs;
}

export function onClockChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
