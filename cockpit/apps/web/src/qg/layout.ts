// Disposition de l'agence (QG) : un open space par zone (une par cellule, 1 à 8), comme des départements,
// reliés par un hall ; plus l'annexe « atelier » Paperclip et, s'il le faut, la zone « hors cellule ».
// - zone du Maître : son bureau (plus grand, sur tapis) au centre, les autres postes en arc derrière lui ;
// - autre zone de bureaux : postes individuels en grille, et chaque équipe assise autour d'une table de réunion,
//   son chef en bout de table ;
// - coin salon (cellule d'agents personnels) : fauteuils, table basse, tapis ;
// - atelier Paperclip : établis avec tabourets, étagères en bois au fond.
// Placement des zones : grille presque carrée (colonnes = ⌈√n⌉) ; la zone du Maître (sinon la première cellule)
// occupe la case la plus centrale, les suivantes remplissent les cases voisines, de la plus proche à la plus
// éloignée (droite, dessous, gauche, dessus, puis diagonales). Largeur de colonne et profondeur de rangée =
// plus grande zone qu'elles contiennent, allée constante entre elles : aucun chevauchement possible.
// L'accueil (comptoir, logo au sol) prend une case libre voisine du centre, sinon une bande devant la grille.
// Coordonnées monde : x vers la droite, z vers la caméra par défaut, y vers le haut.
// Les robots regardent vers la caméra isométrique par défaut (ou vers la table de réunion).

import type { Team } from "../types";
import { OTHER_COLOR, OTHER_NAME, OTHER_ZONE } from "./constants";
import type { AgentView } from "./model";

export type ZoneStyle = "office" | "lounge" | "atelier";
/** Zone demandée (cellule, atelier, hors cellule), dans l'ordre d'affichage voulu. */
export type ZoneSpec = { id: string; label: string; color: string; style: ZoneStyle };

export type Seat = "office" | "master" | "meeting" | "lounge" | "stool";
export type Furniture = "desk" | "master-desk" | "bench" | "none";

export type Station = {
  agentId: string;
  x: number;
  z: number;
  /** Rotation autour de y : l'avant local (+z) du robot regarde vers (sin, cos). */
  rotY: number;
  seat: Seat;
  furniture: Furniture;
};

export type Prop =
  | { kind: "meeting-table"; x: number; z: number; r: number }
  | { kind: "rug"; x: number; z: number; w: number; d: number; round: boolean; color: string }
  | { kind: "coffee-table"; x: number; z: number }
  | { kind: "plant"; x: number; z: number; size: number }
  | { kind: "shelves"; x: number; z: number; w: number }
  | { kind: "reception"; x: number; z: number; w: number }
  | { kind: "logo"; x: number; z: number; r: number };

/** Rectangle au sol : centre (x, z), largeur w (axe x), profondeur d (axe z). */
export type Rect = { x: number; z: number; w: number; d: number };

export type Zone = Rect & {
  id: string;
  label: string;
  color: string;
  style: ZoneStyle;
};

export type QgLayout = {
  /** Zones dans l'ordre de placement : la zone centrale d'abord. */
  zones: Zone[];
  stations: Station[];
  props: Prop[];
  /** Accueil du hall (comptoir et logo). */
  lobby: Rect;
  /** Zones du cadrage rapproché (page QG) : la zone centrale et sa plus proche voisine. */
  focus: string[];
  /** Emprise du hall (toutes les zones et l'accueil, plus une marge). */
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
};

/** Orientation commune : face à la caméra isométrique par défaut (azimut 45°). */
export const FACING = Math.PI / 4;
const SPACING = 2.15;
const MARGIN = 1.4;
const GAP = 1.9;
const HALL_MARGIN = 1.3;
/** Accueil : place minimale pour le comptoir et le logo au sol. */
const LOBBY_W = 4.6;
const LOBBY_D = 4.8;
/** Table de réunion : distance minimale entre deux robots voisins, rayon minimal des places. */
const MEETING_GAP = 1.8;
const MEETING_MIN_R = 1.6;
/** Direction « derrière » vue de la caméra par défaut. */
const BACK_ANGLE = FACING + Math.PI;

type LStation = Omit<Station, "x" | "z"> & { lx: number; lz: number };
type LProp = Prop;
type LocalZone = { stations: LStation[]; props: LProp[]; w: number; d: number };

const at = (agentId: string, lx: number, lz: number, seat: Seat, furniture: Furniture, rotY = FACING): LStation => ({ agentId, lx, lz, rotY, seat, furniture });
const dirX = (a: number) => Math.sin(a);
const dirZ = (a: number) => Math.cos(a);

function arc(ids: string[], r: number, span: number): Array<{ id: string; x: number; z: number; a: number }> {
  const n = ids.length;
  return ids.map((id, i) => {
    const a = BACK_ANGLE + (n === 1 ? 0 : -span / 2 + (span * i) / (n - 1));
    return { id, x: r * dirX(a), z: r * dirZ(a), a };
  });
}

