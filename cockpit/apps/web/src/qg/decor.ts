// Décor de l'agence en low-poly doux : hall, open spaces (moquette teintée, murets, cloisons vitrées,
// plaque du département), postes (chaise, bureau, écran), bureau du maître, table de réunion,
// coin salon, atelier (établis, étagères), plantes.
// Le décor ne capte jamais les clics (seules les zones de clic des robots sont testées).
// Version allégée : pas de plantes, pas de vitres, pas de petits objets.

import { BoxGeometry, Color, CylinderGeometry, Group, Mesh, SphereGeometry, type Texture, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, type BufferGeometry, type Material } from "three";
import { FELT_VARIANTS, PLANT, SOFT, THEME, type ThemeMode } from "./constants";
import { FACING } from "./layout";
import { roundedBoxGeometry } from "./geometry";
import type { Prop, QgLayout, Station, Zone } from "./layout";
import type { ResourceCache } from "./resources";
import { carpetTexture, logoTexture, plaqueTexture, radialTexture, woodTexture } from "./textures";

/** Dessus de la moquette des open spaces (le hall est à y = 0). */
export const FLOOR_Y = 0.02;
const WALL_H = 0.7;
const WALL_T = 0.12;
const DOOR = 1.7;

function inkFor(hex: string): string {
  const c = new Color(hex);
  const r = c.r;
  const g = c.g;
  const b = c.b;
  // Couleur en espace linéaire : luminance relative directe.
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.32 ? "#2A2A30" : "#FFFFFF";
}

export class DecorBuilder {
  private th: (typeof THEME)[ThemeMode];
  /** Écrans d'ordinateur par agent : le moteur y affiche un contenu animé quand l'agent travaille. */
  readonly screens = new Map<string, Mesh>();
  /** Sièges des postes (chaise, tabouret ; le canapé reste fixe) : reculés quand le robot travaille debout. */
  readonly chairs = new Map<string, Group>();
  private screenCount = 0;

  constructor(
    private res: ResourceCache,
    private lite: boolean,
    private mode: ThemeMode,
  ) {
    this.th = THEME[mode];
  }

  // -------------------------------------------------------------------------

  private mat(key: string, hex: string | Color, roughness = 0.8, metalness = 0): MeshStandardMaterial {
    const c = typeof hex === "string" ? new Color(hex) : hex;
    return this.res.material(`decor:${key}:${c.getHexString()}:${roughness}:${metalness}`, () => new MeshStandardMaterial({ color: c, roughness, metalness }));
  }

  /** Matériau à texture répétée (sol) : clone de texture par taille, source partagée. */
  private textured(key: string, tex: Texture, rx: number, ry: number, roughness: number): MeshStandardMaterial {
    const k = `${key}:${tex.uuid}:${rx.toFixed(2)}:${ry.toFixed(2)}`;
    return this.res.material(`tex:${k}`, () => {
      const t = this.res.texture(`rep:${k}`, () => {
        const c = tex.clone();
        c.repeat.set(rx, ry);
        c.needsUpdate = true;
        return c;
      });
      return new MeshStandardMaterial({ map: t, roughness, metalness: 0 });
    });
  }

  private box(w: number, h: number, d: number): BufferGeometry {
    return this.res.geometry(`dbox:${w}:${h}:${d}`, () => new BoxGeometry(w, h, d));
  }

  private rbox(w: number, h: number, d: number, r: number): BufferGeometry {
    return this.res.geometry(`drbox:${w}:${h}:${d}:${r}`, () => roundedBoxGeometry(w, h, d, r, this.lite ? 1 : 2));
  }

  private cyl(rt: number, rb: number, h: number, seg = 24, open = false): BufferGeometry {
    return this.res.geometry(`dcyl:${rt}:${rb}:${h}:${seg}:${open}`, () => new CylinderGeometry(rt, rb, h, this.res.seg(seg), 1, open));
  }

  private put(parent: Group, g: BufferGeometry, m: Material, x: number, y: number, z: number, cast = true): Mesh {
    const o = new Mesh(g, m);
    o.position.set(x, y, z);
    o.castShadow = cast && !this.lite;
    o.receiveShadow = !this.lite;
    parent.add(o);
    return o;
  }

  // -------------------------------------------------------------------------

  build(layout: QgLayout): Group {
    const root = new Group();
    root.add(this.hall(layout.bounds));
    for (const z of layout.zones) root.add(this.zone(z));
    for (const s of layout.stations) root.add(this.station(s));
    for (const p of layout.props) {
      const g = this.prop(p);
      if (g) root.add(g);
    }
    return root;
  }

