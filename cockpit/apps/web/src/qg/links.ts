// Interactions en temps réel : faisceaux animés entre robots (liens « live » du flux d'activité),
// particules de l'émetteur vers le récepteur, bulles HTML (titre de la tâche, « … » de dialogue),
// sous-agents temporaires translucides (délégations), lueur au sol des robots au travail sans lien.
// Apparitions et disparitions en fondu ; mouvement réduit : rendu statique, sans fondu.

import {
  AdditiveBlending,
  NormalBlending,
  Color,
  Group,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  QuadraticBezierCurve3,
  Sprite,
  SpriteMaterial,
  TubeGeometry,
  Vector3,
  type Camera,
  type Material,
} from "three";
import type { LiveLink } from "./activity";
import type { ResourceCache } from "./resources";
import { radialTexture, ringTexture } from "./textures";

export type Anchor = {
  /** Position monde des pieds du robot et son orientation. */
  x: number;
  y: number;
  z: number;
  rotY: number;
  /** Hauteur de la tête au-dessus des pieds. */
  head: number;
  color: string;
  zone: string;
};

export type GhostFactory = (parentId: string) => Ghost | null;
type Ghost = { group: Group; materials: Material[]; scale: number; dispose: () => void };

type Fx = {
  link: LiveLink;
  alpha: number;
  target: number;
  key: string;
  curve: QuadraticBezierCurve3 | null;
  tube: Mesh | null;
  tubeMat: MeshBasicMaterial;
  sprites: Sprite[];
  spriteMat: SpriteMaterial;
  bubble: HTMLDivElement;
  dots: HTMLDivElement;
  ghost: Ghost | null;
  ghostPos: Vector3;
};

type Glow = { mesh: Mesh; mat: MeshBasicMaterial; alpha: number; target: number };

const PARTICLES = 8;
const FADE_PER_S = 2.2;
/** Bulles complètes visibles au plus ; les autres émetteurs n'affichent que « … ». */
const MAX_FULL = 3;

/** Courbe « pop » : dépasse légèrement puis se pose (apparition du sous-agent). */
function easeOutBack(x: number): number {
  const c1 = 1.9;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}

const KIND_LABEL: Record<LiveLink["kind"], string> = { kanban: "Tâche", delegate: "Délégation", peer: "Échange", cron: "Tâche planifiée" };

export class LinkLayer {
  readonly group = new Group();
  private fx = new Map<string, Fx>();
  private glows = new Map<string, Glow>();

  private light = false;

  constructor(
    private res: ResourceCache,
    private overlay: HTMLElement,
    private lite: boolean,
  ) {}

  /** Thème clair : un faisceau additif disparaît sur un sol clair, on passe en fondu normal plus soutenu. */
  setTheme(mode: "light" | "dark"): void {
    this.light = mode === "light";
    for (const f of this.fx.values()) {
      this.styleMats(f);
      f.key = "";
    }
    for (const g of this.glows.values()) g.mat.blending = this.light ? NormalBlending : AdditiveBlending;
  }

  private styleMats(f: Fx): void {
    f.tubeMat.blending = this.light ? NormalBlending : AdditiveBlending;
    f.spriteMat.blending = this.light ? NormalBlending : AdditiveBlending;
    f.tubeMat.needsUpdate = true;
    f.spriteMat.needsUpdate = true;
  }

  /** Liens vivants à afficher (les autres s'effacent en fondu). */
  setLinks(links: LiveLink[], ghost: GhostFactory, reduced: boolean): void {
    const ids = new Set(links.map((l) => l.id));
    for (const l of links) {
      let f = this.fx.get(l.id);
      if (!f) {
        f = this.create(l, ghost);
        this.fx.set(l.id, f);
        if (reduced) f.alpha = 1;
      }
      f.link = l;
      f.target = 1;
      f.bubble.querySelector(".qg-bubble-title")!.textContent = truncate(l.title || KIND_LABEL[l.kind], 54);
    }
    for (const [id, f] of this.fx) {
      if (!ids.has(id)) {
        f.target = 0;
        if (reduced) f.alpha = 0;
      }
    }
  }

