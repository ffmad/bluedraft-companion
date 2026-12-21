import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { starter } from "../src/environment/document.ts";
import { Field } from "../src/environment/field.ts";
import { generate } from "../src/environment/kernel.ts";
import { timeline as sampleEnvTimeline } from "../server/environment-timeline.mjs";
import { finishKey, frameKey, openShotCache, rawGeometryKey, rawStamp, sha } from "../server/environment-shot-cache.mjs";
import {
  aggregateTimelineMotionQa,
  analyzeEnvironmentFramesMotion,
  isValidCoherentMotionQa,
  normalizeDeclaredHolds,
} from "../server/motion-qa.mjs";
import {
  buildTimelineMarkerRegistry,
  extractEnvironmentLocalMarkers,
  extractReelLocalMarkers,
  resolveSoundstageWithMarkers,
} from "../server/editorial-audio-markers.mjs";
import {
  isValidCoherentContinuityQa,
  planContinuousSequence,
  summarizeEnvironmentShotContinuity,
  validateEditorialContinuity,
} from "../server/editorial-continuity.mjs";
import { planSequenceReelJob, resolveProjectGlb } from "../server/sequence-reel.mjs";
import { buildEditorial, EDITORIAL_SCHEMA } from "../server/editorial.mjs";
import { deriveEditorialVerdicts } from "../server/editorial-notes.mjs";

const exec = promisify(execFile);
const { instance } = await WebAssembly.instantiate(
  await fs.readFile(new URL("../src/environment/kernel.wasm", import.meta.url)),
  {},
);

async function tempDir(t, prefix = "bd-m6-") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function makeColorClip(outPath, { color = "0x335577", frames = 24, fps = 24, size = [320, 180] } = {}) {
  const dur = (frames / fps).toFixed(6);
  const ts = Math.round(fps) * 512;
  await exec("ffmpeg", [
    "-hide_banner", "-nostdin", "-v", "error",
    "-f", "lavfi",
    "-i", `color=c=${color}:s=${size[0]}x${size[1]}:r=${fps}:d=${dur}`,
    "-frames:v", String(frames),
    "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p",
    "-video_track_timescale", String(ts),
    "-movflags", "+faststart",
    "-y", outPath,
  ]);
  return outPath;
}

async function makeWav(outPath, durationS, rate = 48000, channels = 2) {
  await exec("ffmpeg", [
    "-hide_banner", "-nostdin", "-v", "error",
    "-f", "lavfi",
    "-i", `sine=frequency=220:sample_rate=${rate}:duration=${durationS}`,
    "-t", durationS.toFixed(6),
    "-c:a", "pcm_s24le", "-ar", String(rate), "-ac", String(channels),
    "-y", outPath,
  ]);
  return outPath;
}

function makeSyntheticEnv() {
  const doc = starter("blank");
  Object.assign(doc.terrain, { span: 64, cells: 96 });
  doc.paths.push({
    id: "track",
    kind: "road",
    width: 5,
    shoulder: 1,
    crown: 0,
    points: [
      [0, 0, 26],
      [0, 0, 11],
      [0, 0, 0],
    ],
  });
  doc.stage.objects = [
    {
      id: "A",
      label: "Cart",
      at: [0, 0, 22],
      scale: 1,
      yaw: 0,
      ride: {
        path: "track",
        front: 1,
        rear: -1,
        track: 1.5,
        diameter: 1,
        axles: ["spin"],
        eye: [0, 1.25, 0],
        lamps: [],
      },
    },
    { id: "B", label: "Hatch", at: [0, 0, 14], scale: 1, yaw: 0, opening: [4, 5] },
  ];
  const field = new Field(generate(instance.exports, JSON.stringify(doc)));
  const rotation = [0, 0, 0, 1];
  const position = [0, 0, 0];
  const set = {
    motionVersion: 1,
    up: "+Y",
    units: "m",
    camera: { eye: [-7, 3, 25], target: [0, 2, 9], fov: 40 },
    weatherSeconds: 0,
    layers: ["site.glb", "actors.glb"],
    lights: [{ id: "practical_1", mount: "A" }],
    poses: [
      {
        id: "A",
        station: 4,
        motion: {
          box: { x: 0, y: 0, z: 22, yaw: 0, width: 2, depth: 4, height: 2, label: "Cart" },
          axles: [{ name: "spin", position: [0, 0.5, 0], rotation }],
          spin: 0,
          size: [2, 2, 4],
          minY: 0,
          center: [0, 1, 0],
        },
      },
      {
        id: "B",
        translation: [0, 0, 14],
        rotation,
        scale: 1,
        pose: 0,
        motion: {
          box: { x: 0, y: 0, z: 14, yaw: 0, width: 6, depth: 0.3, height: 5, label: "Hatch" },
          clip: {
            duration: 2,
            tracks: [
              {
                name: "part",
                property: "position",
                times: [0, 1, 2],
                values: [0, 0, 0, 1, 0, 0, 2, 0, 0],
                position,
                rotation,
              },
            ],
          },
        },
      },
    ],
  };
  return { doc, field, set };
}

