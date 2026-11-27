import { useEffect, useId, useRef, useState } from "react";
import { post, setReauthHandler, toApiError } from "../api";
import { ErrorNote, Modal } from "./ui";

/**
 * Modale de re-confirmation TOTP, branchée sur le client API commun :
 * toute réponse 428 l'ouvre, puis l'appel d'origine est rejoué si le code est accepté.
 */
export function ReauthProvider() {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setReauthHandler(
      () =>
        new Promise<boolean>((resolve) => {
          resolver.current = resolve;
          setCode("");
          setError(null);
          setOpen(true);
        }),
    );
    return () => setReauthHandler(null);
  }, []);

  useEffect(() => {
    if (open) window.setTimeout(() => inputRef.current?.focus(), 30);
  }, [open]);

  const finish = (ok: boolean) => {
    setOpen(false);
    setBusy(false);
    const r = resolver.current;
    resolver.current = null;
    r?.(ok);
  };

  const submit = async () => {
    if (!/^\d{6}$/.test(code)) {
      setError("Le code fait 6 chiffres.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await post("/api/auth/reauth", { code }, { noReauth: true, noAuthRedirect: true });
      finish(true);
    } catch (e) {
      setBusy(false);
      setCode("");
      setError(toApiError(e).message);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => finish(false)}
      title="Confirme avec ton code"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={() => finish(false)}>
            Annuler
          </button>
          <button type="submit" form={`${inputId}-f`} className="btn btn-primary" disabled={busy || code.length !== 6}>
            {busy ? "Vérification…" : "Confirmer"}
          </button>
        </>
      }
    >
      <form
        id={`${inputId}-f`}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p>Cette action est sensible. Saisis le code à 6 chiffres de ton application d'authentification ; il reste valable 5 minutes.</p>
        <div className="field">
          <label htmlFor={inputId}>Code TOTP</label>
          <input
            ref={inputRef}
            id={inputId}
            className="input input-code mono"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          />
        </div>
        {error && <ErrorNote error={error} compact />}
      </form>
    </Modal>
  );
}
