import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  buildEditorial,
  clearOrphanedLock,
  decodedSelectedFrameMd5s,
  editorialStatus,
  EDITORIAL_SCHEMA,
  openEditorialCache,
  recoverWorkspace,
  rollbackEditorialWorkspace,
  validateTimeline,
  verifyStagedFilm,
} from "../server/editorial.mjs";
import {
  createCandidate,
  ensureWorkspace,
  listRevisions,
  markCandidateFailed,
  readAccepted,
  rollbackRevision,
  sha256File,
  sweepStaging,
  verifyRevision,
  withWorkspaceLock,
} from "../server/revision-store.mjs";

const exec = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMPANION_BIN = path.resolve(__dirname, "../bin/bluedraft-companion.mjs");

async function tempDir(t, prefix = "bd-m3-") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * Generate a deterministic real H.264 MP4 clip with distinct color and exact frame count at canonical timescale.
 */
async function makeColorClip(outPath, { color = "0x336699", frames = 12, fps = 24, size = [320, 180] } = {}) {
  const dur = (frames / fps).toFixed(6);
  const ts = Math.round(fps) * 512;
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
    String(ts),
    "-movflags",
    "+faststart",
    "-y",
    outPath,
  ]);
  return outPath;
}

function makeSoundstageScene({ seed = 7, short = false } = {}) {
  const events = [
    { id: "air_bed", voice: "air", at: 0.0, duration: short ? 0.48 : 0.96, position: [0.4, 1.6, -3.0], gain_db: -14, brightness: 0.65 },
    { id: "hit_open", voice: "metal", at: 0.08, duration: 0.25, position: [-1.2, 1.4, -2.5], gain_db: -8, pitch_hz: 320, brightness: 0.7 },
    { id: "slide_mid", voice: "slide", at: short ? 0.15 : 0.36, duration: short ? 0.30 : 0.45, position: [1.5, 1.3, -2.0], gain_db: -6, brightness: 0.8 },
  ];
  return {
    schema: "bluedraft.soundstage.v1",
    title: "M3 Test Stage",
    seed,
    listener: { position: [0, 1.5, 0], right: [1, 0, 0] },
    room: { min: [-8, 0, -8], max: [8, 4, 8], tail_db: -24, decay_s: 0.35 },
    events,
  };
}

test("M3 Gate 1 (gain-only edit) & Gate 2 (single shot insert + localized edit) enforce zero unnecessary retraces and clean boundaries", async (t) => {
  const root = await tempDir(t, "bd-m3-g12-");
  const workspace = path.join(root, "workspace");
  const cacheDir = path.join(root, "cache");

  const renderCalls = [];
  const renderShot = async (shot, ctx) => {
    renderCalls.push(shot.id);
    await makeColorClip(ctx.outPath, {
      color: shot.spec.color,
      frames: shot.spec.frames,
      fps: ctx.timeline.fps,
      size: ctx.timeline.size,
    });
    return { clipPath: ctx.outPath, framesTraced: shot.spec.frames, framesCached: 0 };
  };

  // --- Rev 1: Initial 2-shot cut + 48 kHz soundstage audio at effects_db = -9 ---
  const baseTimeline = {
    schema: EDITORIAL_SCHEMA,
    title: "M3 Cut",
    fps: 24,
    size: [320, 180],
    shots: [
      { id: "shot_a", kind: "custom", spec: { color: "0x224466", frames: 12 } },
      { id: "shot_b", kind: "custom", spec: { color: "0x664422", frames: 12 } },
    ],
    audio: {
      soundstage: makeSoundstageScene(),
      effects_db: -9,
      score_db: 0,
      master_gain_db: 0,
    },
  };

  const rev1 = await buildEditorial(baseTimeline, { workspace, cacheDir, label: "rev1-cold", renderShot });
  assert.equal(rev1.passed, true);
  assert.equal(rev1.summary.shotsTotal, 2);
  assert.equal(rev1.summary.shotsCacheHit, 0);
  assert.equal(rev1.summary.framesTotal, 24);
  assert.equal(rev1.summary.framesTraced, 24);
  assert.equal(rev1.boundaries.length, 1);
  assert.equal(rev1.boundaries[0].cutFrame, 12);
  assert.equal(rev1.boundaries[0].ok, true);
  assert.equal(rev1.qa.ok, true);
  assert.equal(rev1.qa.audio.overFullScaleSamples, 0);
  assert.equal(rev1.qa.audio.breaks, 0);
  assert.ok(rev1.qa.audio.sync.matched > 0, "expected matched sync windows");
  assert.ok(rev1.qa.audio.sync.maxAbsoluteLagMs <= 8, `sync lag too high: ${rev1.qa.audio.sync.maxAbsoluteLagMs}`);
  assert.deepEqual(renderCalls, ["shot_a", "shot_b"]);

  // --- Rev 2 (Gate 1): Gain-only edit (effects_db: -9 -> -3, +6 dB) ---
  renderCalls.length = 0;
  const gainTimeline = structuredClone(baseTimeline);
  gainTimeline.audio.effects_db = -3;
  const rev2 = await buildEditorial(gainTimeline, { workspace, cacheDir, label: "rev2-gain", renderShot });

  assert.equal(rev2.passed, true);
  assert.deepEqual(renderCalls, [], "Gate 1: gain-only edit MUST invoke zero shot renders");
  assert.equal(rev2.summary.framesTraced, 0, "Gate 1: gain-only edit MUST trace 0 frames");
  assert.equal(rev2.summary.framesCached, 24);
  assert.equal(rev2.summary.shotsCacheHit, 2);
  assert.equal(rev2.summary.timelinePictureCacheHit, true, "Gate 1: timeline picture MUST hit cache");
  assert.equal(rev2.summary.videoReencoded, false, "Gate 1: video MUST NOT be re-encoded");
  assert.equal(rev2.summary.audioFxCacheHit, true, "Gate 1: soundstage spatial FX stem MUST hit cache");
  assert.equal(rev2.summary.audioCacheHit, false, "Gate 1: mixed audio master MUST recompute for gain change");
  assert.equal(rev2.summary.audioRemuxed, true);
  assert.ok(rev2.qa.video.maxPtsDriftMs <= 1.0, "Gate 1: lossless -c:v copy must keep PTS drift <= 1ms");
  assert.ok(rev2.qa.audio.sync.maxAbsoluteLagMs <= 8);
  // Verify the gain edit genuinely lifted RMS by ~5-6 dB (allow slight AAC + ceiling variance).
  const rmsDeltaDb = rev2.qa.audio.channelRmsDbfs[0] - rev1.qa.audio.channelRmsDbfs[0];
  assert.ok(
    rmsDeltaDb >= 4.5 && rmsDeltaDb <= 6.8,
    `Expected ~+6 dB RMS change after gain edit, measured ${rmsDeltaDb.toFixed(2)} dB`,
  );
  // Picture bytes must be 100% identical between Rev 1 and Rev 2.
  assert.equal(
    await sha256File(rev2.picturePath),
    await sha256File(rev1.picturePath),
    "Gate 1: picture.mp4 must be byte-identical across gain-only edit",
  );

  // --- Rev 3 (Gate 2a): Single shot insert between shot_a and shot_b ---
  renderCalls.length = 0;
  const insertTimeline = structuredClone(gainTimeline);
  insertTimeline.shots = [
    gainTimeline.shots[0],
    { id: "shot_insert", kind: "custom", spec: { color: "0x226644", frames: 12 } },
    gainTimeline.shots[1],
  ];
  const rev3 = await buildEditorial(insertTimeline, { workspace, cacheDir, label: "rev3-insert", renderShot });

  assert.equal(rev3.passed, true);
  assert.deepEqual(renderCalls, ["shot_insert"], "Gate 2: ONLY the inserted shot may render");
  assert.equal(rev3.summary.shotsTotal, 3);
  assert.equal(rev3.summary.shotsCacheHit, 2);
  assert.equal(rev3.summary.shotsRendered, 1);
  assert.equal(rev3.summary.framesTotal, 36);
  assert.equal(rev3.summary.framesTraced, 12, "Gate 2: ONLY the 12 inserted frames may trace");
  assert.equal(rev3.summary.framesCached, 24);
  assert.equal(rev3.boundaries.length, 2);
  assert.equal(rev3.boundaries[0].cutFrame, 12);
  assert.equal(rev3.boundaries[1].cutFrame, 24);
  assert.ok(rev3.boundaries.every((b) => b.ok && b.gapErrorMs <= 2.5), JSON.stringify(rev3.boundaries));
  assert.equal(rev3.qa.ok, true);
  assert.ok(rev3.qa.audio.sync.maxAbsoluteLagMs <= 8);

  // --- Rev 4 (Gate 2b): Localized edit of ONLY shot_insert ---
  renderCalls.length = 0;
  const editInsertTimeline = structuredClone(insertTimeline);
  editInsertTimeline.shots[1].spec.color = "0x883355";
  const rev4 = await buildEditorial(editInsertTimeline, { workspace, cacheDir, label: "rev4-localized", renderShot });

  assert.equal(rev4.passed, true);
  assert.deepEqual(renderCalls, ["shot_insert"], "Gate 2b: ONLY modified shot_insert may re-render");
  assert.equal(rev4.summary.shotsCacheHit, 2);
  assert.equal(rev4.summary.framesTraced, 12);
  assert.equal(rev4.summary.framesCached, 24);
  // Audio duration and audio settings did NOT change between Rev 3 and Rev 4 -> audio hits cache 100%!
  assert.equal(rev4.summary.audioCacheHit, true, "Localized picture edit with unchanged duration MUST reuse audio cache");
});

