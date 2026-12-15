import { ref, shallowRef, watch, type Ref, onBeforeUnmount } from "vue";
import type { Actor } from "./actors";
import { uid, type Reel, type SourceRef } from "./timeline";
import { storeTake, forgetTake, listTakes, loadTake, type Take } from "./storage";
import { MAX_BYTES, validateBindings, readReel } from "./schema";
import { basename, download } from "./output";
type Snapshot = { doc: Reel; frame: number };
type Session = {
  source: SourceRef;
  reel: Ref<Reel | undefined>;
  playhead: Ref<number>;
  poster: (doc: Reel) => string | undefined;
  restore: (state: Snapshot, validate: (items: Actor[]) => void) => Promise<void>;
  clear: () => void;
  notify: (text: string) => void;
  report: (e: unknown) => void;
  task: (label: string, fn: () => Promise<void>) => Promise<boolean>;
};
export function useTakes(session: Session) {
  const { source, reel, restore, task, report, notify } = session;
  const rows = shallowRef<Take[]>([]),
    entry = shallowRef<Take>();
  const saved = ref<"new" | "saving" | "saved" | "error">("new");
  let id = uid(),
    active = false;
  let work: Promise<void> | undefined;
  let pending: Snapshot | undefined;
  let timer = 0,
    closed = false;
  async function refresh() {
    rows.value = await listTakes(source);
  }
  const blocked = () => {
    saved.value = "error";
    report(new Error("Local save unavailable. Download your scene JSON before leaving."));
  };
  async function write() {
    // Serialise writes in a tab. Record the document at the gesture, never a
    // reference to a live camera or a playhead that is still advancing.
    try {
      while (pending) {
        const next = pending;
        pending = undefined;
        const result = await storeTake({
          id,
          version: entry.value?.version,
          doc: next.doc,
          frame: next.frame,
          poster: session.poster(next.doc),
        });
        id = result.take.id;
        entry.value = result.take;
        rows.value = [result.take, ...rows.value.filter((t) => t.id !== id)];
        if (result.fork && !closed) {
          notify("Another tab changed this take. Saved your edits separately.");
          await refresh();
        }
      }
      saved.value = "saved";
    } catch {
      pending = undefined;
      blocked();
    }
  }
  function flush(): Promise<void> {
    clearTimeout(timer);
    if (!work && pending)
      work = write().finally(() => {
        work = undefined;
      });
    return work ?? Promise.resolve();
  }
  function queue(now = false) {
    if (!active || !reel.value) return;
    saved.value = "saving";
    pending = { doc: reel.value, frame: session.playhead.value };
    clearTimeout(timer);
    if (now) void flush();
    else timer = window.setTimeout(() => void flush(), 315);
  }
  watch(reel, () => queue(), { flush: "sync" });
  async function openBody(text: string, frame: number, meta?: Take) {
    const doc = readReel(text, source);
    active = false;
    try {
      await restore({ doc, frame }, (items) => validateBindings(doc, items));
      session.clear();
      entry.value = meta;
      id = meta?.id ?? uid();
      saved.value = meta ? "saved" : "new";
    } finally {
      active = true;
    }
    if (!meta) {
      queue(true);
      await flush();
    }
  }
  async function initialise(requested?: string, fromView = false) {
    try {
      await refresh();
      if (fromView) {
        active = true;
        queue(true);
        await flush();
        return;
      }
      const row = requested ? rows.value.find((t) => t.id === requested) : rows.value[0];
      if (requested && !row) throw Error("This take requires its original model revision.");
      if (row) {
        const { take, body } = await loadTake(row.id);
        if (closed) return;
        await openBody(body, take.frame, take);
      }
    } catch (e) {
      if (e instanceof DOMException) blocked();
      else report(e);
    } finally {
      active = true;
    }
  }
  async function switchTo(target: string) {
    return task("Opening take", async () => {
      await flush();
      if (saved.value === "error") throw Error("Download your scene first. Local saves are unavailable.");
      const { take, body } = await loadTake(target);
      await openBody(body, take.frame, take);
      await refresh();
    });
  }
  async function duplicate(empty?: () => Reel) {
    return task(empty ? "New take" : "Copying take", async () => {
      if (!reel.value) return;
      queue(true);
      await flush();
      if (saved.value === "error") return;
      const doc = empty
        ? empty()
        : { ...reel.value, title: reel.value.title.slice(0, 139) + " · " + String(rows.value.length + 1) };
      await openBody(JSON.stringify(doc), empty ? 0 : session.playhead.value);
    });
  }
  function writeJSON() {
    if (!reel.value) return;
    const data = new Blob([JSON.stringify(reel.value)], { type: "application/json" });
    download(data, basename(reel.value.title) + ".bdscene.json");
  }
  async function importTake(file: File) {
    return task("Opening take", async () => {
      await flush();
      if (file.size > MAX_BYTES) throw Error("Scene files must be smaller than 6 MB.");
      if (saved.value === "error") throw Error("Download your scene first. Local saves are unavailable.");
      await openBody(await file.text(), 0);
    });
  }
  async function remove(t: Take) {
    if (t.id === id) return;
    try {
      await forgetTake(t);
      await refresh();
    } catch (e) {
      report(e);
    }
  }
  function leaving() {
    void flush();
  }
  function hidden() {
    if (document.hidden) leaving();
  }
  window.addEventListener("pagehide", leaving);
  document.addEventListener("visibilitychange", hidden);
  onBeforeUnmount(() => {
    closed = true;
    active = false;
    window.removeEventListener("pagehide", leaving);
    document.removeEventListener("visibilitychange", hidden);
    leaving();
  });
  return {
    rows,
    entry,
    saved,
    flush,
    initialise,
    refresh: () => refresh().catch(blocked),
    switchTo,
    duplicate,
    writeJSON,
    importTake,
    remove,
    retry: () => queue(true),
  };
}
