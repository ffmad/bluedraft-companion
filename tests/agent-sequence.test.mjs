import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import {
  SEQUENCE_EASINGS,
  SEQUENCE_CAMERAS,
  SEQUENCE_LIMITS,
  jointRestValue,
  easeValue,
  validateSequenceSpecs,
  sequenceLines,
  sequenceContext,
  sequenceGuide,
} from "../server/agent-sequence.mjs";

import {
  validateJointSpecs,
  jointLines,
} from "../server/agent-motion.mjs";

import {
  checkSource,
} from "../server/agent-source.mjs";

const BLUEDRAFT_BIN = process.env.BLUEDRAFT_BIN || "bluedraft";
const HELPERS_DIR = path.dirname(path.resolve(BLUEDRAFT_BIN));
const nativeTools = BLUEDRAFT_BIN !== "bluedraft" ? [HELPERS_DIR] : [];
const PATH = [...nativeTools, process.env.PATH || ""].join(path.delimiter);
const haveNative = [BLUEDRAFT_BIN, "sculta"].every(bin => PATH.split(path.delimiter).some(dir => {
  try { fs.accessSync(path.resolve(dir, bin), fs.constants.X_OK); return true; } catch { return false; }
}));

// ---------------------------------------------------------------------------
// Helpers for inspecting real exported glTF/GLB binary animation accessors
// ---------------------------------------------------------------------------
function parseGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.equal(buf.toString("ascii", 0, 4), "glTF", "valid GLB magic");
  const jsonLen = buf.readUInt32LE(12);
  assert.equal(buf.toString("ascii", 16, 20), "JSON", "JSON chunk");
  const doc = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"));
  const binStart = 20 + jsonLen;
  let bin = Buffer.alloc(0);
  if (binStart + 8 <= buf.length) {
    const binLen = buf.readUInt32LE(binStart);
    bin = buf.subarray(binStart + 8, binStart + 8 + binLen);
  }
  return { doc, bin };
}

function readAccessorFloats(doc, bin, accessorIndex) {
  const acc = doc.accessors[accessorIndex];
  const bv = doc.bufferViews[acc.bufferView];
  assert.equal(acc.componentType, 5126, "FLOAT accessor");
  const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[acc.type];
  assert.ok(comps, `supported accessor type ${acc.type}`);
  const offset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const out = new Float32Array(acc.count * comps);
  for (let i = 0; i < out.length; i++) {
    out[i] = bin.readFloatLE(offset + i * 4);
  }
  return { count: acc.count, comps, data: out };
}

function getClipTrack(doc, bin, clipName, jointId, targetPath) {
  const anim = (doc.animations || []).find((a) => a.name === clipName);
  assert.ok(anim, `clip ${clipName} must exist`);
  const pivName = `pivot_${jointId}`;
  const nodeIdx = doc.nodes.findIndex((n) => n.name === pivName);
  assert.ok(nodeIdx >= 0, `node ${pivName} must exist`);
  const chan = anim.channels.find((c) => c.target.node === nodeIdx && c.target.path === targetPath);
  assert.ok(chan, `channel ${clipName}:${pivName}.${targetPath} must exist`);
  const samp = anim.samplers[chan.sampler];
  const times = readAccessorFloats(doc, bin, samp.input).data;
  const values = readAccessorFloats(doc, bin, samp.output);
  return { times, values, nodeIdx };
}

function nearestIndex(times, targetT) {
  let best = 0;
  let bestErr = Infinity;
  for (let i = 0; i < times.length; i++) {
    const err = Math.abs(times[i] - targetT);
    if (err < bestErr) {
      bestErr = err;
      best = i;
    }
  }
  return best;
}

/**
 * Unwrapped signed rotation angle (deg) around a unit axis from a continuous quaternion track.
 * Preserves multi-turn (>180 deg) angles accurately across sampled frames.
 */
function unwrapAnglesAroundAxis(quatData, count, axis) {
  const [ax, ay, az] = axis;
  const len = Math.hypot(ax, ay, az);
  const ux = ax / len;
  const uy = ay / len;
  const uz = az / len;

  const raw = [];
  for (let i = 0; i < count; i++) {
    const qx = quatData[i * 4];
    const qy = quatData[i * 4 + 1];
    const qz = quatData[i * 4 + 2];
    const qw = quatData[i * 4 + 3];
    const proj = qx * ux + qy * uy + qz * uz;
    const rad = 2 * Math.atan2(proj, qw);
    raw.push((rad * 180) / Math.PI);
  }
  const unwrapped = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    let delta = raw[i] - raw[i - 1];
    while (delta > 180) delta -= 360;
    while (delta < -180) delta += 360;
    unwrapped.push(unwrapped[i - 1] + delta);
  }
  return unwrapped;
}

function runNativeBuild(workDir, tomlText, scultaText) {
  fs.writeFileSync(path.join(workDir, "root.bp.toml"), tomlText, "utf8");
  fs.writeFileSync(path.join(workDir, "root.sculta"), scultaText, "utf8");
  const env = {
    ...process.env,
    PATH,
  };
  const stdout = execFileSync(
    BLUEDRAFT_BIN,
    ["build", "root.bp.toml", "--native-only", "--strict", "--skip-bake", "--skip-dfm", "--json"],
    { cwd: workDir, env, encoding: "utf8", timeout: 60000 },
  );
  const glbPath = fs.existsSync(path.join(workDir, "root_animated.glb"))
    ? path.join(workDir, "root_animated.glb")
    : path.join(workDir, "output", "root_animated.glb");
  const bpPath = fs.existsSync(path.join(workDir, "blueprint.json"))
    ? path.join(workDir, "blueprint.json")
    : path.join(workDir, "output", "blueprint.json");
  const geoPath = fs.existsSync(path.join(workDir, "verify_geo.json"))
    ? path.join(workDir, "verify_geo.json")
    : path.join(workDir, "output", "verify_geo.json");
  assert.ok(fs.existsSync(glbPath), `root_animated.glb produced in ${workDir}`);
  assert.ok(fs.existsSync(bpPath), `blueprint.json produced in ${workDir}`);
  assert.ok(fs.existsSync(geoPath), `verify_geo.json produced in ${workDir}`);
  return {
    stdout,
    glb: parseGlb(glbPath),
    blueprint: JSON.parse(fs.readFileSync(bpPath, "utf8")),
    verifyGeo: JSON.parse(fs.readFileSync(geoPath, "utf8")),
  };
}

