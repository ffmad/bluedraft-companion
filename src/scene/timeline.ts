import { glideSegment } from "./travel.ts";
import { type Lamp, interpolateLight, wrap } from "../../packages/viewer/relight.ts";
import {
  blendCamera,
  orbitOf,
  angleDifference,
  type CameraPose,
  type Point,
} from "../../packages/viewer/cameraPath.ts";

/** The storyboard clock is integer frames, independent of display refresh and
 * of the order in which shots were edited. A key is a complete stage pose.
 * Rendering any frame must not depend on the pose that was rendered before it. */
export const FPS = 30;
export const MAX_FRAMES = FPS * 120;
export const MAX_KEYS = 60;
export const MAX_SOURCES = 16;
export const aspects = {
  "16:9": [1920, 1080],
  "9:16": [1080, 1920],
  "1:1": [1080, 1080],
  "4:5": [1080, 1350],
  "2.39:1": [1912, 800],
} as const;
export type Aspect = keyof typeof aspects;
export const looks = ["day", "night", "warm", "cool", "ink", "draft"] as const;
export type Look = (typeof looks)[number];
export type Style = Lamp & { look: Look; ground: boolean; grid: boolean; occlusion?: number };
export const eases = ["smooth", "linear", "ease-in", "ease-out", "cut"] as const;
export type Ease = (typeof eases)[number];
export type ObjectPose = {
  at: Point;
  rotation: Point;
  size: number;
  spread: number;
  joints: Record<string, number>;
};
export type StagePose = { camera: CameraPose; objects: Record<string, ObjectPose> };
export type Shot = StagePose & {
  focus?: number;
  light?: Lamp;
  id: string;
  frame: number;
  caption: string;
  // The following transition arrives at this key, including its extra turns.
  ease: Ease;
  turns: number;
};
export type ClipSetting = { name: string; start: number; speed: number; loop: boolean };
export type SourceRef = { ringAdapter?:boolean; id: string; project: string; asset: string; revision: string };
export type Reel = {
  blur?: number;
  cues?: import("./actions.ts").Cue[];
  glide?: boolean;
  eyeLevel?: boolean;
  track?: import("./tracking.ts").Feature;
  schema: 1;
  title: string;
  aspect: Aspect;
  style: Style;
  sources: SourceRef[];
  clips: Record<string, ClipSetting>;
  shots: Shot[];
  /** Inclusive pose boundaries on the source clock. MP4 encodes [start,end). */
  trim?: [number, number];
};
export const limits = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export function lengthInFrames(reel: Reel) {
  return reel.shots.at(-1)!.frame;
}
export function frameRange(reel: Reel): [number, number] {
  const end = lengthInFrames(reel);
  if (!reel.trim) return [0, end];
  const a = limits(Math.round(reel.trim[0]), 0, end - 1);
  return [a, limits(Math.round(reel.trim[1]), a + 1, end)];
}
export function exportLength(reel: Reel) {
  const [a, b] = frameRange(reel);
  return b - a;
}
export function trimRange(reel: Reel, first: number, last: number): Reel {
  if (!Number.isFinite(first) || !Number.isFinite(last)) return reel;
  const [a, b] = frameRange({ ...reel, trim: [first, last] });
  const [oldA, oldB] = frameRange(reel);
  if (a === oldA && b === oldB && (!reel.trim || (reel.trim[0] === a && reel.trim[1] === b))) return reel;
  if (!a && b === lengthInFrames(reel)) {
    const next = { ...reel };
    delete next.trim;
    return next;
  }
  return { ...reel, trim: [a, b] };
}
export function screenRatio(aspect: Aspect) {
  const [w, h] = aspects[aspect];
  return w / h;
}
export function timecode(t: number) {
  const f = Math.round(Math.max(0, t)),
    pad = (x: number) => String(x).padStart(2, "0");
  return pad(Math.floor(f / FPS / 60)) + ":" + pad(Math.floor(f / FPS) % 60) + "." + pad(f % FPS);
}
export function easing(t: number, type: Ease) {
  const u = limits(t, 0, 1);
  switch (type) {
    case "linear":
      return u;
    case "ease-in":
      return u * u;
    case "ease-out":
      return 1 - (1 - u) ** 2;
    case "cut":
      return u < 1 ? 0 : 1;
    default:
      return u * u * (3 - 2 * u);
  }
}
export const identity = (at: Point = [0, 0, 0]): ObjectPose => ({
  at,
  rotation: [0, 0, 0],
  size: 1,
  spread: 0,
  joints: {},
});
export function blendObject(a: ObjectPose, b: ObjectPose, t: number): ObjectPose {
  const mix = (x: number, y: number) => x + (y - x) * t;
  const triplet = (x: Point, y: Point) => x.map((v, i) => mix(v, y[i])) as Point;
  const joints: Record<string, number> = Object.create(null);
  for (const [k, v] of Object.entries(a.joints)) joints[k] = mix(v, b.joints[k] ?? v);
  return {
    at: triplet(a.at, b.at),
    rotation: triplet(a.rotation, b.rotation),
    spread: mix(a.spread, b.spread),
    size: Math.exp(mix(Math.log(a.size), Math.log(b.size))),
    joints,
  };
}
export function bracket(shots: Shot[], frame: number) {
  const after = shots.findIndex((k) => k.frame > frame);
  const index = after < 0 ? shots.length - 1 : Math.max(after - 1, 0);
  const a = shots[index],
    b = shots[index + 1] ?? a;
  const t = a === b ? 0 : limits((frame - a.frame) / (b.frame - a.frame), 0, 1);
  return { a, b, t, index };
}
export function cameraSegment(reel: Reel, index: number) {
  if (reel.glide) return glideSegment(reel.shots, index, reel.eyeLevel).at;
  const a = reel.shots[index],
    b = reel.shots[index + 1];
  return (t: number) => {
    const u = easing(t, b.ease);
    const c = blendCamera(a.camera, b.camera, u, b.turns);
    if (!reel.eyeLevel || !u || u === 1) return c;
    const eye = a.camera.eye.map((v, i) => (1 - u) * v + u * b.camera.eye[i]) as Point;
    return { ...c, eye, target: c.target.map((v, i) => v - c.eye[i] + eye[i]) as Point };
  };
}
export function sample(reel: Reel, frame: number): StagePose {
  const { a, b, t, index } = bracket(reel.shots, frame);
  const u = easing(t, b.ease);
  if (!u) return { camera: a.camera, objects: a.objects };
  const objects: StagePose["objects"] = Object.create(null);
  for (const [id, s] of Object.entries(a.objects)) objects[id] = blendObject(s, b.objects[id] ?? s, u);
  return { camera: cameraSegment(reel, index)(t), objects };
}
/** Focus distance relative to the current camera target. Interpolate in dioptres
 * so a rack focus moves at a constant optical rate between two linear keys. */
