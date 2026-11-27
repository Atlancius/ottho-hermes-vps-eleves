// Contrôleur de caméra isométrique maison (pas d'OrbitControls).
// Souris : glisser = tourner, clic droit / milieu ou Maj + glisser = déplacer, molette = zoom (vers le curseur).
// Doigt : un doigt = tourner, deux doigts = déplacer + pincer pour zoomer + tourner.
// Clavier (canvas focalisé) : flèches = déplacer, + / - = zoom, Q / E = tourner, 0 = recentrer.

import { OrthographicCamera, Plane, Raycaster, Vector2, Vector3 } from "three";

const ISO_ELEVATION = Math.atan(1 / Math.SQRT2); // ≈ 35,26°
const DEFAULT_AZIMUTH = Math.PI / 4;
const DISTANCE = 80;
const MIN_ELEV = 0.32;
const MAX_ELEV = 1.3;
const MIN_ZOOM = 0.45;
const MAX_ZOOM = 4.5;
const TAP_SLOP_PX = 7;
const TAP_MAX_MS = 600;

type Pointer = { x: number; y: number; startX: number; startY: number; startT: number; button: number; pan: boolean };

export type ControlCallbacks = {
  /** Molette : zoom seulement avec Ctrl / Cmd (vue intégrée dans une page qui défile). */
  wheelNeedsModifier?: boolean;
  onChange: () => void;
  onTap: (clientX: number, clientY: number) => void;
  onHover: (clientX: number, clientY: number) => void;
  onLeave: () => void;
};

export class IsoControls {
  azimuth = DEFAULT_AZIMUTH;
  elevation = ISO_ELEVATION;
  zoom = 1;
  readonly target = new Vector3();
  private home = new Vector3();
  private homeZoom = 1;
  /** Vrai dès que l'utilisateur a bougé la vue (le cadrage automatique ne la reprend plus). */
  userMoved = false;
  private pointers = new Map<number, Pointer>();
  private pinch: { dist: number; angle: number; mid: Vector2 } | null = null;
  private moved = false;
  private ray = new Raycaster();
  private ground = new Plane(new Vector3(0, 1, 0), 0);
  private tween: { t0: number; dur: number; from: { target: Vector3; zoom: number; az: number; el: number }; to: { target: Vector3; zoom: number; az: number; el: number }; done?: () => void } | null = null;

  constructor(
    private camera: OrthographicCamera,
    private dom: HTMLElement,
    private cb: ControlCallbacks,
  ) {
    dom.addEventListener("pointerdown", this.onDown);
    dom.addEventListener("pointermove", this.onMove);
    dom.addEventListener("pointerup", this.onUp);
    dom.addEventListener("pointercancel", this.onCancel);
    dom.addEventListener("pointerleave", this.onPointerLeave);
    dom.addEventListener("wheel", this.onWheel, { passive: false });
    dom.addEventListener("contextmenu", this.onContext);
    dom.addEventListener("keydown", this.onKey);
    this.update();
  }

  /** Point de départ (centre de la scène) : utilisé par « Recentrer ». */
  setHome(p: Vector3, zoom = 1): void {
    this.home.copy(p);
    this.homeZoom = zoom;
  }

  reset(animate = false): void {
    if (animate) {
      this.animateTo(this.home, this.homeZoom, 700, undefined, DEFAULT_AZIMUTH, ISO_ELEVATION);
      return;
    }
    this.tween = null;
    this.azimuth = DEFAULT_AZIMUTH;
    this.elevation = ISO_ELEVATION;
    this.zoom = this.homeZoom;
    this.target.copy(this.home);
    this.update();
    this.cb.onChange();
  }

