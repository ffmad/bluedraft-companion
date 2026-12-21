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
import { verifyEditorialExportDir } from "../server/editorial-notes.mjs";
import { validateDeliveryProfiles } from "../server/editorial-delivery.mjs";

const exec = promisify(execFile);

async function tempDir(t, prefix = "bd-m10-") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function makeClip(outPath, color, frames = 24, fps = 24, size = [640, 360]) {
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

test("M10 delivery profile validation rejects unknown profiles and bad socialFit modes", () => {
  assert.deepEqual(validateDeliveryProfiles([]), []);
  assert.deepEqual(validateDeliveryProfiles(["review_720p", "review_720p", "webm_vp9"]), ["review_720p", "webm_vp9"]);
  assert.throws(() => validateDeliveryProfiles(["invalid_codec"]), /Unsupported delivery profile/);
  assert.throws(() => validateDeliveryProfiles(["social_vertical_9x16"], "stretch"), /Unsupported socialFit/);
});

test("M10 multi-format delivery export packages & verifies ProRes/WebM/9:16/1:1/720p + extras and fails closed on tamper", async (t) => {
  const root = await tempDir(t, "bd-m10-exp-");
  const wsDir = path.join(root, "film-m10");
  await fs.mkdir(wsDir, { recursive: true });
  const clipA = await makeClip(path.join(wsDir, "a.mp4"), "0x336699", 24);
  const clipB = await makeClip(path.join(wsDir, "b.mp4"), "0x885533", 24);

  const timeline = {
    schema: EDITORIAL_SCHEMA,
    title: "Delivery M10 Cut",
    fps: 24,
    size: [640, 360],
    shots: [
      { id: "shot_a", kind: "clip", path: clipA },
      { id: "shot_b", kind: "clip", path: clipB },
    ],
    audio: {
      soundstage: {
        schema: "bluedraft.soundstage.v1",
        title: "Stage M10",
        seed: 41,
        listener: { position: [0, 1.5, 0], right: [1, 0, 0] },
        room: { min: [-8, 0, -8], max: [8, 4, 8], tail_db: -24, decay_s: 0.35 },
        events: [
          { id: "air", voice: "air", at: 0.0, duration: 1.9, position: [0, 1.5, -3], gain_db: -16, brightness: 0.6 },
          { id: "hit", voice: "slide", at: 0.8, duration: 0.45, position: [-0.8, 1.5, -2], gain_db: -7, brightness: 0.7 },
        ],
      },
      effects_db: -2,
      score_db: 0,
      master_gain_db: 0,
    },
    finish: {
      preset: "alpine_cinema",
      letterbox: "2.39:1",
      captions: { entries: [{ start_s: 0.2, end_s: 1.6, text: "Delivery subtitle." }] },
      storyboard: true,
    },
  };
  const tlPath = path.join(wsDir, "timeline.json");
  await fs.writeFile(tlPath, JSON.stringify(timeline, null, 2) + "\n");
  const rev1 = await buildEditorial(tlPath, { workspace: wsDir, label: "seed" });

  const { server } = createStudioServer({
    roots: [root],
    editorialDir: root,
    editorialAssetRoots: [root],
    host: "127.0.0.1",
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;

  // 1. Default export without profiles stays exact 4-file legacy SHA256SUMS.txt
  const legExpRes = await fetch(`${url}/api/editorial/workspaces/film-m10/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev1.revisionId }),
  });
  const legExp = await legExpRes.json();
  assert.equal(legExpRes.status, 200, JSON.stringify(legExp));
  const legSums = (await fs.readFile(legExp.export.checksumsPath, "utf8")).trim().split("\n");
  assert.equal(legSums.length, 4, `Legacy export must remain 4 files, got ${legSums.length}`);

  // 2. Full multi-format export with ALL 5 profiles + extras (storyboard + captions)
  const multiRes = await fetch(`${url}/api/editorial/workspaces/film-m10/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedRevisionId: rev1.revisionId,
      profiles: ["prores_422hq", "webm_vp9", "social_vertical_9x16", "social_square_1x1", "review_720p"],
      socialFit: "blur_pad",
      includeExtras: true,
    }),
  });
  const multi = await multiRes.json();
  assert.equal(multiRes.status, 200, JSON.stringify(multi));
  assert.equal(multi.export.delivery.releaseReady, true);
  assert.equal(multi.export.delivery.profiles.length, 5);
  assert.equal(multi.export.delivery.extras.length, 3);

  const byId = new Map(multi.export.delivery.profiles.map((p) => [p.id, p]));
  assert.equal(byId.get("prores_422hq").videoCodec, "prores");
  assert.equal(byId.get("prores_422hq").audioCodec, "pcm_s24le");
  assert.equal(byId.get("webm_vp9").videoCodec, "vp9");
  assert.equal(byId.get("webm_vp9").audioCodec, "opus");
  assert.equal(byId.get("social_vertical_9x16").width, 1080);
  assert.equal(byId.get("social_vertical_9x16").height, 1920);
  assert.equal(byId.get("social_square_1x1").width, 1080);
  assert.equal(byId.get("social_square_1x1").height, 1080);
  assert.equal(byId.get("review_720p").width, 1280);
  assert.equal(byId.get("review_720p").height, 720);

  // Verify HTTP downloads for exported profile and bundled extra
  const dl9x16 = await fetch(`${url}/api/editorial/workspaces/film-m10/exports/${encodeURIComponent(rev1.revisionId)}/film_9x16.mp4`);
  assert.equal(dl9x16.status, 200);
  assert.match(dl9x16.headers.get("content-type") || "", /video\/mp4/);
  const dlProres = await fetch(`${url}/api/editorial/workspaces/film-m10/exports/${encodeURIComponent(rev1.revisionId)}/film_prores422hq.mov`, { method: "HEAD" });
  assert.equal(dlProres.status, 200);
  assert.match(dlProres.headers.get("content-type") || "", /video\/quicktime/);
  const dlSb = await fetch(`${url}/api/editorial/workspaces/film-m10/exports/${encodeURIComponent(rev1.revisionId)}/storyboard.png`, { method: "HEAD" });
  assert.equal(dlSb.status, 200);

  // Tampering ONE byte of exported film_9x16.mp4 MUST fail verifyEditorialExportDir AND block HTTP download!
  const target9x16 = path.join(multi.export.exportDir, "film_9x16.mp4");
  const buf = await fs.readFile(target9x16);
  buf[buf.length - 1] ^= 0xff;
  await fs.writeFile(target9x16, buf);

  const tamperCheck = await verifyEditorialExportDir(wsDir, rev1.revisionId);
  assert.equal(tamperCheck.ok, false);
  assert.match(tamperCheck.reason, /film_9x16\.mp4 SHA-256 mismatch/);
  const blockedRes = await fetch(`${url}/api/editorial/workspaces/film-m10/exports/${encodeURIComponent(rev1.revisionId)}/film_9x16.mp4`);
  assert.equal(blockedRes.status, 404);
});

