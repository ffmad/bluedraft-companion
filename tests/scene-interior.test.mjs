import { test } from "node:test";
import assert from "node:assert/strict";
import { Group, BoxGeometry, Mesh } from "three";
import { interior } from "../src/scene/interior.ts";
import { makeField, indexAt } from "../packages/viewer/walk.ts";
import { identity, sample } from "../src/scene/timeline.ts";
import { readReel } from "../src/scene/schema.ts";
const pose = { objects: { root: identity([0, 0, 0]) }, camera: { eye: [2, 2, 3], target: [0, 0, 0], fov: 34 } };
const seed = {
  schema: 1,
  title: "Test",
  aspect: "16:9",
  shots: [],
  style: { look: "day", angle: 0, power: 1, grid: false, ground: true, occlusion: 0.8 },
  sources: [{ id: "root", project: "a", asset: "a", revision: "r" }],
  clips: {},
};
function makeRoom(withDetail) {
  const room = new Group();
  function box(w, h, d, x, y, z) {
    const m = new Mesh(new BoxGeometry(w, h, d));
    m.position.set(x, y, z);
    room.add(m);
  }
  box(5, 0.08, 4, 0, -0.04, 0);
  box(0.12, 2.75, 4, -2.4, 1.35, 0);
  box(5, 2.75, 0.11, 0, 1.35, -1.93);
  box(1.84, 0.06, 0.93, 0, 0.75, 0.04);
  if (withDetail) for (let j = 0; j < 4; j++) box(0.062, 0.23, 0.14, j / 12, 0.901, 0.06);
  return room;
}
test("room moves keep every sampled viewpoint on navigable space including cuts", () => {
  for (const withDetail of [true, false]) {
    const room = makeRoom(withDetail),
      field = makeField(room);
    assert.ok(field);
    const film = readReel(JSON.stringify(interior(room, seed, pose)));
    assert.ok(film.eyeLevel);
    assert.equal(film.style.occlusion, 0.8);
    assert.equal(film.shots.length, withDetail ? 6 : 4);
    const length = film.shots.at(-1).frame;
    for (let t = 0; t <= length; t++) {
      const { eye } = sample(film, t).camera;
      assert.equal(field.valid[indexAt(field, [eye[0], eye[2]])], 1);
      assert.ok(eye[1] > field.floor + 0.8 && eye[1] < field.floor + 1.85);
    }
  }
});
test("an open corner is established from its open side, even if the model was viewed from behind", () => {
  for (const [x, z] of [
    [2, 3],
    [-2, -3],
    [2, -3],
    [-3, 2],
    [0, -3],
  ]) {
    const film = interior(makeRoom(true), seed, { ...pose, camera: { ...pose.camera, eye: [x, 2, z] } });
    const eye = film.shots[0].camera.eye;
    assert(eye[0] > 0 && eye[2] > 0, "looking out of the set from " + eye);
  }
});
test("a room film refuses to fly through a model with no floor", () => {
  assert.throws(() => interior(new Group(), seed, pose), /level floor/);
  assert.equal(seed.shots.length, 0);
});
