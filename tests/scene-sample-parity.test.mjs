import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import {
  SCENE_SAMPLE_SCHEMA,
  compileReelSampleContract,
  compareSceneSamples,
  evaluateThreeObjectActor,
  parityFramesForReel,
  sampleMountedGraphContract,
  yupPointToZup,
  zupPointToYup,
} from "../src/scene/evaluatedSample.ts";
import { frameKey, rawStamp, sha } from "../server/environment-shot-cache.mjs";
import {
  buildExpectedParitySpec,
  computeCameraDigest,
  computeFinishStatus,
  evaluateParityReport,
  validatePlan,
} from "../server/produce.mjs";
import { renderSequenceReel } from "../server/sequence-reel.mjs";

function makeTestReel() {
  return {
    schema: 1,
    title: "parity-fixture",
    aspect: "16:9",
    style: { look: "day", angle: 35, power: 1.2, elevation: 42, ground: true, grid: false },
    sources: [],
    clips: {
      arm: { name: "swing", start: 0, speed: 1, loop: false },
    },
    shots: [
      {
        id: "s0",
        frame: 0,
        caption: "start",
        ease: "smooth",
        turns: 0,
        camera: { eye: [0, 1.5, 4], target: [0, 0.5, 0], fov: 40 },
        objects: {
          arm: { at: [0, 0, 0], rotation: [0, 0, 0], size: 1, spread: 0, joints: { elbow: 0 } },
        },
      },
      {
        id: "s1",
        frame: 30,
        caption: "cut-to-closeup",
        ease: "cut",
        turns: 0,
        camera: { eye: [2, 1.2, 2.5], target: [0.5, 0.5, 0], fov: 35 },
        objects: {
          arm: { at: [0.5, 0, 0], rotation: [0, 90, 0], size: 1, spread: 0, joints: { elbow: 0.7 } },
        },
      },
      {
        id: "s2",
        frame: 60,
        caption: "end",
        ease: "linear",
        turns: 0,
        camera: { eye: [2.5, 1.4, 2.0], target: [0.5, 0.5, 0], fov: 35 },
        objects: {
          arm: { at: [1.0, 2.0, 3.0], rotation: [0, 180, 0], size: 1, spread: 0, joints: { elbow: 1.0 } },
        },
      },
    ],
  };
}

test("compileReelSampleContract selects start/mid/cut-1/cut/end and roundtrips +Y/+Z at 0mm drift", () => {
  const reel = makeTestReel();
  const frames = parityFramesForReel(reel);
  assert.deepEqual(frames, [0, 29, 30, 60]);

  const explicitFrames = [0, 15, 29, 30, 60];
  const cy = compileReelSampleContract(reel, { frames: explicitFrames, upAxis: "+Y" });
  const cz = compileReelSampleContract(reel, { frames: explicitFrames, upAxis: "+Z" });

  assert.equal(cy.schema, SCENE_SAMPLE_SCHEMA);
  assert.equal(cy.frames.length, 5);
  assert.equal(cy.frames[2].time.frame, 29);
  assert.equal(cy.frames[2].time.cut_boundary, false);
  assert.equal(cy.frames[3].time.frame, 30);
  assert.equal(cy.frames[3].time.cut_boundary, true);
  assert.equal(cy.frames[3].time.seconds, 1.0);

  // Before the cut (f=29), camera & actor must still hold pre-cut pose (ease === "cut").
  assert.deepEqual(cy.frames[2].actors[0].world_trs.translation, [0, 0, 0]);
  assert.deepEqual(cy.frames[3].actors[0].world_trs.translation, [0.5, 0, 0]);

  // Verify 90 deg yaw in Reel degrees compiles to exact +90 deg Y quaternion (~[0, 0.7071, 0, 0.7071]), NOT radians!
  const q90 = cy.frames[3].actors[0].world_trs.rotation;
  assert.ok(Math.abs(q90[1] - Math.SQRT1_2) < 1e-5 && Math.abs(q90[3] - Math.SQRT1_2) < 1e-5, `expected 90 deg yaw quat, got ${JSON.stringify(q90)}`);

  // Verify +Z world_matrix translation column agrees with +Z world_trs.translation ([1, -3, 2])
  const endZ = cz.frames[4].actors[0];
  assert.deepEqual(endZ.world_trs.translation, [1, -3, 2]);
  assert.ok(
    Math.hypot(endZ.world_matrix[12] - 1, endZ.world_matrix[13] - -3, endZ.world_matrix[14] - 2) < 1e-5,
    `+Z world_matrix translation mismatch: ${endZ.world_matrix.slice(12, 15)}`,
  );

  // Absent clipDurations must advance elapsed clip time instead of clamping to 0
  assert.ok(Math.abs(cy.frames[3].actors[0].clip.time_s - 1.0) < 1e-6);

  const cmp = compareSceneSamples(cy, cz);
  assert.equal(cmp.passed, true, `unexpected blockers: ${cmp.blockers.join("; ")}`);
  assert.ok(cmp.max_landmark_drift_mm < 1e-6);

  // Exhaustive negative bypass tests: EVERY ONE must fail compareSceneSamples!
  const noCut = structuredClone(cz);
  noCut.frames[3].time.cut_boundary = false;
  assert.equal(compareSceneSamples(cy, noCut).passed, false, "removed cut_boundary must fail");

  const rotBad = structuredClone(cz);
  rotBad.frames[3].actors[0].world_trs.rotation = [0, 0, 0, 1];
  assert.equal(compareSceneSamples(cy, rotBad).passed, false, "changed rotation must fail");

  const extraActor = structuredClone(cz);
  extraActor.frames[0].actors.push({ ...extraActor.frames[0].actors[0], stable_node_id: "actor:ghost" });
  assert.equal(compareSceneSamples(cy, extraActor).passed, false, "inserted extra actor must fail");

  const camBad = structuredClone(cz);
  camBad.frames[0].camera.fov_y_deg += 2.0;
  assert.equal(compareSceneSamples(cy, camBad).passed, false, "changed camera fov must fail");

  const jointBad = structuredClone(cz);
  jointBad.frames[3].actors[0].joints.elbow = 0.2;
  assert.equal(compareSceneSamples(cy, jointBad).passed, false, "changed joint must fail");

  const clipBad = structuredClone(cz);
  clipBad.frames[3].actors[0].clip.time_s = 0.0;
  assert.equal(compareSceneSamples(cy, clipBad).passed, false, "changed clip time must fail");

  // Sample a real mounted Three.js parent->pivot graph directly
  const root = new T.Group();
  const pivot = new T.Group();
  pivot.name = "hinge_pivot";
  pivot.position.set(0, 0.5, 0);
  root.add(pivot);
  const mounted = sampleMountedGraphContract(root, {
    source: "mounted.glb",
    revision: "rev1",
    frames: [0, 30],
    cutFrames: [30],
    poseFrame: (f) => {
      pivot.rotation.y = f === 30 ? Math.PI / 2 : 0;
    },
  });
  assert.equal(mounted.frames.length, 2);
  assert.equal(mounted.frames[1].time.cut_boundary, true);
  assert.equal(mounted.frames[1].actors[0].stable_node_id, "node:0/hinge_pivot");

  // Point helper roundtrip
  const p = [1.25, -0.5, 3.75];
  assert.deepEqual(zupPointToYup(yupPointToZup(p)), p);
});

