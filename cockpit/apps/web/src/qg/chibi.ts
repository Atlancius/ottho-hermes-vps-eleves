// Robots du QG : neuf modèles riggés et animés (image → 3D Meshy ou Tripo, squelette Meshy de 24 os,
// clips fusionnés dans un seul GLB par robot, public/models/<id>.glb). Registre ci-dessous (ROBOT_SPECS) :
// hauteur, vitesse, clips présents. Le choix du modèle d'un agent vient de appearance.ts (store partagé).
//
//   manga     m01 ivoire / orange, m02 prune / menthe, m03 mini corail (≈ 2/3, clips work et talk seulement)
//   classique s01 ivoire / or, s02 corail, s03 turquoise, f01 feutrine sauge, f02 feutrine orange, f03 feutrine lilas
//
// Un clip absent est remplacé par son repli (CLIP_FALLBACK : wave → talk → idle…), puis par la pose du kit
// et une respiration procédurale. Chargement à la demande (cache de module), puis SkeletonUtils.clone par agent :
// géométrie, texture et matériaux partagés ; squelette et AnimationMixer propres à chaque robot.
//
// Rendu manga : matériau non éclairé qui garde la texture peinte du modèle, ombrage en aplats (3 niveaux,
// lumière douce venant du haut, indépendante du thème) et contour sombre par coque inversée (graphite du kit).

import {
  AnimationMixer,
  BackSide,
  Bone,
  Box3,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  LoopOnce,
  LoopRepeat,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Quaternion,
  SkinnedMesh,
  Sprite,
  SpriteMaterial,
  Vector3,
  type AnimationAction,
  type AnimationClip,
  type Material,
  type Object3D,
  type Texture,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { ROBOT_MODEL_IDS, type RobotModel } from "../appearance";
import type { ResourceCache } from "./resources";
import { indicatorTexture, radialTexture, ringTexture } from "./textures";

export type ChibiKind = RobotModel;
export type ClipName = "idle" | "look" | "walk" | "talk" | "work" | "sleep" | "wave";
export type ChibiTone = "normal" | "dim" | "unknown" | "error";

export const CHIBI_KINDS: ChibiKind[] = [...ROBOT_MODEL_IDS];

export type RobotSpec = {
  /** Hauteur affichée (sans les ailettes), en mètres de scène. */
  height: number;
  /** Vitesse de marche (m/s). */
  speed: number;
  /** Vitesse « naturelle » du clip de marche à cette taille (pieds qui ne glissent pas). */
  walkNatural: number;
  /** Clips présents dans le GLB (les autres passent par CLIP_FALLBACK). */
  clips: ClipName[];
};

const FULL: ClipName[] = ["idle", "walk", "talk", "work", "sleep", "wave"];
/** Marche sur place Meshy (Casual_Walk_inplace) : vitesse naturelle ≈ 0,73 × hauteur. */
function spec(height: number, clips: ClipName[] = FULL): RobotSpec {
  return { height, speed: +(height * 0.69).toFixed(3), walkNatural: +(height * 0.73).toFixed(3), clips };
}

export const ROBOT_SPECS: Record<ChibiKind, RobotSpec> = {
  m01: { height: 1.3, speed: 0.9, walkNatural: 0.95, clips: ["idle", "look", "walk", "talk", "work", "sleep"] },
  m02: { height: 1.22, speed: 0.86, walkNatural: 0.9, clips: FULL },
  m03: { height: 0.84, speed: 0.62, walkNatural: 0.62, clips: ["work", "talk"] },
  s01: spec(1.24),
  s02: spec(1.16),
  // Pose source main sous le menton : bras droit figé dans cette pose (pas de clip de salut).
  s03: spec(1.2, ["idle", "walk", "talk", "work", "sleep"]),
  f01: spec(1.26),
  f02: spec(1.24),
  f03: spec(1.22),
};

/** Replis d'un clip absent, dans l'ordre (aucun : pose du kit + respiration). */
export const CLIP_FALLBACK: Record<ClipName, ClipName[]> = {
  idle: [],
  look: ["idle"],
  walk: [],
  talk: ["idle"],
  work: ["idle"],
  sleep: ["idle"],
  wave: ["talk", "idle"],
};

/** Graphite du kit : contours et articulations. */
const INK = "#2B2632";
const OUTLINE_WORLD = 0.012;

export type ChibiModel = {
  kind: ChibiKind;
  scene: Group;
  clips: Map<ClipName, AnimationClip>;
  /** Hauteur du modèle brut (pose de repos), avant mise à l'échelle. */
  nativeHeight: number;
  /** Hauteur dans l'espace du maillage après skinning : sert à l'épaisseur du contour. */
  localHeight: number;
  texture: Texture | null;
  /** Géométrie du contour : mêmes sommets et poids, normales lissées (pas de déchirure aux arêtes vives). */
  outlineGeometry: BufferGeometry;
};

/** Normales moyennées par position : la coque du contour reste fermée aux coutures et arêtes vives. */
function smoothOutlineGeometry(src: BufferGeometry): BufferGeometry {
  const pos = src.getAttribute("position");
  const nrm = src.getAttribute("normal");
  const g = new BufferGeometry();
  for (const [name, attr] of Object.entries(src.attributes)) if (name !== "normal") g.setAttribute(name, attr);
  if (src.index) g.setIndex(src.index);
  if (!nrm) {
    g.computeVertexNormals();
    return g;
  }
  const acc = new Map<string, [number, number, number]>();
  const keys: string[] = new Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const k = `${Math.round(pos.getX(i) * 2000)},${Math.round(pos.getY(i) * 2000)},${Math.round(pos.getZ(i) * 2000)}`;
    keys[i] = k;
    const a = acc.get(k) ?? [0, 0, 0];
    a[0] += nrm.getX(i);
    a[1] += nrm.getY(i);
    a[2] += nrm.getZ(i);
    acc.set(k, a);
  }
  const out = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const a = acc.get(keys[i]) ?? [0, 1, 0];
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    out[i * 3] = a[0] / l;
    out[i * 3 + 1] = a[1] / l;
    out[i * 3 + 2] = a[2] / l;
  }
  g.setAttribute("normal", new BufferAttribute(out, 3));
  return g;
}

