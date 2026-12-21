import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { starter } from "../src/environment/document.ts";
import { Field } from "../src/environment/field.ts";
import { generate } from "../src/environment/kernel.ts";
import { timeline as sampleEnvTimeline } from "../server/environment-timeline.mjs";
import {
  compileTravelProfile,
  createChassisDynamicsSolver,
  validateShotPhysics,
} from "../server/physics-motion.mjs";
import {
  analyzeShotCinematography,
  isValidCoherentCinematographyQa,
  validateEditorialCinematography,
} from "../server/cinematography.mjs";
import {
  buildTimelineMarkerRegistry,
  extractEnvironmentKinematicSamples,
  extractEnvironmentLocalMarkers,
  resolveSoundstageWithMarkers,
} from "../server/editorial-audio-markers.mjs";
import { deriveEditorialVerdicts } from "../server/editorial-notes.mjs";
import { soundIssues } from "../tools/film-qa/src/sound.mjs";
import { pcm24, render as renderSoundstage } from "../tools/film-qa/src/stage/mix.mjs";

const { instance } = await WebAssembly.instantiate(
  await fs.readFile(new URL("../src/environment/kernel.wasm", import.meta.url)),
  {},
);

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

// Completely unrelated synthetic environment (generic "rover" + "gate" on a straight flat track — zero Mountain Pass coupling).
function makeUnrelatedSyntheticEnv() {
  const doc = starter("mountain");
  doc.terrain.cells = 32;
  doc.terrain.span = 120;
  doc.paths = [{ id: "track_alpha", kind: "road", points: [[0, 0, 45], [0, 0, -45]], width: 10, shoulder: 16, crown: 0 }];
  doc.stage.corridors = [];
  doc.stage.lines = [];
  doc.stage.objects = [
    {
      id: "rover",
      label: "Rover",
      asset: "rover.glb",
      at: [0, 0, 30],
      scale: 1,
      yaw: 180,
      fixed: false,
      ride: { path: "track_alpha", diameter: 1.0, front: 2.0, rear: -2.0, axles: ["axle_f", "axle_r"], track: 1.8, eye: [0, 2, 1] },
    },
    {
      id: "gate",
      label: "Gate",
      asset: "gate.glb",
      at: [0, 0, -25],
      scale: 1,
      yaw: 0,
      fixed: true,
      opening: [6, 5],
    },
  ];
  const field = new Field(generate(instance.exports, JSON.stringify(doc)), doc.paths);
  const set = {
    motionVersion: 1,
    up: "+Y",
    units: "m",
    sky: false,
    layers: ["site.glb", "actors.glb"],
    lights: [{ id: "signal_a", at: [0, 4, -25], color: 0xffaa44, power: 40 }],
    camera: { eye: [-8, 3, 25], target: [0, 1.5, 10], fov: 42 },
    poses: [
      {
        id: "rover",
        station: 15,
        translation: [0, 0, 30],
        rotation: [0, 1, 0, 0],
        scale: 1,
        motion: {
          size: [2.0, 2.0, 4.4],
          center: [0, 1.0, 0],
          minY: 0,
          spin: 0,
          box: { x: 0, y: 0, z: 30, yaw: Math.PI, width: 2.0, depth: 4.4, height: 2.0, label: "Rover" },
          axles: [
            { name: "axle_f", position: [0, 0.5, 1.5], rotation: [0, 0, 0, 1] },
            { name: "axle_r", position: [0, 0.5, -1.5], rotation: [0, 0, 0, 1] },
          ],
        },
      },
      {
        id: "gate",
        translation: [0, 0, -25],
        rotation: [0, 0, 0, 1],
        scale: 1,
        pose: 1,
        motion: {
          size: [8, 5, 1.2],
          center: [0, 2.5, 0],
          minY: 0,
          spin: 0,
          axles: [],
          box: { x: 0, y: 0, z: -25, yaw: 0, width: 8, depth: 1.2, height: 5, label: "Gate" },
          clip: {
            duration: 2.0,
            tracks: [
              {
                name: "leaf_l",
                property: "position",
                step: false,
                position: [0, 0, 0],
                rotation: [0, 0, 0, 1],
                times: [0, 2.0],
                values: [0, 0, 0, -3, 0, 0],
              },
            ],
          },
        },
      },
    ],
  };
  return { doc, field, set };
}

