import { Hono } from "hono";
import { existsSync, statSync } from "node:fs";
import { join, normalize, resolve } from "node:path";
import { z } from "zod";
import { env, secureCookies, type CellId } from "./config";
import { agentMessages, loadOrg, orgWithLive, overview, sessionsOf } from "./aggregate";
import { clientIp, ensureEnrollToken, readSession, registerAuthRoutes, requireCsrfHeader, requireFreshTotp, requireSession, type SessionInfo } from "./auth";
import { allCellMeta, cellIds, knownCell } from "./cells";
import { audit, db } from "./db";
import { capabilities, enabled, featureOfPath, refreshFeatures } from "./features";
import { hostd, hostdCached, invalidate } from "./hostd";
import { notify } from "./notify";
import { orgCheckDue, orgCheckTimeZone } from "./orgcheck";
import { paperclipAgents, paperclipGet, paperclipSend } from "./paperclip";
import { CELL_PREFIX, EMBED_CSS, proxyHttp, tryUpgrade, wsHandlers, type WsData } from "./proxy";
import { CHAT_WS, chatWsHandlers, newChatState, type ChatWsData } from "./chat";
import { registerL6Routes } from "./routes-l6";
import { registerL7Routes } from "./routes-l7";
import { registerAppearanceRoutes } from "./appearance";
import { isSafeNext, issueTicket, nativeEnabled, nativeFrameHeaders, nativeHost, readNativeSession, redeemTicket } from "./native";

const app = new Hono();
const actorOf = (c: { get: (k: never) => unknown }) => ((c.get("session" as never) as SessionInfo | undefined)?.username ?? "anonymous");

// ---------- En-têtes de sécurité ----------
app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "same-origin");
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (secureCookies) c.header("Strict-Transport-Security", "max-age=31536000");
  if (!c.req.path.startsWith("/c/")) {
    c.header("X-Frame-Options", "DENY");
    c.header("Content-Security-Policy",
      `default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' blob:; frame-src 'self' blob: ${env.COCKPIT_NATIVE_ORIGIN}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'`);
  }
});

app.use("/api/*", requireCsrfHeader);
registerAuthRoutes(app);
app.get("/api/health", (c) => c.json({ ok: true }));
app.use("/api/*", async (c, next) => (c.req.path.startsWith("/api/auth/") || c.req.path === "/api/health" ? next() : requireSession(c, next)));

// ---------- Fonctions activables (COCKPIT_FEATURES) ----------
// Une fonction coupée (ou absente de cette édition) répond 501 {error:"disabled"} avant toute route.
app.use("/api/*", async (c, next) => {
  const f = featureOfPath(c.req.path);
  if (f && !enabled(f)) return c.json({ error: "disabled", feature: f, message: "Fonction désactivée sur ce cockpit." }, 501);
  await next();
});
app.get("/api/capabilities", (c) => c.json(capabilities()));
app.get("/api/cells", async (c) => {
  const { org } = await loadOrg();
  return c.json(allCellMeta(org?.cells).map((m) => ({ id: m.id, label: m.label, color: m.color, container: m.container })));
});

// ---------- Vue d'ensemble, organisation, agents ----------
app.get("/api/overview", async (c) => c.json(await overview()));

app.get("/api/org", async (c) => {
  const o = await orgWithLive();
  return o ? c.json(o) : c.json({ error: "org_unavailable", message: "Fichier d'organisation indisponible (cockpit-hostd)." }, 503);
});

async function findAgent(id: string) {
  const o = await orgWithLive();
  return o?.agents.find((a) => a.id === id) ?? null;
}

app.get("/api/agents/:id", async (c) => {
  const a = await findAgent(c.req.param("id"));
  if (!a) return c.json({ error: "not_found", message: "Agent inconnu." }, 404);
  let details: Record<string, unknown> = { soulPreview: null, model: null, sessions: [], nativeBase: a.cell ? `/c/${a.cell}` : null };
  if (a.kind === "hermes" && a.cell && a.profile && knownCell(a.cell)) {
    const { cellApiCached } = await import("./cells");
    const [soul, profs, sessions] = await Promise.all([
      cellApiCached<{ content: string; exists: boolean }>(a.cell, `/api/profiles/${encodeURIComponent(a.profile)}/soul`, 30_000),
      cellApiCached<{ profiles: Array<{ name: string; model?: string }> }>(a.cell, "/api/profiles", 30_000),
      sessionsOf(a.cell, a.profile, 20),
    ]);
    details = {
      soulPreview: soul.data?.exists ? soul.data.content.slice(0, 1500) : null,
      model: profs.data?.profiles.find((p) => p.name === a.profile)?.model ?? null,
      sessions: sessions ?? [], nativeBase: `/c/${a.cell}`,
    };
  }
  return c.json({ ...a, details });
});

