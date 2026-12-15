import { test } from "node:test";
import assert from "node:assert/strict";
import { identity, uid, addShot, changeArrival, retime, patchObject } from "../src/scene/timeline.ts";
import { readReel, validateBindings } from "../src/scene/schema.ts";
const root = { id: "root", project: "p", asset: "model.glb", revision: "1" };
function scene() {
  const keys = [0, 48].map((frame) => ({
    frame,
    id: uid(),
    turns: 0,
    caption: "",
    ease: "smooth",
    camera: { eye: [1, 2, 3], target: [1, 1, 2], fov: 29 },
    objects: { root: { ...identity(), joints: { a: 23 } } },
  }));
  return {
    schema: 1,
    title: "test 📷",
    aspect: "16:9",
    style: { look: "night", power: 1, angle: 0, ground: true, grid: false },
    clips: {},
    sources: [root],
    shots: keys,
  };
}
const parse = (x) => readReel(JSON.stringify(x), root);
const rig = [{ id: "root", joints: [{ id: "a", range: [0, 90] }], motions: [] }];
test("moves, splits and retiming round-trip as data, never as executable scene content", () => {
  let reel = scene();
  reel = addShot(reel, 20).reel;
  reel = patchObject(reel, 32, "root", { joints: { a: 80 } });
  reel = retime(reel, 100);
  const decoded = parse(reel);
  assert.deepEqual(JSON.parse(JSON.stringify(reel)), decoded);
  validateBindings(decoded, rig);
  const edited = structuredClone(reel);
  edited.script = "anything";
  edited.sources[0].url = "https://example.com";
  edited.shots[0].objects.root.uniform = "test";
  assert.deepEqual(parse(edited), decoded);
});
test("mismatched base, malformed key order, unbound actors, invalid optics and prototype names fail before loading", () => {
  for (const change of [
    (d) => (d.sources[0].revision = "stale"),
    (d) => d.shots.reverse(),
    (d) => (d.shots[1].frame = 0),
    (d) => (d.shots[1].id = d.shots[0].id),
    (d) => (d.shots[0].objects.root.at = [0, 1, null]),
    (d) => (d.shots[1].objects.root.joints.b = 3),
    (d) => (d.style.look = "constructor"),
    (d) => (d.aspect = "toString"),
    (d) => (d.shots[1].camera.target = d.shots[1].camera.eye),
    (d) => (d.shots[0].objects.root.size = -1),
    (d) => (d.shots[0].objects.unknown = identity()),
    (d) => (d.clips.root = { name: "j", speed: -1, loop: true, start: 0 }),
    (d) => (d.shots[0].objects.root.joints = JSON.parse('{"__proto__":0}')),
  ]) {
    const doc = structuredClone(scene());
    change(doc);
    assert.throws(() => parse(doc));
  }
  assert.throws(() => readReel('{"invalid":'));
});
test("stale actors, unavailable clips, or a driver outside its motion range are rejected atomically", () => {
  const d = scene();
  assert.throws(() => validateBindings(parse(d), []));
  d.clips.root = { name: "missing", start: 0, speed: 1, loop: true };
  assert.throws(() => validateBindings(parse(d), rig));
  d.clips = {};
  d.shots[1].objects.root.joints.a = 125;
  assert.throws(() => validateBindings(parse(d), rig));
});

test("tracking is restricted to known, real surfaces in this exact model revision", () => {
  const d = scene();
  const track = { actor: "root", part: 0, triangle: 0, weights: [0.25, 0.25, 0.5] };
  const p = parse({ ...d, track });
  assert.deepEqual(p.track, track);
  assert.throws(() => validateBindings(p, rig));
  for (const x of [
    { actor: "alien" },
    { triangle: -2 },
    { triangle: 0.5 },
    { part: -1 },
    { weights: [0, 0, 0] },
    { weights: [-1, 2, 0] },
    { weights: [0, 1] },
    { instance: -1 },
  ])
    assert.throws(() => parse({ ...d, track: { ...track, ...x } }));
});
