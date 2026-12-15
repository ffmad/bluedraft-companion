import { test } from "node:test";
import assert from "node:assert/strict";
import { Object3D, Vector3 } from "three";
import { partDriver, closeIn } from "../src/scene/detail.ts";

test("Tapping a subassembly uses its innermost real pivot or its editable driver", () => {
  const [body, knob, follower, other, m] = Array.from({ length: 5 }, () => new Object3D());
  body.add(knob);
  knob.add(follower);
  follower.add(m);
  const rig = [
    { pivotGroup: body, def: { id: "body" } },
    { pivotGroup: knob, def: { id: "knob" } },
    { pivotGroup: follower, def: { id: "gear", driven_by: { driver: "shaft" } } },
    { pivotGroup: other, def: { id: "shaft" } },
  ];
  assert.equal(partDriver(m, rig), "shaft");
  assert.equal(partDriver(m, rig, ["shaft"]), undefined);
  assert.equal(partDriver(knob, rig), "knob");
  assert.equal(partDriver(new Object3D(), rig), undefined);
  rig[3].def.driven_by = { driver: "gear" };
  assert.equal(partDriver(m, rig), undefined);
});
test("Tapping an edge detail draws the camera toward the same visible point without crossing the surface", () => {
  const v = { eye: [1, 3, 7], target: [0, 0, 0], fov: 30 },
    hit = [2, 1, -1];
  for (const w of [0, 0.03, 3, 99])
    for (const ratio of [9 / 16, 16 / 9]) {
      const camera = closeIn(v, hit, w, ratio);
      const dir = (c) => new Vector3(...c.eye).sub(new Vector3(...hit));
      assert.deepEqual(camera.target, hit);
      assert(dir(camera).dot(dir(v)) > 0);
      assert(dir(camera).length() < dir(v).length());
      assert(dir(camera).cross(dir(v)).length() < 1e-9);
    }
  assert.deepEqual(v.target, [0, 0, 0]);
  assert.equal(closeIn(v, v.eye, 10, 1), v);
});
