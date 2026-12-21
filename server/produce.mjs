// Orchestration only. The native CLI owns solving, geometry, baking, motion and checks.
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { nativeOutput } from "./verified-model.mjs";
import { runStudioVerify } from "./verify-studio.mjs";
import { checkEdit } from "./check-edit.mjs";
import { renderCache } from "./render-cache.mjs";
import { rigidView } from "./rigid-views.mjs";
import { JolteonBatchWorker } from "./jolteon-worker.mjs";
import { isDecisionEnabled } from "./decision-client.mjs";
import { runStage1SheetGate, runStage5VisualQaGate } from "./decision-gates.mjs";
import { renderSequenceReel } from "./sequence-reel.mjs";
import { buildPairedDetailCropSheet, checkInventoryVisibilityInMatched } from "./photo-crops.mjs";

const exec = promisify(execFile);
const bd = process.env.BLUEDRAFT_BIN || "bluedraft";
const renderer = process.env.JOLTEON_BIN || "jolteon";
const validator = process.env.GLTF_VALIDATOR_BIN || "gltf_validator";
const readJson = async file => JSON.parse(await fs.readFile(file, "utf8"));
const elapsed = start => Math.round(performance.now() - start);

/** Fast header-only PNG/JPEG dimension reader (zero external deps) for photo-aspect matched renders. */
async function readImageDimensions(filePath) {
  try {
    const fd = await fs.open(filePath, "r");
    try {
      const buf = Buffer.alloc(65536);
      const { bytesRead } = await fd.read(buf, 0, buf.length, 0);
      const b = buf.subarray(0, bytesRead);
      // PNG: 8-byte sig + IHDR width/height at offsets 16..24
      if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
        return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
      }
      // JPEG: scan SOF0..SOF3/SOF5..SOF7/SOF9..SOF11/SOF13..SOF15 markers
      if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
        let i = 2;
        while (i + 9 < b.length) {
          if (b[i] !== 0xff) { i++; continue; }
          while (i < b.length && b[i] === 0xff) i++;
          const marker = b[i++];
          if (marker === 0xd9 || marker === 0xda) break;
          if (i + 2 > b.length) break;
          const len = b.readUInt16BE(i);
          if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
              (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
            if (i + 7 <= b.length) {
              return { height: b.readUInt16BE(i + 3), width: b.readUInt16BE(i + 5) };
            }
          }
          i += Math.max(2, len);
        }
      }
    } finally {
      await fd.close();
    }
  } catch { /* ignore */ }
  return null;
}

export function matchedSizeForRef(dims) {
  if (!dims || !dims.width || !dims.height) return [1600, 900];
  const aspect = dims.width / dims.height;
  const maxSide = 1280;
  let w, h;
  if (aspect >= 1) {
    w = maxSide;
    h = Math.max(320, Math.round(maxSide / aspect));
  } else {
    h = maxSide;
    w = Math.max(320, Math.round(maxSide * aspect));
  }
  // Keep even pixel dimensions for clean encoders/filters
  return [w + (w % 2), h + (h % 2)];
}

function extractBindingIds(binding) {
  if (typeof binding === "string") {
    const trimmed = binding.trim();
    return trimmed ? { ok: true, ids: [trimmed] } : { ok: false, ids: [], reason: "empty string binding" };
  }
  if (Array.isArray(binding)) {
    if (binding.length === 0) return { ok: false, ids: [], reason: "empty array binding" };
    const ids = [];
    for (const v of binding) {
      if (typeof v !== "string" || !v.trim()) {
        return { ok: false, ids: [], reason: "non-string or empty entry in binding array" };
      }
      ids.push(v.trim());
    }
    return { ok: true, ids };
  }
  return { ok: false, ids: [], reason: "missing string or string[] binding" };
}

export function evaluatePhotoInventory(photoInventory, knownIds = null) {
  if (photoInventory == null) return null;
  if (typeof photoInventory !== "object" || !Array.isArray(photoInventory.items) || photoInventory.items.length === 0) {
    return {
      total: 0,
      bound: 0,
      omissions: ["photo_inventory.json is malformed or has an empty items array"],
    };
  }
  const hasKnownScope = knownIds instanceof Set;
  const omissions = [];
  let bound = 0;
  for (const item of photoInventory.items) {
    const id = item?.id || "item";
    const label = item?.label || "unbound visible detail";
    const prio = String(item?.priority || "medium").toLowerCase();
    const st = String(item?.status || "omitted").toLowerCase();
    const parsed = extractBindingIds(item?.binding);
    const missingIds = hasKnownScope
      ? parsed.ids.filter(b => !knownIds.has(b))
      : [];
    const resolves = parsed.ok && (!hasKnownScope || (knownIds.size > 0 && missingIds.length === 0));
    if (st === "bound" && resolves) bound++;
    if (prio === "critical" || prio === "high") {
      if (st === "bound") {
        if (!parsed.ok) {
          omissions.push(`${id} (${prio}): ${label} [${parsed.reason}]`);
        } else if (hasKnownScope && knownIds.size === 0) {
          omissions.push(`${id} (${prio}): ${label} [cannot resolve binding: empty compiled asset scope]`);
        } else if (missingIds.length > 0) {
          omissions.push(`${id} (${prio}): ${label} [unresolved binding: ${missingIds.join(", ")}]`);
        }
      } else if (st === "inferred_proxy") {
        // Explicit inferred proxy for occluded/unseen region
      } else if (st === "accepted_exception" && typeof item?.reason === "string" && item.reason.trim()) {
        // Explicit accepted exception with rationale
      } else {
        omissions.push(`${id} (${prio}): ${label} [status=${st}]`);
      }
    }
  }
  return { total: photoInventory.items.length, bound, omissions };
}

function canonicalJson(val) {
  if (val === undefined) return "null";
  if (val === null || typeof val !== "object") return JSON.stringify(val);
  if (Array.isArray(val)) return "[" + val.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",") + "]";
  const keys = Object.keys(val).filter((k) => val[k] !== undefined).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(val[k])).join(",") + "}";
}

export function computeCameraDigest(camera) {
  if (camera === null || camera === undefined) return "";
  return createHash("sha256").update("bluedraft.camera.v1:").update(canonicalJson(camera)).digest("hex");
}

function normalizeTimebase(fps) {
  if (fps && typeof fps === "object" && !Array.isArray(fps)) {
    const num = Number(fps.fps_num ?? fps.num);
    const den = Number(fps.fps_den ?? fps.den ?? 1);
    if (Number.isInteger(num) && num > 0 && Number.isInteger(den) && den > 0) {
      return { fps_num: num, fps_den: den };
    }
    return null;
  }
  const n = Number(fps);
  if (Number.isFinite(n) && n > 0) {
    if (Number.isInteger(n)) return { fps_num: n, fps_den: 1 };
    return { fps_num: Math.round(n * 1000), fps_den: 1000 };
  }
  return null;
}

const VALID_PARITY_BACKEND_RE = /^(metal|cpu|webgpu|webgl2)(\+(metal|cpu|webgpu|webgl2))?$/;

function resolveClipsFromJob(sequenceJob) {
  if (!sequenceJob || typeof sequenceJob !== "object") return [];
  const clips = [];
  const seen = new Set();
  const add = (c) => {
    if (typeof c === "string" && c.trim().length > 0 && !seen.has(c)) {
      seen.add(c);
      clips.push(c);
    }
  };
  add(sequenceJob.rig_clip);
  if (Array.isArray(sequenceJob.camera_keys)) {
    for (const k of sequenceJob.camera_keys) add(k?.rig_clip);
  }
  return clips;
}

/**
 * Derive the authoritative expected parity specification directly from the built GLB digest,
 * validated plan, and (when rendered) the resolved `jolteon sequence` job manifest.
 */
export function buildExpectedParitySpec({
  modelSha256 = "",
  plan = null,
  reel = null,
  sequenceJob = null,
  effectiveRenderSettings = null,
  resolvedBackend = null,
  resolvedClip = undefined,
  required = false,
} = {}) {
  const seqPlan =
    (plan?.sequence && typeof plan.sequence === "object" ? plan.sequence : null) ||
    (reel && typeof reel === "object" && Array.isArray(reel.frames) ? reel : null) ||
    (plan?.reel && typeof plan.reel === "object" && Array.isArray(plan.reel.frames) ? plan.reel : null);
  const specConflicts = [];

  let expectedFrames = [];
  if (Array.isArray(seqPlan?.frames) && seqPlan.frames.length > 0) {
    expectedFrames = [...seqPlan.frames];
  } else if (sequenceJob && Number.isInteger(sequenceJob.frames) && sequenceJob.frames > 0) {
    expectedFrames = Array.from({ length: sequenceJob.frames }, (_, i) => i);
  }

  let expectedFrameMap = null;
  let requireFrameMap = false;
  const hasExplicitFrameMap = Array.isArray(seqPlan?.frameMap);
  if (hasExplicitFrameMap) {
    const rawMap = seqPlan.frameMap;
    const localSeen = new Set();
    const shotSeen = new Set();
    const expSet = new Set(expectedFrames);
    let valid = rawMap.length > 0 && (expectedFrames.length === 0 || rawMap.length === expectedFrames.length);
    for (const pair of rawMap) {
      if (!Array.isArray(pair) || pair.length !== 2 || !Number.isInteger(pair[0]) || !Number.isInteger(pair[1]) || pair[0] < 0 || pair[1] < 0) {
        valid = false;
        break;
      }
      if (sequenceJob && Number.isInteger(sequenceJob.frames) && pair[0] >= sequenceJob.frames) {
        valid = false;
        break;
      }
      if (localSeen.has(pair[0]) || shotSeen.has(pair[1])) {
        valid = false;
        break;
      }
      if (expSet.size > 0 && !expSet.has(pair[1])) {
        valid = false;
        break;
      }
      localSeen.add(pair[0]);
      shotSeen.add(pair[1]);
    }
    if (!valid || (expSet.size > 0 && shotSeen.size !== expSet.size)) {
      specConflicts.push(
        `plan sequence.frameMap is invalid, out of sequenceJob range, or does not match expectedFrames ${JSON.stringify(expectedFrames)}`,
      );
    } else {
      expectedFrameMap = rawMap.map(([lo, sh]) => [lo, sh]);
      requireFrameMap = true;
    }
  } else if (sequenceJob && Number.isInteger(sequenceJob.frames) && sequenceJob.frames > 0 && expectedFrames.length > 0) {
    if (sequenceJob.frames === expectedFrames.length) {
      expectedFrameMap = expectedFrames.map((shotFrame, localFrame) => [localFrame, shotFrame]);
    } else {
      specConflicts.push(
        `plan requests ${expectedFrames.length} frame(s) against a ${sequenceJob.frames}-frame sequenceJob without an explicit sequence.frameMap`,
      );
    }
  }

  const localToShot = new Map(Array.isArray(expectedFrameMap) ? expectedFrameMap : []);
  const jobMappedCuts = Array.isArray(sequenceJob?.camera_keys)
    ? [
        ...new Set(
          sequenceJob.camera_keys
            .filter((k) => k?.ease === "cut" && Number.isInteger(k?.frame) && (localToShot.size === 0 || localToShot.has(k.frame)))
            .map((k) => (localToShot.has(k.frame) ? localToShot.get(k.frame) : k.frame)),
        ),
      ].sort((a, b) => a - b)
    : null;
  let expectedCuts = [];
  if (Array.isArray(seqPlan?.cuts)) {
    expectedCuts = [...seqPlan.cuts];
    if (jobMappedCuts !== null) {
      const planCutsNorm = [...new Set(seqPlan.cuts)].sort((a, b) => a - b);
      if (
        planCutsNorm.length !== jobMappedCuts.length ||
        planCutsNorm.some((c, i) => c !== jobMappedCuts[i])
      ) {
        specConflicts.push(
          `plan cuts ${JSON.stringify(planCutsNorm)} conflict with mapped sequenceJob cut markers ${JSON.stringify(jobMappedCuts)}`,
        );
      }
    }
  } else if (jobMappedCuts !== null) {
    expectedCuts = jobMappedCuts;
  }

  const planTimebase = normalizeTimebase(seqPlan?.fps);
  const jobTimebase = normalizeTimebase(sequenceJob?.fps);
  if (
    planTimebase &&
    jobTimebase &&
    planTimebase.fps_num * jobTimebase.fps_den !== jobTimebase.fps_num * planTimebase.fps_den
  ) {
    specConflicts.push(
      `plan timebase ${planTimebase.fps_num}/${planTimebase.fps_den} conflicts with sequenceJob timebase ${jobTimebase.fps_num}/${jobTimebase.fps_den}`,
    );
  }
  const expectedTimebase = planTimebase || jobTimebase || null;

  const jobClips = resolveClipsFromJob(sequenceJob);
  const planClip =
    seqPlan?.clip !== undefined
      ? seqPlan.clip
      : Array.isArray(seqPlan?.clips) && seqPlan.clips.length > 0
        ? seqPlan.clips[0]
        : undefined;
  if (planClip !== undefined && resolvedClip !== undefined && planClip !== resolvedClip) {
    specConflicts.push(
      `plan clip ${JSON.stringify(planClip)} conflicts with runtime resolvedClip ${JSON.stringify(resolvedClip)}`,
    );
  }
  if (planClip !== undefined && sequenceJob) {
    if (planClip === null && jobClips.length > 0) {
      specConflicts.push(`plan clip null conflicts with sequenceJob clips ${JSON.stringify(jobClips)}`);
    } else if (planClip !== null && !jobClips.includes(planClip)) {
      specConflicts.push(
        `plan clip ${JSON.stringify(planClip)} conflicts with sequenceJob clips ${JSON.stringify(jobClips)}`,
      );
    }
  }
  if (resolvedClip !== undefined && sequenceJob) {
    if (resolvedClip === null && jobClips.length > 0) {
      specConflicts.push(`runtime resolvedClip null conflicts with sequenceJob clips ${JSON.stringify(jobClips)}`);
    } else if (resolvedClip !== null && !jobClips.includes(resolvedClip)) {
      specConflicts.push(
        `runtime resolvedClip ${JSON.stringify(resolvedClip)} conflicts with sequenceJob clips ${JSON.stringify(jobClips)}`,
      );
    }
  }
  const expectedClip =
    planClip !== undefined
      ? planClip
      : resolvedClip !== undefined
        ? resolvedClip
        : sequenceJob
          ? (jobClips[0] ?? null)
          : undefined;

  const cameraSource =
    seqPlan?.camera !== undefined
      ? seqPlan.camera
      : Array.isArray(sequenceJob?.camera_keys)
        ? sequenceJob.camera_keys
        : null;
  const expectedCameraDigest = cameraSource !== null ? computeCameraDigest(cameraSource) : null;

  const planBackend = typeof seqPlan?.backend === "string" && seqPlan.backend.trim() ? seqPlan.backend.trim() : null;
  const runtimeBackend = typeof resolvedBackend === "string" && resolvedBackend.trim() ? resolvedBackend.trim() : null;
  const jobBackend = typeof sequenceJob?.backend === "string" && sequenceJob.backend.trim() ? sequenceJob.backend.trim() : null;
  const reelBackend =
    reel && typeof reel === "object" && typeof reel.backend === "string" && reel.backend.trim()
      ? reel.backend.trim()
      : null;

  if (planBackend && !VALID_PARITY_BACKEND_RE.test(planBackend)) {
    specConflicts.push(`plan backend '${planBackend}' is not a valid parity backend`);
  }
  if (runtimeBackend && !VALID_PARITY_BACKEND_RE.test(runtimeBackend)) {
    specConflicts.push(`runtime resolvedBackend '${runtimeBackend}' is not a valid parity backend`);
  }
  if (planBackend && runtimeBackend && planBackend !== runtimeBackend) {
    specConflicts.push(`plan backend '${planBackend}' conflicts with runtime resolvedBackend '${runtimeBackend}'`);
  }
  const primaryBackend = runtimeBackend || planBackend || reelBackend || jobBackend || null;
  if (jobBackend && primaryBackend && jobBackend !== primaryBackend && !primaryBackend.startsWith(jobBackend + "+")) {
    specConflicts.push(`sequenceJob backend '${jobBackend}' conflicts with backend '${primaryBackend}'`);
  }
  if (reelBackend && primaryBackend && reelBackend !== primaryBackend && !primaryBackend.startsWith(reelBackend + "+")) {
    specConflicts.push(`reel backend '${reelBackend}' conflicts with backend '${primaryBackend}'`);
  }
  const expectedBackend = primaryBackend || (sequenceJob && required ? "metal+webgpu" : null);

  const expectedParityMode =
    seqPlan?.parityMode === "geometry" || seqPlan?.parityMode === "film"
      ? seqPlan.parityMode
      : required
        ? "film"
        : null;

  const tol = seqPlan?.tolerances || {};
  const thresholds = {
    minSilhouetteIou: Number.isFinite(tol.minSilhouetteIou) ? tol.minSilhouetteIou : 0.96,
    maxDepthRelP95: Number.isFinite(tol.maxDepthRelP95) ? tol.maxDepthRelP95 : 0.02,
    maxLandmarkDriftMm: Number.isFinite(tol.maxLandmarkDriftMm) ? tol.maxLandmarkDriftMm : 0.5,
    minBakedLiveIou: Number.isFinite(tol.minBakedLiveIou) ? tol.minBakedLiveIou : 0.995,
    maxBakedLiveDepthRel: Number.isFinite(tol.maxBakedLiveDepthRel) ? tol.maxBakedLiveDepthRel : 0.005,
  };

  const expectedShotDigest = computeShotManifestDigest({
    modelSha256,
    plan,
    reel,
    sequenceJob,
    effectiveRenderSettings,
    resolvedBackend: expectedBackend,
    resolvedClip: expectedClip,
    frameMap: expectedFrameMap,
  });

  return {
    expectedRevisions: modelSha256 ? [modelSha256] : [],
    expectedShotDigest,
    expectedFrames,
    expectedFrameMap,
    requireFrameMap,
    expectedCuts,
    expectedTimebase,
    expectedClip,
    expectedCameraDigest,
    expectedBackend,
    expectedParityMode,
    thresholds,
    specConflicts,
    required,
    requireFullChecks: required,
  };
}

