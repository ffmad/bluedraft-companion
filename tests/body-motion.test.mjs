import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { validateBodies, bodyLines } from "../server/body-motion.mjs";
import { applyChanges, writeMeasuredScene } from "../server/agent-source.mjs";
import { vetStudioModel } from "../server/editable-copy.mjs";

const bodies = [
  { id: "cart", parts: ["base"], mode: "vehicle", mass: 30 },
  { id: "crate", parts: ["box"], on: "cart", mode: "surface", friction: 0.65 },
];
const ids = new Set(["base", "box"]);
test("a loose load stays separate from the vehicle in the editable copy", () => {
  const model = { bodies, parts: { base: {}, box: {} } };
  assert.deepEqual(vetStudioModel(Buffer.from(JSON.stringify(model))).bodies, bodies);
  assert.match(bodyLines(bodies, ids, []).join("\n"), /\[\[mechanics.bodies\]\]/);
});
test("invalid supports, duplicate assignments, unknown fields and out-of-domain physics fail", () => {
  for (const changes of [
    { on: "crate" },
    { on: "nowhere" },
    { mode: "attached", on: "floor" },
    { parts: ["absent"] },
    { parts: ["base"] },
    { mass: -1 },
    { friction: 5 },
    { elasticity: 2 },
    { returns: ["joint"] },
    { prompt: "untrusted" },
  ]) {
    assert.throws(() => validateBodies([bodies[0], { ...bodies[1], ...changes }], ids, []));
  }
  assert.throws(() => validateBodies([{ ...bodies[0], on: "crate" }, bodies[1]], ids, []));
});
test("measured Studio generation emits native body records and solves offline", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "bd-moving-"));
  try {
    const raw = 'units("mm")';
    const model = { sculta: [raw], bodies, parts: { base: {}, box: {} } };
    applyChanges(work, { model });
    const saved = JSON.parse(fs.readFileSync(path.join(work, "studio.model.json")));
    const request = { name: "Carrier", root: "root.bp.toml" };
    const solids = [
      { id: "base", min: [-40, 0, -50], max: [40, 20, 50], material: "matte_polymer" },
      { id: "box", min: [-20, 20, -20], max: [20, 50, 20], material: "matte_polymer" },
    ];
    writeMeasuredScene(work, request, saved, raw, solids);
    const pathToSource = path.join(work, request.root);
    assert.match(fs.readFileSync(pathToSource, "utf8"), /on = "cart"/);
    if (process.env.BD_TEST_MECHANICS) {
      const bin = path.resolve(process.env.BD_TEST_MECHANICS);
      const solve = execFileSync(bin, ["solve", pathToSource], { encoding: "utf8", cwd: work });
      assert.deepEqual(JSON.parse(solve).mechanics.bodies, bodies);
      fs.writeFileSync(path.join(work, "blueprint.json"), solve);
      const graph = JSON.parse(
        execFileSync(bin, ["mechanics", "blueprint.json"], { encoding: "utf8", cwd: work }),
      );
      assert.equal(graph.bodies.find((b) => b.id === "crate").support, "cart");
    }
  } finally {
    fs.rmSync(work, { force: true, recursive: true });
  }
});
import * as THREE from "three";
import { Room, physics } from "../src/mechanics/world.ts";
import { sample, validatePose } from "../src/mechanics/take.ts";

test("take interpolation respects continuous controls, quaternions and rejects circular parenting", () => {
  const state = { p: [0, 1, 0], q: [0, 0, 0, 1], attached: false, locked: false, support: "" };
  const a = { objects: [state], joints: [350] },
    b = { objects: [{ ...state, p: [1, 0, 0], q: [0, 1, 0, 0] }], joints: [10] };
  const frames = [
    { time: 0, pose: a },
    { time: 1, pose: b },
  ];
  const half = sample(frames, 0.5, true, [0]);
  assert.equal(half.joints[0], 0);
  assert(Math.abs(half.objects[0].q[1] - Math.SQRT1_2) < 1e-6);
  assert.deepEqual(half.objects[0].p, [0.5, 0.5, 0]);
  const fake = { bodies: [{ def: { id: "base" } }] };
  assert(validatePose(half, fake, 1, 0));
  half.objects[0].support = "base";
  assert(!validatePose(half, fake, 1, 0));
});
test("a stack moves together, a loose load can leave, a contained one stops at the rim and an attached one stays on during a fall", async () => {
  const R = await physics();
  function box(name, x, y, size) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshBasicMaterial());
    mesh.position.set(x, y, 0);
    mesh.updateMatrixWorld(true);
    return { partId: name, mesh, baseLocalPos: mesh.position.clone() };
  }
  const items = [
    box("shelf", 0, 0.1, [1, 0.2, 1]),
    box("case", 0, 0.3, [0.2, 0.2, 0.2]),
    box("wall", 1, 0.6, [0.04, 1.2, 1]),
  ];
  const defs = items.map(({ partId: id }, i) => ({
    id,
    parts: [id],
    mode: ["surface", "contained", "fixed"][i],
    support: i === 1 ? "shelf" : "",
  }));
  const r = new Room(R, defs, items, {});
  try {
    const [shelf, cargo] = r.bodies;
    const at = (x, y) => new THREE.Vector3(x, y, 0);
    assert(r.move(shelf, at(0.1, 0.1), shelf.q));
    assert(Math.abs(cargo.p.x - 0.1) < 1e-5);
    r.move(cargo, at(0.83, 0.3), cargo.q);
    assert(Math.abs(cargo.p.x - 0.5) < 0.001);
    cargo.def.mode = "surface";
    assert(r.move(cargo, at(0.75, 0.3), cargo.q));
    r.drop(cargo);
    assert.equal(cargo.support, "");
    assert(!r.move(cargo, at(1.5, 0.1), cargo.q));
    assert(cargo.p.x < 0.89);
    r.restore(r.original);
    cargo.attached = true;
    assert(r.move(shelf, at(0, 0.85), shelf.q));
    r.release(shelf);
    for (let i = 0; i < 120; i++) r.step();
    assert(shelf.p.y < 0.11);
    assert(Math.abs(cargo.p.y - shelf.p.y - 0.2) < 0.004);
    r.stop(shelf);
    assert.equal(cargo.support, "shelf");
    assert(!cargo.dynamic);
  } finally {
    r.dispose();
  }
});
