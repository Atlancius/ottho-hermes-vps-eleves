import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { post, put, toApiError, ApiError } from "../api";
import { IconFile, IconFolder, IconLock, IconRefresh } from "../components/icons";
import { ErrorNote, Loading, Modal } from "../components/ui";
import { fmtDate, cx } from "../util";
import { b64ToBytes, baseName, downloadFile, fmtBytes, isTextual, joinPath, listDir, parentPath, readFile, textOf, writeError, type Entry, type FileContent, type Listing, type Zone } from "./fs";
import { DropZone, UploadList, useUploads } from "./Uploads";

type Dialog =
  | { kind: "mkdir" }
  | { kind: "newfile" }
  | { kind: "rename"; entry: Entry }
  | { kind: "move"; entries: Entry[] }
  | { kind: "trash"; entries: Entry[] }
  | null;

/** Petite modale de saisie (nom, chemin…). */
export function PromptDialog({ open, title, label, initial = "", confirmLabel, busy, error, onSubmit, onClose, hint }: { open: boolean; title: string; label: string; initial?: string; confirmLabel: string; busy?: boolean; error?: string | null; onSubmit: (v: string) => void; onClose: () => void; hint?: string }) {
  const [v, setV] = useState(initial);
  const id = useId();
  useEffect(() => {
    if (open) setV(initial);
  }, [open, initial]);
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
          <button type="submit" form={`${id}-f`} className="btn btn-primary" disabled={busy || !v.trim()}>
            {busy ? "En cours…" : confirmLabel}
          </button>
        </>
      }
    >
      <form
        id={`${id}-f`}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (v.trim()) onSubmit(v.trim());
        }}
      >
        <div className="field">
          <label htmlFor={id}>{label}</label>
          <input id={id} className="input mono" value={v} onChange={(e) => setV(e.target.value)} autoFocus autoComplete="off" spellCheck={false} />
          {hint && <span className="muted small">{hint}</span>}
        </div>
        {error && <ErrorNote error={error} compact />}
      </form>
    </Modal>
  );
}

