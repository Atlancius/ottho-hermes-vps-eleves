// Composants de base du cockpit, construits sur le système de design (src/design/*.css).
// Les noms historiques (Dot, StateLine, Badge…) restent exportés : toutes les pages en profitent.

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { ApiError } from "../api";
import type { AgentState, State } from "../types";
import { cellLabel, cellStyle } from "../cells";
import { AGENT_STATE_LABEL, ago, cx, STATE_LABEL } from "../util";
import { PixelLine } from "../components/PixelRobot";
import { IconClose, IconExternal } from "../components/icons";
import { KitImg, type KitRobot } from "./kit";

// ---------------------------------------------------------------------------
// Pastilles et étiquettes
// ---------------------------------------------------------------------------

/** Pastille d'état : vert / orange / rouge / cercle vide (inconnu). */
export function Dot({ state, pulse, label }: { state: State; pulse?: boolean; label?: string }) {
  return <span className={cx("dot", `dot-${state}`, pulse && "dot-pulse")} role="img" aria-label={label ?? STATE_LABEL[state]} />;
}
export const StatusDot = Dot;

/** Pastille d'état d'agent (mêmes teintes que le QG). */
export function AgentDot({ state, label }: { state: AgentState; label?: string }) {
  return <span className={cx("agent-dot", `st-${state}`)} role="img" aria-label={label ?? AGENT_STATE_LABEL[state]} />;
}

/** Niveau 1 de lecture : pastille + phrase claire + « vu il y a … ». */
export function StateLine({ state, text, asOf, now }: { state: State; text: string; asOf?: number | string | null; now?: number }) {
  return (
    <div className="state-line">
      <Dot state={state} />
      <span className="state-text">{text}</span>
      {asOf !== undefined && <span className="faint small nowrap">vu {ago(asOf, now)}</span>}
    </div>
  );
}

/** Micro-étiquette mono, pastille de couleur facultative devant. */
export function Eyebrow({ children, as: As = "div", id, dot, className }: { children: ReactNode; as?: "div" | "h1" | "h2" | "h3" | "span" | "p"; id?: string; dot?: string | true; className?: string }) {
  return (
    <As className={cx("eyebrow", className)} id={id}>
      {dot && <span className="eyebrow-dot" style={dot === true ? undefined : ({ "--dot": dot } as CSSProperties)} aria-hidden="true" />}
      {children}
    </As>
  );
}

export function CellChip({ cell, color }: { cell?: string | null; color?: string }) {
  if (!cell) return null;
  return (
    <span className="chip-cell" style={cellStyle(cell, color)}>
      {cellLabel(cell)}
    </span>
  );
}
export const Chip = CellChip;

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | State | "paperclip" | "brass" }) {
  return <span className={cx("badge", `badge-${tone}`)}>{children}</span>;
}

/** Puce d'état en pilule : « Agents · 14 actifs ». */
export function Pill({ label, value, to, dot, title }: { label?: ReactNode; value: ReactNode; to?: string; dot?: State; title?: string }) {
  const inner = (
    <>
      {dot && <Dot state={dot} />}
      {label && <span>{label}</span>}
      <strong>{value}</strong>
    </>
  );
  return to ? (
    <Link className="status-pill" to={to} title={title}>
      {inner}
    </Link>
  ) : (
    <span className="status-pill" title={title}>
      {inner}
    </span>
  );
}

export type FilterItem<T extends string> = { id: T; label: string; count?: number; color?: string; icon?: ReactNode };