export function focusAt(d: Reel, frame: number) {
  const { a, b, t } = bracket(d.shots, frame);
  const u = easing(t, b.ease);
  if (!u || a.focus === b.focus) return a.focus ?? 1;
  if (u === 1) return b.focus ?? 1;
  return 1 / ((1 - u) / (a.focus ?? 1) + u / (b.focus ?? 1));
}
export function focusAtShot(d: Reel, frame: number, ratio: number) {
  const next = shotAt(d, frame) ? d : putShot(d, frame, sample(d, frame));
  return {
    ...next,
    blur: d.blur || 0.65,
    shots: next.shots.map((s) => (s.frame === frame ? { ...s, focus: limits(ratio, 0.01, 100) } : s)),
  };
}
export function focusRelative(eye: Point, target: Point, on: Point) {
  const v = target.map((x, k) => x - eye[k]);
  const dot = v.reduce((s, x, k) => s + x * (on[k] - eye[k]), 0);
  return limits(
    dot /
      Math.max(
        1e-16,
        v.reduce((s, x) => s + x * x, 0),
      ),
    0.01,
    100,
  );
}
export function lightingAt(reel: Reel, frame: number): Style {
  if (!reel.shots.some((k) => k.light)) return reel.style;
  const { a, b, t } = bracket(reel.shots, frame);
  const light = interpolateLight(a.light ?? reel.style, b.light ?? reel.style, easing(t, b.ease));
  return { ...reel.style, ...light };
}
function keyLight(reel: Reel, frame: number): Lamp {
  const { angle, power, elevation } = lightingAt(reel, frame);
  return { angle, power, ...(elevation == null ? {} : { elevation }) };
}
export function lightAtShot(reel: Reel, frame: number, patch: Partial<Lamp>) {
  const d = shotAt(reel, frame) ? reel : putShot(reel, frame, sample(reel, frame));
  const light = { ...keyLight(reel, frame), ...patch };
  return { ...d, shots: d.shots.map((k) => (k.frame === frame ? { ...k, light } : k)) };
}
export function lightKeys(d: Reel, frame: number, mode: "off" | "shot" | "sweep"): Reel {
  if (mode === "off") {
    return { ...d, style: { ...d.style, ...keyLight(d, frame) }, shots: d.shots.map(({ light, ...k }) => k) };
  }
  const [a, b] = frameRange(d);
  const base = keyLight(d, frame);
  return {
    ...d,
    shots: d.shots.map((k) => {
      const lamp = keyLight(d, k.frame);
      const t = limits((k.frame - a) / (b - a), 0, 1);
      if (mode === "sweep") lamp.angle = wrap(base.angle - 78 + 156 * t);
      return { ...k, light: lamp };
    }),
  };
}
export function clipTime(setting: ClipSetting, duration: number, frame: number) {
  const seconds = (Math.max(0, frame - setting.start) / FPS) * setting.speed;
  return setting.loop && duration > 0 ? seconds % duration : Math.min(duration, seconds);
}
export function shotAt(reel: Reel, frame: number) {
  return reel.shots.find((s) => s.frame === frame);
}
export function uid() {
  // randomUUID is restricted to secure contexts, Companion also works on LAN.
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (x) => x.toString(16).padStart(2, "0")).join("");
}
export function putShot(reel: Reel, frame: number, pose: StagePose, caption = "", id = uid()): Reel {
  const f = limits(Math.round(frame), 0, MAX_FRAMES);
  const old = shotAt(reel, f);
  if (old)
    return {
      ...reel,
      shots: reel.shots.map((s) => (s === old ? { ...s, camera: pose.camera, objects: pose.objects } : s)),
    };
  if (reel.shots.length >= MAX_KEYS) throw Error("This scene is full. Remove a shot first.");
  const { a, b, t } = bracket(reel.shots, f);
  // Preserve the direction when splitting an orbit. Shortest-path interpolation
  // alone would send the second half of a 360° turn back the way it came.
  const u = a === b ? 0 : easing(t, b.ease);
  const yaw0 = orbitOf(a.camera).theta,
    yaw1 = orbitOf(b.camera).theta,
    mid = orbitOf(pose.camera).theta;
  const full = angleDifference(yaw0, yaw1) + 2 * Math.PI * b.turns;
  const swept =
    reel.glide && a !== b && b.ease !== "cut" ? glideSegment(reel.shots, reel.shots.indexOf(a)).yaw(t) : u * full;
  const before = a === b ? 0 : Math.round((swept - angleDifference(yaw0, mid)) / (2 * Math.PI));
  const after = a === b ? 0 : Math.round((full - swept - angleDifference(mid, yaw1)) / (2 * Math.PI));
  const shots = reel.shots.map((s) => (a !== b && s === b && s.turns ? { ...s, turns: after } : s));
  const next: Shot = {
    id,
    caption,
    frame: f,
    ease: a === b ? "smooth" : b.ease,
    turns: before,
    ...(reel.shots.some((k) => k.focus != null) ? { focus: focusAt(reel, f) } : {}),
    ...(reel.shots.some((k) => k.light) ? { light: keyLight(reel, f) } : {}),
    camera: pose.camera,
    objects: pose.objects,
  };
  return { ...reel, shots: [...shots, next].sort((x, y) => x.frame - y.frame) };
}
/** Add time after the playhead, or capture exactly what is being scrubbed.
 * The operation returns a new document and the destination playhead. */