export function computeShotManifestDigest({
  modelSha256 = "",
  plan = null,
  reel = null,
  sequenceJob = null,
  effectiveRenderSettings = null,
  resolvedBackend = null,
  resolvedClip = undefined,
  frameMap = null,
} = {}) {
  const seq = plan?.sequence && typeof plan.sequence === "object" ? plan.sequence : null;
  const payload = canonicalJson({
    modelSha256: modelSha256 || "",
    views: Array.isArray(plan?.views) ? plan.views : [],
    poses: Array.isArray(plan?.poses) ? plan.poses : [],
    reel: reel || plan?.reel || null,
    resolvedBackend: resolvedBackend || null,
    resolvedClip: resolvedClip === undefined ? null : resolvedClip,
    frameMap: Array.isArray(frameMap) ? frameMap : null,
    effectiveRenderSettings: effectiveRenderSettings && typeof effectiveRenderSettings === "object"
      ? effectiveRenderSettings
      : null,
    sequence: seq
      ? {
          ...seq,
          fps: normalizeTimebase(seq.fps),
          camera_digest: seq.camera != null ? computeCameraDigest(seq.camera) : null,
        }
      : null,
    sequenceJob: sequenceJob && typeof sequenceJob === "object"
      ? {
          ...sequenceJob,
          _normalized_fps: normalizeTimebase(sequenceJob.fps),
          _resolved_clips: resolveClipsFromJob(sequenceJob),
        }
      : null,
  });
  return createHash("sha256").update("bluedraft.shot_manifest.v4:").update(payload).digest("hex");
}

export function evaluateParityReport(
  rawReport,
  {
    expectedRevisions = [],
    expectedShotDigest = null,
    expectedFrames = null,
    expectedFrameMap = null,
    requireFrameMap = false,
    expectedCuts = null,
    expectedTimebase = null,
    expectedClip = undefined,
    expectedCameraDigest = null,
    expectedBackend = null,
    expectedParityMode = null,
    thresholds = {},
    specConflicts = [],
    required = false,
    requireFullChecks = required,
  } = {},
) {
  const validRevs = expectedRevisions.filter((r) => typeof r === "string" && r.length > 0);
  const conflictBlockers = Array.isArray(specConflicts)
    ? specConflicts.map((c) => `Parity specification conflict: ${c}`)
    : [];
  if (!rawReport) {
    if (!required && conflictBlockers.length === 0) return null;
    return {
      passed: false,
      revision: null,
      shotManifestDigest: null,
      framesChecked: 0,
      blockers: [
        ...conflictBlockers,
        ...(required ? ["Film/reel production requires a revision-bound parity_report.json"] : []),
      ],
    };
  }
  const blockers = [...conflictBlockers];
  if (required) {
    if (validRevs.length === 0) {
      blockers.push("parity gate required but no expected built GLB revision digest was provided");
    }
    if (!expectedShotDigest) {
      blockers.push("parity gate required but no expected shot_manifest_digest was provided");
    }
    if (!Array.isArray(expectedFrames) || expectedFrames.length === 0) {
      blockers.push("parity gate required but expectedFrames schedule is missing or empty");
    }
    if (!expectedTimebase || !(Number(expectedTimebase.fps_num) > 0) || !(Number(expectedTimebase.fps_den) > 0)) {
      blockers.push("parity gate required but expectedTimebase {fps_num, fps_den} is missing");
    }
    if (!expectedCameraDigest) {
      blockers.push("parity gate required but expectedCameraDigest is missing");
    }
    if (!Array.isArray(expectedCuts)) {
      blockers.push("parity gate required but expectedCuts array is missing");
    }
  }
  if (typeof rawReport.passed !== "boolean") {
    blockers.push("parity_report.json missing explicit boolean `passed` field");
  } else if (!rawReport.passed) {
    const rawBlockers = Array.isArray(rawReport.blockers) && rawReport.blockers.length > 0
      ? rawReport.blockers
      : ["Cross-host parity report failed"];
    for (const b of rawBlockers) blockers.push(String(b));
  }
  if (Array.isArray(rawReport.blockers) && rawReport.blockers.length > 0 && rawReport.passed === true) {
    blockers.push(
      `parity_report.json contradictory: passed=true with ${rawReport.blockers.length} non-empty blocker(s)`,
    );
  }
  const revField = typeof rawReport.revision === "string" && rawReport.revision.length > 0 ? rawReport.revision : null;
  const glbField = typeof rawReport.glb_sha256 === "string" && rawReport.glb_sha256.length > 0 ? rawReport.glb_sha256 : null;
  if (revField && glbField && revField !== glbField) {
    blockers.push(`parity_report.json conflicting revision '${revField}' vs glb_sha256 '${glbField}'`);
  }
  const repRev = revField || glbField || null;
  if (validRevs.length > 0) {
    if (!repRev) {
      blockers.push("parity_report.json missing revision/glb_sha256 digest binding it to the built GLB");
    } else if (!validRevs.includes(repRev)) {
      blockers.push(`parity_report.json revision '${repRev}' does not match current built GLB revision`);
    }
  }
  const shotDigest =
    typeof rawReport.shot_manifest_digest === "string" && rawReport.shot_manifest_digest.length > 0
      ? rawReport.shot_manifest_digest
      : null;
  if (!shotDigest) {
    blockers.push("parity_report.json missing non-empty shot_manifest_digest binding camera/cut/clip/timing");
  } else if (expectedShotDigest && shotDigest !== expectedShotDigest) {
    blockers.push(
      `parity_report.json shot_manifest_digest '${shotDigest}' does not match current shot plan '${expectedShotDigest}'`,
    );
  }
  const tb = rawReport.timebase;
  if (!tb || !Number.isInteger(tb.fps_num) || tb.fps_num <= 0 || !Number.isInteger(tb.fps_den) || tb.fps_den <= 0) {
    blockers.push("parity_report.json missing valid integer timebase {fps_num, fps_den}");
  } else if (expectedTimebase && (tb.fps_num !== expectedTimebase.fps_num || tb.fps_den !== expectedTimebase.fps_den)) {
    blockers.push(
      `parity_report.json timebase ${tb.fps_num}/${tb.fps_den} does not match expected ${expectedTimebase.fps_num}/${expectedTimebase.fps_den}`,
    );
  }
  if (typeof rawReport.backend !== "string" || rawReport.backend.trim().length === 0) {
    blockers.push("parity_report.json missing backend identity");
  } else {
    const bNorm = rawReport.backend.trim();
    if (!VALID_PARITY_BACKEND_RE.test(bNorm)) {
      blockers.push(`parity_report.json unrecognized backend '${rawReport.backend}'`);
    } else if (expectedBackend && bNorm !== expectedBackend) {
      blockers.push(`parity_report.json backend '${rawReport.backend}' does not match expected '${expectedBackend}'`);
    }
  }
  if (typeof rawReport.camera_digest !== "string" || rawReport.camera_digest.trim().length === 0) {
    blockers.push("parity_report.json missing camera_digest identity");
  } else if (expectedCameraDigest && rawReport.camera_digest !== expectedCameraDigest) {
    blockers.push(
      `parity_report.json camera_digest '${rawReport.camera_digest}' does not match expected '${expectedCameraDigest}'`,
    );
  }
  if (!("clip" in rawReport) || (rawReport.clip !== null && typeof rawReport.clip !== "string")) {
    blockers.push("parity_report.json missing clip identity (string or null)");
  } else if (expectedClip !== undefined && rawReport.clip !== expectedClip) {
    blockers.push(`parity_report.json clip ${JSON.stringify(rawReport.clip)} does not match expected ${JSON.stringify(expectedClip)}`);
  }
  if (expectedParityMode) {
    if (rawReport.parity_mode !== expectedParityMode) {
      blockers.push(
        `parity_report.json parity_mode ${JSON.stringify(rawReport.parity_mode)} does not match expected ${JSON.stringify(expectedParityMode)}`,
      );
    }
  }
  if (!Array.isArray(rawReport.cut_frames) || rawReport.cut_frames.some((c) => !Number.isInteger(c))) {
    blockers.push("parity_report.json missing integer cut_frames array");
  } else if (Array.isArray(expectedCuts)) {
    const normExp = [...new Set(expectedCuts)].sort((a, b) => a - b);
    const normGot = [...new Set(rawReport.cut_frames)].sort((a, b) => a - b);
    if (
      rawReport.cut_frames.length !== normGot.length ||
      normGot.length !== normExp.length ||
      normGot.some((v, i) => v !== normExp[i])
    ) {
      blockers.push(
        `parity_report.json cut_frames ${JSON.stringify(rawReport.cut_frames)} do not match expected ${JSON.stringify(normExp)}`,
      );
    }
  }

  const minIou = Number.isFinite(thresholds.minSilhouetteIou) ? thresholds.minSilhouetteIou : 0.96;
  const maxDepthP95 = Number.isFinite(thresholds.maxDepthRelP95) ? thresholds.maxDepthRelP95 : 0.02;
  const maxDriftMm = Number.isFinite(thresholds.maxLandmarkDriftMm) ? thresholds.maxLandmarkDriftMm : 0.5;
  const minBakedIou = Number.isFinite(thresholds.minBakedLiveIou) ? thresholds.minBakedLiveIou : 0.995;
  const maxBakedDepth = Number.isFinite(thresholds.maxBakedLiveDepthRel) ? thresholds.maxBakedLiveDepthRel : 0.005;

  if (Array.isArray(expectedFrameMap) && (requireFrameMap || expectedFrameMap.some(([lo, sh]) => lo !== sh))) {
    const gotMap = rawReport.frame_map;
    if (
      !Array.isArray(gotMap) ||
      gotMap.length !== expectedFrameMap.length ||
      gotMap.some((pair, i) => !Array.isArray(pair) || pair.length !== 2 || pair[0] !== expectedFrameMap[i][0] || pair[1] !== expectedFrameMap[i][1])
    ) {
      blockers.push("parity_report.json frame_map missing or does not match local-to-shot frame mapping");
    }
  }

  const perFrame = Array.isArray(rawReport.per_frame) ? rawReport.per_frame : [];
  const seenFrames = new Set();
  const expectedCutSet = Array.isArray(expectedCuts) ? new Set(expectedCuts) : null;
  if (perFrame.length === 0) {
    blockers.push("parity_report.json missing non-empty per_frame results");
  } else {
    for (const pf of perFrame) {
      if (!Number.isInteger(pf?.frame) || typeof pf?.passed !== "boolean") {
        blockers.push("parity_report.json per_frame entry missing integer frame or boolean passed");
        break;
      }
      if (seenFrames.has(pf.frame)) {
        blockers.push(`parity_report.json duplicate per_frame entry for frame ${pf.frame}`);
      }
      seenFrames.add(pf.frame);
      if (!pf.passed) {
        blockers.push(`parity_report.json per_frame failure at frame ${pf.frame}`);
      }
      if (expectedCutSet !== null) {
        if (typeof pf.cut_boundary !== "boolean") {
          blockers.push(`parity_report.json frame ${pf.frame} cut_boundary must be a strict boolean`);
        } else if (pf.cut_boundary !== expectedCutSet.has(pf.frame)) {
          blockers.push(
            `parity_report.json frame ${pf.frame} cut_boundary=${pf.cut_boundary} disagrees with expected ${expectedCutSet.has(pf.frame)}`,
          );
        }
      }
      if (required || "silhouette_iou" in pf || "depth_rel_p95" in pf) {
        if (
          typeof pf.silhouette_iou !== "number" ||
          !Number.isFinite(pf.silhouette_iou) ||
          pf.silhouette_iou < minIou ||
          pf.silhouette_iou > 1.0
        ) {
          blockers.push(
            `parity_report.json frame ${pf.frame} silhouette_iou ${pf.silhouette_iou} out of valid range [${minIou}, 1.0]`,
          );
        }
        if (
          typeof pf.depth_rel_p95 !== "number" ||
          !Number.isFinite(pf.depth_rel_p95) ||
          pf.depth_rel_p95 < 0 ||
          pf.depth_rel_p95 > maxDepthP95
        ) {
          blockers.push(
            `parity_report.json frame ${pf.frame} depth_rel_p95 ${pf.depth_rel_p95} out of valid range [0, ${maxDepthP95}]`,
          );
        }
      }
    }
    if (Array.isArray(expectedFrames) && expectedFrames.length > 0) {
      const expSet = new Set(expectedFrames);
      for (const ef of expectedFrames) {
        if (!seenFrames.has(ef)) {
          blockers.push(`parity_report.json missing required expected frame ${ef}`);
        }
      }
      for (const gf of seenFrames) {
        if (!expSet.has(gf)) {
          blockers.push(`parity_report.json contains unexpected frame ${gf} not in expected schedule`);
        }
      }
    }
  }

  if (requireFullChecks) {
    const checks = rawReport.checks;
    if (!checks || typeof checks !== "object") {
      blockers.push("parity_report.json missing required `checks` object (landmark_parity, baked_vs_live, negative_offset_rejected)");
    } else {
      const lm = checks.landmark_parity;
      if (
        !lm ||
        lm.passed !== true ||
        typeof lm.max_drift_mm !== "number" ||
        !Number.isFinite(lm.max_drift_mm) ||
        lm.max_drift_mm < 0 ||
        lm.max_drift_mm > maxDriftMm ||
        !Array.isArray(lm.missing_ids) ||
        lm.missing_ids.length > 0 ||
        !Number.isInteger(lm.frames_checked) ||
        (Array.isArray(expectedFrames) && lm.frames_checked !== expectedFrames.length)
      ) {
        blockers.push("parity_report.json checks.landmark_parity failed, out of domain, or incomplete");
      }
      const bvl = checks.baked_vs_live;
      if (
        !bvl ||
        bvl.passed !== true ||
        typeof bvl.silhouette_iou !== "number" ||
        !Number.isFinite(bvl.silhouette_iou) ||
        bvl.silhouette_iou < minBakedIou ||
        bvl.silhouette_iou > 1.0 ||
        typeof bvl.max_depth_rel_err !== "number" ||
        !Number.isFinite(bvl.max_depth_rel_err) ||
        bvl.max_depth_rel_err < 0 ||
        bvl.max_depth_rel_err > maxBakedDepth
      ) {
        blockers.push("parity_report.json checks.baked_vs_live failed or out of valid domain");
      }
      if (checks.negative_offset_rejected !== true) {
        blockers.push("parity_report.json checks.negative_offset_rejected must be true");
      }
      if (expectedParityMode === "film") {
        const fcp = checks.film_contract_parity;
        if (
          !fcp ||
          fcp.passed !== true ||
          !Number.isInteger(fcp.frames_checked) ||
          (Array.isArray(expectedFrames) && fcp.frames_checked !== expectedFrames.length) ||
          typeof fcp.max_drift_mm !== "number" ||
          !Number.isFinite(fcp.max_drift_mm) ||
          fcp.max_drift_mm < 0 ||
          fcp.max_drift_mm > maxDriftMm ||
          ("missing_ids" in fcp && (!Array.isArray(fcp.missing_ids) || fcp.missing_ids.length > 0))
        ) {
          blockers.push("parity_report.json checks.film_contract_parity failed, incomplete, or out of valid domain");
        }
      }
    }
  }

  return {
    passed: blockers.length === 0 && rawReport.passed === true,
    revision: repRev,
    shotManifestDigest: shotDigest,
    framesChecked: perFrame.length,
    blockers,
  };
}

