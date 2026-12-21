// Generic, pre-composite motion-aware QA for multi-shot timelines and environment shots.
// Detects unintended camera, actor, and rig animation stalls independently of weather or
// post-composite overlays, while keeping explicit intentional holds and genuinely static scenes safe.
import { compileTravelProfile } from "./physics-motion.mjs";

export const MOTION_QA_SCHEMA = "bluedraft.editorial.motionqa.v1";

const DEFAULT_MIN_HOLD_S = 0.25;
const POSE_EPS = 1e-6;

function round6(x) {
  return Math.round(x * 1e6) / 1e6;
}

function round4(x) {
  return Math.round(x * 1e4) / 1e4;
}

/**
 * Validate and normalize declared intentional holds.
 * Supported forms:
 *   - `[startS, endS]` (seconds, applies to all channels)
 *   - `{ start_s, end_s, channels?, reason? }` (seconds)
 *   - `{ from_frame, to_frame, channels?, reason? }` (0-based inclusive frame indices)
 */
export function normalizeDeclaredHolds(rawHolds, fps = 24, totalFrames = null, label = "holds") {
  if (rawHolds === undefined || rawHolds === null) return [];
  if (!Array.isArray(rawHolds)) {
    throw Object.assign(Error(`${label} must be an array`), { status: 400 });
  }
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 24;
  return rawHolds.map((entry, idx) => {
    const tag = `${label}[${idx}]`;
    if (Array.isArray(entry)) {
      if (entry.length !== 2 || !entry.every((n) => typeof n === "number" && Number.isFinite(n))) {
        throw Object.assign(Error(`${tag} tuple must be [startS, endS]`), { status: 400 });
      }
      const [startS, endS] = entry;
      if (startS < 0 || endS <= startS) {
        throw Object.assign(Error(`${tag} requires 0 <= startS < endS`), { status: 400 });
      }
      const fromFrame = Math.max(0, Math.round(startS * safeFps));
      const toFrame = Math.max(fromFrame, Math.round(endS * safeFps) - 1);
      return {
        startS: round6(startS),
        endS: round6(endS),
        fromFrame,
        toFrame,
        channels: "all",
        reason: null,
      };
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw Object.assign(Error(`${tag} must be [startS, endS] or an object`), { status: 400 });
    }
    // Idempotently accept already-normalized hold records (e.g. when re-validating resolved timelines).
    if (
      typeof entry.startS === "number" &&
      typeof entry.endS === "number" &&
      Number.isFinite(entry.startS) &&
      Number.isFinite(entry.endS) &&
      entry.startS >= 0 &&
      entry.endS > entry.startS &&
      entry.start_s === undefined &&
      entry.end_s === undefined &&
      entry.from_frame === undefined &&
      entry.to_frame === undefined
    ) {
      const fromFrame = Number.isInteger(entry.fromFrame) ? entry.fromFrame : Math.max(0, Math.round(entry.startS * safeFps));
      const toFrame = Number.isInteger(entry.toFrame) ? entry.toFrame : Math.max(fromFrame, Math.round(entry.endS * safeFps) - 1);
      return {
        startS: round6(entry.startS),
        endS: round6(entry.endS),
        fromFrame,
        toFrame,
        channels: entry.channels === "all" || Array.isArray(entry.channels) ? entry.channels : "all",
        reason: typeof entry.reason === "string" ? entry.reason : null,
      };
    }
    const allowedKeys = new Set(["start_s", "end_s", "from_frame", "to_frame", "channels", "reason"]);
    for (const k of Object.keys(entry)) {
      if (!allowedKeys.has(k)) {
        throw Object.assign(Error(`${tag} has unknown key ${JSON.stringify(k)}`), { status: 400 });
      }
    }
    const hasSeconds = entry.start_s !== undefined || entry.end_s !== undefined;
    const hasFrames = entry.from_frame !== undefined || entry.to_frame !== undefined;
    if (hasSeconds === hasFrames) {
      throw Object.assign(Error(`${tag} must specify either (start_s, end_s) or (from_frame, to_frame)`), {
        status: 400,
      });
    }
    let startS;
    let endS;
    let fromFrame;
    let toFrame;
    if (hasSeconds) {
      if (
        typeof entry.start_s !== "number" ||
        typeof entry.end_s !== "number" ||
        !Number.isFinite(entry.start_s) ||
        !Number.isFinite(entry.end_s) ||
        entry.start_s < 0 ||
        entry.end_s <= entry.start_s
      ) {
        throw Object.assign(Error(`${tag} requires finite 0 <= start_s < end_s`), { status: 400 });
      }
      startS = entry.start_s;
      endS = entry.end_s;
      fromFrame = Math.max(0, Math.round(startS * safeFps));
      toFrame = Math.max(fromFrame, Math.round(endS * safeFps) - 1);
    } else {
      if (
        !Number.isInteger(entry.from_frame) ||
        !Number.isInteger(entry.to_frame) ||
        entry.from_frame < 0 ||
        entry.to_frame < entry.from_frame
      ) {
        throw Object.assign(Error(`${tag} requires integer 0 <= from_frame <= to_frame`), { status: 400 });
      }
      if (Number.isInteger(totalFrames) && totalFrames > 0 && entry.from_frame >= totalFrames) {
        throw Object.assign(Error(`${tag}.from_frame (${entry.from_frame}) exceeds shot frames (${totalFrames})`), {
          status: 400,
        });
      }
      fromFrame = entry.from_frame;
      toFrame = entry.to_frame;
      startS = fromFrame / safeFps;
      endS = (toFrame + 1) / safeFps;
    }

    let channels = "all";
    if (entry.channels !== undefined && entry.channels !== "all") {
      if (
        !Array.isArray(entry.channels) ||
        entry.channels.length === 0 ||
        !entry.channels.every((c) => typeof c === "string" && c.trim().length > 0)
      ) {
        throw Object.assign(Error(`${tag}.channels must be "all" or a non-empty array of channel names`), {
          status: 400,
        });
      }
      channels = [...new Set(entry.channels.map((c) => c.trim()))];
    }
    let reason = null;
    if (entry.reason !== undefined && entry.reason !== null) {
      if (typeof entry.reason !== "string" || entry.reason.length > 240) {
        throw Object.assign(Error(`${tag}.reason must be a string up to 240 chars`), { status: 400 });
      }
      reason = entry.reason.trim() || null;
    }
    return {
      startS: round6(startS),
      endS: round6(endS),
      fromFrame,
      toFrame,
      channels,
      reason,
    };
  });
}

