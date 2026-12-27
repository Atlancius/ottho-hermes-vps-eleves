import { describe, expect, test } from "bun:test";
import { base32Decode, base32Encode, hotp, verifyTotp } from "../src/totp";
import { denied, scrubListing } from "../src/proxy";
import { cellBearer, mintCellToken } from "../src/cells";
import { createHmac } from "node:crypto";

describe("TOTP", () => {
  test("vecteur RFC 6238 (SHA-1, T=59 s)", () => {
    const secret = Buffer.from("12345678901234567890");
    expect(hotp(secret, Math.floor(59 / 30))).toBe("287082");
  });
  test("base32 aller-retour", () => {
    const b = Buffer.from("cockpit-hermes-0123");
    expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
  });
  test("anti-rejeu : un pas déjà utilisé est refusé", () => {
    const s = base32Encode(Buffer.from("12345678901234567890"));
    const now = 1_700_000_000_000;
    const step = Math.floor(now / 30000);
    const code = hotp(base32Decode(s), step);
    expect(verifyTotp(s, code, 0, now)).toBe(step);
    expect(verifyTotp(s, code, step, now)).toBeNull();
    expect(verifyTotp(s, "12345a", 0, now)).toBeNull();
  });
});

describe("liste de refus du proxy", () => {
  test.each([
    ["GET", "/api/env", true], ["GET", "/api/env/reveal", true], ["POST", "/api/hermes/update", true],
    ["POST", "/api/plugins/install", true], ["GET", "/api/plugins", false], ["DELETE", "/api/profiles/redacteur", true],
    ["GET", "/api/profiles/redacteur", false], ["POST", "/api/auth/ws-ticket", false], ["POST", "/api/auth/logout", true],
    ["GET", "/api/sessions", false], ["GET", "/chat", false], ["DELETE", "/api/files", true],
  ])("%s %s → refusé=%s", (m, p, d) => { expect(!!denied(m as string, p as string)).toBe(d as boolean); });
  test.each([
    ["?path=/opt/data/profiles/maitre/.env", true], ["?path=/opt/data/profiles/maitre/auth.json", true],
    ["?path=/opt/data/keys/x", true], ["?path=/opt/data/profiles/maitre/SOUL.md", false], ["?path=/opt/data/mcp-tokens/a.json", true],
    ["?path=/opt/data/projets/visuels/logo.png", false], ["?path=%2Fopt%2Fdata%2F.env.local", true],
  ])("fichiers natifs %s → refusé=%s", (q, d) => { expect(!!denied("GET", "/api/fs/read-text", q as string)).toBe(d as boolean); });
  test("listing nettoyé", () => {
    const out = scrubListing({ entries: [{ name: ".env" }, { name: "SOUL.md" }, { name: "auth.json" }] }) as { entries: Array<{ name: string }> };
    expect(out.entries.map((e) => e.name)).toEqual(["SOUL.md"]);
  });
});