export function addShot(reel: Reel, frame: number, seconds = 2, caption = "") {
  const t = limits(Math.round(frame), 0, lengthInFrames(reel));
  if (!shotAt(reel, t)) return { reel: putShot(reel, t, sample(reel, t), caption), frame: t };
  const add = limits(Math.round(seconds * FPS), 1, MAX_FRAMES);
  if (lengthInFrames(reel) + add > MAX_FRAMES) throw Error("Shorten the scene before adding time.");
  const shifted = { ...reel, shots: reel.shots.map((s) => (s.frame <= t ? s : { ...s, frame: s.frame + add })) };
  let next = putShot(shifted, t + add, sample(reel, t), caption);
  if (reel.shots.some((k) => k.light)) next = lightAtShot(next, t + add, keyLight(reel, t));
  // A duplicated key is a hold until the user poses it.
  return { reel: editShot(next, t + add, { ease: "smooth", turns: 0 }), frame: t + add };
}
export function editShot(reel: Reel, frame: number, patch: Partial<Pick<Shot, "caption" | "turns" | "ease">>) {
  return { ...reel, shots: reel.shots.map((s) => (s.frame === frame ? { ...s, ...patch } : s)) };
}
export function removeShot(reel: Reel, id: string) {
  if (reel.shots.length <= 2) return reel;
  const shots = reel.shots.filter((s) => s.id !== id);
  if (shots.length === reel.shots.length) return reel;
  if (shots[0].frame !== 0) shots[0] = { ...shots[0], frame: 0, turns: 0 };
  return { ...reel, shots };
}
export function moveShot(reel: Reel, id: string, into: number) {
  const ix = reel.shots.findIndex((k) => k.id === id);
  if (ix < 0 || ix === into || into < 0 || into >= reel.shots.length) return reel;
  const frames = reel.shots.map((s) => s.frame);
  const shots = reel.shots.slice();
  shots.splice(into, 0, ...shots.splice(ix, 1));
  return { ...reel, shots: shots.map((s, i) => ({ ...s, frame: frames[i], turns: i ? s.turns : 0 })) };
}
export function changeArrival(reel: Reel, id: string, frame: number, ripple = false) {
  const i = reel.shots.findIndex((x) => x.id === id);
  if (i <= 0 || !Number.isFinite(frame)) return reel;
  const old = reel.shots[i].frame;
  const hi = ripple ? MAX_FRAMES - lengthInFrames(reel) + old : (reel.shots[i + 1]?.frame ?? MAX_FRAMES + 1) - 1;
  const offset = limits(Math.round(frame), reel.shots[i - 1].frame + 1, hi) - old;
  if (!offset) return reel;
  return {
    ...reel,
    shots: reel.shots.map((s, j) => (j === i || (ripple && j > i) ? { ...s, frame: s.frame + offset } : s)),
  };
}
export function retime(reel: Reel, frames: number) {
  if (!Number.isFinite(frames)) return reel;
  const f = limits(Math.round(frames), reel.shots.length - 1, MAX_FRAMES);
  const ratio = f / lengthInFrames(reel);
  let prev = -1;
  const start = reel.trim ? limits(Math.round(reel.trim[0] * ratio), 0, f - 1) : 0;
  return {
    ...reel,
    ...(reel.trim
      ? { trim: [start, limits(Math.round(reel.trim[1] * ratio), start + 1, f)] as [number, number] }
      : {}),
    shots: reel.shots.map((s, i) => {
      const frame = limits(Math.round(s.frame * ratio), prev + 1, f - (reel.shots.length - 1 - i));
      prev = frame;
      return { ...s, frame };
    }),
    clips: Object.fromEntries(
      Object.entries(reel.clips).map(([id, c]) => [id, { ...c, start: limits(Math.round(c.start * ratio), 0, f) }]),
    ),
  };
}
export function patchObject(reel: Reel, frame: number, id: string, patch: Partial<ObjectPose>, every = false) {
  const key = shotAt(reel, frame);
  const updated = every || key ? reel : putShot(reel, frame, sample(reel, frame));
  return {
    ...updated,
    shots: updated.shots.map((s) => {
      if (!every && s.frame !== frame) return s;
      const before = s.objects[id];
      if (!before) return s;
      const pose = {
        ...before,
        ...patch,
        joints: patch.joints ? { ...before.joints, ...patch.joints } : before.joints,
      };
      return { ...s, objects: { ...s.objects, [id]: pose } };
    }),
  };
}
/** Placement of an animated actor translates its entire path as a unit.
 * Keyed movement is retained instead of replacing every position by a constant. */
