// Actions de cycle de vie dans la fiche agent : sommeil / réveil, rattachement, suppression (sauvegarde avant).
// Toutes passent par le TOTP (428 → modale de re-confirmation, puis rejeu).

import { useEffect, useId, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, patch, post, toApiError } from "../api";
import { loadOrg } from "../hooks";
import type { Agent, AgentRole, Org } from "../types";
import { cellLabel } from "../cells";
import { ROLE_LABEL } from "../util";
import { StepList } from "./AgentWizard";
import { IconMoon, IconPlay, IconUsers } from "./icons";
import { ErrorNote, Modal, useToast } from "./ui";

type Step = { step: string; ok: boolean; detail?: string };
const EDIT_ROLES: Array<Exclude<AgentRole, "maitre" | "paperclip">> = ["cadre", "equipe", "perso", "systeme"];

export function LifecycleActions({ agent, org, onChanged }: { agent: Agent; org: Org | undefined; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  if (agent.kind !== "hermes") return null;
  const sleeping = agent.status === "sleeping";
  const protectedAgent = agent.role === "maitre" || agent.role === "systeme";

  const toggleSleep = async () => {
    setBusy(true);
    try {
      await post(`/api/lifecycle/agents/${encodeURIComponent(agent.id)}/sleep`, { sleeping: !sleeping });
      toast(sleeping ? `${agent.name} est réveillé.` : `${agent.name} est en sommeil.`);
      void loadOrg(true);
      onChanged();
    } catch (e) {
      toast(toApiError(e).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {!protectedAgent && (
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void toggleSleep()}>
          {sleeping ? <IconPlay size={15} /> : <IconMoon size={15} />}
          {busy ? "En cours…" : sleeping ? "Réveiller" : "Mettre en sommeil"}
        </button>
      )}
      {agent.role !== "maitre" && (
        <button type="button" className="btn btn-ghost" onClick={() => setEditing(true)}>
          <IconUsers size={15} /> Rattachement
        </button>
      )}
      {!protectedAgent && (
        <button type="button" className="btn btn-danger-ghost" onClick={() => setDeleting(true)}>
          Supprimer
        </button>
      )}
      {editing && org && <EditModal agent={agent} org={org} onClose={() => setEditing(false)} onDone={() => { setEditing(false); toast("Organisation mise à jour, contrôle d'alignement lancé."); void loadOrg(true); onChanged(); }} />}
      {deleting && <DeleteModal agent={agent} onClose={() => setDeleting(false)} />}
    </>
  );
}

function EditModal({ agent, org, onClose, onDone }: { agent: Agent; org: Org; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(agent.name);
  const [role, setRole] = useState<AgentRole>(agent.role);
  const [reportsTo, setReportsTo] = useState(agent.reports_to ?? "");
  const [chat, setChat] = useState(agent.chat);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const id = useId();
  const leads = org.agents.filter((a) => a.id !== agent.id && (a.role === "maitre" || a.role === "cadre"));
  const dirty = name !== agent.name || role !== agent.role || reportsTo !== (agent.reports_to ?? "") || chat !== agent.chat;

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const body: Record<string, unknown> = {};
      if (name !== agent.name) body.name = name.trim();
      if (role !== agent.role) body.role = role;
      if (reportsTo !== (agent.reports_to ?? "")) body.reportsTo = reportsTo || null;
      if (chat !== agent.chat) body.chat = chat;
      await patch(`/api/lifecycle/agents/${encodeURIComponent(agent.id)}`, body);
      onDone();
    } catch (e) {
      setErr(toApiError(e).message);
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Rattachement de ${agent.name}`}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Annuler
          </button>
          <button type="submit" form={`${id}-f`} className="btn btn-primary" disabled={!dirty || busy || name.trim().length < 2 || (role === "equipe" && !reportsTo)}>
            {busy ? "Enregistrement…" : "Enregistrer"}
          </button>
        </>
      }
    >
      <form id={`${id}-f`} className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="field">
          <label htmlFor={`${id}-n`}>Nom affiché</label>
          <input id={`${id}-n`} className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="grid-2">
          <div className="field">
            <label htmlFor={`${id}-r`}>Rôle</label>
            <select id={`${id}-r`} className="input" value={role} onChange={(e) => setRole(e.target.value as AgentRole)}>
              {EDIT_ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABEL[r]}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}-b`}>Rattaché à</label>
            <select id={`${id}-b`} className="input" value={reportsTo} onChange={(e) => setReportsTo(e.target.value)}>
              <option value="">Aucun (racine)</option>
              {leads.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                  {l.cell ? ` · ${cellLabel(l.cell)}` : ""}
                </option>
              ))}
            </select>
          </div>
        </div>
        <label className="check" htmlFor={`${id}-c`}>
          <input id={`${id}-c`} type="checkbox" checked={chat} onChange={(e) => setChat(e.target.checked)} />
          <span>
            <span className="strong">Conversation depuis le cockpit</span>
            <span className="small muted"> L'agent apparaît dans les Salons.</span>
          </span>
        </label>
        <p className="faint small">L'enregistrement réécrit organisation.yaml (code TOTP demandé) puis relance le contrôle d'alignement.</p>
        {err && <ErrorNote error={err} compact />}
      </form>
    </Modal>
  );
}

