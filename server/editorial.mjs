// Thin unified multi-shot editorial assembler with content-addressed multi-stage caching,
// 48 kHz / 24-bit soundstage mixing, picture-preserving -c:v copy remuxing, A/V sync + boundary QA,
// path confinement, and crash-safe atomic revision staging (`server/revision-store.mjs`).
//
// Composes existing Companion modules without duplicating them:
//   - `server/environment-shot.mjs` + `server/environment-shot-cache.mjs` (Jolteon GPU shot rendering & frame cache)
//   - `server/sequence-reel.mjs` (Metal 3 articulated/turntable hero reels)
//   - `tools/film-qa/soundstage.mjs` + `src/stage/mix.mjs` + `src/stage/edit.mjs` (48 kHz 24-bit audio)
//   - `tools/film-qa/src/media.mjs` + `src/sound.mjs` (ffprobe/ffmpeg inspection, delivery check, PTS & A/V lag QA)
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { encoderStamp, fileHash, keyOf } from "./environment-shot-cache.mjs";
import { planShot } from "./environment-shot.mjs";
import {
  aggregateTimelineMotionQa,
  analyzeEnvironmentFramesMotion,
  isValidCoherentMotionQa,
  normalizeDeclaredHolds,
} from "./motion-qa.mjs";
import {
  buildTimelineMarkerRegistry,
  extractEnvironmentKinematicSamples,
  extractEnvironmentLocalMarkers,
  extractReelLocalMarkers,
  normalizeShotCustomMarkers,
  resolveSoundstageWithMarkers,
  validateSoundstageBindingsSyntax,
} from "./editorial-audio-markers.mjs";
import {
  isValidCoherentContinuityQa,
  planContinuousSequence,
  summarizeEnvironmentShotContinuity,
  validateEditorialContinuity,
} from "./editorial-continuity.mjs";
import {
  analyzeShotCinematography,
  isValidCoherentCinematographyQa,
  validateEditorialCinematography,
} from "./cinematography.mjs";
import { validateShotPhysics } from "./physics-motion.mjs";
import { planSequenceReelJob, renderSequenceReel, resolveProjectGlb } from "./sequence-reel.mjs";
import {
  atomicWriteJson,
  clearOrphanedLock,
  clearPendingDraftSync,
  createCandidate,
  ensureSafeSubdir,
  listRevisions,
  markCandidateFailed,
  promoteCandidate,
  readAccepted,
  recoverWorkspace,
  rollbackRevision,
  sha256File,
  withWorkspaceLock,
  writePendingDraftSync,
} from "./revision-store.mjs";
import { inspect, resolveSource, round, verifyDelivery } from "../tools/film-qa/src/media.mjs";
import { diagnose as diagnoseFilmQa, scan as scanFilmQa } from "../tools/film-qa/src/analyze.mjs";
import { compareAudio, decodeAudio, levels, soundIssues } from "../tools/film-qa/src/sound.mjs";
import { parseScene, RATE } from "../tools/film-qa/src/stage/scene.mjs";
import { pcm24, protect as protectAudio, render as renderSoundstage, statistics as audioStats } from "../tools/film-qa/src/stage/mix.mjs";
import { combine, scoreAt } from "../tools/film-qa/src/stage/edit.mjs";
import {
  applyBroadcastMastering,
  applySidechainDucking,
  fitScoreToLength,
  measureBs1770Loudness,
  validateDuckingSpec,
  validateMasteringSpec,
  validateScoreFitSpec,
} from "../tools/film-qa/src/stage/mastering.mjs";
import {
  applyPictureFinish,
  computeDeclaredFadeBlackoutWindows,
  computeDeclaredFlashWindows,
  formatSrt,
  formatVtt,
  renderStoryboardSheet,
  resolveFinishTitles,
  validateFinishSpec,
} from "./editorial-finish.mjs";
import { evaluateStageShotCinematographyFrames, preflightStageShot, renderStageShot, validateStageShotPlan } from "./stage-shot.mjs";

const exec = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const COMPANION_BIN = path.resolve(__dirname, "../bin/bluedraft-companion.mjs");

export const EDITORIAL_SCHEMA = "bluedraft.editorial.v1";
export const EDITORIAL_RESULT_SCHEMA = "bluedraft.editorial.result.v1";

const SAFE_SHOT_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const FF_COMMON = ["-hide_banner", "-nostdin", "-xerror", "-v", "error", "-protocol_whitelist", "file,pipe"];
const EXEC_LIMITS = { maxBuffer: 32 * 1024 * 1024, timeout: 600000, windowsHide: true };
const CHROME_CANDIDATES = [
  process.env.CHROME_EXE,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

const ms = (t0) => Math.round((performance.now() - t0) * 10) / 10;

export function stableStringify(value) {
  if (value === null || typeof value !== "object") {
    return value === undefined ? "null" : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => (item === undefined ? "null" : stableStringify(item))).join(",") + "]";
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(value[k])).join(",") + "}";
}

function stableHash(value) {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

export async function resolveBinaryStamp(name) {
  const hasSlash = name.includes("/") || name.includes("\\");
  const candidates = hasSlash
    ? [path.resolve(name)]
    : (process.env.PATH || "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, name));
  for (const bin of candidates) {
    try {
      const st = await fs.stat(bin);
      if (!st.isFile()) continue;
      await fs.access(bin, fs.constants.X_OK);
      const digest = await fileHash(bin);
      return keyOf([process.platform, process.arch, path.basename(bin), digest]);
    } catch {
      continue;
    }
  }
  return keyOf([process.platform, process.arch, name, "unresolved"]);
}

async function listFilesRecursive(dir) {
  const out = [];
  const walk = async (cur) => {
    const entries = await fs.readdir(cur, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) out.push(full);
    }
  };
  await walk(dir);
  return out.sort();
}

async function computeEnvironmentRuntimeStamp(includeAir = false) {
  const kernelWasm = path.join(REPO_ROOT, "src", "environment", "kernel.wasm");
  const kernelSha = await sha256File(kernelWasm);
  if (!includeAir) return { kernelSha, air: null };

  // Include ALL environment runtime shaders/modules (`src/environment/**`, `src/utils/gpu.ts`, `server/environment-*.mjs`)
  // and ALL nested surface-weather textures under `public/environment/**` recursively!
  const [srcEnvFiles, pubEnvFiles] = await Promise.all([
    listFilesRecursive(path.join(REPO_ROOT, "src", "environment")),
    listFilesRecursive(path.join(REPO_ROOT, "public", "environment")),
  ]);
  const airFiles = [
    ...srcEnvFiles,
    path.join(REPO_ROOT, "src", "utils", "gpu.ts"),
    path.join(REPO_ROOT, "server", "environment-air.mjs"),
    path.join(REPO_ROOT, "server", "environment-bridge.mjs"),
    ...pubEnvFiles,
  ];
  const airHashes = {};
  for (const f of [...new Set(airFiles)].sort()) {
    const rel = path.relative(REPO_ROOT, f);
    airHashes[rel] = await sha256File(f).catch(() => null);
  }
  let chromeStamp = "none";
  for (const c of CHROME_CANDIDATES) {
    try {
      const st = await fs.stat(c);
      if (!st.isFile()) continue;
      const versionOut = await exec(c, ["--version"], { timeout: 10000, windowsHide: true })
        .then((r) => r.stdout.trim())
        .catch(() => "");
      const binStamp = await resolveBinaryStamp(c);
      chromeStamp = keyOf([binStamp, versionOut]);
      break;
    } catch {
      continue;
    }
  }
  return { kernelSha, air: { airHashes, chromeStamp } };
}

async function copyFileSafe(src, dst) {
  await fs.mkdir(path.dirname(dst), { recursive: true });
  await fs.copyFile(src, dst);
}

const DARWIN_ALIAS_PREFIXES = process.platform === "darwin" ? [["/var/", "/private/var/"], ["/tmp/", "/private/tmp/"]] : [];

function normalizeDarwinSystemPrefix(p) {
  for (const [alias, real] of DARWIN_ALIAS_PREFIXES) {
    if (p.startsWith(alias)) return real + p.slice(alias.length);
  }
  return p;
}

/**
 * Resolve `targetPath` relative to `baseDir` and enforce confinement inside `allowedRoots` (if configured).
 * Checks lexical containment BEFORE touching the filesystem (eliminating ENOENT-vs-403 host existence oracles),
 * then resolves symlinks via `realpath`, re-verifies confinement, and enforces `kind` (`"file"|"dir"|"any"`).
 */
export async function resolveConfinedPath(baseDir, targetPath, allowedRoots, label, { kind = "any" } = {}) {
  if (typeof targetPath !== "string" || !targetPath.trim()) {
    throw Object.assign(Error(`Invalid ${label} path`), { status: 400 });
  }
  const abs = normalizeDarwinSystemPrefix(path.resolve(baseDir, targetPath));
  let realRoots = null;
  if (Array.isArray(allowedRoots) && allowedRoots.length > 0) {
    const resolvedRoots = allowedRoots.map((r) => normalizeDarwinSystemPrefix(path.resolve(r)));
    realRoots = await Promise.all(
      resolvedRoots.map((r) => fs.realpath(r).catch(() => r)),
    );
    const allRoots = [...new Set([...resolvedRoots, ...realRoots])];
    const lexicallyAllowed = allRoots.some((root) => abs === root || abs.startsWith(root + path.sep));
    if (!lexicallyAllowed) {
      throw Object.assign(Error(`Path for ${label} is outside allowed workspace roots`), { status: 403 });
    }
  }
  let real;
  try {
    real = await fs.realpath(abs);
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") {
      throw Object.assign(Error(`Asset path not found for ${label}`), { status: 400 });
    }
    if (err?.code === "EACCES" || err?.code === "EPERM") {
      throw Object.assign(Error(`Access denied for ${label}`), { status: 403 });
    }
    throw err;
  }
  if (realRoots) {
    const allowed = realRoots.some((root) => real === root || real.startsWith(root + path.sep));
    if (!allowed) {
      throw Object.assign(Error(`Path for ${label} is outside allowed workspace roots`), { status: 403 });
    }
  }
  if (kind !== "any") {
    const st = await fs.stat(real);
    if (kind === "file" && !st.isFile()) {
      throw Object.assign(Error(`Path for ${label} must be a regular file`), { status: 400 });
    }
    if (kind === "dir" && !st.isDirectory()) {
      throw Object.assign(Error(`Path for ${label} must be a directory`), { status: 400 });
    }
  }
  return real;
}

/**
 * Atomic, checksummed, concurrency-safe content-addressed cache under `<cacheRoot>/editorial-v1/`.
 * - Checksums `meta.json` itself (`metaSha256`) alongside every cached artifact.
 * - `has()` / `get()` NEVER delete cache directories (avoiding concurrent get/put races).
 * - `put()` evicts corrupt target entries atomically via temp rename before replacing.
 */
export function openEditorialCache(cacheRoot) {
  const baseRoot = path.resolve(cacheRoot);
  const root = path.join(baseRoot, "editorial-v1");

  async function verifyCacheRootSafe(createIfMissing = false) {
    const st = await fs.lstat(baseRoot).catch((err) => (err?.code === "ENOENT" ? null : Promise.reject(err)));
    if (st) {
      if (!st.isDirectory() || st.isSymbolicLink()) {
        throw Object.assign(Error(`Cache root must be a local non-symlink directory: ${baseRoot}`), { status: 400 });
      }
    } else if (createIfMissing) {
      await fs.mkdir(baseRoot, { recursive: true });
    } else {
      return false;
    }
    const v1 = path.join(baseRoot, "editorial-v1");
    const v1St = await fs.lstat(v1).catch((err) => (err?.code === "ENOENT" ? null : Promise.reject(err)));
    if (v1St && (!v1St.isDirectory() || v1St.isSymbolicLink())) {
      throw Object.assign(Error("editorial-v1 cache directory must not be a symlink"), { status: 400 });
    }
    return true;
  }

  async function verifyEntry(dir, key, fileNames) {
    try {
      const rootSafe = await verifyCacheRootSafe(false);
      if (!rootSafe) return null;
      const stageDir = path.dirname(dir);
      const stageSt = await fs.lstat(stageDir);
      if (!stageSt.isDirectory() || stageSt.isSymbolicLink()) return null;
      const dirSt = await fs.lstat(dir);
      if (!dirSt.isDirectory() || dirSt.isSymbolicLink()) return null;
      const metaPath = path.join(dir, "meta.json");
      const metaSt = await fs.lstat(metaPath);
      if (!metaSt.isFile() || metaSt.isSymbolicLink()) return null;
      const metaRaw = await fs.readFile(metaPath, "utf8");
      const meta = JSON.parse(metaRaw);
      if (!meta || meta.key !== key || !meta.hashes || typeof meta.metaSha256 !== "string") return null;
      const { metaSha256, ...body } = meta;
      if (stableHash(body) !== metaSha256) return null;
      for (const name of fileNames) {
        const expectedSha = meta.hashes[name];
        if (!expectedSha) return null;
        const fPath = path.join(dir, name);
        const fSt = await fs.lstat(fPath);
        if (!fSt.isFile() || fSt.isSymbolicLink()) return null;
        const actualSha = await sha256File(fPath);
        if (actualSha !== expectedSha) return null;
      }
      return meta;
    } catch {
      return null;
    }
  }

  return {
    root,
    async has(stage, key, fileNames) {
      const dir = path.join(root, stage, key);
      return verifyEntry(dir, key, fileNames);
    },
    async get(stage, key, expectedFiles) {
      const dir = path.join(root, stage, key);
      const fileNames = Object.keys(expectedFiles);
      const meta = await verifyEntry(dir, key, fileNames);
      if (!meta) return null;
      for (const [name, destPath] of Object.entries(expectedFiles)) {
        if (destPath) await copyFileSafe(path.join(dir, name), destPath);
      }
      return meta;
    },
    async put(stage, key, sourceFiles, extraMeta = {}) {
      await verifyCacheRootSafe(true);
      const stageDir = await ensureSafeSubdir(baseRoot, ["editorial-v1", stage]);
      const finalDir = path.join(stageDir, key);
      const tmpDir = path.join(stageDir, `.tmp-${key.slice(0, 12)}-${process.pid}-${randomBytes(4).toString("hex")}`);
      await fs.mkdir(tmpDir, { recursive: true });
      try {
        const hashes = {};
        for (const [name, srcPath] of Object.entries(sourceFiles)) {
          const dst = path.join(tmpDir, name);
          await copyFileSafe(srcPath, dst);
          hashes[name] = await sha256File(dst);
        }
        const body = { key, stage, createdAt: new Date().toISOString(), hashes, ...extraMeta };
        const meta = { ...body, metaSha256: stableHash(body) };
        await atomicWriteJson(path.join(tmpDir, "meta.json"), meta);
        try {
          await fs.rename(tmpDir, finalDir);
        } catch (err) {
          if (err?.code === "EEXIST" || err?.code === "ENOTEMPTY" || err?.code === "ENOTDIR") {
            const existingValid = await verifyEntry(finalDir, key, Object.keys(sourceFiles));
            if (!existingValid) {
              const trashDir = path.join(
                stageDir,
                `.evict-${key.slice(0, 12)}-${process.pid}-${randomBytes(4).toString("hex")}`,
              );
              await fs.rename(finalDir, trashDir).catch(() => {});
              await fs.rm(trashDir, { recursive: true, force: true }).catch(() => {});
              try {
                await fs.rename(tmpDir, finalDir);
              } catch (err2) {
                await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
                if (err2?.code !== "EEXIST" && err2?.code !== "ENOTEMPTY") throw err2;
              }
            } else {
              await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
            }
          } else {
            await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
            throw err;
          }
        }
        return meta;
      } catch (err) {
        await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
        throw err;
      }
    },
  };
}

/**
 * Validate a `bluedraft.editorial.v1` timeline specification.
 * Rejects arbitrary executable overrides (`jolteonBin`, `options.renderer`), invalid trims, and out-of-range gains/lag limits.
 */
export function validateTimeline(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw Object.assign(Error("Editorial timeline must be a JSON object"), { status: 400 });
  }
  if (raw.schema !== EDITORIAL_SCHEMA) {
    throw Object.assign(
      Error(`Unsupported editorial schema ${JSON.stringify(raw.schema)} (expected ${EDITORIAL_SCHEMA})`),
      { status: 400 },
    );
  }
  const rawFps = raw.fps === undefined ? 24 : raw.fps;
  if (typeof rawFps !== "number" || !Number.isFinite(rawFps) || rawFps < 1 || rawFps > 120) {
    throw Object.assign(Error(`Invalid timeline fps: ${raw.fps}`), { status: 400 });
  }
  const fps = rawFps;
  const size = raw.size;
  if (
    !Array.isArray(size) ||
    size.length !== 2 ||
    !size.every((n) => Number.isInteger(n) && n >= 64 && n <= 7680 && n % 2 === 0)
  ) {
    throw Object.assign(Error("Timeline `size` must be an even [width, height] pair in [64..7680]"), { status: 400 });
  }
  if (!Array.isArray(raw.shots) || raw.shots.length === 0) {
    throw Object.assign(Error("Timeline `shots` must be a non-empty array"), { status: 400 });
  }
  const seenIds = new Set();
  const shots = raw.shots.map((s, idx) => {
    if (!s || typeof s !== "object" || Array.isArray(s)) {
      throw Object.assign(Error(`shots[${idx}] must be an object`), { status: 400 });
    }
    if (typeof s.id !== "string" || !SAFE_SHOT_ID.test(s.id) || seenIds.has(s.id)) {
      throw Object.assign(Error(`shots[${idx}] requires a unique safe id (got ${JSON.stringify(s.id)})`), {
        status: 400,
      });
    }
    seenIds.add(s.id);
    if (!["environment_shot", "stage_shot", "reel", "clip", "custom"].includes(s.kind)) {
      throw Object.assign(Error(`shots[${idx}] (${s.id}) has unsupported kind ${JSON.stringify(s.kind)}`), {
        status: 400,
      });
    }
    if (s.jolteonBin !== undefined) {
      throw Object.assign(Error(`shots[${idx}] (${s.id}) may not override executable jolteonBin`), { status: 400 });
    }
    if (s.kind !== "clip" && (s.in_s !== undefined || s.out_s !== undefined)) {
      throw Object.assign(Error(`shots[${idx}] (${s.id}): in_s/out_s trims are only valid for clip shots`), {
        status: 400,
      });
    }
    if (s.kind === "environment_shot") {
      if (!s.set || !s.plan) {
        throw Object.assign(Error(`environment_shot ${s.id} requires \`set\` and \`plan\``), { status: 400 });
      }
      if (s.cacheMb !== undefined && (typeof s.cacheMb !== "number" || !Number.isFinite(s.cacheMb) || s.cacheMb < 1 || s.cacheMb > 65536)) {
        throw Object.assign(Error(`environment_shot ${s.id} cacheMb must be a finite number in [1..65536]`), { status: 400 });
      }
      if (typeof s.plan === "object" && s.plan !== null) {
        if (Array.isArray(s.plan)) {
          throw Object.assign(Error(`environment_shot ${s.id} \`plan\` must be an object or path string`), { status: 400 });
        }
        if (s.plan.geometry_reuse !== undefined && typeof s.plan.geometry_reuse !== "boolean") {
          throw Object.assign(Error(`environment_shot ${s.id} plan.geometry_reuse must be a boolean`), { status: 400 });
        }
        if (s.plan.holds !== undefined) {
          normalizeDeclaredHolds(s.plan.holds, s.plan.fps ?? fps, s.plan.frames ?? null, `environment_shot ${s.id} plan.holds`);
        }
        const offsets = s.plan.camera?.offsets;
        if (offsets !== undefined) {
          if (
            !Array.isArray(offsets) ||
            !offsets.every(
              (row) => Array.isArray(row) && row.length === 8 && row.every((n) => typeof n === "number" && Number.isFinite(n)),
            )
          ) {
            throw Object.assign(
              Error(
                `environment_shot ${s.id} plan.camera.offsets must be an array of 8-number keyframes [timeS, dx, dy, dz, tx, ty, tz, dfov]`,
              ),
              { status: 400 },
            );
          }
        }
      } else if (typeof s.plan !== "string" || !s.plan.trim()) {
        throw Object.assign(Error(`environment_shot ${s.id} \`plan\` must be an object or path string`), { status: 400 });
      }
    }
    if (s.kind === "stage_shot") {
      if (!s.plan) {
        throw Object.assign(Error(`stage_shot ${s.id} requires \`plan\` (object or path string)`), { status: 400 });
      }
      if (typeof s.plan === "object" && s.plan !== null) {
        if (Array.isArray(s.plan)) {
          throw Object.assign(Error(`stage_shot ${s.id} \`plan\` must be an object or path string`), { status: 400 });
        }
        validateStageShotPlan(s.plan, { defaultFps: fps, defaultSize: size, label: `stage_shot ${s.id}` });
        if (s.plan.holds !== undefined) {
          normalizeDeclaredHolds(s.plan.holds, s.plan.fps ?? fps, s.plan.frames ?? null, `stage_shot ${s.id} plan.holds`);
        }
      } else if (typeof s.plan !== "string" || !s.plan.trim()) {
        throw Object.assign(Error(`stage_shot ${s.id} \`plan\` must be an object or path string`), { status: 400 });
      }
    }
    if (s.kind === "reel") {
      if (!s.project || typeof s.project !== "string") {
        throw Object.assign(Error(`reel shot ${s.id} requires string \`project\``), { status: 400 });
      }
      if (s.options !== undefined) {
        if (!s.options || typeof s.options !== "object" || Array.isArray(s.options)) {
          throw Object.assign(Error(`reel shot ${s.id} \`options\` must be an object`), { status: 400 });
        }
        if (s.options.renderer !== undefined) {
          throw Object.assign(Error(`reel shot ${s.id} may not override executable options.renderer`), { status: 400 });
        }
        if (s.options.dryRun !== undefined || s.options.outVideo !== undefined || s.options.frameCache !== undefined) {
          throw Object.assign(Error(`reel shot ${s.id} options may not set dryRun, outVideo, or frameCache`), {
            status: 400,
          });
        }
        const ALLOWED_REEL_OPTS = new Set(["model", "mode", "prefer", "denoise", "guide", "env", "res", "spp", "fps", "frames", "clip"]);
        for (const key of Object.keys(s.options)) {
          if (!ALLOWED_REEL_OPTS.has(key)) {
            throw Object.assign(Error(`reel shot ${s.id} has unsupported option \`${key}\``), { status: 400 });
          }
        }
        if (s.options.mode !== undefined && !["auto", "turntable", "rig", "reel"].includes(s.options.mode)) {
          throw Object.assign(Error(`reel shot ${s.id} options.mode must be auto|turntable|rig|reel`), { status: 400 });
        }
        if (s.options.prefer !== undefined && s.options.prefer !== null && !["speed", "quality"].includes(s.options.prefer)) {
          throw Object.assign(Error(`reel shot ${s.id} options.prefer must be speed|quality`), { status: 400 });
        }
        if (
          s.options.denoise !== undefined &&
          s.options.denoise !== null &&
          !["atrous", "fast", "oidn", "off"].includes(s.options.denoise)
        ) {
          throw Object.assign(Error(`reel shot ${s.id} options.denoise must be atrous|fast|oidn|off`), { status: 400 });
        }
        if (s.options.guide !== undefined && typeof s.options.guide !== "boolean") {
          throw Object.assign(Error(`reel shot ${s.id} options.guide must be a boolean`), { status: 400 });
        }
        if (s.options.env !== undefined && (typeof s.options.env !== "string" || !s.options.env.trim())) {
          throw Object.assign(Error(`reel shot ${s.id} options.env must be a non-empty string`), { status: 400 });
        }
        if (s.options.model !== undefined && s.options.model !== null && (typeof s.options.model !== "string" || !s.options.model.trim())) {
          throw Object.assign(Error(`reel shot ${s.id} options.model must be a non-empty string`), { status: 400 });
        }
        if (s.options.clip !== undefined && s.options.clip !== null && (typeof s.options.clip !== "string" || !s.options.clip.trim())) {
          throw Object.assign(Error(`reel shot ${s.id} options.clip must be a non-empty string`), { status: 400 });
        }
        if (s.options.res !== undefined) {
          const rm = typeof s.options.res === "string" ? /^(\d+)x(\d+)$/i.exec(s.options.res.trim()) : null;
          const rw = rm ? Number(rm[1]) : 0;
          const rh = rm ? Number(rm[2]) : 0;
          if (!rm || rw < 64 || rw > 7680 || rw % 2 !== 0 || rh < 64 || rh > 7680 || rh % 2 !== 0) {
            throw Object.assign(Error(`reel shot ${s.id} options.res must be even WxH in [64..7680]`), { status: 400 });
          }
        }
        if (s.options.spp !== undefined && s.options.spp !== null && (!Number.isInteger(s.options.spp) || s.options.spp < 1 || s.options.spp > 4096)) {
          throw Object.assign(Error(`reel shot ${s.id} options.spp must be an integer in [1..4096]`), { status: 400 });
        }
        if (s.options.frames !== undefined && s.options.frames !== null && (!Number.isInteger(s.options.frames) || s.options.frames < 1 || s.options.frames > 20000)) {
          throw Object.assign(Error(`reel shot ${s.id} options.frames must be an integer in [1..20000]`), { status: 400 });
        }
        if (s.options.fps !== undefined && (typeof s.options.fps !== "number" || !Number.isFinite(s.options.fps) || s.options.fps < 1 || s.options.fps > 120)) {
          throw Object.assign(Error(`reel shot ${s.id} options.fps must be a finite number in [1..120]`), { status: 400 });
        }
      }
    }
    if (s.kind === "clip") {
      if (!s.path) throw Object.assign(Error(`clip shot ${s.id} requires \`path\``), { status: 400 });
      if (s.in_s !== undefined && (!Number.isFinite(s.in_s) || s.in_s < 0)) {
        throw Object.assign(Error(`clip shot ${s.id} in_s must be finite >= 0`), { status: 400 });
      }
      if (s.out_s !== undefined && (!Number.isFinite(s.out_s) || s.out_s <= 0)) {
        throw Object.assign(Error(`clip shot ${s.id} out_s must be finite > 0`), { status: 400 });
      }
      if (s.in_s !== undefined && s.out_s !== undefined && s.out_s <= s.in_s) {
        throw Object.assign(Error(`clip shot ${s.id} out_s must be greater than in_s`), { status: 400 });
      }
    }
    if (s.holds !== undefined) {
      normalizeDeclaredHolds(s.holds, fps, null, `shot ${s.id} holds`);
    }
    if (s.markers !== undefined) {
      normalizeShotCustomMarkers(s.markers, s.id);
    }
    if (s.static !== undefined && typeof s.static !== "boolean") {
      throw Object.assign(Error(`shot ${s.id} static must be a boolean`), { status: 400 });
    }
    if (s.continuity !== undefined && s.continuity !== null) {
      if (typeof s.continuity !== "object" || Array.isArray(s.continuity)) {
        throw Object.assign(Error(`shot ${s.id} continuity must be an object`), { status: 400 });
      }
      for (const k of Object.keys(s.continuity)) {
        if (!["time_skip", "match_cut", "allow_jump"].includes(k) || typeof s.continuity[k] !== "boolean") {
          throw Object.assign(Error(`shot ${s.id} continuity.${k} must be a supported boolean`), { status: 400 });
        }
      }
    }
    if (s.direction !== undefined && s.direction !== null) {
      if (typeof s.direction !== "object" || Array.isArray(s.direction)) {
        throw Object.assign(Error(`shot ${s.id} direction must be an object`), { status: 400 });
      }
      for (const k of Object.keys(s.direction)) {
        if (["cutaway", "reverse_angle", "neutral_axis", "allow_whip_pan", "allow_offscreen", "allow_jump_cut"].includes(k)) {
          if (typeof s.direction[k] !== "boolean") {
            throw Object.assign(Error(`shot ${s.id} direction.${k} must be a boolean`), { status: 400 });
          }
        } else if (k === "subject") {
          if (typeof s.direction[k] !== "string" || !s.direction[k].trim()) {
            throw Object.assign(Error(`shot ${s.id} direction.subject must be a non-empty string`), { status: 400 });
          }
        } else if (k === "min_margin") {
          if (typeof s.direction[k] !== "number" || !Number.isFinite(s.direction[k]) || s.direction[k] < -0.5 || s.direction[k] > 0.45) {
            throw Object.assign(Error(`shot ${s.id} direction.min_margin must be in [-0.5, 0.45]`), { status: 400 });
          }
        } else {
          throw Object.assign(Error(`shot ${s.id} direction.${k} is not a supported field`), { status: 400 });
        }
      }
    }
    return s;
  });

  const audio = raw.audio ?? null;
  if (audio !== null) {
    if (typeof audio !== "object" || Array.isArray(audio)) {
      throw Object.assign(Error("Timeline `audio` must be an object or null"), { status: 400 });
    }
    if (audio.soundstage && typeof audio.soundstage === "object" && !Array.isArray(audio.soundstage)) {
      validateSoundstageBindingsSyntax(audio.soundstage);
    }
    for (const key of ["score_db", "effects_db", "master_gain_db"]) {
      if (audio[key] !== undefined && (!Number.isFinite(audio[key]) || audio[key] < -60 || audio[key] > 18)) {
        throw Object.assign(Error(`audio.${key} must be a finite dB value in [-60, 18]`), { status: 400 });
      }
    }
    if (audio.score_fit !== undefined) validateScoreFitSpec(audio.score_fit);
    if (audio.ducking !== undefined) validateDuckingSpec(audio.ducking);
    if (audio.mastering !== undefined) validateMasteringSpec(audio.mastering);
    if (audio.export_stems !== undefined && typeof audio.export_stems !== "boolean") {
      throw Object.assign(Error("audio.export_stems must be a boolean"), { status: 400 });
    }
    const effScore = Number(audio.score_db ?? 0) + Number(audio.master_gain_db ?? 0);
    const effFx = Number(audio.effects_db ?? 0) + Number(audio.master_gain_db ?? 0);
    if (![effScore, effFx].every((v) => Number.isFinite(v) && v >= -60 && v <= 18)) {
      throw Object.assign(
        Error(`Combined audio gain out of range [-60, +18] dB (score=${effScore}, effects=${effFx})`),
        { status: 400 },
      );
    }
  }

  const rawMaxLag = raw.qa?.max_lag_ms === undefined ? 8 : raw.qa.max_lag_ms;
  if (typeof rawMaxLag !== "number" || !Number.isFinite(rawMaxLag) || rawMaxLag < 0.5 || rawMaxLag > 50) {
    throw Object.assign(Error(`qa.max_lag_ms must be a finite number in [0.5, 50] ms (got ${raw.qa?.max_lag_ms})`), { status: 400 });
  }
  const rawMinHold = raw.qa?.min_hold_s === undefined ? 0.25 : raw.qa.min_hold_s;
  if (typeof rawMinHold !== "number" || !Number.isFinite(rawMinHold) || rawMinHold < 0.05 || rawMinHold > 5.0) {
    throw Object.assign(Error(`qa.min_hold_s must be a finite number in [0.05, 5.0] s (got ${raw.qa?.min_hold_s})`), { status: 400 });
  }
  const rawMaxStationGap = raw.qa?.max_station_gap_m === undefined ? 6.0 : raw.qa.max_station_gap_m;
  if (typeof rawMaxStationGap !== "number" || !Number.isFinite(rawMaxStationGap) || rawMaxStationGap < 0) {
    throw Object.assign(Error(`qa.max_station_gap_m must be finite >= 0`), { status: 400 });
  }
  const rawMaxClipGap = raw.qa?.max_clip_gap === undefined ? 0.15 : raw.qa.max_clip_gap;
  if (typeof rawMaxClipGap !== "number" || !Number.isFinite(rawMaxClipGap) || rawMaxClipGap < 0 || rawMaxClipGap > 1) {
    throw Object.assign(Error(`qa.max_clip_gap must be finite in [0, 1]`), { status: 400 });
  }
  const normalizedQaHolds = normalizeDeclaredHolds(raw.qa?.holds, fps, null, "qa.holds");
  const maxLagMs = rawMaxLag;
  const hasDirectedShots = shots.some((s) => Boolean(s.direction) || Boolean(s.plan?.camera?.direct));
  const hasPhysicsShots = shots.some((s) => Boolean(s.plan?.travel?.profile) || Boolean(s.plan?.travel?.dynamics));
  const qa = {
    verify_sync: raw.qa?.verify_sync !== false,
    max_lag_ms: maxLagMs,
    verify_boundaries: raw.qa?.verify_boundaries !== false,
    verify_visual: raw.qa?.verify_visual !== false,
    strict_visual: raw.qa?.strict_visual === true,
    allow_blackout: raw.qa?.allow_blackout === true,
    allow_whiteout: raw.qa?.allow_whiteout === true,
    verify_motion: raw.qa?.verify_motion !== false,
    strict_motion: raw.qa?.strict_motion === true,
    min_hold_s: rawMinHold,
    holds: normalizedQaHolds,
    verify_continuity: raw.qa?.verify_continuity !== false,
    strict_continuity: raw.qa?.strict_continuity === true,
    max_station_gap_m: rawMaxStationGap,
    max_clip_gap: rawMaxClipGap,
    verify_cinematography:
      raw.qa?.verify_cinematography !== undefined ? raw.qa.verify_cinematography === true : hasDirectedShots,
    strict_cinematography: raw.qa?.strict_cinematography === true,
    verify_physics: raw.qa?.verify_physics !== undefined ? raw.qa.verify_physics === true : hasPhysicsShots,
    strict_physics: raw.qa?.strict_physics === true,
    verify_loudness: raw.qa?.verify_loudness === true || raw.audio?.mastering?.verify_loudness === true,
  };

  const finish = raw.finish === undefined || raw.finish === null ? null : validateFinishSpec(raw.finish);

  let transitions = [];
  if (raw.transitions !== undefined && raw.transitions !== null) {
    if (!Array.isArray(raw.transitions)) {
      throw Object.assign(Error("Timeline `transitions` must be an array"), { status: 400 });
    }
    const seenCuts = new Set();
    const allowedTrans = new Set(["dissolve", "fade", "fadeblack", "fadewhite"]);
    for (let i = 0; i < raw.transitions.length; i++) {
      const tr = raw.transitions[i];
      if (!tr || typeof tr !== "object" || Array.isArray(tr)) {
        throw Object.assign(Error(`transitions[${i}] must be an object`), { status: 400 });
      }
      const cut = Number(tr.cut);
      if (!Number.isInteger(cut) || cut < 0 || cut >= shots.length - 1) {
        throw Object.assign(Error(`transitions[${i}].cut must be an integer in [0..${Math.max(0, shots.length - 2)}]`), { status: 400 });
      }
      if (seenCuts.has(cut)) {
        throw Object.assign(Error(`Duplicate transition on cut ${cut}`), { status: 400 });
      }
      seenCuts.add(cut);
      const type = tr.type === undefined || tr.type === null ? "dissolve" : String(tr.type);
      if (!allowedTrans.has(type)) {
        throw Object.assign(Error(`transitions[${i}].type must be dissolve|fade|fadeblack|fadewhite`), { status: 400 });
      }
      const duration_s = Number(tr.duration_s);
      if (!Number.isFinite(duration_s) || duration_s < 0.08 || duration_s > 4.0) {
        throw Object.assign(Error(`transitions[${i}].duration_s must be in [0.08, 4.0]`), { status: 400 });
      }
      transitions.push({ cut, type, duration_s: round(duration_s) });
    }
    transitions.sort((a, b) => a.cut - b.cut);
  }

  return {
    schema: EDITORIAL_SCHEMA,
    title: typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : "Editorial Cut",
    fps,
    size: [size[0], size[1]],
    shots,
    ...(transitions.length ? { transitions } : {}),
    audio,
    ...(finish ? { finish } : {}),
    qa,
  };
}

