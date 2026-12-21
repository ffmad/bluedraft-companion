import { refKey, MAX_BYTES } from "./schema.ts";
import { uid, exportLength, type Reel, type SourceRef } from "./timeline.ts";

export interface Take {
  collection?: string;
  surfaces?: import("../project/fabricSession").SurfacePlacements;
  fabric?: { contents?:import("../../packages/simulation/contents").StoredItem[]; opening:boolean; inspecting?:boolean; loop?:import("../../packages/simulation/loop").LoopPose };
  mounts?: Record<string, number[]>;
  members?: SourceRef[];
  id: string;
  origin: string;
  source: SourceRef;
  title: string;
  aspect?: Reel["aspect"];
  frames: number;
  shots: number;
  frame: number;
  saved: number;
  version: string;
  poster?: string;
}
export type PendingTake = { fabric?: Take["fabric"]; surfaces?: Take["surfaces"]; mounts?: Record<string, number[]>; collection?: string; id: string; doc: Reel; frame: number; version?: string; poster?: string };

let dbPromise: Promise<IDBDatabase> | undefined;
function getDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("bluedraft-local-scenes", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore("takes", { keyPath: "id" }).createIndex("origin", "origin");
      db.createObjectStore("bodies");
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("Close old Bluedraft tabs to enable local saves."));
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = undefined;
      };
      resolve(db);
    };
  }).catch((e) => {
    dbPromise = undefined;
    throw e;
  });
  return dbPromise;
}
function query<T>(r: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
export async function listTakes(ref?: SourceRef): Promise<Take[]> {
  const db = await getDB();
  const store = db.transaction("takes").objectStore("takes");
  const rows: Take[] = await query(ref ? store.index("origin").getAll(refKey(ref)) : store.getAll());
  return rows.filter(t=>!ref||!t.collection).sort((a, b) => b.saved - a.saved);
}
export async function loadTake(id: string) {
  const db = await getDB(),
    tx = db.transaction(["takes", "bodies"]);
  const [meta, body] = await Promise.all([
    query(tx.objectStore("takes").get(id)),
    query(tx.objectStore("bodies").get(id)),
  ]);
  if (!meta || typeof body !== "string") throw Error("This take is no longer saved.");
  return { take: meta as Take, body };
}

/** Compare within the same write transaction. A concurrent edit or a
 * deletion in another window becomes a separate take rather than lost work. */
export async function storeTake(input: PendingTake) {
  const text = JSON.stringify(input.doc);
  if (new Blob([text]).size > MAX_BYTES)
    throw Error("This take is too large for a local save. Download the movie or reduce the number of shots.");
  const db = await getDB(),
    tx = db.transaction(["takes", "bodies"], "readwrite");
  const meta = tx.objectStore("takes");
  const source = input.doc.sources[0],
    origin = refKey(source);
  return new Promise<{ take: Take; fork: boolean }>((resolve, reject) => {
    const q = meta.get(input.id);
    tx.onabort = () => reject(tx.error || new Error("The local save did not complete."));
    q.onsuccess = () => {
      const previous = q.result as Take | undefined;
      const fork = previous?.version !== input.version || (previous != null && previous.origin !== origin);
      const take: Take = {
        ...(input.collection ? {collection:input.collection,members:input.doc.sources,mounts:input.mounts,fabric:input.fabric,surfaces:input.surfaces} : {}),
        id: fork ? uid() : input.id,
        origin,
        source,
        title: input.doc.title,
        aspect: input.doc.aspect,
        frame: input.frame,
        version: uid(),
        frames: exportLength(input.doc),
        shots: input.doc.shots.length,
        saved: Date.now(),
        poster: input.poster || previous?.poster,
      };
      meta.put(take);
      tx.objectStore("bodies").put(text, take.id);
      tx.oncomplete = () => resolve({ take, fork });
    };
  });
}
export async function forgetTake(entry: Take) {
  const db = await getDB(),
    tx = db.transaction(["takes", "bodies"], "readwrite");
  const store = tx.objectStore("takes");
  return new Promise<void>((resolve, reject) => {
    const q = store.get(entry.id);
    q.onsuccess = () => {
      if (q.result?.version !== entry.version) {
        tx.abort();
        return;
      }
      store.delete(entry.id);
      tx.objectStore("bodies").delete(entry.id);
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(new Error("That take changed in another window. Refresh and try again."));
  });
}
