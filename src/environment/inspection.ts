import type { Environment, Placed } from "./document.ts";
import type { Field, Route } from "./field.ts";
import { groundConflict, clearance, vehiclePose, type Box, type VehiclePose } from "./navigation.ts";

export interface Proximity {
  label: string;
  at: number;
  gap: number;
}
export interface RouteConflict {
  from: number;
  to: number;
  label: string;
}
export interface RouteCheck {
  path: string;
  actor: string;
  from: number;
  to: number;
  samples: number;
  spacing: number;
  maxGrade: number;
  clear: boolean;
  near: Proximity[];
  blocked: RouteConflict[];
  buffer: number;
}
// Sample the same contact model as Drive. Station values use metres along
// the source path (the playhead displays metres since the first safe centre).
// This is a bounded set check. Material effects, foliage and individual
// triangles aren't colliders. A positive gap is a separating-axis lower bound.
export function checkRoute(
  env: Environment,
  field: Field,
  route: Route,
  actor: Placed,
  box: (pose: VehiclePose) => Box,
  blocks: Box[],
  from: number,
  to: number,
): RouteCheck {
  if (!actor.ride) throw Error("Choose a model with a path.");
  const buffer = 0.035;
  const count = Math.max(1, Math.min(8192, Math.ceil((to - from) / 0.125)));
  const spacing = (to - from) / count;
  const near = new Map<string, Proximity>(),
    blocked: RouteConflict[] = [];
  const radii = blocks.map((o) => Math.hypot(o.width, o.depth) * 0.5 + 4);
  let maxGrade = 0,
    last: RouteConflict | undefined;
  if (to <= from) blocked.push({ from, to: from, label: "Path shorter than model" });
  for (let k = 0; k <= count && to > from; k++) {
    const at = from + (to - from) * (k / count),
      pose = vehiclePose(env, field, route, actor, at);
    const subject = box(pose),
      radius = Math.hypot(subject.width, subject.depth) * 0.5;
    maxGrade = Math.max(maxGrade, Math.abs(pose.grade));
    let issue = "";
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      // Broad phase rejection avoids the trig-heavy box test on far fixtures.
      if ((subject.x - b.x) ** 2 + (subject.z - b.z) ** 2 > (radii[i] + radius) ** 2) continue;
      const gap = clearance(subject, b);
      if (gap < buffer && !issue) issue = b.label;
      const best = near.get(b.label);
      if (gap < 2.5 && (!best || gap < best.gap)) near.set(b.label, { label: b.label, at, gap });
    }
    if (!issue) issue = groundConflict(env, field, subject);
    if (!issue) {
      last = undefined;
      continue;
    }
    if (issue === last?.label) last.to = at;
    else {
      last = { label: issue, from: at, to: at };
      blocked.push(last);
    }
  }
  return {
    path: actor.ride.path,
    actor: actor.id,
    from,
    to,
    samples: to > from ? count + 1 : 0,
    spacing,
    maxGrade,
    clear: blocked.length === 0,
    buffer,
    blocked,
    near: [...near.values()].sort((a, b) => a.at - b.at),
  };
}
