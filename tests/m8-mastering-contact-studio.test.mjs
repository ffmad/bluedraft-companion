import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { starter } from "../src/environment/document.ts";
import { Field } from "../src/environment/field.ts";
import { generate } from "../src/environment/kernel.ts";
import { buildEditorial, EDITORIAL_SCHEMA } from "../server/editorial.mjs";
import { timeline as sampleEnvTimeline } from "../server/environment-timeline.mjs";
import { validateShotPhysics } from "../server/physics-motion.mjs";
import { createStudioServer } from "../server/studio-server.mjs";
import { createEditorialMcpHandler } from "../server/editorial-mcp.mjs";
import { verifyRevision } from "../server/revision-store.mjs";
import { pcm24 } from "../tools/film-qa/src/stage/mix.mjs";
import { RATE } from "../tools/film-qa/src/stage/scene.mjs";
import {
  applyBroadcastMastering,
  applySidechainDucking,
  fitScoreToLength,
  measureBs1770Loudness,
  validateDuckingSpec,
  validateMasteringSpec,
  validateScoreFitSpec,
} from "../tools/film-qa/src/stage/mastering.mjs";
import { decodeAudio } from "../tools/film-qa/src/sound.mjs";

const exec = promisify(execFile);
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

const { instance: envWasm } = await WebAssembly.instantiate(
  await fs.readFile(new URL("../src/environment/kernel.wasm", import.meta.url)),
  {},
);

async function tempDir(t, prefix = "bd-m8-") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function makeClip(outPath, color, frames = 24, fps = 24, size = [320, 180]) {
  const dur = (frames / fps).toFixed(6);
  await exec("ffmpeg", [
    "-hide_banner",
    "-nostdin",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `color=c=${color}:s=${size[0]}x${size[1]}:r=${fps}:d=${dur}`,
    "-frames:v",
    String(frames),
    "-c:v",
    "libx264",
    "-crf",
    "16",
    "-pix_fmt",
    "yuv420p",
    "-video_track_timescale",
    String(Math.round(fps) * 512),
    "-movflags",
    "+faststart",
    "-y",
    outPath,
  ]);
  return outPath;
}

function synthChordWav(durationS, amp = 0.25, freqHz = 220) {
  const n = Math.round(durationS * RATE);
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  let seed = 0x51a7c3d1;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x80000000 - 1;
  };
  let lpL = 0;
  let lpR = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const env = Math.min(1, t / 0.03) * Math.min(1, (durationS - t) / 0.03);
    const sweep = freqHz * (1 + 0.18 * Math.sin(2 * Math.PI * 0.41 * t) + 0.09 * Math.sin(2 * Math.PI * 1.13 * t));
    const mod = 0.55 + 0.45 * Math.sin(2 * Math.PI * 0.73 * t + 0.3 * t * t);
    lpL = 0.88 * lpL + 0.12 * rand();
    lpR = 0.88 * lpR + 0.12 * rand();
    l[i] = amp * env * (mod * 0.65 * Math.sin(2 * Math.PI * sweep * t) + 0.35 * lpL);
    r[i] = amp * env * (mod * 0.65 * Math.sin(2 * Math.PI * sweep * 1.12 * t + 0.4) + 0.35 * lpR);
  }
  return { l, r, wav: pcm24(l, r) };
}

async function ffmpegEbur128(filePath) {
  const { stderr } = await exec("ffmpeg", [
    "-hide_banner",
    "-nostdin",
    "-i",
    filePath,
    "-af",
    "ebur128=peak=true",
    "-f",
    "null",
    "-",
  ]);
  const idx = stderr.lastIndexOf("Summary:");
  const sum = idx >= 0 ? stderr.slice(idx) : stderr;
  const iMatch = /I:\s+(-?\d+(?:\.\d+)?)\s+LUFS/.exec(sum);
  const lraMatch = /LRA:\s+(-?\d+(?:\.\d+)?)\s+LU/.exec(sum);
  const tpMatch = /Peak:\s+(-?\d+(?:\.\d+)?)\s+dBFS/.exec(sum);
  return {
    integratedLufs: iMatch ? Number(iMatch[1]) : null,
    lraLu: lraMatch ? Number(lraMatch[1]) : null,
    truePeakDbfs: tpMatch ? Number(tpMatch[1]) : null,
  };
}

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
  ];
  const field = new Field(generate(envWasm.exports, JSON.stringify(doc)), doc.paths);
  const set = {
    motionVersion: 1,
    up: "+Y",
    units: "m",
    sky: false,
    layers: ["site.glb", "actors.glb"],
    lights: [],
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
    ],
  };
  return { doc, field, set };
}

