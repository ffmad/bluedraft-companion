import { test } from "node:test";
import assert from "node:assert/strict";
import { Box3, BoxGeometry, Mesh, Vector3, PerspectiveCamera, Group } from "three";
import { product } from "../src/scene/product.ts";
import { sample, identity, screenRatio } from "../src/scene/timeline.ts";
import { readReel, validateBindings } from "../src/scene/schema.ts";
import { corners } from "../packages/viewer/framing.ts";
function rig(mode) {
  const group = new Group();
  const sheet = new Mesh(new BoxGeometry(3, 0.24, 1.2));
  const wheel = new Mesh(new BoxGeometry(0.71, 0.3, 0.58));
  wheel.position.set(0.55, 0.19, 0);
  group.add(sheet, wheel);
  const parts = [
    { mesh: wheel, partId: "wheel" },
    { mesh: sheet, partId: "case" },
  ];
  const j = { id: "axle", kind: mode, range: mode === "spin" ? [0, 360] : [-25, 130], part_ids: ["wheel"] };
  const items = [{ id: "root", parts, joints: mode ? [j] : [], canSpread: true, motions: [] }];
  return {
    items,
    pose: (o) => {
      const m = o.root;
      wheel.position.y = 0.19 + m.spread;
      wheel.rotation.y = ((m.joints.axle || 0) * Math.PI) / 180;
      group.updateMatrixWorld(true);
    },
    get bounds() {
      return new Box3().setFromObject(group);
    },
    points() {
      return parts.flatMap((p) => corners(new Box3().setFromObject(p.mesh)));
    },
  };
}
test("product film computes four cuts from arbitrary geometry and survives re-import", () => {
  for (const aspect of ["16:9", "9:16", "1:1", "2.39:1"])
    for (const mode of ["spin", "hinge", null]) {
      const stage = rig(mode),
        m = identity([0, 0, 0]),
        seed = {
          schema: 1,
          title: "Demo",
          aspect,
          shots: [],
          style: { look: "night", angle: 0, power: 1, grid: false, ground: true },
          sources: [{ id: "root", project: "p", asset: "deck", revision: "test" }],
          clips: {},
        };
      if (mode) m.joints.axle = 0;
      const d = readReel(JSON.stringify(product(stage, seed, { root: m })));
      validateBindings(d, stage.items);
      assert.equal(d.shots.filter((k) => k.ease === "cut").length, 3);
      assert.equal(d.shots.at(-1).frame, 300);
      assert.equal(d.shots.at(-1).objects.root.spread, 0);
      assert.equal(m.spread, 0);
      assert.ok(!mode || d.shots.some((k) => k.objects.root.joints.axle !== 0));
      const camera = new PerspectiveCamera(33, screenRatio(aspect), 0.0001, 99);
      for (let i = 56; i <= 300; i += 2) {
        const pose = sample(d, i),
          c = pose.camera;
        stage.pose(pose.objects);
        camera.fov = c.fov;
        camera.updateProjectionMatrix();
        camera.position.set(...c.eye);
        camera.lookAt(...c.target);
        camera.updateMatrixWorld(true);
        for (const p of stage.points()) {
          p.project(camera);
          assert.ok(Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1 && p.z < 1, aspect + " " + mode + " " + i);
        }
      }
    }
});