function DeleteModal({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [backup, setBackup] = useState<string | null>(null);
  const navigate = useNavigate();
  const id = useId();
  useEffect(() => setTyped(""), []);

  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ ok: boolean; steps: Step[]; backup: string }>(`/api/lifecycle/agents/${encodeURIComponent(agent.id)}`, { method: "DELETE", body: { confirm: typed.trim() } });
      setSteps(r.steps);
      setBackup(r.backup);
      void loadOrg(true);
    } catch (e) {
      const ae = toApiError(e);
      setErr(ae.message);
      if (Array.isArray(ae.body?.steps)) setSteps(ae.body?.steps as Step[]);
    } finally {
      setBusy(false);
    }
  };

  const done = !!backup;
  return (
    <Modal
      open
      onClose={done ? () => navigate("/agents") : onClose}
      title={done ? `${agent.name} est supprimé` : `Supprimer ${agent.name}`}
      footer={
        done ? (
          <button type="button" className="btn btn-primary" onClick={() => navigate("/agents")}>
            Retour aux agents
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Annuler
            </button>
            <button type="submit" form={`${id}-f`} className="btn btn-danger" disabled={busy || typed.trim() !== agent.id}>
              {busy ? "Suppression…" : "Supprimer définitivement"}
            </button>
          </>
        )
      }
    >
      {done ? (
        <div className="stack">
          {steps && <StepList steps={steps} />}
          <div className="note note-info">
            <span>
              Sauvegarde du profil conservée : <span className="mono break">{backup}</span>
            </span>
          </div>
        </div>
      ) : (
        <form id={`${id}-f`} className="stack" onSubmit={(e) => { e.preventDefault(); if (typed.trim() === agent.id) void run(); }}>
          <div className="confirm-box is-danger">
            <div className="stack-sm">
              <span className="eyebrow">Cible</span>
              <span className="mono">
                {agent.cell ? `${cellLabel(agent.cell)} / ` : ""}
                {agent.profile}
              </span>
            </div>
            <div className="stack-sm">
              <span className="eyebrow">Conséquence</span>
              <span>Le profil est sauvegardé, puis supprimé dans Hermes et retiré de l'organisation. Sa mémoire et ses sessions partent avec lui ; la sauvegarde permet de le restaurer à la main.</span>
            </div>
          </div>
          <div className="field">
            <label htmlFor={id}>
              Pour confirmer, tape <strong className="mono">{agent.id}</strong>
            </label>
            <input id={id} className="input mono" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
          </div>
          <p className="faint small">Ton code TOTP sera demandé avant l'exécution.</p>
          {err && <ErrorNote error={err} compact />}
          {steps && <StepList steps={steps} />}
        </form>
      )}
    </Modal>
  );
}