test("Improvement 1: Generic motion-aware QA detects late 1s stalls through moving weather while keeping static scenes and intentional holds safe", () => {
  const { doc, field, set } = makeSyntheticEnv();

  // Case A: Original 1s late hold bug (48 frames @ 24fps = 2.0s, keys stop at 1.0s) WITH moving weather!
  const stalledPlan = {
    version: 1,
    fps: 24,
    frames: 48,
    air: true,
    weather: { precipitation: 0.85, mist: 0.5 },
    travel: { actor: "A", keys: [[0, 4], [1.0, 20]] },
    clips: { B: [[0, 0], [0.25, 1.0], [1.0, 1.0]] },
    camera: { keys: [[0, -7, 3, 25, 0, 2, 9, 40], [1.0, -5, 2.8, 22, 0, 2, 6, 40]] },
  };
  const stalledFrames = sampleEnvTimeline(doc, field, set, stalledPlan).frames;
  // Simulate identical raw plates for frames 24..47 while composited weather frames are all distinct!
  const rawRenderFrames = stalledFrames.map((f) => ({
    frame: f.frame,
    response: {
      frame: f.frame,
      png_sha256: sha(f.frame >= 24 ? "held-plate" : `moving-${f.frame}`),
      depth_sha256: sha(f.frame >= 24 ? "held-depth" : `depth-${f.frame}`),
      mask_sha256: sha(f.frame >= 24 ? "held-mask" : `mask-${f.frame}`),
    },
  }));
  const compositedFrames = stalledFrames.map((f) => ({
    frame: f.frame,
    png_sha256: sha(`snow-composited-${f.frame}`),
  }));

  const stallReport = analyzeEnvironmentFramesMotion(stalledFrames, {
    fps: 24,
    plan: stalledPlan,
    rawRenderFrames,
    compositedFrames,
  });
  assert.equal(stallReport.ok, false);
  assert.equal(stallReport.defects.length, 1);
  assert.equal(stallReport.defects[0].type, "motion_stall");
  assert.equal(stallReport.defects[0].fromFrame, 24);
  assert.equal(stallReport.defects[0].toFrame, 47);
  assert.equal(stallReport.defects[0].weatherMasked, true);
  assert.equal(stallReport.defects[0].plateEvidence.rawUniquePlates, 1);
  assert.equal(stallReport.defects[0].plateEvidence.compositedUniqueFrames, 24);

  // Case B: Explicit intentional hold makes the exact same 1s hold SAFE!
  const intentionalReport = analyzeEnvironmentFramesMotion(stalledFrames, {
    fps: 24,
    plan: stalledPlan,
    holds: [{ start_s: 1.0, end_s: 2.0, reason: "dramatic settle" }],
    rawRenderFrames,
    compositedFrames,
  });
  assert.equal(intentionalReport.ok, true);
  assert.equal(intentionalReport.defects.length, 0);
  assert.equal(intentionalReport.intentionalHolds.length, 1);
  assert.equal(intentionalReport.sceneMotionClass, "moving_with_intentional_hold");

  // Case C: Genuinely static scene (locked camera, no moving actors, moving snow) is SAFE!
  const staticPlan = {
    version: 1,
    fps: 24,
    frames: 48,
    air: true,
    weather: { precipitation: 0.9, mist: 0.6 },
    camera: { keys: [[0, -7, 3, 25, 0, 2, 9, 40]] },
  };
  const staticFrames = sampleEnvTimeline(doc, field, set, staticPlan).frames;
  const staticReport = analyzeEnvironmentFramesMotion(staticFrames, { fps: 24, plan: staticPlan });
  assert.equal(staticReport.ok, true);
  assert.equal(staticReport.sceneMotionClass, "static");
  assert.equal(staticReport.defects.length, 0);

  // Case D: Full-interval continuous motion passes cleanly!
  const smoothPlan = {
    version: 1,
    fps: 24,
    frames: 48,
    air: true,
    travel: { actor: "A", keys: [[0, 4], [2.0, 20]] },
    clips: { B: [[0, 0], [0.4, 1.0], [2.0, 1.0]] },
    camera: { keys: [[0, -7, 3, 25, 0, 2, 9, 40], [2.0, -5, 2.8, 22, 0, 2, 6, 40]] },
  };
  const smoothFrames = sampleEnvTimeline(doc, field, set, smoothPlan).frames;
  const smoothReport = analyzeEnvironmentFramesMotion(smoothFrames, { fps: 24, plan: smoothPlan });
  assert.equal(smoothReport.ok, true);
  assert.equal(smoothReport.defects.length, 0);
  assert.equal(smoothReport.movingFraction, 1);
  // Clip B resting at 1.0 end-stop while cart+camera move is an advisory, NOT a defect!
  assert.ok(smoothReport.advisories.some((a) => a.type === "channel_endstop_hold" && a.channel === "rig:B"));

  // Case E: Materially different control — single-channel unintended camera stall while actor continues moving!
  const camStallPlan = {
    version: 1,
    fps: 24,
    frames: 48,
    air: true,
    travel: { actor: "A", keys: [[0, 4], [2.0, 20]] },
    clips: { B: [[0, 0], [0.3, 1.0]] },
    camera: { keys: [[0, -7, 3, 25, 0, 2, 9, 40], [0.8, -5, 2.8, 22, 0, 2, 6, 40]] },
  };
  const camStallFrames = sampleEnvTimeline(doc, field, set, camStallPlan).frames;
  const camStallReport = analyzeEnvironmentFramesMotion(camStallFrames, { fps: 24, plan: camStallPlan });
  assert.equal(camStallReport.ok, false);
  assert.ok(camStallReport.defects.some((d) => d.type === "channel_stall" && d.channel === "camera"));

  // Timeline aggregation + coherence + verdict fail-closed gate!
  const aggFail = aggregateTimelineMotionQa([{ id: "s1", kind: "environment_shot", framesTotal: 48, motionQa: stallReport }], {
    enabled: true,
    fps: 24,
  });
  assert.equal(isValidCoherentMotionQa(aggFail, { expectedVerifyMotion: true, expectedShots: 1 }), true);
  assert.equal(aggFail.ok, false);
  const verdicts = deriveEditorialVerdicts({
    accepted: {
      verified: true,
      manifest: {
        artifacts: { "film.mp4": { sha256: "a".repeat(64) } },
        metadata: {
          summary: { framesTotal: 48 },
          qa: {
            ok: true,
            blockers: [],
            video: { frames: 48, videoStreamMatched: true },
            filmQa: {
              schema: "bluedraft.editorial.filmqa.v1",
              enabled: true,
              ok: true,
              allowBlackout: false,
              allowWhiteout: false,
              framesScanned: 48,
              defectCount: 0,
              advisoryCount: 0,
              defects: [],
              advisories: [],
            },
            motionQa: aggFail,
          },
        },
      },
    },
  });
  assert.equal(verdicts.visual.status, "failed");
  assert.equal(verdicts.release.ready, false);
  assert.equal(verdicts.release.status, "blocked");
  assert.throws(() => normalizeDeclaredHolds([[2.0, 1.0]]), /0 <= startS < endS/);
});