// ---------------------------------------------------------------------------
// Chargement (un seul par modèle, progression en octets)
// ---------------------------------------------------------------------------

const cache = new Map<ChibiKind, Promise<ChibiModel | null>>();
let loader: GLTFLoader | null = null;

export function chibiUrl(kind: ChibiKind): string {
  return `${import.meta.env.BASE_URL}models/${kind}.glb`;
}

function load(kind: ChibiKind, onProgress?: (p: number) => void): Promise<ChibiModel | null> {
  if (!loader) {
    loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
  }
  const l = loader;
  return new Promise((resolve) => {
    l.load(
      chibiUrl(kind),
      (gltf) => {
        try {
          const scene = gltf.scene;
          scene.updateMatrixWorld(true);
          let skinned: SkinnedMesh | null = null;
          scene.traverse((o) => {
            if (!skinned && (o as SkinnedMesh).isSkinnedMesh) skinned = o as SkinnedMesh;
          });
          const mesh = skinned as SkinnedMesh | null;
          if (!mesh) throw new Error("maillage riggé absent");
          const box = new Box3().setFromObject(scene, true);
          const nativeHeight = box.max.y - box.min.y || 1;
          // Espace du maillage après skinning (celui où le contour est gonflé) : la géométrie quantifiée
          // est remise à l'échelle par les matrices de liaison, d'où ce calcul depuis l'échelle monde du maillage.
          const ws = mesh.getWorldScale(new Vector3()).y || 1;
          const localHeight = nativeHeight / ws;
          const src = mesh.material as Material & { map?: Texture | null };
          const texture = src.map ?? null;
          const clips = new Map<ClipName, AnimationClip>();
          for (const c of gltf.animations) clips.set(c.name as ClipName, c);
          if (import.meta.env.DEV) {
            const want = ROBOT_SPECS[kind].clips;
            if (want.length !== clips.size || want.some((c) => !clips.has(c))) console.warn(`QG : clips de ${kind} différents du registre`, [...clips.keys()], want);
          }
          onProgress?.(1);
          resolve({ kind, scene, clips, nativeHeight, localHeight, texture, outlineGeometry: smoothOutlineGeometry(mesh.geometry) });
        } catch (e) {
          console.warn(`QG : modèle ${kind} illisible, robot procédural utilisé.`, e);
          onProgress?.(1);
          resolve(null);
        }
      },
      (ev) => {
        if (ev.lengthComputable && ev.total > 0) onProgress?.(Math.min(0.99, ev.loaded / ev.total));
      },
      (e) => {
        console.warn(`QG : modèle ${kind} indisponible, robot procédural utilisé.`, e);
        onProgress?.(1);
        resolve(null);
      },
    );
  });
}