function holdMatchesChannel(hold, channelName, allAnimatedChannels = []) {
  if (hold.channels === "all") return true;
  if (channelName === "all") {
    return allAnimatedChannels.length > 0 && allAnimatedChannels.every((ch) => holdMatchesChannel(hold, ch));
  }
  return hold.channels.some((c) => {
    if (c === "all" || c === channelName) return true;
    // Allow short actor/clip names like "freighter" or "portal" to match "actor:freighter" / "rig:portal".
    if (channelName === `actor:${c}` || channelName === `rig:${c}` || channelName === `clip:${c}`) return true;
    return false;
  });
}

function findCoveringHold(holds, startS, endS, channelName, fps, allAnimatedChannels = []) {
  const tol = 0.51 / Math.max(1, fps);
  for (const h of holds) {
    if (!holdMatchesChannel(h, channelName, allAnimatedChannels)) continue;
    if (h.startS <= startS + tol && h.endS >= endS - tol) return h;
  }
  return null;
}

function maxVecDiff(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > m) m = d;
  }
  return m;
}

function extractFrameChannels(frame, actorIds, lightKeys) {
  const out = Object.create(null);
  if (Array.isArray(frame?.eye) && Array.isArray(frame?.target) && Number.isFinite(frame?.fov)) {
    out.camera = [...frame.eye, ...frame.target, frame.fov];
  }
  const actors = frame?.actors || {};
  for (const id of actorIds) {
    const a = actors[id];
    if (!a) continue;
    const pose = [
      ...(Array.isArray(a.translation) ? a.translation : [0, 0, 0]),
      ...(Array.isArray(a.rotation) ? a.rotation : [0, 0, 0, 1]),
      Number.isFinite(a.scale) ? a.scale : 1,
    ];
    out[`actor:${id}`] = pose;
    if (a.pivots && typeof a.pivots === "object") {
      const pNames = Object.keys(a.pivots).sort();
      if (pNames.length > 0) {
        const rigVec = [];
        for (const pName of pNames) {
          const p = a.pivots[pName];
          if (Array.isArray(p?.translation)) rigVec.push(...p.translation);
          if (Array.isArray(p?.rotation)) rigVec.push(...p.rotation);
        }
        if (rigVec.length > 0) out[`rig:${id}`] = rigVec;
      }
    }
  }
  if (lightKeys.length > 0 && frame?.light_weights) {
    out.lights = lightKeys.map((k) => Number(frame.light_weights[k] ?? 0));
  }
  return out;
}

