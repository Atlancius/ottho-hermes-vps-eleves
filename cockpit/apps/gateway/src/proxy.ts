import type { Server, ServerWebSocket } from "bun";
import { cell, knownCell, cellBearer } from "./cells";
import { sessionAlive, touchSession, trackChannel } from "./channels";
import { audit } from "./db";

// Proxy inverse /c/<cellule>/… vers le dashboard Hermes natif de la cellule.
// Le navigateur ne voit jamais les secrets des cellules : chaque requête relayée porte un jeton signé de 60 s.

/** Préfixe /c/<cellule>/… ; l'identifiant est ensuite vérifié contre cells.json (404 sinon). */
export const CELL_PREFIX = /^\/c\/([a-z][a-z0-9-]{0,30})(\/.*)?$/;

const DENY: Array<{ re: RegExp; methods?: string[]; why: string }> = [
  { re: /^\/api\/env(\/|$)/, why: "variables d'environnement (secrets)" },
  { re: /^\/api\/hermes\/update/, why: "mise à jour de Hermes : se fait sur le serveur" },
  { re: /^\/api\/local-models/, why: "modèles locaux désactivés" },
  { re: /^\/api\/gateway\/migrate/, why: "migration de gateway" },
  { re: /^\/api\/plugins(\/|$)/, methods: ["POST", "PUT", "PATCH", "DELETE"], why: "installation de plugins" },
  { re: /^\/api\/profiles\/[^/]+\/?$/, methods: ["DELETE"], why: "suppression de profil : passe par l'assistant" },
  { re: /^\/api\/auth\/(?!ws-ticket$)/, methods: ["POST", "PUT", "PATCH", "DELETE"], why: "authentification native" },
];

// Fichiers secrets : jamais lisibles, téléchargeables ni listés, y compris via l'API fichiers native.
export const SECRET_PATH = /(^|\/)(\.env(\.[\w.-]*)?|auth\.json|auth\.lock|[^/]*\.(pem|key|p12|pfx)|id_(rsa|ed25519|ecdsa)[^/]*|mcp-tokens|keys|secrets?|credentials?[^/]*|[^/]*token[^/]*\.json|\.netrc|\.git-credentials)(\/|$)/i;
const FILE_API = /^\/api\/(files|fs)(\/|$)/;

/** Second décodage (chemin doublement encodé) ; un « % » isolé dans un nom de fichier est laissé tel quel. */
function decoded(v: string): string {
  try { return decodeURIComponent(v); } catch { return v; }
}

export function denied(method: string, path: string, query = ""): string | null {
  for (const d of DENY) {
    if (d.re.test(path) && (!d.methods || d.methods.includes(method))) return d.why;
  }
  if (FILE_API.test(path)) {
    if (method === "DELETE") return "suppression définitive : passe par l'explorateur du cockpit (corbeille)";
    for (const v of new URLSearchParams(query).values()) if (SECRET_PATH.test(v) || SECRET_PATH.test(decoded(v))) return "fichier secret";
  }
  return null;
}

/** Retire les entrées secrètes des listings de l'API fichiers native (forme tolérante). */
export function scrubListing(body: unknown): unknown {
  const isSecret = (e: unknown) => {
    if (!e || typeof e !== "object") return false;
    const o = e as Record<string, unknown>;
    return [o.name, o.path, o.relative_path].some((v) => typeof v === "string" && SECRET_PATH.test(v));
  };
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.filter((e) => !isSecret(e)).map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(body);
}

const HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host", "cookie", "authorization", "origin", "referer", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-forwarded-prefix", "x-cockpit", "content-length"]);

/**
 * Forme canonique d'un chemin relayé (correctif revue C1) : décodage jusqu'au point fixe, refus des
 * restes d'encodage, des segments `.`/`..`, des barres obliques inverses et des caractères de contrôle.
 * La liste de refus s'applique à cette forme, et c'est elle (ré-encodée) qui part vers l'amont.
 */
export function canonicalPath(raw: string): string | null {
  let p = raw || "/";
  for (let i = 0; i < 4; i++) {
    let d: string;
    try { d = decodeURIComponent(p); } catch { return null; }
    if (d === p) break;
    p = d;
  }
  if (/%[0-9a-f]{2}/i.test(p) || /[\\\u0000-\u001f\u007f]/.test(p)) return null;
  const segs = p.split("/");
  if (segs.some((x) => x === "." || x === "..")) return null;
  const trailing = p.endsWith("/") && p !== "/";
  return "/" + segs.filter((x) => x !== "").join("/") + (trailing ? "/" : "");
}

async function readCapped(req: Request, max: number): Promise<ArrayBuffer> {
  const buf = await req.arrayBuffer();
  if (buf.byteLength > max) throw new Error("trop gros");
  return buf;
}
const reencode = (p: string) => p.split("/").map((x) => encodeURIComponent(x)).join("/");

// Mode « salon » : quand le cockpit intègre une conversation (?embed=cockpit), le proxy masque la coque de l'écran
// natif (menu, barre du haut, panneau de droite) pour ne garder que la conversation. Simple feuille de style.
export const EMBED_CSS = `<style id="cockpit-embed">
#app-sidebar{display:none!important}
#app-sidebar~div{padding-left:0!important;margin-left:0!important}
#app-sidebar~div>header{display:none!important}
[data-chat-active]>div>div>div:nth-child(2){display:none!important}
html,body{background:transparent!important}
</style>`;

