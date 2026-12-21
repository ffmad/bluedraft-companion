import {
  aspects,
  looks,
  eases,
  MAX_KEYS,
  MAX_FRAMES,
  MAX_SOURCES,
  type Reel,
  type SourceRef,
  type ObjectPose,
  type ClipSetting,
  type Shot,
  type Aspect,
  type Look,
  type Ease,
} from "./timeline.ts";
import type { Point } from "../../packages/viewer/cameraPath.ts";
import { MAX_KNOTS } from "./trail.ts";
import { cueKinds, type CueKind, type Cue, MAX_CUES } from "./actions.ts";
import { targetPoint, type Feature } from "./tracking.ts";
import type { Actor } from "./actors";

export const MAX_BYTES = 6 * 1024 * 1024;
export const BAD_TAKE = "Invalid scene file. Choose a Bluedraft scene JSON.";
import { freeSpin } from "../../packages/viewer/performance.ts";
function check(ok: unknown, msg = BAD_TAKE): asserts ok {
  if (!ok) throw Error(msg);
}
function object(v: unknown): Record<string, unknown> {
  check(v && typeof v === "object" && !Array.isArray(v));
  return v as Record<string, unknown>;
}
function name(s: unknown, max = 160, empty = false): string {
  check(typeof s === "string" && (empty || s.length) && s.length <= max && !/[\x00-\x1f]/.test(s));
  return s;
}
function id(s: unknown) {
  const v = name(s, 180);
  check(!Object.hasOwn(Object.prototype, v) && v !== "prototype");
  return v;
}
function finite(v: unknown, min = -1e6, max = 1e6, integer = false): number {
  check(typeof v === "number" && Number.isFinite(v) && v >= min && v <= max && (!integer || Number.isInteger(v)));
  return v;
}
function flag(v: unknown) {
  check(typeof v === "boolean");
  return v;
}
function lighting(v: unknown) {
  const light = object(v);
  return {
    angle: finite(light.angle, -360, 360),
    power: finite(light.power, 0.15, 4),
    ...(light.elevation !== undefined ? { elevation: finite(light.elevation, 16, 86) } : {}),
  };
}
function point(v: unknown): Point {
  check(Array.isArray(v) && v.length === 3);
  return v.map((s) => finite(s)) as Point;
}
function oneOf<T extends string>(v: unknown, list: readonly string[]): T {
  check(typeof v === "string" && list.includes(v));
  return v as T;
}
function dictionary<T>(raw: unknown, convert: (value: unknown, key: string) => T, limit = 512): Record<string, T> {
  const entries = Object.entries(object(raw));
  check(entries.length <= limit);
  return Object.fromEntries(entries.map(([k, v]) => [id(k), convert(v, k)]));
}
export function sameRef(a: SourceRef, b: SourceRef) {
  return a.asset === b.asset && a.project === b.project && a.revision === b.revision;
}
export function refKey(s: SourceRef) {
  return JSON.stringify([s.project, s.asset, s.revision]);
}

