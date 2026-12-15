import type { Point } from "./cameraPath.ts";
/** Height is the angle above the horizontal plane. Angle is relative to the
 * product studio's key, so importing a v1 document retains its original look. */
export type Lamp = { angle: number; power: number; elevation?: number };
export const normalElevation = (180 / Math.PI) * Math.atan2(1.27, Math.hypot(0.77, 0.54));
export const baseAzimuth = (180 / Math.PI) * Math.atan2(-0.77, 0.54);
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export function toDirection(light: Pick<Lamp, "angle" | "elevation">): Point {
  const y = ((light.elevation ?? normalElevation) * Math.PI) / 180;
  const a = ((light.angle + baseAzimuth) * Math.PI) / 180;
  return [Math.sin(a) * Math.cos(y), Math.sin(y), Math.cos(a) * Math.cos(y)];
}
export function fromDirection(v: readonly number[], power = 1): Lamp {
  const raw = (Math.atan2(v[0], v[2]) * 180) / Math.PI - baseAzimuth;
  return {
    angle: wrap(raw),
    power,
    elevation: clamp((Math.atan2(v[1], Math.hypot(v[0], v[2])) * 180) / Math.PI, 16, 86),
  };
}
export function wrap(angle: number) {
  const a = ((((angle + 180) % 360) + 360) % 360) - 180;
  return a === -180 && angle > 0 ? 180 : a;
}
export function interpolateLight(a: Lamp, b: Lamp, t: number): Lamp {
  return {
    angle: wrap(a.angle + wrap(b.angle - a.angle) * t),
    power: Math.exp(Math.log(a.power) * (1 - t) + Math.log(b.power) * t),
    elevation: (a.elevation ?? normalElevation) * (1 - t) + (b.elevation ?? normalElevation) * t,
  };
}
