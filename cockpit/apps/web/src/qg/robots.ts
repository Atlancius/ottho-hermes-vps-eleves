// Robots du QG, construits en géométrie procédurale d'après le kit (apps/web/public/kit) :
// grande tête (40–50 % de la hauteur), corps compact, deux ailettes de messager latérales.
//
// Soft 3D (agents Hermes) : coque satinée, écran facial anthracite, yeux aqua émissifs, accents or champagne.
//   S01 tête ronde légèrement aplatie = maître (cercle de poitrine et ailettes en or champagne),
//   S02 tête rectangulaire arrondie = cadres et système, S03 tête sphérique = équipes et agents personnels.
//
// Les robots affichés sont les modèles chibi riggés (chibi.ts, crowd.ts) ; ces robots procéduraux
// ne servent que de repli si les modèles ne se chargent pas.

import {
  BoxGeometry,
  CapsuleGeometry,
  CircleGeometry,
  Color,
  CylinderGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  TorusGeometry,
  type BufferGeometry,
  type Material,
  type Object3D,
} from "three";
import type { AgentState } from "../types";
import { SOFT } from "./constants";
import { frontCapGeometry, roundedBoxGeometry, roundedPanelGeometry, wingletGeometry } from "./geometry";
import type { AgentView } from "./model";
import type { ResourceCache } from "./resources";
import { indicatorTexture, softFaceTextures } from "./textures";

export const ROBOT_HEIGHT = 1.36;
/** Les robots sont assis à leur poste : assise à 0,30, le corps est relevé d'autant. */
export const SEAT_LIFT = 0.1;
export const SEAT_HEIGHT = 0.3;

export type RobotRig = {
  id: string;
  key: string;
  state: AgentState;
  root: Group;
  pose: Group;
  torso: Object3D;
  torsoScaleY: number;
  head: Group;
  headY: number;
  headTiltX: number;
  armL: Group;
  armR: Group;
  armBaseX: number;
  armBaseZ: number;
  legL: Group;
  legR: Group;
  zSprite: Sprite | null;
  zMaterial: SpriteMaterial | null;
  hit: Mesh;
  /** Hauteur d'ancrage de l'étiquette de survol. */
  topY: number;
  phase: number;
  waveUntil: number;
  /** Lacet de tête vers un interlocuteur (lien vivant), null sinon. Posé par le moteur. */
  look: number | null;
};

type BuildOpts = { shadows: boolean };

// ---------------------------------------------------------------------------
// Matériaux (partagés via le cache)
// ---------------------------------------------------------------------------

const GREY = new Color("#8E8E93");

function tint(hex: string, dim: boolean): Color {
  const c = new Color(hex);
  if (dim) c.lerp(GREY, 0.62).multiplyScalar(0.78);
  return c;
}

function satin(res: ResourceCache, hex: string, dim: boolean): MeshStandardMaterial {
  return res.material(`satin:${hex}:${dim}`, () => new MeshStandardMaterial({ color: tint(hex, dim), roughness: 0.55, metalness: 0.05 }));
}

function gold(res: ResourceCache, dim: boolean): MeshStandardMaterial {
  // Or champagne satiné : métal discret, jamais chromé.
  return res.material(`gold:${dim}`, () => new MeshStandardMaterial({ color: tint(SOFT.gold, dim), roughness: 0.42, metalness: 0.3 }));
}

function joint(res: ResourceCache, dim: boolean): MeshStandardMaterial {
  return res.material(`joint:${dim}`, () => new MeshStandardMaterial({ color: tint(SOFT.joint, dim), roughness: 0.6, metalness: 0.05 }));
}