/** Charge (une fois) un modèle chibi. Null en cas d'échec (le QG garde alors les robots procéduraux). */
export function loadChibi(kind: ChibiKind, onProgress?: (p: number) => void): Promise<ChibiModel | null> {
  let p = cache.get(kind);
  if (!p) {
    p = load(kind, onProgress);
    cache.set(kind, p);
    void p.then((m) => {
      if (!m) cache.delete(kind);
    });
  } else if (onProgress) void p.then(() => onProgress(1));
  return p;
}

/** Libère la mémoire GPU des modèles (ils restent en mémoire et se rechargent sur le GPU au besoin). */
export function releaseChibiGpu(): void {
  cache.forEach((p) =>
    void p.then((m) => {
      if (!m) return;
      m.texture?.dispose();
      m.outlineGeometry.dispose();
      m.scene.traverse((o) => {
        const mesh = o as Mesh;
        if (mesh.isMesh) {
          mesh.geometry.dispose();
          (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach((x) => x.dispose());
        }
      });
    }),
  );
}

// ---------------------------------------------------------------------------
// Matériaux manga : aplats + contour
// ---------------------------------------------------------------------------

/** Uniformes communs à tous les robots : direction de la lumière (monde), luminosité du thème, horloge. */
export const CEL_UNIFORMS = {
  uQgLight: { value: new Vector3(0.32, 1, 0.42).normalize() },
  uQgBright: { value: 1 },
  uQgTime: { value: 0 },
};

const TONES: Record<ChibiTone, { desat: number; dim: number; veil: number }> = {
  normal: { desat: 0, dim: 1, veil: 0 },
  dim: { desat: 0.45, dim: 0.88, veil: 0 },
  unknown: { desat: 0.82, dim: 0.86, veil: 0 },
  error: { desat: 0.1, dim: 1, veil: 0.32 },
};

const CEL_VERT_HEAD = /* glsl */ `
varying vec3 vQgN;
`;
const CEL_VERT = /* glsl */ `
#include <skinning_vertex>
#if defined( USE_SKINNING )
  vQgN = normalize(mat3(modelMatrix) * objectNormal);
#else
  vQgN = normalize(mat3(modelMatrix) * normal);
#endif
`;
const CEL_FRAG_HEAD = /* glsl */ `
varying vec3 vQgN;
uniform vec3 uQgLight;
uniform float uQgBright;
uniform float uQgTime;
uniform vec3 uQgTone;
`;
const CEL_FRAG = /* glsl */ `
#include <map_fragment>
{
  vec3 qn = normalize(vQgN);
  float d = dot(qn, uQgLight);
  float w = fwidth(d) * 1.2 + 0.015;
  // Trois niveaux de valeur : ombre propre, demi-teinte, lumière (bords lissés d'un pixel).
  float lit = mix(0.74, 0.9, smoothstep(-0.18 - w, -0.18 + w, d));
  lit = mix(lit, 1.03, smoothstep(0.38 - w, 0.38 + w, d));
  // Léger rebond froid par dessous, pour détacher les volumes sombres.
  lit += 0.05 * smoothstep(0.2, 0.8, -qn.y);
  vec3 c = diffuseColor.rgb * lit * uQgBright * uQgTone.y;
  float g = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(c, vec3(g), uQgTone.x);
  float veil = uQgTone.z * (0.75 + 0.25 * sin(uQgTime * 3.2));
  c = mix(c, vec3(g * 1.1 + 0.08, g * 0.32, g * 0.3), veil);
  diffuseColor.rgb = c;
}
`;

function celMaterial(res: ResourceCache, model: ChibiModel, tone: ChibiTone): MeshBasicMaterial {
  return res.material(`chibi-cel:${model.kind}:${tone}`, () => {
    const t = TONES[tone];
    const m = new MeshBasicMaterial({ map: model.texture, color: new Color("#ffffff") });
    m.toneMapped = false;
    const toneU = { value: new Vector3(t.desat, t.dim, t.veil) };
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uQgLight = CEL_UNIFORMS.uQgLight;
      shader.uniforms.uQgBright = CEL_UNIFORMS.uQgBright;
      shader.uniforms.uQgTime = CEL_UNIFORMS.uQgTime;
      shader.uniforms.uQgTone = toneU;
      shader.vertexShader = CEL_VERT_HEAD + shader.vertexShader.replace("#include <skinning_vertex>", CEL_VERT);
      shader.fragmentShader = CEL_FRAG_HEAD + shader.fragmentShader.replace("#include <map_fragment>", CEL_FRAG);
    };
    m.customProgramCacheKey = () => "qg-chibi-cel-1";
    return m;
  });
}

