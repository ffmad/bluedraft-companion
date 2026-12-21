// Domain-agnostic evaluated actor-aware cinematography directing & continuity/framing QA
// for BlueDraft Companion. Opt-in via `plan.camera.direct` and `shot.direction` / `qa.verify_cinematography`.
// Zero hardcoding on actor, setting, asset, or story names.

const round6 = (x) => Math.round(x * 1e6) / 1e6;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function check(cond, msg) {
  if (!cond) throw Object.assign(Error(msg), { status: 400 });
}

function vSub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function vAdd(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function vScale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
function vDot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function vCross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function vLen(a) { return Math.hypot(a[0], a[1], a[2]); }
function vNorm(a) {
  const l = vLen(a);
  return l > 1e-10 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, -1];
}

function rotateVecByQuat(v, q) {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

function applyEase(u, ease = "smoothstep") {
  const t = clamp(u, 0, 1);
  if (ease === "linear") return t;
  if (ease === "cubic" || ease === "quintic") return t * t * t * (t * (t * 6 - 15) + 10);
  return t * t * (3 - 2 * t); // smoothstep
}

function sampleKeyTrack(keys, width, t, ease = "smoothstep") {
  if (!Array.isArray(keys) || keys.length === 0) return null;
  if (t <= keys[0][0]) return keys[0].slice(1, 1 + width);
  if (t >= keys[keys.length - 1][0]) return keys[keys.length - 1].slice(1, 1 + width);
  for (let i = 1; i < keys.length; i++) {
    if (keys[i][0] >= t) {
      const a = keys[i - 1];
      const b = keys[i];
      const rawU = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
      const f = applyEase(rawU, ease);
      const out = [];
      for (let j = 0; j < width; j++) out.push(a[j + 1] + (b[j + 1] - a[j + 1]) * f);
      return out;
    }
  }
  return keys[keys.length - 1].slice(1, 1 + width);
}

function validateKeyTrack(keys, width, label) {
  check(Array.isArray(keys) && keys.length > 0, `Missing ${label}`);
  let last = -1;
  for (const k of keys) {
    check(
      Array.isArray(k) && k.length === width + 1 && k.every(Number.isFinite) && k[0] >= 0 && k[0] > last,
      `Invalid or unordered ${label} keys`,
    );
    last = k[0];
  }
}

/**
 * Validate `plan.camera.direct` specification upfront before evaluating any frames.
 */
export function validateCameraDirectSpec(direct, knownActorIds = null) {
  check(direct && typeof direct === "object" && !Array.isArray(direct), "camera.direct must be an object");
  const mode = direct.mode || "track_from";
  check(["follow_offset", "track_from"].includes(mode), `Unsupported camera.direct.mode: ${mode}`);
  check(typeof direct.subject === "string" && direct.subject.trim().length > 0, "camera.direct.subject must be a non-empty actor id");
  if (knownActorIds && !knownActorIds.has(direct.subject)) {
    throw Object.assign(Error(`Unknown camera.direct.subject actor: ${direct.subject}`), { status: 400 });
  }
  const ease = direct.ease || "smoothstep";
  check(["linear", "smoothstep", "cubic", "quintic"].includes(ease), `Unsupported camera.direct.ease: ${ease}`);
  if (direct.damping_s !== undefined) {
    check(Number.isFinite(direct.damping_s) && direct.damping_s >= 0 && direct.damping_s <= 4, "camera.direct.damping_s must be in [0, 4]");
  }
  if (direct.lead_m !== undefined) {
    check(Number.isFinite(direct.lead_m) && Math.abs(direct.lead_m) <= 30, "camera.direct.lead_m must be finite in [-30, 30]");
  }
  if (direct.fov !== undefined) {
    check(Number.isFinite(direct.fov) && direct.fov > 5 && direct.fov < 140, "camera.direct.fov must be in (5, 140)");
  }
  if (direct.fov_keys !== undefined) {
    validateKeyTrack(direct.fov_keys, 1, "camera.direct.fov_keys");
    for (const k of direct.fov_keys) check(k[1] > 5 && k[1] < 140, "camera.direct.fov_keys values must be in (5, 140)");
  }
  if (mode === "follow_offset") {
    const space = direct.space || "local";
    check(["local", "world"].includes(space), `Unsupported camera.direct.space: ${space}`);
    if (direct.offset_keys !== undefined) {
      validateKeyTrack(direct.offset_keys, 3, "camera.direct.offset_keys");
    } else {
      check(Array.isArray(direct.offset) && direct.offset.length === 3 && direct.offset.every(Number.isFinite), "camera.direct follow_offset requires offset [x,y,z] or offset_keys");
    }
  } else {
    if (direct.eye_keys !== undefined) {
      validateKeyTrack(direct.eye_keys, 3, "camera.direct.eye_keys");
    } else {
      check(Array.isArray(direct.eye) && direct.eye.length === 3 && direct.eye.every(Number.isFinite), "camera.direct track_from requires eye [x,y,z] or eye_keys");
    }
  }
  if (direct.aim_offset !== undefined) {
    check(Array.isArray(direct.aim_offset) && direct.aim_offset.length === 3 && direct.aim_offset.every(Number.isFinite), "camera.direct.aim_offset must be [x,y,z]");
  }
  if (direct.aim_offset_keys !== undefined) {
    validateKeyTrack(direct.aim_offset_keys, 3, "camera.direct.aim_offset_keys");
  }
}

/**
 * Solve smooth, actor-aware camera `{ eye, target, fov }[]` across all frame timestamps
 * from evaluated actor poses `{ translation, rotation, scale }`.
 * Uses critically-damped spring / exponential follow when `damping_s > 0` so camera settles naturally
 * on starts and stops without robotic velocity kinks.
 */
export function solveDirectedCamera(direct, frameTimes, actorPoseByFrame) {
  validateCameraDirectSpec(direct);
  const mode = direct.mode || "track_from";
  const ease = direct.ease || "smoothstep";
  const space = direct.space || "local";
  const dampingS = Number(direct.damping_s ?? 0);
  const leadM = Number(direct.lead_m ?? 0);
  const n = frameTimes.length;
  if (n === 0) return [];

  // Estimate smooth actor velocity & forward direction at each frame
  const positions = actorPoseByFrame.map((p) => p?.translation || [0, 0, 0]);
  const rotations = actorPoseByFrame.map((p) => p?.rotation || [0, 0, 0, 1]);
  const velocities = [];
  for (let i = 0; i < n; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(n - 1, i + 1);
    const dt = frameTimes[i1] - frameTimes[i0];
    if (dt > 1e-9) {
      velocities.push(vScale(vSub(positions[i1], positions[i0]), 1 / dt));
    } else {
      velocities.push([0, 0, 0]);
    }
  }

  const rawSamples = [];
  for (let i = 0; i < n; i++) {
    const t = frameTimes[i];
    const pos = positions[i];
    const rot = rotations[i];
    const vel = velocities[i];
    const speed = vLen(vel);
    const fwdLocal = vNorm(rotateVecByQuat([0, 0, 1], rot));
    // Flatten heading to XZ plane for stable dolly framing
    const fwdFlat = vNorm([fwdLocal[0], 0, fwdLocal[2]]);
    const rightFlat = vNorm(vCross(fwdFlat, [0, 1, 0])); // +X relative to forward heading

    let eye;
    if (mode === "follow_offset") {
      const off = direct.offset_keys ? sampleKeyTrack(direct.offset_keys, 3, t, ease) : direct.offset;
      if (space === "local") {
        // off = [side (+right / -left of actor), height (+Y), ahead (+forward)]
        eye = [
          pos[0] + rightFlat[0] * off[0] + fwdFlat[0] * off[2],
          pos[1] + off[1],
          pos[2] + rightFlat[2] * off[0] + fwdFlat[2] * off[2],
        ];
      } else {
        eye = vAdd(pos, off);
      }
    } else {
      eye = direct.eye_keys ? sampleKeyTrack(direct.eye_keys, 3, t, ease) : [...direct.eye];
    }

    const aimOff = direct.aim_offset_keys
      ? sampleKeyTrack(direct.aim_offset_keys, 3, t, ease)
      : direct.aim_offset || [0, Number(direct.aim_height ?? 1.5), 0];

    // Lead space scales smoothly with speed (zero abrupt jump when subject comes to full stop!)
    const leadWeight = clamp(speed / 2.5, 0, 1);
    const leadDir = speed > 0.05 ? vNorm(vel) : fwdFlat;
    const leadVec = vScale(leadDir, leadM * leadWeight);
    const target = vAdd(vAdd(pos, aimOff), leadVec);

    const fov = direct.fov_keys ? sampleKeyTrack(direct.fov_keys, 1, t, ease)[0] : Number(direct.fov ?? 40);
    rawSamples.push({ eye, target, fov });
  }

  if (dampingS <= 1e-6 || n <= 1) return rawSamples;

  // Critically damped 2nd-order spring filter on eye and target for organic camera inertia.
  const omega = 2 / dampingS;
  const out = [{ eye: [...rawSamples[0].eye], target: [...rawSamples[0].target], fov: rawSamples[0].fov }];
  let eyeCur = [...rawSamples[0].eye];
  let eyeVel = [0, 0, 0];
  let tgtCur = [...rawSamples[0].target];
  let tgtVel = [0, 0, 0];

  for (let i = 1; i < n; i++) {
    const dt = Math.max(1e-4, frameTimes[i] - frameTimes[i - 1]);
    const steps = Math.max(1, Math.ceil(dt * 120));
    const h = dt / steps;
    const rawEye = rawSamples[i].eye;
    const rawTgt = rawSamples[i].target;
    for (let s = 0; s < steps; s++) {
      for (let k = 0; k < 3; k++) {
        const aE = omega * omega * (rawEye[k] - eyeCur[k]) - 2 * omega * eyeVel[k];
        eyeVel[k] += aE * h;
        eyeCur[k] += eyeVel[k] * h;

        const aT = omega * omega * (rawTgt[k] - tgtCur[k]) - 2 * omega * tgtVel[k];
        tgtVel[k] += aT * h;
        tgtCur[k] += tgtVel[k] * h;
      }
    }
    out.push({ eye: [...eyeCur], target: [...tgtCur], fov: rawSamples[i].fov });
  }
  return out;
}

/**
 * Project a 3D world point through a perspective camera (`eye`, `target`, `fov` vertical deg, `aspect`).
 * Returns `{ inFront, ndcX, ndcY, depth }` where NDC [-1, 1] is the visible viewport.
 */
export function projectWorldPoint(point, eye, target, fovDeg, aspect = 16 / 9, optics = {}) {
  const fwd = vNorm(vSub(target, eye));
  let right = vCross(fwd, [0, 1, 0]);
  if (vLen(right) < 1e-6) right = [1, 0, 0];
  else right = vNorm(right);
  const up = vNorm(vCross(right, fwd));

  const rel = vSub(point, eye);
  const depth = vDot(rel, fwd);
  if (depth <= 0.05) return { inFront: false, ndcX: NaN, ndcY: NaN, depth };

  const tanHalfY = Math.tan(((fovDeg * Math.PI) / 180) * 0.5);
  const tanHalfX = tanHalfY * aspect;
  const angle = (optics.roll ?? 0) * Math.PI / 180;
  const x = vDot(rel, right), y = vDot(rel, up);
  const xCam = x * Math.cos(angle) + y * Math.sin(angle);
  const yCam = y * Math.cos(angle) - x * Math.sin(angle);
  return {
    inFront: true,
    ndcX: xCam / (depth * tanHalfX) - 2 * (optics.shift?.[0] ?? 0),
    ndcY: yCam / (depth * tanHalfY) - 2 * (optics.shift?.[1] ?? 0),
    depth,
  };
}

export function projectSubjectBox(actorPose, boxMeta, eye, target, fovDeg, aspect, optics = {}) {
  const pos = actorPose?.translation || [0, 0, 0];
  const rot = actorPose?.rotation || [0, 0, 0, 1];
  const scale = Array.isArray(actorPose?.scale) ? actorPose.scale : Array(3).fill(actorPose?.scale ?? 1);
  const size = Array.isArray(boxMeta?.size) && boxMeta.size.length === 3 ? boxMeta.size : [2.2, 2.4, 5.0];
  const center = Array.isArray(boxMeta?.center) && boxMeta.center.length === 3 ? boxMeta.center : [0, size[1] * 0.5, 0];

  const hx = (size[0] * scale[0]) * 0.5;
  const hy = (size[1] * scale[1]) * 0.5;
  const hz = (size[2] * scale[2]) * 0.5;
  const cx = center[0] * scale[0];
  const cy = center[1] * scale[1];
  const cz = center[2] * scale[2];

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let inFrontCount = 0;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const local = [cx + sx * hx, cy + sy * hy, cz + sz * hz];
        const world = vAdd(pos, rotateVecByQuat(local, rot));
        const p = projectWorldPoint(world, eye, target, fovDeg, aspect, optics);
        if (p.inFront) {
          inFrontCount++;
          if (p.ndcX < minX) minX = p.ndcX;
          if (p.ndcX > maxX) maxX = p.ndcX;
          if (p.ndcY < minY) minY = p.ndcY;
          if (p.ndcY > maxY) maxY = p.ndcY;
        }
      }
    }
  }
  const centerWorld = vAdd(pos, rotateVecByQuat([cx, cy, cz], rot));
  const centerProj = projectWorldPoint(centerWorld, eye, target, fovDeg, aspect, optics);

  if (inFrontCount === 0) {
    return {
      visible: false,
      visibleFraction: 0,
      footprintFraction: 0,
      minMargin: -1,
      centerNdc: [NaN, NaN],
      depthM: centerProj.depth,
    };
  }
  // Clip projected rect to [-1, 1] x [-1, 1]
  const rawW = Math.max(1e-6, maxX - minX);
  const rawH = Math.max(1e-6, maxY - minY);
  const visMinX = clamp(minX, -1, 1);
  const visMaxX = clamp(maxX, -1, 1);
  const visMinY = clamp(minY, -1, 1);
  const visMaxY = clamp(maxY, -1, 1);
  const visW = Math.max(0, visMaxX - visMinX);
  const visH = Math.max(0, visMaxY - visMinY);
  const visibleFraction = clamp((visW * visH) / (rawW * rawH), 0, 1);
  const footprintFraction = clamp((visW * visH) / 4, 0, 1); // viewport area in NDC is 2x2 = 4
  // Margin from viewport edges in [0..1] fraction of half-viewport (negative = clipped outside frame)
  const minMargin = Math.min(1 + minX, 1 - maxX, 1 + minY, 1 - maxY) * 0.5;
  return {
    visible: visW > 0.01 && visH > 0.01,
    visibleFraction: round6(visibleFraction),
    footprintFraction: round6(footprintFraction),
    minMargin: round6(minMargin),
    centerNdc: centerProj.inFront ? [round6(centerProj.ndcX), round6(centerProj.ndcY)] : [NaN, NaN],
    depthM: round6(centerProj.depth),
  };
}