function DownloadButton({ zone, path, onError }: { zone: string; path: string; onError: (message: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    onError(null);
    try {
      await downloadFile(zone, path);
    } catch (e) {
      onError(toApiError(e).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void run()}>
      {busy ? "Vérification…" : "Télécharger"}
    </button>
  );
}

const validName = (n: string) => !!n && !n.includes("/") && !n.includes("\\") && n !== "." && n !== "..";

export function FileBrowser({ zone, zones = [], rootPath = "/", initialPath, emptyText = "Dossier vide.", rootLabel }: { zone: Zone; zones?: Zone[]; rootPath?: string; initialPath?: string; emptyText?: string; rootLabel?: string }) {
  const [path, setPath] = useState(initialPath ?? rootPath);
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ path: string; name: string } | null>(null);

  useEffect(() => {
    setPath(initialPath ?? rootPath);
  }, [zone.id, rootPath, initialPath]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const l = await listDir(zone.id, path);
      setListing(l);
      setError(null);
    } catch (e) {
      setError(toApiError(e));
      setListing(null);
    } finally {
      setLoading(false);
    }
  }, [zone.id, path]);

  useEffect(() => {
    setSelected(new Set());
    setDownloadError(null);
    void load();
  }, [load]);

  const uploads = useUploads(() => void load());
  const canWrite = zone.write && (listing?.write ?? true);
  const lockMsg = zone.message ?? listing?.message ?? "Zone en lecture seule.";
  const entries = listing?.entries ?? [];
  const sel = entries.filter((e) => selected.has(e.path));

  const crumbs = useMemo(() => {
    const rootParts = rootPath.split("/").filter(Boolean);
    const parts = path.split("/").filter(Boolean);
    const out = [{ label: rootLabel ?? (rootPath === "/" ? zone.label : baseName(rootPath)), path: rootPath }];
    for (let i = rootParts.length; i < parts.length; i++) out.push({ label: parts[i], path: `/${parts.slice(0, i + 1).join("/")}` });
    return out;
  }, [path, rootPath, rootLabel, zone.label]);

  const go = (p: string) => {
    if (!p.startsWith(rootPath === "/" ? "/" : rootPath)) return;
    setPath(p);
  };

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setDialogError(null);
    try {
      await fn();
      setDialog(null);
      setSelected(new Set());
      setFlash(done);
      void load();
    } catch (e) {
      setDialogError(writeError(e));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (p: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });

  return (
    <div className="fb stack">
      <div className="fb-bar">
        <nav className="crumbs fb-crumbs" aria-label="Chemin">
          {crumbs.map((c, i) => (
            <span key={c.path}>
              {i > 0 && <span aria-hidden="true"> / </span>}
              {i === crumbs.length - 1 ? (
                <strong aria-current="page">{c.label}</strong>
              ) : (
                <button type="button" className="linklike" onClick={() => go(c.path)}>
                  {c.label}
                </button>
              )}
            </span>
          ))}
        </nav>
        <div className="btn-row">
          <button type="button" className="icon-btn" onClick={() => void load()} aria-label="Actualiser">
            <IconRefresh />
          </button>
          {canWrite && (
            <>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setDialogError(null); setDialog({ kind: "mkdir" }); }}>
                Nouveau dossier
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setDialogError(null); setDialog({ kind: "newfile" }); }}>
                Nouveau fichier
              </button>
            </>
          )}
        </div>
      </div>

      {!canWrite && (
        <div className="note note-compact lock-note" role="note">
          <span className="lock-line">
            <IconLock size={16} /> {lockMsg}
          </span>
        </div>
      )}

      {flash && (
        <div className="note note-ok note-compact" role="status">
          <span>{flash}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFlash(null)}>
            OK
          </button>
        </div>
      )}

      {downloadError && <ErrorNote error={downloadError} compact />}

      {sel.length > 0 && (
        <div className="fb-selbar card" role="toolbar" aria-label="Actions sur la sélection">
          <span className="small">{sel.length} sélectionné(s)</span>
          <div className="btn-row">
            {sel.length === 1 && !sel[0].dir && (
              <DownloadButton zone={zone.id} path={sel[0].path} onError={setDownloadError} />
            )}
            {canWrite && sel.length === 1 && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setDialogError(null); setDialog({ kind: "rename", entry: sel[0] }); }}>
                Renommer
              </button>
            )}
            {canWrite && (
              <>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setDialogError(null); setDialog({ kind: "move", entries: sel }); }}>
                  Déplacer
                </button>
                <button type="button" className="btn btn-danger-ghost btn-sm" onClick={() => { setDialogError(null); setDialog({ kind: "trash", entries: sel }); }}>
                  Mettre à la corbeille
                </button>
              </>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set())}>
              Désélectionner
            </button>
          </div>
        </div>
      )}

      <DropZone disabled={!canWrite} onFiles={(f) => uploads.enqueue(f, zone.id, path)} label={canWrite ? "Envoyer des fichiers" : "Envoi impossible (lecture seule)"}>
        {loading && !listing && <Loading />}
        {error && <ErrorNote error={error.notAvailable ? "Fichiers pas encore disponibles côté serveur." : error} onRetry={() => void load()} compact />}
        {listing && (
          <ul className="fb-list card" aria-label={`Contenu de ${path}`}>
            {path !== rootPath && (
              <li className="fb-row">
                <span className="fb-check" />
                <button type="button" className="fb-name linklike" onClick={() => go(parentPath(path))}>
                  <span className="fb-icon" aria-hidden="true">↰</span> Dossier parent
                </button>
              </li>
            )}
            {entries.length === 0 && <li className="fb-row muted small">{emptyText}</li>}
            {entries.map((e) => (
              <li key={e.path} className={cx("fb-row", selected.has(e.path) && "is-selected")}>
                <span className="fb-check">
                  <input type="checkbox" checked={selected.has(e.path)} onChange={() => toggle(e.path)} aria-label={`Sélectionner ${e.name}`} />
                </span>
                <button type="button" className="fb-name linklike" onClick={() => (e.dir ? go(e.path) : setViewing(e))}>
                  <span className="fb-icon" aria-hidden="true">{e.dir ? <IconFolder size={16} /> : <IconFile size={16} />}</span>
                  <span className="break">{e.name}</span>
                  {e.dir && <span className="sr-only">(dossier)</span>}
                </button>
                <span className="fb-meta muted small mono">{e.dir ? "" : fmtBytes(e.size)}</span>
                <span className="fb-meta fb-date muted small">{e.mtime ? fmtDate(e.mtime) : ""}</span>
              </li>
            ))}
          </ul>
        )}
        <span className="muted small">Glisser-déposer accepté · envoi par morceaux de 4 Mo</span>
      </DropZone>
      <UploadList items={uploads.items} cancel={uploads.cancel} clear={uploads.clear} />

      <PromptDialog
        open={dialog?.kind === "mkdir"}
        title="Nouveau dossier"
        label={`Nom du dossier dans ${path}`}
        confirmLabel="Créer"
        busy={busy}
        error={dialogError}
        onClose={() => setDialog(null)}
        onSubmit={(n) => (validName(n) ? void run(() => post("/api/files/mkdir", { zone: zone.id, path: joinPath(path, n) }), `Dossier « ${n} » créé.`) : setDialogError("Nom invalide (pas de « / »)."))}
      />
      <PromptDialog
        open={dialog?.kind === "newfile"}
        title="Nouveau fichier texte"
        label={`Nom du fichier dans ${path}`}
        initial="note.md"
        confirmLabel="Créer et ouvrir"
        busy={busy}
        error={dialogError}
        onClose={() => setDialog(null)}
        onSubmit={(n) => {
          if (!validName(n)) return setDialogError("Nom invalide (pas de « / »).");
          const file = { path: joinPath(path, n), name: n };
          void run(async () => {
            await put("/api/files/text", { zone: zone.id, path: file.path, content: "", create: true });
            setViewing(file);
          }, `Fichier « ${n} » créé.`);
        }}
      />
      <PromptDialog
        open={dialog?.kind === "rename"}
        title="Renommer"
        label="Nouveau nom"
        initial={dialog?.kind === "rename" ? dialog.entry.name : ""}
        confirmLabel="Renommer"
        busy={busy}
        error={dialogError}
        onClose={() => setDialog(null)}
        onSubmit={(n) => {
          if (dialog?.kind !== "rename") return;
          if (!validName(n)) return setDialogError("Nom invalide (pas de « / »).");
          const from = dialog.entry.path;
          void run(() => post("/api/files/rename", { zone: zone.id, from, to: joinPath(parentPath(from), n) }), `Renommé en « ${n} ».`);
        }}
      />
      <MoveDialog
        open={dialog?.kind === "move"}
        entries={dialog?.kind === "move" ? dialog.entries : []}
        zone={zone}
        zones={zones}
        currentPath={path}
        busy={busy}
        error={dialogError}
        onClose={() => setDialog(null)}
        onSubmit={(toZone, toDir) => {
          if (dialog?.kind !== "move") return;
          const list = dialog.entries;
          void run(async () => {
            for (const e of list) await post("/api/files/move", { zone: zone.id, from: e.path, toZone, to: joinPath(toDir, e.name) });
          }, `${list.length} élément(s) déplacé(s).`);
        }}
      />
      <Modal
        open={dialog?.kind === "trash"}
        onClose={() => setDialog(null)}
        title="Mettre à la corbeille"
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setDialog(null)}>
              Annuler
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={() => {
                if (dialog?.kind !== "trash") return;
                const list = dialog.entries;
                void run(async () => {
                  for (const e of list) await post("/api/files/trash", { zone: zone.id, path: e.path });
                }, `${list.length} élément(s) mis à la corbeille.`);
              }}
            >
              {busy ? "En cours…" : "Mettre à la corbeille"}
            </button>
          </>
        }
      >
        <div className="stack">
          <p>Rien n'est effacé : les éléments vont dans la corbeille et peuvent être restaurés.</p>
          <ul className="mono small">
            {dialog?.kind === "trash" && dialog.entries.map((e) => <li key={e.path}>{e.path}</li>)}
          </ul>
          {dialogError && <ErrorNote error={dialogError} compact />}
        </div>
      </Modal>

      {viewing && (
        <FileViewer
          zone={zone}
          path={viewing.path}
          name={viewing.name}
          canWrite={canWrite}
          onClose={() => setViewing(null)}
          onSaved={() => void load()}
        />
      )}
    </div>
  );
}