function outlineMaterial(res: ResourceCache, model: ChibiModel, tone: ChibiTone): MeshBasicMaterial {
  return res.material(`chibi-ink:${model.kind}:${tone === "unknown" || tone === "dim" ? "soft" : "ink"}`, () => {
    const ink = new Color(INK);
    if (tone === "unknown" || tone === "dim") ink.lerp(new Color("#55525C"), 0.5);
    const m = new MeshBasicMaterial({ color: ink, side: BackSide });
    m.toneMapped = false;
    // Épaisseur en unités locales du maillage : constante à l'écran quelle que soit la taille du robot.
    const scale = ROBOT_SPECS[model.kind].height / model.localHeight;
    const thick = { value: OUTLINE_WORLD / scale };
    m.userData.ink = thick;
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uQgInk = thick;
      shader.vertexShader = "uniform float uQgInk;\n" + shader.vertexShader.replace("#include <skinning_vertex>", "#include <skinning_vertex>\n#if defined( USE_SKINNING )\n  transformed += normalize(objectNormal) * uQgInk;\n#endif");
    };
    m.customProgramCacheKey = () => "qg-chibi-ink-1";
    return m;
  });
}

// ---------------------------------------------------------------------------
// Robot animé
// ---------------------------------------------------------------------------

export type ChibiOpts = {
  shadows: boolean;
  /** Couleur d'accent (cellule) : anneau au sol. */
  accent: string;
  light: boolean;
};

const _q = new Quaternion();
const _qp = new Quaternion();
const _v = new Vector3();
const _axis = new Vector3();
const UP = new Vector3(0, 1, 0);

/** Graine stable par identifiant (phases, rythmes). */
export function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

/**
 * Un robot chibi : clone du modèle, AnimationMixer propre, fondus enchaînés entre clips,
 * retouches procédurales légères (tête qui secoue, regard, respiration) par-dessus les clips.
 */
export class ChibiActor {
  readonly root = new Group();
  /** Modèle mis à l'échelle (enfant de root) : seul lui porte le squelette. */
  readonly body = new Group();
  readonly hit: Mesh;
  readonly kind: ChibiKind;
  readonly height: number;
  private mixer: AnimationMixer;
  private actions = new Map<ClipName, AnimationAction>();
  private current: AnimationAction | null = null;
  currentClip: ClipName | null = null;
  private mesh: SkinnedMesh | null = null;
  private outline: SkinnedMesh | null = null;
  private head: Bone | null = null;
  private headEnd: Bone | null = null;
  private chest: Bone | null = null;
  private ring: Mesh;
  private ringMat: MeshBasicMaterial;
  private shadowMat: MeshBasicMaterial;
  private indicator: Sprite | null = null;
  private zSprite: Sprite | null = null;
  private zMat: SpriteMaterial | null = null;
  private tone: ChibiTone = "normal";
  readonly seed: number;
  /** Hauteur courante du sommet de la tête au-dessus des pieds (suivie à chaque image). */
  headHeight: number;
  /** Retouches procédurales (posées par le comportement) : 0..1. */
  shake = 0;
  lookYaw = 0;
  breathe = 0;
  private onceDone: (() => void) | null = null;
  private model: ChibiModel;
  /** Pose de repos des os retouchés : restaurée avant chaque mise à jour (les retouches ne s'accumulent pas). */
  private rest: Array<[Bone, Quaternion]> = [];