test("Improvement 2: Audio markers derive times from real shot offsets, keys, rig actions, fps, and trims; preserve manual cues; reject unknowns", async (t) => {
  const { doc, field, set } = makeSyntheticEnv();
  const plan1 = {
    version: 1,
    fps: 24,
    frames: 48,
    travel: { actor: "A", keys: [[0, 4], [2.0, 9]] },
    clips: { B: [[0.5, 0], [1.5, 1.0]] },
    camera: { keys: [[0, -7, 3, 25, 0, 2, 9, 40], [2.0, -5, 2.8, 22, 0, 2, 6, 40]] },
  };
  const frames1 = sampleEnvTimeline(doc, field, set, plan1).frames;
  const localMarkers1 = extractEnvironmentLocalMarkers(plan1, frames1);

  const timeline24 = {
    schema: EDITORIAL_SCHEMA,
    fps: 24,
    size: [320, 180],
    shots: [
      { id: "intro", kind: "clip", path: "intro.mp4", in_s: 0.5, out_s: 1.5, markers: [{ id: "beat", at_s: 0.75 }, { id: "cut_out", at_s: 0.2 }] },
      { id: "drive", kind: "environment_shot", set: "s", plan: plan1 },
    ],
  };
  const shots24 = [
    { id: "intro", kind: "clip", framesTotal: 24, duration: 1.0, actionMarkers: [] },
    { id: "drive", kind: "environment_shot", framesTotal: 48, duration: 2.0, actionMarkers: localMarkers1 },
  ];
  const reg24 = buildTimelineMarkerRegistry(timeline24, shots24, 3.0);

  // Verify trim-shifted custom marker (0.75 - 0.5 = 0.25s) and trimmed-out marker (0.2 < in_s 0.5)!
  assert.equal(reg24.markers.get("shot:intro:marker:beat").timeS, 0.25);
  assert.equal(reg24.markers.get("shot:intro:marker:cut_out").trimmed, true);
  // Verify rig action marker offset by intro shot (1.0s + 0.5s = 1.5s)!
  assert.ok(Math.abs(reg24.markers.get("shot:drive:clip:B:start").timeS - 1.5) <= 0.05);

  const rawScene = {
    schema: "bluedraft.soundstage.v1",
    duration: "auto",
    seed: 11,
    listener: { position: [0, 1.5, 0], right: [1, 0, 0] },
    events: [
      { id: "manual_bed", voice: "air", at: 0.0, duration: 2.9, position: [0, 2, -5], gain_db: -14 },
      { id: "intro_hit", voice: "metal", marker: "shot:intro:marker:beat", duration: 0.2, position: [0, 1, -2], gain_db: -8 },
      { id: "cart_motor", voice: "motor", bind: { marker: "shot:drive:travel:start", end_marker: "shot:drive:travel:end" }, position: [0, 1, -3], gain_db: -9 },
      { id: "hatch_slide", voice: "slide", marker: "shot:drive:clip:B:start", duration: "auto", position: [0, 1.5, -4], gain_db: -7 },
    ],
  };
  const resolved24 = resolveSoundstageWithMarkers(rawScene, reg24, 3.0);
  assert.equal(resolved24.manualEventCount, 1);
  assert.equal(resolved24.boundEventCount, 3);
  assert.equal(resolved24.scene.events[0].at, 0.0);
  assert.equal(resolved24.scene.events[1].at, 0.25);
  assert.equal(resolved24.scene.events[2].at, 1.0);
  assert.equal(resolved24.scene.events[2].duration, 2.0);
  assert.ok(Math.abs(resolved24.scene.events[3].at - 1.5) <= 0.05);
  assert.ok(resolved24.scene.events[3].duration >= 0.95 && resolved24.scene.events[3].duration <= 1.1);

  // Re-time automatically after trimming intro shorter AND switching to 30 fps!
  const timeline30 = structuredClone(timeline24);
  timeline30.fps = 30;
  timeline30.shots[0].in_s = 0.25;
  timeline30.shots[0].out_s = 0.85; // 0.6s = 18 frames @ 30fps! (beat at 0.75s stays inside [0.25, 0.85))
  const shots30 = [
    { id: "intro", kind: "clip", framesTotal: 18, duration: 0.6, actionMarkers: [] },
    { id: "drive", kind: "environment_shot", framesTotal: 60, duration: 2.0, actionMarkers: localMarkers1 },
  ];
  const reg30 = buildTimelineMarkerRegistry(timeline30, shots30, 2.6);
  const scene30 = structuredClone(rawScene);
  scene30.events[0].duration = 2.5;
  const resolved30 = resolveSoundstageWithMarkers(scene30, reg30, 2.6);
  assert.equal(resolved30.scene.events[1].at, 0.5); // 0.75 - 0.25 = 0.5s
  assert.equal(resolved30.scene.events[2].at, 0.6); // drive moved from 1.0s -> 0.6s!
  assert.ok(Math.abs(resolved30.scene.events[3].at - 1.1) <= 0.05); // hatch moved from 1.5s -> 1.1s!

  // Reject unknown markers, trimmed-out markers, and mixing manual `at` with `marker`!
  assert.throws(
    () =>
      resolveSoundstageWithMarkers(
        { ...rawScene, events: [{ id: "bad", voice: "metal", marker: "shot:missing:start", duration: 0.2, position: [0, 1, -2] }] },
        reg24,
        3.0,
      ),
    /unknown audio marker/i,
  );
  assert.throws(
    () =>
      resolveSoundstageWithMarkers(
        { ...rawScene, events: [{ id: "trimmed", voice: "metal", marker: "shot:intro:marker:cut_out", duration: 0.2, position: [0, 1, -2] }] },
        reg24,
        3.0,
      ),
    /trimmed out/i,
  );
  assert.throws(
    () =>
      resolveSoundstageWithMarkers(
        { ...rawScene, events: [{ id: "both", voice: "metal", at: 0.1, marker: "shot:intro:start", duration: 0.2, position: [0, 1, -2] }] },
        reg24,
        3.0,
      ),
    /cannot specify both manual `at` and marker binding/i,
  );

  // Full end-to-end buildEditorial integration with trimmed clip + bound cues + re-time on cut edit!
  const root = await tempDir(t, "bd-m6-audio-");
  const ws = path.join(root, "ws");
  const clipA = await makeColorClip(path.join(root, "clip_a.mp4"), { color: "0x224466", frames: 48, fps: 24 });
  const clipB = await makeColorClip(path.join(root, "clip_b.mp4"), { color: "0x664422", frames: 24, fps: 24 });

  const tl1 = {
    schema: EDITORIAL_SCHEMA,
    title: "Audio Markers E2E",
    fps: 24,
    size: [320, 180],
    shots: [
      { id: "shot_a", kind: "clip", path: clipA, in_s: 0.5, out_s: 1.5, markers: { impact: 1.0 } },
      { id: "shot_b", kind: "clip", path: clipB },
    ],
    audio: {
      soundstage: {
        schema: "bluedraft.soundstage.v1",
        seed: 42,
        listener: { position: [0, 1.5, 0], right: [1, 0, 0] },
        events: [
          { id: "bed", voice: "air", at: 0.0, duration: 1.95, position: [0, 2, -4], gain_db: -14 },
          { id: "impact_hit", voice: "metal", marker: "shot:shot_a:marker:impact", duration: 0.25, position: [0, 1.4, -2], gain_db: -6 },
          { id: "shot_b_cue", voice: "slide", marker: "shot:shot_b:start", end_marker: "shot:shot_b:end", position: [0.5, 1.4, -2.5], gain_db: -7 },
        ],
      },
      effects_db: -4,
    },
  };
  const rev1 = await buildEditorial(tl1, { workspace: ws, label: "markers-v1" });
  assert.equal(rev1.passed, true);
  assert.equal(rev1.qa.audio.boundEventCount, 2);
  assert.equal(rev1.qa.audio.manualEventCount, 1);
  const bImpact = rev1.qa.audio.cueBindings.find((b) => b.id === "impact_hit");
  const bShotB = rev1.qa.audio.cueBindings.find((b) => b.id === "shot_b_cue");
  assert.equal(bImpact.resolvedAtS, 0.5);
  assert.equal(bShotB.resolvedAtS, 1.0);
  assert.equal(bShotB.resolvedDurationS, 1.0);

  // Edit trim on shot_a (`in_s: 0.0, out_s: 1.5`, +0.5s longer) -> bound cues auto re-time!
  const tl2 = structuredClone(tl1);
  tl2.shots[0].in_s = 0.0;
  tl2.shots[0].out_s = 1.5;
  const rev2 = await buildEditorial(tl2, { workspace: ws, label: "markers-v2-retime" });
  assert.equal(rev2.passed, true);
  assert.equal(rev2.qa.audio.cueBindings.find((b) => b.id === "impact_hit").resolvedAtS, 1.0);
  assert.equal(rev2.qa.audio.cueBindings.find((b) => b.id === "shot_b_cue").resolvedAtS, 1.5);
});

