import type { Bookmark } from "@bluedraft/viewer/bookmarks.ts";
let dbPromise: Promise<IDBDatabase> | undefined;
function db() {
  return (dbPromise ??= new Promise<IDBDatabase>((res, rej) => {
    const req = indexedDB.open("bluedraft-local-views", 1);
    req.onupgradeneeded = () =>
      req.result.createObjectStore("views", { keyPath: "id" }).createIndex("scope", "scope");
    req.onerror = () => rej(req.error);
    req.onblocked = () => rej(Error("Storage is busy"));
    req.onsuccess = () => {
      const store = req.result;
      store.onversionchange = () => {
        store.close();
        dbPromise = undefined;
      };
      res(store);
    };
  }).catch((e) => {
    dbPromise = undefined;
    throw e;
  }));
}
export async function viewsFor(scope: string) {
  const store = await db();
  return new Promise<Bookmark[]>((resolve, reject) => {
    const req = store.transaction("views").objectStore("views").index("scope").getAll(scope);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve((req.result as Bookmark[]).sort((a, b) => a.at - b.at));
  });
}
// One view per record. Saving a second tab can never drop a sibling bookmark.
export async function persistView(item: Bookmark, remove = false) {
  const store = await db();
  return new Promise<void>((resolve, reject) => {
    const tx = store.transaction("views", "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    const table = tx.objectStore("views");
    if (remove) table.delete(item.id);
    else table.put(item);
  });
}
