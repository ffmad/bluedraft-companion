import { test } from "node:test";
import assert from "node:assert/strict";
import { BoxGeometry, Group, Mesh, Vector3, Quaternion } from "three";
import R from "@dimforge/rapier3d-compat";
import { exportKeys, fittedMounts, hookPoint, poseSwing, simulateSwing, ringSlots } from "../packages/simulation/hanging.ts";
import { Document, WebIO } from "@gltf-transform/core";
import { appendSwing } from "../packages/simulation/swingClip.ts";
await R.init();
function mobile() {
  const root = new Group();
  const pendant = (name, x) => {
    const n = new Mesh(new BoxGeometry(0.017, 0.04, 0.008));
    n.name = name;
    n.position.set(x, -0.029, 0);
    n.userData = { attachment: "hanging", pivot_mm: [x * 1000, 0, 0] };
    root.add(n);
    return n;
  };
  const a = pendant("oak", 0),
    b = pendant("glass", 0.021),
    fixed = pendant("bolt", 0.16);
  fixed.userData.attachment = "fixed";
  return { root, a, b, fixed };
}
test("A two-weight mobile transfers a tap only across a real contact and leaves the bolt alone", () => {
  const { root, b, fixed } = mobile();
  const mounts = fittedMounts(root);
  assert.deepEqual(
    mounts.map((m) => m.id),
    ["oak", "glass"],
  );
  const still = simulateSwing(R, root, mounts, { target: "oak", kick: 0 });
  const drop = simulateSwing(R, root, mounts, { target: "oak", attach: "oak" });
  assert.deepEqual(still.contacts, []);
  assert.deepEqual(drop.contacts, ["glass ↔ oak"]);
  assert.equal(drop.duration, 4.3);
  const keys = exportKeys(drop);
  const ticks = Float32Array.from(keys.times);
  assert.ok(ticks.every((t, i) => !i || t > ticks[i - 1]));
  const iSnap = ticks.findLastIndex((t) => t <= 0.3);
  assert.ok(keys.tracks[0].samples[iSnap].position.distanceTo(drop.tracks[0].samples[drop.entry].position) < 1e-8);
  assert.ok(drop.maxJointErrorMm < 0.5);
  assert.ok(drop.tracks[1].samples.some((s) => s.rotation.angleTo(b.quaternion) > 0.025));
  const p = fixed.position.clone();
  for (let i = 18; i <= 258; i++) {
    poseSwing(drop, i / drop.fps);
    assert.ok(fixed.position.equals(p));
    for (const m of mounts) assert.ok(m.node.localToWorld(new Vector3(0, 0.029, 0)).distanceTo(m.anchor) < 1e-7);
  }
  for (const t of drop.tracks) assert.ok(t.samples.at(-1).rotation.angleTo(t.samples.at(-30).rotation) < 0.01);
  poseSwing(drop, 0);
  assert.ok(b.position.distanceTo(new Vector3(0.021, -0.029, 0)) < 1e-8);
});
test("Rotated and translated parents keep their hanging anchors. Loose pivots and ring slots are distinct.", () => {
  const { root, a } = mobile();
  root.position.set(0.2, 0.4, -0.15);
  root.rotation.y = 0.48;
  const list = fittedMounts(root);
  const result = simulateSwing(R, root, list, { target: "oak" });
  poseSwing(result, 0.1);
  assert.ok(a.localToWorld(new Vector3(0, 0.029, 0)).distanceTo(list[0].anchor) < 1e-7);
  const slots = ringSlots(list[0].anchor, 0.012, 3);
  assert.ok(slots[0].anchor.distanceTo(slots[2].anchor) > 0.017);
  const loose = new Group(),
    mark = new Mesh(new BoxGeometry(0.02, 0.02, 0.02));
  mark.userData.pivot_mm = [5, 9, 0];
  loose.add(mark);
  assert.ok(hookPoint(loose).distanceTo(new Vector3(0.005, 0.009, 0)) < 1e-8);
});
test("An exported swing binds translation and rotation by original node index only", async () => {
  const { root, a, b } = mobile(),
    doc = new Document();
  doc.createBuffer();
  const scene = doc.createScene();
  for (const name of ["stationary", "same", "same"]) scene.addChild(doc.createNode(name));
  const sway = simulateSwing(R, root, fittedMounts(root), { target: "oak", duration: 1 });
  const io = new WebIO();
  appendSwing(doc, sway, (n) => (n === a ? 2 : n === b ? 1 : undefined));
  const restored = (await io.readBinary(await io.writeBinary(doc))).getRoot(),
    tracks = restored.listAnimations()[0].listChannels();
  assert.deepEqual(
    tracks.map((t) => restored.listNodes().indexOf(t.getTargetNode())),
    [2, 2, 1, 1],
  );
  const times = tracks[0].getSampler().getInput().getArray();
  for (let i = 0; i <= 60; i++) assert.ok(times.includes(Math.fround(i / 60)));
  const pos = tracks[0].getSampler().getOutput().getArray(),
    rot = tracks[1].getSampler().getOutput().getArray();
  for (let i = 1; i < times.length; i++) {
    const mid = new Vector3().fromArray(pos, (i - 1) * 3).lerp(new Vector3().fromArray(pos, i * 3), 0.5);
    const q = new Quaternion()
      .fromArray(rot, (i - 1) * 4)
      .normalize()
      .slerp(new Quaternion().fromArray(rot, i * 4).normalize(), 0.5);
    assert.ok(mid.add(new Vector3(0, 0.029, 0).applyQuaternion(q)).length() < 0.000013);
  }
  assert.equal(tracks[1].getTargetPath(), "rotation");
});

