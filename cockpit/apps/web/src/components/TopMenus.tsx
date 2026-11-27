import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { post, toApiError } from "../api";
import { useApi, useNow, useOrgIndex } from "../hooks";
import { useTheme, type ThemeChoice } from "../theme";
import type { Alert } from "../types";
import { ago, cx } from "../util";
import { Avatar } from "./Avatar";
import { KitImg } from "../design/kit";
import { IconBell, IconCheck, IconChevronDown, IconLogout, IconMonitor, IconMoon, IconSun } from "./icons";
import { Dot } from "./ui";

/** Menu déroulant générique : fermeture au clic extérieur et sur Échap. */
function Popover({ button, children, label, open, setOpen, className }: { button: ReactNode; children: ReactNode; label: string; open: boolean; setOpen: (v: boolean) => void; className?: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        (wrap.current?.querySelector("button") as HTMLButtonElement | null)?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, setOpen]);
  return (
    <div className="popover-wrap" ref={wrap}>
      {button}
      {open && (
        <div className={cx("popover", className)} role="region" aria-label={label}>
          {children}
        </div>
      )}
    </div>
  );
}

/** Une alerte compte dans le badge seulement si c'est une anomalie vivante. */
export function isLiveAnomaly(a: Alert): boolean {
  if (a.kind) return a.kind === "anomaly";
  return a.severity === "error" || a.severity === "warn";
}

const SOURCE_LABEL: Record<string, string> = {
  hostd: "Serveur",
  serveur: "Serveur",
  paperclip: "Paperclip",
};

type Group = { key: string; label: string; items: Alert[]; unread: number; live: boolean };

export function Notifications() {
  const [open, setOpen] = useState(false);
  const { data, error, reload } = useApi<Alert[]>("/api/alerts", 30_000);
  const [localRead, setLocalRead] = useState<Set<string>>(() => new Set());
  const [actionError, setActionError] = useState<string | null>(null);
  const navigate = useNavigate();
  const orgIdx = useOrgIndex();
  const now = useNow(30_000);
  const alerts = useMemo(() => (Array.isArray(data) ? data : []).map((a) => (localRead.has(a.id) ? { ...a, read: true } : a)), [data, localRead]);
  const badge = alerts.filter((a) => !a.read && isLiveAnomaly(a)).length;
  const unreadAll = alerts.filter((a) => !a.read);

  // Regroupement : anomalies vivantes d'abord, puis le reste par source.
  const groups = useMemo<Group[]>(() => {
    const m = new Map<string, Group>();
    for (const a of alerts) {
      const live = isLiveAnomaly(a);
      const ag = orgIdx.get(a.source);
      const key = live ? "live" : `src:${a.source}`;
      const label = live ? "Anomalies en cours" : ag?.name ?? SOURCE_LABEL[a.source.toLowerCase()] ?? a.source;
      const g = m.get(key) ?? { key, label, items: [], unread: 0, live };
      g.items.push(a);
      if (!a.read) g.unread++;
      m.set(key, g);
    }
    return [...m.values()].sort((x, y) => Number(y.live) - Number(x.live) || y.unread - x.unread || x.label.localeCompare(y.label, "fr"));
  }, [alerts, orgIdx]);

  const markRead = async (ids: string[]) => {
    if (!ids.length) return;
    setLocalRead((s) => new Set([...s, ...ids]));
    try {
      if (ids.length === 1) await post(`/api/alerts/${encodeURIComponent(ids[0])}/read`);
      else await post("/api/alerts/read-all", { ids: ids.slice(0, 200) });
      setActionError(null);
      void reload();
    } catch (e) {
      setActionError(toApiError(e).message);
    }
  };

  return (
    <Popover
      label="Notifications"
      open={open}
      setOpen={setOpen}
      className="notif-pop"
      button={
        <button type="button" className="icon-btn icon-btn-boxed" aria-label={badge ? `Notifications : ${badge} anomalie(s) non lue(s)` : "Notifications"} aria-expanded={open} onClick={() => setOpen(!open)}>
          <IconBell />
          {badge > 0 && (
            <span className="count" aria-hidden="true">
              {badge > 9 ? "9+" : badge}
            </span>
          )}
        </button>
      }
    >
      <div className="popover-head">
        <div className="stack-sm" style={{ gap: 2 }}>
          <span className="card-title">Notifications</span>
          <span className="faint small">{badge ? `${badge} anomalie${badge > 1 ? "s" : ""} non lue${badge > 1 ? "s" : ""}` : "Aucune anomalie non lue"}</span>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" disabled={unreadAll.length === 0} onClick={() => void markRead(unreadAll.map((a) => a.id))}>
          <IconCheck size={14} /> Tout marquer lu
        </button>
      </div>
      {error && !data && <p className="muted small pad">Notifications indisponibles : {error.message}</p>}
      {actionError && <p className="field-error pad">{actionError}</p>}
      {data && alerts.length === 0 && (
        <div className="empty empty-compact">
          <span className="empty-bust" aria-hidden="true">
            <KitImg robot="m02" form="buste" size={48} />
          </span>
          <div className="stack-sm">
            <div className="empty-title">Rien à signaler</div>
            <p>Les anomalies détectées par le cockpit apparaîtront ici.</p>
          </div>
        </div>
      )}
      {groups.map((g) => (
        <section key={g.key} className="notif-group" aria-label={g.label}>
          <div className="notif-group-head">
            <span className="eyebrow">
              {g.label}
              <span className="faint">{g.items.length}</span>
            </span>
            {g.unread > 0 && (
              <button type="button" className="btn btn-quiet btn-sm" onClick={() => void markRead(g.items.filter((a) => !a.read).map((a) => a.id))}>
                Marquer lu
              </button>
            )}
          </div>
          <ul className="notif-list">
            {g.items.slice(0, g.live ? 20 : 4).map((a) => {
              const ag = orgIdx.get(a.source);
              return (
                <li key={a.id}>
                  <button
                    type="button"
                    className={cx("notif", !a.read && "is-unread", !g.live && "is-mirror")}
                    onClick={() => {
                      if (!a.read) void markRead([a.id]);
                      setOpen(false);
                      if (a.link?.startsWith("/")) navigate(a.link);
                    }}
                  >
                    {ag ? <Avatar agent={ag} size={30} /> : <span className="notif-dot"><Dot state={a.severity === "info" ? "unknown" : a.severity} /></span>}
                    <span className="notif-text">
                      <span className="notif-title">{a.title}</span>
                      <span className="notif-detail">{a.detail}</span>
                      <span className="faint small">{ago(a.ts, now)}</span>
                    </span>
                    {!a.read && <span className="notif-unread" aria-label="non lue" />}
                  </button>
                </li>
              );
            })}
            {!g.live && g.items.length > 4 && <li className="faint small notif-more">+ {g.items.length - 4} autre(s) dans le journal</li>}
          </ul>
        </section>
      ))}
    </Popover>
  );
}