  /** Robots au travail sans lien : lueur au sol qui pulse. */
  setGlows(ids: string[], reduced: boolean): void {
    const want = new Set(ids);
    for (const id of want) {
      let g = this.glows.get(id);
      if (!g) {
        const mat = new MeshBasicMaterial({ map: ringTexture(this.res), color: new Color("#7FE3E0"), transparent: true, opacity: 0, depthWrite: false, blending: this.light ? NormalBlending : AdditiveBlending });
        const mesh = new Mesh(this.res.geometry("glow-plane", () => new PlaneGeometry(1.7, 1.7)), mat);
        mesh.rotation.x = -Math.PI / 2;
        mesh.renderOrder = 2;
        this.group.add(mesh);
        g = { mesh, mat, alpha: reduced ? 1 : 0, target: 1 };
        this.glows.set(id, g);
      }
      g.target = 1;
    }
    for (const [id, g] of this.glows) if (!want.has(id)) g.target = reduced ? (g.alpha = 0) : 0;
  }

  /** Interlocuteurs : lacet de tête de chaque robot impliqué dans un lien visible. */
  looks(anchors: Map<string, Anchor>): Map<string, number> {
    const out = new Map<string, number>();
    const face = (id: string, px: number, pz: number) => {
      const a = anchors.get(id);
      if (!a) return;
      let yaw = Math.atan2(px - a.x, pz - a.z) - a.rotY;
      while (yaw > Math.PI) yaw -= 2 * Math.PI;
      while (yaw < -Math.PI) yaw += 2 * Math.PI;
      out.set(id, Math.max(-1.0, Math.min(1.0, yaw)));
    };
    for (const f of this.fx.values()) {
      if (f.alpha < 0.25 && f.target === 0) continue;
      const from = anchors.get(f.link.from);
      if (!from) continue;
      const to = f.link.to ? anchors.get(f.link.to) : undefined;
      const tx = to ? to.x : f.ghostPos.x;
      const tz = to ? to.z : f.ghostPos.z;
      face(f.link.from, tx, tz);
      if (f.link.to && to) face(f.link.to, from.x, from.z);
    }
    return out;
  }

  /** Avance les fondus et les particules. Renvoie vrai tant qu'une transition est en cours. */
  update(dt: number, t: number, anchors: Map<string, Anchor>, reduced: boolean): boolean {
    let busy = false;
    const step = reduced ? 1 : Math.min(1, dt * FADE_PER_S);
    for (const [id, f] of this.fx) {
      if (f.alpha !== f.target) {
        f.alpha = f.alpha < f.target ? Math.min(f.target, f.alpha + step) : Math.max(f.target, f.alpha - step);
        busy = true;
      }
      if (f.alpha <= 0 && f.target === 0) {
        this.destroy(f);
        this.fx.delete(id);
        continue;
      }
      this.place(f, anchors);
      const a = f.alpha;
      f.tubeMat.opacity = (this.light ? 0.75 : 0.42) * a * (reduced ? 1 : 0.85 + 0.15 * Math.sin(t * 4));
      f.spriteMat.opacity = a;
      if (f.curve) {
        f.sprites.forEach((s, i) => {
          const u = reduced ? (i + 0.5) / PARTICLES : (t * 0.42 + i / PARTICLES) % 1;
          f.curve!.getPoint(u, s.position);
          const edge = Math.min(1, u * 6, (1 - u) * 6);
          s.scale.setScalar((0.24 + 0.14 * Math.sin(u * Math.PI)) * Math.max(0.2, edge));
        });
      }
      if (f.ghost) {
        f.ghost.group.position.set(f.ghostPos.x, f.ghostPos.y, f.ghostPos.z);
        // Apparition en « pop » (dépassement puis retour), disparition en fondu qui rétrécit.
        const k = reduced ? 1 : f.target === 1 ? easeOutBack(a) : 0.4 + 0.6 * a;
        f.ghost.group.scale.setScalar(f.ghost.scale * Math.max(0.001, k));
        f.ghost.materials.forEach((m) => (m.opacity = Math.min(1, 0.92 * a)));
      }
      f.bubble.style.opacity = String(a);
      f.dots.style.opacity = String(a);
    }
    for (const [id, g] of this.glows) {
      if (g.alpha !== g.target) {
        g.alpha = g.alpha < g.target ? Math.min(1, g.alpha + step) : Math.max(0, g.alpha - step);
        busy = true;
      }
      if (g.alpha <= 0 && g.target === 0) {
        g.mesh.removeFromParent();
        g.mat.dispose();
        this.glows.delete(id);
        continue;
      }
      const an = anchors.get(id);
      if (an) {
        g.mesh.position.set(an.x, an.y + 0.015, an.z);
        g.mat.color.set(an.color).multiplyScalar(this.light ? 0.8 : 1.2);
      }
      g.mat.opacity = g.alpha * (reduced ? 0.55 : 0.4 + 0.3 * (0.5 + 0.5 * Math.sin(t * 2.6 + (an?.x ?? 0))));
    }
    return busy || this.fx.size > 0 || this.glows.size > 0;
  }

