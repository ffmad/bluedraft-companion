import { test } from "node:test";
import assert from "node:assert/strict";
import { Box3, Vector3 } from "three";
import { traceCamera, project, mapWindow, pathAt, relocate } from "../src/scene/pathMap.ts";
const c = { eye: [0, 0.2, 1], target: [0, 0.1, 0], fov: 42 };
const reel = {
  shots: [0, 120, 160].map((frame, i) => ({
    camera: c,
    frame,
    ease: i === 2 ? "cut" : "linear",
    turns: i === 1 ? 1 : 0,
  })),
};
const box = new Box3(new Vector3(-0.1, 0, -0.1), new Vector3(0.1, 0.16, 0.1));
test("camera diagram draws full revolutions, skips cuts, selects the correct time on the curved path", () => {
  const lines = traceCamera(reel);
  assert.equal(lines[1].length, 0);
  const plane = mapWindow(box, reel, lines, "top", 240, 180, 20);
  assert.deepEqual(project(plane, c.eye), [120, 160]);
  assert.equal(pathAt(plane, lines, [190, 90]), 30);
  assert.equal(pathAt(plane, lines, [120, 20]), 60);
  assert.equal(pathAt(plane, lines, [2, 2]), undefined);
});
test("moving a camera or target never changes depth and moving both leaves the view vector intact", () => {
  for (const section of ["top", "front"]) {
    const p = mapWindow(box, reel, traceCamera(reel), section, 240, 180, 20);
    const a = project(p, c.eye),
      moved = relocate(c, p, "eye", 22, -18);
    assert.deepEqual(moved.target, c.target);
    assert.equal(moved.eye[section === "top" ? 1 : 2], c.eye[section === "top" ? 1 : 2]);
    const b = project(p, moved.eye);
    assert(Math.abs(b[0] - a[0] - 22) < 1e-5 && Math.abs(b[1] - a[1] + 18) < 1e-5);
    const paired = relocate(c, p, "target", 22, -18, true);
    for (let i = 0; i < 3; i++)
      assert(Math.abs(paired.eye[i] - paired.target[i] - (c.eye[i] - c.target[i])) < 1e-7);
  }
});
