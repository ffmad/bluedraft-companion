import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { createBlockout, disposeMaterialAndTextures } from "../packages/viewer/stageMeshes.ts";
import { driveJoints, defaultJointRestValue } from "../packages/viewer/stageJoints.ts";
import { computeLayeredExplodeVectors } from "../packages/viewer/explodeLayout.ts";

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

function box(min, max) {
  return new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max));
}

test("explode layout separates nested botanical/vertical assemblies even with zero explode_vec", () => {
  const inputs = [
    { index: 0, meshName: "cachepot", partId: "cachepot", role: "structure", rawExplodeVec: new THREE.Vector3(), worldBox: box([-0.156, 0.0, -0.156], [0.156, 0.265, 0.156]) },
    { index: 1, meshName: "nursery_pot", partId: "nursery_pot", role: "internal", rawExplodeVec: new THREE.Vector3(), worldBox: box([-0.12, 0.024, -0.12], [0.12, 0.232, 0.12]) },
    { index: 2, meshName: "ficus_audrey_soil", partId: "nursery_pot", role: "internal", rawExplodeVec: new THREE.Vector3(), worldBox: box([-0.106, 0.202, -0.104], [0.106, 0.216, 0.104]) },
    { index: 3, meshName: "ficus_audrey_stems", partId: "trunk_and_branches", role: "structure", rawExplodeVec: new THREE.Vector3(), worldBox: box([-0.399, 0.162, -0.107], [0.236, 1.314, 0.263]) },
    { index: 4, meshName: "ficus_audrey_petioles", partId: "trunk_and_branches", role: "structure", rawExplodeVec: new THREE.Vector3(), worldBox: box([-0.447, 0.252, -0.129], [0.285, 1.371, 0.312]) },
    { index: 5, meshName: "ficus_audrey_foliage", partId: "foliage", role: "port_hardware", rawExplodeVec: new THREE.Vector3(), worldBox: box([-0.693, 0.201, -0.339], [0.551, 1.601, 0.54]) },
  ];
  const modelBox = new THREE.Box3();
  for (const it of inputs) modelBox.union(it.worldBox);
  const modelRadius = modelBox.getSize(new THREE.Vector3()).length() * 0.5;

  const res = computeLayeredExplodeVectors(inputs, { bpToWorld: 0.001, modelBox, modelRadius });
  const off = res.layeredWorldOffsets;

  // Trunk & petioles stay anchored as the central spine
  assert.equal(off[3].length(), 0);
  assert.equal(off[4].length(), 0);
  // Nursery pot and soil move cohesively downward below trunk
  assert.deepEqual(off[1].toArray(), off[2].toArray());
  assert.ok(off[1].y < -0.15, `expected nursery_pot to drop clear below trunk, got ${off[1].y}`);
  // Cachepot drops strictly clear BELOW nursery_pot so the recessed nursery pot is completely exposed
  const nurseryMinY = inputs[1].worldBox.min.y + off[1].y;
  const cachepotMaxY = inputs[0].worldBox.max.y + off[0].y;
  assert.ok(cachepotMaxY < nurseryMinY - 0.05, `cachepot top ${cachepotMaxY} must clear nursery bottom ${nurseryMinY}`);
  // Foliage peels cleanly sideways (+x) clear of trunk_and_branches
  const foliageMinX = inputs[5].worldBox.min.x + off[5].x;
  assert.ok(foliageMinX > inputs[4].worldBox.max.x + 0.05, `foliage minX ${foliageMinX} must clear petioles maxX ${inputs[4].worldBox.max.x}`);
  // Raw offsets also populated when blueprint authored zero vectors
  assert.ok(res.rawWorldOffsets[0].y < -0.3);
});

test("explode layout lifts inner vessel out of grounded outer container in pure vertical stack", () => {
  const inputs = [
    { index: 0, meshName: "outer_jar", partId: "outer_jar", role: "structure", rawExplodeVec: new THREE.Vector3(), worldBox: box([-0.1, 0.0, -0.1], [0.1, 0.2, 0.1]) },
    { index: 1, meshName: "inner_liner", partId: "inner_liner", role: "internal", rawExplodeVec: new THREE.Vector3(), worldBox: box([-0.08, 0.02, -0.08], [0.08, 0.18, 0.08]) },
    { index: 2, meshName: "lid", partId: "lid", role: "shell_outer", rawExplodeVec: new THREE.Vector3(), worldBox: box([-0.09, 0.19, -0.09], [0.09, 0.23, 0.09]) },
  ];
  const modelBox = box([-0.1, 0.0, -0.1], [0.1, 0.23, 0.1]);
  const res = computeLayeredExplodeVectors(inputs, { bpToWorld: 0.001, modelBox, modelRadius: 0.16 });
  assert.equal(res.layeredWorldOffsets[0].length(), 0);
  assert.ok(inputs[1].worldBox.min.y + res.layeredWorldOffsets[1].y > inputs[0].worldBox.max.y);
  assert.ok(inputs[2].worldBox.min.y + res.layeredWorldOffsets[2].y > inputs[1].worldBox.max.y + res.layeredWorldOffsets[1].y);
});

test("explode layout preserves explicit core anchoring when blueprint supplies explode_vec", () => {
  const inputs = [
    { index: 0, meshName: "pcb", partId: "pcb", role: "internal", rawExplodeVec: new THREE.Vector3(0, 0, 0), worldBox: box([-0.03, -0.05, -0.004], [0.03, 0.05, 0.004]) },
    { index: 1, meshName: "front_shell", partId: "front_shell", role: "shell_outer", rawExplodeVec: new THREE.Vector3(0, 0, 40), worldBox: box([-0.04, -0.06, 0.004], [0.04, 0.06, 0.014]) },
    { index: 2, meshName: "back_shell", partId: "back_shell", role: "shell_outer", rawExplodeVec: new THREE.Vector3(0, 0, -40), worldBox: box([-0.04, -0.06, -0.014], [0.04, 0.06, -0.004]) },
  ];
  const modelBox = box([-0.04, -0.06, -0.014], [0.04, 0.06, 0.014]);
  const res = computeLayeredExplodeVectors(inputs, { bpToWorld: 0.001, modelBox, modelRadius: 0.075 });
  assert.equal(res.layeredWorldOffsets[0].length(), 0);
  assert.ok(res.layeredWorldOffsets[1].z > 0.008);
  assert.ok(res.layeredWorldOffsets[2].z < -0.008);
});