test("M7 Pillar 1 (Cinematography): camera.direct follow/track, bad axis crossing, jump cut, tracking jerk, lost subject, motivated cutaway & reverse angle", () => {
  const { doc, field, set } = makeUnrelatedSyntheticEnv();
  const roverBox = { size: [2.0, 2.0, 4.4], center: [0, 1.0, 0] };

  // Shot A: opt-in camera.direct follow_offset on -X side (rover moving +station = toward -Z)
  const resA = sampleEnvTimeline(doc, field, set, {
    version: 1,
    fps: 24,
    frames: 36,
    size: [1280, 720],
    travel: { actor: "rover", keys: [[0, 12], [1.5, 24]] },
    camera: {
      direct: {
        mode: "follow_offset",
        subject: "rover",
        space: "world",
        offset: [-6.5, 2.0, -5.0],
        aim_offset: [0, 1.2, 0],
        lead_m: 1.4,
        damping_s: 0.25,
        fov: 40,
      },
    },
  });
  const cineA = analyzeShotCinematography(resA.frames, { fps: 24, subjectId: "rover", subjectBox: roverBox });
  assert.equal(cineA.ok, true, `Directed shot A must pass: ${JSON.stringify(cineA.defects)}`);
  assert.ok(cineA.minVisibleFraction > 0.7, `Subject must stay cleanly visible (${cineA.minVisibleFraction})`);

  // Shot B (Good same-side tracking on -X side, different angle/scale -> passes!)
  const resBGood = sampleEnvTimeline(doc, field, set, {
    version: 1,
    fps: 24,
    frames: 36,
    size: [1280, 720],
    travel: { actor: "rover", keys: [[0, 24], [1.5, 36]] },
    camera: {
      direct: {
        mode: "track_from",
        subject: "rover",
        eye_keys: [[0, -4.8, 1.1, 14.0], [1.5, -4.4, 1.2, 4.0]],
        aim_offset: [0, 1.1, 0],
        lead_m: 0.8,
        damping_s: 0.2,
        fov: 35,
      },
    },
  });
  const cineBGood = analyzeShotCinematography(resBGood.frames, { fps: 24, subjectId: "rover", subjectBox: roverBox });
  assert.equal(cineBGood.ok, true);

  // Shot B (BAD unmotivated 180-deg crossing to +X side -> CAUGHT!)
  const resBCross = sampleEnvTimeline(doc, field, set, {
    version: 1,
    fps: 24,
    frames: 36,
    size: [1280, 720],
    travel: { actor: "rover", keys: [[0, 24], [1.5, 36]] },
    camera: {
      direct: {
        mode: "follow_offset",
        subject: "rover",
        space: "world",
        offset: [6.5, 2.0, -5.0], // flipped to +X!
        aim_offset: [0, 1.2, 0],
        fov: 40,
      },
    },
  });
  const cineBCross = analyzeShotCinematography(resBCross.frames, { fps: 24, subjectId: "rover", subjectBox: roverBox });
  const badCrossQa = validateEditorialCinematography([
    { id: "shot_a", cinematography: cineA },
    { id: "shot_b_cross", cinematography: cineBCross },
  ]);
  assert.equal(badCrossQa.ok, false);
  assert.ok(badCrossQa.defects.some((d) => d.type === "axis_crossing"), "Unmotivated 180-deg crossing MUST be flagged");

  // Fake reverse_angle on a minor 10-deg side-shift is rejected as invalid_reverse_angle!
  const fakeReverseQa = validateEditorialCinematography([
    { id: "shot_a", cinematography: cineA },
    { id: "shot_b_fake_rev", direction: { reverse_angle: true }, cinematography: cineBGood },
  ]);
  assert.equal(fakeReverseQa.ok, false);
  assert.ok(fakeReverseQa.defects.some((d) => d.type === "invalid_reverse_angle"));

  // Genuine motivated reverse angle (behind rover looking toward -Z) PASSES!
  const resRev = sampleEnvTimeline(doc, field, set, {
    version: 1,
    fps: 24,
    frames: 36,
    size: [1280, 720],
    travel: { actor: "rover", keys: [[0, 36], [1.5, 48]] },
    camera: {
      direct: {
        mode: "follow_offset",
        subject: "rover",
        space: "world",
        offset: [3.2, 2.2, 8.5], // behind rover looking forward (-Z), opposite hemisphere!
        aim_offset: [0, 1.3, -2.0],
        fov: 42,
      },
    },
  });
  const cineRev = analyzeShotCinematography(resRev.frames, {
    fps: 24,
    subjectId: "rover",
    subjectBox: roverBox,
    direction: { reverse_angle: true },
  });

  // Motivated cutaway to gate (rover offscreen!) PASSES AND preserves pre-cutaway line!
  const resCutaway = sampleEnvTimeline(doc, field, set, {
    version: 1,
    fps: 24,
    frames: 24,
    size: [1280, 720],
    clips: { gate: [[0, 0], [1, 0.8]] },
    camera: { keys: [[0, -4, 2.2, -16, 0, 2.5, -25, 38], [1, -3.5, 2.3, -17, 0, 2.5, -25, 36]] },
  });
  const cineCutaway = analyzeShotCinematography(resCutaway.frames, {
    fps: 24,
    subjectId: "gate",
    direction: { cutaway: true, subject: "gate" },
  });
  assert.equal(cineCutaway.ok, true);

  const goodSeq = validateEditorialCinematography([
    { id: "s1", cinematography: cineA },
    { id: "s2_cutaway", direction: { cutaway: true, subject: "gate" }, cinematography: cineCutaway },
    { id: "s3_same_side", cinematography: cineBGood },
    { id: "s4_reverse", direction: { reverse_angle: true }, cinematography: cineRev },
  ]);
  assert.equal(goodSeq.ok, true, `Motivated cutaway + same-side + genuine reverse must pass: ${JSON.stringify(goodSeq.defects)}`);
  assert.equal(isValidCoherentCinematographyQa(goodSeq, { expectedVerifyCinematography: true }), true);

  // Jump cut / repeated view caught!
  const jumpCutQa = validateEditorialCinematography([
    { id: "s1", cinematography: cineA },
    { id: "s1_repeat", cinematography: { ...cineA, startEye: cineA.endEye, startFwd: cineA.endFwd, startFootprint: cineA.endFootprint } },
  ]);
  assert.equal(jumpCutQa.ok, false);
  assert.ok(jumpCutQa.defects.some((d) => d.type === "jump_cut_repeated_view"));

  // Tracking jerk & lost subject negative controls caught!
  const jerkyFrames = resA.frames.map((f, idx) =>
    idx === 15 ? { ...f, target: [f.target[0] + 14, f.target[1], f.target[2]] } : f,
  );
  const jerkRes = analyzeShotCinematography(jerkyFrames, { fps: 24, subjectId: "rover", subjectBox: roverBox });
  assert.equal(jerkRes.ok, false);
  assert.ok(jerkRes.defects.some((d) => d.type === "tracking_jerk"));

  const lostFrames = resA.frames.map((f) => ({ ...f, target: [f.eye[0], f.eye[1], f.eye[2] + 20] }));
  const lostRes = analyzeShotCinematography(lostFrames, { fps: 24, subjectId: "rover", subjectBox: roverBox });
  assert.equal(lostRes.ok, false);
  assert.ok(lostRes.defects.some((d) => d.type === "lost_subject"));

  // Contradictory cinematographyQa blocked by coherence guard & release gate!
  const fakeCineQa = { ...badCrossQa, ok: true, defectCount: 0, defects: [] };
  assert.equal(isValidCoherentCinematographyQa(fakeCineQa, { expectedVerifyCinematography: true }), false);
  const verdict = deriveEditorialVerdicts({
    accepted: {
      verified: true,
      manifest: {
        artifacts: { "film.mp4": { sha256: "a".repeat(64) } },
        metadata: {
          summary: { framesTotal: 36 },
          shots: [{ id: "s1", framesTotal: 36 }],
          qa: {
            ok: true,
            blockers: [],
            video: { frames: 36, videoStreamMatched: true },
            filmQa: { schema: "bluedraft.editorial.filmqa.v1", enabled: true, ok: true, allowBlackout: false, allowWhiteout: false, framesScanned: 36, defectCount: 0, advisoryCount: 0, defects: [], advisories: [] },
            cinematographyQa: fakeCineQa,
          },
        },
      },
    },
  });
  assert.equal(verdict.release.ready, false);
});

