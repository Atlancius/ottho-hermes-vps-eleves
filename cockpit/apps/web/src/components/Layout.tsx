import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { api, mockActive, toApiError } from "../api";
import { noteServerTime } from "../clock";
import { useApi, useMediaQuery } from "../hooks";
import { loadCapabilities, useCapabilities } from "../capabilities";
import { loadCells } from "../cells";
import { navFor, type NavBadge, type NavIcon } from "../nav";
import { useTransitionNavigate } from "../transition";
import type { AuthState, Org, Overview, State } from "../types";
import { kitSrc } from "../design/kit";
import { cx } from "../util";
import { CommandPalette } from "./CommandPalette";
import { HermesLoader } from "./HermesLoader";
import { HermesTransition } from "./HermesTransition";
import { pageLabelOf } from "./PixelRobot";
import {
  IconBuilding,
  IconChat,
  IconChevronDown,
  IconClip,
  IconFolder,
  IconHome,
  IconList,
  IconMemory,
  IconMenu,
  IconSearch,
  IconServer,
  IconUsers,
  IconWing,
} from "./icons";
import { ReauthProvider } from "./Reauth";
import { AccountMenu, Notifications } from "./TopMenus";
import { Dot, ErrorNote, ToastProvider } from "./ui";

const COLLAPSE_KEY = "cockpit-nav-collapsed";
const GROUPS_KEY = "cockpit-nav-groups";

const ICONS: Record<NavIcon, () => ReactNode> = {
  home: () => <IconHome />,
  wing: () => <IconWing />,
  users: () => <IconUsers />,
  chat: () => <IconChat />,
  building: () => <IconBuilding />,
  clip: () => <IconClip />,
  memory: () => <IconMemory />,
  server: () => <IconServer />,
  folder: () => <IconFolder />,
  list: () => <IconList />,
};

function readLs(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeLs(key: string, v: string): void {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* stockage indisponible */
  }
}

// ---------------------------------------------------------------------------
// Contexte partagé de la coque : vue d'ensemble et organisation, lues une seule fois pour toutes les pages.
// ---------------------------------------------------------------------------

type Shell = { overview: Overview | undefined; overviewError: string | undefined; reloadOverview: () => Promise<void>; org: Org | undefined; username?: string };
const ShellCtx = createContext<Shell>({ overview: undefined, overviewError: undefined, reloadOverview: async () => undefined, org: undefined });
export const useShell = () => useContext(ShellCtx);

const ORDER: State[] = ["error", "warn", "unknown", "ok"];
export function worstState(states: State[]): State {
  for (const s of ORDER) if (states.includes(s)) return s;
  return "unknown";
}

function badgeValue(b: NavBadge | undefined, ov: Overview | undefined, org: Org | undefined): { n: number; tone: "error" | "warn" } | null {
  if (!b) return null;
  if (b === "anomalies" && ov) {
    const n = ov.anomalies.length;
    return n ? { n, tone: ov.anomalies.some((a) => a.severity === "error") ? "error" : "warn" } : null;
  }
  if (b === "agentsError" && org) {
    const n = org.agents.filter((a) => a.status !== "sleeping" && a.live?.state === "error").length;
    return n ? { n, tone: "error" } : null;
  }
  return null;
}

