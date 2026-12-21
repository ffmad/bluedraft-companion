import test from "node:test";
import assert from "node:assert/strict";
import { observeSwing, movingPath } from "../packages/simulation/videoMotion.ts";
import { captureExcursion, passiveMechanism, previewValues } from "../packages/simulation/naturalMotion.ts";
import { standards } from "../packages/simulation/response.ts";

function example() {
  return {
    units: "mm",
    parts: [{ id: "a", size: [30, 35, 8], pos: [0, 120, 0], material_class: "anodized_metal" }],
    joints: [
      {
        id: "arc",
        part_ids: ["a"],
        pivot: [0, 500, 0],
        axis: [0, 0, 1],
        range: [-27, 35],
        kind: "hinge",
        motion_profile: "ping_pong",
      },
    ],
  };
}
test("Studio's ordinary one-part swing scales across units, with no transfer onto drives, ambiguous joints or unstable parts", () => {
  const a = example(),
    m = passiveMechanism(a);
  assert.equal(m.domain, "swing");
  assert(m.sizeMm > 380 && m.sizeMm < 381);
  const b = example();
  for (const row of [b.parts[0].pos, b.parts[0].size, b.joints[0].pivot])
    row.forEach((v, i) => (row[i] = v / 1000));
  b.units = "m";
  assert(Math.abs(passiveMechanism(b).sizeMm - m.sizeMm) < 1e-8);
  for (const changes of [
    { axis: [0, 1, 0] },
    { initial: 3 },
    { range: [0, 90] },
    { step_deg: 5 },
    { motion_profile: "momentary" },
    { motion_profile: "flyback" },
    { driven_by: { driver: "motor" } },
    { parent_joint: "rail" },
    { freq_hz: 1 },
    { pivot: [0, 30, 0] },
    { pivot: [110, 500, 0] },
    { part_ids: ["missing"] },
  ]) {
    assert.equal(
      passiveMechanism({ ...a, joints: [{ ...a.joints[0], ...changes }] }),
      null,
      JSON.stringify(changes),
    );
  }
  for (const changes of [
    { passed: false },
    { sim: {} },
    { sequences: [{}] },
    { bodies: [{}] },
    { joints: a.joints.concat(a.joints) },
  ])
    assert.equal(passiveMechanism({ ...a, ...changes }), null);
  assert.equal(captureExcursion(m, 28), null);
  assert.equal(captureExcursion(m, 0.01), null);
  const gesture = captureExcursion(m, -13.5);
  assert.equal(gesture.fraction, -0.5);
  const t = Array.from({ length: 361 }, (_, i) => i / 60);
  const slow = previewValues(m, standards.swing, gesture, t);
  const fast = previewValues(m, standards.swing, { ...gesture, correction: 1 }, t);
  assert.equal(slow[0], fast[0]);
  assert(Math.abs(slow[0] + 13.5) < 1e-6);
  assert(slow.every((v) => v >= -27 && v <= 27));
  assert(Math.max(...fast.slice(260)) < Math.max(...slow.slice(260)));
});

test("one-way slide transfers normalized throw to a longer negative rail without escaping its stops", () => {
  const a = example();
  Object.assign(a.joints[0], { kind: "slide", range: [0, 100], axis: [1, 0, 0] });
  const g = captureExcursion(passiveMechanism(a), 61);
  a.joints[0].range = [-215, 0];
  const b = passiveMechanism(a);
  assert.equal(b.construction, "metal");
  assert.equal(g.fraction, 0.61);
  assert.equal(captureExcursion(b, 30), null);
  const [origin, first, final] = previewValues(b, standards.slide, g, [0, 0.04, 2]);
  assert(Math.abs(origin) < 1e-6 && first < origin && first > final && Math.abs(final + 215 * 0.61) < 0.01);
  assert.equal(previewValues(b, standards.slide, { ...g, correction: -3 }, [4])[0], -215);
});

const t = Array.from({ length: 216 }, (_, i) => i / 18);
function tracks(fn) {
  return t.map((s, i) => {
    const x = 0.21 * Math.exp(-s * 0.05) * Math.cos((2 * Math.PI * s) / 1.4);
    return fn?.(s, i, x) ?? [s, 0.5 + x, 0.78 - x * x];
  });
}
test("no fit from flat motion, repeated pan, sparse or malformed timestamps, camera shift or a forced release", () => {
  const p = tracks(),
    fit = observeSwing(p);
  assert(Math.abs(fit.damping - 0.1) < 0.003 && Math.abs(fit.period - 1.4) < 0.003 && fit.checkError < 0.01);
  assert.equal(observeSwing(tracks((s, i, x) => [s, 0.51 + x, 0.54])), null);
  assert.equal(observeSwing(tracks((s, i, x) => [s, 0.5 + (s > 8 ? -x : x), 0.78 - x * x])), null);
  assert.equal(observeSwing(tracks((s, i, x) => [s, 0.5 + (s > 8 ? 0.3 * x : x), 0.78 - x * x])), null);
  for (const data of [
    [...p.slice(0, 30), ...p],
    null,
    p.slice(0, 47),
    p.map((v) => [v[0], 0.5, 0.5]),
    p.map((v) => [v[0], NaN, 0.5]),
  ])
    assert.equal(observeSwing(data), null);
  const frames = Array.from({ length: t.length }, (_, k) =>
    new Uint8ClampedArray(64 * 48 * 4).fill(k % 2 ? 10 : 240),
  );
  assert.deepEqual(movingPath(frames, 64, 48, t), []);
});