function grid(ids: string[], seat: Seat, furniture: Furniture, spacing: number): { stations: LStation[]; w: number; d: number } {
  const n = ids.length;
  if (n === 0) return { stations: [], w: 0, d: 0 };
  const cols = Math.min(n, Math.max(2, Math.ceil(Math.sqrt(n * 1.5))));
  const rows = Math.ceil(n / cols);
  const stations = ids.map((id, i) => at(id, (i % cols) * spacing, Math.floor(i / cols) * spacing, seat, furniture));
  return { stations, w: (cols - 1) * spacing, d: (rows - 1) * spacing };
}

function shift<T extends { x: number; z: number }>(p: T, dx: number, dz: number): T {
  return { ...p, x: p.x + dx, z: p.z + dz };
}

/** Recentre postes et mobilier sur (0,0) et calcule la taille de l'open space. */
function finalize(stations: LStation[], props: LProp[], minW = 5, minD = 5, center?: { x: number; z: number }): LocalZone {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const grow = (x: number, z: number, r: number) => {
    minX = Math.min(minX, x - r);
    maxX = Math.max(maxX, x + r);
    minZ = Math.min(minZ, z - r);
    maxZ = Math.max(maxZ, z + r);
  };
  for (const s of stations) {
    // Chaise derrière, bureau devant (le long de l'orientation du poste).
    grow(s.lx, s.lz, 0.45);
    grow(s.lx + 0.6 * dirX(s.rotY), s.lz + 0.6 * dirZ(s.rotY), 0.55);
  }
  for (const p of props) {
    if (p.kind === "meeting-table") grow(p.x, p.z, p.r);
    else if (p.kind === "rug") grow(p.x, p.z, Math.max(p.w, p.d) / 2);
  }
  if (!Number.isFinite(minX)) return { stations, props, w: minW, d: minD };
  const cx = center ? center.x : (minX + maxX) / 2;
  const cz = center ? center.z : (minZ + maxZ) / 2;
  const halfW = Math.max(cx - minX, maxX - cx);
  const halfD = Math.max(cz - minZ, maxZ - cz);
  return {
    stations: stations.map((s) => ({ ...s, lx: s.lx - cx, lz: s.lz - cz })),
    props: props.map((p) => shift(p, -cx, -cz)),
    w: Math.max(minW, 2 * halfW + 2 * MARGIN),
    d: Math.max(minD, 2 * halfD + 2 * MARGIN),
  };
}

/** Plantes aux deux coins latéraux (le coin du fond porte la plaque du département). */
function cornerPlants(z: LocalZone): LocalZone {
  return {
    ...z,
    props: [
      ...z.props,
      { kind: "plant", x: z.w / 2 - 0.6, z: -z.d / 2 + 0.6, size: 1 },
      { kind: "plant", x: -z.w / 2 + 0.6, z: z.d / 2 - 0.6, size: 0.85 },
    ],
  };
}

