import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three/webgpu";
import { fixtureKit } from "../src/creation/setKit.ts";
import { furnishStorefront } from "../src/creation/storefront.ts";
import { directAssembly, fitDetail } from "../src/creation/direction.ts";

test("context follows the service, support and fabric across arbitrary projects and respects scene cues", () => {
  const root = new T.Group();
  function item(name, material, position, size) {
    const mesh = new T.Mesh(new T.BoxGeometry(...size), new T.MeshStandardMaterial({ name: material }));
    mesh.name = name;
    mesh.position.set(...position);
    root.add(mesh);
    return mesh;
  }
  const accent = item("mug", "stoneware", [0, 0.78, 0], [0.14, 0.11, 0.11]);
  const top = item("table", "breccia", [0, 0.36, 0], [0.66, 0.72, 0.66]);
  item("seat", "charcoal velvet", [0.57, 0.35, 0], [0.49, 0.7, 0.43]);
  function plan(hints = {}) {
    root.updateMatrixWorld(true);
    return directAssembly(
      root,
      root.children.map((mesh) => ({ mesh, pos: mesh.getWorldPosition(new T.Vector3()) })),
      hints,
    );
  }
  const directed = plan();
  assert.equal(directed.storefront, true);
  assert.equal(plan({ room: "reading-room" }).storefront, false);
  assert.equal(plan({ surround: "studio", room: "storefront" }).cafe, false);
  top.material.name = "walnut";
  assert.equal(plan().storefront, false);
  assert.equal(plan({ room: "storefront" }).storefront, true);
  const before = accent.matrixWorld.clone();
  for (const aspect of [0.46, 1.77]) {
    const cam = new T.PerspectiveCamera(25, aspect, 0.01, 250);
    function sample(time) {
      directed.place(cam, time);
      return [...cam.position, ...cam.quaternion, cam.fov];
    }
    const aisle = sample(23.5);
    assert.notDeepEqual(aisle, sample(25.5));
    for (let i = 0; i <= 32 * 30; i++) assert.ok(sample(i / 30).every(Number.isFinite));
    assert.deepEqual(aisle, sample(23.5));
  }
  assert.deepEqual(accent.matrixWorld, before);
  assert.equal(root.children.length, 3);
  accent.position.y = 0;
  assert.equal(plan({ room: "storefront" }).storefront, false);
});

test("furniture and luminaire placement replays with finite batched geometry in metres", () => {
  function simulate() {
    const materials = new Map(),
      bounds = new T.Box3();
    let faces = 0;
    const paint = (color, roughness = 0.66, metalness = 0) => {
      const key = [color, roughness, metalness].join("/");
      if (!materials.has(key)) materials.set(key, new T.MeshStandardNodeMaterial({ color, roughness, metalness }));
      return materials.get(key);
    };
    const kit = fixtureKit({
      paint,
      glow: () => paint(0xffff00),
      put(geo, m, x, y, z) {
        assert.ok(m.isMaterial);
        assert.ok(geo.attributes.normal && geo.attributes.uv);
        geo.translate(x, y, z);
        geo.computeBoundingBox();
        bounds.union(geo.boundingBox);
        assert.ok([...geo.boundingBox.min, ...geo.boundingBox.max].every(Number.isFinite));
        faces += (geo.index?.count ?? geo.attributes.position.count) / 3;
        geo.dispose();
      },
    });
    const lights = furnishStorefront(kit, paint(1), [paint(2), paint(3)], paint(4));
    assert.ok(faces > 1000 && Number.isInteger(faces));
    assert.ok(lights.length > 1 && lights.every((l) => bounds.containsPoint(l.bulb) && l.bulb.y > 2));
    for (const material of materials.values()) material.dispose();
    return { faces, lights, bounds };
  }
  assert.deepEqual(simulate(), simulate());
});

test("a raised part and its footprint fit together for landscape, portrait, drag and reverse scrubbing", () => {
  const rig = new T.Group(),
    hinge = new T.Group();
  const moving = new T.Mesh(new T.BoxGeometry(1.24, 0.7, 1.08));
  rig.position.set(-1.4, 7.2, 0.27);
  rig.rotation.y = 0.2;
  rig.add(hinge);
  hinge.add(moving);
  const rest = new T.Box3().setFromObject(rig);
  rest.expandByPoint(new T.Vector3(-2.21, 6.76, -0.53));
  rest.expandByPoint(new T.Vector3(-0.59, 6.76, 1.07));
  const origin = rest.clone();
  for (const aspect of [0.46, 1.78, 2.1]) {
    for (const pitch of [8, 44, 70]) {
      const camera = new T.PerspectiveCamera(aspect < 1 ? 78 : 54, aspect, 0.01, 125);
      camera.rotation.set(-T.MathUtils.degToRad(pitch), 0.18, 0, "YXZ");
      const step = (amount) => {
        hinge.position.y = amount * 1.15;
        const { center, distance } = fitDetail(camera, rest, [moving], 0.62);
        camera.position.copy(center).addScaledVector(camera.getWorldDirection(new T.Vector3()), -distance);
        camera.updateMatrixWorld(true);
        const actual = rest.clone().union(new T.Box3().setFromObject(rig));
        for (let k = 0; k < 8; k++) {
          const point = new T.Vector3(
            ...["x", "y", "z"].map((axis, i) => actual[k & (1 << i) ? "min" : "max"][axis]),
          ).project(camera);
          assert.ok(Math.abs(point.x) < 0.89 && Math.abs(point.y) < 0.62 && Math.abs(point.z) < 1);
        }
        return camera.position.toArray();
      };
      const original = step(0);
      for (let i = 1; i <= 12; i++) step(i / 12);
      assert.deepEqual(step(0), original);
    }
  }
  assert.deepEqual(rest, origin);
});
