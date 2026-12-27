// Banc de test du gateway réel : le processus `bun src/index.ts` tourne sur 127.0.0.1, face à un faux cockpit-hostd
// (socket local) et à une fausse cellule Hermes. Aucun accès réseau, aucune donnée hors d'un dossier temporaire.
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { base32Decode, hotp } from "../src/totp";

type Obj = Record<string, any>;
type Reply = { ok: true; data: unknown } | { ok: false; error: string; message?: string };
export type Ops = Record<string, (args: Obj) => Reply>;

export const PUBLIC = "https://cockpit.exemple.test";
export const NATIVE = "https://natif.exemple.test";
const cwd = join(import.meta.dir, "..");
const free = () => { const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() }); const p = s.port!; s.stop(true); return p; };

/** Faux cockpit-hostd : une requête JSON par connexion, comme le vrai. */
function fakeHostd(path: string, ops: Ops, calls: Array<{ op: string; args: Obj }>): Promise<Server> {
  const srv = createServer((sock) => {
    let buf = "";
    sock.setEncoding("utf8");
    sock.on("error", () => {});
    sock.on("data", (d) => {
      buf += d;
      if (!buf.includes("\n")) return;
      const { op, args } = JSON.parse(buf.slice(0, buf.indexOf("\n")));
      calls.push({ op, args });
      sock.end(JSON.stringify(ops[op]?.(args) ?? { ok: false, error: "unknown_op" }) + "\n");
    });
  });
  return new Promise((ok) => srv.listen(path, () => ok(srv)));
}