  private hall(b: QgLayout["bounds"]): Group {
    const g = new Group();
    const ground = new Mesh(this.res.geometry("ground", () => new PlaneGeometry(400, 400)), this.mat("ground", this.th.ground, 1));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.14;
    ground.receiveShadow = !this.lite;
    g.add(ground);
    const w = b.maxX - b.minX;
    const d = b.maxZ - b.minZ;
    // Dalle du hall en parquet : relie tous les départements.
    const wood = this.th.floorWood;
    this.put(g, this.rbox(w, 0.14, d, 0.1), this.textured("hall", woodTexture(this.res, wood), w / 2.2, d / 2.2, 0.72), (b.minX + b.maxX) / 2, -0.07, (b.minZ + b.maxZ) / 2, false);
    return g;
  }

  private zone(z: Zone): Group {
    const g = new Group();
    g.position.set(z.x, 0, z.z);
    const cell = new Color(z.color);
    const carpet = new Color(this.th.hall).lerp(cell, this.mode === "dark" ? 0.34 : this.th.carpetMix);
    this.put(g, this.rbox(z.w, 0.04, z.d, 0.04), this.textured(`carpet-${z.id}`, carpetTexture(this.res, `#${carpet.getHexString()}`), z.w / 1.6, z.d / 1.6, 1), 0, 0, 0, false);

    const wall = this.mat("wall", this.th.wall, 0.85);
    const cap = this.mat("cap", cell, 0.6);
    const hw = z.w / 2;
    const hd = z.d / 2;
    const y0 = FLOOR_Y;

    // Murets pleins au fond (côtés -z et -x) : arêtes chanfreinées, couvertine à la couleur du département
    // qui déborde légèrement, plinthe côté intérieur.
    const skirt = this.mat("skirting", this.th.skirting, 0.7);
    this.put(g, this.rbox(z.w, WALL_H, WALL_T, 0.03), wall, 0, y0 + WALL_H / 2, -hd + WALL_T / 2);
    this.put(g, this.rbox(z.w + 0.06, 0.06, WALL_T + 0.08, 0.025), cap, 0, y0 + WALL_H + 0.03, -hd + WALL_T / 2);
    this.put(g, this.rbox(WALL_T, WALL_H, z.d, 0.03), wall, -hw + WALL_T / 2, y0 + WALL_H / 2, 0);
    this.put(g, this.rbox(WALL_T + 0.08, 0.06, z.d + 0.06, 0.025), cap, -hw + WALL_T / 2, y0 + WALL_H + 0.03, 0);
    if (!this.lite) {
      this.put(g, this.box(z.w - WALL_T, 0.08, 0.025), skirt, WALL_T / 2, y0 + 0.04, -hd + WALL_T + 0.012, false);
      this.put(g, this.box(0.025, 0.08, z.d - WALL_T), skirt, -hw + WALL_T + 0.012, y0 + 0.04, WALL_T / 2, false);
    }

    // Côtés avant (+z et +x) : cloisons vitrées basses avec une ouverture sur le hall.
    this.frontEdge(g, z.w, "x", hd - 0.04, cell);
    this.frontEdge(g, z.d, "z", hw - 0.04, cell);

    // Plaque du département : enseigne posée sur le coin du fond, tournée vers la caméra par défaut
    // (lisible de loin), sur deux montants.
    const ink = inkFor(z.color);
    const { texture, aspect } = plaqueTexture(this.res, z.label, `#${cell.getHexString()}`, ink);
    const two = z.label.includes(" · ");
    const ph0 = two ? 0.82 : 0.6;
    const pw = Math.min(3.0, ph0 * aspect, z.w * 0.7);
    const ph = pw / aspect;
    const sign = new Group();
    sign.position.set(-hw + 0.75, y0 + WALL_H + 0.08, -hd + 0.75);
    sign.rotation.y = FACING;
    const post = this.mat("sign-post", this.th.skirting, 0.6);
    for (const sx of [-pw * 0.32, pw * 0.32]) this.put(sign, this.cyl(0.025, 0.025, 0.24, 10), post, sx, 0.12, -0.02);
    this.put(sign, this.rbox(pw + 0.1, ph + 0.1, 0.07, 0.03), wall, 0, 0.24 + ph / 2, -0.02);
    const plaqueMat = this.res.material(`plaque:${z.label}:${cell.getHexString()}`, () => new MeshBasicMaterial({ map: texture, toneMapped: false }));
    const plaque = new Mesh(this.res.geometry(`plaque:${pw.toFixed(3)}:${ph.toFixed(3)}`, () => new PlaneGeometry(pw, ph)), plaqueMat);
    plaque.position.set(0, 0.24 + ph / 2, 0.018);
    sign.add(plaque);
    g.add(sign);
    return g;
  }

