// Generic, reusable animation-action marker extraction and audio cue binding for BlueDraft Editorial.
// Derives cue timings from actual shot offsets, durations, frame rates, trims, keys, and rig actions,
// automatically re-timing cues on cuts/edits while preserving manual absolute cues untouched.
import { compileTravelProfile } from "./physics-motion.mjs";

const DEFAULT_RATE = 48000;
const MOVE_EPS = 1e-6;
const SAFE_MARKER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;

function round6(x) {
  return Math.round(x * 1e6) / 1e6;
}

function maxDiff(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return Infinity;
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > m) m = d;
  }
  return m;
}

function flattenPivots(pivots) {
  if (!pivots || typeof pivots !== "object") return [];
  const names = Object.keys(pivots).sort();
  const out = [];
  for (const n of names) {
    const p = pivots[n];
    if (Array.isArray(p?.translation)) out.push(...p.translation);
    if (Array.isArray(p?.rotation)) out.push(...p.rotation);
  }
  return out;
}

function detectActiveWindow(vectors, fps, durationS) {
  const n = vectors.length;
  if (n <= 1) return { active: false, startS: 0, endS: 0, durationS: 0, peakSpeedS: 0 };
  let firstMoveIdx = -1;
  let lastMoveIdx = -1;
  let maxStep = 0;
  let peakIdx = 0;
  for (let i = 1; i < n; i++) {
    const d = maxDiff(vectors[i], vectors[i - 1]);
    if (d > MOVE_EPS) {
      if (firstMoveIdx < 0) firstMoveIdx = i - 1;
      lastMoveIdx = i;
      if (d > maxStep) {
        maxStep = d;
        peakIdx = i;
      }
    }
  }
  if (firstMoveIdx < 0) {
    return { active: false, startS: 0, endS: 0, durationS: 0, peakSpeedS: 0 };
  }
  const startS = round6(firstMoveIdx / fps);
  // End of the last moving frame interval (capped to shot duration).
  const endS = round6(Math.min(durationS, (lastMoveIdx + 1) / fps));
  return {
    active: true,
    startS,
    endS,
    durationS: round6(Math.max(0, endS - startS)),
    peakSpeedS: round6(peakIdx / fps),
  };
}