/**
 * Verify that EVERY file/directory path referenced in a validated timeline stays strictly inside `allowedRoots`.
 * Used before persisting user-authored timelines via Studio HTTP API or MCP so traversal paths are rejected upfront.
 */
export async function validateTimelinePathsConfined(rawTimeline, baseDir, allowedRoots) {
  const timeline = validateTimeline(rawTimeline);
  for (const shot of timeline.shots) {
    if (shot.kind === "environment_shot") {
      const setDir = await resolveConfinedPath(baseDir, shot.set, allowedRoots, `shot ${shot.id} set`, { kind: "dir" });
      const placementPath = await resolveConfinedPath(setDir, "placement.json", allowedRoots, `shot ${shot.id} placement.json`, { kind: "file" });
      await resolveConfinedPath(setDir, "environment.bdenv.json", allowedRoots, `shot ${shot.id} environment.bdenv.json`, { kind: "file" });
      // Also validate placement.json layer assets + sky.hdr confinement upfront.
      const pl = JSON.parse(await fs.readFile(placementPath, "utf8"));
      for (const entry of pl.layers || []) {
        const layerName = typeof entry === "string" ? entry : entry?.model;
        if (layerName) {
          await resolveConfinedPath(setDir, layerName, [setDir], `shot ${shot.id} layer ${layerName}`, { kind: "file" });
        }
      }
      if (pl.sky !== undefined && pl.sky !== null && pl.sky !== false && pl.sky !== "") {
        if (pl.sky !== true && pl.sky !== "sky.hdr") {
          throw Object.assign(Error(`Non-canonical placement.json sky value in shot ${shot.id}`), { status: 400 });
        }
        await resolveConfinedPath(setDir, "sky.hdr", [setDir], `shot ${shot.id} sky.hdr`, { kind: "file" });
      }
      if (typeof shot.plan === "string") {
        await resolveConfinedPath(baseDir, shot.plan, allowedRoots, `shot ${shot.id} plan`, { kind: "file" });
      }
    } else if (shot.kind === "stage_shot") {
      let planObj = shot.plan;
      let planBaseDir = baseDir;
      if (typeof shot.plan === "string") {
        const planPath = await resolveConfinedPath(baseDir, shot.plan, allowedRoots, `stage_shot ${shot.id} plan`, { kind: "file" });
        planObj = JSON.parse(await fs.readFile(planPath, "utf8"));
        planBaseDir = path.dirname(planPath);
      }
      const spec = validateStageShotPlan(planObj, {
        defaultFps: timeline.fps,
        defaultSize: timeline.size,
        label: `stage_shot ${shot.id}`,
      });
      if (spec.env.path) {
        await resolveConfinedPath(planBaseDir, spec.env.path, allowedRoots, `stage_shot ${shot.id} env.path`, { kind: "file" });
      }
      for (const actor of spec.actors) {
        await resolveConfinedPath(planBaseDir, actor.model, allowedRoots, `stage_shot ${shot.id} actor ${actor.id} model`, { kind: "file" });
      }
    } else if (shot.kind === "reel") {
      const projectDir = await resolveConfinedPath(baseDir, shot.project, allowedRoots, `reel shot ${shot.id} project`, { kind: "dir" });
      const confinedModel = shot.options?.model
        ? await resolveConfinedPath(
            projectDir,
            shot.options.model,
            allowedRoots ? [...allowedRoots, projectDir] : [projectDir],
            `reel ${shot.id} model`,
            { kind: "file" },
          )
        : null;
      const resolvedGlb = await resolveProjectGlb(projectDir, confinedModel);
      await resolveConfinedPath(
        projectDir,
        resolvedGlb,
        allowedRoots ? [...allowedRoots, projectDir] : [projectDir],
        `reel ${shot.id} model`,
        { kind: "file" },
      );
      if (typeof shot.options?.env === "string" && shot.options.env.trim() && shot.options.env !== "auto") {
        const envStr = shot.options.env.trim();
        const looksLikePresetToken = /^[a-z0-9_-]+$/i.test(envStr);
        const localCandidate = path.resolve(projectDir, envStr);
        const localExists = await fs.lstat(localCandidate).then(() => true).catch(() => false);
        if (!looksLikePresetToken || localExists) {
          await resolveConfinedPath(
            projectDir,
            envStr,
            allowedRoots ? [...allowedRoots, projectDir] : null,
            `reel ${shot.id} env`,
            { kind: "file" },
          );
        }
      }
    } else if (shot.kind === "stage_shot") {
      let planObj = shot.plan;
      let planBaseDir = baseDir;
      if (typeof shot.plan === "string") {
        const planPath = await resolveConfinedPath(baseDir, shot.plan, ctx.allowedRoots, `stage_shot ${shot.id} plan`, { kind: "file" });
        planObj = JSON.parse(await fs.readFile(planPath, "utf8"));
        planBaseDir = path.dirname(planPath);
      }
      const preStage = await preflightStageShot(planObj, {
        baseDir: planBaseDir,
        allowedRoots: ctx.allowedRoots,
        resolveConfinedPath,
        label: `stage_shot ${shot.id}`,
      });
      const durS = preStage.durationS;
      const framesTotal = Math.max(1, Math.round(durS * timeline.fps));
      const evaluatedFrames = evaluateStageShotCinematographyFrames(preStage);
      const subjectId = shot.direction?.subject || preStage.spec.cinema?.intent.subjectId || preStage.resolvedActors[0]?.id || null;
      const cinematography = analyzeShotCinematography(evaluatedFrames, {
        fps: preStage.spec.fps,
        aspect: timeline.size[0] / Math.max(1, timeline.size[1]),
        subjectId,
        subjectBox: subjectId ? preStage.actorBoxes[subjectId] || null : null,
        direction: shot.direction || null,
      });
      const rec = {
        id: shot.id,
        kind: shot.kind,
        planBaseDir,
        preStage,
        evaluatedFrames,
        framesTotal,
        duration: round(framesTotal / timeline.fps),
        shotStartS: round(cursorS),
        actionMarkers: preStage.actionMarkers,
        continuityState: null,
        continuity: shot.continuity || null,
        direction: shot.direction || null,
        cinematography,
        motionQa: null,
        staticScene: Boolean(shot.static),
      };
      preflightByShotId.set(shot.id, rec);
      preflightShots.push(rec);
      cursorS += framesTotal / timeline.fps;
    } else if (shot.kind === "clip") {
      await resolveConfinedPath(baseDir, shot.path, allowedRoots, `clip shot ${shot.id} path`, { kind: "file" });
    }
  }
  if (timeline.audio) {
    if (typeof timeline.audio.soundstage === "string") {
      const scenePath = await resolveConfinedPath(
        baseDir,
        timeline.audio.soundstage,
        allowedRoots,
        "audio.soundstage",
        { kind: "file" },
      );
      if (timeline.audio.recordings_dir) {
        await resolveConfinedPath(baseDir, timeline.audio.recordings_dir, allowedRoots, "audio.recordings_dir", { kind: "dir" });
      } else {
        await resolveConfinedPath(baseDir, path.dirname(scenePath), allowedRoots, "audio.recordings_dir", { kind: "dir" });
      }
    } else if (timeline.audio.recordings_dir) {
      await resolveConfinedPath(baseDir, timeline.audio.recordings_dir, allowedRoots, "audio.recordings_dir", { kind: "dir" });
    }
    if (timeline.audio.score) {
      await resolveConfinedPath(baseDir, timeline.audio.score, allowedRoots, "audio.score", { kind: "file" });
    }
  }
  if (timeline.finish?.lut) {
    await resolveConfinedPath(baseDir, timeline.finish.lut, allowedRoots, "finish.lut", { kind: "file" });
  }
  return timeline;
}

function canonicalTimescaleForFps(fps) {
  if (Number.isInteger(fps)) return Math.max(1000, fps * 512);
  // NTSC fractional rates (23.976 / 29.97 / 59.94) use 24000 / 30000 / 60000 cleanly.
  return Math.max(1000, Math.round(fps * 1.001) * 1000);
}

async function probeVideoStreamDetail(filePath) {
  const { stdout } = await exec(
    "ffprobe",
    [
      "-v",
      "error",
      "-protocol_whitelist",
      "file,pipe",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=codec_name,profile,level,pix_fmt,has_b_frames,refs,sample_aspect_ratio,width,height,time_base,avg_frame_rate,r_frame_rate",
      "-print_format",
      "json",
      "-i",
      filePath,
    ],
    EXEC_LIMITS,
  );
  const parsed = JSON.parse(stdout);
  return parsed?.streams?.[0] || null;
}

/**
 * Compute cryptographic SHA-256 of BOTH the H.264 extradata (`avcC` SPS/PPS) AND the encoded
 * video elementary stream payload using ffmpeg's `streamhash` muxer (zero decode overhead).
 */
export async function probeVideoStreamHash(filePath) {
  const { stdout } = await exec(
    "ffmpeg",
    [
      ...FF_COMMON,
      "-i",
      filePath,
      "-map",
      "0:v:0",
      "-c:v",
      "copy",
      "-f",
      "streamhash",
      "-hash",
      "sha256",
      "-",
    ],
    EXEC_LIMITS,
  );
  let extradataSha256 = null;
  let payloadSha256 = null;
  let payloadBytes = null;
  let sideDataSig = null;
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    const extraMatch = /^#extradata\s+0,\s*\d+,\s*([0-9a-f]{64})$/i.exec(line);
    if (extraMatch) {
      extradataSha256 = extraMatch[1].toLowerCase();
      continue;
    }
    const streamMatch = /^0,\s*(\d+),\s*([0-9a-f]{64})(?:,\s*(S=\d+(?:,\s*\d+,\s*[0-9a-f]{64})+))?$/i.exec(line);
    if (streamMatch) {
      payloadBytes = Number(streamMatch[1]);
      payloadSha256 = streamMatch[2].toLowerCase();
      sideDataSig = streamMatch[3] ? streamMatch[3].replace(/\s+/g, "").toLowerCase() : null;
    }
  }
  if (!payloadSha256) {
    throw Error(`Failed to compute video streamhash for ${path.basename(filePath)}`);
  }
  return { extradataSha256, payloadSha256, payloadBytes, sideDataSig };
}

/**
 * Decode every video frame in presentation order and return per-frame raw pixel MD5 digests.
 * Used to verify lossless concat and cut-boundary frame identity (proving pixel identity, not just PTS!).
 */
export async function decodedFrameMd5s(filePath) {
  const { stdout } = await exec(
    "ffmpeg",
    [
      ...FF_COMMON,
      "-threads",
      "0",
      "-i",
      filePath,
      "-map",
      "0:v:0",
      "-an",
      "-sn",
      "-fps_mode",
      "passthrough",
      "-f",
      "framemd5",
      "-",
    ],
    EXEC_LIMITS,
  );
  const md5s = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(",").map((p) => p.trim());
    if (parts.length >= 6 && /^[0-9a-f]{32}$/i.test(parts[5])) {
      md5s.push(parts[5].toLowerCase());
    }
  }
  return md5s;
}

function computeKeyFrameIndices(totalFrames, boundaries = []) {
  const indices = new Set();
  if (totalFrames > 0) {
    indices.add(0);
    indices.add(totalFrames - 1);
  }
  for (const b of boundaries || []) {
    if (Number.isInteger(b?.cutFrame)) {
      if (b.cutFrame - 1 >= 0 && b.cutFrame - 1 < totalFrames) indices.add(b.cutFrame - 1);
      if (b.cutFrame >= 0 && b.cutFrame < totalFrames) indices.add(b.cutFrame);
    }
  }
  return [...indices].sort((a, b) => a - b);
}

function extractKeyFrameMd5Map(allMd5s, totalFrames, boundaries = []) {
  const map = {};
  for (const idx of computeKeyFrameIndices(totalFrames, boundaries)) {
    if (typeof allMd5s?.[idx] === "string") map[String(idx)] = allMd5s[idx];
  }
  return map;
}

/**
 * Decode and hash ONLY selected key frames (start, cut boundaries, end) PLUS an overflow sentinel at `exactFrameCount`.
 * Because `exactFrameCount - 1` must emit and `exactFrameCount` must NOT emit, this simultaneously verifies
 * exact decoded frame count AND raw decoded YUV pixel MD5 identity at every cut/endpoint ~3x faster than full framemd5.
 */
export async function decodedSelectedFrameMd5s(filePath, frameIndices, exactFrameCount) {
  if (!Number.isInteger(exactFrameCount) || exactFrameCount < 0) {
    throw Error(`exactFrameCount must be a non-negative integer (got ${exactFrameCount})`);
  }
  if (exactFrameCount === 0) {
    return { md5ByFrame: {}, ptsByFrame: {}, exactCountMatched: false, decodedSelectedCount: 0 };
  }
  const indexSet = new Set();
  for (const n of frameIndices || []) {
    if (!Number.isInteger(n) || n < 0 || n >= exactFrameCount) {
      throw Error(`Selected frame index ${n} out of range [0..${exactFrameCount - 1}]`);
    }
    indexSet.add(n);
  }
  // Always enforce the final frame (`exactFrameCount - 1`) alongside the overflow sentinel (`exactFrameCount`)
  // so truncated clips ALWAYS fail underflow and padded clips ALWAYS fail overflow!
  indexSet.add(exactFrameCount - 1);
  const sorted = [...indexSet].sort((a, b) => a - b);
  const selectIndices = [...sorted, exactFrameCount];
  const expr = selectIndices.map((n) => `eq(n\\,${n})`).join("+");
  const { stdout } = await exec(
    "ffmpeg",
    [
      ...FF_COMMON,
      "-threads",
      "0",
      "-i",
      filePath,
      "-map",
      "0:v:0",
      "-an",
      "-sn",
      "-vf",
      `select='${expr}'`,
      "-fps_mode",
      "passthrough",
      "-f",
      "framemd5",
      "-",
    ],
    EXEC_LIMITS,
  );
  const emitted = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(",").map((p) => p.trim());
    if (parts.length >= 6 && /^[0-9a-f]{32}$/i.test(parts[5])) {
      emitted.push({ ptsTicks: Number(parts[2]), md5: parts[5].toLowerCase() });
    }
  }
  const md5ByFrame = {};
  const ptsByFrame = {};
  for (let i = 0; i < Math.min(sorted.length, emitted.length); i++) {
    md5ByFrame[String(sorted[i])] = emitted[i].md5;
    ptsByFrame[String(sorted[i])] = emitted[i].ptsTicks;
  }
  return {
    md5ByFrame,
    ptsByFrame,
    exactCountMatched: emitted.length === sorted.length,
    decodedSelectedCount: emitted.length,
  };
}

function parseRationalFps(s) {
  const [a, b] = String(s || "").split("/").map(Number);
  return Number.isFinite(a / b) && a / b > 0 ? a / b : null;
}

/**
 * Container-level packet PTS + DTS + flag + stream inspection (`~35 ms` vs `~480 ms` full frame decode)
 * paired with `sha256File`. Rejects discarded/corrupt packet flags, non-monotonic DTS, and (for non-B-frame streams)
 * unsorted packet PTS inversions.
 */
async function inspectVideoFast(filePath, label = path.basename(filePath)) {
  const [{ stdout }, fileSha] = await Promise.all([
    exec(
      "ffprobe",
      [
        "-v",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-print_format",
        "json",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name,width,height,avg_frame_rate,r_frame_rate,time_base,start_time,duration,has_b_frames:stream_side_data=rotation:packet=pts_time,dts_time,duration_time,flags",
        "-i",
        filePath,
      ],
      EXEC_LIMITS,
    ),
    sha256File(filePath),
  ]);
  const parsed = JSON.parse(stdout);
  const v = parsed?.streams?.[0];
  if (!v || !v.width || !v.height) throw Error(`No video track in ${label}`);
  const rotation = v.side_data_list?.find((d) => Number.isFinite(d.rotation))?.rotation || 0;
  if (rotation % 90) throw Error("Unsupported display rotation");
  const [width, height] = rotation % 180 ? [v.height, v.width] : [v.width, v.height];
  const fps = parseRationalFps(v.avg_frame_rate) || parseRationalFps(v.r_frame_rate);
  if (!fps || fps > 1000) throw Error("Missing or invalid frame rate");
  const packets = Array.isArray(parsed?.packets) ? parsed.packets : [];
  if (!packets.length || packets.length > 36000) throw Error("Use a clip with 1 to 36,000 video packets");
  const hasBFrames = Number(v.has_b_frames ?? 0) > 0;
  let prevDts = -Infinity;
  let prevPtsUnsorted = -Infinity;
  let packetOrderError = null;
  const rows = [];
  for (let i = 0; i < packets.length; i++) {
    const p = packets[i];
    const flags = String(p.flags || "");
    if (flags.includes("D") || flags.includes("C")) {
      packetOrderError = `Packet ${i} has invalid flags ${JSON.stringify(flags)} (discard/corrupt)`;
    }
    const pt = Number(p.pts_time);
    const dt = p.dts_time !== undefined ? Number(p.dts_time) : Number.NaN;
    if (!Number.isFinite(pt)) throw Error("Missing packet presentation timestamps");
    if (Number.isFinite(dt)) {
      if (dt < prevDts - 1e-6) {
        packetOrderError ||= `Non-monotonic packet DTS at packet ${i}`;
      }
      prevDts = dt;
    }
    if (!hasBFrames) {
      if (pt <= prevPtsUnsorted) {
        packetOrderError ||= `Non-monotonic packet PTS in non-B-frame stream at packet ${i}`;
      }
      prevPtsUnsorted = pt;
    }
    rows.push({ pts: pt, dur: Number(p.duration_time) });
  }
  const ordered = hasBFrames ? [...rows].sort((a, b) => a.pts - b.pts) : rows;
  const start = ordered[0].pts;
  const pts = ordered.map((p) => round(p.pts - start));
  const lastDur = ordered.at(-1).dur;
  const duration = round(pts.at(-1) + (Number.isFinite(lastDur) && lastDur > 0 ? lastDur : 1 / fps));
  return {
    source: { path: filePath, label },
    pts,
    packetOrderError,
    info: {
      name: label,
      sha256: fileSha,
      codec: v.codec_name,
      width,
      height,
      rotation,
      frames: pts.length,
      fps: round(fps),
      avgFrameRate: v.avg_frame_rate,
      duration,
      start,
      timeBase: v.time_base,
      nominalFps: parseRationalFps(v.r_frame_rate),
      streamDuration: Number(v.duration) || null,
    },
  };
}

const FILM_QA_DEFECT_TYPES = new Set(["return", "local", "flutter", "blackout", "whiteout"]);

export function classifyFilmQaIssue(
  issue,
  { allowBlackout = false, allowWhiteout = false, fadeWindows = [], flashWindows = [], dissolveWindows = [] } = {},
) {
  if (!issue || typeof issue !== "object" || typeof issue.type !== "string") return "invalid";
  if (issue.type === "splice" && issue.severity === "expected") return "expected";
  if (issue.type === "blackout") {
    if (allowBlackout) return "advisory";
    const t = Number(issue.time);
    const tEnd = Number.isFinite(Number(issue.end)) ? Number(issue.end) : t;
    if (
      Array.isArray(fadeWindows) &&
      fadeWindows.length > 0 &&
      Number.isFinite(t) &&
      fadeWindows.some(
        (w) => Array.isArray(w) && w.length === 2 && Number.isFinite(w[0]) && Number.isFinite(w[1]) && t >= w[0] - 0.05 && tEnd <= w[1] + 0.05,
      )
    ) {
      return "advisory";
    }
  }
  if (issue.type === "whiteout" || issue.type === "return") {
    if (issue.type === "whiteout" && allowWhiteout) return "advisory";
    const t = Number(issue.time);
    const tEnd = Number.isFinite(Number(issue.end)) ? Number(issue.end) : t;
    if (
      Array.isArray(flashWindows) &&
      flashWindows.length > 0 &&
      Number.isFinite(t) &&
      flashWindows.some(
        (w) => Array.isArray(w) && w.length === 2 && Number.isFinite(w[0]) && Number.isFinite(w[1]) && t >= w[0] - 0.05 && tEnd <= w[1] + 0.05,
      )
    ) {
      return "advisory";
    }
  }
  if (issue.type === "splice" || issue.type === "return" || issue.type === "flutter") {
    const t = Number(issue.time);
    const tEnd = Number.isFinite(Number(issue.end)) ? Number(issue.end) : t;
    if (
      Array.isArray(dissolveWindows) &&
      dissolveWindows.length > 0 &&
      Number.isFinite(t) &&
      dissolveWindows.some(
        (w) => Array.isArray(w) && w.length === 2 && Number.isFinite(w[0]) && Number.isFinite(w[1]) && t >= w[0] - 0.06 && tEnd <= w[1] + 0.06,
      )
    ) {
      return issue.type === "splice" ? "expected" : "advisory";
    }
  }
  if (FILM_QA_DEFECT_TYPES.has(issue.type) || issue.severity === "error") return "defect";
  return "advisory";
}

export function isValidCoherentFilmQa(fq, opts = null) {
  if (!fq || typeof fq !== "object" || Array.isArray(fq)) return false;
  if (fq.schema !== "bluedraft.editorial.filmqa.v1") return false;
  if (typeof fq.enabled !== "boolean" || typeof fq.ok !== "boolean") return false;
  if (typeof fq.allowBlackout !== "boolean" || typeof fq.allowWhiteout !== "boolean") return false;
  if (!Array.isArray(fq.defects) || !Array.isArray(fq.advisories)) return false;
  if (!Number.isInteger(fq.defectCount) || fq.defectCount !== fq.defects.length) return false;
  if (!Number.isInteger(fq.advisoryCount) || fq.advisoryCount !== fq.advisories.length) return false;

  const fqFadeWindows = Array.isArray(fq.fadeWindows) ? fq.fadeWindows : [];
  for (const w of fqFadeWindows) {
    if (!Array.isArray(w) || w.length !== 2 || !Number.isFinite(w[0]) || !Number.isFinite(w[1]) || w[1] < w[0]) {
      return false;
    }
  }
  const fqFlashWindows = Array.isArray(fq.flashWindows) ? fq.flashWindows : [];
  for (const w of fqFlashWindows) {
    if (!Array.isArray(w) || w.length !== 2 || !Number.isFinite(w[0]) || !Number.isFinite(w[1]) || w[1] < w[0]) {
      return false;
    }
  }
  const fqDissolveWindows = Array.isArray(fq.dissolveWindows) ? fq.dissolveWindows : [];
  for (const w of fqDissolveWindows) {
    if (!Array.isArray(w) || w.length !== 2 || !Number.isFinite(w[0]) || !Number.isFinite(w[1]) || w[1] < w[0]) {
      return false;
    }
  }
  const policy = {
    allowBlackout: opts?.expectedAllowBlackout !== undefined ? Boolean(opts.expectedAllowBlackout) : fq.allowBlackout,
    allowWhiteout: opts?.expectedAllowWhiteout !== undefined ? Boolean(opts.expectedAllowWhiteout) : fq.allowWhiteout,
    fadeWindows: opts?.expectedFadeWindows !== undefined ? opts.expectedFadeWindows : fqFadeWindows,
    flashWindows: opts?.expectedFlashWindows !== undefined ? opts.expectedFlashWindows : fqFlashWindows,
    dissolveWindows: opts?.expectedDissolveWindows !== undefined ? opts.expectedDissolveWindows : fqDissolveWindows,
  };
  if (opts) {
    if (opts.expectedVerifyVisual !== undefined && fq.enabled !== opts.expectedVerifyVisual) return false;
    if (opts.expectedAllowBlackout !== undefined && fq.allowBlackout !== opts.expectedAllowBlackout) return false;
    if (opts.expectedAllowWhiteout !== undefined && fq.allowWhiteout !== opts.expectedAllowWhiteout) return false;
    if (fq.enabled && opts.expectedFrames !== undefined) {
      if (!Number.isInteger(fq.framesScanned) || fq.framesScanned !== opts.expectedFrames) return false;
    }
  } else if (fq.enabled) {
    if (!Number.isInteger(fq.framesScanned) || fq.framesScanned <= 0) return false;
  }

  const maxFrames = opts?.expectedFrames ?? (Number.isInteger(fq.framesScanned) ? fq.framesScanned : null);
  for (const item of fq.defects) {
    if (!item || typeof item !== "object" || typeof item.type !== "string" || !Number.isInteger(item.frame) || item.frame < 0) {
      return false;
    }
    if (maxFrames !== null && maxFrames > 0 && item.frame >= maxFrames) return false;
    // Every row in `defects` MUST classify as a defect under the active policy!
    if (classifyFilmQaIssue(item, policy) !== "defect") return false;
  }
  for (const item of fq.advisories) {
    if (!item || typeof item !== "object" || typeof item.type !== "string" || !Number.isInteger(item.frame) || item.frame < 0) {
      return false;
    }
    if (maxFrames !== null && maxFrames > 0 && item.frame >= maxFrames) return false;
    // Every row in `advisories` MUST classify as an advisory (prevents hiding return/local/flutter/error defects in advisories)!
    if (classifyFilmQaIssue(item, policy) !== "advisory") return false;
  }
  if (fq.ok !== (fq.defects.length === 0)) return false;
  return true;
}

