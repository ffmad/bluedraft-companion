import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { Vector3 as V, Group, Box3, Texture, Raycaster } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { position, garment, patches, part, finish } from "../packages/simulation/pattern.ts";
import { ringAdapter } from "../src/scene/hanger.ts";
import { surfaceFrame } from "../packages/simulation/webbing.ts";
import { makeFabricSession } from "../src/project/fabricSession.ts";
import { alignHook } from "../packages/simulation/hanging.ts";
import { nextHook } from "../packages/simulation/loop.ts";
import { coverage } from "./fabric-coverage.mjs";
const root = process.env.BD_BAG_ROOT;
const gear = process.env.BD_ACCESSORIES || root;
const fixtures = [
  "rush-ball",
  "kyoto-daisakusen",
  "viva-la-rock",
  "ringo-fes",
  "ultra-japan",
  "tokyo-calling",
  "wild-wood",
  "countdown-japan",
];
const kinds = [
  "tote",
  "top zip",
  "front zip",
  "front zip",
  "tote",
  "top zip",
  "drawstring",
  "flap",
  "front zip",
  "drawstring",
  "front zip",
];
const files = async (d) => (await readdir(d)).filter((f) => f.endsWith("_baked.glb")).sort();
async function load(dir, file) {
  const d = await readFile(join(dir, file || (await files(dir))[0])),
    loader = new GLTFLoader();
  loader.register(() => ({ name: "geometry only", loadTexture: () => Promise.resolve(new Texture()) }));
  const { scene: root } = await loader.parseAsync(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength), "");
  const parts = [];
  root.updateMatrixWorld(true);
  root.traverse((mesh) => {
    if (mesh.isMesh) parts.push({ mesh });
  });
  return { parts, root };
}
for (const [i, b] of (root
  ? (await readdir(root)).filter((x) => /^fc-\d\d-/.test(x)).sort()
  : ["optional"]
).entries()) {
  test("Sewn construction • " + b, { skip: !root && "Provide BD_BAG_ROOT, BD_ACCESSORIES and BD_PIN" }, async () => {
    const dir = join(root, b);
    let total = 0;
    for (const file of await files(dir)) {
      const host = await load(dir, file);
      const mesh = garment(host.root)?.body;
      assert.ok(mesh);
      const orig = mesh.geometry;
      const link = ringAdapter(host.root, true);
      const places = {};
      const live = makeFabricSession(undefined, host, [], [], places, link.hardware);
      const { rig, chain } = live;
      const c = rig.closure;
      assert.equal(c.kind, kinds[i]);
      const shell = host.parts.map(p => p.mesh).filter(m => part(m) === "body");
      const opening = c.body;
      const j = c.cols >> 1;
      const mid = () => position(opening, c.start + j).lerp(position(opening, c.duplicate + j), 0.5);
      const gap = () => position(opening, c.start + j).distanceTo(position(opening, c.duplicate + j));
      assert.ok(gap() < 1e-6);
      assert.ok(rig.straps.length);
      const ends = rig.straps.flatMap((strip) => [strip.points[1], strip.points.at(-2)]);
      const restEnds = ends.map((v) => v.clone());
      const motion = () => Math.max(...ends.map((v, j) => v.distanceTo(restEnds[j])));
      live.open(true, true);
      if (c.kind === "drawstring") {
        assert.ok(motion() > 0.01, "drawcord ends must follow the gathered lip");
        assert.ok(Math.abs(rig.portOffset(chain.anchor).x) > 0.01, "carrier follows the moving side seam");
      }
      assert.ok(gap() > 0.014);
      const dirRay = c.kind === "front zip" ? new V(0, 0, -1) : new V(0, -1, 0);
      const ray = new Raycaster(mid().addScaledVector(dirRay, -0.02), dirRay);
      assert.ok((ray.intersectObjects(shell, false)[0]?.distance || 0) > 0.031, "no sealed face left at mouth");
      assert.equal(c.well.visible, true);
      live.open(false, true);
      assert.ok(motion() < 0.00001, "stitched ends return to the closed seam");
      assert.ok(gap() < 1e-6);
      if (!total) {
        const frame = (n) => {
          for (let j = 0; j < n; j++) live.step(1 / 60);
        };
        const { root: badge } = await load(process.env.BD_PIN || join(gear, "fc-b-side"));
        const node = new Group();
        node.add(badge);
        const pin = { id: "pin", node, size: new Box3().setFromObject(badge, true).getSize(new V()) };
        const section = patches(rig.main).sort((a, b) => b.rows - a.rows)[0];
        const feature = {
          triangle: section.offset / 3 + 2 * (section.cols - 1) * (section.rows >> 2),
          weights: [0.3, 0.3, 0.4],
        };
        assert.ok(
          live.addPin(
            pin,
            host.parts.findIndex((p) => p.mesh === rig.main),
            feature,
            new V(0, 0, 2),
          ),
        );
        const start = pin.node.position.clone();
        live.tug();
        frame(21);
        const moved = pin.node.position.distanceTo(start);
        const p = live.pins.at(-1);
        const m = surfaceFrame(p.mesh, p.feature).multiply(p.binding.from);
        assert.ok(m.elements.every((v, i) => Math.abs(v - pin.node.matrixWorld.elements[i]) < 1e-6));
        assert.ok(moved > 0.0002);
        frame(55);
        const belt = rig.straps.find((b) => b.outerSide);
        if (belt) {
          const idx = 3 * Math.floor(belt.rows / 2) + 1;
          const pt = belt.points[idx].clone();
          const side = belt.outerSide;
          belt.hold(pt);
          belt.move(pt.clone().add(new V(-side * belt.span * 0.65, 0, 0)));
          for (let j = 0; j < 16; j++) {
            frame(1);
            assert.ok(
              (belt.points[idx].x - rig.panel.bounds.getCenter(new V()).x) * side > 0,
              "side cord stayed outside",
            );
          }
          belt.release();
          frame(60);
        }
        const rest = rig.portOffset(chain.anchor);
        const mounts = [];
        for (const id of fixtures) {
          const { root: object } = await load(join(gear, "fc-jp-" + id));
          const node = new Group();
          node.add(object);
          const slot = nextHook(link.rest, mounts),
            pose = alignHook(node, object, slot);
          node.position.fromArray(pose.at);
          node.updateMatrixWorld(true);
          const mount = { id, node, anchor: slot.anchor };
          const pos = chain.items.map((b) => b.center.clone());
          assert.ok(live.attach(mount));
          mounts.push(mount);
          assert.ok(pos.every((v, i) => v.distanceTo(chain.items[i].center) < 1e-6));
          frame(9);
        }
        frame(60);
        const settle = coverage(live);
        const loaded = rest.y - rig.portOffset(chain.anchor).y;
        live.flick(fixtures[1]);
        frame(14);
        const flick = coverage(live);
        live.open(true);
        for (let i = 0; i < 3; i++) {
          frame(11);
          assert.deepEqual(coverage(live), {}, "clear during opening " + i);
        }
        frame(19);
        const open = coverage(live);
        const gripped = chain.items[1],
          prior = gripped.center.clone();
        assert.ok(chain.hold(gripped.m.id));
        chain.move(new V(0.045, 0.012, 0.03));
        frame(22);
        const dragged = gripped.center.distanceTo(prior);
        assert.ok(dragged > 0.001, "hand moved the pendant");
        chain.release();
        frame(60);
        const { pair, bag } = chain.penetration();
        console.log(b, JSON.stringify({ moved, loaded, dragged, pair, bag, settle, flick, open }));
        assert.ok(chain.items.every((p) => Number.isFinite(p.center.length())));
        assert.equal(chain.items.length, 8);
        live.detach(fixtures[1]);
        assert.equal(chain.items.length, 7);
        assert.ok(gap() > 0.014);
        assert.deepEqual({ settle, flick, open }, { settle: {}, flick: {}, open: {} });
      }
      live.dispose();
      if (!total && c.kind === "flap") {
        const flap = garment(host.root).pieces.find((m) => part(m) === "trim" && finish(m) === "cloth");
        const pin = { id: "pinOnFlap", node: new Group(), size: new V(0.018, 0.018, 0.003) };
        const partIndex = host.parts.findIndex((p) => p.mesh === flap);
        const face = { triangle: Math.floor(flap.geometry.index.count / 6), weights: [0.3, 0.3, 0.4] };
        const first = makeFabricSession(undefined, host, [], [], places, link.hardware, true);
        assert.ok(first.addPin(pin, partIndex, face, new V(0, 0, 1)));
        const before = pin.node.position.clone();
        first.open(true);
        assert.ok(pin.node.position.distanceTo(before) > 0.01);
        first.dispose();
        const reloaded = makeFabricSession(
          undefined,
          host,
          [pin],
          [],
          JSON.parse(JSON.stringify(places)),
          link.hardware,
          true,
        );
        reloaded.open(true);
        reloaded.open(false);
        assert.ok(pin.node.position.distanceTo(before) < 0.002);
        reloaded.dispose();
      }
      assert.equal(mesh.geometry, orig);
      assert.equal(c.well.parent, null);
      total++;
    }
    console.log(b, total, "styles");
    assert.ok(total > 0);
  });
}