import { DesignBrain } from "@bluedraft/brain";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNaturalMotion } from "../server/natural-motion.mjs";
import { followHandle } from "../packages/simulation/naturalMotion.ts";
import { slidePath, observeSlide, openingProgress } from "../packages/simulation/videoMotion.ts";
import { motionChange } from "../src/brain/motionPreview.ts";

test("adjacent motion centres distinguish one timed slide from interruptions, pans, or free swinging", () => {
  const curve = (t) => t * t * (3 - 2 * t);
  const samples = Array.from({ length: 37 }, (_, i) => [i / 18, 0.83 - 0.55 * curve(i / 36), 0.35]);
  const fit = observeSlide(samples);
  assert.equal(fit.seconds, 2);
  assert.equal(fit.curve, 1);
  assert(Math.abs(openingProgress(0.3, fit.curve) - curve(0.3)) < 0.0001);
  assert.equal(observeSlide(tracks()), null);
  assert.equal(observeSlide(samples.map(([a, x, y]) => [a, x, y + a / 9])), null);
  assert.equal(observeSlide(samples.filter((_, i) => i < 14 || i > 23)), null);
  assert.equal(observeSlide(samples.map(([a, x, y], i) => [a, i > 26 ? 1 - x : x, y])), null);
  assert.equal(observeSlide(samples.map(([a, x, y]) => [a, x * 0.15, y])), null);
  const frames = Array.from({ length: 68 }, (_, i) =>
    new Uint8ClampedArray(132 * 96 * 4).fill(i % 3 ? 90 : 195),
  );
  assert.deepEqual(slidePath(frames, 132, 96, t.slice(0, 68)), []);
  const m = example();
  Object.assign(m.joints[0], { kind: "slide", axis: [1, 0, 0], range: [-130, 0] });
  const [start, mid, end] = previewValues(
    passiveMechanism(m),
    { ...standards.slide, ...fit },
    { fraction: 1, gesture: false, correction: 0 },
    [0, 1, 2],
  );
  assert(Math.abs(start) < 0.01 && Math.abs(mid + 65) < 0.01 && Math.abs(end + 130) < 0.01);
});
test("the projected handle remains anchored at different zoom levels and reversed ranges", () => {
  for (const k of [0.7, 2, 3]) {
    const arc = [
      { x: 10 * k, y: 100 * k, value: 42 },
      { x: 100 * k, y: 90 * k, value: 0 },
      { x: 190 * k, y: 100 * k, value: -42 },
    ];
    assert(Math.abs(followHandle(arc, 145 * k, 95 * k, 0) + 21) < 0.01);
    assert.equal(followHandle(arc, 310 * k, 90 * k, 0), -42);
  }
  assert.equal(
    followHandle(
      [
        { x: 10, y: 20, value: 0 },
        { x: 11, y: 22, value: 100 },
      ],
      24,
      21,
      0,
    ),
    null,
  );
});
test("short, unambiguous changes offer an immediate preview without intercepting other revisions", () => {
  assert.equal(motionChange("Please make it settle sooner."), "sooner");
  assert.equal(motionChange("Let it swing longer!"), "longer");
  assert.equal(motionChange("Swing less"), "gentler");
  for (const s of [
    "make the swing bigger and red",
    "stop the motor",
    "it must not swing longer",
    "slide open a second door",
  ])
    assert.equal(motionChange(s), null);
});