const THEMES: Array<{ v: ThemeChoice; label: string; icon: ReactNode }> = [
  { v: "dark", label: "Sombre", icon: <IconMoon size={14} /> },
  { v: "light", label: "Clair", icon: <IconSun size={14} /> },
  { v: "auto", label: "Auto", icon: <IconMonitor size={14} /> },
];

export function AccountMenu({ username }: { username?: string }) {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const logout = async () => {
    setBusy(true);
    try {
      await post("/api/auth/logout", {}, { noAuthRedirect: true });
      window.location.assign("/login");
    } catch (e) {
      setBusy(false);
      setError(toApiError(e).message);
    }
  };

  return (
    <Popover
      label="Compte"
      open={open}
      setOpen={setOpen}
      className="account-pop"
      button={
        <button type="button" className="account-btn" aria-label="Menu du compte" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="account-face" aria-hidden="true">
            {(username ?? "?").slice(0, 1).toUpperCase()}
          </span>
          <span className="account-name">{username ?? "—"}</span>
          <IconChevronDown size={14} />
        </button>
      }
    >
      <div className="popover-head">
        <div className="row">
          <span className="account-face account-face-lg" aria-hidden="true">
            {(username ?? "?").slice(0, 1).toUpperCase()}
          </span>
          <div className="stack-sm" style={{ gap: 0 }}>
            <span className="strong">{username ?? "—"}</span>
            <span className="faint small">Opérateur du cockpit</span>
          </div>
        </div>
      </div>
      <div className="pad stack-sm">
        <span className="eyebrow" id="theme-label">
          Apparence
        </span>
        <div className="segmented" role="radiogroup" aria-labelledby="theme-label">
          {THEMES.map((t) => (
            <button key={t.v} type="button" role="radio" aria-checked={theme === t.v} className={cx("seg", theme === t.v && "is-on")} onClick={() => setTheme(t.v)}>
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="pad" style={{ borderTop: "1px solid var(--line)" }}>
        <button type="button" className="btn btn-quiet btn-block" style={{ justifyContent: "flex-start" }} onClick={() => void logout()} disabled={busy}>
          <IconLogout />
          {busy ? "Déconnexion…" : "Se déconnecter"}
        </button>
        {error && <p className="field-error">{error}</p>}
      </div>
    </Popover>
  );
}
