import { test } from "node:test";
import assert from "node:assert/strict";
import {
  blendCamera,
  orbitOf,
  sampleFlight,
  GestureGuard,
  panZoom,
  turnCamera,
} from "../packages/viewer/cameraPath.ts";
const front = { eye: [1, 1, 6], target: [1, 1, 1], fov: 36 };
const back = { ...front, eye: [1, 1, -4] };
test("the camera stays clear through rear, zoom, full orbit and angle seam", () => {
  assert.ok(Math.abs(orbitOf(blendCamera(front, back, 0.5)).radius - 5) < 1e-8);
  assert.ok(blendCamera(front, front, 0.5, 1).eye[2] < -3.99);
  assert.ok(blendCamera(turnCamera(back, -0.2), turnCamera(back, 0.2), 0.5).eye[2] < -3.99);
  assert.equal(panZoom(front, 0, 1, 10).eye[2], 2);
  assert.equal(panZoom(front, 5, 1, 10).eye[2], 11);
  assert.ok(Math.abs(orbitOf(blendCamera(front, panZoom(front, 0.25, 0, 10), 0.5)).radius - 2.5) < 1e-7);
  assert.deepEqual(sampleFlight({ from: front, to: back, start: 100, ms: 350 }, 450), { pose: back, done: true });
});
test("no accidental part selection from pinch, orbit return, context menu or cancellation", () => {
  const gestures = new GestureGuard(),
    p = { pointerId: 2, clientX: 302, clientY: 187, type: "pointerup", button: 0 },
    q = { ...p, pointerId: 3 };
  assert.equal(gestures.begin(p), true);
  assert.equal(gestures.begin(q), false);
  assert.equal(gestures.end(q), false);
  assert.equal(gestures.end(p), false);
  gestures.begin(p);
  gestures.move({ ...p, clientY: 220 });
  assert.equal(gestures.end(p), false);
  gestures.begin({ ...p, button: 2 });
  assert.equal(gestures.end(p), false);
  gestures.begin(p);
  assert.equal(gestures.end({ ...p, type: "pointercancel" }), false);
  gestures.begin(p);
  assert.equal(gestures.end(p), true);
  assert.equal(gestures.end(p), false);
});

import { PerspectiveCamera } from "three";
import { surfaces } from "../packages/viewer/orientation.ts";
test("orientation cube presents each visible face and exposes the reverse when squared", () => {
  const camera = new PerspectiveCamera();
  for (const [position, id, flip] of [
    [[0, 0, 1], "front", "back"],
    [[0, 0, -1], "back", "front"],
    [[1, 0, 0], "side", "left"],
    [[-1, 0, 0], "left", "side"],
    [[0, 1, 0.001], "top", "bottom"],
    [[0, -1, 0.001], "bottom", "top"],
  ]) {
    camera.position.set(...position);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    assert.deepEqual(
      surfaces(camera.matrixWorldInverse.elements).map((f) => [f.id, f.next]),
      [[id, flip]],
    );
  }
  camera.position.set(2, 3, 5);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const faces = surfaces(camera.matrixWorldInverse.elements);
  assert.deepEqual(
    faces.map((f) => f.next),
    ["side", "top", "front"],
  );
  for (const f of faces)
    assert.ok(
      f.polygon
        .split(/[ ,]/)
        .map(Number)
        .every((n) => n > 5 && n < 115),
    );
});
