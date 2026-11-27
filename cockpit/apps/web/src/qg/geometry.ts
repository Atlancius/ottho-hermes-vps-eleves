// Géométries procédurales maison (pas de dépendance aux exemples three).

import { BoxGeometry, BufferAttribute, ExtrudeGeometry, Shape, ShapeGeometry, SphereGeometry, Vector3, type BufferGeometry } from "three";

/**
 * Boîte aux arêtes arrondies : grille de boîte resserrée près des arêtes,
 * puis projection radiale des sommets sur les quarts de cylindre / huitièmes de sphère.
 */
export function roundedBoxGeometry(w: number, h: number, d: number, radius: number, smooth = 4): BufferGeometry {
  const r = Math.min(radius, w / 2, h / 2, d / 2) * 0.999;
  const n = smooth * 2 + 1;
  const g = new BoxGeometry(w, h, d, n, n, n);
  const pos = g.getAttribute("position");
  const nor = g.getAttribute("normal");
  const half = new Vector3(w / 2, h / 2, d / 2);
  const p = new Vector3();
  const inner = new Vector3();
  const delta = new Vector3();

  // Répartit les sommets : `smooth` segments dans chaque bande d'arrondi, un segment plat au milieu.
  const remap = (v: number, hs: number): number => {
    const f = (v + hs) / (2 * hs);
    const i = Math.round(f * n);
    if (i <= smooth) return -hs + (r * i) / smooth;
    if (i >= n - smooth) return hs - (r * (n - i)) / smooth;
    return v;
  };

  for (let i = 0; i < pos.count; i++) {
    p.set(remap(pos.getX(i), half.x), remap(pos.getY(i), half.y), remap(pos.getZ(i), half.z));
    inner.set(
      Math.max(-half.x + r, Math.min(half.x - r, p.x)),
      Math.max(-half.y + r, Math.min(half.y - r, p.y)),
      Math.max(-half.z + r, Math.min(half.z - r, p.z)),
    );
    delta.subVectors(p, inner);
    if (delta.lengthSq() > 1e-12) {
      delta.normalize();
      p.copy(inner).addScaledVector(delta, r);
      nor.setXYZ(i, delta.x, delta.y, delta.z);
    }
    pos.setXYZ(i, p.x, p.y, p.z);
  }
  pos.needsUpdate = true;
  nor.needsUpdate = true;
  g.computeBoundingSphere();
  return g;
}

function roundedRectShape(w: number, h: number, r: number): Shape {
  const s = new Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

/** Panneau plat à coins arrondis, UV normalisés sur [0,1] (écran facial, poche, étiquette). */
export function roundedPanelGeometry(w: number, h: number, r: number, curveSegments = 8): BufferGeometry {
  const g = new ShapeGeometry(roundedRectShape(w, h, r), curveSegments);
  const pos = g.getAttribute("position");
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    uv[i * 2] = (pos.getX(i) + w / 2) / w;
    uv[i * 2 + 1] = (pos.getY(i) + h / 2) / h;
  }
  g.setAttribute("uv", new BufferAttribute(uv, 2));
  return g;
}

/**
 * Calotte de sphère tournée vers +z (visière). phiLength : largeur angulaire, thetaLength : hauteur.
 * Les UV couvrent [0,1] sur la calotte : la texture s'y dessine telle quelle.
 */
export function frontCapGeometry(radius: number, phiLength: number, thetaLength: number, segW: number, segH: number, thetaCenter = Math.PI / 2): BufferGeometry {
  return new SphereGeometry(radius, segW, segH, Math.PI / 2 - phiLength / 2, phiLength, thetaCenter - thetaLength / 2, thetaLength);
}

/**
 * Ailette de messager (petite aile à trois plumes). Dessinée dans le plan YZ :
 * hauteur ≈ size, pointe vers l'arrière (-z), épaisseur selon x.
 */
export function wingletGeometry(size: number, thickness: number, curveSegments = 8): BufferGeometry {
  const s = new Shape();
  const k = size;
  // Coordonnées de forme : x = vers l'arrière, y = vers le haut.
  s.moveTo(0, 0);
  s.bezierCurveTo(-0.05 * k, 0.45 * k, 0.1 * k, 0.85 * k, 0.55 * k, 1.0 * k);
  s.quadraticCurveTo(0.78 * k, 1.02 * k, 0.72 * k, 0.8 * k);
  s.quadraticCurveTo(0.98 * k, 0.76 * k, 0.88 * k, 0.55 * k);
  s.quadraticCurveTo(1.08 * k, 0.45 * k, 0.9 * k, 0.3 * k);
  s.bezierCurveTo(0.65 * k, 0.12 * k, 0.3 * k, 0.0 * k, 0, 0);
  const g = new ExtrudeGeometry(s, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: thickness * 0.45,
    bevelSize: thickness * 0.5,
    bevelSegments: 2,
    curveSegments,
  });
  g.translate(0, 0, -thickness / 2);
  // Plan XY → plan YZ : x de forme → -z monde (vers l'arrière), extrusion → x.
  g.rotateY(Math.PI / 2);
  g.computeVertexNormals();
  return g;
}
