// Explicitly prepared, local-only film sources. A browser may replay a pinned
// native build. It cannot register files, choose commands or supply build flags.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { nativeOutput } from "./verified-model.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const key = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const hash = /^[a-f0-9]{64}$/;
const root = () => process.env.BLUEDRAFT_FILMS_DIR || path.join(os.homedir(), ".bluedraft", "creation");
const error = (status, message) => Object.assign(Error(message), { status });
const variantKey = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,19}$/u;
const swatchColor = /^#[a-fA-F\d]{6}$/;
function sourcePaths(dir, id, variant = "") {
  if (!key.test(id) || (variant && !variantKey.test(variant)))
    throw error(400, "Invalid project or variant identifier.");
  const prefix = digest(id);
  return {
    index: path.join(dir, prefix + (variant ? "." + digest(variant) : "") + ".json"),
    source: (sha) => path.join(dir, sha + ".bdproject"),
    model: (sha) => path.join(dir, sha + ".glb"),
  };
}
async function readFile(file, max) {
  const s = await fs.lstat(file);
  if (!s.isFile() || s.size > max) throw error(422, "Invalid local film source.");
  return fs.readFile(file);
}
async function readSource(dir, id, variant = "") {
  const files = sourcePaths(dir, id, variant);
  const meta = JSON.parse((await readFile(files.index, 2048)).toString());
  if (meta.id !== id || !hash.test(meta.sha) || !hash.test(meta.revision))
    throw error(422, "Prepare the film again.");
  if (variant) {
    const { meta: base } = await readSource(dir, id);
    if (
      meta.parent !== base.revision ||
      meta.variant !== variant ||
      !swatchColor.test(meta.swatch) ||
      !hash.test(meta.model)
    )
      throw error(409, "This variant belongs to a different source. Prepare it again.");
  }
  return { meta, file: files.source(meta.sha) };
}

// Each variant has a separate index. Concurrent CLI preparations cannot clobber
// sibling choices. Replacing the base automatically retires unrelated variants.
async function listVariants(dir, id, revision) {
  const prefix = digest(id) + ".";
  const names = (await fs.readdir(dir)).filter((s) => s.startsWith(prefix) && s.endsWith(".json"));
  const variants = await Promise.all(
    names.map(async (name) => {
      try {
        const {
          id: project,
          parent,
          variant,
          model,
          swatch,
          preview,
          revision: rev,
        } = JSON.parse((await readFile(path.join(dir, name), 2048)).toString());
        if (
          project === id &&
          parent === revision &&
          variantKey.test(variant) &&
          hash.test(model) &&
          hash.test(rev) &&
          swatchColor.test(swatch) &&
          name === path.basename(sourcePaths(dir, id, variant).index)
        )
          return { variant, swatch, revision: rev, preview: !!preview, model };
      } catch {
        /* One unavailable option must never hide the default. */
      }
    }),
  );
  return variants.filter(Boolean).sort((a, b) => a.variant.localeCompare(b.variant));
}

// Keep every native build in a dedicated process group on POSIX. Cancel
// only that group and wait for the pipes to close before deleting its work.
export async function runTool(binary, args, cwd, signal, env) {
  if (signal?.aborted) throw error(499, "Build canceled.");
  const group = process.platform !== "win32";
  const child = spawn(binary, args, { cwd, env, detached: group, stdio: ["ignore", "pipe", "pipe"] });
  let failure;
  function stop(cause) {
    if (failure) return;
    failure = cause;
    if (!child.pid) return;
    if (group) {
      try {
        process.kill(-child.pid, "SIGKILL");
        return;
      } catch (e) {
        if (e.code === "ESRCH") return;
      }
    }
    child.kill("SIGKILL");
  }
  const cancel = () => stop(error(499, "Build canceled."));
  const timeout = setTimeout(() => stop(error(504, "Native build timed out.")), 90000);
  function collect(stream) {
    let count = 0;
    const chunks = [];
    stream.on("data", (part) => {
      count += part.length;
      if (count > 8 * 1024 * 1024) stop(error(422, "Native tool output exceeded the limit."));
      else chunks.push(part);
    });
    return () => Buffer.concat(chunks).toString();
  }
  const stdout = collect(child.stdout),
    stderr = collect(child.stderr);
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const code = await new Promise((resolve) => {
      child.once("error", (e) => {
        failure ??=
          e.code === "ENOENT"
            ? error(503, "Required tool unavailable: " + path.basename(binary))
            : error(503, "Could not launch the build tool.");
      });
      child.once("close", resolve);
    });
    if (failure) throw failure;
    if (code === 0) {
      try {
        return JSON.parse(stdout());
      } catch {
        /* Report invalid tool output as a failed check. */
      }
    }
    throw Object.assign(error(422, "Native check failed. Review the source with the Bluedraft CLI."), {
      detail: stderr().trim().slice(-1000) || "No valid build result.",
    });
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", cancel);
  }
}