test("Scene worker preserves a loose clasp through nested floor offsets, rotation and scale", async () => {
  const { packSwing, unpackSwing } = await import("../src/project/swingGeometry.ts");
  const { alignHook } = await import("../packages/simulation/hanging.ts");
  const world = new Group(),
    actor = new Group(),
    floor = new Group(),
    root = new Group();
  const marker = new Mesh(new BoxGeometry(0.014, 0.082, 0.007));
  marker.userData.pivot_mm = [2, 39, 0];
  world.add(actor);
  actor.add(floor);
  floor.add(root);
  root.add(marker);
  actor.scale.setScalar(1.12);
  floor.position.set(0.007, 0.041, -0.003);
  const slot = ringSlots(new Vector3(-0.058, 0.396, 0.035), 0.01, 2)[0];
  const { at, rotation } = alignHook(actor, root, slot);
  actor.position.fromArray(at);
  actor.rotation.set(...rotation.map((v) => (v * Math.PI) / 180), "YXZ");
  world.updateMatrixWorld(true);
  const anchor = slot.anchor;
  assert.ok(hookPoint(root).distanceTo(anchor) < 1e-8);
  const { request, transfers } = packSwing(world, [{ node: actor, id: "thread", anchor }], {
    target: "thread",
    attach: "thread",
  });
  const decoded = unpackSwing(structuredClone(request, { transfer: transfers }));
  const { tracks } = simulateSwing(R, decoded.root, decoded.mounts, request.options);
  const first = tracks[0].samples[18];
  assert.ok(first.position.distanceTo(actor.position) < 1e-8);
  assert.ok(first.rotation.angleTo(actor.quaternion) < 1e-6);
  assert.ok(marker.geometry.attributes.position.array.byteLength > 0);
});

test("Procedural ring clears the front panel and a shared swivel settles without altering the source", async () => {
  const { ringAdapter } = await import("../src/scene/hanger.ts");
  const { alignHook } = await import("../packages/simulation/hanging.ts");
  const { packSwing, unpackSwing } = await import("../src/project/swingGeometry.ts");
  const scene = new Group(),
    bag = new Group(),
    clasp = new Mesh(new BoxGeometry(0.02, 0.02, 0.002));
  const front = new Mesh(new BoxGeometry(0.22, 0.17, 0.02));
  front.position.set(0, 0.06, 0.003);
  clasp.userData = { port: "hanger", center_mm: [0, 150, 0] };
  clasp.position.set(0, 0.15, 0);
  bag.add(clasp, front);
  scene.add(bag);
  const adapter = ringAdapter(bag, true);
  assert.ok(adapter.center.z > 0.013);
  assert.equal(bag.children.length, 3);
  assert.deepEqual(ringAdapter(bag, true).center.toArray(), adapter.center.toArray());
  const mounts = ringSlots(adapter.center, adapter.radius, 2).map((slot, i) => {
    const node = new Group(),
      payload = new Mesh(new BoxGeometry(0.018, 0.05, 0.005));
    node.add(payload);
    scene.add(node);
    const { at, rotation } = alignHook(node, payload, slot);
    node.position.fromArray(at);
    node.rotation.set(...rotation.map((v) => (v * Math.PI) / 180), "YXZ");
    return { node, id: String(i), anchor: slot.anchor, swivel: true };
  });
  const { request } = packSwing(scene, mounts, { target: "0" });
  const received = unpackSwing(request);
  assert.ok(received.mounts.every((m) => m.swivel));
  const motion = simulateSwing(R, received.root, received.mounts, request.options);
  for (const { samples } of motion.tracks) {
    let drift = 0;
    for (let i = samples.length - 60; i < samples.length; i++)
      drift += samples[i - 1].rotation.angleTo(samples[i].rotation);
    assert.ok(drift < Math.PI / 60, "Unexpected jitter after settling: " + drift);
  }
  ringAdapter(bag, false);
  assert.equal(bag.children.length, 2);
});