test("M8 BS.1770-4 meter agrees closely with ffmpeg ebur128 on multi-band program", async (t) => {
  const dir = await tempDir(t);
  const { l, r, wav } = synthChordWav(4.0, 0.22, 330);
  const wavPath = path.join(dir, "ref.wav");
  await fs.writeFile(wavPath, wav);

  const ours = measureBs1770Loudness(l, r, RATE);
  const ref = await ffmpegEbur128(wavPath);

  assert.ok(ours.integratedLufs !== null && ref.integratedLufs !== null);
  assert.ok(
    Math.abs(ours.integratedLufs - ref.integratedLufs) <= 0.35,
    `LUFS mismatch: ours=${ours.integratedLufs} vs ffmpeg=${ref.integratedLufs}`,
  );
  assert.ok(
    Math.abs(ours.truePeakDbfs - ref.truePeakDbfs) <= 0.35,
    `True peak mismatch: ours=${ours.truePeakDbfs} vs ffmpeg=${ref.truePeakDbfs}`,
  );
  assert.equal(ours.clippedSamples, 0);
});

test("M8 score_fit supports trim/loop/pad while strict mode rejects mismatched durations before render", async (t) => {
  const dir = await tempDir(t);
  const clipA = await makeClip(path.join(dir, "a.mp4"), "0x204060", 48); // 2.0s @ 24fps
  const shortScore = path.join(dir, "short_08s.wav");
  const longScore = path.join(dir, "long_40s.wav");
  await fs.writeFile(shortScore, synthChordWav(0.8, 0.18, 220).wav);
  await fs.writeFile(longScore, synthChordWav(4.0, 0.18, 260).wav);

  // Unit checks on fitScoreToLength
  const decodedShort = await decodeAudio({ path: shortScore, label: "short" });
  const decodedLong = await decodeAudio({ path: longScore, label: "long" });
  const targetN = 2 * RATE;

  const looped = fitScoreToLength(decodedShort, targetN, validateScoreFitSpec("loop"));
  assert.equal(looped.l.length, targetN);
  assert.equal(looped.fitReport.looped, true);
  assert.ok(Math.max(...looped.l.map(Math.abs)) <= 1.0);

  const padded = fitScoreToLength(decodedShort, targetN, validateScoreFitSpec("pad"));
  assert.equal(padded.l.length, targetN);
  assert.equal(padded.fitReport.mode, "pad");
  assert.equal(padded.l[targetN - 1], 0);

  const trimmed = fitScoreToLength(decodedLong, targetN, validateScoreFitSpec({ mode: "trim", offset_s: 0.5, fade_in_s: 0.1, fade_out_s: 0.3 }));
  assert.equal(trimmed.l.length, targetN);
  assert.equal(trimmed.fitReport.offsetS, 0.5);

  assert.throws(
    () => fitScoreToLength(decodedShort, targetN, validateScoreFitSpec("trim")),
    /requires score duration >= picture/,
  );

  // Editorial preflight: default strict rejects 0.8s score for 2.0s picture BEFORE rendering
  const wsStrict = path.join(dir, "ws-strict");
  await assert.rejects(
    () =>
      buildEditorial(
        {
          schema: EDITORIAL_SCHEMA,
          title: "Strict Score Reject",
          fps: 24,
          size: [320, 180],
          shots: [{ id: "s1", kind: "clip", path: clipA }],
          audio: { score: shortScore, score_db: -6 },
        },
        { workspace: wsStrict, timelineDir: dir },
      ),
    /Incompatible audio\.score duration/,
  );

  // Editorial with score_fit: "loop" succeeds cleanly on the exact same 0.8s score
  const wsLoop = path.join(dir, "ws-loop");
  const loopRes = await buildEditorial(
    {
      schema: EDITORIAL_SCHEMA,
      title: "Loop Score Fit",
      fps: 24,
      size: [320, 180],
      shots: [{ id: "s1", kind: "clip", path: clipA }],
      audio: { score: shortScore, score_db: -6, score_fit: "loop" },
    },
    { workspace: wsLoop, timelineDir: dir },
  );
  assert.equal(loopRes.passed, true);
  assert.equal(loopRes.qa.audio.scoreFit.mode, "loop");
  assert.equal(loopRes.qa.audio.scoreFit.looped, true);
});

