// Generic, domain-agnostic continuity planning and cross-shot validation for BlueDraft Editorial.
// Contains ZERO shot-ID, scene, product, or asset-specific logic: validates physical state handoffs
// (actor travel, rig/clip progress, camera cut angles, weather, and clock progression) across shots.
import { compileTravelProfile } from "./physics-motion.mjs";

export const CONTINUITY_QA_SCHEMA = "bluedraft.editorial.continuityqa.v1";

function round4(x) {
  return Math.round(x * 1e4) / 1e4;
}

function round6(x) {
  return Math.round(x * 1e6) / 1e6;
}

function dist3(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 3 || b.length < 3) return 0;
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function normDir(eye, target) {
  if (!Array.isArray(eye) || !Array.isArray(target)) return [0, 0, -1];
  const dx = target[0] - eye[0];
  const dy = target[1] - eye[1];
  const dz = target[2] - eye[2];
  const len = Math.hypot(dx, dy, dz);
  return len > 1e-8 ? [dx / len, dy / len, dz / len] : [0, 0, -1];
}

function angleBetweenDeg(u, v) {
  const dot = Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1] + u[2] * v[2]));
  return (Math.acos(dot) * 180) / Math.PI;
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
 * Scale normalized [0..1] keyframe timestamps to a shot's actual visible duration in seconds.
 */
export function scaleKeysToDuration(keys, durationS) {
  if (!Array.isArray(keys)) return keys;
  return keys.map((row) => [round6(row[0] * durationS), ...row.slice(1)]);
}

/**
 * Reusable generic shot-sequence planner:
 * - Expands optional `time_unit: "normalized"` plans into exact shot-duration seconds (preventing accidental 1s holds).
 * - Chains continuous `clock_s` across consecutive shots sharing the same environment set when omitted.
 * - Computes exact frame counts and timeline offsets, validating an optional `targetDurationS`.
 */
export function planContinuousSequence(
  shots,
  { fps = 24, chainClock = true, startClockS = 0, targetDurationS = null } = {},
) {
  if (!Array.isArray(shots) || shots.length === 0) {
    throw Object.assign(Error("planContinuousSequence requires a non-empty shots array"), { status: 400 });
  }
  const plannedShots = [];
  const schedule = [];
  const clockBySet = new Map();
  let cursorFrame = 0;

  for (let i = 0; i < shots.length; i++) {
    const shot = structuredClone(shots[i]);
    if (shot.kind === "environment_shot" && shot.plan && typeof shot.plan === "object") {
      const plan = shot.plan;
      const shotFps = Number(plan.fps ?? fps);
      const frames = Number(plan.frames);
      const durationS = frames / shotFps;
      if (plan.time_unit === "normalized") {
        // Map normalized [0..1] across full shot span [0..durationS] (so last frame moves right up to cut!).
        const span = durationS;
        if (plan.travel?.keys) plan.travel.keys = scaleKeysToDuration(plan.travel.keys, span);
        if (plan.clips && typeof plan.clips === "object") {
          for (const [clipId, keys] of Object.entries(plan.clips)) {
            plan.clips[clipId] = scaleKeysToDuration(keys, span);
          }
        }
        if (plan.camera?.keys) plan.camera.keys = scaleKeysToDuration(plan.camera.keys, span);
        if (plan.camera?.offsets) plan.camera.offsets = scaleKeysToDuration(plan.camera.offsets, span);
        if (plan.camera?.look) plan.camera.look = scaleKeysToDuration(plan.camera.look, span);
        delete plan.time_unit;
      }
      if (chainClock && typeof shot.set === "string") {
        const curClock = clockBySet.has(shot.set) ? clockBySet.get(shot.set) : startClockS;
        if (plan.clock_s === undefined) {
          plan.clock_s = round6(curClock);
        }
        clockBySet.set(shot.set, round6(plan.clock_s + durationS));
      }
      const startFrame = cursorFrame;
      cursorFrame += frames;
      schedule.push({
        id: shot.id,
        kind: shot.kind,
        startFrame,
        endFrame: cursorFrame - 1,
        frames,
        startS: round6(startFrame / fps),
        endS: round6(cursorFrame / fps),
        durationS: round6(durationS),
        clockStartS: plan.clock_s ?? 0,
      });
    } else {
      const frames = Number(shot.options?.frames ?? shot.spec?.frames ?? 0);
      const startFrame = cursorFrame;
      cursorFrame += frames;
      schedule.push({
        id: shot.id,
        kind: shot.kind,
        startFrame,
        endFrame: frames > 0 ? cursorFrame - 1 : startFrame,
        frames,
        startS: round6(startFrame / fps),
        endS: round6(cursorFrame / fps),
        durationS: round6(frames / fps),
      });
    }
    plannedShots.push(shot);
  }

  const totalDurationS = round6(cursorFrame / fps);
  if (targetDurationS !== null && Math.abs(totalDurationS - targetDurationS) > 0.5 / fps) {
    throw Object.assign(
      Error(`Planned sequence duration ${totalDurationS}s (${cursorFrame}f @ ${fps}fps) disagrees with target ${targetDurationS}s`),
      { status: 400 },
    );
  }

  return {
    fps,
    totalFrames: cursorFrame,
    totalDurationS,
    shots: plannedShots,
    schedule,
  };
}