test("M10 A/B revision compare API & MCP report exact bit-identity, loudness delta, PSNR/MAE, and diff/wipe/side_by_side PNGs", async (t) => {
  const root = await tempDir(t, "bd-m10-cmp-");
  const wsDir = path.join(root, "film-cmp");
  await fs.mkdir(wsDir, { recursive: true });
  const clipA = await makeClip(path.join(wsDir, "a.mp4"), "0x336699", 24);
  const clipB = await makeClip(path.join(wsDir, "b.mp4"), "0x995533", 24);

  const timeline = {
    schema: EDITORIAL_SCHEMA,
    title: "Compare M10 Film",
    fps: 24,
    size: [640, 360],
    shots: [
      { id: "shot_a", kind: "clip", path: clipA },
      { id: "shot_b", kind: "clip", path: clipB },
    ],
    audio: {
      soundstage: {
        schema: "bluedraft.soundstage.v1",
        title: "Stage Cmp",
        seed: 51,
        listener: { position: [0, 1.5, 0], right: [1, 0, 0] },
        room: { min: [-8, 0, -8], max: [8, 4, 8], tail_db: -24, decay_s: 0.35 },
        events: [
          { id: "air", voice: "air", at: 0.0, duration: 1.9, position: [0, 1.5, -3], gain_db: -18, brightness: 0.55 },
          { id: "hit", voice: "slide", at: 0.7, duration: 0.5, position: [-0.8, 1.5, -2], gain_db: -8, brightness: 0.7 },
        ],
      },
      effects_db: -4,
      score_db: 0,
      master_gain_db: 0,
    },
  };
  const tlPath = path.join(wsDir, "timeline.json");
  await fs.writeFile(tlPath, JSON.stringify(timeline, null, 2) + "\n");
  const rev1 = await buildEditorial(tlPath, { workspace: wsDir, label: "r1-raw" });

  const { server } = createStudioServer({
    roots: [root],
    editorialDir: root,
    editorialAssetRoots: [root],
    host: "127.0.0.1",
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;

  // Rev 2: audio-only mastering (picture stays bit-identical, loudness rises!)
  const audRes = await fetch(`${url}/api/editorial/workspaces/film-cmp/audio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedRevisionId: rev1.revisionId,
      mastering: { target_lufs: -16, true_peak_db: -1.5, verify_loudness: true },
    }),
  });
  const rev2 = (await audRes.json()).result;

  // Rev 3: zero-retrace picture finish (noir + 2.39:1 letterbox -> pixels change, raw picture stays bit-identical!)
  const finRes = await fetch(`${url}/api/editorial/workspaces/film-cmp/finish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedRevisionId: rev2.revisionId,
      finish: { preset: "noir", letterbox: "2.39:1" },
    }),
  });
  const rev3 = (await finRes.json()).result;

  // 1. Compare Rev 1 vs Rev 2 (audio-only remix): picture bit-identical, PSNR=99, non-zero LUFS delta
  const cmp12Res = await fetch(
    `${url}/api/editorial/workspaces/film-cmp/compare?a=${encodeURIComponent(rev1.revisionId)}&b=${encodeURIComponent(rev2.revisionId)}&frame=12`,
  );
  assert.equal(cmp12Res.status, 200);
  const cmp12 = await cmp12Res.json();
  assert.equal(cmp12.diff.pictureBitIdentical, true);
  assert.equal(cmp12.diff.audioBitIdentical, false);
  assert.ok(cmp12.diff.lufsDelta !== null && Math.abs(cmp12.diff.lufsDelta) > 2.0, `Expected measurable LUFS delta, got ${cmp12.diff.lufsDelta}`);
  assert.equal(cmp12.frameMetrics.psnrDb, 99);
  assert.equal(cmp12.frameMetrics.mae, 0);
  assert.equal(cmp12.frameMetrics.identical, true);

  // 2. Compare Rev 2 vs Rev 3 (noir + letterbox finish) via MCP editorial_compare_revisions
  const mcp = createEditorialMcpHandler({ editorialRoot: root, assetRoots: [root] });
  const cmp23 = await mcp("editorial_compare_revisions", {
    workspace: "film-cmp",
    revA: rev2.revisionId,
    revB: rev3.revisionId,
    frame: 12,
  });
  assert.equal(cmp23.diff.pictureBitIdentical, false);
  assert.equal(cmp23.diff.rawPictureBitIdentical, true);
  assert.equal(cmp23.diff.finishChanged, true);
  assert.ok(cmp23.frameMetrics.psnrDb < 40, `Expected measurable pixel diff, got PSNR ${cmp23.frameMetrics.psnrDb}`);
  assert.ok(cmp23.frameMetrics.changedPixelsPct > 50, `Expected >50% changed pixels for noir+letterbox, got ${cmp23.frameMetrics.changedPixelsPct}%`);

  // 3. All 3 frame image modes (`diff`, `side_by_side`, `wipe`) render valid PNGs with metric headers
  for (const mode of ["diff", "side_by_side", "wipe"]) {
    const imgRes = await fetch(
      `${url}/api/editorial/workspaces/film-cmp/compare/frame.png?a=${encodeURIComponent(rev2.revisionId)}&b=${encodeURIComponent(rev3.revisionId)}&frame=12&mode=${mode}`,
    );
    assert.equal(imgRes.status, 200, `Mode ${mode} failed`);
    assert.match(imgRes.headers.get("content-type") || "", /image\/png/);
    assert.ok(Number(imgRes.headers.get("x-compare-psnr")) < 40);
    const pngBuf = Buffer.from(await imgRes.arrayBuffer());
    const meta = await sharp(pngBuf).metadata();
    assert.ok(meta.width >= 640 && meta.height >= 360, `Unexpected ${mode} PNG size ${meta.width}x${meta.height}`);
  }

  // 4. Out-of-range frame & missing revision fail closed
  const badFrameRes = await fetch(
    `${url}/api/editorial/workspaces/film-cmp/compare?a=${encodeURIComponent(rev1.revisionId)}&b=${encodeURIComponent(rev2.revisionId)}&frame=999`,
  );
  assert.equal(badFrameRes.status, 400);
  const badRevRes = await fetch(
    `${url}/api/editorial/workspaces/film-cmp/compare?a=rev-missing&b=${encodeURIComponent(rev2.revisionId)}`,
  );
  assert.equal(badRevRes.status, 404);
});
