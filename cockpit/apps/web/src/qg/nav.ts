// Navigation des robots dans l'agence : grille d'occupation (20 cm) tirée de la disposition
// (murets du fond, cloisons vitrées avec leur porte, bureaux, chaises, tables, plantes, comptoir),
// recherche A* à 8 voisins, puis lissage par visibilité directe. Chemin simple, sans évitement entre robots.

import { FACING, type QgLayout, type Station } from "./layout";

export type P2 = { x: number; z: number };

/** Mêmes valeurs que decor.ts (murets, cloisons, ouverture sur le hall). */
const WALL_T = 0.12;
const DOOR = 1.7;
const CELL = 0.2;
const RADIUS = 0.24;

/** Emprise du mobilier d'un poste, dans le repère du poste (avant = +z), chaise reculée comprise. */
function stationRects(s: Station): Array<[number, number, number, number]> {
  const out: Array<[number, number, number, number]> = [];
  switch (s.furniture) {
    case "desk":
      out.push([-0.53, 0.25, 0.53, 0.75]);
      break;
    case "master-desk":
      out.push([-0.9, 0.2, 0.9, 1.05]);
      break;
    case "bench":
      out.push([-0.55, 0.26, 0.55, 0.78]);
      break;
    default:
      break;
  }
  switch (s.seat) {
    case "lounge":
      out.push([-0.48, -0.42, 0.48, 0.28]);
      break;
    case "meeting":
      out.push([-0.28, -0.6, 0.28, 0.42]);
      break;
    default:
      // Robot debout à son poste et chaise reculée derrière lui.
      out.push([-0.3, -0.7, 0.3, 0.3]);
  }
  return out;
}

type Heap = { f: number; i: number }[];
function push(h: Heap, n: { f: number; i: number }): void {
  h.push(n);
  let k = h.length - 1;
  while (k > 0) {
    const p = (k - 1) >> 1;
    if (h[p].f <= h[k].f) break;
    [h[p], h[k]] = [h[k], h[p]];
    k = p;
  }
}
function pop(h: Heap): { f: number; i: number } | undefined {
  const top = h[0];
  const last = h.pop();
  if (!h.length || !last) return top;
  h[0] = last;
  let k = 0;
  for (;;) {
    const l = 2 * k + 1;
    const r = l + 1;
    let m = k;
    if (l < h.length && h[l].f < h[m].f) m = l;
    if (r < h.length && h[r].f < h[m].f) m = r;
    if (m === k) break;
    [h[m], h[k]] = [h[k], h[m]];
    k = m;
  }
  return top;
}

export class NavGrid {
  private x0: number;
  private z0: number;
  private nx: number;
  private nz: number;
  private blocked: Uint8Array;
  /** Rectangle de chaque zone, pour les promenades (rester dans son département). */
  readonly zones = new Map<string, { minX: number; maxX: number; minZ: number; maxZ: number }>();

