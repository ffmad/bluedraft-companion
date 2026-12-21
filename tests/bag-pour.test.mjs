import test from "node:test";
import assert from "node:assert/strict";
import { Box3, Vector3 as V, Texture } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { makeFabricSession } from "../src/project/fabricSession.ts";
import { fittedMounts } from "../packages/simulation/hanging.ts";
import { PhoneGrip, listenForMotion } from "../packages/simulation/phoneMotion.ts";
import { BagMotion } from "../packages/simulation/tilt.ts";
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
  test(name + " — closed inversion, then open, drop, retrieve and pour again", { skip: !root }, async () => {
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
        if (!reduced) for (let j = 0; j < n; j++) live.step(0.05);
      };
      live.open(true, true);
      for (const a of actors) {
        assert.ok(live.putInside(a));
        frames(29);
      }
      live.open(false, true);
      // Feed the actual fabric session a short series of sensor samples.
      const sensor = new PhoneGrip();
      let response = 0;
      for (let i = 0; i < 32; i++) {
        const reading = sensor.sample(
          {
            acceleration: new V(i > 10 ? 13 * Math.sin(0.43 * i) : 0, 0, 0),
            accelerationIncludingGravity: new V(i > 10 ? 13 * Math.sin(0.43 * i) : 0, 9.81, 0),
          },
          i * 16,
        );
        assert.equal(reading.turn, undefined);
        if (reading.force.lengthSq()) live.handAcceleration(reading.force);
        if (!reduced) live.step(1 / 60);
        response = Math.max(response, live.motion.translation.length());
      }
      assert.ok(reduced ? response === 0 : response > 0.004);
      assert.equal(live.pocket.bodies.length, 2);
      assert.ok(live.tip(Math.PI));
      frames(32);
      assert.equal(live.motion.angle, Math.PI);
      assert.ok(live.shake());
      frames(38);
      assert.equal(live.pocket.bodies.length, 2);
      assert.equal(live.pocket.free.length, 0);
      assert.equal(live.pocket.drainLandings().length, 0);
      assert.ok(!live.putInside(actors[0]));
      const rest = host.root.matrix.clone();
      assert.throws(
        () =>
          live.renderHeld(() => {
            assert.ok(!host.root.matrix.equals(rest));
            throw Error("draw");
          }),
        /draw/,
      );
      assert.ok(rest.equals(host.root.matrix));
      assert.ok(host.root.matrixAutoUpdate);
      const seen = new Set(),
        flying = new Set();
      live.open(true);
      if (!reduced)
        for (let j = 0; j < 98; j++) {
          live.step(1 / 30);
          for (const b of live.pocket.bodies) if (b.throat) seen.add(b.a.id);
          for (const f of live.pocket.free) if (f.velocity.y < -0.05 && !f.bounce) flying.add(f.body.a.id);
        }
      const ids = actors.map((a) => a.id).sort();
      if (!reduced) {
        assert.deepEqual([...seen].sort(), ids);
        assert.deepEqual([...flying].sort(), ids);
      }
      assert.equal(live.pocket.bodies.length, 0);
      assert.equal(live.busy, false);
      const landed = live.pocket.drainLandings();
      assert.deepEqual(landed.map((x) => x.id).sort(), ids);
      assert.equal(live.pocket.drainLandings().length, 0);
      const boxes = actors.map((a) => new Box3().setFromObject(a.node, true));
      for (const box of boxes)
        assert.ok(
          Math.abs(box.min.y - live.pocket.space.floor) < 0.0005,
          "ground " + box.min.y + " vs " + live.pocket.space.floor,
        );
      assert.ok(!boxes[0].intersectsBox(boxes[1]));
      assert.ok(live.tip(0));
      frames(32);
      live.shake();
      frames(30);
      live.renderHeld(() => {
        for (const a of actors) {
          assert.ok(a.node.visible);
          assert.ok(
            a.node.matrixWorld.elements.every(
              (n, i) => Math.abs(n - landed.find((l) => l.id === a.id).matrix.elements[i]) < 1e-7,
            ),
          );
        }
      });
      // Repacking recreates the fabric session in the scene editor.
      live.dispose();
      live = bind();
      live.open(true, true);
      live.reloadContents([]);
      const other = actors[1].node.matrixWorld.clone();
      assert.ok(live.putInside(actors[0]));
      frames(30);
      assert.ok(live.tip(-Math.PI));
      frames(61);
      assert.deepEqual(
        live.pocket.drainLandings().map((l) => l.id),
        [actors[0].id],
      );
      const final = actors.map((a) => new Box3().setFromObject(a.node, true));
      assert.ok(other.equals(actors[1].node.matrixWorld));
      assert.ok(!final[0].intersectsBox(final[1]));
      live.dispose();
    }
  });

const down = new V(0, -9.81, 0),
  step = 1 / 120;
