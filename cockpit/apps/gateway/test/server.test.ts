// Parcours complets sur le gateway réel (voir harness.ts).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { closed, NATIVE, PUBLIC, startBench, type Bench } from "./harness";

const CHUNK = 1 << 20;
const big = Buffer.from(Uint8Array.from({ length: 2 * CHUNK + 12345 }, (_, i) => (i * 31 + (i >> 8)) & 255));
const ID = "a".repeat(32);
let cutAfter = Infinity;
let hermesDelete = 200;

let b: Bench;
beforeAll(async () => {
  b = await startBench({
    ops: {
      fs_download: ({ path, offset = 0, id }) => {
        if (path === "/secret.sh") return { ok: false, error: "secret_content", message: "Ce fichier contient un secret." };
        if (offset >= cutAfter) return { ok: false, error: "conflict", message: "le fichier a changé" };
        const part = big.subarray(offset, offset + CHUNK);
        return { ok: true, data: { id: id ?? ID, name: "été 'n°1'.csv", size: big.length, offset, mime: "text/csv", data_b64: part.toString("base64"), final: offset + part.length >= big.length } };
      },
      fs_write_text: ({ create, expected_sha256 }) => (create || !expected_sha256 ? { ok: false, error: "exists", message: "Un fichier porte déjà ce nom." } : { ok: true, data: {} }),
      profile_backup: () => ({ ok: true, data: { path: "/var/backups/cockpit/x.tgz" } }),
    },
    cell: (req) => (req.method === "DELETE" ? new Response("{}", { status: hermesDelete }) : undefined),
  });
  expect(await b.enroll()).toBe(200);
}, 30_000);
afterAll(() => b.stop());

