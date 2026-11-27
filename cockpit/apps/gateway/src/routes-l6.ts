import { createHash } from "node:crypto";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { CellId } from "./config";
import { clientIp, requireFreshTotp, type SessionInfo } from "./auth";
import { cellApi, knownCell } from "./cells";
import { audit } from "./db";
import { hostd, hostdCached, invalidate } from "./hostd";

// Consignes (SOUL), fichiers, corbeille et stockage.

const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const actorOf = (c: Context) => ((c.get("session" as never) as SessionInfo | undefined)?.username ?? "anonymous");
type FindAgent = (id: string) => Promise<{ id: string; kind: string; cell?: string; profile?: string } | null>;

const fromHostd = async (c: Context, op: string, ttl: number, args: Record<string, unknown> = {}) => {
  const r = ttl > 0 ? await hostdCached(op, ttl, args) : await hostd(op, args);
  return r.ok ? c.json(r.data as object) : c.json({ error: r.error, message: r.message ?? "cockpit-hostd indisponible." }, r.error === "unreachable" || r.error === "timeout" ? 503 : 400);
};

// Adaptateurs : hostd garde ses formes, le client reçoit celles du contrat (docs/architecture/contrat-api.md).
type AnyObj = Record<string, any>;
const mapped = async (c: Context, op: string, ttl: number, args: Record<string, unknown>, map: (d: AnyObj) => unknown) => {
  const r = ttl > 0 ? await hostdCached<AnyObj>(op, ttl, args) : await hostd<AnyObj>(op, args);
  return r.ok ? c.json(map(r.data) as object) : c.json({ error: r.error, message: r.message ?? "cockpit-hostd indisponible." }, r.error === "unreachable" || r.error === "timeout" ? 503 : 400);
};
const joinPath = (dir: string, name: string) => (dir.endsWith("/") ? dir : dir + "/") + name;
const mimeOf = (name: string) => {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  return ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime",
    pdf: "application/pdf", md: "text/markdown", txt: "text/plain", json: "application/json", yaml: "text/yaml", yml: "text/yaml", py: "text/x-python", ts: "text/plain", html: "text/html" } as Record<string, string>)[ext] ?? null;
};
const listing = (d: AnyObj) => ({
  ...d, write: d.write ?? d.writable ?? false,
  entries: (d.entries ?? []).filter((e: AnyObj) => !e.secret).map((e: AnyObj) => ({ ...e, path: e.path ?? joinPath(d.path ?? "/", e.name), mime: e.mime ?? (e.type === "file" ? mimeOf(e.name) : null) })),
});

