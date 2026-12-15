import { test } from "node:test";
import assert from "node:assert/strict";
import { Box3, Mesh, MeshBasicMaterial, BoxGeometry, Vector3, Ray, PerspectiveCamera } from "three";
import { SurfaceField } from "../src/scene/surface.ts";
function item(size, at) {
  const m = new Mesh(new BoxGeometry(...size), new MeshBasicMaterial());
  m.position.set(...at);
  m.updateMatrixWorld();
  return m;
}
const slab = item([2, 0.2, 1], [1, 1, 1]);
const box = new Box3(new Vector3(0.3, -0.1, 0.4), new Vector3(0.7, 0.3, 0.6));
const pivot = [0.5, 0, 0.5];
const cast = (x, z = 1) => new Ray(new Vector3(x, 4, z), new Vector3(0, -1, 0));
test("placement accounts for an offset pivot and rejects unsupported edges and walls", () => {
  const field = new SurfaceField([slab], box, pivot);
  const landing = field.along(cast(1));
  assert.equal(landing.status, "surface");
  assert.ok(Math.abs(landing.at[1] - 1.2) < 1e-6);
  assert.deepEqual(field.along(cast(6)).at, [6, 0.1, 1]);
  assert.equal(field.along(cast(1.95)).status, "edge");
  assert.equal(field.along(cast(1.95), true).status, "surface");
  assert.equal(field.along(new Ray(new Vector3(1, 1, 5), new Vector3(0, 0, -1))).status, "wall");
  assert.equal(field.along(new Ray(new Vector3(1, 4, 1), new Vector3(0, 1, 0))), null);
});
test("a neighbouring solid can block the footprint but a broad furniture panel can support it", () => {
  const obstruction = item([0.06, 0.24, 0.06], [1.13, 1.22, 1]);
  const field = new SurfaceField([slab, obstruction], box, pivot);
  assert.equal(field.along(cast(1)).status, "blocked");
  assert.equal(field.below([0.6, 2, 1]).status, "surface");
  const cam = new PerspectiveCamera(34, 1, 0.001, 20);
  cam.position.set(0.6, 2, 2);
  cam.lookAt(0.6, 1.1, 1);
  const p = field.suggest(cam);
  assert.ok(Math.abs(p.at[0] - 0.6) < 1e-6 && Math.abs(p.at[1] - 1.2) < 1e-6);
});
import { translateTrack, identity } from "../src/scene/timeline.ts";
test("group placement translates across the timeline without erasing keyed travel", () => {
  const d = {
    shots: [
      { objects: { a: identity([0, 0.7, 0]), b: identity() } },
      { objects: { a: identity([1, 0.9, 0]), b: identity() } },
    ],
  };
  const placed = translateTrack(d, "a", [2, 0, 1]);
  assert.deepEqual(
    placed.shots.map((s) => s.objects.a.at),
    [
      [2, 0.7, 1],
      [3, 0.9, 1],
    ],
  );
  assert.equal(placed.shots[0].objects.b, d.shots[0].objects.b);
});
