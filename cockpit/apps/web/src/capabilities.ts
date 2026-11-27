// Fonctions activées sur ce cockpit (GET /api/capabilities), lues une fois après la connexion.
// Une fonction coupée disparaît du menu, de l'accueil, de la palette de commandes et des anomalies.

import { useSyncExternalStore } from "react";
import { api } from "./api";

export const FEATURES = ["paperclip", "files", "storage", "publication", "galaxy", "sas", "console", "heavy", "alignment", "backups", "notify"] as const;
export type Feature = (typeof FEATURES)[number];
export type Capabilities = Record<Feature, boolean>;

const NONE = Object.fromEntries(FEATURES.map((f) => [f, false])) as Capabilities;
let caps: Capabilities = NONE;
let loaded = false;
const listeners = new Set<() => void>();

export function setCapabilities(c: Partial<Capabilities>): void {
  caps = Object.fromEntries(FEATURES.map((f) => [f, c[f] === true])) as Capabilities;
  loaded = true;
  listeners.forEach((l) => l());
}

let pending: Promise<Capabilities> | null = null;
export function loadCapabilities(force = false): Promise<Capabilities> {
  if (pending && !force) return pending;
  pending = api<Partial<Capabilities>>("/api/capabilities").then(
    (c) => { setCapabilities(c ?? {}); return caps; },
    (e) => { pending = null; throw e; },
  );
  return pending;
}

export const capabilitiesLoaded = () => loaded;
export const hasFeature = (f: Feature): boolean => caps[f];
export const getCapabilities = (): Capabilities => caps;

export function useCapabilities(): Capabilities {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => listeners.delete(l); },
    () => caps,
  );
}