app.get("/api/agents/:id/sessions", async (c) => {
  const a = await findAgent(c.req.param("id"));
  if (!a?.cell || !a.profile || !knownCell(a.cell)) return c.json([], 200);
  return c.json((await sessionsOf(a.cell, a.profile, 50)) ?? []);
});

app.get("/api/agents/:id/sessions/:sid/messages", async (c) => {
  const a = await findAgent(c.req.param("id"));
  if (!a?.cell || !a.profile || !knownCell(a.cell)) return c.json({ error: "not_found", message: "Agent sans sessions Hermes." }, 404);
  const sid = c.req.param("sid");
  if (!/^[\w.:-]{6,80}$/.test(sid)) return c.json({ error: "invalid", message: "Identifiant de session invalide." }, 400);
  const m = await agentMessages(a.cell, a.profile, sid);
  return m ? c.json({ messages: m }) : c.json({ error: "upstream", message: "Messages indisponibles." }, 502);
});

// ---------- Serveur (cockpit-hostd) ----------
const fromHostd = async (c: import("hono").Context, op: string, ttl: number, args: Record<string, unknown> = {}) => {
  const r = await hostdCached(op, ttl, args);
  return r.ok ? c.json(r.data as object) : c.json({ error: r.error, message: r.message ?? "cockpit-hostd indisponible." }, 503);
};
app.get("/api/host", (c) => fromHostd(c, "health", 5_000));
app.get("/api/host/containers", (c) => fromHostd(c, "containers", 10_000));
app.get("/api/host/services", (c) => fromHostd(c, "services", 30_000));
app.get("/api/host/logs", (c) => fromHostd(c, "logs", 5_000, { unit: c.req.query("unit") ?? "", lines: Math.min(Number(c.req.query("lines") ?? 200) || 200, 300) }));

app.post("/api/host/containers/:name/:action", async (c) => {
  const gate = requireFreshTotp(c); if (gate) return gate;
  const name = c.req.param("name"), action = c.req.param("action");
  if (!["start", "stop", "restart"].includes(action) || !/^[\w.-]{1,64}$/.test(name)) return c.json({ error: "invalid", message: "Action invalide." }, 400);
  const r = await hostd("container_action", { name, action }, 120_000);
  invalidate("containers", "health");
  audit(actorOf(c), "container_action", `${name} ${action}`, r.ok ? "ok" : r.error, clientIp(c));
  return r.ok ? c.json({ ok: true, message: `${name} : ${action} effectué.` }) : c.json({ error: r.error, message: r.message ?? "Refusé." }, 403);
});

// ---------- Alertes, journal, recherche ----------
app.get("/api/alerts", async (c) => {
  const ov = await overview();
  const read = new Set(db.query<{ alert_id: string }, []>("SELECT alert_id FROM alerts_read").all().map((r) => r.alert_id));
  return c.json(ov.anomalies.map((a) => ({ ...a, kind: "anomaly" as const, read: read.has(a.id) })));
});
app.post("/api/alerts/read-all", async (c) => {
  const b = z.object({ ids: z.array(z.string().max(300)).max(200) }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "invalid" }, 400);
  const ins = db.query("INSERT OR REPLACE INTO alerts_read (alert_id, read_at) VALUES (?, ?)");
  db.transaction(() => { for (const id of b.data.ids) ins.run(id, Date.now()); })();
  return c.json({ ok: true });
});
app.post("/api/alerts/:id/read", (c) => {
  db.query("INSERT OR REPLACE INTO alerts_read (alert_id, read_at) VALUES (?, ?)").run(c.req.param("id").slice(0, 300), Date.now());
  return c.json({ ok: true });
});
app.get("/api/audit", (c) => {
  const limit = Math.min(Number(c.req.query("limit") ?? 200) || 200, 1000);
  return c.json(db.query("SELECT ts, actor, action, target, result, ip FROM audit ORDER BY id DESC LIMIT ?").all(limit));
});

