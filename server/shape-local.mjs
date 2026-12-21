// Local operator opt-in only. The private cutout and estimated field are
// transient. A real second view always uses the ordinary measured pipeline.
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { DepthWorker } from "./depth-worker.mjs";

const worker = new DepthWorker({ idleMs: 60_000, timeoutMs: 25_000 });

async function config() {
  const command = process.env.BLUEDRAFT_SHAPE_HELPER;
  const weights = process.env.BLUEDRAFT_SHAPE_WEIGHTS;
  if (!command || !weights || !path.isAbsolute(command) || !path.isAbsolute(weights)) return;
  const signature = [];
  for (const file of [command, weights]) {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.mode & 0o022 || ![0, process.getuid()].includes(stat.uid)) return;
    if (file === command && !(stat.mode & 0o100)) return;
    signature.push([file, stat.dev, stat.ino, stat.mtimeMs, stat.size]);
  }
  return {
    command,
    args: [weights],
    version: JSON.stringify(signature),
    env: { HOME: os.homedir(), PATH: "/usr/bin:/bin", TMPDIR: os.tmpdir() },
  };
}

export async function withShape({ dir, image, focus, depth, engine, report, estimate }, render) {
  if (!estimate && !process.env.BLUEDRAFT_SHAPE_HELPER) return render();
  const started = performance.now();
  let temp;
  try {
    let prior;
    report.shape = { status: "unavailable" };
    try {
      const settings = estimate ? null : await config();
      if (settings || estimate) {
        temp = await fs.mkdtemp(path.join(dir, ".shape-"));
        const input = path.join(temp, "input.rgb"), output = path.join(temp, "estimate.bdv");
        const args = ["shape-input", image, "--out", input, "--if-uncertain"];
        if (depth) args.push("--object-depth", depth);
        if (focus) args.push("--focus", focus.join(","));
        const requested = await engine(args, "subject");
        if (requested === false) report.shape.status = "retained";
        else if (requested === true) {
          if (estimate) {
            const field = estimate(await fs.readFile(input));
            await fs.writeFile(output, field, {flag:"wx",mode:0o600});
          } else if (!await worker.run(settings, [[input, output]])) throw Error("Missing estimate");
          // Reject stale, truncated or incompatible results before the real build.
          const info = await fs.lstat(output);
          if (info.isFile() && info.size >= 37 && info.size <= 37 + 128 ** 3) {
            const blob = await fs.readFile(output);
            const digest = createHash("sha256").update(await fs.readFile(input)).digest();
            if (blob.toString("latin1",0,4)==="BDV1" && blob[4] >= 24 &&
                blob.length === 37 + blob[4] ** 3 && digest.equals(blob.subarray(5, 37)))
              prior = output;
          }
        }
      }
    } catch (err) {
      if (["ENOSPC", "EDQUOT"].includes(err.code) || err.captureProblem === "storage") throw err;
    }
    report.shape.elapsedMs = Math.round(performance.now() - started);
    if (prior) report.shape.status = "evaluated";
    // Never catch or retry a failed geometry/validation pass here.
    return await render(prior);
  } finally {
    if (temp) await fs.rm(temp, { recursive: true, force: true });
  }
}
