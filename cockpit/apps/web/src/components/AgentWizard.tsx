// Assistant « Nouvel agent » : cellule → rôle et rattachement → modèle de départ → SOUL
// → bot Telegram facultatif → récapitulatif → exécution, avec le résultat de chaque étape.
// POST /api/lifecycle/agents (TOTP demandé par le client API commun sur 428).

import { useEffect, useId, useMemo, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { post, toApiError } from "../api";
import { loadOrg, useApi } from "../hooks";
import type { Org } from "../types";
import { cellColor, cellLabel, cellStyle, useCells } from "../cells";
import { cx, ROLE_LABEL } from "../util";
import { IconArrowRight, IconCheck, IconChevronLeft, IconClose, IconLock } from "./icons";
import { ErrorNote, Loading, Modal } from "./ui";

type Cell = string;
type Role = "cadre" | "equipe" | "perso" | "systeme";
type Template = { name: string; model: string | null; description: string };
type Step = { step: string; ok: boolean; detail?: string };
type Result = { ok: boolean; steps: Step[] };

const STEPS = ["Cellule", "Rôle", "Modèle", "SOUL", "Telegram", "Récapitulatif"] as const;
const ROLES: Array<{ id: Role; label: string; hint: string }> = [
  { id: "cadre", label: "Cadre", hint: "Rattaché au Maître, pilote un domaine." },
  { id: "equipe", label: "Équipe", hint: "Travaille sous un cadre, dans son équipe." },
  { id: "perso", label: "Perso", hint: "Usage personnel, hors de la hiérarchie." },
  { id: "systeme", label: "Système", hint: "Profil technique, sans conversation." },
];
const PROFILE_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
const TOKEN_RE = /^\d{6,12}:[A-Za-z0-9_-]{30,50}$/;

function slug(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function soulDraft(name: string, cell: Cell, role: Role, boss: string | null): string {
  return `# ${name || "Nouvel agent"}

Tu es ${name || "un agent"}, ${role === "equipe" ? "membre d'une équipe" : role === "cadre" ? "un cadre" : "un agent"} de la cellule ${cellLabel(cell)} du système Hermes${boss ? `, rattaché à ${boss}` : ""}.

## Mission
- Décris ici ce que l'agent fait, en une ou deux phrases.

## Règles
- Tu réponds en français, de façon directe et vérifiable.
- Tu ne publies rien et tu ne supprimes rien sans validation.
- Tu signales tout blocage au lieu de l'ignorer.
`;
}

export function AgentWizard({ open, onClose, org, initialCell }: { open: boolean; onClose: () => void; org: Org; initialCell?: Cell }) {
  const [step, setStep] = useState(0);
  const [cell, setCell] = useState<Cell | null>(initialCell ?? null);
  const [role, setRole] = useState<Role>("cadre");
  const [name, setName] = useState("");
  const [profile, setProfile] = useState("");
  const [profileTouched, setProfileTouched] = useState(false);
  // Le Maître : l'agent `role: maitre` de organisation.yaml (rattachement par défaut des cadres).
  const maitre = org.maitre ?? org.agents.find((a) => a.role === "maitre")?.id ?? "";
  const cells = useCells();
  const [reportsTo, setReportsTo] = useState<string>(maitre);
  const [chat, setChat] = useState(true);
  const [description, setDescription] = useState("");
  const [template, setTemplate] = useState<string>("");
  const [soul, setSoul] = useState("");
  const [soulTouched, setSoulTouched] = useState(false);
  const [token, setToken] = useState("");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<{ message: string; steps?: Step[] } | null>(null);
  const ids = { name: useId(), prof: useId(), boss: useId(), desc: useId(), soul: useId(), tok: useId(), chat: useId() };

  useEffect(() => {
    if (!open) return;
    setStep(initialCell ? 1 : 0);
    setCell(initialCell ?? null);
    setRole("cadre");
    setName("");
    setProfile("");
    setProfileTouched(false);
    setReportsTo(maitre);
    setChat(true);
    setDescription("");
    setTemplate("");
    setSoul("");
    setSoulTouched(false);
    setToken("");
    setResult(null);
    setError(null);
    setRunning(false);
  }, [open, initialCell, maitre]);

  const templates = useApi<Template[]>(open && cell ? `/api/lifecycle/templates?cell=${cell}` : null);
  const tlist = Array.isArray(templates.data) ? templates.data : [];
  useEffect(() => {
    if (!template && tlist.length) setTemplate(tlist[0].name);
  }, [tlist, template]);

  const leads = useMemo(() => org.agents.filter((a) => a.status !== "sleeping" && (a.role === "maitre" || a.role === "cadre")), [org]);
  const boss = org.agents.find((a) => a.id === reportsTo);

  useEffect(() => {
    if (!profileTouched) setProfile(slug(name));
  }, [name, profileTouched]);
  useEffect(() => {
    if (!soulTouched && cell) setSoul(soulDraft(name, cell, role, boss?.name ?? null));
  }, [name, cell, role, boss, soulTouched]);

  const exists = org.agents.some((a) => a.id === profile);
  const canNext = [
    !!cell,
    name.trim().length >= 2 && PROFILE_RE.test(profile) && !exists && (role !== "equipe" || !!reportsTo),
    !!template,
    soul.trim().length >= 20,
    !token || TOKEN_RE.test(token.trim()),
    true,
  ][step];

  const run = async () => {
    if (!cell) return;
    setRunning(true);
    setError(null);
    try {
      const r = await post<Result>("/api/lifecycle/agents", {
        cell,
        profile,
        name: name.trim(),
        role,
        reportsTo: reportsTo || null,
        template,
        soul,
        ...(description.trim() ? { description: description.trim() } : {}),
        chat: role === "systeme" ? false : chat,
        ...(token.trim() ? { botToken: token.trim() } : {}),
      });
      setToken(""); // le jeton n'est jamais conservé ni réaffiché
      setResult(r);
      void loadOrg(true);
    } catch (e) {
      const err = toApiError(e);
      const steps = Array.isArray(err.body?.steps) ? (err.body?.steps as Step[]) : undefined;
      setError({ message: err.message, steps });
    } finally {
      setRunning(false);
    }
  };

  const done = !!result;
  const color = cell ? cellColor(cell) : "var(--brass)";

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={done ? "Agent créé" : "Nouvel agent"}
      footer={
        done ? (
          <>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Fermer
            </button>
            <Link className="btn btn-primary" to={`/agents/${encodeURIComponent(profile)}`} onClick={onClose}>
              Ouvrir la fiche <IconArrowRight />
            </Link>
          </>
        ) : (
          <>
            {step > 0 && (
              <button type="button" className="btn btn-ghost" onClick={() => setStep((s) => s - 1)} disabled={running}>
                <IconChevronLeft size={16} /> Retour
              </button>
            )}
            <span className="grow" />
            {step < STEPS.length - 1 ? (
              <button type="button" className="btn btn-primary" disabled={!canNext} onClick={() => setStep((s) => s + 1)}>
                Continuer <IconArrowRight />
              </button>
            ) : (
              <button type="button" className="btn btn-primary" disabled={running} onClick={() => void run()}>
                {running ? "Création en cours…" : "Créer l'agent"}
              </button>
            )}
          </>
        )
      }
    >
      <div className="wizard" style={{ "--cell": color } as CSSProperties}>
        {!done && (
          <ol className="wizard-steps" aria-label="Étapes">
            {STEPS.map((s, i) => (
              <li key={s} className={cx(i < step && "is-done", i === step && "is-on")} aria-current={i === step ? "step" : undefined}>
                <span className="wizard-num">{i < step ? <IconCheck size={12} /> : i + 1}</span>
                <span className="wizard-label">{s}</span>
              </li>
            ))}
          </ol>
        )}

        {!done && step === 0 && (
          <div className="stack">
            <p className="muted">Dans quelle cellule l'agent vivra-t-il ? Son profil sera cloné depuis un agent existant de cette cellule.</p>
            <div className="choice-grid">
              {cells.map(({ id: c, label }) => (
                <button key={c} type="button" className={cx("choice", cell === c && "is-on")} style={cellStyle(c)} aria-pressed={cell === c} onClick={() => {
                  setCell(c);
                  setTemplate("");
                }}>
                  <span className="tile-planet" aria-hidden="true" />
                  <span className="stack-sm" style={{ gap: 2 }}>
                    <span className="chip-cell" style={cellStyle(c)}>{label}</span>
                    <span className="faint small">{org.agents.filter((a) => a.cell === c).length} agent(s)</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {!done && step === 1 && cell && (
          <div className="stack">
            <div className="grid-2">
              <div className="field">
                <label htmlFor={ids.name}>Nom affiché</label>
                <input id={ids.name} className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Ex. : Veille concurrentielle" autoFocus />
              </div>
              <div className="field">
                <label htmlFor={ids.prof}>Identifiant du profil</label>
                <input
                  id={ids.prof}
                  className="input mono"
                  value={profile}
                  maxLength={41}
                  aria-invalid={(profile.length > 0 && !PROFILE_RE.test(profile)) || exists || undefined}
                  onChange={(e) => {
                    setProfileTouched(true);
                    setProfile(e.target.value.toLowerCase());
                  }}
                />
                <span className={exists || (profile && !PROFILE_RE.test(profile)) ? "field-error" : "faint small"}>
                  {exists ? "Cet identifiant existe déjà dans l'organisation." : profile && !PROFILE_RE.test(profile) ? "Minuscules, chiffres et tirets, 2 à 41 caractères." : "Minuscules, chiffres et tirets. Il ne pourra plus changer."}
                </span>
              </div>
            </div>
            <div className="field">
              <span className="field-label">Rôle</span>
              <div className="role-grid" role="radiogroup" aria-label="Rôle">
                {ROLES.map((r) => (
                  <button key={r.id} type="button" role="radio" aria-checked={role === r.id} className={cx("choice choice-sm", role === r.id && "is-on")} onClick={() => {
                    setRole(r.id);
                    if (r.id === "cadre") setReportsTo(maitre);
                    if (r.id === "perso" || r.id === "systeme") setReportsTo("");
                    if (r.id === "equipe") setReportsTo(leads.find((l) => l.role === "cadre" && l.cell === cell)?.id ?? "");
                  }}>
                    <span className="strong">{r.label}</span>
                    <span className="small muted">{r.hint}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="grid-2">
              <div className="field">
                <label htmlFor={ids.boss}>Rattachement</label>
                <select id={ids.boss} className="input" value={reportsTo} onChange={(e) => setReportsTo(e.target.value)}>
                  <option value="">Aucun (racine)</option>
                  {leads.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({ROLE_LABEL[l.role]}
                      {l.cell ? ` · ${cellLabel(l.cell)}` : ""})
                    </option>
                  ))}
                </select>
                {role === "equipe" && !reportsTo && <span className="field-error">Un agent d'équipe doit avoir un responsable.</span>}
              </div>
              <div className="field">
                <label htmlFor={ids.desc}>Description courte (facultative)</label>
                <input id={ids.desc} className="input" value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} placeholder="Visible dans Hermes" />
              </div>
            </div>
            {role !== "systeme" && (
              <label className="check" htmlFor={ids.chat}>
                <input id={ids.chat} type="checkbox" checked={chat} onChange={(e) => setChat(e.target.checked)} />
                <span>
                  <span className="strong">Conversation depuis le cockpit</span>
                  <span className="small muted"> L'agent apparaît dans les Salons.</span>
                </span>
              </label>
            )}
          </div>
        )}

        {!done && step === 2 && cell && (
          <div className="stack">
            <p className="muted">Le nouvel agent reprend les réglages (garde-fous, approbations, outils) du profil choisi. Ni sa mémoire ni ses canaux ne sont copiés.</p>
            {templates.loading && <Loading label="Lecture des profils de la cellule…" />}
            {templates.error && <ErrorNote error={templates.error} onRetry={() => void templates.reload()} compact />}
            <div className="choice-list" role="radiogroup" aria-label="Modèle de départ">
              {tlist.map((t) => (
                <button key={t.name} type="button" role="radio" aria-checked={template === t.name} className={cx("choice choice-row", template === t.name && "is-on")} onClick={() => setTemplate(t.name)}>
                  <span className="radio-dot" aria-hidden="true" />
                  <span className="stack-sm grow" style={{ gap: 2 }}>
                    <span className="mono strong">{t.name}</span>
                    {t.description && <span className="small muted">{t.description}</span>}
                  </span>
                  {t.model && <span className="badge">{t.model}</span>}
                </button>
              ))}
              {templates.data && tlist.length === 0 && <p className="muted small">Aucun profil existant dans cette cellule : impossible de cloner.</p>}
            </div>
          </div>
        )}

        {!done && step === 3 && (
          <div className="field">
            <label htmlFor={ids.soul}>SOUL de départ</label>
            <textarea
              id={ids.soul}
              className="input textarea editor mono"
              rows={16}
              value={soul}
              onChange={(e) => {
                setSoulTouched(true);
                setSoul(e.target.value);
              }}
              spellCheck={false}
            />
            <span className="faint small">{soul.trim().length < 20 ? "20 caractères au moins." : "Tu pourras le modifier ensuite dans l'onglet Consignes de la fiche."}</span>
          </div>
        )}

        {!done && step === 4 && (
          <div className="stack">
            <p className="muted">Facultatif : le jeton du bot Telegram créé avec @BotFather. Il est transmis une seule fois au serveur, n'est jamais journalisé ni réaffiché, et le bot devient actif au prochain redémarrage de la cellule.</p>
            <div className="field">
              <label htmlFor={ids.tok}>Jeton du bot (facultatif)</label>
              <div className="input-icon">
                <IconLock size={16} />
                <input id={ids.tok} className="input mono" type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} placeholder="123456789:AA…" aria-invalid={(!!token && !TOKEN_RE.test(token.trim())) || undefined} />
              </div>
              {token && !TOKEN_RE.test(token.trim()) && <span className="field-error">Format attendu : chiffres, deux-points, puis 30 à 50 caractères.</span>}
            </div>
          </div>
        )}

        {!done && step === 5 && cell && (
          <div className="stack">
            <dl className="recap">
              <div>
                <dt>Cellule</dt>
                <dd>
                  <span className="chip-cell" style={cellStyle(cell)}>{cellLabel(cell)}</span>
                </dd>
              </div>
              <div>
                <dt>Agent</dt>
                <dd>
                  {name} <span className="mono faint">{profile}</span>
                </dd>
              </div>
              <div>
                <dt>Rôle</dt>
                <dd>{ROLE_LABEL[role]}</dd>
              </div>
              <div>
                <dt>Rattachement</dt>
                <dd>{boss ? boss.name : "Aucun (racine)"}</dd>
              </div>
              <div>
                <dt>Modèle de départ</dt>
                <dd className="mono">{template}</dd>
              </div>
              <div>
                <dt>Conversation cockpit</dt>
                <dd>{role !== "systeme" && chat ? "Oui" : "Non"}</dd>
              </div>
              <div>
                <dt>Bot Telegram</dt>
                <dd>{token ? "Jeton fourni (masqué)" : "Aucun"}</dd>
              </div>
              <div>
                <dt>SOUL</dt>
                <dd>{soul.trim().split("\n").length} lignes</dd>
              </div>
            </dl>
            <p className="faint small">La création demande ton code TOTP. Elle clone le profil, écrit le SOUL puis met à jour organisation.yaml.</p>
            {error && (
              <div className="stack-sm">
                <ErrorNote error={error.message} compact />
                {error.steps && <StepList steps={error.steps} />}
              </div>
            )}
          </div>
        )}

        {done && result && (
          <div className="stack">
            <div className={cx("note", result.ok ? "note-ok" : "note-warn")}>
              <span>{result.ok ? `${name} est créé et rattaché à l'organisation.` : "Création partielle : vérifie les étapes en échec ci-dessous."}</span>
            </div>
            <StepList steps={result.steps} />
          </div>
        )}
      </div>
    </Modal>
  );
}

export function StepList({ steps }: { steps: Step[] }) {
  return (
    <ol className="step-list">
      {steps.map((s, i) => (
        <li key={i} className={s.ok ? "is-ok" : "is-ko"}>
          <span className="step-icon" aria-label={s.ok ? "réussie" : "en échec"}>
            {s.ok ? <IconCheck size={13} /> : <IconClose size={13} />}
          </span>
          <span className="stack-sm" style={{ gap: 1 }}>
            <span>{s.step}</span>
            {s.detail && <span className="mono faint small break">{s.detail}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}