function layoutOffice(views: AgentView[], teams: Team[]): LocalZone {
  const master = views.find((v) => v.role === "maitre");
  if (master) {
    // Bureau du maître au centre exact, tapis rond, plantes de part et d'autre ; postes en arc derrière.
    const others = views.filter((v) => v !== master).map((v) => v.id);
    const n = others.length;
    const span = n <= 1 ? 0 : n > 5 ? Math.PI * 1.6 : Math.min(Math.PI * 0.9, (n - 1) * 0.62);
    const r = n <= 1 ? 3.1 : Math.max(3.1, ((n - 1) * SPACING * 0.9) / Math.max(span, 0.01));
    const stations = [at(master.id, 0, 0, "master", "master-desk"), ...arc(others, r, span).map((p) => at(p.id, p.x, p.z, "office", "desk"))];
    const side = FACING + Math.PI / 2;
    const props: LProp[] = [
      { kind: "rug", x: 0.35 * dirX(FACING), z: 0.35 * dirZ(FACING), w: 3.4, d: 3.4, round: true, color: "#D8C29A" },
      { kind: "plant", x: 1.35 * dirX(side) + 0.2 * dirX(FACING), z: 1.35 * dirZ(side) + 0.2 * dirZ(FACING), size: 1.25 },
      { kind: "plant", x: -1.35 * dirX(side) + 0.2 * dirX(FACING), z: -1.35 * dirZ(side) + 0.2 * dirZ(FACING), size: 1.1 },
    ];
    return cornerPlants(finalize(stations, props, 5, 5, { x: 0, z: 0 }));
  }

  const ids = new Set(views.map((v) => v.id));
  const placed = new Set<string>();
  const pods: Array<{ stations: LStation[]; table: LProp }> = [];
  for (const t of teams) {
    if (!ids.has(t.lead) || placed.has(t.lead)) continue;
    const members = t.members.filter((m) => ids.has(m) && !placed.has(m) && m !== t.lead);
    placed.add(t.lead);
    members.forEach((m) => placed.add(m));
    // Places régulières sur tout le cercle : le chef en bout de table (au fond, face à la caméra),
    // les membres ensuite, chacun tourné vers le centre. Rayon fixé par l'espacement minimal entre robots.
    const order = [t.lead, ...members];
    const n = order.length;
    const r = n <= 1 ? MEETING_MIN_R : Math.max(MEETING_MIN_R, MEETING_GAP / (2 * Math.sin(Math.PI / n)));
    const seats = order.map((id, i) => {
      const a = BACK_ANGLE + (2 * Math.PI * i) / n;
      return at(id, r * dirX(a), r * dirZ(a), "meeting", "none", a + Math.PI);
    });
    pods.push({ stations: seats, table: { kind: "meeting-table", x: 0, z: 0, r: r - 0.62 } });
  }
  const solos = views.filter((v) => !placed.has(v.id)).map((v) => v.id);
  const g = grid(solos, "office", "desk", SPACING);
  const stations: LStation[] = [...g.stations];
  const props: LProp[] = [];
  let cursorX = solos.length ? g.w + 1.6 : 0;
  for (const pod of pods) {
    const r = pod.table.kind === "meeting-table" ? pod.table.r + 1.15 : 1.5;
    const ox = cursorX + r;
    const oz = g.d / 2;
    stations.push(...pod.stations.map((s) => ({ ...s, lx: s.lx + ox, lz: s.lz + oz })));
    props.push(shift(pod.table, ox, oz));
    cursorX += 2 * r + 1.4;
  }
  return cornerPlants(finalize(stations, props));
}

function layoutLounge(views: AgentView[], color: string): LocalZone {
  // Coin salon : fauteuils côte à côte, table basse devant, grand tapis.
  const ids = views.map((v) => v.id);
  const step = 1.45;
  const stations = ids.map((id, i) => at(id, i * step, 0, "lounge", "none"));
  const cx = ((ids.length - 1) * step) / 2;
  const props: LProp[] = [];
  if (ids.length) {
    props.push({ kind: "rug", x: cx + 0.6 * dirX(FACING), z: 0.6 * dirZ(FACING), w: Math.max(2.8, ids.length * step + 1), d: 3, round: false, color });
    props.push({ kind: "coffee-table", x: cx + 1.4 * dirX(FACING), z: 1.4 * dirZ(FACING) });
  }
  return cornerPlants(finalize(stations, props));
}

function layoutAtelier(views: AgentView[]): LocalZone {
  const g = grid(
    views.map((v) => v.id),
    "stool",
    "bench",
    SPACING,
  );
  const z = finalize(g.stations, [], 5, 5.2);
  // Étagères en bois contre le mur du fond.
  const w = Math.min(2.6, z.w * 0.4);
  return { ...z, props: [...z.props, { kind: "shelves", x: z.w / 2 - w / 2 - 0.45, z: -z.d / 2 + 0.32, w }] };
}

type Slot = { c: number; r: number };

/**
 * Cases de la grille dans l'ordre de remplissage : la plus centrale (en haut à gauche à égalité),
 * puis les autres par distance croissante et, à distance égale, dans le sens droite, dessous, gauche, dessus.
 */
function gridSlots(n: number): { cols: number; rows: number; slots: Slot[] } {
  const cols = Math.max(1, Math.ceil(Math.sqrt(n)));
  const rows = Math.max(1, Math.ceil(n / cols));
  const all: Slot[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) all.push({ c, r });
  const gc = (cols - 1) / 2;
  const gr = (rows - 1) / 2;
  let centre = all[0];
  for (const s of all) if ((s.c - gc) ** 2 + (s.r - gr) ** 2 < (centre.c - gc) ** 2 + (centre.r - gr) ** 2) centre = s;
  const dist = (s: Slot) => (s.c - centre.c) ** 2 + (s.r - centre.r) ** 2;
  const angle = (s: Slot) => {
    const a = Math.atan2(s.r - centre.r, s.c - centre.c);
    return a < -1e-9 ? a + 2 * Math.PI : a;
  };
  const rest = all.filter((s) => s !== centre).sort((a, b) => dist(a) - dist(b) || angle(a) - angle(b));
  return { cols, rows, slots: [centre, ...rest] };
}

/** Début de chaque colonne (ou rangée) : tailles cumulées, une allée entre deux colonnes non vides. */
function starts(sizes: number[]): number[] {
  const out: number[] = [];
  let at = 0;
  for (const size of sizes) {
    out.push(at);
    if (size > 0) at += size + GAP;
  }
  return out;
}