export async function startBench(opts: { ops?: Ops; proxies?: string; cell?: (req: Request, url: URL) => Response | undefined } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cockpit-banc-"));
  const sockPath = process.platform === "win32" ? `\\\\.\\pipe\\${dir.split(/[\\/]/).pop()}` : join(dir, "h.sock");
  const calls: Array<{ op: string; args: Obj }> = [];
  const org: Obj = { version: 1, updated: "2026-01-01", cells: { admin: { label: "ADMIN" } }, teams: [], agents: [
    { id: "maitre", kind: "hermes", cell: "admin", profile: "maitre", role: "maitre", name: "Maître", status: "active", reports_to: null, bot: false, chat: true },
    { id: "redaction", kind: "hermes", cell: "admin", profile: "redaction", role: "cadre", name: "Rédaction", status: "active", reports_to: "maitre", bot: false, chat: true },
  ] };
  const ops: Ops = {
    capabilities: () => ({ ok: true, data: { telegram: false } }),
    org_read: () => ({ ok: true, data: { org, sha256: "0".repeat(64) } }),
    org_write: () => ({ ok: true, data: {} }),
    activity_now: () => ({ ok: true, data: { agents: {}, asOf: 0 } }),
    ...opts.ops,
  };
  const hostd = await fakeHostd(sockPath, ops, calls);
  const cellCalls: string[] = [];
  const cell = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch(req, srv) {
      const url = new URL(req.url);
      if (req.headers.get("upgrade") === "websocket") return srv.upgrade(req, { data: undefined }) ? undefined : new Response("non", { status: 400 });
      cellCalls.push(`${req.method} ${url.pathname}`);
      return opts.cell?.(req, url) ?? Response.json(url.pathname === "/api/profiles" ? { profiles: [{ name: "maitre" }, { name: "redaction" }] } : url.pathname === "/api/sessions" ? { sessions: [] } : { ok: true });
    },
    websocket: { message(ws, m) { ws.send(m); } },
  });
  const port = free();
  await Bun.write(join(dir, "cells.json"), JSON.stringify({ admin: { url: `http://127.0.0.1:${cell.port}`, username: "cockpit", key_hex: "ab".repeat(32), token: "t".repeat(40) } }));
  const env = { ...process.env, COCKPIT_PORT: String(port), COCKPIT_HOST: "127.0.0.1", COCKPIT_DATA_DIR: dir, COCKPIT_STATIC_DIR: join(dir, "dist"),
    COCKPIT_PUBLIC_ORIGIN: PUBLIC, COCKPIT_NATIVE_ORIGIN: NATIVE, COCKPIT_CELLS_FILE: join(dir, "cells.json"), COCKPIT_HOSTD_SOCKET: sockPath,
    COCKPIT_FEATURES: "", COCKPIT_TRUSTED_PROXIES: opts.proxies ?? "" };
  const proc = Bun.spawn([process.execPath, "src/index.ts"], { cwd, env, stdout: "ignore", stderr: "ignore" });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { await Bun.sleep(100); } }

  let cookie = "", secret = "", user = "eleve";
  const password = crypto.randomUUID();
  const http = (path: string, init: RequestInit & { json?: unknown } = {}) => {
    const { json, ...rest } = init;
    const headers: Record<string, string> = { "X-Cockpit": "1", ...(cookie ? { Cookie: cookie } : {}), ...(rest.headers as Record<string, string>) };
    if (json !== undefined) headers["Content-Type"] = "application/json";
    return fetch(base + path, { redirect: "manual", ...rest, headers, body: json === undefined ? rest.body : JSON.stringify(json) });
  };
  const code = (shift = 0) => hotp(base32Decode(secret), Math.floor(Date.now() / 30_000) + shift);
  const cli = (cmd: string) => Bun.spawnSync([process.execPath, "src/cli.ts", cmd], { cwd, env });
  return {
    base, dir, port, calls, cellCalls, org, http, code, cli,
    login: (extra: Record<string, string> = {}, shift = 1) => http("/api/auth/login", { method: "POST", headers: extra, json: { username: user, password, code: code(shift) } }),
    /** Crée le compte par le vrai parcours (lien, mot de passe, code) et garde le cookie de session. */
    async enroll() {
      const token = new URL(cli("enroll-link").stdout.toString().trim()).searchParams.get("token");
      secret = (await (await http("/api/auth/enroll", { method: "POST", json: { token, username: user, password } })).json() as Obj).secretBase32;
      const r = await http("/api/auth/enroll/confirm", { method: "POST", json: { token, code: code() } });
      cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]!;
      return r.status;
    },
    /** Cookie de l'origine native, obtenu comme le fait l'interface (ticket à usage unique). */
    async native(): Promise<Record<string, string>> {
      const { url } = await (await http("/api/native/ticket", { method: "POST", json: { next: "/c/admin/" } })).json() as { url: string };
      const r = await fetch(base + url.slice(NATIVE.length), { redirect: "manual", headers: { Host: new URL(NATIVE).host } });
      return { Host: new URL(NATIVE).host, Cookie: (r.headers.get("set-cookie") ?? "").split(";")[0]! };
    },
    cookie: () => ({ Cookie: cookie }),
    ws(path: string, headers: Record<string, string>): Promise<WebSocket | number> {
      const w = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers } as unknown as string[]);
      return new Promise((ok) => { w.onopen = () => ok(w); w.onerror = () => ok(0); w.onclose = (e) => ok(e.code); });
    },
    /** Requête écrite octet par octet ; réponse brute jusqu'à la fermeture. */
    raw(text: string): Promise<Buffer> {
      const parts: Buffer[] = [];
      return new Promise((ok) => {
        const done = () => ok(Buffer.concat(parts));
        void Bun.connect({ hostname: "127.0.0.1", port, socket: { open(s) { s.write(text); }, data(_s, d) { parts.push(Buffer.from(d)); }, close: done, error: done } });
      });
    },
    async stop() { proc.kill(); await proc.exited; cell.stop(true); hostd.close(); },
  };
}
export type Bench = Awaited<ReturnType<typeof startBench>>;
export const closed = (w: WebSocket, ms = 3000) => Promise.race([new Promise<number>((ok) => { w.onclose = (e) => ok(e.code); }), Bun.sleep(ms).then(() => -1)]);