test("M8 sidechain ducking measurably attenuates score under FX bursts and recovers cleanly", () => {
  const n = 3 * RATE; // 3 seconds
  const score = { l: new Float32Array(n), r: new Float32Array(n) };
  const fx = { l: new Float32Array(n), r: new Float32Array(n) };
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const s = 0.25 * Math.sin(2 * Math.PI * 220 * t);
    score.l[i] = s;
    score.r[i] = s;
    // Loud 500 Hz FX burst strictly between 1.0s and 1.8s
    if (t >= 1.0 && t <= 1.8) {
      const f = 0.5 * Math.sin(2 * Math.PI * 500 * t);
      fx.l[i] = f;
      fx.r[i] = f;
    }
  }

  const report = applySidechainDucking(
    score,
    fx,
    validateDuckingSpec({ threshold_db: -28, ratio: 4.0, max_reduction_db: 10.0, attack_ms: 15, release_ms: 150 }),
    RATE,
  );

  const rmsWindow = (startS, endS) => {
    const lo = Math.round(startS * RATE);
    const hi = Math.round(endS * RATE);
    let e = 0;
    for (let i = lo; i < hi; i++) e += score.l[i] * score.l[i];
    return 10 * Math.log10(e / Math.max(1, hi - lo) + 1e-18);
  };

  const preDb = rmsWindow(0.2, 0.8);
  const duringDb = rmsWindow(1.15, 1.75);
  const postDb = rmsWindow(2.4, 2.9);

  assert.ok(preDb - duringDb > 4.0, `Expected >4 dB score attenuation during FX burst, got ${(preDb - duringDb).toFixed(2)} dB`);
  assert.ok(Math.abs(postDb - preDb) < 0.8, `Expected score recovery after FX burst, pre=${preDb.toFixed(2)} post=${postDb.toFixed(2)}`);
  assert.ok(report.maxReductionDb > 4.0);
});

