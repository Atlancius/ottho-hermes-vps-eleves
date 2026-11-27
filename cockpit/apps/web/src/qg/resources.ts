// Cache des ressources GPU du QG : géométries, matériaux et textures partagés entre robots.
// Tout ce qui est créé passe par ici, pour un nettoyage complet à l'unmount (disposeAll).

import type { BufferGeometry, Material, Texture } from "three";

export class ResourceCache {
  private geometries = new Map<string, BufferGeometry>();
  private materials = new Map<string, Material>();
  private textures = new Map<string, Texture>();

  /** Version allégée (mobile / petite machine) : géométries moins segmentées, textures plus petites. */
  constructor(readonly lite: boolean) {}

  geometry<T extends BufferGeometry>(key: string, make: () => T): T {
    const hit = this.geometries.get(key);
    if (hit) return hit as T;
    const g = make();
    this.geometries.set(key, g);
    return g;
  }

  material<T extends Material>(key: string, make: () => T): T {
    const hit = this.materials.get(key);
    if (hit) return hit as T;
    const m = make();
    this.materials.set(key, m);
    return m;
  }

  texture<T extends Texture>(key: string, make: () => T): T {
    const hit = this.textures.get(key);
    if (hit) return hit as T;
    const t = make();
    this.textures.set(key, t);
    return t;
  }

  /** Segments adaptés au mode (lite : moitié). */
  seg(full: number): number {
    return this.lite ? Math.max(6, Math.round(full / 2)) : full;
  }

  stats(): { geometries: number; materials: number; textures: number } {
    return { geometries: this.geometries.size, materials: this.materials.size, textures: this.textures.size };
  }

  disposeAll(): void {
    this.geometries.forEach((g) => g.dispose());
    this.materials.forEach((m) => m.dispose());
    this.textures.forEach((t) => t.dispose());
    this.geometries.clear();
    this.materials.clear();
    this.textures.clear();
  }
}
