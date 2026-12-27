import { afterEach } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

let unmount: (() => void) | null = null;
afterEach(() => { unmount?.(); unmount = null; });

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });

/** Affiche un composant et rend de quoi l'utiliser comme le ferait l'élève : lire, cliquer, écrire. */
export async function render(node: ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  unmount = () => { act(() => root.unmount()); host.remove(); };
  act(() => root.render(node));
  await settle();
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === label);
  return {
    host,
    text: () => host.textContent ?? "",
    button,
    async click(label: string) {
      const b = button(label);
      if (!b) throw new Error(`bouton absent : ${label}`);
      act(() => b.click());
      await settle();
    },
    async check(label: string) {
      act(() => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!.click());
      await settle();
    },
    /** Écrit dans le champ visible (modale ou éditeur). */
    async type(selector: string, value: string) {
      const el = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      act(() => {
        Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await settle();
    },
  };
}