export async function proxyHttp(req: Request, cellId: string, rawRest: string, actor: string, ip: string, opts: { injectHtml?: string } = {}): Promise<Response> {
  const rest = canonicalPath(rawRest);
  if (rest === null) return Response.json({ error: "bad_path", message: "Chemin refusé." }, { status: 400 });
  const c = cell(cellId);
  if (!c || !knownCell(cellId)) return new Response("Cellule inconnue", { status: 404 });
  const url = new URL(req.url);
  const why = denied(req.method, rest || "/", url.search);
  if (why) {
    audit(actor, "proxy_denied", `${cellId} ${req.method} ${rest}`, why, ip);
    return Response.json({ error: "denied", message: `Refusé par le cockpit : ${why}.` }, { status: 403 });
  }
  const headers = new Headers();
  req.headers.forEach((v, k) => { if (!HOP.has(k.toLowerCase())) headers.set(k, v); });
  headers.set("authorization", `Bearer ${cellBearer(c)}`);
  headers.set("origin", c.url);
  headers.set("x-forwarded-prefix", `/c/${cellId}`);
  const target = c.url + reencode(rest) + url.search;
  const mutating = !["GET", "HEAD", "OPTIONS"].includes(req.method);
  const len = Number(req.headers.get("content-length") ?? 0);
  if (mutating && len > 64 * 1024 * 1024) return Response.json({ error: "too_large", message: "Corps trop gros (64 Mo max)." }, { status: 413 });
  let res: Response;
  try {
    res = await fetch(target, {
      method: req.method, headers, redirect: "manual",
      body: mutating ? await readCapped(req, 64 * 1024 * 1024) : undefined,
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    return Response.json({ error: "upstream", message: `Dashboard ${cellId} injoignable.` }, { status: 502 });
  }
  if (mutating) {
    audit(actor, "proxy_write", `${cellId} ${req.method} ${rest}`, String(res.status), ip);
  }
  const out = new Headers();
  res.headers.forEach((v, k) => {
    const lk = k.toLowerCase();
    if (["set-cookie", "content-encoding", "content-length", "transfer-encoding", "x-frame-options", "content-security-policy", "strict-transport-security"].includes(lk)) return;
    if (lk === "location" && v.startsWith(c.url)) { out.set(k, `/c/${cellId}` + v.slice(c.url.length)); return; }
    out.set(k, v);
  });
  out.set("x-frame-options", "SAMEORIGIN");
  out.set("cache-control", out.get("cache-control") ?? "no-store");
  if (FILE_API.test(rest) && (res.headers.get("content-type") ?? "").includes("application/json")) {
    const json = await res.json().catch(() => null);
    return new Response(JSON.stringify(scrubListing(json)), { status: res.status, headers: out });
  }
  if (opts.injectHtml && (res.headers.get("content-type") ?? "").includes("text/html")) {
    const html = await res.text();
    return new Response(html.includes("</head>") ? html.replace("</head>", opts.injectHtml + "</head>") : opts.injectHtml + html, { status: res.status, headers: out });
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
}

// ---------- WebSocket (PTY du chat natif, flux temps réel) ----------

export type WsData = { cellId: string; target: string; actor: string; session: string; untrack?: () => void; upstream?: WebSocket; queue: Array<string | ArrayBuffer | Uint8Array> };

export function tryUpgrade(req: Request, server: Server<WsData>, cellId: string, rawRest: string, actor: string, session: string, ip: string): Response | undefined {
  const rest = canonicalPath(rawRest);
  if (rest === null) return new Response("Chemin refusé", { status: 400 });
  const c = cell(cellId);
  if (!c) return new Response("Cellule inconnue", { status: 404 });
  const url = new URL(req.url);
  const why = denied("GET", rest || "/", url.search);
  if (why) return new Response(`Refusé : ${why}`, { status: 403 });
  const target = c.url.replace(/^http/, "ws") + reencode(rest) + url.search;
  audit(actor, "proxy_ws", `${cellId} ${rest}`, "open", ip);
  const ok = server.upgrade(req, { data: { cellId, target, actor, session, queue: [] } satisfies WsData });
  return ok ? undefined : new Response("Upgrade impossible", { status: 400 });
}

export const wsHandlers = {
  open(ws: ServerWebSocket<WsData>) {
    if (!sessionAlive(ws.data.session)) { ws.close(4401, "session terminée"); return; }
    ws.data.untrack = trackChannel(ws.data.session, () => ws.close(4401, "session terminée"));
    const c = cell(ws.data.cellId)!;
    const up = new WebSocket(ws.data.target, {
      // Bun accepte des en-têtes sur le client WebSocket.
      headers: { Authorization: `Bearer ${cellBearer(c)}`, Origin: c.url, "X-Forwarded-Prefix": `/c/${ws.data.cellId}` },
    } as unknown as string[]);
    up.binaryType = "arraybuffer";
    ws.data.upstream = up;
    up.onopen = () => { for (const m of ws.data.queue) up.send(m); ws.data.queue = []; };
    up.onmessage = (ev) => { try { ws.send(ev.data as string | ArrayBuffer); } catch { /* fermé */ } };
    up.onclose = (ev) => { try { ws.close(ev.code === 1005 ? 1000 : ev.code, ev.reason); } catch { /* déjà fermé */ } };
    up.onerror = () => { try { ws.close(1011, "upstream error"); } catch { /* déjà fermé */ } };
  },
  message(ws: ServerWebSocket<WsData>, msg: string | Buffer) {
    touchSession(ws.data.session);
    const up = ws.data.upstream;
    const data = typeof msg === "string" ? msg : new Uint8Array(msg);
    if (up && up.readyState === WebSocket.OPEN) up.send(data);
    else if (ws.data.queue.length < 256) ws.data.queue.push(data);
  },
  close(ws: ServerWebSocket<WsData>) {
    ws.data.untrack?.();
    try { ws.data.upstream?.close(); } catch { /* rien */ }
  },
};
