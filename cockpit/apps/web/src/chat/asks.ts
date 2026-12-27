// Questions posées par l'agent pendant une conversation (demande d'accord, clarification) : lecture des paramètres
// envoyés par Hermes, sans React (testée dans test/asks.test.tsx).

/** Tâche planifiée proposée par l'agent. `index` : son numéro dans la demande, à partir de 1. */
export type AskJob = { index: number; name: string; summary: string };

export type ChatAsk =
  | { kind: "approval"; id: string; command: string; description: string; choices: string[]; planned: boolean; jobs: AskJob[] }
  | { kind: "clarify"; id: string; questions: Array<{ qid: string; question: string; choices: string[] }> };

type Obj = Record<string, unknown>;
const rows = (v: unknown): Obj[] => (Array.isArray(v) ? v.map((x) => (x && typeof x === "object" ? (x as Obj) : {})) : []);

/** `null` : question que le cockpit ne sait pas afficher. */
export function readAsk(id: string, method: string, p: Obj): ChatAsk | null {
  if (method === "approval") {
    const choices = Array.isArray(p.choices) ? (p.choices as string[]).filter((c) => c !== "always") : ["once", "deny"];
    // Hermes 1.1 et plus : une seule demande peut porter plusieurs tâches planifiées, et l'accord les crée toutes.
    // Aucune ligne n'est écartée, même incomplète : le nombre affiché est celui qui sera créé.
    const jobs = rows(p.jobs).map((j, i) => ({ index: typeof j.index === "number" ? j.index : i + 1, name: String(j.name ?? "").trim() || "Tâche sans nom", summary: String(j.summary ?? "").trim() }));
    return { kind: "approval", id, command: String(p.command ?? ""), description: String(p.description ?? ""), choices, planned: p.kind === "schedule" || p.kind === "schedule_edit", jobs };
  }
  if (method === "clarify") {
    return { kind: "clarify", id, questions: rows(p.questions).map((q) => ({ qid: String(q.qid ?? ""), question: String(q.question ?? ""), choices: Array.isArray(q.choices) ? (q.choices as string[]) : [] })) };
  }
  return null;
}
