import { test } from "node:test";
import assert from "node:assert/strict";
import { focusRelative, focusAt, focusAtShot, identity } from "../src/scene/timeline.ts";
import { readReel } from "../src/scene/schema.ts";
const shot = (frame, focus) => ({
  frame,
  focus,
  id: "s" + frame,
  turns: 0,
  caption: "",
  ease: "linear",
  camera: { eye: [0, 0, 5], target: [0, 0, 0], fov: 30 },
  objects: { root: identity([0, 0, 0]) },
});
const d = {
  schema: 1,
  title: "spec",
  aspect: "16:9",
  style: { look: "day", angle: 0, power: 1, ground: true, grid: false },
  shots: [shot(0, 0.5), shot(16, 1)],
  sources: [{ id: "root", project: "a", asset: "a", revision: "1" }],
  clips: {},
  blur: 0.5,
};
test("focusing on a surface changes optical depth without rotating, panning or zooming", () => {
  assert.equal(focusRelative([0, 0, 3], [3, 0, 3], [1, 19, 3]), 1 / 3);
  assert.equal(focusRelative([0, 0, 3], [0, 0, 0], [0.32, 0.4, 2]), 1 / 3);
  assert.equal(focusAt(d, 8), 2 / 3);
  const focus = focusAtShot(d, 8, 1.94);
  assert.equal(focus.shots.length, 3);
  assert.equal(focus.shots[1].focus, 1.94);
  assert.deepEqual(structuredClone(focus.shots[1].objects), d.shots[0].objects);
  for (const k of ["eye", "target"])
    assert.ok(focus.shots[1].camera[k].every((n, i) => Math.abs(n - d.shots[0].camera[k][i]) < 1e-12));
  assert.equal(focus.shots[1].camera.fov, d.shots[0].camera.fov);
  const next = readReel(JSON.stringify(focus));
  assert.equal(next.blur, 0.5);
  assert.equal(focusAt(next, 8), 1.94);
});
test("rack focus holds over cuts, has bounded input and defaults to the target", () => {
  const doc = { ...d, shots: [shot(0, 0.5), { ...shot(16, 1), ease: "cut" }] };
  assert.equal(focusAt(doc, 15), 0.5);
  assert.equal(focusAt(doc, 16), 1);
  assert.throws(() => readReel(JSON.stringify({ ...d, blur: 10 })));
  assert.throws(() => readReel(JSON.stringify({ ...d, shots: [shot(0, 0), shot(5, 1)] })));
  const normal = readReel(JSON.stringify({ ...d, blur: undefined, shots: [shot(0), shot(5)] }));
  assert.equal(normal.blur, undefined);
  assert.equal(focusAt(normal, 3), 1);
});
