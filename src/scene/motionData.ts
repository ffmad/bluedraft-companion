import { directed } from "./actions.ts";
import { FPS, type Reel, frameRange, sample, screenRatio } from "./timeline.ts";
import { PerspectiveCamera, Object3D, Mesh, type Box3 } from "three";
import { clipping } from "../../packages/viewer/clipping.ts";

export type ChannelProperty = "translation" | "rotation" | "scale" | "weights" | "yfov";
export interface Samples {
  property: ChannelProperty;
  node: Object3D;
  values: Float32Array;
  size: number;
}
export type BakeSubject = {
  objects: Object3D;
  readonly bounds?: Box3;
  resolveCamera?: (
    camera: Reel["shots"][number]["camera"],
    track?: Reel["track"],
  ) => Reel["shots"][number]["camera"];
  pose: (objects: Reel["shots"][number]["objects"], clips: Reel["clips"], frame: number) => void;
};
/** Allocate a full time series only when a value really moves. A level with
 * 2,000 static pieces and one camera should only require two tracks. */
export class Channel {
  private memory?: Float32Array;
  private seed: number[] = [];
  private previous: number[] = [];
  private count = 0;
  readonly property: ChannelProperty;
  readonly node: Object3D;
  readonly total: number;
  constructor(property: ChannelProperty, node: Object3D, total: number) {
    this.property = property;
    this.node = node;
    this.total = total;
  }
  push(value: number[]) {
    if (this.property === "rotation" && this.count) {
      const [x, y, z, w] = this.previous;
      if (x * value[0] + y * value[1] + z * value[2] + w * value[3] < 0) value = value.map((n) => -n);
    }
    const n = value.length;
    if (!this.count) this.seed = value;
    if (!this.memory && this.count && value.some((v, i) => Math.abs(v - this.seed[i]) > 1e-8)) {
      const data = (this.memory = new Float32Array(this.total * n));
      for (let i = 0; i < this.count; i++) data.set(this.seed, i * n);
    }
    this.memory?.set(value, this.count * n);
    this.previous = value;
    this.count++;
  }
  data(): Samples | undefined {
    if (!this.memory) return;
    return { node: this.node, property: this.property, size: this.seed.length, values: this.memory };
  }
}
export function sampleClock(d: Reel) {
  const cuts = new Set(d.shots.filter((s) => s.frame && s.ease === "cut").map((s) => s.frame));
  const frames: number[] = [];
  const [a, b] = frameRange(d);
  for (let f = a; f <= b; f++) {
    // Hold until 0.1 ms before a real cut. Viewers interpolating faster
    // than the film rate should not fly through a wall at that boundary.
    if (f > a && cuts.has(f)) frames.push(f - 0.003);
    frames.push(f);
  }
  return frames;
}
export async function bakeMotion(
  stage: BakeSubject,
  doc: Reel,
  signal: AbortSignal,
  progress: (p: number) => void,
) {
  const frames = sampleClock(doc);
  const times = Float32Array.from(frames, (f) => (f - frames[0]) / FPS);
  const initial = sample(doc, frames[0]);
  const lens = new PerspectiveCamera(initial.camera.fov, screenRatio(doc.aspect), 0.0001, 1000);
  lens.name = "Scene camera";
  const items: Object3D[] = [lens];
  stage.objects.traverse((n) => items.push(n));
  const samplers = items.map((o) => ({
    o,
    pos: new Channel("translation", o, times.length),
    rot: new Channel("rotation", o, times.length),
    size: new Channel("scale", o, times.length),
    weights: (o as Mesh).morphTargetInfluences?.length ? new Channel("weights", o, times.length) : undefined,
  }));
  const fov = new Channel("yfov", lens, times.length);
  let initialCamera = initial.camera;
  let nearest = Infinity,
    farthest = 0;
  let last = performance.now();
  for (let i = 0; i < frames.length; i++) {
    signal.throwIfAborted();
    const f = frames[i],
      pose = sample(doc, f);
    stage.pose(directed(doc, f, pose.objects), doc.clips, f);
    const camera = stage.resolveCamera?.(pose.camera, doc.track) ?? pose.camera;
    if (!i) initialCamera = camera;
    const bounds = stage.bounds;
    if (bounds) {
      const { near, far } = clipping(bounds, camera);
      nearest = Math.min(nearest, near);
      farthest = Math.max(farthest, far);
    }
    lens.position.fromArray(camera.eye);
    lens.lookAt(...camera.target);
    fov.push([(Math.PI * pose.camera.fov) / 180]);
    for (const { o, pos, rot, size, weights } of samplers) {
      pos.push(o.position.toArray());
      rot.push(o.quaternion.toArray());
      size.push(o.scale.toArray());
      if (weights) weights.push([...(o as Mesh).morphTargetInfluences!]);
    }
    if (performance.now() - last > 45) {
      progress((0.76 * (i + 1)) / frames.length);
      await new Promise<void>((ok) => setTimeout(ok, 0));
      last = performance.now();
    }
  }
  stage.pose(directed(doc, frames[0], initial.objects), doc.clips, frames[0]);
  lens.position.fromArray(initialCamera.eye);
  lens.lookAt(...initialCamera.target);
  if (Number.isFinite(nearest) && farthest > nearest) {
    lens.near = nearest;
    lens.far = farthest;
    lens.updateProjectionMatrix();
  }
  lens.updateMatrixWorld();
  const tracks = [...samplers.flatMap((s) => [s.pos, s.rot, s.size, s.weights]), fov].flatMap((channel) => {
    const data = channel?.data();
    return data ? [data] : [];
  });
  return { times, lens, tracks };
}