export function computeFinishStatus({
  technicalPassed,
  technicalBlockers = [],
  decisionQa,
  stage1Decision = null,
  decisionEnabled = true,
  decisionError = null,
  inventorySummary,
  clayEvidence,
  photoMode = false,
  parityReport = null,
  existingBlockers = [],
}) {
  const techBlockers = Array.isArray(technicalBlockers) ? [...technicalBlockers] : [];
  const techPassed = Boolean(technicalPassed) && techBlockers.length === 0;
  const visualBlockers = [...existingBlockers];
  const visualUncertain = [];
  const omissions = inventorySummary?.omissions || [];
  for (const om of omissions) {
    const msg = `Photo inventory omission: ${om}`;
    if (!visualBlockers.includes(msg)) visualBlockers.push(msg);
  }
  if (techPassed && parityReport && !parityReport.passed) {
    const pBlockers = Array.isArray(parityReport.blockers) && parityReport.blockers.length
      ? parityReport.blockers
      : ["Cross-host scene parity failed"];
    for (const b of pBlockers) {
      const msg = `Parity blocker: ${b}`;
      if (!visualBlockers.includes(msg)) visualBlockers.push(msg);
    }
  }
  let visualStatus = "pending";
  let visualState = "pending";
  let visualReview = "pending";
  let visualSkipReason = null;
  const warnings = [];
  const requiresClayReceipt = Boolean(photoMode || inventorySummary || clayEvidence?.reference);
  const clayModelHash = typeof clayEvidence?.clayModelSha256 === "string" ? clayEvidence.clayModelSha256.trim() : "";
  const currentRawHash = typeof clayEvidence?.currentRawSha256 === "string" ? clayEvidence.currentRawSha256.trim() : "";
  const clayRefHash = typeof clayEvidence?.referenceSha256 === "string" ? clayEvidence.referenceSha256.trim() : "";
  const currentRefHash = typeof clayEvidence?.currentReferenceSha256 === "string" ? clayEvidence.currentReferenceSha256.trim() : "";
  const qaRefHash = typeof decisionQa?.referenceSha256 === "string" ? decisionQa.referenceSha256.trim() : "";
  const needsReferenceHashBinding = Boolean(photoMode || inventorySummary || clayEvidence?.reference || clayRefHash || currentRefHash);
  const clayRefMissingHashes = Boolean(
    clayEvidence && needsReferenceHashBinding && (!clayRefHash || !currentRefHash),
  );
  const clayRefDeletedOnDisk = Boolean(
    clayEvidence && clayRefHash.length > 0 && clayEvidence.currentReferenceSha256 === null,
  );
  const qaRefMissingInPhotoMode = Boolean(
    needsReferenceHashBinding && decisionQa?.status === "passed" && !qaRefHash,
  );
  const qaRefMismatch = Boolean(
    qaRefHash && currentRefHash && qaRefHash !== currentRefHash,
  );
  const clayRefHashMismatch = Boolean(
    (clayEvidence &&
      (clayRefDeletedOnDisk ||
        clayRefMissingHashes ||
        qaRefMismatch ||
        (clayRefHash && currentRefHash && clayRefHash !== currentRefHash))) ||
      qaRefMissingInPhotoMode,
  );
  const clayHashesVerified = Boolean(
    clayEvidence &&
    clayModelHash.length > 0 &&
    currentRawHash.length > 0 &&
    clayModelHash === currentRawHash &&
    !clayEvidence.geometryChanged &&
    !clayRefHashMismatch,
  );
  const clayStale = Boolean((clayEvidence && !clayHashesVerified) || (requiresClayReceipt && !clayHashesVerified));

  // Critical/high visible inventory items with 0 visible pixels in matched.png require visual review
  // (ONLY explicit boolean `visibilityException === true` exempts an item!).
  const invisibleInMatched = Array.isArray(inventorySummary?.invisibleInMatched)
    ? inventorySummary.invisibleInMatched.filter((item) => item?.visibilityException !== true)
    : [];
  const criticalInvisible = invisibleInMatched.filter((item) => {
    const prio = String(item?.priority || "critical").toLowerCase();
    return prio === "critical" || prio === "high";
  });
  const invisibleReasons = criticalInvisible.map(
    (item) => `Inventory item (${item.priority || "critical"}) invisible in matched.png [${item.id}]: ${(item.reasons || ["0 visible pixels"]).join(", ")}`,
  );
  const clayDecisionBlockers = Array.isArray(clayEvidence?.decisionGate?.blockers) ? clayEvidence.decisionGate.blockers : [];
  const clayDecisionFailed = Boolean(
    clayEvidence &&
    (clayEvidence.visualReview === "decision2_fail" ||
      clayEvidence.decisionGate?.status === "failed" ||
      clayDecisionBlockers.length > 0),
  );
  if (clayDecisionFailed) {
    for (const b of clayDecisionBlockers) {
      const msg = `Stage 3 clay blocker [${b.id}]: ${b.summary} (p=${b.p})`;
      if (!visualBlockers.includes(msg)) visualBlockers.push(msg);
    }
    if (!clayDecisionBlockers.length) {
      const msg = "Stage 3 clay review failed";
      if (!visualBlockers.includes(msg)) visualBlockers.push(msg);
    }
  }

  const stage1Blockers = Array.isArray(stage1Decision?.blockers) ? stage1Decision.blockers : [];
  const stage1Failed = Boolean(
    stage1Decision && (stage1Decision.status === "failed" || stage1Blockers.length > 0),
  );
  if (stage1Failed) {
    for (const b of stage1Blockers) {
      const pSuffix = b.p != null ? ` (p=${b.p})` : "";
      const msg = `Stage 1 sheet blocker [${b.id}]: ${b.summary}${pSuffix}`;
      if (!visualBlockers.includes(msg)) visualBlockers.push(msg);
    }
    if (!stage1Blockers.length) {
      const msg = "Stage 1 reference sheet gate failed";
      if (!visualBlockers.includes(msg)) visualBlockers.push(msg);
    }
  }

  const decisionBlockers = Array.isArray(decisionQa?.blockers) ? decisionQa.blockers : [];
  const decisionUncertain = Array.isArray(decisionQa?.uncertain) ? decisionQa.uncertain : [];
  const decisionUnassessed = Array.isArray(decisionQa?.unassessed) ? decisionQa.unassessed : [];
  const decisionFailed = Boolean(decisionQa && (decisionQa.status === "failed" || decisionBlockers.length > 0));
  const decisionEscalated = Boolean(
    decisionQa && (decisionQa.status === "escalate" || decisionQa.status === "uncertain"),
  );
  const decisionQaErrored = Boolean(decisionQa && decisionQa.status === "error");
  const decisionQaSkipped = Boolean(decisionQa && decisionQa.status === "skipped");

  // Always preserve Decision 2 blockers as real visual blockers (never downgrade to warnings).
  if (decisionFailed) {
    for (const b of decisionBlockers) {
      const msg = `Decision 2 QA blocker [${b.id}]: ${b.summary} (p=${b.p})`;
      if (!visualBlockers.includes(msg)) visualBlockers.push(msg);
    }
    if (!decisionBlockers.length) {
      const msg = "Decision 2 QA returned failed status";
      if (!visualBlockers.includes(msg)) visualBlockers.push(msg);
    }
  }

  const staleClayMsg = qaRefMissingInPhotoMode
    ? "Stage 5 visual QA receipt is missing verified reference photo SHA-256 binding"
    : clayRefMissingHashes
      ? "Clay form review receipt is missing verified reference photo SHA-256 bindings"
      : clayRefHashMismatch
        ? "Clay form review receipt reference photo SHA-256 does not match current reference image on disk"
        : "Clay form review receipt is missing, stale, or mismatched against current raw GLB SHA-256";

  if (!techPassed && !visualBlockers.length) {
    visualReview = "skipped_technical_failed";
    visualStatus = "pending";
    visualState = "skipped";
    visualSkipReason = "Technical checks failed; visual QA skipped";
  } else if (techPassed && parityReport && !parityReport.passed) {
    visualReview = "parity_fail";
    visualStatus = "failed";
    visualState = "failed";
  } else if (decisionFailed) {
    visualReview = "decision2_fail";
    visualStatus = "failed";
    visualState = "failed";
  } else if (clayDecisionFailed) {
    visualReview = "clay_fail";
    visualStatus = "failed";
    visualState = "failed";
  } else if (stage1Failed) {
    visualReview = "stage1_fail";
    visualStatus = "failed";
    visualState = "failed";
  } else if (omissions.length) {
    visualReview = "inventory_fail";
    visualStatus = "failed";
    visualState = "failed";
  } else if (visualBlockers.length) {
    visualReview = "visual_blockers";
    visualStatus = "failed";
    visualState = "failed";
  } else if (decisionQaErrored || decisionError) {
    visualReview = "decision2_error";
    visualStatus = "pending";
    visualState = "skipped";
    visualSkipReason = String(decisionQa?.reason || decisionError || "Decision 2 visual QA error");
    if (clayStale) {
      visualUncertain.push(staleClayMsg);
      warnings.push(staleClayMsg);
    }
  } else if (decisionQaSkipped) {
    visualReview = "skipped_decision_disabled";
    visualStatus = "pending";
    visualState = "skipped";
    visualSkipReason = String(decisionQa.reason || "Decision 2 visual QA skipped");
    if (clayStale) {
      visualUncertain.push(staleClayMsg);
      warnings.push(staleClayMsg);
    }
  } else if (decisionQa) {
    if (
      decisionQa.status === "passed" &&
      !clayStale &&
      !invisibleReasons.length &&
      !decisionUnassessed.length &&
      !decisionUncertain.length
    ) {
      visualReview = "decision2_pass";
      visualStatus = "passed";
      visualState = "passed";
    } else if (
      decisionEscalated ||
      clayStale ||
      invisibleReasons.length ||
      decisionUnassessed.length ||
      decisionUncertain.length
    ) {
      visualReview = decisionEscalated
        ? "decision2_escalate"
        : clayStale
          ? "clay_stale"
          : invisibleReasons.length
            ? "inventory_visibility_review"
            : "pending";
      visualStatus = "pending";
      visualState = decisionEscalated ? "escalate" : "pending";
      if (clayStale) {
        visualUncertain.push(staleClayMsg);
        warnings.push(staleClayMsg);
      }
      for (const invMsg of invisibleReasons) {
        visualUncertain.push(invMsg);
        warnings.push(invMsg);
      }
      for (const u of decisionUncertain) {
        const msg = `Decision 2 QA uncertain [${u.id}]: ${u.summary} (p=${u.p})`;
        visualUncertain.push(msg);
        warnings.push(msg);
      }
      for (const ua of decisionUnassessed) {
        const label = typeof ua === "string" ? ua : ua?.id || ua?.summary || JSON.stringify(ua);
        const msg = `Decision 2 QA unassessed: ${label}`;
        visualUncertain.push(msg);
        warnings.push(msg);
      }
    }
  } else if (!decisionEnabled) {
    visualReview = "skipped_decision_disabled";
    visualStatus = "pending";
    visualState = "skipped";
    visualSkipReason = "Decision 2 visual QA disabled (no API key or opted out)";
    if (clayStale) {
      visualUncertain.push(staleClayMsg);
      warnings.push(staleClayMsg);
    }
    for (const invMsg of invisibleReasons) {
      visualUncertain.push(invMsg);
    }
  } else if (clayStale || invisibleReasons.length) {
    visualReview = clayStale ? "clay_stale" : "inventory_visibility_review";
    visualStatus = "pending";
    visualState = "pending";
    if (clayStale) {
      visualUncertain.push(staleClayMsg);
      warnings.push(staleClayMsg);
    }
    for (const invMsg of invisibleReasons) {
      visualUncertain.push(invMsg);
      warnings.push(invMsg);
    }
  }

  const visualVerdictStatus =
    visualStatus === "failed" || visualBlockers.length > 0
      ? "failed"
      : visualStatus === "passed" && visualState === "passed"
        ? "passed"
        : visualState === "skipped"
          ? "skipped"
          : visualState === "escalate" || visualUncertain.length > 0
            ? "uncertain"
            : "pending";

  const releaseReady = Boolean(
    techPassed && visualVerdictStatus === "passed" && visualStatus === "passed" && visualState === "passed" && !visualBlockers.length,
  );

  const releaseReasons = [];
  if (!techPassed) {
    if (techBlockers.length) releaseReasons.push(...techBlockers);
    else releaseReasons.push("Technical verification failed");
  }
  if (visualBlockers.length) {
    releaseReasons.push(...visualBlockers);
  } else {
    if (visualVerdictStatus === "skipped") {
      releaseReasons.push(visualSkipReason || "Visual QA skipped");
    }
    if (visualUncertain.length) {
      releaseReasons.push(...visualUncertain);
    } else if (visualVerdictStatus === "uncertain") {
      releaseReasons.push("Visual QA escalated or uncertain");
    } else if (visualVerdictStatus === "pending") {
      releaseReasons.push("Visual QA has not been completed");
    }
  }

  const releaseStatus = releaseReady
    ? "ready"
    : (!techPassed || visualVerdictStatus === "failed" || visualBlockers.length > 0)
      ? "blocked"
      : "needs_visual_review";

  const verdicts = {
    technical: {
      status: techPassed ? "passed" : "failed",
      passed: techPassed,
      blockers: techBlockers,
    },
    visual: {
      status: visualVerdictStatus,
      passed: visualVerdictStatus === "passed",
      state: visualState,
      review: visualReview,
      skipReason: visualSkipReason,
      blockers: visualBlockers,
      uncertain: visualUncertain,
    },
    release: {
      status: releaseStatus,
      ready: releaseReady,
      reasons: releaseReasons,
    },
  };

  return {
    technicalPassed: techPassed,
    visualStatus,
    visualState,
    visualReview,
    visualSkipReason,
    visualBlockers,
    visualUncertain,
    releaseReady,
    releaseStatus,
    releaseReasons,
    verdicts,
    warnings,
  };
}