test("M3 Gate 3 (crash safety): mid-render exception, SIGKILL child worker, and pre-promote crash leave accepted intact", async (t) => {
  const root = await tempDir(t, "bd-m3-g3-");
  const workspace = path.join(root, "workspace");
  const cacheDir = path.join(root, "cache");

  const renderShot = async (shot, ctx) => {
    await makeColorClip(ctx.outPath, {
      color: shot.spec.color,
      frames: shot.spec.frames,
      fps: ctx.timeline.fps,
      size: ctx.timeline.size,
    });
    return { clipPath: ctx.outPath, framesTraced: shot.spec.frames, framesCached: 0 };
  };

  const tl1 = {
    schema: EDITORIAL_SCHEMA,
    title: "Stable Cut",
    fps: 24,
    size: [320, 180],
    shots: [{ id: "shot_a", kind: "custom", spec: { color: "0x114477", frames: 12 } }],
    audio: { soundstage: makeSoundstageScene({ short: true }), effects_db: -6 },
  };
  const rev1 = await buildEditorial(tl1, { workspace, cacheDir, label: "accepted-v1", renderShot });
  assert.equal(rev1.passed, true);

  // Snapshot byte-level state of accepted revision BEFORE inducing crashes.
  const acceptedBeforeRaw = await fs.readFile(path.join(workspace, "accepted.json"), "utf8");
  const currentTargetBefore = await fs.readlink(path.join(workspace, "current"));
  const filmShaBefore = await sha256File(rev1.filmPath);
  const pictureShaBefore = await sha256File(rev1.picturePath);
  const manifestShaBefore = await sha256File(path.join(rev1.revisionDir, "manifest.json"));

  // Crash A: worker writes partial garbage and throws mid-render on a new edit.
  const tlCrashA = structuredClone(tl1);
  tlCrashA.shots.push({ id: "shot_crash", kind: "custom", spec: { color: "0xaa0000", frames: 12 } });
  await assert.rejects(
    buildEditorial(tlCrashA, {
      workspace,
      cacheDir,
      label: "crash-mid-render",
      renderShot: async (shot, ctx) => {
        if (shot.id === "shot_crash") {
          await fs.writeFile(ctx.outPath, Buffer.from("TRUNCATED_PARTIAL_MP4"));
          throw Error("Simulated GPU worker crash mid-frame 4");
        }
        return renderShot(shot, ctx);
      },
    }),
    /Simulated GPU worker crash/,
  );

  // Crash B: real child process receives SIGKILL mid-flight during shot execution.
  const tlCrashB = structuredClone(tl1);
  tlCrashB.shots.push({ id: "shot_sigkill", kind: "custom", spec: { color: "0x00aa00", frames: 12 } });
  await assert.rejects(
    buildEditorial(tlCrashB, {
      workspace,
      cacheDir,
      label: "crash-sigkill",
      renderShot: async (shot, ctx) => {
        if (shot.id === "shot_sigkill") {
          await new Promise((resolvePromise, rejectPromise) => {
            const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
            child.once("spawn", () => child.kill("SIGKILL"));
            child.once("close", (code, signal) => {
              rejectPromise(Error(`Worker killed with signal ${signal || code}`));
            });
          });
        }
        return renderShot(shot, ctx);
      },
    }),
    /Worker killed with signal SIGKILL/,
  );

  // Crash C: failure right after mux+QA, immediately before atomic promotion.
  const tlCrashC = structuredClone(tl1);
  tlCrashC.audio.effects_db = -2;
  await assert.rejects(
    buildEditorial(tlCrashC, {
      workspace,
      cacheDir,
      label: "crash-pre-promote",
      renderShot,
      beforePromote: async () => {
        throw Error("Simulated power loss right before promotion");
      },
    }),
    /Simulated power loss/,
  );

  // Verify previously accepted revision is 100% intact and byte-identical after ALL THREE crashes!
  const acceptedAfterRaw = await fs.readFile(path.join(workspace, "accepted.json"), "utf8");
  const currentTargetAfter = await fs.readlink(path.join(workspace, "current"));
  assert.equal(acceptedAfterRaw, acceptedBeforeRaw, "accepted.json MUST be untouched after worker crashes");
  assert.equal(currentTargetAfter, currentTargetBefore, "current symlink MUST be untouched after worker crashes");
  assert.equal(await sha256File(rev1.filmPath), filmShaBefore);
  assert.equal(await sha256File(rev1.picturePath), pictureShaBefore);
  assert.equal(await sha256File(path.join(rev1.revisionDir, "manifest.json")), manifestShaBefore);

  const st = await editorialStatus(workspace);
  assert.equal(st.acceptedRevisionId, rev1.revisionId);
  assert.equal(st.acceptedVerified, true);
  assert.equal(st.revisions.length, 1, "Failed candidates must NEVER enter revisions/");
  assert.equal(st.stagingEntries.length, 3, "Failed candidates remain isolated under .staging/");
});

test("M3 rollback, tamper rejection, corrupted cache self-healing, and CLI integration", async (t) => {
  const root = await tempDir(t, "bd-m3-cli-");
  const workspace = path.join(root, "workspace");
  const cacheDir = path.join(root, "cache");
  const clipA = await makeColorClip(path.join(root, "clip_a.mp4"), { color: "0x204060", frames: 12 });
  const clipB = await makeColorClip(path.join(root, "clip_b.mp4"), { color: "0x604020", frames: 12 });

  const tlFile = path.join(root, "timeline.json");
  const tl = {
    schema: EDITORIAL_SCHEMA,
    title: "CLI Cut",
    fps: 24,
    size: [320, 180],
    shots: [
      { id: "clip_a", kind: "clip", path: clipA },
      { id: "clip_b", kind: "clip", path: clipB },
    ],
    audio: { soundstage: makeSoundstageScene({ short: true }), effects_db: -6 },
  };
  await fs.writeFile(tlFile, JSON.stringify(tl, null, 2));

  // Build Rev 1 via real CLI binary.
  const b1 = await exec(process.execPath, [
    COMPANION_BIN,
    "editorial",
    "build",
    tlFile,
    "--workspace",
    workspace,
    "--cache",
    cacheDir,
    "--json",
  ]);
  const r1 = JSON.parse(b1.stdout);
  assert.equal(r1.passed, true);

  // Build Rev 2 with gain change via CLI -> 0 retraces, picture cache hit.
  tl.audio.effects_db = -2;
  await fs.writeFile(tlFile, JSON.stringify(tl, null, 2));
  const b2 = await exec(process.execPath, [
    COMPANION_BIN,
    "editorial",
    "build",
    tlFile,
    "--workspace",
    workspace,
    "--cache",
    cacheDir,
    "--json",
  ]);
  const r2 = JSON.parse(b2.stdout);
  assert.equal(r2.summary.timelinePictureCacheHit, true);
  assert.equal(r2.summary.framesTraced, 0);

  // Status via CLI.
  const stRes = await exec(process.execPath, [COMPANION_BIN, "editorial", "status", workspace, "--json"]);
  const st = JSON.parse(stRes.stdout);
  assert.equal(st.acceptedRevisionId, r2.revisionId);
  assert.equal(st.acceptedVerified, true);
  assert.equal(st.revisions.length, 2);

  // Rollback via CLI to Rev 1.
  const rbRes = await exec(process.execPath, [
    COMPANION_BIN,
    "editorial",
    "rollback",
    workspace,
    "--revision",
    r1.revisionId,
    "--json",
  ]);
  const rb = JSON.parse(rbRes.stdout);
  assert.equal(rb.revisionId, r1.revisionId);
  const acc = await readAccepted(workspace);
  assert.equal(acc.accepted.revisionId, r1.revisionId);
  assert.equal(acc.verified, true);

  // Tamper 1 byte in Rev 2's film.mp4 -> verifyRevision & rollbackRevision MUST reject!
  const rev2Film = path.join(workspace, "revisions", r2.revisionId, "film.mp4");
  const buf = await fs.readFile(rev2Film);
  buf[buf.length - 1] ^= 0xff;
  await fs.writeFile(rev2Film, buf);
  const checkTampered = await verifyRevision(workspace, r2.revisionId);
  assert.equal(checkTampered.ok, false);
  await assert.rejects(rollbackRevision(workspace, r2.revisionId), /Cannot rollback to unverified revision/);

  // Corrupt a cached shot-picture clip in .cache -> next build detects SHA mismatch, self-heals & passes!
  const shotCacheStage = path.join(cacheDir, "editorial-v1", "shot-picture");
  const cachedKeys = await fs.readdir(shotCacheStage);
  assert.ok(cachedKeys.length >= 1);
  await fs.writeFile(path.join(shotCacheStage, cachedKeys[0], "clip.mp4"), Buffer.from("CORRUPTED_CACHE"));
  tl.audio.effects_db = -1;
  await fs.writeFile(tlFile, JSON.stringify(tl, null, 2));
  const r3 = await buildEditorial(tlFile, { workspace, cacheDir, label: "self-heal" });
  assert.equal(r3.passed, true);
  assert.equal(r3.qa.ok, true);
  const listAfter = await listRevisions(workspace);
  assert.equal(listAfter.acceptedRevisionId, r3.revisionId);

  // CLI rollback MUST sync timeline.json back to Rev 1's audio gain (-6 dB)!
  await exec(process.execPath, [
    COMPANION_BIN,
    "editorial",
    "rollback",
    workspace,
    "--revision",
    r1.revisionId,
    "--json",
  ]);
  const syncedTl = JSON.parse(await fs.readFile(path.join(workspace, "timeline.json"), "utf8"));
  assert.equal(syncedTl.audio.effects_db, -6, "CLI editorial rollback must sync timeline.json");
});

