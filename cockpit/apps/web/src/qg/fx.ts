// Post-traitement du QG : occlusion ambiante (GTAO), léger bloom (écrans, yeux, faisceaux, lueurs),
// puis tone mapping ACES et sortie sRGB (OutputPass). Coupé sur mobile / GPU faible (rendu direct).

import { HalfFloatType, Mesh, Vector2, WebGLRenderTarget, type Material, type Object3D, type OrthographicCamera, type Scene, type WebGLRenderer } from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

/**
 * GTAO qui ignore, dans sa passe de normales, tout ce qui est transparent ou additif
 * (faisceaux, particules, lueurs, vitres, ombres de contact, sous-agents translucides) :
 * sans cela, ces objets assombrissent l'occlusion autour d'eux.
 */
class QgGtaoPass extends GTAOPass {
  private hidden: Object3D[] = [];

  override overrideVisibility(): void {
    this.hidden = [];
    this.scene.traverse((o) => {
      if (!o.visible) return;
      const anyO = o as Object3D & { isPoints?: boolean; isLine?: boolean; isSprite?: boolean };
      // Contours des robots (coques inversées) : hors occlusion, sinon ils épaississent l'ombre autour d'eux.
      let hide = !!(anyO.isPoints || anyO.isLine || anyO.isSprite || o.userData.qgOutline);
      if (!hide && o instanceof Mesh) {
        const m = o.material as Material | Material[];
        // Transparent, additif, ou invisible (zones de clic : le matériau de surcharge les dessinerait).
        hide = Array.isArray(m) ? m.some((x) => x.transparent || !x.visible) : m.transparent || !m.visible;
      }
      if (hide) {
        o.visible = false;
        this.hidden.push(o);
      }
    });
  }

  override restoreVisibility(): void {
    this.hidden.forEach((o) => (o.visible = true));
    this.hidden = [];
  }
}

export class PostFx {
  private composer: EffectComposer;
  private target: WebGLRenderTarget;
  private gtao: QgGtaoPass;
  private bloom: UnrealBloomPass;

  constructor(renderer: WebGLRenderer, scene: Scene, camera: OrthographicCamera, w: number, h: number) {
    const pr = renderer.getPixelRatio();
    this.target = new WebGLRenderTarget(w * pr, h * pr, { type: HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, this.target);
    this.composer.addPass(new RenderPass(scene, camera));
    this.gtao = new QgGtaoPass(scene, camera, w * pr, h * pr);
    this.gtao.blendIntensity = 0.85;
    this.gtao.updateGtaoMaterial({ radius: 0.55, distanceExponent: 1.4, thickness: 1.2, scale: 1, samples: 16, distanceFallOff: 1 });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, rings: 2, samples: 12 });
    this.composer.addPass(this.gtao);
    this.bloom = new UnrealBloomPass(new Vector2(w, h), 0.38, 0.45, 1.05);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
  }

  /** Thème clair : sols et murs déjà très lumineux, le bloom ne doit prendre que les vraies sources. */
  setTheme(light: boolean): void {
    this.bloom.threshold = light ? 1.6 : 1.05;
    this.bloom.strength = light ? 0.22 : 0.38;
    this.gtao.blendIntensity = light ? 0.75 : 0.85;
  }

  setSize(w: number, h: number): void {
    this.composer.setSize(w, h);
  }

  render(): void {
    this.composer.render();
  }

  dispose(): void {
    this.gtao.dispose();
    this.bloom.dispose();
    this.composer.dispose();
    this.target.dispose();
  }
}
