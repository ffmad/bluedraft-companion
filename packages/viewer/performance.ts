import { Vector3 } from "three";
import { blendCamera, type CameraPose, type Point } from "./cameraPath.ts";
export type ViewSample = {
  aspect?: number;
  lamp?: import("./relight.ts").Lamp;
  caption?: string;
  frame: number;
  camera: CameraPose;
  spread: number;
  joints: Record<string, number>;
};
export type ViewTake = {
  film?: "product" | "interior";
  tour?: boolean;
  walk?: boolean;
  backdrop?: "paper" | "midnight" | "studio" | "blueprint";
  lighting?: "studio" | "bright" | "fixed";
  lamp?: import("./relight.ts").Lamp;
  aspect: number;
  samples: ViewSample[];
  dark?: boolean;
  subject?: string;
  joint?: string;
};
export function nearCamera(src: CameraPose, origin: Point, aspect: number, destination: number): CameraPose {
  const local = (p: Point) => new Vector3(...p).sub(new Vector3(...origin));
  const target = local(src.target);
  // When the output is narrower, widen the vertical field instead of
  // dollying backwards through an object behind the camera.
  const tangent = Math.tan((src.fov * Math.PI) / 360) * Math.max(1, aspect / destination);
  const fov = Math.min(129, (Math.atan(tangent) * 360) / Math.PI);
  return {
    target: target.toArray(),
    eye: local(src.eye)
      .sub(target)
      .multiplyScalar(fov < 129 ? 1 : Math.max(1, tangent / Math.tan((fov * Math.PI) / 360)))
      .add(target)
      .toArray(),
    fov,
  };
}
export type Channels = Record<string, number>;
/** Explicit continuous revolute channels only. A hinge with a large
 * excursion still has a mechanical stop, so its values are left intact. */
export function freeSpin(j: { kind?: string; range: readonly number[] }) {
  return j.kind === "spin" && Math.abs(Math.abs(j.range[1] - j.range[0]) - 360) <= 1;
}
export function unwrapSpin(samples: ViewSample[], keys: readonly string[]) {
  if (!keys.length) return samples;
  let prev: Channels = {};
  return samples.map((s) => {
    const joints = { ...s.joints };
    for (const k of keys)
      if (Number.isFinite(joints[k]) && Number.isFinite(prev[k])) {
        const d = joints[k] - prev[k];
        if (Math.abs(d) > 180) joints[k] -= 360 * Math.round(d / 360);
      }
    prev = joints;
    return { ...s, joints };
  });
}
const gap = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export function distanceToGesture(sample: ViewSample, a: ViewSample, b = a, range: Channels = {}) {
  const t = b.frame > a.frame ? (sample.frame - a.frame) / (b.frame - a.frame) : 0;
  const camera = blendCamera(a.camera, b.camera, t),
    ref = sample.camera;
  const height = Math.max(1e-8, 2 * gap(ref.eye, ref.target) * Math.tan((ref.fov * Math.PI) / 360));
  let e = Math.max(
    gap(camera.eye, ref.eye) / height,
    gap(camera.target, ref.target) / height,
    Math.abs(camera.fov - ref.fov) / Math.max(1, ref.fov),
    Math.abs(sample.spread - ((1 - t) * a.spread + t * b.spread)),
  );
  for (const key of Object.keys(sample.joints)) {
    const d = Math.abs(sample.joints[key] - ((1 - t) * a.joints[key] + t * b.joints[key]));
    if (Number.isFinite(d)) e = Math.max(e, d / (range[key] || 1));
  }
  return e;
}
/** Fit the original performance against the actual spherical path used by playback.
 * Choose the largest remaining miss globally. This keeps the end of the gesture
 * as faithful as the start when a long performance reaches the key budget. */
export function keyGestures(data: ViewSample[], range: Channels = {}, budget = 36, tolerance = 0.003) {
  if (data.length < 2) return [];
  const index = new Map<number, ViewSample>();
  for (const v of data) index.set(v.frame, v);
  const samples = Array.from(index.values()).sort((a, b) => a.frame - b.frame);
  const last = samples.length - 1;
  let l = 0,
    h = last;
  while (l < last && distanceToGesture(samples[l + 1], samples[0], undefined, range) < 0.00006) l++;
  while (h > l && distanceToGesture(samples[h - 1], samples[last], undefined, range) < 0.00006) h--;
  if (h === l) return [];
  const keys = [l, h];
  while (keys.length < Math.max(2, budget)) {
    let split = -1,
      at = -1,
      max = tolerance;
    for (let i = 1; i < keys.length; i++) {
      const first = keys[i - 1],
        end = keys[i];
      for (let j = first + 1; j < end; j++) {
        const error = distanceToGesture(samples[j], samples[first], samples[end], range);
        if (error > max) {
          max = error;
          at = i;
          split = j;
        }
      }
    }
    if (split < 0) break;
    keys.splice(at, 0, split);
  }
  const factor = Math.max(1, 12 / (samples[h].frame - samples[l].frame));
  return keys.map((j) => ({ ...samples[j], frame: Math.round((samples[j].frame - samples[l].frame) * factor) }));
}
