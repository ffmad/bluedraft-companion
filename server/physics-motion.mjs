// Domain-agnostic physical motion kinematics, damped chassis load/settle dynamics,
// and wheel-roll / full-stop / kinematic believability verification for BlueDraft Companion.
// Opt-in via `plan.travel.profile` and `plan.travel.dynamics`; zero hardcoding on actor or asset names.

const round6 = (x) => Math.round(x * 1e6) / 1e6;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function check(cond, msg) {
  if (!cond) throw Object.assign(Error(msg), { status: 400 });
}

function finite(v, label, lo = -Infinity, hi = Infinity) {
  check(typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi, `Invalid ${label}: ${v}`);
  return v;
}

// Smooth C2 quintic ease [0..1] -> [0..1], zero 1st & 2nd derivatives at endpoints.
function quintic(u) {
  const t = clamp(u, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}
function quinticDot(u) {
  const t = clamp(u, 0, 1);
  return 30 * t * t * (t - 1) * (t - 1);
}
function quinticDdot(u) {
  const t = clamp(u, 0, 1);
  return 60 * t * (t - 1) * (2 * t - 1);
}

// Smooth cubic Hermite interpolation given endpoints (s0, v0) -> (s1, v1) over duration T.
function evalHermite(s0, v0, s1, v1, T, dt) {
  const u = clamp(dt / T, 0, 1);
  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  const s = h00 * s0 + h10 * T * v0 + h01 * s1 + h11 * T * v1;

  const dh00 = 6 * u2 - 6 * u;
  const dh10 = 3 * u2 - 4 * u + 1;
  const dh01 = -6 * u2 + 6 * u;
  const dh11 = 3 * u2 - 2 * u;
  const v = (dh00 * s0 + dh10 * T * v0 + dh01 * s1 + dh11 * T * v1) / T;

  const d2h00 = 12 * u - 6;
  const d2h10 = 6 * u - 4;
  const d2h01 = -12 * u + 6;
  const d2h11 = 6 * u - 2;
  const a = (d2h00 * s0 + d2h10 * T * v0 + d2h01 * s1 + d2h11 * T * v1) / (T * T);

  return { s, v, a };
}

/**
 * Compile a physically consistent kinematic travel profile (`plan.travel.profile`) into an exact
 * evaluator `(t) => { s, v, a, phase }` with continuous distance, velocity, and bounded acceleration,
 * plus exact zero-velocity full stops (`hold` segments).
 *
 * Supported segment `kind` values:
 * - `"cruise"`: constant velocity (`duration_s`, optional `speed_mps` inheriting previous speed)
 * - `"hold"`: definite full stop (`duration_s`, exact `v = 0, a = 0`, stationary station)
 * - `"brake_to_stop"`: smooth C1 deceleration from current speed to exact rest `v = 0` over `duration_s`
 *   (optional `end_station` solves exact C1 Hermite braking; otherwise smooth S-curve decel from `v0` to `0`)
 * - `"accelerate"`: smooth C1 acceleration from current speed (`v0`, e.g. 0) to `target_speed_mps` over `duration_s`
 *   (optional `end_station` solves exact C1 Hermite launch)
 * - `"ease_to_station"`: smooth C1/C2 transition from current `(s, v)` to `end_station` and `end_speed_mps` (default `v0`) over `duration_s`
 */
export function compileTravelProfile(profile, bounds = null) {
  check(profile && typeof profile === "object" && !Array.isArray(profile), "travel.profile must be an object");
  const startStation = finite(profile.start_station, "travel.profile.start_station");
  const initialSpeed = profile.start_speed_mps === undefined ? 0 : finite(profile.start_speed_mps, "travel.profile.start_speed_mps", -80, 80);
  check(Array.isArray(profile.segments) && profile.segments.length > 0, "travel.profile.segments must be a non-empty array");

  const compiled = [];
  let tCursor = 0;
  let sCursor = startStation;
  let vCursor = initialSpeed;

  for (let i = 0; i < profile.segments.length; i++) {
    const seg = profile.segments[i];
    check(seg && typeof seg === "object" && !Array.isArray(seg), `travel.profile.segments[${i}] must be an object`);
    const kind = seg.kind;
    check(
      ["cruise", "hold", "brake_to_stop", "accelerate", "ease_to_station"].includes(kind),
      `Unsupported travel.profile segment kind: ${kind}`,
    );
    const dur = finite(seg.duration_s, `travel.profile.segments[${i}].duration_s`, 1e-4, 600);
    const t0 = tCursor;
    const t1 = round6(tCursor + dur);
    const s0 = sCursor;
    const v0 = vCursor;

    let segRec;
    if (kind === "hold") {
      check(Math.abs(v0) <= 0.15 || seg.allow_snap === true, `travel.profile.segments[${i}] hold requires near-zero entry speed (got ${round6(v0)} m/s)`);
      const sEnd = s0;
      segRec = {
        kind,
        t0,
        t1,
        dur,
        s0,
        s1: sEnd,
        v0: 0,
        v1: 0,
        eval: () => ({ s: s0, v: 0, a: 0, phase: "hold" }),
      };
      sCursor = sEnd;
      vCursor = 0;
    } else if (kind === "cruise") {
      const v = seg.speed_mps !== undefined ? finite(seg.speed_mps, `segments[${i}].speed_mps`, -80, 80) : v0;
      const hasInitialSpeed = i > 0 || profile.start_speed_mps !== undefined;
      check(
        !hasInitialSpeed || Math.abs(v - v0) <= 1e-3 || seg.allow_snap === true,
        `travel.profile.segments[${i}] cruise speed ${round6(v)} m/s jumps from incoming ${round6(v0)} m/s (use accelerate/ease_to_station)`,
      );
      const sEnd = s0 + v * dur;
      segRec = {
        kind,
        t0,
        t1,
        dur,
        s0,
        s1: sEnd,
        v0: v,
        v1: v,
        eval: (dt) => ({ s: s0 + v * clamp(dt, 0, dur), v, a: 0, phase: "cruise" }),
      };
      sCursor = sEnd;
      vCursor = v;
    } else if (kind === "brake_to_stop") {
      if (seg.end_station !== undefined) {
        const sEnd = finite(seg.end_station, `segments[${i}].end_station`);
        const ds = sEnd - s0;
        if (Math.abs(v0) <= 1e-6) {
          check(
            Math.abs(ds) <= 1e-6,
            `travel.profile.segments[${i}] brake_to_stop entered at zero speed cannot move to end_station ${round6(sEnd)}`,
          );
        } else {
          check(
            ds * v0 > 0,
            `travel.profile.segments[${i}] brake_to_stop end_station ${round6(sEnd)} lies behind direction of travel from ${round6(s0)} at ${round6(v0)} m/s`,
          );
          // For cubic Hermite (s0, v0) -> (sEnd, 0) over dur:
          // v(u)/v0 = (1 - u) * (1 + (6*alpha - 3)*u) where alpha = ds / (v0 * dur).
          // Monotonic non-reversing, non-accelerating braking holds iff 1/3 <= alpha <= 2/3.
          const alpha = ds / (v0 * dur);
          check(
            alpha >= 1 / 3 - 1e-6,
            `travel.profile.segments[${i}] brake_to_stop overshoots end_station ${round6(sEnd)} (distance ${round6(Math.abs(ds))} m < minimum ${(Math.abs(v0) * dur / 3).toFixed(3)} m for ${round6(dur)} s)`,
          );
          check(
            alpha <= 2 / 3 + 1e-6,
            `travel.profile.segments[${i}] brake_to_stop would accelerate before stopping (distance ${round6(Math.abs(ds))} m > maximum ${(2 * Math.abs(v0) * dur / 3).toFixed(3)} m for ${round6(dur)} s)`,
          );
        }
        // C1 Hermite from (s0, v0) -> (sEnd, 0)
        segRec = {
          kind,
          t0,
          t1,
          dur,
          s0,
          s1: sEnd,
          v0,
          v1: 0,
          eval: (dt) => ({ ...evalHermite(s0, v0, sEnd, 0, dur, dt), phase: "braking" }),
        };
        sCursor = sEnd;
        vCursor = 0;
      } else {
        // Exact analytical C2 quintic velocity ramp from v0 -> 0:
        // v(u) = v0 * (1 - quintic(u)), integral_0^1 (1 - quintic(u)) du = 0.5 => distance = 0.5 * v0 * dur!
        // Integral of (1 - (6u^5 - 15u^4 + 10u^3)) = u - u^6 + 3u^5 - 2.5u^4
        const sEnd = s0 + 0.5 * v0 * dur;
        segRec = {
          kind,
          t0,
          t1,
          dur,
          s0,
          s1: sEnd,
          v0,
          v1: 0,
          eval: (dt) => {
            const u = clamp(dt / dur, 0, 1);
            const integral = u - u ** 6 + 3 * u ** 5 - 2.5 * u ** 4;
            const s = s0 + v0 * dur * integral;
            const v = v0 * (1 - quintic(u));
            const a = (-v0 * quinticDot(u)) / dur;
            return { s, v, a, phase: "braking" };
          },
        };
        sCursor = sEnd;
        vCursor = 0;
      }
    } else if (kind === "accelerate") {
      const vTarget = finite(seg.target_speed_mps, `segments[${i}].target_speed_mps`, -80, 80);
      if (seg.end_station !== undefined) {
        const sEnd = finite(seg.end_station, `segments[${i}].end_station`);
        segRec = {
          kind,
          t0,
          t1,
          dur,
          s0,
          s1: sEnd,
          v0,
          v1: vTarget,
          eval: (dt) => ({ ...evalHermite(s0, v0, sEnd, vTarget, dur, dt), phase: "accelerating" }),
        };
        sCursor = sEnd;
        vCursor = vTarget;
      } else {
        // Exact C2 quintic velocity ramp from v0 -> vTarget:
        // v(u) = v0 + (vTarget - v0) * quintic(u); integral of quintic(u) = u^6 - 3u^5 + 2.5u^4 (value 0.5 at u=1)
        const dv = vTarget - v0;
        const sEnd = s0 + (v0 + 0.5 * dv) * dur;
        segRec = {
          kind,
          t0,
          t1,
          dur,
          s0,
          s1: sEnd,
          v0,
          v1: vTarget,
          eval: (dt) => {
            const u = clamp(dt / dur, 0, 1);
            const qInt = u ** 6 - 3 * u ** 5 + 2.5 * u ** 4;
            const s = s0 + (v0 * u + dv * qInt) * dur;
            const v = v0 + dv * quintic(u);
            const a = (dv * quinticDot(u)) / dur;
            return { s, v, a, phase: "accelerating" };
          },
        };
        sCursor = sEnd;
        vCursor = vTarget;
      }
    } else if (kind === "ease_to_station") {
      const sEnd = finite(seg.end_station, `segments[${i}].end_station`);
      const vEnd = seg.end_speed_mps !== undefined ? finite(seg.end_speed_mps, `segments[${i}].end_speed_mps`, -80, 80) : v0;
      const useQuintic = Math.abs(v0) < 1e-6 && Math.abs(vEnd) < 1e-6;
      segRec = {
        kind,
        t0,
        t1,
        dur,
        s0,
        s1: sEnd,
        v0,
        v1: vEnd,
        eval: useQuintic
          ? (dt) => {
              const u = clamp(dt / dur, 0, 1);
              const ds = sEnd - s0;
              return {
                s: s0 + ds * quintic(u),
                v: (ds * quinticDot(u)) / dur,
                a: (ds * quinticDdot(u)) / (dur * dur),
                phase: "easing",
              };
            }
          : (dt) => ({ ...evalHermite(s0, v0, sEnd, vEnd, dur, dt), phase: "easing" }),
      };
      sCursor = sEnd;
      vCursor = vEnd;
    }

    if (bounds) {
      check(
        segRec.s0 >= bounds.min - 1e-6 && segRec.s0 <= bounds.max + 1e-6 && segRec.s1 >= bounds.min - 1e-6 && segRec.s1 <= bounds.max + 1e-6,
        `travel.profile.segments[${i}] stations [${round6(segRec.s0)}, ${round6(segRec.s1)}] outside route bounds [${round6(bounds.min)}, ${round6(bounds.max)}]`,
      );
      // Inspect cubic Hermite interior extrema (where v(u) = 0) so overshoot outside bounds is caught analytically.
      if (
        (kind === "brake_to_stop" && seg.end_station !== undefined) ||
        (kind === "accelerate" && seg.end_station !== undefined) ||
        (kind === "ease_to_station" && !(Math.abs(v0) < 1e-6 && Math.abs(segRec.v1) < 1e-6))
      ) {
        const ds = segRec.s1 - segRec.s0;
        const A = 3 * (-2 * ds + dur * (segRec.v0 + segRec.v1));
        const B = 2 * (3 * ds - dur * (2 * segRec.v0 + segRec.v1));
        const C = dur * segRec.v0;
        const roots = [];
        if (Math.abs(A) > 1e-12) {
          const disc = B * B - 4 * A * C;
          if (disc >= 0) {
            const sq = Math.sqrt(disc);
            roots.push((-B - sq) / (2 * A), (-B + sq) / (2 * A));
          }
        } else if (Math.abs(B) > 1e-12) {
          roots.push(-C / B);
        }
        for (const u of roots) {
          if (u > 1e-6 && u < 1 - 1e-6) {
            const extS = segRec.eval(u * dur).s;
            check(
              extS >= bounds.min - 1e-6 && extS <= bounds.max + 1e-6,
              `travel.profile.segments[${i}] interior extremum ${round6(extS)} at u=${round6(u)} leaves route bounds [${round6(bounds.min)}, ${round6(bounds.max)}]`,
            );
          }
        }
      }
    }
    compiled.push(segRec);
    tCursor = t1;
  }

  const totalDurationS = tCursor;
  const endStation = sCursor;
  const endSpeed = vCursor;
  const cutTimes = [0, ...compiled.map((c) => c.t1)];

  const evaluate = (t) => {
    if (t <= 0) return compiled[0].eval(0);
    if (t >= totalDurationS) {
      const last = compiled[compiled.length - 1];
      const res = last.eval(last.dur);
      return { s: last.s1, v: last.kind === "hold" || last.kind === "brake_to_stop" ? 0 : res.v, a: 0, phase: last.kind === "hold" ? "hold" : res.phase };
    }
    for (let i = 0; i < compiled.length; i++) {
      const seg = compiled[i];
      if (t <= seg.t1 + 1e-12) return seg.eval(t - seg.t0);
    }
    const last = compiled[compiled.length - 1];
    return last.eval(last.dur);
  };

  return {
    startStation,
    endStation,
    initialSpeed,
    endSpeed,
    totalDurationS,
    cutTimes,
    segments: compiled.map(({ eval: _e, ...meta }) => meta),
    evaluate,
  };
}

/**
 * Deterministic damped harmonic oscillator solving physically driven longitudinal chassis pitch
 * (nose-down brake dive, brake-stop rebound settle, rear acceleration squat) and vertical heave
 * from longitudinal acceleration `a(t)`.
 *
 * Sign convention (Three.js vehicle pose where +Z is forward and +X is right, rotateX(+pitch) pitches nose DOWN):
 * - Braking (`a < 0`) produces positive pitch (nose dips down) and slight front compression heave.
 * - Releasing brakes at full stop (`a` returns to 0) triggers natural damped rebound settle!
 * - Accelerating (`a > 0`) produces negative pitch (nose lifts / rear squats).
 */
export function createChassisDynamicsSolver(dynamics = {}) {
  check(dynamics && typeof dynamics === "object" && !Array.isArray(dynamics), "travel.dynamics must be an object");
  const pitchPerGDeg = finite(dynamics.pitch_per_g_deg ?? 2.4, "travel.dynamics.pitch_per_g_deg", 0, 12);
  const heavePerGM = finite(dynamics.heave_per_g_m ?? 0.035, "travel.dynamics.heave_per_g_m", 0, 0.25);
  const settleHz = finite(dynamics.settle_hz ?? 1.85, "travel.dynamics.settle_hz", 0.3, 12);
  const zeta = finite(dynamics.settle_zeta ?? 0.58, "travel.dynamics.settle_zeta", 0.15, 2.0);
  const maxPitchDeg = finite(dynamics.max_pitch_deg ?? 4.5, "travel.dynamics.max_pitch_deg", 0.1, 15);
  const idleVibM = finite(dynamics.idle_vib_m ?? 0, "travel.dynamics.idle_vib_m", 0, 0.015);
  const idleVibHz = finite(dynamics.idle_vib_hz ?? 18, "travel.dynamics.idle_vib_hz", 4, 60);

  const omega = 2 * Math.PI * settleHz;
  const omega2 = omega * omega;
  const g = 9.80665;
  const degToRad = Math.PI / 180;
  const maxPitchRad = maxPitchDeg * degToRad;

  let pitch = 0;
  let pitchDot = 0;
  let heave = 0;
  let heaveDot = 0;
  let lastT = null;

  // Sub-step semi-implicit Euler at <= 1/240s for unconditionally stable, crisp rebound settle.
  const stepTo = (t, accelMps2, speedMps) => {
    const aClamped = clamp(accelMps2, -12, 12);
    const targetPitch = clamp((-aClamped / g) * pitchPerGDeg * degToRad, -maxPitchRad, maxPitchRad);
    const targetHeave = clamp((-Math.abs(aClamped) / g) * heavePerGM, -0.08, 0.08);

    if (lastT === null || t <= lastT) {
      pitch = targetPitch;
      pitchDot = 0;
      heave = targetHeave;
      heaveDot = 0;
      lastT = t;
    } else {
      const totalDt = t - lastT;
      const subSteps = Math.max(1, Math.ceil(totalDt * 240));
      const h = totalDt / subSteps;
      for (let i = 0; i < subSteps; i++) {
        const pitchAcc = omega2 * (targetPitch - pitch) - 2 * zeta * omega * pitchDot;
        pitchDot += pitchAcc * h;
        pitch += pitchDot * h;

        const heaveAcc = omega2 * 1.35 * (targetHeave - heave) - 2 * Math.min(0.95, zeta * 1.15) * omega * heaveDot;
        heaveDot += heaveAcc * h;
        heave += heaveDot * h;
      }
      lastT = t;
    }

    // Optional subtle vertical micro-idle tremor when engine is running at full stop (`v ~ 0`).
    const idleFactor = idleVibM > 0 ? Math.max(0, 1 - Math.abs(speedMps) / 1.5) : 0;
    const vib = idleFactor > 0 ? idleFactor * idleVibM * Math.sin(2 * Math.PI * idleVibHz * t) : 0;

    return {
      pitchDeltaRad: clamp(pitch, -maxPitchRad, maxPitchRad),
      heaveDeltaM: heave + vib,
      accelMps2: aClamped,
    };
  };

  return { stepTo };
}

export const DEFAULT_SUSPENSION_TRAVEL_LOCAL = 0.14;

/**
 * Bound chassis pitch and vertical heave to the vehicle's actual suspension travel headroom
 * across all configured axles so dynamic body load never saturates the rigid-axle clamp
 * or pushes any wheel below or off the terrain surface.
 */
export function limitChassisDynamicsToSuspension(
  { pitchDeltaRad = 0, heaveDeltaM = 0 },
  {
    axleZOffsets = [],
    scale = 1,
    baseAdjusts = null,
    maxTravelLocal = DEFAULT_SUSPENSION_TRAVEL_LOCAL,
    marginLocal = 0.012,
  } = {},
) {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const safeLimit = Math.max(0.01, maxTravelLocal - marginLocal);
  if (!Array.isArray(axleZOffsets) || axleZOffsets.length === 0) {
    return { pitchDeltaRad, heaveDeltaM, scaleFactor: 1, clamped: false };
  }

  let k = 1;
  const sinP = Math.sin(pitchDeltaRad);
  const heaveLocal = heaveDeltaM / safeScale;

  for (let i = 0; i < axleZOffsets.length; i++) {
    const z = Number(axleZOffsets[i] ?? 0);
    const baseAdj = Array.isArray(baseAdjusts) && Number.isFinite(baseAdjusts[i]) ? baseAdjusts[i] : 0;
    // In Three.js YXZ (+Z forward, +X right), rotateX(+pitch) moves +Z down by -z * sin(pitch).
    // Applying heave + pitch shifts the axle hub by deltaLocal, so suspension must counter-adjust by -deltaLocal.
    const deltaLocal = heaveLocal - z * sinP;
    if (Math.abs(deltaLocal) <= 1e-9) continue;

    // Require: -safeLimit <= baseAdj - s * deltaLocal <= safeLimit
    // => (baseAdj - safeLimit) <= s * deltaLocal <= (baseAdj + safeLimit)
    const lo = baseAdj - safeLimit;
    const hi = baseAdj + safeLimit;
    if (deltaLocal > 0) {
      if (hi <= 0) {
        k = 0;
        break;
      }
      if (deltaLocal > hi) k = Math.min(k, hi / deltaLocal);
    } else {
      // deltaLocal < 0: s * deltaLocal >= lo => s <= lo / deltaLocal (when lo < 0, lo/deltaLocal > 0)
      if (lo >= 0) {
        k = 0;
        break;
      }
      if (deltaLocal < lo) k = Math.min(k, lo / deltaLocal);
    }
  }

  const s = clamp(k, 0, 1);
  return {
    pitchDeltaRad: pitchDeltaRad * s,
    heaveDeltaM: heaveDeltaM * s,
    scaleFactor: round6(s),
    clamped: s < 0.999999,
  };
}

function rotateVecByQuat(v, q) {
  if (!Array.isArray(q) || q.length !== 4) return [...v];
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

function quatRelSignedXRad(qPrev, qCur) {
  if (!Array.isArray(qPrev) || !Array.isArray(qCur) || qPrev.length !== 4 || qCur.length !== 4) return 0;
  // qRel = conj(qPrev) * qCur cancels any constant local axle bind rotation `base`
  // and isolates the signed rotation delta around the local axle +X axis.
  const [ax, ay, az, aw] = qPrev;
  const [bx, by, bz, bw] = qCur;
  const lenA = Math.hypot(ax, ay, az, aw) || 1;
  const lenB = Math.hypot(bx, by, bz, bw) || 1;
  const iax = -ax / lenA, iay = -ay / lenA, iaz = -az / lenA, iaw = aw / lenA;
  const nbx = bx / lenB, nby = by / lenB, nbz = bz / lenB, nbw = bw / lenB;
  let rx = iaw * nbx + iax * nbw + iay * nbz - iaz * nby;
  let rw = iaw * nbw - iax * nbx - iay * nby - iaz * nbz;
  if (rw < 0) {
    rx = -rx;
    rw = -rw;
  }
  return 2 * Math.atan2(rx, rw);
}

/**
 * Generic physical believability validator across evaluated frames of an environment shot.
 * Checks:
 *  - Signed wheel roll vs longitudinal ground arc-length across ALL configured axles
 *    (modulo 2*pi for high angular advance rates, catches frozen single axles & wrong-way spin)
 *  - Definite full stops (all wheels AND body stationary during zero-speed pauses)
 *  - 3D vector velocity / acceleration continuity (catches unbraked reversals & harsh speed jumps)
 */
export function validateShotPhysics(
  frames,
  {
    fps = 24,
    wheelDiameter = null,
    actorId = null,
    axleNames = null,
    maxAccelMps2 = 14.0,
    maxSkatingRatio = 0.18,
    contactSamples = null,
    maxContactErrorMm = 20.0,
    maxSuspensionTravelLocal = DEFAULT_SUSPENSION_TRAVEL_LOCAL,
  } = {},
) {
  const safeFps = Number(fps) > 0 ? Number(fps) : 24;
  const dt = 1 / safeFps;
  if (!Array.isArray(frames) || frames.length < 2) {
    return {
      schema: "bluedraft.physics.qa.v1",
      ok: true,
      frames: frames?.length ?? 0,
      actorId,
      maxSpeedMps: 0,
      minSpeedMps: 0,
      maxAccelMps2: 0,
      maxWheelSlipM: 0,
      hasFullStop: false,
      fullStopRuns: [],
      defects: [],
    };
  }

  // Pick target actor if omitted: first actor with axle pivots or moving translation.
  let targetId = actorId;
  if (!targetId) {
    const firstActors = frames[0]?.actors || {};
    const ids = Object.keys(firstActors);
    targetId = ids.find((id) => firstActors[id]?.pivots && Object.keys(firstActors[id].pivots).length > 0) || ids[0] || null;
  }
  if (!targetId || !frames[0]?.actors?.[targetId]) {
    return {
      schema: "bluedraft.physics.qa.v1",
      ok: true,
      frames: frames.length,
      actorId: targetId,
      maxSpeedMps: 0,
      minSpeedMps: 0,
      maxAccelMps2: 0,
      maxWheelSlipM: 0,
      hasFullStop: false,
      fullStopRuns: [],
      defects: [],
    };
  }

  const configuredAxles =
    Array.isArray(axleNames) && axleNames.length > 0
      ? axleNames
      : Object.keys(frames[0].actors[targetId]?.pivots || {});

  const radius = Number.isFinite(wheelDiameter) && wheelDiameter > 0 ? wheelDiameter * 0.5 : null;
  const velVecs = [];
  const defects = [];
  let maxSpeed = 0;
  let minSpeed = Infinity;
  let maxAccel = 0;
  let maxWheelSlipM = 0;
  let skatingFrames = 0;

  const isStillStep = new Array(frames.length).fill(false);

  for (let i = 1; i < frames.length; i++) {
    const aPrev = frames[i - 1].actors?.[targetId];
    const aCur = frames[i].actors?.[targetId];
    if (!aPrev?.translation || !aCur?.translation) continue;
    const dx = aCur.translation[0] - aPrev.translation[0];
    const dy = aCur.translation[1] - aPrev.translation[1];
    const dz = aCur.translation[2] - aPrev.translation[2];
    const dist = Math.hypot(dx, dy, dz);
    const vx = dx / dt;
    const vy = dy / dt;
    const vz = dz / dt;
    const speed = dist / dt;
    velVecs.push([vx, vy, vz]);
    if (speed > maxSpeed) maxSpeed = speed;
    if (speed < minSpeed) minSpeed = speed;

    // Signed longitudinal travel along actor heading (+Z in local actor space)
    const fwd0 = rotateVecByQuat([0, 0, 1], aPrev.rotation);
    const fwd1 = rotateVecByQuat([0, 0, 1], aCur.rotation);
    const fx = fwd0[0] + fwd1[0];
    const fy = fwd0[1] + fwd1[1];
    const fz = fwd0[2] + fwd1[2];
    const fLen = Math.hypot(fx, fy, fz);
    const signedDist = fLen > 1e-8 ? (dx * fx + dy * fy + dz * fz) / fLen : dist;
    const actorScale = Number.isFinite(aCur.scale) && aCur.scale > 0 ? aCur.scale : 1;

    // Check wheel spin consistency across ALL configured axles independently
    const pivotNames = configuredAxles.length > 0 ? configuredAxles : Object.keys(aCur.pivots || {});
    let maxPivotSpinRad = 0;
    let stepSkated = false;

    if (pivotNames.length > 0) {
      const effectiveRadius = radius !== null ? radius * actorScale : null;
      const expectedSpin = effectiveRadius !== null ? signedDist / effectiveRadius : null;

      for (const pn of pivotNames) {
        const q0 = aPrev.pivots?.[pn]?.rotation;
        const q1 = aCur.pivots?.[pn]?.rotation;
        if (!q0 || !q1) {
          if (configuredAxles.length > 0 && Math.abs(signedDist) > 0.02) stepSkated = true;
          continue;
        }
        const signedSpin = quatRelSignedXRad(q0, q1);
        const absSpin = Math.abs(signedSpin);
        if (absSpin > maxPivotSpinRad) maxPivotSpinRad = absSpin;

        if (effectiveRadius !== null) {
          // Compare signed axle rotation against expected roll modulo 2*pi so fast high-rate
          // wheels wrapping past pi rad/frame pass while frozen or reversed axles fail cleanly.
          const errRad = Math.atan2(Math.sin(signedSpin - expectedSpin), Math.cos(signedSpin - expectedSpin));
          const slip = Math.abs(errRad) * effectiveRadius;
          if (slip > maxWheelSlipM) maxWheelSlipM = slip;

          if (Math.abs(signedDist) > 0.02 && slip > Math.max(0.03, Math.abs(signedDist) * maxSkatingRatio)) {
            stepSkated = true;
          } else if (dist < 1e-4 && absSpin > 0.02) {
            // Wheels spinning while vehicle is completely stationary!
            stepSkated = true;
            maxWheelSlipM = Math.max(maxWheelSlipM, absSpin * effectiveRadius);
          }
        }
      }
      if (stepSkated) skatingFrames++;
    }

    // Genuine full stop: both body translation AND all wheel axles are completely still!
    isStillStep[i] = dist < 1e-4 && maxPivotSpinRad < 1e-4;

    if (velVecs.length >= 2) {
      const v0 = velVecs[velVecs.length - 2];
      const v1 = velVecs[velVecs.length - 1];
      const accel = Math.hypot(v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]) / dt;
      if (accel > maxAccel) maxAccel = accel;
      if (accel > maxAccelMps2) {
        defects.push({
          type: "unphysical_acceleration_spike",
          actorId: targetId,
          frame: i,
          timeS: round6(i / safeFps),
          accelMps2: round6(accel),
          limitMps2: maxAccelMps2,
          detail: `Actor ${targetId} acceleration ${round6(accel)} m/s^2 at f${i} exceeds physical limit ${maxAccelMps2} m/s^2`,
        });
      }
    }
  }

  if (skatingFrames > 0) {
    defects.push({
      type: "wheel_skating",
      actorId: targetId,
      framesAffected: skatingFrames,
      maxWheelSlipM: round6(maxWheelSlipM),
      detail: `Actor ${targetId} wheels slipped/skated on ${skatingFrames} frame step(s) (max slip ${round6(maxWheelSlipM)} m)`,
    });
  }

  // Collect contiguous full-stop intervals (>= 3 consecutive still steps)
  const fullStopRuns = [];
  let runStart = -1;
  for (let i = 1; i <= frames.length; i++) {
    const still = i < frames.length && isStillStep[i];
    if (still && runStart < 0) runStart = i - 1;
    else if (!still && runStart >= 0) {
      const runEnd = i - 1;
      const count = runEnd - runStart + 1;
      if (count >= 4) {
        fullStopRuns.push({
          fromFrame: runStart,
          toFrame: runEnd,
          frames: count,
          startS: round6(runStart / safeFps),
          endS: round6(runEnd / safeFps),
          durationS: round6((count - 1) / safeFps),
        });
      }
      runStart = -1;
    }
  }

  // Native ground-contact & suspension-margin verification (catches tire ground sink/float > 20mm & clamp saturation).
  let contactSummary = null;
  if (Array.isArray(contactSamples) && contactSamples.length > 0) {
    let sampleCount = 0;
    let minGapMm = Infinity;
    let maxGapMm = -Infinity;
    let worstAbsGapMm = 0;
    let worstSignedGapMm = 0;
    let worstFrame = 0;
    let overLimitCount = 0;
    let maxSuspensionLocal = 0;
    let saturatedFrames = 0;
    let firstSaturatedFrame = null;

    for (const rec of contactSamples) {
      if (targetId && rec.actorId && rec.actorId !== targetId) continue;
      let frameSaturated = false;
      for (const ax of rec.axles || []) {
        const used = Number(ax.suspensionUsedLocal ?? 0);
        if (used > maxSuspensionLocal) maxSuspensionLocal = used;
        if (used >= maxSuspensionTravelLocal - 1e-4) frameSaturated = true;
        for (const gap of ax.wheelGapsMm || []) {
          if (!Number.isFinite(gap)) continue;
          sampleCount++;
          if (gap < minGapMm) minGapMm = gap;
          if (gap > maxGapMm) maxGapMm = gap;
          const absG = Math.abs(gap);
          if (absG > worstAbsGapMm) {
            worstAbsGapMm = absG;
            worstSignedGapMm = gap;
            worstFrame = rec.frame;
          }
          if (absG > maxContactErrorMm) overLimitCount++;
        }
      }
      if (frameSaturated) {
        saturatedFrames++;
        if (firstSaturatedFrame === null) firstSaturatedFrame = rec.frame;
      }
    }

    if (sampleCount > 0) {
      contactSummary = {
        samples: sampleCount,
        minGapMm: round6(minGapMm),
        maxGapMm: round6(maxGapMm),
        worstAbsGapMm: round6(worstAbsGapMm),
        worstSignedGapMm: round6(worstSignedGapMm),
        worstFrame,
        overLimitCount,
        limitMm: maxContactErrorMm,
        maxSuspensionLocal: round6(maxSuspensionLocal),
        suspensionLimitLocal: maxSuspensionTravelLocal,
        saturatedFrames,
      };
      if (overLimitCount > 0) {
        defects.push({
          type: "ground_contact_violation",
          actorId: targetId,
          frame: worstFrame,
          timeS: round6(worstFrame / safeFps),
          worstGapMm: round6(worstSignedGapMm),
          limitMm: maxContactErrorMm,
          overLimitCount,
          detail: `Actor ${targetId} exceeded ±${maxContactErrorMm} mm ground contact on ${overLimitCount} wheel sample(s) (worst ${round6(worstSignedGapMm)} mm at f${worstFrame})`,
        });
      }
      if (saturatedFrames > 0) {
        defects.push({
          type: "suspension_clamp_saturated",
          actorId: targetId,
          frame: firstSaturatedFrame,
          timeS: round6(firstSaturatedFrame / safeFps),
          maxSuspensionLocal: round6(maxSuspensionLocal),
          limitLocal: maxSuspensionTravelLocal,
          saturatedFrames,
          detail: `Actor ${targetId} saturated ±${maxSuspensionTravelLocal} suspension travel on ${saturatedFrames} frame(s) (first at f${firstSaturatedFrame})`,
        });
      }
    }
  }

  return {
    schema: "bluedraft.physics.qa.v1",
    ok: defects.length === 0,
    frames: frames.length,
    actorId: targetId,
    maxSpeedMps: round6(maxSpeed),
    minSpeedMps: Number.isFinite(minSpeed) ? round6(minSpeed) : 0,
    maxAccelMps2: round6(maxAccel),
    maxWheelSlipM: round6(maxWheelSlipM),
    hasFullStop: fullStopRuns.length > 0,
    fullStopRuns,
    ...(contactSummary ? { contactSummary } : {}),
    defects,
  };
}
