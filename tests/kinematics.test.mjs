import { test } from "node:test";
import assert from "node:assert/strict";
import { Group, Mesh, BoxGeometry, Vector3 } from "three";
import { matchMesh, bindJoints, applyJoints, applySequence } from "../packages/viewer/kinematics.ts";
test("nested joints keep absolute pivot origins, dimensions and rest geometry", () => {
  const root = new Group();
  root.position.set(0.3, 0.7, 0.2);
  const box = new Mesh(new BoxGeometry(0.1, 0.1, 0.1));
  box.position.x = 0.5;
  box.name = "case__dial";
  root.add(box);
  const joints = [0, 1, 2].map((i) => ({
    id: "j" + i,
    parent_joint: i ? "j" + (i - 1) : undefined,
    kind: "hinge",
    part_ids: i === 2 ? ["dial"] : [],
    pivot: [(i + 1) * 100, 0, 0],
    axis: [0, 1, 0],
    range: [0, 90],
  }));
  const vals = {};
  const rig = bindJoints(
    root,
    joints.reverse(),
    [{ mesh: box, partId: matchMesh([{ id: "dial" }], box.name).partId, baseLocalPos: new Vector3() }],
    0.001,
    vals,
  );
  const where = () =>
    box
      .getWorldPosition(new Vector3())
      .toArray()
      .map((x) => Math.round(x * 1000));
  assert.deepEqual(where(), [800, 700, 200]);
  applyJoints(rig, { j2: 90 }, 0.001);
  assert.deepEqual(where(), [600, 700, 0]);
  applyJoints(rig, { j0: 90 }, 0.001);
  assert.deepEqual(where(), [400, 700, -200]);
  applyJoints(rig, vals, 0.001);
  assert.deepEqual(where(), [800, 700, 200]);
});
test("seeking a blueprint sequence resets previously reached steps", () => {
  const seq = {
      steps: [
        { joint: "open", start_s: 2, duration_s: 2, to: 60, easing: "linear" },
        { joint: "open", start_s: 5, duration_s: 2, from: 60, to: 10 },
      ],
    },
    joint = { id: "open", range: [5, 90] },
    values = {};
  for (const [time, expected] of [
    [9, 10],
    [3, 32.5],
    [4.9, 60],
    [1, 5],
  ]) {
    applySequence(seq, time, [joint], values);
    assert.equal(values.open, expected);
  }
});