test("M8 broadcast mastering hits target LUFS, protects true peak, exports verified stems, and fails closed when unreachable", async (t) => {
  const dir = await tempDir(t);
  const clipA = await makeClip(path.join(dir, "clip.mp4"), "0x2a3b4c", 72); // 3.0s @ 24fps
  const scoreWav = path.join(dir, "score.wav");
  await fs.writeFile(scoreWav, synthChordWav(3.0, 0.14, 196).wav);

  const baseAudio = {
    soundstage: {
      schema: "bluedraft.soundstage.v1",
      title: "M8 Master Test",
      seed: 7,
      listener: { position: [0, 1.5, 0], right: [1, 0, 0] },
      room: { min: [-10, 0, -10], max: [10, 4, 10], tail_db: -24, decay_s: 0.35 },
      events: [
        { id: "bed", voice: "air", at: 0.0, duration: 2.95, position: [0, 1.5, -3], gain_db: -18, brightness: 0.5 },
        { id: "hit", voice: "slide", at: 1.0, duration: 0.6, position: [-0.8, 1.4, -2], gain_db: -6, brightness: 0.7 },
      ],
    },
    score: scoreWav,
    effects_db: -2,
    score_db: -8,
    master_gain_db: 0,
  };

  // 1. Legacy path (no mastering): deterministic 0-LSB repeatability + read-only BS.1770-4 telemetry
  const wsLegacy1 = path.join(dir, "ws-legacy-1");
  const wsLegacy2 = path.join(dir, "ws-legacy-2");
  const leg1 = await buildEditorial(
    { schema: EDITORIAL_SCHEMA, title: "Legacy 1", fps: 24, size: [320, 180], shots: [{ id: "s1", kind: "clip", path: clipA }], audio: baseAudio },
    { workspace: wsLegacy1, timelineDir: dir },
  );
  const leg2 = await buildEditorial(
    { schema: EDITORIAL_SCHEMA, title: "Legacy 2", fps: 24, size: [320, 180], shots: [{ id: "s1", kind: "clip", path: clipA }], audio: baseAudio },
    { workspace: wsLegacy2, timelineDir: dir },
  );
  const wav1 = await fs.readFile(leg1.audioWavPath);
  const wav2 = await fs.readFile(leg2.audioWavPath);
  assert.equal(sha(wav1), sha(wav2), "Legacy master.wav must stay bit-exact");
  assert.equal(typeof leg1.qa.audio.loudness.integratedLufs, "number");
  assert.equal(leg1.qa.audio.mastering, undefined);

  // 2. Broadcast mastered path with ducking + EQ + verified stems + verify_loudness gate
  const wsMaster = path.join(dir, "ws-master");
  const mastRes = await buildEditorial(
    {
      schema: EDITORIAL_SCHEMA,
      title: "Mastered Cut",
      fps: 24,
      size: [320, 180],
      shots: [{ id: "s1", kind: "clip", path: clipA }],
      audio: {
        ...baseAudio,
        effects_db: 4, // Deliberate hot FX gain to prove stem export headroom protection never throws
        ducking: { threshold_db: -28, ratio: 3.5, max_reduction_db: 7.0 },
        mastering: {
          target_lufs: -16.0,
          true_peak_db: -1.5,
          highpass_hz: 30,
          eq: [{ type: "highshelf", freq_hz: 6000, gain_db: 1.0, q: 0.7 }],
          verify_loudness: true,
        },
        export_stems: true,
      },
    },
    { workspace: wsMaster, timelineDir: dir },
  );
  assert.equal(mastRes.passed, true);
  assert.ok(
    Math.abs(mastRes.qa.audio.loudness.integratedLufs - -16.0) <= 0.8,
    `Expected mastered loudness near -16 LUFS, got ${mastRes.qa.audio.loudness.integratedLufs}`,
  );
  assert.ok(
    mastRes.qa.audio.loudness.truePeakDbfs <= -1.15,
    `Expected delivered AAC true peak <= -1.15 dBFS, got ${mastRes.qa.audio.loudness.truePeakDbfs}`,
  );
  assert.equal(mastRes.qa.audio.overFullScaleSamples, 0);

  // Cross-verify delivered film.mp4 directly via ffmpeg ebur128
  const ffRef = await ffmpegEbur128(mastRes.filmPath);
  assert.ok(Math.abs(ffRef.integratedLufs - -16.0) <= 0.8, `ffmpeg ebur128 integrated=${ffRef.integratedLufs}`);
  assert.ok(ffRef.truePeakDbfs <= -1.15, `ffmpeg ebur128 truePeak=${ffRef.truePeakDbfs}`);

  // Verify exported 24-bit stems exist AND are cryptographically verified in manifest.json
  const fxStemPath = path.join(mastRes.revisionDir, "stems/fx.wav");
  const scStemPath = path.join(mastRes.revisionDir, "stems/score.wav");
  assert.ok((await fs.stat(fxStemPath)).size > 44);
  assert.ok((await fs.stat(scStemPath)).size > 44);
  const revCheck = await verifyRevision(wsMaster, mastRes.revisionId, {
    requiredArtifacts: ["film.mp4", "master.wav", "stems/fx.wav", "stems/score.wav"],
  });
  assert.equal(revCheck.ok, true);

  // 3. Fail-closed loudness gate rejects unreachable target (quiet -48 LUFS track capped by +24 dB max makeup)
  const wsFailLoud = path.join(dir, "ws-fail-loud");
  const quietScore = path.join(dir, "quiet_score.wav");
  await fs.writeFile(quietScore, synthChordWav(3.0, 0.008, 196).wav);
  await assert.rejects(
    () =>
      buildEditorial(
        {
          schema: EDITORIAL_SCHEMA,
          title: "Unreachable Loudness Target",
          fps: 24,
          size: [320, 180],
          shots: [{ id: "s1", kind: "clip", path: clipA }],
          audio: {
            score: quietScore,
            score_db: -20,
            mastering: {
              target_lufs: -10.0,
              true_peak_db: -1.5,
              lufs_tolerance_lu: 1.0,
              verify_loudness: true,
            },
          },
        },
        { workspace: wsFailLoud, timelineDir: dir },
      ),
    /Delivered loudness .* deviates from target/,
  );
});