/**
 * Single canonical fail-closed 3-tier verdict derivation shared by:
 * - `computeProduceExitCode` (CLI strict & default exit codes)
 * - `formatProduceSummary` (CLI summary output)
 * - `normalizeProduceVerdicts` (Studio HTTP API & VerdictBadges.vue)
 *
 * Invariant: ANY explicit technical/visual failure, unresolved visual state, uncertainty,
 * blocker, stale release flag, or displayed GLB digest mismatch/error vetoes `release.ready`.
 */
export function deriveCanonicalVerdicts(
  produceReport,
  { currentModelSha256 = null, currentModelMissing = false, currentModelDigestError = false } = {},
) {
  if (!produceReport || typeof produceReport !== "object") return null;
  const dedupe = (arr) => [...new Set((Array.isArray(arr) ? arr : []).filter(Boolean))];

  const hasSplit = Boolean(
    produceReport.verdicts &&
      produceReport.verdicts.technical &&
      produceReport.verdicts.visual &&
      produceReport.verdicts.release,
  );

  let rawTech;
  let rawVis;
  let rawRel;

  if (hasSplit) {
    rawTech = produceReport.verdicts.technical;
    rawVis = produceReport.verdicts.visual;
    rawRel = produceReport.verdicts.release;
  } else {
    const rawTechBlockers = Array.isArray(produceReport.blockers) ? produceReport.blockers : [];
    const rawTechPassed =
      (produceReport.technicalPassed !== undefined
        ? Boolean(produceReport.technicalPassed)
        : Boolean(produceReport.passed)) && rawTechBlockers.length === 0;
    const finish = computeFinishStatus({
      technicalPassed: rawTechPassed,
      technicalBlockers: rawTechBlockers,
      decisionQa: produceReport.decisionQa || null,
      stage1Decision: produceReport.stage1Decision || null,
      decisionEnabled: produceReport.visualReview !== "skipped_decision_disabled",
      decisionError:
        produceReport.visualReview === "decision2_error"
          ? produceReport.visualSkipReason || "Decision 2 QA error"
          : null,
      inventorySummary: produceReport.photoInventory || null,
      clayEvidence: produceReport.clayEvidence || null,
      photoMode: Boolean(
        produceReport.photoInventory ||
          produceReport.clayEvidence?.reference ||
          produceReport.decisionQa?.referencePath,
      ),
      parityReport: produceReport.parityReport || null,
      existingBlockers: Array.isArray(produceReport.visualBlockers) ? produceReport.visualBlockers : [],
    });
    rawTech = finish.verdicts.technical;
    rawVis = finish.verdicts.visual;
    rawRel = finish.verdicts.release;
  }

  // 1. Technical verdict (fail closed on any blocker or false/failed flag).
  const techBlockers = dedupe([
    ...(Array.isArray(rawTech?.blockers) ? rawTech.blockers : []),
    ...(Array.isArray(produceReport.blockers) ? produceReport.blockers : []),
  ]);
  const techPassed = Boolean(
    rawTech?.passed === true &&
      rawTech?.status !== "failed" &&
      produceReport.technicalPassed !== false &&
      techBlockers.length === 0,
  );

  // 2. Visual verdict (any explicit failure, unresolved state, or uncertainty vetoes passed!).
  const visualBlockers = dedupe([
    ...(Array.isArray(rawVis?.blockers) ? rawVis.blockers : []),
    ...(Array.isArray(produceReport.visualBlockers) ? produceReport.visualBlockers : []),
  ]);
  const visualUncertain = dedupe([
    ...(Array.isArray(rawVis?.uncertain) ? rawVis.uncertain : []),
    ...(Array.isArray(produceReport.visualUncertain) ? produceReport.visualUncertain : []),
  ]);
  const visualReview = rawVis?.review || produceReport.visualReview || "pending";
  const visualSkipReason = rawVis?.skipReason ?? produceReport.visualSkipReason ?? null;

  const states = [rawVis?.state, produceReport.visualState].filter(Boolean);
  const statuses = [rawVis?.status, produceReport.visualStatus].filter(Boolean);

  const visualFailed = Boolean(
    statuses.includes("failed") ||
      states.includes("failed") ||
      visualBlockers.length > 0 ||
      produceReport.decisionQa?.status === "failed" ||
      (Array.isArray(produceReport.decisionQa?.blockers) && produceReport.decisionQa.blockers.length > 0) ||
      (produceReport.passed === false && techPassed && !hasSplit),
  );
  const visualSkipped = Boolean(
    !visualFailed && (statuses.includes("skipped") || states.includes("skipped")),
  );
  const visualUncertainFlag = Boolean(
    !visualFailed &&
      !visualSkipped &&
      (statuses.includes("uncertain") ||
        states.includes("escalate") ||
        states.includes("uncertain") ||
        visualUncertain.length > 0),
  );
  const visualPendingFlag = Boolean(
    statuses.includes("pending") || states.includes("pending") || rawVis?.passed === false,
  );
  const visualPassed = Boolean(
    !visualFailed &&
      !visualSkipped &&
      !visualUncertainFlag &&
      !visualPendingFlag &&
      techPassed &&
      rawVis?.status === "passed" &&
      rawVis?.passed === true &&
      (!rawVis?.state || rawVis.state === "passed"),
  );
  const visualStatus = visualFailed
    ? "failed"
    : visualPassed
      ? "passed"
      : visualSkipped
        ? "skipped"
        : visualUncertainFlag
          ? "uncertain"
          : "pending";
  const visualState = visualFailed
    ? "failed"
    : visualPassed
      ? "passed"
      : visualSkipped
        ? "skipped"
        : states.includes("escalate")
          ? "escalate"
          : visualUncertainFlag
            ? "uncertain"
            : "pending";

  if (visualFailed && visualBlockers.length === 0) {
    visualBlockers.push("Visual verification recorded failed status");
  }

  // 3. Release verdict (fail closed: requires technical pass + visual pass + no explicit veto!).
  const releaseExplicitlyBlocked = Boolean(
    rawRel?.status === "blocked" ||
      produceReport.releaseStatus === "blocked" ||
      (produceReport.passed === false && techPassed && visualFailed),
  );
  const releaseExplicitlyNotReady = Boolean(
    rawRel?.ready === false ||
      (rawRel?.status != null && rawRel.status !== "ready") ||
      produceReport.releaseReady === false ||
      (produceReport.releaseStatus != null && produceReport.releaseStatus !== "ready") ||
      produceReport.passed === false,
  );
  const releaseReady = Boolean(
    techPassed &&
      visualPassed &&
      !visualFailed &&
      !releaseExplicitlyBlocked &&
      !releaseExplicitlyNotReady &&
      rawRel?.ready === true &&
      rawRel?.status === "ready",
  );
  const releaseStatus = releaseReady
    ? "ready"
    : !techPassed || visualFailed || releaseExplicitlyBlocked
      ? "blocked"
      : "needs_visual_review";

  const releaseReasons = releaseReady
    ? []
    : dedupe([
        ...(Array.isArray(rawRel?.reasons) ? rawRel.reasons : []),
        ...(Array.isArray(produceReport.releaseReasons) ? produceReport.releaseReasons : []),
        ...(!techPassed ? (techBlockers.length ? techBlockers : ["Technical verification failed"]) : []),
        ...(visualFailed ? visualBlockers : []),
        ...(visualUncertain.length ? visualUncertain : []),
        ...(visualStatus === "skipped" && visualSkipReason ? [visualSkipReason] : []),
      ]);
  if (!releaseReady && releaseReasons.length === 0) {
    releaseReasons.push(
      releaseStatus === "blocked"
        ? "Release blocked by failed verification"
        : "Release requires completed visual verification",
    );
  }

  const normalized = {
    schema: produceReport.schema || "bluedraft.produce.v1",
    elapsedMs: produceReport.elapsedMs ?? null,
    technical: {
      status: techPassed ? "passed" : "failed",
      passed: techPassed,
      blockers: techBlockers,
    },
    visual: {
      status: visualStatus,
      passed: visualPassed,
      state: visualState,
      review: visualReview,
      skipReason: visualSkipReason,
      blockers: visualBlockers,
      uncertain: visualUncertain,
    },
    release: {
      status: releaseStatus,
      ready: releaseReady,
      reasons: releaseReasons,
    },
  };

  // 4. Optional displayed primary GLB digest binding (Studio server).
  const recordedModelSha256 =
    typeof produceReport.modelSha256 === "string" && produceReport.modelSha256.trim()
      ? produceReport.modelSha256.trim()
      : null;
  let staleReason = null;
  if (currentModelDigestError) {
    staleReason = "Unable to compute SHA-256 digest for the displayed primary GLB";
  } else if (currentModelMissing && (recordedModelSha256 || produceReport.model)) {
    staleReason = "Displayed primary GLB is missing since checks/produce.json was generated";
  } else if (currentModelSha256) {
    if (!recordedModelSha256) {
      staleReason = "checks/produce.json has no modelSha256 binding for the displayed GLB";
    } else if (currentModelSha256 !== recordedModelSha256) {
      staleReason = "Displayed primary GLB changed since checks/produce.json was generated";
    }
  }
  if (staleReason) {
    normalized.stale = true;
    normalized.staleReason = staleReason;
    normalized.modelSha256 = recordedModelSha256;
    normalized.currentModelSha256 = currentModelSha256;
    if (normalized.visual.status === "passed") {
      normalized.visual.status = "pending";
      normalized.visual.passed = false;
      normalized.visual.state = "pending";
      normalized.visual.review = "model_changed";
    }
    if (!normalized.visual.uncertain.includes(staleReason)) {
      normalized.visual.uncertain.unshift(staleReason);
    }
    normalized.release.ready = false;
    if (normalized.release.status !== "blocked") {
      normalized.release.status = "needs_visual_review";
    }
    if (!normalized.release.reasons.includes(staleReason)) {
      normalized.release.reasons.unshift(staleReason);
    }
  } else if (recordedModelSha256) {
    normalized.stale = false;
    normalized.modelSha256 = recordedModelSha256;
    if (currentModelSha256) normalized.currentModelSha256 = currentModelSha256;
  }

  return normalized;
}