test("evaluateThreeObjectActor applies morph targets BEFORE linear-blend skinning and flags drift", () => {
  // Same analytic geometry as Rust bluedraft-engine & Jolteon tests:
  // v1=(0,1,0) bound to joint1 at (0,1,0), morph delta (+0.5,0,0), joint1 rotated +90° around +Z -> world (0,1.5,0)!
  const geom = new T.BufferGeometry();
  geom.setAttribute(
    "position",
    new T.Float32BufferAttribute([0, 0, 0, 0, 1, 0, 0.2, 0, 0], 3),
  );
  geom.setAttribute("skinIndex", new T.Uint16BufferAttribute([0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0], 4));
  geom.setAttribute("skinWeight", new T.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
  geom.morphAttributes.position = [
    new T.Float32BufferAttribute([0, 0, 0, 0.5, 0, 0, 0, 0, 0], 3),
  ];
  geom.morphTargetsRelative = true;

  const b0 = new T.Bone();
  b0.name = "joint0";
  const b1 = new T.Bone();
  b1.name = "joint1";
  b1.position.set(0, 1, 0);
  b0.add(b1);

  const mesh = new T.SkinnedMesh(geom, new T.MeshStandardMaterial());
  mesh.name = "skinned_mesh";
  mesh.position.set(99, 99, 99);
  mesh.morphTargetInfluences = [1.0];
  mesh.userData.bluedraft_vertex_remap_id = "remap_v1";

  const root = new T.Group();
  root.add(b0);
  root.add(mesh);
  root.updateMatrixWorld(true);

  const skeleton = new T.Skeleton([b0, b1]);
  // Match Three.js GLTFLoader (`mesh.bind(skeleton, _identityMatrix)`): mesh node's own transform is ignored.
  mesh.bind(skeleton, new T.Matrix4());

  // Rotate joint1 +90° around +Z AFTER binding
  b1.rotation.z = Math.PI / 2;
  root.updateMatrixWorld(true);

  const actor = evaluateThreeObjectActor(mesh, {
    stableNodeId: "node:2/skinned_mesh",
    upAxis: "+Y",
  });
  assert.equal(actor.deformation.has_skin, true);
  assert.equal(actor.deformation.has_morphs, true);
  assert.deepEqual(actor.deformation.morph_weights, [1.0]);
  assert.equal(actor.deformation.joint_count, 2);
  assert.equal(actor.deformation.vertex_remap_id, "remap_v1");

  const vMid = actor.landmarks_world.find((l) => l.id === "v_mid");
  assert.ok(vMid, "expected v_mid landmark (vertex 1)");
  assert.ok(
    Math.hypot(vMid.pos[0] - 0, vMid.pos[1] - 1.5, vMid.pos[2] - 0) < 1e-4,
    `expected morph-before-skin (0, 1.5, 0), got ${JSON.stringify(vMid.pos)}`,
  );

  // Verify comparator catches 2mm drift & missing landmark
  const ref = {
    schema: SCENE_SAMPLE_SCHEMA,
    revision: "test",
    source: "test.glb",
    units: "m",
    up_axis: "+Y",
    tolerances: { landmark_mm: 0.5, silhouette_iou_min: 0.96, depth_rel_max: 0.02, require_id_match: true },
    frames: [
      {
        time: { frame: 30, fps_num: 30, fps_den: 1, seconds: 1, cut_boundary: false },
        environment: {
          spec: "studio_soft", rotation_deg: 0, exposure_ev: 0, fog_density: 0,
          fog_color: [0.85, 0.88, 0.92], fog_aniso: 0.65, fog_height: 0, fog_base: 0, fog_dist: 0,
        },
        lights: [],
        actors: [actor],
        sim_events: [],
      },
    ],
  };
  const drifted = structuredClone(ref);
  drifted.frames[0].actors[0].landmarks_world.find((l) => l.id === "v_mid").pos[1] += 0.002;
  const bad = compareSceneSamples(ref, drifted);
  assert.equal(bad.passed, false);
  assert.ok(bad.max_landmark_drift_mm > 1.9);

  // Two empty timelines MUST fail!
  const emptyA = { ...structuredClone(ref), frames: [] };
  const emptyB = { ...structuredClone(ref), frames: [] };
  assert.equal(compareSceneSamples(emptyA, emptyB).passed, false);

  // Duplicate reference landmark ID MUST fail!
  const dupRef = structuredClone(ref);
  dupRef.frames[0].actors[0].landmarks_world.push({ ...dupRef.frames[0].actors[0].landmarks_world[0] });
  assert.equal(compareSceneSamples(dupRef, ref).passed, false);

  // 1 m vs 1000 mm normalized units MUST pass (including world_matrix translation)!
  const refMm = structuredClone(ref);
  refMm.units = "mm";
  for (const a of refMm.frames[0].actors) {
    a.world_trs.translation = a.world_trs.translation.map((v) => v * 1000);
    a.world_matrix[12] *= 1000;
    a.world_matrix[13] *= 1000;
    a.world_matrix[14] *= 1000;
    if (a.aabb_world) {
      a.aabb_world.min = a.aabb_world.min.map((v) => v * 1000);
      a.aabb_world.max = a.aabb_world.max.map((v) => v * 1000);
    }
    for (const lm of a.landmarks_world) lm.pos = lm.pos.map((v) => v * 1000);
  }
  const mmCmp = compareSceneSamples(ref, refMm);
  assert.equal(mmCmp.passed, true, `expected 1m vs 1000mm pass, got ${JSON.stringify(mmCmp.blockers)}`);

  // Film parity mode requires camera; environment / sim_events / lights mismatches MUST fail!
  const filmRef = structuredClone(ref);
  filmRef.tolerances.parity_mode = "film";
  assert.equal(compareSceneSamples(filmRef, ref).passed, false);

  const envDiff = structuredClone(ref);
  envDiff.frames[0].environment.exposure_ev = 0.75;
  assert.equal(compareSceneSamples(ref, envDiff).passed, false);

  const evDiff = structuredClone(ref);
  evDiff.frames[0].sim_events.push({ id: "s1", kind: "door", target: "gate", value: 1 });
  assert.equal(compareSceneSamples(ref, evDiff).passed, false);

  // Material-only and sim_vars-only edits MUST fail film parity mode!
  const filmBase = structuredClone(ref);
  filmBase.tolerances.parity_mode = "film";
  filmBase.frames[0].camera = {
    eye: [2, 1.5, 2.5], target: [0, 0.5, 0], up: [0, 1, 0], fov_y_deg: 40, near: 0.01, far: 100, aspect: 4 / 3,
  };
  filmBase.frames[0].actors[0].sim_vars = { heat_c: 22.0 };
  const filmMatDiff = structuredClone(filmBase);
  filmMatDiff.frames[0].actors[0].materials["prim:0"].roughness = 0.2;
  const matCmp = compareSceneSamples(filmBase, filmMatDiff);
  assert.equal(matCmp.passed, false);
  assert.ok(matCmp.blockers.some((b) => b.includes("material")));

  const filmSimDiff = structuredClone(filmBase);
  filmSimDiff.frames[0].actors[0].sim_vars.heat_c = 45.0;
  const simCmp = compareSceneSamples(filmBase, filmSimDiff);
  assert.equal(simCmp.passed, false);
  assert.ok(simCmp.blockers.some((b) => b.includes("sim_var")));

  // Raw glTF node name & extras binding must ignore Three.js GLTFLoader name sanitization/deduplication
  // (`Lamp` / `Lamp_1`, unnamed mesh, and `Left Leg.01` -> `Left_Leg01`).
  const sceneRoot = new T.Group();
  const mLamp0 = new T.Mesh(new T.BoxGeometry(0.2, 0.2, 0.2), new T.MeshStandardMaterial());
  mLamp0.name = "Lamp";
  const mLamp1 = new T.Mesh(new T.BoxGeometry(0.2, 0.2, 0.2), new T.MeshStandardMaterial());
  mLamp1.name = "Lamp_1";
  const mUnnamed = new T.Mesh(new T.BoxGeometry(0.2, 0.2, 0.2), new T.MeshStandardMaterial());
  mUnnamed.name = "Mesh_0";
  const mLeg = new T.Mesh(new T.BoxGeometry(0.2, 0.2, 0.2), new T.MeshStandardMaterial());
  mLeg.name = "Left_Leg01";
  sceneRoot.add(mLamp0, mLamp1, mUnnamed, mLeg);
  const fakeAssoc = new Map([
    [mLamp0, { nodes: 0, meshes: 0, primitives: 0 }],
    [mLamp1, { nodes: 1, meshes: 1, primitives: 0 }],
    [mUnnamed, { nodes: 2, meshes: 2, primitives: 0 }],
    [mLeg, { nodes: 3, meshes: 3, primitives: 0 }],
  ]);
  const rawGltfJson = {
    nodes: [
      { name: "Lamp" },
      { name: "Lamp" },
      {},
      { name: "Left Leg.01" },
    ],
  };
  const namedContract = sampleMountedGraphContract(sceneRoot, {
    source: "naming.glb",
    revision: "rev-name",
    frames: [0],
    gltfParser: { associations: fakeAssoc, json: rawGltfJson },
    poseFrame: () => {},
  });
  assert.deepEqual(
    namedContract.frames[0].actors.map((a) => a.stable_node_id),
    ["node:0/Lamp", "node:1/Lamp", "node:2/node_2", "node:3/Left Leg.01"],
  );
});

test("environment-shot-cache separates RGBA8 previews from linear EXR, backend, temporal, pan_group, and seed", () => {
  const workerMetal = { backend: "metal", binary_sha256: sha("jolteon-bin") };
  const workerCpu = { backend: "cpu", binary_sha256: sha("jolteon-bin") };

  const stampMetal = rawStamp(["asset"], { up: "+Y" }, workerMetal, false);
  const stampCpu = rawStamp(["asset"], { up: "+Y" }, workerCpu, false);
  const stampExr = rawStamp(["asset"], { up: "+Y" }, workerMetal, false, { output_format: "exr" });
  const stampTemporal = rawStamp(["asset"], { up: "+Y" }, workerMetal, false, { temporal: true });
  const stampPan = rawStamp(["asset"], { up: "+Y" }, workerMetal, false, { pan_group: [0, 8] });
  const stampSeed = rawStamp(["asset"], { up: "+Y" }, workerMetal, false, { seed: 42 });

  assert.notEqual(stampMetal, stampCpu, "metal vs cpu backend must not share shot cache stamp");
  assert.notEqual(stampMetal, stampExr, "rgba8 vs exr output_format must not share shot cache stamp");
  assert.notEqual(stampMetal, stampTemporal, "temporal mode must change shot cache stamp");
  assert.notEqual(stampMetal, stampPan, "pan_group must change shot cache stamp");
  assert.notEqual(stampMetal, stampSeed, "seed must change shot cache stamp");

  const baseFrame = { frame: 0, out: "frame_0000.png", eye: [0, 1, 3], target: [0, 0, 0], seed: 1 };
  const pngKey = frameKey(stampMetal, baseFrame);
  const exrExtKey = frameKey(stampMetal, { ...baseFrame, out: "frame_0000.exr" });
  const exrFlagKey = frameKey(stampMetal, { ...baseFrame, output_format: "exr" });
  const exrSidecarKey = frameKey(stampMetal, { ...baseFrame, exr_out: "frame_0000.exr" });
  const renamedPngKey = frameKey(stampMetal, { ...baseFrame, out: "other_dir/renamed.png" });

  assert.equal(pngKey, renamedPngKey, "renaming RGBA8 PNG destination must still hit");
  assert.notEqual(pngKey, exrExtKey, "RGBA8 PNG cache key must never match .exr destination");
  assert.notEqual(pngKey, exrFlagKey, "RGBA8 PNG cache key must never match explicit output_format=exr");
  assert.notEqual(pngKey, exrSidecarKey, "RGBA8 PNG cache key must never match frame with exr_out");
});

test("computeFinishStatus exposes distinct technicalPassed, visualState, visualSkipReason, and parity gating", () => {
  const skipped = computeFinishStatus({ technicalPassed: true, decisionQa: null, decisionEnabled: false });
  assert.equal(skipped.technicalPassed, true);
  assert.equal(skipped.visualStatus, "pending");
  assert.equal(skipped.visualState, "skipped");
  assert.equal(skipped.releaseReady, false);
  assert.ok(skipped.visualSkipReason);

  const errored = computeFinishStatus({
    technicalPassed: true,
    decisionQa: null,
    decisionEnabled: true,
    decisionError: "429 quota",
  });
  assert.equal(errored.visualState, "skipped");
  assert.equal(errored.visualReview, "decision2_error");
  assert.equal(errored.releaseReady, false);

  const escalated = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "escalate", blockers: [], uncertain: [{ id: "u1", summary: "ambiguous", p: 0.5 }], unassessed: [] },
  });
  assert.equal(escalated.visualStatus, "pending");
  assert.equal(escalated.visualState, "escalate");
  assert.equal(escalated.releaseReady, false);

  const parityBlocked = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [] },
    parityReport: { passed: false, blockers: ["frame 30 max drift 3.4 mm > 0.5 mm"] },
  });
  assert.equal(parityBlocked.visualStatus, "failed");
  assert.equal(parityBlocked.visualState, "failed");
  assert.equal(parityBlocked.visualReview, "parity_fail");
  assert.equal(parityBlocked.releaseReady, false);

  // Revision- & validated-plan-bound parity report helper: fail closed on missing frame (deleting f30),
  // extra frame (f1000), wrong clip/backend/camera/fps/cuts, baked_vs_live failure, or missing checks!
  const cameraMap = {
    "28": { eye: [2.2, 1.4, 2.8], target: [0, 0.8, 0], up: [0, 1, 0], fov: 40 },
    "29": { eye: [2.1, 1.4, 2.7], target: [0, 0.8, 0], up: [0, 1, 0], fov: 40 },
    "30": { eye: [-1.7, 1.6, 1.9], target: [0, 0.9, 0], up: [0, 1, 0], fov: 36 },
  };
  const plan = validatePlan({
    requireParity: true,
    sequence: {
      frames: [28, 29, 30],
      cuts: [30],
      clips: ["swing"],
      fps: 30,
      camera: cameraMap,
      backend: "metal+webgpu",
      parityMode: "film",
    },
  });
  assert.equal(plan.requireParity, true);
  assert.throws(() => validatePlan({ requireParity: "yes" }));
  assert.throws(() => validatePlan({ sequence: { frames: [0, 1], cuts: [99] } }));

  const spec = buildExpectedParitySpec({
    modelSha256: "revA",
    plan,
    required: true,
  });
  const validReceipt = {
    passed: true,
    revision: "revA",
    glb_sha256: "revA",
    shot_manifest_digest: spec.expectedShotDigest,
    timebase: { fps_num: 30, fps_den: 1 },
    backend: "metal+webgpu",
    camera_digest: computeCameraDigest(cameraMap),
    clip: "swing",
    parity_mode: "film",
    cut_frames: [30],
    per_frame: [
      { frame: 28, cut_boundary: false, silhouette_iou: 0.99, depth_rel_p95: 0.002, passed: true },
      { frame: 29, cut_boundary: false, silhouette_iou: 0.99, depth_rel_p95: 0.002, passed: true },
      { frame: 30, cut_boundary: true, silhouette_iou: 0.991, depth_rel_p95: 0.0015, passed: true },
    ],
    checks: {
      landmark_parity: { passed: true, frames_checked: 3, max_drift_mm: 0.001, missing_ids: [] },
      baked_vs_live: { passed: true, silhouette_iou: 0.9999, max_depth_rel_err: 0.0001 },
      negative_offset_rejected: true,
      film_contract_parity: { passed: true, frames_checked: 3, max_drift_mm: 0.001 },
    },
    blockers: [],
  };

  assert.equal(evaluateParityReport(null, spec).passed, false);
  assert.equal(evaluateParityReport(validReceipt, { ...spec, expectedRevisions: [] }).passed, false);
  assert.equal(evaluateParityReport({ ...validReceipt, blockers: ["contradictory blocker"] }, spec).passed, false);
  assert.equal(evaluateParityReport({ ...validReceipt, revision: "revOLD", glb_sha256: "revOLD" }, spec).passed, false);
  assert.equal(evaluateParityReport({ ...validReceipt, shot_manifest_digest: "shotOLD" }, spec).passed, false);

  // Deleting f30 from per_frame MUST fail AND force releaseReady=false!
  const missingF30 = { ...validReceipt, per_frame: validReceipt.per_frame.filter((r) => r.frame !== 30) };
  const missingF30Gate = evaluateParityReport(missingF30, spec);
  assert.equal(missingF30Gate.passed, false);
  assert.ok(missingF30Gate.blockers.some((b) => b.includes("missing required expected frame 30")));
  const missingFinish = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [] },
    parityReport: missingF30Gate,
  });
  assert.equal(missingFinish.releaseReady, false);

  // Sole bogus f1000, wrong clip/backend/camera/fps, and empty cuts with the old digest MUST fail!
  const spoofedF1000 = {
    ...validReceipt,
    clip: "wrong_clip",
    backend: "cpu",
    camera_digest: "wrong_cam",
    timebase: { fps_num: 24, fps_den: 1 },
    cut_frames: [],
    per_frame: [{ frame: 1000, cut_boundary: false, silhouette_iou: 0.99, depth_rel_p95: 0.001, passed: true }],
  };
  const spoofGate = evaluateParityReport(spoofedF1000, spec);
  assert.equal(spoofGate.passed, false);
  assert.ok(spoofGate.blockers.length >= 6);

  // Failing baked_vs_live check MUST fail even if per_frame and passed=true!
  const badBaked = {
    ...validReceipt,
    checks: {
      ...validReceipt.checks,
      baked_vs_live: { passed: false, silhouette_iou: 0.85, max_depth_rel_err: 0.05 },
    },
  };
  assert.equal(evaluateParityReport(badBaked, spec).passed, false);

  // Low silhouette_iou with spoofed passed:true MUST fail!
  const spoofMetric = {
    ...validReceipt,
    per_frame: validReceipt.per_frame.map((r) => (r.frame === 30 ? { ...r, silhouette_iou: 0.80, passed: true } : r)),
  };
  assert.equal(evaluateParityReport(spoofMetric, spec).passed, false);

  const matched = evaluateParityReport(validReceipt, spec);
  assert.equal(matched.passed, true, `expected valid receipt to pass: ${JSON.stringify(matched.blockers)}`);
  assert.equal(matched.framesChecked, 3);

  // Domain, strict boolean, film coverage/drift, and sequenceJob render-input binding checks:
  // 1. Out-of-domain IoU (>1), negative depth P95 (<0), string "false" cut_boundary,
  //    film frames_checked=0, and film max_drift_mm=1e6 must ALL fail independently!
  const badIou15 = { ...validReceipt, per_frame: validReceipt.per_frame.map((r, i) => (i === 0 ? { ...r, silhouette_iou: 1.5 } : r)) };
  assert.equal(evaluateParityReport(badIou15, spec).passed, false);
  const badNegDepth = { ...validReceipt, per_frame: validReceipt.per_frame.map((r, i) => (i === 0 ? { ...r, depth_rel_p95: -1 } : r)) };
  assert.equal(evaluateParityReport(badNegDepth, spec).passed, false);
  const badStrCut = { ...validReceipt, per_frame: validReceipt.per_frame.map((r) => (r.frame === 30 ? { ...r, cut_boundary: "false" } : r)) };
  assert.equal(evaluateParityReport(badStrCut, spec).passed, false);
  const badFilmZeroFrames = { ...validReceipt, checks: { ...validReceipt.checks, film_contract_parity: { passed: true, frames_checked: 0, max_drift_mm: 0.001 } } };
  assert.equal(evaluateParityReport(badFilmZeroFrames, spec).passed, false);
  const badFilmHugeDrift = { ...validReceipt, checks: { ...validReceipt.checks, film_contract_parity: { passed: true, frames_checked: 3, max_drift_mm: 1e6 } } };
  assert.equal(evaluateParityReport(badFilmHugeDrift, spec).passed, false);

  // 2. Changing sequenceJob lights, env, or width must invalidate shotManifestDigest and reject unchanged receipt!
  const baseJob = {
    model: "arm.glb",
    width: 640,
    height: 480,
    fps: 30,
    frames: 3,
    env: "studio_soft",
    lights: [{ kind: "sun", power: 4.5 }],
    camera_keys: [
      { frame: 0, pos: [2.2, 1.4, 2.8], target: [0, 0.8, 0], fov_deg: 40, rig_clip: "swing", rig_time: 0.9333 },
      { frame: 2, pos: [-1.7, 1.6, 1.9], target: [0, 0.9, 0], fov_deg: 36, ease: "cut", rig_clip: "swing", rig_time: 1.0 },
    ],
  };
  const jobSpec = buildExpectedParitySpec({ modelSha256: "revA", plan, sequenceJob: baseJob, required: true });
  const jobReceipt = { ...validReceipt, shot_manifest_digest: jobSpec.expectedShotDigest, frame_map: jobSpec.expectedFrameMap };
  assert.equal(evaluateParityReport(jobReceipt, jobSpec).passed, true);
  assert.equal(evaluateParityReport({ ...jobReceipt, frame_map: [[0, 0], [1, 1], [2, 2]] }, jobSpec).passed, false);
  for (const mutated of [
    { ...baseJob, lights: [] },
    { ...baseJob, env: "night" },
    { ...baseJob, width: 111 },
  ]) {
    const mutSpec = buildExpectedParitySpec({ modelSha256: "revA", plan, sequenceJob: mutated, required: true });
    assert.notEqual(mutSpec.expectedShotDigest, jobSpec.expectedShotDigest);
    assert.equal(evaluateParityReport(jobReceipt, mutSpec).passed, false);
  }

  // 3. validatePlan({ reel: true }) with job-local frames must reject backend="bogus" and clip="wrong"!
  const reelPlan = validatePlan({ reel: true });
  const reelSpec = buildExpectedParitySpec({ modelSha256: "revA", plan: reelPlan, sequenceJob: baseJob, required: true });
  assert.equal(reelSpec.expectedClip, "swing");
  assert.equal(reelSpec.expectedBackend, "metal+webgpu");
  const bogusReelReceipt = {
    ...validReceipt,
    shot_manifest_digest: reelSpec.expectedShotDigest,
    camera_digest: reelSpec.expectedCameraDigest,
    backend: "bogus",
    clip: "wrong",
    cut_frames: [2],
    per_frame: [
      { frame: 0, cut_boundary: false, silhouette_iou: 0.99, depth_rel_p95: 0.001, passed: true },
      { frame: 1, cut_boundary: false, silhouette_iou: 0.99, depth_rel_p95: 0.001, passed: true },
      { frame: 2, cut_boundary: true, silhouette_iou: 0.99, depth_rel_p95: 0.001, passed: true },
    ],
  };
  const bogusGate = evaluateParityReport(bogusReelReceipt, reelSpec);
  assert.equal(bogusGate.passed, false);
  assert.ok(bogusGate.blockers.some((b) => b.includes("backend")));
  assert.ok(bogusGate.blockers.some((b) => b.includes("clip")));

  // 4. Full canonical sequenceJob hashing (ZERO key allowlist omissions) + CLI effectiveRenderSettings!
  const fullJob = {
    ...baseJob,
    ev: 0.0,
    fog: { density: 0.01, color: [0.8, 0.85, 0.9] },
    env_rot: 0,
    env_ev: 0,
    engine: "pt",
    tone: "agx",
    bloom: 0.0,
    max_bounces: 4,
  };
  const baseCli = { cliBackend: "gpu", prefer: "quality", denoise: "atrous", guide: false, spp: 32 };
  const fullSpec = buildExpectedParitySpec({
    modelSha256: "revA",
    plan,
    sequenceJob: fullJob,
    effectiveRenderSettings: baseCli,
    required: true,
  });
  const fullReceipt = {
    ...validReceipt,
    shot_manifest_digest: fullSpec.expectedShotDigest,
    frame_map: fullSpec.expectedFrameMap,
  };
  assert.equal(evaluateParityReport(fullReceipt, fullSpec).passed, true);
  for (const mutated of [
    { ...fullJob, ev: 3.0 },
    { ...fullJob, fog: { density: 0.25, color: [0.8, 0.85, 0.9] } },
    { ...fullJob, env_rot: 45 },
    { ...fullJob, env_ev: 1.5 },
    { ...fullJob, engine: "fast" },
    { ...fullJob, tone: "aces" },
    { ...fullJob, bloom: 0.4 },
    { ...fullJob, max_bounces: 8 },
  ]) {
    const mutSpec = buildExpectedParitySpec({
      modelSha256: "revA",
      plan,
      sequenceJob: mutated,
      effectiveRenderSettings: baseCli,
      required: true,
    });
    assert.notEqual(mutSpec.expectedShotDigest, fullSpec.expectedShotDigest);
    assert.equal(evaluateParityReport(fullReceipt, mutSpec).passed, false);
  }
  for (const mutCli of [
    { ...baseCli, spp: 8 },
    { ...baseCli, denoise: "off" },
    { ...baseCli, prefer: "speed" },
    { ...baseCli, guide: true },
  ]) {
    const mutSpec = buildExpectedParitySpec({
      modelSha256: "revA",
      plan,
      sequenceJob: fullJob,
      effectiveRenderSettings: mutCli,
      required: true,
    });
    assert.notEqual(mutSpec.expectedShotDigest, fullSpec.expectedShotDigest);
    assert.equal(evaluateParityReport(fullReceipt, mutSpec).passed, false);
  }

  // 5. Plan vs runtime conflicts MUST fail closed (never allow plan to silently shadow resolvedBackend/clip/fps)!
  const backendConflictSpec = buildExpectedParitySpec({
    modelSha256: "revA",
    plan,
    sequenceJob: fullJob,
    resolvedBackend: "cpu+webgpu",
    required: true,
  });
  assert.ok(backendConflictSpec.specConflicts.some((c) => c.includes("conflicts with runtime resolvedBackend")));
  assert.equal(evaluateParityReport(fullReceipt, backendConflictSpec).passed, false);
  assert.equal(
    evaluateParityReport(
      { ...fullReceipt, backend: "cpu+webgpu", shot_manifest_digest: backendConflictSpec.expectedShotDigest },
      backendConflictSpec,
    ).passed,
    false,
  );

  const clipConflictSpec = buildExpectedParitySpec({
    modelSha256: "revA",
    plan,
    sequenceJob: fullJob,
    resolvedClip: "walk",
    required: true,
  });
  assert.ok(clipConflictSpec.specConflicts.some((c) => c.includes("clip")));
  assert.equal(evaluateParityReport(fullReceipt, clipConflictSpec).passed, false);

  const fpsConflictSpec = buildExpectedParitySpec({
    modelSha256: "revA",
    plan,
    sequenceJob: { ...fullJob, fps: 24 },
    required: true,
  });
  assert.ok(fpsConflictSpec.specConflicts.some((c) => c.includes("timebase")));
  assert.equal(evaluateParityReport(fullReceipt, fpsConflictSpec).passed, false);

  // 6. Subset frames against a larger sequenceJob MUST fail closed without explicit valid sequence.frameMap!
  const job5 = { ...fullJob, frames: 5 };
  const subsetNoMapPlan = validatePlan({
    requireParity: true,
    sequence: {
      frames: [30],
      cuts: [30],
      clips: ["swing"],
      fps: 30,
      camera: { "30": cameraMap["30"] },
      backend: "metal+webgpu",
      parityMode: "film",
    },
  });
  const subsetNoMapSpec = buildExpectedParitySpec({
    modelSha256: "revA",
    plan: subsetNoMapPlan,
    sequenceJob: job5,
    required: true,
  });
  assert.ok(subsetNoMapSpec.specConflicts.some((c) => c.includes("frameMap")));
  const singleF30Receipt = {
    ...validReceipt,
    shot_manifest_digest: subsetNoMapSpec.expectedShotDigest,
    camera_digest: subsetNoMapSpec.expectedCameraDigest,
    per_frame: [{ frame: 30, cut_boundary: true, silhouette_iou: 0.991, depth_rel_p95: 0.0015, passed: true }],
    checks: {
      ...validReceipt.checks,
      landmark_parity: { passed: true, frames_checked: 1, max_drift_mm: 0.001, missing_ids: [] },
      film_contract_parity: { passed: true, frames_checked: 1, max_drift_mm: 0.001 },
    },
  };
  assert.equal(evaluateParityReport(singleF30Receipt, subsetNoMapSpec).passed, false);

  // Out-of-range frameMap [9, 30] against a 5-frame job MUST fail closed!
  const badRangePlan = validatePlan({
    requireParity: true,
    sequence: { ...subsetNoMapPlan.sequence, frameMap: [[9, 30]] },
  });
  const badRangeSpec = buildExpectedParitySpec({
    modelSha256: "revA",
    plan: badRangePlan,
    sequenceJob: job5,
    required: true,
  });
  assert.ok(badRangeSpec.specConflicts.some((c) => c.includes("frameMap")));
  assert.equal(evaluateParityReport(singleF30Receipt, badRangeSpec).passed, false);

  // Valid explicit subset frameMap [[2, 30]] MUST pass ONLY when receipt frame_map matches [[2, 30]]!
  const validMapPlan = validatePlan({
    requireParity: true,
    sequence: { ...subsetNoMapPlan.sequence, frameMap: [[2, 30]] },
  });
  const validMapSpec = buildExpectedParitySpec({
    modelSha256: "revA",
    plan: validMapPlan,
    sequenceJob: job5,
    required: true,
  });
  assert.deepEqual(validMapSpec.specConflicts, []);
  const mappedReceipt = {
    ...singleF30Receipt,
    shot_manifest_digest: validMapSpec.expectedShotDigest,
    frame_map: [[2, 30]],
  };
  assert.equal(evaluateParityReport(mappedReceipt, validMapSpec).passed, true);
  assert.equal(evaluateParityReport({ ...mappedReceipt, frame_map: undefined }, validMapSpec).passed, false);
  assert.equal(evaluateParityReport({ ...mappedReceipt, frame_map: [[0, 30]] }, validMapSpec).passed, false);

  // 7. Mapped cut markers conflict check: job5 ONLY marks ease="cut" on local frame 2, NOT local 0!
  //    Binding frames:[30], cuts:[30], frameMap:[[0, 30]] MUST fail closed!
  const wrongCutMapPlan = validatePlan({
    requireParity: true,
    sequence: { ...subsetNoMapPlan.sequence, frameMap: [[0, 30]] },
  });
  const wrongCutMapSpec = buildExpectedParitySpec({
    modelSha256: "revA",
    plan: wrongCutMapPlan,
    sequenceJob: job5,
    required: true,
  });
  assert.ok(
    wrongCutMapSpec.specConflicts.some((c) => c.includes("conflict with mapped sequenceJob cut markers")),
    `expected mapped cut conflict, got ${JSON.stringify(wrongCutMapSpec.specConflicts)}`,
  );
  const wrongCutReceipt = {
    ...singleF30Receipt,
    shot_manifest_digest: wrongCutMapSpec.expectedShotDigest,
    frame_map: [[0, 30]],
  };
  assert.equal(evaluateParityReport(wrongCutReceipt, wrongCutMapSpec).passed, false);
});