  constructor(layout: QgLayout) {
    const b = layout.bounds;
    this.x0 = b.minX;
    this.z0 = b.minZ;
    this.nx = Math.ceil((b.maxX - b.minX) / CELL) + 1;
    this.nz = Math.ceil((b.maxZ - b.minZ) / CELL) + 1;
    this.blocked = new Uint8Array(this.nx * this.nz);
    // Bord de la dalle : infranchissable.
    for (let i = 0; i < this.nx; i++) {
      this.blocked[i] = 1;
      this.blocked[(this.nz - 1) * this.nx + i] = 1;
    }
    for (let k = 0; k < this.nz; k++) {
      this.blocked[k * this.nx] = 1;
      this.blocked[k * this.nx + this.nx - 1] = 1;
    }

    for (const z of layout.zones) {
      const hw = z.w / 2;
      const hd = z.d / 2;
      this.zones.set(z.id, { minX: z.x - hw + 0.45, maxX: z.x + hw - 0.45, minZ: z.z - hd + 0.45, maxZ: z.z + hd - 0.45 });
      // Murets du fond (-z) et du côté gauche (-x).
      this.rect(z.x - hw, z.z - hd, z.x + hw, z.z - hd + WALL_T, 0, 0, 0);
      this.rect(z.x - hw, z.z - hd, z.x - hw + WALL_T, z.z + hd, 0, 0, 0);
      // Cloisons vitrées avant (+z, +x), ouverture centrée.
      const seg = (len: number) => Math.max(0, (len - DOOR) / 2);
      const sx = seg(z.w);
      if (sx >= 0.2) {
        this.rect(z.x - hw, z.z + hd - 0.1, z.x - DOOR / 2, z.z + hd, 0, 0, 0);
        this.rect(z.x + DOOR / 2, z.z + hd - 0.1, z.x + hw, z.z + hd, 0, 0, 0);
      }
      const sz = seg(z.d);
      if (sz >= 0.2) {
        this.rect(z.x + hw - 0.1, z.z - hd, z.x + hw, z.z - DOOR / 2, 0, 0, 0);
        this.rect(z.x + hw - 0.1, z.z + DOOR / 2, z.x + hw, z.z + hd, 0, 0, 0);
      }
      // Enseigne sur deux montants, dans le coin du fond.
      this.circle(z.x - hw + 0.75, z.z - hd + 0.75, 0.3);
    }
    for (const s of layout.stations) for (const r of stationRects(s)) this.rect(r[0], r[1], r[2], r[3], s.x, s.z, s.rotY);
    for (const p of layout.props) {
      switch (p.kind) {
        case "meeting-table":
          this.circle(p.x, p.z, p.r + 0.05);
          break;
        case "coffee-table":
          this.circle(p.x, p.z, 0.48);
          break;
        case "plant":
          this.circle(p.x, p.z, 0.22 * p.size);
          break;
        case "shelves":
          this.rect(p.x - p.w / 2, p.z - 0.18, p.x + p.w / 2, p.z + 0.18, 0, 0, 0);
          break;
        case "reception":
          this.rect(-p.w / 2 - 0.55, -0.4, p.w / 2 + 0.1, 0.4, p.x, p.z, FACING);
          break;
        default:
          break;
      }
    }
  }

  private idx(x: number, z: number): number {
    const i = Math.round((x - this.x0) / CELL);
    const k = Math.round((z - this.z0) / CELL);
    if (i < 0 || k < 0 || i >= this.nx || k >= this.nz) return -1;
    return k * this.nx + i;
  }

  private center(i: number): P2 {
    return { x: this.x0 + (i % this.nx) * CELL, z: this.z0 + Math.floor(i / this.nx) * CELL };
  }

  /** Rectangle local [x0,z0,x1,z1] posé en (ox,oz) et tourné de rot (même convention que les postes), gonflé du rayon du robot. */
  private rect(ax: number, az: number, bx: number, bz: number, ox: number, oz: number, rot: number): void {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const corners = [
      [ax, az],
      [bx, az],
      [ax, bz],
      [bx, bz],
    ].map(([lx, lz]) => ({ x: ox + lx * c + lz * s, z: oz - lx * s + lz * c }));
    const minX = Math.min(...corners.map((p) => p.x)) - RADIUS;
    const maxX = Math.max(...corners.map((p) => p.x)) + RADIUS;
    const minZ = Math.min(...corners.map((p) => p.z)) - RADIUS;
    const maxZ = Math.max(...corners.map((p) => p.z)) + RADIUS;
    for (let z = minZ; z <= maxZ + 1e-6; z += CELL / 2) {
      for (let x = minX; x <= maxX + 1e-6; x += CELL / 2) {
        // Retour dans le repère local : test du rectangle gonflé.
        const dx = x - ox;
        const dz = z - oz;
        const lx = dx * c - dz * s;
        const lz = dx * s + dz * c;
        if (lx < ax - RADIUS || lx > bx + RADIUS || lz < az - RADIUS || lz > bz + RADIUS) continue;
        const i = this.idx(x, z);
        if (i >= 0) this.blocked[i] = 1;
      }
    }
  }

  private circle(cx: number, cz: number, r: number): void {
    const R = r + RADIUS;
    for (let z = cz - R; z <= cz + R; z += CELL / 2) {
      for (let x = cx - R; x <= cx + R; x += CELL / 2) {
        if ((x - cx) ** 2 + (z - cz) ** 2 > R * R) continue;
        const i = this.idx(x, z);
        if (i >= 0) this.blocked[i] = 1;
      }
    }
  }

  isFree(x: number, z: number): boolean {
    const i = this.idx(x, z);
    return i >= 0 && !this.blocked[i];
  }