  /** Bord avant : deux tronçons de cloison vitrée de part et d'autre d'une ouverture. */
  private frontEdge(g: Group, len: number, axis: "x" | "z", offset: number, cell: Color): void {
    const seg = Math.max(0, (len - DOOR) / 2);
    if (seg < 0.2) return;
    const rail = this.mat("rail", this.th.wall, 0.85);
    const glass = this.res.material(`glass:${this.mode}`, () => new MeshStandardMaterial({ color: new Color(this.th.glass), roughness: 0.25, metalness: 0, transparent: true, opacity: 0.2, depthWrite: false }));
    const capMat = this.mat("cap", cell, 0.6);
    for (const sign of [-1, 1]) {
      const c = sign * (DOOR / 2 + seg / 2);
      const place = (gy: number, geo: BufferGeometry, m: Material, cast = true) => {
        if (axis === "x") this.put(g, geo, m, c, FLOOR_Y + gy, offset, cast);
        else this.put(g, geo, m, offset, FLOOR_Y + gy, c, cast);
      };
      const along = (l: number, h: number, t: number) => (axis === "x" ? this.box(l, h, t) : this.box(t, h, l));
      place(0.05, along(seg, 0.1, 0.09), rail);
      if (this.lite) continue;
      place(0.37, along(seg, 0.54, 0.03), glass, false);
      place(0.66, along(seg, 0.04, 0.06), capMat);
    }
  }

  // -------------------------------------------------------------------------

  private station(s: Station): Group {
    const g = new Group();
    g.position.set(s.x, FLOOR_Y, s.z);
    g.rotation.y = s.rotY;
    const seat = new Group();
    g.add(seat);
    this.seat(seat, s.seat);
    if (s.seat !== "lounge") this.chairs.set(s.agentId, seat);
    this.furniture(g, s.furniture, s.agentId);
    return g;
  }

  private seat(g: Group, seat: Station["seat"]): void {
    const th = this.th;
    switch (seat) {
      case "office":
      case "meeting":
      case "master": {
        const big = seat === "master";
        const k = big ? 1.12 : 1;
        const fabric = this.mat(big ? "leather" : "chair", big ? th.leather : th.chair, big ? 0.7 : 0.9);
        const metal = this.mat("chair-base", th.deskLeg, 0.6);
        this.put(g, this.cyl(0.21 * k, 0.21 * k, 0.03), metal, 0, 0.015, -0.03);
        this.put(g, this.cyl(0.03, 0.03, 0.24, 12), metal, 0, 0.15, -0.03);
        this.put(g, this.rbox(0.46 * k, 0.07, 0.44, 0.03), fabric, 0, 0.265, -0.03);
        this.put(g, this.rbox(0.44 * k, big ? 0.6 : 0.46, 0.07, 0.03), fabric, 0, big ? 0.62 : 0.55, -0.27);
        break;
      }
      case "lounge": {
        const sofa = this.mat("sofa", th.sofa, 0.95);
        this.put(g, this.rbox(0.82, 0.22, 0.62, 0.07), sofa, 0, 0.19, -0.04);
        this.put(g, this.rbox(0.82, 0.5, 0.16, 0.07), sofa, 0, 0.45, -0.32);
        for (const x of [-0.42, 0.42]) this.put(g, this.rbox(0.14, 0.34, 0.62, 0.06), sofa, x, 0.3, -0.04);
        break;
      }
      case "stool": {
        this.put(g, this.cyl(0.2, 0.2, 0.06), this.mat("wood", th.wood, 0.85), 0, 0.27, -0.03);
        this.put(g, this.cyl(0.035, 0.035, 0.24, 10), this.mat("wood-dark", th.woodDark, 0.9), 0, 0.12, -0.03);
        this.put(g, this.cyl(0.16, 0.16, 0.02), this.mat("wood-dark", th.woodDark, 0.9), 0, 0.01, -0.03);
        break;
      }
    }
  }