  /**
   * Bulles HTML au-dessus des têtes, sans chevauchement :
   * - une bulle par émetteur (sa tâche la plus récente, « +N » pour les autres) ;
   * - au plus MAX_FULL bulles complètes : d'abord celles de l'agent survolé ou sélectionné, puis les plus récentes ;
   * - les autres émetteurs n'affichent que « … » (la bulle complète apparaît au survol de l'agent) ;
   * - placement par priorité, décalage vertical puis latéral si la place est prise, sinon masquée ;
   * - l'étiquette de survol et l'interface superposée (fil, boutons, bandeau, légende) sont des emplacements réservés.
   */
  placeBubbles(camera: Camera, w: number, h: number, anchors: Map<string, Anchor>, focus: string | null = null, reserved: Array<[number, number, number, number]> = []): void {
    const byFrom = new Map<string, Fx[]>();
    for (const f of this.fx.values()) {
      if (f.target !== 1) continue;
      const list = byFrom.get(f.link.from) ?? [];
      list.push(f);
      byFrom.set(f.link.from, list);
    }
    const involves = (f: Fx) => !!focus && (f.link.from === focus || f.link.to === focus);
    const leads: Fx[] = [];
    for (const list of byFrom.values()) {
      // Pour l'agent survolé, la tâche qui le concerne passe devant.
      list.sort((x, y) => Number(involves(y)) - Number(involves(x)) || (y.link.since ?? 0) - (x.link.since ?? 0));
      leads.push(list[0]);
      const more = list[0].bubble.querySelector(".qg-bubble-kind");
      if (more) more.textContent = list.length > 1 ? `${KIND_LABEL[list[0].link.kind]} · +${list.length - 1}` : KIND_LABEL[list[0].link.kind];
    }
    leads.sort((x, y) => Number(involves(y)) - Number(involves(x)) || (y.link.since ?? 0) - (x.link.since ?? 0));
    const full = new Set(leads.slice(0, MAX_FULL));
    const lead = new Set(leads);

    type Item = { el: HTMLElement; p: Vector3 | null; prio: number; sideways: boolean };
    const items: Item[] = [];
    for (const f of this.fx.values()) {
      const from = anchors.get(f.link.from);
      const to = f.link.to ? anchors.get(f.link.to) : undefined;
      const isFull = full.has(f);
      const fading = f.target === 0 && !byFrom.has(f.link.from);
      const show = lead.has(f) || fading;
      // Une bulle qui s'efface ne reprend jamais la place d'une bulle complète : « … » seulement.
      f.bubble.classList.toggle("is-mini", !isFull);
      const base = (involves(f) ? 4e13 : 0) + (f.link.since ?? 0);
      items.push({ el: f.bubble, p: from && show ? new Vector3(from.x, from.y + from.head + 0.45, from.z) : null, prio: (isFull ? 3e13 : 1e13) + base, sideways: isFull });
      // « … » côté récepteur seulement pour les échanges affichés en entier.
      const dotsAt = isFull || involves(f) ? (to ? new Vector3(to.x, to.y + to.head + 0.3, to.z) : f.ghost ? new Vector3(f.ghostPos.x, f.ghostPos.y + 0.95, f.ghostPos.z) : null) : null;
      items.push({ el: f.dots, p: dotsAt, prio: 2e13 + base, sideways: false });
    }
    items.sort((x, y) => y.prio - x.prio);
    const placed: Array<[number, number, number, number]> = [...reserved];
    const hit = (r: [number, number, number, number]) => placed.some((q) => r[0] < q[2] + 4 && r[2] > q[0] - 4 && r[1] < q[3] + 3 && r[3] > q[1] - 3);
    for (const it of items) {
      if (!it.p) {
        it.el.hidden = true;
        continue;
      }
      it.p.project(camera);
      if (it.p.x < -1.05 || it.p.x > 1.05 || it.p.y < -1.05 || it.p.y > 1.05) {
        it.el.hidden = true;
        continue;
      }
      it.el.hidden = false;
      const bw = it.el.offsetWidth || 120;
      const bh = it.el.offsetHeight || 30;
      const x0 = ((it.p.x + 1) / 2) * w;
      const y0 = ((1 - it.p.y) / 2) * h - 8;
      // Essais : à l'aplomb, puis plus haut, puis décalé à droite ou à gauche (bulles complètes).
      const tries: Array<[number, number]> = [[0, 0], [0, -(bh + 6)], [0, -2 * (bh + 6)]];
      if (it.sideways) tries.push([bw * 0.6, -(bh + 6) * 0.5], [-bw * 0.6, -(bh + 6) * 0.5], [bw * 0.6, -(bh + 6) * 1.5], [-bw * 0.6, -(bh + 6) * 1.5]);
      let rect: [number, number, number, number] | null = null;
      for (const [dx, dy] of tries) {
        const x = Math.max(bw / 2 + 4, Math.min(w - bw / 2 - 4, x0 + dx));
        const y = Math.max(bh + 4, y0 + dy);
        const r: [number, number, number, number] = [x - bw / 2, y - bh, x + bw / 2, y];
        if (!hit(r)) {
          rect = r;
          break;
        }
      }
      if (!rect) {
        it.el.style.visibility = "hidden";
        continue;
      }
      it.el.style.visibility = "";
      placed.push(rect);
      it.el.style.transform = `translate(${Math.round(rect[0])}px, ${Math.round(rect[1])}px)`;
    }
  }

