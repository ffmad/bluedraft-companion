import type { Field, Route } from "./field.ts";
import { type Environment, type Passage, type Placed, type V3, rad, clamp } from "./document.ts";

export interface Box {
  x: number;
  z: number;
  y: number;
  yaw: number;
  width: number;
  depth: number;
  height: number;
  label: string;
}
export interface VehiclePose {
  x: number;
  z: number;
  y: number;
  pitch: number;
  yaw: number;
  bank: number;
  travel: number;
  grade: number;
}
export function local(at: V3, yaw: number, x: number, z: number) {
  const c = Math.cos(rad * yaw),
    s = Math.sin(rad * yaw),
    dx = x - at[0],
    dz = z - at[2];
  return { x: dx * c - dz * s, z: dx * s + dz * c };
}
export function inside(p: Passage, x: number, z: number, margin = 0) {
  const r = local(p.at, p.yaw, x, z);
  return r.z <= 1.6 - margin && r.z >= -p.depth + margin && Math.abs(r.x) <= p.width / 2 - margin;
}
export function floorAt(env: Environment, field: Field, x: number, z: number) {
  const c = env.stage.corridors.find((v) => inside(v, x, z));
  if (c) return c.at[1] + 0.013;
  const s = field.surface(x, z);
  return field.contains(x, z) && !s.cut ? s.y : null;
}
// Solve the front and rear chord in world space, including both tyre tracks.
// The road may turn under the wheelbase. In that case use the chord rather
// than the tangent at the vehicle's origin to orient the body.
export function vehiclePose(env: Environment, field: Field, route: Route, p: Placed, s: number): VehiclePose {
  const ride = p.ride!,
    front = ride.front * p.scale,
    rear = ride.rear * p.scale;
  const a = route.sample(s + front),
    b = route.sample(s + rear);
  const yaw = Math.atan2(a.x - b.x, a.z - b.z);
  const sn = Math.sin(yaw),
    cs = Math.cos(yaw);
  const t = -rear / (front - rear);
  const x = b.x + (a.x - b.x) * t + cs * (ride.offset || 0),
    z = b.z + (a.z - b.z) * t - sn * (ride.offset || 0);
  const w = Math.max(0.01, ((ride.track || 0) * p.scale) / 2);
  const height = (u: number, v: number) =>
    floorAt(env, field, x + sn * u + cs * v, z + cs * u - sn * v) ?? route.sample(s + u).y;
  const fl = height(front, -w),
    fr = height(front, w),
    rl = height(rear, -w),
    rr = height(rear, w);
  const fa = (fl + fr) / 2,
    ra = (rl + rr) / 2,
    grade = (fa - ra) / (front - rear);
  const bank = ride.track ? Math.atan2((fr - fl + rr - rl) * 0.5, 2 * w) : 0;
  return { x, z, y: ra + (fa - ra) * t, yaw, pitch: -Math.atan(grade), bank, grade, travel: s };
}
export function extension(env: Environment, route: Route) {
  // Extend only along a straight, aligned, connected passage.
  const f = route.sample(route.length);
  for (const p of env.stage.corridors) {
    const loc = local(p.at, p.yaw, f.x, f.z);
    if (
      Math.abs(loc.x) < p.width * 0.35 &&
      loc.z >= -p.depth &&
      loc.z < 6 &&
      f.tx * Math.sin(p.yaw * rad) + f.tz * Math.cos(p.yaw * rad) < -0.996
    )
      return Math.max(0, loc.z + p.depth);
  }
  return 0;
}
// Include the passage continuation and traversable ends in map picks.
export function nearestStation(route: Route, x: number, z: number, start: number, end: number) {
  const base = route.nearest(x, z),
    a = clamp(base.s, start, end),
    q = route.sample(a);
  const d = Math.hypot(q.x - x, q.z - z);
  if (end <= route.length) return { s: a, d };
  const origin = route.sample(route.length);
  const s = clamp(
    (x - origin.x) * origin.tx + (z - origin.z) * origin.tz + route.length,
    Math.max(start, route.length),
    end,
  );
  const foot = route.sample(s);
  const other = Math.hypot(foot.x - x, foot.z - z);
  return other < d ? { s, d: other } : { s: a, d };
}
export function rect(
  at: V3,
  yaw: number,
  width: number,
  depth: number,
  height: number,
  label: string,
  side = 0,
  distance = 0,
): Box {
  return {
    x: at[0] + side * Math.cos(yaw) + distance * Math.sin(yaw),
    z: at[2] + distance * Math.cos(yaw) - side * Math.sin(yaw),
    y: at[1],
    yaw,
    width,
    depth,
    height,
    label,
  };
}
// Separating axes of both footprints. Positive values mean open space.
export function clearance(a: Box, b: Box) {
  const dx = b.x - a.x,
    dz = b.z - a.z,
    c = Math.abs(Math.cos(b.yaw - a.yaw)),
    s = Math.abs(Math.sin(b.yaw - a.yaw));
  const ax = Math.cos(a.yaw),
    az = Math.sin(a.yaw),
    bx = Math.cos(b.yaw),
    bz = Math.sin(b.yaw);
  return Math.max(
    Math.abs(dx * ax - dz * az) - (a.width + b.width * c + b.depth * s) * 0.5,
    Math.abs(dx * az + dz * ax) - (a.depth + b.width * s + b.depth * c) * 0.5,
    Math.abs(dx * bx - dz * bz) - (b.width + a.width * c + a.depth * s) * 0.5,
    Math.abs(dx * bz + dz * bx) - (b.depth + a.width * s + a.depth * c) * 0.5,
    a.y - b.y - b.height,
    b.y - a.y - a.height,
  );
}
export function walls(env: Environment, field: Field) {
  const out: Box[] = [];
  for (const p of env.stage.corridors) {
    for (const sign of [-1, 1])
      out.push(
        rect(
          p.at,
          p.yaw * rad,
          1.3,
          p.depth + 0.8,
          p.height + 1,
          "Gallery wall",
          sign * (p.width / 2 + 0.18),
          -p.depth / 2 + 0.4,
        ),
      );
    out.push(rect(p.at, p.yaw * rad, p.width + 2, 0.56, p.height + 1, "End wall", 0, -p.depth));
    // Include the light battens below the lid, as well as the concrete roof.
    out.push(
      rect(
        [p.at[0], p.at[1] + p.height - 0.293, p.at[2]],
        p.yaw * rad,
        p.width + 0.63,
        p.depth + 1.8,
        0.834,
        "Ceiling",
        0,
        -p.depth * 0.5 + 0.32,
      ),
    );
  }
  for (const line of env.stage.lines ?? []) {
    const [x, y, z] = line.from,
      [u, v, w] = line.to,
      d = Math.hypot(x - u, z - w);
    const continuous = line.kind === "rail" || line.kind === "wall";
    const n = Math.max(1, Math.ceil(d / line.interval));
    for (let i = 0; i <= (continuous ? n - 1 : d < 0.01 ? 0 : n); i++) {
      const t = continuous ? (i + 0.5) / n : i / n,
        a = x + (u - x) * t,
        b = z + (w - z) * t,
        h = y + (v - y) * t + (line.fixed ? 0 : field.surface(a, b).y);
      out.push(
        rect(
          [a, h - 0.25, b],
          Math.atan2(u - x, w - z),
          line.width,
          continuous ? d / n : line.width,
          line.height + 0.25,
          line.kind,
        ),
      );
    }
  }
  return out;
}
export function obstacle(p: Placed, box: Box, progress: number) {
  if (!p.opening) return [box];
  const aperture = Math.max(0.001, p.opening[0] * p.scale * progress),
    tall = p.opening[1] * p.scale;
  const leaf = Math.max(0.001, (box.width - aperture) / 2);
  const at: V3 = [box.x, box.y, box.z];
  const blocks = [-1, 1].map((sign) =>
    rect(at, box.yaw, leaf, box.depth, box.height, p.label, (sign * (leaf + aperture)) / 2),
  );
  blocks.push({ ...box, y: box.y + tall, height: Math.max(0.01, box.height - tall) });
  return blocks;
}
export function obstruction(env: Environment, field: Field, subject: Box, blocks: Box[], margin = 0.035) {
  for (const b of blocks) if (clearance(subject, b) < margin) return b.label;
  return groundConflict(env, field, subject);
}
export function groundConflict(env: Environment, field: Field, subject: Box) {
  const c = Math.cos(subject.yaw),
    s = Math.sin(subject.yaw);
  for (const a of [-0.5, 0.5])
    for (const b of [-0.5, 0.5]) {
      const x = subject.x + subject.width * a * c + subject.depth * b * s,
        z = subject.z + subject.depth * b * c - subject.width * a * s;
      const y = floorAt(env, field, x, z);
      if (y === null) return "Site boundary";
      if (Math.abs(y - subject.y) > Math.max(0.49, 0.175 * subject.depth)) return "Steep ground";
    }
  return "";
}
