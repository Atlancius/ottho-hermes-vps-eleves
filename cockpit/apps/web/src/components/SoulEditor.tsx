import { serverNow } from "../clock";
import { useCallback, useEffect, useId, useState } from "react";
import { api, put, toApiError } from "../api";
import { ago } from "../util";
import { ErrorNote, Loading } from "./ui";

type Soul = { content: string; exists: boolean; sha256: string; asOf: number };
type Conflict = { current: string; sha256: string; message: string };

/** Éditeur du SOUL d'un profil avec détection de conflit (empreinte SHA-256). */
export function SoulEditor({ agentId, name }: { agentId: string; name: string }) {
  const [soul, setSoul] = useState<Soul | null>(null);
  const [text, setText] = useState("");
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const id = useId();
  const path = `/api/agents/${encodeURIComponent(agentId)}/soul`;

  const load = useCallback(async () => {
    setLoadErr(null);
    setConflict(null);
    try {
      const s = await api<Soul>(path);
      setSoul(s);
      setText(s.content);
    } catch (e) {
      setLoadErr(toApiError(e).message);
    }
  }, [path]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = !!soul && text !== soul.content;

  const save = async () => {
    if (!soul) return;
    setSaving(true);
    setSaveErr(null);
    try {
      const r = await put<{ ok: boolean; sha256: string }>(path, { content: text, expectedSha256: soul.sha256 });
      setSoul({ ...soul, content: text, sha256: r.sha256, exists: true, asOf: serverNow() });
      setSavedAt(serverNow());
    } catch (e) {
      const err = toApiError(e);
      if (err.status === 409 && err.body) {
        setConflict({ current: String(err.body.current ?? ""), sha256: String(err.body.sha256 ?? ""), message: err.message });
      } else setSaveErr(err.message);
    } finally {
      setSaving(false);
    }
  };

  if (loadErr) return <ErrorNote error={loadErr} onRetry={() => void load()} />;
  if (!soul) return <Loading />;

  return (
    <section className="stack" aria-label={`Consignes de ${name}`}>
      <div className="card stack">
        <div className="row-between">
          <label htmlFor={id} className="eyebrow">
            SOUL.md de {name}
          </label>
          <span className="muted small">{soul.exists ? `Lu ${ago(soul.asOf)}` : "Pas encore de SOUL : il sera créé"}</span>
        </div>
        <textarea id={id} className="input textarea editor mono" rows={22} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
        {conflict && (
          <div className="note note-warn" role="alert">
            <strong>{conflict.message}</strong>
            <p className="small">Version actuelle sur le serveur :</p>
            <pre className="pre">{conflict.current}</pre>
            <div className="btn-row">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void navigator.clipboard?.writeText(text).catch(() => undefined)}>
                Copier mes modifications
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setSoul({ ...soul, content: conflict.current, sha256: conflict.sha256, asOf: serverNow() });
                  setText(conflict.current);
                  setConflict(null);
                }}
              >
                Recharger la version actuelle
              </button>
            </div>
          </div>
        )}
        {saveErr && <ErrorNote error={saveErr} compact />}
        <div className="row-between">
          <span className="muted small" aria-live="polite">
            {dirty ? "Modifications non enregistrées." : savedAt ? `Enregistré ${ago(savedAt)}.` : ""}
          </span>
          <div className="btn-row">
            <button type="button" className="btn btn-ghost btn-sm" disabled={!dirty || saving} onClick={() => setText(soul.content)}>
              Annuler les modifications
            </button>
            <button type="button" className="btn btn-primary" disabled={!dirty || saving || !!conflict} onClick={() => void save()}>
              {saving ? "Enregistrement…" : "Enregistrer"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