test("M8 native ground-contact & suspension-margin QA passes bounded suspension and fails closed on sink/saturation", () => {
  const { doc, field, set } = makeUnrelatedSyntheticEnv();
  const plan = {
    version: 1,
    fps: 24,
    frames: 72,
    size: [320, 180],
    travel: {
      actor: "rover",
      profile: {
        start_station: 15,
        start_speed_mps: 8.0,
        segments: [
          { kind: "cruise", duration_s: 0.75 },
          { kind: "brake_to_stop", duration_s: 1.25 },
          { kind: "hold", duration_s: 1.0 },
        ],
      },
      dynamics: {
        pitch_per_g_deg: 2.2,
        heave_per_g_m: 0.02,
        settle_hz: 2.0,
        settle_zeta: 0.65,
        suspension_travel_m: 0.14,
      },
    },
  };

  const planned = sampleEnvTimeline(doc, field, set, plan);
  assert.ok(Array.isArray(planned.contactSamples) && planned.contactSamples.length === 72);
  // Ensure frames[] stays completely clean (no extra keys polluting Jolteon directives)
  assert.equal(planned.frames[0].contactSamples, undefined);

  const passQa = validateShotPhysics(planned.frames, {
    fps: 24,
    wheelDiameter: 1.0,
    actorId: "rover",
    contactSamples: planned.contactSamples,
    maxContactErrorMm: 20.0,
    maxSuspensionTravelLocal: 0.14,
  });
  assert.equal(passQa.ok, true, `Expected bounded rover physics pass, got: ${JSON.stringify(passQa.defects)}`);
  assert.ok(passQa.contactSummary);
  assert.equal(passQa.contactSummary.overLimitCount, 0);
  assert.equal(passQa.contactSummary.saturatedFrames, 0);
  assert.ok(passQa.contactSummary.worstAbsGapMm < 20.0);

  // Synthetic sink (-62 mm) and suspension clamp saturation must FAIL CLOSED
  const badSamples = structuredClone(planned.contactSamples);
  badSamples[18].axles[0].wheelGapsMm = [-62.4, -61.8];
  badSamples[18].axles[0].suspensionUsedLocal = 0.14;
  const failQa = validateShotPhysics(planned.frames, {
    fps: 24,
    wheelDiameter: 1.0,
    actorId: "rover",
    contactSamples: badSamples,
    maxContactErrorMm: 20.0,
    maxSuspensionTravelLocal: 0.14,
  });
  assert.equal(failQa.ok, false);
  const defectTypes = new Set(failQa.defects.map((d) => d.type));
  assert.ok(defectTypes.has("ground_contact_violation"), `Missing ground_contact_violation: ${JSON.stringify(failQa.defects)}`);
  assert.ok(defectTypes.has("suspension_clamp_saturated"), `Missing suspension_clamp_saturated: ${JSON.stringify(failQa.defects)}`);
  assert.equal(failQa.contactSummary.overLimitCount, 2);
  assert.equal(failQa.contactSummary.saturatedFrames, 1);
});

