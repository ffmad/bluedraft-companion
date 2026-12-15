import { PerspectiveCamera, Vector3, Raycaster, Vector2, Plane } from "three";
import { distanceToGesture, keyGestures, type ViewSample, type ViewTake } from "./performance.ts";
import { type CameraPose } from "./cameraPath.ts";
import { entry, distance, step, route, visible, type Field, type Tile } from "./walk.ts";

export function walkFov(aspect: number) {
  return Math.min(92, (2 * Math.atan(Math.tan((Math.PI * 54) / 360) / Math.min(1, aspect)) * 180) / Math.PI);
}
export class Walker {
  p: Tile;
  yaw: number;
  tilt = -0.33;
  height = 1.56;
  path: Tile[] = [];
  speed = 0;
  lens = new PerspectiveCamera();
  private ray = new Raycaster();
  private floorPlane: Plane;
  map: Field;
  constructor(map: Field, from: CameraPose) {
    this.map = map;
    this.p = entry(map, from);
    this.yaw = Math.atan2(map.focus[0] - this.p[0], this.p[1] - map.focus[1]);
    if (distance(this.p, [from.eye[0], from.eye[2]]) < 0.015) {
      this.yaw = Math.atan2(from.target[0] - from.eye[0], from.eye[2] - from.target[2]);
      const dx = from.target[0] - from.eye[0],
        dz = from.target[2] - from.eye[2];
      this.tilt = Math.atan2(from.target[1] - from.eye[1], Math.hypot(dx, dz));
      this.height = Math.max(0.9, Math.min(1.74, from.eye[1] - map.floor));
    }
    this.floorPlane = new Plane(new Vector3(0, 1, 0), -map.floor);
  }
  pose(aspect: number): CameraPose {
    const eye = new Vector3(this.p[0], this.map.floor + this.height, this.p[1]);
    const h = Math.cos(this.tilt);
    const target = new Vector3(Math.sin(this.yaw) * h, Math.sin(this.tilt), -Math.cos(this.yaw) * h)
      .multiplyScalar(0.86)
      .add(eye);
    this.lens.aspect = aspect;
    this.lens.fov = walkFov(aspect);
    this.lens.updateProjectionMatrix();
    this.lens.position.copy(eye);
    this.lens.lookAt(target);
    this.lens.updateMatrixWorld();
    return { eye: eye.toArray(), target: target.toArray(), fov: this.lens.fov };
  }
  look(yaw: number, pitch: number) {
    this.yaw += yaw;
    this.tilt = Math.max(-1.38, Math.min(1.36, this.tilt + pitch));
  }
  floorAt(nx: number, ny: number): Tile | undefined {
    this.ray.setFromCamera(new Vector2(nx, ny), this.lens);
    const v = this.ray.ray.intersectPlane(this.floorPlane, new Vector3());
    if (v) return [v.x, v.z];
  }
  aim(q?: Tile) {
    this.path = q ? route(this.map, this.p, q) : [];
    this.speed = 0;
    return this.path.length > 0;
  }
  move(dt: number, forward: number, side: number, fast = false) {
    const time = Math.min(1 / 15, Math.max(0, dt));
    if (forward || side) {
      this.path = [];
      this.speed = 0;
      const v = (time * (fast ? 1.7 : 1.04)) / Math.max(1, Math.hypot(forward, side));
      const s = Math.sin(this.yaw),
        c = Math.cos(this.yaw);
      this.p = step(this.map, this.p, [v * (forward * s + side * c), v * (-forward * c + side * s)]);
    } else if (this.path.length) {
      const end = this.path[0],
        d = distance(this.p, end);
      this.speed = Math.min(1.18, this.speed + time * 3.6, Math.sqrt(d * 8));
      const fraction = d < 0.002 ? 1 : Math.min(1, (this.speed * time) / d);
      const next: Tile = [this.p[0] + (end[0] - this.p[0]) * fraction, this.p[1] + (end[1] - this.p[1]) * fraction];
      if (!visible(this.map, this.p, next)) {
        this.path = [];
        this.speed = 0;
        return;
      }
      this.p = next;
      if (fraction === 1) this.path.shift();
    }
  }
}

/** Short local camera history. Drop thought time while stationary. No
 * microphone, screen recording, network, or storage beyond the current walk. */
export class Footage {
  private raw: ViewSample[] = [];
  private last = 0;
  private time = 0;
  sample(camera: CameraPose, ms: number) {
    const tail = this.raw.at(-1);
    const next = { camera, frame: 0, joints: {}, spread: 0 };
    if (tail) {
      if (distanceToGesture(next, tail) < 0.0001) return;
      this.time += Math.min(Math.max(ms - this.last, 0), 180);
      next.frame = Math.max(1, Math.round(this.time * 0.03));
      if (tail.frame === next.frame) this.raw.pop();
    }
    this.last = ms;
    this.raw.push(next);
    while (this.raw.length && this.raw[0].frame < next.frame - 450) this.raw.shift();
  }
  get length() {
    return (this.raw.at(-1)?.frame ?? 0) - (this.raw[0]?.frame ?? 0);
  }
  take(aspect: number): ViewTake {
    return { aspect, walk: true, samples: keyGestures(this.raw, {}, 52, 0.002) };
  }
}
