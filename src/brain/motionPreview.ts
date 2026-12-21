import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from "vue";
import {
  captureExcursion,
  normalExample,
  previewValues,
  previewDuration,
  type Demonstration,
  type MotionReading,
} from "../../packages/simulation/naturalMotion.ts";
import { standards } from "../../packages/simulation/response.ts";

export const hostMotion = () =>
  typeof location !== "undefined" && ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
export async function readMotion(id: string, signal?: AbortSignal): Promise<MotionReading | null> {
  const res = await fetch("/api/brain/motion/read", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", "X-Bluedraft-Build": "1" },
    body: JSON.stringify({ projectId: id }),
  });
  if (!res.ok) throw Error("Cannot check movement.");
  return (await res.json()).motion ?? null;
}
export type MotionChange = "sooner" | "longer" | "gentler" | "wider";

// A local preview is offered alongside the normal revision action. It must
// never take over requests to change geometry or modify a named sequence.
export function motionChange(text: string): MotionChange | null {
  const v = text
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, "")
    .replace(/\s+/g, " ");
  if (
    /^(?:(?:please )?(?:make (?:it|the (?:swing|slide)) )?)?(?:settle|stop|slow down) (?:a (?:bit|little) )?(?:sooner|earlier|quicker|faster)$/.test(
      v,
    )
  )
    return "sooner";
  if (/^(?:less swing|shorter swing|smaller swing|swing less|gentler|make it gentler)$/.test(v)) return "gentler";
  if (/^(?:bigger swing|swing more|swing wider|move further|more travel)$/.test(v)) return "wider";
  if (
    /^(?:(?:make|let) it |keep (?:it )?)?(?:swing|glide|slide|swinging|sliding|gliding|moving) (?:for )?(?:a (?:bit|little) )?longer$/.test(
      v,
    )
  )
    return "longer";
  return null;
}

type Stage = {
  current: () => string | null;
  id: () => string;
  joint: () => string | undefined;
  usable: () => boolean;
  drive: (id: string, value: number) => void;
  position: (id: string) => number;
  prepare: () => void;
};

