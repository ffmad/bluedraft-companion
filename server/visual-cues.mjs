import { Worker, parentPort, workerData } from "node:worker_threads";

// One worker per local Companion process to keep the FFTs off the HTTP
// loop. A bounded queue contains only thumbnails, never original files.
if (workerData?.role === "bluedraft-local-surface" && parentPort) {
  const { locateCurves } = await import("../packages/design-brain/round-edge.mjs");
  const { detectRepeatingBands } = await import("../packages/design-brain/repeating-bands.mjs");
  parentPort.on("message", ({ id, rgb, rgb256, width, height }) => {
    try {
      const r = detectRepeatingBands(rgb, rgb256, { width, height });
      const result = { version: r.version, status: r.status, reason: r.reason };
      // Report a location and a *projected* count. Shadows, labels and
      // unobservable areas cannot establish either a join or a material.
      if (r.locator && r.repeatCount && r.locator.every(Number.isFinite)) {
        result.box = r.locator;
        result.orientation = r.orientationDeg;
        result.repeats = r.repeatCount;
      }
      parentPort.postMessage({ id, result: { ...result, curves: locateCurves(rgb256, { width, height }) } });
    } catch {
      parentPort.postMessage({ id, result: { status: "unavailable" } });
    }
  });
}

export function surfaceInspector({ idleMs = 45000 } = {}) {
  const pending = new Map();
  let worker,
    seq = 0,
    idle;
  function close() {
    clearTimeout(idle);
    const current = worker;
    worker = undefined;
    for (const { timer, resolve } of pending.values()) {
      clearTimeout(timer);
      resolve({ status: "unavailable" });
    }
    pending.clear();
    current?.terminate();
  }
  function prepare() {
    clearTimeout(idle);
    if (worker) return worker;
    const child = new Worker(new URL(import.meta.url), {
      workerData: { role: "bluedraft-local-surface" },
      execArgv: [],
      env: {},
    });
    worker = child;
    const fail = () => {
      if (worker === child) close();
    };
    child.once("error", fail);
    child.once("exit", fail);
    child.on("message", ({ id, result }) => {
      if (worker !== child) return;
      const item = pending.get(id);
      if (!item) return;
      clearTimeout(item.timer);
      pending.delete(id);
      item.resolve(result);
      if (!pending.size) idle = setTimeout(close, idleMs).unref();
    });
    return child;
  }
  async function inspect({ rgb, rgb256, width, height }) {
    if (!rgb || !rgb256 || pending.size >= 8) return { status: "unavailable" };
    if (Math.min(width, height) < 144) return { status: "low_resolution" };
    return new Promise((resolve) => {
      try {
        const child = prepare();
        const id = ++seq;
        pending.set(id, { resolve, timer: setTimeout(close, 5000) });
        child.postMessage({ id, rgb, rgb256, width, height });
      } catch {
        close();
        resolve({ status: "unavailable" });
      }
    });
  }
  return { inspect, close };
}