/**
 * Run Companion's `tools/film-qa` temporal visual scan (single-frame flashes, localized pops,
 * rapid color flicker, unexpected blackouts/whiteouts) respecting declared shot cut boundaries.
 */
export async function runTemporalFilmQa(
  filmMedia,
  boundaries,
  timeline,
  timelineHolds = [],
  fadeWindows = [],
  flashWindows = [],
) {
  const t0 = performance.now();
  const dissolveWindows = (boundaries || [])
    .filter((b) => b?.transition && Number.isFinite(b.transition.startTimeS) && Number.isFinite(b.transition.endTimeS))
    .map((b) => [round(Math.max(0, b.transition.startTimeS - 0.08)), round(b.transition.endTimeS + 0.08)]);
  if (timeline.qa.verify_visual === false) {
    return {
      schema: "bluedraft.editorial.filmqa.v1",
      enabled: false,
      reusedFromPicture: false,
      ok: true,
      defectCount: 0,
      advisoryCount: 0,
      defects: [],
      advisories: [],
      expectedCuts: boundaries.length,
      allowBlackout: Boolean(timeline.qa.allow_blackout),
      allowWhiteout: Boolean(timeline.qa.allow_whiteout),
      ...(fadeWindows.length ? { fadeWindows } : {}),
      ...(flashWindows.length ? { flashWindows } : {}),
      ...(dissolveWindows.length ? { dissolveWindows } : {}),
      wallMs: ms(t0),
    };
  }
  const cutTimes = (boundaries || []).map((b) => b.cutTimeS).filter((t) => Number.isFinite(t));
  const scanned = await scanFilmQa(filmMedia, null, [], { local: true });
  const rawIssues = diagnoseFilmQa(scanned.frames, filmMedia.info, null, null, {
    fps: timeline.fps,
    cuts: cutTimes,
    holds: timelineHolds,
  });

  const defects = [];
  const advisories = [];
  let expectedCuts = 0;

  const policy = {
    allowBlackout: Boolean(timeline.qa.allow_blackout),
    allowWhiteout: Boolean(timeline.qa.allow_whiteout),
    fadeWindows,
    flashWindows,
    dissolveWindows,
  };
  for (const issue of rawIssues) {
    const cls = classifyFilmQaIssue(issue, policy);
    if (cls === "expected") {
      expectedCuts++;
    } else if (cls === "defect") {
      defects.push(issue);
    } else {
      const fadeExempt =
        issue.type === "blackout" &&
        !policy.allowBlackout &&
        fadeWindows.some(([lo, hi]) => Number(issue.time) >= lo - 0.05 && Number(issue.end ?? issue.time) <= hi + 0.05);
      const flashExempt =
        (issue.type === "whiteout" || issue.type === "return") &&
        flashWindows.some(([lo, hi]) => Number(issue.time) >= lo - 0.05 && Number(issue.end ?? issue.time) <= hi + 0.05);
      const dissolveExempt =
        (issue.type === "return" || issue.type === "flutter") &&
        dissolveWindows.some(([lo, hi]) => Number(issue.time) >= lo - 0.06 && Number(issue.end ?? issue.time) <= hi + 0.06);
      advisories.push(
        (issue.type === "blackout" && (policy.allowBlackout || fadeExempt)) ||
          (issue.type === "whiteout" && (policy.allowWhiteout || flashExempt)) ||
          flashExempt ||
          dissolveExempt
          ? {
              ...issue,
              allowed: true,
              ...(fadeExempt
                ? { reason: "declared_fade" }
                : flashExempt
                  ? { reason: "declared_optical_flash" }
                  : dissolveExempt
                    ? { reason: "declared_dissolve" }
                    : {}),
            }
          : issue,
      );
    }
  }

  return {
    schema: "bluedraft.editorial.filmqa.v1",
    enabled: true,
    reusedFromPicture: false,
    ok: defects.length === 0,
    measurementSize: [filmMedia.mw, filmMedia.mh],
    framesScanned: scanned.frames.length,
    expectedCuts,
    defectCount: defects.length,
    advisoryCount: advisories.length,
    defects,
    advisories,
    ...(fadeWindows.length ? { fadeWindows } : {}),
    ...(flashWindows.length ? { flashWindows } : {}),
    ...(dissolveWindows.length ? { dissolveWindows } : {}),
    wallMs: ms(t0),
  };
}

/**
 * Compare two exact decoded frames (used when mixed-GOP shots require decoded filtergraph re-encode)
 * and return their SSIM All score in [0..1].
 */
async function compareSingleFrameSsim(pathA, frameIdxA, pathB, frameIdxB) {
  const { stderr } = await exec(
    "ffmpeg",
    [
      "-hide_banner",
      "-nostdin",
      "-xerror",
      "-v",
      "info",
      "-protocol_whitelist",
      "file,pipe",
      "-i",
      pathA,
      "-i",
      pathB,
      "-filter_complex",
      `[0:v]select='eq(n\\,${frameIdxA})',setpts=PTS-STARTPTS[a];[1:v]select='eq(n\\,${frameIdxB})',setpts=PTS-STARTPTS[b];[a][b]ssim`,
      "-frames:v",
      "1",
      "-f",
      "null",
      "-",
    ],
    EXEC_LIMITS,
  );
  const m = /All:([0-9.]+)/.exec(stderr);
  return m ? Number(m[1]) : 0;
}

function checkCfrCadence(pts, fps, toleranceMs = 2.5) {
  const expectedMs = 1000 / fps;
  let worstErrorMs = 0;
  let worstIndex = -1;
  for (let i = 1; i < pts.length; i++) {
    const dtMs = (pts[i] - pts[i - 1]) * 1000;
    if (!(dtMs > 0)) {
      return { ok: false, worstErrorMs: Infinity, worstIndex: i, reason: `Non-monotonic PTS at frame ${i}` };
    }
    const errMs = Math.abs(dtMs - expectedMs);
    if (errMs > worstErrorMs) {
      worstErrorMs = errMs;
      worstIndex = i;
    }
  }
  return {
    ok: worstErrorMs <= toleranceMs,
    worstErrorMs: round(worstErrorMs),
    worstIndex,
    reason: worstErrorMs <= toleranceMs ? null : `Frame cadence drift ${round(worstErrorMs)} ms at frame ${worstIndex}`,
  };
}

/**
 * Normalize a shot MP4 clip to canonical H.264 High / yuv420p / 1:1 SAR / CFR fps / size / timescale
 * whenever any attribute disagrees, guaranteeing lossless `-f concat -c:v copy` is stream-compatible.
 */
async function normalizeShotClipIfNeeded(srcPath, dstPath, { fps, size, inS = null, outS = null }) {
  const [inspected, streamDetail] = await Promise.all([
    inspect({ path: srcPath, label: path.basename(srcPath) }),
    probeVideoStreamDetail(srcPath),
  ]);
  const targetTs = canonicalTimescaleForFps(fps);
  const expectedTimeBase = `1/${targetTs}`;
  const hasTrim = inS != null || outS != null;
  const dimsMatch = inspected.info.width === size[0] && inspected.info.height === size[1];
  const noRotation = inspected.info.rotation === 0;
  const fpsMatch =
    Math.abs(inspected.info.fps - fps) <= 0.01 &&
    inspected.info.nominalFps != null &&
    Math.abs(inspected.info.nominalFps - fps) <= 0.01;
  const codecMatch = inspected.info.codec === "h264";
  const pixFmtMatch = streamDetail?.pix_fmt === "yuv420p";
  const profileMatch = streamDetail?.profile === "High";
  const sarMatch = !streamDetail?.sample_aspect_ratio || ["1:1", "0:1", "N/A"].includes(streamDetail.sample_aspect_ratio);
  const tsMatch = inspected.info.timeBase === expectedTimeBase;
  const startZero = Math.abs(inspected.info.start) <= 0.0005;
  const cfr = checkCfrCadence(inspected.pts, fps, 2.5);

  const compatible =
    !hasTrim &&
    dimsMatch &&
    noRotation &&
    fpsMatch &&
    codecMatch &&
    pixFmtMatch &&
    profileMatch &&
    sarMatch &&
    tsMatch &&
    startZero &&
    cfr.ok;

  if (compatible && !inspected.info.audio) {
    if (path.resolve(srcPath) !== path.resolve(dstPath)) {
      await copyFileSafe(srcPath, dstPath);
    }
    return { normalized: false, reencoded: false, media: inspected };
  }

  if (compatible && inspected.info.audio) {
    await exec(
      "ffmpeg",
      [
        ...FF_COMMON,
        "-i",
        srcPath,
        "-map",
        "0:v:0",
        "-an",
        "-sn",
        "-c:v",
        "copy",
        "-video_track_timescale",
        String(targetTs),
        "-movflags",
        "+faststart",
        "-y",
        dstPath,
      ],
      EXEC_LIMITS,
    );
    const media = await inspect({ path: dstPath, label: path.basename(dstPath) });
    return { normalized: true, reencoded: false, media };
  }

  const args = [...FF_COMMON];
  if (inS != null) args.push("-ss", String(inS));
  args.push("-i", srcPath);
  if (outS != null) {
    const dur = inS != null ? outS - inS : outS;
    if (!(dur > 0)) throw Object.assign(Error(`Invalid trim range [${inS ?? 0}, ${outS}]`), { status: 400 });
    args.push("-t", String(dur));
  }
  const vf = `scale=${size[0]}:${size[1]}:force_original_aspect_ratio=decrease,pad=${size[0]}:${size[1]}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}`;
  const gop = Math.max(1, Math.round(fps));
  args.push(
    "-map",
    "0:v:0",
    "-an",
    "-sn",
    "-vf",
    vf,
    "-c:v",
    "libx264",
    "-profile:v",
    "high",
    "-g",
    String(gop),
    "-keyint_min",
    String(gop),
    "-sc_threshold",
    "0",
    "-bf",
    "0",
    "-refs",
    "1",
    "-crf",
    "16",
    "-pix_fmt",
    "yuv420p",
    "-video_track_timescale",
    String(targetTs),
    "-movflags",
    "+faststart",
    "-y",
    dstPath,
  );
  await exec("ffmpeg", args, EXEC_LIMITS);
  const media = await inspect({ path: dstPath, label: path.basename(dstPath) });
  return { normalized: true, reencoded: true, media };
}

async function spawnCommand(cmd, args, { cwd, env, onSpawn } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, args, {
      cwd,
      env: env || process.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });
    child.once("spawn", () => {
      if (typeof onSpawn === "function") {
        try {
          onSpawn(child);
        } catch (err) {
          child.kill("SIGKILL");
          rejectPromise(err);
        }
      }
    });
    child.once("error", rejectPromise);
    child.once("close", (code, signal) => {
      if (code === 0) resolvePromise({ stdout, stderr, code, signal });
      else {
        const detail = (stderr || stdout || "").trim().slice(-1200);
        rejectPromise(
          Error(
            `${path.basename(cmd)} exited with ${signal ? `signal ${signal}` : `code ${code}`}${detail ? `: ${detail}` : ""}`,
          ),
        );
      }
    });
  });
}

async function fingerprintEnvironmentSet(setDir, memo = null, allowedRoots = null) {
  if (memo?.has(setDir)) return memo.get(setDir);
  const placementPath = await resolveConfinedPath(setDir, "placement.json", allowedRoots, "placement.json");
  const docPath = await resolveConfinedPath(setDir, "environment.bdenv.json", allowedRoots, "environment.bdenv.json");
  const [placementRaw, placementSha, docSha] = await Promise.all([
    fs.readFile(placementPath, "utf8"),
    sha256File(placementPath),
    sha256File(docPath),
  ]);
  const manifest = JSON.parse(placementRaw);
  const layerNames = (manifest.layers || [])
    .map((entry) => (typeof entry === "string" ? entry : entry?.model))
    .filter(Boolean);
  let skyName = null;
  if (manifest.sky !== undefined && manifest.sky !== null && manifest.sky !== false && manifest.sky !== "") {
    if (manifest.sky !== true && manifest.sky !== "sky.hdr") {
      throw Object.assign(
        Error(
          `Non-canonical placement.json sky value ${JSON.stringify(manifest.sky)} (expected boolean or "sky.hdr" matching renderer mount)`,
        ),
        { status: 400 },
      );
    }
    skyName = "sky.hdr";
  }
  const assetNames = [...layerNames, ...(skyName ? [skyName] : [])];
  const assetHashes = {};
  for (const name of assetNames) {
    const assetPath = await resolveConfinedPath(setDir, name, [setDir], `set asset ${name}`);
    assetHashes[name] = await sha256File(assetPath);
  }
  const fp = { placementSha, docSha, assetHashes };
  memo?.set(setDir, fp);
  return fp;
}

async function probeClipDurationFast(filePath) {
  const { stdout } = await exec(
    "ffprobe",
    [
      "-v",
      "error",
      "-protocol_whitelist",
      "file,pipe",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=duration,nb_frames,avg_frame_rate,r_frame_rate:format=duration",
      "-print_format",
      "json",
      "-i",
      filePath,
    ],
    EXEC_LIMITS,
  );
  const parsed = JSON.parse(stdout);
  const stream = parsed?.streams?.[0] || {};
  const dur = Number(stream.duration ?? parsed?.format?.duration);
  const fps = parseRationalFps(stream.avg_frame_rate) || parseRationalFps(stream.r_frame_rate);
  const nbFrames = Number(stream.nb_frames);
  if (Number.isFinite(dur) && dur > 0) return { durationS: dur, fps, frames: Number.isInteger(nbFrames) ? nbFrames : null };
  if (Number.isInteger(nbFrames) && nbFrames > 0 && fps) return { durationS: nbFrames / fps, fps, frames: nbFrames };
  return null;
}

function collectShotDeclaredHolds(shot, planObj, timelineQaHolds, shotStartS, shotEndS, fps) {
  const combined = [];
  if (Array.isArray(planObj?.holds)) {
    combined.push(...normalizeDeclaredHolds(planObj.holds, fps, null, `shot ${shot.id} plan.holds`));
  }
  if (Array.isArray(shot.holds)) {
    combined.push(...normalizeDeclaredHolds(shot.holds, fps, null, `shot ${shot.id} holds`));
  }
  for (const h of timelineQaHolds || []) {
    const overlapStart = Math.max(shotStartS, h.startS);
    const overlapEnd = Math.min(shotEndS, h.endS);
    if (overlapEnd > overlapStart + 1e-6) {
      combined.push(
        ...normalizeDeclaredHolds(
          [{ start_s: round(overlapStart - shotStartS), end_s: round(overlapEnd - shotStartS), channels: h.channels, reason: h.reason }],
          fps,
          null,
          `shot ${shot.id} qa.holds`,
        ),
      );
    }
  }
  return combined;
}

async function loadSetActorMeta(setDir, memo) {
  if (memo?.has(`meta:${setDir}`)) return memo.get(`meta:${setDir}`);
  const out = { boxes: Object.create(null), wheelDiameters: Object.create(null) };
  try {
    const [plRaw, envRaw] = await Promise.all([
      fs.readFile(path.join(setDir, "placement.json"), "utf8"),
      fs.readFile(path.join(setDir, "environment.bdenv.json"), "utf8"),
    ]);
    const pl = JSON.parse(plRaw);
    const env = JSON.parse(envRaw);
    for (const p of pl.poses || []) {
      if (p?.id && p.motion) {
        out.boxes[p.id] = { size: p.motion.size, center: p.motion.center };
      }
    }
    for (const obj of env.stage?.objects || []) {
      if (obj?.id && Number.isFinite(obj.ride?.diameter)) {
        out.wheelDiameters[obj.id] = obj.ride.diameter * (obj.scale ?? 1);
      }
    }
  } catch {
    // Non-fatal fallback
  }
  memo?.set(`meta:${setDir}`, out);
  return out;
}

/**
 * Fail-fast preflight BEFORE expensive shot/GPU rendering:
 * - Evaluates environment shot plans (WASM, ~10ms) to extract exact durations, action markers, continuity, & motion QA.
 * - Rejects incompatible `audio.score` duration/format, invalid soundstage markers/recordings/duration,
 *   and strict motion/continuity failures BEFORE tracing a single frame!
 */
async function preflightTimelineBeforeRender(timeline, ctx) {
  const t0 = performance.now();
  const baseDir = ctx.timelineDir;
  const preflightByShotId = new Map();
  const preflightShots = [];
  let allDurationsKnown = true;
  let cursorS = 0;

  for (const shot of timeline.shots) {
    if (shot.kind === "environment_shot") {
      const setDir = await resolveConfinedPath(baseDir, shot.set, ctx.allowedRoots, `shot ${shot.id} set`);
      const planObj =
        typeof shot.plan === "string"
          ? JSON.parse(
              await fs.readFile(await resolveConfinedPath(baseDir, shot.plan, ctx.allowedRoots, `shot ${shot.id} plan`), "utf8"),
            )
          : structuredClone(shot.plan);
      if (planObj.geometry_reuse !== undefined && typeof planObj.geometry_reuse !== "boolean") {
        throw Object.assign(Error(`environment_shot ${shot.id} plan.geometry_reuse must be a boolean`), { status: 400 });
      }
      const [setFp, planned, setActorMeta] = await Promise.all([
        fingerprintEnvironmentSet(setDir, ctx.setFingerprintMemo, ctx.allowedRoots),
        planShot(setDir, planObj),
        loadSetActorMeta(setDir, ctx.setFingerprintMemo),
      ]);
      const setKey = stableHash(setFp);
      const shotFps = Number(planObj.fps || timeline.fps);
      const durS = planned.frames.length / shotFps;
      const framesAtTimelineFps = Math.max(1, Math.round(durS * timeline.fps));
      const shotStartS = cursorS;
      const shotEndS = cursorS + framesAtTimelineFps / timeline.fps;
      const combinedHolds = collectShotDeclaredHolds(shot, planObj, timeline.qa.holds, shotStartS, shotEndS, shotFps);
      const actionMarkers = extractEnvironmentLocalMarkers(planObj, planned.frames);
      const kinematicSamples = extractEnvironmentKinematicSamples(planObj, planned.frames);
      const continuityState = summarizeEnvironmentShotContinuity(planObj, planned.frames, setKey);
      const motionQa = analyzeEnvironmentFramesMotion(planned.frames, {
        fps: shotFps,
        plan: planObj,
        holds: combinedHolds,
        minHoldS: timeline.qa.min_hold_s,
      });
      const subjectId = shot.direction?.subject || planObj.camera?.direct?.subject || planObj.travel?.actor || null;
      const cinematography = analyzeShotCinematography(planned.frames, {
        fps: shotFps,
        aspect: timeline.size[0] / Math.max(1, timeline.size[1]),
        subjectId,
        subjectBox: subjectId ? setActorMeta.boxes[subjectId] || null : null,
        direction: shot.direction || null,
      });
      const travelActor = planObj.travel?.actor || null;
      const physicsQa = validateShotPhysics(planned.frames, {
        fps: shotFps,
        wheelDiameter: travelActor ? setActorMeta.wheelDiameters[travelActor] || null : null,
        actorId: travelActor,
        contactSamples: planned.contactSamples || null,
      });
      const rec = {
        id: shot.id,
        kind: shot.kind,
        setDir,
        setFp,
        setKey,
        planObj,
        evaluatedFrames: planned.frames,
        framesTotal: framesAtTimelineFps,
        duration: round(framesAtTimelineFps / timeline.fps),
        shotStartS: round(shotStartS),
        actionMarkers,
        kinematicSamples,
        continuityState,
        continuity: shot.continuity || null,
        direction: shot.direction || null,
        cinematography,
        physicsQa,
        motionQa,
        staticScene: Boolean(shot.static),
      };
      preflightByShotId.set(shot.id, rec);
      preflightShots.push(rec);
      cursorS = shotEndS;
    } else if (shot.kind === "stage_shot") {
      let planObj = shot.plan;
      let planBaseDir = baseDir;
      if (typeof shot.plan === "string") {
        const planPath = await resolveConfinedPath(baseDir, shot.plan, ctx.allowedRoots, `stage_shot ${shot.id} plan`, { kind: "file" });
        planObj = JSON.parse(await fs.readFile(planPath, "utf8"));
        planBaseDir = path.dirname(planPath);
      }
      const preStage = await preflightStageShot(planObj, {
        baseDir: planBaseDir,
        allowedRoots: ctx.allowedRoots,
        resolveConfinedPath,
        label: `stage_shot ${shot.id}`,
      });
      const durS = preStage.durationS;
      const framesTotal = Math.max(1, Math.round(durS * timeline.fps));
      const evaluatedFrames = evaluateStageShotCinematographyFrames(preStage);
      const subjectId = shot.direction?.subject || preStage.spec.cinema?.intent.subjectId || preStage.resolvedActors[0]?.id || null;
      const cinematography = analyzeShotCinematography(evaluatedFrames, {
        fps: preStage.spec.fps,
        aspect: timeline.size[0] / Math.max(1, timeline.size[1]),
        subjectId,
        subjectBox: subjectId ? preStage.actorBoxes[subjectId] || null : null,
        direction: shot.direction || null,
      });
      const rec = {
        id: shot.id,
        kind: shot.kind,
        planBaseDir,
        preStage,
        evaluatedFrames,
        framesTotal,
        duration: round(framesTotal / timeline.fps),
        shotStartS: round(cursorS),
        actionMarkers: preStage.actionMarkers,
        continuityState: null,
        continuity: shot.continuity || null,
        direction: shot.direction || null,
        cinematography,
        motionQa: null,
        staticScene: Boolean(shot.static),
      };
      preflightByShotId.set(shot.id, rec);
      preflightShots.push(rec);
      cursorS += framesTotal / timeline.fps;
    } else if (shot.kind === "clip") {
      const confinedClipInput = await resolveConfinedPath(baseDir, shot.path, ctx.allowedRoots, `clip shot ${shot.id} path`);
      const resolved = await resolveSource(confinedClipInput);
      const probed = await probeClipDurationFast(resolved.path).catch(() => null);
      if (probed && Number.isFinite(probed.durationS)) {
        const trimIn = Number.isFinite(shot.in_s) ? shot.in_s : 0;
        const trimOut = Number.isFinite(shot.out_s) ? Math.min(shot.out_s, probed.durationS) : probed.durationS;
        const durS = Math.max(0, trimOut - trimIn);
        if (!(durS > 0)) {
          throw Object.assign(
            Error(`clip shot ${shot.id} trim [${trimIn}s, ${trimOut}s] yields empty duration (source ${round(probed.durationS)}s)`),
            { status: 400 },
          );
        }
        const framesTotal = Math.max(1, Math.round(durS * timeline.fps));
        const rec = {
          id: shot.id,
          kind: shot.kind,
          framesTotal,
          duration: round(framesTotal / timeline.fps),
          shotStartS: round(cursorS),
          actionMarkers: [],
          continuityState: null,
          continuity: shot.continuity || null,
          motionQa: null,
          staticScene: Boolean(shot.static),
        };
        preflightByShotId.set(shot.id, rec);
        preflightShots.push(rec);
        cursorS += framesTotal / timeline.fps;
      } else {
        allDurationsKnown = false;
        preflightShots.push({ id: shot.id, kind: shot.kind, framesTotal: 0, duration: 0, shotStartS: round(cursorS) });
      }
    } else if (shot.kind === "stage_shot") {
      let planObj = shot.plan;
      let planBaseDir = baseDir;
      if (typeof shot.plan === "string") {
        const planPath = await resolveConfinedPath(baseDir, shot.plan, allowedRoots, `stage_shot ${shot.id} plan`, { kind: "file" });
        planObj = JSON.parse(await fs.readFile(planPath, "utf8"));
        planBaseDir = path.dirname(planPath);
      }
      const spec = validateStageShotPlan(planObj, {
        defaultFps: timeline.fps,
        defaultSize: timeline.size,
        label: `stage_shot ${shot.id}`,
      });
      if (spec.env.path) {
        await resolveConfinedPath(planBaseDir, spec.env.path, allowedRoots, `stage_shot ${shot.id} env.path`, { kind: "file" });
      }
      for (const actor of spec.actors) {
        await resolveConfinedPath(planBaseDir, actor.model, allowedRoots, `stage_shot ${shot.id} actor ${actor.id} model`, { kind: "file" });
      }
    } else if (shot.kind === "reel") {
      const projectDir = await resolveConfinedPath(baseDir, shot.project, ctx.allowedRoots, `reel shot ${shot.id} project`);
      const opts = {
        ...(shot.options || {}),
        fps: shot.options?.fps ?? timeline.fps,
        res: shot.options?.res ?? `${timeline.size[0]}x${timeline.size[1]}`,
      };
      const confinedModel = opts.model
        ? await resolveConfinedPath(
            projectDir,
            opts.model,
            ctx.allowedRoots ? [...ctx.allowedRoots, projectDir] : [projectDir],
            `reel ${shot.id} model`,
          )
        : null;
      const glbPath = await resolveProjectGlb(projectDir, confinedModel);
      const glbReal = await resolveConfinedPath(
        projectDir,
        glbPath,
        ctx.allowedRoots ? [...ctx.allowedRoots, projectDir] : [projectDir],
        `reel ${shot.id} model`,
      );
      const reelPlan = await planSequenceReelJob(glbReal, opts);
      const actionMarkers = extractReelLocalMarkers(reelPlan.job);
      const reelFrames = Number(reelPlan.job?.frames ?? opts.frames);
      const reelFps = Number(reelPlan.job?.fps ?? opts.fps ?? timeline.fps);
      if (Number.isInteger(reelFrames) && reelFrames > 0) {
        const durS = reelFrames / reelFps;
        const framesTotal = Math.max(1, Math.round(durS * timeline.fps));
        const rec = {
          id: shot.id,
          kind: shot.kind,
          projectDir,
          glbReal,
          opts,
          reelPlan,
          framesTotal,
          duration: round(framesTotal / timeline.fps),
          shotStartS: round(cursorS),
          actionMarkers,
          continuityState: null,
          continuity: shot.continuity || null,
          motionQa: null,
          staticScene: Boolean(shot.static),
        };
        preflightByShotId.set(shot.id, rec);
        preflightShots.push(rec);
        cursorS += framesTotal / timeline.fps;
      } else {
        allDurationsKnown = false;
        preflightShots.push({
          id: shot.id,
          kind: shot.kind,
          framesTotal: 0,
          duration: 0,
          shotStartS: round(cursorS),
          actionMarkers,
        });
      }
    } else if (shot.kind === "custom") {
      const customFrames = Number(shot.spec?.frames);
      if (Number.isInteger(customFrames) && customFrames > 0) {
        const framesTotal = customFrames;
        const rec = {
          id: shot.id,
          kind: shot.kind,
          framesTotal,
          duration: round(framesTotal / timeline.fps),
          shotStartS: round(cursorS),
          actionMarkers: [],
          continuityState: null,
          continuity: shot.continuity || null,
          motionQa: null,
          staticScene: Boolean(shot.static),
        };
        preflightByShotId.set(shot.id, rec);
        preflightShots.push(rec);
        cursorS += framesTotal / timeline.fps;
      } else {
        allDurationsKnown = false;
        preflightShots.push({ id: shot.id, kind: shot.kind, framesTotal: 0, duration: 0, shotStartS: round(cursorS) });
      }
    }
  }

  const totalOverlapFrames = (timeline.transitions || []).reduce(
    (acc, tr) => acc + Math.max(1, Math.round(tr.duration_s * timeline.fps)),
    0,
  );
  const expectedDurationS = round(Math.max(0, cursorS - totalOverlapFrames / timeline.fps));
  const expectedSampleCount = Math.round(expectedDurationS * RATE);

  // Fail-fast audio compatibility validation BEFORE any expensive shot/GPU rendering!
  if (timeline.audio && allDurationsKnown && expectedDurationS > 0) {
    if (timeline.audio.score) {
      const scorePath = await resolveConfinedPath(baseDir, timeline.audio.score, ctx.allowedRoots, "audio.score", {
        kind: "file",
      });
      const decodedScore = await decodeAudio({ path: scorePath, label: path.basename(scorePath) });
      const { rate, channels, gaps, segments } = decodedScore;
      if (rate !== RATE || gaps.length || segments.length !== 1 || ![1, 2].includes(channels)) {
        throw Object.assign(
          Error(
            `Incompatible audio.score format (${rate} Hz, ${channels}ch, gaps=${gaps.length}): use continuous mono/stereo 48 kHz WAV`,
          ),
          { status: 400, preflightFailed: true },
        );
      }
      const [{ t, count: length }] = segments;
      const actualDurS = round((t + length) / RATE);
      const scoreFit = validateScoreFitSpec(timeline.audio.score_fit);
      if (!scoreFit || scoreFit.mode === "strict") {
        if (Math.abs(t) > RATE * 0.04 || Math.abs(t + length - expectedSampleCount) > RATE * 0.06) {
          throw Object.assign(
            Error(
              `Incompatible audio.score duration before render: score is ${actualDurS}s (start ${round(t / RATE)}s, ${length} samples) vs expected timeline picture ${expectedDurationS}s (${expectedSampleCount} samples, tolerance ±0.06s)`,
            ),
            { status: 400, preflightFailed: true },
          );
        }
      } else {
        const srcOffset = Math.round((scoreFit.offset_s || 0) * RATE);
        if (srcOffset >= length) {
          throw Object.assign(
            Error(`Incompatible audio.score_fit.offset_s (${scoreFit.offset_s}s) >= score duration (${actualDurS}s)`),
            { status: 400, preflightFailed: true },
          );
        }
        const avail = length - srcOffset;
        if (scoreFit.mode === "trim" && avail < expectedSampleCount - Math.round(RATE * 0.06)) {
          throw Object.assign(
            Error(
              `Incompatible audio.score duration for score_fit="trim": ${round(avail / RATE)}s available vs ${expectedDurationS}s picture (use "loop" or "pad")`,
            ),
            { status: 400, preflightFailed: true },
          );
        }
      }
    }

    if (timeline.audio.soundstage) {
      let soundstageScene;
      let recordingsDir;
      if (typeof timeline.audio.soundstage === "string") {
        const scenePath = await resolveConfinedPath(baseDir, timeline.audio.soundstage, ctx.allowedRoots, "audio.soundstage", {
          kind: "file",
        });
        soundstageScene = JSON.parse(await fs.readFile(scenePath, "utf8"));
        recordingsDir = timeline.audio.recordings_dir
          ? await resolveConfinedPath(baseDir, timeline.audio.recordings_dir, ctx.allowedRoots, "audio.recordings_dir", {
              kind: "dir",
            })
          : path.dirname(scenePath);
      } else {
        soundstageScene = structuredClone(timeline.audio.soundstage);
        recordingsDir = timeline.audio.recordings_dir
          ? await resolveConfinedPath(baseDir, timeline.audio.recordings_dir, ctx.allowedRoots, "audio.recordings_dir", {
              kind: "dir",
            })
          : baseDir;
      }
      if (soundstageScene.duration === undefined || soundstageScene.duration === "auto") {
        soundstageScene.duration = expectedDurationS;
      } else if (Math.abs(Number(soundstageScene.duration) - expectedDurationS) > 1 / Math.max(1, timeline.fps) + 1e-4) {
        throw Object.assign(
          Error(
            `Explicit soundstage duration (${soundstageScene.duration}s) disagrees with expected timeline picture duration (${expectedDurationS}s) before render`,
          ),
          { status: 400, preflightFailed: true },
        );
      }
      for (const ev of soundstageScene.events || []) {
        if (ev.voice === "recording" && ev.recording) {
          await resolveRecordingPath(recordingsDir, ev.recording);
        }
      }
      const registry = buildTimelineMarkerRegistry(timeline, preflightShots, expectedDurationS, null);
      const resolved = resolveSoundstageWithMarkers(soundstageScene, registry, expectedDurationS, { rate: RATE });
      parseScene(resolved.scene);
    }
  }

  // Fail-fast strict motion & continuity checks BEFORE rendering when strict modes are enabled.
  if (timeline.qa.verify_motion && timeline.qa.strict_motion) {
    const preMotion = aggregateTimelineMotionQa(preflightShots, {
      enabled: true,
      fps: timeline.fps,
      minHoldS: timeline.qa.min_hold_s,
    });
    if (!preMotion.ok) {
      throw Object.assign(
        Error(`Strict motion QA failed before render: ${preMotion.defects.map((d) => d.detail).join("; ")}`),
        { status: 400, preflightFailed: true, motionQa: preMotion },
      );
    }
  }
  if (timeline.qa.verify_continuity && timeline.qa.strict_continuity) {
    const preCont = validateEditorialContinuity(preflightShots, {
      enabled: true,
      maxStationGapM: timeline.qa.max_station_gap_m,
      maxClipGap: timeline.qa.max_clip_gap,
    });
    if (!preCont.ok) {
      throw Object.assign(
        Error(`Strict continuity QA failed before render: ${preCont.defects.map((d) => d.detail).join("; ")}`),
        { status: 400, preflightFailed: true, continuityQa: preCont },
      );
    }
  }
  if (timeline.qa.verify_cinematography && timeline.qa.strict_cinematography) {
    const preCine = validateEditorialCinematography(preflightShots, { enabled: true });
    if (!preCine.ok) {
      throw Object.assign(
        Error(`Strict cinematography QA failed before render: ${preCine.defects.map((d) => d.detail).join("; ")}`),
        { status: 400, preflightFailed: true, cinematographyQa: preCine },
      );
    }
  }
  if (timeline.qa.verify_physics && timeline.qa.strict_physics) {
    const physDefects = preflightShots.flatMap((s) => (s.physicsQa?.defects || []).map((d) => ({ ...d, shotId: s.id })));
    if (physDefects.length > 0) {
      throw Object.assign(
        Error(`Strict physics QA failed before render: ${physDefects.map((d) => d.detail).join("; ")}`),
        { status: 400, preflightFailed: true },
      );
    }
  }

  return {
    preflightByShotId,
    expectedDurationS: allDurationsKnown ? expectedDurationS : null,
    wallMs: ms(t0),
  };
}

