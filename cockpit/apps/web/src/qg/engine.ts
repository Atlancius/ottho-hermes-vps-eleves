// Moteur three du QG 3D : agence isométrique (caméra orthographique), éclairage studio
// (hémisphère + lumière principale douce + contour + environnement), post-traitement optionnel
// (GTAO, bloom, ACES), robots chibi riggés et animés (crowd.ts, chibi.ts ; repli procédural si aucun
// modèle ne charge), modèle de chaque agent choisi dans appearance.ts (chargé à la demande, remplacé en direct),
// interactions temps réel (marche jusqu'à l'interlocuteur, faisceaux, bulles,
// sous-agents), transitions de caméra, boucle suspendue onglet masqué ou mouvement réduit.

import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  PlaneGeometry,
  PMREMGenerator,
  Raycaster,
  RingGeometry,
  Scene,
  Vector2,
  Vector3,
  VSMShadowMap,
  PCFSoftShadowMap,
  WebGLRenderer,
  AdditiveBlending,
  NormalBlending,
  type Material,
  type Texture,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { Team } from "../types";
import type { LiveLink } from "./activity";
import { THEME, WAVE_WINDOW_MS, type ThemeMode } from "./constants";
import { IsoControls } from "./controls";
import { DecorBuilder, FLOOR_Y } from "./decor";
import { PostFx } from "./fx";
import { defaultModelFor, type RobotModel } from "../appearance";
import { CEL_UNIFORMS, loadChibi, releaseChibiGpu, type ChibiKind, type ChibiModel } from "./chibi";
import { Crowd, type Avatar } from "./crowd";
import { computeLayout, type QgLayout, type Rect, type Station, type ZoneSpec } from "./layout";
import { LinkLayer, type Anchor, type GhostFactory } from "./links";
import { layoutKey, visualKey, type AgentView } from "./model";
import { ResourceCache } from "./resources";
import { animateRig, applyBasePose, buildRobot, disposeRig, startWave, type RobotRig } from "./robots";
import { radialTexture, ringTexture, screenTexture } from "./textures";

export type QgVariant = "full" | "home";

export type EngineOptions = {
  lite: boolean;
  reducedMotion: boolean;
  theme: ThemeMode;
  background: string;
  variant: QgVariant;
  /** Post-traitement demandé (ignoré en version allégée). */
  effects: boolean;
  /** Étiquette de survol, positionnée par le moteur. */
  label: HTMLElement;
  /** Calque HTML des bulles de dialogue. */
  overlay: HTMLElement;
  onHover: (agentId: string | null) => void;
  onSelect: (agentId: string) => void;
  /** Effets coupés automatiquement (GPU trop lent). */
  onEffectsAuto?: (on: boolean) => void;
  /** Progression du chargement des modèles (0 → 1 ; 1 aussi en cas d'échec, repli procédural). */
  onProgress?: (p: number) => void;
};

