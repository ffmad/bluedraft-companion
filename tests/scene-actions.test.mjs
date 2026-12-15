import { test } from "node:test";
import assert from "node:assert/strict";
import { readReel, validateBindings } from "../src/scene/schema.ts";
import { directed, replaceCue, slideCue, timing } from "../src/scene/actions.ts";
import { sample, identity, retime, putShot, removeSource, addSource } from "../src/scene/timeline.ts";
const root = { id: "root", project: "hero", revision: "1", asset: "hero.glb" },
  other = { id: "also", project: "other", revision: "1", asset: "second.glb" };
function reel() {
  const keys = [0, 45, 120].map((frame, i) => ({
    id: "s" + i,
    frame,
    turns: 0,
    caption: "",
    ease: "smooth",
    objects: { root: { ...identity(), joints: { a: 23 } } },
    camera: { eye: [0, i + 1, 3], target: [0, 0, 0], fov: 30 },
  }));
  return {
    schema: 1,
    style: { look: "night", power: 1, ground: true, grid: false, angle: 0 },
    sources: [root],
    shots: keys,
    clips: {},
    aspect: "16:9",
    title: "Move",
  };
}
const cue = { id: "turn1", actor: "root", kind: "turn", start: 0.25, end: 0.75, amount: 360 };
const subject = (d, f) => directed(d, f, sample(d, f).objects).root;

import { MAX_KNOTS, simplifyTrail, trailArc, trailAt, pointOnTrail } from "../src/scene/trail.ts";
const stroke = {
  plane: "top",
  knots: [
    [0, 0, 0],
    [1, 0, 0],
    [1, 0, 1],
    [3, 0, 1],
  ],
  smooth: false,
  back: false,
};
const route = { ...cue, kind: "route", amount: 0, trail: stroke };
test("Drawn motion preserves the underlying shot poses, follows distance and can return home", () => {
  const doc = replaceCue(reel(), route);
  assert.deepEqual(directed(doc, 0, sample(doc, 0).objects).root.at, [0, 0, 0]);
  assert.deepEqual(subject(doc, 60).at, [1, 0, 1]);
  assert.deepEqual(subject(doc, 110).at, [3, 0, 1]);
  assert.deepEqual(sample(doc, 60).objects.root.at, [0, 0, 0]);
  assert.deepEqual(readReel(JSON.stringify(doc)).cues, [route]);
  const back = replaceCue(doc, { ...route, trail: { ...stroke, back: true } });
  assert.deepEqual(subject(back, 60).at, [3, 0, 1]);
  assert.deepEqual(subject(back, 90).at, [0, 0, 0]);
  assert.deepEqual(subject(back, 15).at, [0, 0, 0]);
  assert.deepEqual(subject(back, 45).at, subject(back, 75).at);
  assert.deepEqual(pointOnTrail(stroke, 0.25), [1, 0, 0]);
  assert.deepEqual(trailAt(stroke, 1), [3, 0, 1]);
});
test("Freehand paths preserve loops, bound the node count, smooth within the sketch and stay finite", () => {
  const input = Array.from({ length: 3500 }, (_, i) => [Math.sin(i / 113), 0, Math.sin(i / 232)]);
  input.push([0, 0, 0]);
  const knots = simplifyTrail(input, 0.0001);
  assert.ok(knots.length <= MAX_KNOTS && knots.length > 10);
  assert.deepEqual(knots[0], knots.at(-1));
  const trail = { ...stroke, smooth: true, knots };
  assert.ok(trailArc(trail).total > 5);
  for (let j = 0; j <= 800; j++) {
    const p = trailAt(trail, j / 800);
    assert.equal(p[1], 0);
    assert.ok(p.every((v) => Math.abs(v) <= 1));
  }
});
test("Path import rejects malformed coordinates, unbounded strokes and mismatched drawing planes", () => {
  const parse = (trail) => readReel(JSON.stringify(replaceCue(reel(), { ...route, trail })));
  assert.throws(() => parse(undefined));
  for (const change of [
    { plane: "bad" },
    { knots: [] },
    {
      knots: [
        [0, 0, 0],
        [0, 0, 0],
      ],
    },
    {
      knots: [
        [1, 0, 0],
        [2, 0, 0],
      ],
    },
    {
      knots: [
        [0, 0, 0],
        [1, 1, 0],
      ],
    },
    {
      knots: [
        [0, 0, 0],
        [NaN, 0, 3],
      ],
    },
    { knots: Array.from({ length: MAX_KNOTS + 1 }, (_, i) => [i, 0, 0]) },
    { back: "false" },
  ]) {
    assert.throws(() => parse({ ...stroke, ...change }));
  }
});