/**
 * Resolve and materialize a single shot's picture clip into `shotWorkDir/clip.mp4`.
 * In `dryRun: true`, performs read-only cache checks (`editorialCache.has`) with ZERO disk writes.
 */
async function buildShotPicture(shot, timeline, ctx) {
  const t0 = performance.now();
  const baseDir = ctx.timelineDir;
  let shotWorkDir = null;
  let clipDest = null;
  if (!ctx.dryRun) {
    shotWorkDir = path.join(ctx.candidate.dir, "shots", shot.id);
    await fs.mkdir(shotWorkDir, { recursive: true });
    clipDest = path.join(shotWorkDir, "clip.mp4");
  }

  if (shot.kind === "environment_shot") {
    const pre = ctx.preflightByShotId?.get(shot.id) || null;
    const setDir = pre?.setDir ?? (await resolveConfinedPath(baseDir, shot.set, ctx.allowedRoots, `shot ${shot.id} set`));
    const planObj =
      pre?.planObj
        ? structuredClone(pre.planObj)
        : typeof shot.plan === "string"
          ? JSON.parse(await fs.readFile(await resolveConfinedPath(baseDir, shot.plan, ctx.allowedRoots, `shot ${shot.id} plan`), "utf8"))
          : structuredClone(shot.plan);
    const [setFp, jolteonStamp, envRuntime] = await Promise.all([
      pre?.setFp ? Promise.resolve(pre.setFp) : fingerprintEnvironmentSet(setDir, ctx.setFingerprintMemo, ctx.allowedRoots),
      resolveBinaryStamp("jolteon"),
      computeEnvironmentRuntimeStamp(Boolean(planObj.air)),
    ]);

    // Strip pure-QA / reuse-mode annotations (`holds`, `geometry_reuse`) from `shotKey`
    // because neither changes rendered pixels — declaring an intentional hold preserves cache hits!
    const { holds: _planHolds, geometry_reuse: _geoReuse, ...pixelPlan } = planObj;
    const shotKey = stableHash({
      kind: "environment_shot",
      setFp,
      plan: pixelPlan,
      targetFps: timeline.fps,
      targetSize: timeline.size,
      jolteonStamp,
      envRuntime,
      encoder: ctx.encoder,
    });

    const setKey = pre?.setKey ?? stableHash(setFp);
    const shotFps = Number(planObj.fps || timeline.fps);
    const shotStartS = pre?.shotStartS ?? 0;
    const shotDurEst = (pre?.framesTotal ?? planObj.frames) / timeline.fps;
    const combinedHolds = collectShotDeclaredHolds(shot, planObj, timeline.qa.holds, shotStartS, shotStartS + shotDurEst, shotFps);

    if (ctx.dryRun) {
      const cached = await ctx.editorialCache.has("shot-picture", shotKey, ["clip.mp4"]);
      return {
        id: shot.id,
        kind: shot.kind,
        key: shotKey,
        cacheHit: Boolean(cached),
        dryRun: true,
        framesTotal: cached?.frames ?? planObj.frames,
        framesTraced: cached ? 0 : planObj.frames,
        framesExecuted: cached ? 0 : planObj.frames,
        framesGeometryReused: 0,
        framesCached: cached ? cached.frames : 0,
        wallMs: ms(t0),
      };
    }

    const cached = await ctx.editorialCache.get("shot-picture", shotKey, { "clip.mp4": clipDest });
    if (cached) {
      const evaluatedFrames = pre?.evaluatedFrames ?? (await planShot(setDir, planObj)).frames;
      const motionQa = analyzeEnvironmentFramesMotion(evaluatedFrames, {
        fps: shotFps,
        plan: planObj,
        holds: combinedHolds,
        rawRenderFrames: cached.rawRenderSummary ?? null,
        compositedFrames: cached.compositedSummary ?? null,
        minHoldS: timeline.qa.min_hold_s,
      });
      return {
        id: shot.id,
        kind: shot.kind,
        key: shotKey,
        cacheHit: true,
        framesTotal: cached.frames,
        framesTraced: 0,
        framesExecuted: 0,
        framesGeometryReused: 0,
        framesCached: cached.frames,
        videoReencoded: false,
        duration: cached.duration,
        pictureSha256: cached.hashes["clip.mp4"],
        clipPath: clipDest,
        info: cached.info,
        pts: cached.pts,
        actionMarkers: pre?.actionMarkers ?? cached.actionMarkers ?? extractEnvironmentLocalMarkers(planObj, evaluatedFrames),
        kinematicSamples: pre?.kinematicSamples ?? cached.kinematicSamples ?? extractEnvironmentKinematicSamples(planObj, evaluatedFrames),
        continuityState: pre?.continuityState ?? cached.continuityState ?? summarizeEnvironmentShotContinuity(planObj, evaluatedFrames, setKey),
        continuity: shot.continuity || null,
        direction: shot.direction || null,
        cinematography: pre?.cinematography ?? cached.cinematography ?? null,
        physicsQa: pre?.physicsQa ?? cached.physicsQa ?? null,
        motionQa,
        holds: combinedHolds,
        staticScene: Boolean(shot.static),
        wallMs: ms(t0),
      };
    }

    const planFile = path.join(shotWorkDir, "plan.json");
    await atomicWriteJson(planFile, planObj);
    const renderOut = path.join(shotWorkDir, "env_shot_out");
    const envArgs = [
      COMPANION_BIN,
      "environment",
      "shot",
      setDir,
      "--plan",
      planFile,
      "--out",
      renderOut,
      "--video",
      "--cache",
      ctx.shotCacheDir,
    ];
    if (shot.cacheMb != null) envArgs.push("--cache-mb", String(shot.cacheMb));
    if (planObj.geometry_reuse === false) envArgs.push("--no-geometry-reuse");

    await spawnCommand(process.execPath, envArgs, {
      cwd: baseDir,
      env: process.env,
      onSpawn: ctx.onWorkerSpawn ? (child) => ctx.onWorkerSpawn(child, shot) : undefined,
    });

    const shotReport = JSON.parse(await fs.readFile(path.join(renderOut, "shot.json"), "utf8"));
    const renderLog = await fs
      .readFile(path.join(renderOut, "render.json"), "utf8")
      .then((t) => JSON.parse(t))
      .catch(() => null);
    const geoStats = shotReport.geometry_reuse || null;
    const rawHits = Number(geoStats?.raw_cache_hits ?? shotReport.cache?.raw?.hits ?? 0);
    const framesGeometryReused = Number(geoStats?.total_reused ?? 0);
    const framesExecuted = Number(
      geoStats?.executed ?? shotReport.cache?.raw?.misses ?? shotReport.selected?.length ?? planObj.frames,
    );
    const motionPath = path.join(renderOut, "motion.mp4");
    const norm = await normalizeShotClipIfNeeded(motionPath, clipDest, {
      fps: timeline.fps,
      size: timeline.size,
    });

    const evaluatedFrames = pre?.evaluatedFrames ?? (await planShot(setDir, planObj)).frames;
    const rawRenderSummary = Array.isArray(renderLog?.frames)
      ? renderLog.frames.map((r) => ({
          frame: r.frame,
          response: {
            frame: r.response?.frame ?? r.frame,
            png_sha256: r.response?.png_sha256 ?? null,
            depth_sha256: r.response?.depth_sha256 ?? null,
            mask_sha256: r.response?.mask_sha256 ?? null,
          },
        }))
      : null;
    const compositedSummary = Array.isArray(shotReport.air?.results)
      ? shotReport.air.results.map((r) => ({ frame: r.frame, png_sha256: r.png_sha256 ?? null }))
      : null;
    const actionMarkers = pre?.actionMarkers ?? shotReport.action_markers ?? extractEnvironmentLocalMarkers(planObj, evaluatedFrames);
    const kinematicSamples = pre?.kinematicSamples ?? extractEnvironmentKinematicSamples(planObj, evaluatedFrames);
    const continuityState = pre?.continuityState ?? summarizeEnvironmentShotContinuity(planObj, evaluatedFrames, setKey);
    const cinematography = pre?.cinematography ?? null;
    const physicsQa = pre?.physicsQa ?? null;
    const motionQa = analyzeEnvironmentFramesMotion(evaluatedFrames, {
      fps: shotFps,
      plan: planObj,
      holds: combinedHolds,
      rawRenderFrames: rawRenderSummary,
      compositedFrames: compositedSummary,
      minHoldS: timeline.qa.min_hold_s,
    });

    const meta = await ctx.editorialCache.put(
      "shot-picture",
      shotKey,
      { "clip.mp4": clipDest },
      {
        shotId: shot.id,
        kind: shot.kind,
        frames: norm.media.info.frames,
        duration: norm.media.info.duration,
        info: norm.media.info,
        pts: norm.media.pts,
        actionMarkers,
        kinematicSamples,
        continuityState,
        cinematography,
        physicsQa,
        rawRenderSummary,
        compositedSummary,
      },
    );

    // Clean up redundant uncompressed frame PNG directories inside staged `env_shot_out`
    // (verified plates live in bounded `.cache/shot-cache`; `shot.json`, `render.json`, `clip.mp4` remain).
    for (const sub of ["raw", "depth", "mask", "frames"]) {
      await fs.rm(path.join(renderOut, sub), { recursive: true, force: true }).catch(() => {});
    }

    return {
      id: shot.id,
      kind: shot.kind,
      key: shotKey,
      cacheHit: false,
      framesTotal: norm.media.info.frames,
      framesTraced: framesExecuted,
      framesExecuted,
      framesGeometryReused,
      framesCached: rawHits + framesGeometryReused,
      videoReencoded: Boolean(norm.reencoded || !shotReport.movie?.hit),
      duration: norm.media.info.duration,
      pictureSha256: meta.hashes["clip.mp4"],
      clipPath: clipDest,
      info: norm.media.info,
      pts: norm.media.pts,
      shotCacheStats: shotReport.cache ?? null,
      geometryReuse: geoStats,
      actionMarkers,
      kinematicSamples,
      continuityState,
      continuity: shot.continuity || null,
      direction: shot.direction || null,
      cinematography,
      physicsQa,
      motionQa,
      holds: combinedHolds,
      staticScene: Boolean(shot.static),
      wallMs: ms(t0),
    };
  }

  if (shot.kind === "stage_shot") {
    const pre = ctx.preflightByShotId?.get(shot.id) || null;
    let planBaseDir = pre?.planBaseDir ?? baseDir;
    let preStage = pre?.preStage ?? null;
    if (!preStage) {
      let planObj = shot.plan;
      if (typeof shot.plan === "string") {
        const planPath = await resolveConfinedPath(baseDir, shot.plan, ctx.allowedRoots, `stage_shot ${shot.id} plan`, { kind: "file" });
        planObj = JSON.parse(await fs.readFile(planPath, "utf8"));
        planBaseDir = path.dirname(planPath);
      }
      preStage = await preflightStageShot(planObj, {
        baseDir: planBaseDir,
        allowedRoots: ctx.allowedRoots,
        resolveConfinedPath,
        label: `stage_shot ${shot.id}`,
      });
    }
    const jolteonStamp = await resolveBinaryStamp(process.env.JOLTEON_BIN || "jolteon");
    const shotKey = stableHash({
      kind: "stage_shot",
      fingerprint: preStage.fingerprint,
      targetFps: timeline.fps,
      targetSize: timeline.size,
      jolteonStamp,
      encoder: ctx.encoder,
    });

    if (ctx.dryRun) {
      const cached = await ctx.editorialCache.has("shot-picture", shotKey, ["clip.mp4"]);
      return {
        id: shot.id,
        kind: shot.kind,
        key: shotKey,
        cacheHit: Boolean(cached),
        dryRun: true,
        framesTotal: cached?.frames ?? preStage.spec.frames,
        framesTraced: cached ? 0 : preStage.spec.frames,
        framesExecuted: cached ? 0 : preStage.spec.frames,
        framesGeometryReused: 0,
        framesCached: cached ? cached.frames : 0,
        wallMs: ms(t0),
      };
    }

    // A cached MP4 cannot supply the lossless frames or the cinema receipt
    // needed for a viewport comparison. The stage can reuse checked PNGs.
    const cached = ctx.requireStageFrames ? null :
      await ctx.editorialCache.get("shot-picture", shotKey, { "clip.mp4": clipDest });
    const stageCine =
      pre?.cinematography ??
      analyzeShotCinematography(evaluateStageShotCinematographyFrames(preStage), {
        fps: preStage.spec.fps,
        aspect: timeline.size[0] / Math.max(1, timeline.size[1]),
        subjectId: shot.direction?.subject || preStage.spec.cinema?.intent.subjectId || preStage.resolvedActors[0]?.id || null,
        subjectBox: preStage.actorBoxes[shot.direction?.subject || preStage.spec.cinema?.intent.subjectId || preStage.resolvedActors[0]?.id] || null,
        direction: shot.direction || null,
      });
    if (cached) {
      return {
        id: shot.id,
        kind: shot.kind,
        key: shotKey,
        cacheHit: true,
        framesTotal: cached.frames,
        framesTraced: 0,
        framesExecuted: 0,
        framesGeometryReused: 0,
        framesCached: cached.frames,
        videoReencoded: false,
        duration: cached.duration,
        pictureSha256: cached.hashes["clip.mp4"],
        clipPath: clipDest,
        info: cached.info,
        pts: cached.pts,
        actionMarkers: pre?.actionMarkers ?? cached.actionMarkers ?? preStage.actionMarkers,
        direction: shot.direction || null,
        cinemaDirection: cached.cinemaDirection,
        cinematography: stageCine,
        wallMs: ms(t0),
      };
    }

    const stageWorkDir = path.join(shotWorkDir, "stage_out");
    const rawVideo = path.join(shotWorkDir, "stage_raw.mp4");
    const stageRes = await renderStageShot({
      preflight: preStage,
      signal: ctx.signal, onFrame: ctx.onFrame ? (n,total)=>ctx.onFrame(n,total,shot.id) : undefined,
      workDir: stageWorkDir,
      cacheDir: ctx.cacheRoot,
      outMp4Path: rawVideo,
      targetTimescale: canonicalTimescaleForFps(timeline.fps),
    });
    const norm = await normalizeShotClipIfNeeded(rawVideo, clipDest, {
      fps: timeline.fps,
      size: timeline.size,
    });
    const meta = await ctx.editorialCache.put(
      "shot-picture",
      shotKey,
      { "clip.mp4": clipDest },
      {
        shotId: shot.id,
        kind: shot.kind,
        frames: norm.media.info.frames,
        duration: norm.media.info.duration,
        info: norm.media.info,
        pts: norm.media.pts,
        actionMarkers: preStage.actionMarkers,
        cinemaDirection: stageRes.direction,
      },
    );
    return {
      id: shot.id,
      kind: shot.kind,
      key: shotKey,
      cacheHit: false,
      framesTotal: norm.media.info.frames,
      framesTraced: stageRes.framesTraced,
      framesExecuted: stageRes.framesTraced,
      framesGeometryReused: 0,
      framesCached: stageRes.framesCached,
      videoReencoded: norm.reencoded,
      duration: norm.media.info.duration,
      pictureSha256: meta.hashes["clip.mp4"],
      clipPath: clipDest,
      info: norm.media.info,
      pts: norm.media.pts,
      actionMarkers: preStage.actionMarkers,
      direction: shot.direction || null,
      cinemaDirection: stageRes.direction,
      cinematography: stageCine,
      wallMs: ms(t0),
    };
  }

  if (shot.kind === "reel") {
    const pre = ctx.preflightByShotId?.get(shot.id) || null;
    const projectDir =
      pre?.projectDir ?? (await resolveConfinedPath(baseDir, shot.project, ctx.allowedRoots, `reel shot ${shot.id} project`));
    const opts = pre?.opts ?? {
      ...(shot.options || {}),
      fps: shot.options?.fps ?? timeline.fps,
      res: shot.options?.res ?? `${timeline.size[0]}x${timeline.size[1]}`,
    };
    let glbReal = pre?.glbReal ?? null;
    if (!glbReal) {
      const confinedModel = opts.model
        ? await resolveConfinedPath(
            projectDir,
            opts.model,
            ctx.allowedRoots ? [...ctx.allowedRoots, projectDir] : [projectDir],
            `reel ${shot.id} model`,
          )
        : null;
      const glbPath = await resolveProjectGlb(projectDir, confinedModel);
      glbReal = await resolveConfinedPath(
        projectDir,
        glbPath,
        ctx.allowedRoots ? [...ctx.allowedRoots, projectDir] : [projectDir],
        `reel ${shot.id} model`,
      );
    }
    const glbSha = await sha256File(glbReal);

    // Confine & hash ANY non-preset env path (including extensionless symlinks/files or paths with `/` or `.`).
    // Only bare alphanumeric preset tokens with no local file match bypass file confinement.
    let envFilePath = null;
    let envFileSha = null;
    if (typeof opts.env === "string" && opts.env.trim() && opts.env !== "auto") {
      const envStr = opts.env.trim();
      const looksLikePresetToken = /^[a-z0-9_-]+$/i.test(envStr);
      const localCandidate = path.resolve(projectDir, envStr);
      const localExists = await fs.lstat(localCandidate).then(() => true).catch(() => false);
      if (!looksLikePresetToken || localExists) {
        envFilePath = await resolveConfinedPath(
          projectDir,
          envStr,
          ctx.allowedRoots ? [...ctx.allowedRoots, projectDir] : null,
          `reel ${shot.id} env`,
        );
        envFileSha = await sha256File(envFilePath);
      }
    }

    const jolteonBin = process.env.JOLTEON_BIN || "jolteon";
    const jolteonStamp = await resolveBinaryStamp(jolteonBin);
    const shotKey = stableHash({
      kind: "reel",
      glbSha,
      envFileSha,
      opts,
      targetFps: timeline.fps,
      targetSize: timeline.size,
      jolteonStamp,
      encoder: ctx.encoder,
    });

    if (ctx.dryRun) {
      const cached = await ctx.editorialCache.has("shot-picture", shotKey, ["clip.mp4"]);
      return {
        id: shot.id,
        kind: shot.kind,
        key: shotKey,
        cacheHit: Boolean(cached),
        dryRun: true,
        framesTotal: cached?.frames ?? opts.frames ?? 48,
        framesTraced: cached ? 0 : opts.frames ?? 48,
        framesExecuted: cached ? 0 : opts.frames ?? 48,
        framesGeometryReused: 0,
        framesCached: cached ? cached.frames : 0,
        wallMs: ms(t0),
      };
    }

    const cached = await ctx.editorialCache.get("shot-picture", shotKey, { "clip.mp4": clipDest });
    if (cached) {
      const actionMarkers =
        pre?.actionMarkers ??
        (Array.isArray(cached.actionMarkers)
          ? cached.actionMarkers
          : extractReelLocalMarkers((await planSequenceReelJob(glbReal, opts)).job));
      return {
        id: shot.id,
        kind: shot.kind,
        key: shotKey,
        cacheHit: true,
        framesTotal: cached.frames,
        framesTraced: 0,
        framesExecuted: 0,
        framesGeometryReused: 0,
        framesCached: cached.frames,
        videoReencoded: false,
        duration: cached.duration,
        pictureSha256: cached.hashes["clip.mp4"],
        clipPath: clipDest,
        info: cached.info,
        pts: cached.pts,
        actionMarkers,
        wallMs: ms(t0),
      };
    }

    // Isolate reel staging inside candidate.dir so `renderSequenceReel` NEVER writes into external `projectDir`!
    const stagedReelDir = path.join(shotWorkDir, "reel_staged");
    await fs.mkdir(stagedReelDir, { recursive: true });
    const stagedGlb = path.join(stagedReelDir, path.basename(glbReal));
    await copyFileSafe(glbReal, stagedGlb);
    let stagedEnv = opts.env;
    if (envFilePath) {
      stagedEnv = path.join(stagedReelDir, path.basename(envFilePath));
      await copyFileSafe(envFilePath, stagedEnv);
    }

    const rawVideo = path.join(shotWorkDir, "reel_raw.mp4");
    const reelFrameCacheDir = await ensureSafeSubdir(ctx.cacheRoot, ["reel-frame-cache"]);
    const reelRes = await renderSequenceReel(stagedReelDir, {
      ...opts,
      model: stagedGlb,
      env: stagedEnv,
      frameCache: reelFrameCacheDir,
      outVideo: rawVideo,
      renderer: jolteonBin,
    });
    const norm = await normalizeShotClipIfNeeded(rawVideo, clipDest, {
      fps: timeline.fps,
      size: timeline.size,
    });
    const traced = Number(reelRes.timelog?.rendered_frames ?? reelRes.timelog?.frames ?? norm.media.info.frames);
    const cachedFrames = Math.max(0, norm.media.info.frames - traced);
    const actionMarkers =
      pre?.actionMarkers ??
      extractReelLocalMarkers(reelRes.jobSpec ?? (await planSequenceReelJob(glbReal, opts)).job);
    const meta = await ctx.editorialCache.put(
      "shot-picture",
      shotKey,
      { "clip.mp4": clipDest },
      {
        shotId: shot.id,
        kind: shot.kind,
        frames: norm.media.info.frames,
        duration: norm.media.info.duration,
        info: norm.media.info,
        pts: norm.media.pts,
        actionMarkers,
      },
    );
    return {
      id: shot.id,
      kind: shot.kind,
      key: shotKey,
      cacheHit: false,
      framesTotal: norm.media.info.frames,
      framesTraced: traced,
      framesExecuted: traced,
      framesGeometryReused: 0,
      framesCached: cachedFrames,
      videoReencoded: true,
      duration: norm.media.info.duration,
      pictureSha256: meta.hashes["clip.mp4"],
      clipPath: clipDest,
      info: norm.media.info,
      pts: norm.media.pts,
      actionMarkers,
      wallMs: ms(t0),
    };
  }

  if (shot.kind === "clip") {
    const confinedClipInput = await resolveConfinedPath(baseDir, shot.path, ctx.allowedRoots, `clip shot ${shot.id} path`);
    const resolved = await resolveSource(confinedClipInput);
    if (resolved.manifest) {
      // Full delivery verification (checks film.mp4 SHA-256, cover, build.json, dims, codec, frame count).
      const inspectedDelivery = await inspect(resolved);
      const deliveryCheck = await verifyDelivery(inspectedDelivery);
      const failed = (deliveryCheck?.checks || []).filter((c) => !c.ok);
      if (failed.length) {
        throw Error(`Clip delivery ${shot.id} failed verification: ${failed.map((c) => c.name).join(", ")}`);
      }
    }
    const sourceSha = await sha256File(resolved.path);
    const shotKey = stableHash({
      kind: "clip",
      sourceSha,
      in_s: shot.in_s ?? null,
      out_s: shot.out_s ?? null,
      targetFps: timeline.fps,
      targetSize: timeline.size,
      encoder: ctx.encoder,
    });

    if (ctx.dryRun) {
      const cached = await ctx.editorialCache.has("shot-picture", shotKey, ["clip.mp4"]);
      return {
        id: shot.id,
        kind: shot.kind,
        key: shotKey,
        cacheHit: Boolean(cached),
        dryRun: true,
        framesTotal: cached?.frames ?? null,
        framesTraced: 0,
        framesExecuted: 0,
        framesGeometryReused: 0,
        framesCached: cached?.frames ?? 0,
        wallMs: ms(t0),
      };
    }

    const cached = await ctx.editorialCache.get("shot-picture", shotKey, { "clip.mp4": clipDest });
    if (cached) {
      return {
        id: shot.id,
        kind: shot.kind,
        key: shotKey,
        cacheHit: true,
        framesTotal: cached.frames,
        framesTraced: 0,
        framesExecuted: 0,
        framesGeometryReused: 0,
        framesCached: cached.frames,
        videoReencoded: false,
        duration: cached.duration,
        pictureSha256: cached.hashes["clip.mp4"],
        clipPath: clipDest,
        info: cached.info,
        pts: cached.pts,
        wallMs: ms(t0),
      };
    }

    const norm = await normalizeShotClipIfNeeded(resolved.path, clipDest, {
      fps: timeline.fps,
      size: timeline.size,
      inS: shot.in_s ?? null,
      outS: shot.out_s ?? null,
    });
    const meta = await ctx.editorialCache.put(
      "shot-picture",
      shotKey,
      { "clip.mp4": clipDest },
      {
        shotId: shot.id,
        kind: shot.kind,
        frames: norm.media.info.frames,
        duration: norm.media.info.duration,
        info: norm.media.info,
        pts: norm.media.pts,
      },
    );
    return {
      id: shot.id,
      kind: shot.kind,
      key: shotKey,
      cacheHit: false,
      framesTotal: norm.media.info.frames,
      framesTraced: 0,
      framesExecuted: 0,
      framesGeometryReused: 0,
      framesCached: norm.media.info.frames,
      videoReencoded: Boolean(norm.reencoded),
      duration: norm.media.info.duration,
      pictureSha256: meta.hashes["clip.mp4"],
      clipPath: clipDest,
      info: norm.media.info,
      pts: norm.media.pts,
      wallMs: ms(t0),
    };
  }

  if (shot.kind === "custom") {
    if (typeof ctx.renderShot !== "function") {
      throw Object.assign(Error(`Custom shot ${shot.id} requires options.renderShot callback`), { status: 400 });
    }
    const shotKey = stableHash({
      kind: "custom",
      spec: shot.spec ?? shot,
      targetFps: timeline.fps,
      targetSize: timeline.size,
      encoder: ctx.encoder,
    });
    if (ctx.dryRun) {
      const cached = await ctx.editorialCache.has("shot-picture", shotKey, ["clip.mp4"]);
      return {
        id: shot.id,
        kind: shot.kind,
        key: shotKey,
        cacheHit: Boolean(cached),
        dryRun: true,
        framesTotal: cached?.frames ?? shot.spec?.frames ?? null,
        framesTraced: cached ? 0 : shot.spec?.frames ?? 0,
        framesExecuted: cached ? 0 : shot.spec?.frames ?? 0,
        framesGeometryReused: 0,
        framesCached: cached?.frames ?? 0,
        wallMs: ms(t0),
      };
    }

    const cached = await ctx.editorialCache.get("shot-picture", shotKey, { "clip.mp4": clipDest });
    if (cached) {
      return {
        id: shot.id,
        kind: shot.kind,
        key: shotKey,
        cacheHit: true,
        framesTotal: cached.frames,
        framesTraced: 0,
        framesExecuted: 0,
        framesGeometryReused: 0,
        framesCached: cached.frames,
        videoReencoded: false,
        duration: cached.duration,
        pictureSha256: cached.hashes["clip.mp4"],
        clipPath: clipDest,
        info: cached.info,
        pts: cached.pts,
        wallMs: ms(t0),
      };
    }

    const customOut = path.join(shotWorkDir, "custom_raw.mp4");
    const rendered = await ctx.renderShot(shot, {
      outPath: customOut,
      workDir: shotWorkDir,
      shotCacheDir: ctx.shotCacheDir,
      timeline,
      candidate: ctx.candidate,
    });
    const srcClip = rendered?.clipPath || customOut;
    const norm = await normalizeShotClipIfNeeded(srcClip, clipDest, {
      fps: timeline.fps,
      size: timeline.size,
    });
    const framesTraced = Number(rendered?.framesTraced ?? norm.media.info.frames);
    const framesCached = Number(rendered?.framesCached ?? Math.max(0, norm.media.info.frames - framesTraced));
    const meta = await ctx.editorialCache.put(
      "shot-picture",
      shotKey,
      { "clip.mp4": clipDest },
      {
        shotId: shot.id,
        kind: shot.kind,
        frames: norm.media.info.frames,
        duration: norm.media.info.duration,
        info: norm.media.info,
        pts: norm.media.pts,
      },
    );
    return {
      id: shot.id,
      kind: shot.kind,
      key: shotKey,
      cacheHit: false,
      framesTotal: norm.media.info.frames,
      framesTraced,
      framesExecuted: framesTraced,
      framesGeometryReused: 0,
      framesCached,
      videoReencoded: Boolean(norm.reencoded || framesTraced > 0),
      duration: norm.media.info.duration,
      pictureSha256: meta.hashes["clip.mp4"],
      clipPath: clipDest,
      info: norm.media.info,
      pts: norm.media.pts,
      wallMs: ms(t0),
    };
  }

  throw Object.assign(Error(`Unsupported shot kind: ${shot.kind}`), { status: 400 });
}