export function computeProduceExitCode(report, { clay = false, dryRun = false, requireRelease = false } = {}) {
  // Incompatible modes: --clay and --dry-run never produce a release and MUST fail closed when --require-release is requested.
  if (requireRelease && (clay || dryRun)) return 1;
  if (dryRun) return report?.preflight?.ok === true ? 0 : 1;
  if (clay) {
    const clayFailed =
      !report ||
      report.visualReview === "decision2_fail" ||
      report.decisionGate?.status === "failed" ||
      Boolean(report.decisionGate?.blockers?.length);
    return clayFailed ? 1 : 0;
  }
  const v = deriveCanonicalVerdicts(report);
  if (!v) return 1;
  if (requireRelease) {
    return v.release.ready === true && v.release.status === "ready" ? 0 : 1;
  }
  // Default (non-strict) exit semantics: allow pending/skipped/uncertain visual review,
  // fail on any technical failure, visual failure, or blocked release!
  return v.technical.passed && v.visual.status !== "failed" && v.release.status !== "blocked" ? 0 : 1;
}

export function formatProduceSummary(report) {
  const v = deriveCanonicalVerdicts(report) || {
    technical: { status: "failed", passed: false, blockers: [] },
    visual: { status: "pending", review: "pending", skipReason: null, blockers: [], uncertain: [] },
    release: { status: "blocked", ready: false, reasons: [] },
  };
  const tech = v.technical;
  const vis = v.visual;
  const rel = v.release;
  const lines = [
    `VERDICT — technical: ${tech.passed ? "PASS" : "FAIL"} | visual: ${String(vis.status).toUpperCase()} (${vis.review}) | release: ${String(rel.status).toUpperCase()}`,
  ];
  for (const b of tech.blockers || []) lines.push(`  TECHNICAL BLOCKER: ${b}`);
  for (const b of vis.blockers || []) lines.push(`  VISUAL BLOCKER: ${b}`);
  for (const u of vis.uncertain || []) lines.push(`  VISUAL UNCERTAIN: ${u}`);
  if (vis.status === "skipped" && vis.skipReason) lines.push(`  VISUAL SKIPPED: ${vis.skipReason}`);
  lines.push("See checks/produce.json");
  return lines.join("\n");
}

export function validatePlan(plan) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) throw Error("Expected a JSON plan");
  const allowed = ["poses", "views", "include"];
  const edit = plan.edit;
  const reel = plan.reel;
  const requireParity = plan.requireParity;
  const sequence = plan.sequence;
  if (edit !== undefined && edit !== "auto" && (!edit || typeof edit !== "object" || Array.isArray(edit) ||
    !Object.keys(edit).length || Object.entries(edit).some(([k,v]) => !/^[a-zA-Z_]\w*$/.test(k) || !Number.isFinite(v)))) {
    throw Error("Edit requires named numeric blueprint variables (or \"auto\" for smoke test)");
  }
  if (reel !== undefined && typeof reel !== "boolean" && (!reel || typeof reel !== "object" || Array.isArray(reel))) {
    throw Error("Plan `reel` must be a boolean or an options object");
  }
  if (requireParity !== undefined && typeof requireParity !== "boolean") {
    throw Error("Plan `requireParity` must be a boolean");
  }
  if (sequence !== undefined) {
    if (!sequence || typeof sequence !== "object" || Array.isArray(sequence)) {
      throw Error("Plan `sequence` must be an object");
    }
    const seqAllowed = new Set(["frames", "frameMap", "cuts", "clips", "clip", "fps", "camera", "backend", "parityMode", "tolerances"]);
    for (const sk of Object.keys(sequence)) {
      if (!seqAllowed.has(sk)) throw Error("Unknown plan.sequence key: " + sk);
    }
    if (!Array.isArray(sequence.frames) || sequence.frames.length === 0 || sequence.frames.some((f) => !Number.isInteger(f) || f < 0)) {
      throw Error("Plan `sequence.frames` must be a non-empty array of nonnegative integers");
    }
    if (new Set(sequence.frames).size !== sequence.frames.length) {
      throw Error("Plan `sequence.frames` must not contain duplicate frame numbers");
    }
    if (sequence.frameMap !== undefined) {
      if (
        !Array.isArray(sequence.frameMap) ||
        sequence.frameMap.length !== sequence.frames.length ||
        sequence.frameMap.some(
          (pair) =>
            !Array.isArray(pair) ||
            pair.length !== 2 ||
            !Number.isInteger(pair[0]) ||
            pair[0] < 0 ||
            !Number.isInteger(pair[1]) ||
            pair[1] < 0,
        )
      ) {
        throw Error("Plan `sequence.frameMap` must be an array of [localFrame, shotFrame] nonnegative integer pairs matching `sequence.frames`");
      }
      const lSet = new Set(sequence.frameMap.map(([l]) => l));
      const sSet = new Set(sequence.frameMap.map(([, s]) => s));
      const fSet = new Set(sequence.frames);
      if (
        lSet.size !== sequence.frameMap.length ||
        sSet.size !== sequence.frameMap.length ||
        [...sSet].some((s) => !fSet.has(s))
      ) {
        throw Error("Plan `sequence.frameMap` must be a 1:1 bijection onto `sequence.frames` with unique local frame indices");
      }
    }
    if (sequence.cuts !== undefined) {
      if (!Array.isArray(sequence.cuts) || sequence.cuts.some((c) => !Number.isInteger(c))) {
        throw Error("Plan `sequence.cuts` must be an array of integers");
      }
      const fSet = new Set(sequence.frames);
      if (new Set(sequence.cuts).size !== sequence.cuts.length || sequence.cuts.some((c) => !fSet.has(c))) {
        throw Error("Plan `sequence.cuts` must be unique integers within `sequence.frames`");
      }
    }
    if (sequence.clips !== undefined && (!Array.isArray(sequence.clips) || sequence.clips.some((c) => typeof c !== "string" || !c.trim()))) {
      throw Error("Plan `sequence.clips` must be an array of non-empty clip names");
    }
    if (sequence.clip !== undefined && sequence.clip !== null && (typeof sequence.clip !== "string" || !sequence.clip.trim())) {
      throw Error("Plan `sequence.clip` must be a non-empty string or null");
    }
    if (sequence.fps !== undefined && !normalizeTimebase(sequence.fps)) {
      throw Error("Plan `sequence.fps` must be a positive number or {fps_num, fps_den}");
    }
    if (sequence.camera !== undefined && (!sequence.camera || typeof sequence.camera !== "object")) {
      throw Error("Plan `sequence.camera` must be an object or array of camera keys");
    }
    if (sequence.backend !== undefined && (typeof sequence.backend !== "string" || !sequence.backend.trim())) {
      throw Error("Plan `sequence.backend` must be a non-empty string");
    }
    if (sequence.parityMode !== undefined && sequence.parityMode !== "geometry" && sequence.parityMode !== "film") {
      throw Error("Plan `sequence.parityMode` must be \"geometry\" or \"film\"");
    }
  }
  for (const key of Object.keys(plan)) {
    if (key === "edit" || key === "reel" || key === "requireParity" || key === "sequence") continue;
    if (!allowed.includes(key) || !Array.isArray(plan[key]) || plan[key].length > 32) {
      throw Error("Expected up to 32 items per poses, views or include array: " + key);
    }
  }
  const { poses = [], views = [], include = [] } = plan;
  const seen = new Set(["four"]);
  function unique(name) {
    if (typeof name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(name) ||
        seen.has(name.toLowerCase())) throw Error("Invalid or duplicate name: " + name);
    seen.add(name.toLowerCase());
  }
  for (const p of poses) {
    unique(p?.name);
    if ("expectChange" in p && typeof p.expectChange !== "boolean") {
      throw Error("Pose expectChange must be a boolean");
    }
    if (typeof p.clip !== "string" || !p.clip || !Number.isFinite(p.time) || p.time < 0) {
      throw Error("Each pose needs a clip and a nonnegative time in seconds");
    }
  }
  if (views.length && poses.some(p => p.expectChange)) {
    throw Error("Pose comparisons need the same automatic camera for the base and sampled model");
  }
  seen.clear();
  seen.add("four");
  for (const f of views) {
    if (typeof f !== "string" || !f.endsWith(".jolt")) throw Error("Expected a local .jolt filename");
    unique(f.slice(0, -5));
  }
  for (const f of include) {
    if (typeof f !== "string" || f.split("/").some(s => !/^[a-zA-Z0-9_][a-zA-Z0-9 _.-]*$/.test(s))) {
      throw Error("Invalid project-relative include");
    }
  }
  const out = { poses, views, include };
  if (edit) out.edit = edit;
  if (reel !== undefined) out.reel = reel;
  if (requireParity !== undefined) out.requireParity = requireParity;
  if (sequence !== undefined) out.sequence = sequence;
  return out;
}

const PRIMARY_SHELL_ROLES = new Set([
  "shell_outer", "shell_lid", "outer_shell", "body", "chassis", "housing", "enclosure", "case", "frame",
]);
const ENCLOSED_SUBPART_ROLES = new Set([
  "internal", "interior", "interior_component", "removable", "hardware", "port_hardware",
  "fastener", "electronics", "battery", "pcb", "mechanical", "sensor", "optics",
  "structure", "accent", "trim", "connector", "hinge", "button", "control", "display", "screen",
  "audio", "thermal", "cable",
]);

function globToRegExp(pattern) {
  const escaped = String(pattern).toLowerCase().replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}

function matchBlueprintPart(meshName, parts) {
  if (!meshName || !Array.isArray(parts) || !parts.length) return null;
  const lower = String(meshName).toLowerCase();
  const leaf = lower.includes("__") ? lower.split("__").pop() || lower : lower;
  for (const p of parts) {
    const id = String(p?.id || "").toLowerCase();
    const inst = String(p?.instance_path || "").split("/").join("__").toLowerCase();
    if (id && (id === lower || id === leaf)) return p;
    if (inst && inst === lower) return p;
  }
  for (const p of parts) {
    const patterns = Array.isArray(p?.mesh_patterns) ? p.mesh_patterns : [];
    if (patterns.some(pat => globToRegExp(pat).test(lower) || globToRegExp(pat).test(leaf))) return p;
  }
  // Sub-mesh prefix match (e.g. earbud_left_head -> earbud_left), preferring longest part id
  const sorted = [...parts].sort((a, b) => String(b?.id || "").length - String(a?.id || "").length);
  for (const p of sorted) {
    const id = String(p?.id || "").toLowerCase();
    if (id && (lower.startsWith(id + "_") || lower.startsWith(id + "__") || leaf.startsWith(id + "_"))) return p;
  }
  return null;
}

/**
 * Evaluate a Jolteon strict render log against the solved blueprint.
 * All framing/clipping/NaN/exposure/BSDF/noise/external-occluder/outer-shell failures remain hard blockers.
 * Only self-occluded interior, removable, or opposite-side sub-parts hidden behind another part of the SAME
 * assembly are exempted when the outer assembly itself is visible.
 */
export function evaluateStrictRender(log, blueprint) {
  const text = String(log || "");
  if (/\bstrict=PASS\b/.test(text)) return { passed: true, exempted: [] };
  if (/scene has 0 visible/i.test(text)) return { passed: false, exempted: [] };
  const idx = text.indexOf("strict_failures:");
  if (idx < 0) return { passed: false, exempted: [] };
  const lines = text
    .slice(idx + "strict_failures:".length)
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l.startsWith("- "))
    .map(l => l.slice(2).trim());
  if (!lines.length) return { passed: false, exempted: [] };
  const parts = Array.isArray(blueprint?.parts) ? blueprint.parts : [];
  if (!parts.length) return { passed: false, exempted: [] };

  const exempted = [];
  const visRe = /^VIS_OK: hero '([^']+)' has 0 visible (?:pixels|rays) \(occluded behind '([^']+)'\)$/;
  for (const line of lines) {
    const m = line.match(visRe);
    if (!m) return { passed: false, exempted: [] };
    const [, meshName, occluderName] = m;
    const targetPart = matchBlueprintPart(meshName, parts);
    const occluderPart = matchBlueprintPart(occluderName, parts);
    if (!targetPart || !occluderPart) return { passed: false, exempted: [] };
    const role = String(targetPart.role || "").toLowerCase();
    const isOppositeSidePanel =
      role === "shell_lid" &&
      Array.isArray(targetPart.aabb?.max) &&
      Number.isFinite(Number(targetPart.aabb.max[2])) &&
      Number(targetPart.aabb.max[2]) <= 0.0;
    if (!isOppositeSidePanel && (PRIMARY_SHELL_ROLES.has(role) || !ENCLOSED_SUBPART_ROLES.has(role))) {
      return { passed: false, exempted: [] };
    }
    exempted.push({ mesh: meshName, part: targetPart.id, role, occluder: occluderName });
  }
  return { passed: true, exempted };
}