const PAGES: ReadonlyArray<readonly [string, string, (() => boolean)?]> = [["Accueil", "/"], ["Demander", "/demander"], ["Agents", "/agents"], ["Salons", "/salons"], ["QG", "/qg"],
  ["Paperclip", "/paperclip", () => enabled("paperclip")], ["Mémoire", "/memoire", () => enabled("files")], ["Serveur", "/serveur"],
  ["Fichiers", "/fichiers", () => enabled("files") || enabled("storage")], ["Journal", "/journal"]];
app.get("/api/search", async (c) => {
  const q = (c.req.query("q") ?? "").trim().toLowerCase();
  if (!q) return c.json([]);
  const out: Array<{ type: string; title: string; subtitle: string; link: string }> = [];
  for (const [t, l, on] of PAGES) if ((!on || on()) && t.toLowerCase().includes(q)) out.push({ type: "page", title: t, subtitle: "Page", link: l });
  const o = await orgWithLive();
  for (const a of o?.agents ?? []) {
    if (`${a.name} ${a.id} ${a.profile ?? ""} ${a.cell ?? ""}`.toLowerCase().includes(q)) {
      out.push({ type: "agent", title: a.name, subtitle: `${a.cell?.toUpperCase() ?? "Paperclip"} · ${a.role}`, link: `/agents/${a.id}` });
    }
  }
  const ctr = await hostdCached<Array<{ name: string; status: string }>>("containers", 10_000);
  if (ctr.ok) for (const k of ctr.data) if (k.name.toLowerCase().includes(q)) out.push({ type: "container", title: k.name, subtitle: k.status, link: "/serveur" });
  return c.json(out.slice(0, 30));
});

// ---------- Paperclip (fonction `paperclip`) ----------
app.get("/api/paperclip/overview", async (c) => {
  const co = env.COCKPIT_PAPERCLIP_COMPANY;
  const [agents, issues, runs, costs] = await Promise.all([
    paperclipAgents(), paperclipGet(`/api/companies/${co}/issues`), paperclipGet(`/api/companies/${co}/heartbeat-runs`), paperclipGet(`/api/companies/${co}/costs/summary`)]);
  const publicUrl = /^[a-z0-9.-]+(:\d+)?$/i.test(env.COCKPIT_PAPERCLIP_HOST) ? `https://${env.COCKPIT_PAPERCLIP_HOST}` : null;
  return c.json({ agents: agents ?? [], issues: issues ?? [], runs: runs ?? [], costs: costs ?? null, asOf: Date.now(), publicUrl });
});

registerL6Routes(app, findAgent);
registerL7Routes(app);
registerAppearanceRoutes(app);

// ---------- Tickets pour l'origine native (revue H1) ----------
app.post("/api/native/ticket", async (c) => {
  const b = z.object({ next: z.string().max(2000) }).safeParse(await c.req.json().catch(() => null));
  if (!b.success || !isSafeNext(b.data.next)) return c.json({ error: "invalid", message: "Chemin natif invalide." }, 400);
  if (!nativeEnabled()) return c.json({ url: b.data.next });
  const s = c.get("session" as never) as SessionInfo;
  return c.json({ url: issueTicket(s.idHash, s.username, b.data.next) + "&next=" + encodeURIComponent(b.data.next) });
});