function resolveTransitionOverlaps(shots, transitions, fps) {
  const byCut = new Map();
  let totalOverlap = 0;
  for (const tr of transitions || []) {
    const a = shots[tr.cut];
    const b = shots[tr.cut + 1];
    if (!a || !b) continue;
    const rawF = Math.max(1, Math.round(tr.duration_s * fps));
    const maxF = Math.max(1, Math.min(a.framesTotal, b.framesTotal) - 2);
    if (rawF > maxF) {
      throw Object.assign(
        Error(`Transition on cut ${tr.cut} (${tr.duration_s}s = ${rawF}f) exceeds adjacent shot lengths (${a.framesTotal}f / ${b.framesTotal}f)`),
        { status: 400 },
      );
    }
    byCut.set(tr.cut, { ...tr, overlapFrames: rawF, durationS: round(rawF / fps) });
    totalOverlap += rawF;
  }
  return { byCut, totalOverlap };
}

function computeBoundariesFromPts(shots, pts, fps, transitions = []) {
  const boundaries = [];
  const { byCut } = resolveTransitionOverlaps(shots, transitions, fps);
  let cursor = 0;
  const expectedStepMs = 1000 / fps;
  for (let i = 0; i < shots.length - 1; i++) {
    cursor += shots[i].framesTotal;
    const tr = byCut.get(i) || null;
    const overlapF = tr ? tr.overlapFrames : 0;
    const startFrame = Math.max(0, cursor - overlapF);
    const midFrame = overlapF > 0 ? Math.max(1, cursor - Math.floor(overlapF / 2)) : cursor;
    cursor -= overlapF;
    const prevPts = pts[midFrame - 1];
    const cutPts = pts[midFrame];
    const validPts = Number.isFinite(prevPts) && Number.isFinite(cutPts);
    const deltaMs = validPts ? round((cutPts - prevPts) * 1000) : Infinity;
    const gapErrorMs = validPts ? round(Math.abs(deltaMs - expectedStepMs)) : Infinity;
    boundaries.push({
      afterShot: shots[i].id,
      beforeShot: shots[i + 1].id,
      cutFrame: midFrame,
      cutTimeS: cutPts ?? null,
      prevPts: prevPts ?? null,
      cutPts: cutPts ?? null,
      deltaMs,
      expectedStepMs: round(expectedStepMs),
      gapErrorMs,
      ...(tr
        ? {
            transition: {
              type: tr.type,
              durationS: tr.durationS,
              overlapFrames: overlapF,
              startFrame,
              endFrame: startFrame + overlapF,
              startTimeS: pts[startFrame] ?? round(startFrame / fps),
              endTimeS: pts[Math.min(pts.length - 1, startFrame + overlapF)] ?? round((startFrame + overlapF) / fps),
            },
          }
        : {}),
      ok: validPts && gapErrorMs <= 2.5,
    });
  }
  return boundaries;
}

/**
 * Assemble the ordered video-only timeline picture master `picture.mp4`.
 * - When all shot clips share identical H.264 stream parameters (`extradataSha256`, `profile`, `level`, `has_b_frames`)
 *   and no overlapping `transitions` are declared, concatenates losslessly via `-f concat -c:v copy` and proves EVERY
 *   decoded frame MD5 matches source shots!
 * - When `transitions` (e.g. shot-to-shot cross-dissolves) are present, builds an exact frame-aligned FFmpeg `xfade`
 *   filtergraph into a canonical closed-GOP H.264 High stream (`reencoded: true`).
 * - If shots have mixed GOPs / mismatched `avcC` extradata OR lossless concat produces any decoded frame mismatch,
 *   automatically falls back to decoded filtergraph concat (`concat=n=K:v=1:a=0`) and verifies cut-boundary SSIM (`>= 0.96`).
 */
async function assembleTimelinePicture(shots, timeline, ctx) {
  const t0 = performance.now();
  const picturePath = path.join(ctx.candidate.dir, "picture.mp4");
  const transitions = Array.isArray(timeline.transitions) ? timeline.transitions : [];
  const { byCut: transitionsByCut, totalOverlap } = resolveTransitionOverlaps(shots, transitions, timeline.fps);
  const expectedTotalFrames = shots.reduce((acc, s) => acc + s.framesTotal, 0) - totalOverlap;
  const pictureKey = stableHash({
    schema: "timeline-picture-v2",
    fps: timeline.fps,
    size: timeline.size,
    encoder: ctx.encoder,
    ...(transitions.length ? { transitions } : {}),
    shots: shots.map((s) => ({
      id: s.id,
      pictureSha256: s.pictureSha256,
      frames: s.framesTotal,
      duration: s.duration,
    })),
  });

  const cached = await ctx.editorialCache.get("timeline-picture", pictureKey, { "picture.mp4": picturePath });
  if (cached && Array.isArray(cached.frameMd5s) && cached.streamHash?.payloadSha256) {
    return {
      key: pictureKey,
      cacheHit: true,
      reencoded: Boolean(cached.reencoded),
      picturePath,
      pictureSha256: cached.hashes["picture.mp4"],
      frames: cached.frames,
      duration: cached.duration,
      info: cached.info,
      pts: cached.pts,
      boundaries: cached.boundaries,
      frameMd5s: cached.frameMd5s,
      keyFrameMd5s: cached.keyFrameMd5s || extractKeyFrameMd5Map(cached.frameMd5s, cached.frames, cached.boundaries),
      streamHash: cached.streamHash,
      cutVerification: cached.cutVerification ?? null,
      wallMs: ms(t0),
    };
  }

  let reencoded = false;
  let cutVerification = null;
  let pictureFrameMd5s = null;

  if (shots.length === 1) {
    await copyFileSafe(shots[0].clipPath, picturePath);
    pictureFrameMd5s = await decodedFrameMd5s(picturePath);
    cutVerification = {
      method: "framemd5",
      reencoded: false,
      exactFrameMatches: pictureFrameMd5s.length,
      totalFrames: expectedTotalFrames,
      ok: pictureFrameMd5s.length === expectedTotalFrames,
    };
  } else {
    const shotMeta = await Promise.all(
      shots.map(async (s) => {
        const [detail, sh, md5s] = await Promise.all([
          probeVideoStreamDetail(s.clipPath),
          probeVideoStreamHash(s.clipPath),
          decodedFrameMd5s(s.clipPath),
        ]);
        if (md5s.length !== s.framesTotal) {
          throw Error(`Shot ${s.id} decoded frame count (${md5s.length}) !== expected (${s.framesTotal})`);
        }
        return { shot: s, detail, streamHash: sh, frameMd5s: md5s };
      }),
    );

    const first = shotMeta[0];
    const streamCompatible = shotMeta.every(
      (m) =>
        m.detail?.profile === first.detail?.profile &&
        m.detail?.level === first.detail?.level &&
        m.detail?.pix_fmt === first.detail?.pix_fmt &&
        Number(m.detail?.has_b_frames ?? 0) === Number(first.detail?.has_b_frames ?? 0) &&
        m.streamHash.extradataSha256 &&
        m.streamHash.extradataSha256 === first.streamHash.extradataSha256,
    );

    const expectedMd5s = shotMeta.flatMap((m) => m.frameMd5s);
    let losslessOk = false;

    if (transitions.length > 0) {
      // Exact frame-aligned shot-to-shot xfade / hard-cut assembly
      const targetTs = canonicalTimescaleForFps(timeline.fps);
      const gop = Math.max(1, Math.round(timeline.fps));
      const ffArgs = [...FF_COMMON];
      const filters = [];
      for (let i = 0; i < shots.length; i++) {
        ffArgs.push("-i", `shots/${shots[i].id}/clip.mp4`);
        filters.push(`[${i}:v:0]fps=${timeline.fps},settb=1/${targetTs},setpts=PTS-STARTPTS,format=yuv420p[s${i}]`);
      }
      let curLabel = "[s0]";
      let accFrames = shots[0].framesTotal;
      for (let i = 0; i < shots.length - 1; i++) {
        const tr = transitionsByCut.get(i) || null;
        const nextLabel = i === shots.length - 2 ? "[vout_raw]" : `[m${i}]`;
        if (tr) {
          const xfType = tr.type === "dissolve" ? "fade" : tr.type;
          const offsetS = ((accFrames - tr.overlapFrames) / timeline.fps).toFixed(6);
          const durS = (tr.overlapFrames / timeline.fps).toFixed(6);
          filters.push(
            `${curLabel}[s${i + 1}]xfade=transition=${xfType}:duration=${durS}:offset=${offsetS},settb=1/${targetTs}${nextLabel}`,
          );
          accFrames = accFrames + shots[i + 1].framesTotal - tr.overlapFrames;
        } else {
          filters.push(`${curLabel}[s${i + 1}]concat=n=2:v=1:a=0,settb=1/${targetTs},setpts=PTS-STARTPTS${nextLabel}`);
          accFrames += shots[i + 1].framesTotal;
        }
        curLabel = nextLabel;
      }
      filters.push(`[vout_raw]fps=${timeline.fps},format=yuv420p[vout]`);
      ffArgs.push(
        "-filter_complex",
        filters.join(";"),
        "-map",
        "[vout]",
        "-frames:v",
        String(expectedTotalFrames),
        "-an",
        "-sn",
        "-c:v",
        "libx264",
        "-profile:v",
        "high",
        "-g",
        String(gop),
        "-keyint_min",
        String(gop),
        "-sc_threshold",
        "0",
        "-bf",
        "0",
        "-refs",
        "1",
        "-crf",
        "15",
        "-pix_fmt",
        "yuv420p",
        "-video_track_timescale",
        String(targetTs),
        "-movflags",
        "+faststart",
        "-y",
        "picture.mp4",
      );
      await exec("ffmpeg", ffArgs, { ...EXEC_LIMITS, cwd: ctx.candidate.dir });
      reencoded = true;
      pictureFrameMd5s = await decodedFrameMd5s(picturePath);
      if (pictureFrameMd5s.length !== expectedTotalFrames) {
        throw Error(
          `Transition-assembled timeline picture frame count (${pictureFrameMd5s.length}) !== expected (${expectedTotalFrames})`,
        );
      }
      cutVerification = {
        method: "xfade_transitions",
        reencoded: true,
        transitionsCount: transitions.length,
        totalOverlapFrames: totalOverlap,
        totalFrames: expectedTotalFrames,
        ok: true,
      };
      losslessOk = true;
    } else if (streamCompatible) {
      const concatList = path.join(ctx.candidate.dir, ".concat.txt");
      // SAFE_SHOT_ID guarantees strictly [a-zA-Z0-9._-] with zero quotes/newlines/traversal.
      const lines = shots.map((s) => `file 'shots/${s.id}/clip.mp4'`);
      await fs.writeFile(concatList, lines.join("\n") + "\n", "utf8");
      try {
        await exec(
          "ffmpeg",
          [
            ...FF_COMMON,
            "-f",
            "concat",
            "-i",
            ".concat.txt",
            "-map",
            "0:v:0",
            "-an",
            "-sn",
            "-c:v",
            "copy",
            "-movflags",
            "+faststart",
            "-y",
            "picture.mp4",
          ],
          { ...EXEC_LIMITS, cwd: ctx.candidate.dir },
        );
      } finally {
        await fs.rm(concatList, { force: true }).catch(() => {});
      }

      const candMd5s = await decodedFrameMd5s(picturePath);
      if (candMd5s.length === expectedMd5s.length) {
        let exact = 0;
        for (let i = 0; i < candMd5s.length; i++) {
          if (candMd5s[i] === expectedMd5s[i]) exact++;
        }
        if (exact === expectedMd5s.length) {
          losslessOk = true;
          pictureFrameMd5s = candMd5s;
          cutVerification = {
            method: "framemd5",
            reencoded: false,
            exactFrameMatches: exact,
            totalFrames: expectedMd5s.length,
            ok: true,
          };
        }
      }
    }

    if (!losslessOk) {
      // Mixed GOPs, mismatched avcC extradata, or copy-concat decoded frame mismatch:
      // decode & concatenate via filtergraph into a canonical closed-GOP stream, then verify cut-frame SSIM!
      const targetTs = canonicalTimescaleForFps(timeline.fps);
      const gop = Math.max(1, Math.round(timeline.fps));
      const ffArgs = [...FF_COMMON];
      const filterInputs = [];
      for (let i = 0; i < shots.length; i++) {
        ffArgs.push("-i", `shots/${shots[i].id}/clip.mp4`);
        filterInputs.push(`[${i}:v:0]`);
      }
      ffArgs.push(
        "-filter_complex",
        `${filterInputs.join("")}concat=n=${shots.length}:v=1:a=0,fps=${timeline.fps},format=yuv420p[vout]`,
        "-map",
        "[vout]",
        "-an",
        "-sn",
        "-c:v",
        "libx264",
        "-profile:v",
        "high",
        "-g",
        String(gop),
        "-keyint_min",
        String(gop),
        "-sc_threshold",
        "0",
        "-bf",
        "0",
        "-refs",
        "1",
        "-crf",
        "16",
        "-pix_fmt",
        "yuv420p",
        "-video_track_timescale",
        String(targetTs),
        "-movflags",
        "+faststart",
        "-y",
        "picture.mp4",
      );
      await exec("ffmpeg", ffArgs, { ...EXEC_LIMITS, cwd: ctx.candidate.dir });
      reencoded = true;
      pictureFrameMd5s = await decodedFrameMd5s(picturePath);
      if (pictureFrameMd5s.length !== expectedTotalFrames) {
        throw Error(
          `Mixed-GOP re-encoded timeline picture frame count (${pictureFrameMd5s.length}) !== expected (${expectedTotalFrames})`,
        );
      }

      // Verify visual identity of EVERY cut boundary frame (outgoing last frame + incoming first frame) via SSIM!
      let minCutSsim = 1;
      const cutSsimDetails = [];
      let cursor = 0;
      for (let i = 0; i < shots.length - 1; i++) {
        cursor += shots[i].framesTotal;
        const outSsim = await compareSingleFrameSsim(
          picturePath,
          cursor - 1,
          shots[i].clipPath,
          shots[i].framesTotal - 1,
        );
        const inSsim = await compareSingleFrameSsim(picturePath, cursor, shots[i + 1].clipPath, 0);
        minCutSsim = Math.min(minCutSsim, outSsim, inSsim);
        cutSsimDetails.push({ cutFrame: cursor, outSsim: round(outSsim), inSsim: round(inSsim) });
      }
      if (minCutSsim < 0.96) {
        throw Error(`Mixed-GOP cut-frame SSIM fell below 0.96 (${round(minCutSsim)})`);
      }
      cutVerification = {
        method: "ssim_mixed_gop_reencode",
        reencoded: true,
        streamCompatible: false,
        minCutSsim: round(minCutSsim),
        cuts: cutSsimDetails,
        ok: true,
      };
    }
  }

  const [media, streamHash] = await Promise.all([
    inspect({ path: picturePath, label: "picture.mp4" }),
    probeVideoStreamHash(picturePath),
  ]);
  if (media.info.frames !== expectedTotalFrames) {
    throw Error(
      `Timeline picture frame count mismatch: got ${media.info.frames}, expected ${expectedTotalFrames}`,
    );
  }
  const boundaries = computeBoundariesFromPts(shots, media.pts, timeline.fps, timeline.transitions || []);
  const keyFrameMd5s = extractKeyFrameMd5Map(pictureFrameMd5s, media.info.frames, boundaries);

  const meta = await ctx.editorialCache.put(
    "timeline-picture",
    pictureKey,
    { "picture.mp4": picturePath },
    {
      frames: media.info.frames,
      duration: media.info.duration,
      reencoded,
      info: media.info,
      pts: media.pts,
      boundaries,
      frameMd5s: pictureFrameMd5s,
      keyFrameMd5s,
      streamHash,
      cutVerification,
    },
  );

  return {
    key: pictureKey,
    cacheHit: false,
    reencoded,
    picturePath,
    pictureSha256: meta.hashes["picture.mp4"],
    frames: media.info.frames,
    duration: media.info.duration,
    info: media.info,
    pts: media.pts,
    boundaries,
    frameMd5s: pictureFrameMd5s,
    keyFrameMd5s,
    streamHash,
    cutVerification,
    wallMs: ms(t0),
  };
}

async function resolveRecordingPath(recordingsDir, name) {
  return resolveConfinedPath(recordingsDir, name, [recordingsDir], `recording ${name}`, { kind: "file" });
}

async function loadSoundstageRecordings(scene, dir) {
  const recordings = new Map();
  let sum = 0;
  for (const e of scene.events || []) {
    const name = e.recording;
    if (!name || recordings.has(name)) continue;
    if (recordings.size >= 64) throw Error("Use at most 64 distinct WAVs");
    const samplePath = await resolveRecordingPath(dir, name);
    const st = await fs.stat(samplePath);
    if (!st.isFile() || st.size > 48 * 1024 * 1024) throw Error(`Use regular WAV files up to 48 MiB: ${name}`);
    const magic = (await fs.readFile(samplePath)).subarray(0, 12);
    if (magic.toString("ascii", 0, 4) !== "RIFF" || magic.toString("ascii", 8, 12) !== "WAVE") {
      throw Error(`Not a WAV file: ${name}`);
    }
    const a = await decodeAudio({ path: samplePath, label: name });
    if (a.channels !== 1 || a.rate !== RATE || a.gaps.length) {
      throw Error(`Use continuous mono 48 kHz WAV files: ${name}`);
    }
    sum += a.samples;
    if (sum > RATE * 600) throw Error("Recordings exceed ten minutes");
    recordings.set(name, a.pcm);
  }
  return recordings;
}

/**
 * Render and mix the 48 kHz / 24-bit stereo audio master using Companion's soundstage + edit modules.
 */
async function buildAudioMaster(audioSpec, timelinePicture, ctx) {
  if (!audioSpec) return null;
  const t0 = performance.now();
  const baseDir = ctx.timelineDir;
  const duration = timelinePicture.duration;
  const sampleCount = Math.round(duration * RATE);

  const scoreDb = Number(audioSpec.score_db ?? 0);
  const effectsDb = Number(audioSpec.effects_db ?? 0);
  const masterGainDb = Number(audioSpec.master_gain_db ?? 0);
  const effectiveScoreDb = scoreDb + masterGainDb;
  const effectiveEffectsDb = effectsDb + masterGainDb;
  if (![effectiveScoreDb, effectiveEffectsDb].every((v) => Number.isFinite(v) && v >= -60 && v <= 18)) {
    throw Object.assign(
      Error(`Combined audio gain out of range [-60, +18] dB (score=${effectiveScoreDb}, effects=${effectiveEffectsDb})`),
      { status: 400 },
    );
  }

  let soundstageScene = null;
  let recordingsDir = null;
  let markerResolution = null;
  const recordingHashes = {};
  const markerRegistry =
    ctx.timeline && Array.isArray(ctx.shotResults)
      ? buildTimelineMarkerRegistry(ctx.timeline, ctx.shotResults, duration, timelinePicture.pts)
      : null;

  if (audioSpec.soundstage) {
    if (typeof audioSpec.soundstage === "string") {
      const scenePath = await resolveConfinedPath(baseDir, audioSpec.soundstage, ctx.allowedRoots, "audio.soundstage");
      soundstageScene = JSON.parse(await fs.readFile(scenePath, "utf8"));
      recordingsDir = audioSpec.recordings_dir
        ? await resolveConfinedPath(baseDir, audioSpec.recordings_dir, ctx.allowedRoots, "audio.recordings_dir")
        : path.dirname(scenePath);
    } else {
      soundstageScene = structuredClone(audioSpec.soundstage);
      recordingsDir = audioSpec.recordings_dir
        ? await resolveConfinedPath(baseDir, audioSpec.recordings_dir, ctx.allowedRoots, "audio.recordings_dir")
        : baseDir;
    }
    if (soundstageScene.duration === undefined || soundstageScene.duration === "auto") {
      soundstageScene.duration = duration;
    } else if (Math.abs(Number(soundstageScene.duration) - duration) > 1 / Math.max(1, ctx.timelineFps || 24) + 1e-4) {
      throw Object.assign(
        Error(
          `Explicit soundstage duration (${soundstageScene.duration}s) disagrees with timeline picture duration (${duration}s); omit duration or set "auto" to track edits`,
        ),
        { status: 400 },
      );
    }
    if (markerRegistry) {
      markerResolution = resolveSoundstageWithMarkers(soundstageScene, markerRegistry, duration, { rate: RATE });
      soundstageScene = markerResolution.scene;
    }
    // Jail every recording path strictly inside recordingsDir BEFORE hashing!
    for (const ev of soundstageScene.events || []) {
      if (ev.voice === "recording" && ev.recording) {
        const recPath = await resolveRecordingPath(recordingsDir, ev.recording);
        recordingHashes[ev.recording] = await sha256File(recPath);
      }
    }
  }

  let scorePath = null;
  let scoreSha = null;
  if (audioSpec.score) {
    scorePath = await resolveConfinedPath(baseDir, audioSpec.score, ctx.allowedRoots, "audio.score");
    scoreSha = await sha256File(scorePath);
  }

  const scoreFit = validateScoreFitSpec(audioSpec.score_fit);
  const ducking = validateDuckingSpec(audioSpec.ducking);
  const mastering = validateMasteringSpec(audioSpec.mastering);
  const exportStems = audioSpec.export_stems === true;

  const audioKeyPayload = {
    schema: "editorial-audio-v3",
    sampleCount,
    duration,
    soundstageScene,
    cueBindings: markerResolution?.bindings ?? null,
    recordingHashes,
    scoreSha,
    scoreDb,
    effectsDb,
    masterGainDb,
    encoder: ctx.encoder,
  };
  if (scoreFit && scoreFit.mode !== "strict") audioKeyPayload.scoreFit = scoreFit;
  if (ducking) audioKeyPayload.ducking = ducking;
  if (mastering) audioKeyPayload.mastering = mastering;
  if (exportStems) audioKeyPayload.exportStems = true;
  const audioKey = stableHash(audioKeyPayload);

  const wavPath = path.join(ctx.candidate.dir, "master.wav");
  const reportPath = path.join(ctx.candidate.dir, "audio.json");
  const stemsDir = path.join(ctx.candidate.dir, "stems");
  const cacheMap = {
    "master.wav": wavPath,
    "audio.json": reportPath,
  };
  if (exportStems) {
    await fs.mkdir(stemsDir, { recursive: true });
    cacheMap["stems_fx.wav"] = path.join(stemsDir, "fx.wav");
    cacheMap["stems_score.wav"] = path.join(stemsDir, "score.wav");
  }
  const cached = await ctx.editorialCache.get("audio-mix", audioKey, cacheMap);
  if (cached) {
    const audioReport = JSON.parse(await fs.readFile(reportPath, "utf8"));
    return {
      key: audioKey,
      cacheHit: true,
      fxCacheHit: true,
      wavPath,
      reportPath,
      wavSha256: cached.hashes["master.wav"],
      report: audioReport,
      wallMs: ms(t0),
    };
  }

  let fx = { l: new Float32Array(sampleCount), r: new Float32Array(sampleCount) };
  let fxCacheHit = false;
  let soundstageReport = null;
  if (soundstageScene) {
    const fxKey = stableHash({
      schema: "editorial-soundstage-fx-v1",
      sampleCount,
      soundstageScene,
      recordingHashes,
    });
    const fxWavTmp = path.join(ctx.candidate.dir, ".fx_stem.wav");
    const fxCached = await ctx.editorialCache.get("soundstage-fx", fxKey, { "fx.wav": fxWavTmp });
    if (fxCached) {
      fxCacheHit = true;
      soundstageReport = fxCached.soundstageReport ?? null;
      const decoded = await decodeAudio({ path: fxWavTmp, label: "fx.wav" });
      fx = scoreAt(decoded, sampleCount);
    } else {
      const recordings = Object.keys(recordingHashes).length
        ? await loadSoundstageRecordings(soundstageScene, recordingsDir)
        : new Map();
      const rendered = renderSoundstage(soundstageScene, recordings);
      soundstageReport = rendered.report;
      const n = Math.min(sampleCount, rendered.l.length);
      fx.l.set(rendered.l.subarray(0, n), 0);
      fx.r.set(rendered.r.subarray(0, n), 0);
      await fs.writeFile(fxWavTmp, pcm24(fx.l, fx.r));
      await ctx.editorialCache.put("soundstage-fx", fxKey, { "fx.wav": fxWavTmp }, { soundstageReport });
      // Canonicalize cold FX stem through the exact same PCM24 decode path as warm cache hits
      // so cold and warm rebuilds produce bit-for-bit identical master.wav outputs (0 LSB diff).
      const decodedCold = await decodeAudio({ path: fxWavTmp, label: "fx.wav" });
      fx = scoreAt(decodedCold, sampleCount);
    }
    await fs.rm(fxWavTmp, { force: true });
  }

  let score = { l: new Float32Array(sampleCount), r: new Float32Array(sampleCount) };
  let scoreFitReport = null;
  if (scorePath) {
    const decodedScore = await decodeAudio({ path: scorePath, label: path.basename(scorePath) });
    if (scoreFit && scoreFit.mode !== "strict") {
      const fitted = fitScoreToLength(decodedScore, sampleCount, scoreFit);
      score = { l: fitted.l, r: fitted.r };
      scoreFitReport = fitted.fitReport;
    } else {
      score = scoreAt(decodedScore, sampleCount);
    }
  }

  let duckingReport = null;
  if (ducking && scorePath && soundstageScene) {
    const fxLin = 10 ** (effectiveEffectsDb / 20);
    const sidechainFx = { l: new Float32Array(sampleCount), r: new Float32Array(sampleCount) };
    for (let i = 0; i < sampleCount; i++) {
      sidechainFx.l[i] = fx.l[i] * fxLin;
      sidechainFx.r[i] = fx.r[i] * fxLin;
    }
    duckingReport = applySidechainDucking(score, sidechainFx, ducking, RATE);
  }

  let mixed;
  let masteringReport = null;
  let loudnessReport = null;
  if (mastering) {
    // Opt-in M8 broadcast mastering path: gain-stage stems cleanly without legacy -1.8dBFS auto-trim
    // swallowing target LUFS, then run EQ + iterative BS.1770-4 normalization + 4x lookahead true-peak limiter.
    const scoreLin = 10 ** (effectiveScoreDb / 20);
    const fxLin = 10 ** (effectiveEffectsDb / 20);
    const l = new Float32Array(sampleCount);
    const r = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      score.l[i] *= scoreLin;
      score.r[i] *= scoreLin;
      fx.l[i] *= fxLin;
      fx.r[i] *= fxLin;
      l[i] = score.l[i] + fx.l[i];
      r[i] = score.r[i] + fx.r[i];
    }
    masteringReport = applyBroadcastMastering(l, r, mastering, RATE);
    loudnessReport = masteringReport.postLoudness;
    mixed = {
      l,
      r,
      report: {
        score_db: effectiveScoreDb,
        fx_db: effectiveEffectsDb,
        trim_db: 0,
        mastering_gain_db: masteringReport.appliedGainDb,
        score: audioStats(score.l, score.r),
        fx: audioStats(fx.l, fx.r),
        mix: audioStats(l, r),
      },
    };
  } else {
    // Legacy bit-exact path: 0 LSB difference when audio.mastering is omitted!
    mixed = combine(score, fx, effectiveScoreDb, effectiveEffectsDb);
    loudnessReport = measureBs1770Loudness(mixed.l, mixed.r, RATE);
  }

  const wavBytes = pcm24(mixed.l, mixed.r);
  await fs.writeFile(wavPath, wavBytes);

  let stemPaths = null;
  if (exportStems) {
    await fs.mkdir(stemsDir, { recursive: true });
    let stemFxL;
    let stemFxR;
    let stemScL;
    let stemScR;
    if (mastering) {
      stemFxL = new Float32Array(fx.l);
      stemFxR = new Float32Array(fx.r);
      stemScL = new Float32Array(score.l);
      stemScR = new Float32Array(score.r);
    } else {
      const legacyTrim = Number(mixed.report?.trim_db ?? 0);
      const fxLin = 10 ** ((effectiveEffectsDb + legacyTrim) / 20);
      const scLin = 10 ** ((effectiveScoreDb + legacyTrim) / 20);
      stemFxL = new Float32Array(sampleCount);
      stemFxR = new Float32Array(sampleCount);
      stemScL = new Float32Array(sampleCount);
      stemScR = new Float32Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        stemFxL[i] = fx.l[i] * fxLin;
        stemFxR[i] = fx.r[i] * fxLin;
        stemScL[i] = score.l[i] * scLin;
        stemScR[i] = score.r[i] * scLin;
      }
    }
    const fxStemProt = protectAudio(stemFxL, stemFxR, -0.5);
    const scStemProt = protectAudio(stemScL, stemScR, -0.5);
    await Promise.all([
      fs.writeFile(path.join(stemsDir, "fx.wav"), pcm24(stemFxL, stemFxR)),
      fs.writeFile(path.join(stemsDir, "score.wav"), pcm24(stemScL, stemScR)),
    ]);
    stemPaths = {
      fx: "stems/fx.wav",
      score: "stems/score.wav",
      fxTrimDb: fxStemProt.trim_db,
      scoreTrimDb: scStemProt.trim_db,
    };
  }

  const audioReport = {
    schema: "bluedraft.editorial.audio.v1",
    rate: RATE,
    channels: 2,
    sampleCount,
    duration: round(sampleCount / RATE),
    gains: {
      score_db: scoreDb,
      effects_db: effectsDb,
      master_gain_db: masterGainDb,
      effective_score_db: effectiveScoreDb,
      effective_effects_db: effectiveEffectsDb,
    },
    mix: mixed.report,
    levels: audioStats(mixed.l, mixed.r),
    loudness: loudnessReport,
    ...(scoreFitReport ? { scoreFit: scoreFitReport } : {}),
    ...(duckingReport ? { ducking: duckingReport } : {}),
    ...(masteringReport ? { mastering: masteringReport } : {}),
    ...(stemPaths ? { stems: stemPaths } : {}),
    soundstage: soundstageReport,
    cueBindings: markerResolution?.bindings ?? [],
    boundEventCount: markerResolution?.boundEventCount ?? 0,
    manualEventCount: markerResolution?.manualEventCount ?? 0,
    markerCount: markerResolution?.markerCount ?? markerRegistry?.markers.size ?? 0,
    markers: markerResolution?.markers ?? markerRegistry?.toJSON() ?? [],
    scorePath: scorePath ? path.basename(scorePath) : null,
    fxCacheHit,
  };
  await atomicWriteJson(reportPath, audioReport);

  const cachedPut = await ctx.editorialCache.put("audio-mix", audioKey, cacheMap);

  return {
    key: audioKey,
    cacheHit: false,
    fxCacheHit,
    wavPath,
    reportPath,
    wavSha256: cachedPut.hashes["master.wav"],
    report: audioReport,
    wallMs: ms(t0),
  };
}

