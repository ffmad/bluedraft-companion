import { Vector3 } from "three";
import type { Point } from "../../packages/viewer/cameraPath.ts";
export type Trail = { plane: "top" | "front"; knots: Point[]; smooth: boolean; back: boolean };
export const MAX_KNOTS = 48;
const dist = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
const mix = (a: Point, b: Point, t: number): Point => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
/** Keep deliberate bends, remove finger jitter in display pixels, and
 * bound playback cost independently of the input device's sampling rate. */
export function simplifyTrail(pts: Point[], tolerance: number) {
  if (pts.length < 3) return pts.slice();
  const keep = [0, pts.length - 1];
  while (keep.length < MAX_KNOTS) {
    let best = tolerance,
      at = -1,
      into = -1;
    for (let i = 1; i < keep.length; i++) {
      const a = pts[keep[i - 1]],
        b = pts[keep[i]],
        v = new Vector3(...b).sub(new Vector3(...a));
      const len = v.lengthSq();
      for (let j = keep[i - 1] + 1; j < keep[i]; j++) {
        const c = pts[j],
          u = len
            ? Math.min(1, Math.max(0, ((c[0] - a[0]) * v.x + (c[1] - a[1]) * v.y + (c[2] - a[2]) * v.z) / len))
            : 0;
        const d = dist(c, mix(a, b, u));
        if (d > best) {
          best = d;
          at = j;
          into = i;
        }
      }
    }
    if (at < 0) break;
    keep.splice(into, 0, at);
  }
  return keep.map((i) => pts[i]);
}
const paths = new WeakMap<Trail, { points: Point[]; cumulative: number[]; total: number }>();
/** A corner cut stays within the convex hull of its neighbours. Unlike
 * an interpolating cubic it cannot throw a prop past the drawn extrema. */
export function trailArc(t: Trail) {
  const original = paths.get(t);
  if (original) return original;
  let points = t.knots;
  if (t.smooth && points.length > 2)
    for (let k = 0; k < 3; k++) {
      const next = [points[0]];
      for (let i = 1; i < points.length; i++) {
        next.push(mix(points[i - 1], points[i], 0.23), mix(points[i - 1], points[i], 0.77));
      }
      next.push(points.at(-1)!);
      points = next;
    }
  let total = 0;
  const cumulative = points.map((p, i) => (i ? (total += dist(points[i - 1], p)) : 0));
  const curve = { points, cumulative, total };
  paths.set(t, curve);
  return curve;
}
export function pointOnTrail(trail: Trail, progress: number): Point {
  const { points, cumulative, total } = trailArc(trail);
  if (progress <= 0 || total < 1e-10) return points[0];
  if (progress >= 1) return points.at(-1)!;
  const d = total * progress;
  let lo = 0,
    hi = points.length - 1;
  while (hi > lo + 1) {
    const j = (lo + hi) >> 1;
    if (cumulative[j] < d) lo = j;
    else hi = j;
  }
  return mix(points[lo], points[hi], (d - cumulative[lo]) / Math.max(1e-14, cumulative[hi] - cumulative[lo]));
}
/** Short symmetric acceleration and braking ramps, constant speed on
 * the middle 70%. Travel back along the same path on request. */
export function trailAt(trail: Trail, relativeTime: number) {
  const p = Math.max(0, Math.min(relativeTime, 1));
  const f = trail.back ? 1 - Math.abs(2 * p - 1) : p;
  const ease = 0.15;
  const s = Math.min(f, 1 - f);
  const t = (s < ease ? (s * s) / (2 * ease) : s - ease / 2) / (1 - ease);
  return pointOnTrail(trail, f <= 0.5 ? t : 1 - t);
}
