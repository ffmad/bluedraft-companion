import test from "node:test";
import assert from "node:assert/strict";
import { createBlockout, disposeMaterialAndTextures } from "../packages/viewer/stageMeshes.ts";
import { driveJoints, defaultJointRestValue } from "../packages/viewer/stageJoints.ts";

test("shared preview meshes retain millimetre units, part identity and shell materials", () => {
  const { root, meshes, bpToWorld, totalTris } = createBlockout({ units: "mm", parts: [
    { id: "case_body", pos: [0, 25, 0], size: [20, 10, 10] },
    { id: "dial", shape: "disc", pos: [0, 40, 0], size: [30, 4, 30], rot_deg: [90, 0, 0] },
  ] });
  assert.equal(bpToWorld, 0.001);
  assert.equal(root.children.length, 2);
  assert.ok(totalTris > 12);
  assert.equal(meshes[0].partId, "case_body");
  assert.equal(meshes[0].mesh.position.y, 0.025);
  assert.equal(meshes[0].mesh.material.transparent, true);
  assert.equal(meshes[1].mesh.material.transparent, false);
  assert.equal(meshes[1].mesh.geometry.type, "CylinderGeometry");
  assert.equal(meshes[1].mesh.rotation.x, Math.PI / 2);
  const material = meshes[0].mesh.material;
  let disposed = 0;
  material.addEventListener("dispose", () => disposed++);
  disposeMaterialAndTextures(material, new Set());
  assert.equal(disposed, 1);
});

test("both stages propagate gated gears and steps once per rising edge, even on a cycle", () => {
  const joints = [
    { id: "dial", range: [0, 10], driven_by: { driver: "hand", ratio: 1 } },
    { id: "hand", range: [0, 360], driven_by: { driver: "dial", ratio: 10, gate_joint: "lock", gate_min: 1 } },
    { id: "counter", range: [0, 360], driven_by: { driver: "dial", ratio: 30, mode: "step" } },
  ];
  const values = { dial: 8, lock: 0 }, pressed = new Map();
  const apply = () => driveJoints("dial", joints, values, pressed, new Set(), () => {});
  assert.equal(defaultJointRestValue({ range: [-1, 1] }), 0);
  apply();
  assert.equal(values.hand, undefined);
  assert.equal(values.counter, 30);
  values.lock = 1;
  apply();
  assert.equal(values.hand, 80);
  assert.equal(values.dial, 8);
  assert.equal(values.counter, 30);
  values.dial = 0;
  apply();
  values.dial = 6;
  apply();
  assert.equal(values.counter, 60);
});