function softScreenMat(res: ResourceCache, state: AgentState): MeshStandardMaterial {
  return res.material(`soft-screen:${state}`, () => {
    const { map, emissive } = softFaceTextures(res, state);
    const intensity = state === "sleeping" ? 0 : state === "unknown" ? 0.7 : state === "idle" ? 0.95 : 1.15;
    return new MeshStandardMaterial({ map, emissiveMap: emissive, emissive: new Color("#ffffff"), emissiveIntensity: intensity, roughness: 0.32, metalness: 0.08, alphaTest: 0.5 });
  });
}

function hitMat(res: ResourceCache): MeshBasicMaterial {
  return res.material("hit", () => new MeshBasicMaterial({ visible: false }));
}

// ---------------------------------------------------------------------------
// Géométries (partagées)
// ---------------------------------------------------------------------------

function sphere(res: ResourceCache): SphereGeometry {
  return res.geometry("sphere", () => new SphereGeometry(1, res.seg(32), res.seg(24)));
}
function capsule(res: ResourceCache, r: number, len: number): CapsuleGeometry {
  return res.geometry(`capsule:${r}:${len}`, () => new CapsuleGeometry(r, len, res.seg(6), res.seg(16)));
}
function cylinder(res: ResourceCache, r: number, h: number): CylinderGeometry {
  return res.geometry(`cyl:${r}:${h}`, () => new CylinderGeometry(r, r, h, res.seg(24)));
}
function torus(res: ResourceCache, r: number, tube: number): TorusGeometry {
  return res.geometry(`torus:${r}:${tube}`, () => new TorusGeometry(r, tube, res.seg(10), res.seg(32)));
}
function rbox(res: ResourceCache, w: number, h: number, d: number, r: number): BufferGeometry {
  return res.geometry(`rbox:${w}:${h}:${d}:${r}`, () => roundedBoxGeometry(w, h, d, r, res.lite ? 2 : 4));
}
function panel(res: ResourceCache, w: number, h: number, r: number): BufferGeometry {
  return res.geometry(`panel:${w}:${h}:${r}`, () => roundedPanelGeometry(w, h, r, res.lite ? 4 : 8));
}
function cap(res: ResourceCache, r: number, phi: number, theta: number, center: number): BufferGeometry {
  return res.geometry(`cap:${r}:${phi}:${theta}:${center}`, () => frontCapGeometry(r, phi, theta, res.seg(32), res.seg(20), center));
}
function winglet(res: ResourceCache, size: number, thick: number): BufferGeometry {
  return res.geometry(`wing:${size}:${thick}`, () => wingletGeometry(size, thick, res.lite ? 4 : 8));
}

function mesh(g: BufferGeometry, m: Material, opts: BuildOpts, parent: Object3D, x = 0, y = 0, z = 0): Mesh {
  const o = new Mesh(g, m);
  o.position.set(x, y, z);
  o.castShadow = opts.shadows;
  o.receiveShadow = opts.shadows;
  parent.add(o);
  return o;
}

// ---------------------------------------------------------------------------
// Construction
// ---------------------------------------------------------------------------

type Skeleton = Pick<RobotRig, "root" | "pose" | "head" | "armL" | "armR" | "legL" | "legR">;

function skeleton(): Skeleton {
  const root = new Group();
  const pose = new Group();
  root.add(pose);
  const head = new Group();
  head.position.y = 0.8;
  pose.add(head);
  const mk = (x: number, y: number) => {
    const g = new Group();
    g.position.set(x, y, 0);
    pose.add(g);
    return g;
  };
  return { root, pose, head, armL: mk(-0.255, 0.62), armR: mk(0.255, 0.62), legL: mk(-0.12, 0.27), legR: mk(0.12, 0.27) };
}

