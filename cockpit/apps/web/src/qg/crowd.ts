// Comportements des robots du QG : chaque agent est un robot chibi entier, libre de ses mouvements.
//
// États → comportements
//   au travail  : debout à son poste, chaise reculée, clip « work » (l'écran défile, voir engine) ;
//   disponible  : « idle » avec variations (regard, quelques pas dans son département puis retour) ;
//   en sommeil  : assis sur sa chaise, clip « sleep » (assoupi), « z » au-dessus de la tête, teinte éteinte ;
//   en erreur   : « idle » + tête qui secoue, voile rouge et « ! » ;
//   inconnu     : « idle » ralenti, grisé, « ? ».
// Interactions : quand un lien A → B apparaît, A marche jusqu'à B (A* sur la grille de l'agence, par les portes
// et le hall), les deux se font face et jouent « talk » (bulle et faisceau existants), puis A retourne à son poste.
// Délégation à un sous-agent : un mini robot M03 apparaît à côté du parent, qui se tourne vers lui et lui parle.
// Téléphone (version allégée) : pas de marche ; mouvement réduit : poses figées, aucune boucle.
// Modèle de chaque robot : fourni par le moteur (appearance.ts) ; un changement remplace le robot sur place par un
// petit « pop » (l'ancien rétrécit, le nouveau grandit avec un léger rebond), sans toucher à son état ni aux autres.
// Un modèle sans clip de marche ne se promène pas ; sans clip d'assise, un robot endormi reste debout à son poste.

import { Color, Group, Mesh, MeshBasicMaterial, PlaneGeometry, AdditiveBlending, NormalBlending, type Material } from "three";
import type { LiveLink } from "./activity";
import { ROBOT_MODELS } from "../appearance";
import { ROBOT_SPECS, ChibiActor, hashSeed, type ChibiKind, type ChibiModel, type ClipName, type ChibiTone } from "./chibi";
import type { QgLayout, Station } from "./layout";
import type { AgentView } from "./model";
import { NavGrid, type P2 } from "./nav";
import type { ResourceCache } from "./resources";
import { ringTexture } from "./textures";

/** Ce que le moteur voit d'un robot (survol, clic, ancrage des faisceaux et des bulles). */
export type Avatar = {
  root: Group;
  hit: Mesh;
  /** Sommet de la tête au-dessus des pieds (suit l'animation). */
  headHeight: number;
};

export type GhostHandle = { group: Group; materials: Material[]; scale: number; dispose: () => void };

export type CrowdOpts = { lite: boolean; reduced: boolean; light: boolean; shadows: boolean };

/** Modèle voulu pour un agent (règle par défaut ou choix de l'apparence), résolu par le moteur. */
export type KindOf = (v: AgentView) => ChibiKind;

const MINI = new Set<ChibiKind>(ROBOT_MODELS.filter((m) => m.mini).map((m) => m.id));
/** Durées du « pop » de remplacement (s). */
const POP_OUT = 0.18;
const POP_IN = 0.42;

function easeOutBack(x: number): number {
  const c = 1.9;
  return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2);
}