export function computeLayout(views: AgentView[], teams: Team[], specs: ZoneSpec[]): QgLayout {
  // Agent dont la zone n'est pas demandée : rangé « hors cellule » (zone ajoutée au besoin).
  const ids = new Set(specs.map((z) => z.id));
  const zoneOf = (v: AgentView) => (ids.has(v.zone) ? v.zone : OTHER_ZONE);
  const list = [...specs];
  if (!ids.has(OTHER_ZONE) && views.some((v) => !ids.has(v.zone))) list.push({ id: OTHER_ZONE, label: OTHER_NAME, color: OTHER_COLOR, style: "office" });

  // Zone centrale : celle du Maître, sinon la première demandée.
  const master = views.find((v) => v.role === "maitre");
  const ci = Math.max(0, master ? list.findIndex((z) => z.id === zoneOf(master)) : 0);
  const ordered = list.length ? [list[ci], ...list.filter((_, i) => i !== ci)] : [];
  const local = ordered.map((spec) => {
    const members = views.filter((v) => zoneOf(v) === spec.id);
    const lz = spec.style === "atelier" ? layoutAtelier(members) : spec.style === "lounge" ? layoutLounge(members, spec.color) : layoutOffice(members, teams);
    return { spec, lz };
  });

  // Grille : largeur de colonne et profondeur de rangée = plus grande zone qu'elles contiennent ;
  // zones centrées dans leur colonne, alignées sur le fond de leur rangée (murets du fond alignés).
  const { cols, rows, slots } = gridSlots(local.length);
  const colW = new Array<number>(cols).fill(0);
  const rowD = new Array<number>(rows).fill(0);
  local.forEach(({ lz }, i) => {
    colW[slots[i].c] = Math.max(colW[slots[i].c], lz.w);
    rowD[slots[i].r] = Math.max(rowD[slots[i].r], lz.d);
  });
  const colX = starts(colW);
  const rowZ = starts(rowD);
  const zones: Zone[] = local.map(({ spec, lz }, i) => {
    const { c, r } = slots[i];
    return { ...spec, x: colX[c] + colW[c] / 2, z: rowZ[r] + lz.d / 2, w: lz.w, d: lz.d };
  });

  // Accueil : case libre voisine du centre (diagonales comprises) assez grande, sinon bande devant la grille,
  // sous la zone centrale.
  const free = slots.slice(local.length).find((s) => (s.c - slots[0].c) ** 2 + (s.r - slots[0].r) ** 2 <= 2 && colW[s.c] >= LOBBY_W && rowD[s.r] >= LOBBY_D);
  const front = zones.length ? Math.max(...zones.map((z) => z.z + z.d / 2)) + 0.3 : 0;
  const lobby: Rect = free
    ? { x: colX[free.c] + colW[free.c] / 2, z: rowZ[free.r] + LOBBY_D / 2, w: colW[free.c], d: LOBBY_D }
    : { x: zones.length ? zones[0].x : 0, z: front + LOBBY_D / 2, w: LOBBY_W, d: LOBBY_D };
  const lobbyTop = lobby.z - lobby.d / 2;
  const props: Prop[] = [
    { kind: "reception", x: lobby.x, z: lobbyTop + 1.0, w: Math.min(2.6, lobby.w - 1.2) },
    { kind: "logo", x: lobby.x, z: lobbyTop + 3.1, r: Math.min(1.35, lobby.w / 2 - 0.4) },
  ];

  const stations: Station[] = [];
  zones.forEach((zone, i) => {
    const { lz } = local[i];
    for (const s of lz.stations) stations.push({ agentId: s.agentId, rotY: s.rotY, seat: s.seat, furniture: s.furniture, x: zone.x + s.lx, z: zone.z + s.lz });
    for (const p of lz.props) props.push(shift(p, zone.x, zone.z));
  });

  // Cadrage rapproché : zone centrale et sa voisine la plus proche (de centre à centre).
  const focus = zones.slice(0, 1).map((z) => z.id);
  if (zones.length > 1) {
    const c = zones[0];
    const gap = (z: Zone) => Math.hypot(z.x - c.x, z.z - c.z);
    focus.push(zones.slice(1).reduce((best, z) => (gap(z) < gap(best) ? z : best)).id);
  }

  const rects: Rect[] = [...zones, lobby];
  const bounds = {
    minX: Math.min(...rects.map((z) => z.x - z.w / 2)) - HALL_MARGIN,
    maxX: Math.max(...rects.map((z) => z.x + z.w / 2)) + HALL_MARGIN,
    minZ: Math.min(...rects.map((z) => z.z - z.d / 2)) - HALL_MARGIN,
    maxZ: Math.max(...rects.map((z) => z.z + z.d / 2)) + HALL_MARGIN,
  };
  return { zones, stations, props, lobby, focus, bounds };
}
