import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { BoxGeometry, Group, Mesh, PlaneGeometry, PerspectiveCamera, Texture, Vector3 as V } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { PanelCloth } from "../packages/simulation/panel.ts";
import { commonLoop, fittedRing, nextHook } from "../packages/simulation/loop.ts";
import { fittedMounts, hookPoint } from "../packages/simulation/hanging.ts";
import { makeFabricSession } from "../src/project/fabricSession.ts";
import { surfaceFrame } from "../packages/simulation/webbing.ts";
import { coverage } from "./fabric-coverage.mjs";
const zero = new V();
test("Sewn layers have independent flexion, continuous hems and reversible mesh buffers", () => {
  const panels = [-0.04, 0.04].map((z) => {
    const m = new Mesh(new PlaneGeometry(0.3, 0.4, 16, 16));
    m.position.set(0, 0.2, z);
    m.updateMatrixWorld();
    return m;
  });
  const originals = panels.map((m) => m.geometry);
  const cloth = new PanelCloth(panels);
  const mark = new V(0, 0.2, 0.04);
  assert.ok(cloth.hold(mark));
  cloth.move(mark.clone().add(new V(0.035, 0, 0.036)));
  for (let i = 0; i < 60; i++) cloth.step(zero, zero);
  assert.ok(cloth.offset(mark).length() > 0.01);
  assert.ok(cloth.offset(mark).length() > cloth.offset(new V(0, 0.2, -0.04)).length() * 3);
  for (const l of cloth.links.filter((l) => l.kind === "seam"))
    assert.ok(cloth.displacement[l.a].distanceTo(cloth.displacement[l.b]) < 1e-9);
  assert.equal(cloth.offset(new V(0.1, cloth.bounds.min.y, 0.04)).length(), 0);
  assert.ok(cloth.bends.length && cloth.links.some((l) => l.kind === "shear"));
  cloth.release();
  for (let i = 0; i < 200; i++) cloth.step(zero, zero);
  assert.ok(cloth.offset(mark).length() < 0.0001);
  cloth.load(mark, 50);
  for (let i = 0; i < 120; i++) cloth.step(zero, zero);
  assert.ok(cloth.offset(mark).y < -0.00005);
  cloth.update();
  cloth.dispose();
  assert.ok(panels.every((m, i) => m.geometry === originals[i]));
});
test("A common carrier keeps occupied hooks fixed, transfers an impulse and cleans up live link meshes", () => {
  const root = new Group(),
    port = new Mesh(new BoxGeometry(0.02, 0.02, 0.003));
  port.userData.port = true;
  root.add(port);
  const ring = { center: new V(0, -0.03, 0.014), radius: 0.012 };
  const sim = commonLoop(root, [], []);
  const mounts = [];
  for (let i = 0; i < 9; i++) {
    const { anchor } = nextHook(ring, mounts),
      node = new Mesh(new BoxGeometry(0.022 + (i % 3) * 0.005, 0.029 + (i % 4) * 0.004, 0.007));
    node.position.copy(anchor).add(new V(0, -0.022, 0));
    node.updateMatrixWorld();
    node.userData.mass_g = i + 5;
    const m = { id: String(i), anchor, node };
    sim.attach(m);
    mounts.push(m);
  }
  for (let i = 0; i < 300; i++) sim.step(zero);
  const start = sim.items.map((item) => item.center.clone());
  sim.touched.clear();
  sim.flick("4");
  let motion = 0;
  for (let i = 0; i < 120; i++) {
    sim.step(zero);
    for (const [j, b] of sim.items.entries()) {
      if (j !== 4) motion = Math.max(motion, b.center.distanceTo(start[j]));
      assert.ok(b.hook.distanceTo(mounts[j].anchor) < 1e-7);
      assert.ok(Math.abs(b.at.distanceTo(b.hook) - b.length) < 1e-7);
    }
  }
  assert.ok(motion > 0.0005 && sim.touched.size > 0);
  const untouched = sim.items[3].at.clone();
  sim.detach("4");
  assert.ok(untouched.equals(sim.items[3].at));
  sim.dispose();
  assert.equal(root.children.length, 1);
});

