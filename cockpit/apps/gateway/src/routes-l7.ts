import type { Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { CELL_ID_RE, type CellId } from "./config";
import { clientIp, requireFreshTotp, type SessionInfo } from "./auth";
import { cellApi, clearCellCache, knownCell } from "./cells";
import { trackChannel } from "./channels";
import { audit } from "./db";
import { hostd, hostdCached, invalidate } from "./hostd";
import { resetOrgCache } from "./aggregate";

// Activité en temps réel et cycle de vie des agents (assistant, sommeil, suppression).

const actorOf = (c: Context) => ((c.get("session" as never) as SessionInfo | undefined)?.username ?? "anonymous");
type AnyObj = Record<string, any>;
const out = (c: Context, r: { ok: true; data: unknown } | { ok: false; error: string; message?: string }, status = 400) =>
  r.ok ? c.json((r.data ?? { ok: true }) as object) : c.json({ error: r.error, message: r.message ?? "Refusé." }, r.error === "unreachable" || r.error === "timeout" ? 503 : status as 400);
const body = (c: Context) => c.req.json().catch(() => null);

// ---------- organisation.yaml : sérialisation au format du fichier (une ligne par agent) ----------
const q = (v: unknown): string => {
  if (v === null || v === undefined) return "null";
  if (typeof v === "boolean" || typeof v === "number") return String(v);
  const s = String(v);
  return /^[a-z0-9][a-z0-9_.-]*$/i.test(s) && !/^(null|true|false|yes|no|on|off|~)$/i.test(s) && !/^\d/.test(s) ? s : JSON.stringify(s);
};
const flow = (o: AnyObj, keys: string[]) => "{" + keys.filter((k) => o[k] !== undefined).map((k) => `${k}: ${Array.isArray(o[k]) ? "[" + o[k].map(q).join(", ") + "]" : q(o[k])}`).join(", ") + "}";
const AGENT_KEYS = ["id", "kind", "cell", "profile", "role", "name", "status", "reports_to", "bot", "chat", "note"];

export function orgToYaml(org: AnyObj): string {
  const lines = [
    "# Organisation du système Hermes : Maître (role: maitre), cadres, équipes.",
    "# Lue par le cockpit.",
    "# Écrite par cockpit-hostd (assistant du cockpit) ou à la main sur l'hôte.",
    `version: ${org.version}`,
    `updated: ${JSON.stringify(new Date().toISOString().slice(0, 10))}`,
    "",
    "cells:",
    ...Object.entries(org.cells ?? {}).map(([k, v]) => `  ${k}: ${flow(v as AnyObj, ["label", "color"])}`),
    "",
    "agents:",
    ...(org.agents ?? []).map((a: AnyObj) => `  - ${flow(a, AGENT_KEYS)}`),
    "",
    "teams:",
    ...(org.teams ?? []).map((t: AnyObj) => `  - ${flow(t, ["id", "lead", "members"])}`),
    "",
  ];
  return lines.join("\n");
}

async function editOrg(c: Context, what: string, mutate: (org: AnyObj) => string | null) {
  const cur = await hostd<{ org: AnyObj; sha256: string }>("org_read", {});
  if (!cur.ok) return { ok: false as const, error: cur.error, message: cur.message ?? "Organisation illisible." };
  const org = structuredClone(cur.data.org);
  const err = mutate(org);
  if (err) return { ok: false as const, error: "invalid", message: err };
  const w = await hostd("org_write", { content: orgToYaml(org), expected_sha256: cur.data.sha256 });
  invalidate("org_read");
  resetOrgCache();
  clearCellCache();
  audit(actorOf(c), "org_write", what, w.ok ? "ok" : w.error, clientIp(c));
  return w.ok ? { ok: true as const, data: w.data } : { ok: false as const, error: w.error, message: w.message ?? "Écriture refusée." };
}

const Cell = z.string().regex(CELL_ID_RE);
const Profile = z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/);
const Role = z.enum(["cadre", "equipe", "perso", "systeme"]);

