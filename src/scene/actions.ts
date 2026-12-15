import { trailAt, type Trail } from "./trail.ts";
import type { ObjectPose, Reel, StagePose } from "./timeline.ts";
export const cueKinds = ["turn", "lift", "slide", "land", "assemble", "joint", "route"] as const;
export type CueKind = (typeof cueKinds)[number];
export const MAX_CUES = 32;
/** start and end belong to the whole, untrimmed take. Cropping leaves
 * them where they are, changing the take length retimes the actions. */
export type Cue = {
  id: string;
  actor: string;
  start: number;
  end: number;
  kind: CueKind;
  amount: number;
  joint?: string;
  muted?: boolean;
  trail?: Trail;
};
export const label: Record<CueKind, string> = {
  route: "Draw a path",
  turn: "Turn",
  lift: "Lift",
  slide: "Slide in",
  land: "Set down",
  assemble: "Assemble",
  joint: "Move part",
};
export const glyph: Record<CueKind, string> = {
  route: "edit",
  turn: "spin",
  lift: "lift",
  slide: "arrow-right",
  land: "arrow-down",
  assemble: "layers",
  joint: "joint",
};
export const colour: Record<CueKind, string> = {
  route: "#017b94",
  turn: "#477cfe",
  lift: "#007d71",
  slide: "#8260e6",
  land: "#b05227",
  assemble: "#246cac",
  joint: "#ad468b",
};
export function timing(c: Cue, total: number) {
  const start = Math.max(0, Math.min(total - 1, Math.round(c.start * total)));
  return [start, Math.min(total, Math.max(start + 1, Math.round(c.end * total)))] as const;
}
export function withTiming(c: Cue, start: number, end: number, total: number) {
  const a = Math.max(0, Math.min(total - 1, Math.round(start)));
  const b = Math.max(a + 1, Math.min(total, Math.round(end)));
  return { ...c, start: a / total, end: b / total };
}
export function slideCue(c: Cue, part: "start" | "end" | "span", delta: number, frames: number): Cue {
  const [a, b] = timing(c, frames);
  const move =
    part === "start"
      ? Math.min(b - 1 - a, delta)
      : part === "end"
        ? Math.max(a + 1 - b, delta)
        : Math.min(frames - b, Math.max(-a, delta));
  return withTiming(c, part === "end" ? a : a + move, part === "start" ? b : b + move, frames);
}
export function replaceCue(d: Reel, c: Cue, remove = false): Reel {
  const cues = d.cues ?? [];
  if (remove) return { ...d, cues: cues.filter((s) => s.id !== c.id) };
  if (cues.some((s) => s.id === c.id)) return { ...d, cues: cues.map((x) => (x.id === c.id ? c : x)) };
  if (cues.length >= MAX_CUES) throw Error("Remove an action before adding another.");
  return { ...d, cues: [...cues, c] };
}
function act(original: ObjectPose, c: Cue, t: number): ObjectPose {
  const o = { ...original };
  const ease = t * t * (3 - 2 * t);
  const pulse = Math.sin(Math.PI * t) ** 2;
  const [x, y, z] = o.at;
  switch (c.kind) {
    case "route": {
      if (c.trail) {
        const p = trailAt(c.trail, t);
        o.at = [x + p[0], y + p[1], z + p[2]];
      }
      break;
    }
    case "turn":
      o.rotation = [o.rotation[0], o.rotation[1] + c.amount * ease, o.rotation[2]];
      break;
    case "lift":
      o.at = [x, y + c.amount * pulse, z];
      break;
    case "slide":
      o.at = [x + c.amount * (1 - ease), y, z];
      break;
    case "land":
      o.at = [x, y + c.amount * (1 - ease), z];
      break;
    case "assemble":
      o.spread += (1 - o.spread) * c.amount * (1 - ease);
      break;
    case "joint": {
      const key = c.joint!;
      if (Object.hasOwn(o.joints, key)) {
        const f = o.joints[key];
        o.joints = { ...o.joints, [key]: f + (c.amount - f) * pulse };
      }
      break;
    }
  }
  return o;
}
// Compose offsets only as the scene is evaluated. Baking an action into
// editable shot values would apply it a second time on the next edit.
export function directed(d: Reel, frame: number, base: StagePose["objects"]) {
  if (!d.cues?.length) return base;
  const out = { ...base },
    total = d.shots.at(-1)!.frame;
  for (const c of d.cues) {
    if (c.muted || !Object.hasOwn(out, c.actor)) continue;
    const [a, b] = timing(c, total);
    out[c.actor] = act(out[c.actor], c, Math.max(0, Math.min(1, (frame - a) / (b - a))));
  }
  return out;
}
