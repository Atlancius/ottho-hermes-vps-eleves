// Registre des cellules du cockpit (1 à 8), lu une fois après la connexion (GET /api/cells).
// Les fonctions instantanées (cellLabel, cellColor…) lisent le dernier état chargé ; la coque (Layout)
// attend ce chargement avant d'afficher les pages, et useCells() fait re-rendre en cas de changement.

import { useSyncExternalStore, type CSSProperties } from "react";
import { api } from "./api";

export type CellInfo = { id: string; label: string; color: string; container: string };

/** Palette par défaut (même ordre que le serveur) : utilisée si une couleur manque. */
export const CELL_PALETTE = ["#F2E5CF", "#E98569", "#80C9C5", "#7C8AA0", "#B8A1E3", "#9CCB86", "#E3C16F", "#E58FB5"] as const;
export const PAPERCLIP_COLOR = "#858D72";
const FALLBACK_COLOR = "#7C8F94";

let cells: CellInfo[] = [];
let loaded = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function setCells(list: CellInfo[]): void {
  cells = list.map((c, i) => ({ ...c, label: c.label || c.id.toUpperCase(), color: /^#[0-9A-Fa-f]{6}$/.test(c.color) ? c.color : CELL_PALETTE[i % CELL_PALETTE.length]!, container: c.container || `hermes-${c.id}` }));
  loaded = true;
  emit();
}

let pending: Promise<CellInfo[]> | null = null;
export function loadCells(force = false): Promise<CellInfo[]> {
  if (pending && !force) return pending;
  pending = api<CellInfo[]>("/api/cells").then(
    (l) => { setCells(Array.isArray(l) ? l : []); return cells; },
    (e) => { pending = null; throw e; },
  );
  return pending;
}

export const cellsLoaded = () => loaded;
export const getCells = (): CellInfo[] => cells;
export const cellIds = (): string[] => cells.map((c) => c.id);
export const cellInfo = (id: string | null | undefined): CellInfo | undefined => (id ? cells.find((c) => c.id === id) : undefined);
export const isKnownCell = (id: string | null | undefined): id is string => !!cellInfo(id);
export const cellLabel = (id: string | null | undefined): string => cellInfo(id)?.label ?? (id ? id.toUpperCase() : "");
export const cellColor = (id: string | null | undefined, fallback = FALLBACK_COLOR): string => cellInfo(id)?.color ?? fallback;
/** Rang d'une cellule dans cells.json (cellules inconnues en dernier). */
export const cellRank = (id: string | null | undefined): number => {
  const i = cells.findIndex((c) => c.id === id);
  return i < 0 ? cells.length : i;
};
/** Variable CSS --cell d'une cellule (puces, cartes, tuiles). */
export const cellStyle = (id: string | null | undefined, color?: string): CSSProperties => ({ "--cell": color ?? cellColor(id) }) as CSSProperties;

export function useCells(): CellInfo[] {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => listeners.delete(l); },
    () => cells,
  );
}