/**
 * Analyze a single evaluated environment shot for framing, perspective, subject visibility,
 * screen direction, side-of-action, and tracking smoothness / jerk.
 */
export function analyzeShotCinematography(
  frames,
  {
    fps = 24,
    aspect = 16 / 9,
    subjectId = null,
    subjectBox = null,
    direction = null,
    maxAimAccelDegS2 = 240,
    maxEyeAccelMS2 = 45,
    minVisibleFraction = 0.25,
  } = {},
) {
  const safeFps = Number(fps) > 0 ? Number(fps) : 24;
  const dt = 1 / safeFps;
  const dirSpec = direction && typeof direction === "object" ? direction : {};
  const isCutaway = Boolean(dirSpec.cutaway);

  if (!Array.isArray(frames) || frames.length === 0) {
    return {
      schema: "bluedraft.cinematography.shot.v1",
      ok: true,
      subjectId: null,
      isCutaway,
      frames: 0,
      defects: [],
      advisories: [],
    };
  }

  // Choose primary subject actor if not specified: `direction.subject` -> first actor in frames.
  const explicitSubject = Boolean(dirSpec.subject || subjectId);
  let targetActor = dirSpec.subject || subjectId || null;
  if (!targetActor && frames[0]?.actors) {
    const ids = Object.keys(frames[0].actors);
    // Prefer moving actor over static prop
    targetActor =
      ids.find((id) => {
        const a0 = frames[0].actors[id]?.translation;
        const a1 = frames[frames.length - 1].actors?.[id]?.translation;
        return a0 && a1 && vLen(vSub(a1, a0)) > 0.05;
      }) || ids[0] || null;
  }

  const defects = [];
  const advisories = [];

  // 1. Camera tracking smoothness & jerk check (signed 3D angular velocity vector + eye acceleration)
  const aimFwds = frames.map((f) => vNorm(vSub(f.target, f.eye)));
  const aimOmegasDegS = [];
  let maxAimSpeedDegS = 0;
  let maxAimAccelSeen = 0;
  let maxEyeAccelSeen = 0;
  let worstAimJerkFrame = -1;
  let worstEyeJerkFrame = -1;

  for (let i = 1; i < frames.length; i++) {
    const cross = vCross(aimFwds[i - 1], aimFwds[i]);
    const sinA = vLen(cross);
    const cosA = clamp(vDot(aimFwds[i - 1], aimFwds[i]), -1, 1);
    const deg = (Math.atan2(sinA, cosA) * 180) / Math.PI;
    const degS = deg / dt;
    const omegaVec = sinA > 1e-10 ? vScale(cross, degS / sinA) : [0, 0, 0];
    aimOmegasDegS.push(omegaVec);
    if (degS > maxAimSpeedDegS) maxAimSpeedDegS = degS;
    if (aimOmegasDegS.length >= 2) {
      const aimAcc =
        vLen(vSub(aimOmegasDegS[aimOmegasDegS.length - 1], aimOmegasDegS[aimOmegasDegS.length - 2])) / dt;
      if (aimAcc > maxAimAccelSeen) {
        maxAimAccelSeen = aimAcc;
        worstAimJerkFrame = i;
      }
    }
    if (i >= 2) {
      const v0 = vScale(vSub(frames[i - 1].eye, frames[i - 2].eye), 1 / dt);
      const v1 = vScale(vSub(frames[i].eye, frames[i - 1].eye), 1 / dt);
      const eyeAcc = vLen(vSub(v1, v0)) / dt;
      if (eyeAcc > maxEyeAccelSeen) {
        maxEyeAccelSeen = eyeAcc;
        worstEyeJerkFrame = i;
      }
    }
  }

  if (maxAimAccelSeen > maxAimAccelDegS2 && !dirSpec.allow_whip_pan) {
    defects.push({
      type: "tracking_jerk",
      frame: worstAimJerkFrame,
      timeS: round6(worstAimJerkFrame / safeFps),
      aimAccelDegS2: round6(maxAimAccelSeen),
      limitDegS2: maxAimAccelDegS2,
      detail: `Camera aim acceleration spike ${round6(maxAimAccelSeen)} deg/s^2 at f${worstAimJerkFrame} exceeds ${maxAimAccelDegS2} deg/s^2`,
    });
  }
  if (maxEyeAccelSeen > maxEyeAccelMS2 && !dirSpec.allow_whip_pan) {
    defects.push({
      type: "dolly_jerk",
      frame: worstEyeJerkFrame,
      timeS: round6(worstEyeJerkFrame / safeFps),
      eyeAccelMS2: round6(maxEyeAccelSeen),
      limitMS2: maxEyeAccelMS2,
      detail: `Camera eye acceleration spike ${round6(maxEyeAccelSeen)} m/s^2 at f${worstEyeJerkFrame} exceeds ${maxEyeAccelMS2} m/s^2`,
    });
  }

  // 2. Subject framing, visibility, margins, screen direction, and camera side-of-line
  let lostFrames = 0;
  let firstLostFrame = -1;
  let minVisFrac = 1;
  let minMarginSeen = 1;
  let startFootprint = 0;
  let endFootprint = 0;
  let avgFootprint = 0;
  let startScreenDir = 0;
  let endScreenDir = 0;
  let startSideOfLine = 0;
  let endSideOfLine = 0;
  let subjectMovedM = 0;

  const firstPresentIdx = targetActor ? frames.findIndex((f) => Boolean(f?.actors?.[targetActor])) : -1;
  let lastPresentIdx = -1;
  if (firstPresentIdx >= 0) {
    for (let i = frames.length - 1; i >= firstPresentIdx; i--) {
      if (frames[i]?.actors?.[targetActor]) {
        lastPresentIdx = i;
        break;
      }
    }
  }

  if (targetActor && firstPresentIdx >= 0) {
    const pFirst = frames[firstPresentIdx].actors[targetActor].translation;
    const pLast = frames[lastPresentIdx].actors[targetActor].translation;
    subjectMovedM = vLen(vSub(pLast, pFirst));

    const computeDirMetrics = (idx) => {
      const f = frames[idx];
      const a = f.actors?.[targetActor];
      if (!a) return { screenDir: 0, sideOfLine: 0 };
      const iPrev = Math.max(0, idx - 1);
      const iNext = Math.min(frames.length - 1, idx + 1);
      const p0 = frames[iPrev].actors?.[targetActor]?.translation;
      const p1 = frames[iNext].actors?.[targetActor]?.translation;
      const vel = p0 && p1 ? vSub(p1, p0) : [0, 0, 0];
      const heading = vLen(vel) > 1e-4 ? vNorm([vel[0], 0, vel[2]]) : vNorm(rotateVecByQuat([0, 0, 1], a.rotation || [0, 0, 0, 1]));

      const camFwd = vNorm(vSub(f.target, f.eye));
      let camRight = vCross(camFwd, [0, 1, 0]);
      camRight = vLen(camRight) > 1e-6 ? vNorm(camRight) : [1, 0, 0];

      // Screen direction of subject's motion/heading (+1 moving/facing right, -1 moving/facing left, 0 head-on)
      const projRight = vDot(heading, camRight);
      const screenDir = Math.abs(projRight) < 0.22 ? 0 : projRight > 0 ? 1 : -1;

      // Side of 180-deg line of action: sign of camera relative to subject's right vector `cross(heading, up)`
      const subjectRight = vNorm(vCross(heading, [0, 1, 0]));
      const toCam = vSub(f.eye, a.translation);
      const toCamFlat = [toCam[0], 0, toCam[2]];
      const sideDot = vLen(toCamFlat) > 1e-4 ? vDot(vNorm(toCamFlat), subjectRight) : 0;
      const sideOfLine = Math.abs(sideDot) < 0.18 ? 0 : sideDot > 0 ? 1 : -1;

      return { screenDir, sideOfLine };
    };

    const mStart = computeDirMetrics(firstPresentIdx);
    const mEnd = computeDirMetrics(lastPresentIdx);
    startScreenDir = mStart.screenDir;
    endScreenDir = mEnd.screenDir;
    startSideOfLine = mStart.sideOfLine;
    endSideOfLine = mEnd.sideOfLine;

    let fpSum = 0;
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      const a = f.actors?.[targetActor];
      if (!a) {
        // Missing subject pose on a frame counts as lost visibility (never silently skipped!).
        minVisFrac = 0;
        minMarginSeen = Math.min(minMarginSeen, -1);
        lostFrames++;
        if (firstLostFrame < 0) firstLostFrame = i;
        continue;
      }
      const proj = projectSubjectBox(a, subjectBox, f.eye, f.target, f.fov, aspect, f);
      if (i === firstPresentIdx) startFootprint = proj.footprintFraction;
      if (i === lastPresentIdx) endFootprint = proj.footprintFraction;
      fpSum += proj.footprintFraction;
      if (proj.visibleFraction < minVisFrac) minVisFrac = proj.visibleFraction;
      if (proj.minMargin < minMarginSeen) minMarginSeen = proj.minMargin;
      if (!proj.visible || proj.visibleFraction < minVisibleFraction) {
        lostFrames++;
        if (firstLostFrame < 0) firstLostFrame = i;
      }
    }
    avgFootprint = round6(fpSum / frames.length);

    if (!isCutaway && !dirSpec.allow_offscreen && lostFrames > Math.max(2, Math.floor(frames.length * 0.12))) {
      defects.push({
        type: "lost_subject",
        actorId: targetActor,
        frame: firstLostFrame,
        timeS: round6(firstLostFrame / safeFps),
        lostFrames,
        minVisibleFraction: round6(minVisFrac),
        detail: `Primary subject ${targetActor} left frame, dropped pose, or fell below ${Math.round(minVisibleFraction * 100)}% visibility for ${lostFrames}/${frames.length} frames (first at f${firstLostFrame})`,
      });
    } else if (!isCutaway && dirSpec.min_margin !== undefined && minMarginSeen < dirSpec.min_margin) {
      advisories.push({
        type: "tight_margin",
        actorId: targetActor,
        minMargin: round6(minMarginSeen),
        limitMargin: dirSpec.min_margin,
        detail: `Subject ${targetActor} margin ${round6(minMarginSeen)} fell below preferred ${dirSpec.min_margin}`,
      });
    }
  } else if (explicitSubject && !isCutaway && !dirSpec.allow_offscreen) {
    minVisFrac = 0;
    minMarginSeen = -1;
    lostFrames = frames.length;
    firstLostFrame = 0;
    defects.push({
      type: "lost_subject",
      actorId: targetActor,
      frame: 0,
      timeS: 0,
      lostFrames: frames.length,
      minVisibleFraction: 0,
      detail: `Designated subject ${targetActor} was not observed in any shot frame`,
    });
  }

  return {
    schema: "bluedraft.cinematography.shot.v1",
    ok: defects.length === 0,
    subjectId: targetActor,
    isCutaway,
    reverseAngle: Boolean(dirSpec.reverse_angle),
    neutralAxis: Boolean(dirSpec.neutral_axis),
    frames: frames.length,
    subjectMovedM: round6(subjectMovedM),
    startEye: frames[0].eye,
    endEye: frames[frames.length - 1].eye,
    startFwd: aimFwds[0],
    endFwd: aimFwds[frames.length - 1],
    startFootprint: round6(startFootprint),
    endFootprint: round6(endFootprint),
    avgFootprint,
    minVisibleFraction: round6(minVisFrac),
    minMargin: round6(minMarginSeen),
    startScreenDir,
    endScreenDir,
    startSideOfLine,
    endSideOfLine,
    maxAimSpeedDegS: round6(maxAimSpeedDegS),
    maxAimAccelDegS2: round6(maxAimAccelSeen),
    maxEyeAccelMS2: round6(maxEyeAccelSeen),
    defects,
    advisories,
  };
}

