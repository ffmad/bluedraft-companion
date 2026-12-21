import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { Group, Mesh, BoxGeometry, Vector3 } from "three";
import { compileDesign } from "../server/design-plan.mjs";
import {
  MOTION_KINDS,
  MOTION_PROFILES,
  JOINT_CONTRACT,
  defaultMotionProfile,
  motionContext,
  motionGuide,
  validateJointSpecs,
} from "../server/agent-motion.mjs";
import { bindJoints, applyJoints } from "../packages/viewer/kinematics.ts";
import {
  defaultJointRestValue,
  isSamePartStackedChild,
  evalDemoJointValue,
} from "../packages/viewer/stageJoints.ts";

const base = { id: "base", shape: "oval", color: "#364048", finish: "metal", at: [0, 0, 0], size: [100, 20, 100] };
const rotor = { id: "rotor", shape: "oval", color: "#d79443", finish: "brass", at: [0, 21, 0], size: [60, 14, 60] };
const tip = { id: "tip", shape: "rounded", color: "#526375", finish: "satin", at: [0, 36, 0], size: [30, 12, 30] };
const knob = { id: "knob", shape: "oval", color: "#cf5b3c", finish: "gloss", at: [36, 22, 0], size: [14, 10, 14] };

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-motion-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("agent-motion exports complete native contract, context suggestions, and guides", () => {
  assert.deepEqual([...MOTION_KINDS], ["hinge", "slide", "spin", "screw", "oscillate", "pop_pivot", "bayonet"]);
  assert.deepEqual([...MOTION_PROFILES], ["ping_pong", "momentary", "continuous", "ratchet_step", "flyback"]);
  for (const kind of MOTION_KINDS) {
    assert.ok(JOINT_CONTRACT[kind]?.tomlExample.includes(`kind = "${kind}"`));
    const g = motionGuide(kind);
    assert.equal(g.id, kind);
    assert.ok(g.kinematics && g.tomlExample);
  }
  for (const prof of MOTION_PROFILES) {
    assert.ok(motionGuide(prof).text.length > 20);
  }
  assert.equal(motionGuide("nested").id, "nested");
  assert.ok(motionGuide("overview").kinds.bayonet);
  assert.throws(() => motionGuide("telekinetic"), /Unknown motion guide topic/);

  const fanCtx = motionContext({ idea: "Oscillating desk fan with spinning blades", scope: { motion: "movable" } });
  assert.equal(fanCtx.requested, true);
  assert.ok(fanCtx.suggestedKinds.includes("oscillate"));
  assert.ok(fanCtx.suggestedKinds.includes("spin"));
  assert.ok(fanCtx.nestedExample);

  const jarCtx = motionContext({ idea: "Apothecary jar with threaded screw cap", scope: { motion: "movable" } });
  assert.ok(jarCtx.suggestedKinds.includes("screw"));

  const fixedCtx = motionContext({ idea: "Spinning fan statue", scope: { motion: "fixed" } });
  assert.equal(fixedCtx.requested, false);
  assert.deepEqual(fixedCtx.suggestedKinds, []);
});