/**
 * Remux cached H.264 picture (`-c:v copy`, ZERO video re-encoding) + optional 48 kHz AAC 224k audio
 * + optional soft `mov_text` subtitle track (`captions.srt`).
 */
async function muxFilm(picturePath, audioResult, outFilmPath, { srtPath = null, captionLanguage = "eng" } = {}) {
  const t0 = performance.now();
  if (!audioResult && !srtPath) {
    await copyFileSafe(picturePath, outFilmPath);
    return { remuxed: false, videoCopied: true, subtitleMuxed: false, wallMs: ms(t0) };
  }
  const args = [...FF_COMMON, "-i", picturePath];
  let nextIdx = 1;
  let audioIdx = null;
  let subIdx = null;
  if (audioResult) {
    args.push("-i", audioResult.wavPath);
    audioIdx = nextIdx++;
  }
  if (srtPath) {
    args.push("-i", srtPath);
    subIdx = nextIdx++;
  }
  args.push("-map", "0:v:0");
  if (audioIdx !== null) args.push("-map", `${audioIdx}:a:0`);
  if (subIdx !== null) args.push("-map", `${subIdx}:s:0`);
  args.push("-c:v", "copy");
  if (audioIdx !== null) {
    args.push("-c:a", "aac", "-b:a", "224k", "-ar", String(RATE), "-ac", "2");
  }
  if (subIdx !== null) {
    args.push("-c:s", "mov_text", "-metadata:s:s:0", `language=${captionLanguage || "eng"}`);
  }
  args.push("-movflags", "+faststart", "-y", outFilmPath);
  await exec("ffmpeg", args, EXEC_LIMITS);
  return { remuxed: Boolean(audioIdx !== null), videoCopied: true, subtitleMuxed: Boolean(subIdx !== null), wallMs: ms(t0) };
}

/**
 * Optional content-addressed M9 finishing stage (`grade`, `lut`, `letterbox`, `fade_in_s`, `fade_out_s`,
 * `dip_cuts`, `titles`, `captions`). When `timeline.finish` is omitted/null, returns `rawPicture` untouched.
 */
async function applyFinishStageToPicture(rawPicture, timeline, ctx, shotResults) {
  const finishSpec = validateFinishSpec(timeline.finish);
  if (!finishSpec) return rawPicture;

  const t0 = performance.now();
  const baseDir = ctx.timelineDir;
  const rawDestPath = path.join(ctx.candidate.dir, "picture_raw.mp4");
  if (path.resolve(rawPicture.picturePath) !== path.resolve(rawDestPath)) {
    await copyFileSafe(rawPicture.picturePath, rawDestPath);
  }
  const rawPictureSha256 = rawPicture.pictureSha256 || (await sha256File(rawDestPath));

  let lutResolvedPath = null;
  let lutSha256 = null;
  if (finishSpec.lut) {
    lutResolvedPath = await resolveConfinedPath(baseDir, finishSpec.lut, ctx.allowedRoots, "finish.lut", { kind: "file" });
    lutSha256 = await sha256File(lutResolvedPath);
  }

  let markerRegistry = null;
  if (finishSpec.titles.some((t) => t.marker)) {
    markerRegistry = buildTimelineMarkerRegistry(timeline, shotResults || [], rawPicture.duration, rawPicture.pts);
  }
  const resolvedTitles = resolveFinishTitles(finishSpec, rawPicture.duration, markerRegistry);
  const fadeWindows = computeDeclaredFadeBlackoutWindows(finishSpec, rawPicture.duration, rawPicture.boundaries, timeline.fps);
  const flashWindows = computeDeclaredFlashWindows(finishSpec, rawPicture.duration);

  let captionsPaths = null;
  if (finishSpec.captions?.entries?.length) {
    const srtPath = path.join(ctx.candidate.dir, "captions.srt");
    const vttPath = path.join(ctx.candidate.dir, "captions.vtt");
    await Promise.all([
      fs.writeFile(srtPath, formatSrt(finishSpec.captions.entries), "utf8"),
      fs.writeFile(vttPath, formatVtt(finishSpec.captions.entries), "utf8"),
    ]);
    captionsPaths = {
      srtPath,
      vttPath,
      language: finishSpec.captions.language || "eng",
      softTrack: finishSpec.captions.soft_track !== false,
      burnIn: finishSpec.captions.burn_in === true,
      entryCount: finishSpec.captions.entries.length,
    };
  }

  const picturePath = path.join(ctx.candidate.dir, "picture.mp4");
  if (!finishSpec.hasPixelTransform) {
    if (path.resolve(rawPicture.picturePath) !== path.resolve(picturePath)) {
      await copyFileSafe(rawDestPath, picturePath);
    }
    return {
      ...rawPicture,
      picturePath,
      rawPicturePath: rawDestPath,
      rawPictureSha256,
      finishSpec,
      fadeWindows,
      flashWindows,
      captionsPaths,
      finishReport: {
        schema: "bluedraft.editorial.finish-report.v1",
        enabled: true,
        cacheHit: true,
        pixelReencoded: false,
        preset: finishSpec.preset,
        letterbox: typeof finishSpec.letterbox === "string" ? finishSpec.letterbox : finishSpec.letterbox?.label || "none",
        fadeInS: finishSpec.fade_in_s,
        fadeOutS: finishSpec.fade_out_s,
        dipCuts: finishSpec.dip_cuts.length,
        titleCount: resolvedTitles.length,
        captionsCount: captionsPaths?.entryCount ?? 0,
        softSubtitles: Boolean(captionsPaths?.softTrack),
        burnedCaptions: Boolean(captionsPaths?.burnIn),
        storyboardRequested: Boolean(finishSpec.storyboard),
        wallMs: ms(t0),
      },
    };
  }

  const finishKey = stableHash({
    schema: "editorial-finish-v1",
    rawPictureSha256,
    finishSpec,
    resolvedTitles,
    lutSha256,
    fps: timeline.fps,
    size: timeline.size,
    frames: rawPicture.frames,
    boundaries: (rawPicture.boundaries || []).map((b) => ({ cutFrame: b.cutFrame, cutTimeS: b.cutTimeS })),
    encoder: ctx.encoder,
  });

  const cached = await ctx.editorialCache.get("timeline-finish", finishKey, { "picture.mp4": picturePath });
  if (cached && Array.isArray(cached.frameMd5s) && cached.streamHash?.payloadSha256) {
    return {
      ...rawPicture,
      key: finishKey,
      cacheHit: true,
      reencoded: true,
      reusedVerifiedPicture: false,
      reusedGeometryFromRaw: Boolean(rawPicture.reusedGeometryFromRaw),
      picturePath,
      pictureSha256: cached.hashes["picture.mp4"],
      rawPicturePath: rawDestPath,
      rawPictureSha256,
      frames: cached.frames,
      duration: cached.duration,
      info: cached.info,
      pts: cached.pts,
      boundaries: cached.boundaries,
      frameMd5s: cached.frameMd5s,
      keyFrameMd5s: cached.keyFrameMd5s || extractKeyFrameMd5Map(cached.frameMd5s, cached.frames, cached.boundaries),
      streamHash: cached.streamHash,
      finishSpec,
      fadeWindows,
      flashWindows,
      captionsPaths,
      finishReport: {
        ...(cached.finishReport || {}),
        cacheHit: true,
        captionsCount: captionsPaths?.entryCount ?? 0,
        softSubtitles: Boolean(captionsPaths?.softTrack),
        storyboardRequested: Boolean(finishSpec.storyboard),
        wallMs: ms(t0),
      },
    };
  }

  const applied = await applyPictureFinish({
    rawPicturePath: rawDestPath,
    outPicturePath: picturePath,
    workDir: ctx.candidate.dir,
    finishSpec,
    resolvedTitles,
    fps: timeline.fps,
    size: timeline.size,
    frames: rawPicture.frames,
    durationS: rawPicture.duration,
    boundaries: rawPicture.boundaries,
    lutResolvedPath,
  });

  const [media, streamHash, frameMd5s] = await Promise.all([
    inspect({ path: picturePath, label: "picture.mp4" }),
    probeVideoStreamHash(picturePath),
    decodedFrameMd5s(picturePath),
  ]);
  if (media.info.frames !== rawPicture.frames) {
    throw Error(`Finished picture frame count (${media.info.frames}) !== raw picture (${rawPicture.frames})`);
  }
  const boundaries = computeBoundariesFromPts(shotResults || [], media.pts, timeline.fps, timeline.transitions || []);
  const keyFrameMd5s = extractKeyFrameMd5Map(frameMd5s, media.info.frames, boundaries);

  const finishReport = {
    schema: "bluedraft.editorial.finish-report.v1",
    enabled: true,
    cacheHit: false,
    pixelReencoded: true,
    ...applied,
    captionsCount: captionsPaths?.entryCount ?? 0,
    softSubtitles: Boolean(captionsPaths?.softTrack),
    storyboardRequested: Boolean(finishSpec.storyboard),
    wallMs: ms(t0),
  };

  const putMeta = await ctx.editorialCache.put(
    "timeline-finish",
    finishKey,
    { "picture.mp4": picturePath },
    {
      frames: media.info.frames,
      duration: media.info.duration,
      info: media.info,
      pts: media.pts,
      boundaries,
      frameMd5s,
      keyFrameMd5s,
      streamHash,
      finishReport,
    },
  );

  return {
    ...rawPicture,
    key: finishKey,
    cacheHit: false,
    reencoded: true,
    reusedVerifiedPicture: false,
    reusedGeometryFromRaw: Boolean(rawPicture.reusedGeometryFromRaw),
    picturePath,
    pictureSha256: putMeta.hashes["picture.mp4"],
    rawPicturePath: rawDestPath,
    rawPictureSha256,
    frames: media.info.frames,
    duration: media.info.duration,
    info: media.info,
    pts: media.pts,
    boundaries,
    frameMd5s,
    keyFrameMd5s,
    streamHash,
    finishSpec,
    fadeWindows,
    flashWindows,
    captionsPaths,
    finishReport,
  };
}

function windowPeakInAudio(audio, centerSec, spanSec) {
  const rate = audio.rate;
  const ch = audio.channels;
  const len = Math.max(1, Math.round(rate * spanSec));
  const start = Math.round(centerSec * rate) - Math.floor(len / 2);
  const end = start + len;
  let peak = 0;
  for (const seg of audio.segments) {
    const lo = Math.max(start, seg.t);
    const hi = Math.min(end, seg.t + seg.count);
    for (let t = lo; t < hi; t++) {
      const idx = (t - seg.t + seg.index) * ch;
      for (let c = 0; c < ch; c++) {
        const v = Math.abs(audio.pcm[idx + c]);
        if (v > peak) peak = v;
      }
    }
  }
  return peak;
}

// Short effects can land entirely between uniform samples. Only move
// weak probes on quiet master intervals. Keep each audible probe in place.
// A mix of ringing tones and silence still needs independent event checks.
// Pick times from the master alone, never by looking for a better match
// in the candidate. The caller also requires a byte-exact independent mux.
export function compareEditorialAudio(film, master, duration) {
  const grid = compareAudio(film, master, [{ start: 0, end: duration, sourceStart: 0 }]);
  const span = Math.min(0.25, duration * 0.44);
  const quiet = grid.windows.map(w => w.state === "weak" &&
    windowPeakInAudio(master, w.source, span) <= 0.003);
  if (!quiet.some(Boolean) || grid.windows.some((w, i) =>
    !quiet[i] && w.state !== "ambiguous" && w.state !== "matched"
  )) return grid;
  if (!quiet.every(Boolean) && !grid.windows.some(w => w.state === "ambiguous")) return grid;
  const peaks = grid.windows.map(() => ({ peak: 0, time: 0 }));
  const { rate, channels, pcm } = master;
  const limit = Math.floor(duration * rate);
  for (const seg of master.segments) {
    const end = Math.min(limit, seg.t + seg.count);
    for (let t = Math.max(0, seg.t); t < end; t++) {
      const slot = peaks[Math.floor(t * peaks.length / limit)];
      const idx = (t - seg.t + seg.index) * channels;
      for (let c = 0; c < channels; c++) {
        const amplitude = Math.abs(pcm[idx + c]);
        if (amplitude > slot.peak) {
          slot.peak = amplitude;
          slot.time = t / rate;
        }
      }
    }
  }
  const regions = peaks.flatMap((peak, i) => {
    if (quiet[i] && peak.peak <= 0.001) return [];
    const time = quiet[i] ? peak.time : grid.windows[i].time;
    const width = Math.min(0.6, duration, Math.max(0.26, 2 * Math.min(time, duration - time)));
    const start = Math.max(0, Math.min(duration - width, time - width / 2));
    return [{ start, end: start + width, sourceStart: start }];
  });
  if (!regions.length) return grid;
  const events = compareAudio(film, master, regions);
  return { ...events, quietGrid: grid.windows };
}

function directZeroLagCosine(filmAudio, refAudio) {
  const ch = filmAudio.channels;
  const n = Math.min(filmAudio.samples, refAudio.samples) * ch;
  if (n <= 0) return 0;
  let x = 0;
  let y = 0;
  let xy = 0;
  for (let i = 0; i < n; i++) {
    const a = filmAudio.pcm[i];
    const b = refAudio.pcm[i];
    x += a * a;
    y += b * b;
    xy += a * b;
  }
  return x * y > 1e-16 ? xy / Math.sqrt(x * y) : 0;
}

/**
 * Verify staged `film.mp4` before atomic promotion:
 * - exact frame count, dimensions, fps, zero start offset, and full intra-shot + cross-cut CFR cadence on `film.pts`
 * - bit-exact H.264 elementary bitstream (`streamhash` extradata + payload SHA-256) AND decoded cut-frame MD5 identity vs `picture.mp4`
 * - zero PTS drift vs `picture.mp4` (`<= 1 ms`)
 * - shot boundary cadence computed directly on post-mux `film.pts` (`<= 2.5 ms`)
 * - strict audio format (48 kHz 2ch), 0 clipping, 0 breaks, <= 1 ms start, <= 1440 samples (30 ms) / <= 30 ms tail alignment
 * - adequate audible coverage across sync windows (no missing/boundary windows, no weak audible windows, >=75% audible window match)
 * - binds verified SHA-256 digests of every inspected artifact (`verifiedDigests`) to prevent QA-to-promotion tampering!
 */
// A sustained musical note can match several offsets equally well. Compare
// every encoded byte, including timestamps, against an independent, zero-
// offset remux from the verified inputs. Any encoder discrepancy fails closed.
export async function proveExactRemux({picturePath, masterPath, filmPath, pictureHash, masterHash, filmHash}) {
  if (![pictureHash,masterHash,filmHash].every(h=>typeof h==="string"&&/^[a-f0-9]{64}$/.test(h))) return null;
  const scratch=await fs.mkdtemp(path.join(path.dirname(filmPath),".verify-mux-"));
  try {
    const independent=path.join(scratch,"reference.mp4");
    await muxFilm(picturePath,{wavPath:masterPath},independent);
    const [film, copy, picture, audio] = await Promise.all([filmPath,independent,picturePath,masterPath].map(p=>sha256File(p)));
    if (film!==filmHash || copy!==film || picture!==pictureHash || audio!==masterHash) return null;
    return {method:"byte-identical-remux",picture,master:audio,film};
  } catch {
    return null;
  } finally {
    await fs.rm(scratch,{recursive:true,force:true});
  }
}