/**
 * Validate cross-shot cinematography continuity across an editorial sequence:
 *  - Per-shot framing/visibility/tracking-jerk defects
 *  - Unmotivated 180-degree axis crossing / screen-direction flip (and across motivated cutaways!)
 *  - Verification that declared `reverse_angle: true` actually reverses hemisphere
 *  - Jump-cut / repeated view detection (near-identical camera angle, position, and subject scale)
 */
export function validateEditorialCinematography(shots, { enabled = true } = {}) {
  if (!enabled) {
    return {
      schema: "bluedraft.editorial.cinematography.v1",
      enabled: false,
      ok: true,
      defectCount: 0,
      advisoryCount: 0,
      defects: [],
      advisories: [],
      cuts: [],
      shots: [],
    };
  }

  const defects = [];
  const advisories = [];
  const cuts = [];
  const shotSummaries = [];

  // Track last non-cutaway shot per subject so motivated cutaways preserve the 180-degree line when returning!
  const lastPrimaryBySubject = new Map();

  for (let i = 0; i < (shots || []).length; i++) {
    const s = shots[i];
    const c = s.cinematography;
    if (!c) continue;
    const dir = s.direction && typeof s.direction === "object" ? s.direction : {};
    const isCutaway = Boolean(dir.cutaway || c.isCutaway);
    const isReverse = Boolean(dir.reverse_angle || c.reverseAngle);
    const isNeutral = Boolean(dir.neutral_axis || c.neutralAxis);

    shotSummaries.push({
      id: s.id,
      ok: c.ok,
      subjectId: c.subjectId,
      isCutaway,
      reverseAngle: isReverse,
      defectCount: c.defects?.length ?? 0,
      avgFootprint: c.avgFootprint,
      startScreenDir: c.startScreenDir,
      endScreenDir: c.endScreenDir,
      maxAimAccelDegS2: c.maxAimAccelDegS2,
    });

    for (const d of c.defects || []) {
      defects.push({ ...d, shotId: s.id });
    }
    for (const a of c.advisories || []) {
      advisories.push({ ...a, shotId: s.id });
    }

    if (!isCutaway && c.subjectId) {
      const prevRec = lastPrimaryBySubject.get(c.subjectId);
      if (prevRec) {
        const prev = prevRec.cine;
        const fromId = prevRec.id;
        const cutIssues = [];
        const directNeighbor = prevRec.index === i - 1;

        // Angle & position delta between outgoing camera end and incoming camera start
        const fwdDot = clamp(vDot(prev.endFwd, c.startFwd), -1, 1);
        const angleDeltaDeg = round6((Math.acos(fwdDot) * 180) / Math.PI);
        const eyeDeltaM = round6(vLen(vSub(c.startEye, prev.endEye)));
        const scaleRatio = prev.endFootprint > 0.005 ? round6(c.startFootprint / prev.endFootprint) : 1;

        const screenDirFlipped =
          prev.endScreenDir !== 0 && c.startScreenDir !== 0 && prev.endScreenDir !== c.startScreenDir;
        const sideCrossed =
          prev.endSideOfLine !== 0 && c.startSideOfLine !== 0 && prev.endSideOfLine !== c.startSideOfLine;

        if (isReverse) {
          // A declared reverse angle MUST genuinely reverse camera viewing hemisphere (or approach >= 100 deg)!
          if (fwdDot > -0.15) {
            cutIssues.push("invalid_reverse_angle");
            defects.push({
              type: "invalid_reverse_angle",
              fromShot: fromId,
              toShot: s.id,
              angleDeltaDeg,
              detail: `Shot ${s.id} declared reverse_angle=true but camera only turned ${angleDeltaDeg} deg from ${fromId} (need genuine reverse hemisphere)`,
            });
          }
        } else if (isNeutral) {
          // A declared neutral_axis shot MUST sit on a neutral head-on/tail-on axis and never mask a 180-deg crossing!
          if (screenDirFlipped || sideCrossed || (c.startScreenDir !== 0 && c.startSideOfLine !== 0)) {
            cutIssues.push("invalid_neutral_axis");
            defects.push({
              type: "invalid_neutral_axis",
              fromShot: fromId,
              toShot: s.id,
              subjectId: c.subjectId,
              outgoingScreenDir: prev.endScreenDir,
              incomingScreenDir: c.startScreenDir,
              outgoingSide: prev.endSideOfLine,
              incomingSide: c.startSideOfLine,
              detail: `Shot ${s.id} declared neutral_axis=true but camera is off-axis or crossed the 180-deg line from ${fromId}`,
            });
          }
        } else if (screenDirFlipped || sideCrossed) {
          cutIssues.push("axis_crossing");
          defects.push({
            type: "axis_crossing",
            fromShot: fromId,
            toShot: s.id,
            subjectId: c.subjectId,
            outgoingScreenDir: prev.endScreenDir,
            incomingScreenDir: c.startScreenDir,
            outgoingSide: prev.endSideOfLine,
            incomingSide: c.startSideOfLine,
            detail: `Unmotivated 180-deg crossing on ${c.subjectId} at ${fromId} -> ${s.id} (screen dir ${prev.endScreenDir} -> ${c.startScreenDir}, side ${prev.endSideOfLine} -> ${c.startSideOfLine})`,
          });
        }

        // Jump-cut / repeated view check on direct adjacent cuts (not separated by cutaway)
        if (
          directNeighbor &&
          !dir.allow_jump_cut &&
          angleDeltaDeg < 12 &&
          eyeDeltaM < 1.5 &&
          scaleRatio > 0.82 &&
          scaleRatio < 1.22
        ) {
          cutIssues.push("jump_cut_repeated_view");
          defects.push({
            type: "jump_cut_repeated_view",
            fromShot: fromId,
            toShot: s.id,
            angleDeltaDeg,
            eyeDeltaM,
            scaleRatio,
            detail: `Repeated view / jump cut at ${fromId} -> ${s.id} (angle delta ${angleDeltaDeg} deg, eye delta ${eyeDeltaM} m, scale ratio ${scaleRatio})`,
          });
        }

        cuts.push({
          fromShot: fromId,
          toShot: s.id,
          subjectId: c.subjectId,
          viaCutaway: !directNeighbor,
          reverseAngle: isReverse,
          neutralAxis: isNeutral,
          angleDeltaDeg,
          eyeDeltaM,
          scaleRatio,
          outgoingScreenDir: prev.endScreenDir,
          incomingScreenDir: c.startScreenDir,
          ok: cutIssues.length === 0,
          issues: cutIssues,
        });
      }
      lastPrimaryBySubject.set(c.subjectId, { id: s.id, index: i, cine: c });
    }
  }

  return {
    schema: "bluedraft.editorial.cinematography.v1",
    enabled: true,
    ok: defects.length === 0,
    defectCount: defects.length,
    advisoryCount: advisories.length,
    defects,
    advisories,
    cuts,
    shots: shotSummaries,
  };
}

