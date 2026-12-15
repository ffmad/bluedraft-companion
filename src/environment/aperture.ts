import * as T from "three/webgpu";
import { rad, type Ride } from "./document.ts";
// A bounded viewing aperture on the carrier, in the same local +Z frame
// as the seat. The lens can rotate independently of the window plane.
// Clip planes point out of the volume that will be clipped.
export function windowPlanes(ride: Ride) {
  const w = ride.aperture;
  if (!w) return [];
  const eye = new T.Vector3(...ride.eye);
  const t = w.tilt * rad;
  const up = new T.Vector3(0, Math.cos(t), -Math.sin(t));
  const normal = new T.Vector3(0, Math.sin(t), Math.cos(t));
  const middle = eye.clone().add(new T.Vector3(0, w.offset ?? 0, w.depth));
  const points = [
    [-1, -1],
    [-1, 1],
    [1, 1],
    [1, -1],
  ].map(([x, y]) =>
    middle
      .clone()
      .add(new T.Vector3(x * w.width * 0.5, 0, 0))
      .addScaledVector(up, y * w.height * 0.5),
  );
  const planes = points.map((a, i) => {
    const plane = new T.Plane().setFromCoplanarPoints(eye, a, points[(i + 1) % 4]);
    if (plane.distanceToPoint(middle) > 0) plane.negate();
    return plane;
  });
  planes.push(new T.Plane().setFromNormalAndCoplanarPoint(normal, middle));
  return planes;
}
import { lining } from "./lining.ts";
import { release } from "./kit.ts";
import type { Materials } from "./surface.ts";
export class Aperture {
  mount = new T.Group();
  private last = "";
  private materials: Materials;
  constructor(materials: Materials) {
    this.materials = materials;
    this.mount.name = "Viewing aperture";
    this.mount.matrixAutoUpdate = false;
  }
  private active?: T.ClippingGroup;
  private planes = Array.from({ length: 5 }, () => new T.Plane());
  display(actor?: T.ClippingGroup, ride?: Ride) {
    if (!ride?.aperture) actor = undefined;
    this.mount.visible = !!actor && !!ride?.aperture?.lining;
    if (this.mount.visible && actor && ride) {
      const key = JSON.stringify([ride.eye, ride.aperture]);
      if (this.last !== key) {
        this.last = key;
        for (const child of [...this.mount.children]) release(child);
        this.mount.add(lining(ride, this.materials));
      }
      actor.updateWorldMatrix(true, false);
      this.mount.matrix.copy(actor.matrixWorld);
      this.mount.matrixWorldNeedsUpdate = true;
    }
    if (actor !== this.active) {
      if (this.active) {
        this.active.enabled = false;
        this.active.clippingPlanes = [];
      }
      this.active = actor;
      if (actor) {
        actor.clippingPlanes = this.planes;
        actor.clipIntersection = true;
        actor.enabled = true;
      }
    }
    if (!actor || !ride) return;
    actor.updateWorldMatrix(true, false);
    const normal = new T.Matrix3().getNormalMatrix(actor.matrixWorld);
    windowPlanes(ride).forEach((p, i) => this.planes[i].copy(p).applyMatrix4(actor.matrixWorld, normal));
  }
}