function collectContiguousRuns(isStaticStep, totalFrames, minHoldFrames) {
  // isStaticStep[i] is true when frame i equals frame i-1 (i = 1..totalFrames-1).
  // A static run starting at transition i means frames [i-1 .. end] are identical.
  const runs = [];
  let runStart = -1;
  for (let i = 1; i <= totalFrames; i++) {
    const frozen = i < totalFrames && Boolean(isStaticStep[i]);
    if (frozen && runStart < 0) {
      runStart = i - 1;
    } else if (!frozen && runStart >= 0) {
      const runEnd = i - 1;
      const count = runEnd - runStart + 1;
      if (count >= minHoldFrames) {
        runs.push({ fromFrame: runStart, toFrame: runEnd, frames: count });
      }
      runStart = -1;
    }
  }
  return runs;
}

function evalLinearScalar(keys, t) {
  if (!Array.isArray(keys) || !keys.length) return null;
  if (t <= keys[0][0]) return keys[0][1];
  if (t >= keys[keys.length - 1][0]) return keys[keys.length - 1][1];
  for (let i = 1; i < keys.length; i++) {
    if (keys[i][0] >= t) {
      const a = keys[i - 1];
      const b = keys[i];
      const frac = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
      return a[1] + (b[1] - a[1]) * frac;
    }
  }
  return keys[keys.length - 1][1];
}

function channelLastKeyTimeS(channelName, plan) {
  if (!plan || typeof plan !== "object") return null;
  if (channelName === "camera") {
    const times = [
      ...(plan.camera?.keys || []).map((k) => k[0]),
      ...(plan.camera?.offsets || []).map((k) => k[0]),
      ...(plan.camera?.look || []).map((k) => k[0]),
    ].filter(Number.isFinite);
    return times.length ? Math.max(...times) : null;
  }
  if (channelName.startsWith("actor:") || channelName.startsWith("rig:")) {
    const id = channelName.slice(channelName.indexOf(":") + 1);
    if (plan.travel?.actor === id) {
      if (Array.isArray(plan.travel?.keys) && plan.travel.keys.length) {
        return Math.max(...plan.travel.keys.map((k) => k[0]).filter(Number.isFinite));
      }
      if (plan.travel?.profile) {
        try {
          return compileTravelProfile(plan.travel.profile).totalDurationS;
        } catch {
          return null;
        }
      }
    }
    const clipKeys = plan.clips?.[id];
    if (Array.isArray(clipKeys) && clipKeys.length) {
      return Math.max(...clipKeys.map((k) => k[0]).filter(Number.isFinite));
    }
  }
  return null;
}

function evalLinearVector(keys, t) {
  if (!Array.isArray(keys) || !keys.length) return null;
  if (t <= keys[0][0]) return keys[0].slice(1);
  if (t >= keys[keys.length - 1][0]) return keys[keys.length - 1].slice(1);
  for (let i = 1; i < keys.length; i++) {
    if (keys[i][0] >= t) {
      const a = keys[i - 1];
      const b = keys[i];
      const frac = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
      return a.slice(1).map((v, idx) => v + (b[idx + 1] - v) * frac);
    }
  }
  return keys[keys.length - 1].slice(1);
}

function keysMoveDuringVisibleWindow(keys, fps, totalFrames) {
  if (!Array.isArray(keys) || keys.length < 2 || totalFrames <= 1) return false;
  let prev = evalLinearVector(keys, 0);
  if (!prev) return false;
  for (let i = 1; i < totalFrames; i++) {
    const cur = evalLinearVector(keys, i / fps);
    if (maxVecDiff(cur, prev) > POSE_EPS) return true;
    prev = cur;
  }
  return false;
}

function detectPlannedVisibleMotionChannels(plan, fps, totalFrames) {
  const planned = [];
  if (!plan || typeof plan !== "object") return planned;
  if (
    keysMoveDuringVisibleWindow(plan.camera?.keys, fps, totalFrames) ||
    keysMoveDuringVisibleWindow(plan.camera?.offsets, fps, totalFrames) ||
    keysMoveDuringVisibleWindow(plan.camera?.look, fps, totalFrames)
  ) {
    planned.push("camera");
  }
  if (plan.travel?.actor) {
    if (keysMoveDuringVisibleWindow(plan.travel.keys, fps, totalFrames)) {
      planned.push(`actor:${plan.travel.actor}`);
    } else if (plan.travel.profile) {
      try {
        const prof = compileTravelProfile(plan.travel.profile);
        let prevS = prof.evaluate(0).s;
        for (let i = 1; i < totalFrames; i++) {
          const curS = prof.evaluate(i / fps).s;
          if (Math.abs(curS - prevS) > POSE_EPS) {
            planned.push(`actor:${plan.travel.actor}`);
            break;
          }
          prevS = curS;
        }
      } catch {
        // invalid profile rejected upstream
      }
    }
  }
  for (const [clipId, keys] of Object.entries(plan.clips || {})) {
    if (keysMoveDuringVisibleWindow(keys, fps, totalFrames)) {
      planned.push(`rig:${clipId}`);
    }
  }
  return planned;
}