function evalScalarKeys(keys, t) {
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

/**
 * Validate explicit shot-local custom markers (`shot.markers`).
 * Accepts either:
 *   - `[{ id, at_s, duration_s? }]`
 *   - `{ [id]: at_s | { at_s, duration_s? } }`
 */
export function normalizeShotCustomMarkers(rawMarkers, shotId) {
  if (rawMarkers === undefined || rawMarkers === null) return [];
  const entries = [];
  if (Array.isArray(rawMarkers)) {
    for (let i = 0; i < rawMarkers.length; i++) {
      const m = rawMarkers[i];
      if (!m || typeof m !== "object" || Array.isArray(m)) {
        throw Object.assign(Error(`shot ${shotId} markers[${i}] must be an object`), { status: 400 });
      }
      if (typeof m.id !== "string" || !SAFE_MARKER_NAME.test(m.id)) {
        throw Object.assign(Error(`shot ${shotId} markers[${i}] has invalid id ${JSON.stringify(m.id)}`), {
          status: 400,
        });
      }
      if (typeof m.at_s !== "number" || !Number.isFinite(m.at_s) || m.at_s < 0) {
        throw Object.assign(Error(`shot ${shotId} marker ${m.id} requires finite at_s >= 0`), { status: 400 });
      }
      const dur = m.duration_s === undefined ? 0 : m.duration_s;
      if (typeof dur !== "number" || !Number.isFinite(dur) || dur < 0) {
        throw Object.assign(Error(`shot ${shotId} marker ${m.id} requires finite duration_s >= 0`), { status: 400 });
      }
      entries.push({ id: m.id, atS: round6(m.at_s), durationS: round6(dur) });
    }
  } else if (typeof rawMarkers === "object") {
    for (const [id, val] of Object.entries(rawMarkers)) {
      if (!SAFE_MARKER_NAME.test(id)) {
        throw Object.assign(Error(`shot ${shotId} has invalid marker id ${JSON.stringify(id)}`), { status: 400 });
      }
      if (typeof val === "number") {
        if (!Number.isFinite(val) || val < 0) {
          throw Object.assign(Error(`shot ${shotId} marker ${id} requires finite time >= 0`), { status: 400 });
        }
        entries.push({ id, atS: round6(val), durationS: 0 });
      } else if (val && typeof val === "object" && !Array.isArray(val)) {
        if (typeof val.at_s !== "number" || !Number.isFinite(val.at_s) || val.at_s < 0) {
          throw Object.assign(Error(`shot ${shotId} marker ${id} requires finite at_s >= 0`), { status: 400 });
        }
        const dur = val.duration_s === undefined ? 0 : val.duration_s;
        if (typeof dur !== "number" || !Number.isFinite(dur) || dur < 0) {
          throw Object.assign(Error(`shot ${shotId} marker ${id} requires finite duration_s >= 0`), { status: 400 });
        }
        entries.push({ id, atS: round6(val.at_s), durationS: round6(dur) });
      } else {
        throw Object.assign(Error(`shot ${shotId} marker ${id} must be a number or { at_s, duration_s? }`), {
          status: 400,
        });
      }
    }
  } else {
    throw Object.assign(Error(`shot ${shotId} markers must be an array or object`), { status: 400 });
  }
  const seen = new Set();
  for (const e of entries) {
    if (seen.has(e.id)) {
      throw Object.assign(Error(`shot ${shotId} defines duplicate marker ${e.id}`), { status: 400 });
    }
    seen.add(e.id);
  }
  return entries;
}

/**
 * Extract shot-local animation action markers from an environment shot's plan and evaluated frames.
 * All times are in shot-local seconds [0..durationS], ready to be offset onto any timeline position.
 */
export function extractEnvironmentLocalMarkers(plan, evaluatedFrames = null) {
  const fps = Number(plan?.fps || 24);
  const frameCount = Array.isArray(evaluatedFrames) && evaluatedFrames.length > 0
    ? evaluatedFrames.length
    : Number(plan?.frames || 0);
  const durationS = frameCount > 0 ? round6(frameCount / fps) : 0;
  const local = [];

  const push = (suffix, localTimeS, localDurationS = 0, kind = "action", meta = null) => {
    if (!Number.isFinite(localTimeS)) return;
    local.push({
      suffix,
      localTimeS: round6(localTimeS),
      localDurationS: round6(Math.max(0, localDurationS)),
      kind,
      ...(meta ? { meta } : {}),
    });
  };

  // 1. Travel / vehicle actor animation markers (`travel.keys` or kinematic `travel.profile`)
  if (plan?.travel?.actor && ((Array.isArray(plan.travel.keys) && plan.travel.keys.length > 0) || plan.travel.profile)) {
    const actorId = plan.travel.actor;
    const keys = Array.isArray(plan.travel.keys) ? plan.travel.keys : null;
    const profile = plan.travel.profile ? compileTravelProfile(plan.travel.profile) : null;
    let win;
    if (Array.isArray(evaluatedFrames) && evaluatedFrames.length > 1) {
      const vecs = evaluatedFrames.map((f) => {
        const a = f?.actors?.[actorId];
        return a ? [...(a.translation || [0, 0, 0]), ...(a.rotation || [0, 0, 0, 1]), a.scale ?? 1] : [0];
      });
      win = detectActiveWindow(vecs, fps, durationS);
    } else if (keys) {
      const firstT = Math.max(0, keys[0][0]);
      const lastT = Math.min(durationS, keys[keys.length - 1][0]);
      const moved = keys.some((k) => Math.abs(k[1] - keys[0][1]) > MOVE_EPS);
      win = {
        active: moved,
        startS: round6(firstT),
        endS: round6(lastT),
        durationS: round6(Math.max(0, lastT - firstT)),
        peakSpeedS: round6((firstT + lastT) * 0.5),
      };
    } else if (profile) {
      const moved = Math.abs(profile.endStation - profile.startStation) > MOVE_EPS || profile.segments.some((s) => Math.abs(s.s1 - s.s0) > MOVE_EPS);
      win = {
        active: moved,
        startS: 0,
        endS: round6(Math.min(durationS, profile.totalDurationS)),
        durationS: round6(Math.min(durationS, profile.totalDurationS)),
        peakSpeedS: round6(Math.min(durationS, profile.totalDurationS) * 0.5),
      };
    }

    if (win?.active) {
      push("travel:start", win.startS, win.durationS, "travel_action", { actor: actorId, active: true });
      push("travel:end", win.endS, 0, "travel_action", { actor: actorId, active: true });
      push(`actor:${actorId}:start`, win.startS, win.durationS, "travel_action", { actor: actorId, active: true });
      push(`actor:${actorId}:end`, win.endS, 0, "travel_action", { actor: actorId, active: true });
      push("travel:peak_speed", win.peakSpeedS, 0, "travel_action", { actor: actorId });
      push(`actor:${actorId}:peak_speed`, win.peakSpeedS, 0, "travel_action", { actor: actorId });
    }
    if (keys) {
      for (let k = 0; k < keys.length; k++) {
        const kt = keys[k][0];
        if (kt <= durationS + 1e-6) {
          const nextDur = k + 1 < keys.length ? Math.max(0, Math.min(durationS, keys[k + 1][0]) - kt) : 0;
          push(`travel:key:${k}`, kt, nextDur, "keyframe", { actor: actorId, value: keys[k][1] });
          push(`actor:${actorId}:key:${k}`, kt, nextDur, "keyframe", { actor: actorId, value: keys[k][1] });
        }
      }
    }
    if (profile) {
      let emittedStop = false;
      let emittedLaunch = false;
      for (let k = 0; k < profile.segments.length; k++) {
        const seg = profile.segments[k];
        if (seg.t0 <= durationS + 1e-6) {
          const segDur = Math.max(0, Math.min(durationS, seg.t1) - seg.t0);
          push(`travel:seg:${k}`, seg.t0, segDur, "kinematic_segment", { actor: actorId, kind: seg.kind });
          push(`actor:${actorId}:seg:${k}`, seg.t0, segDur, "kinematic_segment", { actor: actorId, kind: seg.kind });
        }
        if (!emittedStop && seg.kind === "brake_to_stop" && seg.t1 <= durationS + 1e-6) {
          emittedStop = true;
          push("travel:stop", seg.t1, 0, "kinematic_stop", { actor: actorId });
          push(`actor:${actorId}:stop`, seg.t1, 0, "kinematic_stop", { actor: actorId });
        }
        if (!emittedLaunch && seg.kind === "accelerate" && Math.abs(seg.v0) <= 0.1 && seg.t0 <= durationS + 1e-6) {
          emittedLaunch = true;
          push("travel:launch", seg.t0, Math.max(0, Math.min(durationS, seg.t1) - seg.t0), "kinematic_launch", { actor: actorId });
          push(`actor:${actorId}:launch`, seg.t0, Math.max(0, Math.min(durationS, seg.t1) - seg.t0), "kinematic_launch", { actor: actorId });
        }
      }
    }
  }

  // 1b. Animated light_keys markers
  for (const [lightId, lKeys] of Object.entries(plan?.light_keys || {})) {
    if (!Array.isArray(lKeys) || !lKeys.length) continue;
    for (let k = 0; k < lKeys.length; k++) {
      const kt = lKeys[k][0];
      if (kt <= durationS + 1e-6) {
        const nextDur = k + 1 < lKeys.length ? Math.max(0, Math.min(durationS, lKeys[k + 1][0]) - kt) : 0;
        push(`light:${lightId}:key:${k}`, kt, nextDur, "light_keyframe", { light: lightId, value: lKeys[k][1] });
      }
    }
  }

  // 2. Rig / Clip animation markers (e.g. doors, gates, hatches, linkages — completely generic).
  // Inactive evaluated mechanisms abstain from emitting actionable :start/:end markers!
  for (const [clipId, keys] of Object.entries(plan?.clips || {})) {
    if (!Array.isArray(keys) || !keys.length) continue;
    let win;
    if (Array.isArray(evaluatedFrames) && evaluatedFrames.length > 1) {
      const vecs = evaluatedFrames.map((f) => flattenPivots(f?.actors?.[clipId]?.pivots));
      win = detectActiveWindow(vecs, fps, durationS);
    } else {
      const firstT = Math.max(0, keys[0][0]);
      const lastT = Math.min(durationS, keys[keys.length - 1][0]);
      const moved = keys.some((k) => Math.abs(k[1] - keys[0][1]) > MOVE_EPS);
      win = {
        active: moved,
        startS: round6(firstT),
        endS: round6(lastT),
        durationS: round6(Math.max(0, lastT - firstT)),
        peakSpeedS: round6((firstT + lastT) * 0.5),
      };
    }

    for (const prefix of [`clip:${clipId}`, `rig:${clipId}`]) {
      if (win.active) {
        push(`${prefix}:start`, win.startS, win.durationS, "rig_action", { clip: clipId, active: true });
        push(`${prefix}:end`, win.endS, 0, "rig_action", { clip: clipId, active: true });
        push(`${prefix}:peak_speed`, win.peakSpeedS, 0, "rig_action", { clip: clipId });
      }
      for (let k = 0; k < keys.length; k++) {
        const kt = keys[k][0];
        if (kt <= durationS + 1e-6) {
          const nextDur = k + 1 < keys.length ? Math.max(0, Math.min(durationS, keys[k + 1][0]) - kt) : 0;
          push(`${prefix}:key:${k}`, kt, nextDur, "keyframe", { clip: clipId, value: keys[k][1] });
        }
      }
    }

    // Threshold markers (e.g., when clip crosses >= 0.95 open or <= 0.05 closed while moving).
    if (win.active && frameCount > 1) {
      let openT = null;
      let closeT = null;
      let prevVal = evalScalarKeys(keys, 0);
      for (let i = 1; i < frameCount; i++) {
        const t = i / fps;
        const v = evalScalarKeys(keys, t);
        if (openT === null && prevVal < 0.95 && v >= 0.95) openT = t;
        if (closeT === null && prevVal > 0.05 && v <= 0.05) closeT = t;
        prevVal = v;
      }
      if (openT !== null) {
        push(`clip:${clipId}:open`, openT, 0, "rig_threshold", { clip: clipId });
        push(`rig:${clipId}:open`, openT, 0, "rig_threshold", { clip: clipId });
      }
      if (closeT !== null) {
        push(`clip:${clipId}:close`, closeT, 0, "rig_threshold", { clip: clipId });
        push(`rig:${clipId}:close`, closeT, 0, "rig_threshold", { clip: clipId });
      }
    }
  }

  // 3. Camera animation markers
  if (plan?.camera) {
    let win;
    if (Array.isArray(evaluatedFrames) && evaluatedFrames.length > 1) {
      const vecs = evaluatedFrames.map((f) => [...(f.eye || [0, 0, 0]), ...(f.target || [0, 0, 0]), f.fov ?? 45]);
      win = detectActiveWindow(vecs, fps, durationS);
    } else {
      const camKeys = plan.camera.keys || plan.camera.look || [];
      const firstT = camKeys.length ? Math.max(0, camKeys[0][0]) : 0;
      const lastT = camKeys.length ? Math.min(durationS, camKeys[camKeys.length - 1][0]) : durationS;
      win = { active: camKeys.length > 1, startS: round6(firstT), endS: round6(lastT), durationS: round6(Math.max(0, lastT - firstT)), peakSpeedS: round6((firstT + lastT) * 0.5) };
    }
    push("camera:start", win.startS, win.durationS, "camera_action", { active: win.active });
    push("camera:end", win.endS, 0, "camera_action", { active: win.active });
    const camKeys = plan.camera.keys || [];
    for (let k = 0; k < camKeys.length; k++) {
      const kt = camKeys[k][0];
      if (kt <= durationS + 1e-6) {
        const nextDur = k + 1 < camKeys.length ? Math.max(0, Math.min(durationS, camKeys[k + 1][0]) - kt) : 0;
        push(`camera:key:${k}`, kt, nextDur, "keyframe");
      }
    }
  }

  return local;
}

/**
 * Extract compact per-actor kinematic speed & longitudinal acceleration samples
 * `{ [actorId]: [[localTimeS, speedMps, accelMps2], ...] }` from evaluated environment frames
 * so movement-driven soundstage tracks (`drive_from`) can modulate pitch, load gain, and tone
 * directly from actual evaluated physical motion.
 */
export function extractEnvironmentKinematicSamples(plan, evaluatedFrames) {
  const fps = Number(plan?.fps || 24);
  const dt = 1 / Math.max(1, fps);
  const out = Object.create(null);
  if (!Array.isArray(evaluatedFrames) || evaluatedFrames.length < 2) return out;
  const actorIds = Object.keys(evaluatedFrames[0]?.actors || {});
  const profile = plan?.travel?.profile ? compileTravelProfile(plan.travel.profile) : null;
  const profileActor = profile ? plan.travel.actor : null;

  for (const id of actorIds) {
    if (id === profileActor && profile) {
      const samples = [];
      for (let i = 0; i < evaluatedFrames.length; i++) {
        const t = i / fps;
        const ev = profile.evaluate(t);
        samples.push([round6(t), round6(Math.abs(ev.v)), round6(ev.a)]);
      }
      out[id] = samples;
      continue;
    }
    const speeds = [0];
    for (let i = 1; i < evaluatedFrames.length; i++) {
      const a0 = evaluatedFrames[i - 1]?.actors?.[id]?.translation;
      const a1 = evaluatedFrames[i]?.actors?.[id]?.translation;
      if (a0 && a1) {
        speeds.push(Math.hypot(a1[0] - a0[0], a1[1] - a0[1], a1[2] - a0[2]) / dt);
      } else {
        speeds.push(0);
      }
    }
    if (speeds.length > 1) speeds[0] = speeds[1];
    const samples = [];
    for (let i = 0; i < evaluatedFrames.length; i++) {
      const t = i / fps;
      const accel = i > 0 ? (speeds[i] - speeds[i - 1]) / dt : 0;
      samples.push([round6(t), round6(speeds[i]), round6(accel)]);
    }
    out[id] = samples;
  }
  return out;
}

/**
 * Extract shot-local action markers from an evaluated `jolteon sequence` reel job (`camera_keys`).
 * Binds `rig:start` / `rig:end` to the actual first/last frame where `rig_time` advances
 * (abstaining cleanly if no rig animation advances, e.g. static turntable).
 */
export function extractReelLocalMarkers(jobSpec) {
  const keys = Array.isArray(jobSpec?.camera_keys) ? jobSpec.camera_keys : [];
  const fps = Number(jobSpec?.fps || 24);
  const frameCount = keys.length || Number(jobSpec?.frames || 0);
  const durationS = frameCount > 0 ? round6(frameCount / fps) : 0;
  const local = [];

  if (keys.length <= 1) return local;

  let firstAdvanceFrame = null;
  let lastAdvanceFrame = null;
  let clipName = null;
  let prevRigTime = null;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const rt = typeof k?.rig_time === "number" && Number.isFinite(k.rig_time) ? k.rig_time : null;
    if (rt !== null) {
      if (typeof k.rig_clip === "string" && k.rig_clip.trim()) clipName = k.rig_clip.trim();
      if (prevRigTime !== null && Math.abs(rt - prevRigTime) > MOVE_EPS) {
        const frameIdx = Number.isInteger(k.frame) ? k.frame : i;
        if (firstAdvanceFrame === null) firstAdvanceFrame = frameIdx;
        lastAdvanceFrame = frameIdx;
      }
      prevRigTime = rt;
    }
  }

  if (firstAdvanceFrame !== null) {
    const startS = round6(firstAdvanceFrame / fps);
    const endS = round6(Math.min(durationS, (lastAdvanceFrame + 1) / fps));
    const spanS = round6(Math.max(0, endS - startS));
    local.push({
      suffix: "rig:start",
      localTimeS: startS,
      localDurationS: spanS,
      kind: "rig_action",
      meta: { clip: clipName, active: true, firstFrame: firstAdvanceFrame, lastFrame: lastAdvanceFrame },
    });
    local.push({
      suffix: "rig:end",
      localTimeS: endS,
      localDurationS: 0,
      kind: "rig_action",
      meta: { clip: clipName, active: true },
    });
    if (clipName) {
      for (const prefix of [`clip:${clipName}`, `rig:${clipName}`]) {
        local.push({
          suffix: `${prefix}:start`,
          localTimeS: startS,
          localDurationS: spanS,
          kind: "rig_action",
          meta: { clip: clipName, active: true, firstFrame: firstAdvanceFrame, lastFrame: lastAdvanceFrame },
        });
        local.push({
          suffix: `${prefix}:end`,
          localTimeS: endS,
          localDurationS: 0,
          kind: "rig_action",
          meta: { clip: clipName, active: true },
        });
      }
    }
  }

  return local;
}