export class QgEngine {
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 400);
  private controls: IsoControls;
  private res: ResourceCache;
  private env = new Group();
  private robots = new Group();
  private rigs = new Map<string, RobotRig>();
  private views = new Map<string, AgentView>();
  private stations = new Map<string, Station>();
  private lastActivity = new Map<string, number | null>();
  private hits: Mesh[] = [];
  private layout: QgLayout | null = null;
  private layoutSig = "";
  private envTheme: ThemeMode | null = null;
  private raf = 0;
  private pendingRender = 0;
  private hovered: string | null = null;
  private hoverRing: Mesh;
  private sun: DirectionalLight;
  private rim: DirectionalLight;
  private hemi: HemisphereLight;
  private envMap: Texture | null = null;
  private ray = new Raycaster();
  private resize: ResizeObserver;
  private disposed = false;
  private models = new Map<ChibiKind, ChibiModel>();
  /** Robots chibi (null tant que les modèles ne sont pas chargés, ou en repli procédural). */
  private crowd: Crowd | null = null;
  /** Premier lot de modèles chargé (ou abandonné : repli procédural). */
  private modelsReady = false;
  /** Choix de modèle par agent (appearance.ts) et disponibilité du store. */
  private assignments: Record<string, RobotModel> = {};
  private appearanceReady = false;
  /** Chargements en cours (progression 0 → 1 par modèle) et modèles qui n'ont pas pu être chargés. */
  private loading = new Map<ChibiKind, number>();
  private failed = new Set<ChibiKind>();
  private bootTimer = 0;
  private chairs = new Map<string, Group>();
  private progress = 0;
  private last: { views: AgentView[]; teams: Team[]; now: number; zones: ZoneSpec[] } | null = null;
  private links: LinkLayer;
  private liveLinks: LiveLink[] = [];
  private fx: PostFx | null = null;
  private fitHalfHeight = 8;
  private tmp = new Vector3();
  private lastTs = 0;
  private perf = { frames: 0, total: 0, checked: false };
  private selecting = false;
  private selectedId: string | null = null;
  /** Écrans d'ordinateur des postes (contenu animé quand l'agent travaille ou échange). */
  private screens = new Map<string, Mesh>();
  private screenOn: MeshBasicMaterial[] = [];
  private busy = new Set<string>();
  private labelRect: [number, number, number, number] | null = null;

  constructor(
    private container: HTMLElement,
    private opts: EngineOptions,
  ) {
    this.res = new ResourceCache(opts.lite);
    this.renderer = new WebGLRenderer({ antialias: true, alpha: false, powerPreference: opts.lite ? "low-power" : "high-performance" });
    this.renderer.setPixelRatio(opts.lite ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = !opts.lite;
    this.renderer.shadowMap.type = VSMShadowMap;
    const canvas = this.renderer.domElement;
    canvas.className = "qg-canvas";
    canvas.tabIndex = 0;
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", "QG 3D : l'agence et les robots des agents. Glisser pour tourner, molette ou pincer pour zoomer, clic droit ou deux doigts pour déplacer, cliquer un robot pour ouvrir sa fiche.");
    container.prepend(canvas);

    // Éclairage studio, comme les miniatures du kit : ciel chaud, lumière principale douce, contour froid.
    this.hemi = new HemisphereLight("#FFF4E6", "#3A3A40", 0.55);
    this.sun = new DirectionalLight("#FFE9D4", 2.05);
    this.sun.castShadow = !opts.lite;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.radius = 5;
    this.sun.shadow.blurSamples = 10;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.02;
    this.rim = new DirectionalLight("#C4D6FF", 1.3);
    this.scene.add(this.hemi, this.sun, this.sun.target, this.rim, this.rim.target, this.env, this.robots);
    try {
      const pmrem = new PMREMGenerator(this.renderer);
      const room = new RoomEnvironment();
      this.envMap = pmrem.fromScene(room, 0.04).texture;
      room.dispose();
      pmrem.dispose();
      this.scene.environment = this.envMap;
      this.scene.environmentIntensity = 0.55;
    } catch {
      /* environnement facultatif */
    }

    this.links = new LinkLayer(this.res, opts.overlay, opts.lite);
    this.scene.add(this.links.group);

    this.hoverRing = new Mesh(
      this.res.geometry("hover-ring", () => new RingGeometry(0.5, 0.6, this.res.seg(48))),
      this.res.material("hover-ring", () => new MeshBasicMaterial({ color: new Color("#7FE3E0").multiplyScalar(1.3), transparent: true, opacity: 0.9, depthWrite: false })),
    );
    this.hoverRing.rotation.x = -Math.PI / 2;
    this.hoverRing.visible = false;
    this.scene.add(this.hoverRing);

    this.controls = new IsoControls(this.camera, canvas, {
      wheelNeedsModifier: opts.variant === "home",
      onChange: () => this.kick(),
      onTap: (x, y) => {
        const id = this.pick(x, y);
        if (id) this.select(id);
      },
      onHover: (x, y) => this.setHovered(this.pick(x, y)),
      onLeave: () => this.setHovered(null),
    });

    this.resize = new ResizeObserver(() => this.onResize());
    this.resize.observe(container);
    document.addEventListener("visibilitychange", this.onVisibility);
    this.setTheme(opts.theme, opts.background);
    this.onResize();
    this.setEffects(opts.effects);
    this.opts.onProgress?.(0);
  }

  /** Modèle affiché pour un agent : choix de l'apparence, sinon règle par défaut ; repli si ce modèle a échoué. */
  private kindOf = (v: AgentView): ChibiKind => {
    const want = this.assignments[v.id] ?? defaultModelFor(v);
    if (!this.failed.has(want)) return want;
    const def = defaultModelFor(v);
    return this.failed.has(def) ? "m02" : def;
  };

  /** Modèles nécessaires aux robots affichés. */
  private neededKinds(views: AgentView[]): Set<ChibiKind> {
    return new Set(views.map(this.kindOf).filter((k) => !this.failed.has(k)));
  }

  /** Charge à la demande les modèles manquants (progression globale en octets, moyenne des chargements en cours). */
  private ensureModels(kinds: Iterable<ChibiKind>): void {
    for (const k of kinds) {
      if (this.models.has(k) || this.loading.has(k) || this.failed.has(k)) continue;
      this.loading.set(k, 0);
      void loadChibi(k, (p) => {
        if (!this.loading.has(k)) return;
        this.loading.set(k, p);
        this.reportProgress();
      }).then((m) => this.onModel(k, m));
    }
    this.reportProgress();
  }

  private reportProgress(): void {
    if (!this.loading.size) return;
    const parts = [...this.loading.values()];
    const p = parts.reduce((a, b) => a + b, 0) / parts.length;
    const next = this.modelsReady ? p : Math.max(this.progress, p);
    if (next < 1 && next !== this.progress) {
      this.progress = next;
      this.opts.onProgress?.(next);
    }
  }

  private requestModel = (k: ChibiKind): void => {
    if (this.disposed) return;
    this.ensureModels([k]);
  };

  private onModel(kind: ChibiKind, m: ChibiModel | null): void {
    if (this.disposed) return;
    this.loading.delete(kind);
    if (m) this.models.set(kind, m);
    else this.failed.add(kind);
    if (this.loading.size) {
      this.reportProgress();
      return;
    }
    // Lot terminé : premier affichage des robots, ou remplacement en direct de ceux qui attendaient ce modèle.
    const first = !this.modelsReady;
    this.modelsReady = true;
    if (!this.crowd && this.models.size) {
      this.crowd = new Crowd(this.res, this.models, { lite: this.opts.lite, reduced: this.opts.reducedMotion, light: this.opts.theme === "light", shadows: !this.opts.lite }, this.requestModel);
      this.robots.add(this.crowd.group);
      if (this.layout) this.crowd.setLayout(this.layout, this.chairs);
      // Robots procéduraux d'un repli précédent : remplacés par les robots chibi.
      this.rigs.forEach((r) => disposeRig(r));
      this.rigs.clear();
    }
    this.progress = 1;
    this.opts.onProgress?.(1);
    if (this.last) this.setData(this.last.views, this.last.teams, this.last.now, this.last.zones);
    if (first) this.kick();
  }

  /** Premier lot : attend l'organisation et (brièvement) l'apparence, pour ne charger que les modèles utilisés. */
  private boot(views: AgentView[]): void {
    if (this.modelsReady || this.loading.size) return;
    const go = () => {
      window.clearTimeout(this.bootTimer);
      this.bootTimer = 0;
      if (this.disposed || this.modelsReady || this.loading.size) return;
      const need = this.neededKinds(this.last?.views ?? []);
      // Délégations déjà en cours : le mini robot des sous-agents part dans le premier lot.
      if (need.size && this.liveLinks.some((l) => !l.to)) need.add("m03");
      if (!need.size) {
        // Aucun robot à afficher pour l'instant (organisation vide ou illisible) : l'écran de chargement se retire,
        // le premier lot partira avec les premiers robots.
        this.progress = 1;
        this.opts.onProgress?.(1);
        return;
      }
      this.ensureModels(need);
    };
    if (views.length && this.appearanceReady) go();
    else if (!this.bootTimer) this.bootTimer = window.setTimeout(go, views.length ? 1500 : 4000);
  }

  /**
   * Choix de modèle par agent (store appearance.ts). Un changement remplace le robot concerné en direct,
   * après chargement du nouveau modèle s'il n'est pas encore en mémoire.
   */
  setAppearance(assignments: Record<string, RobotModel>, ready: boolean): void {
    if (this.disposed) return;
    this.assignments = assignments;
    const wasReady = this.appearanceReady;
    this.appearanceReady = ready;
    if (!this.modelsReady) {
      if (ready && !wasReady && this.last?.views.length) this.boot(this.last.views);
      return;
    }
    if (this.last) {
      this.ensureModels(this.neededKinds(this.last.views));
      if (this.crowd) this.crowd.sync(this.last.views, this.kindOf);
      this.hits = [...this.avatars().values()].map((x) => x.hit);
    }
    this.kick();
  }

  modelCount(): number {
    return this.models.size;
  }

  /** Progression du chargement (0 → 1). */
  loadProgress(): number {
    return this.progress;
  }

  /** Robots affichés : chibi, ou procéduraux en repli. */
  private avatars(): Map<string, Avatar> {
    if (this.crowd) return this.crowd.avatars();
    const out = new Map<string, Avatar>();
    for (const [id, r] of this.rigs) out.set(id, { root: r.root, hit: r.hit, headHeight: r.topY + r.pose.position.y });
    return out;
  }

  // -------------------------------------------------------------------------
  // API publique
  // -------------------------------------------------------------------------

  setData(views: AgentView[], teams: Team[], now: number, zones: ZoneSpec[]): void {
    if (this.disposed) return;
    this.last = { views, teams, now, zones };
    this.views = new Map(views.map((v) => [v.id, v]));
    const sig = layoutKey(views, teams, zones);
    if (sig !== this.layoutSig || !this.layout) {
      const first = !this.layout;
      this.layoutSig = sig;
      this.layout = computeLayout(views, teams, zones);
      this.stations = new Map(this.layout.stations.map((s) => [s.agentId, s]));
      this.buildEnvironment();
      this.fit();
      // Cadrage refait tant que l'utilisateur n'a pas bougé la caméra (la disposition peut changer au rafraîchissement).
      if (first || (!this.controls.userMoved && !this.selecting)) this.controls.reset();
    }

    // Tant que les modèles chargent, la scène n'affiche que le décor (écran de chargement par-dessus).
    if (!this.modelsReady) {
      this.boot(views);
      this.kick();
      return;
    }
    if (this.crowd) {
      this.ensureModels(this.neededKinds(views));
      this.crowd.sync(views, this.kindOf);
      // « Tâche réussie » : petit salut si lastActivityAt vient de changer (moins de 10 s) et état disponible.
      for (const v of views) {
        const prev = this.lastActivity.get(v.id);
        if (prev !== undefined && v.lastActivityAt !== null && v.lastActivityAt !== prev && now - v.lastActivityAt < WAVE_WINDOW_MS && v.state === "idle") this.crowd.startWave(v.id);
        this.lastActivity.set(v.id, v.lastActivityAt);
      }
    } else {
      // Pas encore de foule chibi : modèles demandés ; repli procédural seulement si aucun ne peut charger.
      const need = this.neededKinds(views);
      if (need.size) this.ensureModels(need);
      if (!this.loading.size) this.syncProcedural(views, now);
    }
    this.hits = [...this.avatars().values()].map((x) => x.hit);
    if (this.hovered && !this.avatars().has(this.hovered)) this.setHovered(null);
    this.refreshLinks();
    this.kick();
  }

  /** Repli : robots procéduraux (modèles chibi indisponibles), assis à leur poste. */
  private syncProcedural(views: AgentView[], now: number): void {
    const seen = new Set<string>();
    for (const v of views) {
      seen.add(v.id);
      const key = `${visualKey(v)}:proc`;
      let rig = this.rigs.get(v.id);
      if (!rig || rig.key !== key) {
        const look = rig?.look ?? null;
        if (rig) disposeRig(rig);
        rig = buildRobot(v, key, this.res, { shadows: !this.opts.lite });
        rig.look = look;
        this.addContactShadow(rig);
        this.rigs.set(v.id, rig);
        this.robots.add(rig.root);
        if (this.opts.reducedMotion) applyBasePose(rig);
      }
      const st = this.stations.get(v.id);
      if (st) {
        rig.root.position.set(st.x, FLOOR_Y, st.z);
        rig.root.rotation.y = st.rotY;
      }
      const prev = this.lastActivity.get(v.id);
      if (prev !== undefined && v.lastActivityAt !== null && v.lastActivityAt !== prev && now - v.lastActivityAt < WAVE_WINDOW_MS && v.state === "idle" && !this.opts.reducedMotion) startWave(rig, Date.now());
      this.lastActivity.set(v.id, v.lastActivityAt);
    }
    for (const [id, rig] of this.rigs) {
      if (seen.has(id)) continue;
      disposeRig(rig);
      this.rigs.delete(id);
      this.lastActivity.delete(id);
    }
  }

  /** Liens vivants du flux d'activité (ou de la démo). */
  setActivity(links: LiveLink[]): void {
    if (this.disposed) return;
    this.liveLinks = links;
    this.refreshLinks();
    this.kick();
  }

  setTheme(mode: ThemeMode, background: string): void {
    if (this.disposed) return;
    this.opts.theme = mode;
    this.opts.background = background;
    // Clair : fond légèrement réchauffé (le --bg du cockpit, froid et très clair, rendait la scène pâle).
    this.scene.background = mode === "light" ? new Color(background).lerp(new Color("#D8C6A6"), 0.5) : new Color(background);
    this.hemi.groundColor.set(THEME[mode].hall);
    // Clair : lumière plus chaude et plus directionnelle (ombres plus franches), moins d'ambiance diffuse.
    this.hemi.color.set(mode === "dark" ? "#FFF4E6" : "#FFE9CF");
    this.hemi.intensity = mode === "dark" ? 0.5 : 0.42;
    this.sun.color.set(mode === "dark" ? "#FFE9D4" : "#FFDDB4");
    this.sun.intensity = mode === "dark" ? 2.05 : 2.5;
    this.rim.intensity = mode === "dark" ? 1.3 : 0.7;
    this.scene.environmentIntensity = mode === "dark" ? 0.5 : 0.4;
    this.renderer.toneMappingExposure = mode === "dark" ? 1.0 : 0.9;
    this.fx?.setTheme(mode === "light");
    this.links.setTheme(mode);
    // Robots : aplats indépendants de l'éclairage ; légèrement adoucis sur fond sombre.
    CEL_UNIFORMS.uQgBright.value = mode === "dark" ? 0.94 : 1.0;
    this.crowd?.setTheme(mode === "light");
    if (this.layout && this.envTheme !== mode) this.buildEnvironment();
    this.kick();
  }

  setReducedMotion(reduced: boolean): void {
    this.opts.reducedMotion = reduced;
    this.crowd?.setReduced(reduced);
    this.refreshLinks();
    if (reduced) this.rigs.forEach((r) => applyBasePose(r));
    this.kick();
  }

  /** Post-traitement (GTAO, bloom). Toujours coupé en version allégée. */
  setEffects(on: boolean): void {
    this.opts.effects = on;
    const want = on && !this.opts.lite;
    if (want && !this.fx) {
      try {
        this.fx = new PostFx(this.renderer, this.scene, this.camera, Math.max(1, this.container.clientWidth), Math.max(1, this.container.clientHeight));
        this.fx.setTheme(this.opts.theme === "light");
      } catch {
        this.fx = null;
      }
      this.renderer.shadowMap.type = VSMShadowMap;
    } else if (!want && this.fx) {
      this.fx.dispose();
      this.fx = null;
    }
    if (!want) this.renderer.shadowMap.type = this.opts.lite ? PCFSoftShadowMap : VSMShadowMap;
    this.perf = { frames: 0, total: 0, checked: false };
    this.kick();
  }

  effectsActive(): boolean {
    return this.fx !== null;
  }

  resetView(): void {
    this.controls.reset(!this.opts.reducedMotion);
    this.kick();
  }

  zoomBy(f: number): void {
    this.controls.zoomBy(f);
  }

  /** Cadre un robot (diagnostic et captures) sans ouvrir sa fiche. */
  focusOn(id: string, zoom = 3.4): boolean {
    const a = this.avatars().get(id);
    if (!a) return false;
    this.controls.animateTo(new Vector3(a.root.position.x, 0.5, a.root.position.z), zoom, 1, () => this.kick());
    this.kick();
    return true;
  }

  /** Informations de diagnostic (tests). */
  info(): { robots: number; chibi: boolean; zones: number; animating: boolean; links: number; models: number; effects: boolean; resources: ReturnType<ResourceCache["stats"]>; calls: number; triangles: number } {
    return {
      robots: this.avatars().size,
      chibi: this.crowd !== null,
      zones: this.layout?.zones.length ?? 0,
      animating: this.raf !== 0,
      links: this.links.liveCount(),
      models: this.models.size,
      effects: this.fx !== null,
      resources: this.res.stats(),
      calls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.clearTimeout(this.bootTimer);
    this.stopLoop();
    if (this.pendingRender) cancelAnimationFrame(this.pendingRender);
    this.pendingRender = 0;
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.resize.disconnect();
    this.controls.dispose();
    this.links.dispose();
    this.rigs.forEach((r) => disposeRig(r));
    this.rigs.clear();
    this.crowd?.dispose();
    this.crowd = null;
    this.env.clear();
    this.robots.clear();
    this.scene.clear();
    this.sun.shadow.dispose();
    this.fx?.dispose();
    this.fx = null;
    this.envMap?.dispose();
    this.res.disposeAll();
    releaseChibiGpu();
    this.renderer.renderLists.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
    this.opts.label.hidden = true;
  }

  // -------------------------------------------------------------------------
  // Sélection : zoom fluide sur le robot, puis ouverture de sa fiche
  // -------------------------------------------------------------------------

  private select(id: string): void {
    const rig = this.avatars().get(id);
    if (!rig || this.selecting) return;
    if (this.opts.reducedMotion) {
      this.opts.onSelect(id);
      return;
    }
    this.selecting = true;
    this.selectedId = id;
    const target = new Vector3(rig.root.position.x, 0.6, rig.root.position.z);
    this.controls.animateTo(target, Math.max(this.controls.zoom * 1.5, 3.4), 650, () => {
      this.selecting = false;
      this.selectedId = null;
      if (!this.disposed) this.opts.onSelect(id);
    });
    this.kick();
  }

  // -------------------------------------------------------------------------
  // Décor
  // -------------------------------------------------------------------------

  private addContactShadow(rig: RobotRig): void {
    const geo = this.res.geometry("contact-shadow", () => new PlaneGeometry(1.25, 1.25));
    const mat = this.res.material("contact-shadow", () => new MeshBasicMaterial({ map: radialTexture(this.res, "shadow"), transparent: true, depthWrite: false, opacity: this.opts.theme === "dark" ? 0.8 : 0.55 }));
    const m = new Mesh(geo, mat);
    m.rotation.x = -Math.PI / 2;
    m.position.y = 0.012;
    m.renderOrder = 1;
    rig.root.add(m);
  }

  private buildEnvironment(): void {
    if (!this.layout) return;
    const mode = this.opts.theme;
    this.envTheme = mode;
    this.env.clear();
    const decor = new DecorBuilder(this.res, this.opts.lite, mode);
    this.env.add(decor.build(this.layout));
    this.screens = decor.screens;
    this.chairs = decor.chairs;
    this.crowd?.setLayout(this.layout, this.chairs);
    this.updateScreens();

    // Lumière principale haute à droite, contour à l'arrière gauche ; ombres cadrées sur la scène.
    const b = this.layout.bounds;
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ) * 0.72 + 2;
    this.sun.position.set(cx + 9, 18, cz + 12);
    this.sun.target.position.set(cx, 0, cz);
    this.rim.position.set(cx - 16, 10, cz - 14);
    this.rim.target.position.set(cx, 0, cz);
    const sc = this.sun.shadow.camera;
    sc.left = -span;
    sc.right = span;
    sc.top = span;
    sc.bottom = -span;
    sc.near = 1;
    sc.far = 80;
    sc.updateProjectionMatrix();
    this.sun.shadow.needsUpdate = true;
  }

  // -------------------------------------------------------------------------
  // Liens temps réel
  // -------------------------------------------------------------------------

  private anchors(): Map<string, Anchor> {
    const out = new Map<string, Anchor>();
    for (const [id, rig] of this.avatars()) {
      const v = this.views.get(id);
      out.set(id, {
        x: rig.root.position.x,
        y: rig.root.position.y,
        z: rig.root.position.z,
        rotY: rig.root.rotation.y,
        head: rig.headHeight,
        color: v?.color ?? "#7FE3E0",
        zone: v?.zone ?? "",
      });
    }
    return out;
  }

  /**
   * Sous-agent temporaire : mini robot M03 (crowd.ts), ou en repli un petit robot procédural translucide
   * à la couleur de la cellule, avec halo au sol. L'apparition en « pop » est animée par la couche de liens.
   */
  private ghostFactory: GhostFactory = (parentId) => {
    // Mini robot chibi ; s'il n'est pas encore chargé (chargement demandé), petit robot procédural pour ce lien.
    const g = this.crowd?.ghost(parentId);
    if (g) return g;
    const parent = this.views.get(parentId);
    if (!parent) return null;
    const color = parent.color;
    const view: AgentView = { ...parent, id: `ghost:${parentId}`, name: "Sous-agent", role: "equipe", variant: "s03", family: "soft", felt: null, color, state: "working", orgSleeping: false, task: null };
    const rig = buildRobot(view, "ghost", this.res, { shadows: false });
    rig.hit.removeFromParent();
    const owned: Material[] = [];
    const fading: Material[] = [];
    rig.root.traverse((o) => {
      if (!(o instanceof Mesh) || !o.visible) return;
      // Matériaux partagés : clonés pour que la transparence reste propre au fantôme.
      const m = (o.material as Material).clone();
      owned.push(m);
      m.transparent = true;
      m.depthWrite = true;
      m.opacity = 0;
      o.material = m;
      fading.push(m);
    });
    applyBasePose(rig);
    const light = this.opts.theme === "light";
    const glowColor = light ? new Color(color).multiplyScalar(0.7) : new Color(color).lerp(new Color("#FFFFFF"), 0.25).multiplyScalar(1.15);
    const haloMat = new MeshBasicMaterial({ map: ringTexture(this.res), color: glowColor.clone().multiplyScalar(light ? 1 : 0.8), transparent: true, opacity: 0, depthWrite: false, blending: light ? NormalBlending : AdditiveBlending });
    const halo = new Mesh(this.res.geometry("ghost-halo", () => new PlaneGeometry(1.6, 1.6)), haloMat);
    halo.rotation.x = -Math.PI / 2;
    halo.position.y = 0.02;
    halo.renderOrder = 2;
    rig.root.add(halo);
    owned.push(haloMat);
    fading.push(haloMat);
    return {
      group: rig.root,
      materials: fading,
      scale: 0.6,
      dispose: () => {
        disposeRig(rig);
        owned.forEach((m) => m.dispose());
      },
    };
  };

  /** Écrans des postes : contenu qui défile si l'agent travaille ou échange, éteint sinon. */
  private updateScreens(): void {
    if (!this.screenOn.length) {
      const k = this.opts.theme === "dark" ? 1.25 : 1.0;
      this.screenOn = [0, 1].map((i) => this.res.material(`screen-on:${i}:${k}`, () => new MeshBasicMaterial({ map: screenTexture(this.res, i), color: new Color(k, k, k), toneMapped: false })));
    }
    const off = this.res.material("screen-off", () => new MeshBasicMaterial({ color: new Color("#1A1E24") }));
    for (const [id, face] of this.screens) {
      const v = this.views.get(id);
      const on = id === "__reception" || (!!v && (v.state === "working" || this.busy.has(id)));
      const variant = typeof face.userData.screenVariant === "number" ? face.userData.screenVariant : 0;
      face.material = on ? this.screenOn[variant % 2] : off;
    }
  }

  private refreshLinks(): void {
    const av = this.avatars();
    const valid = this.liveLinks.filter((l) => av.has(l.from) && (!l.to || av.has(l.to)));
    this.links.setLinks(valid, this.ghostFactory, this.opts.reducedMotion);
    // Lueur au sol : robots au travail sans lien vivant.
    const busy = new Set<string>();
    valid.forEach((l) => {
      busy.add(l.from);
      if (l.to) busy.add(l.to);
    });
    const glows = [...this.views.values()].filter((v) => v.state === "working" && !busy.has(v.id) && av.has(v.id)).map((v) => v.id);
    this.links.setGlows(glows, this.opts.reducedMotion);
    this.busy = busy;
    this.crowd?.setLinks(valid);
    this.updateScreens();
    this.applyLooks();
  }

  /** Repli procédural : tête tournée vers l'interlocuteur (les robots chibi se tournent en entier, voir crowd.ts). */
  private applyLooks(): void {
    if (this.crowd) return;
    const looks = this.links.looks(this.anchors());
    for (const [id, rig] of this.rigs) {
      const next = looks.get(id) ?? null;
      if (next !== rig.look) {
        rig.look = next;
        if (this.opts.reducedMotion || !this.raf) applyBasePose(rig);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Caméra, rendu, boucle
  // -------------------------------------------------------------------------

  private fit(): void {
    if (!this.layout) return;
    const b = this.layout.bounds;
    const center = new Vector3((b.minX + b.maxX) / 2, 0, (b.minZ + b.maxZ) / 2);
    const az = Math.PI / 4;
    const el = Math.atan(1 / Math.SQRT2);
    const right = new Vector3(Math.cos(az), 0, -Math.sin(az));
    const up = new Vector3(-Math.sin(el) * Math.sin(az), Math.cos(el), -Math.sin(el) * Math.cos(az));
    let minR = Infinity;
    let maxR = -Infinity;
    let minU = Infinity;
    let maxU = -Infinity;
    for (const x of [b.minX, b.maxX]) {
      for (const z of [b.minZ, b.maxZ]) {
        for (const y of [0, 1.0]) {
          const p = new Vector3(x, y, z).sub(center);
          minR = Math.min(minR, p.dot(right));
          maxR = Math.max(maxR, p.dot(right));
          minU = Math.min(minU, p.dot(up));
          maxU = Math.max(maxU, p.dot(up));
        }
      }
    }
    const aspect = Math.max(0.3, this.container.clientWidth / Math.max(1, this.container.clientHeight));
    this.fitHalfHeight = Math.max(Math.max(-minU, maxU), Math.max(-minR, maxR) / aspect) * 1.0;

    // Emprise projetée d'un groupe de rectangles au sol (zones, robots et enseignes compris) : centre ramené
    // au sol et demi-hauteur de cadre nécessaire (marge de 4 %).
    const frame = (zones: Rect[]): { center: Vector3; half: number } => {
      let r0 = Infinity;
      let r1 = -Infinity;
      let u0 = Infinity;
      let u1 = -Infinity;
      for (const z of zones) {
        for (const x of [z.x - z.w / 2, z.x + z.w / 2]) {
          for (const zz of [z.z - z.d / 2, z.z + z.d / 2]) {
            for (const y of [0, 1.9]) {
              const p = new Vector3(x, y, zz).sub(center);
              r0 = Math.min(r0, p.dot(right));
              r1 = Math.max(r1, p.dot(right));
              u0 = Math.min(u0, p.dot(up));
              u1 = Math.max(u1, p.dot(up));
            }
          }
        }
      }
      if (!Number.isFinite(r0)) return { center: center.clone(), half: this.fitHalfHeight };
      const midR = (r0 + r1) / 2;
      const midU = (u0 + u1) / 2;
      const c = center.clone().addScaledVector(right, midR).add(new Vector3(-Math.sin(az), 0, -Math.cos(az)).multiplyScalar(midU / Math.sin(el)));
      return { center: c, half: Math.max((u1 - u0) / 2, (r1 - r0) / 2 / aspect) * 1.04 };
    };

    // Cadrage « tout voir » (Accueil, téléphone) : toutes les zones et l'accueil, sans la marge du hall.
    const all = frame([...this.layout.zones, this.layout.lobby]);
    const zoomAll = Math.max(0.5, this.fitHalfHeight / all.half);
    if (this.opts.variant === "home" || aspect < 1) {
      this.controls.setHome(all.center, zoomAll);
    } else {
      // Page QG : plus près, sur la zone du Maître et sa voisine la plus proche (voir layout.ts) ;
      // zoom plafonné à 1,6, jamais plus éloigné que le cadrage « tout voir ».
      const focusIds = new Set(this.layout.focus);
      const focus = frame(this.layout.zones.filter((z) => focusIds.has(z.id)));
      this.controls.setHome(focus.center.lerp(all.center, 0.25), Math.max(zoomAll, Math.min(1.6, this.fitHalfHeight / focus.half)));
    }
    this.applyFrustum();
  }

  private applyFrustum(): void {
    const aspect = Math.max(0.3, this.container.clientWidth / Math.max(1, this.container.clientHeight));
    const h = this.fitHalfHeight;
    this.camera.left = -h * aspect;
    this.camera.right = h * aspect;
    this.camera.top = h;
    this.camera.bottom = -h;
    this.controls.update();
  }

  private onResize(): void {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    this.fx?.setSize(w, h);
    if (this.layout) {
      this.fit();
      // Taille définitive du conteneur connue après coup (CSS, mobile) : recadrage tant que l'utilisateur n'a rien touché.
      if (!this.controls.userMoved && !this.selecting) this.controls.reset();
    } else this.applyFrustum();
    this.kick();
  }

  private onVisibility = (): void => {
    this.kick();
  };

  private visible(): boolean {
    return !this.disposed && document.visibilityState === "visible";
  }

  /** Boucle continue si quelque chose bouge (robots animés, transition, fondu) ; sinon un seul rendu. */
  private wantsLoop(): boolean {
    if (!this.visible()) return false;
    if (this.controls.animating || this.crowd?.busy()) return true;
    return !this.opts.reducedMotion && this.avatars().size > 0;
  }

  private kick(): void {
    if (this.wantsLoop()) {
      if (!this.raf) {
        this.lastTs = performance.now();
        this.raf = requestAnimationFrame(this.loop);
      }
    } else {
      this.stopLoop();
      this.requestRender();
    }
  }

  private stopLoop(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private loop = (ts: number): void => {
    this.raf = 0;
    if (!this.wantsLoop()) {
      this.requestRender();
      return;
    }
    const dt = Math.min(0.1, Math.max(0, (ts - this.lastTs) / 1000));
    this.lastTs = ts;
    const t = ts / 1000;
    const now = Date.now();
    this.controls.tick(ts);
    this.applyLooks();
    CEL_UNIFORMS.uQgTime.value = t;
    if (this.crowd) this.crowd.update(dt, t);
    else if (!this.opts.reducedMotion) this.rigs.forEach((r) => animateRig(r, t, now));
    this.followHover();
    this.links.update(dt, t, this.anchors(), this.opts.reducedMotion);
    if (!this.opts.reducedMotion) this.screenOn.forEach((m, i) => m.map && (m.map.offset.y = (t * (0.035 + i * 0.012)) % 1));
    const t0 = performance.now();
    this.render();
    this.watchPerf(performance.now() - t0, dt);
    this.raf = requestAnimationFrame(this.loop);
  };

  /** GPU trop lent avec les effets (moins de 24 images/s sur les 3 premières secondes animées) : effets coupés. */
  private watchPerf(_renderMs: number, dt: number): void {
    if (!this.fx || this.perf.checked) return;
    this.perf.frames++;
    if (this.perf.frames > 3) this.perf.total += dt;
    if (this.perf.total >= 3 && this.perf.frames > 8) {
      this.perf.checked = true;
      const fps = (this.perf.frames - 3) / this.perf.total;
      if (fps < 24) {
        this.setEffects(false);
        this.perf.checked = true;
        this.opts.onEffectsAuto?.(false);
      }
    } else if (this.perf.frames <= 3 && dt > 1) {
      // Image très lente dès le départ (rendu logiciel) : inutile d'attendre.
      this.perf.total += dt;
    }
  }

  private requestRender(): void {
    if (this.disposed || this.raf || this.pendingRender) return;
    this.pendingRender = requestAnimationFrame(() => {
      this.pendingRender = 0;
      this.links.update(0, performance.now() / 1000, this.anchors(), true);
      this.render();
    });
  }

  private render(): void {
    if (this.disposed) return;
    if (this.fx) this.fx.render();
    else this.renderer.render(this.scene, this.camera);
    this.placeLabel();
    this.links.placeBubbles(this.camera, this.container.clientWidth, this.container.clientHeight, this.anchors(), this.hovered ?? this.selectedId, this.reservedRects());
  }

  /** Zones que les bulles doivent éviter : étiquette de survol et interface superposée à la scène. */
  private reservedRects(): Array<[number, number, number, number]> {
    const out: Array<[number, number, number, number]> = [];
    if (this.labelRect) out.push(this.labelRect);
    const base = this.container.getBoundingClientRect();
    this.container.querySelectorAll<HTMLElement>(".qg-feed, .qg-tools, .qg-demo-badge, .qg-legend").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width && r.height) out.push([r.left - base.left - 4, r.top - base.top - 4, r.right - base.left + 4, r.bottom - base.top + 4]);
    });
    return out;
  }

  // -------------------------------------------------------------------------
  // Survol
  // -------------------------------------------------------------------------

  private pick(clientX: number, clientY: number): string | null {
    if (!this.hits.length) return null;
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    const hit = this.ray.intersectObjects(this.hits, false)[0];
    const id: unknown = hit?.object.userData.agentId;
    return typeof id === "string" ? id : null;
  }

  private setHovered(id: string | null): void {
    if (id === this.hovered) return;
    this.hovered = id;
    this.renderer.domElement.style.cursor = id ? "pointer" : "";
    this.followHover();
    this.opts.onHover(id);
    this.kick();
  }

  /** L'anneau de survol suit le robot (il peut marcher). */
  private followHover(): void {
    const rig = this.hovered ? this.avatars().get(this.hovered) : undefined;
    if (rig) {
      this.hoverRing.position.set(rig.root.position.x, rig.root.position.y + 0.02, rig.root.position.z);
      this.hoverRing.visible = true;
    } else this.hoverRing.visible = false;
  }

  private placeLabel(): void {
    const el = this.opts.label;
    const rig = this.hovered ? this.avatars().get(this.hovered) : undefined;
    if (!rig) {
      el.hidden = true;
      this.labelRect = null;
      return;
    }
    this.tmp.set(rig.root.position.x, rig.root.position.y + rig.headHeight + 0.3, rig.root.position.z);
    this.tmp.project(this.camera);
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    const lx = ((this.tmp.x + 1) / 2) * w;
    const ly = ((1 - this.tmp.y) / 2) * h;
    el.style.transform = `translate(${Math.round(lx)}px, ${Math.round(ly)}px) translate(-50%, -100%)`;
    el.hidden = false;
    // Emplacement réservé : les bulles évitent l'étiquette de survol.
    const lw = el.offsetWidth || 200;
    const lh = el.offsetHeight || 60;
    this.labelRect = [lx - lw / 2 - 4, ly - lh - 4, lx + lw / 2 + 4, ly + 4];
  }
}
