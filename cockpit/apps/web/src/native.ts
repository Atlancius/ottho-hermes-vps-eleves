import { useEffect, useState } from "react";
import { mockActive, post } from "./api";

// Écrans natifs servis sur une ORIGINE SÉPARÉE (revue sécurité H1) : le cockpit demande un ticket à usage unique,
// l'iframe s'ouvre sur l'hôte natif qui pose son propre cookie. Un dashboard compromis ne peut ainsi ni lire
// le cockpit ni appeler son API. Sans hôte natif configuré (développement), repli sur le chemin /c/ local.

type Ticket = { url: string };

export async function nativeUrl(path: string): Promise<string> {
  if (mockActive) return path;
  try {
    const t = await post<Ticket>("/api/native/ticket", { next: path });
    return t.url;
  } catch {
    return path;
  }
}

/** URL d'iframe pour un chemin natif `/c/<cellule>/…`, renouvelée quand le chemin change. */
export function useNativeUrl(path: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setUrl(null);
    if (path) void nativeUrl(path).then((u) => { if (alive) setUrl(u); });
    return () => { alive = false; };
  }, [path]);
  return url;
}

/** Ouvre l'écran natif dans un nouvel onglet (ticket neuf à chaque ouverture). */
export async function openNative(path: string): Promise<void> {
  const w = window.open("about:blank", "_blank");
  const u = await nativeUrl(path);
  if (w) { w.opener = null; w.location.href = u; } else window.location.href = u;
}