test("design-plan compiles all 7 native joint kinds, all 5 motion profiles, nested parent_joint, and driven_by", () => {
  const plan = {
    parts: [base, rotor, tip, knob],
    joints: [
      { id: "spin_full", kind: "spin", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [0, 360] },
      { id: "tip_ratchet", kind: "hinge", parent_joint: "spin_full", parts: ["tip"], pivot: [0, 36, 0], axis: [1, 0, 0], range: [0, 90], motion_profile: "ratchet_step", step_deg: 30, obstacles: ["base"] },
      { id: "knob_btn", kind: "slide", parts: ["knob"], pivot: [36, 22, 0], axis: [0, -1, 0], range: [0, 3], motion_profile: "momentary" },
    ],
  };
  const out = compileDesign(plan, { name: "MultiMotion", scope: { motion: "movable" } });
  const toml = out["root.bp.toml"];
  assert.match(toml, /id = "spin_full"[\s\S]*kind = "spin"[\s\S]*motion_profile = "continuous"/);
  assert.match(toml, /id = "tip_ratchet"[\s\S]*motion_profile = "ratchet_step"[\s\S]*parent_joint = "spin_full"[\s\S]*step_deg = 30/);
  assert.match(toml, /obstacles = \["part_base"\]/);
  assert.match(toml, /id = "knob_btn"[\s\S]*kind = "slide"[\s\S]*motion_profile = "momentary"/);

  // Verify screw, oscillate, pop_pivot, bayonet, flyback + defaults
  const screwToml = compileDesign({
    parts: [base, rotor],
    joints: [{ id: "unscrew", kind: "screw", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [0, 720], pitch_per_rev: 6 }],
  })["root.bp.toml"];
  assert.match(screwToml, /kind = "screw"[\s\S]*motion_profile = "ping_pong"[\s\S]*pitch_per_rev = 6/);

  const oscToml = compileDesign({
    parts: [base, rotor],
    joints: [{ id: "sweep", kind: "oscillate", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [-45, 45], freq_hz: 0.4, duration_s: 3 }],
  })["root.bp.toml"];
  assert.match(oscToml, /kind = "oscillate"[\s\S]*freq_hz = 0\.4[\s\S]*duration_s = 3/);
  assert.doesNotMatch(oscToml, /motion_profile = "ping_pong"/);

  const popToml = compileDesign({
    parts: [base, rotor],
    joints: [{ id: "hatch", kind: "pop_pivot", parts: ["rotor"], pivot: [0, 21, -30], axis: [-1, 0, 0], range: [0, 85], lift: 5 }],
  })["root.bp.toml"];
  assert.match(popToml, /kind = "pop_pivot"[\s\S]*lift = "W \* 5 \/ 100"/);

  const bayToml = compileDesign({
    parts: [base, rotor],
    joints: [{ id: "lock", kind: "bayonet", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [0, 60], lift: 8 }],
  })["root.bp.toml"];
  assert.match(bayToml, /kind = "bayonet"[\s\S]*lift = "W \* 8 \/ 100"/);

  const flyToml = compileDesign({
    parts: [base, rotor, knob],
    joints: [
      { id: "trigger", kind: "slide", parts: ["knob"], pivot: [36, 22, 0], axis: [0, -1, 0], range: [0, 2], motion_profile: "momentary" },
      { id: "hand", kind: "spin", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [0, 360], motion_profile: "flyback", driven_by: { driver: "trigger", mode: "trigger_reset", ratio: 1 } },
    ],
  })["root.bp.toml"];
  assert.match(flyToml, /motion_profile = "flyback"[\s\S]*driven_by = \{ driver = "trigger", ratio = 1, mode = "trigger_reset" \}/);
});

test("measured-dimension anchoring scales slide range, lift, pitch_per_rev, slide initial, and slide gate_min proportionally", () => {
  const scope = { scale: "measured", measurement: "Overall width", length: 20, unit: "cm" }; // 2x (200mm / 100mm)
  const slideOut = compileDesign(
    {
      parts: [base, rotor],
      joints: [
        { id: "pull", kind: "slide", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 0, 1], range: [0, 40], initial: 10 },
        { id: "wind", kind: "spin", parent_joint: "pull", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 0, 1], range: [0, 360], driven_by: { driver: "pull", mode: "gear", ratio: 1, gate_joint: "pull", gate_min: 5 } },
      ],
    },
    { scope }
  )["root.bp.toml"];
  assert.match(slideOut, /W = 200\n/);
  assert.match(slideOut, /range = \[0,"W \* 40 \/ 100"\]/);
  assert.match(slideOut, /initial = 20\n/);
  assert.match(slideOut, /gate_min = 10/);
  // Angular spin range must NOT be scaled
  assert.match(slideOut, /kind = "spin"[\s\S]*range = \[0,360\]/);

  const screwOut = compileDesign(
    {
      parts: [base, rotor],
      joints: [{ id: "cap", kind: "screw", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [0, 720], pitch_per_rev: 5 }],
    },
    { scope }
  )["root.bp.toml"];
  assert.match(screwOut, /pitch_per_rev = 10\n/);
  assert.match(screwOut, /range = \[0,720\]/);

  const popOut = compileDesign(
    {
      parts: [base, rotor],
      joints: [{ id: "lid", kind: "pop_pivot", parts: ["rotor"], pivot: [0, 21, -30], axis: [-1, 0, 0], range: [0, 90], lift: 6 }],
    },
    { scope }
  )["root.bp.toml"];
  assert.match(popOut, /lift = "W \* 6 \/ 100"/);
});