test("Improvement 3: Generic continuity planner and cross-shot validator catch jumps/regressions with zero asset hardcoding", () => {
  const { doc, field, set } = makeSyntheticEnv();
  const rawSeq = [
    {
      id: "alpha",
      kind: "environment_shot",
      set: "/sets/env-x",
      plan: {
        version: 1,
        fps: 24,
        frames: 48,
        air: true,
        time_unit: "normalized",
        weather: { precipitation: 0.7, mist: 0.5 },
        travel: { actor: "A", keys: [[0, 4], [1, 8]] },
        clips: { B: [[0, 0.0], [1, 1.0]] },
        camera: { keys: [[0, -7, 3, 25, 0, 2, 18, 42], [1, -6, 2.8, 20, 0, 2, 14, 42]] },
      },
    },
    {
      id: "beta",
      kind: "environment_shot",
      set: "/sets/env-x",
      plan: {
        version: 1,
        fps: 24,
        frames: 48,
        air: true,
        time_unit: "normalized",
        weather: { precipitation: 0.75, mist: 0.52 },
        travel: { actor: "A", keys: [[0, 8], [1, 18]] },
        clips: { B: [[0, 1.0], [1, 1.0]] },
        camera: { keys: [[0, 5, 2.2, 10, 0, 2, 16, 38], [1, 4, 2.0, 5, 0, 2, 12, 38]] },
      },
    },
  ];
  const planned = planContinuousSequence(rawSeq, { fps: 24, chainClock: true, targetDurationS: 4.0 });
  assert.equal(planned.totalFrames, 96);
  assert.equal(planned.shots[0].plan.travel.keys[1][0], 2.0);
  assert.equal(planned.shots[0].plan.clock_s, 0);
  assert.equal(planned.shots[1].plan.clock_s, 2.0);
  assert.throws(() => planContinuousSequence(rawSeq, { fps: 24, targetDurationS: 5.0 }), /disagrees with target/);

  const stateA = summarizeEnvironmentShotContinuity(
    planned.shots[0].plan,
    sampleEnvTimeline(doc, field, set, planned.shots[0].plan).frames,
    "set-hash-1",
  );
  const stateB = summarizeEnvironmentShotContinuity(
    planned.shots[1].plan,
    sampleEnvTimeline(doc, field, set, planned.shots[1].plan).frames,
    "set-hash-1",
  );
  const good = validateEditorialContinuity([
    { id: "alpha", kind: "environment_shot", continuityState: stateA },
    { id: "beta", kind: "environment_shot", continuityState: stateB },
  ]);
  assert.equal(good.ok, true);
  assert.equal(good.defectCount, 0);
  assert.equal(good.sameSetTransitions, 1);

  // Inject travel regression + clip discontinuity -> caught cleanly!
  const brokenB = structuredClone(stateB);
  brokenB.travel.startStation = 6.0; // regressed from 12 -> 6!
  brokenB.clips.B.startValue = 0.05; // snapped from 0.5 -> 0.05!
  const bad = validateEditorialContinuity([
    { id: "alpha", kind: "environment_shot", continuityState: stateA },
    { id: "beta", kind: "environment_shot", continuityState: brokenB },
  ]);
  assert.equal(bad.ok, false);
  assert.ok(bad.defects.some((d) => d.type === "travel_regression"));
  assert.ok(bad.defects.some((d) => d.type === "clip_discontinuity"));

  // Explicit `continuity: { time_skip: true }` exempts intentional jump!
  const skipped = validateEditorialContinuity([
    { id: "alpha", kind: "environment_shot", continuityState: stateA },
    { id: "beta", kind: "environment_shot", continuityState: brokenB, continuity: { time_skip: true } },
  ]);
  assert.equal(skipped.ok, true);
});

