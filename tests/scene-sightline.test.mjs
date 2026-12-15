import { test } from "node:test";
import assert from "node:assert/strict";
import { Mesh, BoxGeometry, MeshStandardMaterial } from "three";
import { sightline } from "../packages/viewer/sightline.ts";
test("a hidden control is framed from a visible side, independent of object orientation", () => {
  const plate = new Mesh(new BoxGeometry(0.3, 0.04, 0.16), new MeshStandardMaterial());
  const control = new Mesh(new BoxGeometry(0.055, 0.01, 0.029), plate.material);
  control.position.set(0.08, 0.025, 0.03);
  const all = [plate, control];
  for (const direction of [
    [0, -0.8, 1],
    [0, -1, 0.005],
    [1, -1, 0],
  ]) {
    const chosen = sightline(all, [control], direction);
    assert.ok(chosen[1] > 0.35);
  }
  const prev = [0.2, 0.82, 1];
  assert.deepEqual(sightline(all, [control], prev), prev);
  plate.rotation.z = control.rotation.z = Math.PI;
  control.position.set(-0.08, -0.025, 0.03);
  assert.ok(sightline(all, [control], prev)[1] < -0.5);
});