/**
 * Build the complete global marker registry for an editorial timeline from real shot offsets,
 * durations, frame rates, trims, keys, and rig actions.
 */
export function buildTimelineMarkerRegistry(timeline, shotEntries, timelineDurationS, picturePts = null) {
  const markers = new Map();
  const fps = Number(timeline?.fps || 24);
  const dur = round6(timelineDurationS);

  const register = (id, entry) => {
    markers.set(id, { id, ...entry });
  };

  register("timeline:start", {
    timeS: 0,
    durationS: dur,
    shotId: null,
    kind: "timeline",
    trimmed: false,
  });
  register("timeline:end", {
    timeS: dur,
    durationS: 0,
    shotId: null,
    kind: "timeline",
    trimmed: false,
  });

  const shotSpecById = new Map((timeline?.shots || []).map((s) => [s.id, s]));
  const totalFrames = (shotEntries || []).reduce((acc, s) => acc + Number(s.framesTotal || 0), 0);

  let frameCursor = 0;
  let timeCursor = 0;
  const shotSpans = [];
  const kinematics = new Map();

  for (let i = 0; i < (shotEntries || []).length; i++) {
    const s = shotEntries[i];
    const spec = shotSpecById.get(s.id) || {};
    const frames = Number(s.framesTotal ?? 0);
    const hasPts = Array.isArray(picturePts) && picturePts.length >= totalFrames && frames > 0;

    const shotStartS = hasPts
      ? round6(picturePts[frameCursor])
      : round6(Number.isFinite(s.shotStartS) ? s.shotStartS : timeCursor);
    const nextFrame = frameCursor + frames;
    const shotEndS = hasPts
      ? round6(nextFrame < picturePts.length ? picturePts[nextFrame] : dur)
      : round6(Math.min(dur, shotStartS + (Number.isFinite(s.duration) ? s.duration : frames / fps)));
    const shotDurationS = round6(Math.max(0, shotEndS - shotStartS));

    shotSpans.push({ id: s.id, index: i, startFrame: frameCursor, frames, startS: shotStartS, endS: shotEndS, durationS: shotDurationS });

    if (i > 0) {
      const prev = shotSpans[i - 1];
      register(`cut:${i}`, {
        timeS: shotStartS,
        durationS: 0,
        shotId: s.id,
        kind: "cut",
        trimmed: false,
        afterShot: prev.id,
        beforeShot: s.id,
      });
      register(`cut:${prev.id}->${s.id}`, {
        timeS: shotStartS,
        durationS: 0,
        shotId: s.id,
        kind: "cut",
        trimmed: false,
        afterShot: prev.id,
        beforeShot: s.id,
      });
    }

    register(`shot:${s.id}:start`, {
      timeS: shotStartS,
      durationS: shotDurationS,
      shotId: s.id,
      kind: "shot_boundary",
      trimmed: false,
    });
    register(`shot:${s.id}:mid`, {
      timeS: round6(shotStartS + shotDurationS * 0.5),
      durationS: 0,
      shotId: s.id,
      kind: "shot_boundary",
      trimmed: false,
    });
    register(`shot:${s.id}:end`, {
      timeS: shotEndS,
      durationS: 0,
      shotId: s.id,
      kind: "shot_boundary",
      trimmed: false,
    });

    // Shot-local action markers (from evaluated environment travel/clips OR evaluated reel camera_keys).
    // Never fabricate a fallback `rig:start` at shotStartS when evaluated action data is unavailable.
    const localActionMarkers = Array.isArray(s.actionMarkers) ? s.actionMarkers : [];
    for (const m of localActionMarkers) {
      const t = round6(shotStartS + m.localTimeS);
      const maxSpan = Math.max(0, shotEndS - t);
      register(`shot:${s.id}:${m.suffix}`, {
        timeS: round6(Math.min(shotEndS, Math.max(shotStartS, t))),
        durationS: round6(Math.min(maxSpan, m.localDurationS || 0)),
        shotId: s.id,
        kind: m.kind || "action",
        trimmed: false,
        ...(m.meta ? { meta: m.meta } : {}),
      });
    }

    // Explicit shot-local custom markers (`shot.markers`), enforced on strict half-open trim interval [in_s, out_s).
    const customMarkers = normalizeShotCustomMarkers(spec.markers, s.id);
    const trimIn = s.kind === "clip" && Number.isFinite(spec.in_s) ? spec.in_s : 0;
    const trimOut = s.kind === "clip" && Number.isFinite(spec.out_s) ? spec.out_s : null;
    const eps = 1e-9;

    for (const cm of customMarkers) {
      const clippedBefore = cm.atS < trimIn - eps;
      const clippedAfter =
        (trimOut !== null && cm.atS >= trimOut - eps) ||
        cm.atS - trimIn >= shotDurationS - eps;
      if (clippedBefore || clippedAfter) {
        register(`shot:${s.id}:marker:${cm.id}`, {
          timeS: null,
          durationS: 0,
          shotId: s.id,
          kind: "custom_marker",
          trimmed: true,
          sourceAtS: cm.atS,
          trimInS: trimIn,
          trimOutS: trimOut,
        });
      } else {
        const localT = Math.max(0, Math.min(shotDurationS, cm.atS - trimIn));
        const globalT = round6(shotStartS + localT);
        const remaining = Math.max(0, shotEndS - globalT);
        register(`shot:${s.id}:marker:${cm.id}`, {
          timeS: globalT,
          durationS: round6(Math.min(remaining, cm.durationS)),
          shotId: s.id,
          kind: "custom_marker",
          trimmed: false,
          sourceAtS: cm.atS,
        });
      }
    }

    if (s.kinematicSamples && typeof s.kinematicSamples === "object") {
      for (const [actorId, rows] of Object.entries(s.kinematicSamples)) {
        if (!Array.isArray(rows) || !rows.length) continue;
        let dest = kinematics.get(actorId);
        if (!dest) {
          dest = [];
          kinematics.set(actorId, dest);
        }
        for (const r of rows) {
          const gt = round6(Math.min(shotEndS, shotStartS + Number(r[0] || 0)));
          if (!dest.length || gt > dest[dest.length - 1][0] + 1e-5) {
            dest.push([gt, Number(r[1] || 0), Number(r[2] || 0)]);
          }
        }
      }
    }

    frameCursor = nextFrame;
    timeCursor = shotEndS;
  }

  return {
    fps,
    durationS: dur,
    shots: shotSpans,
    markers,
    kinematics,
    toJSON() {
      return [...markers.values()];
    },
  };
}

