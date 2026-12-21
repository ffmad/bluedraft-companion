// One set of coupling rules for the local and published stages.
import type { BlueprintJoint } from "../simulation/types";

export function isAngularJoint(j: BlueprintJoint): boolean {
  const k = (j.kind || "").toLowerCase();
  return (
    k === "hinge" ||
    k === "spin" ||
    k === "pop_pivot" ||
    k === "screw" ||
    k === "oscillate" ||
    k === "bayonet"
  );
}

export function isMomentaryJoint(j: BlueprintJoint): boolean {
  if (j.motion_profile === "momentary") return true;
  if (j.motion_profile) return false;
  return /pusher|button|trigger|shutter/i.test(j.id);
}

export function isContinuousOrFlybackJoint(j: BlueprintJoint): boolean {
  if (j.motion_profile === "continuous" || j.motion_profile === "flyback") return true;
  return j.kind === "spin" || j.kind === "oscillate";
}

export function defaultJointRestValue(j: BlueprintJoint): number {
  if (typeof j.initial === "number" && Number.isFinite(j.initial)) return j.initial;
  if ((j.kind || "").toLowerCase() === "oscillate") {
    return 0.5 * ((j.range[0] ?? 0) + (j.range[1] ?? 0));
  }
  return j.range[0] < 0 && j.range[1] > 0 ? 0 : (j.range[0] ?? 0);
}

/** True only when child shares at least one part_id with its direct parent_joint
 * (e.g. a pull+spin watch crown or dual-axis rocker), distinguishing same-part
 * stacked 2-DOF controls from distinct-link articulated chains (e.g. lamp arm -> head). */
export function isSamePartStackedChild(
  parent: BlueprintJoint,
  child: BlueprintJoint | null | undefined,
): boolean {
  if (!child || child.parent_joint !== parent.id) return false;
  const parentParts = new Set((parent.part_ids || []).map((p) => p.toLowerCase()));
  return (child.part_ids || []).some((p) => parentParts.has(p.toLowerCase()));
}

/** Deterministic profile-aware demo evaluator shared by Stage3D Play Demo and unit tests. */
export function evalDemoJointValue(
  j: BlueprintJoint,
  idx: number,
  demoClock: number,
  cycle: number,
  stagger: number,
  openSpan: number,
  peakEnd: number,
): number {
  const [lo, hi] = j.range;
  const kind = (j.kind || "hinge").toLowerCase();
  if (kind === "oscillate") {
    const freq = j.freq_hz ?? 4.0;
    const mid = (lo + hi) * 0.5;
    const amp = (hi - lo) * 0.5;
    return mid + Math.sin(demoClock * Math.PI * 2 * freq) * amp;
  }
  if (isMomentaryJoint(j)) {
    const rest = defaultJointRestValue(j);
    const pulseStart = idx * stagger;
    const pulseDur = 0.35;
    if (cycle >= pulseStart && cycle < pulseStart + pulseDur) {
      const u = (cycle - pulseStart) / pulseDur;
      const tri = u < 0.4 ? u / 0.4 : 1 - (u - 0.4) / 0.6;
      const target = Math.abs(hi - rest) >= Math.abs(lo - rest) ? hi : lo;
      return rest + (target - rest) * (tri * tri * (3 - 2 * tri));
    }
    return rest;
  }
  if (j.motion_profile === "continuous" || (kind === "spin" && !j.motion_profile && Math.abs(hi - lo) >= 359)) {
    const dur = Math.max(0.25, j.duration_s || 2.4);
    const u = ((demoClock / dur) % 1 + 1) % 1;
    return lo + (hi - lo) * u;
  }
  if (j.motion_profile === "flyback") {
    const start = idx * stagger;
    const span = Math.max(1.8, j.duration_s || 2.4);
    if (cycle >= start && cycle < start + span) {
      const u = (cycle - start) / span;
      return lo + (hi - lo) * u;
    }
    if (cycle >= start + span && cycle < start + span + 0.14) {
      const u = (cycle - (start + span)) / 0.14;
      return hi + (lo - hi) * (1 - Math.pow(1 - u, 4));
    }
    return lo;
  }
  if (j.motion_profile === "ratchet_step") {
    const start = idx * stagger;
    const closeStart = peakEnd - idx * (stagger * 0.25);
    let u = 0;
    if (cycle >= start && cycle < start + openSpan) u = (cycle - start) / openSpan;
    else if (cycle >= start + openSpan && cycle < closeStart) u = 1;
    else if (cycle >= closeStart && cycle < closeStart + openSpan) u = 1 - (cycle - closeStart) / openSpan;
    u = Math.max(0, Math.min(1, u));
    const step = Math.max(1e-3, j.step_deg ?? Math.abs(hi - lo));
    const count = Math.max(1, Math.round(Math.abs(hi - lo) / step));
    const scaled = u * count;
    const idxStep = Math.min(count - 1, Math.floor(scaled));
    const frac = scaled - idxStep;
    const click = Math.min(1, frac / 0.35);
    const easedClick = click * click * (3 - 2 * click);
    const progress = u >= 1 ? 1 : (idxStep + easedClick) / count;
    return lo + (hi - lo) * Math.max(0, Math.min(1, progress));
  }
  const start = idx * stagger;
  const closeStart = peakEnd - idx * (stagger * 0.25);
  let t = 0;
  if (cycle >= start && cycle < start + openSpan) t = (cycle - start) / openSpan;
  else if (cycle >= start + openSpan && cycle < closeStart) t = 1;
  else if (cycle >= closeStart && cycle < closeStart + openSpan) t = 1 - (cycle - closeStart) / openSpan;
  t = Math.max(0, Math.min(1, t));
  const eased = t * t * (3 - 2 * t);
  return lo + (hi - lo) * eased;
}

