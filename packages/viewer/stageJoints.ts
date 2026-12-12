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
  return j.range[0] < 0 && j.range[1] > 0 ? 0 : (j.range[0] ?? 0);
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