function buildSoft(v: AgentView, res: ResourceCache, opts: BuildOpts, sk: Skeleton): { torso: Object3D; top: number } {
  const dim = v.state === "sleeping";
  const shell = satin(res, v.color, dim);
  const accent = gold(res, dim);
  const dark = joint(res, dim);
  const master = v.variant === "s01";
  const s = sphere(res);

  // Jambes courtes, genouillère or, pied arrondi.
  for (const leg of [sk.legL, sk.legR]) {
    mesh(s, dark, opts, leg).scale.setScalar(0.068);
    mesh(capsule(res, 0.064, 0.08), shell, opts, leg, 0, -0.1, 0);
    mesh(torus(res, 0.066, 0.013), accent, opts, leg, 0, -0.135, 0).rotation.x = Math.PI / 2;
    mesh(s, shell, opts, leg, 0, -0.2, 0.025).scale.set(0.1, 0.072, 0.13);
  }

  // Corps compact.
  const torso = mesh(s, shell, opts, sk.pose, 0, 0.49, 0);
  torso.scale.set(0.25, 0.27, 0.22);
  // Cercle de poitrine : or champagne pour le maître, anthracite sinon ; cœur aqua discret.
  const chestRing = mesh(torus(res, 0.06, 0.014), master ? accent : dark, opts, sk.pose, 0, 0.56, 0.213);
  chestRing.rotation.x = -0.25;
  const coreMat = res.material(`soft-core:${dim}`, () => new MeshStandardMaterial({ color: tint("#BFEFEC", dim), emissive: tint(SOFT.eye, dim), emissiveIntensity: dim ? 0.05 : 0.45, roughness: 0.4 }));
  const core = mesh(res.geometry("disc", () => new CircleGeometry(0.052, res.seg(24))), coreMat, opts, sk.pose, 0, 0.56, 0.217);
  core.rotation.x = -0.25;
  mesh(cylinder(res, 0.075, 0.08), dark, opts, sk.pose, 0, 0.78, 0);

  // Bras : épaule articulée, bras de coque, bracelet or, main anthracite.
  for (const [arm, side] of [[sk.armL, -1], [sk.armR, 1]] as const) {
    mesh(s, dark, opts, arm).scale.setScalar(0.062);
    mesh(capsule(res, 0.06, 0.09), shell, opts, arm, 0, -0.1, 0);
    mesh(torus(res, 0.058, 0.012), accent, opts, arm, 0, -0.18, 0).rotation.x = Math.PI / 2;
    mesh(s, dark, opts, arm, side * 0.005, -0.235, 0.01).scale.set(0.058, 0.052, 0.064);
  }

  // Tête.
  const headMesh = new Group();
  headMesh.position.y = 0.27;
  sk.head.add(headMesh);
  const screen = softScreenMat(res, v.state);
  let halfW: number;
  let top: number;
  if (v.variant === "s02") {
    mesh(rbox(res, 0.72, 0.6, 0.6, 0.15), shell, opts, headMesh);
    mesh(panel(res, 0.5, 0.4, 0.13), screen, opts, headMesh, 0, -0.01, 0.302);
    halfW = 0.36;
    top = 0.3;
  } else {
    const r = v.variant === "s01" ? 0.34 : 0.33;
    const shellMesh = mesh(s, shell, opts, headMesh);
    if (v.variant === "s01") shellMesh.scale.set(r, r * 0.86, r * 0.94);
    else shellMesh.scale.setScalar(r);
    // Visière : calotte d'une sphère unité, mise à l'échelle avec la coque.
    const visor = mesh(cap(res, 1.012, v.variant === "s01" ? 1.85 : 1.9, 1.3, Math.PI / 2 + 0.1), screen, opts, shellMesh);
    visor.castShadow = false;
    halfW = r;
    top = v.variant === "s01" ? r * 0.86 : r;
  }
  // Oreillettes : bague or, cœur anthracite ; ailettes de messager au-dessus.
  const wingMat = master ? accent : satin(res, SOFT.ivory, dim);
  for (const side of [-1, 1]) {
    const pod = mesh(cylinder(res, 0.07, 0.05), dark, opts, headMesh, side * (halfW - 0.005), 0, -0.01);
    pod.rotation.z = Math.PI / 2;
    const ring = mesh(torus(res, 0.068, 0.016), accent, opts, headMesh, side * (halfW + 0.012), 0, -0.01);
    ring.rotation.y = Math.PI / 2;
    const wing = mesh(winglet(res, 0.24, 0.026), wingMat, opts, headMesh, side * (halfW + 0.025), 0.07, -0.02);
    wing.rotation.z = -side * 0.38;
  }
  return { torso, top: 0.8 + 0.27 + top };
}