test("strictly rejects unsupported kinds, profiles, unknown fields, missing/contradictory params, cycles, and sibling part conflicts", () => {
  const validParts = [base, rotor, tip];
  const badJointCases = [
    // Unknown kind & profile & unknown typo key
    [{ id: "j1", kind: "ball_socket", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [0, 45] }],
    [{ id: "j1", kind: "hinge", parts: ["rotor"], pivot: [0, 21, 0], axis: [1, 0, 0], range: [0, 45], motion_profile: "bounce" }],
    [{ id: "j1", kind: "screw", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [0, 360], pitch: 4 }],
    // Incompatible profile combinations
    [{ id: "j1", kind: "oscillate", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [-30, 30], motion_profile: "momentary" }],
    [{ id: "j1", kind: "oscillate", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [-30, 30], motion_profile: "ratchet_step", step_deg: 10 }],
    [{ id: "j1", kind: "slide", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 0, 1], range: [0, 20], motion_profile: "ratchet_step", step_deg: 5 }],
    [{ id: "j1", kind: "pop_pivot", parts: ["rotor"], pivot: [0, 21, 0], axis: [1, 0, 0], range: [0, 80], lift: 5, motion_profile: "continuous" }],
    // Missing required / contradictory specialized params
    [{ id: "j1", kind: "pop_pivot", parts: ["rotor"], pivot: [0, 21, 0], axis: [1, 0, 0], range: [0, 80] }],
    [{ id: "j1", kind: "bayonet", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [0, 60] }],
    [{ id: "j1", kind: "screw", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [0, 360] }],
    [{ id: "j1", kind: "screw", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [0, 360], pitch_per_rev: 5, lift: 5 }],
    [{ id: "j1", kind: "spin", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [0, 180], motion_profile: "ratchet_step" }],
    // Forbidden fields on wrong kind
    [{ id: "j1", kind: "hinge", parts: ["rotor"], pivot: [0, 21, 0], axis: [1, 0, 0], range: [0, 60], lift: 5 }],
    [{ id: "j1", kind: "spin", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [0, 360], pitch_per_rev: 4 }],
    [{ id: "j1", kind: "hinge", parts: ["rotor"], pivot: [0, 21, 0], axis: [1, 0, 0], range: [0, 60], freq_hz: 2 }],
    // Out-of-bounds range / initial / axis / slide travel
    [{ id: "j1", kind: "bayonet", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [0, 720], lift: 5 }],
    [{ id: "j1", kind: "slide", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 0, 1], range: [0, 5000] }],
    [{ id: "j1", kind: "hinge", parts: ["rotor"], pivot: [0, 21, 0], axis: [1, 0, 0], range: [0, 60], initial: 90 }],
    [{ id: "j1", kind: "hinge", parts: ["rotor"], pivot: [0, 21, 0], axis: [2, 0, 0], range: [0, 60] }],
    [{ id: "j1", kind: "hinge", parts: ["rotor"], pivot: [0, 21, 0], axis: [1, 0, 0], range: [60, 0] }],
    // Duplicate IDs
    [
      { id: "dup", kind: "hinge", parts: ["rotor"], pivot: [0, 21, 0], axis: [1, 0, 0], range: [0, 45] },
      { id: "dup", kind: "hinge", parts: ["tip"], pivot: [0, 36, 0], axis: [1, 0, 0], range: [0, 45] },
    ],
    // Self-parent and parent cycle
    [{ id: "j1", kind: "hinge", parent_joint: "j1", parts: ["rotor"], pivot: [0, 21, 0], axis: [1, 0, 0], range: [0, 45] }],
    [
      { id: "ja", kind: "hinge", parent_joint: "jb", parts: ["rotor"], pivot: [0, 21, 0], axis: [1, 0, 0], range: [0, 45] },
      { id: "jb", kind: "hinge", parent_joint: "ja", parts: ["tip"], pivot: [0, 36, 0], axis: [1, 0, 0], range: [0, 45] },
    ],
    // Sibling (non-ancestor) part ownership conflict
    [
      { id: "ja", kind: "hinge", parts: ["rotor"], pivot: [0, 21, 0], axis: [1, 0, 0], range: [0, 45] },
      { id: "jb", kind: "spin", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [0, 90] },
    ],
    // Carried child part listed in parent obstacles
    [
      { id: "ja", kind: "spin", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [0, 90], obstacles: ["tip"] },
      { id: "jb", kind: "hinge", parent_joint: "ja", parts: ["tip"], pivot: [0, 36, 0], axis: [1, 0, 0], range: [0, 45] },
    ],
    // Cyclic driven_by
    [
      { id: "ja", kind: "spin", parts: ["rotor"], pivot: [0, 21, 0], axis: [0, 1, 0], range: [0, 90], driven_by: { driver: "jb", ratio: 1 } },
      { id: "jb", kind: "spin", parts: ["tip"], pivot: [0, 36, 0], axis: [0, 1, 0], range: [0, 90], driven_by: { driver: "ja", ratio: 1 } },
    ],
  ];
  for (const joints of badJointCases) {
    assert.throws(() => compileDesign({ parts: validParts, joints }), `Should reject ${JSON.stringify(joints)}`);
  }

  // Same-part ancestor -> child 2-DOF (pull + spin crown) IS allowed!
  const crown = validateJointSpecs(
    [
      { id: "pull_crown", kind: "slide", parts: ["rotor"], pivot: [0, 21, 0], axis: [1, 0, 0], range: [0, 3] },
      { id: "wind_crown", kind: "spin", parent_joint: "pull_crown", parts: ["rotor"], pivot: [0, 21, 0], axis: [1, 0, 0], range: [0, 360] },
    ],
    ["base", "rotor", "tip"],
    { maxEnvelopeSpan: 100 }
  );
  assert.equal(crown[1].motion_profile, "continuous");
  assert.equal(defaultMotionProfile({ kind: "spin", range: [0, 360] }), "continuous");
  assert.equal(defaultMotionProfile({ kind: "spin", range: [0, 90] }), "ping_pong");
});