export function validateSource(info) {
  if (
    info?.format !== "bluedraft.project" ||
    info.version !== 1 ||
    !hash.test(info.revision) ||
    !/^\w[\w.-]*\.bp\.toml$/.test(info.root) ||
    !Array.isArray(info.files) ||
    !info.files.some((f) => f?.path === info.root)
  )
    throw error(422, "Expected a portable BlueDraft source project.");
  for (const file of info.files) {
    const name = file?.path;
    if (
      typeof name !== "string" ||
      /[\\:\u0000-\u001f]/.test(name) ||
      name.split("/").some((token) => !token) ||
      !/\.(?:bp\.toml|sculta|json|png|jpe?g|webp|svg|exr|hdr)$/i.test(name) ||
      /(?:^|\/)(?:\.\.?|\.bluedraft_cache\.json|build-report\.json|verify_\w+\.json|dfm_report\.json)(?:\/|$)/i.test(
        name,
      )
    ) {
      throw error(422, "Include only blueprints, native geometry sources and material inputs in a creation project.");
    }
  }
}

export function verifyBuild(report, files) {
  const model = nativeOutput(report, files);
  if (
    !model ||
    report.cached_stages !== 0 ||
    !Array.isArray(report.stages) ||
    report.stages.some((s) => s.status === "cached") ||
    !report.stages.some((s) => /^(?:sculta|layout)(?:$|:)/.test(s.stage) && s.status === "rebuilt") ||
    !report.stages.some((s) => s.output === model && s.status === "rebuilt")
  ) {
    throw error(422, "This run did not produce a fresh native model.");
  }
  return model;
}

