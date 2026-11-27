import { useState } from "react";
import { api, post, toApiError } from "../api";
import { IconClose, IconList, IconPlay, IconRefresh, IconServer } from "../components/icons";
import { ConfirmDialog, Dot, ErrorNote, Gauge, PageHeader, Pill, Skeleton, StateLine, TechDetails, useToast } from "../components/ui";
import { useApi, useNow } from "../hooks";
import { cellLabel, cellStyle, getCells } from "../cells";
import type { Container, ContainerAction, Host, Service, State } from "../types";
import { ago, cx, fmtDate, fmtDuration, fmtMb, fmtNum, STATE_LABEL } from "../util";

const ACTION_LABEL: Record<ContainerAction, string> = { start: "Démarrer", stop: "Arrêter", restart: "Redémarrer" };

function consequence(name: string, action: ContainerAction): string {
  const id = cellOf(name);
  const cell = id ? `la cellule ${cellLabel(id)}` : name;
  switch (action) {
    case "stop":
      return `${cell} s'arrête : ses agents ne répondent plus, les conversations et tâches en cours sont coupées, jusqu'à un redémarrage manuel.`;
    case "restart":
      return `${cell} est interrompu de quelques secondes à une minute ; les tâches en cours peuvent être interrompues et reprises.`;
    case "start":
      return `${cell} démarre ; ses tâches planifiées reprennent au prochain créneau.`;
  }
}

function containerState(c: Container): { state: State; text: string } {
  if (c.status !== "running") return { state: c.status === "exited" ? "error" : "warn", text: c.status === "exited" ? "Arrêté" : c.status };
  if (c.health === "unhealthy") return { state: "warn", text: "En marche, santé dégradée" };
  if (c.health === "starting") return { state: "warn", text: "Démarrage en cours" };
  return { state: "ok", text: c.health === "healthy" ? "En marche, en bonne santé" : "En marche" };
}

/** Cellule d'un conteneur (champ `container` de cells.json, par défaut hermes-<cellule>). */
function cellOf(container: string): string | undefined {
  return getCells().find((c) => c.container === container)?.id;
}

