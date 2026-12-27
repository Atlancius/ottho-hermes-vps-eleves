import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CELL_PALETTE, parseCells } from "../src/config";
import { allCellMeta, cellMeta, knownCell, setCellsForTest } from "../src/cells";
import { db, purge, RETENTION_DAYS } from "../src/db";
import { featureOfPath, parseFeatureList, resolveFeatures } from "../src/features";
import { clientAddress, parseProxies } from "../src/net";
import { CELL_PREFIX } from "../src/proxy";
import { isSafeNext } from "../src/native";
import { orgCheckDue } from "../src/orgcheck";
import { otpauthUri } from "../src/totp";

const KEY = "ab".repeat(32);
const cellsFile = {
  admin: { url: "http://172.31.20.10:4860/", username: "cockpit", key_hex: KEY },
  "r-d": { url: "http://172.31.20.11:4860", username: "cockpit", key_hex: KEY, label: "R&D", color: "#112233", container: "hermes-rd" },
  Bad: { url: "http://x:1", username: "u", key_hex: KEY },
  "1abc": { url: "http://x:1", username: "u", key_hex: KEY },
  nokey: { url: "http://x:1", username: "u", key_hex: "zz" },
};

describe("cellules dynamiques (cells.json)", () => {
  test("identifiants libres, défauts de libellé, couleur et conteneur ; entrées invalides ignorées", () => {
    const m = parseCells(cellsFile);
    expect([...m.keys()]).toEqual(["admin", "r-d"]);
    expect(m.get("admin")!.meta).toEqual({ id: "admin", index: 0, label: "ADMIN", color: CELL_PALETTE[0], container: "hermes-admin" });
    expect(m.get("admin")!.secret.url).toBe("http://172.31.20.10:4860");
    expect(m.get("r-d")!.meta).toMatchObject({ label: "R&D", color: "#112233", container: "hermes-rd" });
  });
  test("au plus 8 cellules", () => {
    const many = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`c${i}`, { url: "http://x:1", username: "u", key_hex: KEY }]));
    expect(parseCells(many).size).toBe(8);
    expect(parseCells(null).size).toBe(0);
    expect(parseCells([1, 2]).size).toBe(0);
  });
  test("libellé et couleur : cells.json > organisation.yaml > défauts", () => {
    setCellsForTest(parseCells(cellsFile));
    expect(cellMeta("admin", { admin: { label: "Pilotage", color: "#ABCDEF" } })).toMatchObject({ label: "Pilotage", color: "#ABCDEF" });
    expect(cellMeta("r-d", { "r-d": { label: "X", color: "#000000" } })).toMatchObject({ label: "R&D", color: "#112233" });
    expect(allCellMeta().map((c) => c.id)).toEqual(["admin", "r-d"]);
    expect(knownCell("r-d")).toBe(true);
    expect(knownCell("mail")).toBe(false);
  });
  test("préfixe /c/<cellule> générique et tickets natifs limités aux cellules connues", () => {
    setCellsForTest(parseCells(cellsFile));
    expect(CELL_PREFIX.exec("/c/r-d/api/status")?.[1]).toBe("r-d");
    expect(CELL_PREFIX.exec("/c/Admin/x")).toBeNull();
    expect(isSafeNext("/c/r-d/chat?profile=maitre")).toBe(true);
    expect(isSafeNext("/c/inconnue/chat")).toBe(false);
    expect(isSafeNext("/c/admin//evil")).toBe(false);
    expect(isSafeNext("/c/admin/../x")).toBe(false);
  });
});

describe("fonctions activables (COCKPIT_FEATURES)", () => {
  test("analyse : vide = défaut, noms inconnus ignorés", () => {
    expect(parseFeatureList(undefined)).toBeNull();
    expect(parseFeatureList("  ")).toBeNull();
    expect([...parseFeatureList("files, Storage,foo,notify")!]).toEqual(["files", "storage", "notify"]);
  });
  test("défaut : files + storage, + notify si Telegram est configuré", () => {
    expect([...resolveFeatures(null, { telegram: false })].sort()).toEqual(["files", "storage"]);
    expect([...resolveFeatures(null, { telegram: true })].sort()).toEqual(["files", "notify", "storage"]);
  });
  test("liste explicite : elle seule compte, les noms inconnus sont ignorés", () => {
    expect([...resolveFeatures(parseFeatureList("files,inconnue,notify"), { telegram: false })]).toEqual(["files", "notify"]);
    expect([...resolveFeatures(parseFeatureList("storage"), { telegram: true })]).toEqual(["storage"]);
  });
  test("routes rattachées à leur fonction", () => {
    expect(featureOfPath("/api/files/list")).toBe("files");
    expect(featureOfPath("/api/trash/restore")).toBe("files");
    expect(featureOfPath("/api/storage/cleanup")).toBe("storage");
    expect(featureOfPath("/api/host/containers")).toBeNull();
    expect(featureOfPath("/api/org")).toBeNull();
  });
});