export function registerL6Routes(app: Hono, findAgent: FindAgent) {
  async function hermesAgent(id: string) {
    const a = await findAgent(id);
    return a && a.kind === "hermes" && a.cell && a.profile && knownCell(a.cell) ? { id: a.id, cell: a.cell as CellId, profile: a.profile } : null;
  }

  // ----- SOUL : lecture avec empreinte, écriture avec détection de conflit, puis contrôle d'alignement -----
  app.get("/api/agents/:id/soul", async (c) => {
    const a = await hermesAgent(c.req.param("id")); if (!a) return c.json({ error: "not_found", message: "Agent Hermes inconnu." }, 404);
    const r = await cellApi<{ content: string; exists: boolean }>(a.cell, `/api/profiles/${encodeURIComponent(a.profile)}/soul`);
    if (!r.ok || !r.data) return c.json({ error: "upstream", message: "SOUL indisponible." }, 502);
    return c.json({ content: r.data.content, exists: r.data.exists, sha256: sha(r.data.content), asOf: Date.now() });
  });
  const SoulBody = z.object({ content: z.string().max(200_000), expectedSha256: z.string().regex(/^[0-9a-f]{64}$/) });
  app.put("/api/agents/:id/soul", async (c) => {
    const a = await hermesAgent(c.req.param("id")); if (!a) return c.json({ error: "not_found", message: "Agent Hermes inconnu." }, 404);
    const b = SoulBody.safeParse(await c.req.json().catch(() => null)); if (!b.success) return c.json({ error: "invalid", message: "Contenu invalide." }, 400);
    const path = `/api/profiles/${encodeURIComponent(a.profile)}/soul`;
    const cur = await cellApi<{ content: string }>(a.cell, path);
    if (!cur.ok || !cur.data) return c.json({ error: "upstream", message: "SOUL indisponible." }, 502);
    if (sha(cur.data.content) !== b.data.expectedSha256) {
      audit(actorOf(c), "soul_write", a.id, "conflict", clientIp(c));
      return c.json({ error: "conflict", message: "Le SOUL a changé ailleurs depuis ton ouverture : recharge avant d'enregistrer.", current: cur.data.content, sha256: sha(cur.data.content) }, 409);
    }
    const w = await cellApi(a.cell, path, { method: "PUT", body: JSON.stringify({ content: b.data.content }), headers: { "Content-Type": "application/json" } }, 15_000);
    audit(actorOf(c), "soul_write", a.id, w.ok ? "ok" : String(w.status), clientIp(c));
    if (!w.ok) return c.json({ error: "upstream", message: `Écriture refusée par Hermes (${w.status}).` }, 502);
    return c.json({ ok: true, sha256: sha(b.data.content) });
  });

  // ----- Fichiers -----
  const Zone = z.string().regex(/^[a-z0-9-]{2,32}$/);
  const RelPath = z.string().max(4096).default("/");
  app.get("/api/files/zones", (c) => fromHostd(c, "fs_zones", 60_000));
  app.get("/api/files/list", (c) => mapped(c, "fs_list", 0, { zone: c.req.query("zone") ?? "", path: c.req.query("path") ?? "/" }, listing));
  app.get("/api/files/read", (c) => fromHostd(c, "fs_read", 0, { zone: c.req.query("zone") ?? "", path: c.req.query("path") ?? "" }));

  async function fsWrite(c: Context, op: string, args: Record<string, unknown>, sensitive = false) {
    if (sensitive) { const gate = requireFreshTotp(c); if (gate) return gate; }
    const r = await hostd<Record<string, unknown>>(op, args, 120_000);
    invalidate("trash_list", "storage", "cleanup_preview");
    audit(actorOf(c), op, `${String(args.zone ?? "")}:${String(args.path ?? args.from ?? args.name ?? "")}`.slice(0, 300), r.ok ? "ok" : r.error, clientIp(c));
    return r.ok ? c.json(r.data ?? { ok: true }) : c.json({ error: r.error, message: r.message ?? "Refusé." }, r.error === "conflict" ? 409 : 403);
  }
  const body = async (c: Context) => c.req.json().catch(() => null);

  app.put("/api/files/text", async (c) => {
    const b = z.object({ zone: Zone, path: RelPath, content: z.string().max(5_000_000), expectedSha256: z.string().optional() }).safeParse(await body(c));
    return b.success ? fsWrite(c, "fs_write_text", { zone: b.data.zone, path: b.data.path, content: b.data.content, expected_sha256: b.data.expectedSha256 }) : c.json({ error: "invalid" }, 400);
  });
  app.post("/api/files/mkdir", async (c) => {
    const b = z.object({ zone: Zone, path: RelPath }).safeParse(await body(c));
    return b.success ? fsWrite(c, "fs_mkdir", b.data) : c.json({ error: "invalid" }, 400);
  });
  app.post("/api/files/rename", async (c) => {
    const b = z.object({ zone: Zone, from: RelPath, to: RelPath }).safeParse(await body(c));
    return b.success ? fsWrite(c, "fs_rename", b.data) : c.json({ error: "invalid" }, 400);
  });
  app.post("/api/files/move", async (c) => {
    const b = z.object({ zone: Zone, from: RelPath, toZone: Zone, to: RelPath }).safeParse(await body(c));
    return b.success ? fsWrite(c, "fs_move", { zone: b.data.zone, from: b.data.from, to_zone: b.data.toZone, to: b.data.to }) : c.json({ error: "invalid" }, 400);
  });
  app.post("/api/files/trash", async (c) => {
    const b = z.object({ zone: Zone, path: RelPath }).safeParse(await body(c));
    return b.success ? fsWrite(c, "fs_trash", b.data) : c.json({ error: "invalid" }, 400);
  });
  // Téléversement par morceaux : corps brut, ?zone=&path=&offset=&final=0|1 (≤ 8 Mo par morceau).
  app.post("/api/files/upload", async (c) => {
    const zone = Zone.safeParse(c.req.query("zone")); const path = RelPath.safeParse(c.req.query("path"));
    const offset = Number(c.req.query("offset") ?? 0);
    if (!zone.success || !path.success || !Number.isInteger(offset) || offset < 0) return c.json({ error: "invalid" }, 400);
    const buf = await c.req.arrayBuffer();
    if (buf.byteLength > 8 * 1024 * 1024) return c.json({ error: "too_large", message: "Morceau > 8 Mo." }, 413);
    return fsWrite(c, "fs_upload", { zone: zone.data, path: path.data, offset, data_b64: Buffer.from(buf).toString("base64"), final: c.req.query("final") === "1" });
  });
  app.get("/api/files/download", async (c) => {
    const r = await hostd<{ encoding: string; content: string; mime?: string; name?: string }>("fs_read", { zone: c.req.query("zone") ?? "", path: c.req.query("path") ?? "" }, 60_000);
    if (!r.ok) return c.json({ error: r.error, message: r.message ?? "Refusé." }, 403);
    const bytes = r.data.encoding === "base64" ? Buffer.from(r.data.content, "base64") : Buffer.from(r.data.content, "utf8");
    const name = (r.data.name ?? (c.req.query("path") ?? "fichier").split("/").pop() ?? "fichier").replace(/[^\w.-]/g, "_");
    audit(actorOf(c), "fs_download", `${c.req.query("zone")}:${c.req.query("path")}`, "ok", clientIp(c));
    return new Response(bytes, { headers: { "Content-Type": r.data.mime ?? "application/octet-stream", "Content-Disposition": `attachment; filename="${name}"` } });
  });

  // ----- Corbeille et stockage -----
  app.get("/api/trash", (c) => fromHostd(c, "trash_list", 5_000));
  app.post("/api/trash/restore", async (c) => {
    const b = z.object({ name: z.string().min(1).max(512) }).safeParse(await body(c));
    return b.success ? fsWrite(c, "trash_restore", b.data) : c.json({ error: "invalid" }, 400);
  });
  app.post("/api/trash/empty", (c) => fsWrite(c, "trash_empty", {}, true));
  app.get("/api/storage", (c) => mapped(c, "storage", 5_000, {}, (d) => ({ ...d, state: d.status === "ready" ? "ready" : "computing", asOf: d.asOf ?? Date.now() })));
  app.get("/api/storage/cleanup", (c) => mapped(c, "cleanup_preview", 30_000, {}, (d) => (d.items ?? []).filter((i: AnyObj) => i.available !== false).map((i: AnyObj) => ({ id: i.id, label: i.label, description: i.count != null ? `${i.count} élément(s)` : "", estimatedBytes: i.bytes ?? 0 }))));
  app.post("/api/storage/cleanup", async (c) => {
    const b = z.object({ items: z.array(z.string().max(40)).min(1).max(10) }).safeParse(await body(c));
    if (!b.success) return c.json({ error: "invalid" }, 400);
    const gate = requireFreshTotp(c); if (gate) return gate;
    const before = await hostd<AnyObj>("cleanup_preview", {});
    const r = await hostd<AnyObj>("cleanup_run", b.data, 900_000);
    const after = await hostd<AnyObj>("cleanup_preview", {});
    const size = (x: typeof before) => (x.ok ? (x.data.items ?? []).filter((i: AnyObj) => b.data.items.includes(i.id)).reduce((t: number, i: AnyObj) => t + (i.bytes ?? 0), 0) : 0);
    audit(actorOf(c), "cleanup_run", b.data.items.join(","), r.ok ? "ok" : r.error, clientIp(c));
    return r.ok ? c.json({ freedBytes: Math.max(0, size(before) - size(after)), results: r.data.results ?? [] }) : c.json({ error: r.error, message: r.message ?? "Refusé." }, 403);
  });

}
