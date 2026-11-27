import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CELL_PALETTE, parseCells } from "../src/config";
import { allCellMeta, cellMeta, knownCell, setCellsForTest } from "../src/cells";
import { featureOfPath, parseFeatureList, resolveFeatures } from "../src/features";
import { CELL_PREFIX } from "../src/proxy";
import { isSafeNext } from "../src/native";
import { orgCheckDue } from "../src/orgcheck";
import { otpauthUri } from "../src/totp";

const KEY = "ab".repeat(32);
const cellsFile = {
  admin: { url: "http://172.31.20.10:9119/", username: "cockpit", key_hex: KEY },
  "r-d": { url: "http://172.31.20.11:9119", username: "cockpit", key_hex: KEY, label: "R&D", color: "#112233", container: "hermes-rd" },
  Bad: { url: "http://x:1", username: "u", key_hex: KEY },
  "1abc": { url: "http://x:1", username: "u", key_hex: KEY },
  nokey: { url: "http://x:1", username: "u", key_hex: "zz" },
};

describe("cellules dynamiques (cells.json)", () => {
  test("identifiants libres, défauts de libellé, couleur et conteneur ; entrées invalides ignorées", () => {
    const m = parseCells(cellsFile);
    expect([...m.keys()]).toEqual(["admin", "r-d"]);
    expect(m.get("admin")!.meta).toEqual({ id: "admin", index: 0, label: "ADMIN", color: CELL_PALETTE[0], container: "hermes-admin" });
    expect(m.get("admin")!.secret.url).toBe("http://172.31.20.10:9119");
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
  test("défaut : files + storage, + paperclip si l'URL est définie, + notify si Telegram est configuré", () => {
    expect([...resolveFeatures(null, { paperclipConfigured: false, telegram: false })].sort()).toEqual(["files", "storage"]);
    expect([...resolveFeatures(null, { paperclipConfigured: true, telegram: true })].sort()).toEqual(["files", "notify", "paperclip", "storage"]);
  });
  test("liste explicite ; fonctions absentes de l'édition toujours coupées ; paperclip exige sa configuration", () => {
    const l = parseFeatureList("files,publication,galaxy,console,paperclip");
    expect([...resolveFeatures(l, { paperclipConfigured: false, telegram: true })]).toEqual(["files"]);
    expect([...resolveFeatures(parseFeatureList("paperclip"), { paperclipConfigured: true, telegram: false })]).toEqual(["paperclip"]);
  });
  test("routes rattachées à leur fonction", () => {
    expect(featureOfPath("/api/files/list")).toBe("files");
    expect(featureOfPath("/api/trash/restore")).toBe("files");
    expect(featureOfPath("/api/storage/cleanup")).toBe("storage");
    expect(featureOfPath("/api/paperclip/overview")).toBe("paperclip");
    expect(featureOfPath("/api/publication/days")).toBe("publication");
    expect(featureOfPath("/api/heavy")).toBe("heavy");
    expect(featureOfPath("/api/host/backups")).toBe("backups");
    expect(featureOfPath("/api/host/containers")).toBeNull();
    expect(featureOfPath("/api/org")).toBeNull();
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
  const run = (dataDir: string) => Bun.spawnSync(["bun", "src/cli.ts", "enroll-link"], {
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
