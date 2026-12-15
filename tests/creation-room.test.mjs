import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three/webgpu";
import { float } from "three/tsl";
import { directAssembly } from "../src/creation/direction.ts";
import { contactReceiver } from "../src/creation/receiver.ts";
import { pendantLight, windowLight } from "../src/shaders/daylight.ts";
import { vaporVolume } from "../src/shaders/vapor.ts";

const at = (x, y, z) => new T.Vector3(x, y, z);
function plan(root, hints) {
  root.updateMatrixWorld(true);
  const nodes = [];
  root.traverseVisible((mesh) => {
    if (mesh.isMesh) nodes.push({ mesh, pos: mesh.getWorldPosition(new T.Vector3()) });
  });
  return directAssembly(root, nodes, hints);
}

test("only an exposed patch emits, and a rigid drink follows its nested pivot in both directions", () => {
  const root = new T.Group(),
    pivot = new T.Group(),
    cup = new T.Group();
  root.scale.setScalar(5);
  root.add(pivot);
  pivot.position.set(0.3, 0.72, -0.2);
  pivot.rotation.y = 0.4;
  pivot.add(cup);
  cup.name = "coffee";
  const layer = new T.Mesh(new T.CylinderGeometry(0.052, 0.05, 0.004, 32));
  layer.name = "coffee__crema";
  layer.position.set(0.012, 0.065, -0.01);
  const rim = new T.Mesh(new T.TorusGeometry(0.055, 0.002, 8, 48));
  rim.rotation.x = -Math.PI * 0.5;
  rim.position.set(0.012, 0.075, -0.01);
  rim.name = "coffee__rim";
  cup.add(rim);
  assert.equal(plan(root).emitter, undefined);
  assert.equal(plan(root, { emitter: rim.name }).emitter, undefined);
  cup.add(layer);
  assert.equal(plan(root, { emitter: false }).emitter, undefined);
  assert.equal(plan(root, { emitter: "unknown" }).emitter, undefined);
  const lid = new T.Mesh(new T.BoxGeometry(0.13, 0.005, 0.13));
  lid.position.set(0.012, 0.079, -0.01);
  cup.add(lid);
  assert.equal(plan(root).emitter, undefined);
  cup.remove(lid);
  const { emitter, cafe } = plan(root);
  assert.equal(cafe, false);
  assert.equal(emitter.mesh, layer);
  const scene = new T.Scene(),
    steam = vaporVolume(scene, emitter),
    volume = scene.children[0];
  steam.sample(28, 1);
  const rest = volume.position.clone();
  assert.ok(rest.distanceTo(layer.localToWorld(at(0, 0.002, 0))) < 1e-6);
  pivot.position.y += 0.18;
  steam.sample(29, 1);
  assert.ok(volume.position.distanceTo(rest.clone().add(at(0, 0.9, 0))) < 1e-6);
  pivot.position.y -= 0.18;
  steam.sample(28, 1);
  assert.ok(volume.position.distanceTo(rest) < 1e-6);
  pivot.visible = false;
  steam.sample(28, 1);
  assert.equal(volume.visible, false);
  pivot.visible = true;
  steam.sample(28, 0);
  assert.equal(volume.visible, false);
  steam.dispose();
  assert.equal(scene.children.length, 0);
  assert.equal(layer.parent, cup);
});

test("a non-drink can explicitly nominate an exposed emitter, never by an unrelated word", () => {
  const root = new T.Group();
  const machine = new T.Mesh(new T.BoxGeometry(0.25, 0.5, 0.35));
  machine.name = "coffee machine";
  root.add(machine);
  assert.equal(plan(root).emitter, undefined);
  assert.equal(plan(root, { emitter: machine.name }).emitter.mesh, machine);
});

test("contact projections track real geometry, cache stable poses and restore the active target", () => {
  const parent = new T.Group(),
    leg = new T.Mesh(new T.BoxGeometry(0.024, 0.45, 0.024));
  parent.position.set(0.4, 0, 0.31);
  parent.add(leg);
  const poses = [];
  const previous = {};
  let target = previous;
  let reject = false;
  const renderer = {
    getRenderTarget: () => target,
    setRenderTarget: (v) => {
      target = v;
    },
    render(scene, eye) {
      if (reject) throw Error("projection failed");
      assert.equal(scene.children[0].geometry, leg.geometry);
      assert.ok(eye.position.y < 0);
      poses.push([scene.children[0].matrix.elements[12], scene.children[0].visible]);
    },
  };
  const contact = contactReceiver(renderer, at(0, 0, 0), 6, 512, float(1));
  contact.cast(leg);
  contact.sample();
  assert.equal(target, previous);
  contact.sample();
  parent.position.x = 0.7;
  contact.sample();
  parent.visible = false;
  contact.sample();
  parent.visible = true;
  parent.position.x = 0.4;
  contact.sample();
  assert.deepEqual(poses, [
    [0.4, true],
    [0.7, true],
    [0.7, false],
    [0.4, true],
  ]);
  assert.equal(leg.parent, parent);
  parent.position.x = 0.5;
  reject = true;
  assert.throws(() => contact.sample(), /projection failed/);
  assert.equal(target, previous);
  contact.dispose();
});

test("room lighting follows its opening and actual bulb with scale-invariant falloff", () => {
  const scene = new T.Scene();
  const placement = {
    center: at(-1.5, 1.8, -3.2),
    inward: at(0, 0, 1),
    width: 1.2,
    height: 1.5,
    at: at(0.23, 0, 0.67),
    power: 3,
  };
  const gain = { value: 1 },
    scale = 8;
  const support = new T.Box3(at(-2, 0, -2), at(2, 6, 2));
  const aperture = windowLight(scene, scale, gain, placement, support);
  const key = scene.children[0];
  const axis = new T.Line3(key.position, key.target.position);
  const center = placement.center.clone().multiplyScalar(scale);
  assert.ok(axis.closestPointToPoint(center, true, new T.Vector3()).distanceTo(center) < 1e-8);
  const frame = new T.Mesh(new T.BoxGeometry());
  aperture.blocker(frame);
  aperture.sample(1);
  assert.ok(frame.castShadow && key.shadow.intensity > 0);
  assert.ok(
    Math.abs(key.intensity / key.position.distanceToSquared(key.target.position) - placement.power) < 1e-7,
  );
  gain.value = 0;
  aperture.sample(1);
  assert.equal(frame.castShadow, false);
  assert.equal(key.intensity, 0);
  assert.equal(key.shadow.intensity, 0);
  aperture.dispose();
  const bulb = at(-1, 1.6, -0.8),
    pendant = pendantLight(scene, scale, bulb, 0.22, 0.18);
  pendant.sample(0.7);
  const source = scene.children[0];
  assert.deepEqual(source.position, bulb.clone().multiplyScalar(scale));
  assert.ok(source.intensity > 0 && source.target.position.y < source.position.y);
  pendant.sample(0);
  assert.equal(source.intensity, 0);
  pendant.dispose();
  assert.equal(scene.children.length, 0);
});