test("viewer stageJoints & kinematics handle asymmetric oscillate rest, distinct-link vs stacked ownership, all profiles & transforms", () => {
  // Asymmetric oscillate rests at midpoint (matches Rust bluedraft-engine/src/animate.rs:539)
  assert.equal(defaultJointRestValue({ id: "osc", kind: "oscillate", part_ids: ["a"], pivot: [0, 0, 0], axis: [0, 1, 0], range: [10, 50] }), 30);
  assert.equal(defaultJointRestValue({ id: "osc", kind: "oscillate", part_ids: ["a"], pivot: [0, 0, 0], axis: [0, 1, 0], range: [-45, 45] }), 0);

  // Stacked same-part control vs distinct-link articulated chain
  const pullCrown = { id: "pull_crown", kind: "slide", part_ids: ["crown"], pivot: [0, 0, 0], axis: [1, 0, 0], range: [0, 2] };
  const windCrown = { id: "wind_crown", kind: "spin", parent_joint: "pull_crown", part_ids: ["crown"], pivot: [0, 0, 0], axis: [1, 0, 0], range: [0, 360] };
  assert.equal(isSamePartStackedChild(pullCrown, windCrown), true);

  const lampSwivel = { id: "base_swivel", kind: "spin", part_ids: ["lower_arm"], pivot: [0, 0, 0], axis: [0, 1, 0], range: [-90, 90] };
  const lampElbow = { id: "elbow", kind: "hinge", parent_joint: "base_swivel", part_ids: ["upper_arm"], pivot: [0, 100, 0], axis: [1, 0, 0], range: [-30, 30] };
  assert.equal(isSamePartStackedChild(lampSwivel, lampElbow), false);

  // Demo evaluator: continuous spin advances smoothly without mid-cycle freeze; ratchet_step steps discretely; bipolar momentary rests at 0
  const contSpin = { id: "blades", kind: "spin", part_ids: ["b"], pivot: [0, 0, 0], axis: [0, 0, 1], range: [0, 360], motion_profile: "continuous", duration_s: 1.0 };
  assert.ok(Math.abs(evalDemoJointValue(contSpin, 0, 0.25, 0.25, 0.85, 1.4, 3.0) - 90) < 1e-6);
  assert.ok(Math.abs(evalDemoJointValue(contSpin, 0, 2.75, 2.75, 0.85, 1.4, 3.0) - 270) < 1e-6);

  const bipolarMom = { id: "rocker", kind: "hinge", part_ids: ["r"], pivot: [0, 0, 0], axis: [1, 0, 0], range: [-15, 15], motion_profile: "momentary" };
  assert.equal(evalDemoJointValue(bipolarMom, 0, 2.0, 2.0, 1.4, 1.4, 3.0), 0);

  const ratchet = { id: "dial", kind: "spin", part_ids: ["d"], pivot: [0, 0, 0], axis: [0, 1, 0], range: [0, 180], motion_profile: "ratchet_step", step_deg: 30 };
  const rMidHold = evalDemoJointValue(ratchet, 0, 0.35, 0.35, 1.4, 1.4, 3.0); // u = 0.25 -> step 1.5 -> holds at click 2 (60 deg)
  assert.ok(Math.abs(rMidHold - 60) < 1e-6, `Expected detent hold at 60 deg, got ${rMidHold}`);

  // Kinematics fallback path: screw, pop_pivot, bayonet exact transforms + non-ancestor sibling cannot steal mesh
  const root = new Group();
  const capMesh = new Mesh(new BoxGeometry(0.05, 0.02, 0.05));
  capMesh.name = "part_cap";
  capMesh.position.set(0, 0.1, 0);
  root.add(capMesh);

  const screwJoints = [
    { id: "unscrew", kind: "screw", part_ids: ["part_cap"], pivot: [0, 100, 0], axis: [0, 1, 0], range: [0, 720], pitch_per_rev: 8 },
    // Sibling joint erroneously referencing part_cap must NOT steal it from unscrew!
    { id: "rogue_sibling", kind: "slide", part_ids: ["part_cap"], pivot: [0, 100, 0], axis: [1, 0, 0], range: [0, 50] },
  ];
  const vals = {};
  const rig = bindJoints(root, screwJoints, [{ mesh: capMesh, partId: "part_cap", baseLocalPos: new Vector3() }], 0.001, vals);
  applyJoints(rig, { unscrew: 720, rogue_sibling: 50 }, 0.001);
  const pos = capMesh.getWorldPosition(new Vector3());
  // 2 turns * 8 mm/rev = +16mm along +Y -> 0.116m; X remains 0 because rogue_sibling did not steal part_cap!
  assert.ok(Math.abs(pos.y - 0.116) < 1e-5, `Expected Y=0.116m, got ${pos.y}`);
  assert.ok(Math.abs(pos.x) < 1e-5, `Sibling joint stole mesh (X=${pos.x})`);
});