test("M7 Pillar 2 (Physical Believability): kinematic brake_to_stop -> full stop hold -> accelerate with chassis load/settle, zero wheel skating, and animated light_keys", () => {
  const { doc, field, set } = makeUnrelatedSyntheticEnv();

  // Compile and verify exact kinematics: cruise -> brake_to_stop -> full 0.75s hold -> accelerate!
  const prof = compileTravelProfile({
    start_station: 12,
    start_speed_mps: 8.0,
    segments: [
      { kind: "cruise", duration_s: 0.5 },
      { kind: "brake_to_stop", duration_s: 1.25 },
      { kind: "hold", duration_s: 0.75 },
      { kind: "accelerate", duration_s: 1.0, target_speed_mps: 6.0 },
    ],
  });
  assert.equal(prof.totalDurationS, 3.5);
  assert.equal(prof.evaluate(1.75).v, 0);
  assert.equal(prof.evaluate(2.1).v, 0);
  assert.equal(prof.evaluate(2.1).s, prof.evaluate(1.75).s, "Full stop hold must keep exact stationary station");
  assert.ok(Math.abs(prof.evaluate(3.5).v - 6.0) < 1e-6);

  // Verify chassis dynamics produces nose-down pitch during braking and rear squat during launch!
  const dyn = createChassisDynamicsSolver({ pitch_per_g_deg: 3.0, settle_hz: 2.0, settle_zeta: 0.55 });
  const brakeState = dyn.stepTo(0.4, -4.5, 4.0);
  assert.ok(brakeState.pitchDeltaRad > 0.01, `Braking must pitch nose down (+rad), got ${brakeState.pitchDeltaRad}`);
  const launchState = dyn.stepTo(1.8, 3.5, 2.0);
  assert.ok(launchState.pitchDeltaRad < -0.005, `Acceleration must squat rear (-rad), got ${launchState.pitchDeltaRad}`);

  // Run full environment timeline with travel.profile + travel.dynamics + animated light_keys!
  const plan = {
    version: 1,
    fps: 24,
    frames: 84, // 3.5s
    size: [1280, 720],
    travel: {
      actor: "rover",
      profile: {
        start_station: 12,
        start_speed_mps: 8.0,
        segments: [
          { kind: "cruise", duration_s: 0.5 },
          { kind: "brake_to_stop", duration_s: 1.25 },
          { kind: "hold", duration_s: 0.75 },
          { kind: "accelerate", duration_s: 1.0, target_speed_mps: 6.0 },
        ],
      },
      dynamics: { pitch_per_g_deg: 2.6, heave_per_g_m: 0.03, settle_hz: 2.0, settle_zeta: 0.55 },
    },
    light_keys: {
      signal_a: [[0, 0.05], [2.1, 0.05], [2.25, 2.0], [3.5, 2.0]],
    },
    camera: {
      direct: {
        mode: "track_from",
        subject: "rover",
        eye: [-7.5, 2.0, 20.0],
        aim_offset: [0, 1.1, 0],
        fov: 40,
      },
    },
  };
  const evalRes = sampleEnvTimeline(doc, field, set, plan);
  const phys = validateShotPhysics(evalRes.frames, { fps: 24, wheelDiameter: 1.0, actorId: "rover" });
  assert.equal(phys.ok, true, `Physical motion must pass: ${JSON.stringify(phys.defects)}`);
  assert.equal(phys.hasFullStop, true, "Must verify a definite full stop with still wheels & body");
  assert.ok(phys.maxWheelSlipM < 0.01, `Wheel roll must match arc length with zero skating (slip=${phys.maxWheelSlipM})`);
  assert.equal(evalRes.frames[0].light_weights.signal_a, 0.05);
  assert.equal(evalRes.frames[60].light_weights.signal_a, 2.0);

  // Action markers emit travel:stop, travel:launch, and light:signal_a:key:2!
  const markers = extractEnvironmentLocalMarkers(plan, evalRes.frames);
  assert.ok(markers.some((m) => m.suffix === "travel:stop" && Math.abs(m.localTimeS - 1.75) < 1e-4));
  assert.ok(markers.some((m) => m.suffix === "travel:launch" && Math.abs(m.localTimeS - 2.5) < 1e-4));
  assert.ok(markers.some((m) => m.suffix === "light:signal_a:key:2" && Math.abs(m.localTimeS - 2.25) < 1e-4));

  // Negative control: frozen wheels while body translates -> caught as wheel_skating!
  const skatedFrames = evalRes.frames.map((f) => ({
    ...f,
    actors: {
      rover: {
        ...f.actors.rover,
        pivots: evalRes.frames[0].actors.rover.pivots, // frozen wheels!
      },
    },
  }));
  const skateQa = validateShotPhysics(skatedFrames, { fps: 24, wheelDiameter: 1.0, actorId: "rover" });
  assert.equal(skateQa.ok, false);
  assert.ok(skateQa.defects.some((d) => d.type === "wheel_skating"));
});

