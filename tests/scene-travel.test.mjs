import { test } from "node:test";
import assert from "node:assert/strict";
import { freeSpin, unwrapSpin, keyGestures } from "../packages/viewer/performance.ts";
import { turnCamera, orbitOf, angleDifference } from "../packages/viewer/cameraPath.ts";
import { sample, identity, putShot } from "../src/scene/timeline.ts";
import { steadyCamera } from "../src/scene/travel.ts";
const pose = { eye: [0, 0, 4], target: [0, 0, 0], fov: 36 };
const make = (t, angle, options = {}) => ({
  id: String(t),
  camera: turnCamera(pose, angle),
  frame: t,
  ease: "smooth",
  turns: 0,
  objects: { root: { ...identity(), joints: { turn: t * 11 } } },
  ...options,
});
const theta = (r, t) => orbitOf(sample(r, t).camera).theta;
test("pass-through matches irregular key times, nonzero slope on both sides, and stays within each interval", () => {
  const reel = { glide: true, shots: [make(0, 2.8), make(18, -3), make(26, -2.75), make(54, -2.89)] };
  const velocity = (t, h) => angleDifference(theta(reel, t), theta(reel, t + h)) / h;
  assert.ok(velocity(18, 0.0001) > 0.015);
  assert.ok(Math.abs(velocity(18, 0.0001) - velocity(18, -0.0001)) < 1e-5);
  assert.ok(Math.abs(velocity(26, 0.0001)) < 1e-5);
  for (const shot of reel.shots) assert.deepEqual(sample(reel, shot.frame).camera, shot.camera);
  for (let i = 0; i <= 54; i++) {
    assert.deepEqual(sample(reel, i).objects, sample({ ...reel, glide: false }, i).objects);
    if (i >= 18) assert.ok(theta(reel, i) <= -2.75 + 1e-5);
  }
});
test("glide preserves revolutions, cuts and exact endpoints when adding shots", () => {
  const original = {
    glide: true,
    shots: [make(0, 0), make(90, 0.2, { turns: 2 }), make(105, 2, { ease: "cut" }), make(120, 2.4)],
  };
  const reel = putShot(original, 56, sample(original, 56));
  for (const r of [reel, original]) {
    let rotation = 0;
    for (let i = 0; i < 90; i++) rotation += angleDifference(theta(r, i), theta(r, i + 1));
    assert.ok(Math.abs(rotation - 4 * Math.PI - 0.2) < 1e-6);
    assert.deepEqual(sample(r, 104.9).camera, sample(r, 90).camera);
    assert.deepEqual(sample(r, 105).camera, original.shots[2].camera);
  }
});
test("symmetric steady filter lowers jitter and leaves holds, edits and mechanism values alone", () => {
  const shots = Array.from({ length: 31 }, (_, i) => make(i * 2, i * 0.041 + (i % 2 ? 0.022 : -0.022)));
  shots[15].ease = "cut";
  shots[22].camera = shots[21].camera;
  const clean = steadyCamera({ shots });
  const noise = (s) =>
    s.slice(2, 12).reduce((d, k, i) => d + Math.abs(orbitOf(k.camera).theta - 0.041 * (i + 2)), 0);
  assert.ok(noise(clean.shots) < noise(shots) * 0.24);
  for (const i of [0, 14, 15, 21, 22, 30]) assert.deepEqual(clean.shots[i].camera, shots[i].camera);
  for (const [i, s] of shots.entries()) assert.deepEqual(clean.shots[i].objects, s.objects);
});
test("continuous spin crosses zero without running an almost-full turn backwards", () => {
  const raw = [352, 357, 2, 7, 12, 7, 2, 357, 352].map((dial, frame) => ({
    frame,
    spread: 0,
    joints: { dial, hinge: dial },
    camera: pose,
  }));
  const clean = unwrapSpin(raw, ["dial"]);
  assert.deepEqual(
    clean.map((v) => v.joints.dial),
    [352, 357, 362, 367, 372, 367, 362, 357, 352],
  );
  assert.equal(clean[2].joints.hinge, 2);
  assert.equal(raw[2].joints.dial, 2);
  assert.ok(keyGestures(clean, { dial: 360, hinge: 360 }).length > 2);
  assert.ok(freeSpin({ range: [0, 360], kind: "spin" }));
  assert.ok(!freeSpin({ range: [0, 360], kind: "hinge" }));
  assert.ok(!freeSpin({ range: [-35, 35], kind: "spin" }));
});