test("Improvement 4: Rejects incompatible score duration BEFORE rendering and safely keys repeated geometry with distinct weather", async (t) => {
  const root = await tempDir(t, "bd-m6-eff-");
  const ws = path.join(root, "ws");
  const badScore = await makeWav(path.join(root, "short_score.wav"), 0.5); // 0.5s vs 2.0s timeline!

  const renderCalls = [];
  const renderShot = async (shot, ctx) => {
    renderCalls.push(shot.id);
    await makeColorClip(ctx.outPath, { color: "0x223344", frames: shot.spec.frames, fps: 24 });
    return { clipPath: ctx.outPath, framesTraced: shot.spec.frames, framesCached: 0 };
  };

  const t0 = performance.now();
  await assert.rejects(
    buildEditorial(
      {
        schema: EDITORIAL_SCHEMA,
        title: "Fail-fast Score Test",
        fps: 24,
        size: [320, 180],
        shots: [
          { id: "s1", kind: "custom", spec: { frames: 24 } },
          { id: "s2", kind: "custom", spec: { frames: 24 } },
        ],
        audio: { score: badScore, score_db: -6 },
      },
      { workspace: ws, renderShot },
    ),
    /Incompatible audio\.score duration before render/i,
  );
  const elapsedMs = performance.now() - t0;
  assert.deepEqual(renderCalls, [], "ZERO shots may render when audio.score duration is incompatible");
  assert.ok(elapsedMs < 3000, `Preflight should fail fast, took ${elapsedMs}ms`);

  // Verify `rawGeometryKey` safely matches identical geometry across frame/clock_s while keeping weather/finish distinct!
  const worker = { backend: "metal", binary_sha256: sha("jolteon-bin") };
  const stamp = rawStamp(["site.glb", "actors.glb"], { up: "+Y" }, worker, true);
  const f24 = {
    cmd: "render",
    frame: 24,
    clock_s: 1.0,
    seed: 1851,
    out: "raw/frames/f00024.png",
    depth_out: "depth/frames/f00024.png",
    mask_out: "mask/frames/f00024.png",
    eye: [-5, 2, -20],
    target: [0, 2, -50],
    fov: 42,
    size: [1920, 1080],
    actors: { truck: { translation: [0, 0, -30], rotation: [0, 0, 0, 1], scale: 1 } },
    taa: 4,
    shadow_samples: 4,
    strict: true,
  };
  const f40 = {
    ...f24,
    frame: 40,
    clock_s: 1.666667,
    out: "raw/frames/f00040.png",
    depth_out: "depth/frames/f00040.png",
    mask_out: "mask/frames/f00040.png",
  };
  // Geometry key matches across frame & clock_s!
  assert.equal(rawGeometryKey(stamp, f24), rawGeometryKey(stamp, f40));
  // Existing frameKey contract stays distinct across frame & clock_s!
  assert.notEqual(frameKey(stamp, f24), frameKey(stamp, f40));
  // Finish key stays distinct across clock_s AND across weather stamps!
  const fakeResp = { png_sha256: sha("p"), depth_sha256: sha("d") };
  assert.notEqual(finishKey("weather-heavy-snow", f24, fakeResp), finishKey("weather-heavy-snow", f40, fakeResp));
  assert.notEqual(finishKey("weather-heavy-snow", f24, fakeResp), finishKey("weather-light-mist", f24, fakeResp));
  // Any geometry/camera/actor/light/render difference invalidates rawGeometryKey!
  for (const delta of [
    { eye: [-5 + Number.EPSILON * 10, 2, -20] },
    { fov: 42.01 },
    { actors: { truck: { translation: [0, 0, -30.001], rotation: [0, 0, 0, 1], scale: 1 } } },
    { taa: 2 },
    { seed: 1852 },
    { light_weights: { sky_key: 0.5 } },
  ]) {
    assert.notEqual(rawGeometryKey(stamp, f24), rawGeometryKey(stamp, { ...f24, ...delta }));
  }
  // Non-strict or temporal frames NEVER reuse raw geometry!
  assert.equal(rawGeometryKey(stamp, { ...f24, strict: false }), null);
  assert.equal(rawGeometryKey(stamp, { ...f24, temporal: true }), null);

  // Verify `raw-geo` stage in openShotCache works atomically with SHA-256 validation!
  const setDir = path.join(root, "mock-set");
  const cacheRoot = path.join(root, "shot-cache");
  await fs.mkdir(setDir, { recursive: true });
  const cache = await openShotCache(cacheRoot, setDir, 32);
  const srcOut = path.join(root, "raw.png");
  const dstOut = path.join(root, "restored.png");
  const payload = Buffer.from("fake-strict-raw-plate");
  await fs.writeFile(srcOut, payload);
  const gKey = rawGeometryKey(stamp, f24);
  await cache.put("raw-geo", gKey, { out: srcOut }, {
    hashes: { out: sha(payload) },
    response: { ok: true, strict_pass: true, frame: 24, png_sha256: sha(payload) },
  });
  const got = await cache.get("raw-geo", gKey, { out: dstOut }, ({ response, hashes }) =>
    response?.ok && response.strict_pass === true && response.png_sha256 === hashes.out,
  );
  assert.ok(got.hit);
  assert.equal(got.hit.response.frame, 24);
  assert.deepEqual(await fs.readFile(dstOut), payload);
});

test("Improvement 1+2+4 integration: zero-retrace audio remix preserves marker-bound cues and reuses verified motionQa & continuityQa", async (t) => {
  const root = await tempDir(t, "bd-m6-remix-");
  const editorialRoot = path.join(root, "editorial");
  await fs.mkdir(editorialRoot, { recursive: true });
  const clipA = await makeColorClip(path.join(root, "a.mp4"), { color: "0x224466", frames: 24, fps: 24 });
  const clipB = await makeColorClip(path.join(root, "b.mp4"), { color: "0x664422", frames: 24, fps: 24 });
  const score = await makeWav(path.join(root, "score_2s.wav"), 2.0);

  const { createEditorialWorkspace, adjustWorkspaceAudio } = await import("../server/editorial-api.mjs");
  const wsId = "marker-remix-ws";
  const tl = {
    schema: EDITORIAL_SCHEMA,
    title: "Marker Remix Test",
    fps: 24,
    size: [320, 180],
    shots: [
      { id: "shot_1", kind: "clip", path: clipA, markers: { cue_a: 0.4 } },
      { id: "shot_2", kind: "clip", path: clipB },
    ],
    audio: {
      soundstage: {
        schema: "bluedraft.soundstage.v1",
        seed: 9,
        listener: { position: [0, 1.5, 0], right: [1, 0, 0] },
        events: [
          { id: "wind", voice: "air", at: 0.0, duration: 1.95, position: [0, 2, -4], gain_db: -14 },
          { id: "hit_a", voice: "metal", marker: "shot:shot_1:marker:cue_a", duration: 0.25, position: [0, 1.5, -2], gain_db: -8 },
          { id: "slide_b", voice: "slide", marker: "shot:shot_2:start", end_marker: "shot:shot_2:end", position: [0.5, 1.5, -2], gain_db: -8 },
        ],
      },
      score,
      effects_db: -8,
      score_db: -12,
      master_gain_db: 0,
    },
  };

  const created = await createEditorialWorkspace(editorialRoot, wsId, { timeline: tl, build: true }, { assetRoots: [root] });
  const rev1 = created.result;
  assert.equal(rev1.passed, true);
  assert.equal(rev1.qa.motionQa.ok, true);
  assert.equal(rev1.qa.continuityQa.ok, true);
  assert.equal(rev1.qa.audio.boundEventCount, 2);

  // Zero-retrace gain-only remix MUST keep bound markers identical, zero out framesExecuted/framesGeometryReused, & reuse motionQa + filmQa!
  const remixed = await adjustWorkspaceAudio(
    editorialRoot,
    wsId,
    { expectedRevisionId: rev1.revisionId, effects_db: -3, score_db: -10, label: "gain-only" },
    { assetRoots: [root] },
  );
  assert.equal(remixed.passed, true);
  assert.equal(remixed.summary.framesTraced, 0);
  assert.equal(remixed.summary.framesExecuted, 0);
  assert.equal(remixed.summary.framesGeometryReused, 0);
  assert.equal(remixed.summary.videoReencoded, false);
  assert.equal(remixed.qa.filmQa.reusedFromPicture, true);
  assert.equal(remixed.qa.motionQa.reusedFromPicture, true);
  assert.equal(remixed.qa.audio.boundEventCount, 2);
  assert.equal(remixed.qa.audio.cueBindings.find((b) => b.id === "hit_a").resolvedAtS, 0.4);
  assert.equal(remixed.qa.audio.cueBindings.find((b) => b.id === "shot_2_slide_check" || b.id === "slide_b").resolvedAtS, 1.0);

  // Unchanged full rebuild MUST also report 0 framesExecuted, 0 framesGeometryReused, and 100% cache hits!
  const unchanged = await buildEditorial(tl, { workspace: path.join(editorialRoot, wsId), label: "unchanged-rebuild", allowedRoots: [root] });
  assert.equal(unchanged.passed, true);
  assert.equal(unchanged.summary.shotsCacheHit, 2);
  assert.equal(unchanged.summary.framesTraced, 0);
  assert.equal(unchanged.summary.framesExecuted, 0);
  assert.equal(unchanged.summary.framesGeometryReused, 0);
});

