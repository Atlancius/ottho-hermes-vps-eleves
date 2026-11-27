import { useCallback, useEffect, useId, useRef, useState, type DragEvent, type ReactNode } from "react";
import { isAbort } from "../api";
import { cx } from "../util";
import { fmtBytes, joinPath, uploadFile, writeError } from "./fs";

export type UploadItem = { id: number; name: string; size: number; sent: number; state: "queued" | "sending" | "done" | "error" | "cancelled"; error?: string };

/** File d'envoi séquentielle (un fichier à la fois), avec annulation. */
export function useUploads(onDone?: () => void) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const queue = useRef<Array<{ id: number; file: File; zone: string; dir: string }>>([]);
  const ctrls = useRef(new Map<number, AbortController>());
  const running = useRef(false);
  const seq = useRef(0);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  const update = (id: number, p: Partial<UploadItem>) => setItems((l) => l.map((i) => (i.id === id ? { ...i, ...p } : i)));

  const pump = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    while (queue.current.length) {
      const job = queue.current.shift()!;
      const ctrl = new AbortController();
      ctrls.current.set(job.id, ctrl);
      update(job.id, { state: "sending" });
      try {
        await uploadFile(job.zone, joinPath(job.dir, job.file.name), job.file, (sent) => update(job.id, { sent }), ctrl.signal);
        update(job.id, { state: "done", sent: job.file.size });
        doneRef.current?.();
      } catch (e) {
        update(job.id, isAbort(e) ? { state: "cancelled" } : { state: "error", error: writeError(e) });
      } finally {
        ctrls.current.delete(job.id);
      }
    }
    running.current = false;
  }, []);

  const enqueue = useCallback(
    (files: FileList | File[], zone: string, dir: string) => {
      const arr = Array.from(files);
      if (!arr.length) return;
      const jobs = arr.map((file) => ({ id: ++seq.current, file, zone, dir }));
      queue.current.push(...jobs);
      setItems((l) => [...l.filter((i) => i.state === "sending" || i.state === "queued"), ...jobs.map((j) => ({ id: j.id, name: j.file.name, size: j.file.size, sent: 0, state: "queued" as const }))]);
      void pump();
    },
    [pump],
  );

  const cancel = useCallback((id: number) => {
    const c = ctrls.current.get(id);
    if (c) c.abort();
    else {
      queue.current = queue.current.filter((j) => j.id !== id);
      setItems((l) => l.map((i) => (i.id === id ? { ...i, state: "cancelled" } : i)));
    }
  }, []);

  useEffect(() => () => ctrls.current.forEach((c) => c.abort()), []);

  return { items, enqueue, cancel, clear: () => setItems((l) => l.filter((i) => i.state === "sending" || i.state === "queued")) };
}

export function UploadList({ items, cancel, clear }: { items: UploadItem[]; cancel: (id: number) => void; clear: () => void }) {
  if (!items.length) return null;
  const finished = items.some((i) => i.state !== "sending" && i.state !== "queued");
  return (
    <div className="card uploads" aria-live="polite">
      <div className="row-between">
        <span className="eyebrow">Envois</span>
        {finished && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={clear}>
            Effacer la liste
          </button>
        )}
      </div>
      <ul className="upload-list">
        {items.map((i) => {
          const pct = i.size ? Math.round((i.sent / i.size) * 100) : i.state === "done" ? 100 : 0;
          return (
            <li key={i.id} className="upload-row">
              <div className="upload-head">
                <span className="mono small break">{i.name}</span>
                <span className="muted small nowrap">
                  {i.state === "done" ? "Envoyé" : i.state === "error" ? "Échec" : i.state === "cancelled" ? "Annulé" : i.state === "queued" ? "En attente" : `${pct} %`} · {fmtBytes(i.size)}
                </span>
                {(i.state === "sending" || i.state === "queued") && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => cancel(i.id)} aria-label={`Annuler l'envoi de ${i.name}`}>
                    Annuler
                  </button>
                )}
              </div>
              <div className="gauge-track" role="progressbar" aria-label={`Envoi de ${i.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
                <div className={cx("gauge-bar", i.state === "error" ? "tone-error" : i.state === "cancelled" ? "tone-unknown" : "tone-ok")} style={{ width: `${pct}%` }} />
              </div>
              {i.error && <span className="field-error">{i.error}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Zone de dépôt : glisser-déposer ou sélection multiple au clic. */
export function DropZone({ onFiles, disabled, children, label = "Glisse des fichiers ici ou choisis-les" }: { onFiles: (f: FileList) => void; disabled?: boolean; children?: ReactNode; label?: string }) {
  const [over, setOver] = useState(false);
  const inputId = useId();
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (!disabled && e.dataTransfer.files.length) onFiles(e.dataTransfer.files);
  };
  return (
    <div
      className={cx("dropzone", over && "is-over", disabled && "is-disabled")}
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      {children}
      <label htmlFor={inputId} className={cx("btn btn-ghost btn-sm", disabled && "is-disabled")}>
        {label}
      </label>
      <input
        id={inputId}
        type="file"
        multiple
        className="sr-only"
        disabled={disabled}
        onChange={(e) => {
          if (e.target.files?.length) onFiles(e.target.files);
          e.target.value = "";
        }}
      />
    </div>
  );
}