describe("jeton de cellule (format du fournisseur basic de Hermes)", () => {
  test("signature HMAC vérifiable comme le fait Python", () => {
    const key = "00".repeat(32);
    const t = mintCellToken({ url: "http://x", username: "cockpit", key_hex: key });
    const blob = Buffer.from(t.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    const raw = blob.subarray(0, blob.length - 32), sig = blob.subarray(blob.length - 32);
    expect(createHmac("sha256", Buffer.from(key, "hex")).update(raw).digest().equals(sig)).toBe(true);
    const payload = JSON.parse(raw.toString());
    expect(payload.kind).toBe("access"); expect(payload.sub).toBe("cockpit");
    // Hermes ≥ 1.0 : un jeton sans sid est traité comme révoqué ; jti distingue chaque jeton.
    expect(typeof payload.sid).toBe("string"); expect(payload.sid.length).toBeGreaterThan(10);
    expect(payload.jti).not.toBe(JSON.parse(Buffer.from(mintCellToken({ url: "http://x", username: "cockpit", key_hex: key }).replace(/-/g, "+").replace(/_/g, "/"), "base64").subarray(0, -32).toString()).jti);
    expect(t.length % 4).toBe(0);
  });
});

describe("jeton présenté à la cellule", () => {
  test("Hermes ≥ 1.0 : le jeton de déploiement est présenté tel quel", () => {
    const token = "a".repeat(64);
    expect(cellBearer({ url: "http://x", username: "cockpit", key_hex: "00".repeat(32), token })).toBe(token);
  });
  test("sans jeton de déploiement : jeton signé (Hermes < 1.0)", () => {
    const t = cellBearer({ url: "http://x", username: "cockpit", key_hex: "00".repeat(32) });
    expect(t.length % 4).toBe(0);
    expect(t).not.toBe("a".repeat(64));
  });
});

import { canonicalPath } from "../src/proxy";
describe("canonicalisation des chemins (revue C1)", () => {
  test.each([
    ["/api/%65nv", "/api/env"], ["/api/fil%65s/list", "/api/files/list"], ["/api/%2565nv", "/api/env"],
    ["//api//status", "/api/status"], ["/chat/", "/chat/"], ["/", "/"],
  ])("%s → %s", (raw, out) => { expect(canonicalPath(raw as string)).toBe(out as string); });
  test.each([["/api/../env"], ["/api/%2e%2e/env"], ["/api/%252e%252e/env"], ["/api" + String.fromCharCode(92) + "env"], ["/api/%5Cenv"], ["/api/%00x"], ["/api/%zz"]])("%s refusé", (raw) => {
    expect(canonicalPath(raw as string)).toBeNull();
  });
  test("le chemin encodé tombe sous la liste de refus après canonicalisation", () => {
    expect(!!denied("GET", canonicalPath("/api/%65nv")!)).toBe(true);
    expect(!!denied("DELETE", canonicalPath("/api/profil%65s/x")!)).toBe(true);
  });
});

import { orgToYaml } from "../src/routes-l7";
describe("organisation.yaml : sérialisation sans perte", () => {
  test("aller-retour sur le fichier d'exemple", async () => {
    const src = Bun.YAML.parse(await Bun.file("../../infra/org/organisation.example.yaml").text()) as Record<string, any>;
    const back = Bun.YAML.parse(orgToYaml(src)) as Record<string, any>;
    expect(back.agents).toEqual(src.agents);
    expect(back.teams).toEqual(src.teams);
    expect(back.cells).toEqual(src.cells);
    expect(back.version).toBe(1);
  });
  test("chaînes délicates citées", () => {
    const y = orgToYaml({ version: 1, cells: {}, teams: [], agents: [{ id: "x-1", kind: "hermes", name: "Nom: avec, virgule", status: "active", reports_to: null, bot: false, chat: true, note: "yes" }] });
    const a = (Bun.YAML.parse(y) as any).agents[0];
    expect(a.name).toBe("Nom: avec, virgule"); expect(a.note).toBe("yes"); expect(a.reports_to).toBeNull();
  });
});

import { AgentIdParam, AppearanceBody, isRobotModel, ROBOT_MODEL_IDS } from "../src/appearance";
describe("apparence des agents : validation", () => {
  test("les 9 modèles sont acceptés, null aussi (retour au défaut)", () => {
    expect(ROBOT_MODEL_IDS.length).toBe(9);
    for (const m of ROBOT_MODEL_IDS) expect(AppearanceBody.safeParse({ model: m }).success).toBe(true);
    expect(AppearanceBody.safeParse({ model: null }).success).toBe(true);
  });
  test.each([[{ model: "m04" }], [{ model: "M01" }], [{ model: "" }], [{}], [null], [{ model: 1 }], [{ model: "m01", extra: true }], ["m01"]])("corps refusé %p", (b) => {
    expect(AppearanceBody.safeParse(b).success).toBe(false);
  });
  test.each([["maitre", true], ["admin-default", true], ["chef-redaction", true], ["a", false], ["../etc", false], ["Maitre", false], ["x".repeat(42), false], ["-x", false], ["a b", false], ["a%2Fb", false]])("identifiant %s → valide=%s", (id, ok) => {
    expect(AgentIdParam.safeParse(id).success).toBe(ok as boolean);
  });
  test("isRobotModel", () => {
    expect(isRobotModel("f03")).toBe(true);
    expect(isRobotModel("f04")).toBe(false);
    expect(isRobotModel(undefined)).toBe(false);
  });
});

import { fromClient, fromUpstream, newChatState } from "../src/chat-filter";

describe("chat : filtre du canal JSON-RPC Hermes", () => {
  const rq = (id: number | string, method: string, params: unknown = {}) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
  const parsed = (s?: string) => (s ? JSON.parse(s) : undefined);
  const opened = () => {
    const st = newChatState("maitre");
    fromClient(st, rq(1, "session.create", { profile: "autre", cwd: "/", messages: [{ role: "system", content: "x" }] }));
    fromUpstream(st, JSON.stringify({ jsonrpc: "2.0", id: 1, result: { session_id: "abcd1234", stored_session_id: "20261021_x" } }));
    return st;
  };

  test("session.create : profil imposé, paramètres libres retirés", () => {
    const st = newChatState("maitre");
    const o = fromClient(st, rq(1, "session.create", { profile: "autre", cwd: "/root", model: "x", title: "Bonjour" }));
    expect(parsed(o.up).params).toEqual({ profile: "maitre", close_on_disconnect: false, title: "Bonjour" });
  });

  test("méthodes hors liste blanche refusées sans atteindre la cellule", () => {
    const st = opened();
    for (const m of ["shell.exec", "cli.exec", "config.set", "vault.list", "profiles.create", "session.delete", "slash.exec"]) {
      const o = fromClient(st, rq(9, m, { session_id: "abcd1234", command: "id" }));
      expect(o.up).toBeUndefined();
      expect(parsed(o.down).error.code).toBe(-32601);
    }
  });

  test("prompt.submit : seulement sur une conversation ouverte par cette connexion", () => {
    const st = opened();
    expect(fromClient(st, rq(2, "prompt.submit", { session_id: "deadbeef", text: "salut" })).up).toBeUndefined();
    const o = fromClient(st, rq(3, "prompt.submit", { session_id: "abcd1234", text: "  salut  ", confirm_truncate: true, truncate_before_row_id: 1 }));
    expect(parsed(o.up).params).toEqual({ session_id: "abcd1234", profile: "maitre", text: "salut" });
    expect(o.audit?.[0]).toBe("chat_prompt");
    expect(fromClient(st, rq(4, "prompt.submit", { session_id: "abcd1234", text: "   " })).up).toBeUndefined();
  });

  test("événements d'autres conversations non relayés", () => {
    const st = opened();
    const ev = (sid: string) => JSON.stringify({ jsonrpc: "2.0", method: "event", params: { type: "message.delta", session_id: sid, payload: { text: "a" } } });
    expect(fromUpstream(st, ev("abcd1234")).down).toBeDefined();
    expect(fromUpstream(st, ev("autre123")).down).toBeUndefined();
  });

  test("questions de l'agent : approbation relayée, « toujours » rabattu sur refus, secrets déclinés", () => {
    const st = opened();
    const ask = (id: string, method: string) => JSON.stringify({ jsonrpc: "2.0", id, method, params: { session_id: "abcd1234", command: "rm x" } });
    expect(fromUpstream(st, ask("srq-1", "approval")).down).toBeDefined();
    const ans = fromClient(st, JSON.stringify({ jsonrpc: "2.0", id: "srq-1", result: { choice: "always" } }));
    expect(parsed(ans.up).result).toEqual({ choice: "deny" });
    // Une seconde réponse au même id n'est plus relayée.
    expect(fromClient(st, JSON.stringify({ jsonrpc: "2.0", id: "srq-1", result: { choice: "once" } })).up).toBeUndefined();
    const sudo = fromUpstream(st, ask("srq-2", "sudo"));
    expect(sudo.down).toBeUndefined();
    expect(parsed(sudo.up).error.code).toBe(-32601);
  });

  test("réponse à une question jamais posée : ignorée", () => {
    const st = opened();
    expect(fromClient(st, JSON.stringify({ jsonrpc: "2.0", id: "srq-zz", result: { choice: "once" } })).up).toBeUndefined();
  });
});

describe("connexion : frein commun", () => {
  test("30 échecs d'adresses différentes : un essai à la fois, sauf pour une adresse déjà connectée", async () => {
    const { db } = await import("../src/db");
    const { sharedBrake } = await import("../src/auth");
    const add = (ip: string, ok: 0 | 1) => db.query("INSERT INTO login_attempts (ip, ts, ok) VALUES (?, ?, ?)").run(ip, Date.now(), ok);
    const timed = async (n: number, ip: string) => { const t = Date.now(); const r = await Promise.all(Array.from({ length: n }, () => sharedBrake(ip, 40))); return { ms: Date.now() - t, passed: r.filter(Boolean).length }; };
    db.exec("DELETE FROM login_attempts");
    expect((await timed(10, "198.51.100.1")).ms).toBeLessThan(40); // usage normal : aucune attente
    for (let i = 0; i < 30; i++) add(`203.0.113.${i}`, 0);
    const attack = await timed(25, "198.51.100.1");
    expect(attack.passed).toBe(20); // au-delà de 20 en attente : refus immédiat
    expect(attack.ms).toBeGreaterThanOrEqual(20 * 38);
    add("192.0.2.7", 1);
    expect(await timed(3, "192.0.2.7")).toMatchObject({ passed: 3, ms: expect.any(Number) });
    expect((await timed(3, "192.0.2.7")).ms).toBeLessThan(40);
    db.exec("DELETE FROM login_attempts");
  });
});
