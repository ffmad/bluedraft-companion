import type { BlueprintJoint } from "./types.ts";
import { position, standards, swingSeries, type Params } from "./response.ts";
import { openingProgress } from "./videoMotion.ts";
import { releaseDomain } from "./release.ts";
import { isMomentaryJoint } from "../viewer/stageJoints.ts";

export type Mechanism = {
  jointId: string;
  domain: "swing" | "slide";
  construction: "hanging" | "metal" | "wood" | "polymer" | "roller";
  sizeMm: number;
  max: number;
  mm: number;
  direction: number;
  rest: number;
};
export type Demonstration = { fraction: number; correction: number; gesture: boolean };
export type MotionReading = {
  mechanism: Mechanism;
  version: string;
  basis: "standard" | "video" | "measured" | "local" | "project" | "personal" | "ignored";
  params: Params;
  example: Demonstration;
  fromVideo: boolean;
  cycles?: number;
  owned: boolean;
  projectBound: boolean;
  canExport: boolean;
  canForget: boolean;
  canRemoveVideo: boolean;
  canDismiss: boolean;
  sourceGesture: boolean;
};
type Part = { id: string; pos: number[]; size: number[]; mass_g?: number; material_class?: string; role?: string };
type Assembly = {
  joints?: BlueprintJoint[];
  parts?: Part[];
  units?: string;
  sim?: unknown;
  sequences?: unknown[];
  bodies?: unknown[];
  passed?: boolean;
  fail_count?: number;
};

function finiteVector(a: number[]) {
  return Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
}

// A conservative automatic match. Never guess which joint a clip describes.
// Keep authored motors, sequences, linked mechanisms and constraints in charge.
export function passiveMechanism(blueprint: Assembly): Mechanism | null {
  if (
    !blueprint ||
    blueprint.passed === false ||
    blueprint.fail_count ||
    blueprint.sim ||
    blueprint.sequences?.length ||
    blueprint.bodies?.length ||
    blueprint.joints?.length !== 1 ||
    !Array.isArray(blueprint.parts)
  )
    return null;
  const mm = blueprint.units === "mm" ? 1 : blueprint.units === "cm" ? 10 : blueprint.units === "m" ? 1000 : 0;
  const j = blueprint.joints[0];
  // Studio emits ping_pong even for an otherwise unprogrammed hinge.
  // It is the default demonstration loop, not a drive or a spring.
  if (
    !mm ||
    !j?.id ||
    !finiteVector(j.axis) ||
    !finiteVector(j.pivot) ||
    !Array.isArray(j.range) ||
    j.range.length !== 2 ||
    !j.range.every(Number.isFinite) ||
    !Array.isArray(j.part_ids) ||
    !j.part_ids.length ||
    j.freq_hz ||
    (j.motion_profile && j.motion_profile !== "ping_pong") ||
    j.animation_clip ||
    isMomentaryJoint(j) ||
    Math.abs(Math.hypot(...j.axis) - 1) > 0.001
  )
    return null;
  const domain = releaseDomain(j);
  if (!domain) return null;
  const ids = new Set(j.part_ids);
  const moving = blueprint.parts.filter((p) => ids.has(p.id));
  if (
    !moving.length ||
    moving.length !== j.part_ids.length ||
    moving.some((p) => !finiteVector(p.pos) || !finiteVector(p.size) || p.size.some((l) => l <= 0))
  )
    return null;
  const lo = Math.min(...j.range),
    hi = Math.max(...j.range),
    rest = j.initial ?? 0;
  if (!Number.isFinite(rest) || lo > rest || hi < rest) return null;
  const base = { jointId: j.id, mm, rest };
  if (domain === "swing") {
    const max = Math.min(60, hi, -lo);
    if (max < 4 || Math.max(hi, -lo) > 110) return null;
    // I / (mass * distance to COM), using solved part masses and box inertia.
    // Scale-aware approximation for non-box parts, never treated as metrology.
    let moment = 0,
      weight = 0,
      offset = 0;
    for (const p of moving) {
      const [dx, dy, dz] = p.pos.map((v, i) => (v - j.pivot[i]) * mm);
      const across = dx * j.axis[2] - dz * j.axis[0];
      const [w, h, d] = p.size.map((v) => v * mm);
      const mass = p.mass_g ?? (w * h * d) / 1000;
      if (!Number.isFinite(mass) || mass < 0) return null;
      moment += mass * (dy * dy + across * across + (h * h + (w * j.axis[2]) ** 2 + (d * j.axis[0]) ** 2) / 12);
      weight -= mass * dy;
      offset += mass * across;
    }
    if (!(weight > 0) || Math.abs(offset) > 0.08 * weight) return null;
    const sizeMm = moment / weight;
    if (!(sizeMm >= 50 && sizeMm <= 2000)) return null;
    return { ...base, domain, construction: "hanging", sizeMm, max, direction: 1 };
  }
  const max = Math.max(hi - rest, rest - lo),
    sizeMm = max * mm;
  if (domain !== "slide" || sizeMm < 5 || sizeMm > 10000 || Math.min(hi - rest, rest - lo) > 0.001 * max) return null;
  const material = String(
    moving.slice().sort((a, b) => a.pos[1] - a.size[1] / 2 - b.pos[1] + b.size[1] / 2)[0].material_class,
  ).toLowerCase();
  const construction = /metal|steel|aluminum|aluminium|brass/.test(material)
    ? "metal"
    : /wood|timber/.test(material)
      ? "wood"
      : /polymer|plastic/.test(material)
        ? "polymer"
        : null;
  return construction
    ? { ...base, domain, construction, sizeMm, max, direction: hi - rest >= rest - lo ? 1 : -1 }
    : null;
}

