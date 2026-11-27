import type { CSSProperties } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { mockActive } from "../api";
import { IconExternal } from "../components/icons";
import { CellChip, ErrorNote } from "../components/ui";
import { cellColor, cellLabel, isKnownCell } from "../cells";
import { safeNativePath } from "../util";
import { openNative, useNativeUrl } from "../native";

/** Écran natif d'une cellule encapsulé : /c/<cellule><chemin>. */
export function NativePage() {
  const { cell } = useParams();
  const [params] = useSearchParams();
  if (!isKnownCell(cell)) {
    return (
      <div className="page">
        <ErrorNote error={`Cellule inconnue : « ${cell ?? ""} ».`} />
        <Link to="/" className="btn btn-ghost">
          Retour à l'accueil
        </Link>
      </div>
    );
  }
  const path = safeNativePath(params.get("path"));
  const src = `/c/${cell}${path}`;
  const frameUrl = useNativeUrl(src);
  return (
    <div className="native" style={{ "--cell": cellColor(cell) } as CSSProperties}>
      <div className="native-bar">
        <CellChip cell={cell} />
        <span className="native-title">Écran natif</span>
        <code className="mono small native-path" title={path}>
          {path}
        </code>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void openNative(src)}>
          Ouvrir dans un onglet <IconExternal size={14} />
        </button>
      </div>
      {mockActive ? (
        <div className="conv-empty">
          <p className="muted">Mode démo : l'écran natif s'afficherait ici.</p>
          <code className="mono small">{src}</code>
        </div>
      ) : (
        frameUrl ? <iframe key={frameUrl} className="native-frame" src={frameUrl} title={`Écran natif ${cellLabel(cell)} : ${path}`} referrerPolicy="no-referrer" /> : <div className="conv-empty"><p className="muted">Ouverture de l'écran natif…</p></div>
      )}
    </div>
  );
}
