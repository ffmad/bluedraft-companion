import { test } from "node:test";
import assert from "node:assert/strict";
import { keyGestures, distanceToGesture, nearCamera } from "../packages/viewer/performance.ts";
import { turnCamera } from "../packages/viewer/cameraPath.ts";
const pose = { eye: [1, 1, 6], target: [1, 1, 1], fov: 38 };
const point = (frame, angle = 0, dial = 0, spread = 0) => ({
  frame,
  camera: turnCamera(pose, angle),
  spread,
  joints: { dial },
});
test("orbit performance preserves a complete turn, holds, change of direction, and strips idle time", () => {
  const raw = Array.from({ length: 331 }, (_, i) =>
    point(i, Math.min(1, Math.max(0, (i - 90) / 120)) * Math.PI * 2),
  );
  const keys = keyGestures(raw);
  assert.ok(keys.length >= 3 && keys.length <= 8);
  assert.equal(keys.at(-1).frame, 120);
  for (let i = 0; i < 120; i++) {
    const right = keys.findIndex((k) => k.frame > i);
    assert.ok(distanceToGesture({ ...raw[90 + i], frame: i }, keys[right - 1], keys[right]) < 0.0031);
  }
  const v = keyGestures([point(0), point(15, 0.2), point(18, 0.4), point(36, 0.4), point(48, 0.2)]);
  assert.ok(v.some((k) => k.frame === 18) && v.some((k) => k.frame === 36));
});
test("a stationary camera can still capture a submillimetre button, and spreading an assembly", () => {
  const raw = [point(0), point(4), point(8, 0, 0.00001), point(10), point(22, 0, 0, 0.8), point(32), point(60)];
  const keys = keyGestures(raw, { dial: 0.00001 });
  assert.deepEqual(
    keys.map((k) => k.frame),
    [0, 4, 6, 18, 28],
  );
  assert.equal(keys[1].joints.dial, 0.00001);
  assert.deepEqual(keyGestures([point(10), point(14), point(26)]), []);
  assert.deepEqual(
    keyGestures([point(0), point(1, 0.9), point(1, 0.5)]).map((p) => p.frame),
    [0, 12],
  );
});
test("calibrated pose shifts to the floor anchor, widening lens on narrower delivery formats", () => {
  const camera = nearCamera(pose, [1, 1, 1], 2, 2);
  assert.deepEqual(camera, { target: [0, 0, 0], eye: [0, 0, 5], fov: 38 });
  const vertical = nearCamera(pose, [1, 1, 1], 1.5, 0.75);
  assert.ok(vertical.fov > 60);
  assert.deepEqual(vertical.eye, camera.eye);
});
test("adaptive fit respects the global cap and preserves the last sample", () => {
  const raw = Array.from({ length: 450 }, (_, i) => point(i, Math.sin(i * 0.55), i % 3));
  const keys = keyGestures(raw, {}, 30);
  assert.equal(keys.length, 30);
  assert.equal(keys.at(-1).frame, 449);
});
