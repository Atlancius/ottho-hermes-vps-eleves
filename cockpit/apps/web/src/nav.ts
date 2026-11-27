import type { Feature } from "./capabilities";

export type NavIcon = "home" | "wing" | "users" | "chat" | "building" | "clip" | "memory" | "server" | "folder" | "list";
/** Compteur affiché à droite de l'entrée (calculé depuis /api/overview). */
export type NavBadge = "anomalies" | "agentsError";
/** `feature` : entrée visible seulement si l'une de ces fonctions est activée (GET /api/capabilities). */
export type NavItem = { to: string; label: string; hint: string; icon: NavIcon; badge?: NavBadge; key: string; feature?: Feature[] };
export type NavGroup = { label: string; items: NavItem[] };

export const NAV: NavGroup[] = [
  {
    label: "Pilotage",
    items: [
      { to: "/", key: "h", label: "Accueil", hint: "Prochaine étape, anomalies, état général", icon: "home", badge: "anomalies" },
      { to: "/demander", key: "d", label: "Demander", hint: "Écrire au Maître", icon: "wing" },
    ],
  },
  {
    label: "Organisation",
    items: [
      { to: "/agents", key: "a", label: "Agents", hint: "Organigramme et fiches", icon: "users", badge: "agentsError" },
      { to: "/salons", key: "s", label: "Salons", hint: "Conversations avec les agents", icon: "chat" },
      { to: "/qg", key: "q", label: "QG", hint: "Quartier général", icon: "building" },
      { to: "/paperclip", key: "c", label: "Paperclip", hint: "Agents, tickets, coûts", icon: "clip", feature: ["paperclip"] },
    ],
  },
  {
    label: "Connaissance",
    items: [{ to: "/memoire", key: "m", label: "Mémoire", hint: "Mémoire des agents", icon: "memory", feature: ["files"] }],
  },
  {
    label: "Système",
    items: [
      { to: "/serveur", key: "v", label: "Serveur", hint: "Hôte, conteneurs, services", icon: "server" },
      { to: "/fichiers", key: "f", label: "Fichiers", hint: "Fichiers des cellules, corbeille, stockage", icon: "folder", feature: ["files", "storage"] },
      { to: "/journal", key: "j", label: "Journal", hint: "Actions tracées", icon: "list" },
    ],
  },
];

export const NAV_ITEMS: NavItem[] = NAV.flatMap((g) => g.items);

/** Menu filtré selon les fonctions activées. */
export function navFor(has: (f: Feature) => boolean): NavGroup[] {
  return NAV.map((g) => ({ ...g, items: g.items.filter((it) => !it.feature || it.feature.some(has)) })).filter((g) => g.items.length > 0);
}