/**
 * Extract a deterministic, cache-serializable continuity state summary for an environment shot.
 */
export function summarizeEnvironmentShotContinuity(plan, evaluatedFrames = null, setKey = null) {
  const fps = Number(plan?.fps || 24);
  const frameCount = Array.isArray(evaluatedFrames) && evaluatedFrames.length > 0
    ? evaluatedFrames.length
    : Number(plan?.frames || 0);
  const durationS = frameCount > 0 ? round6(frameCount / fps) : 0;
  const lastFrameTimeS = frameCount > 1 ? round6((frameCount - 1) / fps) : 0;

  let camera = null;
  if (Array.isArray(evaluatedFrames) && evaluatedFrames.length > 0) {
    const first = evaluatedFrames[0];
    const last = evaluatedFrames[evaluatedFrames.length - 1];
    camera = {
      startEye: first.eye,
      startTarget: first.target,
      startFov: first.fov,
      startDir: normDir(first.eye, first.target),
      endEye: last.eye,
      endTarget: last.target,
      endFov: last.fov,
      endDir: normDir(last.eye, last.target),
    };
  } else if (Array.isArray(plan?.camera?.keys) && plan.camera.keys.length > 0) {
    const k0 = plan.camera.keys[0];
    const k1 = plan.camera.keys[plan.camera.keys.length - 1];
    const startEye = k0.slice(1, 4);
    const startTarget = k0.slice(4, 7);
    const endEye = k1.slice(1, 4);
    const endTarget = k1.slice(4, 7);
    camera = {
      startEye,
      startTarget,
      startFov: k0[7],
      startDir: normDir(startEye, startTarget),
      endEye,
      endTarget,
      endFov: k1[7],
      endDir: normDir(endEye, endTarget),
    };
  }

  let travel = null;
  if (plan?.travel?.actor && Array.isArray(plan.travel.keys) && plan.travel.keys.length > 0) {
    const keys = plan.travel.keys;
    const startStation = evalScalarKeys(keys, 0);
    const endStation = evalScalarKeys(keys, lastFrameTimeS);
    const endCutStation = evalScalarKeys(keys, durationS);
    const vals = keys.map((k) => k[1]);
    travel = {
      actor: plan.travel.actor,
      startStation: round4(startStation),
      endStation: round4(endStation),
      endCutStation: round4(endCutStation),
      deltaStation: round4(endStation - startStation),
      minStation: round4(Math.min(...vals)),
      maxStation: round4(Math.max(...vals)),
      lastKeyTimeS: round6(Math.max(...keys.map((k) => k[0]))),
    };
  } else if (plan?.travel?.actor && plan.travel.profile) {
    const prof = compileTravelProfile(plan.travel.profile);
    const e0 = prof.evaluate(0);
    const eLast = prof.evaluate(lastFrameTimeS);
    const eCut = prof.evaluate(durationS);
    const stations = [e0.s, eLast.s, eCut.s, ...prof.segments.flatMap((s) => [s.s0, s.s1])];
    travel = {
      actor: plan.travel.actor,
      startStation: round4(e0.s),
      endStation: round4(eLast.s),
      endCutStation: round4(eCut.s),
      deltaStation: round4(eLast.s - e0.s),
      minStation: round4(Math.min(...stations)),
      maxStation: round4(Math.max(...stations)),
      lastKeyTimeS: round6(prof.totalDurationS),
      startSpeedMps: round4(e0.v),
      endSpeedMps: round4(eLast.v),
    };
  }

  const clips = {};
  for (const [clipId, keys] of Object.entries(plan?.clips || {})) {
    if (!Array.isArray(keys) || !keys.length) continue;
    const startValue = evalScalarKeys(keys, 0);
    const endValue = evalScalarKeys(keys, lastFrameTimeS);
    const endCutValue = evalScalarKeys(keys, durationS);
    clips[clipId] = {
      startValue: round4(startValue),
      endValue: round4(endValue),
      endCutValue: round4(endCutValue),
      deltaValue: round4(endValue - startValue),
      lastKeyTimeS: round6(Math.max(...keys.map((k) => k[0]))),
    };
  }

  const clockStartS = Array.isArray(evaluatedFrames) && evaluatedFrames.length > 0
    ? round6(evaluatedFrames[0].clock_s)
    : Number.isFinite(plan?.clock_s)
      ? round6(plan.clock_s)
      : null;
  const clockEndS = clockStartS !== null ? round6(clockStartS + durationS) : null;

  return {
    setKey: setKey || null,
    fps,
    frames: frameCount,
    durationS,
    lastFrameTimeS,
    clockStartS,
    clockEndS,
    explicitClock: plan?.clock_s !== undefined,
    weather: plan?.weather ? structuredClone(plan.weather) : null,
    camera,
    travel,
    clips,
  };
}