export async function verifyStagedFilm({ filmPath, timelinePicture, shots, audioResult, timeline }) {
  const t0 = performance.now();
  const blockers = [];

  const expectedKeyIndices = computeKeyFrameIndices(timelinePicture.frames, timelinePicture.boundaries);
  const canUseFastKeyVerify = Boolean(
    timelinePicture.reusedVerifiedPicture &&
      timelinePicture.keyFrameMd5s &&
      expectedKeyIndices.length > 0 &&
      expectedKeyIndices.every((idx) => typeof timelinePicture.keyFrameMd5s[String(idx)] === "string"),
  );

  let film;
  let actualPictureSha;
  let picStream;
  let filmStream;
  let filmFrameMd5s = null;
  let selectedMd5Check = null;

  if (canUseFastKeyVerify) {
    [film, actualPictureSha, picStream, filmStream, selectedMd5Check] = await Promise.all([
      inspectVideoFast(filmPath, "film.mp4"),
      sha256File(timelinePicture.picturePath),
      probeVideoStreamHash(timelinePicture.picturePath),
      probeVideoStreamHash(filmPath),
      decodedSelectedFrameMd5s(filmPath, expectedKeyIndices, timelinePicture.frames),
    ]);
  } else {
    [film, actualPictureSha, picStream, filmStream, filmFrameMd5s] = await Promise.all([
      inspect({ path: filmPath, label: "film.mp4" }),
      sha256File(timelinePicture.picturePath),
      probeVideoStreamHash(timelinePicture.picturePath),
      probeVideoStreamHash(filmPath),
      decodedFrameMd5s(filmPath),
    ]);
  }

  if (film.packetOrderError) {
    blockers.push(`Packet timeline integrity failure: ${film.packetOrderError}`);
  }
  if (timelinePicture.pictureSha256 && actualPictureSha !== timelinePicture.pictureSha256) {
    blockers.push("Staged picture.mp4 digest changed before QA verification");
  }
  if (
    timelinePicture.streamHash?.payloadSha256 &&
    (picStream.payloadSha256 !== timelinePicture.streamHash.payloadSha256 ||
      picStream.extradataSha256 !== timelinePicture.streamHash.extradataSha256 ||
      picStream.payloadBytes !== timelinePicture.streamHash.payloadBytes)
  ) {
    blockers.push("Staged picture.mp4 video streamhash disagrees with cached picture metadata");
  }
  if (film.info.frames !== timelinePicture.frames) {
    blockers.push(`Frame count mismatch: film=${film.info.frames} vs picture=${timelinePicture.frames}`);
  }
  if (film.info.width !== timeline.size[0] || film.info.height !== timeline.size[1]) {
    blockers.push(
      `Dimensions mismatch: film=${film.info.width}x${film.info.height} vs timeline=${timeline.size[0]}x${timeline.size[1]}`,
    );
  }
  if (Math.abs(film.info.fps - timeline.fps) > 0.01) {
    blockers.push(`Frame rate mismatch: film=${film.info.fps} vs timeline=${timeline.fps}`);
  }
  if (Math.abs(film.info.start) > 0.001) {
    blockers.push(`Non-zero video start time: ${round(film.info.start * 1000)} ms`);
  }

  // Cryptographically prove video bitstream payload, extradata, and packet side data copied losslessly.
  const videoStreamMatched =
    filmStream.payloadSha256 === picStream.payloadSha256 &&
    filmStream.payloadBytes === picStream.payloadBytes &&
    filmStream.extradataSha256 === picStream.extradataSha256 &&
    filmStream.sideDataSig === picStream.sideDataSig;
  if (!videoStreamMatched) {
    blockers.push("Muxed video bitstream payload differs from picture.mp4 (not a lossless -c:v copy)");
  }

  let maxPtsDriftS = 0;
  const nPts = Math.min(film.pts.length, timelinePicture.pts.length);
  for (let i = 0; i < nPts; i++) {
    maxPtsDriftS = Math.max(maxPtsDriftS, Math.abs(film.pts[i] - timelinePicture.pts[i]));
  }
  if (maxPtsDriftS > 0.001) {
    blockers.push(`Picture PTS drifted by ${round(maxPtsDriftS * 1000)} ms after mux (limit 1.0 ms)`);
  }

  const cadence = checkCfrCadence(film.pts, timeline.fps, 2.5);
  if (!cadence.ok) {
    blockers.push(`Video cadence failure: ${cadence.reason}`);
  }

  // Recompute cut boundaries directly on post-mux `film.pts` AND verify decoded frame MD5s against picture.mp4!
  let verifiedKeyFrameMd5s = {};
  let filmBoundaries;
  if (canUseFastKeyVerify) {
    if (!selectedMd5Check.exactCountMatched) {
      blockers.push(
        `Decoded frame count mismatch on key-frame check: expected ${expectedKeyIndices.length} selected frames for ${timelinePicture.frames}f clip, got ${selectedMd5Check.decodedSelectedCount}`,
      );
    }
    for (const idx of expectedKeyIndices) {
      const k = String(idx);
      const actualMd5 = selectedMd5Check.md5ByFrame[k];
      const expectedMd5 = timelinePicture.keyFrameMd5s[k];
      if (!actualMd5 || actualMd5 !== expectedMd5) {
        blockers.push(`Decoded key frame pixel MD5 mismatch vs picture.mp4 at frame ${idx}`);
        break;
      }
      verifiedKeyFrameMd5s[k] = actualMd5;
    }
    filmBoundaries = (
      Array.isArray(shots) ? computeBoundariesFromPts(shots, film.pts, timeline.fps, timeline.transitions || []) : timelinePicture.boundaries
    ).map((b) => {
      const prevMd5 = selectedMd5Check.md5ByFrame[String(b.cutFrame - 1)] ?? null;
      const cutMd5 = selectedMd5Check.md5ByFrame[String(b.cutFrame)] ?? null;
      const md5Matched = Boolean(
        prevMd5 &&
          cutMd5 &&
          prevMd5 === timelinePicture.keyFrameMd5s[String(b.cutFrame - 1)] &&
          cutMd5 === timelinePicture.keyFrameMd5s[String(b.cutFrame)],
      );
      return { ...b, prevFrameMd5: prevMd5, cutFrameMd5: cutMd5, md5Matched };
    });
  } else {
    const picFrameMd5s = Array.isArray(timelinePicture.frameMd5s)
      ? timelinePicture.frameMd5s
      : await decodedFrameMd5s(timelinePicture.picturePath);
    if (filmFrameMd5s.length !== picFrameMd5s.length) {
      blockers.push(`Decoded frame count mismatch: film=${filmFrameMd5s.length} vs picture=${picFrameMd5s.length}`);
    } else {
      let firstMismatch = -1;
      for (let i = 0; i < filmFrameMd5s.length; i++) {
        if (filmFrameMd5s[i] !== picFrameMd5s[i]) {
          firstMismatch = i;
          break;
        }
      }
      if (firstMismatch >= 0) {
        blockers.push(`Decoded frame pixel MD5 mismatch vs picture.mp4 at frame ${firstMismatch}`);
      }
    }
    filmBoundaries = (
      Array.isArray(shots) ? computeBoundariesFromPts(shots, film.pts, timeline.fps, timeline.transitions || []) : timelinePicture.boundaries
    ).map((b) => {
      const prevMd5 = filmFrameMd5s[b.cutFrame - 1] ?? null;
      const cutMd5 = filmFrameMd5s[b.cutFrame] ?? null;
      const md5Matched = Boolean(
        prevMd5 &&
          cutMd5 &&
          prevMd5 === picFrameMd5s[b.cutFrame - 1] &&
          cutMd5 === picFrameMd5s[b.cutFrame],
      );
      return { ...b, prevFrameMd5: prevMd5, cutFrameMd5: cutMd5, md5Matched };
    });
    verifiedKeyFrameMd5s = extractKeyFrameMd5Map(filmFrameMd5s, film.info.frames, filmBoundaries);
  }

  // Collect declared timeline-global holds (from qa.holds + per-shot holds) for film-QA freeze exemption.
  const timelineHoldsTuples = [];
  for (const h of timeline.qa.holds || []) {
    if (h.channels === "all") timelineHoldsTuples.push([h.startS, h.endS]);
  }
  {
    let frameCur = 0;
    const shotSpecsById = new Map((timeline.shots || []).map((s) => [s.id, s]));
    for (const s of shots || []) {
      const spec = shotSpecsById.get(s.id);
      const shotStartS =
        Array.isArray(film.pts) && Number.isFinite(film.pts[frameCur])
          ? film.pts[frameCur]
          : frameCur / Math.max(1, timeline.fps);
      const localHolds = [
        ...(Array.isArray(spec?.holds) ? normalizeDeclaredHolds(spec.holds, timeline.fps) : []),
        ...(Array.isArray(spec?.plan?.holds) ? normalizeDeclaredHolds(spec.plan.holds, spec.plan.fps ?? timeline.fps) : []),
      ];
      for (const lh of localHolds) {
        if (lh.channels === "all") {
          timelineHoldsTuples.push([round(shotStartS + lh.startS), round(shotStartS + lh.endS)]);
        }
      }
      frameCur += Number(s.framesTotal ?? 0);
    }
  }

  // Temporal visual film-QA (single-frame flashes, localized pops, flicker, blackouts/whiteouts).
  // Reused ONLY when `reusedVerifiedPicture` bit-exact video stream + key-frame MD5s verified with zero changes
  // AND cached filmQa passes full coherence checks (counts, flags, schema, frame coverage, policy match).
  const declaredFadeWindows = Array.isArray(timelinePicture.fadeWindows) ? timelinePicture.fadeWindows : [];
  const declaredFlashWindows = Array.isArray(timelinePicture.flashWindows) ? timelinePicture.flashWindows : [];
  const declaredDissolveWindows = (filmBoundaries || [])
    .filter((b) => b?.transition && Number.isFinite(b.transition.startTimeS) && Number.isFinite(b.transition.endTimeS))
    .map((b) => [round(Math.max(0, b.transition.startTimeS - 0.08)), round(b.transition.endTimeS + 0.08)]);
  let filmQa = null;
  const cachedFilmQa = timelinePicture.cachedFilmQa;
  const canReuseFilmQa = Boolean(
    canUseFastKeyVerify &&
      videoStreamMatched &&
      blockers.length === 0 &&
      isValidCoherentFilmQa(cachedFilmQa, {
        expectedFrames: film.info.frames,
        expectedVerifyVisual: timeline.qa.verify_visual !== false,
        expectedAllowBlackout: Boolean(timeline.qa.allow_blackout),
        expectedAllowWhiteout: Boolean(timeline.qa.allow_whiteout),
        expectedFadeWindows: declaredFadeWindows,
        expectedFlashWindows: declaredFlashWindows,
        expectedDissolveWindows: declaredDissolveWindows,
      }),
  );
  if (canReuseFilmQa) {
    filmQa = { ...cachedFilmQa, reusedFromPicture: true, wallMs: 0 };
  } else {
    const mediaForScan = canUseFastKeyVerify ? await inspect({ path: filmPath, label: "film.mp4" }) : film;
    filmQa = {
      ...(await runTemporalFilmQa(mediaForScan, filmBoundaries, timeline, timelineHoldsTuples, declaredFadeWindows, declaredFlashWindows)),
      allowBlackout: Boolean(timeline.qa.allow_blackout),
      allowWhiteout: Boolean(timeline.qa.allow_whiteout),
    };
  }
  if (timeline.qa.strict_visual && timeline.qa.verify_visual !== false) {
    const coherent = isValidCoherentFilmQa(filmQa, {
      expectedFrames: film.info.frames,
      expectedVerifyVisual: true,
      expectedAllowBlackout: Boolean(timeline.qa.allow_blackout),
      expectedAllowWhiteout: Boolean(timeline.qa.allow_whiteout),
      expectedFadeWindows: declaredFadeWindows,
      expectedFlashWindows: declaredFlashWindows,
      expectedDissolveWindows: declaredDissolveWindows,
    });
    if (!coherent) {
      blockers.push("Visual film-QA report failed coherence verification (count/flag/coverage mismatch)");
    }
    if (!filmQa?.ok || (filmQa?.defects?.length || 0) > 0 || (filmQa?.defectCount ?? 0) > 0) {
      if (Array.isArray(filmQa?.defects) && filmQa.defects.length > 0) {
        for (const d of filmQa.defects) {
          blockers.push(`Visual film-QA defect (${d.type}) at frame ${d.frame} (${d.time}s)`);
        }
      } else {
        blockers.push("Visual film-QA failed (ok=false or non-zero defectCount without defect rows)");
      }
    }
  }

  // Pre-grade 3D geometry QA (motion, continuity, cinematography, physics) is invariant under pixel-only finishing.
  const canReuseGeometryQa = Boolean(canUseFastKeyVerify || timelinePicture.reusedGeometryFromRaw);

  // Generic pre-composite motion-aware QA (detects camera/actor/rig stalls even through moving weather!).
  let motionQa = null;
  const cachedMotionQa = timelinePicture.cachedMotionQa;
  const motionQaExpectedOpts = {
    expectedVerifyMotion: timeline.qa.verify_motion !== false,
    expectedShots: Array.isArray(shots) ? shots.length : undefined,
    expectedMinHoldS: timeline.qa.min_hold_s,
  };
  const canReuseMotionQa = Boolean(
    canReuseGeometryQa &&
      videoStreamMatched &&
      blockers.length === 0 &&
      isValidCoherentMotionQa(cachedMotionQa, motionQaExpectedOpts),
  );
  if (canReuseMotionQa) {
    motionQa = { ...cachedMotionQa, reusedFromPicture: true, wallMs: 0 };
  } else if (
    canReuseGeometryQa &&
    cachedMotionQa &&
    timeline.qa.verify_motion !== false &&
    !(shots || []).some((s) => s.motionQa)
  ) {
    // Reused verified picture had an incoherent motionQa summary and per-shot motionQa was not recomputed:
    // preserve it so coherence checks fail closed instead of silently synthesizing a clean summary.
    motionQa = { ...cachedMotionQa, reusedFromPicture: true, wallMs: 0 };
  } else {
    const mStart = performance.now();
    let frameCursor = 0;
    const enrichedShots = (shots || []).map((s) => {
      const startS =
        Array.isArray(film.pts) && Number.isFinite(film.pts[frameCursor])
          ? film.pts[frameCursor]
          : frameCursor / Math.max(1, timeline.fps);
      frameCursor += Number(s.framesTotal ?? 0);
      return { ...s, shotStartS: startS };
    });
    motionQa = {
      ...aggregateTimelineMotionQa(enrichedShots, {
        enabled: timeline.qa.verify_motion !== false,
        fps: timeline.fps,
        minHoldS: timeline.qa.min_hold_s,
      }),
      wallMs: ms(mStart),
    };
  }
  if ((timeline.qa.strict_motion || timeline.qa.strict_visual) && timeline.qa.verify_motion !== false) {
    if (!isValidCoherentMotionQa(motionQa, motionQaExpectedOpts)) {
      blockers.push("Motion QA report failed coherence verification (count, shot-detail, or flag mismatch)");
    }
    if (!motionQa?.ok || (motionQa?.defectCount ?? 0) > 0) {
      for (const d of motionQa?.defects || []) {
        blockers.push(`Motion QA defect (${d.type}) in ${d.shotId} at f${d.frame}-f${d.lastFrame} (${d.time}s-${d.end}s): ${d.detail}`);
      }
      if (!motionQa?.defects?.length) blockers.push("Motion QA failed");
    }
  }

  // Generic cross-shot continuity QA.
  let continuityQa = null;
  const cachedContinuityQa = timelinePicture.cachedContinuityQa;
  const continuityExpectedOpts = {
    expectedVerifyContinuity: timeline.qa.verify_continuity !== false,
    maxStationGapM: timeline.qa.max_station_gap_m,
    maxClipGap: timeline.qa.max_clip_gap,
  };
  const canReuseContinuityQa = Boolean(
    canReuseGeometryQa &&
      videoStreamMatched &&
      blockers.length === 0 &&
      isValidCoherentContinuityQa(cachedContinuityQa, continuityExpectedOpts),
  );
  if (canReuseContinuityQa) {
    continuityQa = { ...cachedContinuityQa, reusedFromPicture: true };
  } else if (
    canReuseGeometryQa &&
    cachedContinuityQa &&
    timeline.qa.verify_continuity !== false &&
    !(shots || []).some((s) => s.continuityState)
  ) {
    continuityQa = { ...cachedContinuityQa, reusedFromPicture: true };
  } else {
    continuityQa = validateEditorialContinuity(shots || [], {
      enabled: timeline.qa.verify_continuity !== false,
      maxStationGapM: timeline.qa.max_station_gap_m,
      maxClipGap: timeline.qa.max_clip_gap,
    });
  }
  if (timeline.qa.strict_continuity && timeline.qa.verify_continuity !== false) {
    if (!isValidCoherentContinuityQa(continuityQa, continuityExpectedOpts)) {
      blockers.push("Continuity QA report failed coherence verification (count, transition, or flag mismatch)");
    }
    if (!continuityQa?.ok || (continuityQa?.defectCount ?? 0) > 0) {
      for (const d of continuityQa?.defects || []) {
        blockers.push(`Continuity defect (${d.type}): ${d.detail}`);
      }
      if (!continuityQa?.defects?.length) blockers.push("Continuity QA failed");
    }
  }

  // Opt-in Cinematography QA (screen direction, 180-deg crossing, lost subject, jump cut, tracking jerk).
  let cinematographyQa = null;
  if (timeline.qa.verify_cinematography) {
    const cachedCine = timelinePicture.cachedCinematographyQa;
    const canReuseCine = Boolean(
      canReuseGeometryQa &&
        videoStreamMatched &&
        blockers.length === 0 &&
        isValidCoherentCinematographyQa(cachedCine, { expectedVerifyCinematography: true }),
    );
    if (canReuseCine) {
      cinematographyQa = { ...cachedCine, reusedFromPicture: true };
    } else if (canReuseGeometryQa && cachedCine && !(shots || []).some((s) => s.cinematography)) {
      cinematographyQa = { ...cachedCine, reusedFromPicture: true };
    } else {
      cinematographyQa = validateEditorialCinematography(shots || [], { enabled: true });
    }
    if (timeline.qa.strict_cinematography) {
      if (!isValidCoherentCinematographyQa(cinematographyQa, { expectedVerifyCinematography: true })) {
        blockers.push("Cinematography QA report failed coherence verification");
      }
      if (!cinematographyQa?.ok || (cinematographyQa?.defectCount ?? 0) > 0) {
        for (const d of cinematographyQa?.defects || []) {
          blockers.push(`Cinematography defect (${d.type}): ${d.detail}`);
        }
        if (!cinematographyQa?.defects?.length) blockers.push("Cinematography QA failed");
      }
    }
  }

  // Opt-in Physical Believability QA (wheel roll / skating, full stops, acceleration continuity).
  let physicsQa = null;
  if (timeline.qa.verify_physics) {
    const cachedPhys = timelinePicture.cachedPhysicsQa;
    if (canReuseGeometryQa && videoStreamMatched && blockers.length === 0 && cachedPhys?.schema === "bluedraft.editorial.physicsqa.v1") {
      physicsQa = { ...cachedPhys, reusedFromPicture: true };
    } else {
      const physShots = [];
      const physDefects = [];
      for (const s of shots || []) {
        if (!s.physicsQa) continue;
        physShots.push({ id: s.id, ...s.physicsQa });
        for (const d of s.physicsQa.defects || []) physDefects.push({ ...d, shotId: s.id });
      }
      const contactShots = physShots.map((p) => p.contactSummary).filter(Boolean);
      const contactSummary =
        contactShots.length > 0
          ? {
              samples: contactShots.reduce((a, c) => a + c.samples, 0),
              minGapMm: Math.min(...contactShots.map((c) => c.minGapMm)),
              maxGapMm: Math.max(...contactShots.map((c) => c.maxGapMm)),
              worstAbsGapMm: Math.max(...contactShots.map((c) => c.worstAbsGapMm)),
              overLimitCount: contactShots.reduce((a, c) => a + c.overLimitCount, 0),
              maxSuspensionLocal: Math.max(...contactShots.map((c) => c.maxSuspensionLocal)),
              saturatedFrames: contactShots.reduce((a, c) => a + c.saturatedFrames, 0),
            }
          : null;
      physicsQa = {
        schema: "bluedraft.editorial.physicsqa.v1",
        enabled: true,
        ok: physDefects.length === 0,
        defectCount: physDefects.length,
        hasFullStop: physShots.some((p) => p.hasFullStop),
        ...(contactSummary ? { contactSummary } : {}),
        defects: physDefects,
        shots: physShots,
      };
    }
    if (timeline.qa.strict_physics && (!physicsQa.ok || physicsQa.defectCount > 0)) {
      for (const d of physicsQa.defects || []) {
        blockers.push(`Physics QA defect (${d.type}) in ${d.shotId || "shot"}: ${d.detail}`);
      }
      if (!physicsQa.defects?.length) blockers.push("Physics QA failed");
    }
  }

  if (timeline.qa.verify_boundaries) {
    for (const b of filmBoundaries) {
      if (!b.ok) {
        blockers.push(
          `Boundary discontinuity at cut ${b.afterShot} -> ${b.beforeShot} (frame ${b.cutFrame}): step ${b.deltaMs} ms vs expected ${b.expectedStepMs} ms`,
        );
      }
      if (!b.md5Matched) {
        blockers.push(
          `Boundary decoded frame mismatch at cut ${b.afterShot} -> ${b.beforeShot} (frame ${b.cutFrame})`,
        );
      }
    }
  }

  const verifiedDigests = {
    "film.mp4": film.info.sha256,
    "picture.mp4": actualPictureSha,
  };
  if (timelinePicture.rawPicturePath) {
    verifiedDigests["picture_raw.mp4"] = await sha256File(timelinePicture.rawPicturePath);
  }
  if (timelinePicture.captionsPaths?.srtPath) {
    verifiedDigests["captions.srt"] = await sha256File(timelinePicture.captionsPaths.srtPath);
  }
  if (timelinePicture.captionsPaths?.vttPath) {
    verifiedDigests["captions.vtt"] = await sha256File(timelinePicture.captionsPaths.vttPath);
  }
  if (timelinePicture.storyboardInfo?.path) {
    verifiedDigests["storyboard.png"] = await sha256File(timelinePicture.storyboardInfo.path);
  }

  let finishQa = timelinePicture.finishReport ? { ...timelinePicture.finishReport } : null;
  if (timelinePicture.captionsPaths?.softTrack) {
    const { stdout: subProbeRaw } = await exec(
      "ffprobe",
      [
        "-v",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-select_streams",
        "s:0",
        "-show_entries",
        "stream=codec_name",
        "-print_format",
        "json",
        "-i",
        filmPath,
      ],
      EXEC_LIMITS,
    );
    const subCodec = JSON.parse(subProbeRaw || "{}")?.streams?.[0]?.codec_name ?? null;
    if (subCodec !== "mov_text") {
      blockers.push(`Expected mov_text soft subtitle stream in film.mp4, got ${subCodec || "none"}`);
    }
    if (finishQa) finishQa.subtitleCodec = subCodec;
  }
  if (timelinePicture.storyboardInfo && finishQa) {
    finishQa.storyboard = {
      file: "storyboard.png",
      width: timelinePicture.storyboardInfo.width,
      height: timelinePicture.storyboardInfo.height,
      tiles: timelinePicture.storyboardInfo.tiles,
    };
  }

  let audioQa = null;
  if (audioResult) {
    const [actualWavSha, actualAudioJsonSha, filmAudio, refAudio] = await Promise.all([
      sha256File(audioResult.wavPath),
      audioResult.reportPath ? sha256File(audioResult.reportPath) : Promise.resolve(null),
      decodeAudio(film.source, film.info.start),
      decodeAudio({ path: audioResult.wavPath, label: "master.wav" }),
    ]);
    if (audioResult.wavSha256 && actualWavSha !== audioResult.wavSha256) {
      blockers.push("Staged master.wav digest changed before QA verification");
    }
    verifiedDigests["master.wav"] = actualWavSha;
    if (actualAudioJsonSha) verifiedDigests["audio.json"] = actualAudioJsonSha;
    if (audioResult.report?.stems?.fx) {
      const stemBase = path.dirname(audioResult.wavPath);
      const fxStemFile = path.join(stemBase, audioResult.report.stems.fx);
      const scStemFile = audioResult.report.stems.score ? path.join(stemBase, audioResult.report.stems.score) : null;
      verifiedDigests[audioResult.report.stems.fx] = await sha256File(fxStemFile);
      if (scStemFile) verifiedDigests[audioResult.report.stems.score] = await sha256File(scStemFile);
    }

    const lv = levels(filmAudio, film.info.duration);
    const refLv = levels(refAudio, film.info.duration);
    const expectedSamples = Math.round(film.info.duration * RATE);
    const peakDbfs = Number(audioResult.report?.levels?.peak_dbfs ?? -200);
    const audible = peakDbfs > -60;

    if (filmAudio.rate !== RATE || filmAudio.channels !== 2) {
      blockers.push(`Audio format mismatch: ${filmAudio.rate} Hz ${filmAudio.channels}ch (expected 48000 Hz 2ch)`);
    }
    if (lv.overFullScaleSamples > 0) {
      blockers.push(`Audio clipped: ${lv.overFullScaleSamples} over-full-scale samples`);
    }
    if (lv.breaks.length > 0) {
      blockers.push(`Audio has ${lv.breaks.length} decoded packet discontinuities`);
    }
    if (Math.abs(filmAudio.segments[0].t) > 48) {
      blockers.push(`Audio start offset ${filmAudio.segments[0].t} samples exceeds 1 ms`);
    }
    if (Math.abs(filmAudio.samples - expectedSamples) > 1440) {
      blockers.push(
        `Audio sample count ${filmAudio.samples} differs from picture duration (${expectedSamples}) by > 30 ms`,
      );
    }
    if (!Number.isFinite(lv.tailMs) || Math.abs(lv.tailMs) > 30) {
      blockers.push(`Audio end alignment tailMs=${lv.tailMs} ms exceeds ±30 ms limit`);
    }

    // Per-channel decoded RMS level verification against master.wav (AAC 224k tolerance ±0.75 dB).
    // Correlation is scale-invariant, so this catches stale/wrong-gain muxed tracks (e.g. -1 dB vs +2 dB)!
    const channelRmsDiffDb = [];
    const maxRmsDiffAllowedDb = 0.75;
    for (let ch = 0; ch < Math.min(lv.channelRmsDbfs.length, refLv.channelRmsDbfs.length); ch++) {
      const fRms = lv.channelRmsDbfs[ch];
      const rRms = refLv.channelRmsDbfs[ch];
      const fNum = typeof fRms === "number" && Number.isFinite(fRms);
      const rNum = typeof rRms === "number" && Number.isFinite(rRms);
      if (fNum && rNum) {
        const diff = round(Math.abs(fRms - rRms));
        channelRmsDiffDb.push(diff);
        if (Math.max(fRms, rRms) > -70 && diff > maxRmsDiffAllowedDb) {
          blockers.push(
            `Per-channel audio RMS mismatch on ch${ch}: film=${fRms} dBFS vs master=${rRms} dBFS (diff ${diff} dB > ${maxRmsDiffAllowedDb} dB AAC tolerance)`,
          );
        }
      } else if (fNum !== rNum) {
        const activeVal = fNum ? fRms : rRms;
        channelRmsDiffDb.push(null);
        if (activeVal > -60) {
          blockers.push(
            `Per-channel audio RMS mismatch on ch${ch}: film=${fRms} dBFS vs master=${rRms} dBFS`,
          );
        }
      } else {
        channelRmsDiffDb.push(0);
      }
    }

    let syncSummary = null;
    let issues = [];
    if (timeline.qa.verify_sync) {
      const sync = compareEditorialAudio(filmAudio, refAudio, film.info.duration);
      issues = soundIssues({ ...lv, reference: sync }, film);

      let audibleChecked = 0;
      let audibleMatched = 0;
      let remuxProof = null;
      if (audible) {
        const numericRms = lv.channelRmsDbfs.filter((v) => typeof v === "number" && Number.isFinite(v));
        const filmAudible = numericRms.length > 0 && Math.max(...numericRms) > -80 && lv.firstAboveMinus60 !== null;
        if (!filmAudible) {
          blockers.push("Muxed film audio is silent/muted despite audible master.wav");
        } else {
          // Verify end-of-signal alignment against master.wav so late truncation/shift is caught.
          if (lv.lastAboveMinus60 != null && refLv.lastAboveMinus60 != null) {
            const endDiffS = Math.abs(lv.lastAboveMinus60 - refLv.lastAboveMinus60);
            const endLimitS = Math.max(0.06, timeline.qa.max_lag_ms / 1000 + 0.04);
            if (endDiffS > endLimitS) {
              blockers.push(
                `Audio end-of-signal alignment differs from master.wav by ${round(endDiffS * 1000)} ms (limit ${round(endLimitS * 1000)} ms)`,
              );
            }
          }

          if (sync.checked === 0) {
            if (film.info.duration >= 0.26) {
              blockers.push("Audio sync verification checked 0 windows on audible track");
            } else {
              const directCorr = directZeroLagCosine(filmAudio, refAudio);
              if (directCorr < 0.7) {
                blockers.push(`Short-clip audio correlation ${round(directCorr)} below 0.70 threshold`);
              }
            }
          } else {
            const missingWins = sync.windows.filter((w) => w.state === "missing");
            const boundaryWins = sync.windows.filter((w) => w.state === "boundary");
            if (missingWins.length > 0) {
              blockers.push(`Audio sync missing decoded audio in ${missingWins.length}/${sync.checked} windows`);
            }
            if (boundaryWins.length > 0) {
              blockers.push("Audio sync correlation hit search boundary (possible drift > 180 ms)");
            }

            const span = Math.min(0.25, film.info.duration * 0.44);
            const audibleWins = sync.windows.filter((w) => windowPeakInAudio(refAudio, w.source, span) > 0.003);
            audibleChecked = audibleWins.length;
            audibleMatched = audibleWins.filter((w) => w.state === "matched").length;
            const weakAudible = audibleWins.filter((w) => w.state === "weak");

            const minRequired = Math.ceil(audibleChecked * 0.75);
            const uncertainTones = audibleMatched < minRequired &&
              sync.windows.some(w => w.state === "ambiguous") &&
              (sync.maxAbsoluteLagMs == null || sync.maxAbsoluteLagMs === 0);
            if ((sync.quietGrid || uncertainTones) && !blockers.length && !timelinePicture.captionsPaths?.srtPath &&
                sync.windows.every(w => w.state === "matched" || w.state === "ambiguous") &&
                (sync.maxAbsoluteLagMs == null || sync.maxAbsoluteLagMs <= timeline.qa.max_lag_ms)) {
              remuxProof = await proveExactRemux({
                picturePath: timelinePicture.picturePath, masterPath: audioResult.wavPath, filmPath,
                pictureHash: timelinePicture.pictureSha256, masterHash: audioResult.wavSha256, filmHash: film.info.sha256,
              });
            }
            if (sync.quietGrid && !remuxProof) {
              blockers.push("Sparse audio requires a verified event match or ambiguity and byte-identical remux");
            } else if (weakAudible.length > 0) {
              blockers.push(
                `Audio sync correlation weak in ${weakAudible.length}/${audibleChecked} audible windows (at ${weakAudible[0].time}s)`,
              );
            } else if (audibleMatched < minRequired && !remuxProof) {
              blockers.push(
                `Insufficient audible audio sync coverage: ${audibleMatched}/${audibleChecked} audible windows matched (need >= ${minRequired})`,
              );
            } else if (sync.matched === 0 && !remuxProof) {
              blockers.push(
                `Audio sync correlation failed: 0/${sync.checked} windows matched master.wav (possible wrong track or >180 ms drift)`,
              );
            }

            if (sync.maxAbsoluteLagMs != null && sync.maxAbsoluteLagMs > timeline.qa.max_lag_ms) {
              blockers.push(
                `Audio sync lag ${sync.maxAbsoluteLagMs} ms exceeds limit ${timeline.qa.max_lag_ms} ms`,
              );
            }
          }
        }
      }
      syncSummary = {
        enabled: true,
        checked: sync.checked,
        matched: sync.matched,
        audibleChecked,
        audibleMatched,
        ...(sync.quietGrid ? { quietGrid: sync.quietGrid, events: sync.windows } : {}),
        ...(remuxProof ? {remuxProof} : {}),
        medianLagMs: sync.medianLagMs,
        maxAbsoluteLagMs: sync.maxAbsoluteLagMs,
        maxAllowedLagMs: timeline.qa.max_lag_ms,
      };
    } else {
      syncSummary = {
        enabled: false,
        checked: 0,
        matched: 0,
        audibleChecked: 0,
        audibleMatched: 0,
        medianLagMs: null,
        maxAbsoluteLagMs: null,
        maxAllowedLagMs: timeline.qa.max_lag_ms,
      };
    }

    // Optional fail-closed BS.1770-4 delivered loudness verification on actual decoded film.mp4 AAC stream.
    let deliveredLoudness = audioResult.report?.loudness ?? null;
    if (timeline.qa.verify_loudness || timeline.audio?.mastering?.verify_loudness) {
      const decCount = filmAudio.samples;
      const dl = new Float32Array(decCount);
      const dr = new Float32Array(decCount);
      for (let i = 0; i < decCount; i++) {
        dl[i] = filmAudio.pcm[i * 2];
        dr[i] = filmAudio.pcm[i * 2 + 1];
      }
      deliveredLoudness = measureBs1770Loudness(dl, dr, RATE);
      const mSpec = validateMasteringSpec(timeline.audio?.mastering);
      if (mSpec) {
        if (
          mSpec.target_lufs !== null &&
          deliveredLoudness.integratedLufs !== null &&
          Math.abs(deliveredLoudness.integratedLufs - mSpec.target_lufs) > mSpec.lufs_tolerance_lu
        ) {
          blockers.push(
            `Delivered loudness ${deliveredLoudness.integratedLufs} LUFS deviates from target ${mSpec.target_lufs} LUFS beyond ±${mSpec.lufs_tolerance_lu} LU`,
          );
        }
        // Allow up to 0.35 dB AAC codec inter-sample overhead above PCM limiter ceiling
        if (deliveredLoudness.truePeakDbfs > mSpec.true_peak_db + 0.35) {
          blockers.push(
            `Delivered true peak ${deliveredLoudness.truePeakDbfs} dBFS exceeds ceiling ${mSpec.true_peak_db} dBFS (+0.35 dB AAC allowance)`,
          );
        }
      } else if (deliveredLoudness.truePeakDbfs > -1.0) {
        blockers.push(
          `Delivered true peak ${deliveredLoudness.truePeakDbfs} dBFS exceeds -1.0 dBFS broadcast ceiling (enable audio.mastering to normalize and limit)`,
        );
      }
    }

    audioQa = {
      audible,
      sampleRate: lv.sampleRate,
      channels: lv.channels,
      sampleCount: lv.sampleCount,
      startMs: lv.startMs,
      tailMs: lv.tailMs,
      overFullScaleSamples: lv.overFullScaleSamples,
      breaks: lv.breaks.length,
      channelRmsDbfs: lv.channelRmsDbfs,
      masterChannelRmsDbfs: refLv.channelRmsDbfs,
      channelRmsDiffDb,
      loudness: deliveredLoudness,
      ...(audioResult.report?.scoreFit ? { scoreFit: audioResult.report.scoreFit } : {}),
      ...(audioResult.report?.ducking ? { ducking: audioResult.report.ducking } : {}),
      ...(audioResult.report?.mastering ? { mastering: audioResult.report.mastering } : {}),
      ...(audioResult.report?.stems ? { stems: audioResult.report.stems } : {}),
      sync: syncSummary,
      issues,
      markerCount: audioResult.report?.markerCount ?? 0,
      boundEventCount: audioResult.report?.boundEventCount ?? 0,
      manualEventCount: audioResult.report?.manualEventCount ?? 0,
      cueBindings: audioResult.report?.cueBindings ?? [],
    };
  }

  return {
    ok: blockers.length === 0,
    blockers,
    verifiedDigests,
    video: {
      sha256: film.info.sha256,
      videoStreamSha256: filmStream.payloadSha256,
      videoExtradataSha256: filmStream.extradataSha256,
      videoPayloadBytes: filmStream.payloadBytes,
      videoSideDataSig: filmStream.sideDataSig,
      videoStreamMatched,
      codec: film.info.codec,
      width: film.info.width,
      height: film.info.height,
      fps: film.info.fps,
      timeBase: film.info.timeBase,
      startS: film.info.start,
      frames: film.info.frames,
      duration: film.info.duration,
      maxPtsDriftMs: round(maxPtsDriftS * 1000),
      worstCadenceErrorMs: cadence.worstErrorMs,
      verificationMode: canUseFastKeyVerify ? "streamhash_plus_key_framemd5" : "full_framemd5",
      keyFrameMd5s: verifiedKeyFrameMd5s,
      cutVerification: timelinePicture.cutVerification ?? null,
    },
    boundaries: filmBoundaries,
    filmQa,
    motionQa,
    continuityQa,
    ...(cinematographyQa ? { cinematographyQa } : {}),
    ...(physicsQa ? { physicsQa } : {}),
    ...(finishQa ? { finish: finishQa } : {}),
    audio: audioQa,
    wallMs: ms(t0),
  };
}

/**
 * Build a declarative `bluedraft.editorial.v1` timeline into an isolated staged candidate
 * and atomically promote it to `<workspace>/accepted.json` + `<workspace>/current` ONLY after QA passes.
 *
 * Non-dry-run builds run under an exclusive cross-process workspace lock (`withWorkspaceLock`),
 * and any failure or mid-render worker crash leaves the previously accepted revision 100% intact.
 */