async function nativeBuild({ bytes, revision, signal, job = {}, tool = runTool, preview = false }) {
  const launch = performance.now();
  const bd = process.env.BLUEDRAFT_BIN || "bluedraft";
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bd-film-"));
  const cwd = path.join(dir, "work");
  // launchd starts the local server with a minimal search path. Retain
  // explicit installations and match the CLI locations used by Doctor.
  const env = {
    ...process.env,
    PATH: [
      ...(process.env.PATH || "").split(path.delimiter),
      path.join(os.homedir(), ".local", "bin"),
      path.join(os.homedir(), ".cargo", "bin"),
      path.dirname(process.execPath),
      "/opt/homebrew/bin",
      "/usr/local/bin",
    ]
      .filter((d) => path.isAbsolute(d))
      .join(path.delimiter),
  };
  delete env.BLUEDRAFT_GEOMETRY_CACHE;
  const run = (args, wd = cwd) => {
    signal?.throwIfAborted();
    return tool(bd, args, wd, signal, env);
  };
  try {
    job.stage = () => "unpack";
    const pkg = path.join(dir, "source.bdproject");
    await fs.writeFile(pkg, bytes, { flag: "wx", mode: 0o600 });
    const src = await run(["project", "unpack", pkg, "--out", cwd], dir);
    validateSource(src);
    if (revision && revision !== src.revision) throw error(409, "Source revision changed. Prepare it again.");
    const spec = src.root,
      stem = spec.slice(0, -8);
    job.stage = () => "preflight";
    const args = ["build", spec, "--native-only", "--json"];
    const check = await run([...args, "--preflight", "--strict"]);
    if (
      check.passed !== true ||
      check.native_only !== true ||
      !check.geometry?.length ||
      check.geometry.some((g) => !["sculta", "layout"].includes(g.kind))
    )
      throw error(422, "A native Sculta or layout source is required.");
    // Progress comes from the files this run has actually produced, never a timer.
    const milestones = [
      ["verify_tex.json", "validate"],
      [stem + "_animated.glb", "verify"],
      [stem + "_baked.glb", "animate"],
      ["verify_geo.json", "bake"],
      [stem + "_raw.glb", "geometry"],
      [stem + "_root.glb", "assemble"],
      ["blueprint.json", "shape"],
    ];
    job.stage = () => milestones.find(([name]) => existsSync(path.join(cwd, name)))?.[1] || "solve";
    // Only expose numeric plan geometry from this run, never user text or files.
    let outlines;
    job.outlines = async () => {
      if (!outlines) {
        const file = await readFile(path.join(cwd, "blueprint.json"), 8 * 1024 * 1024);
        outlines = JSON.parse(file.toString())
          .parts?.slice(0, 160)
          .map((part) => [
            ...part.pos,
            ...part.size,
            part.shape === "cylinder" ? 1 : 0,
            part.corner_radius ?? 0,
            ...(part.rot_deg ?? [0, 0, 0]),
            /^#[0-9a-f]{6}$/i.test(part.color) ? parseInt(part.color.slice(1), 16) : 0x17253a,
          ])
          .filter((row) => row.length === 12 && row.every(Number.isFinite));
      }
      return outlines;
    };
    // The verified raw mesh is a disposable preview while textures bake.
    // It is never eligible as a finished model or substituted for a failed run.
    job.study = async () => {
      const geo = JSON.parse((await readFile(path.join(cwd, "verify_geo.json"), 16 * 1024 * 1024)).toString());
      if (!geo.passed || geo.p0_count !== 0) return;
      const data = await readFile(path.join(cwd, stem + "_raw.glb"), 24 * 1024 * 1024);
      if (data.toString("ascii", 0, 4) !== "glTF" || data.readUInt32LE(8) !== data.length) return;
      if (geo.glb_sha256 && geo.glb_sha256 !== digest(data)) return;
      return data;
    };
    const report = await run([...args, "--force", ...(preview ? [] : ["--strict"])]);
    signal?.throwIfAborted();
    const name = verifyBuild(report, await fs.readdir(cwd));
    job.stage = () => "validate";
    const checks = {};
    const gates = [
      ["verify_geo", "verify_geo.json"],
      ["dfm", "dfm_report.json"],
      ["verify_tex", "verify_tex.json"],
    ];
    const file = path.join(cwd, name);
    const [model, validation] = await Promise.all([
      readFile(file, 256 * 1024 * 1024),
      tool(process.env.GLTF_VALIDATOR_BIN || "gltf_validator", ["-o", "-m", name], cwd, signal, env),
    ]);
    if (validation.issues?.numErrors !== 0) throw error(422, "The glTF validation failed.");
    const sha = digest(model);
    for (const [gate, reportName] of gates) {
      const stage = report.stages.find((s) => s.stage === gate);
      if (!stage && gate === "verify_tex" && !report.stages.some((s) => s.stage === "bake")) continue;
      if (stage?.status !== "rebuilt") throw error(422, "Missing native proof: " + gate);
      const data = JSON.parse((await readFile(path.join(cwd, reportName), 16 * 1024 * 1024)).toString());
      if (
        !data.passed ||
        data.p0_count !== 0 ||
        (!preview && data.p1_count !== 0) ||
        (gate === "verify_tex" && data.glb_sha256 !== sha)
      )
        throw error(422, "The native checks failed: " + gate);
      checks[gate] = { p0: data.p0_count, p1: data.p1_count };
      if (gate === "verify_geo") {
        checks[gate].meshes = data.mesh_count;
        checks[gate].closed = data.watertight_meshes;
        checks[gate].sweeps = data.sweep_checks?.filter((s) => s.passed).length ?? 0;
      }
    }
    const receipt = {
      revision: src.revision,
      source: digest(bytes),
      sha,
      preview,
      elapsed: Math.round(performance.now() - launch),
      compute: report.total_duration_ms,
      cached: report.cached_stages,
      checks,
      gltf: { errors: validation.issues.numErrors, warnings: validation.issues.numWarnings },
      stages: report.stages.map((s) => [
        s.stage
          .split(":")[0]
          .replace(/[^a-z_]/g, "")
          .slice(0, 24),
        s.duration_ms,
      ]),
    };
    return { receipt, model };
  } finally {
    job.stage = () => "complete";
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** CLI-only trust boundary. Validate an immutable copy before recording consent. */
export async function prepareFilm(
  id,
  input,
  { dir = root(), replace = false, preview = false, variant = "", swatch, build = nativeBuild } = {},
) {
  const files = sourcePaths(dir, id, variant);
  if ((variant && !swatchColor.test(swatch)) || (!variant && swatch !== undefined))
    throw Error('Specify --variant NAME with --swatch "#RRGGBB".');
  const parent = variant ? (await readSource(dir, id)).meta.revision : undefined;
  const bytes = await readFile(path.resolve(input), 128 * 1024 * 1024);
  const sha = digest(bytes);
  if (!replace && existsSync(files.index)) {
    const { meta: old } = await readSource(dir, id, variant);
    if (old.sha !== sha || old.preview !== preview || old.swatch !== swatch)
      throw Error("A different source is already pinned. Use --replace to change it.");
  }
  const { receipt, model } = await build({ bytes, preview });
  if (!model?.length || digest(model) !== receipt.sha) throw Error("Invalid prepared model.");
  const meta = { id, sha, revision: receipt.revision, preview, model: receipt.sha };
  if (variant) Object.assign(meta, { variant, swatch, parent });
  await fs.mkdir(dir, { mode: 0o700, recursive: true });
  const part = path.join(dir, randomUUID());
  try {
    await fs.writeFile(part, bytes, { mode: 0o600, flag: "wx" });
    await fs.rename(part, files.source(sha));
    // The poster and saved playback must use the same approved source as
    // Rebuild, even when the active workspace contains an older model.
    await fs.writeFile(part, model, { mode: 0o600, flag: "wx" });
    await fs.rename(part, files.model(meta.model));
    await fs.writeFile(part, JSON.stringify(meta), { mode: 0o600, flag: "wx" });
    if (replace) await fs.rename(part, files.index);
    else {
      try {
        await fs.link(part, files.index);
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
        const { meta: existing } = await readSource(dir, id, variant);
        if (
          existing.sha !== sha ||
          existing.preview !== preview ||
          existing.swatch !== swatch ||
          existing.revision !== receipt.revision
        )
          throw Error("A different source is already pinned. Use --replace to change it.");
      }
    }
  } finally {
    await fs.rm(part, { force: true });
  }
  return receipt;
}

export function filmRoute({ dir = root(), build = nativeBuild } = {}) {
  let active = null;
  return async function serve(req, res, { id, local, json }) {
    const send = (status, data) => json(req, res, status, data);
    if (!local)
      return req.method === "GET" ? send(200, { available: false }) : send(403, { error: "Local builds only." });
    try {
      if (!["GET", "POST"].includes(req.method)) throw error(405, "Use GET or POST.");
      const query = new URLSearchParams((req.url || "").split("?")[1]);
      const variant = query.get("variant") || "";
      const { meta, file } = await readSource(dir, id, variant);
      if (req.method === "GET") {
        if (query.has("model")) {
          if (!hash.test(meta.model) || query.get("model") !== meta.model)
            return send(409, { error: "Model changed. Refresh Bluedraft." });
          const model = await readFile(sourcePaths(dir, id).model(meta.model), 256 * 1024 * 1024);
          if (digest(model) !== meta.model) return send(409, { error: "Saved model changed. Prepare it again." });
          res.writeHead(200, {
            "Content-Type": "model/gltf-binary",
            "Content-Length": model.length,
            "Cache-Control": "no-store",
          });
          return res.end(model);
        }
        const job = active?.id === id && active.variant === variant ? active : null;
        if (req.headers["x-bluedraft-action"] === "study") {
          if (req.headers["if-match"] !== meta.revision) return send(409, { error: "Source revision changed." });
          const bytes = job?.revision === meta.revision ? await job.study?.().catch(() => undefined) : null;
          if (!bytes || job !== active) {
            res.writeHead(204, { "Cache-Control": "no-store" });
            return res.end();
          }
          res.writeHead(200, {
            "Content-Type": "model/gltf-binary",
            "Content-Length": bytes.length,
            "Cache-Control": "no-store",
          });
          return res.end(bytes);
        }
        const outlines = await job?.outlines?.().catch(() => undefined);
        const variants = !variant && !job ? await listVariants(dir, id, meta.revision) : undefined;
        return send(200, {
          available: true,
          revision: meta.revision,
          preview: meta.preview,
          stage: job?.stage() ?? null,
          outlines,
          variants,
          model: meta.model,
        });
      }
      if (
        req.headers["x-bluedraft-action"] !== "rebuild" ||
        !req.headers.origin ||
        req.headers["transfer-encoding"] ||
        Number(req.headers["content-length"] || 0) !== 0
      )
        throw error(403, "A local Bluedraft action is required.");
      if (req.headers["if-match"] !== meta.revision) throw error(409, "Prepared source changed. Reopen the film.");
      if (res.destroyed) return;
      if (active) throw error(409, "A live build is already running.");
      const controller = new AbortController();
      const abort = () => {
        if (!res.writableEnded) controller.abort();
      };
      active = { id, variant, revision: meta.revision, stage: () => "unpack" };
      res.once("close", abort);
      try {
        const bytes = await readFile(file, 128 * 1024 * 1024);
        controller.signal.throwIfAborted();
        if (digest(bytes) !== meta.sha) throw error(409, "Prepared package changed. Prepare the film again.");
        const { receipt, model } = await build({
          bytes,
          revision: meta.revision,
          job: active,
          signal: controller.signal,
          preview: meta.preview,
        });
        if (!res.destroyed) {
          res.writeHead(200, {
            "Content-Type": "model/gltf-binary",
            "Content-Length": model.length,
            "Cache-Control": "no-store",
            "X-BlueDraft-Run": JSON.stringify(receipt),
          });
          res.end(model);
        }
      } finally {
        res.off("close", abort);
        active = null;
      }
    } catch (e) {
      if (res.destroyed) return;
      if (e.code === "ENOENT")
        return req.method === "GET" ? send(200, { available: false }) : send(404, { error: "No prepared source." });
      return send(e.status || 500, { error: e.status ? e.message : "Could not complete the local build." });
    }
  };
}
