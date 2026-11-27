import type { Context, Hono } from "hono";
import { z } from "zod";
import { clientIp, type SessionInfo } from "./auth";
import { orgWithLive } from "./aggregate";
import { audit, db } from "./db";

// Apparence des agents : quel modèle de robot représente chaque agent (QG 3D, avatars, fiches).
// Préférence d'affichage : session + CSRF exigés (middlewares /api/*), pas de re-confirmation TOTP.
// Contrat client : apps/web/src/appearance.ts.

export const ROBOT_MODEL_IDS = ["m01", "m02", "m03", "s01", "s02", "s03", "f01", "f02", "f03"] as const;
export type RobotModel = (typeof ROBOT_MODEL_IDS)[number];

/** Identifiant d'agent de l'organisation (même forme que les profils Hermes). */
export const AgentIdParam = z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/);
/** `null` = revenir à la règle par défaut. Aucune autre clé acceptée. */
export const AppearanceBody = z.object({ model: z.enum(ROBOT_MODEL_IDS).nullable() }).strict();

export function isRobotModel(v: unknown): v is RobotModel {
  return typeof v === "string" && (ROBOT_MODEL_IDS as readonly string[]).includes(v);
}

export function readAssignments(): Record<string, RobotModel> {
  const out: Record<string, RobotModel> = {};
  for (const r of db.query<{ agent_id: string; model: string }, []>("SELECT agent_id, model FROM agent_appearance").all()) {
    if (isRobotModel(r.model)) out[r.agent_id] = r.model;
  }
  return out;
}

export function writeAssignment(agentId: string, model: RobotModel | null): void {
  if (model === null) db.query("DELETE FROM agent_appearance WHERE agent_id = ?").run(agentId);
  else
    db.query("INSERT INTO agent_appearance (agent_id, model, updated_at) VALUES (?, ?, ?) ON CONFLICT(agent_id) DO UPDATE SET model = excluded.model, updated_at = excluded.updated_at").run(
      agentId, model, Date.now());
}

const actorOf = (c: Context) => ((c.get("session" as never) as SessionInfo | undefined)?.username ?? "anonymous");

export function registerAppearanceRoutes(app: Hono) {
  app.get("/api/appearance", (c) => c.json({ assignments: readAssignments() }));

  app.put("/api/appearance/:agentId", async (c) => {
    const id = AgentIdParam.safeParse(c.req.param("agentId"));
    if (!id.success) return c.json({ error: "invalid", message: "Identifiant d'agent invalide." }, 400);
    const b = AppearanceBody.safeParse(await c.req.json().catch(() => null));
    if (!b.success) return c.json({ error: "invalid", message: "Modèle de robot inconnu." }, 400);
    const org = await orgWithLive();
    if (!org) return c.json({ error: "org_unavailable", message: "Organisation indisponible : réessaie dans un moment." }, 503);
    if (!org.agents.some((a) => a.id === id.data)) return c.json({ error: "not_found", message: "Agent inconnu." }, 404);
    writeAssignment(id.data, b.data.model);
    audit(actorOf(c), "appearance_set", `${id.data} ${b.data.model ?? "défaut"}`, "ok", clientIp(c));
    return c.json({ ok: true, agentId: id.data, model: b.data.model });
  });
}