export function ServeurPage() {
  const host = useApi<Host>("/api/host", 15_000);
  const containers = useApi<Container[]>("/api/host/containers", 15_000);
  const services = useApi<Service[]>("/api/host/services", 60_000);
  const now = useNow(10_000);
  const toast = useToast();

  const [pending, setPending] = useState<{ name: string; action: ContainerAction } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [unit, setUnit] = useState<string | null>(null);
  const [logs, setLogs] = useState<{ unit: string; lines: string[] } | null>(null);
  const [logError, setLogError] = useState<string | null>(null);

  const runAction = async () => {
    if (!pending) return;
    setBusy(true);
    setActionError(null);
    try {
      const r = await post<{ ok: boolean; message?: string }>(`/api/host/containers/${encodeURIComponent(pending.name)}/${pending.action}`);
      toast(r?.message ?? `${pending.name} : ${ACTION_LABEL[pending.action].toLowerCase()} demandé.`);
      setPending(null);
      void containers.reload();
    } catch (e) {
      setActionError(toApiError(e).message);
    } finally {
      setBusy(false);
    }
  };

  const loadLogs = async (u: string) => {
    setUnit(u);
    setLogs(null);
    setLogError(null);
    try {
      const r = await api<{ lines: string[] }>(`/api/host/logs?unit=${encodeURIComponent(u)}`);
      setLogs({ unit: u, lines: Array.isArray(r?.lines) ? r.lines : [] });
    } catch (e) {
      setLogError(toApiError(e).message);
    }
  };

  const h = host.data;
  const memUsedPct = h && h.memTotalMb && h.memAvailableMb !== null ? ((h.memTotalMb - h.memAvailableMb) / h.memTotalMb) * 100 : null;
  const list = containers.data ?? [];
  const down = list.filter((c) => containerState(c).state !== "ok").length;

  return (
    <div className="page page-wide">
      <PageHeader eyebrow="Système" title="Serveur" sub="Le serveur, ses conteneurs et ses services. Les arrêts et redémarrages demandent une confirmation forte et ton code TOTP.">
        {h && <Pill dot={h.status} label="Hôte ·" value={STATE_LABEL[h.status]} />}
        {containers.data && <Pill dot={down ? "warn" : "ok"} label="Conteneurs ·" value={`${list.length - down}/${list.length} sains`} />}
      </PageHeader>

      <section className="card card-lg host-card" aria-labelledby="host">
        <div className="host-head">
          <span className="host-icon" aria-hidden="true">
            <IconServer size={22} />
          </span>
          <div className="stack-sm grow" style={{ gap: 2 }}>
            <h2 className="h3" id="host">
              {window.location.hostname}
            </h2>
            {h ? <StateLine state={h.status} text={h.summary} /> : <Skeleton h={16} w={260} />}
          </div>
          {h && (
            <span className="faint small">
              en service depuis {fmtDuration(h.uptimeS)} · relevé {ago(h.asOf, now)}
            </span>
          )}
        </div>
        {host.error && <ErrorNote error={host.error} onRetry={() => void host.reload()} compact />}
        {host.loading && !h && (
          <div className="gauges">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} h={96} r={14} />
            ))}
          </div>
        )}
        {h && (
          <div className="gauges">
            <Gauge label="CPU" value={h.cpuPct} />
            <Gauge label="Mémoire" value={memUsedPct} hint={`${fmtMb(h.memAvailableMb)} libres sur ${fmtMb(h.memTotalMb)} · swap ${fmtMb(h.swapUsedMb)}`} />
            <Gauge label="Disque" value={h.diskPct} warn={80} danger={92} />
            <Gauge label="Charge 5 min" value={h.load5} max={4} unit="" warn={50} danger={85} hint={`2 vCPU · 1 min ${fmtNum(h.load1, 2)} · 15 min ${fmtNum(h.load15, 2)}`} />
            <Gauge label="Steal" value={h.stealPct} max={20} warn={25} danger={50} hint="Temps CPU pris par l'hébergeur" />
          </div>
        )}
        {h && <TechDetails data={h} />}
      </section>

      <section className="section" aria-labelledby="containers">
        <div className="row-between">
          <h2 className="h2" id="containers">
            Conteneurs
          </h2>
          <span className="faint small">{containers.data ? `${list.length} conteneurs` : ""}</span>
        </div>
        {containers.loading && !containers.data && (
          <div className="ctr-grid">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} h={150} r={20} />
            ))}
          </div>
        )}
        {containers.error && <ErrorNote error={containers.error} onRetry={() => void containers.reload()} compact />}
        {containers.data && (
          <div className="ctr-grid">
            {list.map((c) => {
              const s = containerState(c);
              const cell = cellOf(c.name);
              const mem = c.memMb !== null && c.memLimitMb ? (c.memMb / c.memLimitMb) * 100 : null;
              return (
                <article key={c.name} className={cx("card ctr-card", `is-${s.state}`)} style={cell ? cellStyle(cell) : undefined}>
                  <div className="ctr-top">
                    <Dot state={s.state} pulse={s.state === "error"} />
                    <span className="ctr-name mono">{c.name}</span>
                    {cell && <span className="chip-cell" style={cellStyle(cell)}>{cellLabel(cell)}</span>}
                  </div>
                  <span className="small">{s.text}</span>
                  <div className="ctr-metrics">
                    <span>
                      <span className="eyebrow">CPU</span>
                      <strong className="tabular">{fmtNum(c.cpuPct, 1, " %")}</strong>
                    </span>
                    <span>
                      <span className="eyebrow">Mémoire</span>
                      <strong className="tabular">{fmtMb(c.memMb)}</strong>
                      {mem !== null && (
                        <span className="mini-bar" aria-hidden="true">
                          <span style={{ width: `${Math.min(100, mem)}%` }} />
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="ctr-foot">
                    <span className="faint small mono">{c.image}</span>
                    <div className="btn-row">
                      {c.actions.map((a) => (
                        <button key={a} type="button" className={a === "stop" ? "btn btn-danger-ghost btn-sm" : "btn btn-ghost btn-sm"} onClick={() => setPending({ name: c.name, action: a })}>
                          {a === "start" ? <IconPlay size={13} /> : a === "restart" ? <IconRefresh size={13} /> : <IconClose size={13} />}
                          {ACTION_LABEL[a]}
                        </button>
                      ))}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="section" aria-labelledby="services">
          <h2 className="h2" id="services">
            Services
          </h2>
          {services.error && <ErrorNote error={services.error} onRetry={() => void services.reload()} compact />}
          {services.loading && !services.data && <Skeleton h={240} r={20} />}
          {services.data && (
            <ul className="list card">
              {services.data.map((s) => (
                <li key={s.name} className="list-row">
                  <Dot state={s.active ? "ok" : "error"} />
                  <div className="list-main">
                    <span className="list-title mono small">{s.name}</span>
                    <span className="list-meta">{s.active ? `Actif ${s.since ? `depuis ${fmtDate(s.since)}` : ""}` : "Inactif"}</span>
                  </div>
                  <button type="button" className={cx("btn btn-ghost btn-sm", unit === s.name && "is-on")} aria-pressed={unit === s.name} onClick={() => void loadLogs(s.name)}>
                    <IconList size={13} /> Journaux
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

      {(unit || logError) && (
        <section className="section" aria-labelledby="logs">
          <div className="row-between">
            <h2 className="h2" id="logs">
              Journaux <span className="mono faint">{unit}</span>
            </h2>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setUnit(null); setLogs(null); setLogError(null); }}>
              Fermer
            </button>
          </div>
          {logError && <ErrorNote error={logError} compact />}
          {!logs && !logError && <Skeleton h={200} r={14} />}
          {logs && <pre className="pre card log">{logs.lines.length ? logs.lines.join("\n") : "Aucune ligne."}</pre>}
        </section>
      )}

      <ConfirmDialog
        open={!!pending}
        busy={busy}
        error={actionError}
        onClose={() => {
          setPending(null);
          setActionError(null);
        }}
        onConfirm={() => void runAction()}
        title={pending ? `${ACTION_LABEL[pending.action]} le conteneur` : ""}
        target={pending ? `${pending.name} (conteneur Docker)` : ""}
        consequence={pending ? consequence(pending.name, pending.action) : ""}
        confirmLabel={pending ? ACTION_LABEL[pending.action] : ""}
        danger={pending?.action !== "start"}
        typeToConfirm={pending && pending.action !== "start" ? pending.name : undefined}
      />
    </div>
  );
}