test("M7 Pillar 3 (Movement-Driven Soundstage): legacy bit-exactness, drive_from speed/load pitch+gain+lowpass, per-event reverb_db, and marker-bound tracks", () => {
  // 1. Legacy soundstage without new optional fields renders deterministically & cleanly!
  const legacyScene = {
    schema: "bluedraft.soundstage.v1",
    duration: 2.0,
    seed: 101,
    listener: { position: [0, 1.5, 0], right: [1, 0, 0] },
    room: { min: [-20, 0, -20], max: [20, 10, 20], tail_db: -20, decay_s: 0.45 },
    events: [
      { id: "tone_a", voice: "tone", at: 0.1, duration: 0.5, position: [-2, 1.5, -3], gain_db: -8, pitch_hz: 220 },
      { id: "hit_b", voice: "metal", at: 0.8, duration: 0.3, position: [1, 1.5, -2], gain_db: -6, pitch_hz: 440 },
    ],
  };
  const leg1 = renderSoundstage(legacyScene);
  const leg2 = renderSoundstage(legacyScene);
  assert.equal(sha(pcm24(leg1.l, leg1.r)), sha(pcm24(leg2.l, leg2.r)));

  // 2. Movement-driven `drive_from` bound to evaluated synthetic kinematics (cruise -> brake -> full stop -> launch)
  const { doc, field, set } = makeUnrelatedSyntheticEnv();
  const plan = {
    version: 1,
    fps: 24,
    frames: 84, // 3.5s
    size: [1280, 720],
    travel: {
      actor: "rover",
      profile: {
        start_station: 12,
        start_speed_mps: 8.0,
        segments: [
          { kind: "cruise", duration_s: 0.5 },
          { kind: "brake_to_stop", duration_s: 1.25 },
          { kind: "hold", duration_s: 0.75 },
          { kind: "accelerate", duration_s: 1.0, target_speed_mps: 6.0 },
        ],
      },
    },
    camera: { keys: [[0, -7, 2, 20, 0, 1, 10, 40], [3.5, -7, 2, 10, 0, 1, 0, 40]] },
  };
  const evalRes = sampleEnvTimeline(doc, field, set, plan);
  const kin = extractEnvironmentKinematicSamples(plan, evalRes.frames);
  const markers = extractEnvironmentLocalMarkers(plan, evalRes.frames);
  const reg = buildTimelineMarkerRegistry(
    { fps: 24, shots: [{ id: "s1", kind: "environment_shot" }] },
    [{ id: "s1", kind: "environment_shot", framesTotal: 84, duration: 3.5, actionMarkers: markers, kinematicSamples: kin }],
    3.5,
  );

  // Seamless looping warm synthetic recording WAV (1s mono 48kHz)
  const sr = 48000;
  const loopWav = new Float32Array(sr);
  for (let i = 0; i < sr; i++) {
    loopWav[i] = 0.5 * Math.sin((2 * Math.PI * 64 * i) / sr) + 0.25 * Math.sin((2 * Math.PI * 128 * i) / sr);
  }
  const recordings = new Map([["engine_loop.wav", loopWav]]);

  const rawDynamicScene = {
    schema: "bluedraft.soundstage.v1",
    duration: 3.5,
    seed: 202,
    listener: { position: [0, 1.5, 0], right: [1, 0, 0] },
    room: { min: [-25, 0, -25], max: [25, 12, 25], tail_db: -18, decay_s: 0.5 },
    events: [
      {
        id: "driven_engine",
        voice: "recording",
        recording: "engine_loop.wav",
        loop: true,
        marker: "timeline:start",
        end_marker: "timeline:end",
        end_offset_s: -0.05,
        clamp: true,
        position: [0, 1.2, -3.0],
        gain_db: -4,
        reverb_db: -100, // dry close engine!
        drive_from: {
          actor: "rover",
          speed_ref: 8.0,
          pitch_idle: 0.68,
          pitch_max: 1.25,
          gain_idle_db: -10,
          gain_max_db: 0,
          load_gain_db: 3.0,
          lowpass_idle_hz: 450,
          lowpass_max_hz: 3200,
        },
      },
      {
        id: "ambient_space",
        voice: "air",
        marker: "timeline:start",
        end_marker: "timeline:end",
        end_offset_s: -0.05,
        clamp: true,
        position: [0, 3.0, -5.0],
        gain_db: -18,
        reverb_db: -12, // reverberant space!
        lowpass_track_markers: [
          { marker: "shot:s1:start", value: 4000 },
          { marker: "shot:s1:travel:stop", value: 1200 },
        ],
      },
    ],
  };

  const resolved = resolveSoundstageWithMarkers(rawDynamicScene, reg, 3.5);
  const drivenEv = resolved.scene.events.find((e) => e.id === "driven_engine");
  assert.ok(Array.isArray(drivenEv.pitch_track) && drivenEv.pitch_track.length > 10);
  assert.ok(Array.isArray(drivenEv.gain_track) && drivenEv.gain_track.length > 10);
  assert.ok(Array.isArray(drivenEv.lowpass_track) && drivenEv.lowpass_track.length > 10);

  const rendered = renderSoundstage(resolved.scene, recordings);
  const rmsWindow = (t0, t1) => {
    let sq = 0, n = 0;
    for (let i = Math.floor(t0 * sr); i < Math.floor(t1 * sr); i++) {
      sq += rendered.l[i] ** 2 + rendered.r[i] ** 2;
      n += 2;
    }
    return 20 * Math.log10(Math.sqrt(sq / Math.max(1, n)) + 1e-12);
  };
  const cruiseRms = rmsWindow(0.1, 0.5);
  const idleRms = rmsWindow(1.85, 2.40);
  const launchRms = rmsWindow(2.70, 3.30);
  assert.ok(cruiseRms - idleRms > 4.0, `Engine must drop clearly during full-stop idle (cruise=${cruiseRms.toFixed(2)} vs idle=${idleRms.toFixed(2)})`);
  assert.ok(launchRms - idleRms > 4.0, `Engine must swell cleanly on launch acceleration (launch=${launchRms.toFixed(2)} vs idle=${idleRms.toFixed(2)})`);

  // 3. Regression guard: soundIssues() must not throw when fast zero-retrace remix media omits `keyframes`.
  const fastMedia = { info: { fps: 24, duration: 2.0, frames: 48 }, pts: Array.from({ length: 48 }, (_, i) => i / 24) };
  const issuesNoKeyframes = soundIssues(
    {
      breaks: [],
      startMs: 0,
      tailMs: 0,
      correlationLR: 0.9,
      reference: { checked: 2, matched: 1, windows: [{ time: 0.5, state: "uncertain", lagMs: 0 }] },
    },
    fastMedia,
  );
  assert.equal(issuesNoKeyframes.length, 1);
  assert.equal(issuesNoKeyframes[0].type, "audioUncertain");
  assert.equal(issuesNoKeyframes[0].keyframe, false);
});

