import QRCode from "qrcode";
import { useEffect, useId, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, post, toApiError } from "../api";
import { IconArrowRight, IconLock, IconShield, IconUser } from "../components/icons";
import { Orrery } from "../components/Orrery";
import { ErrorNote, Eyebrow, Loading } from "../components/ui";
import { KitImg, kitSrc, type KitRobot } from "../design/kit";
import { cx } from "../util";
import { useNow } from "../hooks";
import type { AuthState, EnrollStart } from "../types";

function safeNext(n: string | null): string {
  return n && n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/login") && !n.startsWith("/enroll") ? n : "/";
}

const utcFmt = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });

/** Univers de connexion : le QG vu de loin, carte vitrée du formulaire par-dessus. */
function AuthShell({ title, eyebrow, children, step, sub, greeter = "m02" }: { title: string; eyebrow: string; children: ReactNode; step?: { n: number; of: number }; sub?: ReactNode; greeter?: KitRobot }) {
  const now = useNow(30_000);
  return (
    <div className="auth-screen">
      <Orrery />
      <header className="auth-top">
        <span className="brand-mark">
          <img src={kitSrc("m01", "buste", 34)} alt="" width={34} height={34} />
        </span>
        <span className="brand-text">
          <span className="brand-name">Cockpit Hermes</span>
          <span className="brand-host">QG des agents</span>
        </span>
      </header>
      <aside className="auth-pitch" aria-hidden="true">
        <span className="eyebrow">
          <span className="eyebrow-dot" /> Cellules · agents · organisation
        </span>
        <p className="auth-pitch-title">Le quartier général des messagers.</p>
      </aside>
      <main className="auth-card">
        {/* Le messager du kit, perché sur la carte : M02 salue à la connexion, M01 (le Maître) accueille l'enrôlement. */}
        <KitImg robot={greeter} size={greeter === "m03" ? 128 : 150} eager className={cx("auth-greeter", `auth-greeter-${greeter}`)} />
        <div className="auth-card-top">
          <Eyebrow dot>{eyebrow}</Eyebrow>
          {step && (
            <span className="auth-steps" role="img" aria-label={`Étape ${step.n} sur ${step.of}`}>
              {Array.from({ length: step.of }, (_, i) => (
                <span key={i} className={i < step.n ? "is-done" : undefined} />
              ))}
            </span>
          )}
        </div>
        <div className="stack-sm">
          <h1 className="auth-title">{title}</h1>
          {sub && <p className="muted">{sub}</p>}
        </div>
        {children}
      </main>
      <footer className="auth-foot">
        <span className="eyebrow">
          <IconShield size={13} /> Double facteur · session chiffrée
        </span>
        <span className="eyebrow">{window.location.hostname} · {utcFmt.format(now)} UTC</span>
      </footer>
    </div>
  );
}

function CodeInput({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <input
      id={id}
      className="input input-code"
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="\d{6}"
      maxLength={6}
      required
      placeholder="••••••"
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
    />
  );
}

export function LoginPage() {
  const [state, setState] = useState<AuthState | null>(null);
  const [stateError, setStateError] = useState<string | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const ids = { u: useId(), p: useId(), c: useId() };

  useEffect(() => {
    api<AuthState>("/api/auth/state", { noAuthRedirect: true })
      .then((s) => {
        if (s.authenticated) navigate(safeNext(params.get("next")), { replace: true });
        else setState(s);
      })
      .catch((e) => setStateError(toApiError(e).message));
  }, [navigate, params]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await post("/api/auth/login", { username: username.trim(), password, code }, { noAuthRedirect: true, noReauth: true });
      navigate(safeNext(params.get("next")), { replace: true });
    } catch (e) {
      const err = toApiError(e);
      setError(err.status === 401 ? "Identifiant, mot de passe ou code incorrect." : err.message);
      setCode("");
      setBusy(false);
    }
  };

  if (stateError) {
    return (
      <AuthShell eyebrow="Connexion" title="Le QG ne répond pas" greeter="m03">
        <ErrorNote error={`Serveur injoignable : ${stateError}`} onRetry={() => window.location.reload()} />
      </AuthShell>
    );
  }
  if (!state) {
    return (
      <AuthShell eyebrow="Connexion" title="Entre au QG">
        <Loading label="Vérification de la session…" />
      </AuthShell>
    );
  }
  if (!state.enrolled) {
    return (
      <AuthShell eyebrow="Premier accès" title="Aucun accès créé pour l'instant" greeter="m03">
        <p className="muted">
          Ouvre ton <strong>lien d'enrôlement</strong> (il commence par <span className="mono">/enroll?token=</span>) : tu y choisiras ton identifiant, ton mot de passe et tu associeras ton application d'authentification.
        </p>
        <p className="muted small">Pour obtenir ce lien, lance sur le serveur :</p>
        <pre className="pre mono small">docker exec cockpit-gateway bun src/cli.ts enroll-link</pre>
        <p className="faint small">Le lien est à usage unique et valable 24 h. Relancer la commande en crée un nouveau et annule le précédent.</p>
      </AuthShell>
    );
  }

  return (
    <AuthShell eyebrow="Accès opérateur" title="Entre au QG" sub="Ton identifiant, ton mot de passe, puis le code de ton application d'authentification.">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="field">
          <label htmlFor={ids.u}>Identifiant</label>
          <div className="input-icon">
            <IconUser size={16} />
            <input id={ids.u} className="input" autoComplete="username" required value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.p}>Mot de passe</label>
          <div className="input-icon">
            <IconLock size={16} />
            <input id={ids.p} className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.c}>Code à 6 chiffres</label>
          <CodeInput id={ids.c} value={code} onChange={setCode} />
        </div>
        {error && <ErrorNote error={error} compact />}
        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy || !username || !password || code.length !== 6}>
          {busy ? "Connexion…" : "Entrer au QG"}
          {!busy && <IconArrowRight />}
        </button>
      </form>
    </AuthShell>
  );
}

