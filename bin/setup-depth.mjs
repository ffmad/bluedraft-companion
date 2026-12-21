import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";
import path from "node:path";
import { defaultDepthHelper } from "../server/depth-local.mjs";
import { depthWeights } from "../server/reconstruct.mjs";

const run = promisify(execFile);

// Never called by the server. Build beside the destination, then exercise
// two independent processes with the installed weights before switching.
export async function setupDepth(dest = defaultDepthHelper()) {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw Error("Metal depth needs Apple silicon with the Swift command line tools.");
  const root = await depthWeights();
  if (!root)
    throw Error(
      "Enable offline depth and set BLUEDRAFT_DEPTH_DIR to a cached Depth Anything V2 Small snapshot.",
    );
  const dir = path.dirname(dest);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o022)
    throw Error("Use a local depth directory writable only by the current user.");
  const sources = ["DepthImage.swift", "DepthService.swift", "NativeDepth.swift"].map((name) =>
    fileURLToPath(new URL("../native/depth/" + name, import.meta.url)),
  );
  // Mach-O embeds the output basename in the ad-hoc signature. Keep it
  // stable across reinstalls so equivalent helpers can reopen the same
  // project-local lessons. The containing directory remains unique.
  const work = await fs.mkdtemp(path.join(dir, ".native-"));
  const tmp = path.join(work, "bd-depth");
  try {
    await run("/usr/bin/xcrun", ["swiftc", "-O", ...sources, "-o", tmp], { timeout: 180000 });
    await fs.chmod(tmp, 0o700);
    const { stdout } = await run(tmp, ["--info"], { timeout: 10000 });
    const info = JSON.parse(stdout);
    if (
      info.patches !== "BDPZ" ||
      info.format !== "bluedraft.depth.v1" ||
      info.output !== "relative-inverse-f32le" ||
      info.model !== "depth-anything-v2-small" ||
      info.backend !== "metal"
    )
      throw Error("Unexpected native depth worker.");
    const probe = async () => (await run(tmp, [root, "--check"], { timeout: 90000 })).stdout.trim();
    const digest = await probe();
    if (!/^[a-f0-9]{64}$/.test(digest) || digest !== (await probe()))
      throw Error("Native depth did not reproduce the test field. The installed helper is unchanged.");
    const sha256 = createHash("sha256")
      .update(await fs.readFile(tmp))
      .digest("hex");
    await fs.rename(tmp, dest);
    return { installed: dest, ...info, digest, sha256 };
  } finally {
    await fs.rm(tmp, { force: true });
    await fs.rmdir(work);
  }
}