for (const sign of [-1, 1])
  for (const includesLinear of [false, true])
    test("Motion sensor " + sign + " linear=" + includesLinear + " — stable inversion, impulses, no drift", () => {
      const filter = new PhoneGrip(),
        device = new BagMotion(new Box3(new V(-0.1, 0, -0.1), new V(0.1, 0.3, 0.1)));
      let now = 0,
        angle = 0;
      const turns = [];
      function read(force = new V(), g = down) {
        const r = filter.sample(
          {
            acceleration: includesLinear ? force : null,
            accelerationIncludingGravity: g.clone().multiplyScalar(sign).add(force),
          },
          (now += 16),
          angle,
        );
        assert.ok(r);
        if (r.turn !== undefined) turns.push(r.turn);
        if (r.force.lengthSq()) device.measure(r.force);
        device.step(step);
        device.step(step);
        return r;
      }
      for (let k = 0; k < 40; k++) assert.equal(read(new V(0.04, 0, 0)).force.length(), 0);
      assert.ok(read().canTip);
      assert.ok(!device.moving);
      let excursion = 0;
      for (let k = 0; k < 40; k++) {
        read(new V(10 * Math.sin(k * 0.41), 0, 0));
        excursion = Math.max(excursion, device.translation.length());
      }
      assert.ok(excursion > 0.004 && excursion < 0.06);
      for (let k = 0; k < 150; k++) device.step(step);
      assert.ok(!device.moving);
      assert.ok(device.matrix.equals(device.previous));
      const up = down.clone().negate();
      for (let k = 0; k < 6; k++) read(undefined, up);
      for (let k = 0; k < 35; k++) read(undefined, new V(0, 0, 9.8));
      assert.deepEqual(turns, []);
      angle = 180;
      for (let k = 0; k < 60; k++) read(undefined, up);
      assert.deepEqual(turns.map(Math.abs), [Math.PI]);
      for (let k = 0; k < 55; k++) read();
      assert.deepEqual(turns.map(Math.abs), [Math.PI, 0]);
    });
test("Landscape orientation, absent measurements, no upside down from acceleration alone", () => {
  const f = new PhoneGrip();
  assert.equal(f.sample({ acceleration: { x: null, y: 0, z: 0 } }, 1), undefined);
  assert.equal(f.sample({ acceleration: new V(Infinity, 0, 0) }, 1), undefined);
  for (let n = 0; n < 30; n++) f.sample({ accelerationIncludingGravity: new V(9.81, 0, 0) }, n * 16, 90);
  assert.equal(f.sample({ accelerationIncludingGravity: new V(9.81, 0, 0) }, 505, 90).canTip, true);
  const linear = new PhoneGrip();
  for (let n = 0; n < 35; n++) {
    const q = linear.sample({ acceleration: new V(0, 9, 0) }, n * 16);
    assert.equal(q.turn, undefined);
    assert.equal(q.canTip, false);
  }
});
test("Motion is opt-in, handles refusals, stops on abort or missing data and ignores late grants", async () => {
  const listeners = new Set(),
    statuses = [],
    forces = [];
  const host = {
    isSecureContext: false,
    DeviceMotionEvent: { requestPermission: async () => "granted" },
    addEventListener: (_, f) => listeners.add(f),
    removeEventListener: (_, f) => listeners.delete(f),
  };
  let c = new AbortController();
  const start = () =>
    listenForMotion(
      host,
      c.signal,
      (s) => statuses.push(s),
      (v) => forces.push(v),
      20,
    );
  await start();
  assert.equal(statuses.at(-1), "unavailable");
  host.isSecureContext = true;
  host.DeviceMotionEvent.requestPermission = async () => "denied";
  await start();
  assert.equal(statuses.at(-1), "denied");
  assert.equal(listeners.size, 0);
  let grant;
  host.DeviceMotionEvent.requestPermission = () =>
    new Promise((resolve) => {
      grant = resolve;
    });
  const wait = start();
  c.abort();
  grant("granted");
  await wait;
  assert.equal(listeners.size, 0);
  c = new AbortController();
  host.DeviceMotionEvent.requestPermission = async () => "granted";
  await start();
  assert.equal(listeners.size, 1);
  const [listener] = listeners;
  listener({ acceleration: new V(3, 4, 0) });
  assert.equal(forces.length, 1);
  c.abort();
  listener({ acceleration: new V(3, 4, 0) });
  assert.equal(listeners.size, 0);
  assert.equal(forces.length, 1);
  c = new AbortController();
  host.DeviceMotionEvent = {};
  await start();
  for (const l of listeners) l({ acceleration: null });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(statuses.at(-1), "silent");
  assert.equal(listeners.size, 0);
});
test("A wide clutch clears the ground through its turn and its preview sweep leaves simulation state intact", () => {
  const box = new Box3(new V(-0.28, 0, -0.04), new V(0.28, 0.12, 0.04));
  const corners = [];
  for (const x of [box.min.x, box.max.x])
    for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) corners.push(new V(x, y, z));
  for (const dir of [-1, 1])
    for (const front of [true, false]) {
      const m = new BagMotion(box, front);
      m.tip(dir * Math.PI);
      const sweep = m.sweep(corners);
      assert.ok(sweep.every((v) => v.y >= -1e-7));
      assert.equal(m.angle, 0);
      for (let j = 0; j < 200; j++) {
        m.step(step);
        assert.ok(corners.every((v) => v.clone().applyMatrix4(m.matrix).y >= -1e-7));
      }
      assert.equal(m.angle, dir * Math.PI);
    }
});
