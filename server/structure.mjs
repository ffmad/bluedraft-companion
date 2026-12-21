// Optional, owner-only first builds. No implicit training on capture or
// export. A separate command is needed to show the Brain a second view.
import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { runCapture, depthWeights } from "./reconstruct.mjs";
import { defaultDepthHelper } from "./depth-local.mjs";
import { isolateContrast } from "./structure-matte.mjs";
import { estimate } from "./structure-field.mjs";
import { proposeGaps } from "./structure-gaps.mjs";
import { lateralOverlap } from "./structure-evidence.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const local = createRequire(import.meta.url);
let decoder;
export function sharp(...args) {
  if (!decoder) {
    try {
      decoder = local("sharp");
    } catch {
      const pipeline = createRequire(local.resolve("@gltf-transform/functions"));
      decoder = createRequire(pipeline.resolve("ndarray-pixels"))("sharp");
    }
  }
  return decoder(...args);
}
async function stamp(file) {
  const s = await fs.stat(file, { bigint: true }).catch(() => null);
  return s && s.isFile() ? [s.dev, s.ino, s.size, s.mtimeNs].map(String) : null;
}
async function revision(depthHelper) {
  const bin = process.env.BLUEDRAFT_BIN || "bluedraft";
  const dirs = bin.includes("/") ? [""] : (process.env.PATH || "").split(path.delimiter);
  let binary;
  for (const dir of dirs) {
    const name = path.resolve(dir, bin);
    if (
      await fs.access(name, 1).then(
        () => true,
        () => false,
      )
    ) {
      binary = await stamp(name);
      break;
    }
  }
  if (!binary) throw Error("No local BlueDraft engine");
  const model = await depthWeights();
  const weights = model
    ? await Promise.all(["model.safetensors", "config.json"].map((f) => stamp(path.join(model, f))))
    : [];
  return sha(
    JSON.stringify([
      "sections-v3",
      binary,
      weights,
      await stamp(depthHelper || process.env.BLUEDRAFT_DEPTH_HELPER || defaultDepthHelper()),
    ]),
  );
}
async function readPhoto(memory, file, generate) {
  const bytes = await fs.readFile(file);
  const img = sharp(bytes, { failOn: "warning" });
  const { width, height, orientation, hasAlpha, pages } = await img.metadata();
  if (!(width > 0 && height > 0 && width * height <= 24e6) || hasAlpha || orientation > 1 || pages > 1)
    return { view: { usable: false, reason: "explicit_or_oriented" } };
  const reduced = await img
    .clone()
    .resize(96, 96, { fit: "fill" })
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer();
  const digest = sha(bytes);
  let view = memory.observe(reduced, width, height, digest);
  if ((!generate && view.usable) || Math.max(width, height) > 512) return { view };
  const rgb = await img.clone().removeAlpha().toColourspace("srgb").raw().toBuffer();
  const recovered = !view.usable && isolateContrast(rgb, width, height);
  if (recovered) view = memory.observe(reduced, width, height, digest, recovered.small);
  if (!generate || !view.usable) return { view };
  const gap = recovered || proposeGaps(rgb, width, height);
  if (!gap) return { view };
  const cutout = await sharp(rgb, { raw: { width, height, channels: 3 } })
    .joinChannel(Buffer.from(gap.mask), { raw: { width, height, channels: 1 } })
    .png({ compressionLevel: 1 })
    .toBuffer();
  return { view, cutout, confidence: gap.confidence, evidence: gap.evidence };
}

