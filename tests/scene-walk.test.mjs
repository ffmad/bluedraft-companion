import { test } from "node:test";
import assert from "node:assert/strict";
import { Group, Mesh, BoxGeometry } from "three";
import { makeField, world, entry, route, visible, indexAt, step } from "../packages/viewer/walk.ts";
import { Walker, Footage } from "../packages/viewer/walker.ts";
function stage(block = false) {
  const scene = new Group();
  function add(dim, x, y, z) {
    const node = new Mesh(new BoxGeometry(...dim));
    node.position.set(x, y, z);
    scene.add(node);
    return node;
  }
  for (let k = 0; k < 6; k++) add([6, 0.03, 1], 0, 0.325, k - 2.5);
  add([0.08, 2.8, 6], -3, 1.74, 0);
  if (block) add([0.025, 2.5, 6], 0, 1.59, 0);
  else add([0.08, 2.5, 3], 0, 1.59, 0);
  add([1, 0.07, 1], -1.6, 1.1, -1.65);
  return scene;
}
test("metric floors are inferred from posed triangles and a table is an obstruction even without legs", () => {
  const f = makeField(stage());
  assert.equal(f.floor, 0.34);
  assert.equal(f.valid[indexAt(f, [-1.6, -1.65])], 0);
  assert.equal(f.valid[indexAt(f, [-2, 1.2])], 1);
  assert.ok(!visible(f, [-1, 0], [1, 0]));
  const p = [-1, 0],
    path = route(f, p, [1, 0]);
  assert.ok(path.length > 1);
  for (const [i, q] of path.entries()) assert.ok(visible(f, i ? path[i - 1] : p, q));
  assert.ok(Math.abs(path.at(-1)[0] - 1) < 0.05);
  assert.deepEqual(step(f, p, [2, 0]), p);
  assert.deepEqual(route(makeField(stage(true)), p, [1, 0]), []);
  const table = new Group();
  table.add(new Mesh(new BoxGeometry(0.5, 0.6, 0.7)));
  assert.equal(makeField(table), undefined);
});
test("walk stays on the free cells. Camera history is local, limited and drops idle time", () => {
  const f = makeField(stage());
  const w = new Walker(f, { eye: [5, 4, 5], target: [0, 0, 0], fov: 35 });
  w.pose(1.7);
  assert.ok(w.floorAt(0, -0.8));
  assert.equal(w.floorAt(0, 0.99), undefined);
  const clips = new Footage();
  clips.sample(w.pose(1.7), 0);
  assert.ok(w.aim([-1.8, 0.5]));
  for (let k = 0; k < 480; k++) {
    w.move(1 / 30, 0, 0);
    assert.ok(f.valid[indexAt(f, w.p)]);
    clips.sample(w.pose(1.7), 10000 + (k * 1000) / 30);
  }
  assert.ok(!w.path.length && Math.abs(w.p[0] + 1.8) < 0.04);
  const take = clips.take(1.7);
  assert.ok(take.walk);
  assert.ok(take.samples.length > 2 && take.samples.length <= 52);
  assert.ok(clips.length < 270);
  for (let i = 0; i < 600; i++) {
    w.look(0.013, 0);
    clips.sample(w.pose(1.7), 30000 + (i * 1000) / 30);
  }
  assert.ok(clips.length <= 450);
});
