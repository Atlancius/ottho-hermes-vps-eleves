// Mode démo, lot L7 : cycle de vie des agents (assistant de création, pause, édition, suppression).
// Formes alignées sur apps/gateway/src/routes-l7.ts. Chargé uniquement par mock.ts.

import type { Method } from "./api";
import { mockNow } from "./mockClock";

type R = { status: number; body: unknown };
const ok = (body: unknown): R => ({ status: 200, body });
const err = (status: number, error: string, message: string): R => ({ status, body: { error, message } });
const now = mockNow;

export type OrgHooks = {
  /** Identifiants des cellules de la démo (ordre de cells.json). */
  cells: () => string[];
  agents: () => Array<{ id: string; kind: string; cell?: string; profile?: string; role: string; name: string; status: string; reports_to: string | null; chat: boolean; bot: boolean }>;
  add: (a: { id: string; cell: string; profile: string; role: string; name: string; reports_to: string | null; chat: boolean; bot: boolean }) => void;
  update: (id: string, patch: Record<string, unknown>) => void;
  remove: (id: string) => void;
};

const ROLES = ["cadre", "equipe", "perso", "systeme"];

export function routeL7(method: Method, url: URL, body: unknown, needTotp: () => R | null, pushAudit: (a: string, t: string, r?: string) => void, org: OrgHooks): R | null {
  const p = url.pathname;
  const b = (body ?? {}) as Record<string, unknown>;
  const knownCell = (c: unknown): c is string => typeof c === "string" && org.cells().includes(c);

  if (method === "GET" && p === "/api/lifecycle/templates") {
    const cell = url.searchParams.get("cell");
    if (!knownCell(cell)) return err(400, "invalid", "Cellule invalide.");
    const list = org.agents().filter((a) => a.kind === "hermes" && a.cell === cell && a.profile && a.profile !== "default");
    return ok(list.map((a) => ({ name: a.profile, model: a.role === "maitre" ? "claude-opus-5" : "claude-sonnet-5", description: `${a.name} (${a.role})` })));
  }
  if (method === "POST" && p === "/api/lifecycle/agents") {
    const t = needTotp();
    if (t) return t;
    const profile = String(b.profile ?? "");
    if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(profile) || typeof b.soul !== "string" || b.soul.length < 20 || !ROLES.includes(String(b.role))) return err(400, "invalid", "Champs invalides : profile, role, soul");
    if (!knownCell(b.cell)) return err(400, "invalid", "Cellule inconnue.");
    if (org.agents().some((a) => a.id === profile)) return err(400, "invalid", `L'identifiant ${profile} existe déjà dans l'organisation.`);
    const reportsTo = typeof b.reportsTo === "string" && b.reportsTo ? b.reportsTo : null;
    if (reportsTo && !org.agents().some((a) => a.id === reportsTo)) return err(400, "invalid", `Rattachement inconnu : ${reportsTo}.`);
    org.add({ id: profile, cell: b.cell, profile, role: String(b.role), name: String(b.name), reports_to: reportsTo, chat: b.chat !== false, bot: !!b.botToken });
    pushAudit("agent_create", `${b.cell}/${profile}`);
    const steps = [
      { step: `profil créé (clone des réglages de ${b.template})`, ok: true },
      { step: "SOUL de départ", ok: true },
      ...(b.botToken ? [{ step: "bot Telegram (actif au prochain redémarrage de la cellule)", ok: true }] : []),
      { step: "organisation.yaml mis à jour", ok: true },
    ];
    return ok({ ok: true, steps });
  }
  let m = p.match(/^\/api\/lifecycle\/agents\/([^/]+)\/sleep$/);
  if (m && method === "POST") {
    const t = needTotp();
    if (t) return t;
    const id = decodeURIComponent(m[1]);
    const a = org.agents().find((x) => x.id === id);
    if (!a || a.kind !== "hermes") return err(404, "not_found", "Agent Hermes inconnu.");
    org.update(id, { status: b.sleeping ? "sleeping" : "active" });
    pushAudit(b.sleeping ? "agent_sleep" : "agent_wake", id);
    return ok({ ok: true, profile: { sleeping: !!b.sleeping }, org: "ok" });
  }
  m = p.match(/^\/api\/lifecycle\/agents\/([^/]+)$/);
  if (m && method === "PATCH") {
    const t = needTotp();
    if (t) return t;
    const id = decodeURIComponent(m[1]);
    if (!org.agents().some((x) => x.id === id)) return err(400, "invalid", "Agent inconnu.");
    if (b.reportsTo === id) return err(400, "invalid", "Un agent ne peut pas se rattacher à lui-même.");
    const patch: Record<string, unknown> = {};
    if (typeof b.name === "string") patch.name = b.name;
    if (typeof b.role === "string") patch.role = b.role;
    if (b.reportsTo !== undefined) patch.reports_to = b.reportsTo;
    if (typeof b.chat === "boolean") patch.chat = b.chat;
    org.update(id, patch);
    pushAudit("org_write", `patch ${id}`);
    return ok({ ok: true });
  }
  if (m && method === "DELETE") {
    const t = needTotp();
    if (t) return t;
    const id = decodeURIComponent(m[1]);
    if (b.confirm !== id) return err(400, "confirm", "Retape l'identifiant exact de l'agent pour confirmer.");
    const a = org.agents().find((x) => x.id === id);
    if (!a || a.kind !== "hermes") return err(404, "not_found", "Agent Hermes inconnu.");
    if (a.profile === "default" || a.role === "maitre" || a.role === "systeme") return err(403, "protected", "Le maître et les profils système ne se suppriment pas depuis le cockpit.");
    if (org.agents().some((x) => x.reports_to === id)) return err(409, "has_reports", "Des agents lui sont rattachés : rattache-les ailleurs d'abord.");
    const backup = `/var/backups/cockpit/profile-${a.cell}-${a.profile}-${new Date(now()).toISOString().slice(0, 19).replace(/[-:]/g, "")}Z.tar.gz`;
    org.remove(id);
    pushAudit("agent_delete", `${a.cell}/${a.profile}`);
    return ok({ ok: true, steps: [{ step: "sauvegarde du profil", ok: true, detail: backup }, { step: "profil supprimé dans Hermes", ok: true }, { step: "organisation.yaml mis à jour", ok: true }], backup });
  }
  return null;
}