  liveCount(): number {
    return [...this.fx.values()].filter((f) => f.target === 1).length;
  }

  dispose(): void {
    this.fx.forEach((f) => this.destroy(f));
    this.fx.clear();
    this.glows.forEach((g) => {
      g.mesh.removeFromParent();
      g.mat.dispose();
    });
    this.glows.clear();
    this.group.removeFromParent();
  }

  // -------------------------------------------------------------------------

  private create(l: LiveLink, ghost: GhostFactory): Fx {
    const tubeMat = new MeshBasicMaterial({ color: new Color("#ffffff"), transparent: true, opacity: 0, depthWrite: false, blending: AdditiveBlending });
    const spriteMat = new SpriteMaterial({ map: radialTexture(this.res, "glow"), color: new Color("#ffffff"), transparent: true, opacity: 0, depthWrite: false, blending: AdditiveBlending });
    const sprites: Sprite[] = [];
    for (let i = 0; i < PARTICLES; i++) {
      const s = new Sprite(spriteMat);
      s.renderOrder = 3;
      this.group.add(s);
      sprites.push(s);
    }
    const bubble = document.createElement("div");
    bubble.className = "qg-bubble";
    bubble.hidden = true;
    const kind = document.createElement("span");
    kind.className = "qg-bubble-kind";
    kind.textContent = KIND_LABEL[l.kind];
    const title = document.createElement("span");
    title.className = "qg-bubble-title";
    const mini = document.createElement("span");
    mini.className = "qg-bubble-dots";
    mini.innerHTML = "<i></i><i></i><i></i>";
    bubble.append(kind, title, mini);
    const dots = document.createElement("div");
    dots.className = "qg-dots";
    dots.hidden = true;
    dots.innerHTML = "<i></i><i></i><i></i>";
    this.overlay.append(bubble, dots);
    const g = !l.to ? ghost(l.from) : null;
    if (g) this.group.add(g.group);
    const fx: Fx = { link: l, alpha: 0, target: 1, key: "", curve: null, tube: null, tubeMat, sprites, spriteMat, bubble, dots, ghost: g, ghostPos: new Vector3() };
    this.styleMats(fx);
    return fx;
  }