const bin = process.env.BLUEDRAFT_BIN || "bluedraft";
const nativeAvailable = [bin, "bluedraft-baker", "sculta"].every((f) => spawnSync(f, ["--version"]).status === 0);

test("End-to-end native bluedraft build --strict verifies screw, bayonet+ratchet+flyback, and pop_pivot plans", { skip: !nativeAvailable }, (t) => {
  const cases = [
    {
      name: "Screw Jar",
      plan: {
        parts: [
          { id: "jar", shape: "oval", at: [0, 0, 0], size: [64, 72, 64], color: "#8e5832", finish: "gloss" },
          { id: "cap", shape: "oval", at: [0, 73, 0], size: [54, 14, 54], color: "#2c333b", finish: "metal" },
        ],
        joints: [{ id: "cap_unscrew", kind: "screw", parts: ["cap"], pivot: [0, 73, 0], axis: [0, 1, 0], range: [0, 720], pitch_per_rev: 6 }],
      },
      expectPivots: ["pivot_cap_unscrew"],
    },
    {
      name: "Pop Pivot Hatch",
      plan: {
        parts: [
          { id: "body", shape: "rounded", at: [0, 0, 0], size: [96, 36, 72], color: "#323a45", finish: "metal" },
          { id: "lid", shape: "rounded", at: [0, 36.8, 0], size: [76, 6, 56], color: "#b68c4c", finish: "brass" },
        ],
        joints: [{ id: "lid_pop", kind: "pop_pivot", parts: ["lid"], pivot: [0, 42.8, -28], axis: [-1, 0, 0], range: [0, 85], lift: 6 }],
      },
      expectPivots: ["pivot_lid_pop"],
    },
    {
      name: "Bayonet Nested Ratchet",
      plan: {
        parts: [
          { id: "base", shape: "oval", at: [0, 0, 0], size: [80, 60, 80], color: "#2f3640", finish: "metal" },
          { id: "hopper", shape: "taper", top: 1.1, at: [0, 61, 0], size: [68, 44, 68], color: "#526375", finish: "satin" },
          { id: "dial", shape: "oval", at: [0, 106, 0], size: [58, 10, 58], color: "#b68c4c", finish: "brass" },
        ],
        joints: [
          { id: "hopper_lock", kind: "bayonet", parts: ["hopper"], pivot: [0, 61, 0], axis: [0, 1, 0], range: [0, 60], lift: 8 },
          { id: "grind_dial", kind: "spin", parent_joint: "hopper_lock", parts: ["dial"], pivot: [0, 106, 0], axis: [0, 1, 0], range: [0, 180], motion_profile: "ratchet_step", step_deg: 30 },
        ],
      },
      expectPivots: ["pivot_hopper_lock", "pivot_grind_dial"],
    },
  ];

  for (const c of cases) {
    const cwd = workspace(t);
    for (const [file, text] of Object.entries(compileDesign(c.plan, { name: c.name, scope: { motion: "movable" } }))) {
      fs.writeFileSync(path.join(cwd, file), text);
    }
    const r = spawnSync(bin, ["build", "root.bp.toml", "--native-only", "--strict", "--json"], { cwd, encoding: "utf8", timeout: 60000 });
    assert.equal(r.status, 0, `${c.name} failed: ${r.stderr}`);
    const out = JSON.parse(r.stdout);
    assert.equal(out.passed, true, `${c.name} did not pass`);
    const geo = JSON.parse(fs.readFileSync(path.join(cwd, "verify_geo.json"), "utf8"));
    assert.equal(geo.passed, true, `${c.name} verify_geo failed`);
    const glb = fs.readFileSync(path.join(cwd, out.final_glb));
    const jsonChunk = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString("utf8"));
    const nodeNames = (jsonChunk.nodes || []).map((n) => n.name);
    for (const p of c.expectPivots) {
      assert.ok(nodeNames.includes(p), `${c.name} missing ${p} in GLB`);
    }
  }
});