export async function structureSession(brain, project, { depthHelper } = {}) {
  const memory = brain.structures;
  const build = await revision(depthHelper);
  const compact = await promisify(execFile)(
    process.env.BLUEDRAFT_BIN || "bluedraft",
    ["spatial", "photo", "--help"],
    { timeout: 3000 },
  ).then(
    ({ stdout }) => stdout.includes("BDP1"),
    () => false,
  );
  const scope = (result) => ({
    ...project,
    solver: sha(JSON.stringify([build, result.depth, result.depthBackend])),
  });
  const observe = (file, generate = false) => readPhoto(memory, file, generate);
  const hook =
    ({ learned = true, feedback = true, requireProvenance = false, gaps = true, rules = false } = {}) =>
    async (file) => {
      const { view, cutout, confidence, evidence } = await observe(file, gaps);
      return (result) => {
        const proposal = memory.plan(scope(result), view, {
          cut: !!cutout,
          learned,
          feedback,
          rules,
          separated: compact,
          requireProvenance,
        });
        const {
          cut,
          scale,
          profile,
          operation,
          reason,
          withheld = [],
          matches = [],
          sources = [],
        } = proposal;
        // Private neighbor keys, images and sketches never enter a capture.
        const receipt = {
          schema: 1,
          provenance: "inferred",
          operation,
          scale,
          reason: reason || view.reason,
          candidates: matches.length,
          support: sources.length,
          cut,
          withheld: withheld.map(({ operation, reason }) => ({ operation, reason })),
          ...(cut
            ? {
                gap: {
                  confidence,
                  count: evidence.gapCount,
                  contrastRecovery: evidence.contrastRecovery,
                  interior: evidence.reopenedInteriorPixels,
                  exterior: evidence.openUndercutPixels,
                },
              }
            : {}),
        };
        return {
          scale,
          cutout: cut ? cutout : undefined,
          compact:
            compact && profile
              ? Buffer.concat([
                  Buffer.from("BDP1"),
                  Buffer.from(cut ? sha(cutout) : view.digest, "hex"),
                  Buffer.from(JSON.stringify(profile)),
                ])
              : undefined,
          estimate: !compact && profile ? (raw) => estimate(raw, profile) : undefined,
          receipt,
        };
      };
    };
  const capture = async (dir, primary, options) => {
    await fs.mkdir(dir, { mode: 0o700 });
    return runCapture({
      dir,
      primary,
      options: { kind: "object" },
      structure: options ? hook(options) : undefined,
    });
  };
  async function learn(dir, primary, lateral) {
    const [a, b] = await Promise.all([observe(primary), observe(lateral)]);
    if (!a.view.usable || !b.view.usable) return { stored: false, reason: "no_outline" };
    const base = await capture(dir, primary);
    if (base.depth === "failed") return { stored: false, reason: "no_depth" };
    if (sha(await fs.readFile(primary)) !== a.view.digest) throw Error("Primary changed during build");
    const glb = sha(await fs.readFile(path.join(dir, "object.glb")));
    return memory.learn(scope(base), {
      front: a.view,
      side: b.view,
      ratio: base.photo.object.fit.depth_width_ratio,
      glb,
    });
  }
  async function review(dir, primary, lateral, sideView = "right") {
    if (!["left", "right"].includes(sideView)) throw Error("Use --side-view left or right");
    // Build once per isolated operation, without access to the side.
    // Neither trial can take credit for a change made by the other.
    await fs.mkdir(dir, { mode: 0o700 });
    const { view: front } = await observe(primary);
    if (!front.usable) return { stored: false, reason: "no_outline" };
    const base = await capture(path.join(dir, "before"), primary);
    const trials = [];
    for (const [tag, opts] of [
      ["geometry", { feedback: false, gaps: false }],
      ["cut", { feedback: false, learned: false }],
    ]) {
      const root = path.join(dir, tag);
      const result = await capture(root, primary, opts);
      if (scope(result).solver !== scope(base).solver || result.depth === "failed")
        throw Error("Depth backend changed");
      if (!result.structure) throw Error("An explicit shape helper takes priority");
      const { applied, cut, operation } = result.structure;
      if (applied || cut) trials.push({ operation: cut ? "cut" : operation, root });
    }
    if (sha(await fs.readFile(primary)) !== front.digest) throw Error("Primary changed during review");
    const { view: side } = await observe(lateral);
    if (!side.usable) return { stored: false, reason: "no_side_outline" };
    const inspect = async (root) => {
      const bytes = await fs.readFile(path.join(root, "object.glb"));
      return { glb: sha(bytes), overlap: lateralOverlap(bytes, side, sideView), sideView };
    };
    const before = await inspect(path.join(dir, "before"));
    const outcomes = [];
    for (const { operation, root } of trials) {
      const after = await inspect(root);
      outcomes.push({
        operation,
        before,
        after,
        ...memory.review(scope(base), { front, side, before, after, operation }),
      });
    }
    return { outcomes };
  }
  return {
    compact,
    hook,
    observe,
    scope,
    learn,
    review,
    capture,
    status: () =>
      Object.fromEntries(
        [["local", "metal"], ["local", "python"], ["off"], ["unavailable"]].map(([depth, depthBackend]) => [
          depthBackend || depth,
          memory.summary(scope({ depth, depthBackend })),
        ]),
      ),
    forget: () => memory.forget(project),
  };
}

export async function structureCommand(brain, args, flag) {
  const [cmd] = args;
  const get = (k) => flag(args, "--" + k) || undefined;
  const project = {
    scope: get("scope"),
    spaceProject: get("project"),
    branch: get("branch"),
    edition: get("edition"),
  };
  const required = (k) => {
    const v = get(k);
    if (!v || v.startsWith("--")) throw Error("Missing --" + k);
    return v;
  };
  required("scope");
  required("project");
  if (cmd === "forget") return { removed: brain.structures.forget(project) };
  const session = await structureSession(brain, project);
  if (cmd === "status") return session.status();
  if (!["build", "learn", "review"].includes(cmd))
    throw Error("Use structure build, learn, review, status or forget");
  const dir = path.resolve(required("out")),
    primary = path.resolve(required("front"));
  if (cmd === "build") return session.capture(dir, primary, {});
  return session[cmd](dir, primary, path.resolve(required("side")), get("side-view"));
}
