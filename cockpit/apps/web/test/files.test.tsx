// Page Fichiers : création, téléchargement et fichiers qui contiennent un secret, avec un serveur simulé.
import { beforeEach, describe, expect, test } from "bun:test";
import { FileBrowser } from "../src/files/FileBrowser";
import { render } from "./render";

type Call = { method: string; path: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
let downloads: string[] = [];
let replies: Record<string, () => { status?: number; body: unknown }> = {};

const zone = { id: "admin", label: "Cellule ADMIN", write: true, message: null };
const entry = (name: string) => ({ name, path: `/${name}`, type: "file", size: 12, mtime: 1_760_000_000_000, mime: "text/plain" });
const file = (extra: Record<string, unknown>) => ({ body: { name: "a.txt", path: "/a.txt", mime: "text/plain", encoding: "utf-8", content: "bonjour", size: 7, sha256: "a".repeat(64), truncated: false, ...extra } });

beforeEach(() => {
  calls = [];
  downloads = [];
  replies = { "/api/files/list": () => ({ body: { zone: "admin", path: "/", write: true, entries: [entry("a.txt")] } }), "/api/files/read": () => file({}) };
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const path = String(url).split("?")[0]!;
    calls.push({ method: init.method ?? "GET", path: String(url), body: typeof init.body === "string" ? JSON.parse(init.body) : null });
    const r = replies[path]?.() ?? { status: 404, body: { error: "not_found" } };
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as typeof fetch;
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { downloads.push(`${this.download} ${this.getAttribute("href")}`); };
});
const puts = () => calls.filter((c) => c.method === "PUT");

describe("nouveau fichier", () => {
  test("nom déjà pris : le message s'affiche, rien n'est écrasé, l'éditeur ne s'ouvre pas", async () => {
    replies["/api/files/text"] = () => ({ status: 409, body: { error: "exists", message: "Un fichier porte déjà ce nom." } });
    const v = await render(<FileBrowser zone={zone} />);
    await v.click("Nouveau fichier");
    expect(document.activeElement?.tagName).toBe("INPUT"); // sinon Entrée ferme la fenêtre au lieu de créer
    await v.type("dialog input", "a.txt");
    await v.click("Créer et ouvrir");
    expect(puts()).toEqual([{ method: "PUT", path: "/api/files/text", body: { zone: "admin", path: "/a.txt", content: "", create: true } }]);
    expect(v.text()).toContain("Un fichier porte déjà ce nom.");
    expect(v.host.querySelector("textarea")).toBeNull();
  });

  test("nom libre : créé puis ouvert ; l'enregistrement présente l'empreinte lue", async () => {
    replies["/api/files/text"] = () => ({ body: { sha256: "b".repeat(64) } });
    replies["/api/files/read"] = () => file({ name: "note.md", path: "/note.md", content: "" });
    const v = await render(<FileBrowser zone={zone} />);
    await v.click("Nouveau fichier");
    await v.click("Créer et ouvrir");
    expect(v.text()).toContain("Fichier « note.md » créé.");
    await v.type("textarea", "du texte");
    await v.click("Enregistrer");
    expect(puts()[1]!.body).toEqual({ zone: "admin", path: "/note.md", content: "du texte", expectedSha256: "a".repeat(64) });
  });
});

describe("téléchargement", () => {
  test("refus du serveur : le message s'affiche et rien n'est enregistré", async () => {
    replies["/api/files/download/prepare"] = () => ({ status: 403, body: { error: "secret_content", message: "Ce fichier contient un secret." } });
    const v = await render(<FileBrowser zone={zone} />);
    await v.check("Sélectionner a.txt");
    await v.click("Télécharger");
    expect(v.text()).toContain("Ce fichier contient un secret.");
    expect(downloads).toEqual([]);
  });

  test("fichier contrôlé : le navigateur reçoit le lien avec le numéro du contrôle", async () => {
    replies["/api/files/download/prepare"] = () => ({ body: { id: "f".repeat(32), name: "a.txt", size: 12 } });
    const v = await render(<FileBrowser zone={zone} />);
    await v.check("Sélectionner a.txt");
    await v.click("Télécharger");
    expect(downloads).toEqual([`a.txt /api/files/download?zone=admin&path=%2Fa.txt&id=${"f".repeat(32)}`]);
  });
});

test("fichier avec un secret : contenu masqué annoncé, ni modification ni téléchargement", async () => {
  replies["/api/files/read"] = () => file({ content: "MOT_DE_PASSE=***", masked: true, editable: false });
  const v = await render(<FileBrowser zone={zone} />);
  await v.click("a.txt");
  expect(v.text()).toContain("Ce fichier contient un secret");
  expect(v.host.querySelector("textarea")!.readOnly).toBe(true);
  expect(v.button("Enregistrer")).toBeUndefined();
  expect(v.button("Télécharger")).toBeUndefined();
});
