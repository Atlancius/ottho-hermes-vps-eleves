import { expect, test } from "bun:test";
import { FEATURES } from "../src/capabilities";
import { navFor } from "../src/nav";
import { safeNext } from "../src/util";

test("retour après connexion : une page du cockpit, jamais un autre site", () => {
  for (const ok of ["/", "/fichiers?zone=admin#x", "/agents/maitre"]) expect(safeNext(ok)).toBe(ok);
  for (const bad of [null, "", "https://ailleurs.test/", "//ailleurs.test", "/\\ailleurs.test", "/\t/ailleurs.test", "/.//ailleurs.test", "//[", "/login?next=/", "/enroll"]) expect(safeNext(bad)).toBe("/");
});

test("menu : les pages Fichiers et Mémoire suivent les fonctions du serveur", () => {
  const pages = (on: string[]) => navFor((f) => on.includes(f)).flatMap((g) => g.items.map((i) => i.to));
  expect(FEATURES).toEqual(["files", "storage", "notify"]);
  expect(pages([])).not.toContain("/fichiers");
  expect(pages(["storage"])).toContain("/fichiers");
  expect(pages(["storage"])).not.toContain("/memoire");
  expect(pages(["files"])).toContain("/memoire");
});
