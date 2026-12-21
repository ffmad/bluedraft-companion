import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { buildEditorial, EDITORIAL_SCHEMA } from "../server/editorial.mjs";
import { createStudioServer } from "../server/studio-server.mjs";
import { createEditorialMcpHandler } from "../server/editorial-mcp.mjs";
import { verifyRevision } from "../server/revision-store.mjs";
import {
  formatSrt,
  formatVtt,
  renderTitleCardPng,
  validateFinishSpec,
} from "../server/editorial-finish.mjs";

const exec = promisify(execFile);

async function tempDir(t, prefix = "bd-m9-") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function makeClip(outPath, color, frames = 36, fps = 24, size = [640, 360]) {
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

async function extractFrameRgb(videoPath, frameIdx, outPng) {
  await exec("ffmpeg", [
    "-hide_banner",
    "-nostdin",
    "-v",
    "error",
    "-i",
    videoPath,
    "-vf",
    `select='eq(n\\,${frameIdx})'`,
    "-fps_mode",
    "passthrough",
    "-frames:v",
    "1",
    "-y",
    outPng,
  ]);
  const { data, info } = await sharp(outPng).raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

function pixelAt(img, x, y) {
  const idx = (y * img.width + x) * img.channels;
  return [img.data[idx], img.data[idx + 1], img.data[idx + 2]];
}

function makeWarmCubeLut() {
  // Valid 2x2x2 .cube LUT that gently boosts red and slightly reduces blue
  const lines = [
    "TITLE \"UnitTestWarm\"",
    "LUT_3D_SIZE 2",
    "DOMAIN_MIN 0.0 0.0 0.0",
    "DOMAIN_MAX 1.0 1.0 1.0",
    "0.000 0.000 0.000",
    "1.000 0.000 0.000",
    "0.000 1.000 0.000",
    "1.000 1.000 0.000",
    "0.000 0.000 0.750",
    "1.000 0.000 0.750",
    "0.000 1.000 0.750",
    "1.000 0.950 0.750",
  ];
  return lines.join("\n") + "\n";
}

test("M9 validation, SVG typography PNG, and SRT/VTT caption formatting", async () => {
  assert.equal(validateFinishSpec(null), null);
  assert.equal(validateFinishSpec({ enabled: false, preset: "noir" }), null);
  assert.throws(() => validateFinishSpec({ preset: "unknown_look" }), /Unsupported finish\.preset/);
  assert.throws(() => validateFinishSpec({ lut: "bad.txt" }), /must point to a \.cube/);
  assert.throws(() => validateFinishSpec({ letterbox: "4:3" }), /Unsupported finish\.letterbox/);

  const spec = validateFinishSpec({
    preset: "alpine_cinema",
    letterbox: "2.39:1",
    fade_in_s: 0.5,
    fade_out_s: 0.6,
    titles: [{ text: "FIRST CLEARANCE", subtitle: "ALPINE DAWN", start_s: 0.2, end_s: 2.0, position: "center" }],
    captions: { entries: [{ start_s: 0.5, end_s: 2.25, speaker: "Driver", text: "Holding at gate." }] },
  });
  assert.equal(spec.preset, "alpine_cinema");
  assert.equal(spec.letterbox, "2.39:1");
  assert.equal(spec.letterboxRatio, 2.39);
  // Idempotent round-trip through JSON serialization
  const roundTrip = validateFinishSpec(JSON.parse(JSON.stringify(spec)));
  assert.equal(roundTrip.preset, "alpine_cinema");
  assert.equal(roundTrip.letterbox, "2.39:1");

  const png = await renderTitleCardPng(spec.titles[0], 640, 360, { barPx: 46 });
  const meta = await sharp(png).metadata();
  assert.equal(meta.width, 640);
  assert.equal(meta.height, 360);
  assert.equal(meta.channels, 4);

  const srt = formatSrt(spec.captions.entries);
  assert.match(srt, /00:00:00,500 --> 00:00:02,250/);
  assert.match(srt, /Driver: Holding at gate\./);

  const vtt = formatVtt(spec.captions.entries);
  assert.ok(vtt.startsWith("WEBVTT\n\n"));
  assert.match(vtt, /00:00:00\.500 --> 00:00:02\.250/);
  assert.match(vtt, /<v Driver>Holding at gate\./);
});

test("M9 grade + .cube LUT + 2.39:1 letterbox + fades + titles + soft captions + storyboard verify end-to-end", async (t) => {
  const dir = await tempDir(t);
  const clipA = await makeClip(path.join(dir, "a.mp4"), "0x4477aa", 48); // 2.0s
  const clipB = await makeClip(path.join(dir, "b.mp4"), "0x775544", 48); // 2.0s
  const lutPath = path.join(dir, "warm.cube");
  await fs.writeFile(lutPath, makeWarmCubeLut(), "utf8");

  // 1. Legacy build without `finish` keeps zero picture_raw.mp4 and zero re-encode
  const wsRaw = path.join(dir, "ws-raw");
  const rawRes = await buildEditorial(
    {
      schema: EDITORIAL_SCHEMA,
      title: "Raw Film",
      fps: 24,
      size: [640, 360],
      shots: [
        { id: "s1", kind: "clip", path: clipA },
        { id: "s2", kind: "clip", path: clipB },
      ],
      audio: null,
    },
    { workspace: wsRaw, timelineDir: dir },
  );
  assert.equal(rawRes.passed, true);
  assert.equal(rawRes.summary.videoReencoded, false);
  await assert.rejects(() => fs.stat(path.join(rawRes.revisionDir, "picture_raw.mp4")));

  // 2. Finished build with .cube LUT, 2.39:1 letterbox, fades, dip_cuts, marker-bound title, captions, and storyboard
  const wsFin = path.join(dir, "ws-finish");
  const finRes = await buildEditorial(
    {
      schema: EDITORIAL_SCHEMA,
      title: "Finished Film",
      fps: 24,
      size: [640, 360],
      shots: [
        { id: "s1", kind: "clip", path: clipA },
        { id: "s2", kind: "clip", path: clipB },
      ],
      audio: {
        soundstage: {
          schema: "bluedraft.soundstage.v1",
          title: "Fin Stage",
          seed: 5,
          listener: { position: [0, 1.5, 0], right: [1, 0, 0] },
          room: { min: [-8, 0, -8], max: [8, 4, 8], tail_db: -24, decay_s: 0.35 },
          events: [
            { id: "air", voice: "air", at: 0.0, duration: 3.9, position: [0, 1.5, -3], gain_db: -16, brightness: 0.55 },
            { id: "hit", voice: "slide", at: 1.5, duration: 0.5, position: [-1, 1.5, -2], gain_db: -8, brightness: 0.7 },
          ],
        },
        effects_db: -2,
        score_db: 0,
        master_gain_db: 0,
      },
      finish: {
        preset: "alpine_cinema",
        lut: lutPath,
        letterbox: "2.39:1",
        fade_in_s: 0.35,
        fade_out_s: 0.4,
        dip_cuts: [{ cut: 0, duration_s: 0.3 }],
        titles: [
          {
            id: "open",
            text: "TEST TITLE",
            subtitle: "UNIT VERIFICATION",
            marker: "shot:s1:start",
            offset_s: 0.4,
            duration_s: 1.1,
            fade_s: 0.15,
            position: "center",
          },
        ],
        captions: {
          entries: [
            { start_s: 0.5, end_s: 1.8, text: "First subtitle line." },
            { start_s: 2.3, end_s: 3.6, speaker: "Ops", text: "Clearance granted." },
          ],
          soft_track: true,
        },
        storyboard: true,
      },
      qa: { strict_visual: true, verify_visual: true },
    },
    { workspace: wsFin, timelineDir: dir },
  );

  assert.equal(finRes.passed, true);
  assert.equal(finRes.qa.video.videoStreamMatched, true, "Video must stay lossless -c:v copy even with mov_text soft subtitles");
  assert.equal(finRes.qa.finish.subtitleCodec, "mov_text");
  assert.equal(finRes.qa.finish.letterbox, "2.39:1");
  assert.equal(finRes.qa.finish.titleCount, 1);
  assert.equal(finRes.qa.finish.captionsCount, 2);
  assert.ok(finRes.qa.finish.storyboard.tiles >= 4);
  assert.equal(finRes.qa.filmQa.ok, true, `Declared fade-in/out & dip_cuts must not fail strict_visual: ${JSON.stringify(finRes.qa.filmQa.defects)}`);

  // Cryptographic manifest verification covers raw picture, captions, and storyboard
  const revCheck = await verifyRevision(wsFin, finRes.revisionId, {
    requiredArtifacts: ["film.mp4", "picture.mp4", "picture_raw.mp4", "captions.srt", "captions.vtt", "storyboard.png"],
  });
  assert.equal(revCheck.ok, true, revCheck.blockers.join("; "));

  // Pixel verification: frame 24 (1.0s) has black 2.39:1 letterbox bars at top/bottom AND graded non-black interior!
  const midImg = await extractFrameRgb(finRes.filmPath, 24, path.join(dir, "mid.png"));
  const topBar = pixelAt(midImg, 320, 8);
  const botBar = pixelAt(midImg, 320, 352);
  const sideActive = pixelAt(midImg, 40, 180);
  assert.ok(Math.max(...topBar) <= 18, `Expected black top letterbox bar, got RGB ${topBar}`);
  assert.ok(Math.max(...botBar) <= 18, `Expected black bottom letterbox bar, got RGB ${botBar}`);
  assert.ok(Math.max(...sideActive) > 40, `Expected visible graded active frame interior, got RGB ${sideActive}`);

  // Verify storyboard.png dimensions & readability (>= 480px tiles)
  const sbMeta = await sharp(path.join(finRes.revisionDir, "storyboard.png")).metadata();
  assert.ok(sbMeta.width >= 960 && sbMeta.height >= 350, `Unexpected storyboard dimensions: ${sbMeta.width}x${sbMeta.height}`);
});

test("M9 fade-aware film-qa still FAILS CLOSED on accidental mid-shot blackout outside declared fade windows", async (t) => {
  const dir = await tempDir(t);
  // Build a 3-segment clip where middle 8 frames are solid black (accidental render blackout at 1.0s..1.33s!)
  const pre = await makeClip(path.join(dir, "pre.mp4"), "0x5588bb", 24);
  const blk = await makeClip(path.join(dir, "blk.mp4"), "0x000000", 8);
  const post = await makeClip(path.join(dir, "post.mp4"), "0x5588bb", 24);
  const concatList = path.join(dir, "c.txt");
  await fs.writeFile(concatList, `file '${pre}'\nfile '${blk}'\nfile '${post}'\n`);
  const badClip = path.join(dir, "bad_blackout.mp4");
  await exec("ffmpeg", [
    "-hide_banner",
    "-nostdin",
    "-v",
    "error",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    concatList,
    "-c:v",
    "libx264",
    "-crf",
    "16",
    "-pix_fmt",
    "yuv420p",
    "-video_track_timescale",
    "12288",
    "-y",
    badClip,
  ]);

  // Even WITH fade_in_s: 0.25 and fade_out_s: 0.25, the mid-shot blackout at 1.0s MUST fail strict_visual!
  const wsBad = path.join(dir, "ws-bad-blackout");
  await assert.rejects(
    () =>
      buildEditorial(
        {
          schema: EDITORIAL_SCHEMA,
          title: "Accidental Mid Blackout",
          fps: 24,
          size: [640, 360],
          shots: [{ id: "s1", kind: "clip", path: badClip }],
          audio: null,
          finish: { fade_in_s: 0.25, fade_out_s: 0.25 },
          qa: { strict_visual: true, verify_visual: true },
        },
        { workspace: wsBad, timelineDir: dir },
      ),
    /blackout/i,
  );
});

test("M9 Studio HTTP POST /finish + MCP editorial_adjust_finish preserve raw picture, draft edits, and serve storyboard/VTT", async (t) => {
  const root = await tempDir(t, "bd-m9-studio-");
  const wsDir = path.join(root, "film-m9");
  await fs.mkdir(wsDir, { recursive: true });
  const clipA = await makeClip(path.join(wsDir, "a.mp4"), "0x336699", 36);
  const clipB = await makeClip(path.join(wsDir, "b.mp4"), "0x885533", 36);

  // Create an outside .cube LUT outside allowed root to verify confinement rejection!
  const outsideDir = await tempDir(t, "bd-m9-outside-");
  const escapeLut = path.join(outsideDir, "escape.cube");
  await fs.writeFile(escapeLut, makeWarmCubeLut(), "utf8");

  const timeline = {
    schema: EDITORIAL_SCHEMA,
    title: "Studio M9 Film",
    fps: 24,
    size: [640, 360],
    shots: [
      { id: "shot_a", kind: "clip", path: clipA },
      { id: "shot_b", kind: "clip", path: clipB },
    ],
    audio: {
      soundstage: {
        schema: "bluedraft.soundstage.v1",
        title: "Stage M9",
        seed: 31,
        listener: { position: [0, 1.5, 0], right: [1, 0, 0] },
        room: { min: [-8, 0, -8], max: [8, 4, 8], tail_db: -24, decay_s: 0.35 },
        events: [
          { id: "air", voice: "air", at: 0.0, duration: 2.9, position: [0, 1.5, -3], gain_db: -16, brightness: 0.6 },
          { id: "hit", voice: "slide", at: 1.2, duration: 0.5, position: [-0.8, 1.5, -2], gain_db: -7, brightness: 0.7 },
        ],
      },
      effects_db: -2,
      score_db: 0,
      master_gain_db: 0,
    },
  };
  const tlPath = path.join(wsDir, "timeline.json");
  await fs.writeFile(tlPath, JSON.stringify(timeline, null, 2) + "\n");
  const rev1 = await buildEditorial(tlPath, { workspace: wsDir, label: "raw-seed" });
  const origRawPicSha = rev1.qa.verifiedDigests["picture.mp4"];

  // Unbuilt draft title edit must survive both POST /finish and POST /audio!
  const dirtyDraft = { ...timeline, title: "Unsaved Draft Title M9" };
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

  // 1. Escaping LUT outside allowed roots MUST be rejected (400/403)!
  const badLutRes = await fetch(`${url}/api/editorial/workspaces/film-m9/finish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev1.revisionId, finish: { lut: escapeLut } }),
  });
  assert.ok([400, 403].includes(badLutRes.status), `Escaping LUT must be rejected, got HTTP ${badLutRes.status}`);

  // 2. Apply zero-retrace picture finishing via HTTP POST /finish
  const finRes = await fetch(`${url}/api/editorial/workspaces/film-m9/finish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedRevisionId: rev1.revisionId,
      finish: {
        preset: "noir",
        letterbox: "2.39:1",
        fade_in_s: 0.3,
        fade_out_s: 0.3,
        titles: [{ text: "STUDIO FINISH", start_s: 0.3, end_s: 1.4, position: "lower_third" }],
        captions: { entries: [{ start_s: 0.4, end_s: 2.2, text: "Soft caption check." }] },
        storyboard: true,
      },
      label: "m9-noir",
    }),
  });
  const finBody = await finRes.json();
  assert.equal(finRes.status, 200, JSON.stringify(finBody));
  assert.equal(finBody.result.summary.framesTraced, 0);
  assert.equal(finBody.result.qa.verifiedDigests["picture_raw.mp4"], origRawPicSha, "Raw picture must be preserved bit-exact");
  assert.notEqual(finBody.result.qa.verifiedDigests["picture.mp4"], origRawPicSha, "Graded picture must differ from raw");
  assert.equal(finBody.workspace.accepted.filmCraftQa.finish.preset, "noir");
  assert.equal(finBody.workspace.accepted.filmCraftQa.finish.letterbox, "2.39:1");
  assert.ok(finBody.workspace.accepted.storyboardUrl);
  assert.ok(finBody.workspace.accepted.captionsVttUrl);

  // Verify HTTP storyboard.png and captions.vtt routes stream cleanly with right Content-Type
  const sbResp = await fetch(`${url}${finBody.workspace.accepted.storyboardUrl}`);
  assert.equal(sbResp.status, 200);
  assert.match(sbResp.headers.get("content-type") || "", /image\/png/);
  const vttResp = await fetch(`${url}${finBody.workspace.accepted.captionsVttUrl}`);
  assert.equal(vttResp.status, 200);
  assert.match(await vttResp.text(), /WEBVTT[\s\S]*Soft caption check/);

  // Draft title edit preserved while finish synced!
  const draft1 = JSON.parse(await fs.readFile(tlPath, "utf8"));
  assert.equal(draft1.title, "Unsaved Draft Title M9");
  assert.equal(draft1.finish.preset, "noir");

  // 3. Follow-up POST /audio preserves picture_raw.mp4, storyboard.png, captions.vtt, AND 0 retraces!
  const audRes = await fetch(`${url}/api/editorial/workspaces/film-m9/audio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedRevisionId: finBody.result.revisionId,
      effects_db: -1,
      mastering: { target_lufs: -16, true_peak_db: -1.5, verify_loudness: true },
    }),
  });
  const audBody = await audRes.json();
  assert.equal(audRes.status, 200, JSON.stringify(audBody));
  assert.equal(audBody.result.summary.framesTraced, 0);
  assert.equal(audBody.result.qa.verifiedDigests["picture_raw.mp4"], origRawPicSha, "POST /audio must carry picture_raw.mp4 forward");
  assert.ok(audBody.workspace.accepted.storyboardUrl);
  assert.ok(audBody.workspace.accepted.captionsVttUrl);

  // 4. Follow-up MCP editorial_adjust_finish re-grades from CLEAN origRawPicSha (zero generational loss!)
  const mcp = createEditorialMcpHandler({ editorialRoot: root, assetRoots: [root] });
  const reFin = await mcp("editorial_adjust_finish", {
    workspace: "film-m9",
    expectedRevisionId: audBody.result.revisionId,
    finish: { preset: "warm_golden", letterbox: "1.85:1", storyboard: true },
    label: "m9-warm",
  });
  assert.equal(reFin.passed, true);
  assert.equal(reFin.summary.framesTraced, 0);
  assert.equal(reFin.qa.verifiedDigests["picture_raw.mp4"], origRawPicSha, "Re-grading must always start from original picture_raw.mp4");

  // 5. Clear finish back to null via MCP -> restores exact origRawPicSha bit-for-bit!
  const cleared = await mcp("editorial_adjust_finish", {
    workspace: "film-m9",
    expectedRevisionId: reFin.revisionId,
    finish: null,
    label: "m9-clear",
  });
  assert.equal(cleared.passed, true);
  assert.equal(cleared.summary.framesTraced, 0);
  assert.equal(cleared.qa.verifiedDigests["picture.mp4"], origRawPicSha, "Clearing finish must restore bit-identical raw picture");

  const draftEnd = JSON.parse(await fs.readFile(tlPath, "utf8"));
  assert.equal(draftEnd.finish, undefined);
  assert.equal(draftEnd.title, "Unsaved Draft Title M9");
});