  /** Écran d'ordinateur tourné entre le robot et la caméra : pied, dalle et contenu (enregistré par agent). */
  private monitor(g: Group, agentId: string, x: number, y: number, z: number, w: number, h: number): void {
    const scr = this.mat("screen", this.th.screen, 0.5);
    const mon = new Group();
    mon.position.set(x, y, z);
    mon.rotation.y = -0.7;
    this.put(mon, this.box(0.05, 0.12, 0.05), scr, 0, 0.06, 0);
    this.put(mon, this.cyl(0.08, 0.09, 0.015, 16), scr, 0, 0.008, 0);
    this.put(mon, this.rbox(w, h, 0.03, 0.012), scr, 0, 0.12 + h / 2, -0.01);
    const off = this.res.material("screen-off", () => new MeshBasicMaterial({ color: new Color("#1A1E24") }));
    const face = new Mesh(this.res.geometry(`screen-face:${w}:${h}`, () => new PlaneGeometry(w - 0.04, h - 0.04)), off);
    face.position.set(0, 0.12 + h / 2, 0.007);
    face.userData.screenVariant = this.screenCount++ % 2;
    mon.add(face);
    g.add(mon);
    this.screens.set(agentId, face);
  }

  /** Lampe de bureau : pied, bras, abat-jour, ampoule émissive douce et halo chaud sur le plateau. */
  private lamp(g: Group, x: number, y: number, z: number): void {
    if (this.lite) return;
    const metal = this.mat("lamp-metal", this.th.deskLeg, 0.5, 0.2);
    this.put(g, this.cyl(0.07, 0.08, 0.025, 14), metal, x, y + 0.012, z);
    const arm = this.put(g, this.cyl(0.014, 0.014, 0.38, 8), metal, x + 0.04, y + 0.19, z, false);
    arm.rotation.z = -0.22;
    const shade = this.put(g, this.cyl(0.045, 0.1, 0.12, 16, true), this.mat("lamp-shade", "#E7DCC8", 0.7), x + 0.11, y + 0.38, z);
    shade.rotation.z = -0.55;
    const bulb = this.res.material("lamp-bulb", () => new MeshStandardMaterial({ color: new Color("#FFE7C2"), emissive: new Color("#FFD59A"), emissiveIntensity: 3.2, roughness: 0.4 }));
    this.put(g, this.res.geometry("lamp-bulb", () => new SphereGeometry(0.04, 10, 8)), bulb, x + 0.14, y + 0.34, z, false);
    const halo = this.res.material(`lamp-halo:${this.mode}`, () => new MeshBasicMaterial({ map: radialTexture(this.res, "glow"), color: new Color("#FFC98A"), transparent: true, opacity: this.mode === "dark" ? 0.32 : 0.2, depthWrite: false }));
    const pool = new Mesh(this.res.geometry("lamp-pool", () => new PlaneGeometry(0.8, 0.8)), halo);
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(x + 0.2, y + 0.004, z + 0.02);
    pool.renderOrder = 1;
    g.add(pool);
  }

  private furniture(g: Group, f: Station["furniture"], agentId: string): void {
    const th = this.th;
    switch (f) {
      case "desk": {
        const leg = this.mat("desk-leg", th.deskLeg, 0.6);
        this.put(g, this.rbox(1.05, 0.05, 0.5, 0.02), this.mat("desk", th.desk, 0.7), 0, 0.535, 0.5);
        this.put(g, this.box(0.05, 0.51, 0.44), leg, -0.47, 0.255, 0.5);
        this.put(g, this.box(0.05, 0.51, 0.44), leg, 0.47, 0.255, 0.5);
        this.monitor(g, agentId, 0.32, 0.56, 0.6, 0.4, 0.24);
        this.lamp(g, -0.45, 0.56, 0.7);
        if (!this.lite) this.put(g, this.box(0.34, 0.015, 0.12), this.mat("keyboard", "#C9C6C0", 0.6), -0.06, 0.567, 0.42, false);
        break;
      }
      case "master-desk": {
        // Bureau du maître : plus grand, bois, caissons, plaque or champagne.
        const wood = this.mat("wood", th.wood, 0.75);
        const dark = this.mat("wood-dark", th.woodDark, 0.85);
        this.put(g, this.rbox(1.8, 0.07, 0.85, 0.03), wood, 0, 0.535, 0.62);
        for (const x of [-0.66, 0.66]) this.put(g, this.rbox(0.42, 0.5, 0.75, 0.03), dark, x, 0.25, 0.62);
        this.monitor(g, agentId, 0.48, 0.57, 0.78, 0.6, 0.3);
        this.lamp(g, -0.7, 0.57, 0.78);
        this.put(g, this.rbox(0.34, 0.07, 0.05, 0.015), this.mat("gold", SOFT.gold, 0.42, 0.3), -0.35, 0.605, 1.0);
        break;
      }
      case "bench": {
        const wood = this.mat("wood", th.wood, 0.85);
        const dark = this.mat("wood-dark", th.woodDark, 0.9);
        this.put(g, this.rbox(1.1, 0.07, 0.52, 0.02), wood, 0, 0.535, 0.52);
        for (const [x, z] of [
          [-0.48, 0.32],
          [0.48, 0.32],
          [-0.48, 0.72],
          [0.48, 0.72],
        ] as const) {
          this.put(g, this.cyl(0.035, 0.035, 0.5, 10), dark, x, 0.25, z);
        }
        if (!this.lite) {
          // Bobines de fil et coupon de feutrine sur l'établi.
          this.put(g, this.cyl(0.05, 0.05, 0.09, 12), this.mat("spool-a", FELT_VARIANTS[0].wing, 1), 0.32, 0.615, 0.6);
          this.put(g, this.cyl(0.045, 0.045, 0.08, 12), this.mat("spool-b", FELT_VARIANTS[2].body, 1), 0.42, 0.61, 0.46);
          this.put(g, this.box(0.3, 0.012, 0.22), this.mat("coupon", FELT_VARIANTS[1].body, 1), -0.2, 0.577, 0.55, false);
        }
        break;
      }
      case "none":
        break;
    }
  }