test("M3 audit regressions: timeline validation, read-only dryRun, muted audio rejection, symlink revision rejection, and safe sweepStaging", async (t) => {
  const root = await tempDir(t, "bd-m3-reg-");
  const workspace = path.join(root, "workspace");
  const cacheDir = path.join(root, "cache");
  const clipA = await makeColorClip(path.join(root, "clip_a.mp4"), { color: "0x204060", frames: 12 });

  // 1. Reject executable overrides, bad trims, out-of-range combined gains, and invalid lag limits.
  assert.throws(() => validateTimeline({
    schema: EDITORIAL_SCHEMA, fps: 24, size: [320, 180],
    shots: [{ id: "s1", kind: "environment_shot", set: "x", plan: {}, jolteonBin: "/bin/sh" }],
  }), /jolteonBin/);
  assert.throws(() => validateTimeline({
    schema: EDITORIAL_SCHEMA, fps: 24, size: [320, 180],
    shots: [{ id: "s1", kind: "reel", project: "x", options: { renderer: "/bin/sh" } }],
  }), /renderer/);
  assert.throws(() => validateTimeline({
    schema: EDITORIAL_SCHEMA, fps: 24, size: [320, 180],
    shots: [{ id: "s1", kind: "clip", path: clipA }],
    audio: { effects_db: 12, master_gain_db: 12 },
  }), /Combined audio gain/);
  assert.throws(() => validateTimeline({
    schema: EDITORIAL_SCHEMA, fps: 24, size: [320, 180],
    shots: [{ id: "s1", kind: "clip", path: clipA }],
    qa: { max_lag_ms: -5 },
  }), /max_lag_ms/);

  // 2. dryRun MUST NOT create .dry-run/ or mutate workspace disk.
  const tl = {
    schema: EDITORIAL_SCHEMA,
    title: "DryRun Check",
    fps: 24,
    size: [320, 180],
    shots: [{ id: "clip_a", kind: "clip", path: clipA }],
    audio: { soundstage: makeSoundstageScene({ short: true }), effects_db: -6 },
  };
  const dry = await buildEditorial(tl, { workspace, cacheDir, dryRun: true });
  assert.equal(dry.dryRun, true);
  await assert.rejects(fs.lstat(path.join(workspace, ".dry-run")));

  // 3. Build a real revision, then test silent-muxed-audio rejection in verifyStagedFilm!
  const r1 = await buildEditorial(tl, { workspace, cacheDir, label: "base" });
  const silentFilm = path.join(root, "silent_audio.mp4");
  await exec("ffmpeg", [
    "-hide_banner", "-nostdin", "-v", "error",
    "-i", r1.picturePath,
    "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
    "-t", "0.5",
    "-map", "0:v:0", "-map", "1:a:0",
    "-c:v", "copy", "-c:a", "aac", "-b:a", "224k",
    "-y", silentFilm,
  ]);
  const picInspect = await (await import("../tools/film-qa/src/media.mjs")).inspect({ path: r1.picturePath, label: "picture.mp4" });
  const audioJson = JSON.parse(await fs.readFile(path.join(r1.revisionDir, "audio.json"), "utf8"));
  const silentQa = await verifyStagedFilm({
    filmPath: silentFilm,
    timelinePicture: { picturePath: r1.picturePath, frames: picInspect.info.frames, pts: picInspect.pts, boundaries: [] },
    shots: [{ id: "clip_a", framesTotal: 12 }],
    audioResult: { wavPath: r1.audioWavPath, report: audioJson },
    timeline: validateTimeline(tl),
  });
  assert.equal(silentQa.ok, false, "Silent muxed audio MUST fail verifyStagedFilm when master.wav is audible");
  assert.ok(silentQa.blockers.some((b) => /silent\/muted/i.test(b)), JSON.stringify(silentQa.blockers));

  // 4. Symlinked revision directory under revisions/ MUST fail verifyRevision.
  const externalRev = path.join(root, "external-rev");
  await fs.cp(r1.revisionDir, externalRev, { recursive: true });
  await fs.symlink(externalRev, path.join(workspace, "revisions", "rev-9999-symlink"));
  const symCheck = await verifyRevision(workspace, "rev-9999-symlink");
  assert.equal(symCheck.ok, false);
  assert.ok(symCheck.blockers.some((b) => /symlinks forbidden/i.test(b)));

  // 5. sweepStaging skips active live-PID staging candidates while cleaning failed ones.
  const activeCand = await createCandidate(workspace, { label: "still-running" });
  const failedCand = await createCandidate(workspace, { label: "already-failed" });
  await markCandidateFailed(failedCand, Error("boom"));
  const swept = await sweepStaging(workspace);
  assert.ok(swept.removed.includes(failedCand.candidateId));
  assert.ok(swept.skipped.includes(activeCand.candidateId));

  // 6. withWorkspaceLock rejects concurrent in-process lock acquisition even across stale locks,
  //    and ensureWorkspace rejects a symlinked revisions/ container.
  const lockWs = path.join(root, "lock-ws");
  await ensureWorkspace(lockWs);
  await fs.writeFile(path.join(lockWs, ".editorial.lock"), JSON.stringify({ pid: 99999999, nonce: "dead" }));
  let releaseFirst;
  let markEntered;
  const entered = new Promise((r) => { markEntered = r; });
  const firstHold = withWorkspaceLock(lockWs, () => new Promise((r) => {
    releaseFirst = r;
    markEntered();
  }));
  await assert.rejects(withWorkspaceLock(lockWs, async () => {}), /locked/);
  await entered;
  releaseFirst("done");
  assert.equal(await firstHold, "done");

  const symContainerWs = path.join(root, "sym-container-ws");
  const extRevs = path.join(root, "ext-revs");
  await fs.mkdir(symContainerWs, { recursive: true });
  await fs.mkdir(extRevs, { recursive: true });
  await fs.symlink(extRevs, path.join(symContainerWs, "revisions"));
  await assert.rejects(ensureWorkspace(symContainerWs), /local non-symlink directory/);
});