/**
 * Validate cross-shot continuity across an ordered list of shot entries.
 * Purely generic: compares evaluated physical states across consecutive shots without
 * any hardcoded shot IDs, scene names, products, or asset identifiers.
 */
export function validateEditorialContinuity(shotEntries, options = {}) {
  const {
    enabled = true,
    maxStationGapM = 6.0,
    maxClipGap = 0.15,
    minCameraAngleDeg = 10,
    minCameraMoveM = 0.5,
    minFovDelta = 4,
    maxWeatherStep = 0.35,
  } = options;

  if (!enabled) {
    return {
      schema: CONTINUITY_QA_SCHEMA,
      enabled: false,
      ok: true,
      shotsChecked: 0,
      transitionsChecked: 0,
      sameSetTransitions: 0,
      defectCount: 0,
      advisoryCount: 0,
      defects: [],
      advisories: [],
      transitions: [],
    };
  }

  const defects = [];
  const advisories = [];
  const transitions = [];
  let sameSetTransitions = 0;

  for (let i = 0; i < (shotEntries || []).length - 1; i++) {
    const a = shotEntries[i];
    const b = shotEntries[i + 1];
    const stateA = a.continuityState || null;
    const stateB = b.continuityState || null;
    const optsB = b.continuity || {};
    const timeSkip = Boolean(optsB.time_skip || optsB.allow_jump);
    const matchCut = Boolean(optsB.match_cut);

    const sameSet = Boolean(stateA?.setKey && stateB?.setKey && stateA.setKey === stateB.setKey);
    const tr = {
      index: i,
      fromShot: a.id,
      toShot: b.id,
      sameSet,
      timeSkip,
      matchCut,
      travel: null,
      clips: {},
      camera: null,
      weatherDelta: null,
      clockGapS: null,
      issues: [],
    };

    if (!sameSet) {
      tr.worldTransition = {
        fromKind: a.kind,
        toKind: b.kind,
        fromSetKey: stateA?.setKey || null,
        toSetKey: stateB?.setKey || null,
      };
      transitions.push(tr);
      continue;
    }

    sameSetTransitions++;

    // 1. Travel continuity for shared driven actor
    if (stateA.travel && stateB.travel && stateA.travel.actor === stateB.travel.actor) {
      const actor = stateA.travel.actor;
      const endA = stateA.travel.endCutStation ?? stateA.travel.endStation;
      const startB = stateB.travel.startStation;
      const gapM = round4(startB - endA);
      const absGapM = round4(Math.abs(gapM));
      const sameDirForward = stateA.travel.deltaStation > 0.05 && stateB.travel.deltaStation > 0.05;
      const sameDirReverse = stateA.travel.deltaStation < -0.05 && stateB.travel.deltaStation < -0.05;
      tr.travel = { actor, endA, startB, gapM, absGapM };

      if (!timeSkip) {
        if ((sameDirForward && gapM < -0.75) || (sameDirReverse && gapM > 0.75)) {
          const item = {
            type: "travel_regression",
            severity: "error",
            fromShot: a.id,
            toShot: b.id,
            actor,
            endA,
            startB,
            gapM,
            detail: `Actor ${actor} regressed across cut ${a.id} -> ${b.id} (${endA}m -> ${startB}m, gap ${gapM}m)`,
          };
          defects.push(item);
          tr.issues.push(item.type);
        } else if (absGapM > maxStationGapM) {
          const item = {
            type: "travel_discontinuity",
            severity: "error",
            fromShot: a.id,
            toShot: b.id,
            actor,
            endA,
            startB,
            gapM,
            maxStationGapM,
            detail: `Actor ${actor} jumped ${absGapM}m across cut ${a.id} -> ${b.id} (${endA}m -> ${startB}m, limit ${maxStationGapM}m)`,
          };
          defects.push(item);
          tr.issues.push(item.type);
        }
      }
    }

    // 2. Rig / Clip progress continuity
    const sharedClips = Object.keys(stateA.clips || {}).filter((id) => stateB.clips && id in stateB.clips);
    for (const clipId of sharedClips.sort()) {
      const endA = stateA.clips[clipId].endCutValue ?? stateA.clips[clipId].endValue;
      const startB = stateB.clips[clipId].startValue;
      const gap = round4(startB - endA);
      const absGap = round4(Math.abs(gap));
      tr.clips[clipId] = { endA, startB, gap, absGap };
      if (!timeSkip && absGap > maxClipGap) {
        const item = {
          type: "clip_discontinuity",
          severity: "error",
          fromShot: a.id,
          toShot: b.id,
          clip: clipId,
          endA,
          startB,
          gap,
          maxClipGap,
          detail: `Rig clip ${clipId} jumped across cut ${a.id} -> ${b.id} (${endA} -> ${startB}, diff ${absGap} > ${maxClipGap})`,
        };
        defects.push(item);
        tr.issues.push(item.type);
      }
    }

    // 3. Camera cut grammar (jump-cut detection)
    if (stateA.camera && stateB.camera) {
      const eyeDistM = round4(dist3(stateA.camera.endEye, stateB.camera.startEye));
      const angleDeg = round4(angleBetweenDeg(stateA.camera.endDir, stateB.camera.startDir));
      const fovDelta = round4(Math.abs(stateB.camera.startFov - stateA.camera.endFov));
      tr.camera = { eyeDistM, angleDeg, fovDelta };
      if (!matchCut && eyeDistM < minCameraMoveM && angleDeg < minCameraAngleDeg && fovDelta < minFovDelta) {
        const item = {
          type: "potential_jump_cut",
          severity: "advisory",
          fromShot: a.id,
          toShot: b.id,
          eyeDistM,
          angleDeg,
          fovDelta,
          detail: `Camera barely changed across cut ${a.id} -> ${b.id} (move ${eyeDistM}m, angle ${angleDeg} deg, fov delta ${fovDelta})`,
        };
        advisories.push(item);
        tr.issues.push(item.type);
      }
    }

    // 4. Weather continuity
    if (stateA.weather && stateB.weather) {
      const deltas = {};
      for (const key of ["precipitation", "mist", "fog", "wind"]) {
        if (Number.isFinite(stateA.weather[key]) && Number.isFinite(stateB.weather[key])) {
          const d = round4(Math.abs(stateB.weather[key] - stateA.weather[key]));
          deltas[key] = d;
          if (!timeSkip && d > maxWeatherStep) {
            const item = {
              type: "weather_discontinuity",
              severity: "advisory",
              fromShot: a.id,
              toShot: b.id,
              parameter: key,
              fromValue: stateA.weather[key],
              toValue: stateB.weather[key],
              delta: d,
              detail: `Weather ${key} shifted abruptly across cut ${a.id} -> ${b.id} (${stateA.weather[key]} -> ${stateB.weather[key]})`,
            };
            advisories.push(item);
            tr.issues.push(item.type);
          }
        }
      }
      tr.weatherDelta = deltas;
    }

    // 5. Clock continuity
    if (stateA.explicitClock && stateB.explicitClock && stateA.clockEndS !== null && stateB.clockStartS !== null) {
      const clockGapS = round4(stateB.clockStartS - stateA.clockEndS);
      tr.clockGapS = clockGapS;
      if (!timeSkip && clockGapS < -0.05) {
        const item = {
          type: "clock_regression",
          severity: "advisory",
          fromShot: a.id,
          toShot: b.id,
          clockEndA: stateA.clockEndS,
          clockStartB: stateB.clockStartS,
          clockGapS,
          detail: `Environment clock regressed across cut ${a.id} -> ${b.id} (${stateA.clockEndS}s -> ${stateB.clockStartS}s)`,
        };
        advisories.push(item);
        tr.issues.push(item.type);
      }
    }

    transitions.push(tr);
  }

  return {
    schema: CONTINUITY_QA_SCHEMA,
    enabled: true,
    ok: defects.length === 0,
    shotsChecked: (shotEntries || []).length,
    transitionsChecked: transitions.length,
    sameSetTransitions,
    maxStationGapM,
    maxClipGap,
    defectCount: defects.length,
    advisoryCount: advisories.length,
    defects,
    advisories,
    transitions,
  };
}

