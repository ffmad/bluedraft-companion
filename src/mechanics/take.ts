import { Quaternion, Vector3 } from "three";
import type { Transform, Room } from "./world";
export type Pose = { objects: Transform[]; joints: number[]; bones?: number[][] };
export type Frame = { time: number; pose: Pose };
export const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
export function sample(frames: Frame[], t: number, smooth: boolean, periods: (number | null)[] = []): Pose {
  const index = frames.findIndex((f) => f.time >= t);
  if (index <= 0) return copy(frames[index === 0 ? 0 : frames.length - 1].pose);
  const a = frames[index - 1],
    b = frames[index],
    v = (t - a.time) / (b.time - a.time);
  // Ease the ends of a continuous gesture without stopping at every sampled frame.
  const gap = b.time - a.time;
  const start = index === 1 || a.time - frames[index - 2].time > 0.1 || gap > 0.1;
  const end = index === frames.length - 1 || frames[index + 1].time - b.time > 0.1 || gap > 0.1;
  const u = smooth ? v + v * (1 - v) * ((end ? v : 0) - (start ? 1 - v : 0)) : v;
  const q = (l: number[], r: number[]) =>
    new Quaternion().fromArray(l).slerp(new Quaternion().fromArray(r), u).toArray();
  return {
    objects: a.pose.objects.map((l, i) => {
      const r = b.pose.objects[i];
      return {
        ...(v < 1 ? l : r),
        p: new Vector3().fromArray(l.p).lerp(new Vector3().fromArray(r.p), u).toArray(),
        q: q(l.q, r.q),
      };
    }),
    joints: a.pose.joints.map((l, i) => {
      const lo = periods[i],
        diff = b.pose.joints[i] - l;
      if (lo == null || Math.abs(diff) <= 180) return l + diff * u;
      return lo + ((((l - lo + (diff - Math.sign(diff) * 360) * u) % 360) + 360) % 360);
    }),
    bones: a.pose.bones?.map((l, i) => q(l, b.pose.bones![i])),
  };
}
export function validatePose(value: Pose, room: Room, n: number, bones: number) {
  const finite = (a: number[], len: number) =>
    Array.isArray(a) && a.length === len && a.every((v) => Number.isFinite(v) && Math.abs(v) < 1e7);
  const quat = (q: number[]) => finite(q, 4) && Math.abs(Math.hypot(...q) - 1) < 1e-3;
  return (
    !!value &&
    Array.isArray(value.objects) &&
    value.objects.length === room.bodies.length &&
    value.objects.every((obj, i) => {
      if (
        !obj ||
        !finite(obj.p, 3) ||
        !quat(obj.q) ||
        typeof obj.attached !== "boolean" ||
        typeof obj.locked !== "boolean" ||
        typeof obj.support !== "string"
      )
        return false;
      if (obj.planar !== undefined && (
        !obj.planar || obj.attached || !Number.isFinite(obj.planar.value) ||
        typeof obj.planar.joint !== "string" || !room.bodies[i].def.joints.includes(obj.planar.joint) ||
        room.bodies[i].def.mode !== "surface" || Math.abs(obj.q[0]) + Math.abs(obj.q[2]) > 1e-6
      )) return false;
      let key = obj.support,
        seen = new Set([room.bodies[i].def.id]);
      while (key) {
        const k = room.bodies.findIndex((x) => x.def.id === key);
        if (seen.has(key) || k < 0) return false;
        seen.add(key);
        key = value.objects[k]?.support;
      }
      return true;
    }) &&
    finite(value.joints, n) &&
    (bones
      ? Array.isArray(value.bones) && value.bones.length === bones && value.bones.every(quat)
      : !value.bones?.length)
  );
}
export function download(name: string, data: Blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(data);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
export function signature(blueprint: unknown, key: string) {
  let h = 2166136261;
  const value = key + JSON.stringify(blueprint);
  for (let k = 0; k < value.length; k++) h = Math.imul(h ^ value.charCodeAt(k), 16777619);
  return (h >>> 0).toString(36);
}