// ---------------------------------------------------------------------------
// 1. Unit tests: validation, bounds, security, units, overlap, continuity
// ---------------------------------------------------------------------------
const SAMPLE_JOINTS = validateJointSpecs(
  [
    { id: "lid_hinge", kind: "hinge", parts: ["lid"], pivot: [0, 24, -35], axis: [-1, 0, 0], range: [0, 95] },
    { id: "inner_tray", kind: "slide", parts: ["tray"], pivot: [0, 15, 0], axis: [0, 1, 0], range: [0, 35] },
    { id: "head_pan", kind: "oscillate", parts: ["mast"], pivot: [0, 16, 0], axis: [0, 1, 0], range: [-35, 35], freq_hz: 0.5 },
    { id: "head_tilt", kind: "hinge", parts: ["head"], parent_joint: "head_pan", pivot: [0, 68, 0], axis: [1, 0, 0], range: [-25, 40] },
    { id: "rotor_spin", kind: "spin", parts: ["rotor"], parent_joint: "head_tilt", pivot: [0, 77, 16], axis: [0, 0, 1], range: [0, 720] },
    { id: "sync_dial", kind: "spin", parts: ["dial"], pivot: [52, 7, 0], axis: [0, 1, 0], range: [-70, 70], driven_by: { driver: "head_tilt", ratio: 1.5, mode: "gear" } },
    { id: "chrono_hand", kind: "spin", parts: ["hand"], pivot: [0, 5, 0], axis: [0, 1, 0], range: [0, 360], driven_by: { driver: "lid_hinge", ratio: 1, mode: "trigger_start" } },
  ],
  new Set(["lid", "tray", "mast", "head", "rotor", "dial", "hand"]),
);

test("validates ordered + overlapping multi-joint and nested sequences and normalizes defaults", () => {
  const out = validateSequenceSpecs(
    [
      {
        id: "open_and_lift",
        camera: "hero",
        loop: false,
        steps: [
          { joint: "lid_hinge", start_s: 0, duration_s: 1.2, to: 95 },
          { joint: "inner_tray", start_s: 0.7, duration_s: 1.1, to: 35, easing: "snap" },
          { joint: "inner_tray", start_s: 2.0, duration_s: 0.9, to: 0 },
          { joint: "lid_hinge", start_s: 2.3, duration_s: 1.0, to: 0, easing: "smooth" },
        ],
      },
      {
        id: "nested_sweep",
        label: "Sweep mast while tilting head",
        description: "Parent pan overlaps child tilt and grandchild spin.",
        duration_s: 4.0,
        loop: true,
        steps: [
          { joint: "rotor_spin", start_s: 0, duration_s: 4.0, from: 0, to: 720, easing: "linear" },
          { joint: "head_pan", start_s: 0.4, duration_s: 3.0 },
          { joint: "head_tilt", start_s: 0.2, duration_s: 1.2, to: 30, easing: "spring" },
          { joint: "head_tilt", start_s: 1.8, duration_s: 1.2, to: -20 },
          { joint: "head_tilt", start_s: 3.1, duration_s: 0.8, to: 0 },
        ],
      },
    ],
    SAMPLE_JOINTS,
  );

  assert.equal(out.length, 2);
  assert.equal(out[0].label, "Open and lift");
  assert.equal(out[0].duration_s, 3.3);
  assert.deepEqual(out[0].steps[0], {
    joint: "lid_hinge",
    start_s: 0,
    duration_s: 1.2,
    from: 0,
    to: 95,
    easing: "smooth",
  });
  // Step 2 on inner_tray omitted `from` and automatically carried 35 -> 0
  assert.equal(out[0].steps[2].from, 35);
  assert.equal(out[0].steps[2].to, 0);
  // Oscillate step omits from/to/easing honestly
  const panStep = out[1].steps.find((s) => s.joint === "head_pan");
  assert.deepEqual(panStep, { joint: "head_pan", start_s: 0.4, duration_s: 3 });
  // Bipolar head_tilt starts from canonical rest = 0 and carries 30 -> -20 -> 0
  const tiltSteps = out[1].steps.filter((s) => s.joint === "head_tilt");
  assert.deepEqual(
    tiltSteps.map((s) => [s.from, s.to]),
    [
      [0, 30],
      [30, -20],
      [-20, 0],
    ],
  );
});

test("allows reverse/close sequence starting at start_s=0 from non-rest in-range value and pulse return continuity", () => {
  const out = validateSequenceSpecs(
    [
      {
        id: "close_from_open",
        steps: [
          { joint: "lid_hinge", start_s: 0, duration_s: 1.0, from: 90, to: 0, easing: "smooth" },
        ],
      },
      {
        id: "double_pulse",
        steps: [
          { joint: "inner_tray", start_s: 0.2, duration_s: 0.8, from: 0, to: 20, easing: "pulse" },
          { joint: "inner_tray", start_s: 1.2, duration_s: 0.8, from: 0, to: 30, easing: "smooth" },
        ],
      },
    ],
    SAMPLE_JOINTS,
  );
  assert.equal(out[0].steps[0].from, 90);
  assert.equal(out[0].steps[0].to, 0);
  assert.equal(out[1].steps[1].from, 0);
});

test("enforces static scope, empty joints, and zero-cap options cleanly", () => {
  assert.deepEqual(validateSequenceSpecs([], [], { motion: "fixed" }), []);
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "open", steps: [{ joint: "lid_hinge", start_s: 0, duration_s: 1, to: 90 }] }],
        SAMPLE_JOINTS,
        { motion: "fixed" },
      ),
    /static/i,
  );
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "open", steps: [{ joint: "lid_hinge", start_s: 0, duration_s: 1, to: 90 }] }],
        SAMPLE_JOINTS,
        { staticOnly: true },
      ),
    /static/i,
  );
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "open", steps: [{ joint: "lid_hinge", start_s: 0, duration_s: 1, to: 90 }] }],
        [],
      ),
    /at least one validated joint/i,
  );
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "open", steps: [{ joint: "lid_hinge", start_s: 0, duration_s: 1, to: 90 }] }],
        SAMPLE_JOINTS,
        { maxSequences: 0 },
      ),
    /0 to 0 sequences/,
  );
});

