import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three/webgpu";
import { Aperture, windowPlanes } from "../src/environment/aperture.ts";
import { outsideVolume, cutCopy } from "../src/environment/clipGeometry.ts";

const cut = () => windowPlanes({ eye: [0, 0, 0], aperture: { depth: 2, tilt: 0, width: 2, height: 2 } });
test("window planes affect only the region between the eye and tilted opening", () => {
  const planes = cut();
  const clipped = (x, y, z) => planes.every((p) => p.distanceToPoint(new T.Vector3(x, y, z)) < 0);
  assert.ok(clipped(0, 0, 1));
  assert.ok(!clipped(0, 0, -1));
  assert.ok(!clipped(0, 0, 2.1));
  assert.ok(!clipped(0.51, 0, 1));
  assert.ok(!clipped(0, 0.51, 1));
  const p = windowPlanes({ eye: [0, 1, 3], aperture: { depth: 2, tilt: 45, width: 2, height: 2 } });
  assert.ok(p.every((q) => q.distanceToPoint(new T.Vector3(0, 1, 4)) < 0));
  assert.ok(p.at(-1).distanceToPoint(new T.Vector3(0, 1.3, 4.9)) > 0);
});
test("static cut subtracts the projected window with interpolated UVs and preserves untouched faces", () => {
  const square = new T.PlaneGeometry(2, 2).translate(0, 0, 1);
  square.computeTangents();
  const g = outsideVolume(square, cut());
  assert.notEqual(g, square);
  const point = (i) => new T.Vector3().fromBufferAttribute(g.attributes.position, i);
  let area = 0;
  for (let i = 0; i < g.index.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((n) => point(g.index.getX(i + n)));
    const t = new T.Triangle(a, b, c);
    area += t.getArea();
    const mid = t.getMidpoint(new T.Vector3());
    assert.ok(Math.abs(mid.x) > 0.499 || Math.abs(mid.y) > 0.499);
    assert.ok(t.getNormal(new T.Vector3()).z > 0.9999);
  }
  assert.ok(Math.abs(area - 3) < 0.0001);
  assert.equal(square.index.count, 6);
  for (let i = 0; i < g.attributes.position.count; i++) {
    assert.ok(Math.abs(g.attributes.uv.getX(i) - (point(i).x + 1) * 0.5) < 0.00001);
    assert.equal(g.attributes.tangent.getW(i), 1);
  }
  const far = square.clone().translate(0, 0, 1.1);
  assert.equal(outsideVolume(far, cut()), far);
  assert.equal(outsideVolume(new T.PlaneGeometry(0.5, 0.5).translate(0, 0, 1), cut()), null);
});
test("cutaway honours transformed child nodes without mutating their shared source mesh", () => {
  const group = new T.Group();
  const shell = new T.Mesh(new T.PlaneGeometry(0.2, 0.2));
  const copy = shell.clone();
  group.add(shell, copy);
  shell.position.z = 1;
  copy.position.z = 3;
  group.rotation.y = 1.24;
  group.scale.setScalar(4);
  group.position.set(9, 1, 12);
  const staging = group.clone(true);
  cutCopy(staging, cut(), new Set());
  assert.equal(staging.children[0].visible, false);
  assert.equal(staging.children[1].visible, true);
  assert.equal(shell.visible, true);
  assert.equal(shell.geometry, copy.geometry);
});

test("WebGPU cab clipping follows the selected carrier and clears when leaving the seat", () => {
  const aperture = new Aperture();
  const ride = { eye: [0, 0, 0], aperture: { depth: 2, tilt: 8, width: 2, height: 2 } };
  const first = new T.ClippingGroup(), second = new T.ClippingGroup();
  const shared = new T.MeshStandardMaterial();
  first.add(new T.Mesh(new T.BoxGeometry(), shared));
  second.add(new T.Mesh(new T.BoxGeometry(), shared));
  first.rotation.y = 1.5;
  first.scale.setScalar(2.7);
  first.position.set(4, 2, 8);
  const inside = () => {
    const point = new T.Vector3(0, 0, 1).applyMatrix4(first.matrixWorld);
    return first.clippingPlanes.every((plane) => plane.distanceToPoint(point) < 0);
  };
  aperture.display(first, ride);
  assert.equal(first.enabled, true);
  assert.equal(first.clipIntersection, true);
  assert.equal(first.clippingPlanes.length, 5);
  assert(inside());
  first.position.x += 18;
  aperture.display(first, ride);
  assert(inside());
  aperture.display(second, ride);
  assert.equal(first.enabled, false);
  assert.equal(first.clippingPlanes.length, 0);
  assert.equal(second.clippingPlanes.length, 5);
  assert.equal(shared.clippingPlanes, null);
  aperture.display();
  assert.equal(second.enabled, false);
  assert.equal(second.clippingPlanes.length, 0);
});