test("Codex #1: parent SIGKILL at every promotion and rollback swap window recovers cleanly via accepted.json authority", async (t) => {
  const root = await tempDir(t, "bd-codex1-swap-");
  const workspace = path.join(root, "ws");
  const cacheDir = path.join(root, "cache");
  const clipA = await makeColorClip(path.join(root, "a.mp4"), { color: "0x224466", frames: 12 });
  const clipB = await makeColorClip(path.join(root, "b.mp4"), { color: "0x664422", frames: 12 });
  const tl1 = {
    schema: EDITORIAL_SCHEMA,
    title: "Swap Test V1",
    fps: 24,
    size: [320, 180],
    shots: [{ id: "s1", kind: "clip", path: clipA }],
    audio: { soundstage: makeSoundstageScene({ short: true }), effects_db: -6 },
  };
  const tl2 = {
    ...tl1,
    title: "Swap Test V2",
    shots: [
      { id: "s1", kind: "clip", path: clipA },
      { id: "s2", kind: "clip", path: clipB },
    ],
    audio: { soundstage: makeSoundstageScene({ short: false }), effects_db: -2 },
  };
  const tlPath = path.join(workspace, "timeline.json");
  await fs.mkdir(workspace, { recursive: true });
  await fs.writeFile(tlPath, JSON.stringify(tl1, null, 2));
  const rev1 = await buildEditorial(tlPath, { workspace, cacheDir, label: "v1" });

  // Helper to spawn an isolated child process that SIGKILLs itself inside a swap hook!
  const runCrashChild = (scriptBody) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", scriptBody], {
        cwd: path.resolve(__dirname, ".."),
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stderr = "";
      child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
      child.once("close", (code, signal) => resolve({ code, signal, stderr }));
    });

  // 1a. Parent SIGKILL BEFORE `accepted.json` write during promotion: rev1 stays authoritative & intact!
  await fs.writeFile(tlPath, JSON.stringify(tl2, null, 2));
  const crashBeforeAcc = await runCrashChild(`
    import { buildEditorial } from "./server/editorial.mjs";
    await buildEditorial(${JSON.stringify(tlPath)}, {
      workspace: ${JSON.stringify(workspace)},
      cacheDir: ${JSON.stringify(cacheDir)},
      label: "crash-before-acc",
      onBeforeAcceptedWrite: () => process.kill(process.pid, "SIGKILL"),
    });
  `);
  assert.equal(crashBeforeAcc.signal, "SIGKILL", crashBeforeAcc.stderr);
  const afterCrash1a = await readAccepted(workspace, { verify: true, requiredArtifacts: ["film.mp4"] });
  assert.equal(afterCrash1a.accepted.revisionId, rev1.revisionId);
  assert.equal(afterCrash1a.verified, true);
  assert.equal(afterCrash1a.currentSynced, true);

  // 1b. Parent SIGKILL AFTER `accepted.json` write, BEFORE `current` symlink swap!
  //     New revision MUST remain intact in revisions/ (NEVER removed), and recoverWorkspace() MUST heal `current`.
  const crashAfterAcc = await runCrashChild(`
    import { buildEditorial } from "./server/editorial.mjs";
    await buildEditorial(${JSON.stringify(tlPath)}, {
      workspace: ${JSON.stringify(workspace)},
      cacheDir: ${JSON.stringify(cacheDir)},
      label: "crash-after-acc",
      onAfterAcceptedWrite: () => process.kill(process.pid, "SIGKILL"),
    });
  `);
  assert.equal(crashAfterAcc.signal, "SIGKILL", crashAfterAcc.stderr);
  const splitState = await readAccepted(workspace, { verify: true, requiredArtifacts: ["film.mp4"] });
  assert.notEqual(splitState.accepted.revisionId, rev1.revisionId);
  assert.equal(splitState.verified, true, "Committed revision target MUST still exist and verify cleanly");
  assert.equal(splitState.currentSynced, false, "Derived current symlink lagged before recovery");
  const rev2Id = splitState.accepted.revisionId;

  const recPromote = await recoverWorkspace(workspace, { requiredArtifacts: ["film.mp4"] });
  assert.equal(recPromote.revisionId, rev2Id);
  assert.equal(recPromote.repairedCurrent, true);
  const healedAfterPromote = await readAccepted(workspace, { verify: true, requiredArtifacts: ["film.mp4"] });
  assert.equal(healedAfterPromote.currentSynced, true);

  // 1c. Rollback parent SIGKILL AFTER `accepted.json` write, BEFORE `current` swap & `timeline.json` sync!
  const crashRbAfterAcc = await runCrashChild(`
    import { rollbackEditorialWorkspace } from "./server/editorial.mjs";
    await rollbackEditorialWorkspace(${JSON.stringify(workspace)}, ${JSON.stringify(rev1.revisionId)}, {
      onAfterAcceptedWrite: () => process.kill(process.pid, "SIGKILL"),
    });
  `);
  assert.equal(crashRbAfterAcc.signal, "SIGKILL", crashRbAfterAcc.stderr);
  const splitRb = await readAccepted(workspace, { verify: true, requiredArtifacts: ["film.mp4"] });
  assert.equal(splitRb.accepted.revisionId, rev1.revisionId);
  assert.equal(splitRb.currentSynced, false);
  // Draft timeline.json still had v2 before recovery!
  assert.equal(JSON.parse(await fs.readFile(tlPath, "utf8")).title, "Swap Test V2");

  const recRb = await recoverWorkspace(workspace, { requiredArtifacts: ["film.mp4"] });
  assert.equal(recRb.revisionId, rev1.revisionId);
  assert.equal(recRb.repairedCurrent, true);
  assert.equal(recRb.syncedTimeline, true, "Pending rollback draft sync MUST recover timeline.json on restart");
  assert.equal(JSON.parse(await fs.readFile(tlPath, "utf8")).title, "Swap Test V1");
  assert.equal((await readAccepted(workspace, { verify: true })).currentSynced, true);

  // 1d. Rollback parent SIGKILL AFTER `current` swap, BEFORE `timeline.json` sync!
  const crashRbBeforeDraft = await runCrashChild(`
    import { rollbackEditorialWorkspace } from "./server/editorial.mjs";
    await rollbackEditorialWorkspace(${JSON.stringify(workspace)}, ${JSON.stringify(rev2Id)}, {
      onBeforeDraftSync: () => process.kill(process.pid, "SIGKILL"),
    });
  `);
  assert.equal(crashRbBeforeDraft.signal, "SIGKILL", crashRbBeforeDraft.stderr);
  assert.equal((await readAccepted(workspace, { verify: true })).currentSynced, true);
  assert.equal(JSON.parse(await fs.readFile(tlPath, "utf8")).title, "Swap Test V1");
  const recRb2 = await recoverWorkspace(workspace, { requiredArtifacts: ["film.mp4"] });
  assert.equal(recRb2.syncedTimeline, true);
  assert.equal(JSON.parse(await fs.readFile(tlPath, "utf8")).title, "Swap Test V2");

  // 1e. SIGKILL during rollback -> IMMEDIATELY run CLI `editorial build timeline.json` WITHOUT manual recoverWorkspace!
  //     Build MUST recover under lock FIRST and build the rolled-back V1 timeline (NOT the stale V2 draft!).
  const crashRbForImmediateBuild = await runCrashChild(`
    import { rollbackEditorialWorkspace } from "./server/editorial.mjs";
    await rollbackEditorialWorkspace(${JSON.stringify(workspace)}, ${JSON.stringify(rev1.revisionId)}, {
      onAfterAcceptedWrite: () => process.kill(process.pid, "SIGKILL"),
    });
  `);
  assert.equal(crashRbForImmediateBuild.signal, "SIGKILL", crashRbForImmediateBuild.stderr);
  assert.equal(JSON.parse(await fs.readFile(tlPath, "utf8")).title, "Swap Test V2", "Draft still stale before build");
  const { stdout: cliBuiltOut } = await exec(process.execPath, [
    COMPANION_BIN, "editorial", "build", tlPath, "--workspace", workspace, "--cache", cacheDir, "--label", "post-crash-cli", "--json",
  ]);
  const cliBuilt = JSON.parse(cliBuiltOut);
  assert.equal(cliBuilt.passed, true);
  assert.equal(cliBuilt.title, "Swap Test V1", "Immediate CLI build after interrupted rollback MUST build recovered V1, not stale V2!");
  assert.equal(cliBuilt.summary.shotsTotal, 1);
  assert.equal(JSON.parse(await fs.readFile(tlPath, "utf8")).title, "Swap Test V1");

  // 1f. Rollback MUST NOT swallow timeline sync errors when timeline.resolved.json is unreadable/unwritable!
  const blockedDir = path.join(workspace, "timeline.json");
  await fs.rm(blockedDir, { force: true });
  await fs.mkdir(blockedDir); // Make timeline.json a directory so atomic rename fails!
  await assert.rejects(rollbackEditorialWorkspace(workspace, rev2Id));
  await fs.rm(blockedDir, { recursive: true, force: true });
  const recFinal = await recoverWorkspace(workspace, { requiredArtifacts: ["film.mp4"] });
  assert.equal(recFinal.revisionId, rev2Id);
  assert.equal(recFinal.syncedTimeline, true);
});