  /** Case libre la plus proche (recherche en anneaux). */
  nearestFree(p: P2, maxR = 2.4): P2 | null {
    if (this.isFree(p.x, p.z)) return { x: p.x, z: p.z };
    for (let r = CELL; r <= maxR; r += CELL) {
      let best: P2 | null = null;
      let bd = Infinity;
      const n = Math.max(8, Math.round((2 * Math.PI * r) / (CELL * 0.7)));
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2;
        const x = p.x + r * Math.cos(a);
        const z = p.z + r * Math.sin(a);
        if (this.isFree(x, z)) {
          const d = (x - p.x) ** 2 + (z - p.z) ** 2;
          if (d < bd) {
            bd = d;
            best = { x, z };
          }
        }
      }
      if (best) return best;
    }
    return null;
  }

  /** Ligne droite libre (échantillonnée tous les 8 cm). */
  private clear(a: P2, b: P2): boolean {
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.ceil(d / 0.08));
    for (let k = 0; k <= n; k++) {
      const u = k / n;
      if (!this.isFree(a.x + (b.x - a.x) * u, a.z + (b.z - a.z) * u)) return false;
    }
    return true;
  }

  /**
   * Chemin de `from` à `to` (positions réelles, éventuellement dans une case occupée : le poste du robot).
   * Renvoie la liste des points à suivre (sans le point de départ), ou null si aucun passage.
   */
  findPath(from: P2, to: P2): P2[] | null {
    const s = this.nearestFree(from);
    const g = this.nearestFree(to);
    if (!s || !g) return null;
    const si = this.idx(s.x, s.z);
    const gi = this.idx(g.x, g.z);
    if (si < 0 || gi < 0) return null;
    const n = this.nx * this.nz;
    const cost = new Float32Array(n).fill(Infinity);
    const came = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);
    const gx = gi % this.nx;
    const gz = Math.floor(gi / this.nx);
    const h = (i: number) => {
      const dx = Math.abs((i % this.nx) - gx);
      const dz = Math.abs(Math.floor(i / this.nx) - gz);
      return Math.max(dx, dz) + 0.414 * Math.min(dx, dz);
    };
    const heap: Heap = [];
    cost[si] = 0;
    push(heap, { f: h(si), i: si });
    const nb = [
      [1, 0, 1],
      [-1, 0, 1],
      [0, 1, 1],
      [0, -1, 1],
      [1, 1, 1.414],
      [1, -1, 1.414],
      [-1, 1, 1.414],
      [-1, -1, 1.414],
    ];
    let found = false;
    let guard = 0;
    while (heap.length && guard++ < 60000) {
      const cur = pop(heap);
      if (!cur) break;
      const i = cur.i;
      if (closed[i]) continue;
      closed[i] = 1;
      if (i === gi) {
        found = true;
        break;
      }
      const ix = i % this.nx;
      const iz = Math.floor(i / this.nx);
      for (const [dx, dz, w] of nb) {
        const jx = ix + dx;
        const jz = iz + dz;
        if (jx < 0 || jz < 0 || jx >= this.nx || jz >= this.nz) continue;
        const j = jz * this.nx + jx;
        if (this.blocked[j] || closed[j]) continue;
        // Pas de coupe en diagonale à travers un coin.
        if (dx && dz && (this.blocked[iz * this.nx + jx] || this.blocked[jz * this.nx + ix])) continue;
        const c = cost[i] + w;
        if (c < cost[j]) {
          cost[j] = c;
          came[j] = i;
          push(heap, { f: c + h(j), i: j });
        }
      }
    }
    if (!found) return null;
    const cells: P2[] = [];
    for (let i = gi; i !== -1; i = came[i]) cells.push(this.center(i));
    cells.reverse();
    // Lissage : du point courant, on saute au point visible le plus lointain.
    const pts: P2[] = [];
    let a = cells[0];
    let k = 0;
    while (k < cells.length - 1) {
      let j = cells.length - 1;
      while (j > k + 1 && !this.clear(a, cells[j])) j--;
      pts.push(cells[j]);
      a = cells[j];
      k = j;
    }
    pts.unshift(s);
    if (Math.hypot(to.x - g.x, to.z - g.z) > 0.02) pts.push({ x: to.x, z: to.z });
    return pts;
  }
}
