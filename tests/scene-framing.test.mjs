import assert from "node:assert/strict";
import { test } from "node:test";
import { Vector3, PerspectiveCamera, Box3 } from "three";
import { framePoints, corners, changedFormat } from "../src/scene/framing.ts";
test("the actual 3D projection includes every box corner, from a narrow phone to CinemaScope", () => {
  for (const ratio of [9 / 16, 1, 16 / 9, 2.39])
    for (const scale of [0.01, 0.1, 1, 20])
      for (let i = 0; i < 80; i++) {
        const v = (x, y, z) => new Vector3(x * scale, y * scale, z * scale);
        const pts = [
          ...corners(new Box3(v(-1, -1, 1), v(3, 4, 2))),
          ...corners(new Box3(v(2, 2, -4), v(2.1, 3, -3))),
        ];
        const pose = framePoints(pts, [Math.sin(i), i % 2 ? 1 : -0.7, Math.cos(i)], ratio, 38, 0.86);
        const c = new PerspectiveCamera(pose.fov, ratio, 0.000001, 3000);
        c.position.set(...pose.eye);
        c.lookAt(...pose.target);
        c.updateMatrixWorld();
        for (const p of pts) {
          const q = p.project(c);
          assert.ok(Math.max(Math.abs(q.x), Math.abs(q.y)) < 0.860001);
          assert.ok(q.z < 1 && q.z > -1);
        }
      }
});
test("portrait and landscape round-trip without changing authored lenses or targets", () => {
  const p = { aspect: "16:9", shots: [{ camera: { eye: [3, 2, 7], target: [1, 0, 2], fov: 19 } }] };
  const q = changedFormat(changedFormat(changedFormat(p, "9:16"), "4:5"), "16:9");
  assert.ok(new Vector3(...q.shots[0].camera.eye).distanceTo(new Vector3(3, 2, 7)) < 1e-10);
  assert.deepEqual(q.shots[0].camera.target, p.shots[0].camera.target);
});