  /** Transition animée (avancée par tick). dur = 0 : saut immédiat (mouvement réduit). */
  animateTo(target: Vector3, zoom: number, dur: number, done?: () => void, az = this.azimuth, el = this.elevation): void {
    const to = { target: target.clone(), zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)), az, el };
    if (dur <= 0) {
      this.tween = null;
      this.target.copy(to.target);
      this.zoom = to.zoom;
      this.azimuth = to.az;
      this.elevation = to.el;
      this.update();
      this.cb.onChange();
      done?.();
      return;
    }
    // Azimut : chemin le plus court.
    let a0 = this.azimuth;
    while (a0 - to.az > Math.PI) a0 -= 2 * Math.PI;
    while (to.az - a0 > Math.PI) a0 += 2 * Math.PI;
    this.tween = { t0: performance.now(), dur, from: { target: this.target.clone(), zoom: this.zoom, az: a0, el: this.elevation }, to, done };
    this.cb.onChange();
  }

  /** Avance la transition en cours ; vrai tant qu'elle n'est pas finie. */
  tick(now: number): boolean {
    const tw = this.tween;
    if (!tw) return false;
    const k = Math.min(1, (now - tw.t0) / tw.dur);
    const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    this.target.lerpVectors(tw.from.target, tw.to.target, e);
    // Zoom interpolé en logarithme : vitesse perçue constante.
    this.zoom = Math.exp(Math.log(tw.from.zoom) + (Math.log(tw.to.zoom) - Math.log(tw.from.zoom)) * e);
    this.azimuth = tw.from.az + (tw.to.az - tw.from.az) * e;
    this.elevation = tw.from.el + (tw.to.el - tw.from.el) * e;
    this.update();
    if (k >= 1) {
      this.tween = null;
      tw.done?.();
      return false;
    }
    return true;
  }

  get animating(): boolean {
    return this.tween !== null;
  }

  zoomBy(factor: number, clientX?: number, clientY?: number): void {
    const before = clientX !== undefined && clientY !== undefined ? this.groundAt(clientX, clientY) : null;
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.zoom * factor));
    this.update();
    if (before && clientX !== undefined && clientY !== undefined) {
      const after = this.groundAt(clientX, clientY);
      if (after) {
        this.target.add(before.sub(after));
        this.update();
      }
    }
    this.cb.onChange();
  }

  rotateBy(dAzimuth: number, dElevation = 0): void {
    this.azimuth += dAzimuth;
    this.elevation = Math.min(MAX_ELEV, Math.max(MIN_ELEV, this.elevation + dElevation));
    this.update();
    this.cb.onChange();
  }

  /** Déplacement en pixels écran → déplacement de la cible sur le sol. */
  panBy(dxPx: number, dyPx: number): void {
    const h = this.dom.clientHeight || 1;
    const worldPerPx = (this.camera.top - this.camera.bottom) / this.camera.zoom / h;
    const right = new Vector3(Math.cos(this.azimuth), 0, -Math.sin(this.azimuth));
    const forward = new Vector3(-Math.sin(this.azimuth), 0, -Math.cos(this.azimuth));
    this.target.addScaledVector(right, -dxPx * worldPerPx);
    this.target.addScaledVector(forward, (dyPx * worldPerPx) / Math.max(0.3, Math.sin(this.elevation)));
    this.update();
    this.cb.onChange();
  }

  update(): void {
    const c = Math.cos(this.elevation);
    this.camera.position.set(
      this.target.x + DISTANCE * c * Math.sin(this.azimuth),
      this.target.y + DISTANCE * Math.sin(this.elevation),
      this.target.z + DISTANCE * c * Math.cos(this.azimuth),
    );
    this.camera.lookAt(this.target);
    this.camera.zoom = this.zoom;
    this.camera.updateProjectionMatrix();
  }

  private ndc(clientX: number, clientY: number): Vector2 {
    const r = this.dom.getBoundingClientRect();
    return new Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  }

  private groundAt(clientX: number, clientY: number): Vector3 | null {
    this.ray.setFromCamera(this.ndc(clientX, clientY), this.camera);
    const out = new Vector3();
    return this.ray.ray.intersectPlane(this.ground, out);
  }

  private onDown = (e: PointerEvent): void => {
    this.tween = null;
    this.userMoved = true;
    this.dom.focus({ preventScroll: true });
    try {
      this.dom.setPointerCapture(e.pointerId);
    } catch {
      /* capture indisponible : on continue sans */
    }
    const pan = e.pointerType === "mouse" && (e.button === 1 || e.button === 2 || e.shiftKey || e.ctrlKey || e.metaKey);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, startT: performance.now(), button: e.button, pan });
    if (this.pointers.size === 1) this.moved = false;
    if (this.pointers.size === 2) {
      this.moved = true;
      this.pinch = this.pinchState();
    }
  };

  private pinchState(): { dist: number; angle: number; mid: Vector2 } | null {
    const [a, b] = [...this.pointers.values()];
    if (!a || !b) return null;
    return { dist: Math.hypot(b.x - a.x, b.y - a.y), angle: Math.atan2(b.y - a.y, b.x - a.x), mid: new Vector2((a.x + b.x) / 2, (a.y + b.y) / 2) };
  }

  private onMove = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId);
    if (!p) {
      if (e.pointerType === "mouse") this.cb.onHover(e.clientX, e.clientY);
      return;
    }
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    if (Math.hypot(e.clientX - p.startX, e.clientY - p.startY) > TAP_SLOP_PX) this.moved = true;

    if (this.pointers.size >= 2) {
      const now = this.pinchState();
      if (now && this.pinch) {
        if (this.pinch.dist > 0 && now.dist > 0) this.zoomBy(now.dist / this.pinch.dist, now.mid.x, now.mid.y);
        this.panBy(now.mid.x - this.pinch.mid.x, now.mid.y - this.pinch.mid.y);
        let da = now.angle - this.pinch.angle;
        if (da > Math.PI) da -= 2 * Math.PI;
        if (da < -Math.PI) da += 2 * Math.PI;
        this.rotateBy(-da);
      }
      this.pinch = now;
      return;
    }
    if (!this.moved) return;
    if (p.pan) this.panBy(dx, dy);
    else this.rotateBy(-dx * 0.008, dy * 0.006);
  };

  private release(e: PointerEvent, allowTap: boolean): void {
    const p = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    try {
      this.dom.releasePointerCapture(e.pointerId);
    } catch {
      /* déjà relâché */
    }
    if (allowTap && p && !this.moved && this.pointers.size === 0 && performance.now() - p.startT < TAP_MAX_MS && (p.button === 0 || e.pointerType !== "mouse")) {
      this.cb.onTap(e.clientX, e.clientY);
    }
    if (this.pointers.size < 2) this.pinch = null;
    if (this.pointers.size === 1) {
      // Un doigt reste posé après un pincement : on repart de sa position actuelle.
      const rest = [...this.pointers.values()][0];
      if (rest) {
        rest.startX = rest.x;
        rest.startY = rest.y;
      }
    }
  }

  private onUp = (e: PointerEvent): void => this.release(e, true);
  private onCancel = (e: PointerEvent): void => this.release(e, false);
  private onPointerLeave = (e: PointerEvent): void => {
    if (e.pointerType === "mouse" && this.pointers.size === 0) this.cb.onLeave();
  };

  private onWheel = (e: WheelEvent): void => {
    if (this.cb.wheelNeedsModifier && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    this.tween = null;
    this.userMoved = true;
    const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    this.zoomBy(Math.exp(-delta * 0.0015), e.clientX, e.clientY);
  };

  private onContext = (e: Event): void => e.preventDefault();

  private onKey = (e: KeyboardEvent): void => {
    const step = 40;
    switch (e.key) {
      case "ArrowLeft":
        this.panBy(step, 0);
        break;
      case "ArrowRight":
        this.panBy(-step, 0);
        break;
      case "ArrowUp":
        this.panBy(0, step);
        break;
      case "ArrowDown":
        this.panBy(0, -step);
        break;
      case "+":
      case "=":
        this.zoomBy(1.2);
        break;
      case "-":
      case "_":
        this.zoomBy(1 / 1.2);
        break;
      case "q":
      case "Q":
        this.rotateBy(-Math.PI / 12);
        break;
      case "e":
      case "E":
        this.rotateBy(Math.PI / 12);
        break;
      case "0":
        this.reset();
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  dispose(): void {
    this.dom.removeEventListener("pointerdown", this.onDown);
    this.dom.removeEventListener("pointermove", this.onMove);
    this.dom.removeEventListener("pointerup", this.onUp);
    this.dom.removeEventListener("pointercancel", this.onCancel);
    this.dom.removeEventListener("pointerleave", this.onPointerLeave);
    this.dom.removeEventListener("wheel", this.onWheel);
    this.dom.removeEventListener("contextmenu", this.onContext);
    this.dom.removeEventListener("keydown", this.onKey);
    this.pointers.clear();
  }
}