test("multiple independent actions change their actor at draw time with no key edits or accumulation", () => {
  const orig = reel();
  const d = replaceCue(replaceCue(orig, cue), { ...cue, id: "up", kind: "lift", amount: 2 });
  assert.deepEqual(subject(d, 60).rotation, [0, 180, 0]);
  assert.deepEqual(subject(d, 60).at, [0, 2, 0]);
  assert.deepEqual(sample(d, 60), sample(orig, 60));
  const next = putShot(d, 60, sample(d, 60));
  assert.deepEqual(subject(next, 60), subject(d, 60));
  assert.equal(subject(d, 110).rotation[1], 360);
  assert.equal(subject(replaceCue(d, { ...cue, muted: true }), 60).rotation[1], 0);
  assert.equal(subject(retime(d, 240), 120).rotation[1], 180);
  const parsed = readReel(JSON.stringify(d));
  assert.deepEqual(parsed.cues, d.cues);
});
test("handle movement respects frame limits and a complete action moves as one span", () => {
  assert.deepEqual(timing(slideCue(cue, "span", 1000, 120), 120), [60, 120]);
  assert.deepEqual(timing(slideCue(cue, "span", -120, 120), 120), [0, 60]);
  assert.deepEqual(timing(slideCue(cue, "start", 102, 120), 120), [89, 90]);
  assert.deepEqual(timing(slideCue(cue, "end", -102, 120), 120), [30, 31]);
  const two = addSource(reel(), other, { also: identity() });
  assert.deepEqual(removeSource(replaceCue(two, { ...cue, actor: "also" }), "also").cues, []);
});
test("import rejects unbound actions, flipped intervals, duplicate IDs and bad mechanical targets", () => {
  const c = { ...cue, kind: "joint", joint: "a", amount: 39 };
  const d = replaceCue(reel(), c);
  const parse = (cues) => readReel(JSON.stringify({ ...d, cues }));
  assert.equal(subject(parse([c]), 60).joints.a, 39);
  const item = { id: "root", joints: [{ id: "a", kind: "hinge", range: [0, 90] }], motions: [], parts: [] };
  validateBindings(parse([c]), [item]);
  for (const patch of [
    { actor: "bad" },
    { kind: "unknown" },
    { start: 0.75 },
    { joint: "__proto__" },
    { kind: "assemble", amount: 2 },
  ])
    assert.throws(() => parse([{ ...c, ...patch }]));
  assert.throws(() => validateBindings(parse([{ ...c, amount: 120 }]), [item]));
  assert.throws(() => parse([c, c]));
});
import { composeMotion } from "../src/scene/composeMotion.ts";
import { Vector3, PerspectiveCamera } from "three";
test("motion fit follows the moving silhouette across the clip with no extra camera keys", () => {
  const original = replaceCue(reel(), { ...cue, kind: "lift", amount: 1.23 });
  function cloud(o) {
    const out = [];
    for (const x of [-0.65, 0.65])
      for (const y of [0, 0.2])
        for (const z of [-0.3, 0.3]) out.push(new Vector3(x, y, z).add(new Vector3(...o.root.at)));
    return out;
  }
  const d = composeMotion(original, cloud);
  assert.equal(d.shots.length, original.shots.length);
  assert.deepEqual(d.cues, original.cues);
  assert.deepEqual(
    d.shots.map((s) => s.objects),
    original.shots.map((s) => s.objects),
  );
  for (let f = 0; f <= 120; f++) {
    const p = sample(d, f);
    const lens = new PerspectiveCamera(p.camera.fov, 16 / 9, 0.01, 500);
    lens.position.fromArray(p.camera.eye);
    lens.lookAt(...p.camera.target);
    lens.updateMatrixWorld();
    for (const v of cloud(directed(d, f, p.objects))) {
      v.project(lens);
      assert.ok(Math.max(Math.abs(v.x), Math.abs(v.y)) < 0.94);
    }
  }
});