export function translateTrack(reel: Reel, id: string, by: Point): Reel {
  return {
    ...reel,
    shots: reel.shots.map((k) => {
      const object = k.objects[id];
      if (!object) return k;
      const at = object.at.map((v, i) => v + by[i]) as Point;
      return { ...k, objects: { ...k.objects, [id]: { ...object, at } } };
    }),
  };
}
export function addSource(reel: Reel, source: SourceRef, defaults: StagePose["objects"]) {
  if (reel.sources.length >= MAX_SOURCES) throw Error("Remove an object before adding another.");
  return {
    ...reel,
    sources: [...reel.sources, source],
    shots: reel.shots.map((s) => ({ ...s, objects: { ...s.objects, ...defaults } })),
  };
}
export function removeSource(reel: Reel, id: string): Reel {
  if (id === reel.sources[0]?.id || !reel.sources.some((s) => s.id === id)) return reel;
  const retain = <T>(map: Record<string, T>) =>
    Object.fromEntries(Object.entries(map).filter(([k]) => k !== id && !k.startsWith(id + "/")));
  return {
    ...reel,
    ...(reel.track?.actor === id || reel.track?.actor.startsWith(id + "/") ? { track: undefined } : {}),
    sources: reel.sources.filter((s) => s.id !== id),
    clips: retain(reel.clips),
    cues: reel.cues?.filter((c) => c.actor !== id && !c.actor.startsWith(id + "/")),
    shots: reel.shots.map((s) => ({ ...s, objects: retain(s.objects) })),
  };
}
