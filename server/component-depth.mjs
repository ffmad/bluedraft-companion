// Owner-only opt-in adapter. Keep dense descriptors inside a private
// temporary directory, separate from the public capture artifact list.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { defaultDepthHelper, metalConfig } from "./depth-local.mjs";
import { DepthWorker } from "./depth-worker.mjs";
import { depthWeights } from "./reconstruct.mjs";

export const digest = (b) => createHash("sha256").update(b).digest("hex");

export function descriptors(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 44) throw Error("Invalid component feature grid");
  const w = bytes.readUInt32LE(4),
    h = bytes.readUInt32LE(8);
  if (
    bytes.toString("ascii", 0, 4) !== "BDPZ" ||
    !w ||
    !h ||
    w > 62 ||
    h > 62 ||
    bytes.length !== 44 + w * h * 384 * 4
  )
    throw Error("Invalid component feature grid");
  const raw = bytes.byteOffset % 4 === 0 ? bytes : new Uint8Array(bytes);
  return {
    digest: bytes.toString("hex", 12, 44),
    width: w,
    height: h,
    vectors: new Float32Array(raw.buffer, raw.byteOffset + 44, w * h * 384),
  };
}
// The parts-only installation leaves the normal depth worker and legacy
// project solver IDs alone. Explicit operator overrides always take priority.
export const partsHelper = () => defaultDepthHelper() + "-parts-v1";
export async function openDescriptorAdapter() {
  const model = await depthWeights();
  if (!model) return;
  const selected =
    process.env.BLUEDRAFT_PARTS_HELPER ||
    process.env.BLUEDRAFT_DEPTH_HELPER ||
    (await fs.lstat(partsHelper()).then(
      () => partsHelper(),
      () => defaultDepthHelper(),
    ));
  const command = await metalConfig(model, model, { ...process.env, BLUEDRAFT_DEPTH_HELPER: selected });
  if (!command) return;
  const { stdout } = await promisify(execFile)(command.command, ["--info"], {
    env: command.env,
    timeout: 3000,
    maxBuffer: 4096,
  }).catch(() => ({ stdout: "{}" }));
  if (JSON.parse(stdout).patches !== "BDPZ") return;
  const files = [command.command, path.join(model, "model.safetensors"), path.join(model, "config.json")];
  const version = async () => {
    const stamps = await Promise.all(
      files.map(async (f) => {
        const v = await fs.stat(f, { bigint: true });
        return [v.dev, v.ino, v.size, v.mtimeNs, v.ctimeNs].map(String);
      }),
    );
    return digest(JSON.stringify(["BDPZ1", stamps]));
  };
  // The solver key survives a bit-identical copy or restore. Cheap file
  // stamps catch changes during a session without rehashing the model.
  const stamp = await version();
  const ids = [];
  for (const file of files) {
    const hash = createHash("sha256");
    for await (const bytes of createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(bytes);
    ids.push(hash.digest("hex"));
  }
  const solver = digest(JSON.stringify(["BDPZ1", ids]));
  if ((await version()) !== stamp) throw Error("Component encoder changed during startup");
  const worker = new DepthWorker();
  async function infer(input, out) {
    if ((await version()) !== stamp) throw Error("Component encoder changed");
    const root = await fs.mkdtemp(
      path.join(out ? path.dirname(path.resolve(out)) : os.tmpdir(), ".features-"),
    );
    const z = path.join(root, "depth"),
      patches = path.join(root, "descriptors");
    try {
      if (!(await worker.run(command, [[path.resolve(input), z, patches]])))
        throw Error("Local component features unavailable");
      const d = descriptors(await fs.readFile(patches));
      const f = await fs.stat(z);
      if (f.size !== 8 + 4 * 196 * d.width * d.height || (await version()) !== stamp)
        throw Error("Inconsistent local depth");
      if (out) await fs.link(z, out);
      return d;
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
  return { solver, helper: selected, infer, close: () => worker.close() };
}