/** Position debout devant le mobilier, assise, et recul de la chaise, dans le repère du poste (avant = +z). */
const STAND_Z: Record<Station["seat"], number> = { office: 0.1, master: 0.05, meeting: 0.26, lounge: 0.58, stool: 0.1 };
const SIT_Z: Record<Station["seat"], number> = { office: -0.23, master: -0.27, meeting: -0.2, lounge: -0.06, stool: -0.2 };
/** Chaise d'un robot endormi : à demi reculée (il s'y assoit, un peu en retrait du bureau, donc visible). */
const SIT_CHAIR = 0.55;
const CHAIR_BACK: Record<Station["seat"], number> = { office: -0.36, master: -0.42, meeting: -0.3, lounge: 0, stool: -0.3 };
/** Places d'approche autour d'un poste visité (repère du poste). */
const APPROACH: Record<Station["seat"], P2[]> = {
  office: [{ x: 0.8, z: 0.12 }, { x: -0.8, z: 0.12 }, { x: 0, z: -1.0 }, { x: 0.75, z: -0.55 }, { x: -0.75, z: -0.55 }],
  master: [{ x: 1.2, z: 0.1 }, { x: -1.2, z: 0.1 }, { x: 0, z: -1.05 }],
  meeting: [{ x: 0.72, z: -0.35 }, { x: -0.72, z: -0.35 }, { x: 0, z: -1.0 }],
  lounge: [{ x: 0.75, z: 0.75 }, { x: -0.75, z: 0.75 }, { x: 0, z: 1.3 }],
  stool: [{ x: 0.8, z: 0.12 }, { x: -0.8, z: 0.12 }, { x: 0, z: -0.95 }],
};
const TALK_S = 6.5;

type Mode = "home" | "walk" | "visit" | "pause";

type Agent = {
  id: string;
  actor: ChibiActor;
  view: AgentView;
  station: Station | null;
  mode: Mode;
  purpose: "visit" | "stroll" | "return" | null;
  path: P2[];
  yaw: number;
  /** Visite en cours (A chez B). */
  visit: { linkId: string; partner: string; until: number } | null;
  /** Visiteurs reçus (B), pour se tourner vers eux et parler. */
  hosting: Set<string>;
  pauseUntil: number;
  nextStroll: number;
  /** Briefing d'un sous-agent : se tourne vers lui et parle quelques secondes. */
  brief: { until: number; x: number; z: number } | null;
  waving: boolean;
  chair: Group | null;
  chairK: number;
  clip: ClipName | null;
  /** Apparition après un changement de modèle (0 → 1), null hors transition. */
  pop: number | null;
};

