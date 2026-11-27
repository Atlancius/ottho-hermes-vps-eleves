// Constantes du QG 3D (F09). Couleurs reprises du kit « Hermes Soft 3D / Feutrine » (apps/web/public/kit).
// Les cellules (libellé, couleur) viennent du registre (cells.ts), jamais d'ici.

import type { AgentState } from "../types";

/** Au-delà de cet âge, un état d'agent n'est plus cru : il devient « inconnu ». */
export const STALE_AFTER_MS = 5 * 60_000;
/** Fenêtre du petit salut « tâche réussie » après un changement de lastActivityAt. */
export const WAVE_WINDOW_MS = 10_000;
/** Rafraîchissement de GET /api/org. */
export const ORG_REFRESH_MS = 15_000;

/** Kit Soft 3D. */
export const SOFT = {
  screen: "#1E2126",
  screenOff: "#14161A",
  eye: "#7FE3E0",
  eyeError: "#E07A6E",
  screenError: "#2A2023",
  eyeUnknown: "#A9BEC1",
  gold: "#D8C29A",
  joint: "#2B2E34",
  ivory: "#EFE6D6",
} as const;

/** Kit Feutrine : F01 sauge, F02 terre cuite, F03 lavande, dans l'ordre des agents Paperclip. */
export const FELT_VARIANTS = [
  { id: "f01", body: "#858D72", face: "#2C3550", patch: "#E0895A", wing: "#D9A94A", boot: "#E9DCC3" },
  { id: "f02", body: "#BC784F", face: "#EBDCC0", patch: "#E7D2AC", wing: "#8C977A", boot: "#C77A4E" },
  { id: "f03", body: "#A295B1", face: "#EBDCC0", patch: "#EBDCC0", wing: "#D9A94A", boot: "#A295B1" },
] as const;
export type FeltVariant = (typeof FELT_VARIANTS)[number];

export const FELT = {
  button: "#A57E45",
  thread: "#F3EAD7",
  pupil: "#1F2742",
  eyeWhite: "#F4EEDF",
  closed: "#8E8E92",
} as const;

export const STATE_TONE: Record<AgentState, string> = {
  working: "#7FE3E0",
  idle: "#9AD3A0",
  sleeping: "#8B8B94",
  error: "#D9574B",
  unknown: "#8B8B94",
};

/** Zones spéciales du QG. Le « ~ » est interdit dans un identifiant de cellule : aucune collision possible. */
export const ATELIER_ZONE = "~atelier";
export const OTHER_ZONE = "~autres";
/** Atelier Paperclip (annexe) : plateau kraft. */
export const ATELIER_COLOR = "#C9B79A";
export const ATELIER_NAME = "ATELIER · Paperclip";
/** Agents Hermes dont la cellule n'est pas déclarée : zone « hors cellule », coque grise. */
export const OTHER_COLOR = "#9A9AA3";
export const OTHER_NAME = "HORS CELLULE";
export const OTHER_SHELL = "#B9B9C0";

/** Décor de l'agence : sol extérieur, hall, murets, mobilier. Tons chauds, mats, sans chrome ni néon. */
export const THEME = {
  dark: {
    ground: "#1C1E22",
    hall: "#393B41",
    wall: "#5A5D64",
    glass: "#BFD6DC",
    desk: "#D9D2C4",
    deskLeg: "#3E424A",
    wood: "#B48A5A",
    woodDark: "#6B5440",
    chair: "#505665",
    leather: "#7A5A44",
    sofa: "#5F8E8B",
    screen: "#2B2E34",
    carpetMix: 0.3,
    floorWood: "#6A5240",
    skirting: "#3A3D44",
  },
  light: {
    // Clair chaud et contrasté : parquet miel, murets crème, piètements et chaises plus sombres.
    ground: "#CDBB9E",
    hall: "#EADCC6",
    wall: "#F7EFE2",
    glass: "#9CC0C9",
    desk: "#EBDDC6",
    deskLeg: "#4A4E57",
    wood: "#B98A57",
    woodDark: "#6E5038",
    chair: "#565C6B",
    leather: "#7E5A42",
    sofa: "#5E9894",
    screen: "#2B2E34",
    carpetMix: 0.55,
    floorWood: "#C69B66",
    skirting: "#8C6F52",
  },
} as const;
export const PLANT = { pot: "#B86B4B", leaf: "#6E9A5E", leafDark: "#567F4A" } as const;
export type ThemeMode = keyof typeof THEME;
