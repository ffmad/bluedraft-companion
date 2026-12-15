// One offline model process per Companion. Only internal, validated capture paths
// enter this pipe. No request/response payloads or cache entries go to disk.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export class DepthWorker {
  #state;
  #jobs = 0;
  #queue = Promise.resolve();
  #idle;
  constructor({ idleMs = 90_000, timeoutMs = 90_000 } = {}) {
    this.idleMs = idleMs;
    this.timeoutMs = timeoutMs;
  }
  close() {
    clearTimeout(this.#idle);
    this.#state?.stop();
  }
  #start({ command, args, env, version }) {
    if (this.#state?.version === version) return this.#state;
    this.close();
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"], env });
    const lines = createInterface({ input: child.stdout });
    const state = {
      version,
      child,
      stop: () => {
        if (this.#state === state) this.#state = undefined;
        state.finish?.(false);
        lines.close();
        child.stdin.destroy();
        child.kill();
      },
    };
    this.#state = state;
    child.once("error", state.stop);
    child.once("exit", state.stop);
    child.stdin.once("error", state.stop);
    lines.on("line", (line) => {
      if (!state.finish || !["ok", "failed", "storage"].includes(line)) return state.stop();
      state.finish(line === "storage" ? "storage" : line === "ok");
    });
    return state;
  }
  run(config, pairs) {
    if (this.#jobs >= 8) return Promise.resolve(false);
    ++this.#jobs;
    clearTimeout(this.#idle);
    const invoke = async () => {
      const state = this.#start(config);
      const child = state.child;
      child.ref();
      child.stdin.ref();
      child.stdout.ref();
      const ok = await new Promise((resolve) => {
        const timer = setTimeout(state.stop, this.timeoutMs);
        state.finish = (ok) => {
          clearTimeout(timer);
          state.finish = null;
          resolve(ok);
        };
        child.stdin.write(JSON.stringify(pairs) + "\n");
      });
      if (this.#state === state) {
        child.unref();
        child.stdin.unref();
        child.stdout.unref();
      }
      return ok;
    };
    const result = this.#queue.then(invoke).catch(() => false);
    this.#queue = result.finally(() => {
      if (!--this.#jobs && this.#state) this.#idle = setTimeout(() => this.close(), this.idleMs).unref();
    });
    return result.then((ok) => {
      if (ok === "storage") throw Object.assign(new Error("Insufficient storage"), { code: "ENOSPC" });
      return ok;
    });
  }
}
