// Mode démo, suite : consignes (SOUL), fichiers, corbeille et stockage.
// Chargé uniquement par mock.ts (donc jamais hors démo) ; les zones suivent les cellules de la démo.

import type { Method } from "./api";
import { mockNow } from "./mockClock";

type R = { status: number; body: unknown };
const ok = (body: unknown): R => ({ status: 200, body });
const err = (status: number, error: string, message: string, extra: Record<string, unknown> = {}): R => ({ status, body: { error, message, ...extra } });
const now = mockNow;
const MIN = 60_000;
const GB = 1024 ** 3;

/** Fausse empreinte (64 hex) : suffit à exercer la détection de conflit. */
function fakeSha(t: string): string {
  let out = "";
  for (let r = 0; r < 8; r++) {
    let h = 0x811c9dc5 ^ r;
    for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619) >>> 0;
    out += h.toString(16).padStart(8, "0");
  }
  return out;
}

// ---------------------------------------------------------------------------
// Système de fichiers en mémoire : une zone par cellule (/docker/cells/<id>/data)
// ---------------------------------------------------------------------------

type MNode = { dir: boolean; content: string; encoding: "utf8" | "base64"; mime: string; mtime: number; size: number; secret?: boolean };
type Zone = { id: string; label: string; path: string; write: boolean; available: boolean };
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const FS = new Map<string, Map<string, MNode>>();
let ZONES: Zone[] = [];

const parentOf = (p: string) => `/${p.split("/").filter(Boolean).slice(0, -1).join("/")}`;
const base = (p: string) => p.split("/").filter(Boolean).pop() ?? "";
const norm = (p: string) => `/${p.split("/").filter(Boolean).join("/")}`;
const mimeOf = (n: string) =>
  /\.(md|markdown)$/i.test(n) ? "text/markdown" : /\.txt$/i.test(n) ? "text/plain" : /\.json$/i.test(n) ? "application/json" : /\.csv$/i.test(n) ? "text/csv" : /\.png$/i.test(n) ? "image/png" : /\.jpe?g$/i.test(n) ? "image/jpeg" : /\.pdf$/i.test(n) ? "application/pdf" : /\.mp4$/i.test(n) ? "video/mp4" : "application/octet-stream";

function zoneFs(z: string) {
  let m = FS.get(z);
  if (!m) {
    m = new Map([["/", { dir: true, content: "", encoding: "utf8", mime: "", mtime: now(), size: 0 }]]);
    FS.set(z, m);
  }
  return m;
}
function mkdirp(z: string, p: string) {
  const m = zoneFs(z);
  const parts = norm(p).split("/").filter(Boolean);
  for (let i = 1; i <= parts.length; i++) {
    const q = `/${parts.slice(0, i).join("/")}`;
    if (!m.has(q)) m.set(q, { dir: true, content: "", encoding: "utf8", mime: "", mtime: now(), size: 0 });
  }
}
function writeText(z: string, p: string, content: string, mtime = now()) {
  mkdirp(z, parentOf(p));
  zoneFs(z).set(norm(p), { dir: false, content, encoding: "utf8", mime: mimeOf(p), mtime, size: new TextEncoder().encode(content).length });
}

/**
 * Zones et graines de démonstration, à partir des cellules de la démo (appelé une fois par mock.ts).
 * Le Maître vit dans la première cellule, l'équipe Rédaction dans la deuxième (ou la première s'il n'y en a qu'une).
 */