export function Layout() {
  const isMobile = useMediaQuery("(max-width: 899px)");
  const [collapsed, setCollapsed] = useState(() => readLs(COLLAPSE_KEY) === "1");
  const [closedGroups, setClosedGroups] = useState<Set<string>>(() => new Set((readLs(GROUPS_KEY) ?? "").split("|").filter(Boolean)));
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const ov = useApi<Overview>(auth ? "/api/overview" : null, 15_000);
  const org = useApi<Org>(auth ? "/api/org" : null, 30_000);
  const caps = useCapabilities();
  const nav = useMemo(() => navFor((f) => caps[f]), [caps]);
  const navItems = useMemo(() => nav.flatMap((g) => g.items), [nav]);
  // Registre des cellules et fonctions activées : lus une fois après la session, avant d'afficher les pages.
  const [registry, setRegistry] = useState<"loading" | "ready" | string>("loading");
  const tgo = useTransitionNavigate();
  const [gPending, setGPending] = useState(false);

  // Écran de transition d'onglet : compté pendant le rendu (pas dans un effet) pour qu'il soit dans le même
  // rendu que la page entrante, donc dans le même instantané de View Transition ; jamais au premier affichage.
  const navs = useRef({ path: location.pathname, n: 0 });
  if (navs.current.path !== location.pathname) navs.current = { path: location.pathname, n: navs.current.n + 1 };
  const navCount = navs.current.n;

  // Démarrage : écran Hermès plein cadre jusqu'à ce que la session, la vue d'ensemble et l'organisation soient lues
  // (ou en erreur : chaque page sait alors l'afficher), puis sortie en rideau vers la coque déjà rendue dessous.
  // Affiché au moins 700 ms pour ne pas clignoter ; jamais plus de 8 s après la session (les pages prennent le relais).
  const bootStart = useRef(performance.now());
  const [boot, setBoot] = useState<"on" | "leaving" | "off">("on");
  const steps = [!!auth && registry !== "loading", !!(ov.data || ov.error), !!(org.data || org.error)];
  const bootReady = steps.every(Boolean);
  useEffect(() => {
    if (boot !== "on" || !auth) return;
    const elapsed = performance.now() - bootStart.current;
    const t = window.setTimeout(() => setBoot("leaving"), bootReady ? Math.max(0, 700 - elapsed) : Math.max(0, 8_000 - elapsed));
    return () => window.clearTimeout(t);
  }, [boot, auth, bootReady]);
  const onBootLeft = useCallback(() => setBoot("off"), []);
  const bootDone = steps.filter(Boolean).length;
  const bootLoader =
    boot === "off" ? null : (
      <HermesLoader
        layout="fullscreen"
        robot="m03"
        label="Hermès prépare ton cockpit…"
        meta={!auth ? "Session" : bootDone < 3 ? (steps[1] ? "Organisation" : "Vue d'ensemble") : "Prêt"}
        progress={0.08 + (bootDone / 3) * 0.92}
        leaving={boot === "leaving"}
        onLeft={onBootLeft}
      />
    );

  useEffect(() => {
    if (ov.data) noteServerTime(ov.data.generatedAt);
  }, [ov.data]);

  useEffect(() => {
    if (!auth) return;
    let alive = true;
    Promise.all([loadCells(), loadCapabilities()])
      .then(() => alive && setRegistry("ready"))
      .catch((e) => alive && setRegistry(toApiError(e).message));
    return () => {
      alive = false;
    };
  }, [auth]);

  // Garde d'authentification.
  useEffect(() => {
    let alive = true;
    api<AuthState>("/api/auth/state", { noAuthRedirect: true })
      .then((s) => {
        if (!alive) return;
        if (!s.authenticated) {
          navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}`, { replace: true });
          return;
        }
        setAuth(s);
      })
      .catch((e) => {
        if (alive) setAuthError(toApiError(e).message);
      });
    return () => {
      alive = false;
    };
    // Vérifié une fois au montage ; ensuite tout 401 renvoie vers /login.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setDrawer(false);
  }, [location.pathname, location.search]);

  // Raccourcis : Ctrl K ou « / » ouvre la palette ; « G » puis une lettre ouvre une page.
  useEffect(() => {
    let gTimer: number | undefined;
    const typing = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
    };
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette(true);
        return;
      }
      if (e.key === "Escape" && drawer) setDrawer(false);
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target) || document.querySelector("dialog[open]")) return;
      if (e.key === "/") {
        e.preventDefault();
        setPalette(true);
        return;
      }
      if (gPending) {
        const it = navItems.find((n) => n.key === e.key.toLowerCase());
        setGPending(false);
        if (it) {
          e.preventDefault();
          tgo(it.to);
        }
        return;
      }
      if (e.key.toLowerCase() === "g") {
        setGPending(true);
        gTimer = window.setTimeout(() => setGPending(false), 1_500);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (gTimer) window.clearTimeout(gTimer);
    };
  }, [drawer, gPending, tgo, navItems]);

  const toggleNav = () => {
    if (isMobile) {
      setDrawer((d) => !d);
      return;
    }
    setCollapsed((c) => {
      writeLs(COLLAPSE_KEY, c ? "0" : "1");
      return !c;
    });
  };

  const toggleGroup = (g: string) =>
    setClosedGroups((s) => {
      const n = new Set(s);
      if (n.has(g)) n.delete(g);
      else n.add(g);
      writeLs(GROUPS_KEY, [...n].join("|"));
      return n;
    });

  const shell = useMemo<Shell>(
    () => ({ overview: ov.data, overviewError: ov.error?.message, reloadOverview: ov.reload, org: org.data, username: auth?.user?.username }),
    [ov.data, ov.error, ov.reload, org.data, auth],
  );

  if (authError || (registry !== "loading" && registry !== "ready")) {
    return (
      <div className="center-screen">
        <ErrorNote error={authError ? `Impossible de vérifier la session : ${authError}` : `Impossible de lire la configuration du cockpit : ${registry}`} onRetry={() => window.location.reload()} />
      </div>
    );
  }
  // Même position dans l'arbre avant et après la session : l'écran de démarrage n'est pas remonté (pas de saut).
  if (!auth || registry !== "ready") return <>{null}{bootLoader}</>;

  const navOpen = isMobile ? drawer : !collapsed;
  const o = ov.data;
  const known = o ? [o.host.status, ...o.cells.map((c) => c.status), ...(o.paperclip ? [o.paperclip.status] : [])].filter((s) => s !== "unknown") : [];
  const global: State = known.length ? worstState(known) : "unknown";

  return (
    <>
    <ShellCtx.Provider value={shell}>
      <ToastProvider>
        <div className={cx("app", !isMobile && collapsed && "is-collapsed", isMobile && drawer && "drawer-open")} {...(boot === "on" ? { inert: "", "aria-hidden": true } : {})}>
          <a className="skip-link" href="#main">
            Aller au contenu
          </a>
          <aside id="sidebar" className="sidebar" aria-label="Menu principal">
            <Link to="/" className="brand">
              <span className="brand-mark">
                <img src={kitSrc("m01", "buste", 34)} alt="" width={34} height={34} />
              </span>
              <span className="brand-text">
                <span className="brand-name">Cockpit Hermes</span>
                <span className="brand-host">{window.location.hostname}</span>
              </span>
            </Link>
            <nav className="nav">
              {nav.map((g) => {
                const closed = closedGroups.has(g.label);
                const gid = `nav-${g.label}`;
                return (
                  <div className="nav-group" key={g.label}>
                    <button type="button" className="nav-label" aria-expanded={!closed} aria-controls={gid} onClick={() => toggleGroup(g.label)}>
                      <span>{g.label}</span>
                      <IconChevronDown size={14} />
                    </button>
                    <ul id={gid} hidden={closed}>
                      {g.items.map((it) => {
                        const b = badgeValue(it.badge, o, org.data);
                        return (
                          <li key={it.to}>
                            <NavLink
                              to={it.to}
                              end={it.to === "/"}
                              className={({ isActive }) => cx("nav-link", isActive && "is-active")}
                              title={collapsed && !isMobile ? `${it.label} (G ${it.key.toUpperCase()})` : `G puis ${it.key.toUpperCase()}`}
                              onClick={(e) => {
                                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                                e.preventDefault();
                                tgo(it.to);
                              }}
                            >
                              <span className="nav-icon">{ICONS[it.icon]()}</span>
                              <span className="nav-text">{it.label}</span>
                              {b && (
                                <span className={cx("nav-badge", `nav-badge-${b.tone}`)} aria-label={`${b.n} à traiter`}>
                                  {b.n}
                                </span>
                              )}
                            </NavLink>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
            </nav>
            <div className="sidebar-foot">
              <span className="eyebrow">
                <Dot state={global} /> {global === "ok" ? "Tout tourne" : global === "error" ? "Panne à traiter" : global === "warn" ? "À surveiller" : "État en lecture"}
              </span>
            </div>
          </aside>
          {isMobile && drawer && <div className="backdrop" onClick={() => setDrawer(false)} aria-hidden="true" />}

          <div className="main-col">
            <header className="topbar">
              <button type="button" className="icon-btn" onClick={toggleNav} aria-label={navOpen ? "Replier le menu" : "Ouvrir le menu"} aria-expanded={navOpen} aria-controls="sidebar">
                <IconMenu />
              </button>
              <button type="button" className="search-trigger" onClick={() => setPalette(true)} aria-label="Recherche globale (Ctrl K)">
                <IconSearch size={16} />
                <span className="search-placeholder">Demande ou cherche…</span>
                <kbd className="kbd">Ctrl K</kbd>
              </button>
              <div className="topbar-right">
                <Notifications />
                <AccountMenu username={auth.user?.username} />
              </div>
            </header>
            {mockActive && (
              <div className="mock-banner" role="note">
                <span className="eyebrow">Mode démo</span> données fictives, aucune action réelle.
              </div>
            )}
            <main id="main" className="main" tabIndex={-1}>
              <div key={location.pathname} className="route">
                <Outlet />
              </div>
              {navCount > 0 && <HermesTransition key={`${navCount}-${location.pathname}`} label={pageLabelOf(location.pathname, navItems)} path={location.pathname} />}
            </main>
            {gPending && (
              <div className="g-hint" role="status">
                <kbd className="kbd">G</kbd> puis : {navItems.slice(0, 8).map((n) => `${n.key.toUpperCase()} ${n.label}`).join(" · ")}…
              </div>
            )}
          </div>

          <CommandPalette open={palette} onClose={() => setPalette(false)} />
          <ReauthProvider />
        </div>
      </ToastProvider>
    </ShellCtx.Provider>
    {bootLoader}
    </>
  );
}
