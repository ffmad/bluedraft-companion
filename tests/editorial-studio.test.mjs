import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildEditorial, EDITORIAL_SCHEMA } from "../server/editorial.mjs";
import { normalizeProduceVerdicts } from "../server/editorial-api.mjs";
import { createStudioServer } from "../server/studio-server.mjs";
import { verifyRevision } from "../server/revision-store.mjs";

const exec = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMPANION_BIN = path.resolve(__dirname, "../bin/bluedraft-companion.mjs");

async function tempDir(t, prefix = "bd-m4-") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function makeClip(outPath, color, frames = 12, fps = 24, size = [320, 180]) {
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

async function seedEditorialWorkspace(editorialRoot, slug) {
  const wsDir = path.join(editorialRoot, slug);
  await fs.mkdir(wsDir, { recursive: true });
  const clipA = await makeClip(path.join(wsDir, "clip_a.mp4"), "0x224466", 12);
  const clipB = await makeClip(path.join(wsDir, "clip_b.mp4"), "0x664422", 12);
  const timeline = {
    schema: EDITORIAL_SCHEMA,
    title: "Studio M4 Test Cut",
    fps: 24,
    size: [320, 180],
    shots: [
      { id: "shot_a", kind: "clip", path: clipA },
      { id: "shot_b", kind: "clip", path: clipB },
    ],
    audio: {
      soundstage: {
        schema: "bluedraft.soundstage.v1",
        title: "M4 Stage",
        seed: 19,
        listener: { position: [0, 1.5, 0], right: [1, 0, 0] },
        room: { min: [-8, 0, -8], max: [8, 4, 8], tail_db: -24, decay_s: 0.35 },
        events: [
          { id: "wind", voice: "air", at: 0.0, duration: 0.96, position: [0.3, 1.5, -3], gain_db: -14, brightness: 0.6 },
          { id: "clack", voice: "slide", at: 0.35, duration: 0.45, position: [-1.0, 1.4, -2.5], gain_db: -7, brightness: 0.75 },
        ],
      },
      effects_db: -6,
      score_db: 0,
      master_gain_db: 0,
    },
  };
  const tlPath = path.join(wsDir, "timeline.json");
  await fs.writeFile(tlPath, JSON.stringify(timeline, null, 2) + "\n");
  const rev1 = await buildEditorial(tlPath, { workspace: wsDir, label: "seed-v1" });
  return { wsDir, tlPath, rev1 };
}

test("normalizeProduceVerdicts handles both new 3-tier verdicts and legacy produce.json payloads", () => {
  const legacyFail = normalizeProduceVerdicts({
    schema: "bluedraft.produce.v1",
    technicalPassed: true,
    blockers: [],
    decisionQa: {
      status: "failed",
      blockers: [{ id: "seam", summary: "Open seam", p: 0.96 }],
      uncertain: [],
      unassessed: [],
    },
    visualStatus: "failed",
    visualReview: "decision2_fail",
    releaseReady: false,
  });
  assert.equal(legacyFail.technical.passed, true);
  assert.equal(legacyFail.visual.status, "failed");
  assert.equal(legacyFail.visual.blockers.length, 1);
  assert.equal(legacyFail.release.status, "blocked");
  assert.equal(legacyFail.release.ready, false);

  const legacySkipped = normalizeProduceVerdicts({
    technicalPassed: true,
    visualStatus: "pending",
    visualReview: "skipped_decision_disabled",
    releaseReady: false,
  });
  assert.equal(legacySkipped.technical.passed, true);
  assert.equal(legacySkipped.visual.status, "skipped");
  assert.equal(legacySkipped.release.status, "needs_visual_review");

  // Codex #5b: Legacy explicit negative visualStatus="failed" or releaseReady=false MUST NEVER reconstruct as READY even if decisionQa passed!
  const legacyExplicitFail = normalizeProduceVerdicts({
    technicalPassed: true,
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [] },
    visualStatus: "failed",
    releaseReady: false,
  });
  assert.equal(legacyExplicitFail.visual.status, "failed");
  assert.equal(legacyExplicitFail.release.ready, false);
  assert.equal(legacyExplicitFail.release.status, "blocked");

  const legacyNotReady = normalizeProduceVerdicts({
    technicalPassed: true,
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [] },
    visualStatus: "passed",
    releaseReady: false,
  });
  assert.equal(legacyNotReady.release.ready, false);
  assert.equal(legacyNotReady.release.status, "needs_visual_review");

  // Codex #5c: Displayed primary GLB SHA-256 mismatch marks produceVerdicts stale and downgrades release READY!
  const freshBadge = normalizeProduceVerdicts(
    {
      modelSha256: "aaa111",
      verdicts: {
        technical: { status: "passed", passed: true, blockers: [] },
        visual: { status: "passed", passed: true, state: "passed", review: "decision2_pass", skipReason: null, blockers: [], uncertain: [] },
        release: { status: "ready", ready: true, reasons: [] },
      },
    },
    { currentModelSha256: "aaa111" },
  );
  assert.equal(freshBadge.stale, false);
  assert.equal(freshBadge.release.ready, true);

  const staleBadge = normalizeProduceVerdicts(
    {
      modelSha256: "aaa111",
      verdicts: {
        technical: { status: "passed", passed: true, blockers: [] },
        visual: { status: "passed", passed: true, state: "passed", review: "decision2_pass", skipReason: null, blockers: [], uncertain: [] },
        release: { status: "ready", ready: true, reasons: [] },
      },
    },
    { currentModelSha256: "bbb222" },
  );
  assert.equal(staleBadge.stale, true);
  assert.equal(staleBadge.release.ready, false);
  assert.equal(staleBadge.release.status, "needs_visual_review");
  assert.equal(staleBadge.visual.status, "pending");

  // Codex #5 Re-Audit #2: Inconsistent split report (failed nested visual + stale release.ready=true) MUST fail closed!
  const inconsistentSplit = normalizeProduceVerdicts({
    verdicts: {
      technical: { status: "passed", passed: true, blockers: [] },
      visual: { status: "failed", passed: false, state: "failed", review: "decision2_fail", skipReason: null, blockers: ["seam gap"], uncertain: [] },
      release: { status: "ready", ready: true, reasons: [] },
    },
  });
  assert.equal(inconsistentSplit.visual.status, "failed");
  assert.equal(inconsistentSplit.release.ready, false);
  assert.equal(inconsistentSplit.release.status, "blocked");

  // Unavailable GLB digest (read error) MUST NOT silently bypass digest binding!
  const digestErrBadge = normalizeProduceVerdicts(
    {
      modelSha256: "aaa111",
      verdicts: {
        technical: { status: "passed", passed: true, blockers: [] },
        visual: { status: "passed", passed: true, state: "passed", review: "decision2_pass", skipReason: null, blockers: [], uncertain: [] },
        release: { status: "ready", ready: true, reasons: [] },
      },
    },
    { currentModelSha256: null, currentModelMissing: false, currentModelDigestError: true },
  );
  assert.equal(digestErrBadge.stale, true);
  assert.equal(digestErrBadge.release.ready, false);
  assert.equal(digestErrBadge.release.status, "needs_visual_review");
});