export function initL6(cells: Array<{ id: string; label: string }>): void {
  ZONES = cells.map((c) => ({ id: c.id, label: `Cellule ${c.label}`, path: `/docker/cells/${c.id}/data`, write: true, available: true }));
  const first = cells[0].id;
  const work = (cells[1] ?? cells[0]).id;
  for (const c of cells) {
    mkdirp(c.id, "/profiles");
    writeText(c.id, "/README.txt", `Données de la cellule ${c.label} (démo).\n`, now() - 6 * 86_400_000);
  }
  writeText(first, "/profiles/maitre/memories/preferences.md", "# Préférences\n\n- Tutoiement, ton direct.\n- Réponses courtes, **livrable d'abord**.\n- Rien ne part à l'extérieur sans validation.\n", now() - 3 * 86_400_000);
  writeText(first, "/profiles/maitre/memories/projets.md", "# Projets suivis\n\n1. Mise en place du cockpit\n2. Newsletter mensuelle\n3. Classement des factures\n", now() - 86_400_000);
  writeText(work, "/profiles/redaction/memories/charte.md", "# Charte éditoriale\n\n- Phrases courtes.\n- Une idée par paragraphe.\n- Toujours une relecture avant envoi.\n");
  writeText(work, "/exports/rapport-octobre.csv", "jour;taches;terminees\n2026-10-19;14;12\n2026-10-20;11;11\n");
  zoneFs(work).set("/exports/visuel.png", { dir: false, content: PNG_1PX, encoding: "base64", mime: "image/png", mtime: now() - 2 * 3_600_000, size: 70 });
  writeText(work, "/exports/connexion.txt", "Service de démonstration\nMOT_DE_PASSE=***\n");
  zoneFs(work).get("/exports/connexion.txt")!.secret = true;
  if (cells.some((c) => c.id === "perso")) writeText("perso", "/profiles/carnet/memories/notes.md", "# Carnet\n\n- Idée : afficher le coût du jour sur l'accueil.\n- Relire le chapitre 3 du guide.\n", now() - 40 * MIN);
}

const trash: Array<{ name: string; zone: string; originalPath: string; deletedAt: string; size: number; nodes: Array<[string, MNode]> }> = [];

function zoneInfo(z: string) {
  return ZONES.find((x) => x.id === z);
}

// ---------------------------------------------------------------------------
// État divers
// ---------------------------------------------------------------------------

const souls = new Map<string, string>();
const soulOf = (id: string) => souls.get(id) ?? `# SOUL : ${id}\n\nTu es un agent de ce système Hermes.\n- Tu réponds en français.\n- Tu n'envoies rien à l'extérieur sans validation.\n`;
let storagePolls = 0;

// ---------------------------------------------------------------------------

