// Accès aux fichiers via le gateway → cockpit-hostd.
// Les formats exacts de hostd ne sont pas encore figés : chaque réponse passe par un normaliseur tolérant.

import { api, ApiError, qs } from "../api";

export type Zone = { id: string; label: string; write: boolean; message: string | null };
export type Entry = { name: string; path: string; dir: boolean; size: number | null; mtime: number | string | null; mime: string | null };
export type Listing = { zone: string; path: string; entries: Entry[]; write: boolean; message: string | null };
export type FileContent = { name: string; path: string; mime: string; encoding: "utf8" | "base64"; content: string; size: number | null; sha256: string | null; truncated: boolean; masked: boolean };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Liste extraite d'un tableau brut ou de la première clé tableau connue. */
export function arrayOf(v: unknown, keys: string[] = ["items", "entries", "results", "zones", "list"]): unknown[] {
  if (Array.isArray(v)) return v;
  if (isObj(v)) for (const k of keys) if (Array.isArray(v[k])) return v[k] as unknown[];
  return [];
}

export function joinPath(dir: string, name: string): string {
  const d = dir.endsWith("/") ? dir : `${dir}/`;
  return `${d}${name}`.replace(/\/{2,}/g, "/");
}

export function parentPath(p: string): string {
  const parts = p.split("/").filter(Boolean);
  parts.pop();
  return `/${parts.join("/")}`;
}

export function baseName(p: string): string {
  return p.split("/").filter(Boolean).pop() ?? p;
}

export function normZones(raw: unknown): Zone[] {
  const list: unknown[] = Array.isArray(raw) || (isObj(raw) && Array.isArray(raw.zones))
    ? arrayOf(raw, ["zones"])
    : isObj(raw)
      ? Object.entries(raw).map(([id, z]) => ({ id, ...(isObj(z) ? z : {}) }))
      : [];
  return list.filter(isObj).map((z) => ({
    id: String(z.id ?? z.zone ?? ""),
    label: str(z.label) ?? String(z.id ?? ""),
    write: z.write === true || z.writable === true,
    message: str(z.message) ?? str(z.readonlyReason) ?? null,
  })).filter((z) => z.id);
}

export function normListing(raw: unknown, zone: string, path: string): Listing {
  const o = isObj(raw) ? raw : {};
  const entries = arrayOf(raw).filter(isObj).map((e) => {
    const name = str(e.name) ?? baseName(String(e.path ?? ""));
    const type = String(e.type ?? e.kind ?? "");
    return {
      name,
      path: str(e.path) ?? joinPath(path, name),
      dir: e.dir === true || e.isDir === true || type === "dir" || type === "directory",
      size: num(e.size) ?? num(e.bytes),
      mtime: (e.mtime ?? e.modifiedAt ?? e.updatedAt ?? null) as number | string | null,
      mime: str(e.mime),
    };
  });
  entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, "fr"));
  return {
    zone: str(o.zone) ?? zone,
    path: str(o.path) ?? path,
    entries,
    write: o.write === undefined ? true : o.write === true,
    message: str(o.message) ?? null,
  };
}

export function normFile(raw: unknown, path: string): FileContent {
  const o = isObj(raw) ? raw : {};
  const encoding = o.encoding === "base64" ? "base64" : "utf8";
  return {
    name: str(o.name) ?? baseName(path),
    path: str(o.path) ?? path,
    mime: str(o.mime) ?? (encoding === "utf8" ? "text/plain" : "application/octet-stream"),
    encoding,
    content: typeof o.content === "string" ? o.content : typeof o.text === "string" ? o.text : "",
    size: num(o.size),
    sha256: str(o.sha256) ?? str(o.sha) ?? null,
    truncated: o.truncated === true,
    masked: o.masked === true,
  };
}

export const listDir = async (zone: string, path: string) => normListing(await api<unknown>(`/api/files/list${qs({ zone, path })}`), zone, path);
export const readFile = async (zone: string, path: string) => normFile(await api<unknown>(`/api/files/read${qs({ zone, path })}`), path);

/** Le serveur contrôle le fichier avant le premier octet : un refus (secret, fichier trop gros…) s'affiche au lieu d'être enregistré. */
export async function downloadFile(zone: string, path: string): Promise<void> {
  const { id, name } = await api<{ id: string; name: string }>(`/api/files/download/prepare${qs({ zone, path })}`);
  const a = document.createElement("a");
  a.href = `/api/files/download${qs({ zone, path, id })}`;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
}

export function isTextual(f: FileContent): boolean {
  if (f.encoding === "utf8") return true;
  return /^text\/|json|xml|yaml|javascript|markdown/.test(f.mime);
}

export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function textOf(f: FileContent): string {
  if (f.encoding === "utf8") return f.content;
  try {
    return new TextDecoder("utf-8").decode(b64ToBytes(f.content));
  } catch {
    return "";
  }
}

export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "?";
  const u = ["o", "Ko", "Mo", "Go", "To"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toLocaleString("fr-FR", { maximumFractionDigits: i === 0 ? 0 : 1 })} ${u[i]}`;
}

/** Message lisible pour une écriture refusée (zone en lecture seule, etc.). */
export function writeError(e: unknown): string {
  if (e instanceof ApiError) return e.status === 403 ? `Refusé : ${e.message}` : e.message;
  return (e as Error)?.message ?? "Erreur inattendue.";
}

// ---------------------------------------------------------------------------
// Téléversement par morceaux de 4 Mo : POST /api/files/upload?zone&path&offset&final=0|1 (corps brut)
// ---------------------------------------------------------------------------

export const CHUNK = 4 * 1024 * 1024;

export async function uploadFile(zone: string, path: string, file: File, onProgress: (sent: number) => void, signal: AbortSignal): Promise<void> {
  let offset = 0;
  do {
    const end = Math.min(file.size, offset + CHUNK);
    const final = end >= file.size;
    await api(`/api/files/upload${qs({ zone, path, offset, final: final ? 1 : 0 })}`, { method: "POST", raw: file.slice(offset, end), signal });
    offset = end;
    onProgress(offset);
    if (final) break;
  } while (offset < file.size);
}
