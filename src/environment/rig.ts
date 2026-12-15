import * as T from "three";
import { type Environment, type Placed, clamp } from "./document.ts";
import { type VehiclePose, inside, floorAt } from "./navigation.ts";
import { boomFreedom } from "./flight.ts";
import type { Field, Route } from "./field.ts";
import type { Model } from "./objects.ts";

// Shared by the interactive viewport and offline fixed-step sampling.
export function applyDrive(
  m: Pick<Model, "cfg" | "group" | "axles">,
  env: Environment,
  field: Field,
  pose: VehiclePose,
  spin: number,
) {
  const p = m.cfg,
    r = p.ride!;
  m.group.position.set(pose.x, pose.y, pose.z);
  m.group.rotation.set(pose.pitch, pose.yaw, pose.bank, "YXZ");
  m.group.updateMatrixWorld();
  const point = new T.Vector3();
  for (const a of m.axles) {
    a.pivot.quaternion.copy(a.base);
    a.pivot.rotateX(spin);
    // Preserve authored rigid axles while following the surface independently.
    let adjust = 0;
    for (const side of [-0.5, 0.5]) {
      point.copy(a.offset);
      point.x += (r.track || 0) * side;
      point.y -= r.diameter * 0.5;
      point.applyMatrix4(m.group.matrixWorld);
      adjust += (((floorAt(env, field, point.x, point.z) ?? point.y) - point.y) * 0.5) / p.scale;
    }
    a.pivot.position.y = a.offset.y + clamp(adjust, -0.14, 0.14);
  }
}
export function rideCamera(
  m: Pick<Model, "cfg" | "group" | "size">,
  pose: VehiclePose,
  seat: string,
  yaw: number,
  pitch: number,
  at: number,
  guide: Environment,
  route: Route,
  field: Field,
) {
  const pos = new T.Vector3(),
    target = new T.Vector3();
  m.group.updateMatrixWorld();
  if (seat === "cab") {
    pos.set(...m.cfg.ride!.eye).applyMatrix4(m.group.matrixWorld);
    target
      .set(Math.sin(yaw), Math.tan(pitch - 0.099), Math.cos(yaw))
      .applyQuaternion(m.group.quaternion)
      .multiplyScalar(17)
      .add(pos);
  } else {
    const corridors = guide.stage.corridors;
    const height = m.size.y * m.cfg.scale;
    const arm = Math.max(3, m.size.z * m.cfg.scale * 1.34, height * 2.35);
    const free = boomFreedom(corridors, pose.x, pose.z, arm);
    const along = (yaw + (seat === "side" ? 1.19 : 0)) * free;
    const behind = Math.cos(along) * arm,
      lateral = -Math.sin(along) * arm;
    const r = route.sample(at - behind);
    pos.set(r.x + r.tz * lateral, 0, r.z - r.tx * lateral);
    const room = corridors.find((p) => inside(p, pos.x, pos.z));
    const floor = floorAt(guide, field, pos.x, pos.z) ?? r.y;
    const off = clamp(Math.max(2, height * 1.27) + arm * 0.68 * pitch, 1.06, arm * 1.1);
    pos.y = floor + off;
    // Headroom also matters just outside the roof slab. Never drag
    // the chase camera into the overhead fixtures on a high pitch.
    for (const p of corridors) {
      const outside = room === p ? 0 : boomFreedom([p], pos.x, pos.z, Math.max(1, arm * 0.54));
      if (outside < 1) pos.y = Math.min(pos.y, p.at[1] + p.height - 0.67 + outside * off);
    }
    const next = route.sample(at + arm * 0.19);
    target.set(next.x, pose.y + height * 0.43, next.z);
  }

  return { pos, target };
}

// Capture only sampled rigid channels. A mesh hierarchy may be arbitrarily
// deep, so preserve the node-local bind pose and stable name for each track.
export function describeMotion(model: Model) {
  const data = {
    box: model.box(),
    size: model.size.toArray(),
    center: model.center.toArray(),
    minY: model.bounds.min.y,
    spin: model.spun,
    axles: model.axles.map((a) => ({
      name: a.pivot.name,
      position: a.offset.toArray(),
      rotation: a.base.toArray(),
    })),
  };
  if (!model.active) return data;
  const clip = model.active.getClip();
  const tracks = [];
  for (const track of clip.tracks) {
    const { nodeName, propertyName } = T.PropertyBinding.parseTrackName(track.name);
    const nodes: T.Object3D[] = [];
    model.mesh.traverse((o) => {
      if (o.name === nodeName) nodes.push(o);
    });
    const mode = track.getInterpolation();
    if (
      !nodeName ||
      nodes.length !== 1 ||
      !["position", "quaternion"].includes(propertyName) ||
      (mode !== T.InterpolateLinear && mode !== T.InterpolateDiscrete) ||
      track.getValueSize() !== (propertyName === "position" ? 3 : 4)
    )
      return { ...data, unsupported: track.name };
    tracks.push({
      name: nodeName,
      property: propertyName,
      step: mode === T.InterpolateDiscrete,
      position: nodes[0].position.toArray(),
      rotation: nodes[0].quaternion.toArray(),
      times: Array.from(track.times),
      values: Array.from(track.values),
    });
  }
  return { ...data, clip: { duration: clip.duration, tracks } };
}
