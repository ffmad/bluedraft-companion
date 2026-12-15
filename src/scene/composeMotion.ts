import type { Vector3 } from "three";
import { orbitOf, fromOrbit } from "../../packages/viewer/cameraPath.ts";
import { framePoints, shotDirection } from "../../packages/viewer/framing.ts";
import { type Reel, type StagePose, bracket, screenRatio, lengthInFrames, sample, easing } from "./timeline.ts";
import { directed, timing } from "./actions.ts";
import { Vector3 as V } from "three";

export function probeTimes(doc: Reel) {
  const end = lengthInFrames(doc),
    times = new Set<number>(doc.shots.map((k) => k.frame));
  for (const s of doc.shots) if (s.ease === "cut" && s.frame) times.add(s.frame - 1);
  const n = Math.min(end, 144);
  for (let i = 0; i <= n; i++) times.add(Math.round((i * end) / n));
  for (const c of doc.cues ?? []) {
    const [a, b] = timing(c, end);
    const n = c.trail ? Math.min(b - a, Math.max(64, c.trail.knots.length * (c.trail.back ? 6 : 3))) : 8;
    for (let j = 0; j <= n; j++) times.add(Math.round(a + ((b - a) * j) / n));
  }
  return [...times].sort((a, b) => a - b);
}
/** Recompose at existing shot boundaries, then raise the overlapping lens
 * distances just enough to keep in-between movement in frame. No camera
 * keys are added. A cut starts a new fit. */
export function composeMotion(doc: Reel, points: (objects: StagePose["objects"], frame: number) => Vector3[]) {
  if (doc.track || doc.eyeLevel) return doc;
  const aspect = screenRatio(doc.aspect);
  const aim = (k: number, f: number) => {
    const camera = doc.shots[k].camera;
    const cloud = points(directed(doc, f, doc.shots[k].objects), f);
    if (!cloud.length) return camera;
    return framePoints(cloud, shotDirection(camera), aspect, camera.fov, 0.858);
  };
  const next = { ...doc, shots: doc.shots.map((s, i) => ({ ...s, camera: aim(i, s.frame) })) };
  const pads = doc.shots.map(() => 0);
  for (const f of probeTimes(doc)) {
    const pose = sample(next, f);
    const cloud = points(directed(next, f, pose.objects), f);
    if (!cloud.length) continue;
    const c = pose.camera;
    const needed = framePoints(cloud, shotDirection(c), aspect, c.fov, 0.922, new V(...c.target));
    const delta = Math.log(orbitOf(needed).radius / orbitOf(c).radius);
    if (delta <= 0) continue;
    const { t, index: i, a, b } = bracket(next.shots, f);
    if (a === b || b.ease === "cut" || t === 0) {
      pads[i] = Math.max(pads[i], delta);
      continue;
    }
    if (doc.glide) {
      pads[i] = Math.max(pads[i], delta);
      pads[i + 1] = Math.max(pads[i + 1], delta);
      continue;
    }
    const u = easing(t, b.ease),
      v = 1 - u,
      s = (delta + 0.003) / (u * u + v * v);
    pads[i] = Math.max(pads[i], s * v);
    pads[i + 1] = Math.max(pads[i + 1], s * u);
  }
  return {
    ...next,
    shots: next.shots.map((s, i) => {
      const c = s.camera,
        o = orbitOf(c);
      o.radius *= Math.exp(pads[i]);
      return { ...s, camera: fromOrbit(c.target, o, c.fov) };
    }),
  };
}