test("M8 Studio HTTP POST /audio + MCP editorial_adjust_audio & editorial_status round-trip zero-retrace mastering", async (t) => {
  const root = await tempDir(t, "bd-m8-studio-");
  const wsDir = path.join(root, "film-m8");
  await fs.mkdir(wsDir, { recursive: true });
  const clipA = await makeClip(path.join(wsDir, "a.mp4"), "0x224466", 36);
  const clipB = await makeClip(path.join(wsDir, "b.mp4"), "0x553322", 36);
  const scoreWav = path.join(wsDir, "score.wav");
  await fs.writeFile(scoreWav, synthChordWav(3.0, 0.16, 220).wav);

  const timeline = {
    schema: EDITORIAL_SCHEMA,
    title: "Studio M8 Film",
    fps: 24,
    size: [320, 180],
    shots: [
      { id: "shot_a", kind: "clip", path: clipA },
      { id: "shot_b", kind: "clip", path: clipB },
    ],
    audio: {
      soundstage: {
        schema: "bluedraft.soundstage.v1",
        title: "Stage M8",
        seed: 21,
        listener: { position: [0, 1.5, 0], right: [1, 0, 0] },
        room: { min: [-8, 0, -8], max: [8, 4, 8], tail_db: -24, decay_s: 0.35 },
        events: [
          { id: "air", voice: "air", at: 0.0, duration: 2.9, position: [0, 1.5, -3], gain_db: -18, brightness: 0.55 },
          { id: "pulse", voice: "slide", at: 1.1, duration: 0.5, position: [-0.7, 1.5, -2], gain_db: -7, brightness: 0.7 },
        ],
      },
      score: scoreWav,
      effects_db: -2,
      score_db: -6,
      master_gain_db: 0,
    },
  };
  const tlPath = path.join(wsDir, "timeline.json");
  await fs.writeFile(tlPath, JSON.stringify(timeline, null, 2) + "\n");
  const rev1 = await buildEditorial(tlPath, { workspace: wsDir, label: "seed" });

  // Modify draft timeline title (unbuilt draft edit) to verify zero-retrace /audio preserves it!
  const dirtyDraft = { ...timeline, title: "Unsaved Draft Title Edit" };
  await fs.writeFile(tlPath, JSON.stringify(dirtyDraft, null, 2) + "\n");

  const { server } = createStudioServer({
    roots: [root],
    editorialDir: root,
    editorialAssetRoots: [root],
    host: "127.0.0.1",
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;

  // 1. Apply broadcast mastering + sidechain ducking + export_stems via HTTP POST /audio
  const res = await fetch(`${url}/api/editorial/workspaces/film-m8/audio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedRevisionId: rev1.revisionId,
      effects_db: -1.5,
      score_db: -5.5,
      mastering: { target_lufs: -16.0, true_peak_db: -1.5, highpass_hz: 28, verify_loudness: true },
      ducking: { threshold_db: -26, max_reduction_db: 6.5 },
      export_stems: true,
      label: "m8-master",
    }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.result.summary.framesTraced, 0);
  assert.equal(body.result.summary.timelinePictureCacheHit, true);
  assert.equal(body.result.qa.video.videoStreamSha256, rev1.qa.video.videoStreamSha256);

  // Verify filmCraftQa & audioConfig surfaced on GET /workspaces/:id
  const wsDetail = body.workspace;
  assert.ok(wsDetail.accepted.filmCraftQa);
  assert.equal(wsDetail.accepted.filmCraftQa.loudness.mastered, true);
  assert.equal(wsDetail.accepted.filmCraftQa.loudness.ducked, true);
  assert.equal(wsDetail.accepted.filmCraftQa.loudness.hasStems, true);
  assert.ok(Math.abs(wsDetail.accepted.filmCraftQa.loudness.integratedLufs - -16.0) <= 0.8);
  assert.equal(wsDetail.accepted.audioConfig.export_stems, true);

  // Unbuilt draft title edit must stay intact while audio mastering synced!
  const draftAfter = JSON.parse(await fs.readFile(tlPath, "utf8"));
  assert.equal(draftAfter.title, "Unsaved Draft Title Edit");
  assert.equal(draftAfter.audio.mastering.target_lufs, -16);
  assert.equal(draftAfter.audio.export_stems, true);

  // 2. MCP editorial_status & editorial_adjust_audio disable mastering cleanly via `null`
  const mcp = createEditorialMcpHandler({ editorialRoot: root, assetRoots: [root] });
  const statusRes = await mcp("editorial_status", { workspace: "film-m8" });
  assert.equal(statusRes.accepted.filmCraftQa.loudness.mastered, true);

  const clearRes = await mcp("editorial_adjust_audio", {
    workspace: "film-m8",
    expectedRevisionId: body.result.revisionId,
    mastering: null,
    ducking: null,
    export_stems: false,
    label: "m8-clear",
  });
  assert.equal(clearRes.passed, true);
  assert.equal(clearRes.summary.framesTraced, 0);
  assert.equal(clearRes.qa.audio.mastering, undefined);
  assert.equal(clearRes.qa.audio.ducking, undefined);

  const draftCleared = JSON.parse(await fs.readFile(tlPath, "utf8"));
  assert.equal(draftCleared.audio.mastering, undefined);
  assert.equal(draftCleared.audio.ducking, undefined);
  assert.equal(draftCleared.audio.export_stems, false);
  assert.equal(draftCleared.title, "Unsaved Draft Title Edit");

  // Re-sync draft title to match accepted revision, then re-apply mastering + strict non-bypassed export
  draftCleared.title = timeline.title;
  await fs.writeFile(tlPath, JSON.stringify(draftCleared, null, 2) + "\n");
  const remasterRes = await mcp("editorial_adjust_audio", {
    workspace: "film-m8",
    expectedRevisionId: clearRes.revisionId,
    mastering: { target_lufs: -18.0, true_peak_db: -1.5, verify_loudness: true },
    label: "m8-cinema",
  });
  assert.equal(remasterRes.passed, true);

  const expRes = await fetch(`${url}/api/editorial/workspaces/film-m8/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: remasterRes.revisionId, allowUnready: false }),
  });
  const expBody = await expRes.json();
  assert.equal(expRes.status, 200, JSON.stringify(expBody));
  assert.equal(expBody.export.delivery.releaseReady, true);
  assert.ok(Math.abs(expBody.export.delivery.audio.loudness.integratedLufs - -18.0) <= 0.8);
  assert.equal(expBody.export.delivery.audio.mastering.targetLufs, -18);
});