test("rejects untrusted IDs, prototype keys, TOML/path injection, unknown fields, and time aliases", () => {
  const baseStep = [{ joint: "lid_hinge", start_s: 0, duration_s: 1, to: 80 }];

  for (const badId of ["", "123_seq", "bad-dash", "open\n[[parts]]", "__proto__", "constructor", "open_sequence"]) {
    assert.throws(
      () => validateSequenceSpecs([{ id: badId, steps: baseStep }], SAMPLE_JOINTS),
      /snake_case id/i,
      `reject id ${JSON.stringify(badId)}`,
    );
  }
  assert.throws(
    () =>
      validateSequenceSpecs(
        [
          { id: "Open_Lid", steps: baseStep },
          { id: "open_lid", steps: baseStep },
        ],
        SAMPLE_JOINTS,
      ),
    /Duplicate sequence id/i,
  );
  for (const badLabel of [
    'Open"\n[[constraints]]',
    "Run [[parts]] now",
    "See https://evil.test/x",
    "Path ../secret.bp.toml",
    "Escape \\n slash",
    'Quote "inside" label',
    "Root /etc/passwd",
    "a".repeat(SEQUENCE_LIMITS.maxLabelChars + 1),
  ]) {
    assert.throws(
      () => validateSequenceSpecs([{ id: "demo", label: badLabel, steps: baseStep }], SAMPLE_JOINTS),
      /disallowed|most 80/i,
      `reject label ${JSON.stringify(badLabel)}`,
    );
  }
  assert.throws(
    () => validateSequenceSpecs([{ id: "demo", extra: 1, steps: baseStep }], SAMPLE_JOINTS),
    /Unsupported sequence field "extra"/,
  );
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "demo", steps: [{ joint: "lid_hinge", start_s: 0, end_s: 1.5, to: 90 }] }],
        SAMPLE_JOINTS,
      ),
    /Use start_s and duration_s \(not "end_s"\)/,
  );
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "demo", steps: [{ joint: "lid_hinge", t_start: 0, duration_s: 1, to: 90 }] }],
        SAMPLE_JOINTS,
      ),
    /not "t_start"/,
  );
  assert.throws(
    () => validateSequenceSpecs([{ id: "demo", camera: "drone", steps: baseStep }], SAMPLE_JOINTS),
    /Unsupported camera "drone"/,
  );
});

test("rejects unknown joints, out-of-range limits, bad easings, overlaps on same joint, mid-clip jumps, zero travel, and faked oscillate/driven_by overrides", () => {
  // Unknown joint
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "demo", steps: [{ joint: "ghost_hinge", start_s: 0, duration_s: 1, to: 45 }] }],
        SAMPLE_JOINTS,
      ),
    /Unknown joint "ghost_hinge"/,
  );
  // Out of slide range (mm unit confusion)
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "demo", steps: [{ joint: "inner_tray", start_s: 0, duration_s: 1, to: 90 }] }],
        SAMPLE_JOINTS,
      ),
    /outside joint "inner_tray" range \[0, 35\] \(mm\)/,
  );
  // Out of hinge range
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "demo", steps: [{ joint: "lid_hinge", start_s: 0, duration_s: 1, from: -10, to: 90 }] }],
        SAMPLE_JOINTS,
      ),
    /outside joint "lid_hinge" range \[0, 95\] \(deg\)/,
  );
  // Unsupported easing
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "demo", steps: [{ joint: "lid_hinge", start_s: 0, duration_s: 1, to: 90, easing: "bounce" }] }],
        SAMPLE_JOINTS,
      ),
    /Unsupported easing "bounce"/,
  );
  // Overlapping steps on SAME joint
  assert.throws(
    () =>
      validateSequenceSpecs(
        [
          {
            id: "demo",
            steps: [
              { joint: "lid_hinge", start_s: 0, duration_s: 1.5, to: 90 },
              { joint: "lid_hinge", start_s: 1.0, duration_s: 1.0, from: 90, to: 0 },
            ],
          },
        ],
        SAMPLE_JOINTS,
      ),
    /Overlapping steps on the same joint "lid_hinge"/,
  );
  // Instantaneous mid-timeline jump
  assert.throws(
    () =>
      validateSequenceSpecs(
        [
          {
            id: "demo",
            steps: [{ joint: "lid_hinge", start_s: 1.0, duration_s: 1.0, from: 60, to: 90 }],
          },
        ],
        SAMPLE_JOINTS,
      ),
    /jumps instantaneously from 0 to 60/,
  );
  // Zero travel step
  assert.throws(
    () =>
      validateSequenceSpecs(
        [
          {
            id: "demo",
            steps: [{ joint: "lid_hinge", start_s: 0, duration_s: 1.0, from: 0, to: 0 }],
          },
        ],
        SAMPLE_JOINTS,
      ),
    /zero travel/,
  );
  // Oscillate with faked from/to or easing
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "demo", steps: [{ joint: "head_pan", start_s: 0, duration_s: 2, from: -10, to: 10 }] }],
        SAMPLE_JOINTS,
      ),
    /Oscillate joint "head_pan".*omit "from" and "to"/i,
  );
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "demo", steps: [{ joint: "head_pan", start_s: 0, duration_s: 2, easing: "snap" }] }],
        SAMPLE_JOINTS,
      ),
    /Oscillate joint "head_pan".*omit "easing"/i,
  );
  // Mechanically driven gear follower cannot be overridden, while trigger_start CAN be scripted
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "demo", steps: [{ joint: "sync_dial", start_s: 0, duration_s: 1, to: 45 }] }],
        SAMPLE_JOINTS,
      ),
    /mechanically driven_by "head_tilt" \(gear\)/,
  );
  const triggerOk = validateSequenceSpecs(
    [{ id: "chrono", steps: [{ joint: "chrono_hand", start_s: 0.2, duration_s: 2, from: 0, to: 360, easing: "linear" }] }],
    SAMPLE_JOINTS,
  );
  assert.equal(triggerOk[0].steps[0].joint, "chrono_hand");
  // Out-of-bounds times & step exceeding duration_s
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "demo", duration_s: 1.5, steps: [{ joint: "lid_hinge", start_s: 0.8, duration_s: 1.0, to: 90 }] }],
        SAMPLE_JOINTS,
      ),
    /after sequence duration_s/,
  );
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "demo", duration_s: 15, steps: [{ joint: "lid_hinge", start_s: 0, duration_s: 1, to: 90 }] }],
        SAMPLE_JOINTS,
      ),
    /must be a finite number in \[0.5, 10\]/,
  );
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "demo", steps: [{ joint: "lid_hinge", start_s: -0.1, duration_s: 1, to: 90 }] }],
        SAMPLE_JOINTS,
      ),
    /start_s.*in \[0, 10\]/,
  );
  assert.throws(
    () =>
      validateSequenceSpecs(
        [{ id: "demo", steps: [{ joint: "lid_hinge", start_s: 0, duration_s: 0.01, to: 90 }] }],
        SAMPLE_JOINTS,
      ),
    /duration_s.*in \[0.05, 10\]/,
  );
});