// Never spread imported properties into a live stage. A take can only
// describe camera and object channels for catalogue refs, never a URL,
// binary blob, shader, script, custom material or arbitrary scene graph.
export function readReel(text: string, expected?: SourceRef): Reel {
  check(text.length <= MAX_BYTES);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw Error(BAD_TAKE);
  }
  const o = object(parsed),
    style = object(o.style);
  check(o.schema === 1 && Array.isArray(o.sources) && o.sources.length >= 1 && o.sources.length <= MAX_SOURCES);
  const ids = new Set<string>();
  const sources = o.sources.map((raw, i): SourceRef => {
    const src = object(raw);
    const key = id(src.id);
    check(!ids.has(key) && (i === 0 ? key === "root" : /^[a-f0-9]{16}$/.test(key)));
    ids.add(key);
    return {
      ...(i===0&&src.ringAdapter!==undefined&&flag(src.ringAdapter)?{ringAdapter:true}:{}),
      id: key,
      project: name(src.project, 500),
      asset: name(src.asset, 1024),
      revision: name(src.revision, 512),
    };
  });
  if (expected) check(sameRef(sources[0], expected), "Open this take on its original model and revision.");
  const clips = dictionary<ClipSetting>(
    o.clips,
    (raw, key) => {
      const v = object(raw);
      check(ids.has(key));
      return {
        name: name(v.name, 256),
        speed: finite(v.speed, 0.01, 32),
        start: finite(v.start, 0, MAX_FRAMES, true),
        loop: flag(v.loop),
      };
    },
    MAX_SOURCES,
  );
  check(Array.isArray(o.shots) && o.shots.length >= 2 && o.shots.length <= MAX_KEYS);
  let last = -1,
    group = "",
    shotIDs = new Set<string>();
  const shots = o.shots.map((raw, i): Shot => {
    const k = object(raw),
      camera = object(k.camera),
      eye = point(camera.eye),
      target = point(camera.target),
      key = id(k.id);
    check(!shotIDs.has(key) && /^[a-zA-Z0-9_-]+$/.test(key));
    shotIDs.add(key);
    check(Math.hypot(...eye.map((x, j) => x - target[j])) >= 1e-7);
    const frame = finite(k.frame, last + 1, MAX_FRAMES, true);
    check(i > 0 || frame === 0);
    last = frame;
    const objects = dictionary<ObjectPose>(
      k.objects,
      (value, key) => {
        const [base, sub, ...extra] = key.split("/");
        check(!extra.length && ids.has(base) && (sub === undefined || /^\d+$/.test(sub)));
        const a = object(value);
        return {
          at: point(a.at),
          rotation: point(a.rotation),
          size: finite(a.size, 0.001, 1000),
          spread: finite(a.spread, 0, 1),
          joints: dictionary(a.joints, (w) => finite(w), 4096),
        };
      },
      1024,
    );
    check([...ids].every((x) => Object.hasOwn(objects, x)));
    const signature = JSON.stringify(
      Object.keys(objects)
        .sort()
        .map((k) => [k, Object.keys(objects[k].joints).sort()]),
    );
    if (i === 0) group = signature;
    check(group === signature);
    return {
      id: key,
      frame,
      caption: name(k.caption, 256, true),
      ...(k.focus !== undefined ? { focus: finite(k.focus, 0.01, 100) } : {}),
      ...(k.light !== undefined ? { light: lighting(k.light) } : {}),
      ease: oneOf<Ease>(k.ease, eases),
      turns: finite(k.turns, -8, 8, true),
      camera: { eye, target, fov: finite(camera.fov, 4, 130) },
      objects,
    };
  });
  let cues: Cue[] | undefined;
  if (o.cues !== undefined) {
    check(Array.isArray(o.cues) && o.cues.length <= MAX_CUES);
    const seen = new Set<string>();
    cues = o.cues.map((raw) => {
      const c = object(raw),
        kind = oneOf<CueKind>(c.kind, cueKinds);
      const key = id(c.id),
        actor = id(c.actor),
        start = finite(c.start, 0, 1),
        end = finite(c.end, 0, 1);
      check(!seen.has(key) && end > start && Object.hasOwn(shots[0].objects, actor));
      seen.add(key);
      const item: Cue = { id: key, actor, kind, start, end, amount: finite(c.amount) };
      if (c.muted !== undefined) item.muted = flag(c.muted);
      if (kind === "route") {
        const path = object(c.trail);
        check(Array.isArray(path.knots) && path.knots.length >= 2 && path.knots.length <= MAX_KNOTS);
        const plane = oneOf<"top" | "front">(path.plane, ["front", "top"]),
          knots = path.knots.map(point);
        check(
          knots[0].every((n) => n === 0) &&
            knots.every((v) => v[plane === "top" ? 1 : 2] === 0) &&
            knots.some((v) => v.some((k) => k !== 0)),
        );
        item.trail = { knots, plane, back: flag(path.back), smooth: flag(path.smooth) };
      }
      if (kind === "joint") {
        item.joint = id(c.joint);
        check(Object.hasOwn(shots[0].objects[actor].joints, item.joint));
      }
      if (kind === "assemble") finite(c.amount, 0, 1);
      if (kind === "turn") finite(c.amount, -1440, 1440);
      return item;
    });
  }
  let track: Feature | undefined;
  if (o.track !== undefined) {
    const v = object(o.track),
      actor = id(v.actor),
      weights = point(v.weights);
    check(
      Object.hasOwn(shots[0].objects, actor) &&
        weights.every((x) => x >= 0 && x <= 1) &&
        Math.abs(weights[0] + weights[1] + weights[2] - 1) < 1e-6,
    );
    track = {
      actor,
      part: finite(v.part, 0, 1e6, true),
      triangle: finite(v.triangle, 0, 1e8, true),
      weights,
      ...(v.instance !== undefined ? { instance: finite(v.instance, 0, 1e7, true) } : {}),
    };
  }
  let trim: [number, number] | undefined;
  if (o.trim !== undefined) {
    check(Array.isArray(o.trim) && o.trim.length === 2);
    const a = finite(o.trim[0], 0, last - 1, true);
    trim = [a, finite(o.trim[1], a + 1, last, true)];
  }
  return {
    schema: 1,
    ...(o.blur !== undefined ? { blur: finite(o.blur, 0, 1) } : {}),
    ...(trim ? { trim } : {}),
    ...(cues?.length ? { cues } : {}),
    ...(o.eyeLevel !== undefined && flag(o.eyeLevel) ? { eyeLevel: true } : {}),
    ...(o.glide !== undefined && flag(o.glide) ? { glide: true } : {}),
    ...(track ? { track } : {}),
    title: name(o.title, 256),
    aspect: oneOf<Aspect>(o.aspect, Object.keys(aspects)),
    sources,
    shots,
    clips,
    style: {
      look: oneOf<Look>(style.look, looks),
      ...(style.occlusion !== undefined ? { occlusion: finite(style.occlusion, 0, 1) } : {}),
      ...lighting(style),
      grid: flag(style.grid),
      ground: flag(style.ground),
    },
  };
}
// Invoked while the candidate meshes are still staged. Reject a missing
// linked object, sequence or driver without touching the previous stage.
export function validateBindings(d: Reel, items: Pick<Actor, "id" | "joints" | "motions" | "parts">[]) {
  const set = d.shots[0].objects;
  if (d.track)
    check(
      targetPoint(
        d.track,
        items.find((a) => a.id === d.track!.actor),
      ),
      "The tracked surface has changed. Reopen this take on its original model.",
    );
  const mismatch = "The moving parts in this take differ from the current model.";
  check(Object.keys(set).length === items.length, mismatch);
  for (const a of items) {
    check(Object.hasOwn(set, a.id), mismatch);
    const c = d.clips[a.id];
    if (c)
      check(
        a.motions.some((m) => m.name === c.name),
        mismatch,
      );
    for (const cue of d.cues ?? []) {
      if (cue.actor !== a.id || cue.kind !== "joint") continue;
      const j = a.joints.find((j) => j.id === cue.joint);
      check(j && !j.driven_by, mismatch);
      check(cue.amount >= Math.min(...j.range) && cue.amount <= Math.max(...j.range), mismatch);
    }
    const ks = set[a.id].joints;
    check(Object.keys(ks).length === a.joints.length && a.joints.every((j) => Object.hasOwn(ks, j.id)), mismatch);
    for (const j of a.joints) {
      if (j.driven_by || freeSpin(j)) continue;
      const [l, h] = j.range;
      for (const shot of d.shots) {
        const v = shot.objects[a.id].joints[j.id];
        check(v >= Math.min(l, h, j.initial ?? l) - 1e-4 && v <= Math.max(l, h, j.initial ?? h) + 1e-4, mismatch);
      }
    }
  }
}