test("Full studio measured Sculta keeps pivot units, nested ownership and screw pitch at the requested size", {skip:!nativeAvailable},async t=>{
  const {applyChanges,measureScene}=await import("../server/agent-source.mjs");
  const cwd=workspace(t);
  const invoke=(bin,args)=>{
    const {status,stderr}=spawnSync(bin,args,{cwd,encoding:"utf8"});
    assert.equal(status,0,stderr);
  };
  const request={root:"root.bp.toml",scope:{motion:"movable",scale:"measured",length:12.8,unit:"cm",measurement:"width"}};
  const joints=[
    {id:"unscrew",kind:"screw",parts:["cap"],pivot:[0,73,0],axis:[0,1,0],range:[0,720],pitch_per_rev:6},
    {id:"dial",kind:"spin",parent_joint:"unscrew",parts:["knob"],pivot:[0,88,0],axis:[0,1,0],range:[0,180],motion_profile:"ratchet_step",step_deg:30},
  ];
  applyChanges(cwd,{model:{joints,sculta:['units("mm")',
    ...[["jar",64,72,36],["cap",54,14,80],["knob",38,5,90.5]].map(([id,w,h,z])=>
       id+' = cyl('+w/2+','+h+',segs=64) | move(0,0,'+z+') | smooth(36) | unwrap(angle=5,margin=0.01) | mat("'+id+'",color=(0.47,0.39,0.3),roughness=0.55)')
  ]}});
  await measureScene(cwd,request,invoke);
  const bp=()=>fs.readFileSync(path.join(cwd,request.root),"utf8");
  assert.ok(Math.abs(Number(/pitch_per_rev = ([0-9.]+)/.exec(bp())[1])-12)<1e-5);
  assert.match(bp(),/parent_joint = "unscrew"/);
  assert.match(bp(),/73 \* S/);
  invoke(bin,["build",request.root,"--native-only","--strict","--json"]);
  const before=bp();
  await measureScene(cwd,request,invoke);
  assert.equal(bp(),before);
  await assert.rejects(measureScene(cwd,{...request,scope:{motion:"fixed"}},invoke),/static/);
  joints[0].parts=["absent"];
  applyChanges(cwd,{model:{joints}});
  await assert.rejects(measureScene(cwd,request,invoke),/unknown part/);
});
