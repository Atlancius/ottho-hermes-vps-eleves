import type { ServerWebSocket } from "bun";
import { cell, cellBearer } from "./cells";
import { sessionAlive, touchSession, trackChannel } from "./channels";
import { audit } from "./db";
import { fromClient, fromUpstream, type ChatState, type Out } from "./chat-filter";

export { newChatState } from "./chat-filter";

// Chat du cockpit (onglets Demander et Salons) : le navigateur parle au canal JSON-RPC natif de Hermes
// (`/api/ws` du dashboard de la cellule, celui de l'interface de chat officielle), à travers ce relais.
// Le relais authentifie la connexion avec un jeton signé (`?token=`, jamais vu par le navigateur), impose le
// profil de l'agent et ne laisse passer qu'une liste blanche d'appels : ouvrir ou reprendre une conversation,
// envoyer un message, interrompre, répondre à une approbation ou à une question de l'agent.
// Tout le reste (config, shell, vault, profils…) est refusé ici, avant d'atteindre la cellule.

export const CHAT_WS = /^\/api\/chat\/ws$/;

export type ChatWsData = {
  kind: "chat";
  agentId: string;
  cellId: string;
  profile: string;
  actor: string;
  session: string;
  untrack?: () => void;
  ip: string;
  upstream?: WebSocket;
  queue: string[];
  st: ChatState;
};

/** Applique une décision du filtre : envoi vers la cellule, vers le navigateur, journal d'audit. */
function relay(ws: ServerWebSocket<ChatWsData>, o: Out) {
  const up = ws.data.upstream;
  if (o.up && up?.readyState === WebSocket.OPEN) up.send(o.up);
  if (o.down) try { ws.send(o.down); } catch { /* navigateur parti */ }
  if (o.audit) audit(ws.data.actor, o.audit[0], `${ws.data.agentId} (${ws.data.cellId}/${ws.data.profile})`, o.audit[1], ws.data.ip);
}

export const chatWsHandlers = {
  open(ws: ServerWebSocket<ChatWsData>) {
    if (!sessionAlive(ws.data.session)) { ws.close(4401, "session terminée"); return; }
    ws.data.untrack = trackChannel(ws.data.session, () => ws.close(4401, "session terminée"));
    const c = cell(ws.data.cellId);
    if (!c) { ws.close(1011, "cellule inconnue"); return; }
    // Jeton de 60 s vérifié une seule fois, à l'ouverture du canal (même vérification que l'API REST native).
    const url = `${c.url.replace(/^http/, "ws")}/api/ws?token=${encodeURIComponent(cellBearer(c))}`;
    const up = new WebSocket(url, { headers: { Origin: c.url } } as unknown as string[]);
    ws.data.upstream = up;
    up.onopen = () => { for (const m of ws.data.queue) relay(ws, fromClient(ws.data.st, m)); ws.data.queue = []; };
    up.onmessage = (ev) => {
      const text = typeof ev.data === "string" ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString("utf8");
      // Protocole ligne par ligne : une trame peut porter plusieurs messages JSON.
      for (const line of text.split("\n")) if (line.trim()) relay(ws, fromUpstream(ws.data.st, line));
    };
    up.onclose = (ev) => { try { ws.close(ev.code >= 4000 ? 4502 : 1011, ev.code >= 4000 ? "refus de la cellule" : "cellule déconnectée"); } catch { /* déjà fermé */ } };
    up.onerror = () => { try { ws.close(1011, "cellule injoignable"); } catch { /* déjà fermé */ } };
  },
  message(ws: ServerWebSocket<ChatWsData>, msg: string | Buffer) {
    touchSession(ws.data.session);
    const text = typeof msg === "string" ? msg : msg.toString("utf8");
    if (ws.data.upstream?.readyState === WebSocket.OPEN) relay(ws, fromClient(ws.data.st, text));
    else if (ws.data.queue.length < 64) ws.data.queue.push(text);
  },
  close(ws: ServerWebSocket<ChatWsData>) {
    ws.data.untrack?.();
    try { ws.data.upstream?.close(); } catch { /* déjà fermé */ }
  },
};
