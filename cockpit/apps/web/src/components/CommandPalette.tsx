import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { api, post, toApiError } from "../api";
import { useOrgIndex } from "../hooks";
import { useCapabilities } from "../capabilities";
import { navFor } from "../nav";
import { useTheme } from "../theme";
import { useTransitionNavigate } from "../transition";
import type { SearchResult } from "../types";
import { cx } from "../util";
import { Avatar } from "./Avatar";
import { IconArrowRight, IconChat, IconLogout, IconMonitor, IconMoon, IconPlus, IconSearch, IconSun, IconWing } from "./icons";

const TYPE_LABEL: Record<SearchResult["type"], string> = {
  agent: "Agent",
  session: "Conversation",
  page: "Page",
  container: "Conteneur",
};

type Item = { key: string; group: "Actions" | "Pages" | "Résultats" | "Demander"; title: string; subtitle?: string; icon?: ReactNode; kbd?: string; type?: SearchResult["type"]; link?: string; run?: () => void };

/** Palette Ctrl K « Demande ou cherche… » : actions, pages, recherche serveur, demande au Maître. */
export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [q, setQ] = useState("");
  const [remote, setRemote] = useState<SearchResult[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(0);
  const go = useTransitionNavigate();
  const orgIdx = useOrgIndex();
  // Le Maître : agent `role: maitre` de organisation.yaml (pas d'identifiant figé).
  const maitre = useMemo(() => [...orgIdx.values()].find((a) => a.role === "maitre")?.id ?? null, [orgIdx]);
  const caps = useCapabilities();
  const navItems = useMemo(() => navFor((f) => caps[f]).flatMap((g) => g.items), [caps]);
  const [, setTheme] = useTheme();
  const listId = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      setQ("");
      setRemote([]);
      setErr(null);
      setActive(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
    if (!open && d.open) d.close();
  }, [open]);

  useEffect(() => {
    const s = q.trim();
    if (!open || s.length < 2) {
      setRemote([]);
      setErr(null);
      setBusy(false);
      return;
    }
    const ctrl = new AbortController();
    setBusy(true);
    const t = window.setTimeout(() => {
      api<SearchResult[]>(`/api/search?q=${encodeURIComponent(s)}`, { signal: ctrl.signal })
        .then((r) => {
          setRemote(Array.isArray(r) ? r : []);
          setErr(null);
        })
        .catch((e) => {
          if ((e as Error)?.name === "AbortError") return;
          setRemote([]);
          setErr(toApiError(e).message);
        })
        .finally(() => setBusy(false));
    }, 180);
    return () => {
      ctrl.abort();
      window.clearTimeout(t);
    };
  }, [q, open]);

  const actions: Item[] = useMemo(
    () => [
      { key: "a:ask", group: "Actions", title: "Écrire au Maître", subtitle: "Ouvre une nouvelle demande", icon: <IconWing size={16} />, link: "/demander" },
      { key: "a:agent", group: "Actions", title: "Créer un agent", subtitle: "Assistant en six étapes", icon: <IconPlus size={16} />, link: "/agents?nouveau=1" },
      ...(maitre ? [{ key: "a:chat", group: "Actions" as const, title: "Nouvelle conversation avec le Maître", icon: <IconChat size={16} />, link: `/salons?agent=${encodeURIComponent(maitre)}&session=new` }] : []),
      { key: "a:dark", group: "Actions", title: "Passer en thème sombre", icon: <IconMoon size={16} />, run: () => setTheme("dark") },
      { key: "a:light", group: "Actions", title: "Passer en thème clair", icon: <IconSun size={16} />, run: () => setTheme("light") },
      { key: "a:auto", group: "Actions", title: "Thème automatique", subtitle: "Suit le système", icon: <IconMonitor size={16} />, run: () => setTheme("auto") },
      {
        key: "a:logout",
        group: "Actions",
        title: "Se déconnecter",
        icon: <IconLogout size={16} />,
        run: () => {
          void post("/api/auth/logout", {}, { noAuthRedirect: true }).finally(() => window.location.assign("/login"));
        },
      },
    ],
    [setTheme, maitre],
  );

  const items: Item[] = useMemo(() => {
    const s = q.trim().toLowerCase();
    const match = (t: string, sub = "") => !s || t.toLowerCase().includes(s) || sub.toLowerCase().includes(s);
    const pages: Item[] = navItems.filter((n) => match(n.label, n.hint)).map((n) => ({ key: `nav:${n.to}`, group: "Pages", title: n.label, subtitle: n.hint, link: n.to, kbd: `G ${n.key.toUpperCase()}` }));
    const acts = actions.filter((a) => match(a.title, a.subtitle));
    const seen = new Set(pages.map((p) => p.link));
    const rem: Item[] = remote
      .filter((r) => r && typeof r.link === "string" && r.link.startsWith("/") && !(r.type === "page" && seen.has(r.link)))
      .map((r, i) => ({ key: `r:${i}:${r.link}`, group: "Résultats", title: r.title, subtitle: r.subtitle, type: r.type, link: r.link }));
    const ask: Item[] = s ? [{ key: "ask", group: "Demander", title: `Demander au Maître : « ${q.trim()} »`, subtitle: "Ouvre une conversation avec ta demande", icon: <IconWing size={16} />, link: `/demander?q=${encodeURIComponent(q.trim())}` }] : [];
    return s ? [...rem, ...acts.slice(0, 5), ...pages.slice(0, 6), ...ask] : [...acts.slice(0, 6), ...pages];
  }, [q, remote, actions, navItems]);

  useEffect(() => {
    setActive(0);
  }, [items.length]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const pick = (it: Item | undefined) => {
    if (!it) return;
    onClose();
    if (it.run) it.run();
    else if (it.link) go(it.link);
  };

  const agentOf = (it: Item) => {
    const m = it.type === "agent" && it.link ? it.link.match(/^\/agents\/([^/?#]+)/) : null;
    return m ? orgIdx.get(decodeURIComponent(m[1])) : undefined;
  };

  let lastGroup = "";
  return (
    <dialog
      ref={ref}
      className="modal palette"
      aria-label="Palette de commandes"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      {open && (
        <div className="palette-inner">
          <div className="palette-input">
            <IconSearch />
            <input
              ref={inputRef}
              className="palette-field"
              placeholder="Une page, un agent, une action, ou ta demande…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={items[active] ? `${listId}-${active}` : undefined}
              aria-autocomplete="list"
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActive((a) => Math.min(items.length - 1, a + 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setActive((a) => Math.max(0, a - 1));
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  pick(items[active]);
                }
              }}
            />
            <kbd className="kbd">Échap</kbd>
          </div>
          <ul className="palette-list" id={listId} role="listbox" aria-label="Résultats" ref={listRef}>
            {items.map((it, i) => {
              const ag = agentOf(it);
              const head = it.group !== lastGroup;
              lastGroup = it.group;
              return (
                <li key={it.key} role="presentation">
                  {head && (
                    <div className="palette-group" role="presentation">
                      {it.group}
                    </div>
                  )}
                  <div
                    id={`${listId}-${i}`}
                    data-i={i}
                    role="option"
                    aria-selected={i === active}
                    className={cx("palette-item", i === active && "is-active")}
                    onMouseMove={() => setActive(i)}
                    onClick={() => pick(it)}
                  >
                    {ag ? <Avatar agent={ag} size={28} /> : <span className="palette-icon">{it.icon ?? <IconArrowRight size={15} />}</span>}
                    <span className="palette-text">
                      <span className="palette-title">{it.title}</span>
                      {it.subtitle && <span className="faint small">{it.subtitle}</span>}
                    </span>
                    {it.type && <span className="badge">{TYPE_LABEL[it.type] ?? it.type}</span>}
                    {it.kbd && <kbd className="kbd">{it.kbd}</kbd>}
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="palette-foot faint small" aria-live="polite">
            {busy ? (
              "Recherche…"
            ) : err ? (
              `Recherche serveur indisponible : ${err}`
            ) : (
              <span className="row-wrap">
                <span>
                  <kbd className="kbd">↑</kbd> <kbd className="kbd">↓</kbd> choisir
                </span>
                <span>
                  <kbd className="kbd">Entrée</kbd> ouvrir
                </span>
                <span>
                  <kbd className="kbd">G</kbd> puis une lettre : aller à une page
                </span>
              </span>
            )}
          </div>
        </div>
      )}
    </dialog>
  );
}