test("Iteration 2 hardening: independent rig stall on moving parent, plan-vs-pose static mismatch, half-open trims, inactive mechanisms, reel action timing, and coherence guards", async () => {
  // 1. Independent rig stall on moving parent is caught; coupled actor+rig stall is de-duplicated.
  const movingParentStalledRig = Array.from({ length: 24 }, (_, f) => {
    const angle = f < 10 ? f * 0.12 : 1.08;
    return {
      frame: f,
      time_s: f / 24,
      eye: [0, 2, 10 - f * 0.2],
      target: [0, 1, 0],
      fov: 40,
      actors: {
        unit: {
          translation: [0, 0, -f * 0.3],
          rotation: [0, 0, 0, 1],
          scale: 1,
          pivots: { wheel_fl: { translation: [0, 0, 0], rotation: [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)] } },
        },
      },
    };
  });
  const rigStallRes = analyzeEnvironmentFramesMotion(movingParentStalledRig, { fps: 24, minHoldS: 0.25 });
  assert.equal(rigStallRes.ok, false);
  assert.ok(rigStallRes.defects.some((d) => d.channel === "rig:unit" && d.fromFrame >= 9));

  // 2. Plan-vs-pose mismatch: completely static evaluated poses despite explicit changing plan keys in visible window!
  const staticFrames = Array.from({ length: 24 }, (_, f) => ({
    frame: f,
    time_s: f / 24,
    eye: [0, 2, 10],
    target: [0, 1, 0],
    fov: 40,
    actors: { unit: { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: 1 } },
  }));
  const mismatchPlan = {
    fps: 24,
    frames: 24,
    travel: { actor: "unit", keys: [[0, 10], [1, 25]] },
    camera: { keys: [[0, 0, 2, 10, 0, 1, 0, 40], [1, 0, 2, 10, 0, 1, 0, 40]] },
  };
  const mismatchRes = analyzeEnvironmentFramesMotion(staticFrames, { fps: 24, plan: mismatchPlan, minHoldS: 0.25 });
  assert.equal(mismatchRes.ok, false);
  assert.ok(mismatchRes.defects.some((d) => d.type === "motion_plan_mismatch" && d.channel === "actor:unit"));

  // Truly static plan & off-shot keys beyond visible window stay clear!
  const trulyStaticPlan = {
    fps: 24,
    frames: 24,
    travel: { actor: "unit", keys: [[0, 10], [1, 10]] },
    camera: { keys: [[0, 0, 2, 10, 0, 1, 0, 40], [1, 0, 2, 10, 0, 1, 0, 40]] },
  };
  assert.equal(analyzeEnvironmentFramesMotion(staticFrames, { fps: 24, plan: trulyStaticPlan }).ok, true);
  const offShotPlan = {
    fps: 24,
    frames: 24,
    travel: { actor: "unit", keys: [[0, 10], [1.0, 10], [2.5, 40]] },
    camera: { keys: [[0, 0, 2, 10, 0, 1, 0, 40]] },
  };
  assert.equal(analyzeEnvironmentFramesMotion(staticFrames, { fps: 24, plan: offShotPlan }).ok, true);

  // 3. Half-open clip trim [in_s, out_s) rejects markers at out_s or beyond, and inactive mechanisms abstain.
  const inactiveFrames = Array.from({ length: 24 }, (_, f) => ({
    frame: f,
    time_s: f / 24,
    camera: { eye: [0, 2, 10 - f * 0.1], target: [0, 1, 0], fov: 40 },
    actors: { gate: { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: 1, rig: { time: 0.5, clip: "door" } } },
  }));
  const inactiveMarkers = extractEnvironmentLocalMarkers({ fps: 24, frames: 24, clips: { gate: [[0, 0.5], [1, 0.5]] } }, inactiveFrames);
  assert.equal(inactiveMarkers.filter((m) => String(m.localName || "").includes("clip:gate:") || String(m.localName || "").includes("rig:gate:")).length, 0);

  const trimTimeline = {
    fps: 30,
    shots: [
      { id: "c1", kind: "clip", in_s: 0.25, out_s: 1.25, markers: { ok: 0.5, exact_out: 1.25, past_out: 1.26 } },
      { id: "c2", kind: "clip" },
    ],
  };
  const trimReg = buildTimelineMarkerRegistry(
    trimTimeline,
    [
      { id: "c1", kind: "clip", framesTotal: 30, duration: 1.0, actionMarkers: [] },
      { id: "c2", kind: "clip", framesTotal: 30, duration: 1.0, actionMarkers: [] },
    ],
    2.0,
  );
  assert.equal(trimReg.markers.get("shot:c1:marker:ok").timeS, 0.25);
  assert.equal(trimReg.markers.get("shot:c1:marker:exact_out").trimmed, true);
  assert.equal(trimReg.markers.get("shot:c1:marker:past_out").trimmed, true);

  // 4a. Always-on deterministic generic timing path for extractReelLocalMarkers (48f @ 30fps -> f25 & reordered f73; static suppressed).
  const synthActiveJob = {
    fps: 30,
    frames: 48,
    camera_keys: Array.from({ length: 48 }, (_, f) => ({
      frame: f,
      rig_clip: "open_lid",
      rig_time: f <= 24 ? 0 : Number((((f - 24) / 23) * 1.0).toFixed(5)),
    })),
  };
  const synthMarkers = extractReelLocalMarkers(synthActiveJob);
  const synthRigStart = synthMarkers.find((m) => m.suffix === "rig:start");
  assert.ok(synthRigStart, "Deterministic active reel job must emit { suffix: 'rig:start', localTimeS }");
  assert.equal(synthRigStart.localTimeS, 0.833333, "48f @ 30fps advancing at f25 must resolve to 25/30 = 0.833333s");
  assert.equal(synthRigStart.meta.firstFrame, 25);

  const synthInactiveJob = {
    fps: 30,
    frames: 48,
    camera_keys: Array.from({ length: 48 }, (_, f) => ({ frame: f, rig_clip: "open_lid", rig_time: 0 })),
  };
  assert.deepEqual(extractReelLocalMarkers(synthInactiveJob), [], "Inactive reel rig_time must suppress rig:start");

  const synthReg = buildTimelineMarkerRegistry(
    { fps: 30, shots: [{ id: "first", kind: "reel" }, { id: "second", kind: "reel" }] },
    [
      { id: "first", kind: "reel", framesTotal: 48, duration: 1.6, actionMarkers: synthMarkers },
      { id: "second", kind: "reel", framesTotal: 48, duration: 1.6, actionMarkers: synthMarkers },
    ],
    3.2,
  );
  assert.equal(synthReg.markers.get("shot:first:rig:start").timeS, 0.833333);
  assert.equal(synthReg.markers.get("shot:second:rig:start").timeS, 2.433333); // 48 + 25 = f73 @ 30fps!

  // 4b. Real included sample projects via resolveProjectGlb (NEVER silently skip if missing!).
  for (const relProj of ["samples/bd01-earbuds-case-v2", "samples/espresso-machine-bd03"]) {
    const projDir = path.resolve(process.cwd(), relProj);
    const glbPath = await resolveProjectGlb(projDir);
    const planned48 = await planSequenceReelJob(glbPath, { mode: "reel", frames: 48, fps: 30 });
    assert.ok(planned48.job && Array.isArray(planned48.job.camera_keys), `${relProj} planSequenceReelJob must return { job }`);
    assert.equal(planned48.job.frames, 48);
    assert.equal(planned48.job.fps, 30);
    const m48 = extractReelLocalMarkers(planned48.job);
    const rs48 = m48.find((m) => m.suffix === "rig:start");
    assert.ok(rs48, `${relProj} mode:'reel' must emit rig:start`);
    assert.equal(rs48.meta.firstFrame, 25, `${relProj} 48f reel first rig advance must be local f25`);
    assert.equal(rs48.localTimeS, 0.833333, `${relProj} 48f @ 30fps rig:start must be 25/30 = 0.833333s`);

    // 60f @ 24fps check (local f31 -> 31/24 = 1.291667s)
    const planned60 = await planSequenceReelJob(glbPath, { mode: "reel", frames: 60, fps: 24 });
    const rs60 = extractReelLocalMarkers(planned60.job).find((m) => m.suffix === "rig:start");
    assert.ok(rs60);
    assert.equal(rs60.meta.firstFrame, 31);
    assert.equal(rs60.localTimeS, 1.291667);

    // mode:'turntable' suppresses rig:start (inactive mechanism)
    const plannedTurn = await planSequenceReelJob(glbPath, { mode: "turntable", frames: 48, fps: 30 });
    assert.deepEqual(extractReelLocalMarkers(plannedTurn.job), [], `${relProj} turntable must suppress rig:start`);
  }
  // Reel without evaluated actionMarkers must abstain (no fabricated shotStart fallback)!
  const abstainReg = buildTimelineMarkerRegistry(
    { fps: 30, shots: [{ id: "hero", kind: "reel" }] },
    [{ id: "hero", kind: "reel", framesTotal: 48, duration: 1.6, actionMarkers: [] }],
    1.6,
  );
  assert.equal(abstainReg.markers.has("shot:hero:rig:start"), false);

  // 5. Coherence guards catch contradictory motionQa & continuityQa in both validators and canonical release gate!
  const fakeMotionQa = {
    schema: "bluedraft.motion.qa.v1",
    enabled: true,
    ok: true,
    defectCount: 0,
    advisoryCount: 0,
    intentionalHoldCount: 0,
    defects: [],
    advisories: [],
    shots: [{ id: "s1", ok: false, defectCount: 1, advisoryCount: 0, intentionalHoldCount: 0, defects: [{ type: "motion_stall" }] }],
  };
  assert.equal(isValidCoherentMotionQa(fakeMotionQa, { expectedShots: 1 }), false);

  const fakeContOkFalse = {
    schema: "bluedraft.editorial.continuity.v1",
    enabled: true,
    ok: false,
    defectCount: 0,
    defects: [],
    transitions: [],
  };
  assert.equal(isValidCoherentContinuityQa(fakeContOkFalse), false);

  const fakeContClearedTransition = {
    schema: "bluedraft.editorial.continuity.v1",
    enabled: true,
    ok: true,
    defectCount: 0,
    maxStationGapM: 6.0,
    maxClipGap: 0.15,
    defects: [],
    transitions: [
      {
        fromShot: "s1",
        toShot: "s2",
        sameSet: true,
        timeSkip: false,
        ok: false,
        issues: ["travel_jump"],
        travel: { absGapM: 18.0 },
      },
    ],
  };
  assert.equal(isValidCoherentContinuityQa(fakeContClearedTransition), false);

  const baseAccepted = {
    verified: true,
    manifest: {
      artifacts: { "film.mp4": { sha256: "a".repeat(64) } },
      metadata: {
        summary: { framesTotal: 48 },
        shots: [{ id: "s1", framesTotal: 48 }],
        qa: {
          ok: true,
          blockers: [],
          video: { frames: 48, videoStreamMatched: true },
          filmQa: {
            schema: "bluedraft.editorial.filmqa.v1",
            enabled: true,
            ok: true,
            allowBlackout: false,
            allowWhiteout: false,
            framesScanned: 48,
            defectCount: 0,
            advisoryCount: 0,
            defects: [],
            advisories: [],
          },
        },
      },
    },
  };
  // Legacy manifest (no motionQa / continuityQa) stays ready!
  assert.equal(deriveEditorialVerdicts({ accepted: baseAccepted }).release.ready, true);
  // Contradictory motionQa blocks release!
  const badMotionAccepted = structuredClone(baseAccepted);
  badMotionAccepted.manifest.metadata.qa.motionQa = fakeMotionQa;
  assert.equal(deriveEditorialVerdicts({ accepted: badMotionAccepted }).release.ready, false);
  // Contradictory continuityQa blocks release!
  const badContAccepted = structuredClone(baseAccepted);
  badContAccepted.manifest.metadata.qa.continuityQa = fakeContClearedTransition;
  assert.equal(deriveEditorialVerdicts({ accepted: badContAccepted }).release.ready, false);
});