const studio = process.env.BD_FIELD_STUDIO;
async function asset(name) {
  const dir = join(studio, "BlueDraft", name);
  const file = (await readdir(dir)).find((f) => f.endsWith("_baked.glb"));
  const b = await readFile(join(dir, file));
  const loader = new GLTFLoader();
  loader.register(() => ({
    name: "geometry-only",
    loadTexture() {
      return Promise.resolve(new Texture());
    },
  }));
  const { scene: root, animations } = await loader.parseAsync(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength),
    "",
  );
  root.updateMatrixWorld(true);
  const parts = [];
  root.traverse((mesh) => {
    if (mesh.isMesh) parts.push({ mesh });
  });
  return { root, parts, motions: animations.map((track) => ({ track })) };
}
const mix = ["rush-ball", "tokyo-calling", "viva-la-rock", "wild-wood", "kyoto-daisakusen", "ringo-fes", "ultra-japan"];
if (process.env.BD_FIELD_COUNT === "12") mix.push("countdown-japan", "rock-in-japan");
for (const name of ["Electric", "Ridge"])
  test(
    name + " field assembly — pull, load " + (3 + mix.length) + ", flick, open, remove and reload",
    { skip: !studio && "Set BD_FIELD_STUDIO to the read-only Field Edition Studio directory" },
    async () => {
      const host = await asset(name);
      const mounts = fittedMounts(host.root),
        ring = fittedRing(host.root);
      assert.equal(mounts.length, 3);
      const places = {};
      const live = makeFabricSession(undefined, host, [], mounts, places);
      const { rig, chain } = live;
      assert.ok(live.canOpen && rig.panel && live.pins.length >= 2);
      const metrics = { name };
      const frames = (n) => {
        for (let i = 0; i < n; i++) live.step(1 / 60);
      };
      frames(100);
      const at = rig.portOffset(chain.anchor);
      const g = rig.panel,
        center = g.bounds.getCenter(new V());
      center.z = g.bounds.max.z;
      const before = g.offset(center);
      const cam = new PerspectiveCamera(40, 1, 0.01, 3);
      cam.position.set(0, center.y, 1);
      cam.updateMatrixWorld();
      const e = { clientX: 200, clientY: 200, pointerId: 4, pointerType: "touch" };
      assert.ok(live.down(e, { object: g.meshes[0], point: center }, cam));
      const rect = { width: 400, height: 400, left: 0, top: 0 };
      live.move({ ...e, pointerId: 5, clientX: 250 }, rect, cam);
      frames(3);
      assert.ok(g.offset(center).distanceTo(before) < 0.001);
      live.move({ ...e, clientX: 240, clientY: 230 }, rect, cam);
      frames(24);
      metrics.pullMm = g.offset(center).distanceTo(before) * 1000;
      for (const p of live.pins) {
        const M = surfaceFrame(p.mesh, p.feature).multiply(p.binding.from);
        assert.ok(M.elements.every((v, i) => Math.abs(v - p.node.matrixWorld.elements[i]) < 1e-6));
      }
      live.up(true);
      frames(114);
      metrics.returnMm = g.offset(center).distanceTo(before) * 1000;
      assert.ok(!g.held && metrics.pullMm > 9 && metrics.returnMm < 0.5);
      const saved = [];
      for (const id of mix) {
        const { root } = await asset("fc-jp-" + id),
          node = new Group();
        node.add(root);
        const { anchor } = nextHook(ring, mounts);
        node.position.copy(anchor.clone().sub(hookPoint(root)));
        node.updateMatrixWorld(true);
        const m = { id, node, anchor };
        const existing = chain.items.map((i) => i.center.clone());
        assert.ok(live.attach(m));
        mounts.push(m);
        assert.ok(existing.every((p, i) => p.distanceTo(chain.items[i].center) < 1e-7));
        saved.push({ id, anchor: anchor.toArray() });
        frames(35);
      }
      frames(150);
      const loaded = rig.portOffset(chain.anchor);
      metrics.loadedMm = 1000 * loaded.distanceTo(at);
      metrics.sagMm = 1000 * (at.y - loaded.y);
      assert.deepEqual(coverage(live), {});
      const start = chain.items.map((b) => b.center.clone());
      chain.touched.clear();
      live.flick(mix[1]);
      let maxPair = 0,
        maxBag = 0,
        peak = 0,
        jump = 0,
        still = 0;
      let strandContactFrames = 0;
      const times = [];
      for (let i = 0; i < 300; i++) {
        const prev = chain.items.map((b) => b.center.clone());
        const t = performance.now();
        live.step(1 / 60);
        times.push(performance.now() - t);
        if (chain.items.some((b) => b.cord?.contacts)) strandContactFrames++;
        if ([4, 9, 20, 55, 290].includes(i)) assert.deepEqual(coverage(live), {});
        const { pair, bag } = chain.penetration();
        maxPair = Math.max(maxPair, pair);
        maxBag = Math.max(maxBag, bag);
        for (const [j, b] of chain.items.entries()) {
          if (j !== 4) peak = Math.max(peak, b.center.distanceTo(start[j]));
          jump = Math.max(jump, b.center.distanceTo(prev[j]));
          if (i > 270) still = Math.max(still, b.center.distanceTo(prev[j]));
        }
      }
      Object.assign(metrics, {
        strandContactFrames,
        contacts: chain.touched.size,
        neighbourMm: peak * 1000,
        stepMaxMm: jump * 1000,
        settledMaxStepMm: still * 1000,
        proxyPairMm: maxPair * 1000,
        proxyBagMm: maxBag * 1000,
        p50: times.sort((a, b) => a - b)[150],
        p95: times[285],
      });
      console.log("crowd", JSON.stringify(metrics));
      assert.ok(peak > 0.0005 && chain.touched.size > 0 && metrics.sagMm > 0);
      assert.ok(maxPair < 0.001 && maxBag < 0.0005 && jump < 0.025 && still < 0.0005);
      live.open(true);
      frames(55);
      assert.deepEqual(coverage(live), {});
      assert.ok(g.meshes.some((m) => m.morphTargetInfluences?.some((w) => w > 0.8)));
      live.open(false);
      frames(55);
      const old = new Map(chain.items.map((i) => [i.m.id, i.center.clone()]));
      live.detach(mix[1]);
      frames(100);
      const moved = Math.max(...chain.items.map((i) => i.center.distanceTo(old.get(i.m.id))));
      console.log(name, "remove neighbour mm", moved * 1000);
      assert.ok(chain.items.length === 2 + mix.length && moved > 0.0001);
      assert.deepEqual(coverage(live), {});
      const snapshot = JSON.parse(JSON.stringify(chain.snapshot()));
      assert.ok(
        snapshot.items
          .filter((item) => item.strand)
          .every((item) => item.strand.length === 12 && item.strand.every(Number.isFinite)),
      );
      const settled = chain.items.map((i) => i.center.clone());
      // Deliberately pull under the suspended load; inspect native triangles,
      // including the extenders, at onset, under tension and after release.
      const target = chain.anchor.clone().add(new V(0.026, -0.084, 0.002));
      assert.ok(g.hold(target));
      g.move(target.clone().add(new V(0.022, -0.025, 0.046)));
      for (let i = 0; i < 40; i++) {
        frames(1);
        if ([6, 10, 12, 14, 16, 18, 20, 38].includes(i)) assert.deepEqual(coverage(live), {});
      }
      g.release();
      frames(110);
      assert.deepEqual(coverage(live), {});
      live.dispose();
      const copy = await asset(name),
        rebuilt = fittedMounts(copy.root);
      for (const { id, anchor } of JSON.parse(JSON.stringify(saved))) {
        if (id === mix[1]) continue;
        const node = (await asset("fc-jp-" + id)).root;
        const point = new V().fromArray(anchor);
        node.position.copy(point.clone().sub(hookPoint(node)));
        node.updateMatrixWorld(true);
        rebuilt.push({ id, node, anchor: point });
      }
      const reload = makeFabricSession(undefined, copy, [], rebuilt, places, undefined, true);
      const invalid = structuredClone(snapshot);
      invalid.items[0].drop = [0, 0, 0.8];
      assert.equal(reload.chain.restore(invalid), false);
      assert.equal(reload.chain.restore(snapshot), true);
      assert.ok(reload.chain.items.every((b, i) => b.center.distanceTo(settled[i]) < 0.0005));
      reload.open(true);
      assert.ok(reload.rig.panel.meshes.some((m) => m.morphTargetInfluences?.some((w) => w > 0.8)));
      assert.equal(reload.chain.items.length, 2 + mix.length);
      assert.equal(reload.step(1 / 60), false);
      reload.flick(mix[2]);
      for (let i = 0; i < 29; i++) reload.step(1 / 60);
      assert.equal(reload.step(1 / 60), false);
      reload.dispose();
    },
  );