export async function buildEditorial(
  timelineInput,
  {
    workspace,
    timelineDir: explicitTimelineDir = null,
    cacheDir = null,
    label = null,
    dryRun = false,
    allowedRoots = null,
    renderShot = null,
    onWorkerSpawn = null,
    signal, onFrame, requireStageFrames = false,
    beforePromote = null,
    onBeforeAcceptedWrite = null,
    onAfterAcceptedWrite = null,
    reuseVerifiedPicture = null,
    reuseRawPicture = null,
    pendingDraftSync = null,
    lockHeld = false,
  } = {},
) {
  if (!workspace) throw Object.assign(Error("buildEditorial requires a `workspace` directory"), { status: 400 });
  const totalStart = performance.now();
  const timingsMs = {};

  const planStart = performance.now();
  const workspaceDir = path.resolve(workspace);
  const usingDefaultCache = !cacheDir;
  const cacheRoot = path.resolve(cacheDir || path.join(workspaceDir, ".cache"));
  const shotCacheDir = path.join(cacheRoot, "shot-cache");
  const editorialCache = openEditorialCache(cacheRoot);
  const setFingerprintMemo = new Map();

  const loadAndValidateTimeline = async () => {
    let rawTimeline;
    let timelineDir;
    let timelineSource = null;
    if (typeof timelineInput === "string") {
      timelineSource = path.resolve(timelineInput);
      timelineDir = explicitTimelineDir ? path.resolve(explicitTimelineDir) : path.dirname(timelineSource);
      rawTimeline = JSON.parse(await fs.readFile(timelineSource, "utf8"));
    } else {
      timelineDir = explicitTimelineDir ? path.resolve(explicitTimelineDir) : workspaceDir;
      rawTimeline = timelineInput;
    }
    return { timeline: validateTimeline(rawTimeline), timelineDir, timelineSource };
  };

  if (dryRun) {
    // Strictly read-only: ZERO directory creation, ZERO cache file copies.
    // Still verify existing .cache container is not a symlink.
    const [{ timeline, timelineDir }, encoder] = await Promise.all([loadAndValidateTimeline(), encoderStamp()]);
    timingsMs.plan = ms(planStart);
    const cacheSt = await fs.lstat(cacheRoot).catch(() => null);
    if (cacheSt && (!cacheSt.isDirectory() || cacheSt.isSymbolicLink())) {
      throw Object.assign(Error(`Cache root must be a local non-symlink directory: ${cacheRoot}`), { status: 400 });
    }
    const shots = [];
    for (const shot of timeline.shots) {
      shots.push(
        await buildShotPicture(shot, timeline, {
          timelineDir,
          cacheRoot,
          shotCacheDir,
          editorialCache,
          encoder,
          setFingerprintMemo,
          allowedRoots,
          timelineFps: timeline.fps,
          candidate: null,
          dryRun: true,
          renderShot,
        }),
      );
    }
    return {
      schema: EDITORIAL_RESULT_SCHEMA,
      dryRun: true,
      title: timeline.title,
      workspace: workspaceDir,
      cacheRoot,
      shots,
      timingsMs: { ...timingsMs, total: ms(totalStart) },
    };
  }

  const runLockedBuild = async () => {
    // Recover derived pointers (`current` + pending `.sync-draft.json` rollback/gain sync) UNDER LOCK
    // BEFORE reading `timeline.json` from disk so an immediate build after an interrupted rollback
    // builds the recovered timeline rather than undoing the rollback!
    await recoverWorkspace(workspaceDir, { lockHeld: true, requiredArtifacts: ["film.mp4"] });
    const [{ timeline, timelineDir, timelineSource }, encoder] = await Promise.all([
      loadAndValidateTimeline(),
      encoderStamp(),
    ]);
    timingsMs.plan = ms(planStart);

    // Verify container directories strictly BEFORE creating or writing cache artifacts.
    let safeCacheRoot = cacheRoot;
    let safeShotCacheDir = shotCacheDir;
    if (usingDefaultCache) {
      safeCacheRoot = await ensureSafeSubdir(workspaceDir, [".cache"]);
      safeShotCacheDir = await ensureSafeSubdir(workspaceDir, [".cache", "shot-cache"]);
    } else {
      const cSt = await fs.lstat(cacheRoot).catch((err) => (err?.code === "ENOENT" ? null : Promise.reject(err)));
      if (cSt) {
        if (!cSt.isDirectory() || cSt.isSymbolicLink()) {
          throw Object.assign(Error(`Cache root must be a local non-symlink directory: ${cacheRoot}`), { status: 400 });
        }
      } else {
        await fs.mkdir(cacheRoot, { recursive: true });
      }
      safeCacheRoot = await fs.realpath(cacheRoot);
      safeShotCacheDir = await ensureSafeSubdir(safeCacheRoot, ["shot-cache"]);
    }
    const safeEditorialCache = openEditorialCache(safeCacheRoot);

    const candidate = await createCandidate(workspaceDir, { label: label || timeline.title });
    const ctx = {
      timelineDir,
      timeline,
      cacheRoot: safeCacheRoot,
      shotCacheDir: safeShotCacheDir,
      editorialCache: safeEditorialCache,
      encoder,
      setFingerprintMemo,
      allowedRoots,
      timelineFps: timeline.fps,
      candidate,
      dryRun: false,
      renderShot,
      onWorkerSpawn, signal, onFrame, requireStageFrames,
      preflightByShotId: null,
      shotResults: null,
    };

    try {
      let shotResults;
      let timelinePicture;

      if (reuseVerifiedPicture) {
        // Zero-retrace picture reuse path: pin directly to an already-verified accepted `picture.mp4`
        // without re-reading mutable shot specs or running shot builders.
        const picStart = performance.now();
        const srcPic = path.resolve(reuseVerifiedPicture.picturePath);
        const srcSt = await fs.lstat(srcPic);
        if (!srcSt.isFile() || srcSt.isSymbolicLink()) {
          throw Object.assign(Error("Verified picture.mp4 must be a local regular file"), { status: 409 });
        }
        const srcSha = await sha256File(srcPic);
        if (reuseVerifiedPicture.expectedPictureSha256 && srcSha !== reuseVerifiedPicture.expectedPictureSha256) {
          throw Object.assign(Error("Accepted picture.mp4 SHA-256 mismatch during zero-retrace remix"), { status: 409 });
        }
        const picturePath = path.join(candidate.dir, "picture.mp4");
        await copyFileSafe(srcPic, picturePath);

        // Preserve sibling `picture_raw.mp4`, `captions.srt`, `captions.vtt`, and `storyboard.png` from finished revisions!
        let preservedRawPath = null;
        let preservedRawSha = null;
        if (reuseVerifiedPicture.rawPicturePath) {
          const rSrc = path.resolve(reuseVerifiedPicture.rawPicturePath);
          const rSt = await fs.lstat(rSrc).catch(() => null);
          if (rSt && rSt.isFile() && !rSt.isSymbolicLink()) {
            preservedRawPath = path.join(candidate.dir, "picture_raw.mp4");
            await copyFileSafe(rSrc, preservedRawPath);
            preservedRawSha = await sha256File(preservedRawPath);
          }
        }
        let preservedCaptions = null;
        const revDirOfSrc = path.dirname(srcPic);
        const srcSrt = path.join(revDirOfSrc, "captions.srt");
        const srcVtt = path.join(revDirOfSrc, "captions.vtt");
        const [srtSt, vttSt] = await Promise.all([
          fs.lstat(srcSrt).catch(() => null),
          fs.lstat(srcVtt).catch(() => null),
        ]);
        if (srtSt?.isFile() && !srtSt.isSymbolicLink() && vttSt?.isFile() && !vttSt.isSymbolicLink()) {
          const dstSrt = path.join(candidate.dir, "captions.srt");
          const dstVtt = path.join(candidate.dir, "captions.vtt");
          await Promise.all([copyFileSafe(srcSrt, dstSrt), copyFileSafe(srcVtt, dstVtt)]);
          preservedCaptions = {
            srtPath: dstSrt,
            vttPath: dstVtt,
            language: timeline.finish?.captions?.language || "eng",
            softTrack: timeline.finish?.captions?.soft_track !== false,
            burnIn: timeline.finish?.captions?.burn_in === true,
            entryCount: timeline.finish?.captions?.entries?.length ?? 0,
          };
        }
        let preservedStoryboard = null;
        const srcSb = path.join(revDirOfSrc, "storyboard.png");
        const sbSt = await fs.lstat(srcSb).catch(() => null);
        if (sbSt?.isFile() && !sbSt.isSymbolicLink()) {
          const dstSb = path.join(candidate.dir, "storyboard.png");
          await copyFileSafe(srcSb, dstSb);
          preservedStoryboard = {
            path: dstSb,
            width: reuseVerifiedPicture.manifest?.metadata?.qa?.finish?.storyboard?.width ?? null,
            height: reuseVerifiedPicture.manifest?.metadata?.qa?.finish?.storyboard?.height ?? null,
            tiles: reuseVerifiedPicture.manifest?.metadata?.qa?.finish?.storyboard?.tiles ?? null,
          };
        }

        const prevMeta = reuseVerifiedPicture.manifest?.metadata || {};
        const prevShots = Array.isArray(prevMeta.shots) ? prevMeta.shots : null;
        const cachedPts = Array.isArray(prevMeta.picturePts) ? prevMeta.picturePts : null;
        const cachedInfo = prevMeta.pictureInfo && typeof prevMeta.pictureInfo === "object" ? prevMeta.pictureInfo : null;
        const cachedStreamHash =
          prevMeta.pictureStreamHash?.payloadSha256 ? prevMeta.pictureStreamHash : null;
        const cachedKeyMd5s =
          prevMeta.keyFrameMd5s && typeof prevMeta.keyFrameMd5s === "object"
            ? prevMeta.keyFrameMd5s
            : prevMeta.qa?.video?.keyFrameMd5s && typeof prevMeta.qa.video.keyFrameMd5s === "object"
              ? prevMeta.qa.video.keyFrameMd5s
              : null;

        let mediaInfo;
        let mediaPts;
        let streamHash;
        let frameMd5s = null;
        let keyFrameMd5s = null;
        let fastMetadataComplete = false;

        if (
          cachedInfo &&
          cachedPts &&
          cachedPts.length === cachedInfo.frames &&
          cachedStreamHash &&
          cachedKeyMd5s &&
          prevShots
        ) {
          const tentativeBoundaries = computeBoundariesFromPts(prevShots, cachedPts, timeline.fps);
          const reqIndices = computeKeyFrameIndices(cachedInfo.frames, tentativeBoundaries);
          if (reqIndices.every((idx) => typeof cachedKeyMd5s[String(idx)] === "string")) {
            mediaInfo = cachedInfo;
            mediaPts = cachedPts;
            streamHash = cachedStreamHash;
            keyFrameMd5s = cachedKeyMd5s;
            fastMetadataComplete = true;
          }
        }

        if (!fastMetadataComplete) {
          const [media, sh, allMd5s] = await Promise.all([
            inspect({ path: picturePath, label: "picture.mp4" }),
            probeVideoStreamHash(picturePath),
            decodedFrameMd5s(picturePath),
          ]);
          mediaInfo = media.info;
          mediaPts = media.pts;
          streamHash = sh;
          frameMd5s = allMd5s;
        }

        const effectiveShots = prevShots || timeline.shots.map((s) => ({
          id: s.id,
          kind: s.kind,
          key: "reused-picture",
          framesTotal: mediaInfo.frames,
          pictureSha256: srcSha,
          duration: mediaInfo.duration,
        }));
        shotResults = effectiveShots.map((s) => ({
          ...s,
          cacheHit: true,
          framesTraced: 0,
          framesExecuted: 0,
          framesGeometryReused: 0,
          framesCached: Number(s.framesTotal ?? 0),
          videoReencoded: false,
          wallMs: 0,
        }));
        const boundaries = computeBoundariesFromPts(shotResults, mediaPts, timeline.fps, timeline.transitions || []);
        if (!keyFrameMd5s && frameMd5s) {
          keyFrameMd5s = extractKeyFrameMd5Map(frameMd5s, mediaInfo.frames, boundaries);
        }
        timelinePicture = {
          key: prevMeta.pictureKey || `reused:${srcSha.slice(0, 16)}`,
          cacheHit: true,
          reencoded: false,
          reusedVerifiedPicture: fastMetadataComplete,
          picturePath,
          pictureSha256: srcSha,
          ...(preservedRawPath ? { rawPicturePath: preservedRawPath, rawPictureSha256: preservedRawSha } : {}),
          ...(preservedCaptions ? { captionsPaths: preservedCaptions } : {}),
          ...(preservedStoryboard ? { storyboardInfo: preservedStoryboard } : {}),
          finishReport: prevMeta.qa?.finish ?? null,
          fadeWindows: Array.isArray(prevMeta.qa?.filmQa?.fadeWindows) ? prevMeta.qa.filmQa.fadeWindows : [],
          flashWindows: Array.isArray(prevMeta.qa?.filmQa?.flashWindows) ? prevMeta.qa.filmQa.flashWindows : [],
          frames: mediaInfo.frames,
          duration: mediaInfo.duration,
          info: mediaInfo,
          pts: mediaPts,
          boundaries,
          frameMd5s,
          keyFrameMd5s,
          streamHash,
          cachedFilmQa: prevMeta.qa?.filmQa ?? null,
          cachedMotionQa: prevMeta.qa?.motionQa ?? null,
          cachedContinuityQa: prevMeta.qa?.continuityQa ?? null,
          cachedCinematographyQa: prevMeta.qa?.cinematographyQa ?? null,
          cachedPhysicsQa: prevMeta.qa?.physicsQa ?? null,
          cutVerification: prevMeta.qa?.video?.cutVerification ?? {
            method: "reused_verified_picture",
            reencoded: false,
            exactFrameMatches: mediaInfo.frames,
            totalFrames: mediaInfo.frames,
            ok: true,
          },
          wallMs: ms(picStart),
        };
        timingsMs.shots = 0;
        timingsMs.timelinePicture = timelinePicture.wallMs;
      } else if (reuseRawPicture) {
        // Zero-retrace M9 picture finishing path: pin directly to verified raw picture (`picture_raw.mp4`
        // or ungraded `picture.mp4`), skip all 3D shot tracing, and apply `timeline.finish` cleanly!
        const picStart = performance.now();
        const srcRaw = path.resolve(reuseRawPicture.rawPicturePath);
        const srcSt = await fs.lstat(srcRaw);
        if (!srcSt.isFile() || srcSt.isSymbolicLink()) {
          throw Object.assign(Error("Verified raw picture must be a local regular file"), { status: 409 });
        }
        const srcSha = await sha256File(srcRaw);
        if (reuseRawPicture.expectedRawPictureSha256 && srcSha !== reuseRawPicture.expectedRawPictureSha256) {
          throw Object.assign(Error("Accepted raw picture SHA-256 mismatch during zero-retrace finish"), { status: 409 });
        }
        const rawCopy = path.join(candidate.dir, "picture.mp4");
        await copyFileSafe(srcRaw, rawCopy);

        const prevMeta = reuseRawPicture.manifest?.metadata || {};
        const prevShots = Array.isArray(prevMeta.shots) ? prevMeta.shots : null;
        const [media, sh, allMd5s] = await Promise.all([
          inspect({ path: rawCopy, label: "picture_raw.mp4" }),
          probeVideoStreamHash(rawCopy),
          decodedFrameMd5s(rawCopy),
        ]);
        const effectiveShots = prevShots || timeline.shots.map((s) => ({
          id: s.id,
          kind: s.kind,
          key: "reused-raw-picture",
          framesTotal: media.info.frames,
          pictureSha256: srcSha,
          duration: media.info.duration,
        }));
        shotResults = effectiveShots.map((s) => ({
          ...s,
          cacheHit: true,
          framesTraced: 0,
          framesExecuted: 0,
          framesGeometryReused: 0,
          framesCached: Number(s.framesTotal ?? 0),
          videoReencoded: false,
          wallMs: 0,
        }));
        const boundaries = computeBoundariesFromPts(shotResults, media.pts, timeline.fps, timeline.transitions || []);
        const rawPicObj = {
          key: `raw:${srcSha.slice(0, 16)}`,
          cacheHit: true,
          reencoded: false,
          reusedVerifiedPicture: false,
          reusedGeometryFromRaw: true,
          picturePath: rawCopy,
          pictureSha256: srcSha,
          frames: media.info.frames,
          duration: media.info.duration,
          info: media.info,
          pts: media.pts,
          boundaries,
          frameMd5s: allMd5s,
          keyFrameMd5s: extractKeyFrameMd5Map(allMd5s, media.info.frames, boundaries),
          streamHash: sh,
          cachedFilmQa: null,
          cachedMotionQa: prevMeta.qa?.motionQa ?? null,
          cachedContinuityQa: prevMeta.qa?.continuityQa ?? null,
          cachedCinematographyQa: prevMeta.qa?.cinematographyQa ?? null,
          cachedPhysicsQa: prevMeta.qa?.physicsQa ?? null,
          cutVerification: {
            method: "reused_raw_picture_finish",
            reencoded: Boolean(timeline.finish?.hasPixelTransform),
            exactFrameMatches: media.info.frames,
            totalFrames: media.info.frames,
            ok: true,
          },
          wallMs: ms(picStart),
        };
        const finishStart = performance.now();
        timelinePicture = await applyFinishStageToPicture(rawPicObj, timeline, ctx, shotResults);
        timingsMs.shots = 0;
        timingsMs.timelinePicture = ms(picStart);
        timingsMs.finish = ms(finishStart);
      } else {
        const preflight = await preflightTimelineBeforeRender(timeline, ctx);
        ctx.preflightByShotId = preflight.preflightByShotId;
        timingsMs.preflight = preflight.wallMs;

        const shotsStart = performance.now();
        shotResults = [];
        for (const shot of timeline.shots) {
          shotResults.push(await buildShotPicture(shot, timeline, ctx));
        }
        timingsMs.shots = ms(shotsStart);

        const picStart = performance.now();
        const rawPicture = await assembleTimelinePicture(shotResults, timeline, ctx);
        const finishStart = performance.now();
        timelinePicture = await applyFinishStageToPicture(rawPicture, timeline, ctx, shotResults);
        timingsMs.timelinePicture = ms(picStart);
        if (timeline.finish) timingsMs.finish = ms(finishStart);
      }

      ctx.shotResults = shotResults;
      const audioStart = performance.now();
      const audioResult = await buildAudioMaster(timeline.audio, timelinePicture, ctx);
      timingsMs.audioMix = ms(audioStart);

      const muxStart = performance.now();
      const filmPath = path.join(candidate.dir, "film.mp4");
      const muxRes = await muxFilm(timelinePicture.picturePath, audioResult, filmPath, {
        srtPath: timelinePicture.captionsPaths?.softTrack ? timelinePicture.captionsPaths.srtPath : null,
        captionLanguage: timelinePicture.captionsPaths?.language || "eng",
      });
      timingsMs.mux = ms(muxStart);

      // Optional M9 storyboard contact sheet rendered from finished film.mp4 before QA digest binding!
      if (timelinePicture.finishSpec?.storyboard && !timelinePicture.storyboardInfo) {
        const sbStart = performance.now();
        const sbPath = path.join(candidate.dir, "storyboard.png");
        const loud = audioResult?.report?.loudness;
        const metaParts = [
          `${timeline.size[0]}x${timeline.size[1]} @ ${timeline.fps}fps`,
          `${timelinePicture.frames}f`,
          timelinePicture.finishSpec.preset !== "none" ? `look:${timelinePicture.finishSpec.preset}` : null,
          timelinePicture.finishSpec.letterbox && timelinePicture.finishSpec.letterbox !== "none" ? `aspect:${timelinePicture.finishSpec.letterbox}` : null,
          loud?.integratedLufs != null ? `${loud.integratedLufs.toFixed(1)} LUFS` : null,
        ].filter(Boolean);
        timelinePicture.storyboardInfo = await renderStoryboardSheet({
          videoPath: filmPath,
          outPath: sbPath,
          shots: shotResults,
          boundaries: timelinePicture.boundaries,
          totalFrames: timelinePicture.frames,
          fps: timeline.fps,
          title: timeline.title,
          revisionId: candidate.revisionId,
          metaLine: metaParts.join(" · "),
        });
        timingsMs.storyboard = ms(sbStart);
      }

      const qaStart = performance.now();
      const qaReport = await verifyStagedFilm({
        filmPath,
        timelinePicture,
        shots: shotResults,
        audioResult,
        timeline,
      });
      timingsMs.qa = ms(qaStart);

      const qaPath = path.join(candidate.dir, "qa.json");
      const qaJsonSha256 = await atomicWriteJson(qaPath, qaReport);

      const resolvedTimelinePath = path.join(candidate.dir, "timeline.resolved.json");
      const resolvedTimelineSha256 = await atomicWriteJson(resolvedTimelinePath, {
        ...timeline,
        source: timelineSource,
        revisionId: candidate.revisionId,
      });

      const declaredArtifacts = ["film.mp4", "picture.mp4", "qa.json", "timeline.resolved.json"];
      if (timelinePicture.rawPicturePath) declaredArtifacts.push("picture_raw.mp4");
      if (timelinePicture.captionsPaths?.srtPath) declaredArtifacts.push("captions.srt");
      if (timelinePicture.captionsPaths?.vttPath) declaredArtifacts.push("captions.vtt");
      if (timelinePicture.storyboardInfo?.path) declaredArtifacts.push("storyboard.png");
      if (audioResult) {
        declaredArtifacts.push("master.wav", "audio.json");
        if (audioResult.report?.stems?.fx) declaredArtifacts.push(audioResult.report.stems.fx);
        if (audioResult.report?.stems?.score) declaredArtifacts.push(audioResult.report.stems.score);
      }

      // Snapshot the QA verdict, blockers, report, and COMPLETE declared digest map immutably BEFORE invoking
      // `beforePromote`, and pass only a deep clone to the hook so in-process mutations can NEVER bypass verification!
      const frozenQaReport = structuredClone(qaReport);
      const snapshotQaOk =
        frozenQaReport.ok === true &&
        Array.isArray(frozenQaReport.blockers) &&
        frozenQaReport.blockers.length === 0;
      const snapshotQaBlockers = Array.isArray(frozenQaReport.blockers) ? [...frozenQaReport.blockers] : [];
      const frozenExpectedDigests = Object.freeze({
        ...(frozenQaReport.verifiedDigests || {}),
        "qa.json": qaJsonSha256,
        "timeline.resolved.json": resolvedTimelineSha256,
      });

      if (typeof beforePromote === "function") {
        await beforePromote({
          candidate: { ...candidate },
          qaReport: structuredClone(frozenQaReport),
          filmPath,
        });
      }

      const framesTotal = timelinePicture.frames;
      const framesTraced = shotResults.reduce((acc, s) => acc + Number(s.framesTraced ?? 0), 0);
      const framesExecuted = shotResults.reduce((acc, s) => acc + Number(s.framesExecuted ?? s.framesTraced ?? 0), 0);
      const framesGeometryReused = shotResults.reduce((acc, s) => acc + Number(s.framesGeometryReused ?? 0), 0);
      const framesCached = shotResults.reduce((acc, s) => acc + Number(s.framesCached ?? 0), 0);
      const shotsCacheHit = shotResults.filter((s) => s.cacheHit).length;
      const summary = {
        shotsTotal: shotResults.length,
        shotsCacheHit,
        shotsRendered: shotResults.length - shotsCacheHit,
        framesTotal,
        framesTraced,
        framesExecuted,
        framesGeometryReused,
        framesCached,
        timelinePictureCacheHit: timelinePicture.cacheHit,
        videoReencoded: shotResults.some((s) => s.videoReencoded) || timelinePicture.reencoded,
        audioPresent: Boolean(audioResult),
        audioCacheHit: Boolean(audioResult?.cacheHit),
        audioFxCacheHit: Boolean(audioResult?.fxCacheHit),
        audioRemuxed: Boolean(muxRes.remuxed),
      };

      if (pendingDraftSync) {
        await writePendingDraftSync(workspaceDir, {
          targetRevisionId: candidate.revisionId,
          mode: pendingDraftSync.mode || "full",
          audioUpdates: pendingDraftSync.audioUpdates || null,
          finishUpdate: pendingDraftSync.finishUpdate !== undefined ? pendingDraftSync.finishUpdate : undefined,
        });
      }

      const promoteStart = performance.now();
      const promoted = await promoteCandidate(workspaceDir, candidate, {
        lockHeld: true,
        artifacts: declaredArtifacts,
        onBeforeAcceptedWrite,
        onAfterAcceptedWrite,
        metadata: {
          schema: EDITORIAL_RESULT_SCHEMA,
          title: timeline.title,
          fps: timeline.fps,
          size: timeline.size,
          summary,
          pictureKey: timelinePicture.key,
          pictureSha256: timelinePicture.pictureSha256,
          pictureInfo: {
            codec: timelinePicture.info.codec,
            width: timelinePicture.info.width,
            height: timelinePicture.info.height,
            fps: timelinePicture.info.fps,
            frames: timelinePicture.info.frames,
            duration: timelinePicture.info.duration,
            start: timelinePicture.info.start,
            timeBase: timelinePicture.info.timeBase,
          },
          picturePts: timelinePicture.pts,
          pictureStreamHash: {
            extradataSha256: frozenQaReport.video.videoExtradataSha256,
            payloadSha256: frozenQaReport.video.videoStreamSha256,
            payloadBytes: frozenQaReport.video.videoPayloadBytes,
            sideDataSig: frozenQaReport.video.videoSideDataSig ?? null,
          },
          keyFrameMd5s: frozenQaReport.video?.keyFrameMd5s || timelinePicture.keyFrameMd5s || null,
          audioKey: audioResult?.key ?? null,
          audioSha256: audioResult?.wavSha256 ?? null,
          shots: shotResults.map((s) => ({
            id: s.id,
            kind: s.kind,
            key: s.key,
            cacheHit: s.cacheHit,
            framesTotal: s.framesTotal,
            framesTraced: s.framesTraced,
            framesExecuted: Number(s.framesExecuted ?? s.framesTraced ?? 0),
            framesGeometryReused: Number(s.framesGeometryReused ?? 0),
            framesCached: s.framesCached,
            pictureSha256: s.pictureSha256,
            duration: s.duration,
            wallMs: s.wallMs,
            ...(Array.isArray(s.actionMarkers) && s.actionMarkers.length ? { actionMarkers: s.actionMarkers } : {}),
            ...(s.kinematicSamples ? { kinematicSamples: s.kinematicSamples } : {}),
            ...(s.continuityState ? { continuityState: s.continuityState } : {}),
            ...(s.cinematography ? { cinematography: s.cinematography } : {}),
            ...(s.physicsQa ? { physicsQa: s.physicsQa } : {}),
            ...(s.geometryReuse ? { geometryReuse: s.geometryReuse } : {}),
          })),
          boundaries: frozenQaReport.boundaries,
          qa: frozenQaReport,
        },
        verify: async (_candDir, artifactMap) => {
          const promoteBlockers = [...snapshotQaBlockers];
          if (!snapshotQaOk && promoteBlockers.length === 0) {
            promoteBlockers.push("Staged film QA did not pass");
          }
          for (const name of declaredArtifacts) {
            const expectedSha = frozenExpectedDigests[name];
            if (typeof expectedSha !== "string" || !/^[0-9a-f]{64}$/i.test(expectedSha)) {
              promoteBlockers.push(`Missing verified QA digest for declared artifact ${name}`);
              continue;
            }
            const actualSha = artifactMap?.[name]?.sha256;
            if (!actualSha || actualSha !== expectedSha) {
              promoteBlockers.push(
                `Artifact ${name} changed between QA verification and promotion (${actualSha || "missing"} !== ${expectedSha})`,
              );
            }
          }
          return { ok: snapshotQaOk && promoteBlockers.length === 0, blockers: promoteBlockers };
        },
      });
      timingsMs.promote = ms(promoteStart);
      timingsMs.total = ms(totalStart);

      return {
        schema: EDITORIAL_RESULT_SCHEMA,
        passed: true,
        title: timeline.title,
        workspace: workspaceDir,
        cacheRoot: safeCacheRoot,
        revisionId: promoted.revisionId,
        revisionDir: promoted.revisionDir,
        manifestSha256: promoted.manifestSha256,
        acceptedFile: promoted.acceptedFile,
        currentLink: promoted.currentLink,
        filmPath: path.join(promoted.revisionDir, "film.mp4"),
        picturePath: path.join(promoted.revisionDir, "picture.mp4"),
        audioWavPath: audioResult ? path.join(promoted.revisionDir, "master.wav") : null,
        summary,
        timingsMs,
        shots: shotResults.map(({ clipPath: _c, info: _i, pts: _p, ...rest }) => rest),
        boundaries: frozenQaReport.boundaries,
        qa: frozenQaReport,
      };
    } catch (err) {
      if (pendingDraftSync) {
        const persisted = await readAccepted(workspaceDir, { verify: false }).catch(() => null);
        if (persisted?.accepted?.revisionId !== candidate.revisionId) {
          await clearPendingDraftSync(workspaceDir);
        }
      }
      await markCandidateFailed(candidate, err);
      throw err;
    }
  };

  return lockHeld ? runLockedBuild() : withWorkspaceLock(workspaceDir, runLockedBuild);
}

export async function editorialStatus(workspace) {
  const [accepted, list] = await Promise.all([
    readAccepted(workspace, { verify: true, requiredArtifacts: ["film.mp4"] }),
    listRevisions(workspace),
  ]);
  return {
    workspace: list.workspaceDir,
    acceptedRevisionId: list.acceptedRevisionId,
    acceptedVerified: accepted ? accepted.verified : null,
    currentSynced: accepted ? accepted.currentSynced : null,
    acceptedBlockers: accepted?.blockers ?? [],
    acceptedSummary: accepted?.manifest?.metadata?.summary ?? null,
    revisions: list.revisions,
    stagingEntries: list.stagingEntries,
  };
}

/**
 * Roll back a workspace atomically AND sync editable `timeline.json` with the target revision's resolved timeline.
 * Records a pending draft sync marker BEFORE committing `accepted.json` so a parent crash between
 * `accepted.json`, `current`, and `timeline.json` recovers cleanly via `recoverWorkspace()`.
 * Never swallows errors when `timeline.resolved.json` is declared in the target revision's manifest.
 */
export async function rollbackEditorialWorkspace(
  workspace,
  revisionId,
  { lockHeld = false, onAfterAcceptedWrite = null, onBeforeDraftSync = null } = {},
) {
  const dir = path.resolve(workspace);
  const runRollback = async () => {
    await recoverWorkspace(dir, { lockHeld: true, requiredArtifacts: ["film.mp4"] });
    await writePendingDraftSync(dir, { targetRevisionId: revisionId, mode: "full" });
    let rolled;
    try {
      rolled = await rollbackRevision(dir, revisionId, {
        lockHeld: true,
        requiredArtifacts: ["film.mp4"],
        onAfterAcceptedWrite,
      });
    } catch (err) {
      const persisted = await readAccepted(dir, { verify: false }).catch(() => null);
      if (persisted?.accepted?.revisionId !== revisionId) {
        await clearPendingDraftSync(dir);
      }
      throw err;
    }

    if (typeof onBeforeDraftSync === "function") {
      await onBeforeDraftSync({ revisionId, rolled });
    }

    const declaredTimeline = Boolean(rolled.manifest?.artifacts?.["timeline.resolved.json"]);
    const resolvedPath = path.join(rolled.revisionDir, "timeline.resolved.json");
    if (declaredTimeline) {
      const st = await fs.lstat(resolvedPath);
      if (!st.isFile() || st.isSymbolicLink()) {
        throw Error(`Declared timeline.resolved.json is not a regular file in ${revisionId}`);
      }
      const resolved = JSON.parse(await fs.readFile(resolvedPath, "utf8"));
      const { source: _s, revisionId: _r, ...clean } = resolved;
      await atomicWriteJson(path.join(dir, "timeline.json"), clean);
    } else {
      const st = await fs.lstat(resolvedPath).catch(() => null);
      if (st && st.isFile() && !st.isSymbolicLink()) {
        const resolved = JSON.parse(await fs.readFile(resolvedPath, "utf8"));
        const { source: _s, revisionId: _r, ...clean } = resolved;
        await atomicWriteJson(path.join(dir, "timeline.json"), clean);
      }
    }
    await clearPendingDraftSync(dir);
    return rolled;
  };
  return lockHeld ? runRollback() : withWorkspaceLock(dir, runRollback);
}

export {
  readAccepted,
  listRevisions,
  rollbackRevision,
  recoverWorkspace,
  clearOrphanedLock,
  planContinuousSequence,
  validateEditorialContinuity,
};