test("Codex #2: two real child processes racing a dead lock serialize cleanly & symlinked .cache/.staging fail closed", async (t) => {
  const root = await tempDir(t, "bd-codex2-lock-");
  const lockWs = path.join(root, "lock-ws");
  await ensureWorkspace(lockWs);
  await fs.writeFile(
    path.join(lockWs, ".editorial.lock"),
    JSON.stringify({ pid: 99999999, nonce: "deadbeef01", acquiredAt: "2020-01-01T00:00:00Z" }) + "\n",
  );

  const workerScript = `
    import { withWorkspaceLock } from "./server/revision-store.mjs";
    const id = process.argv[1];
    try {
      await withWorkspaceLock(${JSON.stringify(lockWs)}, async () => {
        console.log("ENTER:" + id);
        await new Promise((r) => setTimeout(r, 350));
        console.log("EXIT:" + id);
      });
      process.exit(0);
    } catch (err) {
      console.log("LOCKED:" + id + ":" + err.message);
      process.exit(42);
    }
  `;

  const spawnContender = (id) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", workerScript, id], {
        cwd: path.resolve(__dirname, ".."),
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
      child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
      child.once("close", (code) => resolve({ id, code, stdout: stdout.trim(), stderr: stderr.trim() }));
    });

  // Launch 3 simultaneous OS processes racing the exact same dead-PID lock!
  const results = await Promise.all([spawnContender("p1"), spawnContender("p2"), spawnContender("p3")]);
  const winners = results.filter((r) => r.code === 0);
  const losers = results.filter((r) => r.code === 42);
  assert.equal(winners.length, 1, `Expected strictly 1 winner, got: ${JSON.stringify(results)}`);
  assert.equal(losers.length, 2, `Expected strictly 2 locked losers, got: ${JSON.stringify(results)}`);
  assert.match(winners[0].stdout, /ENTER:p\d[\s\S]*EXIT:p\d/);
  // Lock must be cleanly released after winner exits.
  await assert.rejects(fs.lstat(path.join(lockWs, ".editorial.lock")), { code: "ENOENT" });

  // Double-crash contention case: dead main lock + abandoned reclaim guard MUST fail closed for ALL concurrent contenders
  // (0 winners, zero concurrent critical sections!) until explicit exclusive recovery (`clearOrphanedLock`).
  await fs.writeFile(
    path.join(lockWs, ".editorial.lock"),
    JSON.stringify({ pid: 99999998, nonce: "deadowner2", acquiredAt: "2020-01-01T00:00:00Z" }) + "\n",
  );
  const deadMainSt = await fs.lstat(path.join(lockWs, ".editorial.lock"));
  const orphanGuardPath = path.join(lockWs, `.editorial.reclaim.${deadMainSt.ino}.deadowner2`);
  await fs.writeFile(
    orphanGuardPath,
    JSON.stringify({ pid: 99999997, nonce: "deadreclaim", targetIno: deadMainSt.ino, targetNonce: "deadowner2" }) + "\n",
  );
  const oldTime = new Date(Date.now() - 10000);
  await fs.utimes(orphanGuardPath, oldTime, oldTime);

  const doubleCrashResults = await Promise.all([spawnContender("d1"), spawnContender("d2"), spawnContender("d3")]);
  assert.equal(
    doubleCrashResults.filter((r) => r.code === 0).length,
    0,
    `Double-crash orphaned reclaim guard MUST fail closed for all contenders, got: ${JSON.stringify(doubleCrashResults)}`,
  );
  assert.equal(doubleCrashResults.filter((r) => r.code === 42).length, 3);
  const cleared = await clearOrphanedLock(lockWs);
  assert.equal(cleared.cleared, true);
  assert.equal(await withWorkspaceLock(lockWs, async () => "recovered-ok"), "recovered-ok");

  // clearOrphanedLock MUST refuse to delete a corrupt/unparseable lock with unknown ownership!
  await fs.writeFile(path.join(lockWs, ".editorial.lock"), "{ corrupt-unknown-owner");
  await assert.rejects(clearOrphanedLock(lockWs), /owner PID is missing or corrupt/);
  await fs.rm(path.join(lockWs, ".editorial.lock"), { force: true });

  // Symlinked `.cache` and `.staging` containers MUST be rejected before any write.
  const symWs = path.join(root, "sym-cache-ws");
  const outsideDir = path.join(root, "outside-cache");
  await fs.mkdir(symWs, { recursive: true });
  await fs.mkdir(outsideDir, { recursive: true });
  await fs.symlink(outsideDir, path.join(symWs, ".cache"));
  const clipA = await makeColorClip(path.join(root, "c.mp4"), { color: "0x112233", frames: 12 });
  const tl = { schema: EDITORIAL_SCHEMA, title: "Sym Cache", fps: 24, size: [320, 180], shots: [{ id: "a", kind: "clip", path: clipA }] };
  await assert.rejects(buildEditorial(tl, { workspace: symWs, dryRun: true }), /non-symlink directory/);
  await assert.rejects(buildEditorial(tl, { workspace: symWs }), /non-symlink directory/);
  await assert.rejects(
    openEditorialCache(path.join(symWs, ".cache")).put("test", "k1", { "c.mp4": clipA }),
    /non-symlink directory/,
  );

  const symStagingWs = path.join(root, "sym-staging-ws");
  await fs.mkdir(symStagingWs, { recursive: true });
  await fs.symlink(outsideDir, path.join(symStagingWs, ".staging"));
  await assert.rejects(ensureWorkspace(symStagingWs), /non-symlink directory/);
});

