// Persistent single-process Jolteon GPU batch-worker client for Companion produce.
// Keeps the Metal/GPU device, compiled pipelines, baked environment, and uploaded
// GLB (meshes, textures, BLASes, rigid animation rig) resident across 4view, hero,
// rear, and in-memory pose renders. Falls back gracefully if the configured binary
// does not implement `batch-worker`.
import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";

export class JolteonBatchWorker {
  constructor(bin, cwd) {
    this.bin = bin;
    this.cwd = cwd;
    this.child = null;
    this.rl = null;
    this.loadedModel = null;
    this.ready = null;
    this.failed = false;
    this.pending = [];
    this.stderrChunks = [];
  }

  async ensureStarted() {
    if (this.failed) return false;
    if (this.ready) return this.ready;
    this.ready = this._start();
    return this.ready;
  }

  async _start() {
    try {
      const child = spawn(this.bin, ["batch-worker", "--backend", "gpu"], {
        cwd: this.cwd,
        stdio: ["pipe", "pipe", "pipe"],
      });
      this.child = child;
      child.stderr.on("data", chunk => {
        if (this.stderrChunks.length < 32) this.stderrChunks.push(chunk.toString("utf8"));
      });
      const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
      this.rl = rl;

      const failAll = err => {
        this.failed = true;
        while (this.pending.length) {
          const item = this.pending.shift();
          item.reject(err);
        }
      };

      child.on("error", failAll);
      child.on("exit", (code, sig) => {
        if (this.pending.length) {
          failAll(Error(`jolteon batch-worker exited (${code ?? sig}): ${this.stderrChunks.join("").trim()}`));
        }
      });

      const firstLine = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("jolteon batch-worker ready timeout")), 15000);
        const onLine = line => {
          clearTimeout(timer);
          rl.off("close", onClose);
          resolve(line);
        };
        const onClose = () => {
          clearTimeout(timer);
          rl.off("line", onLine);
          reject(Error("jolteon batch-worker closed before ready"));
        };
        rl.once("line", onLine);
        rl.once("close", onClose);
      });

      const banner = JSON.parse(firstLine.trim());
      if (!banner?.ready) throw Error("unexpected batch-worker banner");
      this.version = banner.version || "jolteon";
      this.backend = banner.backend || "gpu";

      rl.on("line", line => {
        const next = this.pending.shift();
        if (!next) return;
        try {
          const parsed = JSON.parse(line.trim());
          if (!parsed?.ok) next.reject(Error(parsed?.error || line));
          else next.resolve(parsed);
        } catch (err) {
          next.reject(Error(`invalid batch-worker JSON: ${err.message}`));
        }
      });
      return true;
    } catch {
      this.failed = true;
      await this.close().catch(() => {});
      return false;
    }
  }

  async rpc(payload) {
    if (this.failed || !this.child?.stdin?.writable) {
      throw Error("jolteon batch-worker is not active");
    }
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      this.child.stdin.write(JSON.stringify(payload) + "\n", err => {
        if (err) {
          const idx = this.pending.findIndex(p => p.reject === reject);
          if (idx >= 0) this.pending.splice(idx, 1);
          reject(err);
        }
      });
    });
  }

  async load(modelRelOrAbs) {
    const abs = path.resolve(this.cwd, modelRelOrAbs);
    if (this.loadedModel === abs) return { reused: true };
    const resp = await this.rpc({ cmd: "load", model: abs });
    this.loadedModel = abs;
    return { reused: false, loadMs: resp.load_ms || 0 };
  }

  async render(modelRelOrAbs, opts) {
    const started = await this.ensureStarted();
    if (!started) return null;
    await this.load(modelRelOrAbs);
    const resp = await this.rpc({ cmd: "render", ...opts });
    return resp;
  }

  async close() {
    const child = this.child;
    this.child = null;
    this.loadedModel = null;
    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }
    if (!child) return;
    try {
      if (child.stdin && !child.stdin.destroyed) child.stdin.end();
    } catch { /* ignore */ }
    await new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      const timer = setTimeout(() => {
        try { child.kill("SIGTERM"); } catch { /* ignore */ }
        resolve();
      }, 3000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}
