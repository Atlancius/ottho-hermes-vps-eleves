// Apparence des agents : quel modèle de robot représente chaque agent (QG 3D, avatars, fiches).
// Source de vérité : le gateway (GET /api/appearance, PUT /api/appearance/:agentId), stocké dans la base du cockpit.
// Sans choix explicite, la règle par défaut s'applique (rôle et nature de l'agent).
// Store partagé au niveau du module : un changement fait dans une fiche se voit tout de suite dans le QG et les avatars.

import { useSyncExternalStore } from "react";
import { api, put } from "./api";

export type RobotModel = "m01" | "m02" | "m03" | "s01" | "s02" | "s03" | "f01" | "f02" | "f03";

export type RobotModelInfo = {
  id: RobotModel;
  label: string;
  /** « manga » : kit Hermes Manga Chibi ; « classique » : premier kit du cockpit. */
  family: "manga" | "classique";
  /** Modèle « mini » (≈ 2/3 de la taille des grands). */
  mini?: boolean;
};

export const ROBOT_MODELS: RobotModelInfo[] = [
  { id: "m01", label: "Ivoire et orange", family: "manga" },
  { id: "m02", label: "Prune et menthe", family: "manga" },
  { id: "m03", label: "Mini corail", family: "manga", mini: true },
  { id: "s01", label: "Ivoire et or", family: "classique" },
  { id: "s02", label: "Corail et laiton", family: "classique" },
  { id: "s03", label: "Turquoise et ivoire", family: "classique" },
  { id: "f01", label: "Feutrine sauge", family: "classique" },
  { id: "f02", label: "Feutrine orange", family: "classique" },
  { id: "f03", label: "Feutrine lilas", family: "classique" },
];

export const ROBOT_MODEL_IDS = ROBOT_MODELS.map((m) => m.id);

export function isRobotModel(v: unknown): v is RobotModel {
  return typeof v === "string" && (ROBOT_MODEL_IDS as string[]).includes(v);
}

type AgentLike = { id: string; role?: string | null; kind?: string | null };

/** Règle par défaut (sans choix explicite) : Maître et cadres → M01, sous-agents → M03, tous les autres → M02. */
export function defaultModelFor(a: Omit<AgentLike, "id">): RobotModel {
  if (a.kind !== "paperclip" && (a.role === "maitre" || a.role === "cadre")) return "m01";
  if (a.role === "sous-agent") return "m03";
  return "m02";
}

// ---------------------------------------------------------------------------
// Store partagé

type Snapshot = { assignments: Record<string, RobotModel>; ready: boolean };

let snap: Snapshot = { assignments: {}, ready: false };
let loading: Promise<void> | null = null;
const subs = new Set<() => void>();

function emit(next: Snapshot) {
  snap = next;
  for (const f of subs) f();
}

const same = (a: Record<string, RobotModel>, b: Record<string, RobotModel>) => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
};

async function load(): Promise<void> {
  try {
    const r = await api<{ assignments?: Record<string, unknown> }>("/api/appearance");
    const out: Record<string, RobotModel> = {};
    for (const [k, v] of Object.entries(r?.assignments ?? {})) if (isRobotModel(v)) out[k] = v;
    // Rien de changé : pas de nouvel instantané (évite de resynchroniser le QG pour rien).
    if (snap.ready && same(snap.assignments, out)) return;
    emit({ assignments: out, ready: true });
  } catch {
    // Apparence indisponible : la règle par défaut s'applique, rien ne bloque l'affichage.
    emit({ ...snap, ready: true });
  } finally {
    loading = null;
  }
}

// Synchronisation : un choix fait dans un autre onglet (même navigateur) arrive tout de suite par BroadcastChannel ;
// un choix fait sur un autre appareil arrive au retour sur la page ou au plus tard en 30 s.
const channel: BroadcastChannel | null = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("cockpit-appearance");
let poll = 0;
const refresh = () => {
  if (document.visibilityState === "visible") void reloadAppearance();
};

function startSync() {
  if (channel) channel.onmessage = () => void reloadAppearance();
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
  poll = window.setInterval(refresh, 30_000);
}
function stopSync() {
  if (channel) channel.onmessage = null;
  window.removeEventListener("focus", refresh);
  document.removeEventListener("visibilitychange", refresh);
  window.clearInterval(poll);
}

function subscribe(f: () => void) {
  if (!subs.size) startSync();
  subs.add(f);
  if (!snap.ready && !loading) loading = load();
  return () => {
    subs.delete(f);
    if (!subs.size) stopSync();
  };
}

/** Recharge depuis le serveur (après une action externe). */
export function reloadAppearance(): Promise<void> {
  if (!loading) loading = load();
  return loading;
}

/** Choisit le modèle d'un agent (`null` = revenir à la règle par défaut). Mise à jour optimiste, annulée en cas d'échec. */
export async function setAgentModel(agentId: string, model: RobotModel | null): Promise<void> {
  const before = snap;
  const next = { ...snap.assignments };
  if (model) next[agentId] = model;
  else delete next[agentId];
  emit({ assignments: next, ready: true });
  try {
    await put(`/api/appearance/${encodeURIComponent(agentId)}`, { model });
    channel?.postMessage({ agentId, model });
  } catch (e) {
    emit(before);
    throw e;
  }
}

export function modelOf(agent: AgentLike, assignments: Record<string, RobotModel> = snap.assignments): RobotModel {
  return assignments[agent.id] ?? defaultModelFor(agent);
}

export function useAppearance() {
  const s = useSyncExternalStore(subscribe, () => snap, () => snap);
  return {
    ready: s.ready,
    assignments: s.assignments,
    modelOf: (agent: AgentLike) => modelOf(agent, s.assignments),
    isCustom: (agentId: string) => agentId in s.assignments,
    set: setAgentModel,
  };
}