// ---------- Paperclip : pilotage ----------
const PcId = z.string().regex(/^[0-9a-f-]{36}$/);
const pcReply = (c: import("hono").Context, r: { ok: boolean; status: number; data: unknown }, what: string) => {
  audit(actorOf(c), "paperclip", what, r.ok ? "ok" : String(r.status), clientIp(c));
  return r.ok ? c.json((r.data ?? { ok: true }) as object) : c.json({ error: "paperclip", message: `Paperclip a refusé (${r.status}).` }, r.status === 501 ? 501 : 502);
};
app.get("/api/paperclip/issues/:id", async (c) => {
  const id = PcId.safeParse(c.req.param("id")); if (!id.success) return c.json({ error: "invalid" }, 400);
  const [issue, comments, approvals] = await Promise.all([paperclipGet(`/api/issues/${id.data}`), paperclipGet(`/api/issues/${id.data}/comments`), paperclipGet(`/api/issues/${id.data}/approvals`)]);
  return issue ? c.json({ issue, comments: comments ?? [], approvals: approvals ?? [] }) : c.json({ error: "not_found", message: "Tâche introuvable." }, 404);
});
app.get("/api/paperclip/approvals", async (c) => c.json((await paperclipGet(`/api/companies/${env.COCKPIT_PAPERCLIP_COMPANY}/approvals`)) ?? []));
app.get("/api/paperclip/routines", async (c) => c.json((await paperclipGet(`/api/companies/${env.COCKPIT_PAPERCLIP_COMPANY}/routines`)) ?? []));
app.get("/api/paperclip/runs/:id/log", async (c) => {
  const id = PcId.safeParse(c.req.param("id")); if (!id.success) return c.json({ error: "invalid" }, 400);
  return c.json((await paperclipGet(`/api/heartbeat-runs/${id.data}/log`)) ?? { error: "not_found" });
});
const NewIssue = z.object({ title: z.string().min(3).max(200), description: z.string().max(20000).optional(), assigneeAgentId: PcId.optional(), priority: z.enum(["low", "medium", "high", "urgent"]).optional() });
app.post("/api/paperclip/issues", async (c) => {
  const b = NewIssue.safeParse(await c.req.json().catch(() => null)); if (!b.success) return c.json({ error: "invalid", message: "Titre requis (3–200 car.)." }, 400);
  return pcReply(c, await paperclipSend("POST", `/api/companies/${env.COCKPIT_PAPERCLIP_COMPANY}/issues`, b.data), `create_issue ${b.data.title.slice(0, 60)}`);
});
const IssuePatch = z.object({ status: z.string().max(40).optional(), priority: z.string().max(20).optional(), assigneeAgentId: PcId.nullable().optional(), title: z.string().max(200).optional() });
app.patch("/api/paperclip/issues/:id", async (c) => {
  const id = PcId.safeParse(c.req.param("id")); const b = IssuePatch.safeParse(await c.req.json().catch(() => null));
  if (!id.success || !b.success) return c.json({ error: "invalid" }, 400);
  return pcReply(c, await paperclipSend("PATCH", `/api/issues/${id.data}`, b.data), `patch_issue ${id.data}`);
});
app.post("/api/paperclip/issues/:id/comments", async (c) => {
  const id = PcId.safeParse(c.req.param("id")); const b = z.object({ body: z.string().min(1).max(20000) }).safeParse(await c.req.json().catch(() => null));
  if (!id.success || !b.success) return c.json({ error: "invalid" }, 400);
  return pcReply(c, await paperclipSend("POST", `/api/issues/${id.data}/comments`, { body: b.data.body }), `comment ${id.data}`);
});
app.post("/api/paperclip/approvals/:id/:decision", async (c) => {
  const gate = requireFreshTotp(c); if (gate) return gate;
  const id = PcId.safeParse(c.req.param("id")); const decision = c.req.param("decision");
  if (!id.success || !["approve", "reject", "request-revision"].includes(decision)) return c.json({ error: "invalid" }, 400);
  const b = z.object({ decisionNote: z.string().max(2000).optional() }).safeParse(await c.req.json().catch(() => ({})));
  return pcReply(c, await paperclipSend("POST", `/api/approvals/${id.data}/${decision}`, b.success ? b.data : {}), `approval ${decision} ${id.data}`);
});
app.post("/api/paperclip/agents/:id/:action", async (c) => {
  const id = PcId.safeParse(c.req.param("id")); const action = c.req.param("action");
  if (!id.success || !["pause", "resume", "wakeup", "clear-error"].includes(action)) return c.json({ error: "invalid" }, 400);
  if (action === "pause") { const gate = requireFreshTotp(c); if (gate) return gate; }
  const body = action === "wakeup" ? { source: "on_demand", reason: "Réveil depuis le cockpit", forceFreshSession: false } : {};
  return pcReply(c, await paperclipSend("POST", `/api/agents/${id.data}/${action}`, body), `agent ${action} ${id.data}`);
});
app.post("/api/paperclip/routines/:id/run", async (c) => {
  const id = PcId.safeParse(c.req.param("id")); if (!id.success) return c.json({ error: "invalid" }, 400);
  return pcReply(c, await paperclipSend("POST", `/api/routines/${id.data}/run`, {}), `routine_run ${id.data}`);
});