test("renderSequenceReel returns null clip for static turntable and rejects unknown explicit clip", async () => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "bd-reel-clip-"));
  try {
    // Build a minimal valid GLB with one animation clip `arm_cut_cycle`
    const bin = Buffer.alloc(64);
    bin.writeFloatLE(0, 0); bin.writeFloatLE(0, 4); bin.writeFloatLE(0, 8);
    bin.writeFloatLE(1, 12); bin.writeFloatLE(0, 16); bin.writeFloatLE(0, 20);
    bin.writeFloatLE(0, 24); bin.writeFloatLE(1, 28); bin.writeFloatLE(0, 32);
    bin.writeFloatLE(0, 36); bin.writeFloatLE(1, 40);
    const gltf = {
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: "box", mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      animations: [{
        name: "arm_cut_cycle",
        samplers: [{ input: 1, output: 0 }],
        channels: [{ sampler: 0, target: { node: 0, path: "translation" } }],
      }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
        { bufferView: 1, componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [1] },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36 },
        { buffer: 0, byteOffset: 36, byteLength: 8 },
      ],
      buffers: [{ byteLength: 64 }],
    };
    const jsonBuf = Buffer.from(JSON.stringify(gltf), "utf8");
    const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
    const jsonChunk = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
    const totalLen = 12 + 8 + jsonChunk.length + 8 + bin.length;
    const hdr = Buffer.alloc(12);
    hdr.write("glTF", 0, "ascii");
    hdr.writeUInt32LE(2, 4);
    hdr.writeUInt32LE(totalLen, 8);
    const jHdr = Buffer.alloc(8);
    jHdr.writeUInt32LE(jsonChunk.length, 0);
    jHdr.write("JSON", 4, "ascii");
    const bHdr = Buffer.alloc(8);
    bHdr.writeUInt32LE(bin.length, 0);
    bHdr.write("BIN\0", 4, "ascii");
    const glbPath = path.join(tmpDir, "rigid_arm.glb");
    await fs.writeFile(glbPath, Buffer.concat([hdr, jHdr, jsonChunk, bHdr, bin]));

    // Stub renderer that echoes valid dry-run JSON
    const stub = path.join(tmpDir, "fake_jolteon.sh");
    await fs.writeFile(stub, "#!/bin/sh\necho '{\"ok\":true}'\n", { mode: 0o755 });

    // 1. Static turntable on an animated GLB MUST return clip: null and produce zero specConflicts!
    const tt = await renderSequenceReel(tmpDir, {
      model: glbPath,
      mode: "turntable",
      frames: 8,
      dryRun: true,
      renderer: stub,
    });
    assert.equal(tt.clip, null);
    assert.equal(tt.jobSpec.camera_keys.some((k) => "rig_clip" in k), false);
    const ttSpec = buildExpectedParitySpec({
      modelSha256: "revTT",
      plan: validatePlan({ reel: { mode: "turntable", frames: 8 } }),
      sequenceJob: tt.jobSpec,
      effectiveRenderSettings: tt.effectiveRenderSettings,
      resolvedBackend: "metal+webgpu",
      resolvedClip: tt.clip,
      required: true,
    });
    assert.deepEqual(ttSpec.specConflicts, []);
    assert.equal(ttSpec.expectedClip, null);

    // 2. Explicit unknown clip in mode:"rig" MUST throw instead of substituting arm_cut_cycle!
    await assert.rejects(
      () => renderSequenceReel(tmpDir, {
        model: glbPath,
        mode: "rig",
        clip: "does-not-exist",
        dryRun: true,
        renderer: stub,
      }),
      /Unknown animation clip "does-not-exist"/,
    );

    // 3. Explicit clip in static turntable mode MUST throw instead of ignoring clip!
    await assert.rejects(
      () => renderSequenceReel(tmpDir, {
        model: glbPath,
        mode: "turntable",
        clip: "arm_cut_cycle",
        dryRun: true,
        renderer: stub,
      }),
      /Static turntable mode cannot bind animation clip/,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
