import test from "node:test";
import assert from "node:assert/strict";
import { Box3, Vector3 as V, Texture, Matrix4, Mesh, BoxGeometry } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Pocket, interior } from "../packages/simulation/contents.ts";
import { Strand, links } from "../packages/simulation/strands.ts";
import { FoldContacts } from "../packages/simulation/folds.ts";
import { makeFabricSession } from "../src/project/fabricSession.ts";
import { fittedMounts } from "../packages/simulation/hanging.ts";
const fixed = new V(),
  h = 1 / 120;
test("A nonlocal fold stays on its incoming side, even across the plane. Fixed vertices stay sewn", () => {
  const grid = new FoldContacts(3, 5, 1, 0.002);
  const p = Array.from({ length: 15 }, (_, i) => new V((i % 3) * 0.01, Math.floor(i / 3) * 0.01, 0));
  p[13].set(0.004, 0.006, 0.003);
  const last = p.map((v) => v.clone()),
    w = p.map((_, i) => +(i === 13));
  p[13].z = -0.001;
  assert.ok(grid.solve(p, last, w));
  assert.ok(p[13].z >= 0.0019999);
  assert.ok(p.every((v, i) => i === 13 || v.equals(last[i])));
  assert.equal(grid.solve(last, last, w), 0);
});
test("Braided strands retain over/under order after a crossing, transfer reaction, then slip apart", () => {
  const a = new Strand(0.05),
    b = new Strand(0.05);
  a.endpoints(new V(-0.025, 0, 0.001), new V(0.025, 0, 0.001));
  b.endpoints(new V(0, -0.025, 0), new V(0, 0.025, 0));
  for (const v of a.p) v.z = -0.0001;
  a.cross(b);
  assert.ok(a.contacts > 0 && b.contacts > 0);
  assert.ok(a.transfer.z > 0 && b.transfer.z < 0);
  for (let i = 0; i < 5; i++) a.cross(b);
  const mid = Math.floor(links / 2);
  assert.ok(a.p[mid].z - b.p[mid].z > 0.00145);
  const snap = JSON.parse(JSON.stringify(a.snapshot()));
  const clone = new Strand(0.05);
  clone.restore(snap, a.p[0], a.p[links]);
  assert.deepEqual(clone.snapshot(), snap);
  for (const v of a.p) v.z += 0.02;
  a.contacts = 0;
  a.cross(b);
  assert.equal(a.contacts, 0);
});
function block(id, width = 0.02) {
  const size = new V(width, 0.024, 0.01);
  return { id, size, node: new Mesh(new BoxGeometry(...size.toArray())) };
}
test("Finite pocket rejects oversize items and double entry, confines bodies, restores node state on exit", () => {
  const p = new Pocket(interior(new Box3(new V(-0.12, 0, -0.04), new V(0.12, 0.25, 0.04))));
  assert.match(p.check(block("wide", 0.8)), /large/);
  assert.equal(p.put(block("oversize", 0.81)), false);
  const a = block("a"),
    b = block("b");
  assert.ok(p.put(a));
  assert.ok(p.check(b));
  for (let j = 0; j < 200; j++) p.step(h, fixed, 1);
  assert.equal(p.put(a), false);
  assert.ok(p.put(b));
  for (let j = 0; j < 300; j++) p.step(h, fixed, 1);
  const [l, r] = p.bodies;
  assert.ok(r.p.y - l.p.y >= l.half.y + r.half.y - 0.00002);
  p.paint(0);
  assert.equal(a.node.visible, false);
  p.dispose();
  assert.equal(a.node.visible, true);
  assert.equal(a.node.position.length(), 0);
});
const root = process.env.BD_BAG_ROOT;
async function model(dir, name) {
  const files = await readdir(dir);
  const path = join(dir, name ?? files.find((f) => f.endsWith("_baked.glb")) ?? files.find((f) => f.endsWith(".glb")));
  const bytes = await readFile(path),
    loader = new GLTFLoader();
  loader.register(() => ({ name: "noTex", loadTexture: () => Promise.resolve(new Texture()) }));
  const { scene: root, animations } = await loader.parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    "",
  );
  root.updateMatrixWorld(true);
  const parts = [];
  root.traverse((mesh) => {
    if (mesh.isMesh) parts.push({ mesh });
  });
  return { root, parts, motions: animations.map((track) => ({ track })) };
}
const cases = root
  ? (await readdir(root)).filter((f) => /^fc-\d\d-/.test(f) || ["Electric", "Ridge"].includes(f)).sort()
  : ["No fixtures"];
for (const name of cases)
  test(name + " — put in, close, shake, save, remount, reopen, take both out", { skip: !root }, async () => {
    const gear = process.env.BD_ACCESSORIES || root;
    const dir = join(root, name);
    const files = (await readdir(dir)).filter((f) => f.endsWith("_baked.glb"));
    for (const file of files.length ? files : [undefined]) {
      const host = await model(dir, file);
      const actors = await Promise.all(
        ["fc-jp-wild-wood", "fc-b-side"].map(async (id) => {
          const { root: node } = await model((id === "fc-b-side" && process.env.BD_PIN) || join(gear, id));
          return { id, node, size: new Box3().setFromObject(node, true).getSize(new V()) };
        }),
      );
      const reduced = files.indexOf(file) === 1;
      function bind() {
        return makeFabricSession(undefined, host, actors, fittedMounts(host.root), {}, undefined, reduced);
      }
      let live = bind();
      const frames = (n) => {
        if (!reduced) for (let j = 0; j < n; j++) live.step(1 / 30);
      };
      const destination = new Matrix4().makeTranslation(0.25, 0, 0.05);
      assert.ok(live?.pocket);
      assert.ok(!live.putInside(actors[0]));
      live.open(true);
      for (const a of actors) {
        assert.equal(live.pocket.check(a), "", a.id + " | " + JSON.stringify(live.pocket.space));
        assert.ok(live.putInside(a));
        frames(57);
      }
      live.open(false);
      frames(23);
      assert.ok(actors.every((a) => !a.node.visible));
      assert.ok(!live.takeOut(actors[0].id, destination));
      const start = live.pocket.bodies.map((b) => b.p.clone());
      assert.ok(live.shake());
      let shift = 0;
      for (let j = 0; j < 68; j++) {
        frames(1);
        for (const [i, b] of live.pocket.bodies.entries()) {
          assert.ok(
            live.pocket.space.box.containsPoint(b.p.clone().sub(b.half)) &&
              live.pocket.space.box.containsPoint(b.p.clone().add(b.half)),
          );
          shift = Math.max(shift, start[i].distanceTo(b.p));
        }
      }
      assert.ok(shift > 0.002, name + " no movement");
      assert.ok(live.translation.length() < 1e-8);
      const saved = JSON.parse(JSON.stringify(live.pocket.snapshot()));
      live.dispose();
      live = bind();
      live.reloadContents(saved);
      assert.deepEqual(live.pocket.snapshot(), saved);
      assert.ok(actors.every((a) => !a.node.visible));
      live.open(true);
      frames(24);
      for (const a of actors) {
        assert.ok(live.takeOut(a.id, destination));
        frames(29);
        assert.ok(a.node.visible && a.node.position.distanceTo(new V(0.25, 0, 0.05)) < 1e-6);
      }
      assert.equal(live.pocket.bodies.length, 0);
      live.dispose();
      console.log(name, file, reduced ? "reduced" : "full", Math.round(shift * 1000), "mm");
    }
  });