  // -------------------------------------------------------------------------

  private prop(p: Prop): Group | null {
    const th = this.th;
    const g = new Group();
    g.position.set(p.x, FLOOR_Y, p.z);
    switch (p.kind) {
      case "meeting-table": {
        // Tapis rond sous la table et les chaises, plateau bois à chant clair.
        const rug = new Color(th.hall).lerp(new Color("#E98569"), this.mode === "dark" ? 0.18 : 0.22);
        this.put(g, this.cyl(p.r + 1.35, p.r + 1.35, 0.012, 56), this.mat("rug-meeting", rug, 1), 0, 0.006, 0, false);
        this.put(g, this.cyl(p.r, p.r, 0.06, 48), this.mat("wood", th.wood, 0.7), 0, 0.535, 0);
        this.put(g, this.cyl(p.r + 0.02, p.r + 0.02, 0.02, 48), this.mat("desk", th.desk, 0.7), 0, 0.5, 0, false);
        this.put(g, this.cyl(0.09, 0.09, 0.5, 12), this.mat("desk-leg", th.deskLeg, 0.6), 0, 0.25, 0);
        this.put(g, this.cyl(0.38, 0.42, 0.04, 24), this.mat("desk-leg", th.deskLeg, 0.6), 0, 0.02, 0);
        return g;
      }
      case "rug": {
        const c = new Color(p.color).lerp(new Color(th.hall), 0.45);
        const geo = p.round ? this.cyl(p.w / 2, p.w / 2, 0.012, 48) : this.rbox(p.w, 0.012, p.d, 0.004);
        this.put(g, geo, this.mat("rug", c, 1), 0, 0.006, 0, false);
        return g;
      }
      case "coffee-table": {
        const wood = this.mat("wood", th.wood, 0.75);
        this.put(g, this.cyl(0.46, 0.46, 0.05, 28), wood, 0, 0.3, 0);
        this.put(g, this.cyl(0.05, 0.05, 0.28, 10), this.mat("wood-dark", th.woodDark, 0.9), 0, 0.14, 0);
        if (!this.lite) this.put(g, this.cyl(0.05, 0.04, 0.08, 12), this.mat("cup", "#EFE6D6", 0.6), 0.12, 0.365, 0.05);
        return g;
      }
      case "plant": {
        if (this.lite) return null;
        // Pot en terre cuite à bord roulé, terreau, feuilles lancéolées en gerbe (deux verts).
        const k = p.size;
        const pot = this.mat("pot", PLANT.pot, 0.85);
        this.put(g, this.cyl(0.17 * k, 0.12 * k, 0.32 * k, 18), pot, 0, 0.16 * k, 0);
        this.put(g, this.cyl(0.185 * k, 0.185 * k, 0.05 * k, 18), pot, 0, 0.32 * k, 0);
        this.put(g, this.cyl(0.155 * k, 0.155 * k, 0.02 * k, 18), this.mat("soil", "#4A3426", 1), 0, 0.335 * k, 0, false);
        const leaf = this.res.material("leaf", () => new MeshStandardMaterial({ color: new Color(PLANT.leaf), roughness: 0.75 }));
        const leafDark = this.res.material("leaf-dark", () => new MeshStandardMaterial({ color: new Color(PLANT.leafDark), roughness: 0.75 }));
        const blade = this.res.geometry("leaf-blade", () => {
          const geo = new SphereGeometry(1, 8, 10);
          geo.translate(0, 1, 0);
          return geo;
        });
        const n = 9;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2 + (i % 2) * 0.3;
          const tilt = 0.22 + (i % 3) * 0.14;
          const m = this.put(g, blade, i % 2 ? leaf : leafDark, 0, 0.33 * k, 0);
          m.scale.set(0.055 * k, (0.24 + (i % 3) * 0.05) * k, 0.02 * k);
          m.rotation.set(Math.cos(a) * tilt, a, Math.sin(a) * tilt, "YXZ");
        }
        return g;
      }
      case "reception": {
        // Comptoir d'accueil du hall, tourné vers la caméra : caisson bois, plateau clair, bandeau or champagne.
        const k = new Group();
        k.rotation.y = FACING;
        g.add(k);
        const w = p.w;
        this.put(k, this.rbox(w, 0.86, 0.62, 0.08), this.mat("wood", th.wood, 0.75), 0, 0.43, 0);
        this.put(k, this.rbox(w + 0.12, 0.06, 0.74, 0.03), this.mat("desk", th.desk, 0.6), 0, 0.89, 0);
        this.put(k, this.rbox(w * 0.9, 0.05, 0.02, 0.01), this.mat("gold", SOFT.gold, 0.42, 0.3), 0, 0.62, 0.315, false);
        this.put(k, this.rbox(0.42, 0.7, 0.42, 0.04), this.mat("wood-dark", th.woodDark, 0.85), -w / 2 - 0.3, 0.35, -0.05);
        this.monitor(k, "__reception", w * 0.25, 0.92, -0.12, 0.36, 0.22);
        this.lamp(k, -w * 0.3, 0.92, -0.1);
        return g;
      }
      case "logo": {
        // Logo Hermes (ailettes) incrusté dans le parquet du hall, lisible depuis la caméra par défaut.
        const ink = this.mode === "dark" ? "#E9DFC9" : "#5A4430";
        const gold = this.mode === "dark" ? SOFT.gold : "#8A6634";
        const mat = this.res.material(`logo:${this.mode}`, () => new MeshBasicMaterial({ map: logoTexture(this.res, ink, gold), transparent: true, depthWrite: false, opacity: 0.95 }));
        const m = new Mesh(this.res.geometry(`logo:${p.r.toFixed(2)}`, () => new PlaneGeometry(p.r * 2, p.r * 2)), mat);
        m.rotation.order = "YXZ";
        m.rotation.y = FACING;
        m.rotation.x = -Math.PI / 2;
        m.position.y = -FLOOR_Y + 0.004;
        m.renderOrder = 1;
        g.add(m);
        return g;
      }
      case "shelves": {
        const wood = this.mat("wood", th.wood, 0.85);
        const dark = this.mat("wood-dark", th.woodDark, 0.9);
        const w = p.w;
        for (const x of [-w / 2, w / 2]) this.put(g, this.box(0.05, 1.3, 0.34), dark, x, 0.65, 0);
        for (const y of [0.04, 0.46, 0.88, 1.28]) this.put(g, this.box(w, 0.04, 0.34), wood, 0, y, 0);
        if (!this.lite) {
          // Rouleaux de feutrine et boîtes rangés.
          const colors = [FELT_VARIANTS[0].body, FELT_VARIANTS[1].body, FELT_VARIANTS[2].body, FELT_VARIANTS[0].wing];
          let i = 0;
          for (const y of [0.06, 0.48, 0.9]) {
            for (let k = 0; k < 3; k++) {
              const x = -w / 2 + 0.35 + ((w - 0.7) * k) / 2;
              const c = colors[i++ % colors.length];
              if ((i + k) % 2 === 0) this.put(g, this.box(0.26, 0.2, 0.24), this.mat("crate", c, 1), x, y + 0.12, 0);
              else {
                const roll = this.put(g, this.cyl(0.08, 0.08, 0.3, 12), this.mat("roll", c, 1), x, y + 0.1, 0);
                roll.rotation.z = Math.PI / 2;
              }
            }
          }
        }
        return g;
      }
    }
  }
}