/** Filtres en pastilles avec compteurs (une seule valeur active). */
export function FilterPills<T extends string>({ items, active, onChange, label }: { items: FilterItem<T>[]; active: T; onChange: (id: T) => void; label: string }) {
  return (
    <div className="pills" role="group" aria-label={label}>
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          className={cx("pill", active === it.id && "is-on", it.count === 0 && active !== it.id && "is-empty")}
          aria-pressed={active === it.id}
          onClick={() => onChange(it.id)}
          style={it.color ? ({ "--cell": it.color } as CSSProperties) : undefined}
        >
          {it.icon}
          {it.color && <span className="pill-swatch" aria-hidden="true" />}
          {it.label}
          {it.count !== undefined && <span className="pill-count">{it.count}</span>}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Structure de page
// ---------------------------------------------------------------------------

export function PageHeader({ eyebrow, eyebrowDot, title, sub, children, hero }: { eyebrow?: string; eyebrowDot?: string | true; title: ReactNode; sub?: ReactNode; children?: ReactNode; hero?: boolean }) {
  return (
    <header className="page-head">
      <div className="page-head-main">
        {eyebrow && <Eyebrow dot={eyebrowDot ?? true}>{eyebrow}</Eyebrow>}
        <h1 className={hero ? "hero-title" : "h1"}>{title}</h1>
        {sub && <p className="page-head-sub">{sub}</p>}
      </div>
      {children && <div className="page-actions">{children}</div>}
    </header>
  );
}

/** État vide soigné : un robot du kit manga (M03 « doux » par défaut), une phrase, une action. */
export function EmptyState({ robot = "m03", title, children, action, compact }: { robot?: KitRobot; title: string; children?: ReactNode; action?: ReactNode; compact?: boolean }) {
  return (
    <div className={cx("empty", compact && "empty-compact")}>
      {compact ? (
        <span className="empty-bust" aria-hidden="true">
          <KitImg robot={robot} form="buste" size={48} />
        </span>
      ) : (
        <KitImg robot={robot} size={128} className="empty-robot" />
      )}
      <div className="stack-sm">
        <div className="empty-title">{title}</div>
        {children && <p>{children}</p>}
        {action && <div className="btn-row" style={compact ? undefined : { justifyContent: "center" }}>{action}</div>}
      </div>
    </div>
  );
}

/** Niveau 3 de lecture : brut technique à un clic. */
export function TechDetails({ data, label = "Détails techniques" }: { data: unknown; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="tech" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>{label}</summary>
      {open && <pre className="pre">{typeof data === "string" ? data : JSON.stringify(data, null, 2)}</pre>}
    </details>
  );
}

/** Micro-chargement : le robot pixel marche sur place avec un texte court ; invisible 300 ms (chargement rapide = rien à l'écran). */
export function Loading({ label = "Chargement…" }: { label?: string }) {
  return <PixelLine label={label} />;
}

/** Bloc fantôme pendant le premier chargement. */
export function Skeleton({ h = 18, w = "100%", r }: { h?: number; w?: number | string; r?: number }) {
  return <div className="skeleton" style={{ height: h, width: w, borderRadius: r }} aria-hidden="true" />;
}

export function ErrorNote({ error, onRetry, compact }: { error: ApiError | Error | string; onRetry?: () => void; compact?: boolean }) {
  const msg = typeof error === "string" ? error : error.message;
  return (
    <div className={cx("note", "note-error", compact && "note-compact")} role="alert">
      <span>{msg}</span>
      {onRetry && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={onRetry}>
          Réessayer
        </button>
      )}
    </div>
  );
}

/** Écran d'un lot pas encore livré (endpoint 404/501). */
/** Fonction coupée sur ce cockpit (501 « disabled ») ou service non relié. */
export function Unavailable({ what, native }: { what: string; native?: { label: string; href: string } }) {
  return (
    <div className="card unavailable">
      <KitImg robot="m02" size={96} />
      <div className="stack-sm">
        <Eyebrow dot="var(--champagne)">Non activé</Eyebrow>
        <h2 className="h3">Fonction désactivée sur ce cockpit</h2>
        <p className="muted">{what}</p>
        <p className="muted small">
          Pour l'activer : ajoute-la à <code className="mono">COCKPIT_FEATURES</code> dans le fichier <code className="mono">.env</code> du cockpit, puis redémarre-le.
        </p>
        {native && (
          <Link className="btn btn-primary align-start" to={native.href}>
            {native.label}
          </Link>
        )}
      </div>
    </div>
  );
}

export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="btn btn-ghost btn-sm" href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <IconExternal size={14} />
      <span className="sr-only">(nouvel onglet)</span>
    </a>
  );
}

// ---------------------------------------------------------------------------
// Modale, panneau, confirmation
// ---------------------------------------------------------------------------