test("M7 Iteration 2 Regressions: suspension-aware dynamics, signed angular jerk, missing poses, invalid neutral axis, tone pitch_track & single-strike non-wrap", () => {
  const { doc, field, set } = makeUnrelatedSyntheticEnv();

  // 1. Aggressive chassis dynamics must be bounded strictly below the +/-0.14 rigid-axle suspension clamp
  const hardBrakePlan = {
    version: 1,
    fps: 24,
    frames: 36,
    size: [1280, 720],
    travel: {
      actor: "rover",
      profile: {
        start_station: 15,
        start_speed_mps: 9.0,
        segments: [
          { kind: "brake_to_stop", duration_s: 1.0, end_station: 20.5 },
          { kind: "hold", duration_s: 0.5 },
        ],
      },
      dynamics: { pitch_per_g_deg: 9.0, heave_per_g_m: 0.12, settle_hz: 1.9, settle_zeta: 0.45 },
    },
    camera: { keys: [[0, -8, 2, 20, 0, 1, 10, 40], [1.5, -8, 2, 12, 0, 1, 5, 40]] },
  };
  const brakeSample = sampleEnvTimeline(doc, field, set, hardBrakePlan);
  const baseAxleY = Object.fromEntries(set.poses[0].motion.axles.map((a) => [a.name, a.position[1]]));
  for (const fr of brakeSample.frames) {
    const pivots = fr.actors?.rover?.pivots || {};
    for (const [pname, piv] of Object.entries(pivots)) {
      const dy = Math.abs((piv.translation?.[1] ?? 0) - (baseAxleY[pname] ?? 0));
      assert.ok(dy < 0.136, `Suspension-aware clamp failed on ${pname}: |dy|=${dy} >= 0.136`);
    }
  }

  // 2. Impossible brake overshoot rejected analytically
  assert.throws(
    () =>
      compileTravelProfile(
        {
          start_station: 9.0,
          start_speed_mps: 5.0,
          segments: [{ kind: "brake_to_stop", duration_s: 2.0, end_station: 9.1 }],
        },
        { min: 0, max: 10 },
      ),
    /overshoot|outside/i,
  );

  // 3. Cinematography: signed 3D angular jerk catches equal/opposite alternating pan oscillation
  const oscFrames = Array.from({ length: 12 }, (_, i) => {
    const yaw = (i % 2 === 0 ? 1 : -1) * 0.08;
    return {
      eye: [0, 1.5, 5],
      target: [Math.sin(yaw) * 10, 1.5, 5 - Math.cos(yaw) * 10],
      fov: 40,
      actors: { rover: { translation: [0, 0, -5], rotation: [0, 0, 0, 1], scale: 1 } },
    };
  });
  const oscQa = analyzeShotCinematography(oscFrames, { fps: 24, subjectId: "rover", maxAimAccelDegS2: 180 });
  assert.equal(oscQa.ok, false);
  assert.ok(oscQa.defects.some((d) => d.type === "tracking_jerk"), "Must catch alternating equal/opposite pan oscillation");

  // 4. Cinematography: completely missing explicit subject fails with lost_subject
  const missingFrames = Array.from({ length: 8 }, () => ({
    eye: [0, 1.5, 5],
    target: [0, 1.5, -5],
    fov: 40,
    actors: {},
  }));
  const missingQa = analyzeShotCinematography(missingFrames, { fps: 24, subjectId: "ghost_actor" });
  assert.equal(missingQa.ok, false);
  assert.ok(missingQa.defects.some((d) => d.type === "lost_subject"));

  // 5. Cinematography: neutral_axis=true cannot mask an actual 180-deg crossing
  const sideA = Array.from({ length: 10 }, (_, i) => ({
    eye: [-8, 2, -i * 0.2],
    target: [0, 1, -i * 0.2],
    fov: 40,
    actors: { rover: { translation: [0, 0, -i * 0.4], rotation: [0, 1, 0, 0], scale: 1 } },
  }));
  const sideB = Array.from({ length: 10 }, (_, i) => ({
    eye: [8, 2, -4 - i * 0.2],
    target: [0, 1, -4 - i * 0.2],
    fov: 40,
    actors: { rover: { translation: [0, 0, -4 - i * 0.4], rotation: [0, 1, 0, 0], scale: 1 } },
  }));
  const qA = analyzeShotCinematography(sideA, { fps: 24, subjectId: "rover" });
  const qB = analyzeShotCinematography(sideB, { fps: 24, subjectId: "rover", direction: { neutral_axis: true } });
  const seqNeutral = validateEditorialCinematography(
    [
      { id: "a", kind: "environment_shot", cinematography: qA, direction: { subject: "rover" } },
      { id: "b", kind: "environment_shot", cinematography: qB, direction: { subject: "rover", neutral_axis: true } },
    ],
    { enabled: true },
  );
  assert.equal(seqNeutral.ok, false);
  assert.ok(seqNeutral.defects.some((d) => d.type === "invalid_neutral_axis" || d.type === "axis_crossing"));

  // 6. Soundstage: tone honors pitch_track (500Hz * 1.5 = ~750Hz), pulse rejects pitch_track, recording without loop stays single-strike
  const sr = 48000;
  const toneScene = {
    schema: "bluedraft.soundstage.v1",
    duration: 0.4,
    seed: 1,
    listener: { position: [0, 0, 0], right: [1, 0, 0] },
    events: [
      {
        id: "pitched_tone",
        voice: "tone",
        at: 0,
        duration: 0.35,
        position: [0, 0, -1],
        pitch_hz: 500,
        gain_db: -6,
        pitch_track: [[0, 1.5], [0.35, 1.5]],
      },
    ],
  };
  const toneOut = renderSoundstage(toneScene, new Map());
  let zc = 0;
  for (let i = Math.round(0.08 * sr); i < Math.round(0.28 * sr); i++) {
    if (toneOut.l[i - 1] <= 0 && toneOut.l[i] > 0) zc++;
  }
  const estHz = zc / 0.2;
  assert.ok(estHz > 710 && estHz < 790, `Expected tone pitch_track=1.5 around 750Hz, got ${estHz.toFixed(1)}Hz`);

  assert.throws(
    () =>
      renderSoundstage(
        {
          schema: "bluedraft.soundstage.v1",
          duration: 0.3,
          seed: 1,
          listener: { position: [0, 0, 0], right: [1, 0, 0] },
          events: [{ id: "bad_pulse", voice: "pulse", at: 0, duration: 0.2, position: [0, 0, -1], pitch_track: [[0, 1.2]] }],
        },
        new Map(),
      ),
    /pitch_track/i,
  );

  const strike = new Float32Array(Math.round(0.1 * sr));
  for (let i = 0; i < 400; i++) strike[i] = Math.exp(-i / 60) * Math.sin(i * 0.2);
  const recMap = new Map([["hit.wav", strike]]);
  const singleOut = renderSoundstage(
    {
      schema: "bluedraft.soundstage.v1",
      duration: 0.3,
      seed: 1,
      listener: { position: [0, 0, 0], right: [1, 0, 0] },
      events: [{ id: "once", voice: "recording", recording: "hit.wav", at: 0, duration: 0.25, position: [0, 0, -1], gain_db: -3, pitch_track: [[0, 2.0]] }],
    },
    recMap,
  );
  let tailPeak = 0;
  for (let i = Math.round(0.07 * sr); i < Math.round(0.25 * sr); i++) {
    tailPeak = Math.max(tailPeak, Math.abs(singleOut.l[i]), Math.abs(singleOut.r[i]));
  }
  assert.ok(tailPeak < 1e-4, `One-shot pitched recording must not wrap/repeat without loop:true (tailPeak=${tailPeak})`);
});