export function comparePose(pose, proof) {
  const first = proof.hero?.png;
  const sampled = proof["pose-" + pose.name]?.png;
  if (first && sampled && first !== sampled) return null;
  const message = first && sampled
    ? "Pose " + pose.name + " is visually identical to the base view. Check clip timing or visibility."
    : "Could not compare pose " + pose.name + " with the base view.";
  if (pose.expectChange) throw Error(message);
  return message;
}

// Stage all captures in newly allocated files. A failed run cannot reuse last run's PNG.
async function atomicFile(dest, create) {
  const tmp = path.join(path.dirname(dest), "." + randomUUID() + path.extname(dest));
  try {
    await create(tmp);
    if (!(await fs.stat(tmp)).size) throw Error("Empty output: " + dest);
    await fs.rename(tmp, dest);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

export async function produce(input, {
  planFile,
  clay = false,
  skipDfm = false,
  force = false,
  reuseRenders = false,
  incremental = false,
  web = false,
  prefer = null,
  dryRun = false,
  reel = false,
  frameCache = null,
} = {}) {
  const started = performance.now();
  const startedWallMs = Date.now();
  const spec = await fs.realpath(input);
  const dir = path.dirname(spec);
  const file = path.basename(spec);
  if (!file.endsWith(".bp.toml") || file.startsWith("-")) throw Error("Expected a .bp.toml source");
  const stem = file.slice(0, -8);
  const rawPlan = planFile ? await readJson(planFile) : {};
  const plan = clay ? rawPlan : validatePlan(rawPlan);
  const preferNorm = prefer ? String(prefer).toLowerCase() : null;
  const ptSpp = preferNorm === "speed" ? 32 : preferNorm === "quality" ? 256 : 128;
  const ptDenoise = preferNorm === "quality" ? "oidn" : "atrous";
  const wantReel = Boolean(reel || plan.reel);

  if (dryRun) {
    const preflightRes = await exec(bd, ["build", file, "--preflight", "--native-only", "--json"], { cwd: dir })
      .then(r => ({ ok: true, data: JSON.parse(r.stdout || "{}") }))
      .catch(err => ({ ok: false, error: (err.stderr || err.stdout || err.message || "").trim() }));
    const existingGlbs = (await fs.readdir(dir).catch(() => [])).filter(f => f.endsWith(".glb"));
    const recommendations = [];
    if (!preflightRes.ok) recommendations.push("Resolve blueprint preflight errors before running full produce.");
    if (preferNorm === "speed") recommendations.push("Draft speed preset active: 32 spp MetalRR studio shots.");
    else if (preferNorm === "quality") recommendations.push("Final quality preset active: 256 spp AOV-guided OIDN + interior guiding.");
    else recommendations.push("Use --prefer speed for fast 32 spp drafts or --prefer quality for 256 spp AOV-OIDN hero finals.");
    if (wantReel) recommendations.push("Photoreal Metal 3 reel enabled (`renders/reel.mp4` via `jolteon sequence`).");
    return {
      schema: "bluedraft.produce.dry_run.v1",
      source: file,
      dryRun: true,
      prefer: preferNorm || "default",
      renderSettings: { spp: ptSpp, denoise: ptDenoise, reel: wantReel, frameCache: frameCache || null },
      preflight: preflightRes,
      existingGlbs,
      plan,
      recommendations,
      elapsedMs: elapsed(started),
    };
  }

  const report = { schema: "bluedraft.produce.v1", source: file, passed: false, technicalPassed: false,
    visualStatus: "pending", releaseReady: false, releaseStatus: "needs_visual_review", releaseReasons: [],
    prefer: preferNorm || "default", timingsMs: {}, blockers: [], visualBlockers: [], visualUncertain: [],
    warnings: [], captures: [], dfm: !skipDfm, visualReview: "pending" };
  const { timingsMs, blockers } = report;
  const checkedDir = async name => {
    const folder = path.join(dir, name);
    await fs.mkdir(folder, { recursive: true });
    if ((await fs.realpath(folder)) !== folder) throw Error("Output directory must be local: " + folder);
    return folder;
  };
  const checks = await checkedDir("checks");
  const renders = await checkedDir("renders");
  if (clay) {
    const { reviewClay } = await import("./clay-review.mjs");
    return reviewClay(dir, file, plan, {renderer,bd,checks,renders});
  }
  const geometryCache = incremental ? await checkedDir("checks/.geometry") : null;
  const json = (dest, value) => atomicFile(path.join(dir, dest), tmp =>
    fs.writeFile(tmp, JSON.stringify(value, null, 2) + "\n"));
  async function timed(key, task) {
    const t = performance.now();
    try { return await task(); } finally { timingsMs[key] = elapsed(t); }
  }
  async function tool(key, binary, args) {
    return timed(key, async () => {
      try {
        const { stdout, stderr } = await exec(binary, args, {
          ...(geometryCache && binary === bd
            ? {env: {...process.env, BLUEDRAFT_GEOMETRY_CACHE: geometryCache}} : {}),
          cwd: dir, maxBuffer: 32 * 1024 * 1024, timeout: 600000
        });
        return {stdout, stderr};
      } catch (err) {
        const detail = (err.stderr || err.stdout || err.message).trim();
        if (key === "build") {
          const failure = detail.match(/verify-(geo|tex) failed/);
          if (failure) {
            const data = await readJson(path.join(dir, "verify_" + failure[1] + ".json")).catch(() => null);
            report.findings = data?.defects?.filter(d => ["P0","P1"].includes(d.severity)).slice(0,5);
          }
        }
        throw Error(key + ": " + detail.slice(-1200));
      }
    });
  }
  const command = async (key, args) => JSON.parse((await tool(key, bd, args)).stdout);
  const runParallel = async tasks => {
    const results = await Promise.allSettled(tasks.map(f => f()));
    for (const r of results) if (r.status === "rejected") blockers.push(r.reason.message);
  };
  const flags = ["build", file, "--native-only", "--strict", "--json"];
  if (skipDfm) flags.push("--skip-dfm");
  if (force) flags.push("--force");
  let activeReviewRef = null;
  try {
    // Never evaluate a project hook. Project geometry is bound by the Rust build itself.
    const pre = await command("preflight", [...flags.filter(flag => flag !== "--force"), "--preflight"]);
    if (!pre.passed || !pre.native_only) throw Error("Native preflight did not pass");
    await json("preflight.json", pre);
    if (plan.edit && plan.edit !== "auto") {
      const bound = pre.geometry.find(g => g.blueprint === spec)?.bindings || [];
      for (const k of Object.keys(plan.edit)) if (!bound.includes(k)) throw Error("Expected a directly bound variable: " + k);
    }
    for (const scene of plan.views) {
      if (!(await fs.lstat(path.join(dir, scene))).isFile()) throw Error("Missing scene " + scene);
    }
    const build = await command("build", flags);
    const final = nativeOutput(build, await fs.readdir(dir));
    if (!final) throw Error("Missing successful build or final GLB");
    report.model = final;
    const finalBuf = await fs.readFile(path.join(dir, final)).catch(() => null);
    if (finalBuf) {
      report.modelSha256 = createHash("sha256").update(finalBuf).digest("hex");
      report.sceneSampleRevision = createHash("sha256")
        .update("bluedraft.scene_sample.v1:")
        .update(finalBuf)
        .digest("hex");
    }
    report.stages = build.stages;
    await json("build-report.json", build);
    const blueprint = await readJson(path.join(dir, "blueprint.json")).catch(() => null);
    // Load clay-review.json (or review.json) to carry matched camera, reference & raw geometry identity into Stage 5.
    const clayReview = await readJson(path.join(checks, "clay-review.json")).catch(() => null);
    const reviewPlan = await readJson(path.join(dir, "review.json")).catch(() => null);
    activeReviewRef = reviewPlan?.clay?.reference || null;
    const matchedClayCam = reviewPlan?.clay ?? clayReview?.clay ?? null;
    const rawGlbRel = build.stages.find(s => s.stage === "assemble")?.output || `${stem}_raw.glb`;
    const rawGlbAbs = path.join(dir, rawGlbRel);
    const currentRawSha256 = await fs.readFile(rawGlbAbs)
      .then(buf => createHash("sha256").update(buf).digest("hex"))
      .catch(() => null);
    if (clayReview || matchedClayCam) {
      const geometryChanged = Boolean(
        clayReview?.modelSha256 && currentRawSha256 && clayReview.modelSha256 !== currentRawSha256
      );
      const refRel = matchedClayCam?.reference || null;
      let refLocalAbs = null;
      if (refRel) {
        try {
          const candAbs = path.isAbsolute(refRel) ? refRel : path.resolve(dir, refRel);
          const rp = await fs.realpath(candAbs);
          const st = await fs.stat(rp);
          if (st.isFile() && (rp === dir || rp.startsWith(dir + path.sep))) refLocalAbs = rp;
        } catch {
          refLocalAbs = null;
        }
      }
      const refDims = refLocalAbs ? await readImageDimensions(refLocalAbs) : null;
      const currentReferenceSha256 = refLocalAbs
        ? await fs.readFile(refLocalAbs).then(buf => createHash("sha256").update(buf).digest("hex")).catch(() => null)
        : null;
      report.clayEvidence = {
        reference: refRel,
        referenceSha256: clayReview?.referenceSha256 || null,
        currentReferenceSha256,
        referenceSize: refDims ? [refDims.width, refDims.height] : null,
        clayModelSha256: clayReview?.modelSha256 || null,
        currentRawSha256,
        geometryChanged,
        visualReview: clayReview?.visualReview || null,
        decisionGate: clayReview?.decisionGate || null,
        camera: matchedClayCam && Number.isFinite(matchedClayCam.az) && Number.isFinite(matchedClayCam.el)
          ? {
              az: matchedClayCam.az,
              el: matchedClayCam.el,
              fov: matchedClayCam.fov ?? 38,
              fill: matchedClayCam.fill ?? 0.94,
              ...(Array.isArray(matchedClayCam.target) && matchedClayCam.target.length === 3 ? { target: matchedClayCam.target } : {}),
              ...(Array.isArray(matchedClayCam.eye) && matchedClayCam.eye.length === 3 ? { eye: matchedClayCam.eye } : {}),
            }
          : null,
      };
      if (geometryChanged) {
        report.warnings.push("Raw geometry changed since checks/clay-review.json; re-run --clay to refresh clay verification.");
      }
    }
    for (const gate of ["verify_geo", "verify_tex", ...(!skipDfm ? ["dfm"] : [])]) {
      const stage = build.stages.find(s => s.stage === gate);
      if (!["cached", "rebuilt"].includes(stage?.status)) throw Error("Missing stage " + gate);
      const data = await readJson(path.join(dir, gate === "dfm" ? "dfm_report.json" : gate + ".json"));
      if (!data.passed || data.p0_count !== 0 || (gate !== "dfm" && data.p1_count !== 0)) {
        throw Error("Failed check " + gate);
      }
    }
    const cache = await renderCache(dir,renderer,(reuseRenders || incremental) && !force);
    report.renderProof = cache.entries;
    report.reused = [];
    const capture = async (name, args) => {
      const dest = path.join(renders, name + ".png");
      const logFile = path.join(checks, name + ".log");
      const reused = await cache.check(name,args,dest,logFile,() => atomicFile(dest, async tmp => {
        const result = await tool("render." + name, renderer, [...args, "--backend", "gpu", "--out", tmp]);
        const log = result.stdout + result.stderr;
        await atomicFile(logFile, tmpLog => fs.writeFile(tmpLog, log));
        if (!/strict=PASS\b/.test(log)) throw Error("Jolteon strict check failed for " + name);
      }));
      if (reused) report.reused.push(name);
      report.captures.push(path.relative(dir, dest));
    };
    const clips = await command("clips", ["sample", final, "--list"]);
    report.clips = clips;
    await runParallel([
      async () => {
        const stage1Path = path.join(checks, "decision_stage1.json");
        const stage1Exists = await fs.stat(stage1Path).then(s => s.isFile()).catch(() => false);
        if (stage1Exists) {
          try {
            const existing = JSON.parse(await fs.readFile(stage1Path, "utf8"));
            report.stage1Decision =
              existing && typeof existing === "object" && !Array.isArray(existing)
                ? existing
                : { status: "failed", blockers: [{ id: "malformed_stage1", summary: "Malformed checks/decision_stage1.json" }] };
          } catch {
            report.stage1Decision = {
              status: "failed",
              blockers: [{ id: "malformed_stage1", summary: "Malformed checks/decision_stage1.json" }],
            };
          }
          return;
        }
        if (!isDecisionEnabled()) return;
        const manifestExists = await fs.stat(path.join(dir, "refs", "sheet_manifest.json")).then(s => s.isFile()).catch(() => false);
        if (manifestExists) {
          try {
            report.stage1Decision = await timed("decision.stage1", () => runStage1SheetGate(dir));
          } catch (err) {
            report.warnings.push(`Stage 1 sheet gate skipped: ${err.message}`);
            report.stage1Decision = { status: "error", passed: null, reason: err.message };
          }
        }
      },
      async () => {
        const result = await tool("validator", validator, ["-o", "-m", final]);
        const value = JSON.parse(result.stdout.slice(result.stdout.indexOf("{")));
        if (value?.issues?.numErrors !== 0) throw Error("Missing or failed glTF validation");
        report.validation = { errors: 0, warnings: value.issues.numWarnings };
        await json("checks/gltf.json", value);
      },
      async () => {
        const archive = path.join(checks, stem + ".bdproject");
        await atomicFile(archive, async tmp => {
          await tool("pack", bd, ["project", "pack", file, "--out", tmp,
            ...plan.include.flatMap(f => ["--include", f])]);
          await tool("inspect", bd, ["project", "inspect", tmp]);
        });
        report.archive = path.relative(dir, archive);
        if (plan.edit) {
          let overrides = plan.edit;
          let smokeTest = false;
          if (plan.edit === "auto") {
            const bound = pre.geometry.find(g => g.blueprint === spec)?.bindings || [];
            const bpVars = blueprint?.vars || {};
            const pick = bound.find(k => {
              const rawV = bpVars[k];
              const num = typeof rawV === "object" && rawV !== null ? Number(rawV.value ?? rawV.initial) : Number(rawV);
              return Number.isFinite(num) && Math.abs(num) > 1e-6;
            });
            if (pick) {
              const rawV = bpVars[pick];
              const cur = typeof rawV === "object" && rawV !== null ? Number(rawV.value ?? rawV.initial) : Number(rawV);
              const lo = typeof rawV === "object" && rawV !== null && Number.isFinite(Number(rawV.min)) ? Number(rawV.min) : -Infinity;
              const hi = typeof rawV === "object" && rawV !== null && Number.isFinite(Number(rawV.max)) ? Number(rawV.max) : Infinity;
              let next = Number((cur * 1.05).toFixed(4));
              if (next > hi) next = Number((cur * 0.95).toFixed(4));
              next = Math.min(hi, Math.max(lo, next));
              if (Math.abs(next - cur) > 1e-6) {
                overrides = { [pick]: next };
                smokeTest = true;
              } else {
                overrides = null;
              }
            } else {
              overrides = null;
            }
          }
          if (overrides) {
            report.variant = await checkEdit({dir,file,archive,overrides,flags,command});
            if (smokeTest) report.variant.smokeTest = true;
          }
        }
      },
      async () => {
        const browser = await timed("companion", () => runStudioVerify({
          projectDir: dir, expectedGlb: final, roots: [dir], screenshotsDir: checks, strict: true, sourceModels: !web
        }));
        await json("checks/browser.json", browser);
        const result = browser.results[0];
        if (!browser.passed || !result?.mounted) throw Error("Bluedraft: " + (result?.blockers || []).join(", "));
        report.mounted = result.mounted;
        report.delivery = web ? "web" : "source";
        report.browserMs = result.timingsMs;
        if (clips.some(clip => !result.mounted.clips.includes(clip.name))) {
          throw Error("Bluedraft dropped an animation clip");
        }
      },
      async () => {
        const needsPoseFiles = Boolean(plan.views.length);
        const samplePoseFiles = async () => {
          if (!plan.poses.length) return;
          const preview = await checkedDir("preview");
          for (const {name, clip, time} of plan.poses) {
            const entry = clips.find(c => c.name === clip);
            if (!entry || time > entry.duration_s + 0.00001) throw Error("Unknown clip or out-of-range time: " + clip);
            await atomicFile(path.join(preview, name + ".glb"), tmp =>
              tool("sample." + name, bd, ["sample", final, "--clip", clip, "--time", String(time), "--out", tmp]));
          }
        };
        for (const {clip, time} of plan.poses) {
          const entry = clips.find(c => c.name === clip);
          if (!entry || time > entry.duration_s + 0.00001) throw Error("Unknown clip or out-of-range time: " + clip);
        }
        if (needsPoseFiles) await samplePoseFiles();
        // Keep the native model intact for validation, editing, web and all custom scenes.
        const bodyView = async (model, key) => {
          if (pre.geometry.find(g => g.blueprint === spec)?.kind !== "layout") return model;
          const file = path.join(checks, key + ".rigid.glb");
          const input = path.join(dir,model);
          let info;
          await timed("rigid." + key, () => atomicFile(file,async tmp => {
            info = await rigidView(input,tmp);
            if (!info) await fs.copyFile(input,tmp);
          }));
          if (!info) return model;
          (report.rigidViews ??= {})[key] = info;
          return path.relative(dir,file);
        };
        const rest = await bodyView(final, "rest");
        // Keep warm GPU batch-workers resident across 4view, hero, rear, and all
        // in-memory rigid poses. When >= 2 path-traced studio shots are queued,
        // split them across 2 concurrent workers so CPU denoise/PNG I/O and GPU
        // queues overlap cleanly while preserving deterministic report order.
        const workers = [new JolteonBatchWorker(renderer, dir)];
        let fallbackSamplePromise = null;
        const ensureFallbackPoses = () => (fallbackSamplePromise ??= samplePoseFiles());

        const runWarmShot = async (worker, { name, cacheArgs, modelPath, workerOpts, fallbackArgs, fallbackPose }) => {
          const dest = path.join(renders, name + ".png");
          const logFile = path.join(checks, name + ".log");
          const reused = await cache.check(name, cacheArgs, dest, logFile, () => atomicFile(dest, async tmp => {
            const resp = await timed("render." + name, async () => {
              const out = await worker.render(modelPath, { ...workerOpts, out: tmp });
              return out || null;
            });
            let log;
            if (resp) {
              log = resp.summary || "";
              if (workerOpts.strict !== false) {
                const strictEval = evaluateStrictRender(log, blueprint);
                if (!strictEval.passed) {
                  throw Error("Jolteon strict check failed for " + name + ": " + log);
                }
                if (strictEval.exempted.length) {
                  (report.enclosedOccluded ??= {})[name] = strictEval.exempted;
                  log += "\nstrict_exempt_enclosed=" + strictEval.exempted.map(e => `${e.mesh}@${e.role}<${e.occluder}`).join(",");
                }
              }
            } else {
              let args = fallbackArgs;
              let tempScene = null;
              if (fallbackPose) {
                await ensureFallbackPoses();
                const view = await bodyView("preview/" + fallbackPose.name + ".glb", name);
                args = fallbackPose.studioArgs(view, 32);
              } else if (Array.isArray(workerOpts.eye) && workerOpts.eye.length === 3 && Array.isArray(workerOpts.target) && workerOpts.target.length === 3) {
                // Preserve exact world-space eye/target/fov/size parity even on CLI fallback!
                tempScene = path.join(checks, `.${name}_fallback_${process.pid}.jolt`);
                const [ex, ey, ez] = workerOpts.eye;
                const [tx, ty, tz] = workerOpts.target;
                const [sw, sh] = workerOpts.size || [1600, 900];
                const relModel = modelPath.replaceAll("\\", "/").replaceAll('"', "");
                const joltSrc = [
                  `asset = import("${relModel}", as="asset")`,
                  `env("studio_soft", ev=-0.4)`,
                  `camera(pos=(${ex}, ${ey}, ${ez}), target=(${tx}, ${ty}, ${tz}), fov=${workerOpts.fov ?? 38})`,
                  `render(mode="pt", res=(${sw}, ${sh}), spp=${workerOpts.spp ?? ptSpp}, denoise="${workerOpts.denoise || ptDenoise}")`,
                ].join("\n") + "\n";
                await fs.writeFile(tempScene, joltSrc);
                args = ["eval", path.relative(dir, tempScene), ...(workerOpts.strict === false ? ["--no-strict"] : [])];
              }
              try {
                const result = await tool("render." + name, renderer, [...args, "--backend", "gpu", "--out", tmp]);
                log = result.stdout + result.stderr;
              } finally {
                if (tempScene) await fs.rm(tempScene, { force: true }).catch(() => {});
              }
              if (workerOpts.strict !== false) {
                const strictEval = evaluateStrictRender(log, blueprint);
                if (!strictEval.passed) throw Error("Jolteon strict check failed for " + name + ": " + log);
                if (strictEval.exempted.length) {
                  (report.enclosedOccluded ??= {})[name] = strictEval.exempted;
                  log += "\nstrict_exempt_enclosed=" + strictEval.exempted.map(e => `${e.mesh}@${e.role}<${e.occluder}`).join(",");
                }
              }
            }
            await atomicFile(logFile, tmpLog => fs.writeFile(tmpLog, log + "\n"));
          }));
          return { name, relDest: path.relative(dir, dest), reused };
        };

        try {
          const fourArgs = ["render", rest, "--mode", "fast", "--sheet", "4view", "--res", "1024x1024"];
          const fourShot = {
            name: "four",
            cacheArgs: fourArgs,
            modelPath: rest,
            workerOpts: { engine: "fast", sheet: "4view", size: [1024, 1024], env: "studio_soft", auto_lights: true, strict: true },
            fallbackArgs: fourArgs,
          };

          if (plan.views.length) {
            const fourRes = await runWarmShot(workers[0], fourShot);
            if (fourRes.reused) report.reused.push(fourRes.name);
            report.captures.push(fourRes.relDest);
            for (const scene of plan.views) await capture(scene.slice(0, -5), ["eval", scene]);
          } else {
            const studioArgs = (model, az, extra = [], { el = 20, fov = 38, fill = 0.88, size = [1600, 900] } = {}) => [
              "render", model, "--mode", "pt", "--res", `${size[0]}x${size[1]}`,
              "--spp", String(ptSpp), "--az", String(az), "--el", String(el), "--fov", String(fov), "--fill", String(fill),
              "--denoise", ptDenoise, "--env", "studio_soft", "--studio-cyc", ...extra,
            ];
            const studioStage = { spp: ptSpp, ground: [0.16, 0.175, 0.20], roughness: 0.82, env: "studio_soft", env_ev: -0.4 };
            const matchedCam = report.clayEvidence?.camera;
            const refDimsArr = report.clayEvidence?.referenceSize;
            const matchedRes = refDimsArr ? matchedSizeForRef({ width: refDimsArr[0], height: refDimsArr[1] }) : [1600, 900];
            const hasExplicitMatchedPose =
              Array.isArray(matchedCam?.eye) && matchedCam.eye.length === 3 &&
              Array.isArray(matchedCam?.target) && matchedCam.target.length === 3;
            const wantsMatchedShot = Boolean(
              matchedCam &&
              (hasExplicitMatchedPose ||
               Math.abs(matchedCam.az - 32) > 4 || Math.abs(matchedCam.el - 20) > 4 || Math.abs(matchedCam.fov - 38) > 3 ||
               matchedRes[0] !== 1600 || matchedRes[1] !== 900)
            );
            const matchedFill = Math.min(Math.max(matchedCam?.fill ?? 0.94, 0.4), 1.35);
            const matchedExtraKey = hasExplicitMatchedPose
              ? ["--cam-eye", matchedCam.eye.join(","), "--cam-target", matchedCam.target.join(",")]
              : [];
            const orderedShots = [
              fourShot,
              ...(wantsMatchedShot ? [{
                name: "matched",
                cacheArgs: studioArgs(rest, matchedCam.az, matchedExtraKey, { el: matchedCam.el, fov: matchedCam.fov, fill: matchedFill, size: matchedRes }),
                modelPath: rest,
                workerOpts: {
                  engine: "pt", size: matchedRes, spp: ptSpp,
                  az: matchedCam.az, el: matchedCam.el, fov: matchedCam.fov, fill: matchedFill,
                  ...(hasExplicitMatchedPose ? { eye: matchedCam.eye, target: matchedCam.target } : {}),
                  denoise: ptDenoise, studio: studioStage, strict: !hasExplicitMatchedPose, pose: null,
                },
                fallbackArgs: studioArgs(rest, matchedCam.az, [], { el: matchedCam.el, fov: matchedCam.fov, fill: matchedFill, size: matchedRes }),
              }] : []),
              {
                name: "hero",
                cacheArgs: studioArgs(rest, 32),
                modelPath: rest,
                workerOpts: { engine: "pt", size: [1600, 900], spp: ptSpp, az: 32, el: 20, fov: 38, fill: 0.88, denoise: ptDenoise, studio: studioStage, strict: true, pose: null },
                fallbackArgs: studioArgs(rest, 32),
              },
              {
                name: "rear",
                cacheArgs: studioArgs(rest, 212),
                modelPath: rest,
                workerOpts: { engine: "pt", size: [1600, 900], spp: ptSpp, az: 212, el: 20, fov: 38, fill: 0.88, denoise: ptDenoise, studio: studioStage, strict: true, pose: null },
                fallbackArgs: studioArgs(rest, 212),
              },
              ...plan.poses.map(pose => ({
                name: "pose-" + pose.name,
                cacheArgs: studioArgs(rest, 32, ["--pose", `${pose.clip}@${pose.time}`]),
                modelPath: rest,
                workerOpts: {
                  engine: "pt", size: [1600, 900], spp: ptSpp, az: 32, el: 20, fov: 38, fill: 0.88,
                  denoise: ptDenoise, studio: studioStage, strict: true,
                  pose: [pose.clip, pose.time],
                },
                fallbackPose: { name: pose.name, studioArgs },
              })),
            ];

            // Single-GPU hosts (e.g. Apple Silicon Metal) saturate 97% of GPU cores per PT shot,
            // so 1 warm resident worker avoids double BLAS upload/VRAM overhead. Multi-GPU or CPU
            // hosts can opt into concurrent batch workers via BLUEDRAFT_RENDER_WORKERS=2.
            const parallelWorkers = Number(process.env.BLUEDRAFT_RENDER_WORKERS || 1);
            const useTwoWorkers = parallelWorkers >= 2 && orderedShots.length >= 3;
            const resultsByName = new Map();
            if (useTwoWorkers) {
              const workerB = new JolteonBatchWorker(renderer, dir);
              workers.push(workerB);
              // Lane A: four + hero + even poses; Lane B: rear + odd poses
              const laneA = [orderedShots[0], orderedShots[1], ...orderedShots.slice(3).filter((_, i) => i % 2 === 0)];
              const laneB = [orderedShots[2], ...orderedShots.slice(3).filter((_, i) => i % 2 === 1)];
              await Promise.all([
                (async () => {
                  for (const shot of laneA) resultsByName.set(shot.name, await runWarmShot(workers[0], shot));
                })(),
                (async () => {
                  for (const shot of laneB) resultsByName.set(shot.name, await runWarmShot(workerB, shot));
                })(),
              ]);
            } else {
              for (const shot of orderedShots) {
                resultsByName.set(shot.name, await runWarmShot(workers[0], shot));
              }
            }

            for (const shot of orderedShots) {
              const res = resultsByName.get(shot.name);
              if (res?.reused) report.reused.push(res.name);
              if (res?.relDest) report.captures.push(res.relDest);
            }
            for (const pose of plan.poses) {
              const warning = comparePose(pose, cache.entries);
              if (warning) report.warnings.push(warning);
            }
          }
          if (workers[0].version) {
            report.renderWorker = { version: workers[0].version, backend: workers[0].backend, concurrency: workers.length };
          }
        } finally {
          await Promise.all(workers.map(w => w.close()));
        }
        if (wantReel) {
          const reelCfg = typeof plan.reel === "object" && plan.reel ? plan.reel : {};
          const reelRes = await timed("render.reel", () => renderSequenceReel(dir, {
            model: final,
            prefer: preferNorm,
            frameCache: frameCache || (incremental ? path.join(checks, ".frame-cache") : null),
            renderer,
            ...reelCfg,
          }));
          report.reel = reelRes;
          if (reelRes.video) report.captures.push(reelRes.video);
          for (const w of reelRes.qaWarnings || []) report.warnings.push(`reel QA: ${w}`);
        }
      },
    ]);
  } catch (err) { blockers.push(err.message); }
  report.technicalPassed = !blockers.length;
  // Evaluate optional photo_inventory.json contract (visible photo features must be bound, not silently dropped).
  const photoInventoryPath =
    await fs.stat(path.join(dir, "photo_inventory.json")).then(s => s.isFile() ? path.join(dir, "photo_inventory.json") : null).catch(() => null)
    ?? await fs.stat(path.join(checks, "photo_inventory.json")).then(s => s.isFile() ? path.join(checks, "photo_inventory.json") : null).catch(() => null);
  let photoInventory = null;
  let inventorySummary = null;
  if (photoInventoryPath) {
    try {
      photoInventory = JSON.parse(await fs.readFile(photoInventoryPath, "utf8"));
    } catch {
      photoInventory = { __malformed: true };
    }
    const knownIds = new Set();
    const bpJson = await readJson(path.join(dir, "blueprint.json")).catch(() => null);
    for (const p of bpJson?.parts || []) {
      if (p?.id) knownIds.add(String(p.id));
      if (p?.instance_path) {
        knownIds.add(String(p.instance_path));
        knownIds.add(String(p.instance_path).split("/").join("__"));
      }
      for (const pat of p?.mesh_patterns || []) knownIds.add(String(pat));
    }
    const vtexJson = await readJson(path.join(dir, "verify_tex.json")).catch(() => null);
    const knownMeshNames = new Set();
    for (const m of vtexJson?.mesh_metrics || []) {
      if (m?.name) {
        knownIds.add(String(m.name));
        knownMeshNames.add(String(m.name));
      }
    }
    const bakeCfg = await readJson(path.join(dir, "bake_config.json")).catch(() => null);
    for (const k of Object.keys(bakeCfg?.part_styles || {})) knownIds.add(k);
    for (const d of bakeCfg?.decals || []) if (d?.name) knownIds.add(String(d.name));
    inventorySummary = evaluatePhotoInventory(photoInventory, knownIds);
    // Check that required visible critical/high inventory meshes are not 100% outside frustum / occluded in matched.png.
    const matchedLogText = await fs.readFile(path.join(checks, "matched.log"), "utf8").catch(() => null);
    if (inventorySummary && matchedLogText) {
      const visCheck = checkInventoryVisibilityInMatched(photoInventory, matchedLogText, knownMeshNames);
      inventorySummary.visibilityChecked = visCheck.checked;
      inventorySummary.invisibleInMatched = visCheck.invisible;
      for (const inv of visCheck.invisible) {
        report.warnings.push(`Inventory item not visible in matched.png [${inv.id}] (${inv.priority}): ${inv.reasons.join(", ")}`);
      }
    }
    if (inventorySummary) report.photoInventory = inventorySummary;
  }
  // Helper: ensure any file passed to remote visual QA resolves strictly inside this project directory.
  const isProjectLocalFile = async (absPath) => {
    try {
      const rp = await fs.realpath(absPath);
      const st = await fs.stat(rp);
      return st.isFile() && (rp === dir || rp.startsWith(dir + path.sep));
    } catch {
      return false;
    }
  };
  // Always resolve local reference photo (even offline) so photoMode/clayStale accuracy never depends on API key presence.
  // When an explicit review.json reference is configured, require that exact local file — NEVER silently fall back
  // to an older clay receipt or default refs/ image if the explicit active review reference is missing!
  let resolvedRefPath = null;
  if (activeReviewRef) {
    const explicitCand = path.isAbsolute(activeReviewRef) ? activeReviewRef : path.join(dir, activeReviewRef);
    if (await isProjectLocalFile(explicitCand)) {
      resolvedRefPath = explicitCand;
    } else if (report.clayEvidence) {
      report.clayEvidence.missingActiveReference = activeReviewRef;
      report.clayEvidence.currentReferenceSha256 = null;
    }
  } else {
    const refCandidates = [
      report.clayEvidence?.reference,
      "refs/ref_hero.jpg",
      "refs/ref_hero.png",
      "refs/hero.jpg",
      "refs/hero.png",
      "refs/concept_hero.jpg",
      "refs/concept_hero.png",
      "refs/front.jpg",
      "refs/front.png",
      ...(plan.include || []).filter(f => /\.(png|jpe?g|webp)$/i.test(f)),
    ].filter(Boolean);
    for (const rel of refCandidates) {
      const cand = path.isAbsolute(rel) ? rel : path.join(dir, rel);
      if (await isProjectLocalFile(cand)) { resolvedRefPath = cand; break; }
    }
    if (!resolvedRefPath) {
      const refEntries = await fs.readdir(path.join(dir, "refs")).catch(() => []);
      const firstImg = refEntries
        .filter(f => /\.(png|jpe?g|webp)$/i.test(f) && !/sheet|manifest/i.test(f))
        .sort()[0];
      if (firstImg) {
        const cand = path.join(dir, "refs", firstImg);
        if (await isProjectLocalFile(cand)) resolvedRefPath = cand;
      }
    }
  }
  // Bind clayEvidence against the actual selected reference photo on disk (catching swapped/deleted references).
  let selectedRefSha = null;
  if (resolvedRefPath) {
    selectedRefSha = await fs.readFile(resolvedRefPath)
      .then(buf => createHash("sha256").update(buf).digest("hex"))
      .catch(() => null);
    report.selectedReference = path.relative(dir, resolvedRefPath);
    report.selectedReferenceSha256 = selectedRefSha;
    if (report.clayEvidence) {
      report.clayEvidence.selectedReference = report.selectedReference;
      report.clayEvidence.currentReferenceSha256 = selectedRefSha;
    }
  }
  // Optional Gemini Decision 2 Stage 5 visual QA gate (Stage 1 already ran concurrently above!).
  const decisionEnabled = isDecisionEnabled();
  let decisionError = null;
  if (report.technicalPassed && decisionEnabled) {
    try {
      const checkEntries = await fs.readdir(checks).catch(() => []);
      const browserShots = [];
      for (const f of checkEntries.filter(f => /\.(png|jpe?g|webp)$/i.test(f) && !f.startsWith(".")).sort()) {
        const cand = path.join(checks, f);
        if (!(await isProjectLocalFile(cand))) continue;
        // Only admit fresh screenshots produced during this run (ignore stale leftovers from prior runs).
        const st = await fs.stat(cand).catch(() => null);
        if (st && st.mtimeMs >= startedWallMs - 2000) browserShots.push(cand);
      }
      const refPath = resolvedRefPath;
      const blueprint = await readJson(path.join(dir, "blueprint.json")).catch(() => null);
      // Put matched camera shot first so Stage 5 visual QA compares reference vs same-angle render.
      const localCaptures = [];
      for (const rel of [
        ...report.captures.filter(c => path.basename(c) === "matched.png"),
        ...report.captures.filter(c => path.basename(c) !== "matched.png"),
      ]) {
        const abs = path.isAbsolute(rel) ? rel : path.join(dir, rel);
        if (await isProjectLocalFile(abs)) localCaptures.push(rel);
      }
      // Build generalist paired Reference-vs-Matched-Render detail crop sheet when photo_inventory has regions.
      let pairedCropsPath = null;
      const matchedRel = localCaptures.find(c => path.basename(c) === "matched.png");
      if (refPath && matchedRel && photoInventory) {
        const matchedAbs = path.isAbsolute(matchedRel) ? matchedRel : path.join(dir, matchedRel);
        const [refDims, matchedDims] = await Promise.all([
          readImageDimensions(refPath),
          readImageDimensions(matchedAbs),
        ]);
        const outCrops = path.join(checks, "paired_detail_crops.png");
        const cropsRes = await buildPairedDetailCropSheet({
          refPath,
          refDims,
          matchedPath: matchedAbs,
          matchedDims,
          photoInventory,
          outPath: outCrops,
        }).catch(() => null);
        if (cropsRes?.path && (await isProjectLocalFile(cropsRes.path))) {
          pairedCropsPath = cropsRes.path;
          report.pairedDetailCrops = {
            path: path.relative(dir, cropsRes.path),
            items: cropsRes.items.map(i => i.id),
          };
        }
      }
      const qa = await timed("decision.stage5", () => runStage5VisualQaGate(dir, {
        blueprint,
        captures: localCaptures,
        browserScreenshots: browserShots,
        referencePath: refPath,
        clayEvidence: report.clayEvidence || null,
        photoInventory,
        pairedCropsPath,
      }));
      // Never stamp a preselected referenceSha256 from the caller — trust only the digest
      // computed by Stage 5 from the reference bytes it actually loaded and attached.
      report.decisionQa = qa;
    } catch (err) {
      decisionError = err.message;
      report.warnings.push(`Decision 2 QA skipped: ${err.message}`);
    }
  }
  const planBackendRaw = typeof plan.sequence?.backend === "string" ? plan.sequence.backend.trim() : "";
  const runtimeParityBackend = report.reel?.backend
    ? planBackendRaw && !planBackendRaw.includes("+")
      ? report.reel.backend
      : `${report.reel.backend}+${planBackendRaw.includes("+") ? planBackendRaw.split("+")[1] : "webgpu"}`
    : null;
  const paritySpec = buildExpectedParitySpec({
    modelSha256: report.modelSha256 || "",
    plan,
    reel: plan.reel || null,
    sequenceJob: report.reel?.jobSpec || null,
    effectiveRenderSettings: report.reel?.effectiveRenderSettings || null,
    resolvedBackend: runtimeParityBackend,
    resolvedClip: report.reel ? (report.reel.clip ?? null) : undefined,
    required: Boolean(wantReel || plan.requireParity),
  });
  report.shotManifestDigest = paritySpec.expectedShotDigest;
  const parityFilePath =
    await fs.stat(path.join(checks, "parity_report.json")).then(s => s.isFile() ? path.join(checks, "parity_report.json") : null).catch(() => null)
    ?? await fs.stat(path.join(dir, "parity_report.json")).then(s => s.isFile() ? path.join(dir, "parity_report.json") : null).catch(() => null);
  let rawParityReport = null;
  let parityMalformed = false;
  if (parityFilePath) {
    try {
      const parsed = JSON.parse(await fs.readFile(parityFilePath, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        parityMalformed = true;
      } else {
        rawParityReport = parsed;
      }
    } catch {
      parityMalformed = true;
    }
  }
  const parityReport = parityMalformed
    ? { passed: false, required: paritySpec.required, revision: report.modelSha256 || "", shotManifestDigest: paritySpec.expectedShotDigest, framesChecked: 0, blockers: ["Malformed parity_report.json"] }
    : evaluateParityReport(rawParityReport, {
        ...paritySpec,
        expectedRevisions: [report.modelSha256, report.sceneSampleRevision].filter(Boolean),
      });
  if (parityReport) {
    report.parityReport = parityReport;
  }
  const finish = computeFinishStatus({
    technicalPassed: report.technicalPassed,
    technicalBlockers: blockers,
    decisionQa: report.decisionQa || null,
    stage1Decision: report.stage1Decision || null,
    decisionEnabled,
    decisionError,
    inventorySummary,
    clayEvidence: report.clayEvidence || null,
    photoMode: Boolean(photoInventory || resolvedRefPath || report.clayEvidence?.reference),
    parityReport,
    existingBlockers: report.visualBlockers,
  });
  report.visualStatus = finish.visualStatus;
  report.visualState = finish.visualState;
  report.visualReview = finish.visualReview;
  if (finish.visualSkipReason) report.visualSkipReason = finish.visualSkipReason;
  report.visualBlockers = finish.visualBlockers;
  report.visualUncertain = finish.visualUncertain;
  report.releaseReady = finish.releaseReady;
  report.releaseStatus = finish.releaseStatus;
  report.releaseReasons = finish.releaseReasons;
  report.verdicts = finish.verdicts;
  report.passed = Boolean(finish.technicalPassed && finish.verdicts.release.status !== "blocked");
  report.verdict = {
    technicalPassed: finish.technicalPassed,
    visualStatus: finish.visualStatus,
    visualState: finish.visualState,
    visualReview: finish.visualReview,
    visualSkipReason: finish.visualSkipReason,
    visualBlockers: finish.visualBlockers,
    visualUncertain: finish.visualUncertain,
    releaseReady: finish.releaseReady,
    releaseStatus: finish.releaseStatus,
    releaseReasons: finish.releaseReasons,
    technical: finish.verdicts.technical,
    visual: finish.verdicts.visual,
    release: finish.verdicts.release,
  };
  for (const w of finish.warnings) report.warnings.push(w);
  report.elapsedMs = elapsed(started);
  await json("checks/produce.json", report);
  return report;
}