/**
 * Coherence guard verifying a cinematography QA summary agrees with its shots & cuts before reuse or release.
 */
export function isValidCoherentCinematographyQa(cq, opts = null) {
  if (!cq || typeof cq !== "object" || Array.isArray(cq)) return false;
  if (cq.schema !== "bluedraft.editorial.cinematography.v1") return false;
  if (typeof cq.enabled !== "boolean" || typeof cq.ok !== "boolean") return false;
  if (!Array.isArray(cq.defects) || !Array.isArray(cq.advisories) || !Array.isArray(cq.cuts) || !Array.isArray(cq.shots)) return false;
  if (!Number.isInteger(cq.defectCount) || cq.defectCount !== cq.defects.length) return false;
  if (!Number.isInteger(cq.advisoryCount) || cq.advisoryCount !== cq.advisories.length) return false;
  if (opts?.expectedVerifyCinematography !== undefined && cq.enabled !== opts.expectedVerifyCinematography) return false;
  if (cq.enabled && cq.ok !== (cq.defectCount === 0)) return false;

  let shotDefectsSum = 0;
  for (const s of cq.shots) {
    if (!s || typeof s !== "object" || typeof s.ok !== "boolean" || !Number.isInteger(s.defectCount) || s.defectCount < 0) return false;
    if (s.ok !== (s.defectCount === 0)) return false;
    shotDefectsSum += s.defectCount;
  }
  let cutIssuesSum = 0;
  for (const c of cq.cuts) {
    if (!c || typeof c !== "object" || typeof c.ok !== "boolean" || !Array.isArray(c.issues)) return false;
    if (c.ok !== (c.issues.length === 0)) return false;
    cutIssuesSum += c.issues.length;
  }
  if (cq.defectCount < shotDefectsSum + cutIssuesSum) return false;
  if (cq.ok && (shotDefectsSum > 0 || cutIssuesSum > 0)) return false;
  return true;
}