test("Reel action-to-sound E2E: cold, reordered cache hit, and gain-only remix fire at evaluated f25/f73; inactive turntable suppressed", async (t) => {
  const root = await tempDir(t, "bd-m6-reel-e2e-");
  const editorialRoot = path.join(root, "editorial");
  await fs.mkdir(editorialRoot, { recursive: true });
  const projA = path.resolve(process.cwd(), "samples/bd01-earbuds-case-v2");
  const projB = path.resolve(process.cwd(), "samples/espresso-machine-bd03");

  // Lightweight deterministic mock jolteon executable so unit tests exercise the FULL real editorial.mjs reel pipeline
  // (preflight, planSequenceReelJob, renderSequenceReel, shot-picture cache, reorder, remix) fast & deterministically!
  const mockJolteon = path.join(root, "mock-jolteon.mjs");
  const invokeCountFile = path.join(root, "invoke-count.txt");
  await fs.writeFile(invokeCountFile, "0");
  await fs.writeFile(
    mockJolteon,
    `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const jobPath = args[1];
const outDir = args[args.indexOf("--out") + 1];
const videoOut = args[args.indexOf("--video") + 1];
const job = JSON.parse(fs.readFileSync(jobPath, "utf8"));
const frames = job.frames || 48;
const fps = job.fps || 30;
const w = job.width || 320;
const h = job.height || 180;
const color = path.basename(job.model).includes("espresso") ? "0x553322" : "0x224466";
fs.mkdirSync(outDir, { recursive: true });
execFileSync("ffmpeg", [
  "-hide_banner", "-nostdin", "-v", "error",
  "-f", "lavfi", "-i", \`color=c=\${color}:s=\${w}x\${h}:r=\${fps}:d=\${(frames / fps).toFixed(6)}\`,
  "-frames:v", String(frames),
  "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p",
  "-video_track_timescale", String(Math.round(fps) * 512),
  "-movflags", "+faststart", "-y", videoOut,
]);
fs.writeFileSync(path.join(outDir, "timelog.json"), JSON.stringify({ backend: "mock", frames, rendered_frames: frames }));
const prev = Number(fs.readFileSync(${JSON.stringify(invokeCountFile)}, "utf8")) || 0;
fs.writeFileSync(${JSON.stringify(invokeCountFile)}, String(prev + 1));
console.log(JSON.stringify({ ok: true, frames }));
`,
    { mode: 0o755 },
  );

  const prevJolteon = process.env.JOLTEON_BIN;
  process.env.JOLTEON_BIN = mockJolteon;
  t.after(() => {
    if (prevJolteon === undefined) delete process.env.JOLTEON_BIN;
    else process.env.JOLTEON_BIN = prevJolteon;
  });

  const { createEditorialWorkspace, updateWorkspaceTimeline, adjustWorkspaceAudio } = await import(
    "../server/editorial-api.mjs"
  );
  const wsId = "reel-action-markers-ws";
  const assetRoots = [root, path.resolve(process.cwd(), "samples")];

  const makeTimeline = (shots) => ({
    schema: EDITORIAL_SCHEMA,
    title: "Reel Action Markers E2E",
    fps: 30,
    size: [320, 180],
    shots,
    audio: {
      soundstage: {
        schema: "bluedraft.soundstage.v1",
        seed: 17,
        listener: { position: [0, 1.5, 0], right: [1, 0, 0] },
        events: [
          { id: "bed", voice: "air", at: 0.0, duration: 3.1, position: [0, 2, -4], gain_db: -18 },
          { id: "mech_hit", voice: "metal", marker: "shot:mechanism:rig:start", duration: 0.25, position: [-0.5, 1.4, -2], gain_db: -6 },
          { id: "brewer_hit", voice: "metal", marker: "shot:brewer:rig:start", duration: 0.25, position: [0.5, 1.4, -2], gain_db: -6 },
        ],
      },
      effects_db: -4,
    },
  });

  const shotA = { id: "mechanism", kind: "reel", project: projA, options: { mode: "reel", frames: 48, fps: 30, res: "320x180" } };
  const shotB = { id: "brewer", kind: "reel", project: projB, options: { mode: "reel", frames: 48, fps: 30, res: "320x180" } };

  // 1. Cold build: mechanism first (f25 = 0.833333s), brewer second (f73 = 2.433333s)!
  const cold = await createEditorialWorkspace(editorialRoot, wsId, { timeline: makeTimeline([shotA, shotB]), build: true, label: "reel-cold" }, { assetRoots });
  const rCold = cold.result;
  assert.equal(rCold.passed, true);
  assert.equal(rCold.summary.framesTotal, 96);
  assert.equal(rCold.summary.shotsCacheHit, 0);
  assert.equal(rCold.summary.framesExecuted, 96);
  assert.equal(rCold.summary.framesCached, 0);
  assert.equal(rCold.qa.audio.cueBindings.find((b) => b.id === "mech_hit").resolvedAtS, 0.833333);
  assert.equal(rCold.qa.audio.cueBindings.find((b) => b.id === "brewer_hit").resolvedAtS, 2.433333);
  assert.equal(Number(await fs.readFile(invokeCountFile, "utf8")), 2);

  // 2. Reordered build (swap shot order -> 100% cache hit on both shots, 0 frames executed!):
  //    brewer now fires at f25 (0.833333s) and mechanism now fires at f73 (2.433333s)!
  const reord = await updateWorkspaceTimeline(
    editorialRoot,
    wsId,
    { timeline: makeTimeline([shotB, shotA]), build: true, label: "reel-reordered" },
    { assetRoots },
  );
  const rReord = reord.buildResult ?? reord.result;
  assert.equal(rReord.passed, true);
  assert.equal(rReord.summary.shotsCacheHit, 2);
  assert.equal(rReord.summary.shotsRendered, 0);
  assert.equal(rReord.summary.framesExecuted, 0);
  assert.equal(rReord.summary.framesGeometryReused, 0);
  assert.equal(rReord.summary.framesCached, 96);
  assert.equal(rReord.qa.audio.cueBindings.find((b) => b.id === "brewer_hit").resolvedAtS, 0.833333);
  assert.equal(rReord.qa.audio.cueBindings.find((b) => b.id === "mech_hit").resolvedAtS, 2.433333);
  assert.equal(Number(await fs.readFile(invokeCountFile, "utf8")), 2, "Reordered cache hit must not re-invoke renderer");

  // 3. Gain-only remix (zero-retrace picture reuse): keeps f25 & f73 timings and 0 framesExecuted!
  const remix = await adjustWorkspaceAudio(
    editorialRoot,
    wsId,
    { expectedRevisionId: rReord.revisionId, effects_db: -2, label: "reel-gain-remix" },
    { assetRoots },
  );
  assert.equal(remix.passed, true);
  assert.equal(remix.summary.framesExecuted, 0);
  assert.equal(remix.summary.framesGeometryReused, 0);
  assert.equal(remix.summary.framesCached, 96);
  assert.equal(remix.summary.videoReencoded, false);
  assert.equal(remix.qa.audio.cueBindings.find((b) => b.id === "brewer_hit").resolvedAtS, 0.833333);
  assert.equal(remix.qa.audio.cueBindings.find((b) => b.id === "mech_hit").resolvedAtS, 2.433333);
  assert.equal(Number(await fs.readFile(invokeCountFile, "utf8")), 2);

  // 4. Inactive turntable reel suppresses rig:start BEFORE invoking renderer!
  const wsStatic = path.join(root, "ws-static-reel");
  await assert.rejects(
    buildEditorial(
      {
        schema: EDITORIAL_SCHEMA,
        title: "Inactive Turntable Reel Reject",
        fps: 30,
        size: [320, 180],
        shots: [{ id: "static_reel", kind: "reel", project: projA, options: { mode: "turntable", frames: 48, fps: 30, res: "320x180" } }],
        audio: {
          soundstage: {
            schema: "bluedraft.soundstage.v1",
            seed: 5,
            listener: { position: [0, 1.5, 0], right: [1, 0, 0] },
            events: [{ id: "bad_rig", voice: "metal", marker: "shot:static_reel:rig:start", duration: 0.2, position: [0, 1, -2], gain_db: -6 }],
          },
        },
      },
      { workspace: wsStatic, allowedRoots: assetRoots },
    ),
    /unknown audio marker "shot:static_reel:rig:start"/i,
  );
  assert.equal(Number(await fs.readFile(invokeCountFile, "utf8")), 2, "Inactive reel preflight must reject before invoking renderer");
});