function wrap(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

function toWorld(st: Station, lx: number, lz: number): P2 {
  const c = Math.cos(st.rotY);
  const s = Math.sin(st.rotY);
  return { x: st.x + lx * c + lz * s, z: st.z - lx * s + lz * c };
}

function toneFor(v: AgentView): ChibiTone {
  switch (v.state) {
    case "sleeping":
      return "dim";
    case "unknown":
      return "unknown";
    case "error":
      return "error";
    default:
      return "normal";
  }
}

export class Crowd {
  readonly group = new Group();
  private agents = new Map<string, Agent>();
  private ghosts = new Set<ChibiActor>();
  private nav: NavGrid | null = null;
  private layoutRef: QgLayout | null = null;
  private stations = new Map<string, Station>();
  private chairs = new Map<string, Group>();
  private links: LiveLink[] = [];
  /** Liens déjà honorés par une visite (une seule visite par lien). */
  private visited = new Set<string>();
  private pending = new Map<string, LiveLink[]>();
  private known = new Set<string>();
  private t = 0;
  private avatarMap = new Map<string, Avatar>();
  /** Anciens robots remplacés, qui rétrécissent avant d'être libérés. */
  private leaving: Array<{ actor: ChibiActor; k: number }> = [];

  constructor(
    private res: ResourceCache,
    /** Modèles chargés (partagés avec le moteur, qui les complète au fil des chargements). */
    private models: Map<ChibiKind, ChibiModel>,
    private opts: CrowdOpts,
    /** Demande le chargement d'un modèle absent ; le moteur rappelle sync() quand il est prêt. */
    private request: (kind: ChibiKind) => void = () => {},
  ) {}

  /** La marche est-elle permise (ni téléphone, ni mouvement réduit, et un clip de marche) ? */
  private canWalk(a?: Agent): boolean {
    return !this.opts.lite && !this.opts.reduced && !!this.nav && (!a || a.actor.has("walk"));
  }

  /** Assis quand il dort, si son modèle sait s'asseoir. */
  private sits(a: Agent): boolean {
    return a.view.state === "sleeping" && a.actor.has("sleep");
  }

  /** Modèle chargé pour un nouvel agent : le voulu, sinon un modèle déjà chargé en attendant (remplacé ensuite). */
  private modelFor(kind: ChibiKind): ChibiModel | null {
    const m = this.models.get(kind);
    if (m) return m;
    this.request(kind);
    return this.models.get("m02") ?? this.models.values().next().value ?? null;
  }

  private makeActor(v: AgentView, model: ChibiModel): ChibiActor {
    const accent = v.color;
    const actor = new ChibiActor(v.id, model, this.res, { shadows: this.opts.shadows, accent, light: this.opts.light });
    this.group.add(actor.root);
    return actor;
  }

  /** Remplace le robot d'un agent par un autre modèle, sur place : même position, même cap, même activité. */
  private swap(a: Agent, model: ChibiModel): void {
    const old = a.actor;
    const actor = this.makeActor(a.view, model);
    actor.root.position.copy(old.root.position);
    actor.root.rotation.y = a.yaw;
    a.actor = actor;
    a.clip = null;
    a.waving = false;
    // Le nouveau modèle ne sait pas marcher : il rentre directement à son poste.
    if ((a.mode === "walk" || a.mode === "pause") && !actor.has("walk")) {
      a.mode = "home";
      a.path = [];
      a.purpose = null;
      a.visit = null;
      this.placeHome(a, true);
    } else this.placeHome(a, false);
    if (this.opts.reduced) {
      old.dispose();
      a.pop = null;
      return;
    }
    old.hit.removeFromParent();
    this.leaving.push({ actor: old, k: 0 });
    a.pop = 0;
    actor.root.scale.setScalar(0.001);
  }

  setLayout(layout: QgLayout, chairs: Map<string, Group>): void {
    if (layout === this.layoutRef) {
      // Même disposition (décor reconstruit pour le thème) : seules les chaises changent d'objet.
      this.chairs = chairs;
      for (const a of this.agents.values()) {
        a.chair = this.chairs.get(a.id) ?? null;
        const k = a.chairK < 0 ? 1 : a.chairK;
        a.chairK = -1;
        this.setChair(a, k, true);
      }
      return;
    }
    this.layoutRef = layout;
    this.stations = new Map(layout.stations.map((s) => [s.agentId, s]));
    this.chairs = chairs;
    this.nav = new NavGrid(layout);
    for (const a of this.agents.values()) {
      a.station = this.stations.get(a.id) ?? null;
      a.chair = this.chairs.get(a.id) ?? null;
      a.chairK = -1;
      // Nouvelle disposition : chacun rejoint directement son poste.
      a.mode = "home";
      a.path = [];
      a.purpose = null;
      a.visit = null;
      a.hosting.clear();
      this.placeHome(a, true);
    }
  }

  sync(views: AgentView[], kindOf: KindOf): void {
    const seen = new Set<string>();
    for (const v of views) {
      seen.add(v.id);
      const kind = kindOf(v);
      let a = this.agents.get(v.id);
      if (a && a.actor.kind !== kind) {
        // Changement de modèle : remplacement en direct dès que le nouveau modèle est chargé.
        const m = this.models.get(kind);
        if (m) {
          a.view = v;
          this.swap(a, m);
        } else this.request(kind);
      }
      if (!a) {
        const model = this.modelFor(kind);
        if (!model) continue;
        const actor = this.makeActor(v, model);
        a = {
          id: v.id,
          actor,
          view: v,
          station: this.stations.get(v.id) ?? null,
          mode: "home",
          purpose: null,
          path: [],
          yaw: 0,
          visit: null,
          hosting: new Set(),
          pauseUntil: 0,
          nextStroll: this.t + 8 + hashSeed(v.id) * 22,
          brief: null,
          waving: false,
          chair: this.chairs.get(v.id) ?? null,
          chairK: -1,
          clip: null,
          pop: null,
        };
        this.agents.set(v.id, a);
        this.placeHome(a, true);
      }
      a.view = v;
      a.actor.setTone(toneFor(v));
      a.actor.setIndicator(v.state === "error" ? "error" : v.state === "unknown" ? "unknown" : v.state === "sleeping" ? "z" : null);
      a.actor.shake = v.state === "error" ? 1 : 0;
      // Un robot qui s'endort en route termine son trajet, puis s'assoit.
      if (v.state === "sleeping" && a.mode === "pause") this.goHome(a);
    }
    for (const [id, a] of this.agents) {
      if (seen.has(id)) continue;
      a.actor.dispose();
      this.agents.delete(id);
    }
    this.avatarMap = new Map([...this.agents].map(([id, a]) => [id, a.actor as Avatar]));
    if (this.opts.reduced) this.applyStatic();
  }

  avatars(): Map<string, Avatar> {
    return this.avatarMap;
  }

  setLinks(links: LiveLink[]): void {
    this.links = links;
    const live = new Set(links.map((l) => l.id));
    for (const l of links) {
      if (this.known.has(l.id)) continue;
      this.known.add(l.id);
      const from = this.agents.get(l.from);
      if (!from) continue;
      if (!l.to) {
        // Délégation : briefing du sous-agent (position calculée comme dans la couche des liens).
        if (from.station) {
          const p = toWorld({ ...from.station, x: from.actor.root.position.x, z: from.actor.root.position.z, rotY: from.station.rotY }, -0.98, 0.42);
          from.brief = { until: this.t + 3.8, x: p.x, z: p.z };
        }
        continue;
      }
      const list = this.pending.get(l.from) ?? [];
      list.push(l);
      this.pending.set(l.from, list);
    }
    for (const id of [...this.known]) if (!live.has(id)) this.known.delete(id);
    for (const [id, list] of this.pending) {
      const keep = list.filter((l) => live.has(l.id) && !this.visited.has(l.id));
      if (keep.length) this.pending.set(id, keep);
      else this.pending.delete(id);
    }
    // Visite dont le lien a disparu : on abrège la conversation.
    for (const a of this.agents.values()) if (a.visit && !live.has(a.visit.linkId)) a.visit.until = Math.min(a.visit.until, this.t + 0.8);
    for (const id of [...this.visited]) if (!live.has(id)) this.visited.delete(id);
    if (this.opts.reduced) this.applyStatic();
  }

  setReduced(reduced: boolean): void {
    this.opts.reduced = reduced;
    if (reduced) {
      for (const a of this.agents.values()) {
        a.mode = "home";
        a.path = [];
        a.visit = null;
        a.hosting.clear();
        this.placeHome(a, true);
      }
      this.applyStatic();
    } else for (const a of this.agents.values()) a.clip = null;
  }

  setTheme(light: boolean): void {
    this.opts.light = light;
  }

  /** « Tâche réussie » : petit salut (M02), ou geste de parole bref (M01). */
  startWave(id: string): void {
    const a = this.agents.get(id);
    if (!a || this.opts.reduced || a.mode !== "home" || a.view.state !== "idle") return;
    const clip: ClipName = a.actor.has("wave") ? "wave" : "talk";
    a.waving = true;
    a.clip = clip;
    a.actor.play(clip, {
      once: clip === "wave",
      fade: 0.25,
      onDone: () => {
        a.waving = false;
        a.clip = null;
      },
    });
    if (clip === "talk") window.setTimeout(() => ((a.waving = false), (a.clip = null)), 2600);
  }

  // -------------------------------------------------------------------------
  // Sous-agents (délégations) : mini robot M03 qui travaille à côté du parent
  // -------------------------------------------------------------------------

  ghost(parentId: string): GhostHandle | null {
    const parent = this.agents.get(parentId);
    if (!parent) return null;
    // Sous-agent : M03, ou le modèle du parent s'il est lui-même un « mini ».
    const kind: ChibiKind = MINI.has(parent.actor.kind) ? parent.actor.kind : "m03";
    const model = this.models.get(kind);
    if (!model) {
      this.request(kind);
      return null;
    }
    const accent = parent.view.color;
    const actor = new ChibiActor(`ghost:${parentId}`, model, this.res, { shadows: false, accent, light: this.opts.light });
    actor.hit.removeFromParent();
    actor.play("work", { fade: 0 });
    if (this.opts.reduced) actor.freeze("work");
    this.ghosts.add(actor);
    // Halo d'apparition à la couleur de la cellule (fondu par la couche des liens).
    const light = this.opts.light;
    const glow = light ? new Color(accent).multiplyScalar(0.75) : new Color(accent).lerp(new Color("#FFFFFF"), 0.2);
    const haloMat = new MeshBasicMaterial({ map: ringTexture(this.res), color: glow, transparent: true, opacity: 0, depthWrite: false, blending: light ? NormalBlending : AdditiveBlending });
    const halo = new Mesh(this.res.geometry("ghost-halo", () => new PlaneGeometry(1.3, 1.3)), haloMat);
    halo.rotation.x = -Math.PI / 2;
    halo.position.y = 0.02;
    halo.renderOrder = 2;
    actor.root.add(halo);
    return {
      group: actor.root,
      materials: [haloMat, ...actor.floorMaterials()],
      scale: 1,
      dispose: () => {
        this.ghosts.delete(actor);
        actor.dispose();
        haloMat.dispose();
      },
    };
  }

  // -------------------------------------------------------------------------
  // Placement
  // -------------------------------------------------------------------------

  private homeSpot(a: Agent): { p: P2; yaw: number } {
    const st = a.station;
    if (!st) return { p: { x: a.actor.root.position.x, z: a.actor.root.position.z }, yaw: a.yaw };
    return { p: toWorld(st, 0, this.sits(a) ? SIT_Z[st.seat] : STAND_Z[st.seat]), yaw: st.rotY };
  }

  private placeHome(a: Agent, snap: boolean): void {
    const { p, yaw } = this.homeSpot(a);
    if (snap) {
      a.actor.root.position.set(p.x, 0.02, p.z);
      a.yaw = yaw;
      a.actor.root.rotation.y = yaw;
    }
    this.setChair(a, this.sits(a) ? SIT_CHAIR : 1, true);
  }

  private setChair(a: Agent, k: number, snap: boolean, dt = 0): void {
    if (!a.chair || !a.station) return;
    const next = snap || a.chairK < 0 ? k : a.chairK + Math.sign(k - a.chairK) * Math.min(Math.abs(k - a.chairK), dt * 2.2);
    if (next === a.chairK) return;
    a.chairK = next;
    const back = CHAIR_BACK[a.station.seat];
    // Recul franc, puis légère rotation (chaise poussée de côté) au-delà de la mi-course.
    const turn = Math.max(0, (next - SIT_CHAIR) / (1 - SIT_CHAIR));
    a.chair.position.set(-0.12 * turn, 0, back * next);
    a.chair.rotation.y = 0.35 * turn;
  }

  /** Clip de l'état (au poste). */
  private stateClip(a: Agent): { clip: ClipName; timeScale: number } {
    switch (a.view.state) {
      case "working":
        return { clip: "work", timeScale: 0.95 + 0.1 * hashSeed(a.id + "w") };
      case "sleeping":
        return { clip: "sleep", timeScale: 1 };
      case "unknown":
        return { clip: "idle", timeScale: 0.45 };
      default:
        return { clip: "idle", timeScale: 0.9 + 0.2 * hashSeed(a.id + "i") };
    }
  }

  private play(a: Agent, clip: ClipName, timeScale = 1): void {
    if (a.clip === clip) {
      a.actor.setTimeScale(timeScale);
      return;
    }
    a.clip = clip;
    a.actor.play(clip, { timeScale });
  }

  /** Mouvement réduit : chacun à son poste, pose figée de son état, tourné vers son interlocuteur. */
  private applyStatic(): void {
    const face = this.facings();
    for (const a of this.agents.values()) {
      this.placeHome(a, true);
      const f = face.get(a.id);
      if (f !== undefined) {
        a.yaw = f;
        a.actor.root.rotation.y = f;
      }
      const talking = f !== undefined && a.view.state !== "sleeping";
      a.actor.freeze(talking ? "talk" : this.stateClip(a).clip);
      a.actor.staticOverlays();
    }
    for (const g of this.ghosts) g.freeze("work");
  }

  /** Lacets vers l'interlocuteur pour chaque robot pris dans un lien (mouvement réduit). */
  private facings(): Map<string, number> {
    const out = new Map<string, number>();
    for (const l of this.links) {
      const a = this.agents.get(l.from);
      if (!a) continue;
      const b = l.to ? this.agents.get(l.to) : undefined;
      if (b) {
        const pa = a.actor.root.position;
        const pb = b.actor.root.position;
        out.set(a.id, Math.atan2(pb.x - pa.x, pb.z - pa.z));
        out.set(b.id, Math.atan2(pa.x - pb.x, pa.z - pb.z));
      }
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // Déplacements
  // -------------------------------------------------------------------------

  private goTo(a: Agent, target: P2, purpose: Agent["purpose"]): boolean {
    if (!this.nav) return false;
    const from = { x: a.actor.root.position.x, z: a.actor.root.position.z };
    const path = this.nav.findPath(from, target);
    if (!path || !path.length) return false;
    let len = 0;
    let prev = from;
    for (const p of path) {
      len += Math.hypot(p.x - prev.x, p.z - prev.z);
      prev = p;
    }
    if (len > 40) return false;
    a.path = path;
    a.mode = "walk";
    a.purpose = purpose;
    return true;
  }

  private goHome(a: Agent): void {
    const { p } = this.homeSpot(a);
    a.visit = null;
    if (!this.canWalk(a) || !this.goTo(a, p, "return")) {
      a.mode = "home";
      a.purpose = null;
      a.path = [];
      this.placeHome(a, true);
    }
  }

  /** Lance une visite en attente si l'agent et son interlocuteur sont disponibles. */
  private tryVisit(a: Agent): boolean {
    const list = this.pending.get(a.id);
    if (!list?.length || !this.nav) return false;
    for (const l of list) {
      const b = l.to ? this.agents.get(l.to) : undefined;
      if (!b || !b.station || b.mode !== "home") continue;
      // Places d'approche libres autour du poste de B, la plus proche de A d'abord.
      const pa = a.actor.root.position;
      const spots = APPROACH[b.station.seat]
        .map((o) => toWorld(b.station!, o.x, o.z))
        .filter((p) => this.nav!.isFree(p.x, p.z) && ![...this.agents.values()].some((o) => o !== a && o.visit?.partner === b.id && o.path.length && Math.hypot(o.path[o.path.length - 1].x - p.x, o.path[o.path.length - 1].z - p.z) < 0.5))
        .sort((p, q) => Math.hypot(p.x - pa.x, p.z - pa.z) - Math.hypot(q.x - pa.x, q.z - pa.z));
      for (const s of spots) {
        if (this.goTo(a, s, "visit")) {
          a.visit = { linkId: l.id, partner: b.id, until: 0 };
          this.visited.add(l.id);
          this.pending.set(a.id, list.filter((x) => x !== l));
          return true;
        }
      }
      // Aucun passage : le faisceau seul suffira.
      this.visited.add(l.id);
    }
    this.pending.set(a.id, list.filter((l) => !this.visited.has(l.id)));
    return false;
  }

  private tryStroll(a: Agent): boolean {
    if (!this.nav || !a.station) return false;
    const zone = this.nav.zones.get(a.view.zone);
    const home = this.homeSpot(a).p;
    const r = hashSeed(a.id + Math.floor(this.t));
    for (let k = 0; k < 10; k++) {
      const ang = (r + k * 0.618) * Math.PI * 2;
      const d = 0.9 + ((r * 7 + k * 0.37) % 1) * 1.3;
      const p = { x: home.x + Math.sin(ang) * d, z: home.z + Math.cos(ang) * d };
      if (zone && (p.x < zone.minX || p.x > zone.maxX || p.z < zone.minZ || p.z > zone.maxZ)) continue;
      if (!this.nav.isFree(p.x, p.z)) continue;
      if (this.goTo(a, p, "stroll")) return true;
    }
    return false;
  }

  // -------------------------------------------------------------------------
  // Boucle
  // -------------------------------------------------------------------------

  update(dt: number, t: number): void {
    this.t = t;
    if (this.opts.reduced) return;
    // Hôtes : qui reçoit qui (visiteur arrivé).
    for (const a of this.agents.values()) a.hosting.clear();
    for (const a of this.agents.values()) if (a.mode === "visit" && a.visit) this.agents.get(a.visit.partner)?.hosting.add(a.id);
    const ghostParents = new Set(this.links.filter((l) => !l.to).map((l) => l.from));

    for (const a of this.agents.values()) {
      const pos = a.actor.root.position;
      let targetYaw = a.yaw;
      switch (a.mode) {
        case "home": {
          const { p, yaw } = this.homeSpot(a);
          // Glisse vers la place debout ou assise (quelques centimètres).
          const k = Math.min(1, dt * 3);
          pos.x += (p.x - pos.x) * k;
          pos.z += (p.z - pos.z) * k;
          targetYaw = yaw;
          this.setChair(a, this.sits(a) ? SIT_CHAIR : 1, false, dt);
          let clip = this.stateClip(a);
          if (a.hosting.size) {
            const v = this.agents.get([...a.hosting][0]);
            if (v) targetYaw = Math.atan2(v.actor.root.position.x - pos.x, v.actor.root.position.z - pos.z);
            if (a.view.state !== "sleeping") clip = { clip: "talk", timeScale: 1 };
          } else if (a.brief && t < a.brief.until && a.view.state !== "sleeping") {
            targetYaw = Math.atan2(a.brief.x - pos.x, a.brief.z - pos.z);
            clip = { clip: "talk", timeScale: 1.05 };
          } else if (a.brief) a.brief = null;
          if (!a.waving) this.play(a, clip.clip, clip.timeScale);
          // Regard qui se promène (disponible) : petite rotation de tête lente.
          a.actor.lookYaw = a.view.state === "idle" && !a.hosting.size ? 0.32 * Math.sin(t * 0.37 + a.actor.seed * 9) * Math.max(0, Math.sin(t * 0.13 + a.actor.seed * 5)) : 0;
          // Départs : visite d'abord, sinon promenade (disponible seulement).
          const free = this.canWalk(a) && !a.hosting.size && !ghostParents.has(a.id) && a.view.state !== "sleeping" && a.view.state !== "unknown" && !a.waving;
          if (free && this.tryVisit(a)) break;
          if (free && a.view.state === "idle" && t > a.nextStroll) {
            a.nextStroll = t + 16 + hashSeed(a.id + t.toFixed(0)) * 22;
            this.tryStroll(a);
          }
          break;
        }
        case "walk": {
          const next = a.path[0];
          if (!next) {
            this.arrive(a);
            break;
          }
          const dx = next.x - pos.x;
          const dz = next.z - pos.z;
          const d = Math.hypot(dx, dz);
          const spec = ROBOT_SPECS[a.actor.kind];
          const speed = spec.speed;
          this.setChair(a, 1, false, dt);
          a.actor.lookYaw = 0;
          if (d < 0.04) {
            a.path.shift();
            if (!a.path.length) this.arrive(a);
            break;
          }
          targetYaw = Math.atan2(dx, dz);
          // Démarre une fois à peu près orienté (pas de marche en crabe).
          const turn = Math.abs(wrap(targetYaw - a.yaw));
          const step = Math.min(d, speed * dt * (turn > 1.2 ? 0.25 : 1));
          pos.x += (dx / d) * step;
          pos.z += (dz / d) * step;
          this.play(a, "walk", speed / spec.walkNatural);
          break;
        }
        case "visit": {
          const b = a.visit ? this.agents.get(a.visit.partner) : undefined;
          if (!a.visit || !b) {
            this.goHome(a);
            break;
          }
          targetYaw = Math.atan2(b.actor.root.position.x - pos.x, b.actor.root.position.z - pos.z);
          this.play(a, "talk", 1);
          if (t >= a.visit.until) this.goHome(a);
          break;
        }
        case "pause": {
          this.play(a, a.actor.has("look") ? "look" : "idle", 0.8);
          a.actor.lookYaw = a.actor.has("look") ? 0 : 0.4 * Math.sin(t * 0.8 + a.actor.seed * 3);
          if (t >= a.pauseUntil || a.view.state !== "idle") this.goHome(a);
          break;
        }
      }
      // Rotation lissée.
      const dy = wrap(targetYaw - a.yaw);
      a.yaw = wrap(a.yaw + dy * Math.min(1, dt * (a.mode === "walk" ? 7 : 4)));
      a.actor.root.rotation.y = a.yaw;
      if (a.pop !== null) {
        // Le nouveau attend que l'ancien ait presque disparu, puis grandit avec un léger rebond.
        a.pop = Math.min(1, a.pop + dt / POP_IN);
        const u = Math.max(0, (a.pop * POP_IN - POP_OUT * 0.6) / (POP_IN - POP_OUT * 0.6));
        a.actor.root.scale.setScalar(Math.max(0.001, easeOutBack(u)));
        if (a.pop >= 1) {
          a.pop = null;
          a.actor.root.scale.setScalar(1);
        }
      }
      a.actor.update(dt, t);
    }
    for (const g of this.ghosts) g.update(dt, t);
    if (this.leaving.length) {
      for (const l of this.leaving) {
        l.k = Math.min(1, l.k + dt / POP_OUT);
        const s = 1 - l.k * l.k;
        const w = Math.max(0.001, s * (1 + 0.15 * l.k));
        l.actor.root.scale.set(w, Math.max(0.001, s), w);
        l.actor.update(dt, t);
        if (l.k >= 1) l.actor.dispose();
      }
      this.leaving = this.leaving.filter((l) => l.k < 1);
    }
  }

  /** Une transition de modèle est en cours (le moteur garde sa boucle, même en mouvement réduit). */
  busy(): boolean {
    if (this.leaving.length) return true;
    for (const a of this.agents.values()) if (a.pop !== null) return true;
    return false;
  }

  private arrive(a: Agent): void {
    a.path = [];
    switch (a.purpose) {
      case "visit":
        if (a.visit) {
          a.mode = "visit";
          a.visit.until = this.t + TALK_S;
          const live = this.links.some((l) => l.id === a.visit?.linkId);
          if (!live) a.visit.until = this.t + 1.2;
        } else this.goHome(a);
        break;
      case "stroll":
        a.mode = "pause";
        a.pauseUntil = this.t + (a.actor.has("look") ? Math.min(4, a.actor.clipDuration("look")) : 2.6 + hashSeed(a.id) * 1.6);
        break;
      default:
        a.mode = "home";
        a.purpose = null;
        a.clip = null;
    }
  }

  dispose(): void {
    this.leaving.forEach((l) => l.actor.dispose());
    this.leaving = [];
    this.agents.forEach((a) => a.actor.dispose());
    this.agents.clear();
    this.ghosts.forEach((g) => g.dispose());
    this.ghosts.clear();
    this.group.removeFromParent();
  }
}