export function isBipolarMomentary(j: BlueprintJoint): boolean {
  return isMomentaryJoint(j) && j.range[0] < 0 && j.range[1] > 0;
}

export function driveJoints(
  changedDriverId: string, joints: readonly BlueprintJoint[], jointValues: Record<string, number>,
  prevDriverPressed: Map<string, boolean>, runningTriggers: Set<string>,
  requestRender: (frames: number) => void, visited = new Set<string>()
) {
  if (visited.has(changedDriverId)) return;
  visited.add(changedDriverId);
  const driverDef = joints.find((x) => x.id === changedDriverId);
  if (!driverDef) return;
  const driverVal = jointValues[changedDriverId] ?? driverDef.range[0] ?? 0;
  const [dLo, dHi] = driverDef.range;
  const dSpan = dHi - dLo || 1;
  const dNorm = (driverVal - dLo) / dSpan;
  const isPressed = dNorm >= 0.55;
  const wasPressed = prevDriverPressed.get(changedDriverId) ?? false;
  const risingEdge = isPressed && !wasPressed;
  prevDriverPressed.set(changedDriverId, isPressed);

  for (const child of joints) {
    const link = child.driven_by;
    if (!link || link.driver !== changedDriverId) continue;

    // Optional mechanical gate (e.g. wind_crown only drives hands when pull_crown_set >= 1.2mm)
    if (link.gate_joint) {
      const gateVal = jointValues[link.gate_joint] ?? 0;
      if (link.gate_min != null && gateVal < link.gate_min) continue;
    }

    const mode = link.mode || "gear";
    if (mode === "gear") {
      const [cLo] = child.range;
      if (visited.has(child.id)) continue;
      jointValues[child.id] = cLo + (driverVal - dLo) * link.ratio;
      driveJoints(child.id, joints, jointValues, prevDriverPressed, runningTriggers, requestRender, visited);
    } else if (mode === "step" && risingEdge) {
      const step = child.step_deg ?? link.ratio ?? 36;
      const cur = jointValues[child.id] ?? child.range[0] ?? 0;
      jointValues[child.id] = (cur + step) % 360;
    } else if (mode === "trigger_start" && risingEdge) {
      if (runningTriggers.has(child.id)) runningTriggers.delete(child.id);
      else runningTriggers.add(child.id);
      requestRender(4);
    } else if (mode === "trigger_reset" && risingEdge) {
      runningTriggers.delete(child.id);
      jointValues[child.id] = child.range[0] ?? 0;
    }
  }
}