test("Codex #3, #7, #8 & Advisory: mid-QA tamper fails promotion, mixed-GOP concat & strict audio QA hold, non-canonical sky rejected, and cold/warm FX audio is bit-identical", async (t) => {
  const root = await tempDir(t, "bd-codex-378-");
  const workspace = path.join(root, "ws");
  const cacheDir = path.join(root, "cache");

  // 1. Codex #3: Mutating film.mp4, master.wav, or qa.json between QA and promotion MUST reject promotion!
  const clipA = await makeColorClip(path.join(root, "a.mp4"), { color: "0x224466", frames: 12 });
  const baseTl = {
    schema: EDITORIAL_SCHEMA,
    title: "Tamper Guard",
    fps: 24,
    size: [320, 180],
    shots: [{ id: "s1", kind: "clip", path: clipA }],
    audio: { soundstage: makeSoundstageScene({ short: true }), effects_db: -6 },
  };
  const cleanRev = await buildEditorial(baseTl, { workspace, cacheDir, label: "clean" });

  for (const targetFile of ["film.mp4", "master.wav", "qa.json"]) {
    await assert.rejects(
      buildEditorial(baseTl, {
        workspace,
        cacheDir,
        label: `tamper-${targetFile}`,
        beforePromote: async ({ candidate }) => {
          const p = path.join(candidate.dir, targetFile);
          const buf = await fs.readFile(p);
          buf[buf.length - 1] ^= 0xff;
          await fs.writeFile(p, buf);
        },
      }),
      /changed between QA verification and promotion/,
    );
    const acc = await readAccepted(workspace, { verify: true });
    assert.equal(acc.accepted.revisionId, cleanRev.revisionId, `Accepted must remain intact after ${targetFile} tamper`);
  }

  // 1b. Codex #3b: In-process `beforePromote` hook mutating qaReport (clearing blockers / deleting verifiedDigests)
  //     MUST have zero effect because buildEditorial snapshots verdict + complete digest map and passes a clone!
  await assert.rejects(
    buildEditorial(baseTl, {
      workspace,
      cacheDir,
      label: "tamper-hook-mutate",
      beforePromote: async ({ candidate, qaReport }) => {
        qaReport.ok = true;
        qaReport.blockers.length = 0;
        delete qaReport.verifiedDigests["film.mp4"];
        const p = path.join(candidate.dir, "film.mp4");
        const buf = await fs.readFile(p);
        buf[buf.length - 1] ^= 0xff;
        await fs.writeFile(p, buf);
      },
    }),
    /changed between QA verification and promotion/,
  );

  // 2. Codex #7a: Mixed-GOP concat (-g 6 -bf 2 -refs 3 vs -g 24 -bf 0 -refs 1) detects stream incompatibility,
  //    re-encodes cleanly via filtergraph concat, verifies cut-frame SSIM >= 0.96, AND proves bit-exact film video stream!
  const mixedClip1 = path.join(root, "mixed_bframes.mp4");
  const mixedClip2 = path.join(root, "mixed_nobframes.mp4");
  await exec("ffmpeg", [
    "-hide_banner", "-nostdin", "-v", "error",
    "-f", "lavfi", "-i", "testsrc2=s=320x180:r=24:d=0.5",
    "-frames:v", "12",
    "-c:v", "libx264", "-profile:v", "high", "-g", "6", "-bf", "2", "-refs", "3", "-crf", "16",
    "-pix_fmt", "yuv420p", "-video_track_timescale", "12288", "-movflags", "+faststart", "-y", mixedClip1,
  ]);
  await exec("ffmpeg", [
    "-hide_banner", "-nostdin", "-v", "error",
    "-f", "lavfi", "-i", "smptebars=s=320x180:r=24:d=0.5",
    "-frames:v", "12",
    "-c:v", "libx264", "-profile:v", "high", "-g", "24", "-bf", "0", "-refs", "1", "-crf", "16",
    "-pix_fmt", "yuv420p", "-video_track_timescale", "12288", "-movflags", "+faststart", "-y", mixedClip2,
  ]);
  const mixedWs = path.join(root, "mixed-ws");
  const mixedRes = await buildEditorial(
    {
      schema: EDITORIAL_SCHEMA,
      title: "Mixed GOP Cut",
      fps: 24,
      size: [320, 180],
      shots: [
        { id: "bframe_shot", kind: "clip", path: mixedClip1 },
        { id: "closed_shot", kind: "clip", path: mixedClip2 },
      ],
      audio: { soundstage: makeSoundstageScene({ short: false }), effects_db: -6 },
    },
    { workspace: mixedWs, cacheDir: path.join(root, "mixed-cache"), label: "mixed-gop" },
  );
  assert.equal(mixedRes.passed, true);
  assert.equal(mixedRes.summary.framesTotal, 24);
  assert.equal(mixedRes.summary.videoReencoded, true);
  assert.equal(mixedRes.qa.video.videoStreamMatched, true);
  assert.equal(mixedRes.qa.video.cutVerification.method, "ssim_mixed_gop_reencode");
  assert.ok(mixedRes.qa.video.cutVerification.minCutSsim >= 0.96);
  assert.equal(mixedRes.boundaries[0].md5Matched, true);

  // 3. Codex #7b: Re-encoded video stream (matching PTS, different bitstream payload) MUST fail verifyStagedFilm!
  const reencFilm = path.join(root, "reenc_video.mp4");
  await exec("ffmpeg", [
    "-hide_banner", "-nostdin", "-v", "error",
    "-i", cleanRev.picturePath,
    "-i", cleanRev.audioWavPath,
    "-map", "0:v:0", "-map", "1:a:0",
    "-c:v", "libx264", "-crf", "28", "-pix_fmt", "yuv420p", "-video_track_timescale", "12288",
    "-c:a", "aac", "-b:a", "224k", "-ar", "48000", "-ac", "2",
    "-y", reencFilm,
  ]);
  const picInspect = await (await import("../tools/film-qa/src/media.mjs")).inspect({
    path: cleanRev.picturePath,
    label: "picture.mp4",
  });
  const cleanAudioJson = JSON.parse(await fs.readFile(path.join(cleanRev.revisionDir, "audio.json"), "utf8"));
  const reencQa = await verifyStagedFilm({
    filmPath: reencFilm,
    timelinePicture: { picturePath: cleanRev.picturePath, frames: picInspect.info.frames, pts: picInspect.pts, boundaries: [] },
    shots: [{ id: "s1", framesTotal: 12 }],
    audioResult: { wavPath: cleanRev.audioWavPath, report: cleanAudioJson },
    timeline: validateTimeline(baseTl),
  });
  assert.equal(reencQa.ok, false);
  assert.equal(reencQa.video.videoStreamMatched, false);
  assert.ok(reencQa.blockers.some((b) => /bitstream payload differs/i.test(b)), JSON.stringify(reencQa.blockers));

  // 3b. Codex #7d (gain-mismatch negative control): Old -6 dB film paired with new -3 dB master.wav (+3 dB gain diff,
  //     identical picture/timing/correlation) MUST fail verifyStagedFilm on per-channel decoded RMS check!
  const louderRev = await buildEditorial(
    { ...baseTl, audio: { ...baseTl.audio, effects_db: -3 } },
    { workspace, cacheDir, label: "louder-neg-ctrl" },
  );
  const louderAudioJson = JSON.parse(await fs.readFile(path.join(louderRev.revisionDir, "audio.json"), "utf8"));
  const wrongGainQa = await verifyStagedFilm({
    filmPath: cleanRev.filmPath,
    timelinePicture: { picturePath: louderRev.picturePath, frames: picInspect.info.frames, pts: picInspect.pts, boundaries: [] },
    shots: [{ id: "s1", framesTotal: 12 }],
    audioResult: { wavPath: louderRev.audioWavPath, report: louderAudioJson },
    timeline: validateTimeline({ ...baseTl, audio: { ...baseTl.audio, effects_db: -3 } }),
  });
  assert.equal(wrongGainQa.ok, false, "Old -6 dB film paired with -3 dB master.wav MUST fail per-channel RMS QA");
  assert.ok(wrongGainQa.blockers.some((b) => /Per-channel audio RMS mismatch/i.test(b)), JSON.stringify(wrongGainQa.blockers));

  // 4. Codex #7c: Audio truncated by 150 ms (> 30 ms tail/1440 samples) AND partial-match weak audible windows MUST fail!
  const clip3s = await makeColorClip(path.join(root, "clip3s.mp4"), { color: "0x335577", frames: 72 });
  const longScene = {
    schema: "bluedraft.soundstage.v1",
    title: "3s Stage",
    seed: 13,
    listener: { position: [0, 1.5, 0], right: [1, 0, 0] },
    room: { min: [-8, 0, -8], max: [8, 4, 8], tail_db: -24, decay_s: 0.3 },
    events: [
      { id: "e1", voice: "air", at: 0.0, duration: 2.9, position: [0, 1.5, -2], gain_db: -12, brightness: 0.65 },
      { id: "e2", voice: "slide", at: 0.3, duration: 0.5, position: [-1, 1.4, -2], gain_db: -6, brightness: 0.7 },
      { id: "e3", voice: "slide", at: 1.4, duration: 0.6, position: [1, 1.4, -2], gain_db: -6, brightness: 0.8 },
      { id: "e4", voice: "slide", at: 2.3, duration: 0.5, position: [0, 1.4, -2], gain_db: -6, brightness: 0.75 },
    ],
  };
  const longTl = {
    schema: EDITORIAL_SCHEMA,
    title: "3s Audio QA",
    fps: 24,
    size: [320, 180],
    shots: [{ id: "long_s", kind: "clip", path: clip3s }],
    audio: { soundstage: longScene, effects_db: -4 },
  };
  const longWs = path.join(root, "long-ws");
  const longRev = await buildEditorial(longTl, { workspace: longWs, cacheDir: path.join(root, "long-cache") });
  const longPicInspect = await (await import("../tools/film-qa/src/media.mjs")).inspect({
    path: longRev.picturePath,
    label: "picture.mp4",
  });
  const longAudioJson = JSON.parse(await fs.readFile(path.join(longRev.revisionDir, "audio.json"), "utf8"));

  // 4a. Truncated audio (2.85s audio on 3.00s picture => tailMs ≈ -150 ms, sample diff ≈ 7200 > 1440) MUST fail!
  const truncFilm = path.join(root, "trunc_audio.mp4");
  await exec("ffmpeg", [
    "-hide_banner", "-nostdin", "-v", "error",
    "-i", longRev.picturePath,
    "-t", "2.85", "-i", longRev.audioWavPath,
    "-map", "0:v:0", "-map", "1:a:0",
    "-c:v", "copy", "-c:a", "aac", "-b:a", "224k", "-ar", "48000", "-ac", "2",
    "-y", truncFilm,
  ]);
  const truncQa = await verifyStagedFilm({
    filmPath: truncFilm,
    timelinePicture: { picturePath: longRev.picturePath, frames: longPicInspect.info.frames, pts: longPicInspect.pts, boundaries: [] },
    shots: [{ id: "long_s", framesTotal: 72 }],
    audioResult: { wavPath: longRev.audioWavPath, report: longAudioJson },
    timeline: validateTimeline(longTl),
  });
  assert.equal(truncQa.ok, false);
  assert.ok(truncQa.blockers.some((b) => /tailMs|sample count/i.test(b)), JSON.stringify(truncQa.blockers));

  // 4b. Single matched window (first 1.0s matches master) + uncorrelated noise for remaining 2.0s MUST fail!
  const partialFilm = path.join(root, "partial_bad_audio.mp4");
  await exec("ffmpeg", [
    "-hide_banner", "-nostdin", "-v", "error",
    "-i", longRev.picturePath,
    "-i", longRev.audioWavPath,
    "-f", "lavfi", "-i", "anoisesrc=color=pink:r=48000:a=0.25:d=2.0:seed=99",
    "-filter_complex", "[1:a]atrim=0:1.0,asetpts=PTS-STARTPTS[a0];[2:a]aformat=channel_layouts=stereo,atrim=0:2.0,asetpts=PTS-STARTPTS[a1];[a0][a1]concat=n=2:v=0:a=1[aout]",
    "-map", "0:v:0", "-map", "[aout]",
    "-c:v", "copy", "-c:a", "aac", "-b:a", "224k", "-ar", "48000", "-ac", "2",
    "-y", partialFilm,
  ]);
  const partialQa = await verifyStagedFilm({
    filmPath: partialFilm,
    timelinePicture: { picturePath: longRev.picturePath, frames: longPicInspect.info.frames, pts: longPicInspect.pts, boundaries: [] },
    shots: [{ id: "long_s", framesTotal: 72 }],
    audioResult: { wavPath: longRev.audioWavPath, report: longAudioJson },
    timeline: validateTimeline(longTl),
  });
  assert.equal(partialQa.ok, false, "Partial 1-window match alongside uncorrelated audio MUST fail QA");
  assert.ok(partialQa.blockers.some((b) => /weak|coverage/i.test(b)), JSON.stringify(partialQa.blockers));

  // 5. Codex #8: Non-canonical truthy `manifest.sky` string in environment set MUST be rejected!
  const badEnvSet = path.join(root, "bad-env-set");
  await fs.mkdir(badEnvSet, { recursive: true });
  await fs.writeFile(path.join(badEnvSet, "placement.json"), JSON.stringify({ layers: [], sky: "not_sky_hdr.hdr" }));
  await fs.writeFile(path.join(badEnvSet, "environment.bdenv.json"), JSON.stringify({ schema: "bluedraft.environment.v1" }));
  await assert.rejects(
    buildEditorial(
      {
        schema: EDITORIAL_SCHEMA,
        title: "Bad Sky",
        fps: 24,
        size: [320, 180],
        shots: [{ id: "env1", kind: "environment_shot", set: badEnvSet, plan: { frames: 6 } }],
      },
      { workspace: path.join(root, "bad-sky-ws"), dryRun: true },
    ),
    /Non-canonical placement\.json sky value/,
  );

  // 6. Codex Advisory: Cold FX render vs warm FX cache hit produce BIT-FOR-BIT identical master.wav (0 LSB diff)!
  const detWs = path.join(root, "det-ws");
  const detCache = path.join(root, "det-cache");
  const detTl = {
    schema: EDITORIAL_SCHEMA,
    title: "Deterministic Audio",
    fps: 24,
    size: [320, 180],
    shots: [{ id: "s1", kind: "clip", path: clipA }],
    audio: { soundstage: makeSoundstageScene({ short: true }), effects_db: -3 },
  };
  const coldRun = await buildEditorial(detTl, { workspace: detWs, cacheDir: detCache, label: "cold-fx" });
  assert.equal(coldRun.summary.audioFxCacheHit, false);
  // Evict ONLY `audio-mix` cache so `soundstage-fx` hits warm cache while `combine()` + `pcm24()` re-runs!
  await fs.rm(path.join(detCache, "editorial-v1", "audio-mix"), { recursive: true, force: true });
  const warmRun = await buildEditorial(detTl, { workspace: detWs, cacheDir: detCache, label: "warm-fx" });
  assert.equal(warmRun.summary.audioCacheHit, false);
  assert.equal(warmRun.summary.audioFxCacheHit, true);
  const [coldBytes, warmBytes] = await Promise.all([
    fs.readFile(coldRun.audioWavPath),
    fs.readFile(warmRun.audioWavPath),
  ]);
  assert.equal(coldBytes.equals(warmBytes), true, "Cold and warm FX audio masters MUST be bit-for-bit identical (0 LSB diff)");
});