export function routeL6(method: Method, url: URL, body: unknown, needTotp: () => R | null, audit: (a: string, t: string) => void): R | null {
  const p = url.pathname;
  const q = (k: string) => url.searchParams.get(k) ?? "";
  const b = (body && typeof body === "object" && !(body instanceof Blob) && !(body instanceof ArrayBuffer) ? body : {}) as Record<string, unknown>;
  let m: RegExpMatchArray | null;

  // ----- SOUL -----
  if ((m = p.match(/^\/api\/agents\/([^/]+)\/soul$/))) {
    const id = decodeURIComponent(m[1]);
    if (method === "GET") {
      const c = soulOf(id);
      return ok({ content: c, exists: true, sha256: fakeSha(c), asOf: now() });
    }
    if (method === "PUT") {
      const cur = soulOf(id);
      if (b.expectedSha256 !== fakeSha(cur)) return err(409, "conflict", "Le SOUL a changé ailleurs depuis ton ouverture : recharge avant d'enregistrer.", { current: cur, sha256: fakeSha(cur) });
      const content = String(b.content ?? "");
      souls.set(id, content);
      audit("soul_write", id);
      return ok({ ok: true, sha256: fakeSha(content) });
    }
  }

  // ----- Fichiers -----
  if (p === "/api/files/zones") return ok(ZONES);
  if (p === "/api/files/list") {
    const z = q("zone");
    const path = norm(q("path") || "/");
    const zi = zoneInfo(z);
    if (!zi) return err(400, "invalid_args", "Zone inconnue.");
    const fs = zoneFs(z);
    if (!fs.get(path)?.dir) return err(400, "not_found", "Dossier introuvable.");
    const entries = [...fs.entries()].filter(([k]) => k !== "/" && parentOf(k) === path).map(([k, n]) => ({ name: base(k), path: k, type: n.dir ? "dir" : "file", size: n.dir ? null : n.size, mtime: n.mtime, mime: n.dir ? null : n.mime }));
    return ok({ zone: z, path, write: zi.write, message: null, entries });
  }
  if (p === "/api/files/read") {
    if (!zoneInfo(q("zone"))) return err(400, "invalid_args", "Zone inconnue.");
    const n = zoneFs(q("zone")).get(norm(q("path")));
    if (!n || n.dir) return err(400, "not_found", "Fichier introuvable.");
    return ok({ name: base(q("path")), path: norm(q("path")), mime: n.mime, encoding: n.encoding, content: n.content, size: n.size, sha256: fakeSha(n.content), truncated: false, masked: n.secret === true });
  }
  const writable = (z: string) => zoneInfo(z)?.write === true;
  const ro = () => err(403, "not_allowed", "Zone en lecture seule ou inconnue.");
  if (p === "/api/files/download/prepare") {
    const n = zoneInfo(q("zone")) && zoneFs(q("zone")).get(norm(q("path")));
    if (!n || n.dir) return err(403, "not_found", "Fichier introuvable.");
    if (n.secret) return err(403, "secret_content", "Fichier contenant des secrets : téléchargement refusé depuis le cockpit. Récupère-le en SSH.");
    return ok({ id: fakeSha(n.content).slice(0, 32), name: base(q("path")), size: n.size });
  }
  if (p === "/api/files/text" && method === "PUT") {
    const z = String(b.zone);
    if (!writable(z)) return ro();
    const path = norm(String(b.path));
    const cur = zoneFs(z).get(path);
    if (cur && !b.expectedSha256) return err(409, "exists", "Un élément porte déjà ce nom : choisis-en un autre, ou ouvre-le pour le modifier.");
    if (cur && fakeSha(cur.content) !== b.expectedSha256) return err(409, "conflict", "Le fichier a changé depuis sa lecture.");
    writeText(z, path, String(b.content ?? ""));
    audit("fs_write_text", `${z}:${path}`);
    return ok({ ok: true, sha256: fakeSha(String(b.content ?? "")) });
  }
  if (p === "/api/files/mkdir" && method === "POST") {
    if (!writable(String(b.zone))) return ro();
    mkdirp(String(b.zone), String(b.path));
    return ok({ ok: true });
  }
  if ((p === "/api/files/rename" || p === "/api/files/move") && method === "POST") {
    const z = String(b.zone);
    const tz = p.endsWith("move") ? String(b.toZone ?? z) : z;
    if (!writable(z) || !writable(tz)) return ro();
    const from = norm(String(b.from));
    const to = norm(String(b.to));
    const fs = zoneFs(z);
    if (!fs.has(from)) return err(400, "not_found", "Élément introuvable.");
    if (zoneFs(tz).has(to)) return err(409, "conflict", "Un élément porte déjà ce nom.");
    mkdirp(tz, parentOf(to));
    for (const [k, n] of [...fs.entries()]) {
      if (k === from || k.startsWith(`${from}/`)) {
        fs.delete(k);
        zoneFs(tz).set(to + k.slice(from.length), n);
      }
    }
    audit(p.endsWith("move") ? "fs_move" : "fs_rename", `${z}:${from}`);
    return ok({ ok: true });
  }
  if (p === "/api/files/trash" && method === "POST") {
    const z = String(b.zone);
    if (!writable(z)) return ro();
    const path = norm(String(b.path));
    const fs = zoneFs(z);
    const nodes = [...fs.entries()].filter(([k]) => k === path || k.startsWith(`${path}/`));
    if (!nodes.length) return err(400, "not_found", "Élément introuvable.");
    nodes.forEach(([k]) => fs.delete(k));
    trash.unshift({ name: `${base(path)}.${Date.now().toString(36)}`, zone: z, originalPath: path, deletedAt: new Date().toISOString(), size: nodes.reduce((s, [, n]) => s + n.size, 0), nodes });
    audit("fs_trash", `${z}:${path}`);
    return ok({ ok: true });
  }
  if (p === "/api/files/upload" && method === "POST") {
    const z = q("zone");
    if (!writable(z)) return ro();
    const path = norm(q("path"));
    const size = body instanceof Blob ? body.size : body instanceof ArrayBuffer ? body.byteLength : 0;
    const offset = Number(q("offset"));
    const fs = zoneFs(z);
    if (offset === 0) {
      mkdirp(z, parentOf(path));
      fs.set(path, { dir: false, content: "", encoding: "base64", mime: mimeOf(path), mtime: now(), size });
    } else {
      const n = fs.get(path);
      if (!n || n.size !== offset) return err(409, "conflict", "Décalage de morceau inattendu.");
      n.size += size;
    }
    if (q("final") === "1") audit("fs_upload", `${z}:${path}`);
    return ok({ ok: true, received: offset + size });
  }

  // ----- Corbeille et stockage -----
  if (p === "/api/trash" && method === "GET") return ok(trash.map(({ nodes: _n, ...t }) => t));
  if (p === "/api/trash/restore" && method === "POST") {
    const i = trash.findIndex((t) => t.name === b.name);
    if (i < 0) return err(400, "not_found", "Élément absent de la corbeille.");
    const t = trash[i];
    if (zoneFs(t.zone).has(t.originalPath)) return err(409, "conflict", "Un élément occupe déjà l'emplacement d'origine.");
    mkdirp(t.zone, parentOf(t.originalPath));
    t.nodes.forEach(([k, n]) => zoneFs(t.zone).set(k, n));
    trash.splice(i, 1);
    return ok({ ok: true });
  }
  if (p === "/api/trash/empty" && method === "POST") {
    const t = needTotp();
    if (t) return t;
    trash.length = 0;
    audit("trash_empty", "*");
    return ok({ ok: true });
  }
  if (p === "/api/storage" && method === "GET") {
    if (storagePolls++ === 0) return ok({ status: "computing", refreshing: false, duAsOf: null, zones: ZONES.map((z) => ({ id: z.id, label: z.label, path: z.path, bytes: null, status: "computing" })), trash: { bytes: null, status: "computing" }, varLog: { bytes: null, status: "computing" }, docker: { status: "ok", items: [] }, disk: { totalBytes: 100 * GB, usedBytes: 61 * GB, freeBytes: 39 * GB, pct: 61 }, asOf: now() });
    return ok({
      status: "ready",
      refreshing: false,
      duAsOf: now() - 4 * MIN,
      asOf: now(),
      disk: { totalBytes: 100 * GB, usedBytes: 61 * GB, freeBytes: 39 * GB, pct: 61 },
      zones: ZONES.map((z, i) => ({ id: z.id, label: z.label, path: z.path, bytes: Math.round((2.4 - (i % 4) * 0.5) * GB), status: "ok" })),
      trash: { bytes: 0.4 * GB, status: "ok" },
      varLog: { bytes: 1.4 * GB, status: "ok" },
      docker: {
        status: "ok",
        items: [
          { type: "Images", total: 12, active: ZONES.length + 3, sizeBytes: 9 * GB, reclaimableBytes: 3.2 * GB },
          { type: "Containers", total: ZONES.length + 3, active: ZONES.length + 3, sizeBytes: 0.2 * GB, reclaimableBytes: 0 },
          { type: "Local Volumes", total: ZONES.length + 1, active: ZONES.length + 1, sizeBytes: 1.6 * GB, reclaimableBytes: 0 },
          { type: "Build Cache", total: 18, active: 0, sizeBytes: 0.25 * GB, reclaimableBytes: 0.25 * GB },
        ],
      },
    });
  }
  if (p === "/api/storage/cleanup") {
    if (method === "GET") {
      return ok([
        { id: "docker_build_cache", label: "Cache de build Docker", description: "", estimatedBytes: 0.25 * GB },
        { id: "docker_dangling_images", label: "Images Docker orphelines", description: "4 élément(s)", estimatedBytes: 3.2 * GB },
        { id: "archived_logs", label: "Journaux archivés (*.gz, *.1)", description: "37 élément(s)", estimatedBytes: 420 * 1024 ** 2 },
      ]);
    }
    const t = needTotp();
    if (t) return t;
    const items = Array.isArray(b.items) ? (b.items as string[]) : [];
    audit("cleanup_run", items.join(","));
    return ok({ ok: true, freedBytes: items.length * 512 * 1024 ** 2, results: items.map((id) => ({ id, ok: true })) });
  }

  return null;
}