describe("adresse du client (COCKPIT_TRUSTED_PROXIES)", () => {
  const h = (v?: string) => new Headers(v ? { "x-forwarded-for": v } : {});
  test("lue seulement derrière un proxy déclaré, dernière entrée seulement", () => {
    const t = parseProxies("172.31.20.1, 10.9.0.0/16, fd00::/8");
    expect(clientAddress(h("1.2.3.4, 203.0.113.9"), "172.31.20.1", t)).toBe("203.0.113.9");
    expect(clientAddress(h("203.0.113.9"), "::ffff:172.31.20.1", t)).toBe("203.0.113.9");
    expect(clientAddress(h("203.0.113.9"), "10.9.4.2", t)).toBe("203.0.113.9");
    expect(clientAddress(h("2001:db8::1"), "fd00::5", t)).toBe("2001:db8::1");
    expect(clientAddress(h("203.0.113.9"), "172.31.20.11", t)).toBe("172.31.20.11"); // une cellule
    expect(clientAddress(h("n'importe quoi"), "172.31.20.1", t)).toBe("172.31.20.1");
    expect(clientAddress(h(), "172.31.20.1", t)).toBe("172.31.20.1");
    expect(clientAddress(h("203.0.113.9"), undefined, t)).toBe("");
  });
  test("liste vide ou entrée invalide : aucune confiance", () => {
    for (const raw of ["", "traefik", "172.31.20.1/99", "172.31.20.1/x"]) expect(clientAddress(h("203.0.113.9"), "172.31.20.1", parseProxies(raw))).toBe("172.31.20.1");
  });
});

describe("purge", () => {
  test("sessions finies, enrôlements expirés et vieux journal retirés, le reste gardé", () => {
    const now = Date.now(), old = now - (RETENTION_DAYS + 1) * 86_400_000;
    db.query("INSERT INTO users (id, username, pw_hash, totp_secret, created_at) VALUES (77, 'purge', 'x', 'y', 0)").run();
    const s = db.query("INSERT INTO sessions (id_hash, user_id, created_at, last_seen, expires_at) VALUES (?, 77, 0, 0, ?)");
    s.run("purge-finie", now - 1); s.run("purge-vivante", now + 60_000);
    db.query("INSERT INTO enroll (token_hash, expires_at, pending_pw_hash) VALUES ('purge-vieux', ?, 'h'), ('purge-neuf', ?, NULL)").run(now - 1, now + 60_000);
    db.query("INSERT INTO audit (ts, actor, action, result) VALUES (?, 'purge', 'vieux', 'ok'), (?, 'purge', 'neuf', 'ok')").run(old, now);
    db.query("INSERT INTO alerts_read (alert_id, read_at) VALUES ('purge-vieux', ?), ('purge-neuf', ?)").run(old, now);
    purge(now);
    const ids = (sql: string) => (db.query(sql).values() as string[][]).map((r) => r[0]);
    expect(ids("SELECT id_hash FROM sessions WHERE user_id = 77")).toEqual(["purge-vivante"]);
    expect(ids("SELECT token_hash FROM enroll WHERE token_hash LIKE 'purge-%'")).toEqual(["purge-neuf"]);
    expect(ids("SELECT action FROM audit WHERE actor = 'purge'")).toEqual(["neuf"]);
    expect(ids("SELECT alert_id FROM alerts_read WHERE alert_id LIKE 'purge-%'")).toEqual(["purge-neuf"]);
  });
});

describe("divers", () => {
  test("émetteur TOTP configurable", () => {
    expect(otpauthUri("ABC", "eleve", "Mon Cockpit")).toBe("otpauth://totp/Mon%20Cockpit%3Aeleve?secret=ABC&issuer=Mon%20Cockpit&algorithm=SHA1&digits=6&period=30");
    expect(otpauthUri("ABC", "eleve")).toContain("issuer=Cockpit%20Hermes");
  });
  test("contrôle quotidien : heure locale du fuseau, une fois par jour", () => {
    const at = new Date("2026-03-10T06:40:00Z"); // 07:40 à Paris (UTC+1)
    expect(orgCheckDue(at, "07:30", "", "Europe/Paris")).toBe("2026-03-10");
    expect(orgCheckDue(at, "07:30", "2026-03-10", "Europe/Paris")).toBeNull();
    expect(orgCheckDue(at, "08:00", "", "Europe/Paris")).toBeNull();
    expect(orgCheckDue(at, "06:30", "", "UTC")).toBe("2026-03-10");
    expect(orgCheckDue(new Date("2026-03-10T09:00:00Z"), "07:30", "", "Europe/Paris")).toBeNull(); // fenêtre d'une heure passée
  });
});

describe("CLI enroll-link", () => {
  const run = (dataDir: string) => Bun.spawnSync([process.execPath, "src/cli.ts", "enroll-link"], {
    cwd: join(import.meta.dir, ".."),
    env: { ...process.env, COCKPIT_DATA_DIR: dataDir, COCKPIT_PUBLIC_ORIGIN: "https://cockpit.exemple.test", COCKPIT_FEATURES: "" },
  });
  test("affiche seulement l'URL, remplace le jeton précédent, code 3 une fois un compte créé", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cockpit-cli-"));
    const a = run(dir), b = run(dir);
    expect(a.exitCode).toBe(0);
    const urlA = a.stdout.toString().trim(), urlB = b.stdout.toString().trim();
    expect(urlA).toMatch(/^https:\/\/cockpit\.exemple\.test\/enroll\?token=[\w-]{40,}$/);
    expect(urlA.split("\n").length).toBe(1);
    expect(urlB).not.toBe(urlA);
    const { Database } = await import("bun:sqlite");
    const db = new Database(join(dir, "cockpit.sqlite"));
    const live = db.query("SELECT COUNT(*) AS n FROM enroll WHERE used_at IS NULL AND expires_at > ?").get(Date.now()) as { n: number };
    expect(live.n).toBe(1);
    const exp = db.query("SELECT MAX(expires_at) AS e FROM enroll").get() as { e: number };
    expect(exp.e - Date.now()).toBeGreaterThan(23.9 * 3600_000);
    db.query("INSERT INTO users (username, pw_hash, totp_secret, created_at) VALUES ('eleve', 'x', 'y', 0)").run();
    db.close();
    const c = run(dir);
    expect(c.exitCode).toBe(3);
    expect(c.stdout.toString()).toBe("");
  });
});
