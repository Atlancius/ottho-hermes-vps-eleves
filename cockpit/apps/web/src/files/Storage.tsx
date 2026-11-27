import { useEffect, useState } from "react";
import { post, toApiError } from "../api";
import { ConfirmDialog, ErrorNote, Eyebrow, Loading, TechDetails } from "../components/ui";
import { useApi, useNow } from "../hooks";
import { ago, fmtDate } from "../util";
import { arrayOf, fmtBytes, writeError } from "./fs";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const pickStr = (o: Obj, keys: string[]) => {
  for (const k of keys) if (typeof o[k] === "string" && o[k]) return o[k] as string;
  return null;
};
const pickNum = (o: Obj, keys: string[]) => {
  for (const k of keys) if (typeof o[k] === "number" && Number.isFinite(o[k])) return o[k] as number;
  return null;
};

// ---------------------------------------------------------------------------
// Corbeille
// ---------------------------------------------------------------------------

export function TrashView() {
  const { data, error, loading, reload } = useApi<unknown>("/api/trash");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const items = arrayOf(data).filter(isObj);

  const restore = async (name: string) => {
    setBusy(name);
    setErr(null);
    try {
      await post("/api/trash/restore", { name });
      setMsg(`« ${name} » restauré à son emplacement d'origine.`);
      void reload();
    } catch (e) {
      setErr(writeError(e));
    } finally {
      setBusy(null);
    }
  };

  const empty = async () => {
    setBusy("*");
    setErr(null);
    try {
      await post("/api/trash/empty", {});
      setMsg("Corbeille vidée.");
      setConfirmEmpty(false);
      void reload();
    } catch (e) {
      setErr(writeError(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="stack" aria-label="Corbeille">
      <div className="row-between">
        <p className="muted small">Tout ce qui est supprimé depuis le cockpit arrive ici. Vider la corbeille est définitif et demande ton code TOTP.</p>
        {items.length > 0 && (
          <button type="button" className="btn btn-danger-ghost btn-sm" onClick={() => setConfirmEmpty(true)}>
            Vider la corbeille
          </button>
        )}
      </div>
      {msg && (
        <div className="note note-ok note-compact" role="status">
          <span>{msg}</span>
        </div>
      )}
      {err && <ErrorNote error={err} compact />}
      {loading && !data && <Loading />}
      {error && <ErrorNote error={error} onRetry={() => void reload()} compact />}
      {data !== undefined && items.length === 0 && <p className="muted">La corbeille est vide.</p>}
      {items.length > 0 && (
        <ul className="list card">
          {items.map((it, i) => {
            const name = pickStr(it, ["name", "id"]) ?? `élément ${i + 1}`;
            const orig = pickStr(it, ["originalPath", "path", "from"]);
            const when = (it.deletedAt ?? it.trashedAt ?? it.ts ?? null) as string | number | null;
            return (
              <li key={`${name}-${i}`} className="list-row">
                <div className="list-main">
                  <span className="list-title mono small break">{name}</span>
                  <span className="muted small">
                    {orig ? `Venait de ${pickStr(it, ["zone"]) ? `${pickStr(it, ["zone"])} : ` : ""}${orig}` : "Origine inconnue"}
                    {when ? ` · supprimé le ${fmtDate(when)}` : ""}
                    {pickNum(it, ["size", "bytes"]) !== null ? ` · ${fmtBytes(pickNum(it, ["size", "bytes"]))}` : ""}
                  </span>
                </div>
                <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void restore(name)}>
                  {busy === name ? "Restauration…" : "Restaurer"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={confirmEmpty}
        title="Vider la corbeille"
        target={`${items.length} élément(s) de la corbeille`}
        consequence="Les éléments sont effacés définitivement : aucune restauration possible ensuite."
        confirmLabel="Vider définitivement"
        danger
        typeToConfirm="VIDER"
        busy={busy === "*"}
        error={err}
        onClose={() => setConfirmEmpty(false)}
        onConfirm={() => void empty()}
      />
    </section>
  );
}

// ---------------------------------------------------------------------------
// Stockage
// ---------------------------------------------------------------------------

const DOCKER_TYPE: Record<string, string> = { Images: "Images", Containers: "Conteneurs", "Local Volumes": "Volumes", "Build Cache": "Cache de construction" };

type SizeRow = { key: string; label: string; sub?: string | null; bytes: number | null; note?: string | null; status?: string | null };

function SizeRows({ rows }: { rows: SizeRow[] }) {
  const max = Math.max(1, ...rows.map((r) => r.bytes ?? 0));
  return (
    <ul className="list card">
      {rows.map((r) => (
        <li key={r.key} className="list-row storage-row">
          <div className="list-main">
            <span className="small">{r.label}</span>
            {r.sub && <span className="mono small muted break">{r.sub}</span>}
            <div className="gauge-track" aria-hidden="true">
              <div className="gauge-bar tone-ok" style={{ width: `${r.bytes ? Math.max(2, (r.bytes / max) * 100) : 0}%` }} />
            </div>
          </div>
          <span className="mono small nowrap">
            {r.bytes !== null ? fmtBytes(r.bytes) : !r.status || r.status === "computing" ? "calcul…" : "indisponible"}
            {r.note ? <span className="muted"> · {r.note}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function StorageView() {
  const { data, error, loading, reload } = useApi<unknown>("/api/storage");
  const now = useNow(10_000);
  const computing = isObj(data) && (data.state === "computing" || data.status === "computing");

  // Calcul en cours côté hôte : nouvelle tentative toutes les 5 s.
  useEffect(() => {
    if (!computing) return;
    const t = window.setTimeout(() => void reload(), 5_000);
    return () => window.clearTimeout(t);
  }, [computing, data, reload]);

  const d = isObj(data) ? data : null;
  const disk = d && isObj(d.disk) ? d.disk : null;
  const used = disk ? pickNum(disk, ["usedBytes"]) : null;
  const total = disk ? pickNum(disk, ["totalBytes"]) : null;
  const free = disk ? pickNum(disk, ["freeBytes"]) : null;
  const pct = disk ? pickNum(disk, ["pct", "usedPct"]) : null;
  const tone = pct === null ? "tone-ok" : pct >= 90 ? "tone-bad" : pct >= 75 ? "tone-warn" : "tone-ok";
  const sized = (v: unknown) => (isObj(v) ? pickNum(v, ["bytes", "sizeBytes"]) : null);
  const zones: SizeRow[] = d
    ? arrayOf(d.zones ?? d.top).filter(isObj).filter((z) => z.status !== "skipped").map((z, i) => ({
        key: pickStr(z, ["id", "path"]) ?? String(i),
        label: pickStr(z, ["label", "path", "id"]) ?? `Zone ${i + 1}`,
        sub: pickStr(z, ["label"]) ? pickStr(z, ["path"]) : null,
        bytes: sized(z),
        status: pickStr(z, ["status"]),
      }))
    : [];
  const extra: SizeRow[] = d
    ? [
        ...(isObj(d.trash) ? [{ key: "trash", label: "Corbeille", sub: null, bytes: sized(d.trash), status: pickStr(d.trash, ["status"]) }] : []),
        ...(isObj(d.varLog) ? [{ key: "varlog", label: "Journaux système", sub: "/var/log", bytes: sized(d.varLog), status: pickStr(d.varLog, ["status"]) }] : []),
      ]
    : [];
  const docker: SizeRow[] =
    d && isObj(d.docker)
      ? arrayOf(d.docker.items).filter(isObj).map((x, i) => {
          const type = pickStr(x, ["type"]) ?? `#${i + 1}`;
          const rec = pickNum(x, ["reclaimableBytes"]);
          const n = pickNum(x, ["total"]);
          const act = pickNum(x, ["active"]);
          return {
            key: type,
            label: DOCKER_TYPE[type] ?? type,
            sub: n !== null ? `${n} au total${act !== null ? `, ${act} actifs` : ""}` : null,
            bytes: pickNum(x, ["sizeBytes"]),
            status: "ok",
            note: rec ? `${fmtBytes(rec)} récupérables` : null,
          };
        })
      : [];
  const measured = d && typeof d.duAsOf === "number" ? d.duAsOf : d && typeof d.asOf === "number" ? d.asOf : null;

  return (
    <section className="stack" aria-label="Stockage">
      {loading && !data && <Loading />}
      {error && <ErrorNote error={error} onRetry={() => void reload()} compact />}
      {computing && <Loading label="Calcul de l'occupation du disque en cours… nouvelle tentative dans 5 s." />}
      {d && !computing && (
        <>
          {measured !== null && (
            <span className="muted small">
              Mesuré {ago(measured, now)}
              {d.refreshing ? " · nouvelle mesure en cours" : ""}
            </span>
          )}
          {disk && (
            <div className="card stack">
              <div className="row-between">
                <Eyebrow as="h3">Disque du serveur</Eyebrow>
                <span className="mono small">{pct !== null ? `${pct} %` : "—"}</span>
              </div>
              <div className="gauge-track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? 0} aria-label="Occupation du disque">
                <div className={`gauge-bar ${tone}`} style={{ width: `${pct ?? 0}%` }} />
              </div>
              <span className="small muted">
                {fmtBytes(used)} utilisés sur {fmtBytes(total)} · {fmtBytes(free)} libres
              </span>
            </div>
          )}
          {zones.length + extra.length > 0 && (
            <>
              <Eyebrow as="h3">Par zone</Eyebrow>
              <SizeRows rows={[...zones, ...extra]} />
            </>
          )}
          {docker.length > 0 && (
            <>
              <Eyebrow as="h3">Docker</Eyebrow>
              <SizeRows rows={docker} />
            </>
          )}
          <TechDetails data={data} />
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Nettoyages guidés
// ---------------------------------------------------------------------------

export function CleanupView() {
  const { data, error, loading, reload } = useApi<unknown>("/api/storage/cleanup");
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<unknown>(null);
  const items = arrayOf(data).filter(isObj).map((o, i) => ({
    id: pickStr(o, ["id", "key", "name"]) ?? String(i),
    label: pickStr(o, ["label", "title", "name"]) ?? `Nettoyage ${i + 1}`,
    detail: pickStr(o, ["description", "detail", "command"]),
    gain: pickNum(o, ["estimatedBytes", "gainBytes", "bytes", "size"]),
    raw: o,
  }));
  const total = items.filter((i) => picked.has(i.id)).reduce((s, i) => s + (i.gain ?? 0), 0);

  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await post<unknown>("/api/storage/cleanup", { items: [...picked] });
      setResult(r ?? { ok: true });
      setConfirm(false);
      setPicked(new Set());
      void reload();
    } catch (e) {
      setErr(toApiError(e).message);
    } finally {
      setBusy(false);
    }
  };

  const freed = isObj(result) ? pickNum(result, ["freedBytes", "gainBytes", "freed", "bytes"]) : null;

  return (
    <section className="stack" aria-label="Nettoyages guidés">
      <p className="muted small">Chaque nettoyage indique le gain estimé. Rien n'est lancé sans ta confirmation et ton code TOTP (10 au plus à la fois).</p>
      {loading && !data && <Loading />}
      {error && <ErrorNote error={error} onRetry={() => void reload()} compact />}
      {result !== null && (
        <div className="note note-ok" role="status">
          <span>Nettoyage terminé{freed !== null ? ` : ${fmtBytes(freed)} libérés.` : "."}</span>
          <TechDetails data={result} label="Résultat détaillé" />
        </div>
      )}
      {data !== undefined && items.length === 0 && <p className="muted">Aucun nettoyage proposé pour le moment.</p>}
      {items.length > 0 && (
        <ul className="list card">
          {items.map((it) => (
            <li key={it.id} className="list-row">
              <input type="checkbox" id={`cl-${it.id}`} checked={picked.has(it.id)} disabled={!picked.has(it.id) && picked.size >= 10} onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(it.id)) n.delete(it.id); else n.add(it.id); return n; })} />
              <label htmlFor={`cl-${it.id}`} className="list-main">
                <span className="list-title">{it.label}</span>
                {it.detail && <span className="muted small break">{it.detail}</span>}
              </label>
              <span className="mono small nowrap">≈ {fmtBytes(it.gain)}</span>
            </li>
          ))}
        </ul>
      )}
      {items.length > 0 && (
        <div className="row-between">
          <span className="small">Gain estimé de la sélection : <strong>{fmtBytes(total)}</strong></span>
          <button type="button" className="btn btn-primary" disabled={picked.size === 0} onClick={() => setConfirm(true)}>
            Lancer le nettoyage
          </button>
        </div>
      )}
      <ConfirmDialog
        open={confirm}
        title="Lancer les nettoyages"
        target={items.filter((i) => picked.has(i.id)).map((i) => i.label).join(", ")}
        consequence={`Les fichiers concernés sont supprimés ou compactés sur l'hôte (gain estimé ${fmtBytes(total)}).`}
        confirmLabel="Nettoyer"
        danger
        busy={busy}
        error={err}
        onClose={() => setConfirm(false)}
        onConfirm={() => void run()}
      />
    </section>
  );
}