test("Studio HTTP /api/editorial routes enforce confinement, Range video streaming, boundary thumbs, 0-retrace audio mix, and rollback", async (t) => {
  const root = await tempDir(t, "bd-m4-http-");
  const editorialRoot = path.join(root, "editorial");
  const projectRoot = path.join(root, "projects");
  await fs.mkdir(editorialRoot, { recursive: true });
  await fs.mkdir(projectRoot, { recursive: true });

  // Seed one editorial workspace and one outside symlink trap (must be rejected!).
  const { wsDir, rev1 } = await seedEditorialWorkspace(editorialRoot, "mountain-cut");
  const outsideDir = path.join(root, "secret-outside");
  await fs.mkdir(outsideDir, { recursive: true });
  await fs.symlink(outsideDir, path.join(editorialRoot, "escape-link"));

  // Start real Companion Studio server on ephemeral localhost port.
  const { server } = createStudioServer({
    roots: [projectRoot],
    host: "127.0.0.1",
    editorialDir: editorialRoot,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  // 1. List workspaces (must exclude symlink escape).
  const listRes = await fetch(`${base}/api/editorial/workspaces`);
  assert.equal(listRes.status, 200);
  const list = await listRes.json();
  assert.equal(list.workspaces.length, 1);
  assert.equal(list.workspaces[0].id, "mountain-cut");
  assert.equal(list.workspaces[0].acceptedRevisionId, rev1.revisionId);
  assert.equal(list.workspaces[0].acceptedVerified, true);

  // 2. Reject path traversal, encoded slashes, dot-prefixed IDs, & symlink escapes cleanly.
  const escRes = await fetch(`${base}/api/editorial/workspaces/escape-link`);
  assert.equal(escRes.status, 400);
  const travRes = await fetch(`${base}/api/editorial/workspaces/%2e%2e`);
  assert.ok([400, 404].includes(travRes.status), `Expected 400 or 404 for %2e%2e, got ${travRes.status}`);
  const slashRes = await fetch(`${base}/api/editorial/workspaces/foo%2Fbar`);
  assert.equal(slashRes.status, 400);
  const dotRes = await fetch(`${base}/api/editorial/workspaces/.hidden`);
  assert.equal(dotRes.status, 400);

  // 3. Inspect workspace detail.
  const detRes = await fetch(`${base}/api/editorial/workspaces/mountain-cut`);
  assert.equal(detRes.status, 200);
  const det = await detRes.json();
  assert.equal(det.accepted.verified, true);
  assert.equal(det.accepted.boundaries.length, 1);
  assert.equal(det.accepted.boundaries[0].cutFrame, 12);

  // 4. Range streaming of immutable revision MP4 (206 Partial Content + 416 on invalid range).
  const rangeRes = await fetch(`${base}${det.accepted.filmUrl}`, { headers: { Range: "bytes=0-255" } });
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get("accept-ranges"), "bytes");
  assert.match(rangeRes.headers.get("content-range") || "", /^bytes 0-255\/\d+$/);
  const sliceBuf = Buffer.from(await rangeRes.arrayBuffer());
  assert.equal(sliceBuf.length, 256);

  const badRange = await fetch(`${base}${det.accepted.filmUrl}`, { headers: { Range: "bytes=999999999-" } });
  assert.equal(badRange.status, 416);

  // 5. Boundary frame JPEG extraction cached under .cache/ (never mutates revisions/<revId>/),
  //    including concurrent parallel cold requests (matching live Chrome fetching all cut thumbs simultaneously!).
  const [thumbRes, thumbResParallel] = await Promise.all([
    fetch(`${base}/api/editorial/workspaces/mountain-cut/revisions/${encodeURIComponent(rev1.revisionId)}/frame/12.jpg`),
    fetch(`${base}/api/editorial/workspaces/mountain-cut/revisions/${encodeURIComponent(rev1.revisionId)}/frame/11.jpg`),
  ]);
  assert.equal(thumbRes.status, 200);
  assert.equal(thumbResParallel.status, 200);
  assert.equal(thumbRes.headers.get("content-type"), "image/jpeg");
  const jpg = Buffer.from(await thumbRes.arrayBuffer());
  assert.equal(jpg[0], 0xff);
  assert.equal(jpg[1], 0xd8);
  assert.equal((await verifyRevision(wsDir, rev1.revisionId)).ok, true);

  // 6. Live audio gain adjustment -> 0 frames traced, picture cache hit, new revision promoted!
  const badKeyRes = await fetch(`${base}/api/editorial/workspaces/mountain-cut/audio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ effects_db: -2, evil_key: 1 }),
  });
  assert.equal(badKeyRes.status, 400);

  const mixRes = await fetch(`${base}/api/editorial/workspaces/mountain-cut/audio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ effects_db: -1 }),
  });
  assert.equal(mixRes.status, 200);
  const mix = await mixRes.json();
  assert.equal(mix.ok, true);
  assert.equal(mix.result.summary.framesTraced, 0);
  assert.equal(mix.result.summary.timelinePictureCacheHit, true);
  assert.equal(mix.result.summary.videoReencoded, false);
  assert.equal(mix.workspace.accepted.revisionId, mix.result.revisionId);
  assert.equal(mix.workspace.revisions.length, 2);

  // 7. Atomic rollback to Rev 1 via HTTP POST.
  const rbRes = await fetch(`${base}/api/editorial/workspaces/mountain-cut/rollback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revisionId: rev1.revisionId }),
  });
  assert.equal(rbRes.status, 200);
  const rb = await rbRes.json();
  assert.equal(rb.workspace.accepted.revisionId, rev1.revisionId);
  assert.equal(rb.workspace.timeline.audio.effects_db, -6);

  // 8. Tamper rev1 film.mp4 -> /current/film.mp4 fails closed with HTTP 409!
  const rev1Film = path.join(wsDir, "revisions", rev1.revisionId, "film.mp4");
  const bytes = await fs.readFile(rev1Film);
  bytes[bytes.length - 1] ^= 0xff;
  await fs.writeFile(rev1Film, bytes);
  const tamperedStream = await fetch(`${base}/api/editorial/workspaces/mountain-cut/current/film.mp4`);
  assert.equal(tamperedStream.status, 409);
});

test("Editorial stdio MCP server (`bluedraft-companion editorial mcp`) executes list, status, 0-retrace audio, and rollback", async (t) => {
  const root = await tempDir(t, "bd-m4-mcp-");
  const editorialRoot = path.join(root, "editorial");
  await fs.mkdir(editorialRoot, { recursive: true });
  const { rev1 } = await seedEditorialWorkspace(editorialRoot, "mcp-cut");

  const proc = spawn(process.execPath, [COMPANION_BIN, "editorial", "mcp", "--root", editorialRoot], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => {
    try { proc.kill("SIGKILL"); } catch {}
  });
  const rl = createInterface({ input: proc.stdout });
  const pending = new Map();
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    const resolve = pending.get(msg.id);
    if (resolve) {
      pending.delete(msg.id);
      resolve(msg);
    }
  });
  let seq = 1;
  const rpc = (method, params) =>
    new Promise((resolve) => {
      const id = seq++;
      pending.set(id, resolve);
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });

  const init = await rpc("initialize", { protocolVersion: "2025-06-18" });
  assert.equal(init.result.serverInfo.name, "bluedraft-editorial");

  const listed = await rpc("tools/list", {});
  const names = listed.result.tools.map((x) => x.name);
  assert.deepEqual(names, [
    "editorial_list_workspaces",
    "editorial_status",
    "editorial_build",
    "editorial_adjust_audio",
    "editorial_adjust_finish",
    "editorial_rollback",
    "editorial_list_catalog",
    "editorial_create_workspace",
    "editorial_update_timeline",
    "editorial_list_notes",
    "editorial_add_note",
    "editorial_resolve_note",
    "editorial_export_delivery",
    "editorial_compare_revisions",
  ]);

  const wsList = await rpc("tools/call", { name: "editorial_list_workspaces", arguments: {} });
  assert.equal(wsList.result.structuredContent.workspaces.length, 1);
  assert.equal(wsList.result.structuredContent.workspaces[0].id, "mcp-cut");

  const statusRes = await rpc("tools/call", { name: "editorial_status", arguments: { workspace: "mcp-cut" } });
  assert.equal(statusRes.result.structuredContent.accepted.revisionId, rev1.revisionId);

  const audioRes = await rpc("tools/call", {
    name: "editorial_adjust_audio",
    arguments: { workspace: "mcp-cut", expectedRevisionId: rev1.revisionId, effects_db: -2, label: "mcp-gain" },
  });
  assert.equal(audioRes.result.isError, undefined);
  assert.equal(audioRes.result.structuredContent.summary.framesTraced, 0);
  assert.equal(audioRes.result.structuredContent.summary.timelinePictureCacheHit, true);

  // Stale expectedRevisionId via MCP MUST fail closed with isError: true!
  const staleMcpAudio = await rpc("tools/call", {
    name: "editorial_adjust_audio",
    arguments: { workspace: "mcp-cut", expectedRevisionId: rev1.revisionId, effects_db: -1 },
  });
  assert.equal(staleMcpAudio.result.isError, true);

  const rbRes = await rpc("tools/call", {
    name: "editorial_rollback",
    arguments: { workspace: "mcp-cut", revisionId: rev1.revisionId },
  });
  assert.equal(rbRes.result.structuredContent.revisionId, rev1.revisionId);

  // Invalid workspace slug fails cleanly with isError: true.
  const badRes = await rpc("tools/call", { name: "editorial_status", arguments: { workspace: "../bad" } });
  assert.equal(badRes.result.isError, true);

  // Unknown arguments and non-boolean dryRun fail closed (additionalProperties: false).
  const extraArg = await rpc("tools/call", {
    name: "editorial_build",
    arguments: { workspace: "mcp-cut", dryRun: true, unexpected: 1 },
  });
  assert.equal(extraArg.result.isError, true);
  const strBool = await rpc("tools/call", {
    name: "editorial_build",
    arguments: { workspace: "mcp-cut", dryRun: "false" },
  });
  assert.equal(strBool.result.isError, true);

  proc.stdin.end();
});

test("Editorial HTTP API enforces strict JSON/URI 400s, combined gain 400, malformed timeline preservation, and allowedRoots confinement", async (t) => {
  const root = await tempDir(t, "bd-m4-sec-");
  const editorialRoot = path.join(root, "editorial");
  const projectRoot = path.join(root, "projects");
  await fs.mkdir(editorialRoot, { recursive: true });
  await fs.mkdir(projectRoot, { recursive: true });
  const { wsDir, tlPath } = await seedEditorialWorkspace(editorialRoot, "sec-cut");
  const outsideClip = await makeClip(path.join(root, "outside_secret.mp4"), "0xff0000", 12);

  const { server } = createStudioServer({
    roots: [projectRoot],
    host: "127.0.0.1",
    editorialDir: editorialRoot,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  // 1. Invalid URL encoding & invalid JSON return 400; missing Content-Type returns 415.
  assert.equal((await fetch(`${base}/api/editorial/workspaces/%E0%A4%A`)).status, 400);
  assert.equal(
    (await fetch(`${base}/api/editorial/workspaces/sec-cut/audio`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad json",
    })).status,
    400,
  );
  assert.equal(
    (await fetch(`${base}/api/editorial/workspaces/sec-cut/audio`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "{}",
    })).status,
    415,
  );

  // 2. Combined gain out of range returns HTTP 400 (never 500).
  assert.equal(
    (await fetch(`${base}/api/editorial/workspaces/sec-cut/audio`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ effects_db: 12, master_gain_db: 12 }),
    })).status,
    400,
  );

  // 3. Confinement blocks timeline.json pointing to files outside the workspace with HTTP 403!
  const escapeTl = JSON.parse(await fs.readFile(tlPath, "utf8"));
  escapeTl.shots[0].path = outsideClip;
  await fs.writeFile(tlPath, JSON.stringify(escapeTl, null, 2));
  const confinedRes = await fetch(`${base}/api/editorial/workspaces/sec-cut/build`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(confinedRes.status, 403);

  // 4. Malformed existing timeline.json returns HTTP 400 and is NEVER silently overwritten!
  const brokenContent = "{ broken user edit";
  await fs.writeFile(tlPath, brokenContent);
  const brokenRes = await fetch(`${base}/api/editorial/workspaces/sec-cut/build`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(brokenRes.status, 400);
  assert.equal(await fs.readFile(tlPath, "utf8"), brokenContent);
});

test("Codex #2b-c, #5c & #6: Studio GLB digest binding, pinned expectedRevisionId, zero-retrace picture reuse isolating draft shot edits, and symlinked thumb rejection", async (t) => {
  const { createHash } = await import("node:crypto");
  const root = await tempDir(t, "bd-codex-m4-");
  const editorialRoot = path.join(root, "editorial");
  const projectRoot = path.join(root, "projects");
  const projDir = path.join(projectRoot, "demo-proj");
  await fs.mkdir(editorialRoot, { recursive: true });
  await fs.mkdir(path.join(projDir, "checks"), { recursive: true });

  // Create a synthetic project with primary GLB + checks/produce.json bound to its SHA-256.
  await fs.writeFile(
    path.join(projDir, "blueprint.json"),
    JSON.stringify({ name: "demo-proj", units: "mm", parts: [], joints: [] }),
  );
  const glbPath = path.join(projDir, "demo.glb");
  const glbBytes1 = Buffer.from("glTF-fake-v1-bytes");
  await fs.writeFile(glbPath, glbBytes1);
  const glbSha1 = createHash("sha256").update(glbBytes1).digest("hex");
  await fs.writeFile(
    path.join(projDir, "checks", "produce.json"),
    JSON.stringify({
      schema: "bluedraft.produce.v1",
      model: "demo.glb",
      modelSha256: glbSha1,
      verdicts: {
        technical: { status: "passed", passed: true, blockers: [] },
        visual: { status: "passed", passed: true, state: "passed", review: "decision2_pass", skipReason: null, blockers: [], uncertain: [] },
        release: { status: "ready", ready: true, reasons: [] },
      },
    }),
  );

  const { wsDir, tlPath, rev1 } = await seedEditorialWorkspace(editorialRoot, "pin-cut");
  const clipC = await makeClip(path.join(wsDir, "clip_c.mp4"), "0x993355", 12);

  const { server } = createStudioServer({
    roots: [projectRoot],
    host: "127.0.0.1",
    editorialDir: editorialRoot,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  // 1. Codex #5c: Studio /api/projects shows READY when displayed GLB matches modelSha256,
  //    and immediately flips to STALE / needs_visual_review when GLB bytes change on disk!
  const lib1 = await (await fetch(`${base}/api/projects?refresh=1`)).json();
  const p1 = (lib1.projects || lib1).find((p) => p.id === "demo-proj");
  assert.ok(p1, "Expected demo-proj in /api/projects");
  assert.equal(p1.summary.produceVerdicts.stale, false);
  assert.equal(p1.summary.produceVerdicts.release.ready, true);

  await fs.writeFile(glbPath, Buffer.from("glTF-fake-v2-mutated-bytes"));
  const lib2 = await (await fetch(`${base}/api/projects?refresh=1`)).json();
  const p2 = (lib2.projects || lib2).find((p) => p.id === "demo-proj");
  assert.equal(p2.summary.produceVerdicts.stale, true);
  assert.equal(p2.summary.produceVerdicts.release.ready, false);
  assert.equal(p2.summary.produceVerdicts.release.status, "needs_visual_review");

  // 2. Codex #6: Stale `expectedRevisionId` returns HTTP 409 and does NOT touch timeline.json!
  const driftRes = await fetch(`${base}/api/editorial/workspaces/pin-cut/audio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: "rev-9999-wrong", effects_db: -2 }),
  });
  assert.equal(driftRes.status, 409);

  // 3. Codex #6: Put an UNBUILT draft shot edit in `timeline.json`, then adjust audio via POST /audio.
  //    The audio gain adjustment MUST reuse accepted's verified picture.mp4 (NEVER promoting clip_c.mp4!),
  //    while preserving the user's unbuilt shot draft in `timeline.json`!
  const draft = JSON.parse(await fs.readFile(tlPath, "utf8"));
  draft.shots.push({ id: "unbuilt_draft_shot", kind: "clip", path: clipC });
  await fs.writeFile(tlPath, JSON.stringify(draft, null, 2) + "\n");

  const origPicSha = createHash("sha256").update(await fs.readFile(rev1.picturePath)).digest("hex");
  const audioRes = await fetch(`${base}/api/editorial/workspaces/pin-cut/audio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev1.revisionId, effects_db: -2 }),
  });
  assert.equal(audioRes.status, 200);
  const audioPayload = await audioRes.json();
  assert.equal(audioPayload.result.summary.framesTraced, 0);
  assert.equal(audioPayload.result.summary.shotsTotal, 2, "Unbuilt 3rd shot in draft MUST NOT be promoted by audio remix");
  const newPicSha = createHash("sha256").update(await fs.readFile(audioPayload.result.picturePath)).digest("hex");
  assert.equal(newPicSha, origPicSha, "Zero-retrace audio remix MUST reuse accepted picture.mp4 bit-for-bit");

  // Draft timeline.json keeps the unbuilt 3rd shot while syncing audio.effects_db to -2!
  const updatedDraft = JSON.parse(await fs.readFile(tlPath, "utf8"));
  assert.equal(updatedDraft.shots.length, 3);
  assert.equal(updatedDraft.shots[2].id, "unbuilt_draft_shot");
  assert.equal(updatedDraft.audio.effects_db, -2);

  // 4. Codex #2c: Single-FD verified Range streaming returns exact slice bytes matching film.mp4!
  const fullFilm = await fs.readFile(audioPayload.result.filmPath);
  const sliceRes = await fetch(`${base}${audioPayload.workspace.accepted.filmUrl}`, {
    headers: { Range: "bytes=128-383" },
  });
  assert.equal(sliceRes.status, 206);
  const sliceBuf = Buffer.from(await sliceRes.arrayBuffer());
  assert.equal(sliceBuf.equals(fullFilm.subarray(128, 384)), true);

  // 5. Codex #2b: Symlinked `.cache/editorial-thumbs` MUST be rejected before extraction!
  const outsideThumbs = path.join(root, "outside-thumbs");
  await fs.mkdir(outsideThumbs, { recursive: true });
  await fs.rm(path.join(wsDir, ".cache", "editorial-thumbs"), { recursive: true, force: true });
  await fs.symlink(outsideThumbs, path.join(wsDir, ".cache", "editorial-thumbs"));
  const badThumbRes = await fetch(
    `${base}/api/editorial/workspaces/pin-cut/revisions/${encodeURIComponent(audioPayload.result.revisionId)}/frame/0.jpg`,
  );
  assert.equal(badThumbRes.status, 400);

  // 6. Codex #6 Re-Audit #2: Valid SILENT one-shot draft (`audio: null`) and MALFORMED draft MUST be preserved untouched
  //    during zero-retrace gain sync (with explicit draftConflict), and draft I/O failure MUST fail + retain `.sync-draft.json`!
  const silentOneShotDraft = {
    schema: EDITORIAL_SCHEMA,
    title: "Silent One Shot Draft",
    fps: 24,
    size: [320, 180],
    shots: [{ id: "solo", kind: "clip", path: clipC }],
    audio: null,
  };
  await fs.writeFile(tlPath, JSON.stringify(silentOneShotDraft, null, 2) + "\n");
  const silentMixRes = await fetch(`${base}/api/editorial/workspaces/pin-cut/audio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: audioPayload.result.revisionId, effects_db: -3 }),
  });
  assert.equal(silentMixRes.status, 200);
  const silentMix = await silentMixRes.json();
  assert.equal(silentMix.result.draftSynced, false);
  assert.equal(silentMix.result.draftConflict, "draft_has_no_audio");
  const preservedSilent = JSON.parse(await fs.readFile(tlPath, "utf8"));
  assert.equal(preservedSilent.title, "Silent One Shot Draft");
  assert.equal(preservedSilent.shots.length, 1);
  assert.equal(preservedSilent.audio, null);

  // Malformed draft is also preserved untouched!
  const badDraftText = "{ broken user edit";
  await fs.writeFile(tlPath, badDraftText);
  const badDraftMixRes = await fetch(`${base}/api/editorial/workspaces/pin-cut/audio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: silentMix.result.revisionId, effects_db: -4 }),
  });
  assert.equal(badDraftMixRes.status, 200);
  const badDraftMix = await badDraftMixRes.json();
  assert.equal(badDraftMix.result.draftConflict, "malformed_draft");
  assert.equal(await fs.readFile(tlPath, "utf8"), badDraftText);

  // Draft I/O error (timeline.json replaced with a directory) MUST return error AND retain `.sync-draft.json`!
  await fs.rm(tlPath, { force: true });
  await fs.mkdir(tlPath);
  const ioErrMixRes = await fetch(`${base}/api/editorial/workspaces/pin-cut/audio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: badDraftMix.result.revisionId, effects_db: -5 }),
  });
  assert.ok(ioErrMixRes.status >= 400, `Expected error on unwritable timeline.json, got ${ioErrMixRes.status}`);
  const pendingAfterIoErr = JSON.parse(await fs.readFile(path.join(wsDir, ".sync-draft.json"), "utf8"));
  assert.equal(pendingAfterIoErr.audioUpdates.effects_db, -5);
  await fs.rm(tlPath, { recursive: true, force: true });

  // 7. Codex #1 Re-Audit #2: SIGKILL during rollback -> IMMEDIATE Studio POST /build (no manual recover!)
  //    MUST recover rolled-back rev1 timeline BEFORE building!
  await fs.writeFile(tlPath, JSON.stringify({ ...draft, audio: { ...draft.audio, effects_db: -5 } }, null, 2));
  const killRb = await new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { rollbackEditorialWorkspace } from "./server/editorial.mjs";
         await rollbackEditorialWorkspace(${JSON.stringify(wsDir)}, ${JSON.stringify(rev1.revisionId)}, {
           onAfterAcceptedWrite: () => process.kill(process.pid, "SIGKILL"),
         });`,
      ],
      { cwd: path.resolve(__dirname, ".."), stdio: ["ignore", "pipe", "pipe"] },
    );
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  assert.equal(killRb.signal, "SIGKILL");
  const studioImmediateBuild = await fetch(`${base}/api/editorial/workspaces/pin-cut/build`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ label: "immediate-after-rb-crash" }),
  });
  assert.equal(studioImmediateBuild.status, 200);
  const builtAfterRb = await studioImmediateBuild.json();
  assert.equal(builtAfterRb.result.summary.shotsTotal, 2, "Immediate Studio build MUST use recovered 2-shot rev1 timeline, NOT stale 3-shot draft!");
  assert.equal(builtAfterRb.workspace.timeline.audio.effects_db, -6);
});

test("M5 Studio Authoring, Asset Catalog, Frame-Pinned Director Notes, 3-Tier Film Verdicts, Delivery Export & MCP", async (t) => {
  const { createHash } = await import("node:crypto");
  const root = await tempDir(t, "bd-m5-studio-");
  const editorialRoot = path.join(root, "editorial");
  const assetsDir = path.join(root, "assets");
  const outsideDir = path.join(root, "outside");
  await fs.mkdir(editorialRoot, { recursive: true });
  await fs.mkdir(assetsDir, { recursive: true });
  await fs.mkdir(outsideDir, { recursive: true });

  const clipA = await makeClip(path.join(assetsDir, "alpha.mp4"), "0x224466", 12);
  const clipB = await makeClip(path.join(assetsDir, "beta.mp4"), "0x664422", 12);
  const outsideClip = await makeClip(path.join(outsideDir, "secret.mp4"), "0x883322", 12);

  // Create a synthetic environment set inside assetsDir to verify catalog discovery!
  const fakeEnvDir = path.join(assetsDir, "demo-env");
  await fs.mkdir(fakeEnvDir, { recursive: true });
  await fs.writeFile(path.join(fakeEnvDir, "placement.json"), JSON.stringify({ layers: [], sky: false }));
  await fs.writeFile(path.join(fakeEnvDir, "environment.bdenv.json"), JSON.stringify({ schema: "bluedraft.environment.v1" }));

  const { server } = createStudioServer({
    roots: [],
    host: "127.0.0.1",
    editorialDir: editorialRoot,
    editorialAssetRoots: [assetsDir],
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  // 1. GET /api/editorial/catalog discovers local clips & environment sets strictly inside assetRoots (never outsideDir).
  const catRes = await fetch(`${base}/api/editorial/catalog`);
  assert.equal(catRes.status, 200);
  const catalog = await catRes.json();
  assert.ok(catalog.clips.some((c) => c.label === "alpha.mp4"));
  assert.ok(catalog.environments.some((e) => e.label === "demo-env"));
  assert.ok(!catalog.clips.some((c) => c.label === "secret.mp4"), "Outside clip MUST NOT appear in catalog");

  // 2. POST /api/editorial/workspaces rejects outside-assetRoots clip (403) and leaves NO orphan workspace directory!
  const escapeCreateRes = await fetch(`${base}/api/editorial/workspaces`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "escape-ws",
      timeline: {
        schema: EDITORIAL_SCHEMA,
        title: "Escape Attempt",
        fps: 24,
        size: [320, 180],
        shots: [{ id: "s1", kind: "clip", path: outsideClip }],
      },
    }),
  });
  assert.equal(escapeCreateRes.status, 403);
  await assert.rejects(fs.lstat(path.join(editorialRoot, "escape-ws")), /ENOENT/);

  // 3. POST /api/editorial/workspaces creates a valid workspace and builds initial cut immediately (`build: true`).
  const createRes = await fetch(`${base}/api/editorial/workspaces`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "m5-film",
      build: true,
      label: "m5-init",
      timeline: {
        schema: EDITORIAL_SCHEMA,
        title: "Milestone 5 Film",
        fps: 24,
        size: [320, 180],
        shots: [
          { id: "shot_a", kind: "clip", path: clipA },
          { id: "shot_b", kind: "clip", path: clipB },
        ],
        audio: null,
      },
    }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.workspace.id, "m5-film");
  assert.equal(created.workspace.verdicts.technical.passed, true);
  assert.equal(created.workspace.verdicts.visual.passed, true);
  assert.equal(created.workspace.verdicts.release.ready, true);
  assert.equal(created.workspace.draftModified, false);
  const rev1Id = created.workspace.accepted.revisionId;
  const tlSha1 = created.workspace.timelineSha256;
  assert.match(tlSha1, /^[0-9a-f]{64}$/);

  // Duplicate workspace creation MUST return 409.
  const dupRes = await fetch(`${base}/api/editorial/workspaces`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "m5-film", timeline: created.workspace.timeline }),
  });
  assert.equal(dupRes.status, 409);

  // 4. PUT /timeline (draft save only, `build: false`) marks `draftModified: true` -> `verdicts.stale: true`, blocking Release export!
  const staleShaRes = await fetch(`${base}/api/editorial/workspaces/m5-film/timeline`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedTimelineSha256: "0".repeat(64),
      timeline: created.workspace.timeline,
    }),
  });
  assert.equal(staleShaRes.status, 409, "Stale expectedTimelineSha256 MUST return 409");

  const reorderedTimeline = {
    ...created.workspace.timeline,
    title: "Milestone 5 Film (Reordered + Trimmed)",
    shots: [
      { id: "shot_b", kind: "clip", path: clipB, in_s: 0.125, out_s: 0.375 },
      { id: "shot_a", kind: "clip", path: clipA },
    ],
  };
  const draftSaveRes = await fetch(`${base}/api/editorial/workspaces/m5-film/timeline`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedTimelineSha256: tlSha1,
      expectedRevisionId: rev1Id,
      timeline: reorderedTimeline,
      build: false,
    }),
  });
  assert.equal(draftSaveRes.status, 200);
  const draftSaved = await draftSaveRes.json();
  assert.equal(draftSaved.workspace.draftModified, true);
  assert.equal(draftSaved.workspace.verdicts.stale, true);
  assert.equal(draftSaved.workspace.verdicts.release.ready, false);

  // Release export while draft is stale MUST fail closed (409)!
  const staleExportRes = await fetch(`${base}/api/editorial/workspaces/m5-film/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev1Id }),
  });
  assert.equal(staleExportRes.status, 409);

  // Save & Build promotes reordered + trimmed cut (6f + 12f = 18f) and restores Release READY!
  const saveBuildRes = await fetch(`${base}/api/editorial/workspaces/m5-film/timeline`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedTimelineSha256: draftSaved.workspace.timelineSha256,
      timeline: reorderedTimeline,
      build: true,
      label: "m5-reordered",
    }),
  });
  assert.equal(saveBuildRes.status, 200);
  const built2 = await saveBuildRes.json();
  assert.equal(built2.workspace.draftModified, false);
  assert.equal(built2.workspace.accepted.summary.framesTotal, 18);
  assert.equal(built2.workspace.accepted.shots[0].id, "shot_b");
  assert.equal(built2.workspace.verdicts.release.ready, true);
  const rev2Id = built2.workspace.accepted.revisionId;

  // 5. Frame-Pinned Director Review Notes gate Visual & Release verdicts!
  const addNoteRes = await fetch(`${base}/api/editorial/workspaces/m5-film/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ frame: 4, text: "Tighten cut framing before transition", severity: "blocker" }),
  });
  assert.equal(addNoteRes.status, 201);
  const addedNote = await addNoteRes.json();
  assert.equal(addedNote.note.frame, 4);
  assert.equal(addedNote.note.shotId, "shot_b");
  assert.equal(addedNote.workspace.verdicts.visual.status, "failed");
  assert.equal(addedNote.workspace.verdicts.release.status, "blocked");
  assert.equal(addedNote.workspace.verdicts.release.ready, false);

  // Out-of-range frame note MUST fail with 400!
  const badFrameNote = await fetch(`${base}/api/editorial/workspaces/m5-film/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ frame: 999, text: "Out of range" }),
  });
  assert.equal(badFrameNote.status, 400);

  // Default Release export MUST be blocked (409) while blocker note is open!
  const blockedExportRes = await fetch(`${base}/api/editorial/workspaces/m5-film/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev2Id }),
  });
  assert.equal(blockedExportRes.status, 409);

  // Workprint export (`allowUnready: true`) succeeds with explicit `releaseGateBypassed: true`!
  const wpExportRes = await fetch(`${base}/api/editorial/workspaces/m5-film/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev2Id, allowUnready: true, coverFrame: 4 }),
  });
  assert.equal(wpExportRes.status, 200);
  const wpExp = await wpExportRes.json();
  assert.equal(wpExp.export.delivery.releaseReady, false);
  assert.equal(wpExp.export.delivery.releaseGateBypassed, true);

  // Resolve the blocker note -> Visual flips back to PASSED & Release flips to READY!
  const resolveRes = await fetch(
    `${base}/api/editorial/workspaces/m5-film/notes/${encodeURIComponent(addedNote.note.id)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "resolved", resolutionNote: "Verified framing on rev2" }),
    },
  );
  assert.equal(resolveRes.status, 200);
  const resolved = await resolveRes.json();
  assert.equal(resolved.note.status, "resolved");
  assert.equal(resolved.note.resolvedByRevisionId, rev2Id);
  assert.equal(resolved.workspace.verdicts.visual.passed, true);
  assert.equal(resolved.workspace.verdicts.release.ready, true);

  // Verified Release export now succeeds with default fail-closed `allowUnready: false`!
  const readyExportRes = await fetch(`${base}/api/editorial/workspaces/m5-film/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev2Id, coverFrame: 6 }),
  });
  assert.equal(readyExportRes.status, 200);
  const readyExp = await readyExportRes.json();
  assert.equal(readyExp.export.delivery.releaseReady, true);
  assert.equal(readyExp.export.delivery.releaseGateBypassed, false);
  const exportedFilmSha = createHash("sha256").update(await fs.readFile(readyExp.export.filmPath)).digest("hex");
  assert.equal(exportedFilmSha, readyExp.export.delivery.artifacts["film.mp4"].sha256);
  const checksumsTxt = await fs.readFile(readyExp.export.checksumsPath, "utf8");
  assert.ok(checksumsTxt.includes(`${exportedFilmSha}  film.mp4`));
  assert.ok(checksumsTxt.includes("  cover.png"));
  assert.ok(checksumsTxt.includes("  delivery.json"));

  // Static serving of exported cover.png and delivery.json works!
  const coverRes = await fetch(`${base}${readyExp.export.coverUrl}`);
  assert.equal(coverRes.status, 200);
  assert.equal(coverRes.headers.get("content-type"), "image/png");
  const coverBuf = Buffer.from(await coverRes.arrayBuffer());
  assert.equal(coverBuf.subarray(0, 4).toString("hex"), "89504e47");

  // 6. Malformed `review_notes.json` fails closed on verdicts (Visual FAILED / Release BLOCKED)!
  const notesPath = path.join(editorialRoot, "m5-film", "review_notes.json");
  const goodNotesText = await fs.readFile(notesPath, "utf8");
  await fs.writeFile(notesPath, "{ corrupt json");
  const corruptDetail = await (await fetch(`${base}/api/editorial/workspaces/m5-film`)).json();
  assert.ok(corruptDetail.notesError);
  assert.equal(corruptDetail.verdicts.visual.status, "failed");
  assert.equal(corruptDetail.verdicts.release.ready, false);
  await fs.writeFile(notesPath, goodNotesText);

  // 7. CLI `editorial export` works on Release READY workspace & rejects invalid `--cover-frame 12abc`!
  const cliExport = await exec(process.execPath, [
    COMPANION_BIN,
    "editorial",
    "export",
    path.join(editorialRoot, "m5-film"),
    "--cover-frame",
    "5",
    "--json",
  ]);
  const cliExpParsed = JSON.parse(cliExport.stdout);
  assert.equal(cliExpParsed.delivery.releaseReady, true);
  assert.equal(cliExpParsed.delivery.cover.frame, 5);

  await assert.rejects(
    exec(process.execPath, [
      COMPANION_BIN,
      "editorial",
      "export",
      path.join(editorialRoot, "m5-film"),
      "--cover-frame",
      "5abc",
    ]),
  );

  // 8. MCP server exposes all 12 tools and runs create -> note -> resolve -> update -> export end-to-end!
  const mcpChild = spawn(process.execPath, [COMPANION_BIN, "editorial", "mcp", "--root", editorialRoot], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, BLUEDRAFT_EDITORIAL_ASSET_ROOTS: assetsDir },
  });
  t.after(() => {
    try { mcpChild.kill(); } catch {}
  });
  const pending = new Map();
  const rl = createInterface({ input: mcpChild.stdout });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    const fn = pending.get(msg.id);
    if (fn) {
      pending.delete(msg.id);
      fn(msg);
    }
  });
  let seq = 1;
  const rpc = (method, params = {}) =>
    new Promise((resolve) => {
      const id = seq++;
      pending.set(id, resolve);
      mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });

  await rpc("initialize", { protocolVersion: "2025-06-18" });
  const toolsList = await rpc("tools/list");
  assert.equal(toolsList.result.tools.length, 14);

  const mcpCat = await rpc("tools/call", { name: "editorial_list_catalog", arguments: {} });
  assert.equal(mcpCat.result.isError, undefined);
  assert.ok(mcpCat.result.structuredContent.clips.some((c) => c.label === "alpha.mp4"));

  const mcpCreate = await rpc("tools/call", {
    name: "editorial_create_workspace",
    arguments: {
      workspace: "mcp-film",
      build: true,
      timeline: {
        schema: EDITORIAL_SCHEMA,
        title: "MCP Authored Film",
        fps: 24,
        size: [320, 180],
        shots: [{ id: "s1", kind: "clip", path: clipA }],
      },
    },
  });
  assert.equal(mcpCreate.result.isError, undefined);
  assert.equal(mcpCreate.result.structuredContent.built, true);

  const mcpNote = await rpc("tools/call", {
    name: "editorial_add_note",
    arguments: { workspace: "mcp-film", frame: 3, text: "Check framing via MCP", severity: "blocker" },
  });
  assert.equal(mcpNote.result.isError, undefined);
  const noteId = mcpNote.result.structuredContent.note.id;

  // Export blocked via MCP while blocker note is open!
  const mcpExpBlocked = await rpc("tools/call", {
    name: "editorial_export_delivery",
    arguments: { workspace: "mcp-film" },
  });
  assert.equal(mcpExpBlocked.result.isError, true);
  assert.match(mcpExpBlocked.result.content[0].text, /Release gate blocked/);

  // Resolve note via MCP -> export succeeds!
  const mcpResolve = await rpc("tools/call", {
    name: "editorial_resolve_note",
    arguments: { workspace: "mcp-film", noteId, resolutionNote: "Fixed" },
  });
  assert.equal(mcpResolve.result.isError, undefined);
  assert.equal(mcpResolve.result.structuredContent.note.status, "resolved");

  const mcpExpOk = await rpc("tools/call", {
    name: "editorial_export_delivery",
    arguments: { workspace: "mcp-film", coverFrame: 2 },
  });
  assert.equal(mcpExpOk.result.isError, undefined);
  assert.equal(mcpExpOk.result.structuredContent.delivery.releaseReady, true);

  // Path sanitization check on error & MCP host-path stripping on success payloads!
  assert.equal(mcpExpOk.result.structuredContent.exportDir, undefined, "MCP export response MUST strip host exportDir");
  assert.equal(mcpExpOk.result.structuredContent.filmPath, undefined, "MCP export response MUST strip host filmPath");
  assert.equal(mcpCreate.result.structuredContent.workspaceDir, undefined, "MCP create response MUST strip host workspaceDir");
  const mcpErr = await rpc("tools/call", {
    name: "editorial_create_workspace",
    arguments: {
      workspace: "mcp-film",
      timeline: { schema: EDITORIAL_SCHEMA, title: "Dup", fps: 24, size: [320, 180], shots: [{ id: "s1", kind: "clip", path: clipA }] },
    },
  });
  assert.equal(mcpErr.result.isError, true);
  assert.equal(mcpErr.result.content[0].text.includes(editorialRoot), false);

  // 9. M5 Security & Soundness Hardening Negative Controls:
  // 9a. Non-string reel options.env object + unknown/invalid reel options MUST be rejected with 400!
  const badReelObjEnv = await fetch(`${base}/api/editorial/workspaces`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "bad-reel-ws",
      timeline: {
        schema: EDITORIAL_SCHEMA,
        title: "Bad Reel",
        fps: 24,
        size: [320, 180],
        shots: [{ id: "r1", kind: "reel", project: assetsDir, options: { env: { source: "/etc/hosts" } } }],
      },
    }),
  });
  assert.equal(badReelObjEnv.status, 400);

  // 9b. Nonexistent path OUTSIDE allowedRoots MUST return 403 (NO ENOENT existence oracle)!
  const oracleRes = await fetch(`${base}/api/editorial/workspaces`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "oracle-ws",
      timeline: {
        schema: EDITORIAL_SCHEMA,
        title: "Oracle",
        fps: 24,
        size: [320, 180],
        shots: [{ id: "s1", kind: "clip", path: path.join(outsideDir, "definitely_does_not_exist.mp4") }],
      },
    }),
  });
  assert.equal(oracleRes.status, 403, "Nonexistent outside-root path MUST return 403, not 500/ENOENT oracle");

  // 9c. Empty string / null / boolean frame coercion MUST return 400; empty expectedRevisionId MUST return 400!
  const coerceFrameRes = await fetch(`${base}/api/editorial/workspaces/m5-film/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ frame: "", text: "Coercion attempt" }),
  });
  assert.equal(coerceFrameRes.status, 400);
  const emptyGuardRes = await fetch(`${base}/api/editorial/workspaces/m5-film/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: "" }),
  });
  assert.equal(emptyGuardRes.status, 400);

  // 9d. Valid-JSON wrong-schema review_notes.json AND primitive JSON timeline.json MUST fail closed!
  await fs.writeFile(notesPath, JSON.stringify({ schema: "wrong.v1", notes: [] }));
  const wrongSchemaDetail = await (await fetch(`${base}/api/editorial/workspaces/m5-film`)).json();
  assert.ok(wrongSchemaDetail.notesError);
  assert.equal(wrongSchemaDetail.verdicts.visual.status, "failed");
  assert.equal(wrongSchemaDetail.verdicts.release.ready, false);
  await fs.writeFile(notesPath, goodNotesText);

  const m5TlPath = path.join(editorialRoot, "m5-film", "timeline.json");
  const goodTlText = await fs.readFile(m5TlPath, "utf8");
  await fs.writeFile(m5TlPath, "123");
  const primTlDetail = await (await fetch(`${base}/api/editorial/workspaces/m5-film`)).json();
  assert.ok(primTlDetail.timelineError);
  assert.equal(primTlDetail.verdicts.release.ready, false);
  await fs.writeFile(m5TlPath, goodTlText);

  // 9e. Tampered active exported cover.png (latest immutable version pointed to by current.json) MUST fail verification!
  const expCoverPath = cliExpParsed.coverPath;
  const origCoverBytes = await fs.readFile(expCoverPath);
  await fs.writeFile(expCoverPath, Buffer.from("tampered-png-bytes"));
  const tamperedCoverRes = await fetch(`${base}${readyExp.export.coverUrl}`);
  assert.equal(tamperedCoverRes.status, 404, "Tampered exported cover.png MUST fail SHA256SUMS verification");
  await fs.writeFile(expCoverPath, origCoverBytes);

  // 9f. Workspace-scoped catalog `?workspace=m5-film` returns workspace-local clips!
  await makeClip(path.join(editorialRoot, "m5-film", "local_ws_clip.mp4"), "0x446688", 6);
  const wsCatRes = await fetch(`${base}/api/editorial/catalog?workspace=m5-film`);
  assert.equal(wsCatRes.status, 200);
  const wsCat = await wsCatRes.json();
  assert.ok(wsCat.clips.some((c) => c.label === "local_ws_clip.mp4"));

  // 10. Codex NO-GO Regression Suite (Blockers #1, #2, #3):
  // 10a. Blocker #1: Cross-revision export interruption & failed pointer write MUST NEVER destroy prior delivery!
  const { exportEditorialDelivery, verifyEditorialExportDir } = await import("../server/editorial-notes.mjs");
  const m5WsDir = path.join(editorialRoot, "m5-film");
  const beforeFaultVerify = await verifyEditorialExportDir(m5WsDir, rev2Id);
  assert.equal(beforeFaultVerify.ok, true);
  const origExportId = beforeFaultVerify.exportId;

  // Simulate crash right before pointer commit during re-export of rev2!
  await assert.rejects(
    exportEditorialDelivery(m5WsDir, "m5-film", {
      expectedRevisionId: rev2Id,
      coverFrame: 2,
      onBeforePointerWrite: () => {
        throw Error("Simulated pointer commit failure");
      },
    }),
    /Simulated pointer commit failure/,
  );
  // Rev2's original export MUST remain 100% intact!
  const afterFaultVerify = await verifyEditorialExportDir(m5WsDir, rev2Id);
  assert.equal(afterFaultVerify.ok, true, "Failed re-export pointer commit MUST preserve prior verified delivery");
  assert.equal(afterFaultVerify.exportId, origExportId);

  // Rollback to rev1 and export rev1 -> rev2's delivery MUST STILL remain 100% intact (ZERO cross-revision deletion)!
  const rb1Res = await fetch(`${base}/api/editorial/workspaces/m5-film/rollback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revisionId: rev1Id }),
  });
  assert.equal(rb1Res.status, 200);
  const expRev1Res = await fetch(`${base}/api/editorial/workspaces/m5-film/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev1Id, coverFrame: 1 }),
  });
  assert.equal(expRev1Res.status, 200);
  const rev2StillIntact = await verifyEditorialExportDir(m5WsDir, rev2Id);
  const rev1Intact = await verifyEditorialExportDir(m5WsDir, rev1Id);
  assert.equal(rev2StillIntact.ok, true, "Exporting rev1 MUST NOT destroy rev2's delivery bundle");
  assert.equal(rev1Intact.ok, true);

  // 10b. Blocker #3: Frame-pinning at 0.99s on 24fps (f23 spans [0.958333, 1.000000)) MUST reject f24@0.99s,
  //      accept f11@0.49s on 24f rev1 (shot_a ends at f11, shot_b starts at f12@0.50s), store canonical timeS,
  //      reject mismatched shotId, and reject drifted expectedRevisionId (409)!
  const wrongFrameAtTime = await fetch(`${base}/api/editorial/workspaces/m5-film/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev1Id, frame: 12, timeS: 0.49, text: "Off-by-one pin" }),
  });
  assert.equal(wrongFrameAtTime.status, 400, "Pinning f12 with timeS 0.49s (actually f11) MUST be rejected");

  const wrongShotPin = await fetch(`${base}/api/editorial/workspaces/m5-film/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev1Id, frame: 11, shotId: "shot_b", text: "Wrong shot" }),
  });
  assert.equal(wrongShotPin.status, 400, "Pinning f11 with wrong shotId shot_b MUST be rejected");

  const driftedAddNote = await fetch(`${base}/api/editorial/workspaces/m5-film/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev2Id, frame: 11, text: "Stale revision pin" }),
  });
  assert.equal(driftedAddNote.status, 409, "Pinning note with drifted expectedRevisionId MUST return 409");

  const exactPinRes = await fetch(`${base}/api/editorial/workspaces/m5-film/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev1Id, frame: 11, timeS: 0.49, text: "End of shot_a", severity: "note" }),
  });
  assert.equal(exactPinRes.status, 201);
  const exactPin = await exactPinRes.json();
  assert.equal(exactPin.note.frame, 11);
  assert.equal(exactPin.note.shotId, "shot_a");
  assert.ok(Math.abs(exactPin.note.timeS - 11 / 24) < 1e-4, `Expected canonical timeS 11/24, got ${exactPin.note.timeS}`);

  const driftedResolveNote = await fetch(
    `${base}/api/editorial/workspaces/m5-film/notes/${encodeURIComponent(exactPin.note.id)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedRevisionId: rev2Id, status: "resolved" }),
    },
  );
  assert.equal(driftedResolveNote.status, 409, "Resolving note with drifted expectedRevisionId MUST return 409");

  // 11. Codex Round 2 Regression Suite (Blockers #1, #3, #4):
  // 11a. Codex R2 #4: Exact non-overlapping half-open PTS intervals on 24fps cut boundary (0.500000s = f12):
  const pinF11End = await fetch(`${base}/api/editorial/workspaces/m5-film/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev1Id, frame: 11, timeS: 0.4995, text: "Late f11", severity: "note" }),
  });
  assert.equal(pinF11End.status, 201, "0.4995s belongs to f11 [0.458333, 0.500000)");
  const pinF11AtBoundary = await fetch(`${base}/api/editorial/workspaces/m5-film/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev1Id, frame: 11, timeS: 0.5, text: "Wrong f11 at 0.5s", severity: "note" }),
  });
  assert.equal(pinF11AtBoundary.status, 400, "0.500000s belongs exclusively to f12, MUST reject for f11");
  const pinF12BeforeBoundary = await fetch(`${base}/api/editorial/workspaces/m5-film/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev1Id, frame: 12, timeS: 0.4995, text: "Wrong f12 at 0.4995s", severity: "note" }),
  });
  assert.equal(pinF12BeforeBoundary.status, 400, "0.4995s belongs exclusively to f11, MUST reject for f12");
  const pinF12AtBoundary = await fetch(`${base}/api/editorial/workspaces/m5-film/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev1Id, frame: 12, timeS: 0.5, text: "Exact f12 start", severity: "note" }),
  });
  assert.equal(pinF12AtBoundary.status, 201, "0.500000s belongs exclusively to f12");
  const pinF12Parsed = await pinF12AtBoundary.json();
  assert.equal(pinF12Parsed.note.shotId, "shot_b");
  assert.equal(pinF12Parsed.note.timeS, 0.5);
  // Fractional 24fps frame (f1 = 0.041667s) accepted cleanly without rounding mismatch:
  const m5DetailForPts = await (await fetch(`${base}/api/editorial/workspaces/m5-film`)).json();
  const f1Pts = m5DetailForPts.accepted.picturePts[1];
  const pinF1 = await fetch(`${base}/api/editorial/workspaces/m5-film/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevisionId: rev1Id, frame: 1, timeS: f1Pts, text: "Exact f1 PTS", severity: "note" }),
  });
  assert.equal(pinF1.status, 201, "Exact picturePts[1] MUST always be accepted for f1");

  // 11b. Codex R2 #3: Delivery verification MUST cross-check delivery.json artifacts against SHA256SUMS + disk
  //      AND require valid pointer.deliverySha256!
  const rev1ExpDir = rev1Intact.revDir;
  const rev1FilmPath = path.join(rev1ExpDir, "film.mp4");
  const rev1SumsPath = path.join(rev1ExpDir, "SHA256SUMS.txt");
  const rev1PtrPath = path.join(m5WsDir, "exports", rev1Id, "current.json");
  const origRev1Film = await fs.readFile(rev1FilmPath);
  const origRev1Sums = await fs.readFile(rev1SumsPath, "utf8");
  const origRev1Ptr = await fs.readFile(rev1PtrPath, "utf8");

  // Tamper film.mp4 AND rewrite SHA256SUMS.txt to match tampered film.mp4 while delivery.json still points to original!
  const fakeFilmBytes = Buffer.from("mutated-mp4-with-matching-sha256sums");
  const fakeFilmSha = createHash("sha256").update(fakeFilmBytes).digest("hex");
  await fs.writeFile(rev1FilmPath, fakeFilmBytes);
  await fs.writeFile(
    rev1SumsPath,
    origRev1Sums.replace(/^[0-9a-f]{64}  film\.mp4$/m, `${fakeFilmSha}  film.mp4`),
  );
  const crossCheckFail = await verifyEditorialExportDir(m5WsDir, rev1Id);
  assert.equal(crossCheckFail.ok, false, "Swapping film.mp4 + SHA256SUMS without matching delivery.json MUST fail");
  const hiddenDeliveryRes = await fetch(
    `${base}/api/editorial/workspaces/m5-film/exports/${encodeURIComponent(rev1Id)}/delivery.json`,
  );
  assert.equal(hiddenDeliveryRes.status, 404, "Tampered cross-checked delivery MUST NOT be served");
  await fs.writeFile(rev1FilmPath, origRev1Film);
  await fs.writeFile(rev1SumsPath, origRev1Sums);
  assert.equal((await verifyEditorialExportDir(m5WsDir, rev1Id)).ok, true);

  // Strip deliverySha256 from current.json pointer -> MUST fail!
  const parsedPtr = JSON.parse(origRev1Ptr);
  delete parsedPtr.deliverySha256;
  await fs.writeFile(rev1PtrPath, JSON.stringify(parsedPtr, null, 2) + "\n");
  const missingPtrSha = await verifyEditorialExportDir(m5WsDir, rev1Id);
  assert.equal(missingPtrSha.ok, false, "Pointer missing deliverySha256 MUST fail verification");
  await fs.writeFile(rev1PtrPath, origRev1Ptr);
  assert.equal((await verifyEditorialExportDir(m5WsDir, rev1Id)).ok, true);

  // 11c. Codex R2 #1: Stale first save on accepted-fallback workspace (absent timeline.json) MUST conflict (409)!
  const fbWsDir = path.join(editorialRoot, "fallback-ws");
  const extTimeline = {
    schema: EDITORIAL_SCHEMA,
    title: "Accepted Fallback Origin",
    fps: 24,
    size: [320, 180],
    shots: [{ id: "shot_a", kind: "clip", path: clipA }],
    audio: null,
  };
  await buildEditorial(extTimeline, { workspace: fbWsDir, cacheDir: path.join(root, "fb-cache") });
  await assert.rejects(fs.lstat(path.join(fbWsDir, "timeline.json")), /ENOENT/);

  const fbDetail = await (await fetch(`${base}/api/editorial/workspaces/fallback-ws`)).json();
  assert.equal(fbDetail.timelineSha256, null, "Workspace without timeline.json MUST report timelineSha256 === null");
  assert.equal(fbDetail.timeline.title, "Accepted Fallback Origin");
  const fbRevId = fbDetail.accepted.revisionId;

  // Combining expectedTimelineAbsent + expectedTimelineSha256 MUST return 400!
  const invalidComboRes = await fetch(`${base}/api/editorial/workspaces/fallback-ws/timeline`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedTimelineAbsent: true,
      expectedTimelineSha256: "0".repeat(64),
      timeline: extTimeline,
    }),
  });
  assert.equal(invalidComboRes.status, 400);

  // Tab A saves first draft from accepted fallback (succeeds 200, creates timeline.json):
  const tabASave = await fetch(`${base}/api/editorial/workspaces/fallback-ws/timeline`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedTimelineAbsent: true,
      expectedRevisionId: fbRevId,
      timeline: { ...extTimeline, title: "Tab A First Save" },
      build: false,
    }),
  });
  assert.equal(tabASave.status, 200);
  const tabAData = await tabASave.json();
  assert.match(tabAData.workspace.timelineSha256, /^[0-9a-f]{64}$/);

  // Tab B attempts stale first save from the same accepted fallback -> MUST return 409 & preserve Tab A!
  const tabBSave = await fetch(`${base}/api/editorial/workspaces/fallback-ws/timeline`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedTimelineAbsent: true,
      expectedRevisionId: fbRevId,
      timeline: { ...extTimeline, title: "Tab B Stale Overwrite" },
      build: false,
    }),
  });
  assert.equal(tabBSave.status, 409, "Second concurrent save with expectedTimelineAbsent=true MUST return 409");
  const persistedFb = JSON.parse(await fs.readFile(path.join(fbWsDir, "timeline.json"), "utf8"));
  assert.equal(persistedFb.title, "Tab A First Save", "Tab A's first save MUST NOT be overwritten by stale Tab B");

  // 11d. Codex R3 Blocker: Two-tab malformed-draft repair MUST preserve raw digest on parse error,
  //      reject unguarded repair (409), allow Tab A with raw digest (200), and reject Tab B with 409!
  const badDraftRaw = '{"schema":"bluedraft.editorial.v1","shots":[';
  const badDraftSha = createHash("sha256").update(Buffer.from(badDraftRaw, "utf8")).digest("hex");
  await fs.writeFile(path.join(fbWsDir, "timeline.json"), badDraftRaw, "utf8");

  const badDetail = await (await fetch(`${base}/api/editorial/workspaces/fallback-ws`)).json();
  assert.ok(badDetail.timelineError, "Malformed timeline.json MUST report timelineError");
  assert.equal(badDetail.timelineSha256, badDraftSha, "Malformed timeline.json MUST still return raw file SHA-256");

  // Unguarded repair (no expectedTimelineSha256) MUST return 409!
  const unguardedRepair = await fetch(`${base}/api/editorial/workspaces/fallback-ws/timeline`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedRevisionId: fbRevId,
      timeline: { ...extTimeline, title: "Unguarded Clobber", shots: [{ id: "user_x", kind: "clip", path: clipA }] },
      build: false,
    }),
  });
  assert.equal(unguardedRepair.status, 409, "Unguarded repair of malformed timeline.json MUST be rejected with 409");

  // Tab A repairs with raw digest -> 200, writes [user_a]:
  const tabARepair = await fetch(`${base}/api/editorial/workspaces/fallback-ws/timeline`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedTimelineSha256: badDraftSha,
      expectedRevisionId: fbRevId,
      timeline: { ...extTimeline, title: "Tab A Repaired", shots: [{ id: "user_a", kind: "clip", path: clipA }] },
      build: false,
    }),
  });
  assert.equal(tabARepair.status, 200);
  const tabARepairData = await tabARepair.json();

  // Tab B attempts stale repair with original malformed digest -> 409, returns updated workspace, preserves [user_a]:
  const tabBRepair = await fetch(`${base}/api/editorial/workspaces/fallback-ws/timeline`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedTimelineSha256: badDraftSha,
      expectedRevisionId: fbRevId,
      timeline: { ...extTimeline, title: "Tab B Stale Repair", shots: [{ id: "user_b", kind: "clip", path: clipB }] },
      build: false,
    }),
  });
  assert.equal(tabBRepair.status, 409, "Tab B stale repair of malformed draft MUST return 409");
  const tabBRepairData = await tabBRepair.json();
  assert.equal(tabBRepairData.workspace?.timelineSha256, tabARepairData.workspace.timelineSha256);
  const repairedOnDisk = JSON.parse(await fs.readFile(path.join(fbWsDir, "timeline.json"), "utf8"));
  assert.deepEqual(
    repairedOnDisk.shots.map((s) => s.id),
    ["user_a"],
    "Tab A's repaired [user_a] draft MUST be preserved untouched on disk",
  );
});
