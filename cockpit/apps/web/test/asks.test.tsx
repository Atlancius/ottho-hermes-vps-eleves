// Carte d'accord du chat : ce que l'élève voit avant d'accepter.
import { describe, expect, test } from "bun:test";
import { readAsk, type ChatAsk } from "../src/chat/asks";
import { AskCard } from "../src/chat/ChatView";
import { render } from "./render";

const card = async (params: Record<string, unknown>) => {
  const answers: Array<[string, Record<string, unknown>]> = [];
  const view = await render(<AskCard ask={readAsk("r1", "approval", params) as ChatAsk} onAnswer={(id, r) => answers.push([id, r])} />);
  return { ...view, answers };
};

describe("carte d'accord", () => {
  test("Hermes 1.0 (sans `jobs`) : commande, description et choix, rien de plus", async () => {
    const v = await card({ command: "rm -r build", description: "suppression récursive", choices: ["once", "session", "always", "deny"] });
    expect(v.text()).toBe("L'agent demande ton accordsuppression récursiverm -r build Autoriser une fois Autoriser pour la conversation Refuser");
    expect(v.host.querySelector("ol")).toBeNull();
    expect(v.host.querySelector("p")!.className).toBe("muted small");
  });

  test("Hermes 1.1 : chaque tâche planifiée est affichée avant l'accord", async () => {
    const v = await card({
      kind: "schedule", command: "cron", description: "3 tâches", choices: ["once", "session", "always", "deny"],
      jobs: [{ index: 1, name: "Veille du matin", summary: "tous les jours à 8 h" }, { index: 2, name: "Relance", summary: "chaque lundi\nenvoie un message" }, { index: 3, name: "", summary: "" }],
    });
    expect(v.text()).toContain("Ton accord crée ces 3 tâches planifiées :");
    const items = [...v.host.querySelectorAll("ol.chat-jobs > li")];
    expect(items.map((li) => li.textContent)).toEqual(["Veille du matintous les jours à 8 h", "Relancechaque lundi\nenvoie un message", "Tâche sans nom"]);
    await v.click("Autoriser une fois");
    expect(v.answers).toEqual([["r1", { choice: "once" }]]);
  });

  test("une ligne illisible compte quand même : le nombre affiché est celui qui sera créé", async () => {
    const v = await card({ kind: "schedule", jobs: [{ index: 1, name: "A" }, null, "x"] });
    expect(v.text()).toContain("ces 3 tâches");
    expect(v.host.querySelectorAll("ol.chat-jobs > li").length).toBe(3);
  });

  test("modification d'une tâche : la liste des changements garde ses lignes", async () => {
    const v = await card({ kind: "schedule_edit", description: "Heure : 8 h devient 7 h\nLieu : inchangé" });
    expect(v.host.querySelector("p")!.className).toContain("chat-plan");
    expect(v.host.querySelector("ol")).toBeNull();
  });

  test("question inconnue du cockpit : pas de carte", () => {
    expect(readAsk("r1", "sudo", {})).toBeNull();
  });
});
