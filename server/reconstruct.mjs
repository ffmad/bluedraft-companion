// Companion owns capture orchestration. Geometry, pose recovery, matching and
// alignment stay in BlueDraft. No web provider, shell commands, or model downloads.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import os from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import { exportVideoScene, alignVideoReference, playbackTrack, referenceFrame } from "./video-scene.mjs";
import { selectSurveyKeyframes } from "./survey-views.mjs";
import { withShape } from "./shape-local.mjs";
import { LocalDepth, metalConfig } from "./depth-local.mjs";
const exec = promisify(execFile);
const worker = new LocalDepth();
const estimator = fileURLToPath(new URL("./offline_depth.py", import.meta.url));
function problem(kind) {
  return Object.assign(Error("Capture could not be reconstructed"), { captureProblem: kind });
}
export async function depthWeights() {
  if (process.env.BLUEDRAFT_DEPTH === "off") return null;
  if (process.env.BLUEDRAFT_DEPTH_DIR) return path.resolve(process.env.BLUEDRAFT_DEPTH_DIR);
  const hub =
    process.env.HF_HUB_CACHE ||
    path.join(process.env.HF_HOME || path.join(os.homedir(), ".cache", "huggingface"), "hub");
  const root = path.join(hub, "models--depth-anything--Depth-Anything-V2-Small-hf", "snapshots");
  for (const id of (await fs.readdir(root).catch(() => [])).sort().reverse()) {
    if (!/^[a-f0-9]{40}$/.test(id)) continue;
    const dir = path.join(root, id);
    if (
      await fs.stat(path.join(dir, "model.safetensors")).then(
        (s) => s.isFile(),
        () => false,
      )
    )
      return dir;
  }
  return null;
}
export async function warmCapture() {
  return predict([]).catch(() => "failed");
}
async function predict(pairs, report, key = "depthBackend") {
  const model = await depthWeights();
  if (!model) return "unavailable";
  const python = process.env.BLUEDRAFT_DEPTH_PYTHON;
  const args = python
    ? []
    : [
        "run",
        "--offline",
        "--no-project",
        "--no-config",
        "--python",
        "3.12",
        "--with",
        "torch==2.15.0",
        "--with",
        "transformers==5.27.0",
        "--with",
        "pillow",
        "--with",
        "numpy",
        "python",
      ];
  try {
    const version = await Promise.all(
      ["model.safetensors", "config.json", estimator].map(async (file) => {
        const stat = await fs.stat(path.resolve(model, file));
        return [stat.ino, stat.size, stat.mtimeMs];
      }),
    );
    const versionKey = JSON.stringify([model, python, version, process.env.BLUEDRAFT_DEPTH_DEVICE, process.env.BLUEDRAFT_DEPTH_DIRECT]);
    const metal = await metalConfig(model, versionKey);
    const fallback = {
      command: python || "uv",
      args: [...args, "-I", estimator, model, "--worker"],
      version: versionKey,
      env: {
        ...process.env,
        UV_OFFLINE: "1",
        UV_PYTHON_DOWNLOADS: "never",
        HF_HUB_OFFLINE: "1",
        HF_HUB_DISABLE_TELEMETRY: "1",
        TRANSFORMERS_OFFLINE: "1",
      },
    };
    const backend = await worker.run(
      { metal, python: fallback, requireMetal: process.env.BLUEDRAFT_DEPTH === "metal" },
      pairs.map(pair => pair.map(file => path.resolve(file))),
    );
    if (report && backend) report[key] = backend;
    return backend ? "local" : "failed";
  } catch (error) {
    if (error?.code === "ENOSPC" || error?.code === "EDQUOT") throw error;
    return "failed";
  }
}
async function engine(args, kind) {
  try {
    const { stdout } = await exec(process.env.BLUEDRAFT_BIN || "bluedraft", ["spatial", ...args], {
      timeout: 180000,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (args[0] === "shape-input") return JSON.parse(stdout).prepared;
  } catch (err) {
    if (/no space left on device|disk quota exceeded|\bENOSPC\b/i.test(err.stderr || ""))
      throw problem("storage");
    // The second depth field is optional. Retry older CLIs only on a
    // flag parse error, before any output files have been created.
    const si = args.indexOf("--side-depth");
    if (si >= 0 && /unexpected argument ['"]--side-depth|unrecognized (?:option|argument).*--side-depth/i.test(err.stderr || ""))
      return engine([...args.slice(0, si), ...args.slice(si + 2)], kind);
    if (args.includes("--surface") && /unexpected argument ['"]--surface|unrecognized (?:option|argument).*--surface/i.test(err.stderr || ""))
      return false;
    if (args.includes("--object") && /unexpected argument ['"]--object|unrecognized (?:option|argument).*--object/i.test(err.stderr || ""))
      throw problem("engine");
    throw problem(err.code === "ENOENT" || err.stderr?.includes("unrecognized subcommand") ? "engine" : kind);
  }
  return true;
}
function keyframe(dir, file, sub) {
  if (!file) return null;
  if (typeof file !== "string" || !file.startsWith(sub + "/") || !/^kf_\d+\.png$/.test(file.slice(sub.length + 1)))
    throw problem("video");
  return path.join(dir, file);
}
// Registration quality and depth agreement are different measurements. A
// tracked frame can still be a very poor choice for fitting dense depth.
export function rankReferences(probes) {
  const score = (probe) => {
    const fit = probe.report.alignment;
    if (!fit || !(fit.support > 0) || !(fit.median_relative_error >= 0)) return -Infinity;
    const { score, margin, automatic } = probe.report.match || {};
    const boost = automatic ? 5 * (score + margin) : 1;
    return (boost * Math.sqrt(fit.support)) / (fit.median_relative_error + 0.03);
  };
  return probes.filter((p) => Number.isFinite(score(p))).sort((a, b) => score(b) - score(a));
}
async function surveyReference(dir, data, object, focus, result) {
  const { selected: picks, problem: refused } = selectSurveyKeyframes(data);
  if (refused) throw problem(refused);
  const fallback = referenceFrame(data.frames);
  if (!picks.length) return { frame: fallback };
  const tmp = await fs.mkdtemp(path.join(dir, ".align-"));
  try {
    const pairs = picks.map((f) => [
      keyframe(dir, f.rgb_file, "keyframes"),
      path.join(tmp, "kf_" + String(f.frame_index).padStart(4, "0") + ".dpt"),
    ]);
    if (object) pairs.push([object, path.join(tmp, "obj.dpt")]);
    const depth = await predict(pairs, result);
    if (depth !== "local") return { frame: fallback, depth };
    let fusion;
    if (picks.length >= 2) {
      const output = path.join(tmp, "fusion.json");
      const args = ["fuse-depth", path.join(dir, "video.json"), "--fields", tmp, "--out", output];
      // Earlier CLIs can still deliver the point cloud. A failed depth fit
      // or surface refusal must never be retried with weaker settings.
      if (!await engine([...args, "--surface", path.join(dir, "survey.glb")], "video"))
        await engine(args, "video");
      fusion = JSON.parse(await fs.readFile(output, "utf8"));
    }
    const alignments = new Map(fusion?.alignments?.map(fit => [fit.frame_index, fit]));
    const probes = [];
    for (const [i, frame] of picks.entries()) {
      const [rgb, estimate] = pairs[i];
      // Dense calibration is already available from one native pass. A detail
      // photograph still needs a registration against each candidate.
      if (!object && Array.isArray(fusion?.alignments)) {
        probes.push({ frame, estimate, report: { alignment: alignments.get(frame.frame_index) } });
        continue;
      }
      const out = path.join(tmp, "result-" + i);
      const args = [
        "photo", "--out", out, "--room", rgb, "--room-depth", estimate,
        "--fov", String(data.intrinsics.max_dim_fov_deg),
      ];
      if (frame.depth_file) args.push("--sparse-depth", keyframe(dir, frame.depth_file, "depth"));
      if (object) args.push(object, ...(focus ? ["--focus", focus.join(",")] : []));
      await engine(args, "subject");
      const report = JSON.parse(await fs.readFile(path.join(out, "photo.json"), "utf8"));
      probes.push({ frame, report, estimate });
      await fs.rm(out, { recursive: true, force: true });
    }
    const preferredFrame = picks.includes(fallback) ? fallback : referenceFrame(picks);
    const preferred = probes.find(p => p.frame === preferredFrame);
    const winner = rankReferences(probes)[0] || preferred || probes[0];
    await fs.rename(winner.estimate, path.join(dir, "room.dpt"));
    if (object) await fs.rename(path.join(tmp, "obj.dpt"), path.join(dir, "object.dpt"));
    return {
      frame: winner.frame,
      depth,
      fusion,
      probes: probes.map((p) => ({
        frame: p.frame.frame_index,
        alignment: p.report.alignment ?? null,
        matched: p.report.match?.automatic ?? false,
      })),
    };
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
// A walkthrough from an older CLI is never evidence of an object scan.
// Only copy the summary, never source paths, camera records or diagnostics.
async function objectSummary(dir, object, metrics) {
  const { frames_decoded, frames_pnp, recovery } = metrics ?? {};
  if (object?.status === "rejected") {
    const reasons = ["unclear_subject", "insufficient_motion", "unstable_tracking", "inconsistent_views", "no_surface"];
    throw problem(reasons.includes(object.reason) ? object.reason : "object_video");
  }
  if (object?.status !== "ok") throw problem("engine");
  const { status, mode, frames, triangles, vertices, coverage, depth_coverage, scale, recovered_frames, elapsed_ms } = object;
  const count = (n) => Number.isSafeInteger(n) && n >= 0;
  const ratio = (n) => Number.isFinite(n) && n >= 0 && n <= 1;
  if (!["orbit", "turntable", "uncertain"].includes(mode) || scale !== "relative" ||
      !Array.isArray(frames) || frames.length < 2 || !frames.every(count) || new Set(frames).size !== frames.length ||
      !count(triangles) || !triangles || !count(vertices) || vertices < 3 || !count(recovered_frames) ||
      !ratio(coverage) || !Number.isFinite(elapsed_ms) || elapsed_ms < 0)
    throw problem("engine");
  const mesh = await fs.lstat(path.join(dir, "object.glb")).catch(() => null);
  if (!mesh?.isFile() || mesh.nlink !== 1 || mesh.size < 20) throw problem("engine");
  const { next_view, span_deg, check_iou, preview_direction } = object;
  const direction = (v) => {
    if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) return null;
    const length = Math.hypot(...v);
    return Number.isFinite(length) && length > 1e-8 ? v.map(n => n / length) : null;
  };
  const preview = direction(preview_direction);
  const suggestion = direction(object.suggested_direction);
  // Surface unresolved disagreement only. An earlier failed attempt can
  // be followed by a valid merge. Raw recovery details stay private.
  const conflict = mode === "orbit" && recovery?.merged === 0 &&
    Array.isArray(recovery.rejected) && recovery.rejected.some(reason =>
      ["rotation_disagreement", "position_disagreement", "landmark_disagreement"].includes(reason));
  // Registration includes fallback poses. Only anchors and poses solved
  // from image observations count here. Recovery is a subset of that count.
  const knownLength = count(frames_decoded) && frames_decoded >= recovered_frames &&
    frames.every(i => i < frames_decoded);
  const knownSolved = knownLength && count(frames_pnp) && frames_pnp <= frames_decoded &&
    frames_pnp >= Math.max(recovered_frames, frames.length);
  return {
    status, mode, frames, triangles, vertices, coverage, scale, recovered_frames, elapsed_ms,
    ...(knownLength ? { frames_decoded } : {}),
    ...(knownSolved ? { solved_frames: frames_pnp } : {}),
    ...(conflict ? { alignment_warning: true } : {}),
    ...(preview ? { preview_direction: preview } : {}),
    ...(suggestion ? { suggested_direction: suggestion } : {}),
    ...(object.focal_refined === true ? { focal_refined: true } : {}),
    ...(object.radial_exterior === true ? { radial_exterior: true, inferred_recess: object.inferred_recess === true } : {}),
    ...(ratio(depth_coverage) ? { depth_coverage } : {}),
    ...(Number.isFinite(span_deg) && span_deg >= 0 && span_deg <= 180 ? { span_deg } : {}),
    ...(ratio(check_iou) ? { check_iou } : {}),
    ...(["higher_angle", "opposite_side", "underside"].includes(next_view) ? { next_view } : {}),
  };
}
export async function runCapture({ dir, primary, detail, side, options }) {
  const start = performance.now();
  const { kind, widthMm, seed, detailSeed, placement, thickness } = options;
  const read = async (file) => JSON.parse(await fs.readFile(path.join(dir, file), "utf8"));
  const result = { kind, options, created: Date.now(), scope: "local" };
  let room = kind === "room" ? primary : null;
  let sparse, fov, survey;
  const objectVideo = kind === "object-video";
  if (kind === "video" || objectVideo) {
    // Fit the sample clock to the native solver's bounded decode budget.
    let length = 0;
    try {
      const probe = await exec(
        "ffprobe",
        [
          "-v",
          "error",
          "-protocol_whitelist",
          "file,pipe",
          "-select_streams",
          "v:0",
          "-show_entries",
          "format=duration",
          "-of",
          "default=noprint_wrappers=1:nokey=1",
          primary,
        ],
        { timeout: 12000 },
      );
      length = Number(probe.stdout.trim());
    } catch {
      throw problem(objectVideo ? "object_video" : "video");
    }
    if (length > 120.5) throw problem(objectVideo ? "clip_length" : "video");
    const fps = Number.isFinite(length) && length > 29.6 ? (356 / length).toFixed(3) : "12";
    const args = ["reconstruct-video", primary, "--out", dir, "--fps", fps];
    if (objectVideo) {
      args.push("--object");
      if (seed) args.push("--object-seed", seed.join(","));
    }
    await engine(args, objectVideo ? "object_video" : "video");
    if (objectVideo) {
      const data = await read("video.json").catch(() => null);
      result.objectVideo = await objectSummary(dir, data?.object, data?.metrics);
    }
  }
  if (kind === "video") {
    const data = await read("video.json");
    survey = data;
    if (!data.points?.length || data.frames.length < 2) throw problem("video");
    const { frame, depth, probes, fusion } = await surveyReference(dir, data, detail, detailSeed, result);
    result.depth = depth;
    const { primaryFrame } = await exportVideoScene(dir, data, frame.frame_index, fusion?.points);
    const { intrinsics, metrics, scale, warnings } = data;
    result.video = {
      primaryFrame,
      metrics,
      scale,
      intrinsics,
      probes,
      blueprint: Boolean(data.blueprint_file),
      mesh: fusion?.surface?.status === "ok" ? {
        triangles: fusion.surface.triangles,
        keyframes: fusion.surface.keyframes,
        layers: fusion.surface.layers,
        scale: fusion.surface.scale,
      } : undefined,
      meshRefusal: fusion?.surface?.status === "rejected" ? fusion.surface.reason : undefined,
      estimatedPoints: fusion?.points?.length || 0,
      agreeingFrames: fusion?.accepted_frames || [],
      fallbackCount: data.frames.filter(
        (f) => f.pose_source.includes("fallback") && !f.pose_source.includes("interpolat"),
      ).length,
      warnings: [
        ...new Set(
          (warnings || []).map((line) =>
            line.split(":")[0].replace(/^keyframe_\d+_unregistered$/, "unregistered_keyframes"),
          ),
        ),
      ],
    };
    if (frame?.rgb_file) {
      room = keyframe(dir, frame.rgb_file, "keyframes");
      sparse = keyframe(dir, frame.depth_file, "depth");
      fov = intrinsics.max_dim_fov_deg;
      result.video.referenceMs = frame.time_ms;
    }
  }
  const object = kind === "object" ? primary : objectVideo ? undefined : detail;
  const focus = kind === "object" ? seed : detailSeed;
  if (room || object) {
    const pairs = [];
    const args = ["photo", "--out", dir];
    if (object) {
      args.push(object);
      pairs.push([object, path.join(dir, "object.dpt")]);
      if (side) args.push("--side", side);
      if (focus) args.push("--focus", focus.join(","));
      if (widthMm) args.push("--width-mm", String(widthMm));
      if (thickness) args.push("--thickness", String(thickness));
      if (placement && room) args.push("--place", placement.join(","));
    }
    if (room) {
      args.push("--room", room);
      if (fov) args.push("--fov", String(fov));
      pairs.push([room, path.join(dir, "room.dpt")]);
    }
    try {
      result.depth ??= await predict(pairs, result);
      if (result.depth === "local") {
        for (const [, file] of pairs) args.push("--" + path.basename(file, ".dpt") + "-depth", file);
        if (sparse) args.push("--sparse-depth", sparse);
        if (side && object) {
          // A bad profile must never invalidate a good primary estimate.
          const field = path.join(dir, "side.dpt");
          pairs.push([side, field]);
          if (await predict([[side, field]], result, "sideDepthBackend") === "local") args.push("--side-depth", field);
        }
      }
      if (kind === "object" && object && !side && process.env.BLUEDRAFT_SHAPE_HELPER) {
        const depth = result.depth === "local" ? path.join(dir, "object.dpt") : undefined;
        await withShape({ dir, image: object, focus, depth, engine, report: result },
          prior => engine(prior ? [...args, "--shape-prior", prior] : args, "subject"));
      } else {
        await engine(args, "subject");
      }
    } finally {
      for (const [, file] of pairs) await fs.unlink(file).catch(() => {});
    }
    result.photo = await read("photo.json");
    if (room && kind === "video") {
      await fs.copyFile(room, path.join(dir, "reference.png"));
      result.video.combined = await alignVideoReference(dir, survey, result.video.primaryFrame, result.photo);
    }
  }
  if (result.video?.mesh) {
    const track = playbackTrack(survey, result.video, result.photo);
    await fs.writeFile(path.join(dir, "track.json"), JSON.stringify(track), { mode: 0o600, flag: "wx" });
    result.video.track = true;
  }
  result.elapsedMs = Math.round(performance.now() - start);
  await fs.writeFile(path.join(dir, "scene.json"), JSON.stringify({ schema: 1, ...result }, null, 2), {
    mode: 0o600,
    flag: "wx",
  });
  return result;
}