const CONTINUITY_DEFECT_CODES = new Set(["travel_regression", "travel_discontinuity", "clip_discontinuity"]);

/**
 * Strictly validate coherence of a persisted or cached `bluedraft.editorial.continuityqa.v1` object.
 * Rejects tampered/contradictory summaries where `ok`, `defectCount`, `defects`, and per-transition
 * metrics/issues disagree.
 */
export function isValidCoherentContinuityQa(cq, opts = null) {
  if (!cq || typeof cq !== "object" || Array.isArray(cq)) return false;
  if (cq.schema !== CONTINUITY_QA_SCHEMA) return false;
  if (typeof cq.enabled !== "boolean" || typeof cq.ok !== "boolean") return false;
  if (!Array.isArray(cq.defects) || !Array.isArray(cq.advisories) || !Array.isArray(cq.transitions)) return false;
  if (!Number.isInteger(cq.defectCount) || cq.defectCount !== cq.defects.length) return false;
  if (!Number.isInteger(cq.advisoryCount) || cq.advisoryCount !== cq.advisories.length) return false;
  if (!Number.isInteger(cq.transitionsChecked) || cq.transitionsChecked !== cq.transitions.length) return false;
  if (!Number.isInteger(cq.shotsChecked) || cq.shotsChecked < 0) return false;
  if (opts) {
    if (opts.expectedVerifyContinuity !== undefined && cq.enabled !== opts.expectedVerifyContinuity) return false;
    if (opts.expectedShots !== undefined && cq.enabled && cq.shotsChecked !== opts.expectedShots) return false;
    if (opts.expectedTransitions !== undefined && cq.enabled && cq.transitionsChecked !== opts.expectedTransitions) {
      return false;
    }
  }
  if (cq.ok !== (cq.defects.length === 0)) return false;
  if (!cq.enabled) {
    return cq.defectCount === 0 && cq.transitionsChecked === 0 && cq.shotsChecked === 0;
  }

  const maxStationGapM =
    typeof opts?.maxStationGapM === "number" && Number.isFinite(opts.maxStationGapM)
      ? opts.maxStationGapM
      : typeof cq.maxStationGapM === "number" && Number.isFinite(cq.maxStationGapM)
        ? cq.maxStationGapM
        : 6.0;
  const maxClipGap =
    typeof opts?.maxClipGap === "number" && Number.isFinite(opts.maxClipGap)
      ? opts.maxClipGap
      : typeof cq.maxClipGap === "number" && Number.isFinite(cq.maxClipGap)
        ? cq.maxClipGap
        : 0.15;

  const defectKeys = new Set();
  for (const d of cq.defects) {
    if (!d || typeof d !== "object" || typeof d.type !== "string" || typeof d.fromShot !== "string" || typeof d.toShot !== "string") {
      return false;
    }
    defectKeys.add(`${d.fromShot}->${d.toShot}:${d.type}`);
  }

  let expectedSameSet = 0;
  for (const tr of cq.transitions) {
    if (!tr || typeof tr !== "object" || typeof tr.fromShot !== "string" || typeof tr.toShot !== "string") return false;
    if (tr.sameSet) expectedSameSet++;
    if (Array.isArray(tr.issues)) {
      for (const code of tr.issues) {
        if (CONTINUITY_DEFECT_CODES.has(code)) {
          if (!defectKeys.has(`${tr.fromShot}->${tr.toShot}:${code}`)) return false;
        }
      }
    }
    if (tr.sameSet && !tr.timeSkip) {
      if (tr.travel && typeof tr.travel.absGapM === "number" && tr.travel.absGapM > maxStationGapM) {
        const hasTravelDefect =
          defectKeys.has(`${tr.fromShot}->${tr.toShot}:travel_discontinuity`) ||
          defectKeys.has(`${tr.fromShot}->${tr.toShot}:travel_regression`);
        if (!hasTravelDefect) return false;
      }
      if (tr.clips && typeof tr.clips === "object") {
        for (const clipInfo of Object.values(tr.clips)) {
          if (clipInfo && typeof clipInfo.absGap === "number" && clipInfo.absGap > maxClipGap) {
            if (!defectKeys.has(`${tr.fromShot}->${tr.toShot}:clip_discontinuity`)) return false;
          }
        }
      }
    }
  }
  if (Number.isInteger(cq.sameSetTransitions) && cq.sameSetTransitions !== expectedSameSet) return false;
  return true;
}
