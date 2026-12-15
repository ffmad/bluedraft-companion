import type { Environment, Passage, V3, View } from "./document.ts";
import { clamp } from "./document.ts";
import type { Field } from "./field.ts";
import { inside, local, type Box } from "./navigation.ts";

// Clip against the actual oriented envelope. Sampling points alone can skip
// a thin panel entirely on a long flight.
export function crosses(a: V3, b: V3, o: Box, radius = 0.14) {
  const c = Math.cos(o.yaw),
    s = Math.sin(o.yaw);
  const x = a[0] - o.x,
    z = a[2] - o.z,
    dx = b[0] - a[0],
    dz = b[2] - a[2];
  let enter = 0,
    exit = 1;
  function intersects(p: number, d: number, h: number) {
    h += radius;
    if (Math.abs(d) < 1e-10) return Math.abs(p) <= h;
    const k = (-h - p) / d,
      j = (h - p) / d;
    enter = Math.max(enter, Math.min(k, j));
    exit = Math.min(exit, Math.max(k, j));
    return enter <= exit;
  }
  return (
    intersects(a[1] - o.y - 0.5 * o.height, b[1] - a[1], o.height / 2) &&
    intersects(c * x - s * z, c * dx - s * dz, o.width / 2) &&
    intersects(s * x + c * z, s * dx + c * dz, o.depth / 2)
  );
}
export const transitPoint = (a: V3, b: V3, t: number, lift: number): V3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t + Math.sin(Math.PI * t) * lift,
  a[2] + (b[2] - a[2]) * t,
];
export function flight(env: Environment, field: Field, from: View, to: View, blocks: Box[]) {
  const a = from.eye,
    b = to.eye;
  const room = ([x, y, z]: V3) => env.stage.corridors.find((p) => inside(p, x, z) && y < p.at[1] + p.height);
  const covered = room(a);
  if (covered !== room(b)) return null;
  const [u, v, w] = from.target.map((p, i) => p - a[i]);
  const [x, y, z] = to.target.map((p, i) => p - b[i]);
  // Don't interpolate through an inverted look direction.
  if (u * x + v * y + w * z < -0.66 * Math.hypot(u, v, w) * Math.hypot(x, y, z)) return null;
  const distance = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const steps = clamp(Math.ceil(distance / Math.max(0.12, 0.42 * field.pitch)), 8, 768);
  let lift = !covered && distance > 18 ? 1.5 : 0;
  if (!covered)
    for (let k = 1; k < steps; k++) {
      const t = k / steps,
        [x, y, z] = transitPoint(a, b, t, 0);
      if (!field.contains(x, z)) continue;
      const e = field.surface(x, z);
      if (!e.cut) lift = Math.max(lift, (e.y + 0.17 - y) / Math.sin(Math.PI * t));
      if (lift > Math.max(0.5, distance * 0.4)) return null;
    }
  // Test the complete path ahead of time. A clean cut is preferable to
  // jumping up in the middle of a transition or passing through a wall.
  let last = a;
  for (let k = 1; k <= steps; k++) {
    const next = transitPoint(a, b, k / steps, lift);
    if (blocks.some((o) => crosses(last, next, o))) return null;
    last = next;
  }
  return { lift, duration: clamp(0.34 + Math.sqrt(distance) * 0.057, 0.36, 0.99) };
}
// Ease an exterior camera behind the subject before entering a passage.
// Start the blend far enough away to finish before crossing the threshold.
export function boomFreedom(passages: Passage[], x: number, z: number, length: number) {
  let free = 1;
  for (const p of passages) {
    const q = local(p.at, p.yaw, x, z);
    const d = Math.hypot(Math.max(0, Math.abs(q.x) - 0.5 * p.width), Math.max(0, q.z - 1.6, -p.depth - q.z));
    const u = clamp((d - 1.6) / (2.15 * length));
    free = Math.min(free, u * u * (3 - 2 * u));
  }
  return free;
}