app.all("/api/*", (c) => c.json({ error: "not_implemented", message: "Pas encore disponible." }, 501));

// ---------- Client statique (SPA) ----------
const staticRoot = resolve(env.COCKPIT_STATIC_DIR);
app.get("*", async (c) => {
  const p = normalize(decodeURIComponent(c.req.path)).replace(/^([/\\])+/, "");
  const file = resolve(join(staticRoot, p));
  if (file.startsWith(staticRoot) && existsSync(file) && statSync(file).isFile()) {
    const res = new Response(Bun.file(file));
    if (p.startsWith("assets/")) res.headers.set("Cache-Control", "public, max-age=31536000, immutable");
    return res;
  }
  const index = join(staticRoot, "index.html");
  return existsSync(index) ? c.html(await Bun.file(index).text()) : c.text("Client non construit.", 503);
});

// ---------- Serveur ----------
await refreshFeatures();
setInterval(() => void refreshFeatures(), 5 * 60_000);
ensureEnrollToken();
type AnyWs = (WsData & { kind?: "proxy" }) | ChatWsData;
const handlersOf = (d: AnyWs) => (d.kind === "chat" ? chatWsHandlers : wsHandlers);
const server = Bun.serve<AnyWs>({
  port: env.COCKPIT_PORT,
  hostname: env.COCKPIT_HOST,
  idleTimeout: 120,
  async fetch(req, srv) {
    const url = new URL(req.url);
    const m = CELL_PREFIX.exec(url.pathname);
    if (CHAT_WS.test(url.pathname) && req.headers.get("upgrade")?.toLowerCase() === "websocket") {
      // Chat avec un agent Hermes : session cockpit exigée, et origine du cockpit seulement (le cookie seul ne
      // suffit pas, sinon un autre site pourrait ouvrir ce canal au nom du propriétaire).
      const s = readSession({ req: { raw: req, header: (n: string) => req.headers.get(n) ?? undefined } } as never);
      if (!s) return new Response("Connexion requise", { status: 401 });
      if (req.headers.get("origin") !== new URL(env.COCKPIT_PUBLIC_ORIGIN).origin) return new Response("Origine refusée", { status: 403 });
      const a = await findAgent(url.searchParams.get("agent") ?? "");
      if (!a || a.kind !== "hermes" || !a.chat || !a.cell || !a.profile || !knownCell(a.cell)) return new Response("Agent sans conversation", { status: 404 });
      const ip = req.headers.get("x-forwarded-for")?.split(",").pop()?.trim() ?? "";
      const data: ChatWsData = { kind: "chat", agentId: a.id, cellId: a.cell, profile: a.profile, actor: s.username, ip, queue: [], st: newChatState(a.profile) };
      return srv.upgrade(req, { data }) ? undefined : new Response("Upgrade impossible", { status: 400 });
    }
    const host = (req.headers.get("host") ?? "").toLowerCase();
    const onNative = nativeEnabled() && host === nativeHost;
    const ipOf = () => (env.COCKPIT_TRUST_PROXY === "1" ? (req.headers.get("x-forwarded-for")?.split(",").pop()?.trim() ?? "") : (srv.requestIP(req)?.address ?? ""));
    if (onNative) {
      // Hôte natif : seuls l'échange de ticket et /c/<cellule>/… existent ici.
      if (url.pathname === "/_native/auth") return redeemTicket(req);
      const ns = readNativeSession(req);
      // L'écran natif charge certains morceaux en chemin absolu (/assets/…), sans le préfixe /c/<cellule>.
      // Les cellules tournent en principe la même version de Hermes : ces fichiers statiques sont servis depuis
      // la première cellule qui les a (GET seulement, session native exigée).
      if (!m && ns && req.method === "GET" && /^\/(assets|fonts|locales|static|icons|images)\/[\w.@/-]{1,200}$|^\/(favicon[\w.-]*|site\.webmanifest|manifest[\w.-]*\.json)$/.test(url.pathname)) {
        for (const cid of cellIds()) {
          const r = await proxyHttp(req, cid, url.pathname, ns.username, ipOf());
          if (r.status === 200) { nativeFrameHeaders(r.headers); r.headers.set("cache-control", "public, max-age=86400"); return r; }
        }
        return new Response("Introuvable", { status: 404 });
      }
      if (!m) return new Response("Introuvable", { status: 404 });
      if (!ns) return new Response("Session native absente : rouvre l'écran depuis le cockpit.", { status: 401 });
      const cellId = m[1] as CellId, rest = m[2] ?? "/";
      if (req.headers.get("upgrade")?.toLowerCase() === "websocket") return tryUpgrade(req, srv as never, cellId, rest, ns.username, ipOf());
      const r = await proxyHttp(req, cellId, rest, ns.username, ipOf(), url.searchParams.get("embed") === "cockpit" ? { injectHtml: EMBED_CSS } : {});
      nativeFrameHeaders(r.headers);
      return r;
    }
    if (m) {
      // Écrans natifs servis sur l'origine principale seulement en mode développement (pas d'hôte natif configuré).
      if (nativeEnabled()) return new Response("Les écrans natifs sont servis sur leur propre origine.", { status: 404 });
      const ip = ipOf();
      const s = readSession({ req: { raw: req, header: (n: string) => req.headers.get(n) ?? undefined } } as never);
      if (!s) {
        const accept = req.headers.get("accept") ?? "";
        return accept.includes("text/html") ? Response.redirect(`/login?next=${encodeURIComponent(url.pathname + url.search)}`, 302) : new Response("Connexion requise", { status: 401 });
      }
      const cellId = m[1] as CellId, rest = m[2] ?? "/";
      if (req.headers.get("upgrade")?.toLowerCase() === "websocket") return tryUpgrade(req, srv as never, cellId, rest, s.username, ip);
      return proxyHttp(req, cellId, rest, s.username, ip);
    }
    return app.fetch(req, { ip: srv.requestIP(req)?.address ?? "" });
  },
  websocket: {
    // Ping WebSocket natif de Bun : garde le canal ouvert derrière Traefik pendant les longs tours de l'agent.
    idleTimeout: 300,
    sendPings: true,
    open: (ws) => handlersOf(ws.data).open(ws as never),
    message: (ws, msg) => handlersOf(ws.data).message(ws as never, msg),
    close: (ws) => handlersOf(ws.data).close(ws as never),
  },
});
console.log(`cockpit-gateway sur ${server.hostname}:${server.port} (cellules : ${cellIds().join(", ") || "aucune"} ; fonctions : ${Object.entries(capabilities()).filter(([, v]) => v).map(([k]) => k).join(", ") || "aucune"})`);

// ---------- Contrôle quotidien des écarts de l'organisation ----------
// Chaque jour à COCKPIT_ORG_CHECK_AT (heure locale du fuseau TZ), écarts organisation.yaml ↔ profils réels :
// tracés dans le journal, et envoyés sur Telegram si la fonction `notify` est active.
let lastOrgCheckDay = "";
setInterval(async () => {
  const day = orgCheckDue(new Date(), env.COCKPIT_ORG_CHECK_AT, lastOrgCheckDay, orgCheckTimeZone());
  if (!day) return;
  lastOrgCheckDay = day;
  const o = await orgWithLive();
  if (!o) { notify("Contrôle quotidien : organisation.yaml illisible ou invalide."); audit("system", "org_daily_check", null, "org_unavailable", null); return; }
  if (o.gaps.length) {
    notify(`Contrôle quotidien de l'organisation : ${o.gaps.length} écart(s). ` + o.gaps.slice(0, 8).map((g) => `${g.profile} (${g.cell}) ${g.kind === "missing_in_org" ? "absent du fichier" : "profil introuvable"}`).join(" ; "));
  }
  audit("system", "org_daily_check", null, `${o.gaps.length} écart(s)`, null);
}, 5 * 60_000);
