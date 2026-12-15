import { test } from "node:test";
import assert from "node:assert/strict";
import { restoreFraming, tourOf } from "../packages/viewer/bookmarks.ts";
const view = (x, aspect = 1) => ({
  aspect,
  samples: [
    { frame: 0, camera: { eye: [x, 0.3, 1], target: [0, 0.2, 0], fov: 40 }, joints: { fader: x }, spread: x },
  ],
});
test("tours keep the first aspect and each shot's lighting, joints and framing", () => {
  const a = view(0, 1.7),
    b = view(0.35, 0.6),
    c = { ...view(1), lamp: { angle: 38, elevation: 32, power: 1.2 } };
  const take = tourOf([a, b, c], "Walk");
  assert.equal(take.tour, true);
  assert.equal(take.aspect, 1.7);
  assert.equal(take.samples[1].aspect, 0.6);
  assert.equal(take.samples[1].spread, 0.35);
  assert.equal(take.samples[1].joints.fader, 0.35);
  assert.equal(take.samples[0].lamp.power, 1);
  assert.deepEqual(take.samples[2].lamp, c.lamp);
  assert.equal(take.samples[0].frame, 0);
  assert.ok(take.samples[2].frame > take.samples[1].frame && take.samples[1].frame >= 42);
  assert.equal(b.samples[0].frame, 0);
  assert.throws(() => tourOf([a], "Not enough"));
  assert.throws(() => tourOf(Array(13).fill(b), "Too many"));
  assert.ok(restoreFraming(a, 0.7).fov > 60);
  assert.deepEqual(restoreFraming(a, 1.7), a.samples[0].camera);
});