export function EnrollPage() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const navigate = useNavigate();
  const [step, setStep] = useState<"form" | "totp">("form");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [enroll, setEnroll] = useState<EnrollStart | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = { u: useId(), p: useId(), c: useId(), t: useId() };

  useEffect(() => {
    if (!enroll) return;
    QRCode.toDataURL(enroll.otpauthUri, { errorCorrectionLevel: "M", margin: 1, width: 232, color: { dark: "#06121A", light: "#FFFFFF" } })
      .then(setQr)
      .catch(() => setQr(null));
  }, [enroll]);

  if (!token) {
    return (
      <AuthShell eyebrow="Enrôlement" title="Lien incomplet" greeter="m03">
        <p className="muted">Ce lien ne contient pas de jeton d'enrôlement. Ouvre le lien complet donné par la commande <span className="mono">enroll-link</span>.</p>
      </AuthShell>
    );
  }

  const pwTooShort = password.length > 0 && password.length < 12;
  const mismatch = confirm.length > 0 && confirm !== password;

  const start = async () => {
    if (password.length < 12 || password !== confirm) return;
    setBusy(true);
    setError(null);
    try {
      const r = await post<EnrollStart>("/api/auth/enroll", { token, username: username.trim(), password }, { noAuthRedirect: true, noReauth: true });
      setEnroll(r);
      setStep("totp");
    } catch (e) {
      setError(toApiError(e).message);
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    setBusy(true);
    setError(null);
    try {
      await post("/api/auth/enroll/confirm", { token, code }, { noAuthRedirect: true, noReauth: true });
      navigate("/", { replace: true });
    } catch (e) {
      setError(toApiError(e).message);
      setCode("");
      setBusy(false);
    }
  };

  if (step === "totp" && enroll) {
    const grouped = enroll.secretBase32.replace(/(.{4})/g, "$1 ").trim();
    return (
      <AuthShell eyebrow="Enrôlement" greeter="m01" step={{ n: 2, of: 2 }} title="Associe ton application" sub="Scanne ce QR code avec ton application d'authentification (Aegis, 1Password, Google Authenticator…), puis saisis le code affiché.">
        <div className="qr-block">
          <div className="qr-wrap">{qr ? <img src={qr} alt="QR code d'association TOTP" width={176} height={176} className="qr" /> : <Loading label="Génération du QR code…" />}</div>
          <div className="stack-sm grow">
            <span className="field-label">Clé à saisir à la main</span>
            <code className="secret" aria-label="Clé secrète TOTP">
              {grouped}
            </code>
            <span className="faint small">Elle ne sera plus affichée après cette étape.</span>
          </div>
        </div>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void finish();
          }}
        >
          <div className="field">
            <label htmlFor={ids.t}>Code à 6 chiffres</label>
            <CodeInput id={ids.t} value={code} onChange={setCode} />
          </div>
          {error && <ErrorNote error={error} compact />}
          <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy || code.length !== 6}>
            {busy ? "Vérification…" : "Terminer l'enrôlement"}
          </button>
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell eyebrow="Enrôlement" greeter="m01" step={{ n: 1, of: 2 }} title="Crée ton accès" sub="Ce lien ouvre un accès unique au cockpit : choisis ton identifiant et ton mot de passe.">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <div className="field">
          <label htmlFor={ids.u}>Identifiant</label>
          <div className="input-icon">
            <IconUser size={16} />
            <input id={ids.u} className="input" autoComplete="username" required minLength={2} value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.p}>Mot de passe (12 caractères minimum)</label>
          <div className="input-icon">
            <IconLock size={16} />
            <input id={ids.p} className="input" type="password" autoComplete="new-password" required minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={pwTooShort || undefined} aria-describedby={`${ids.p}-h`} />
          </div>
          <span id={`${ids.p}-h`} className={pwTooShort ? "field-error" : "faint small"}>
            {pwTooShort ? `Encore ${12 - password.length} caractère(s).` : "Une phrase de passe longue est idéale."}
          </span>
        </div>
        <div className="field">
          <label htmlFor={ids.c}>Confirmation du mot de passe</label>
          <div className="input-icon">
            <IconLock size={16} />
            <input id={ids.c} className="input" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-invalid={mismatch || undefined} aria-describedby={`${ids.c}-h`} />
          </div>
          {mismatch && (
            <span id={`${ids.c}-h`} className="field-error">
              Les deux mots de passe ne correspondent pas.
            </span>
          )}
        </div>
        {error && <ErrorNote error={error} compact />}
        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy || !username.trim() || password.length < 12 || password !== confirm}>
          {busy ? "Création…" : "Continuer"}
          {!busy && <IconArrowRight />}
        </button>
      </form>
    </AuthShell>
  );
}
