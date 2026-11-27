// Mode démo du QG (?mock=1 ou « Simuler l'activité ») : activité réaliste générée côté client,
// pour vérifier les animations quand le système est calme. Jamais mélangée aux vraies données :
// le QG affiche alors un bandeau « Activité simulée ».
// Les scénarios sont déduits de l'organisation reçue (/api/org), quelle que soit sa forme :
// Maître → cadres, chef d'équipe → membres, entre membres, délégations à des sous-agents, tâches planifiées.

import type { Agent, Org } from "../types";
import type { LinkKind, LiveActivity, LiveLink } from "./activity";

type Scenario = { from: string; to: string | null; toLabel?: string; kind: LinkKind; title: string };

const TASKS = [
  "Préparer le point de la semaine",
  "Résumer les nouveautés du jour",
  "Relire le brouillon de la newsletter",
  "Classer les demandes entrantes",
  "Mettre à jour le tableau de suivi",
  "Vérifier les factures du mois",
  "Planifier les tâches de demain",
  "Rassembler les sources du dossier",
  "Proposer trois idées de sujets",
  "Corriger les liens cassés de la documentation",
  "Préparer les réponses aux questions fréquentes",
  "Archiver les documents terminés",
];
const DELEGATIONS = ["Extraire les chiffres du mois", "Vérifier une source douteuse", "Comparer deux versions d'un document"];
const MAX_SCENARIOS = 12;

function scenarios(org: Org | undefined): Scenario[] {
  const awake = (org?.agents ?? []).filter((a) => a.status !== "sleeping" && a.live?.state !== "error");
  const byId = new Map(awake.map((a) => [a.id, a]));
  const maitre = (org?.maitre ? byId.get(org.maitre) : undefined) ?? awake.find((a) => a.role === "maitre");
  const cadres = awake.filter((a) => a.reports_to === maitre?.id && a.role !== "equipe");
  const out: Scenario[] = [];
  let n = 0;
  const task = () => TASKS[n++ % TASKS.length];

  // Le Maître confie une tâche à chaque cadre (et aux agents Paperclip).
  for (const c of cadres) if (maitre) out.push({ from: maitre.id, to: c.id, kind: "kanban", title: task() });
  // Chaque chef d'équipe confie une tâche à ses membres ; les membres se relisent entre eux.
  for (const t of org?.teams ?? []) {
    const members = t.members.map((m) => byId.get(m)).filter((a): a is Agent => !!a);
    if (!byId.has(t.lead)) continue;
    for (const m of members) out.push({ from: t.lead, to: m.id, kind: "kanban", title: task() });
    if (members.length >= 2) out.push({ from: members[0].id, to: members[1].id, kind: "peer", title: "Relire le travail de l'autre avant envoi" });
  }
  // Délégations ponctuelles à des sous-agents temporaires.
  cadres.filter((c) => c.kind === "hermes").slice(0, DELEGATIONS.length).forEach((c, i) => out.push({ from: c.id, to: null, toLabel: "sous-agent", kind: "delegate", title: DELEGATIONS[i] }));
  // Tâche planifiée : le profil racine d'une cellule lance un contrôle chez un cadre de la même cellule.
  for (const root of awake.filter((a) => a.role === "systeme")) {
    const target = cadres.find((c) => c.cell === root.cell);
    if (target) out.push({ from: root.id, to: target.id, kind: "cron", title: "Contrôle quotidien planifié" });
  }
  // Mélange stable : alterne les familles pour éviter que seul le Maître s'anime.
  return out.map((s, i) => ({ s, k: (i * 7) % out.length })).sort((a, b) => a.k - b.k).map((x) => x.s).slice(0, MAX_SCENARIOS);
}

const SLOT_MS = 6000;
const CYCLE = 12;
/** Un scénario est actif 4 créneaux sur 12, décalé de 3 : 3 à 5 liens vivants à tout moment. */
function liveAt(i: number, slot: number): boolean {
  return (slot + i * 3) % CYCLE < 4;
}

export function demoActivity(org: Org | undefined, now: number): LiveActivity {
  const agent = new Map((org?.agents ?? []).map((a) => [a.id, a]));
  const name = (id: string) => agent.get(id)?.name ?? id;
  const slot = Math.floor(now / SLOT_MS);
  const links: LiveLink[] = [];
  const agents: LiveActivity["agents"] = {};
  const feed: LiveActivity["feed"] = [];

  scenarios(org).forEach((s, i) => {
    const cell = agent.get(s.from)?.cell ?? "";
    // Début du créneau d'activité courant (pour l'heure « depuis » et le fil).
    let start = slot;
    while (start > slot - CYCLE && liveAt(i, start - 1)) start--;
    const startedAt = start * SLOT_MS;
    if (liveAt(i, slot)) {
      links.push({ id: `demo-${i}`, from: s.from, to: s.to, toLabel: s.toLabel ?? s.to ?? "", kind: s.kind, title: s.title, status: "en cours", since: startedAt });
      agents[s.from] = { state: "working", task: s.title, lastActivityAt: now };
      if (s.to) agents[s.to] = { state: "working", task: s.title, lastActivityAt: now };
    }
    // Fil : derniers démarrages et fins de tâche.
    for (let k = slot; k > slot - CYCLE; k--) {
      if (liveAt(i, k) && !liveAt(i, k - 1)) feed.push({ ts: k * SLOT_MS, cell, kind: s.kind, text: `${name(s.from)} → ${s.to ? name(s.to) : (s.toLabel ?? "sous-agent")} : ${s.title}` });
      if (!liveAt(i, k) && liveAt(i, k - 1)) feed.push({ ts: k * SLOT_MS, cell, kind: "done", text: `${name(s.to ?? s.from)} a terminé : ${s.title}` });
    }
  });
  feed.sort((a, b) => b.ts - a.ts);
  return { asOf: now, demo: true, agents, links, feed: feed.slice(0, 8) };
}