/**
 * Validate soundstage events structurally (including marker-binding syntax) before full rendering.
 */
export function validateSoundstageBindingsSyntax(scene) {
  if (!scene || typeof scene !== "object" || Array.isArray(scene)) return;
  if (!Array.isArray(scene.events)) return;
  for (let i = 0; i < scene.events.length; i++) {
    const ev = scene.events[i];
    if (!ev || typeof ev !== "object" || Array.isArray(ev)) continue;
    const tag = `audio.soundstage.events[${i}] (${ev.id || "unnamed"})`;
    const hasBind = ev.bind !== undefined;
    const hasMarker = ev.marker !== undefined;
    const hasBinding = hasBind || hasMarker;
    if (hasBind && hasMarker) {
      throw Object.assign(Error(`${tag} cannot specify both \`marker\` and \`bind\``), { status: 400 });
    }
    if (hasBinding && ev.at !== undefined) {
      throw Object.assign(Error(`${tag} cannot specify both manual \`at\` and marker binding`), { status: 400 });
    }
    if (!hasBinding && (ev.offset_s !== undefined || ev.end_marker !== undefined || ev.end_offset_s !== undefined)) {
      throw Object.assign(Error(`${tag} offset_s/end_marker require a \`marker\` or \`bind\` target`), {
        status: 400,
      });
    }
    if (hasBind) {
      if (!ev.bind || typeof ev.bind !== "object" || Array.isArray(ev.bind)) {
        throw Object.assign(Error(`${tag}.bind must be an object`), { status: 400 });
      }
      const allowedBindKeys = new Set(["marker", "offset_s", "end_marker", "end_offset_s", "clamp"]);
      for (const k of Object.keys(ev.bind)) {
        if (!allowedBindKeys.has(k)) {
          throw Object.assign(Error(`${tag}.bind has unknown key ${JSON.stringify(k)}`), { status: 400 });
        }
      }
      if (typeof ev.bind.marker !== "string" || !ev.bind.marker.trim()) {
        throw Object.assign(Error(`${tag}.bind.marker must be a non-empty string`), { status: 400 });
      }
      if (ev.bind.offset_s !== undefined && (typeof ev.bind.offset_s !== "number" || !Number.isFinite(ev.bind.offset_s))) {
        throw Object.assign(Error(`${tag}.bind.offset_s must be a finite number`), { status: 400 });
      }
      if (ev.bind.end_marker !== undefined && (typeof ev.bind.end_marker !== "string" || !ev.bind.end_marker.trim())) {
        throw Object.assign(Error(`${tag}.bind.end_marker must be a non-empty string`), { status: 400 });
      }
      if (
        ev.bind.end_offset_s !== undefined &&
        (typeof ev.bind.end_offset_s !== "number" || !Number.isFinite(ev.bind.end_offset_s))
      ) {
        throw Object.assign(Error(`${tag}.bind.end_offset_s must be a finite number`), { status: 400 });
      }
      if (ev.bind.clamp !== undefined && typeof ev.bind.clamp !== "boolean") {
        throw Object.assign(Error(`${tag}.bind.clamp must be a boolean`), { status: 400 });
      }
    }
    if (hasMarker) {
      if (typeof ev.marker !== "string" || !ev.marker.trim()) {
        throw Object.assign(Error(`${tag}.marker must be a non-empty string`), { status: 400 });
      }
      if (ev.offset_s !== undefined && (typeof ev.offset_s !== "number" || !Number.isFinite(ev.offset_s))) {
        throw Object.assign(Error(`${tag}.offset_s must be a finite number`), { status: 400 });
      }
      if (ev.end_marker !== undefined && (typeof ev.end_marker !== "string" || !ev.end_marker.trim())) {
        throw Object.assign(Error(`${tag}.end_marker must be a non-empty string`), { status: 400 });
      }
      if (ev.end_offset_s !== undefined && (typeof ev.end_offset_s !== "number" || !Number.isFinite(ev.end_offset_s))) {
        throw Object.assign(Error(`${tag}.end_offset_s must be a finite number`), { status: 400 });
      }
      if (ev.clamp !== undefined && typeof ev.clamp !== "boolean") {
        throw Object.assign(Error(`${tag}.clamp must be a boolean`), { status: 400 });
      }
    }
    if (ev.position_track !== undefined) {
      if (!Array.isArray(ev.position_track) || ev.position_track.length === 0) {
        throw Object.assign(Error(`${tag}.position_track must be a non-empty array`), { status: 400 });
      }
      if (ev.position !== undefined) {
        throw Object.assign(Error(`${tag} cannot specify both \`position\` and \`position_track\``), { status: 400 });
      }
      for (let p = 0; p < ev.position_track.length; p++) {
        const pt = ev.position_track[p];
        if (
          !pt ||
          typeof pt !== "object" ||
          typeof pt.marker !== "string" ||
          !pt.marker.trim() ||
          !Array.isArray(pt.xyz) ||
          pt.xyz.length !== 3 ||
          !pt.xyz.every((n) => typeof n === "number" && Number.isFinite(n))
        ) {
          throw Object.assign(Error(`${tag}.position_track[${p}] requires { marker, offset_s?, xyz: [x,y,z] }`), {
            status: 400,
          });
        }
        if (pt.offset_s !== undefined && (typeof pt.offset_s !== "number" || !Number.isFinite(pt.offset_s))) {
          throw Object.assign(Error(`${tag}.position_track[${p}].offset_s must be finite`), { status: 400 });
        }
      }
    }
    for (const trackField of ["gain_track_markers", "lowpass_track_markers", "pitch_track_markers"]) {
      if (ev[trackField] !== undefined) {
        if (!Array.isArray(ev[trackField]) || ev[trackField].length === 0) {
          throw Object.assign(Error(`${tag}.${trackField} must be a non-empty array`), { status: 400 });
        }
        for (let p = 0; p < ev[trackField].length; p++) {
          const pt = ev[trackField][p];
          if (
            !pt ||
            typeof pt !== "object" ||
            typeof pt.marker !== "string" ||
            !pt.marker.trim() ||
            typeof pt.value !== "number" ||
            !Number.isFinite(pt.value)
          ) {
            throw Object.assign(Error(`${tag}.${trackField}[${p}] requires { marker, offset_s?, value }`), {
              status: 400,
            });
          }
          if (pt.offset_s !== undefined && (typeof pt.offset_s !== "number" || !Number.isFinite(pt.offset_s))) {
            throw Object.assign(Error(`${tag}.${trackField}[${p}].offset_s must be finite`), { status: 400 });
          }
        }
      }
    }
    if (ev.drive_from !== undefined) {
      if (!ev.drive_from || typeof ev.drive_from !== "object" || Array.isArray(ev.drive_from)) {
        throw Object.assign(Error(`${tag}.drive_from must be an object`), { status: 400 });
      }
      if (typeof ev.drive_from.actor !== "string" || !ev.drive_from.actor.trim()) {
        throw Object.assign(Error(`${tag}.drive_from.actor must be a non-empty string`), { status: 400 });
      }
    }
  }
}