// Project the whole permitted path at pickup. Measure the nearest point
// on its segments at each drag event. A short/edge-on path should use the
// existing precision control instead of amplifying a few pixels of noise.
export function followHandle(
  points: { x: number; y: number; value: number }[],
  x: number,
  y: number,
  prior: number,
): number | null {
  let nearest = Infinity,
    travel = 0,
    result = prior;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i],
      dx = b.x - a.x,
      dy = b.y - a.y;
    const n = dx * dx + dy * dy;
    if (n < 1e-6) continue;
    travel += Math.sqrt(n);
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / n));
    const value = a.value + t * (b.value - a.value);
    const cost = (x - a.x - t * dx) ** 2 + (y - a.y - t * dy) ** 2;
    if (
      cost < nearest - 0.01 ||
      (Math.abs(cost - nearest) <= 0.01 && Math.abs(value - prior) < Math.abs(result - prior))
    ) {
      nearest = cost;
      result = value;
    }
  }
  return Number.isFinite(nearest) && Number.isFinite(travel) && travel >= 42 ? result : null;
}

export const normalExample: Demonstration = { fraction: 0.58, correction: 0, gesture: false };
export function responseParams(domain: Mechanism["domain"], params: Params, correction: number): Params {
  const rate = 1.65 ** correction;
  return domain === "swing"
    ? { ...params, damping: Math.min(6, params.damping * rate) }
    : { ...params, friction: Math.min(2, params.friction * rate), damping: Math.min(20, params.damping * rate) };
}
// A demonstration captures preferred excursion, not a synthetic material test.
// For slides, infer a launch speed from the demonstrated stop and neutral contact
// model. Replaying that same launch with a different contact changes its stop.
export const previewDuration = (m: Mechanism, params: Params = {}, correction = 0) =>
  m.domain === "swing" ? 12 : Math.ceil(Math.max(1.5, (params.seconds ?? 0) / 1.24 ** correction + 0.25) * 10) / 10;
export function previewValues(m: Mechanism, params: Params, demo: Demonstration, times: number[]) {
  const p = responseParams(m.domain, params, demo.correction);
  if (m.domain === "swing") return swingSeries(m.max * demo.fraction, times, p, m.sizeMm);
  const target = m.sizeMm * Math.abs(demo.fraction);
  let a = 0,
    b = 15000;
  for (let i = 0; i < 22; i++) {
    const v = (a + b) / 2;
    if (position(v, 5, standards.slide) > target) b = v;
    else a = v;
  }
  // A demonstrated slide is a pacing cue. It says nothing about real friction.
  // Keep the corrected stop and apply only the observed progress over time.
  const stop = Math.min(m.sizeMm, Math.max(0, position(a, 5, p)));
  return times.map((t) => {
    const distance = p.seconds
      ? stop * openingProgress((t * 1.24 ** demo.correction) / p.seconds, p.curve)
      : Math.min(m.sizeMm, Math.max(0, position(a, t, p)));
    return m.rest + (m.direction * distance) / m.mm;
  });
}

export function captureExcursion(m: Mechanism, position: number): Demonstration | null {
  const fraction = ((position - m.rest) * m.direction) / m.max;
  if (
    !Number.isFinite(fraction) ||
    Math.abs(fraction) < 0.04 ||
    Math.abs(fraction) > 1.00001 ||
    (m.domain === "slide" && fraction < 0)
  )
    return null;
  return { fraction: Math.round(fraction * 10000) / 10000, correction: 0, gesture: true };
}