export function registerL7Routes(app: Hono) {
  // ---------- Activité en temps réel (QG, Accueil) : qui travaille, qui donne un ordre à qui ----------
  app.get("/api/activity", async (c) => out(c, await hostdCached("activity_now", 2_000)));
  app.get("/api/activity/stream", (c) => streamSSE(c, async (stream) => {
    let alive = true;
    const stop = () => { alive = false; };
    stream.onAbort(stop);
    const untrack = trackChannel((c.get("session" as never) as SessionInfo).idHash, () => { stop(); void stream.close(); });
    let last = "";
    for (let i = 0; alive && i < 900; i++) { // ~1 h max par connexion, le navigateur se reconnecte seul
      const r = await hostdCached<AnyObj>("activity_now", 2_000);
      const data = JSON.stringify(r.ok ? r.data : { error: r.error, asOf: Date.now() });
      if (alive && (data !== last || i % 5 === 0)) { await stream.writeSSE({ event: "activity", data }); last = data; }
      if (alive) await stream.sleep(4_000);
    }
    untrack();
  }));

  // ---------- Cycle de vie des agents (assistant) ----------
  const Create = z.object({
    cell: Cell, profile: Profile, name: z.string().min(2).max(60), role: Role, reportsTo: z.string().max(60).nullable(),
    template: Profile, soul: z.string().min(20).max(100_000), description: z.string().max(300).optional(),
    chat: z.boolean().default(true), botToken: z.string().regex(/^\d{6,12}:[A-Za-z0-9_-]{30,50}$/).optional(),
  });
  app.post("/api/lifecycle/agents", async (c) => {
    const gate = requireFreshTotp(c); if (gate) return gate;
    const b = Create.safeParse(await body(c));
    if (!b.success) return c.json({ error: "invalid", message: "Champs invalides : " + b.error.issues.map((i) => i.path.join(".")).join(", ") }, 400);
    const d = b.data; const cell = d.cell as CellId;
    if (!knownCell(cell)) return c.json({ error: "invalid", message: "Cellule inconnue." }, 400);
    // 0. L'organisation accepterait-elle cet agent ? Vérifié avant de créer quoi que ce soit dans Hermes : sinon un
    //    identifiant déjà pris ou un rattachement inconnu laisserait un profil orphelin.
    const refusal = (org: AnyObj): string | null => {
      if (org.agents.some((a: AnyObj) => a.id === d.profile)) return `L'identifiant ${d.profile} existe déjà dans l'organisation.`;
      if (d.reportsTo && !org.agents.some((a: AnyObj) => a.id === d.reportsTo)) return `Rattachement inconnu : ${d.reportsTo}.`;
      return null;
    };
    const cur = await hostd<{ org: AnyObj }>("org_read", {});
    if (!cur.ok) return out(c, cur, 502);
    const no = refusal(cur.data.org);
    if (no) return c.json({ error: "invalid", message: no }, 409);
    const steps: Array<{ step: string; ok: boolean; detail?: string }> = [];
    // 1. Profil natif, cloné d'un profil existant de la cellule (garde-fous : approvals, liste deny, toolsets, hooks).
    const created = await cellApi<AnyObj>(cell, "/api/profiles", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: d.profile, clone_from: d.template, clone_all: false, clone_channels: false, description: d.description ?? d.name }) }, 60_000);
    steps.push({ step: "profil créé (clone des réglages de " + d.template + ")", ok: created.ok, detail: created.ok ? undefined : String(created.status) });
    if (!created.ok) { audit(actorOf(c), "agent_create", `${cell}/${d.profile}`, "profile_failed", clientIp(c)); return c.json({ error: "profile", message: `Création du profil refusée par Hermes (${created.status}).`, steps }, 502); }
    // 2. SOUL de départ.
    const soul = await cellApi(cell, `/api/profiles/${d.profile}/soul`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: d.soul }) }, 15_000);
    steps.push({ step: "SOUL de départ", ok: soul.ok });
    // 3. Bot Telegram facultatif (jeton jamais journalisé).
    if (d.botToken) {
      const t = await hostd("profile_set_bot_token", { cell, profile: d.profile, token: d.botToken });
      steps.push({ step: "bot Telegram (actif au prochain redémarrage de la cellule)", ok: t.ok, detail: t.ok ? undefined : t.message });
    }
    // 4. Organisation.
    const o = await editOrg(c, `add ${d.profile}`, (org) => {
      const err = refusal(org); if (err) return err;
      org.agents.push({ id: d.profile, kind: "hermes", cell, profile: d.profile, role: d.role, name: d.name, status: "active", reports_to: d.reportsTo, bot: !!d.botToken, chat: d.chat });
      if (d.role === "equipe" && d.reportsTo) {
        const team = org.teams.find((t: AnyObj) => t.lead === d.reportsTo);
        if (team) team.members.push(d.profile); else org.teams.push({ id: `equipe-${d.reportsTo}`, lead: d.reportsTo, members: [d.profile] });
      }
      return null;
    });
    steps.push({ step: "organisation.yaml mis à jour", ok: o.ok, detail: o.ok ? undefined : o.message });
    audit(actorOf(c), "agent_create", `${cell}/${d.profile}`, steps.every((s) => s.ok) ? "ok" : "partial", clientIp(c));
    return c.json({ ok: steps.every((s) => s.ok), steps });
  });

  app.post("/api/lifecycle/agents/:id/sleep", async (c) => {
    const gate = requireFreshTotp(c); if (gate) return gate;
    const b = z.object({ sleeping: z.boolean() }).safeParse(await body(c));
    if (!b.success) return c.json({ error: "invalid" }, 400);
    const cur = await hostd<{ org: AnyObj }>("org_read", {});
    const a = cur.ok ? cur.data.org.agents.find((x: AnyObj) => x.id === c.req.param("id")) : null;
    if (!a || a.kind !== "hermes") return c.json({ error: "not_found", message: "Agent Hermes inconnu." }, 404);
    const s = await hostd<AnyObj>("profile_sleep", { cell: a.cell, profile: a.profile, sleeping: b.data.sleeping });
    if (!s.ok) return out(c, s, 403);
    const o = await editOrg(c, `${b.data.sleeping ? "sleep" : "wake"} ${a.id}`, (org) => { const x = org.agents.find((y: AnyObj) => y.id === a.id); x.status = b.data.sleeping ? "sleeping" : "active"; return null; });
    return c.json({ ok: o.ok, profile: s.data, org: o.ok ? "ok" : o.message });
  });

  app.patch("/api/lifecycle/agents/:id", async (c) => {
    const gate = requireFreshTotp(c); if (gate) return gate;
    const b = z.object({ name: z.string().min(2).max(60).optional(), role: Role.optional(), reportsTo: z.string().max(60).nullable().optional(), chat: z.boolean().optional() }).safeParse(await body(c));
    if (!b.success) return c.json({ error: "invalid" }, 400);
    const id = c.req.param("id");
    const o = await editOrg(c, `patch ${id}`, (org) => {
      const a = org.agents.find((x: AnyObj) => x.id === id); if (!a) return "Agent inconnu.";
      if (b.data.reportsTo !== undefined) {
        if (b.data.reportsTo && !org.agents.some((x: AnyObj) => x.id === b.data.reportsTo)) return "Rattachement inconnu.";
        if (b.data.reportsTo === id) return "Un agent ne peut pas se rattacher à lui-même.";
        for (const t of org.teams) t.members = t.members.filter((m: string) => m !== id);
        a.reports_to = b.data.reportsTo;
        if ((b.data.role ?? a.role) === "equipe" && b.data.reportsTo) {
          const team = org.teams.find((t: AnyObj) => t.lead === b.data.reportsTo);
          if (team) team.members.push(id); else org.teams.push({ id: `equipe-${b.data.reportsTo}`, lead: b.data.reportsTo, members: [id] });
        }
        org.teams = org.teams.filter((t: AnyObj) => t.members.length);
      }
      if (b.data.name) a.name = b.data.name;
      if (b.data.role) a.role = b.data.role;
      if (b.data.chat !== undefined) a.chat = b.data.chat;
      return null;
    });
    return out(c, o);
  });

  app.delete("/api/lifecycle/agents/:id", async (c) => {
    const gate = requireFreshTotp(c); if (gate) return gate;
    const b = z.object({ confirm: z.string() }).safeParse(await body(c));
    const id = c.req.param("id");
    if (!b.success || b.data.confirm !== id) return c.json({ error: "confirm", message: "Retape l'identifiant exact de l'agent pour confirmer." }, 400);
    const cur = await hostd<{ org: AnyObj }>("org_read", {});
    const a = cur.ok ? cur.data.org.agents.find((x: AnyObj) => x.id === id) : null;
    if (!a || a.kind !== "hermes" || !knownCell(a.cell)) return c.json({ error: "not_found", message: "Agent Hermes inconnu." }, 404);
    if (a.profile === "default" || a.role === "maitre" || a.role === "systeme") return c.json({ error: "protected", message: "Le maître et les profils système ne se suppriment pas depuis le cockpit." }, 403);
    if (cur.ok && cur.data.org.agents.some((x: AnyObj) => x.reports_to === id)) return c.json({ error: "has_reports", message: "Des agents lui sont rattachés : rattache-les ailleurs d'abord." }, 409);
    const steps: Array<{ step: string; ok: boolean; detail?: string }> = [];
    const bk = await hostd<{ path: string }>("profile_backup", { cell: a.cell, profile: a.profile }, 1_000_000);
    // Profil déjà absent (suppression interrompue la fois d'avant) : Hermes doit le confirmer, sinon rien n'est supprimé.
    let gone = false;
    if (!bk.ok && bk.error === "not_found") {
      const list = await cellApi<{ profiles: Array<{ name: string }> }>(a.cell as CellId, "/api/profiles");
      gone = !!list.data?.profiles && !list.data.profiles.some((p) => p.name === a.profile);
    }
    steps.push({ step: gone ? "profil déjà absent, rien à sauvegarder" : "sauvegarde du profil", ok: bk.ok || gone, detail: bk.ok ? bk.data.path : gone ? undefined : bk.message });
    if (!bk.ok && !gone) return c.json({ error: "backup", message: "Sauvegarde impossible : suppression annulée.", steps }, 500);
    const del = gone ? { ok: true, status: 404 } : await cellApi(a.cell as CellId, `/api/profiles/${a.profile}`, { method: "DELETE" }, 60_000);
    const deleted = del.ok || del.status === 404;
    if (!gone) steps.push({ step: "profil supprimé dans Hermes", ok: deleted, detail: deleted ? undefined : del.status ? String(del.status) : "cellule injoignable" });
    if (!deleted) {
      // Hermes garde le profil : le laisser dans l'organisation, sinon l'agent continue de tourner sans être visible.
      audit(actorOf(c), "agent_delete", `${a.cell}/${a.profile}`, "profile_failed", clientIp(c));
      return c.json({ error: "profile", message: `Hermes n'a pas supprimé le profil (${del.status || "cellule injoignable"}) : l'agent reste dans l'organisation. Réessaie quand la cellule répond.`, steps }, 502);
    }
    const o = await editOrg(c, `remove ${id}`, (org) => {
      org.agents = org.agents.filter((x: AnyObj) => x.id !== id);
      for (const t of org.teams) t.members = t.members.filter((m: string) => m !== id);
      org.teams = org.teams.filter((t: AnyObj) => t.members.length);
      return null;
    });
    steps.push({ step: "organisation.yaml mis à jour", ok: o.ok, detail: o.ok ? undefined : o.message });
    audit(actorOf(c), "agent_delete", `${a.cell}/${a.profile}`, steps.every((s) => s.ok) ? "ok" : "partial", clientIp(c));
    return c.json({ ok: steps.every((s) => s.ok), steps, backup: bk.ok ? bk.data.path : null });
  });

  // Profils existants d'une cellule (modèle de départ de l'assistant).
  app.get("/api/lifecycle/templates", async (c) => {
    const cell = Cell.safeParse(c.req.query("cell"));
    if (!cell.success || !knownCell(cell.data)) return c.json({ error: "invalid" }, 400);
    const r = await cellApi<{ profiles: Array<{ name: string; model?: string; description?: string }> }>(cell.data, "/api/profiles");
    return r.ok && r.data ? c.json(r.data.profiles.filter((p) => p.name !== "default").map((p) => ({ name: p.name, model: p.model ?? null, description: p.description ?? "" }))) : c.json({ error: "upstream" }, 502);
  });
}