function lookupMarkerStrict(registry, markerId, contextLabel) {
  const rec = registry.markers.get(markerId);
  if (!rec) {
    const sample = [...registry.markers.keys()].slice(0, 12).join(", ");
    throw Object.assign(
      Error(`${contextLabel}: unknown audio marker ${JSON.stringify(markerId)} (available include: ${sample})`),
      { status: 400 },
    );
  }
  if (rec.trimmed) {
    throw Object.assign(
      Error(
        `${contextLabel}: audio marker ${JSON.stringify(markerId)} was trimmed out of shot ${rec.shotId} (source ${rec.sourceAtS}s outside [${rec.trimInS}s, ${rec.trimOutS ?? "end"}s])`,
      ),
      { status: 400 },
    );
  }
  return rec;
}

/**
 * Resolve all marker-bound audio events in a `bluedraft.soundstage.v1` scene against the
 * timeline's actual marker registry, returning a clean scene accepted by `parseScene()` +
 * a detailed cue-binding receipt for QA and reporting.
 */
export function resolveSoundstageWithMarkers(rawScene, registry, timelineDurationS, { rate = DEFAULT_RATE } = {}) {
  validateSoundstageBindingsSyntax(rawScene);
  const scene = structuredClone(rawScene);
  const dur = Number(timelineDurationS);
  const maxAt = Math.max(0, dur - 1 / rate);
  const bindings = [];
  const cleanEvents = [];

  for (let i = 0; i < (scene.events || []).length; i++) {
    const ev = scene.events[i];
    const tag = `soundstage event ${ev.id || `#${i}`}`;
    const hasBind = ev.bind !== undefined || ev.marker !== undefined;

    let cleanPosition = ev.position;
    let resolvedTrack = null;
    if (ev.position_track !== undefined) {
      const pts = ev.position_track.map((pt, pIdx) => {
        const rec = lookupMarkerStrict(registry, pt.marker.trim(), `${tag}.position_track[${pIdx}]`);
        const t = round6(Math.max(0, Math.min(dur, rec.timeS + Number(pt.offset_s ?? 0))));
        return [t, pt.xyz[0], pt.xyz[1], pt.xyz[2]];
      });
      cleanPosition = pts;
      resolvedTrack = ev.position_track.map((pt, pIdx) => ({
        marker: pt.marker.trim(),
        offsetS: Number(pt.offset_s ?? 0),
        resolvedAtS: pts[pIdx][0],
        xyz: pt.xyz,
      }));
    }

    // Resolve optional marker-bound scalar envelopes & movement-driven `drive_from` tracks!
    const resolveScalarMarkerTrack = (entries, fieldName) => {
      const pts = entries.map((pt, pIdx) => {
        const rec = lookupMarkerStrict(registry, pt.marker.trim(), `${tag}.${fieldName}[${pIdx}]`);
        const t = round6(Math.max(0, Math.min(dur, rec.timeS + Number(pt.offset_s ?? 0))));
        return [t, pt.value];
      });
      pts.sort((a, b) => a[0] - b[0]);
      // Deduplicate identical timestamps keeping latest authored key
      const dedup = [];
      for (const p of pts) {
        if (dedup.length && Math.abs(p[0] - dedup[dedup.length - 1][0]) < 1 / rate) {
          dedup[dedup.length - 1] = p;
        } else {
          dedup.push(p);
        }
      }
      return dedup;
    };

    let cleanGainTrack = ev.gain_track;
    let cleanLowpassTrack = ev.lowpass_track;
    let cleanPitchTrack = ev.pitch_track;
    if (ev.gain_track_markers !== undefined) {
      cleanGainTrack = resolveScalarMarkerTrack(ev.gain_track_markers, "gain_track_markers");
    }
    if (ev.lowpass_track_markers !== undefined) {
      cleanLowpassTrack = resolveScalarMarkerTrack(ev.lowpass_track_markers, "lowpass_track_markers");
    }
    if (ev.pitch_track_markers !== undefined) {
      cleanPitchTrack = resolveScalarMarkerTrack(ev.pitch_track_markers, "pitch_track_markers");
    }

    let driveReceipt = null;
    if (ev.drive_from !== undefined) {
      const df = ev.drive_from;
      const actorId = df.actor.trim();
      const samples = registry.kinematics?.get(actorId);
      if (!samples || samples.length === 0) {
        throw Object.assign(
          Error(`${tag}.drive_from: no evaluated kinematic motion samples available for actor ${JSON.stringify(actorId)}`),
          { status: 400 },
        );
      }
      const speedRef = Math.max(0.5, Number(df.speed_ref ?? 8.0));
      const pitchIdle = Number(df.pitch_idle ?? 0.72);
      const pitchMax = Number(df.pitch_max ?? 1.28);
      const loadPitch = Number(df.load_pitch ?? 0.14);
      const gainIdleDb = Number(df.gain_idle_db ?? -7.0);
      const gainMaxDb = Number(df.gain_max_db ?? 2.0);
      const loadGainDb = Number(df.load_gain_db ?? 3.0);
      const lpIdleHz = df.lowpass_idle_hz !== undefined ? Number(df.lowpass_idle_hz) : null;
      const lpMaxHz = df.lowpass_max_hz !== undefined ? Number(df.lowpass_max_hz) : null;
      const stride = Math.max(1, Number(df.stride ?? 2));

      const pPts = [];
      const gPts = [];
      const lpPts = lpIdleHz !== null && lpMaxHz !== null ? [] : null;
      for (let sIdx = 0; sIdx < samples.length; sIdx += stride) {
        const [t, speed, accel] = samples[sIdx];
        const u = Math.max(0, Math.min(1, speed / speedRef));
        // Positive acceleration adds engine load; braking eases load slightly without dropping below idle
        const load = Math.max(-0.35, Math.min(1.0, accel / 3.5));
        const pVal = Math.max(0.3, Math.min(3.5, pitchIdle + (pitchMax - pitchIdle) * u + loadPitch * Math.max(0, load)));
        const gVal = Math.max(-60, Math.min(18, gainIdleDb + (gainMaxDb - gainIdleDb) * u + loadGainDb * load));
        pPts.push([t, round6(pVal)]);
        gPts.push([t, round6(gVal)]);
        if (lpPts) {
          const lpVal = Math.max(80, Math.min(20000, lpIdleHz + (lpMaxHz - lpIdleHz) * Math.max(u, Math.max(0, load) * 0.7)));
          lpPts.push([t, round6(lpVal)]);
        }
      }
      // Always include the final sample timestamp for clean end-of-clip continuity
      const lastS = samples[samples.length - 1];
      if (!pPts.length || lastS[0] > pPts[pPts.length - 1][0] + 1 / rate) {
        const [t, speed, accel] = lastS;
        const u = Math.max(0, Math.min(1, speed / speedRef));
        const load = Math.max(-0.35, Math.min(1.0, accel / 3.5));
        pPts.push([t, round6(Math.max(0.3, Math.min(3.5, pitchIdle + (pitchMax - pitchIdle) * u + loadPitch * Math.max(0, load))))]);
        gPts.push([t, round6(Math.max(-60, Math.min(18, gainIdleDb + (gainMaxDb - gainIdleDb) * u + loadGainDb * load)))]);
        if (lpPts) {
          lpPts.push([t, round6(Math.max(80, Math.min(20000, lpIdleHz + (lpMaxHz - lpIdleHz) * Math.max(u, Math.max(0, load) * 0.7))))]);
        }
      }
      if (!cleanPitchTrack) cleanPitchTrack = pPts;
      if (!cleanGainTrack) cleanGainTrack = gPts;
      if (!cleanLowpassTrack && lpPts) cleanLowpassTrack = lpPts;
      driveReceipt = { actor: actorId, samples: pPts.length };
    }

    const extraTracks = {
      ...(cleanGainTrack !== undefined ? { gain_track: cleanGainTrack } : {}),
      ...(cleanLowpassTrack !== undefined ? { lowpass_track: cleanLowpassTrack } : {}),
      ...(cleanPitchTrack !== undefined ? { pitch_track: cleanPitchTrack } : {}),
    };

    if (!hasBind) {
      // Preserve manual absolute cue verbatim!
      const {
        bind: _b,
        marker: _m,
        offset_s: _o,
        end_marker: _em,
        end_offset_s: _eo,
        clamp: _cl,
        position_track: _pt,
        gain_track_markers: _gm,
        lowpass_track_markers: _lm,
        pitch_track_markers: _pm,
        drive_from: _df,
        ...rest
      } = ev;
      cleanEvents.push({ ...rest, ...extraTracks, position: cleanPosition });
      bindings.push({
        id: ev.id,
        voice: ev.voice,
        mode: "manual",
        marker: null,
        endMarker: null,
        offsetS: 0,
        shotId: null,
        resolvedAtS: ev.at,
        resolvedDurationS: ev.duration,
        ...(resolvedTrack ? { positionTrack: resolvedTrack } : {}),
        ...(driveReceipt ? { driveFrom: driveReceipt } : {}),
      });
      continue;
    }

    const spec = ev.bind
      ? {
          marker: ev.bind.marker.trim(),
          offsetS: Number(ev.bind.offset_s ?? 0),
          endMarker: ev.bind.end_marker ? ev.bind.end_marker.trim() : null,
          endOffsetS: Number(ev.bind.end_offset_s ?? 0),
          clamp: Boolean(ev.bind.clamp),
        }
      : {
          marker: ev.marker.trim(),
          offsetS: Number(ev.offset_s ?? 0),
          endMarker: ev.end_marker ? ev.end_marker.trim() : null,
          endOffsetS: Number(ev.end_offset_s ?? 0),
          clamp: Boolean(ev.clamp),
        };

    const startRec = lookupMarkerStrict(registry, spec.marker, tag);
    let resolvedAt = round6(startRec.timeS + spec.offsetS);
    if (spec.clamp) {
      resolvedAt = round6(Math.max(0, Math.min(maxAt, resolvedAt)));
    }
    if (!Number.isFinite(resolvedAt) || resolvedAt < 0 || resolvedAt > maxAt + 1e-8) {
      throw Object.assign(
        Error(`${tag}: resolved start time ${resolvedAt}s (from marker ${spec.marker}) falls outside [0, ${round6(maxAt)}s]`),
        { status: 400 },
      );
    }
    resolvedAt = Math.min(maxAt, Math.max(0, resolvedAt));

    let resolvedDur;
    let durationMode = "explicit";
    if (spec.endMarker) {
      const endRec = lookupMarkerStrict(registry, spec.endMarker, `${tag} end_marker`);
      const endTime = round6(endRec.timeS + spec.endOffsetS);
      resolvedDur = round6(endTime - resolvedAt);
      durationMode = "end_marker";
    } else if (ev.duration === undefined || ev.duration === "auto" || ev.duration === "marker") {
      if (!(startRec.durationS > 0.002)) {
        throw Object.assign(
          Error(
            `${tag}: marker ${spec.marker} is instantaneous (duration 0s); specify numeric \`duration\` or \`end_marker\``,
          ),
          { status: 400 },
        );
      }
      resolvedDur = round6(startRec.durationS - Math.max(0, spec.offsetS));
      durationMode = "marker_span";
    } else if (typeof ev.duration === "number" && Number.isFinite(ev.duration)) {
      resolvedDur = round6(ev.duration);
    } else {
      throw Object.assign(Error(`${tag}: invalid duration ${JSON.stringify(ev.duration)}`), { status: 400 });
    }

    const availableDur = round6(dur - resolvedAt);
    if (resolvedDur > availableDur) {
      if (spec.clamp || (durationMode !== "explicit" && resolvedDur - availableDur <= 1 / Math.max(1, registry.fps) + 1e-5)) {
        resolvedDur = round6(Math.max(0, availableDur - 1e-6));
      } else {
        throw Object.assign(
          Error(
            `${tag}: resolved end ${round6(resolvedAt + resolvedDur)}s exceeds timeline duration ${dur}s (set bind.clamp=true or shorten duration)`,
          ),
          { status: 400 },
        );
      }
    }
    if (!Number.isFinite(resolvedDur) || resolvedDur < 0.002) {
      throw Object.assign(
        Error(`${tag}: resolved duration ${resolvedDur}s is too short (minimum 0.002s)`),
        { status: 400 },
      );
    }

    const {
      bind: _b,
      marker: _m,
      offset_s: _o,
      end_marker: _em,
      end_offset_s: _eo,
      clamp: _cl,
      position_track: _pt,
      gain_track_markers: _gm,
      lowpass_track_markers: _lm,
      pitch_track_markers: _pm,
      drive_from: _df,
      ...rest
    } = ev;
    cleanEvents.push({
      ...rest,
      ...extraTracks,
      at: resolvedAt,
      duration: resolvedDur,
      position: cleanPosition,
    });
    bindings.push({
      id: ev.id,
      voice: ev.voice,
      mode: "marker",
      marker: spec.marker,
      endMarker: spec.endMarker,
      offsetS: spec.offsetS,
      endOffsetS: spec.endMarker ? spec.endOffsetS : 0,
      durationMode,
      shotId: startRec.shotId,
      markerTimeS: startRec.timeS,
      resolvedAtS: resolvedAt,
      resolvedDurationS: resolvedDur,
      resolvedEndS: round6(resolvedAt + resolvedDur),
      ...(resolvedTrack ? { positionTrack: resolvedTrack } : {}),
    });
  }

  scene.events = cleanEvents;
  return {
    scene,
    bindings,
    markerCount: registry.markers.size,
    boundEventCount: bindings.filter((b) => b.mode === "marker").length,
    manualEventCount: bindings.filter((b) => b.mode === "manual").length,
    markers: registry.toJSON(),
  };
}