function hitBox(v: AgentView, res: ResourceCache, parent: Group): Mesh {
  // Zone de clic invisible (plus fiable que les petites pièces).
  const hitH = ROBOT_HEIGHT + SEAT_LIFT + 0.15;
  const hit = new Mesh(res.geometry("hitbox", () => new BoxGeometry(0.95, hitH, 0.95)), hitMat(res));
  hit.position.y = hitH / 2;
  hit.userData.agentId = v.id;
  parent.add(hit);
  return hit;
}

export function buildRobot(v: AgentView, key: string, res: ResourceCache, opts: BuildOpts): RobotRig {
  const sk = skeleton();
  const { torso, top } = buildSoft(v, res, opts, sk);

  const hit = hitBox(v, res, sk.root);

  let zSprite: Sprite | null = null;
  let zMaterial: SpriteMaterial | null = null;
  if (v.state === "sleeping") {
    // Matériau propre au robot : son opacité varie avec l'animation (libéré avec le robot).
    zMaterial = new SpriteMaterial({ map: indicatorTexture(res, "z"), transparent: true, depthWrite: false });
    zSprite = new Sprite(zMaterial);
    zSprite.scale.setScalar(0.24);
    zSprite.position.set(0.28, top + 0.08, 0.05);
    sk.pose.add(zSprite);
  }

  const rig: RobotRig = {
    id: v.id,
    key,
    state: v.state,
    ...sk,
    torso,
    torsoScaleY: torso.scale.y,
    headY: sk.head.position.y,
    headTiltX: 0,
    armBaseX: 0,
    armBaseZ: 0.2,
    zSprite,
    zMaterial,
    hit,
    topY: top,
    phase: (hashPhase(v.id) % 628) / 100,
    waveUntil: 0,
    look: null,
  };
  applyBasePose(rig);
  return rig;
}