test("M5 Temporal Film-QA, 1-frame flash negative control, key-frame fast verify overflow guard, and camera.offsets validation", async (t) => {
  const root = await tempDir(t, "bd-m5-filmqa-");
  const ws = path.join(root, "ws");
  const cacheDir = path.join(root, "cache");

  // 1. Validate camera.offsets schema: valid 8-number row passes, 7-number / non-finite fails with 400.
  const validEnvTl = validateTimeline({
    schema: EDITORIAL_SCHEMA,
    title: "Offsets OK",
    fps: 24,
    size: [320, 180],
    shots: [
      {
        id: "env_1",
        kind: "environment_shot",
        set: "./set",
        plan: { frames: 12, camera: { offsets: [[0, 0, 0, 0, 0, 0, 0, 0], [0.5, 0.2, 0, -0.3, 0, 0, 0, -2]] } },
      },
    ],
  });
  assert.equal(validEnvTl.shots[0].plan.camera.offsets.length, 2);

  assert.throws(
    () =>
      validateTimeline({
        schema: EDITORIAL_SCHEMA,
        title: "Offsets Bad",
        fps: 24,
        size: [320, 180],
        shots: [
          {
            id: "env_1",
            kind: "environment_shot",
            set: "./set",
            plan: { frames: 12, camera: { offsets: [[0, 0, 0, 0, 0, 0, 0]] } },
          },
        ],
      }),
    /8-number keyframes/,
  );

  // 2. Clean 2-shot cut passes filmQa with expectedCuts === 1, 0 defects; fast key-frame verify catches frame-count drift!
  const clip1 = await makeColorClip(path.join(root, "c1.mp4"), { color: "0x224466", frames: 12 });
  const clip2 = await makeColorClip(path.join(root, "c2.mp4"), { color: "0x664422", frames: 12 });
  const cleanTl = {
    schema: EDITORIAL_SCHEMA,
    title: "Clean Cut",
    fps: 24,
    size: [320, 180],
    shots: [
      { id: "s1", kind: "clip", path: clip1 },
      { id: "s2", kind: "clip", path: clip2 },
    ],
    audio: { soundstage: makeSoundstageScene({ short: false }), effects_db: -4 },
  };
  const rev1 = await buildEditorial(cleanTl, { workspace: ws, cacheDir, label: "clean" });
  assert.equal(rev1.qa.filmQa.enabled, true);
  assert.equal(rev1.qa.filmQa.ok, true);
  assert.equal(rev1.qa.filmQa.defectCount, 0);
  assert.equal(rev1.qa.filmQa.expectedCuts, 1);
  assert.equal(rev1.qa.video.verificationMode, "full_framemd5");
  assert.ok(rev1.qa.video.keyFrameMd5s["0"] && rev1.qa.video.keyFrameMd5s["11"] && rev1.qa.video.keyFrameMd5s["12"] && rev1.qa.video.keyFrameMd5s["23"]);

  // Negative controls on decodedSelectedFrameMd5s overflow/underflow sentinel:
  const exactCheck = await decodedSelectedFrameMd5s(rev1.filmPath, [0, 11, 12, 23], 24);
  assert.equal(exactCheck.exactCountMatched, true);
  // Expecting 23 frames on a 24-frame film MUST trigger the overflow sentinel (`eq(n,23)` + `eq(n,22)` -> extra frame!)
  const overflowCheck = await decodedSelectedFrameMd5s(rev1.filmPath, [0, 11, 12, 22], 23);
  assert.equal(overflowCheck.exactCountMatched, false, "Overflow sentinel MUST fail when film has more frames than expected");
  // Expecting 25 frames on a 24-frame film MUST fail because frame 24 does not exist!
  const underflowCheck = await decodedSelectedFrameMd5s(rev1.filmPath, [0, 11, 12, 24], 25);
  assert.equal(underflowCheck.exactCountMatched, false, "Missing end frame MUST fail when film has fewer frames than expected");

  // Fast reuseVerifiedPicture path on rev1 hits streamhash_plus_key_framemd5 AND reuses filmQa in 0 ms!
  const acc1 = await readAccepted(ws, { verify: true, requiredArtifacts: ["film.mp4", "picture.mp4"] });
  const rev2 = await buildEditorial(
    { ...cleanTl, audio: { ...cleanTl.audio, effects_db: -1 } },
    {
      workspace: ws,
      cacheDir,
      label: "fast-gain",
      reuseVerifiedPicture: {
        revisionId: acc1.accepted.revisionId,
        picturePath: path.join(acc1.revisionDir, "picture.mp4"),
        expectedPictureSha256: acc1.manifest.artifacts["picture.mp4"].sha256,
        manifest: acc1.manifest,
      },
    },
  );
  assert.equal(rev2.summary.framesTraced, 0);
  assert.equal(rev2.qa.video.verificationMode, "streamhash_plus_key_framemd5");
  assert.equal(rev2.qa.video.videoStreamMatched, true);
  assert.equal(rev2.qa.filmQa.reusedFromPicture, true);
  assert.equal(rev2.qa.filmQa.ok, true);

  // 3. Real 1-Frame Flash Negative Control: paint a single bright yellow flash on EXACT frame 6 inside a 14-frame dark clip!
  const flashClip = path.join(root, "clip_with_1f_flash.mp4");
  await exec("ffmpeg", [
    "-hide_banner", "-nostdin", "-v", "error",
    "-f", "lavfi", "-i", "color=c=0x203850:s=320x180:r=24:d=0.6",
    "-vf", "drawbox=x=0:y=0:w=iw:h=ih:color=0xf5e860:t=fill:enable='eq(n\\,6)'",
    "-frames:v", "14",
    "-c:v", "libx264", "-profile:v", "high", "-bf", "0", "-refs", "1", "-crf", "16", "-pix_fmt", "yuv420p",
    "-y", flashClip,
  ]);
  const flashWs = path.join(root, "flash-ws");
  const flashTl = {
    schema: EDITORIAL_SCHEMA,
    title: "Flash Defect Clip",
    fps: 24,
    size: [320, 180],
    shots: [{ id: "bad_shot", kind: "clip", path: flashClip }],
    audio: null,
  };
  const flashRev = await buildEditorial(flashTl, { workspace: flashWs, cacheDir });
  assert.equal(flashRev.qa.ok, true, "Technical QA passes so director can inspect the flash frame in Studio");
  assert.equal(flashRev.qa.filmQa.ok, false, "Temporal film-QA MUST detect the 1-frame flash at f6");
  assert.ok(
    flashRev.qa.filmQa.defects.some((d) => d.type === "return" && d.frame === 6),
    `Expected return defect at frame 6, got ${JSON.stringify(flashRev.qa.filmQa.defects)}`,
  );

  // With strict_visual: true, promotion MUST be rejected!
  await assert.rejects(
    buildEditorial(
      { ...flashTl, qa: { strict_visual: true } },
      { workspace: flashWs, cacheDir, label: "strict-flash" },
    ),
    /Visual film-QA defect \(return\) at frame 6/,
  );

  // 4. Codex Blocker #4: Contradictory cached filmQa (`ok=true, defectCount=1, defects=[]` or `ok=false, defects=[]`)
  //    MUST fail coherence checks (triggering fresh rescan on reuse, and failing Release READY in deriveEditorialVerdicts)!
  const { deriveEditorialVerdicts } = await import("../server/editorial-notes.mjs");
  const picInspect1 = await (await import("../tools/film-qa/src/media.mjs")).inspect({
    path: rev1.picturePath,
    label: "picture.mp4",
  });
  const rev1Meta = acc1.manifest.metadata;
  const contradictoryCached = {
    schema: "bluedraft.editorial.filmqa.v1",
    enabled: true,
    ok: true,
    framesScanned: 24,
    defectCount: 1,
    advisoryCount: 0,
    defects: [],
    advisories: [],
    allowBlackout: false,
    allowWhiteout: false,
  };
  const rescannedQa = await verifyStagedFilm({
    filmPath: rev2.filmPath,
    timelinePicture: {
      picturePath: rev2.picturePath,
      pictureSha256: rev1Meta.pictureSha256,
      frames: 24,
      pts: picInspect1.pts,
      boundaries: rev1Meta.boundaries,
      reusedVerifiedPicture: true,
      keyFrameMd5s: rev1Meta.keyFrameMd5s,
      streamHash: rev1Meta.pictureStreamHash,
      cachedFilmQa: contradictoryCached,
    },
    shots: rev1Meta.shots,
    audioResult: { wavPath: rev2.audioWavPath, report: JSON.parse(await fs.readFile(path.join(rev2.revisionDir, "audio.json"), "utf8")) },
    timeline: validateTimeline({ ...cleanTl, audio: { ...cleanTl.audio, effects_db: -1 }, qa: { strict_visual: true } }),
  });
  assert.equal(rescannedQa.filmQa.reusedFromPicture, false, "Contradictory cached filmQa MUST NOT be reused; must rescan!");
  assert.equal(rescannedQa.filmQa.ok, true);
  assert.equal(rescannedQa.filmQa.defectCount, 0);

  // Contradictory verdicts in deriveEditorialVerdicts MUST ALL fail closed!
  const vCountMismatch = deriveEditorialVerdicts({
    accepted: {
      verified: true,
      manifest: {
        metadata: {
          qa: {
            ok: true,
            blockers: [],
            video: { videoStreamMatched: true, frames: 24 },
            filmQa: contradictoryCached,
          },
        },
      },
    },
  });
  assert.equal(vCountMismatch.visual.status, "failed");
  assert.equal(vCountMismatch.release.ready, false);

  const vFailNoRows = deriveEditorialVerdicts({
    accepted: {
      verified: true,
      manifest: {
        metadata: {
          qa: {
            ok: true,
            blockers: [],
            video: { videoStreamMatched: true, frames: 24 },
            filmQa: { ...contradictoryCached, ok: false, defectCount: 0 },
          },
        },
      },
    },
  });
  assert.equal(vFailNoRows.visual.status, "failed");
  assert.equal(vFailNoRows.release.ready, false);

  const vExplicitTechBlockers = deriveEditorialVerdicts({
    accepted: {
      verified: true,
      manifest: {
        metadata: {
          qa: {
            ok: true,
            blockers: ["Explicit technical failure despite ok=true"],
            video: { videoStreamMatched: true, frames: 24 },
            filmQa: { ...contradictoryCached, ok: true, defectCount: 0 },
          },
        },
      },
    },
  });
  assert.equal(vExplicitTechBlockers.technical.passed, false);
  assert.equal(vExplicitTechBlockers.release.ready, false);

  // 5. Codex R2 Blocker #2: Moving a real `return` flash defect into `advisories` with ok=true, defectCount=0
  //    MUST fail coherence (triggering fresh rescan + strict_visual failure, and failing Visual/Release verdicts)!
  const flashAcc = await readAccepted(flashWs, { verify: true, requiredArtifacts: ["film.mp4", "picture.mp4"] });
  const flashMeta = flashAcc.manifest.metadata;
  const flashDefectRow = flashRev.qa.filmQa.defects.find((d) => d.type === "return" && d.frame === 6);
  const forgedHiddenDefectFilmQa = {
    schema: "bluedraft.editorial.filmqa.v1",
    enabled: true,
    ok: true,
    framesScanned: 14,
    defectCount: 0,
    advisoryCount: 1,
    defects: [],
    advisories: [flashDefectRow],
    allowBlackout: false,
    allowWhiteout: false,
  };
  const flashRescanQa = await verifyStagedFilm({
    filmPath: flashRev.filmPath,
    timelinePicture: {
      picturePath: flashRev.picturePath,
      pictureSha256: flashMeta.pictureSha256,
      frames: 14,
      pts: flashMeta.picturePts,
      boundaries: flashMeta.boundaries,
      reusedVerifiedPicture: true,
      keyFrameMd5s: flashMeta.keyFrameMd5s,
      streamHash: flashMeta.pictureStreamHash,
      cachedFilmQa: forgedHiddenDefectFilmQa,
    },
    shots: flashMeta.shots,
    audioResult: null,
    timeline: validateTimeline({ ...flashTl, qa: { strict_visual: true } }),
  });
  assert.equal(flashRescanQa.filmQa.reusedFromPicture, false, "Defect hidden in advisories MUST invalidate cached filmQa");
  assert.equal(flashRescanQa.filmQa.ok, false, "Fresh rescan MUST catch the real 1-frame flash");
  assert.equal(flashRescanQa.ok, false, "strict_visual MUST block when fresh rescan catches the flash");

  const vHiddenAdvisoryDefect = deriveEditorialVerdicts({
    accepted: {
      verified: true,
      manifest: {
        metadata: {
          qa: {
            ok: true,
            blockers: [],
            video: { videoStreamMatched: true, frames: 14 },
            filmQa: forgedHiddenDefectFilmQa,
          },
        },
      },
    },
  });
  assert.equal(vHiddenAdvisoryDefect.visual.status, "failed");
  assert.equal(vHiddenAdvisoryDefect.release.ready, false);
});