function isClipChannelAtEndStop(channelName, plan, startS, endS) {
  if (!plan?.clips || !channelName.startsWith("rig:")) return false;
  const id = channelName.slice(4);
  const clipKeys = plan.clips[id];
  if (!Array.isArray(clipKeys) || !clipKeys.length) return false;
  const vStart = evalLinearScalar(clipKeys, startS);
  const vEnd = evalLinearScalar(clipKeys, endS);
  if (vStart === null || vEnd === null) return false;
  const nearZero = Math.abs(vStart) <= 1e-4 && Math.abs(vEnd) <= 1e-4;
  const nearOne = Math.abs(vStart - 1) <= 1e-4 && Math.abs(vEnd - 1) <= 1e-4;
  return nearZero || nearOne;
}

/**
 * Analyze pre-composite motion of an environment shot directly from evaluated per-frame poses
 * (and optional raw/composited frame digests from render.json / shot.json).
 */
export function analyzeEnvironmentFramesMotion(
  frames,
  {
    fps = 24,
    plan = null,
    holds = [],
    rawRenderFrames = null,
    compositedFrames = null,
    minHoldS = DEFAULT_MIN_HOLD_S,
  } = {},
) {
  const totalFrames = Array.isArray(frames) ? frames.length : 0;
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 24;
  const durationS = round6(totalFrames / safeFps);
  const minHoldFrames = Math.max(3, Math.ceil(minHoldS * safeFps));
  const normalizedHolds = normalizeDeclaredHolds(holds, safeFps, totalFrames, "shot.holds");

  if (totalFrames <= 1) {
    return {
      source: "pre_composite_environment",
      ok: true,
      sceneMotionClass: "static",
      fps: safeFps,
      frames: totalFrames,
      durationS,
      minHoldS,
      minHoldFrames,
      animatedChannels: [],
      staticChannels: [],
      movingTransitions: 0,
      totalTransitions: 0,
      movingFraction: 0,
      channels: {},
      defects: [],
      advisories: [],
      intentionalHolds: [],
      rawPlateCheck: null,
    };
  }

  const actorSet = new Set();
  const lightSet = new Set();
  for (const f of frames) {
    for (const id of Object.keys(f?.actors || {})) actorSet.add(id);
    for (const k of Object.keys(f?.light_weights || {})) lightSet.add(k);
  }
  const actorIds = [...actorSet].sort();
  const lightKeys = [...lightSet].sort();

  const perFrame = frames.map((f) => extractFrameChannels(f, actorIds, lightKeys));
  const channelNames = [...new Set(perFrame.flatMap((m) => Object.keys(m)))].sort();

  const channelStats = {};
  const animatedChannels = [];
  const staticChannels = [];
  const channelStaticSteps = {};

  for (const ch of channelNames) {
    const staticStep = Array(totalFrames).fill(false);
    let movingTransitions = 0;
    let firstMovingFrame = null;
    let lastMovingFrame = null;
    let maxStep = 0;
    for (let i = 1; i < totalFrames; i++) {
      const diff = maxVecDiff(perFrame[i][ch], perFrame[i - 1][ch]);
      if (diff <= POSE_EPS) {
        staticStep[i] = true;
      } else {
        movingTransitions++;
        if (firstMovingFrame === null) firstMovingFrame = i - 1;
        lastMovingFrame = i;
        if (diff > maxStep) maxStep = diff;
      }
    }
    const animated = movingTransitions > 0;
    if (animated) animatedChannels.push(ch);
    else staticChannels.push(ch);
    channelStaticSteps[ch] = staticStep;
    const runs = animated ? collectContiguousRuns(staticStep, totalFrames, minHoldFrames) : [];
    channelStats[ch] = {
      animated,
      movingTransitions,
      totalTransitions: totalFrames - 1,
      movingFraction: round4(movingTransitions / (totalFrames - 1)),
      firstMovingFrame,
      lastMovingFrame,
      activeStartS: firstMovingFrame !== null ? round6(firstMovingFrame / safeFps) : null,
      activeEndS: lastMovingFrame !== null ? round6((lastMovingFrame + 1) / safeFps) : null,
      lastKeyTimeS: channelLastKeyTimeS(ch, plan),
      maxStepDelta: round6(maxStep),
      staticRuns: runs.map((r) => ({
        fromFrame: r.fromFrame,
        toFrame: r.toFrame,
        frames: r.frames,
        startS: round6(r.fromFrame / safeFps),
        endS: round6((r.toFrame + 1) / safeFps),
        durationS: round6(r.frames / safeFps),
      })),
    };
  }

  // Raw plate hash lookup (indexed by frame number) when render.json / shot.json is available.
  const rawByFrame = new Map();
  if (Array.isArray(rawRenderFrames)) {
    for (const r of rawRenderFrames) {
      const idx = r?.frame ?? r?.response?.frame;
      const resp = r?.response ?? r;
      if (Number.isInteger(idx) && resp?.png_sha256) {
        rawByFrame.set(idx, `${resp.png_sha256}:${resp.depth_sha256 ?? ""}:${resp.mask_sha256 ?? ""}`);
      }
    }
  }
  const compByFrame = new Map();
  if (Array.isArray(compositedFrames)) {
    for (const c of compositedFrames) {
      const idx = c?.frame;
      if (Number.isInteger(idx) && c?.png_sha256) {
        compByFrame.set(idx, c.png_sha256);
      }
    }
  }

  const inspectPlateRun = (fromFrame, toFrame) => {
    if (!rawByFrame.size) return null;
    const rawHashes = new Set();
    const compHashes = new Set();
    let rawCount = 0;
    let compCount = 0;
    for (let i = fromFrame; i <= toFrame; i++) {
      if (rawByFrame.has(i)) {
        rawHashes.add(rawByFrame.get(i));
        rawCount++;
      }
      if (compByFrame.has(i)) {
        compHashes.add(compByFrame.get(i));
        compCount++;
      }
    }
    if (!rawCount) return null;
    return {
      rawFramesChecked: rawCount,
      rawUniquePlates: rawHashes.size,
      compositedFramesChecked: compCount,
      compositedUniqueFrames: compHashes.size,
      weatherMasked: rawHashes.size === 1 && compHashes.size > 1,
    };
  };

  const plannedVisibleChannels = detectPlannedVisibleMotionChannels(plan, safeFps, totalFrames);

  // Genuinely static scene (zero animated pre-composite channels AND no planned visible motion): explicitly SAFE!
  if (animatedChannels.length === 0) {
    const defects = [];
    const intentionalHolds = [];
    for (const ch of plannedVisibleChannels) {
      const covering = findCoveringHold(normalizedHolds, 0, durationS, ch, safeFps, plannedVisibleChannels);
      if (covering) {
        intentionalHolds.push({
          type: "intentional_hold",
          scope: "channel",
          channel: ch,
          fromFrame: 0,
          toFrame: totalFrames - 1,
          frames: totalFrames,
          startS: 0,
          endS: durationS,
          durationS,
          reason: covering.reason,
        });
      } else {
        defects.push({
          type: "motion_plan_mismatch",
          severity: "error",
          scope: "channel",
          channel: ch,
          fromFrame: 0,
          toFrame: totalFrames - 1,
          frames: totalFrames,
          startS: 0,
          endS: durationS,
          durationS,
          weatherMasked: Boolean(plan?.air),
          detail: `Evaluated poses for ${ch} remained static across all ${totalFrames}f (${durationS}s) despite changing keys in the shot plan`,
        });
      }
    }
    return {
      source: "pre_composite_environment",
      ok: defects.length === 0,
      sceneMotionClass: defects.length > 0 ? "static_mismatch" : "static",
      fps: safeFps,
      frames: totalFrames,
      durationS,
      minHoldS,
      minHoldFrames,
      animatedChannels: [],
      staticChannels,
      plannedVisibleChannels,
      movingTransitions: 0,
      totalTransitions: totalFrames - 1,
      movingFraction: 0,
      channels: channelStats,
      defects,
      advisories: [],
      intentionalHolds,
      rawPlateCheck: rawByFrame.size ? inspectPlateRun(0, totalFrames - 1) : null,
    };
  }

  // Combined pre-composite motion across all animated channels.
  const allStaticStep = Array(totalFrames).fill(false);
  let combinedMovingTransitions = 0;
  for (let i = 1; i < totalFrames; i++) {
    const allFrozen = animatedChannels.every((ch) => channelStaticSteps[ch][i]);
    if (allFrozen) allStaticStep[i] = true;
    else combinedMovingTransitions++;
  }

  const defects = [];
  const advisories = [];
  const intentionalHolds = [];

  // Check if any explicitly planned moving channel failed to move at all in evaluated frames.
  for (const ch of plannedVisibleChannels) {
    if (animatedChannels.includes(ch)) continue;
    const covering = findCoveringHold(normalizedHolds, 0, durationS, ch, safeFps, animatedChannels);
    if (covering) {
      intentionalHolds.push({
        type: "intentional_hold",
        scope: "channel",
        channel: ch,
        fromFrame: 0,
        toFrame: totalFrames - 1,
        frames: totalFrames,
        startS: 0,
        endS: durationS,
        durationS,
        reason: covering.reason,
      });
    } else {
      defects.push({
        type: "motion_plan_mismatch",
        severity: "error",
        scope: "channel",
        channel: ch,
        fromFrame: 0,
        toFrame: totalFrames - 1,
        frames: totalFrames,
        startS: 0,
        endS: durationS,
        durationS,
        weatherMasked: Boolean(plan?.air),
        detail: `Evaluated poses for ${ch} remained static across all ${totalFrames}f (${durationS}s) despite changing keys in the shot plan`,
      });
    }
  }

  const sceneStallRuns = collectContiguousRuns(allStaticStep, totalFrames, minHoldFrames);

  for (const run of sceneStallRuns) {
    const startS = round6(run.fromFrame / safeFps);
    const endS = round6((run.toFrame + 1) / safeFps);
    const durS = round6(run.frames / safeFps);
    const plateEvidence = inspectPlateRun(run.fromFrame, run.toFrame);
    const covering = findCoveringHold(normalizedHolds, startS, endS, "all", safeFps, animatedChannels);
    if (covering) {
      intentionalHolds.push({
        type: "intentional_hold",
        scope: "scene",
        fromFrame: run.fromFrame,
        toFrame: run.toFrame,
        frames: run.frames,
        startS,
        endS,
        durationS: durS,
        channels: [...animatedChannels],
        reason: covering.reason,
        plateEvidence,
      });
    } else {
      const trailingTruncated = run.toFrame === totalFrames - 1;
      defects.push({
        type: "motion_stall",
        severity: "error",
        scope: "scene",
        fromFrame: run.fromFrame,
        toFrame: run.toFrame,
        frames: run.frames,
        startS,
        endS,
        durationS: durS,
        channels: [...animatedChannels],
        trailingTruncated,
        weatherMasked: Boolean(plateEvidence?.weatherMasked || plan?.air),
        plateEvidence,
        detail: `Pre-composite animation stalled across all active channels (${animatedChannels.join(", ")}) for ${run.frames}f (${startS}s-${endS}s)${trailingTruncated ? " — keyframes end before shot duration" : ""}`,
      });
    }
  }

  // Check individual animated channels for stalls NOT already encompassed by a full-scene stall/hold.
  const coveredBySceneRun = (fromFrame, toFrame) =>
    sceneStallRuns.some((sr) => sr.fromFrame <= fromFrame && sr.toFrame >= toFrame);

  for (const ch of animatedChannels) {
    const parentActorChannel = ch.startsWith("rig:") ? `actor:${ch.slice(4)}` : null;
    const parentStaticRuns =
      parentActorChannel && channelStats[parentActorChannel]?.animated
        ? channelStats[parentActorChannel].staticRuns
        : null;
    for (const run of channelStats[ch].staticRuns) {
      if (coveredBySceneRun(run.fromFrame, run.toFrame)) continue;
      // De-duplicate ONLY matching/coupled stalled intervals where the parent actor body ALSO stalled
      // across the same interval. Never suppress an independent rig/joint stall on a moving parent!
      if (
        parentStaticRuns &&
        parentStaticRuns.some((pr) => pr.fromFrame <= run.fromFrame && pr.toFrame >= run.toFrame)
      ) {
        continue;
      }
      const covering = findCoveringHold(normalizedHolds, run.startS, run.endS, ch, safeFps, animatedChannels);
      if (covering) {
        intentionalHolds.push({
          type: "intentional_hold",
          scope: "channel",
          channel: ch,
          fromFrame: run.fromFrame,
          toFrame: run.toFrame,
          frames: run.frames,
          startS: run.startS,
          endS: run.endS,
          durationS: run.durationS,
          reason: covering.reason,
        });
        continue;
      }
      const atEndStop = isClipChannelAtEndStop(ch, plan, run.startS, run.endS - 0.5 / safeFps);
      if (atEndStop) {
        advisories.push({
          type: "channel_endstop_hold",
          severity: "advisory",
          scope: "channel",
          channel: ch,
          fromFrame: run.fromFrame,
          toFrame: run.toFrame,
          frames: run.frames,
          startS: run.startS,
          endS: run.endS,
          durationS: run.durationS,
          detail: `Clip channel ${ch} rested at end-stop for ${run.frames}f (${run.startS}s-${run.endS}s) while other channels continued moving`,
        });
      } else {
        defects.push({
          type: "channel_stall",
          severity: "error",
          scope: "channel",
          channel: ch,
          fromFrame: run.fromFrame,
          toFrame: run.toFrame,
          frames: run.frames,
          startS: run.startS,
          endS: run.endS,
          durationS: run.durationS,
          weatherMasked: Boolean(plan?.air),
          detail: `Animated channel ${ch} stalled unexpectedly for ${run.frames}f (${run.startS}s-${run.endS}s) without a declared hold`,
        });
      }
    }
  }

  return {
    source: "pre_composite_environment",
    ok: defects.length === 0,
    sceneMotionClass: sceneStallRuns.length > 0 && intentionalHolds.length > 0 && defects.length === 0
      ? "moving_with_intentional_hold"
      : "moving",
    fps: safeFps,
    frames: totalFrames,
    durationS,
    minHoldS,
    minHoldFrames,
    animatedChannels,
    staticChannels,
    movingTransitions: combinedMovingTransitions,
    totalTransitions: totalFrames - 1,
    movingFraction: round4(combinedMovingTransitions / (totalFrames - 1)),
    channels: channelStats,
    defects,
    advisories,
    intentionalHolds,
    rawPlateCheck: rawByFrame.size ? inspectPlateRun(0, totalFrames - 1) : null,
  };
}

