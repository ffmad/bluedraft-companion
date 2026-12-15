import type { ProjectSummary } from "../types";
import { type Environment, parseDocument, encodeDocument } from "./document.ts";

export interface LocalDraft {
  id: string;
  title: string;
  ms: number;
  json: string;
  picture?: Blob;
  origin?: string;
  scope?: string;
}
let db: Promise<IDBDatabase> | undefined;
function open() {
  if (!db)
    db = new Promise<IDBDatabase>((ok, fail) => {
      const q = indexedDB.open("bluedraft-environments", 1);
      q.onupgradeneeded = () => q.result.createObjectStore("worlds", { keyPath: "id" });
      q.onsuccess = () => {
        ok(q.result);
        q.result.onversionchange = () => {
          q.result.close();
          db = undefined;
        };
      };
      q.onerror = () => fail(q.error ?? Error("Local storage is unavailable."));
    });
  return db;
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await open();
  return new Promise((ok, fail) => {
    const t = d.transaction("worlds", mode);
    const q = fn(t.objectStore("worlds"));
    t.oncomplete = () => ok(q.result);
    t.onabort = () => fail(t.error ?? Error("Could not save locally. Export a copy."));
    t.onerror = () => fail(t.error ?? Error("Storage error."));
  });
}
export const drafts = async () =>
  (await tx<LocalDraft[]>("readonly", (s) => s.getAll())).sort((a, b) => b.ms - a.ms);
export const saveDraft = (draft: LocalDraft) => tx("readwrite", (s) => s.put(draft));
export const removeDraft = (id: string) => tx("readwrite", (s) => s.delete(id));
export const newId = () => "local-" + crypto.randomUUID();
export function saveFile(blob: Blob, name: string) {
  const a = document.createElement("a");
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 45000);
}
export async function loadSite(p: ProjectSummary, signal: AbortSignal) {
  if (!p.tags?.includes("environment") || /[/?#\\]/.test(p.id) || p.id === "." || p.id === "..")
    throw Error("Unsupported environment source.");
  const res = await fetch("/api/file/" + encodeURIComponent(p.id) + "/environment.bdenv.json", {
    signal,
    redirect: "error",
    cache: "no-store",
  });
  if (!res.ok) throw Error("The local workspace needs environment.bdenv.json.");
  if (Number(res.headers.get("content-length")) > 8388608) throw Error("Environment exceeds 8 MiB.");
  return parseDocument(await res.text());
}
export function record(id: string, d: Environment, picture?: Blob, origin?: string, scope?: string): LocalDraft {
  return { id, title: d.title, ms: Date.now(), json: encodeDocument(d), picture, origin, scope };
}