  private place(f: Fx, anchors: Map<string, Anchor>): void {
    const from = anchors.get(f.link.from);
    if (!from) return;
    const to = f.link.to ? anchors.get(f.link.to) : undefined;
    if (!to) {
      // Sous-agent temporaire à côté de son parent : à sa gauche (l'écran est à droite), à hauteur du bureau.
      const ox = -0.98;
      const oz = 0.42;
      f.ghostPos.set(from.x + Math.cos(from.rotY) * ox + Math.sin(from.rotY) * oz, from.y, from.z - Math.sin(from.rotY) * ox + Math.cos(from.rotY) * oz);
      if (f.ghost) f.ghost.group.rotation.y = from.rotY - 0.5;
    }
    const p0 = new Vector3(from.x, from.y + from.head * 0.82, from.z);
    const p1 = to ? new Vector3(to.x, to.y + to.head * 0.82, to.z) : new Vector3(f.ghostPos.x, f.ghostPos.y + 0.55, f.ghostPos.z);
    const key = `${p0.x.toFixed(2)},${p0.z.toFixed(2)},${p1.x.toFixed(2)},${p1.z.toFixed(2)},${p1.y.toFixed(2)}`;
    if (key === f.key) return;
    f.key = key;
    const d = p0.distanceTo(p1);
    const sameZone = !to || to.zone === from.zone;
    // Même cellule : arche basse au-dessus du sol ; entre cellules : arche haute qui traverse le hall.
    const lift = sameZone ? 0.7 + 0.12 * d : 2.2 + 0.2 * d;
    const mid = p0.clone().add(p1).multiplyScalar(0.5);
    mid.y = Math.max(p0.y, p1.y) + lift;
    f.curve = new QuadraticBezierCurve3(p0, mid, p1);
    const geo = new TubeGeometry(f.curve, this.lite ? 24 : 48, 0.05, this.lite ? 5 : 8, false);
    if (f.tube) {
      f.tube.geometry.dispose();
      f.tube.geometry = geo;
    } else {
      f.tube = new Mesh(geo, f.tubeMat);
      f.tube.renderOrder = 2;
      this.group.add(f.tube);
    }
    // Sombre : couleur de la cellule poussée au-delà de 1 (captée par le bloom). Clair : couleur foncée, opaque.
    const c = this.light ? new Color(from.color).multiplyScalar(0.62) : new Color(from.color).multiplyScalar(2.6);
    f.tubeMat.color.copy(c);
    f.spriteMat.color.copy(c).multiplyScalar(this.light ? 1 : 1.3);
  }

  private destroy(f: Fx): void {
    f.tube?.geometry.dispose();
    f.tube?.removeFromParent();
    f.sprites.forEach((s) => s.removeFromParent());
    f.tubeMat.dispose();
    f.spriteMat.dispose();
    f.bubble.remove();
    f.dots.remove();
    if (f.ghost) {
      f.ghost.group.removeFromParent();
      f.ghost.dispose();
    }
  }
}
