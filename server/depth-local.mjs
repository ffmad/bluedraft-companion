import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DepthWorker } from "./depth-worker.mjs";

// Only a local operator can opt in, by installing the helper or setting a
// fixed absolute path. The capture HTTP API cannot choose a binary or device.
export const defaultDepthHelper = () => path.join(os.homedir(), ".bluedraft", "models", "depth", "bd-depth");

export async function metalConfig(model, version, env = process.env) {
  if (
    process.platform !== "darwin" ||
    process.arch !== "arm64" ||
    env.BLUEDRAFT_DEPTH === "python" ||
    env.BLUEDRAFT_DEPTH === "off" ||
    env.BLUEDRAFT_DEPTH_PYTHON ||
    env.BLUEDRAFT_DEPTH_DEVICE === "cpu" ||
    env.BLUEDRAFT_DEPTH_DIRECT === "0"
  )
    return;
  const command = env.BLUEDRAFT_DEPTH_HELPER || defaultDepthHelper();
  if (!path.isAbsolute(command)) return;
  const stat = await fs.lstat(command).catch(() => null);
  if (
    !stat?.isFile() ||
    !(stat.mode & 0o100) ||
    stat.mode & 0o022 ||
    ![0, process.getuid()].includes(stat.uid)
  )
    return;
  return {
    command,
    args: [model, "--worker"],
    version: JSON.stringify(["metal-v1", version, stat.dev, stat.ino, stat.size, stat.mtimeMs]),
    env: { HOME: os.homedir(), PATH: "/usr/bin:/bin", TMPDIR: os.tmpdir() },
  };
}

async function usable(file) {
  const fd = await fs.open(file, "r");
  try {
    const header = Buffer.alloc(8);
    if ((await fd.read(header, 0, 8, 0)).bytesRead !== 8) return false;
    const w = header.readUInt32LE(0),
      h = header.readUInt32LE(4);
    return [w, h].every((n) => n > 0 && n % 14 === 0 && n <= 868) && (await fd.stat()).size === 8 + 4 * w * h;
  } finally {
    await fd.close();
  }
}

// A failed batch can leave several finished fields. Stage them together so
// the fallback sees clean output paths, including after a GPU process crash.
async function runBatch(worker, config, pairs) {
  const staged = pairs.map(([src, dst]) => [src, dst + "." + randomUUID()]);
  const published = [];
  let complete = false;
  try {
    if (!(await worker.run(config, staged))) return false;
    for (const [, file] of staged) if (!(await usable(file))) return false;
    for (const [i, [, file]] of staged.entries()) {
      await fs.link(file, pairs[i][1]);
      published.push(pairs[i][1]);
    }
    complete = true;
    return true;
  } catch (error) {
    if (error?.code === "ENOSPC" || error?.code === "EDQUOT") throw error;
    return false;
  } finally {
    if (!complete) for (const file of published) await fs.unlink(file).catch(() => {});
    for (const [, file] of staged) await fs.unlink(file).catch(() => {});
  }
}

export class LocalDepth {
  #worker = new DepthWorker();
  #backoff;
  #tail = Promise.resolve();
  #pending = 0;
  close() {
    this.#worker.close();
  }
  run({ metal, python, requireMetal = false }, pairs) {
    if (this.#pending >= 8) return Promise.resolve(null);
    ++this.#pending;
    const invoke = async () => {
      if (metal && !(this.#backoff?.version === metal.version && this.#backoff.until > Date.now())) {
        if (await runBatch(this.#worker, metal, pairs)) {
          this.#backoff = undefined;
          return "metal";
        }
        this.#worker.close();
        this.#backoff = { version: metal.version, until: Date.now() + 60_000 };
      }
      if (requireMetal) return null;
      return (await runBatch(this.#worker, python, pairs)) ? "python" : null;
    };
    const ready = this.#tail.then(invoke);
    this.#tail = ready
      .catch(() => {})
      .finally(() => {
        --this.#pending;
      });
    return ready;
  }
}