test("sequenceLines lowers slide scaling via dim/scaleFactor, keeps angles unscaled, and passes agent-source checkSource", () => {
  const seqs = validateSequenceSpecs(
    [
      {
        id: "open_and_lift",
        label: "Open lid and lift tray",
        description: "Opens cover, then raises inner tray while lid finishes.",
        camera: "hero",
        duration_s: 3.4,
        loop: false,
        steps: [
          { joint: "lid_hinge", start_s: 0, duration_s: 1.2, to: 95, easing: "smooth" },
          { joint: "inner_tray", start_s: 0.7, duration_s: 1.1, to: 32, easing: "snap" },
          { joint: "head_pan", start_s: 1.0, duration_s: 2.0 },
        ],
      },
    ],
    SAMPLE_JOINTS,
  );

  const linesWithDim = sequenceLines(seqs, SAMPLE_JOINTS, 1.5, (n) => `${n} * S`).join("\n");
  assert.match(linesWithDim, /\[\[sequences\]\]/);
  assert.match(linesWithDim, /id = "open_and_lift"/);
  assert.match(linesWithDim, /from = 0\nto = 95/); // angular hinge stays unscaled
  assert.match(linesWithDim, /from = "0 \* S"\nto = "32 \* S"/); // slide uses dim expression
  assert.doesNotMatch(linesWithDim, /joint = "head_pan"[\s\S]*?(?:from|to|easing)\s*=/); // oscillate omits from/to/easing

  const linesNumeric = sequenceLines(seqs, SAMPLE_JOINTS, 1.5).join("\n");
  assert.match(linesNumeric, /from = 0\nto = 48/); // 32 * 1.5 = 48

  // design-plan.mjs style dim() returning number 0 for zero and expression string for non-zero, plus Map joints input
  const jointMap = new Map(SAMPLE_JOINTS.map((j) => [j.id, j]));
  const designPlanDim = (v) => (v === 0 ? 0 : `W * ${v} / 120`);
  const fromMap = validateSequenceSpecs(
    [
      {
        id: "lift_tray",
        label: "Open/close tray (32 mm) & lid",
        steps: [
          { joint: "inner_tray", start_s: 1.5, duration_s: 0.8, to: 0 }, // intentionally unsorted order
          { joint: "inner_tray", start_s: 0.0, duration_s: 1.0, to: 32 },
        ],
      },
    ],
    jointMap,
  );
  assert.equal(fromMap[0].steps[0].start_s, 0);
  assert.equal(fromMap[0].steps[1].start_s, 1.5);
  assert.equal(fromMap[0].steps[1].from, 32);
  const dpLines = sequenceLines(fromMap, jointMap, 1.0, designPlanDim).join("\n");
  assert.match(dpLines, /from = 0\nto = "W \* 32 \/ 120"/);
  assert.match(dpLines, /from = "W \* 32 \/ 120"\nto = 0/);

  // Confirm lowered TOML passes frozen-0948 agent-source checkSource security gate
  const fullToml = ['[meta]', 'name = "Test"', 'units = "mm"', linesWithDim, dpLines].join("\n");
  assert.doesNotThrow(() => checkSource("root.bp.toml", fullToml));
});

test("rejects non-finite numbers, non-arrays, oversized total steps, and invalid scaleFactor", () => {
  assert.throws(() => validateSequenceSpecs("not-an-array", SAMPLE_JOINTS), /must be an array/);
  for (const badNum of [NaN, Infinity, -Infinity, "1.0", null]) {
    assert.throws(
      () =>
        validateSequenceSpecs(
          [{ id: "demo", steps: [{ joint: "lid_hinge", start_s: badNum, duration_s: 1, to: 90 }] }],
          SAMPLE_JOINTS,
        ),
      /start_s/,
    );
    assert.throws(
      () =>
        validateSequenceSpecs(
          [{ id: "demo", steps: [{ joint: "lid_hinge", start_s: 0, duration_s: 1, to: badNum }] }],
          SAMPLE_JOINTS,
        ),
      /outside joint/,
    );
  }
  assert.throws(
    () =>
      validateSequenceSpecs(
        [
          { id: "s1", steps: [{ joint: "lid_hinge", start_s: 0, duration_s: 1, to: 90 }, { joint: "inner_tray", start_s: 0, duration_s: 1, to: 20 }] },
          { id: "s2", steps: [{ joint: "lid_hinge", start_s: 0, duration_s: 1, to: 90 }] },
        ],
        SAMPLE_JOINTS,
        { maxTotalSteps: 2 },
      ),
    /Total sequence steps.*exceed 2/,
  );
  assert.throws(() => sequenceLines([{ id: "s1", label: "S1", duration_s: 1, steps: [] }], SAMPLE_JOINTS, 0), /scaleFactor/);
  assert.throws(() => sequenceLines([{ id: "s1", label: "S1", duration_s: 1, steps: [] }], SAMPLE_JOINTS, NaN), /scaleFactor/);
});

test("sequenceContext respects static scope, avoids unrequested defaults, and keeps prompt overhead compact", () => {
  // Static scope -> never requested
  const fixed = sequenceContext({
    idea: "A hinged box that opens its lid and then raises an inner tray",
    scope: { motion: "fixed" },
  });
  assert.equal(fixed.requested, false);

  // Static / single-motion requests -> no unrequested default sequence guidance
  const staticOnly = sequenceContext({ idea: "A ceramic mug on a coaster", scope: {} });
  assert.equal(staticOnly.requested, false);

  const singleHinge = sequenceContext({
    idea: "A simple hinged storage box",
    scope: { motion: "movable", movingParts: "hinged lid" },
  });
  assert.equal(singleHinge.requested, false);

  // Multi-step / overlapping natural prompt -> requested, compact JSON
  const multi = sequenceContext({
    idea: "Desktop organizer box that opens the lid and raises the inner tray",
    scope: { motion: "movable" },
  });
  assert.equal(multi.requested, true);
  assert.deepEqual(Object.keys(multi.examples), ["ordered_overlap"]);
  const multiChars = JSON.stringify(multi).length;
  assert.ok(multiChars < 1600, `single-example sequenceContext should stay < 1600 chars, got ${multiChars}`);

  // Nested articulated prompt -> includes both compact examples and stays lean
  const nested = sequenceContext({
    idea: "Articulated desk lamp whose arm sweeps while the head tilts",
    scope: { motion: "movable" },
  });
  assert.equal(nested.requested, true);
  assert.deepEqual(Object.keys(nested.examples), ["ordered_overlap", "nested_chain"]);
  const nestedChars = JSON.stringify(nested).length;
  assert.ok(nestedChars < 2100, `two-example sequenceContext should stay < 2100 chars, got ${nestedChars}`);

  // Guide topics & error handling
  const overview = sequenceGuide("overview");
  assert.equal(Object.keys(overview.examples).length, 2);
  assert.deepEqual(SEQUENCE_EASINGS, ["smooth", "linear", "snap", "spring", "pulse"]);
  assert.equal(SEQUENCE_CAMERAS.includes("hero"), true);
  assert.equal(sequenceGuide("spring").easing, "spring");
  assert.equal(sequenceGuide("nested").id, "nested");
  assert.equal(sequenceGuide("overlap").id, "overlap");
  assert.equal(sequenceGuide("examples").id, "examples");
  assert.throws(() => sequenceGuide("nonexistent"), /Unknown sequence guide topic/);

  // Math parity sanity
  assert.equal(jointRestValue({ kind: "hinge", range: [-25, 40] }), 0);
  assert.equal(jointRestValue({ kind: "oscillate", range: [-35, 35] }), 0);
  assert.equal(jointRestValue({ kind: "hinge", range: [10, 90] }), 10);
  assert.ok(easeValue("spring", 0.22) > 1.12, "spring overshoots target");
  assert.equal(easeValue("pulse", 0.5), 1);
  assert.equal(easeValue("pulse", 1.0), 0);
});