/** Modale accessible basée sur <dialog> (piège de focus et Échap natifs). `sheet` : panneau latéral. */
export function Modal({ open, onClose, title, children, footer, wide, sheet }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean; sheet?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={cx("modal", wide && "modal-wide", sheet && "sheet")}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      {open && (
        <div className="modal-inner">
          <div className="modal-head">
            <h2 id={titleId} className="h3">
              {title}
            </h2>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Fermer">
              <IconClose />
            </button>
          </div>
          <div className="modal-body">{children}</div>
          {footer && <div className="modal-foot">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

export function Sheet(props: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode }) {
  return <Modal {...props} sheet />;
}

/**
 * Confirmation forte : affiche la cible et la conséquence ;
 * si `typeToConfirm` est fourni, il faut le retaper pour valider.
 */
export function ConfirmDialog({
  open,
  title,
  target,
  consequence,
  confirmLabel,
  danger,
  typeToConfirm,
  withReason,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  target: string;
  consequence: string;
  confirmLabel: string;
  danger?: boolean;
  typeToConfirm?: string;
  withReason?: { label: string; required?: boolean };
  busy?: boolean;
  error?: string | null;
  onConfirm: (reason: string) => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [reason, setReason] = useState("");
  const typedId = useId();
  const reasonId = useId();
  useEffect(() => {
    if (open) {
      setTyped("");
      setReason("");
    }
  }, [open]);
  const canGo = !busy && (!typeToConfirm || typed.trim() === typeToConfirm) && (!withReason?.required || reason.trim().length > 0);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Annuler
          </button>
          <button type="submit" form={`${typedId}-f`} className={cx("btn", danger ? "btn-danger" : "btn-primary")} disabled={!canGo}>
            {busy ? "En cours…" : confirmLabel}
          </button>
        </>
      }
    >
      <form
        id={`${typedId}-f`}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (canGo) onConfirm(reason.trim());
        }}
      >
        <div className={cx("confirm-box", danger && "is-danger")}>
          <div className="stack-sm">
            <Eyebrow>Cible</Eyebrow>
            <span className="mono break">{target}</span>
          </div>
          <div className="stack-sm">
            <Eyebrow>Conséquence</Eyebrow>
            <span>{consequence}</span>
          </div>
        </div>
        {withReason && (
          <div className="field">
            <label htmlFor={reasonId}>{withReason.label}</label>
            <input id={reasonId} className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} autoComplete="off" />
          </div>
        )}
        {typeToConfirm && (
          <div className="field">
            <label htmlFor={typedId}>
              Pour confirmer, tape <strong className="mono">{typeToConfirm}</strong>
            </label>
            <input id={typedId} className="input mono" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
          </div>
        )}
        <p className="muted small">Un code TOTP récent peut être demandé avant l'exécution.</p>
        {error && <ErrorNote error={error} compact />}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Notifications éphémères
// ---------------------------------------------------------------------------

type ToastItem = { id: number; text: string; tone: "ok" | "error" | "info" };
const ToastCtx = createContext<(text: string, tone?: ToastItem["tone"]) => void>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const push = useCallback((text: string, tone: ToastItem["tone"] = "ok") => {
    const id = ++seq.current;
    setItems((l) => [...l.slice(-3), { id, text, tone }]);
    window.setTimeout(() => setItems((l) => l.filter((t) => t.id !== id)), 5_000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={cx("toast", `toast-${t.tone}`)}>
            <Dot state={t.tone === "error" ? "error" : t.tone === "ok" ? "ok" : "unknown"} />
            <span>{t.text}</span>
            <button type="button" className="icon-btn" style={{ width: 28, height: 28 }} onClick={() => setItems((l) => l.filter((x) => x.id !== t.id))} aria-label="Fermer la notification">
              <IconClose size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast() {
  return useContext(ToastCtx);
}

// ---------------------------------------------------------------------------
// Jauges, onglets
// ---------------------------------------------------------------------------

/** Jauge horizontale avec seuils. */
export function Gauge({ label, value, max = 100, unit = "%", warn = 75, danger = 90, hint }: { label: string; value: number | null | undefined; max?: number; unit?: string; warn?: number; danger?: number; hint?: string }) {
  const known = value !== null && value !== undefined && Number.isFinite(value);
  const pct = known ? Math.max(0, Math.min(100, ((value as number) / max) * 100)) : 0;
  const tone: State = !known ? "unknown" : pct >= danger ? "error" : pct >= warn ? "warn" : "ok";
  return (
    <div className="gauge">
      <div className="gauge-head">
        <span className="eyebrow">{label}</span>
        <span className={cx("gauge-val", `tone-${tone}`)}>{known ? `${(value as number).toLocaleString("fr-FR", { maximumFractionDigits: 1 })}${unit ? ` ${unit}` : ""}` : "—"}</span>
      </div>
      <div className="gauge-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={known ? (value as number) : undefined} aria-valuetext={known ? undefined : "inconnu"}>
        <div className={cx("gauge-bar", `tone-${tone}`)} style={{ width: `${pct}%` }} />
      </div>
      {hint && <div className="faint small">{hint}</div>}
    </div>
  );
}

/** Onglets accessibles (flèches gauche/droite), l'onglet actif est piloté par le parent. */
export function Tabs<T extends string>({ tabs, active, onChange, label, accent }: { tabs: Array<{ id: T; label: string; count?: number }>; active: T; onChange: (t: T) => void; label: string; accent?: string }) {
  return (
    <div className="tabs" role="tablist" aria-label={label} style={accent ? ({ "--tab-accent": accent } as CSSProperties) : undefined}>
      {tabs.map((t, i) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          id={`tab-${t.id}`}
          aria-selected={active === t.id}
          tabIndex={active === t.id ? 0 : -1}
          className={cx("tab", active === t.id && "is-on")}
          onClick={() => onChange(t.id)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
            e.preventDefault();
            const n = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
            onChange(n.id);
            window.setTimeout(() => document.getElementById(`tab-${n.id}`)?.focus(), 0);
          }}
        >
          {t.label}
          {t.count !== undefined && <span className="tab-count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}