describe("fichiers", () => {
  test("téléchargement : contenu exact au-delà d'un morceau, nom accentué", async () => {
    const p = await (await b.http("/api/files/download/prepare?zone=admin&path=/gros.csv")).json() as { id: string; size: number };
    expect(p).toMatchObject({ id: ID, size: big.length });
    const r = await b.http(`/api/files/download?zone=admin&path=/gros.csv&id=${p.id}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-disposition")).toBe("attachment; filename=\"_t___n_1_.csv\"; filename*=UTF-8''%C3%A9t%C3%A9%20%27n%C2%B01%27.csv");
    const got = Buffer.from(await r.arrayBuffer());
    expect(createHash("sha256").update(got).digest("hex")).toBe(createHash("sha256").update(big).digest("hex"));
  });
  test("secret : refus clair, jamais un contenu modifié", async () => {
    for (const u of ["/api/files/download/prepare", "/api/files/download"]) {
      const r = await b.http(`${u}?zone=admin&path=/secret.sh`);
      expect(r.status).toBe(403);
      expect(await r.json()).toEqual({ error: "secret_content", message: "Ce fichier contient un secret." });
    }
  });
  test("coupure en route : le téléchargement échoue au lieu de livrer un fichier tronqué", async () => {
    cutAfter = CHUNK;
    try {
      // Octets bruts : une réponse complète finit par le bloc vide « 0 », absent ici.
      const raw = await b.raw(`GET /api/files/download?zone=admin&path=/gros.csv HTTP/1.1\r\nHost: x\r\nConnection: close\r\nCookie: ${b.cookie().Cookie}\r\n\r\n`);
      // Une coupure brutale peut perdre des octets déjà envoyés : on n'exige donc pas un morceau entier.
      expect(raw.toString("latin1", 0, 12)).toBe("HTTP/1.1 200");
      expect(raw.length).toBeLessThan(big.length);
      expect(raw.subarray(-5).toString("latin1")).not.toBe("0\r\n\r\n");
    } finally { cutAfter = Infinity; }
  });
  test("fichier neuf : un nom déjà pris donne 409", async () => {
    const r = await b.http("/api/files/text", { method: "PUT", json: { zone: "admin", path: "/a.md", content: "", create: true } });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "exists", message: "Un fichier porte déjà ce nom." });
    expect(b.calls.findLast((c) => c.op === "fs_write_text")!.args.create).toBe(true);
  });
});

describe("écrans natifs", () => {
  test("une écriture doit partir de l'écran natif lui-même", async () => {
    const h = await b.native();
    const post = async (extra: Record<string, string>) => (await fetch(`${b.base}/c/admin/api/x`, { method: "POST", body: "{}", headers: { ...h, ...extra } })).status;
    expect(await post({ Origin: NATIVE })).toBe(200);
    expect(await post({ Origin: "null", "Sec-Fetch-Site": "same-origin" })).toBe(200);
    expect(await post({ Origin: "https://autre.exemple.test" })).toBe(403);
    expect(await post({ Origin: PUBLIC })).toBe(403);
    expect(await post({ Origin: "null", "Sec-Fetch-Site": "same-site" })).toBe(403);
    expect(await post({})).toBe(403);
    expect((await fetch(`${b.base}/c/admin/`, { headers: h })).status).toBe(200); // lecture : inchangée
  });
  test("un WebSocket aussi", async () => {
    const h = await b.native();
    expect(typeof await b.ws("/c/admin/api/pty", { ...h, Origin: "https://autre.exemple.test" })).toBe("number");
    const w = await b.ws("/c/admin/api/pty", { ...h, Origin: NATIVE }) as WebSocket;
    expect(w).toBeInstanceOf(WebSocket);
    w.close();
  });
  test("un « % » isolé dans un nom de fichier passe, un secret encodé deux fois reste refusé", async () => {
    const h = await b.native();
    expect((await fetch(`${b.base}/c/admin/api/fs/read-text?path=/opt/data/100%25%20fini.md`, { headers: h })).status).toBe(200);
    expect((await fetch(`${b.base}/c/admin/api/fs/read-text?path=/opt/data/%252eenv`, { headers: h })).status).toBe(403);
  });
});

describe("cycle de vie des agents", () => {
  const removed = () => b.calls.filter((c) => c.op === "org_write").length;
  test("Hermes refuse la suppression : l'agent reste dans l'organisation", async () => {
    hermesDelete = 500;
    const before = removed();
    const r = await b.http("/api/lifecycle/agents/redaction", { method: "DELETE", json: { confirm: "redaction" } });
    expect(r.status).toBe(502);
    expect((await r.json() as { error: string }).error).toBe("profile");
    expect(removed()).toBe(before);
  });
  test("profil supprimé ou déjà absent : l'organisation est mise à jour", async () => {
    for (const status of [200, 404]) {
      hermesDelete = status;
      const before = removed();
      const r = await b.http("/api/lifecycle/agents/redaction", { method: "DELETE", json: { confirm: "redaction" } });
      expect([r.status, removed()]).toEqual([200, before + 1]);
    }
  });
  test("identifiant déjà pris ou rattachement inconnu : aucun profil créé dans Hermes", async () => {
    const make = (profile: string, reportsTo: string | null) => b.http("/api/lifecycle/agents", { method: "POST", json: { cell: "admin", profile, name: "Nouveau", role: "equipe", reportsTo, template: "maitre", soul: "Tu es un agent de test, sobre et utile." } });
    const created = () => b.cellCalls.filter((x) => x === "POST /api/profiles").length;
    expect((await make("redaction", null)).status).toBe(409);
    expect((await make("nouveau", "inconnu")).status).toBe(409);
    expect(created()).toBe(0);
    expect((await make("nouveau", "maitre")).status).toBe(200);
    expect(created()).toBe(1);
  });
});

describe("adresses mal formées", () => {
  test("un « % » isolé ne fait pas tomber la page (400, plus 500)", async () => {
    expect((await fetch(`${b.base}/%zz`)).status).toBe(400);
  });
});

describe("re-confirmation par code", () => {
  test("5 codes faux puis blocage de la session seule : se connecter reste possible", async () => {
    const st: number[] = [];
    for (let i = 0; i < 6; i++) st.push((await b.http("/api/auth/reauth", { method: "POST", json: { code: "000000" } })).status);
    expect(st).toEqual([403, 403, 403, 403, 403, 429]);
    expect((await b.http("/api/auth/login", { method: "POST", json: { username: "eleve", password: "faux", code: "000000" } })).status).toBe(401);
  }, 10_000);
});

describe("session", () => {
  test("se déconnecter ferme le chat, le terminal natif et le flux d'activité", async () => {
    const chat = await b.ws("/api/chat/ws?agent=maitre", { ...b.cookie(), Origin: PUBLIC }) as WebSocket;
    const pty = await b.ws("/c/admin/api/pty", { ...await b.native(), Origin: NATIVE }) as WebSocket;
    const sse = await b.http("/api/activity/stream");
    const reader = sse.body!.getReader();
    await reader.read();
    const ends = [closed(chat), closed(pty), Promise.race([(async () => { while (!(await reader.read()).done); return "fini"; })(), Bun.sleep(3000).then(() => "ouvert")])];
    expect((await b.http("/api/auth/logout", { method: "POST" })).status).toBe(200);
    expect(await Promise.all(ends)).toEqual([4401, 4401, "fini"]);
    expect((await b.http("/api/overview")).status).toBe(401);
  });
  test("un même code TOTP présenté deux fois en même temps n'ouvre qu'une session", async () => {
    const st = (await Promise.all([b.login(), b.login()])).map((r) => r.status).sort();
    expect(st).toEqual([200, 401]);
  }, 10_000);
});

describe("reset-account (téléphone perdu)", () => {
  test("retire le compte et ses sessions, donne un lien neuf, ne touche à rien d'autre", async () => {
    const r = b.cli("reset-account");
    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString()).toMatch(/^https:\/\/cockpit\.exemple\.test\/enroll\?token=[\w-]{40,}\n$/);
    const db = new Database(join(b.dir, "cockpit.sqlite"), { readonly: true });
    const n = (t: string) => (db.query(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    expect([n("users"), n("sessions"), n("login_attempts")]).toEqual([0, 0, 0]);
    expect(db.query("SELECT actor, target FROM audit WHERE action = 'account_reset'").all()).toEqual([{ actor: "system", target: "eleve" }]);
    db.close();
    expect(b.cli("reset-account").exitCode).toBe(3); // plus de compte
    expect(await b.enroll()).toBe(200);
  });
});

describe("adresse du client", () => {
  const tries = async (x: Bench, n: number) => { const out: number[] = []; for (let i = 0; i < n; i++) out.push((await x.http("/api/auth/login", { method: "POST", headers: { "X-Forwarded-For": `203.0.113.${i + 1}` }, json: { username: "eleve", password: "faux", code: "000000" } })).status); return out; };
  test("X-Forwarded-For inventé par une cellule : ignoré, le blocage tient", async () => {
    const x = await startBench();
    try { expect(await tries(x, 7)).toEqual([401, 401, 401, 401, 401, 429, 429]); } finally { await x.stop(); }
  }, 30_000);
  test("essais envoyés tous en même temps : comptés un par un, le blocage tient", async () => {
    const x = await startBench();
    try {
      const st = await Promise.all(Array.from({ length: 20 }, () => x.http("/api/auth/login", { method: "POST", json: { username: "eleve", password: "faux", code: "000000" } }).then((r) => r.status)));
      expect([st.filter((n) => n === 401).length, st.filter((n) => n === 429).length]).toEqual([5, 15]);
    } finally { await x.stop(); }
  }, 30_000);
  test("derrière un proxy déclaré : chaque navigateur a son propre compteur", async () => {
    const x = await startBench({ proxies: "127.0.0.0/8" });
    try { expect(await tries(x, 6)).toEqual([401, 401, 401, 401, 401, 401]); } finally { await x.stop(); }
  }, 30_000);
});
