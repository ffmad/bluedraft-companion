import assert from "node:assert/strict";
import { test } from "node:test";
import { Mesh, BoxGeometry, InstancedMesh, MeshBasicMaterial, Matrix4, Vector3, Raycaster, Group } from "three";
import { featureFromHit, targetPoint, tracked } from "../src/scene/tracking.ts";
import { removeSource } from "../src/scene/timeline.ts";
import { bakeMotion } from "../src/scene/motionData.ts";
test("a picked point follows a joint, scale, and whole-model translation; invalid meshes never bind", () => {
  const mesh = new Mesh(new BoxGeometry());
  const a = { parts: [{ mesh }] };
  const hit = new Raycaster(new Vector3(0.11, 0.25, 3), new Vector3(0, 0, -1)).intersectObject(mesh)[0];
  const p = featureFromHit("root", 0, hit);
  const point = () => new Vector3(...targetPoint(p, a));
  assert(point().distanceTo(hit.point) < 1e-7);
  mesh.rotation.set(0.7, 0.3, 0.9);
  mesh.scale.setScalar(3);
  mesh.position.set(0.1, -2, 0.8);
  assert(point().distanceTo(mesh.localToWorld(hit.point)) < 1e-7);
  assert.equal(targetPoint({ ...p, triangle: 100 }, a), undefined);
  assert.equal(targetPoint({ ...p, instance: 0 }, a), undefined);
});
test("per-instance transforms are applied before the actor transform", () => {
  const mesh = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), 2);
  mesh.setMatrixAt(1, new Matrix4().makeTranslation(3, 0, 0));
  mesh.position.set(2, 0, 0);
  mesh.updateMatrixWorld();
  const hit = new Raycaster(new Vector3(5, 0, 2), new Vector3(0, 0, -1)).intersectObject(mesh)[0];
  const p = featureFromHit("root", 0, hit);
  assert.equal(p.instance, 1);
  assert.deepEqual(targetPoint(p, { parts: [{ mesh }] }), [5, 0, 0.5]);
});
test("the exported camera follows a moving feature even with a stationary eye", async () => {
  const mesh = new Mesh(new BoxGeometry());
  const objects = new Group();
  objects.add(mesh);
  const track = { actor: "item", part: 0, triangle: 1, weights: [0.2, 0.4, 0.4] };
  const rig = { parts: [{ mesh }] };
  const camera = { eye: [0, 1, 4], target: [0, 0, 0], fov: 45 };
  const reel = {
    sources: [{ id: "root" }, { id: "item" }],
    aspect: "16:9",
    track,
    clips: {},
    shots: [0, 9].map((frame) => ({ camera, objects: {}, frame, turns: 0, ease: "linear" })),
  };
  const stage = {
    objects,
    pose(_o, _c, f) {
      mesh.position.x = f / 10;
    },
    resolveCamera: (c, t) => tracked(c, t, rig),
  };
  const { lens, tracks } = await bakeMotion(stage, reel, new AbortController().signal, () => {});
  const rot = tracks.find((t) => t.node === lens && t.property === "rotation");
  assert.equal(rot.values.length, 40);
  for (let f = 0; f <= 9; f++) {
    mesh.position.x = f / 10;
    lens.quaternion.fromArray(rot.values, f * 4);
    lens.updateMatrixWorld();
    const p = new Vector3(...targetPoint(track, rig)).project(lens);
    assert(Math.hypot(p.x, p.y) < 2e-6);
  }
  assert.equal(removeSource(reel, "item").track, undefined);
});