function hashPhase(s: string): number {
  let h = 7;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** Pose statique de l'état (utilisée telle quelle si prefers-reduced-motion). Toujours assis à son poste. */
export function applyBasePose(r: RobotRig): void {
  r.pose.position.set(0, SEAT_LIFT, 0);
  r.head.rotation.set(0, 0, 0);
  r.head.position.y = r.headY;
  r.torso.scale.y = r.torsoScaleY;
  // Assis : cuisses à l'horizontale, pieds qui pendent sous le bureau.
  r.legL.rotation.set(-1.45, 0, 0.04);
  r.legR.rotation.set(-1.45, 0, -0.04);
  switch (r.state) {
    case "working":
      // Mains sur le bureau.
      r.armBaseX = -0.95;
      r.armBaseZ = 0.12;
      r.headTiltX = 0.08;
      break;
    case "sleeping":
      // Endormi sur sa chaise : tête penchée, bras ballants.
      r.armBaseX = -0.15;
      r.armBaseZ = 0.1;
      r.headTiltX = 0.36;
      break;
    case "error":
      // Tête basse.
      r.armBaseX = -0.1;
      r.armBaseZ = 0.06;
      r.headTiltX = 0.42;
      break;
    default:
      // Disponible ou inconnu : mains posées sur les genoux.
      r.armBaseX = -0.45;
      r.armBaseZ = 0.14;
      r.headTiltX = 0;
  }
  r.head.rotation.x = r.headTiltX;
  r.armL.rotation.set(r.armBaseX, 0, -r.armBaseZ);
  r.armR.rotation.set(r.armBaseX, 0, r.armBaseZ);
  if (r.zSprite && r.zMaterial) {
    r.zMaterial.opacity = 0.9;
    r.zSprite.position.y = r.topY + 0.08;
  }
}

/** Animation d'état. t en secondes, now en ms (horloge murale, pour le salut). */
function animateOverlays(r: RobotRig, t: number): void {
  const p = r.phase;
  if (r.zSprite && r.zMaterial) {
    const u = (t * 0.32 + p) % 1;
    r.zSprite.position.y = r.topY - 0.03 + u * 0.38;
    r.zSprite.position.x = 0.26 + 0.06 * Math.sin(u * Math.PI * 2);
    r.zSprite.scale.setScalar(0.16 + 0.14 * u);
    r.zMaterial.opacity = Math.min(1, (1 - u) * 1.6);
  }
}

export function animateRig(r: RobotRig, t: number, now: number): void {
  const p = r.phase;
  if (r.look !== null && r.state !== "sleeping" && r.state !== "unknown") {
    // En dialogue (lien vivant) : tête vers l'interlocuteur, mains au travail.
    r.head.rotation.y = r.look + 0.08 * Math.sin(t * 1.4 + p);
    r.armL.rotation.x = -0.95 + 0.12 * Math.sin(t * 8.5 + p);
    r.armR.rotation.x = -0.95 + 0.12 * Math.sin(t * 8.5 + p + Math.PI);
    animateOverlays(r, t);
    return;
  }
  switch (r.state) {
    case "working": {
      // Travaille à son poste : bras qui tapotent, tête qui balaie l'écran.
      r.head.rotation.y = 0.13 * Math.sin(t * 1.1 + p);
      r.head.rotation.x = r.headTiltX + 0.035 * Math.sin(t * 2.3 + p);
      r.armL.rotation.x = r.armBaseX + 0.12 * Math.sin(t * 8.5 + p);
      r.armR.rotation.x = r.armBaseX + 0.12 * Math.sin(t * 8.5 + p + Math.PI);
      r.pose.position.y = SEAT_LIFT + 0.006 * Math.abs(Math.sin(t * 4.2 + p));
      break;
    }
    case "idle": {
      // Respiration lente.
      const b = Math.sin(t * 1.25 + p);
      r.torso.scale.y = r.torsoScaleY * (1 + 0.022 * b);
      r.head.position.y = r.headY + 0.007 * b;
      if (now < r.waveUntil) {
        r.armR.rotation.set(0, 0, 2.45 + 0.28 * Math.sin(t * 11));
      } else if (r.waveUntil !== 0) {
        r.waveUntil = 0;
        r.armR.rotation.set(r.armBaseX, 0, r.armBaseZ);
      }
      break;
    }
    case "sleeping": {
      const b = Math.sin(t * 0.8 + p);
      r.torso.scale.y = r.torsoScaleY * (1 + 0.015 * b);
      r.head.rotation.x = r.headTiltX + 0.02 * b;
      if (r.zSprite && r.zMaterial) {
        const u = (t * 0.32 + p) % 1;
        r.zSprite.position.y = r.topY + 0.05 + u * 0.38;
        r.zSprite.position.x = 0.26 + 0.06 * Math.sin(u * Math.PI * 2);
        r.zSprite.scale.setScalar(0.16 + 0.14 * u);
        r.zMaterial.opacity = Math.min(1, (1 - u) * 1.6);
      }
      break;
    }
    case "error": {
      r.head.rotation.z = 0.03 * Math.sin(t * 0.9 + p);
      break;
    }
    case "unknown":
      // Aucune animation : on ne sait pas.
      break;
  }
}

export function startWave(r: RobotRig, now: number): void {
  if (r.state === "idle") r.waveUntil = now + 2600;
}

/** Libère ce qui appartient en propre au robot (les ressources partagées restent dans le cache). */
export function disposeRig(r: RobotRig): void {
  r.root.removeFromParent();
  r.zMaterial?.dispose();
}