function MoveDialog({ open, entries, zone, zones, currentPath, busy, error, onClose, onSubmit }: { open: boolean; entries: Entry[]; zone: Zone; zones: Zone[]; currentPath: string; busy: boolean; error: string | null; onClose: () => void; onSubmit: (zone: string, dir: string) => void }) {
  const [toZone, setToZone] = useState(zone.id);
  const [dir, setDir] = useState(currentPath);
  const zId = useId();
  const dId = useId();
  useEffect(() => {
    if (open) {
      setToZone(zone.id);
      setDir(currentPath);
    }
  }, [open, zone.id, currentPath]);
  const writable = zones.filter((z) => z.write);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Déplacer ${entries.length} élément(s)`}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Annuler
          </button>
          <button type="button" className="btn btn-primary" disabled={busy || !dir.startsWith("/")} onClick={() => onSubmit(toZone, dir)}>
            {busy ? "En cours…" : "Déplacer"}
          </button>
        </>
      }
    >
      <div className="stack">
        {writable.length > 1 && (
          <div className="field">
            <label htmlFor={zId}>Zone de destination</label>
            <select id={zId} className="input" value={toZone} onChange={(e) => setToZone(e.target.value)}>
              {writable.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.label}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor={dId}>Dossier de destination</label>
          <input id={dId} className="input mono" value={dir} onChange={(e) => setDir(e.target.value)} spellCheck={false} />
        </div>
        <ul className="mono small">
          {entries.map((e) => (
            <li key={e.path}>{e.name}</li>
          ))}
        </ul>
        {error && <ErrorNote error={error} compact />}
      </div>
    </Modal>
  );
}

/** Aperçu (image, vidéo, PDF, texte) et éditeur de texte avec détection de conflit. */
function FileViewer({ zone, path, name, canWrite, onClose, onSaved }: { zone: Zone; path: string; name: string; canWrite: boolean; onClose: () => void; onSaved?: () => void }) {
  const [file, setFile] = useState<FileContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [sha, setSha] = useState<string | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const editorId = useId();

  const load = useCallback(async () => {
    setError(null);
    setConflict(false);
    setSaveError(null);
    try {
      const f = await readFile(zone.id, path);
      setFile(f);
      setText(textOf(f));
      setSha(f.sha256);
    } catch (e) {
      setError(toApiError(e).message);
    }
  }, [zone.id, path]);

  useEffect(() => {
    void load();
  }, [load]);

  // Vidéo et PDF : URL blob (la CSP du gateway doit autoriser blob: en media-src et frame-src).
  useEffect(() => {
    if (!file || file.encoding !== "base64" || !/^(video|audio)\/|pdf$/.test(file.mime)) return;
    const bytes = b64ToBytes(file.content);
    const u = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: file.mime }));
    setBlobUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  const editable = !!file && isTextual(file) && !file.truncated && !file.masked && canWrite;
  const dirty = !!file && text !== textOf(file);

  const save = async () => {
    if (!file) return;
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      const r = await put<{ sha256?: string }>("/api/files/text", { zone: zone.id, path, content: text, ...(sha ? { expectedSha256: sha } : {}) });
      const nsha = typeof r?.sha256 === "string" ? r.sha256 : null;
      setSha(nsha);
      setFile({ ...file, encoding: "utf8", content: text, sha256: nsha });
      setSaved(true);
      onSaved?.();
    } catch (e) {
      const err = toApiError(e);
      if (err.status === 409) setConflict(true);
      else setSaveError(writeError(err));
    } finally {
      setSaving(false);
    }
  };

  const tryClose = () => {
    if (dirty && !window.confirm("Des modifications ne sont pas enregistrées. Fermer quand même ?")) return;
    onClose();
  };

  return (
    <Modal open onClose={tryClose} title={name} wide>
      <div className="stack">
        <div className="row-between">
          <span className="mono small muted break">
            {zone.label} · {path}
          </span>
          {file && !file.masked && <DownloadButton zone={zone.id} path={path} onError={setDownloadError} />}
        </div>
        {downloadError && <ErrorNote error={downloadError} compact />}
        {error && <ErrorNote error={error} onRetry={() => void load()} compact />}
        {!file && !error && <Loading />}
        {file && file.mime.startsWith("image/") && file.encoding === "base64" && <img className="preview-img" src={`data:${file.mime};base64,${file.content}`} alt={`Aperçu de ${file.name}`} />}
        {file && blobUrl && /^video\//.test(file.mime) && <video className="preview-media" src={blobUrl} controls />}
        {file && blobUrl && /^audio\//.test(file.mime) && <audio src={blobUrl} controls />}
        {file && blobUrl && /pdf$/.test(file.mime) && <iframe className="preview-pdf" src={blobUrl} title={`PDF ${file.name}`} />}
        {file && isTextual(file) && (
          <>
            {file.masked && <p className="note note-compact">Ce fichier contient un secret : il est masqué ici, et ne se modifie ni ne se télécharge depuis le cockpit. Ouvre-le en SSH.</p>}
            {file.truncated && <p className="muted small">Fichier tronqué à l'aperçu : édition désactivée, télécharge-le pour le lire en entier.</p>}
            <label htmlFor={editorId} className="sr-only">
              Contenu de {file.name}
            </label>
            <textarea id={editorId} className="input textarea editor mono" value={text} onChange={(e) => { setText(e.target.value); setSaved(false); }} readOnly={!editable} spellCheck={false} rows={18} />
            {!canWrite && (
              <span className="lock-line muted small">
                <IconLock size={14} /> Lecture seule.
              </span>
            )}
          </>
        )}
        {file && !isTextual(file) && !file.mime.startsWith("image/") && !blobUrl && <p className="muted">Pas d'aperçu pour ce type de fichier ({file.mime}). Télécharge-le.</p>}

        {conflict && (
          <div className="note note-warn" role="alert">
            <strong>Conflit : le fichier a changé ailleurs depuis son ouverture.</strong>
            <p className="small">Tes modifications ne sont pas enregistrées. Copie-les si besoin, puis recharge la version actuelle.</p>
            <div className="btn-row">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void navigator.clipboard?.writeText(text).catch(() => undefined)}>
                Copier mes modifications
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void load()}>
                Recharger la version actuelle
              </button>
            </div>
          </div>
        )}
        {saveError && <ErrorNote error={saveError} compact />}
        {editable && (
          <div className="row-between">
            <span className="muted small" aria-live="polite">
              {saved ? "Enregistré." : dirty ? "Modifications non enregistrées." : ""}
            </span>
            <button type="button" className="btn btn-primary" disabled={saving || !dirty || conflict} onClick={() => void save()}>
              {saving ? "Enregistrement…" : "Enregistrer"}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