/**
 * Validate coherence of a persisted or cached `bluedraft.editorial.motionqa.v1` object,
 * including strict cross-verification between aggregate flags/counts and per-shot summaries.
 */
export function isValidCoherentMotionQa(mq, opts = null) {
  if (!mq || typeof mq !== "object" || Array.isArray(mq)) return false;
  if (mq.schema !== MOTION_QA_SCHEMA) return false;
  if (typeof mq.enabled !== "boolean" || typeof mq.ok !== "boolean") return false;
  if (!Array.isArray(mq.defects) || !Array.isArray(mq.advisories) || !Array.isArray(mq.intentionalHolds)) return false;
  if (!Array.isArray(mq.shots)) return false;
  if (!Number.isInteger(mq.defectCount) || mq.defectCount !== mq.defects.length) return false;
  if (!Number.isInteger(mq.advisoryCount) || mq.advisoryCount !== mq.advisories.length) return false;
  if (!Number.isInteger(mq.intentionalHoldCount) || mq.intentionalHoldCount !== mq.intentionalHolds.length) return false;
  if (!Number.isInteger(mq.shotsChecked) || mq.shotsChecked < 0) return false;
  if (opts) {
    if (opts.expectedVerifyMotion !== undefined && mq.enabled !== opts.expectedVerifyMotion) return false;
    if (opts.expectedShots !== undefined && mq.enabled && mq.shotsChecked !== opts.expectedShots) return false;
    if (opts.expectedMinHoldS !== undefined && mq.enabled && Math.abs(mq.minHoldS - opts.expectedMinHoldS) > 1e-6) {
      return false;
    }
  }
  if (mq.enabled) {
    if (mq.shotsChecked !== mq.shots.length) return false;
    let sumDefects = 0;
    let sumAdvisories = 0;
    let sumHolds = 0;
    const defectCountByShot = new Map();
    for (const d of mq.defects) {
      if (!d || typeof d !== "object" || typeof d.type !== "string" || !Number.isInteger(d.frame) || d.frame < 0) {
        return false;
      }
      if (typeof d.shotId === "string") {
        defectCountByShot.set(d.shotId, (defectCountByShot.get(d.shotId) || 0) + 1);
      }
    }
    for (const a of mq.advisories) {
      if (!a || typeof a !== "object" || typeof a.type !== "string" || !Number.isInteger(a.frame) || a.frame < 0) {
        return false;
      }
    }
    for (const h of mq.intentionalHolds) {
      if (!h || typeof h !== "object" || typeof h.type !== "string" || !Number.isInteger(h.frame) || h.frame < 0) {
        return false;
      }
    }
    for (const s of mq.shots) {
      if (!s || typeof s !== "object" || typeof s.id !== "string" || typeof s.ok !== "boolean") return false;
      if (!Number.isInteger(s.defectCount) || s.defectCount < 0) return false;
      if (!Number.isInteger(s.advisoryCount) || s.advisoryCount < 0) return false;
      if (!Number.isInteger(s.intentionalHoldCount) || s.intentionalHoldCount < 0) return false;
      if (s.ok !== (s.defectCount === 0)) return false;
      if ((defectCountByShot.get(s.id) || 0) !== s.defectCount) return false;
      sumDefects += s.defectCount;
      sumAdvisories += s.advisoryCount;
      sumHolds += s.intentionalHoldCount;
    }
    if (sumDefects !== mq.defectCount || sumAdvisories !== mq.advisoryCount || sumHolds !== mq.intentionalHoldCount) {
      return false;
    }
    if (mq.shots.some((s) => !s.ok) && mq.ok) return false;
  } else {
    if (mq.shotsChecked !== 0 || mq.shots.length !== 0 || mq.defectCount !== 0) return false;
  }
  if (mq.ok !== (mq.defects.length === 0)) return false;
  return true;
}