// A minimal native-rig layout for testing the authority boundary only.
// Native builds and glTF validation are separate from this test.
function bytes(b) {
  const g = {
    asset: { version: "2.0" },
    scenes: [{ nodes: [1] }],
    nodes: [
      { name: "a" },
      { name: "pivot_arc", children: [0], translation: [0, 0.5, 0], rotation: [0, 0, 0, 1] },
    ],
    animations: [{ name: "joint_arc", channels: [{ target: { node: 1, path: "rotation" } }] }],
    buffers: [{ byteLength: 4 }],
    accessors: [],
    bufferViews: [],
  };
  const json = JSON.stringify(g),
    size = Math.ceil(json.length / 4) * 4;
  const data = Buffer.alloc(size + 32, 32);
  [0x46546c67, 2, data.length, size, 0x4e4f534a].forEach((v, i) => data.writeUInt32LE(v, i * 4));
  data.write(json, 20);
  data.writeUInt32LE(4, size + 20);
  data.writeUInt32LE(0x004e4942, size + 24);
  data.writeUInt32LE(b, size + 28);
  return data;
}
test("host binds actual builds across distinct workspaces, rechecks source and branch, preserves existing clips and rejects stale claims", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-motion-authority-"));
  const brain = new DesignBrain(path.join(root, "db"), { modelDir: "off" });
  t.after(() => {
    brain.close();
    fs.rmSync(root, { force: true, recursive: true });
  });
  function model(id) {
    const dir = path.join(root, id);
    fs.mkdirSync(path.join(dir, "refs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "blueprint.json"), JSON.stringify(example()));
    fs.writeFileSync(path.join(dir, "model.glb"), bytes(19));
    fs.writeFileSync(path.join(dir, "refs", "ref_hero.png"), "one");
    fs.writeFileSync(
      path.join(dir, "reference-intent.json"),
      JSON.stringify({ references: [{ file: "ref_hero.png" }] }),
    );
    return { id, dir, glbs: [{ name: "model.glb" }] };
  }
  const projects = { a: model("a"), b: model("b") };
  const who = (id) => ({
    scope: "ws-" + id,
    spaceProject: "space-" + id,
    assetId: id,
    edition: "remake",
    branch: "main",
  });
  let edition = "remake";
  const service = createNaturalMotion({
    brain,
    find: (id) => projects[id],
    assetFor: (key) => ({ id: key }),
    ownerFor: (id) => ({
      ...who(id),
      edition: id === "b" ? edition : "remake",
      generation: brain.partMemory.captureGeneration(who(id)).generation,
    }),
  });
  const request = (projectId, action = "read", extra = {}) => service.act(action, { projectId, ...extra });
  const read = (id) => request(id).motion;
  const after = service.observe(projects.a, tracks());
  assert(after.cycles >= 4);
  assert.match(service.hint("a"), /swing/);
  assert.equal(read("a").basis, "video");
  assert.equal(read("b").basis, "standard");
  const proof = {
    consent: true,
    scope: "personal",
    version: read("a").version,
    correction: 1,
    gesture: -0.57,
  };
  for (const extra of [
    { damping: 0.01 },
    { gesture: 1.4 },
    { correction: 4 },
    { consent: false },
    { version: "old" },
    { scope: "public" },
  ])
    assert.throws(() => request("a", "remember", { ...proof, ...extra }));
  const saved = request("a", "remember", proof).motion;
  assert.throws(() => request("a", "remember", proof));
  assert.equal(read("b").basis, "personal");
  const v = read("b").version;
  const data = request("b", "download", { version: v, gesture: -0.57, correction: 1, consent: true });
  const json = JSON.parse(data.toString("utf8", 20, 20 + data.readUInt32LE(12)));
  assert.deepEqual(
    json.animations.map((a) => a.name),
    ["Free swing", "joint_arc"],
  );
  assert.deepEqual(fs.readFileSync(path.join(root, "b", "model.glb")), bytes(19));
  assert(!JSON.stringify(json).includes("ws-a"));
  edition = "original";
  assert.equal(read("b").basis, "standard");
  edition = "remake";
  const ref = path.join(root, "a", "refs/ref_hero.png");
  fs.writeFileSync(ref, "two");
  assert.equal(read("b").basis, "standard");
  assert.equal(service.hint("a"), null);
  fs.writeFileSync(ref, "one");
  const file = path.join(root, "a", "model.glb");
  fs.writeFileSync(file, bytes(20));
  assert.equal(read("b").basis, "standard");
  fs.writeFileSync(file, bytes(19));
  projects.a.archived = true;
  assert.equal(read("b").basis, "standard");
  projects.a.archived = false;
  brain.partMemory.setEnabled(who("a"), false);
  assert.equal(read("b").basis, "standard");
  assert.equal(read("a"), null);
  brain.partMemory.setEnabled(who("a"), true);
  assert.throws(() => request("a", "forget", { version: saved.version, consent: true }));
  assert.equal(read("b").example.fraction, -0.57);
  request("a", "remove-video", { version: read("a").version, consent: true });
  assert.equal(read("b").basis, "standard");
  assert.throws(() => request("b", "download", { version: v, gesture: 0.5, correction: 1, consent: true }));
});

test("held exposures give one vote per turn, with independent cadence and decay checks", () => {
  // Input is sampled at 18 Hz but the source camera only produces 8 frames/s.
  function camera(mode) {
    return t.map((s) => {
      const time = Math.floor(s * 8) / 8;
      const theta = (2 * Math.PI * time) / 1.18;
      const final = s > 8;
      const amp = 0.17 * Math.exp(-time * 0.04);
      const x =
        (mode === "forced" && final ? 0.2 : amp) *
        Math.cos(mode === "change" && final ? theta * 1.45 : theta);
      return [s, 0.46 + x, mode === "pan" ? 0.53 : 0.53 - x * x];
    });
  }
  const o = observeSwing(camera("free"));
  assert(o && Math.abs(o.period - 1.18) < 0.04);
  assert(Math.abs(o.damping - 0.08) < 0.03 && o.checkError < o.defaultError);
  for (const mode of ["pan", "forced", "change"]) assert.equal(observeSwing(camera(mode)), null);
});