export function useMotionPreview(stage: Stage) {
  const reading = shallowRef<MotionReading | null>(null);
  const editing = shallowRef<Demonstration | null>(null);
  const draft = computed(() => editing.value ?? reading.value?.example ?? normalExample);
  const pending = ref(false),
    message = ref("");
  const running = ref<"example" | "standard" | null>(null);
  const progress = ref(0);
  const active = computed(
    () => !!reading.value && (!!editing.value || !["standard", "ignored"].includes(reading.value.basis)),
  );
  let counter = 0,
    request = 0,
    frame = 0;
  let restore: (() => void) | undefined;
  function stop(restorePosition = true) {
    counter++;
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
    progress.value = 0;
    running.value = null;
    if (restorePosition) restore?.();
    restore = undefined;
  }
  function reset() {
    stop();
    editing.value = null;
    message.value = "";
  }
  async function sync(action = "read", details: Record<string, unknown> = {}) {
    const key = stage.current();
    if (!key) return false;
    const ticket = ++request;
    if (action !== "read") pending.value = true;
    try {
      let candidate: MotionReading | null;
      if (action === "read") candidate = await readMotion(stage.id());
      else {
        const res = await fetch("/api/brain/motion/" + action, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Bluedraft-Build": "1" },
          body: JSON.stringify({ projectId: stage.id(), version: reading.value?.version, consent: true, ...details }),
        });
        if (!res.ok) throw Error("stale");
        candidate = (await res.json()).motion;
      }
      if (ticket !== request || key !== stage.current()) return false;
      const next: MotionReading | null =
        candidate && candidate.mechanism.jointId === stage.joint() ? candidate : null;
      if (next?.version !== reading.value?.version) {
        const changed = !!reading.value && !!editing.value;
        reset();
        reading.value = next;
        if (action === "read" && changed) message.value = "Memory changed. Try the movement again.";
      }
      return !!next;
    } catch {
      if (ticket === request && key === stage.current()) {
        stop();
        if (action === "read") {
          reading.value = null;
          editing.value = null;
        } else message.value = "Couldn’t save. Check memory permissions or reopen Motion.";
      }
      return false;
    } finally {
      if (ticket === request) pending.value = false;
    }
  }
  watch(
    stage.current,
    () => {
      request++;
      pending.value = false;
      stop(false);
      editing.value = null;
      message.value = "";
      reading.value = null;
      void sync();
    },
    { immediate: true },
  );
  const refresh = () => {
    if (!pending.value && stage.current()) void sync();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("focus", refresh);
    window.addEventListener("bluedraft-motion-changed", refresh);
  }
  onBeforeUnmount(() => {
    request++;
    stop(false);
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("bluedraft-motion-changed", refresh);
    }
  });
  const duration = computed(() =>
    reading.value ? previewDuration(reading.value.mechanism, reading.value.params, draft.value.correction) : 0,
  );
  function sample(times: number[], plain = false) {
    const r = reading.value;
    if (!r) return [];
    // Keep the same release and assembly in both arms. The neutral preview
    // removes damping/friction corrections and measured response, not travel.
    const example = draft.value;
    return previewValues(
      r.mechanism,
      plain ? standards[r.mechanism.domain] : r.params,
      plain ? { ...example, correction: 0 } : example,
      times,
    );
  }
  async function play(plain = false, fromDrag = false) {
    const r = reading.value;
    if (!r || pending.value || !stage.usable()) return;
    stop();
    const token = counter;
    const id = r.mechanism.jointId;
    // Recheck scope and source before using another project's saved choice.
    if (!fromDrag && r.basis !== "standard" && !(await sync())) return;
    if (token !== counter || !stage.usable() || reading.value !== r) return;
    stage.prepare();
    const old = stage.position(id);
    const key = stage.current();
    const n = Math.ceil(duration.value * 120);
    const positions = sample(
      Array.from({ length: n + 1 }, (_, i) => i / 120),
      plain,
    );
    const started = performance.now();
    running.value = plain ? "standard" : "example";
    restore = () => {
      if (key === stage.current() && stage.usable()) stage.drive(id, old);
    };
    function step() {
      if (counter !== token) return;
      if (!stage.usable() || key !== stage.current()) {
        stop(false);
        return;
      }
      const i = Math.max(0, Math.min(n, Math.round((performance.now() - started) * 0.12)));
      stage.drive(id, positions[i]);
      progress.value = i / n;
      if (i < n) frame = requestAnimationFrame(step);
      else {
        running.value = null;
        progress.value = 1;
      }
    }
    step();
  }
  function release(id: string, value: number, free = false) {
    const m = reading.value?.mechanism;
    if (!m || m.jointId !== id || pending.value) return false;
    const excursion = captureExcursion(m, value);
    if (!excursion) return false;
    stop(false);
    message.value = "";
    editing.value = { ...excursion, correction: draft.value.correction };
    if (free && m.domain === "swing" && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      void play(false, true);
      return true;
    }
    return false;
  }
  function adjust(change: MotionChange) {
    if (!reading.value || pending.value) return;
    const d = { ...draft.value };
    if (change === "sooner" || change === "longer") {
      d.correction = Math.max(-3, Math.min(3, d.correction + (change === "sooner" ? 1 : -1)));
    } else {
      d.fraction =
        Math.sign(d.fraction) *
        Math.max(0.06, Math.min(1, Math.abs(d.fraction) * (change === "wider" ? 1.25 : 0.75)));
      d.gesture = true;
    }
    message.value = "";
    editing.value = d;
    void play();
  }
  async function download() {
    const key = stage.current(),
      data = reading.value;
    if (!key || !data?.canExport || pending.value) return;
    const ticket = ++request;
    pending.value = true;
    message.value = "";
    try {
      const res = await fetch("/api/brain/motion/download", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Bluedraft-Build": "1" },
        body: JSON.stringify({
          projectId: stage.id(),
          consent: true,
          version: data.version,
          gesture: draft.value.fraction,
          correction: draft.value.correction,
        }),
      });
      if (!res.ok || res.headers.get("Content-Type") !== "model/gltf-binary") throw Error();
      const model = await res.blob();
      if (ticket !== request || key !== stage.current()) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(model);
      link.download = stage.id() + "-" + data.mechanism.domain + ".glb";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch {
      if (ticket === request) message.value = "Couldn’t export the movement. Reopen Motion.";
    } finally {
      if (ticket === request) pending.value = false;
    }
  }
  async function commit(scope: "local" | "project" | "personal" | "forget" | "dismiss" | "remove-video") {
    stop();
    message.value = "";
    const action = ["forget", "dismiss", "remove-video"].includes(scope) ? scope : "remember";
    const d = draft.value;
    if (
      await sync(
        action,
        action === "remember"
          ? { scope, correction: d.correction, ...(d.gesture ? { gesture: d.fraction } : {}) }
          : {},
      )
    ) {
      message.value =
        action === "remember"
          ? "Movement remembered."
          : action === "dismiss"
            ? "Standard motion for this model."
            : "Removed from memory.";
      window.dispatchEvent(new Event("bluedraft-motion-changed"));
    }
  }
  return reactive({
    reading,
    draft,
    editing,
    active,
    pending,
    message,
    running,
    progress,
    duration,
    reset,
    stop,
    play,
    sample,
    release,
    adjust,
    commit,
    refresh,
    download,
  });
}
export type Preview = ReturnType<typeof useMotionPreview>;