/**
 * Aggregate per-shot motion QA reports onto the global editorial timeline coordinates.
 */
export function aggregateTimelineMotionQa(shotEntries, { enabled = true, fps = 24, minHoldS = DEFAULT_MIN_HOLD_S } = {}) {
  if (!enabled) {
    return {
      schema: MOTION_QA_SCHEMA,
      enabled: false,
      reusedFromPicture: false,
      ok: true,
      minHoldS,
      shotsChecked: 0,
      defectCount: 0,
      advisoryCount: 0,
      intentionalHoldCount: 0,
      defects: [],
      advisories: [],
      intentionalHolds: [],
      shots: [],
      wallMs: 0,
    };
  }

  const defects = [];
  const advisories = [];
  const intentionalHolds = [];
  const shots = [];
  let frameOffset = 0;

  for (const entry of shotEntries || []) {
    const framesTotal = Number(entry.framesTotal ?? 0);
    const shotStartS = round6(Number.isFinite(entry.shotStartS) ? entry.shotStartS : frameOffset / Math.max(1, fps));
    const report = entry.motionQa;

    if (report && typeof report === "object") {
      const mapItem = (item) => ({
        ...item,
        shotId: entry.id,
        shotFrame: item.fromFrame,
        shotLastFrame: item.toFrame,
        shotStartS: item.startS,
        shotEndS: item.endS,
        frame: frameOffset + item.fromFrame,
        lastFrame: frameOffset + item.toFrame,
        time: round6(shotStartS + item.startS),
        end: round6(shotStartS + item.endS),
      });
      for (const d of report.defects || []) defects.push(mapItem(d));
      for (const a of report.advisories || []) advisories.push(mapItem(a));
      for (const h of report.intentionalHolds || []) intentionalHolds.push(mapItem(h));
      shots.push({
        id: entry.id,
        kind: entry.kind,
        source: report.source || "pre_composite_environment",
        sceneMotionClass: report.sceneMotionClass || "unknown",
        ok: Boolean(report.ok),
        framesTotal,
        movingFraction: report.movingFraction ?? null,
        animatedChannels: report.animatedChannels || [],
        defectCount: (report.defects || []).length,
        advisoryCount: (report.advisories || []).length,
        intentionalHoldCount: (report.intentionalHolds || []).length,
        rawPlateCheck: report.rawPlateCheck ?? null,
      });
    } else {
      shots.push({
        id: entry.id,
        kind: entry.kind,
        source: "pixel_filmqa_only",
        sceneMotionClass: entry.staticScene ? "static" : "untracked",
        ok: true,
        framesTotal,
        movingFraction: null,
        animatedChannels: [],
        defectCount: 0,
        advisoryCount: 0,
        intentionalHoldCount: 0,
        rawPlateCheck: null,
      });
    }
    frameOffset += framesTotal;
  }

  return {
    schema: MOTION_QA_SCHEMA,
    enabled: true,
    reusedFromPicture: false,
    ok: defects.length === 0,
    minHoldS,
    shotsChecked: shots.length,
    defectCount: defects.length,
    advisoryCount: advisories.length,
    intentionalHoldCount: intentionalHolds.length,
    defects,
    advisories,
    intentionalHolds,
    shots,
    wallMs: 0,
  };
}