// ---------------------------------------------------------------------------
// 2. Real offline native BlueDraft CLI builds — TWO materially different
//    non-weapon assemblies held out of tuning, verifying actual GLB buffers!
// ---------------------------------------------------------------------------
test("OFFLINE CLI Example 1 (held-out): Flip-top desk caddy with overlapping hinge + S=1.5 scaled slide tray + snap/pulse clip", { skip: !haveNative && "Requires local bluedraft and sculta" }, () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-seq-caddy-"));
  try {
    const scaleFactor = 1.5;
    const dim = (n) => `${Number(n.toFixed(6))} * S`;
    const partIds = new Set(["base_body", "inner_tray", "flip_lid"]);

    const joints = validateJointSpecs(
      [
        {
          id: "lid_hinge",
          kind: "hinge",
          parts: ["flip_lid"],
          pivot: [0, 23.5, -33],
          axis: [-1, 0, 0],
          range: [0, 95],
        },
        {
          id: "tray_lift",
          kind: "slide",
          parts: ["inner_tray"],
          pivot: [0, 15.5, 2],
          axis: [0, 1, 0],
          range: [0, 32],
          obstacles: ["base_body"],
        },
      ],
      partIds,
      { maxEnvelopeSpan: 120 },
    );

    const sequences = validateSequenceSpecs(
      [
        {
          id: "open_and_lift",
          label: "Open lid and lift tray",
          camera: "hero",
          duration_s: 3.4,
          loop: false,
          steps: [
            { joint: "lid_hinge", start_s: 0.0, duration_s: 1.2, from: 0, to: 95, easing: "smooth" },
            { joint: "tray_lift", start_s: 0.7, duration_s: 1.0, from: 0, to: 32, easing: "smooth" },
            { joint: "tray_lift", start_s: 2.0, duration_s: 0.8, to: 0, easing: "smooth" },
            { joint: "lid_hinge", start_s: 2.3, duration_s: 1.0, to: 0, easing: "smooth" },
          ],
        },
        {
          id: "quick_peek",
          label: "Snap lid and pulse tray",
          camera: "front",
          duration_s: 2.6,
          loop: false,
          steps: [
            { joint: "lid_hinge", start_s: 0.0, duration_s: 0.8, from: 0, to: 80, easing: "snap" },
            { joint: "tray_lift", start_s: 0.6, duration_s: 1.0, from: 0, to: 20, easing: "pulse" },
            { joint: "lid_hinge", start_s: 1.7, duration_s: 0.8, to: 0, easing: "smooth" },
          ],
        },
      ],
      joints,
    );

    const sculta = [
      'units("mm")',
      'base_body = box(100, 70, 10) | move(0, 0, 5) | smooth(36) | unwrap(angle=45, margin=0.01) | mat("base_body", color=(0.35, 0.37, 0.40), metallic=0.1, roughness=0.55)',
      'inner_tray = box(60, 40, 7) | move(0, -2, 15.5) | smooth(36) | unwrap(angle=45, margin=0.01) | mat("inner_tray", color=(0.55, 0.45, 0.35), metallic=0.1, roughness=0.6)',
      'flip_lid = box(96, 66, 5) | move(0, 0, 23.5) | smooth(36) | unwrap(angle=45, margin=0.01) | mat("flip_lid", color=(0.28, 0.42, 0.56), metallic=0.1, roughness=0.5)',
      `_bd_scale = ${scaleFactor} # @bluedraft S`,
      "base_body = base_body | scale(_bd_scale, _bd_scale, _bd_scale)",
      "inner_tray = inner_tray | scale(_bd_scale, _bd_scale, _bd_scale)",
      "flip_lid = flip_lid | scale(_bd_scale, _bd_scale, _bd_scale)",
    ].join("\n") + "\n";

    const bp = [
      "[meta]",
      'name = "Desk Caddy"',
      'category = "design"',
      'units = "mm"',
      "[envelope]",
      'width = "100 * S"',
      'height = "26 * S"',
      'depth = "70 * S"',
      "[vars]",
      `S = ${scaleFactor}`,
      "[build]",
      'root_sculta = "root.sculta"',
      "[[parts]]",
      'id = "base_body"',
      'label = "Base"',
      'layer = "base_body"',
      'role = "structure"',
      'shape = "box"',
      'material_class = "matte_polymer"',
      'mesh_patterns = ["base_body"]',
      'pos = ["0 * S", "5 * S", "0 * S"]',
      'size = ["100 * S", "10 * S", "70 * S"]',
      "[[parts]]",
      'id = "inner_tray"',
      'label = "Inner tray"',
      'layer = "inner_tray"',
      'role = "structure"',
      'shape = "box"',
      'material_class = "matte_polymer"',
      'mesh_patterns = ["inner_tray"]',
      'pos = ["0 * S", "15.5 * S", "2 * S"]',
      'size = ["60 * S", "7 * S", "40 * S"]',
      "[[parts]]",
      'id = "flip_lid"',
      'label = "Flip lid"',
      'layer = "flip_lid"',
      'role = "shell_lid"',
      'shape = "box"',
      'material_class = "matte_polymer"',
      'mesh_patterns = ["flip_lid"]',
      'pos = ["0 * S", "23.5 * S", "0 * S"]',
      'size = ["96 * S", "5 * S", "66 * S"]',
      "[[constraints]]",
      'kind = "grounded"',
      'part = "base_body"',
      ...jointLines(joints, scaleFactor, dim),
      ...sequenceLines(sequences, joints, scaleFactor, dim),
    ].join("\n") + "\n";

    assert.doesNotThrow(() => checkSource("root.bp.toml", bp));
    const { glb, blueprint, verifyGeo } = runNativeBuild(workDir, bp, sculta);

    // 1. Strict verify_geo (including §5b composed sequence collision check) must pass
    assert.equal(verifyGeo.passed, true, `verify_geo failed: ${JSON.stringify(verifyGeo.defects)}`);

    // 2. Solved blueprint.json must scale slide endpoints by S=1.5 (32 -> 48) and leave hinge degrees unscaled (95)
    assert.equal(blueprint.sequences.length, 2);
    const openSeq = blueprint.sequences.find((s) => s.id === "open_and_lift");
    assert.ok(openSeq);
    assert.equal(openSeq.steps[0].to, 95);
    assert.equal(openSeq.steps[1].to, 48);

    // 3. Exported GLB clips must contain both seq_* clips and skip synthetic open_sequence
    const clipNames = (glb.doc.animations || []).map((a) => a.name);
    assert.ok(clipNames.includes("seq_open_and_lift"), `missing seq_open_and_lift in ${clipNames}`);
    assert.ok(clipNames.includes("seq_quick_peek"), `missing seq_quick_peek in ${clipNames}`);
    assert.ok(!clipNames.includes("open_sequence"), "legacy open_sequence should be suppressed");

    // 4. Inspect actual binary float timestamps & transforms for seq_open_and_lift
    const lidTrack = getClipTrack(glb.doc, glb.bin, "seq_open_and_lift", "lid_hinge", "rotation");
    const trayTrack = getClipTrack(glb.doc, glb.bin, "seq_open_and_lift", "tray_lift", "translation");

    assert.equal(lidTrack.times.length, Math.ceil(3.4 * 24), "24 fps frame count");
    assert.ok(Math.abs(lidTrack.times[0]) < 1e-5, "starts at 0s");
    assert.ok(Math.abs(lidTrack.times[lidTrack.times.length - 1] - 3.4) < 1e-4, "ends at 3.4s");
    for (let i = 1; i < lidTrack.times.length; i++) {
      assert.ok(lidTrack.times[i] > lidTrack.times[i - 1], "strictly increasing timestamps");
    }

    const lidAngles = unwrapAnglesAroundAxis(lidTrack.values.data, lidTrack.values.count, [-1, 0, 0]);
    const trayY0 = trayTrack.values.data[1]; // base Y translation in meters
    const trayDyMm = (idx) => (trayTrack.values.data[idx * 3 + 1] - trayY0) * 1000;

    // Start pose (t = 0)
    assert.ok(Math.abs(lidAngles[0]) < 0.2, `start lid angle ~0, got ${lidAngles[0]}`);
    assert.ok(Math.abs(trayDyMm(0)) < 0.2, `start tray dy ~0mm, got ${trayDyMm(0)}`);

    // Overlap window (t = 0.95s): BOTH lid and tray actively in motion
    const iOverlap = nearestIndex(lidTrack.times, 0.95);
    assert.ok(lidAngles[iOverlap] > 70 && lidAngles[iOverlap] < 92, `overlap lid angle ${lidAngles[iOverlap]}`);
    assert.ok(trayDyMm(iOverlap) > 3 && trayDyMm(iOverlap) < 25, `overlap tray lift ${trayDyMm(iOverlap)}mm`);

    // Peak hold (t = 1.85s): lid = 95 deg, tray = 48 mm (32 * 1.5 S!)
    const iHold = nearestIndex(lidTrack.times, 1.85);
    assert.ok(Math.abs(lidAngles[iHold] - 95) < 0.5, `hold lid ~95 deg, got ${lidAngles[iHold]}`);
    assert.ok(Math.abs(trayDyMm(iHold) - 48) < 0.5, `hold tray ~48mm (32*1.5), got ${trayDyMm(iHold)}`);

    // Closed end pose (t = 3.4s)
    const iEnd = lidTrack.times.length - 1;
    assert.ok(Math.abs(lidAngles[iEnd]) < 0.2, `end lid ~0 deg, got ${lidAngles[iEnd]}`);
    assert.ok(Math.abs(trayDyMm(iEnd)) < 0.2, `end tray ~0mm, got ${trayDyMm(iEnd)}`);

    // 5. Inspect seq_quick_peek: snap curve (faster than linear at u=0.5) + pulse return (0 -> 30mm -> 0)
    const peekLid = getClipTrack(glb.doc, glb.bin, "seq_quick_peek", "lid_hinge", "rotation");
    const peekTray = getClipTrack(glb.doc, glb.bin, "seq_quick_peek", "tray_lift", "translation");
    const peekLidAngles = unwrapAnglesAroundAxis(peekLid.values.data, peekLid.values.count, [-1, 0, 0]);
    const peekTrayY0 = peekTray.values.data[1];
    const peekTrayDyMm = (idx) => (peekTray.values.data[idx * 3 + 1] - peekTrayY0) * 1000;

    // At t = 0.4s (u = 0.5 of snap 0..0.8s): snap(0.5) = 0.875 -> 70 deg (well above linear 40 deg)
    const iSnapMid = nearestIndex(peekLid.times, 0.4);
    assert.ok(Math.abs(peekLidAngles[iSnapMid] - 70) < 3.0, `snap midpoint ~70 deg, got ${peekLidAngles[iSnapMid]}`);

    // Pulse tray (0.6..1.6s, peak at 1.1s = 20 * 1.5 = 30mm, back to 0mm at 1.7s)
    const iPulsePeak = nearestIndex(peekTray.times, 1.1);
    const iPulseAfter = nearestIndex(peekTray.times, 1.75);
    assert.ok(Math.abs(peekTrayDyMm(iPulsePeak) - 30) < 1.0, `pulse peak ~30mm, got ${peekTrayDyMm(iPulsePeak)}`);
    assert.ok(Math.abs(peekTrayDyMm(iPulseAfter)) < 0.2, `pulse returned to 0mm, got ${peekTrayDyMm(iPulseAfter)}`);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("OFFLINE CLI Example 2 (held-out): Articulated tabletop fan-stand with 3-level parent_joint chain, oscillate, linear spin, spring tilt, and driven_by gear", { skip: !haveNative && "Requires local bluedraft and sculta" }, () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-seq-fan-"));
  try {
    const scaleFactor = 1.0;
    const dim = (n) => `${Number(n.toFixed(6))} * S`;
    const partIds = new Set(["pedestal", "mast_arm", "head_yoke", "rotor_hub", "indicator_disc"]);

    const joints = validateJointSpecs(
      [
        {
          id: "base_pan",
          kind: "oscillate",
          parts: ["mast_arm"],
          pivot: [0, 16, 0],
          axis: [0, 1, 0],
          range: [-35, 35],
          freq_hz: 0.5,
        },
        {
          id: "head_tilt",
          kind: "hinge",
          parts: ["head_yoke"],
          parent_joint: "base_pan",
          pivot: [0, 84, 0],
          axis: [1, 0, 0],
          range: [-25, 40],
        },
        {
          id: "rotor_spin",
          kind: "spin",
          parts: ["rotor_hub"],
          parent_joint: "head_tilt",
          pivot: [0, 84, 18],
          axis: [0, 0, 1],
          range: [0, 720],
          motion_profile: "continuous",
        },
        {
          id: "sync_dial",
          kind: "spin",
          parts: ["indicator_disc"],
          pivot: [54, 7, 0],
          axis: [0, 1, 0],
          range: [-70, 70],
          driven_by: { driver: "head_tilt", ratio: 1.5, mode: "gear" },
        },
      ],
      partIds,
      { maxEnvelopeSpan: 150 },
    );

    const sequences = validateSequenceSpecs(
      [
        {
          id: "sweep_and_spin",
          label: "Oscillate mast while tilting head and spinning rotor",
          camera: "front",
          duration_s: 4.0,
          loop: true,
          steps: [
            { joint: "rotor_spin", start_s: 0.0, duration_s: 4.0, from: 0, to: 720, easing: "linear" },
            { joint: "base_pan", start_s: 0.4, duration_s: 3.2 },
            { joint: "head_tilt", start_s: 0.2, duration_s: 1.2, to: 30, easing: "spring" },
            { joint: "head_tilt", start_s: 2.0, duration_s: 1.2, to: -20, easing: "smooth" },
            { joint: "head_tilt", start_s: 3.3, duration_s: 0.6, to: 0, easing: "smooth" },
          ],
        },
      ],
      joints,
    );

    const sculta = [
      'units("mm")',
      'pedestal = cyl(36, 14, segs=48) | move(0, 0, 7) | smooth(36) | unwrap(angle=15, margin=0.01) | mat("pedestal", color=(0.30, 0.32, 0.36), metallic=0.05, roughness=0.55)',
      'mast_arm = cyl(8, 42, segs=32) | move(0, 0, 37) | smooth(36) | unwrap(angle=15, margin=0.01) | mat("mast_arm", color=(0.45, 0.47, 0.50), metallic=0.6, roughness=0.35)',
      'head_yoke = box(24, 18, 18) | move(0, 0, 84) | smooth(36) | unwrap(angle=45, margin=0.01) | mat("head_yoke", color=(0.25, 0.38, 0.52), metallic=0.05, roughness=0.55)',
      'rotor_hub = box(20, 6, 6) | move(0, -18, 84) | smooth(36) | unwrap(angle=45, margin=0.01) | mat("rotor_hub", color=(0.72, 0.44, 0.22), metallic=0.05, roughness=0.5)',
      'indicator_disc = box(14, 6, 10) | move(54, 0, 7) | smooth(36) | unwrap(angle=45, margin=0.01) | mat("indicator_disc", color=(0.62, 0.58, 0.32), metallic=0.55, roughness=0.4)',
      "_bd_scale = 1 # @bluedraft S",
      "pedestal = pedestal | scale(_bd_scale, _bd_scale, _bd_scale)",
      "mast_arm = mast_arm | scale(_bd_scale, _bd_scale, _bd_scale)",
      "head_yoke = head_yoke | scale(_bd_scale, _bd_scale, _bd_scale)",
      "rotor_hub = rotor_hub | scale(_bd_scale, _bd_scale, _bd_scale)",
      "indicator_disc = indicator_disc | scale(_bd_scale, _bd_scale, _bd_scale)",
    ].join("\n") + "\n";

    const bp = [
      "[meta]",
      'name = "Studio Fan Stand"',
      'category = "design"',
      'units = "mm"',
      "[envelope]",
      'width = "122 * S"',
      'height = "93 * S"',
      'depth = "72 * S"',
      "[vars]",
      "S = 1",
      "[build]",
      'root_sculta = "root.sculta"',
      "[[parts]]",
      'id = "pedestal"',
      'label = "Pedestal"',
      'layer = "pedestal"',
      'role = "structure"',
      'shape = "cylinder"',
      'material_class = "matte_polymer"',
      'mesh_patterns = ["pedestal"]',
      'pos = ["0 * S", "7 * S", "0 * S"]',
      'size = ["72 * S", "14 * S", "72 * S"]',
      "[[parts]]",
      'id = "mast_arm"',
      'label = "Mast"',
      'layer = "mast_arm"',
      'role = "structure"',
      'shape = "cylinder"',
      'material_class = "anodized_metal"',
      'mesh_patterns = ["mast_arm"]',
      'pos = ["0 * S", "37 * S", "0 * S"]',
      'size = ["16 * S", "42 * S", "16 * S"]',
      "[[parts]]",
      'id = "head_yoke"',
      'label = "Head yoke"',
      'layer = "head_yoke"',
      'role = "structure"',
      'shape = "box"',
      'material_class = "matte_polymer"',
      'mesh_patterns = ["head_yoke"]',
      'pos = ["0 * S", "84 * S", "0 * S"]',
      'size = ["24 * S", "18 * S", "18 * S"]',
      "[[parts]]",
      'id = "rotor_hub"',
      'label = "Rotor"',
      'layer = "rotor_hub"',
      'role = "structure"',
      'shape = "box"',
      'material_class = "matte_polymer"',
      'mesh_patterns = ["rotor_hub"]',
      'pos = ["0 * S", "84 * S", "18 * S"]',
      'size = ["20 * S", "6 * S", "6 * S"]',
      "[[parts]]",
      'id = "indicator_disc"',
      'label = "Indicator dial"',
      'layer = "indicator_disc"',
      'role = "structure"',
      'shape = "box"',
      'material_class = "anodized_metal"',
      'mesh_patterns = ["indicator_disc"]',
      'pos = ["54 * S", "7 * S", "0 * S"]',
      'size = ["14 * S", "10 * S", "6 * S"]',
      "[[constraints]]",
      'kind = "grounded"',
      'part = "pedestal"',
      ...jointLines(joints, scaleFactor, dim),
      ...sequenceLines(sequences, joints, scaleFactor, dim),
    ].join("\n") + "\n";

    assert.doesNotThrow(() => checkSource("root.bp.toml", bp));
    const { glb, blueprint, verifyGeo } = runNativeBuild(workDir, bp, sculta);

    // 1. Strict verify_geo passes across full 3-level nested hierarchy + spring overshoot + oscillation
    assert.equal(verifyGeo.passed, true, `verify_geo failed: ${JSON.stringify(verifyGeo.defects)}`);
    assert.equal(blueprint.sequences.length, 1);
    assert.equal(blueprint.sequences[0].loop, true);

    // 2. Verify actual nested glTF pivot parenting: pivot_base_pan -> pivot_head_tilt -> pivot_rotor_spin
    const panIdx = glb.doc.nodes.findIndex((n) => n.name === "pivot_base_pan");
    const tiltIdx = glb.doc.nodes.findIndex((n) => n.name === "pivot_head_tilt");
    const rotorIdx = glb.doc.nodes.findIndex((n) => n.name === "pivot_rotor_spin");
    assert.ok(panIdx >= 0 && tiltIdx >= 0 && rotorIdx >= 0, "all 3 nested pivots exist");
    assert.ok((glb.doc.nodes[panIdx].children || []).includes(tiltIdx), "pivot_head_tilt parented to pivot_base_pan");
    assert.ok((glb.doc.nodes[tiltIdx].children || []).includes(rotorIdx), "pivot_rotor_spin parented to pivot_head_tilt");

    // 3. Inspect actual GLB binary animation tracks in seq_sweep_and_spin
    const panTrack = getClipTrack(glb.doc, glb.bin, "seq_sweep_and_spin", "base_pan", "rotation");
    const tiltTrack = getClipTrack(glb.doc, glb.bin, "seq_sweep_and_spin", "head_tilt", "rotation");
    const rotorTrack = getClipTrack(glb.doc, glb.bin, "seq_sweep_and_spin", "rotor_spin", "rotation");
    const dialTrack = getClipTrack(glb.doc, glb.bin, "seq_sweep_and_spin", "sync_dial", "rotation");

    assert.equal(panTrack.times.length, 96, "4.0s at 24 fps -> 96 frames");
    assert.ok(Math.abs(panTrack.times[0]) < 1e-5);
    assert.ok(Math.abs(panTrack.times[panTrack.times.length - 1] - 4.0) < 1e-4);

    const panAngles = unwrapAnglesAroundAxis(panTrack.values.data, panTrack.values.count, [0, 1, 0]);
    const tiltAngles = unwrapAnglesAroundAxis(tiltTrack.values.data, tiltTrack.values.count, [1, 0, 0]);
    const rotorAngles = unwrapAnglesAroundAxis(rotorTrack.values.data, rotorTrack.values.count, [0, 0, 1]);
    const dialAngles = unwrapAnglesAroundAxis(dialTrack.values.data, dialTrack.values.count, [0, 1, 0]);

    // Oscillate base_pan: rest=0 before 0.4s, +35° at 0.9s, -35° at 1.9s, rest=0 at 3.9s
    assert.ok(Math.abs(panAngles[nearestIndex(panTrack.times, 0.2)]) < 0.2, "pan at rest before 0.4s");
    assert.ok(Math.abs(panAngles[nearestIndex(panTrack.times, 0.9)] - 35) < 2.0, `pan +35° peak, got ${panAngles[nearestIndex(panTrack.times, 0.9)]}`);
    assert.ok(Math.abs(panAngles[nearestIndex(panTrack.times, 1.9)] + 35) < 2.0, `pan -35° trough, got ${panAngles[nearestIndex(panTrack.times, 1.9)]}`);
    assert.ok(Math.abs(panAngles[nearestIndex(panTrack.times, 3.85)]) < 0.2, "pan returned to rest after 3.6s");

    // Spring head_tilt: overshoots past 30° near t = 0.2 + 0.22*1.2 = 0.464s, settles at 30°, then -20°, then 0°
    const iSpringPeak = nearestIndex(tiltTrack.times, 0.464);
    assert.ok(tiltAngles[iSpringPeak] > 32.5, `spring overshoot >32.5°, got ${tiltAngles[iSpringPeak]}`);
    assert.ok(Math.abs(tiltAngles[nearestIndex(tiltTrack.times, 1.7)] - 30) < 0.5, `tilt settled at 30°, got ${tiltAngles[nearestIndex(tiltTrack.times, 1.7)]}`);
    assert.ok(Math.abs(tiltAngles[nearestIndex(tiltTrack.times, 3.25)] + 20) < 0.5, `tilt at -20°, got ${tiltAngles[nearestIndex(tiltTrack.times, 3.25)]}`);
    assert.ok(Math.abs(tiltAngles[tiltTrack.times.length - 1]) < 0.2, "tilt back at 0°");

    // Continuous linear rotor_spin: 0° -> 180° (1s) -> 360° (2s) -> 720° (4s)
    assert.ok(Math.abs(rotorAngles[0]) < 0.5);
    assert.ok(Math.abs(rotorAngles[nearestIndex(rotorTrack.times, 1.0)] - 180) < 8.0, `rotor 1s ~180°, got ${rotorAngles[nearestIndex(rotorTrack.times, 1.0)]}`);
    assert.ok(Math.abs(rotorAngles[nearestIndex(rotorTrack.times, 2.0)] - 360) < 8.0, `rotor 2s ~360°, got ${rotorAngles[nearestIndex(rotorTrack.times, 2.0)]}`);
    assert.ok(Math.abs(rotorAngles[rotorTrack.times.length - 1] - 720) < 1.0, `rotor 4s ~720°, got ${rotorAngles[rotorTrack.times.length - 1]}`);

    // Mechanically driven sync_dial (NOT in steps!) automatically propagated from head_tilt (ratio 1.5)
    // Note: animate.rs accumulates gear from driver range[0] (-25) -> at tilt=30°, delta = 55 * 1.5 = 82.5° from dial.range[0] (-70°) => +12.5°!
    // Verify the dial track actually moved coherently with head_tilt between t=0 and t=1.7s:
    const dialDelta = dialAngles[nearestIndex(dialTrack.times, 1.7)] - dialAngles[0];
    assert.ok(Math.abs(dialDelta - 45) < 1.0, `driven sync_dial moved +45° (30° * 1.5), got ${dialDelta}`);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("a spring cannot overrun a stop, a pulse cannot disappear and a sampled oscillator cannot alias",()=>{
  const plan=step=>validateSequenceSpecs([{id:"test_move",duration_s:10,steps:[{joint:"lid_hinge",start_s:0,duration_s:1,...step}]}], SAMPLE_JOINTS);
  assert.throws(()=>plan({to:95,easing:"spring"}), /spring.*overshoots/);
  assert.throws(()=>plan({from:90,to:0,easing:"spring"}), /spring.*overshoots/);
  assert.doesNotThrow(()=>plan({from:90,to:22,easing:"spring"}));
  assert.throws(()=>plan({to:60,duration_s:0.05,easing:"pulse"}), /falls between/);
  const fast=SAMPLE_JOINTS.map(j=>j.kind==="oscillate"?{...j,freq_hz:12}:j);
  assert.throws(()=>validateSequenceSpecs([{id:"sweep",duration_s:1,steps:[{joint:"head_pan",start_s:0,duration_s:1}]}],fast), /would alias/);
});