  constructor(
    readonly id: string,
    model: ChibiModel,
    private res: ResourceCache,
    opts: ChibiOpts,
  ) {
    this.kind = model.kind;
    this.height = ROBOT_SPECS[model.kind].height;
    this.headHeight = this.height;
    this.seed = hashSeed(id);
    const inst = cloneSkinned(model.scene) as Group;
    const s = this.height / model.nativeHeight;
    this.body.scale.setScalar(s);
    this.body.add(inst);
    this.root.add(this.body);

    inst.traverse((o) => {
      const sk = o as SkinnedMesh;
      if (sk.isSkinnedMesh && !this.mesh) this.mesh = sk;
      const b = o as Bone;
      if (b.isBone) {
        if (b.name === "Head") this.head = b;
        else if (b.name === "head_end") this.headEnd = b;
        else if (b.name === "Spine02") this.chest = b;
      }
    });
    if (this.mesh) {
      const m = this.mesh;
      m.frustumCulled = false;
      m.castShadow = opts.shadows;
      m.receiveShadow = false;
      m.material = celMaterial(res, model, "normal");
      // Contour : coque inversée, même géométrie et même squelette, gonflée le long des normales.
      const ol = new SkinnedMesh(model.outlineGeometry, outlineMaterial(res, model, "normal"));
      ol.position.copy(m.position);
      ol.quaternion.copy(m.quaternion);
      ol.scale.copy(m.scale);
      ol.bind(m.skeleton, m.bindMatrix);
      ol.frustumCulled = false;
      ol.castShadow = false;
      ol.userData.qgOutline = true;
      ol.renderOrder = 0;
      m.parent?.add(ol);
      this.outline = ol;
    }
    this.model = model;
    for (const b of [this.head, this.chest]) if (b) this.rest.push([b, b.quaternion.clone()]);

    this.mixer = new AnimationMixer(inst);
    for (const [name, clip] of model.clips) {
      const a = this.mixer.clipAction(clip);
      a.enabled = true;
      this.actions.set(name, a);
    }
    this.mixer.addEventListener("finished", (e) => {
      if ((e as unknown as { action: AnimationAction }).action === this.current && this.onceDone) {
        const cb = this.onceDone;
        this.onceDone = null;
        cb();
      }
    });

    // Ombre de contact et anneau à la couleur de la cellule.
    this.shadowMat = res.material(`chibi-shadow:${opts.light}`, () => new MeshBasicMaterial({ map: radialTexture(res, "shadow"), transparent: true, depthWrite: false, opacity: opts.light ? 0.5 : 0.75 }));
    const shadow = new Mesh(res.geometry("chibi-shadow", () => new PlaneGeometry(1, 1)), this.shadowMat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.012;
    shadow.scale.setScalar(this.height * 0.82);
    shadow.renderOrder = 1;
    this.root.add(shadow);
    this.ringMat = new MeshBasicMaterial({ map: ringTexture(res), color: new Color(opts.accent).multiplyScalar(opts.light ? 0.85 : 1.05), transparent: true, opacity: opts.light ? 0.6 : 0.45, depthWrite: false });
    this.ring = new Mesh(res.geometry("chibi-ring", () => new PlaneGeometry(1, 1)), this.ringMat);
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.016;
    this.ring.scale.setScalar(this.height * 0.95);
    this.ring.renderOrder = 1;
    this.root.add(this.ring);

    // Zone de clic invisible (plus fiable que le maillage animé).
    const hitH = this.height + 0.1;
    this.hit = new Mesh(res.geometry(`chibi-hit:${this.kind}`, () => new BoxGeometry(this.height * 0.68, hitH, this.height * 0.6)), res.material("hit", () => new MeshBasicMaterial({ visible: false })));
    this.hit.position.y = hitH / 2;
    this.hit.userData.agentId = id;
    this.root.add(this.hit);
  }

  has(name: ClipName): boolean {
    return this.actions.has(name);
  }

  /** Clip réellement joué pour un nom : lui-même, sinon son premier repli présent, sinon null (pose + respiration). */
  resolve(name: ClipName): ClipName | null {
    if (this.actions.has(name)) return name;
    for (const f of CLIP_FALLBACK[name]) if (this.actions.has(f)) return f;
    return null;
  }

  clipDuration(name: ClipName): number {
    return this.actions.get(name)?.getClip().duration ?? 0;
  }

  /**
   * Fondu vers un clip. once : joué une fois, puis onDone (sinon en boucle).
   * Le premier départ d'un clip en boucle tombe à une phase propre au robot (pas d'effet clone).
   */
  play(name: ClipName, opts: { fade?: number; timeScale?: number; once?: boolean; onDone?: () => void } = {}): void {
    const real = this.resolve(name);
    // Un clip de repli joué « une fois » (salut → parole) devient une boucle courte : la fin est gérée par l'appelant.
    if (real !== name && opts.once) opts = { ...opts, once: false };
    name = real ?? name;
    const next = real ? (this.actions.get(real) ?? null) : null;
    const fade = opts.fade ?? 0.35;
    if (!next) {
      // Aucun clip ni repli (m03 au repos) : pose du kit + respiration procédurale.
      if (this.current) this.current.fadeOut(fade);
      this.current = null;
      this.currentClip = null;
      this.breathe = 1;
      return;
    }
    this.breathe = 0;
    next.setEffectiveTimeScale(opts.timeScale ?? 1);
    if (this.current === next && !opts.once) return;
    next.reset();
    next.setLoop(opts.once ? LoopOnce : LoopRepeat, opts.once ? 1 : Infinity);
    next.clampWhenFinished = !!opts.once;
    if (!opts.once) next.time = ((this.seed * 7.31 + Math.random() * 0.25) % 1) * next.getClip().duration;
    next.setEffectiveWeight(1);
    next.play();
    if (this.current && this.current !== next) next.crossFadeFrom(this.current, fade, false);
    else if (!this.current) next.fadeIn(Math.min(fade, 0.2));
    this.current = next;
    this.currentClip = name;
    this.onceDone = opts.once ? (opts.onDone ?? null) : null;
  }

  setTimeScale(k: number): void {
    this.current?.setEffectiveTimeScale(k);
  }

  /** Pose figée (mouvement réduit) : le clip à une phase fixe, sans boucle. */
  freeze(name: ClipName, at = 0.35): void {
    this.mixer.stopAllAction();
    const real = this.resolve(name);
    const a = real ? this.actions.get(real) : undefined;
    this.current = null;
    this.currentClip = null;
    if (a && real) {
      name = real;
      a.reset();
      a.play();
      a.time = a.getClip().duration * at;
      a.paused = true;
      this.current = a;
      this.currentClip = name;
    }
    this.mixer.update(0);
    this.measure();
  }

  setTone(tone: ChibiTone): void {
    if (tone === this.tone || !this.mesh || !this.outline) return;
    this.tone = tone;
    this.mesh.material = celMaterial(this.res, this.model, tone);
    this.outline.material = outlineMaterial(this.res, this.model, tone);
    this.ringMat.opacity = tone === "unknown" || tone === "dim" ? 0.22 : 0.5;
  }

  /** Indicateur au-dessus de la tête : « ! » (erreur), « ? » (inconnu), « z » (sommeil). */
  setIndicator(kind: "error" | "unknown" | "z" | null): void {
    const want = kind === "error" || kind === "unknown" ? kind : null;
    if (this.indicator && this.indicator.userData.kind !== want) {
      this.indicator.removeFromParent();
      this.indicator = null;
    }
    if (want && !this.indicator) {
      const mat = this.res.material(`indicator:${want}`, () => new SpriteMaterial({ map: indicatorTexture(this.res, want), transparent: true, depthWrite: false }));
      this.indicator = new Sprite(mat);
      this.indicator.userData.kind = want;
      this.indicator.scale.setScalar(0.28);
      this.indicator.renderOrder = 5;
      this.root.add(this.indicator);
    }
    if (kind === "z" && !this.zSprite) {
      this.zMat = new SpriteMaterial({ map: indicatorTexture(this.res, "z"), transparent: true, depthWrite: false });
      this.zSprite = new Sprite(this.zMat);
      this.zSprite.renderOrder = 5;
      this.root.add(this.zSprite);
    } else if (kind !== "z" && this.zSprite) {
      this.zSprite.removeFromParent();
      this.zMat?.dispose();
      this.zSprite = null;
      this.zMat = null;
    }
  }

  /** Rotation supplémentaire d'un os autour d'un axe exprimé dans le repère du robot. */
  private addRot(bone: Bone | null, axis: Vector3, angle: number): void {
    if (!bone || !bone.parent || Math.abs(angle) < 1e-4) return;
    bone.parent.getWorldQuaternion(_qp);
    _axis.copy(axis).applyQuaternion(this.root.quaternion).normalize();
    _q.setFromAxisAngle(_axis, angle);
    // R_local' = P⁻¹ · Q · P · R_local
    const inv = _qp.clone().invert();
    bone.quaternion.premultiply(inv.multiply(_q).multiply(_qp));
  }

  update(dt: number, t: number): void {
    for (const [b, q] of this.rest) b.quaternion.copy(q);
    this.mixer.update(dt);
    const p = this.seed * 10;
    this.body.updateMatrixWorld(true);
    if (this.breathe > 0) {
      this.addRot(this.chest, _v.set(1, 0, 0), 0.035 * Math.sin(t * 1.6 + p));
      this.addRot(this.head, UP, 0.12 * Math.sin(t * 0.45 + p) * this.breathe);
      this.addRot(this.head, _v.set(0, 0, 1), 0.05 * Math.sin(t * 0.7 + p));
    }
    if (this.shake > 0) {
      // Tête qui secoue (non) par salves : 1,4 s toutes les 3,5 s.
      const u = (t + p) % 3.5;
      const burst = u < 1.4 ? Math.sin((u / 1.4) * Math.PI) : 0;
      this.addRot(this.head, UP, this.shake * burst * 0.42 * Math.sin(t * 16));
      this.addRot(this.head, _v.set(1, 0, 0), this.shake * 0.16);
    }
    if (Math.abs(this.lookYaw) > 1e-3) this.addRot(this.head, UP, this.lookYaw);
    this.measure();
    this.animateOverlays(t);
  }

  /** Sommet de la tête (os head_end) au-dessus des pieds. */
  private measure(): void {
    const top = this.headEnd ?? this.head;
    if (!top) return;
    this.body.updateMatrixWorld(true);
    top.getWorldPosition(_v);
    const y = _v.y - this.root.position.y;
    // head_end est au sommet du casque ; marge pour les ailettes.
    this.headHeight = Math.max(this.height * 0.45, y + this.height * 0.06);
  }

  private animateOverlays(t: number): void {
    const p = this.seed * 10;
    if (this.indicator) {
      this.indicator.position.set(0, this.headHeight + 0.2, 0);
      if (this.indicator.userData.kind === "error") this.indicator.scale.setScalar(0.28 * (1 + 0.08 * Math.sin(t * 4 + p)));
    }
    if (this.zSprite && this.zMat) {
      const u = (t * 0.3 + this.seed) % 1;
      this.zSprite.position.set(0.24 + 0.07 * Math.sin(u * Math.PI * 2), this.headHeight - 0.02 + u * 0.45, 0.05);
      this.zSprite.scale.setScalar(0.2 + 0.2 * u);
      this.zMat.opacity = Math.min(1, (1 - u) * 1.6);
    }
  }

  /** Mise à jour des indicateurs sans animation (mouvement réduit). */
  staticOverlays(): void {
    this.measure();
    if (this.indicator) this.indicator.position.set(0, this.headHeight + 0.2, 0);
    if (this.zSprite && this.zMat) {
      this.zSprite.position.set(0.24, this.headHeight + 0.1, 0.05);
      this.zSprite.scale.setScalar(0.22);
      this.zMat.opacity = 0.9;
    }
  }

  /** Halo et ombre (sous-agent : fondu propre). */
  floorMaterials(): Material[] {
    return [this.ringMat];
  }

  traverseMeshes(fn: (o: Object3D) => void): void {
    this.root.traverse(fn);
  }

  dispose(): void {
    this.root.removeFromParent();
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.mixer.getRoot());
    this.ringMat.dispose();
    this.zMat?.dispose();
  }
}
