import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  PerspectiveCamera,
  Quaternion,
  Texture,
  Vector3 as V,
} from "three";
import R from "@dimforge/rapier3d-compat";
import { bindPin, bindWebbing, surfaceFrame } from "../packages/simulation/webbing.ts";
import { fittedMounts } from "../packages/simulation/hanging.ts";
import { makeFabricSession } from "../src/project/fabricSession.ts";
await R.init();

// A different construction from the rigged tote. No bones or tape metadata,
// a shallow arch and a narrow transverse ribbon with an indexed surface.
function arch() {
  const g = new BufferGeometry(),
    xyz = [],
    ix = [];
  for (let i = 0; i <= 128; i++) {
    const t = (i * Math.PI) / 128;
    for (const z of [-0.008, 0.008]) xyz.push(-0.112 * Math.cos(t), 0.105 * Math.sin(t), z);
    const a = i * 2;
    if (i) ix.push(a - 2, a - 1, a, a - 1, a + 1, a);
  }
  g.setAttribute("position", new Float32BufferAttribute(xyz, 3));
  g.setIndex(ix);
  g.computeVertexNormals();
  const mesh = new Mesh(g);
  mesh.userData.flexible = "strap";
  const root = new Group();
  root.add(mesh);
  return { root, mesh, parts: [{ mesh }] };
}
test("An unrigged arch sags, deflects under an asymmetric pull and returns without opening the seams", () => {
  const { root, mesh } = arch(),
    g = mesh.geometry,
    copy = g.attributes.position.array.slice();
  const rig = bindWebbing(root);
  assert.ok(rig);
  const { strip: s } = rig;
  const mid = Math.floor(s.rows / 2),
    original = s.centers[mid].clone();
  const run = (steps) => {
    for (let i = 0; i < steps; i++) {
      s.step();
      for (const j of [0, 1, 2, s.points.length - 3, s.points.length - 2, s.points.length - 1])
        assert.ok(s.points[j].equals(s.rest[j]));
    }
    rig.update();
  };
  run(300);
  const atRest = s.centers[mid].clone();
  assert.ok(atRest.y < original.y);
  for (const sign of [-1, 1]) {
    s.hold(atRest);
    s.move(atRest.clone().add(new V(0.016 * sign, -0.04, 0.034 * sign)));
    run(45);
    assert.ok(s.centers[mid].distanceTo(atRest) > 0.023);
    assert.ok(s.centers[mid].z * sign > 0);
    assert.ok(mesh.getVertexPosition(128, new V()).z * sign > 0);
    s.release();
    run(470);
    assert.ok(s.centers[mid].distanceTo(atRest) < 0.001);
  }
  rig.dispose();
  assert.equal(mesh.geometry, g);
  assert.deepEqual(g.attributes.position.array, copy);
});
test("Reproject a rigid pin with its stand-off and roll under triangle deformation, including a different parent frame", () => {
  const surface = new Mesh(
    new BufferGeometry().setAttribute("position", new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)),
  );
  const parent = new Group(),
    pin = new Group();
  parent.add(pin);
  parent.position.set(0.3, 0, 0.002);
  pin.position.set(0, 0.5, 0);
  const f = { triangle: 0, weights: [0.2, 0.3, 0.5] };
  const b = bindPin(surface, f, pin);
  assert.ok(b);
  surface.geometry.attributes.position.setXYZ(2, 0, 0, 1);
  b.update();
  assert.ok(pin.getWorldPosition(new V()).distanceTo(new V(0.3, -0.002, 0.5)) < 1e-7);
  assert.ok(
    new V(0, 0, 1).applyQuaternion(pin.getWorldQuaternion(new Quaternion())).distanceTo(new V(0, -1, 0)) < 1e-7,
  );
  assert.equal(surfaceFrame(surface, { ...f, weights: [0, 1, 1] }), undefined);
  assert.equal(surfaceFrame(surface, { ...f, triangle: 1 }), undefined);
  surface.geometry.attributes.position.setXYZ(2, 0, 0, 0);
  assert.equal(surfaceFrame(surface, f), undefined);
  b.update();
  assert.ok(pin.matrixWorld.elements.every(Number.isFinite));
});
test("A scene pin follows a selected face, persists when reopened and detaches on reset", () => {
  const host = arch(),
    node = new Mesh(new BoxGeometry(0.009, 0.009, 0.002)),
    asset = { node, id: "star", size: new V(0.009, 0.009, 0.002) };
  const saved = {},
    f = { triangle: 74, weights: [0.3, 0.2, 0.5] };
  let live = makeFabricSession(R, host, [asset], [], saved);
  assert.ok(live.addPin(asset, 0, f, new V(0, 0.5, 0.2)));
  assert.ok(live.rig.strip.load.some((x) => x > 1));
  const start = node.position.clone();
  live.tug();
  for (let i = 0; i < 24; i++) live.step(1 / 60);
  assert.ok(node.position.distanceTo(start) > 0.007);
  const clip = live.dispose(true);
  assert.ok(node.position.length() > 0.04);
  assert.equal(clip.moved.length, 1);
  const savedFrame = surfaceFrame(host.mesh, f).multiply(clip.moved[0].binding.from);
  assert.ok(savedFrame.elements.every((x, j) => Math.abs(node.matrixWorld.elements[j] - x) < 1e-6));
  clip.restore();
  assert.ok(node.position.length() < 1e-7);
  live = makeFabricSession(R, host, [asset], [], JSON.parse(JSON.stringify(saved)));
  assert.ok(live.pins.length === 1);
  assert.ok(node.position.distanceTo(start) < 0.002);
  live.dispose();
  const reset = makeFabricSession(R, host, [asset], [], {});
  assert.equal(reset.pins.length, 0);
  reset.dispose();
});
test("Rigid handles and ambiguous strap groups stay out of the fabric solver", () => {
  const { root, mesh } = arch();
  root.add(mesh.clone());
  assert.equal(bindWebbing(root), undefined);
  assert.equal(bindWebbing(new Mesh(new BoxGeometry(0.2, 0.2, 0.02))), undefined);
});
test("Release and interrupted gestures stop pulling, even with a slow frame", () => {
  const host = arch(),
    live = makeFabricSession(R, host, [], [], {}),
    camera = new PerspectiveCamera(40, 1, 0.01, 10);
  camera.position.set(0, 0.05, 0.6);
  camera.updateMatrixWorld(true);
  const e = { pointerId: 7, clientX: 100, clientY: 77 };
  assert.ok(live.down(e, { object: host.mesh, point: new V(0, 0.105, 0) }, camera));
  assert.equal(live.pointer, 7);
  live.move({ ...e, clientX: 50 }, { width: 200, height: 200, top: 0, left: 0 }, camera);
  live.step(2);
  assert.equal(live.rig.strip.held, true);
  live.up(true);
  assert.equal(live.pointer, undefined);
  assert.equal(live.rig.strip.held, false);
  assert.ok(live.rig.strip.points.every((v) => v.toArray().every(Number.isFinite)));
  live.dispose();
});
const path = new URL(
  "../live/festcompass-2026/souvenirs/fc-electric-first-five/01-assembly_baked.glb",
  import.meta.url,
);
test(
  "Electric Tote integration — pins follow the live strap, contacts transfer swing and all hardware settles",
  { skip: !existsSync(path) && "local fitted bag unavailable" },
  async () => {
    const bytes = await readFile(path),
      loader = new GLTFLoader();
    loader.register(() => ({ name: "physics-only", loadTexture: () => Promise.resolve(new Texture()) }));
    const { scene: root } = await loader.parseAsync(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      "",
    );
    root.updateMatrixWorld(true);
    const parts = [];
    root.traverse((mesh) => {
      if (mesh.isMesh) parts.push({ mesh });
    });
    const mounts = fittedMounts(root);
    assert.equal(mounts.length, 3);
    const live = makeFabricSession(R, { root, parts }, [], mounts, {});
    assert.ok(live.chain);
    const pin = live.pins.find((p) => live.rig.isHandle(p.mesh));
    assert.ok(pin);
    const angles = () => mounts.map((m) => m.node.getWorldQuaternion(new Quaternion()));
    const at = () => pin.node.localToWorld(pin.local.clone());
    const strip = live.rig.strip;
    for (let i = 0; i < 120; i++) live.step(1 / 60);
    const p = at(),
      r = pin.node.getWorldQuaternion(new Quaternion()),
      before = angles(),
      peaks = [0, 0, 0];
    live.tug();
    live.chain.touched.clear();
    let distance = 0,
      rotation = 0,
      stretch = 0,
      anchorError = 0;
    for (let i = 0; i < 220; i++) {
      live.step(1 / 60);
      distance = Math.max(distance, p.distanceTo(at()));
      rotation = Math.max(rotation, r.angleTo(pin.node.getWorldQuaternion(new Quaternion())));
      const frame = surfaceFrame(pin.mesh, pin.feature).multiply(pin.binding.from);
      assert.ok(frame.elements.every((x, j) => Math.abs(x - pin.node.matrixWorld.elements[j]) < 1e-6));
      for (let j = 3; j < strip.points.length; j++)
        stretch = Math.max(
          stretch,
          strip.points[j].distanceTo(strip.points[j - 3]) / strip.rest[j].distanceTo(strip.rest[j - 3]),
        );
      const { anchor, shared } = live.chain,
        q = shared.rotation();
      const offset = live.rig.portOffset(anchor);
      for (const [j, m] of mounts.entries()) {
        const target = m.anchor
          .clone()
          .sub(anchor)
          .applyQuaternion(new Quaternion(q.x, q.y, q.z, q.w).normalize())
          .add(anchor)
          .add(offset);
        for (const part of [m.node, ...(m.hardware ?? [])])
          anchorError = Math.max(anchorError, target.distanceTo(m.anchor.clone().applyMatrix4(part.matrixWorld)));
        peaks[j] = Math.max(peaks[j], before[j].angleTo(m.node.getWorldQuaternion(new Quaternion())));
      }
    }
    assert.ok(distance > 0.025 && rotation > 0.25);
    assert.ok(stretch < 1.1);
    assert.ok(anchorError < 0.0001);
    assert.ok(peaks.every((x) => x > 0.06));
    assert.ok(live.chain.touched.size >= 2);
    const still = angles();
    for (let i = 0; i < 30; i++) live.step(1 / 60);
    assert.ok(angles().every((q, i) => q.angleTo(still[i]) < 0.02));
    live.dispose();
  },
);
