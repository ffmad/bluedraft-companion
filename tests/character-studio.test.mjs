import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DesignBrain } from "@bluedraft/brain";
import { createCharacterStudio } from "../server/character-studio.mjs";
import { verifyProjectCharacterReport, sha256Buffer } from "../server/character-integrity.mjs";

function invokeHandler(
  handler,
  { method = "GET", query = "", body = null, onHost = true, headers: reqHeaders = null } = {},
) {
  return new Promise((resolve) => {
    const defaultPostHeaders =
      method === "POST"
        ? { "x-bluedraft-build": "1", "content-type": "application/json" }
        : {};
    const req = {
      method,
      headers: reqHeaders !== null ? reqHeaders : defaultPostHeaders,
    };
    let status = 200;
    let headers = {};
    let payload = null;
    const res = {
      writeHead(code, hdrs = {}) {
        status = code;
        headers = hdrs;
      },
      end(chunk) {
        payload = chunk;
        resolve({ status, headers, body: payload });
      },
    };
    const url = new URL(`http://127.0.0.1:4188/api/character-studio${query ? "?" + query : ""}`);
    const readBody = async () => (typeof body === "string" ? body : JSON.stringify(body ?? {}));
    const sendJson = (_res, code, obj) => {
      status = code;
      headers = { "Content-Type": "application/json" };
      resolve({ status, headers, json: obj });
    };
    Promise.resolve(handler({ req, res, onHost, url, readBody, sendJson })).catch((err) => {
      resolve({ status: 500, headers: {}, json: { error: err.message } });
    });
  });
}

function independentGlbAudit(glbPath) {
  const buf = fs.readFileSync(glbPath);
  assert.equal(buf.subarray(0, 4).toString("ascii"), "glTF");
  const jLen = buf.readUInt32LE(12);
  const j = JSON.parse(buf.subarray(20, 20 + jLen).toString("utf8"));
  const meshTris = (j.meshes || []).map((m) =>
    (m.primitives || []).reduce((acc, pr) => {
      const cnt =
        typeof pr.indices === "number"
          ? j.accessors[pr.indices].count
          : j.accessors[pr.attributes.POSITION].count;
      return acc + Math.floor(cnt / 3);
    }, 0),
  );
  const primitives = (j.meshes || []).reduce((a, m) => a + (m.primitives || []).length, 0);
  const uniqueTriangles = meshTris.reduce((a, b) => a + b, 0);
  let meshNodes = 0;
  let instancedTriangles = 0;
  for (const n of j.nodes || []) {
    if (typeof n.mesh === "number") {
      meshNodes += 1;
      instancedTriangles += meshTris[n.mesh] || 0;
    }
  }
  return {
    meshes: (j.meshes || []).length,
    primitives,
    mesh_nodes: meshNodes,
    unique_triangles: uniqueTriangles,
    instanced_triangles: instancedTriangles,
  };
}

test("character-studio enforces host-only guard, path confinement, and two-bucket Brain-first causal planning", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-char-studio-test-"));
  const brainDir = path.join(tmpDir, "brain");
  const studioRoot = path.join(tmpDir, "studio");
  const liveDir = path.join(tmpDir, "live");
  fs.mkdirSync(liveDir, { recursive: true });
  const brain = new DesignBrain(brainDir);

  try {
    const handler = createCharacterStudio({
      brain,
      bin: "/nonexistent/bluedraft-test-bin",
      liveDir,
      studioRoot,
    });

    // 1. Non-host requests MUST be rejected with HTTP 403
    const denied = await invokeHandler(handler, { method: "GET", onHost: false });
    assert.equal(denied.status, 403);

    // 1b. Cross-site / CSRF POST without X-BlueDraft-Build: 1 or application/json MUST be rejected with HTTP 403
    const noCsrfHdr = await invokeHandler(handler, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: { action: "status" },
    });
    assert.equal(noCsrfHdr.status, 403);
    const badMime = await invokeHandler(handler, {
      method: "POST",
      headers: { "x-bluedraft-build": "1", "content-type": "text/plain" },
      body: { action: "status" },
    });
    assert.equal(badMime.status, 403);

    // 2. Path traversal and disallowed filenames MUST be rejected with HTTP 400
    const badPath = await invokeHandler(handler, {
      method: "GET",
      query: "take=../../etc&file=passwd",
      onHost: true,
    });
    assert.equal(badPath.status, 400);

    const badFile = await invokeHandler(handler, {
      method: "GET",
      query: "take=valid_take_01&file=secret.txt",
      onHost: true,
    });
    assert.equal(badFile.status, 400);

    // 3. Status gracefully reports unavailable CLI without crashing
    const status = await invokeHandler(handler, { method: "GET", onHost: true });
    assert.equal(status.status, 200);
    assert.equal(status.json.phase4Available, false);
    assert.deepEqual(status.json.takes, []);

    // 4. Bucket 2 style preference requires explicit consented=true
    const unconsented = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "remember_style",
        scope: "studio_a",
        actorId: "aria_live",
        consented: false,
        eye_feel: { blink_rate_per_min: 14 },
      },
    });
    assert.equal(unconsented.status, 400);

    // 5. Consented preference causally shifts Brain-first plan vs counterfactual ablation (allowStyleMemory: false)
    const saved = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "remember_style",
        scope: "studio_a",
        actorId: "aria_live",
        consented: true,
        eye_feel: { blink_rate_per_min: 13.5, vor_gain: 0.95 },
        posture_feel: { default_posture: "eager" },
      },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.preferences.eye_feel.blink_rate_per_min, 13.5);
    assert.equal(saved.json.preferences.posture_feel.default_posture, "eager");

    const planWith = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "plan",
        scope: "studio_a",
        actorId: "aria_live",
        actionPreset: "walk_reach",
        allowStyleMemory: true,
      },
    });
    const planWithout = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "plan",
        scope: "studio_a",
        actorId: "aria_live",
        actionPreset: "walk_reach",
        allowStyleMemory: false,
      },
    });
    assert.equal(planWith.status, 200);
    assert.equal(planWith.json.plan.memory_applied, true);
    assert.equal(planWith.json.plan.resolved_style.posture_feel.default_posture, "eager");
    assert.equal(planWith.json.plan.resolved_style.eye_feel.blink_rate_per_min, 13.5);
    assert.equal(planWithout.json.plan.memory_applied, false);
    assert.equal(planWithout.json.plan.resolved_style.posture_feel.default_posture, "neutral");
    assert.notEqual(
      planWith.json.plan.causal_fingerprint,
      planWithout.json.plan.causal_fingerprint,
    );

    // 6. Forget purges style immediately
    const forgot = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "forget_style",
        scope: "studio_a",
        actorId: "aria_live",
      },
    });
    assert.equal(forgot.status, 200);
    assert.deepEqual(forgot.json.preferences, {});
  } finally {
    brain.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("character-studio end-to-end live CLI rehearsal, SHA-256 verification, and project export (when Phase 4 CLI binary is available)", async (t) => {
  const phase4Candidates = [
    process.env.BLUEDRAFT_PHASE4_BIN,
    process.env.BLUEDRAFT_BIN,
    "/private/tmp/bd-wave6a-1221/host/phase4/bin/bluedraft",
  ].filter(Boolean);
  const liveBin = phase4Candidates.find((p) => fs.existsSync(p));
  if (!liveBin) {
    t.skip("Phase 4 CLI binary not staged yet");
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-char-studio-live-"));
  const brain = new DesignBrain(path.join(tmpDir, "brain"));
  const studioRoot = path.join(tmpDir, "studio");
  const liveDir = path.join(tmpDir, "live");
  fs.mkdirSync(liveDir, { recursive: true });

  try {
    let refreshed = false;
    const handler = createCharacterStudio({
      brain,
      bin: liveBin,
      liveDir,
      studioRoot,
      refreshProjects: () => {
        refreshed = true;
      },
    });

    const st = await invokeHandler(handler, { method: "GET" });
    assert.equal(st.status, 200);
    assert.equal(st.json.phase4Available, true);

    const reh = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "rehearse",
        scope: "live",
        actorId: "aria_live",
        actionPreset: "climb_stairs",
        terrainKind: "stairs",
        handPose: "peace_sign",
        emotion: "joy",
        ambient_lux: 15,
        dialogueText: "Ready to climb?",
        withPonytail: true,
        allowStyleMemory: true,
      },
    });
    assert.equal(reh.status, 200, JSON.stringify(reh.json));
    assert.equal(reh.json.ok, true);
    assert.equal(reh.json.take.checks.passed, true);
    assert.equal(reh.json.take.checks.morph_skin_fold_passed, true);
    assert.equal(reh.json.take.handPose, "peace_sign");
    assert.equal(reh.json.take.withTerrainMesh, true);
    if (typeof reh.json.take.counts?.terrain_triangles === "number") {
      assert.ok(reh.json.take.counts.terrain_triangles >= 48, "climb_stairs must include 3D staircase mesh");
    }

    // Crouch & inspect action preset with Rev7 sculpted bob hairstyle + calibrated 3D inspect pedestal
    // + explicit blink_rate_per_min: 0 and vor_gain: 0.84 persistence (Codex c10 P0 regression guard!)
    const crouch = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "rehearse",
        scope: "live",
        actorId: "aria_crouch",
        actionPreset: "crouch_inspect",
        hairstyle: "bob",
        handPose: "point_index",
        emotion: "focused",
        endEmotion: "joy",
        blink_rate_per_min: 0,
        vor_gain: 0.84,
        withPonytail: false,
        withGlasses: true,
        withStageProp: true,
      },
    });
    assert.equal(crouch.status, 200, JSON.stringify(crouch.json));
    assert.equal(crouch.json.take.checks.passed, true);
    assert.equal(crouch.json.take.actionPreset, "crouch_inspect");
    assert.equal(crouch.json.take.hairstyle, "bob");
    assert.equal(crouch.json.take.handPose, "point_index");
    assert.equal(crouch.json.take.endEmotion, "joy");
    assert.equal(crouch.json.take.withGlasses, true);
    assert.equal(crouch.json.take.withStageProp, true);
    assert.equal(crouch.json.take.blink_rate_per_min, 0, "exact numeric 0 blink rate must persist");
    assert.equal(crouch.json.take.vor_gain, 0.84, "explicit vor_gain must persist");
    assert.equal(reh.json.take.blink_rate_per_min, null, "absent blink_rate_per_min must stay null");
    assert.equal(reh.json.take.vor_gain, null, "absent vor_gain must stay null");
    if (typeof crouch.json.take.counts?.glasses_triangles === "number") {
      assert.ok(crouch.json.take.counts.glasses_triangles > 400, "withGlasses must compile studio eyeglasses geometry");
    }
    if (typeof crouch.json.take.counts?.stage_prop_triangles === "number") {
      assert.ok(crouch.json.take.counts.stage_prop_triangles >= 200, "crouch_inspect must include 3D inspect pedestal + cue orb");
    }
    assert.equal(crouch.json.take.gazePreset, "auto", "default gazePreset must persist as auto");

    // Rev9 Sit & speak (`sit_bench` + watertight architectural studio bench) + explicit near_vergence eye gaze
    const bench = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "rehearse",
        scope: "live",
        actorId: "aria_bench",
        actionPreset: "sit_bench",
        gazePreset: "near_vergence",
        hairstyle: "side_part",
        wardrobe: "emerald",
        emotion: "warm_smile",
        withGlasses: true,
        withStageProp: true,
      },
    });
    assert.equal(bench.status, 200, JSON.stringify(bench.json));
    assert.equal(bench.json.take.checks.passed, true);
    assert.equal(bench.json.take.actionPreset, "sit_bench");
    assert.equal(bench.json.take.gazePreset, "near_vergence");
    assert.equal(bench.json.take.withStageProp, true);
    assert.equal(bench.json.take.blink_rate_per_min, null, "bench take without blink override must stay null");
    if (typeof bench.json.take.counts?.stage_prop_triangles === "number") {
      assert.ok(bench.json.take.counts.stage_prop_triangles >= 48, "sit_bench must include watertight 3D studio bench");
    }
    assert.ok(reh.json.take.glbBytes > 10000);
    assert.match(reh.json.take.glbSha256, /^[a-f0-9]{64}$/);
    assert.ok(reh.json.take.cameraShots.close_up);
    assert.ok(reh.json.take.cameraShots.full_body);
    assert.ok(reh.json.take.brainReceipts?.human_body);
    assert.ok(reh.json.take.brainReceipts?.face);

    // Fetch compiled GLB back via GET route (and verify CORP same-origin header)
    const glbRes = await invokeHandler(handler, {
      method: "GET",
      query: `take=${encodeURIComponent(reh.json.take.takeId)}&file=actor.glb`,
    });
    assert.equal(glbRes.status, 200);
    assert.equal(glbRes.headers["Cross-Origin-Resource-Policy"], "same-origin");
    assert.equal(glbRes.body.subarray(0, 4).toString("ascii"), "glTF");

    // Rev12 Codex c12 regression: 1.86 m stylized_heroic + power_cylinder WITH and WITHOUT stage prop MUST PASS!
    for (const withProp of [true, false]) {
      const cylTake = await invokeHandler(handler, {
        method: "POST",
        body: {
          action: "rehearse",
          scope: "live",
          actorId: withProp ? "unseen_cyl_prop" : "unseen_cyl_noprop",
          actionPreset: "walk_reach",
          bodyPreset: "stylized_heroic",
          stature_m: 1.86,
          handPose: "power_cylinder",
          withPonytail: true,
          withStageProp: withProp,
        },
      });
      assert.equal(cylTake.status, 200, `c12 power_cylinder withProp=${withProp}: ${JSON.stringify(cylTake.json)}`);
      assert.equal(cylTake.json.take.verified, true);
      assert.equal(cylTake.json.take.checks.coupled_hands_passed, true);
      if (withProp) {
        assert.equal(cylTake.json.take.checks.hand_prop_clearance_passed, true);
        assert.equal(cylTake.json.take.checks.prop_placement_mode, "auto_fitted_preview");
      }
    }

    // Rev12 Symlink rejection security control: symlink inside take dir MUST be rejected with HTTP 403!
    const symTarget = path.join(tmpDir, "outside-secret.json");
    fs.writeFileSync(symTarget, JSON.stringify({ secret: true }));
    const camPath = path.join(studioRoot, bench.json.take.takeId, "camera.json");
    fs.rmSync(camPath, { force: true });
    fs.symlinkSync(symTarget, camPath);
    const symGet = await invokeHandler(handler, {
      method: "GET",
      query: `take=${encodeURIComponent(bench.json.take.takeId)}&file=camera.json`,
    });
    assert.equal(symGet.status, 403, "symlinked sidecar file MUST be rejected with 403");
    fs.rmSync(camPath, { force: true });
    fs.writeFileSync(camPath, "{}");

    // Rev10: Default `walk_reach` + independent stature/hand pose + `withStageProp: false` controls!
    const walkReach = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "rehearse",
        scope: "live",
        actorId: "aria_reach_c11",
        actionPreset: "walk_reach",
        bodyPreset: "athletic",
        stature_m: 1.72,
        handPose: "auto",
        withStageProp: true,
      },
    });
    assert.equal(walkReach.status, 200, JSON.stringify(walkReach.json));
    assert.equal(walkReach.json.take.verified, true);
    assert.equal(walkReach.json.take.checks.hand_prop_clearance_passed, true);
    assert.ok(
      walkReach.json.take.checks.min_hand_prop_clearance_mm >= 4.0,
      `walk_reach hand-prop clearance must be >= 4 mm, got ${walkReach.json.take.checks.min_hand_prop_clearance_mm}`,
    );
    assert.ok(
      walkReach.json.take.checks.min_hand_orb_clearance_mm <= 22.0,
      `walk_reach orb near-contact must be <= 22 mm, got ${walkReach.json.take.checks.min_hand_orb_clearance_mm}`,
    );

    const noPropControl = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "rehearse",
        scope: "live",
        actorId: "aria_noprop",
        actionPreset: "walk_reach",
        withStageProp: false,
      },
    });
    assert.equal(noPropControl.status, 200, JSON.stringify(noPropControl.json));
    assert.equal(noPropControl.json.take.verified, true);
    assert.equal(noPropControl.json.take.counts.stage_prop_triangles, 0);
    assert.equal(noPropControl.json.take.checks.hand_prop_clearance_passed, null);

    // Rev11: Bow & greet (`bow_greet`) + Overhead reach (`reach_overhead` triggering Inman clavicle rhythm + overhead plinth clearance)
    const bowTake = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "rehearse",
        scope: "live",
        actorId: "aria_bow_rev11",
        actionPreset: "bow_greet",
        emotion: "warm_smile",
      },
    });
    assert.equal(bowTake.status, 200, JSON.stringify(bowTake.json));
    assert.equal(bowTake.json.take.verified, true);
    assert.equal(bowTake.json.take.actionPreset, "bow_greet");

    const highReach = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "rehearse",
        scope: "live",
        actorId: "aria_high_rev11",
        actionPreset: "reach_overhead",
        emotion: "focused",
        endEmotion: "joy",
        withStageProp: true,
      },
    });
    assert.equal(highReach.status, 200, JSON.stringify(highReach.json));
    assert.equal(highReach.json.take.verified, true);
    assert.equal(highReach.json.take.checks.hand_prop_clearance_passed, true);
    assert.ok(highReach.json.take.checks.min_hand_prop_clearance_mm >= 4.0);
    assert.ok(highReach.json.take.checks.min_hand_orb_clearance_mm <= 24.0);
    assert.equal(highReach.json.take.checks.body.scapulohumeral_tested, true);
    assert.equal(highReach.json.take.checks.body.scapulohumeral_ratio_verified, true);

    // Export explicitly to Projects workspace:
    // MUST write measured GLB geometry counts, separate character_report.json, NO fabricated verify_geo.json!
    const saved = await invokeHandler(handler, {
      method: "POST",
      body: { action: "save_to_project", takeId: reh.json.take.takeId, title: "Aria Stair Climb" },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    assert.equal(refreshed, true);
    const savedDir = path.join(liveDir, saved.json.projectId);
    const savedGlbPath = path.join(savedDir, "actor.glb");
    assert.ok(fs.existsSync(savedGlbPath));
    assert.equal(
      fs.existsSync(path.join(savedDir, "verify_geo.json")),
      false,
      "MUST NOT fabricate verify_geo.json without an actual geometry QA pass!",
    );
    const observedSolo = independentGlbAudit(savedGlbPath);
    const savedMeta = JSON.parse(fs.readFileSync(path.join(savedDir, "bluedraft.meta.json"), "utf8"));
    const savedCharRep = JSON.parse(fs.readFileSync(path.join(savedDir, "character_report.json"), "utf8"));
    assert.equal(savedMeta.displayName, "Aria Stair Climb");
    assert.equal(savedMeta.geo_verified, null, "untested static mesh geometry must stay null/unknown");
    assert.equal(savedMeta.motion_verified, true);
    assert.equal(savedMeta.glb_sha256, reh.json.take.glbSha256);
    assert.deepEqual(savedCharRep.measured_geometry.meshes, observedSolo.meshes);
    assert.deepEqual(savedCharRep.measured_geometry.primitives, observedSolo.primitives);
    assert.deepEqual(savedCharRep.measured_geometry.mesh_nodes, observedSolo.mesh_nodes);
    assert.deepEqual(savedCharRep.measured_geometry.unique_triangles, observedSolo.unique_triangles);
    assert.deepEqual(savedCharRep.measured_geometry.instanced_triangles, observedSolo.instanced_triangles);
    assert.equal(savedMeta.stats.meshes, observedSolo.meshes);
    assert.equal(savedMeta.stats.unique_triangles, observedSolo.unique_triangles);
    assert.equal(savedMeta.stats.instanced_triangles, observedSolo.instanced_triangles);
    assert.equal(savedCharRep.geometry_verification.status, "unknown");
    assert.equal(savedCharRep.geometry_verification.tested, false);

    // STALE / CONTRADICTORY EVIDENCE NEGATIVE CONTROLS ON SOLO TAKE (Codex c12 staler10 matrix, incl. cold reboot!):
    const rehDir = path.join(studioRoot, reh.json.take.takeId);
    const origSoloMeta = fs.readFileSync(path.join(rehDir, "meta.json"));
    const origSoloRep = fs.readFileSync(path.join(rehDir, "report.json"));
    const origSoloGlb = fs.readFileSync(path.join(rehDir, "actor.glb"));
    const assertSoloRejected = async (label) => {
      const g = await invokeHandler(handler, {
        method: "GET",
        query: `take=${encodeURIComponent(reh.json.take.takeId)}&file=actor.glb`,
      });
      assert.equal(g.status, 409, `${label}: GET must return 409 (got ${g.status})`);
      const before = fs.readdirSync(liveDir).length;
      const s = await invokeHandler(handler, {
        method: "POST",
        body: { action: "save_to_project", takeId: reh.json.take.takeId, title: `Bad ${label}` },
      });
      assert.equal(s.status, 409, `${label}: save_to_project must return 409 (got ${s.status})`);
      assert.equal(fs.readdirSync(liveDir).length, before, `${label}: must create zero project dirs`);
      const cold = createCharacterStudio({ brain, bin: liveBin, liveDir, studioRoot });
      const listed = (await invokeHandler(cold, { method: "GET" })).json.takes.find(
        (x) => x.takeId === reh.json.take.takeId,
      );
      assert.equal(listed.verified, false, `${label}: cold list verified must be false`);
      assert.equal(listed.integrityOk, false, `${label}: cold list integrityOk must be false`);
      assert.equal(listed.checks, null, `${label}: stale take must strip checks telemetry`);
      assert.equal(listed.counts, null, `${label}: stale take must strip counts telemetry`);
      assert.equal(listed.brainReceipts, null, `${label}: stale take must strip brainReceipts`);
      assert.equal(listed.emotion, "", `${label}: stale take must sanitize emotion string`);
    };
    const restoreSolo = () => {
      fs.writeFileSync(path.join(rehDir, "meta.json"), origSoloMeta);
      fs.writeFileSync(path.join(rehDir, "report.json"), origSoloRep);
      fs.writeFileSync(path.join(rehDir, "actor.glb"), origSoloGlb);
    };

    // a) Report edited to status=failed / checks.passed=false
    const badSoloRep = JSON.parse(origSoloRep.toString("utf8"));
    badSoloRep.status = "failed";
    badSoloRep.checks.passed = false;
    fs.writeFileSync(path.join(rehDir, "report.json"), JSON.stringify(badSoloRep, null, 2));
    await assertSoloRejected("solo-report-failed");
    restoreSolo();

    // b) Meta checks.passed=false while verified=true (contradiction)
    const badSoloMeta = JSON.parse(origSoloMeta.toString("utf8"));
    badSoloMeta.checks.passed = false;
    fs.writeFileSync(path.join(rehDir, "meta.json"), JSON.stringify(badSoloMeta, null, 2));
    await assertSoloRejected("solo-meta-failed");
    restoreSolo();

    // c) Missing glbBytes in meta
    const noBytesSoloMeta = JSON.parse(origSoloMeta.toString("utf8"));
    delete noBytesSoloMeta.glbBytes;
    fs.writeFileSync(path.join(rehDir, "meta.json"), JSON.stringify(noBytesSoloMeta, null, 2));
    await assertSoloRejected("solo-missing-glbBytes");
    restoreSolo();

    // d) Legacy unbound record (missing reportSha256)
    const legacySoloMeta = JSON.parse(origSoloMeta.toString("utf8"));
    delete legacySoloMeta.reportSha256;
    fs.writeFileSync(path.join(rehDir, "meta.json"), JSON.stringify(legacySoloMeta, null, 2));
    await assertSoloRejected("solo-legacy-unbound");
    restoreSolo();

    // e) Swapped valid GLB
    const crouchGlbPath = path.join(studioRoot, crouch.json.take.takeId, "actor.glb");
    fs.copyFileSync(crouchGlbPath, path.join(rehDir, "actor.glb"));
    await assertSoloRejected("solo-swapped-glb");

    // f) Malformed partial meta.json with spoofed takeId and missing emotion/glbSha256 must sanitize cleanly
    const malDir = path.join(studioRoot, "malformed_01");
    fs.mkdirSync(malDir, { recursive: true });
    fs.writeFileSync(path.join(malDir, "meta.json"), JSON.stringify({ takeId: "spoofed_other", checks: { passed: true } }));
    const malList = await invokeHandler(handler, { method: "GET" });
    const malRow = malList.json.takes.find((x) => x.takeId === "malformed_01");
    assert.ok(malRow, "malformed take should be listed under its real folder name, not spoofed takeId");
    assert.equal(malRow.integrityOk, false);
    assert.equal(malRow.verified, false);
    assert.equal(malRow.emotion, "");
    assert.equal(malRow.glbSha256, "");
    assert.equal(malRow.checks, null);
    assert.equal(malRow.counts, null);
    fs.rmSync(malDir, { recursive: true, force: true });

    // Two-person social dialogue composition (Argyle-Cook gaze + merged dual-actor glTF 2.0 + 5 cinema shots)
    // Explicitly test custom expressions, separation, low lux, AND withPonytail: false persistence across cold restart!
    const dlg = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "rehearse_dialogue",
        fps: 24,
        withPonytail: false,
        separation_m: 1.73,
        ambient_lux: 15,
        ariaEmotion: "surprise",
        marcusEmotion: "skeptical",
        ariaWardrobe: "crimson",
        ariaHairstyle: "bob",
        marcusWardrobe: "charcoal",
        marcusHairstyle: "side_part",
        marcusGlasses: true,
        ariaLine: "Did you see that little light move?",
        marcusLine: "Wait. I think it just waved at us.",
        ariaReply: "Let us record that take right now.",
      },
    });
    if (dlg.status === 200) {
      assert.equal(dlg.json.ok, true);
      assert.equal(dlg.json.take.mode, "dialogue");
      assert.equal(dlg.json.take.verified, true);
      assert.equal(dlg.json.take.counts.actors, 2);
      assert.equal(dlg.json.take.counts.bones, 52);
      assert.equal(dlg.json.take.counts.ponytail_segments, 0);
      assert.equal(dlg.json.take.withPonytail, false);
      assert.equal(dlg.json.take.ariaEmotion, "surprise");
      assert.equal(dlg.json.take.marcusEmotion, "skeptical");
      assert.equal(dlg.json.take.ariaWardrobe, "crimson");
      assert.equal(dlg.json.take.ariaHairstyle, "bob");
      assert.equal(dlg.json.take.marcusWardrobe, "charcoal");
      assert.equal(dlg.json.take.marcusHairstyle, "side_part");
      assert.equal(dlg.json.take.separation_m, 1.73);
      assert.equal(dlg.json.take.ambient_lux, 15);
      assert.equal(dlg.json.take.ariaLine, "Did you see that little light move?");
      assert.equal(dlg.json.take.marcusLine, "Wait. I think it just waved at us.");
      assert.equal(dlg.json.take.ariaReply, "Let us record that take right now.");
      assert.ok(dlg.json.take.counts.animation_channels >= 130);
      // 180-degree rule: ALL 5 dialogue camera shots must stay on the same (+X) side of the actor axis!
      for (const shotKey of ["two_shot", "ots_aria", "ots_marcus", "close_up_aria", "close_up_marcus"]) {
        const cam = dlg.json.take.cameraShots[shotKey];
        assert.ok(cam, `missing dialogue shot ${shotKey}`);
        assert.ok(cam.eye[0] > 0.10, `180-deg violation on ${shotKey}: eye.x=${cam.eye[0]}`);
      }
      // Verify cold-restart reload preserves every custom dialogue field including withPonytail=false, cast styles & 3rd turn!
      const freshHandler = createCharacterStudio({ brain, bin: liveBin, liveDir, studioRoot });
      const reloaded = await invokeHandler(freshHandler, { method: "GET" });
      const restored = reloaded.json.takes.find((x) => x.takeId === dlg.json.take.takeId);
      assert.ok(restored, "dialogue take must survive cold restart");
      assert.equal(restored.ariaEmotion, "surprise");
      assert.equal(restored.marcusEmotion, "skeptical");
      assert.equal(restored.ariaWardrobe, "crimson");
      assert.equal(restored.ariaHairstyle, "bob");
      assert.equal(restored.marcusWardrobe, "charcoal");
      assert.equal(restored.marcusHairstyle, "side_part");
      assert.equal(restored.marcusGlasses, true);
      assert.equal(restored.ariaGlasses, false);
      assert.equal(restored.separation_m, 1.73);
      assert.equal(restored.ambient_lux, 15);
      assert.equal(restored.withPonytail, false);
      assert.equal(restored.ariaLine, "Did you see that little light move?");
      assert.equal(restored.marcusLine, "Wait. I think it just waved at us.");
      assert.equal(restored.ariaReply, "Let us record that take right now.");
      assert.ok(dlg.json.take.cameraShots.ots_aria);
      assert.ok(dlg.json.take.cameraShots.ots_marcus);
      assert.ok(Array.isArray(dlg.json.take.schedule) && dlg.json.take.schedule.length === 3);
      const dlgGlb = await invokeHandler(handler, {
        method: "GET",
        query: `take=${encodeURIComponent(dlg.json.take.takeId)}&file=actor.glb`,
      });
      assert.equal(dlgGlb.status, 200);
      assert.equal(dlgGlb.body.subarray(0, 4).toString("ascii"), "glTF");

      // Save dialogue take to Projects and verify exact measured dual-actor GLB counts + NO fabricated verify_geo.json!
      const savedDlg = await invokeHandler(handler, {
        method: "POST",
        body: { action: "save_to_project", takeId: dlg.json.take.takeId, title: "Aria Marcus Dialogue" },
      });
      assert.equal(savedDlg.status, 200, JSON.stringify(savedDlg.json));
      const dlgDir = path.join(liveDir, savedDlg.json.projectId);
      assert.equal(fs.existsSync(path.join(dlgDir, "verify_geo.json")), false);
      const observedDlg = independentGlbAudit(path.join(dlgDir, "actor.glb"));
      const dlgRep = JSON.parse(fs.readFileSync(path.join(dlgDir, "character_report.json"), "utf8"));
      const dlgMeta = JSON.parse(fs.readFileSync(path.join(dlgDir, "bluedraft.meta.json"), "utf8"));
      assert.equal(dlgRep.measured_geometry.meshes, observedDlg.meshes);
      assert.equal(dlgRep.measured_geometry.primitives, observedDlg.primitives);
      assert.equal(dlgRep.measured_geometry.mesh_nodes, observedDlg.mesh_nodes);
      assert.equal(dlgRep.measured_geometry.unique_triangles, observedDlg.unique_triangles);
      assert.equal(dlgRep.measured_geometry.instanced_triangles, observedDlg.instanced_triangles);
      assert.equal(dlgMeta.geo_verified, null);

      // STALE / CONTRADICTORY EVIDENCE NEGATIVE CONTROLS ON DIALOGUE TAKE (Codex c12 staler10 matrix, incl. cold reboot!)
      const dlgTakeDir = path.join(studioRoot, dlg.json.take.takeId);
      const origDlgMeta = fs.readFileSync(path.join(dlgTakeDir, "meta.json"));
      const origDlgSoc = fs.readFileSync(path.join(dlgTakeDir, "social.json"));
      const origDlgGlb = fs.readFileSync(path.join(dlgTakeDir, "actor.glb"));
      const assertDlgRejected = async (label) => {
        const g = await invokeHandler(handler, {
          method: "GET",
          query: `take=${encodeURIComponent(dlg.json.take.takeId)}&file=actor.glb`,
        });
        assert.equal(g.status, 409, `${label}: GET must return 409 (got ${g.status})`);
        const before = fs.readdirSync(liveDir).length;
        const s = await invokeHandler(handler, {
          method: "POST",
          body: { action: "save_to_project", takeId: dlg.json.take.takeId, title: `Bad ${label}` },
        });
        assert.equal(s.status, 409, `${label}: save_to_project must return 409 (got ${s.status})`);
        assert.equal(fs.readdirSync(liveDir).length, before, `${label}: must emit zero project dirs`);
        const cold = createCharacterStudio({ brain, bin: liveBin, liveDir, studioRoot });
        const listed = (await invokeHandler(cold, { method: "GET" })).json.takes.find(
          (x) => x.takeId === dlg.json.take.takeId,
        );
        assert.equal(listed.verified, false, `${label}: cold list verified must be false`);
        assert.equal(listed.integrityOk, false, `${label}: cold list integrityOk must be false`);
      };
      const restoreDlg = () => {
        fs.writeFileSync(path.join(dlgTakeDir, "meta.json"), origDlgMeta);
        fs.writeFileSync(path.join(dlgTakeDir, "social.json"), origDlgSoc);
        fs.writeFileSync(path.join(dlgTakeDir, "actor.glb"), origDlgGlb);
      };

      // a) Empty `{}` social.json (`report-no-bindings`)
      fs.writeFileSync(path.join(dlgTakeDir, "social.json"), "{}");
      await assertDlgRejected("dialogue-empty-social");
      restoreDlg();

      // b) Mutated social.json with failed checks
      const badSoc = JSON.parse(origDlgSoc.toString("utf8"));
      badSoc.status = "failed";
      badSoc.checks.passed = false;
      fs.writeFileSync(path.join(dlgTakeDir, "social.json"), JSON.stringify(badSoc, null, 2));
      await assertDlgRejected("dialogue-report-failed");
      restoreDlg();

      // c) Contradictory meta.checks.passed=false while verified=true
      const badDlgMeta = JSON.parse(origDlgMeta.toString("utf8"));
      badDlgMeta.checks.passed = false;
      fs.writeFileSync(path.join(dlgTakeDir, "meta.json"), JSON.stringify(badDlgMeta, null, 2));
      await assertDlgRejected("dialogue-meta-failed");
      restoreDlg();

      // d) Missing glbBytes in meta
      const noBytesDlgMeta = JSON.parse(origDlgMeta.toString("utf8"));
      delete noBytesDlgMeta.glbBytes;
      fs.writeFileSync(path.join(dlgTakeDir, "meta.json"), JSON.stringify(noBytesDlgMeta, null, 2));
      await assertDlgRejected("dialogue-missing-glbBytes");
      restoreDlg();

      // e) Legacy unbound dialogue take (missing socialSha256)
      const legacyDlgMeta = JSON.parse(origDlgMeta.toString("utf8"));
      delete legacyDlgMeta.socialSha256;
      fs.writeFileSync(path.join(dlgTakeDir, "meta.json"), JSON.stringify(legacyDlgMeta, null, 2));
      await assertDlgRejected("dialogue-legacy-unbound");
      restoreDlg();

      // f) Swapped GLB
      const dlgTakeGlb = path.join(dlgTakeDir, "actor.glb");
      fs.copyFileSync(crouchGlbPath, dlgTakeGlb);
      await assertDlgRejected("dialogue-swapped-glb");

      // g) Missing GLB
      fs.unlinkSync(dlgTakeGlb);
      await assertDlgRejected("dialogue-missing-glb");
    } else if (process.env.BLUEDRAFT_PHASE4_BIN) {
      assert.fail(`rehearse_dialogue failed on explicit Rev5 CLI: ${JSON.stringify(dlg.json)}`);
    }
  } finally {
    brain.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Rev14 fixed-world contact IK, acting beats (shrug/startle), and Codex c13 unified take+project integrity controls", async (t) => {
  const liveBin =
    process.env.BLUEDRAFT_PHASE4_BIN ||
    "/private/tmp/bd-wave6a-1221/peer-target/debug/bluedraft";
  if (!fs.existsSync(liveBin)) {
    t.skip("Phase 4 bluedraft binary not available in isolated target");
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-char-rev14-"));
  const brain = new DesignBrain(path.join(tmpDir, "brain"));
  const liveDir = path.join(tmpDir, "live-projects");
  const studioRoot = path.join(tmpDir, "char-takes");
  const handler = createCharacterStudio({ brain, bin: liveBin, liveDir, studioRoot });

  try {
    // 1. Fixed-world contact IK keeps target immutable (0 mm shift) and achieves crisp near-contact at 120 Hz!
    const fixedIk = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "rehearse",
        scope: "rev14",
        actorId: "aria_fixed_ik",
        bodyPreset: "athletic",
        stature_m: 1.72,
        actionPreset: "walk_reach",
        propMode: "fixed_ik",
        emotion: "warm_smile",
        endEmotion: "focused",
        allowStyleMemory: false,
      },
    });
    assert.equal(fixedIk.status, 200, JSON.stringify(fixedIk.json));
    const tIk = fixedIk.json.take;
    assert.equal(tIk.verified, true);
    assert.equal(tIk.propMode, "fixed_ik");
    assert.equal(tIk.withStageProp, true);
    assert.equal(tIk.checks.prop_placement_mode, "fixed_world_near_reach");
    assert.equal(tIk.checks.prop_target_shift_mm, 0);
    assert.equal(tIk.checks.hand_prop_clearance_passed, true);
    assert.ok(tIk.checks.min_hand_prop_clearance_mm >= 5.0, `clearance=${tIk.checks.min_hand_prop_clearance_mm}`);
    assert.ok(tIk.checks.min_hand_orb_clearance_mm <= 20.0, `orbGap=${tIk.checks.min_hand_orb_clearance_mm}`);
    assert.ok(typeof tIk.checks.solved_contact_backoff_m === "number" && tIk.checks.solved_contact_backoff_m > 0.04);
    assert.equal(tIk.checks.body.passed, true);

    // 2. New expressive acting beats: shrug_question & startle_recoil
    for (const act of ["shrug_question", "startle_recoil"]) {
      const r = await invokeHandler(handler, {
        method: "POST",
        body: {
          action: "rehearse",
          scope: "rev14",
          actorId: `aria_${act}`,
          bodyPreset: "adult_average",
          stature_m: 1.70,
          actionPreset: act,
          emotion: act === "shrug_question" ? "skeptical" : "surprise",
          allowStyleMemory: false,
        },
      });
      assert.equal(r.status, 200, `${act}: ${JSON.stringify(r.json)}`);
      assert.equal(r.json.take.verified, true);
      assert.equal(r.json.take.checks.body.passed, true);
      assert.equal(r.json.take.checks.body.max_stance_foot_slip_mm, 0);
    }

    // 3. Auto-fitted preview take -> save to Projects -> test BOTH take-level AND project-level Codex c13 tampering!
    const autoTakeRes = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "rehearse",
        scope: "rev14",
        actorId: "aria_auto_prop",
        bodyPreset: "athletic",
        stature_m: 1.72,
        actionPreset: "walk_reach",
        propMode: "auto",
        emotion: "warm_smile",
        allowStyleMemory: false,
      },
    });
    assert.equal(autoTakeRes.status, 200, JSON.stringify(autoTakeRes.json));
    const tAuto = autoTakeRes.json.take;
    assert.equal(tAuto.checks.prop_placement_mode, "auto_fitted_preview");
    assert.ok(tAuto.checks.prop_target_shift_mm > 50, `expected shift > 50 mm, got ${tAuto.checks.prop_target_shift_mm}`);

    const saved = await invokeHandler(handler, {
      method: "POST",
      body: { action: "save_to_project", takeId: tAuto.takeId, title: "Aria Prop Project" },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    const origProjDir = path.join(liveDir, saved.json.projectId);
    assert.equal(fs.existsSync(path.join(origProjDir, "native_report.json")), true);

    // 3A. Take-level c13 tamper matrix (changing mutable meta fields while report.json stays unchanged, or omitting prop flag!)
    const takeDir = path.join(studioRoot, tAuto.takeId);
    const origMetaBuf = fs.readFileSync(path.join(takeDir, "meta.json"));
    const origRepBuf = fs.readFileSync(path.join(takeDir, "report.json"));
    const assertTakeBlocked = async (label) => {
      const cold = createCharacterStudio({ brain, bin: liveBin, liveDir, studioRoot });
      const listed = (await invokeHandler(cold, { method: "GET" })).json.takes.find((x) => x.takeId === tAuto.takeId);
      assert.equal(listed.integrityOk, false, `${label}: cold list integrityOk must be false`);
      assert.equal(listed.verified, false, `${label}: cold list verified must be false`);
      const g = await invokeHandler(cold, {
        method: "GET",
        query: `take=${encodeURIComponent(tAuto.takeId)}&file=actor.glb`,
      });
      assert.equal(g.status, 409, `${label}: GET must return 409`);
      const before = fs.readdirSync(liveDir).length;
      const sv = await invokeHandler(cold, {
        method: "POST",
        body: { action: "save_to_project", takeId: tAuto.takeId, title: `Bad ${label}` },
      });
      assert.equal(sv.status, 409, `${label}: save_to_project must return 409`);
      assert.equal(fs.readdirSync(liveDir).length, before, `${label}: must create zero project dirs`);
    };
    const restoreTake = () => {
      fs.writeFileSync(path.join(takeDir, "meta.json"), origMetaBuf);
      fs.writeFileSync(path.join(takeDir, "report.json"), origRepBuf);
    };

    // Case c13-1: meta.checks.min_hand_orb_clearance_mm = -12 (unchanged report.json)
    const mNeg = JSON.parse(origMetaBuf.toString("utf8"));
    mNeg.checks.min_hand_orb_clearance_mm = -12;
    fs.writeFileSync(path.join(takeDir, "meta.json"), JSON.stringify(mNeg, null, 2));
    await assertTakeBlocked("meta-negative-orb-clearance");
    restoreTake();

    // Case c13-2: meta.checks.prop_placement_mode changed auto_fitted_preview -> fixed_world_target
    const mMode = JSON.parse(origMetaBuf.toString("utf8"));
    mMode.checks.prop_placement_mode = "fixed_world_target";
    fs.writeFileSync(path.join(takeDir, "meta.json"), JSON.stringify(mMode, null, 2));
    await assertTakeBlocked("meta-prop-mode-spoof");
    restoreTake();

    // Case c13-3: missing hand_prop_clearance_passed on a prop take (even if BOTH report.json + reportSha256 + meta.json drop it!)
    const rNoProp = JSON.parse(origRepBuf.toString("utf8"));
    delete rNoProp.checks.hand_prop_clearance_passed;
    const rNoPropText = JSON.stringify(rNoProp, null, 2);
    const mNoProp = JSON.parse(origMetaBuf.toString("utf8"));
    delete mNoProp.checks.hand_prop_clearance_passed;
    mNoProp.reportSha256 = sha256Buffer(Buffer.from(rNoPropText, "utf8"));
    fs.writeFileSync(path.join(takeDir, "report.json"), rNoPropText);
    fs.writeFileSync(path.join(takeDir, "meta.json"), JSON.stringify(mNoProp, null, 2));
    await assertTakeBlocked("missing-prop-flag-on-prop-take");
    restoreTake();

    // 3B. Project-boundary c13 independent controls on disposable copies!
    const evalProjectDir = (pDir) => {
      const glbFull = path.join(pDir, "actor.glb");
      const glbBuf = fs.readFileSync(glbFull);
      return verifyProjectCharacterReport({
        dir: pDir,
        primaryGlbFull: glbFull,
        primaryGlbSha256: sha256Buffer(glbBuf),
        primaryGlbSize: glbBuf.length,
      });
    };

    const cleanVerdict = evalProjectDir(origProjDir);
    assert.equal(cleanVerdict.integrity_mismatch, false);
    assert.equal(cleanVerdict.motion_verification.passed, true);

    const makeCopy = (name, mutate) => {
      const dst = path.join(tmpDir, `proj-copy-${name}`);
      fs.cpSync(origProjDir, dst, { recursive: true });
      mutate(dst);
      return evalProjectDir(dst);
    };

    // Case c13-P1: mutate ONLY motion_verification.checks.coupled_hands_passed = false
    const pHands = makeCopy("hands-false", (d) => {
      const p = path.join(d, "character_report.json");
      const j = JSON.parse(fs.readFileSync(p, "utf8"));
      j.motion_verification.checks.coupled_hands_passed = false;
      fs.writeFileSync(p, JSON.stringify(j, null, 2));
    });
    assert.equal(pHands.integrity_mismatch, true);
    assert.equal(pHands.motion_verification.passed, false);

    // Case c13-P2: mutate ONLY motion_verification.checks.body_checks_passed = false
    const pBody = makeCopy("body-false", (d) => {
      const p = path.join(d, "character_report.json");
      const j = JSON.parse(fs.readFileSync(p, "utf8"));
      j.motion_verification.checks.body_checks_passed = false;
      fs.writeFileSync(p, JSON.stringify(j, null, 2));
    });
    assert.equal(pBody.integrity_mismatch, true);
    assert.equal(pBody.motion_verification.passed, false);

    // Case c13-P3: delete bound native_report.json
    const pMissingNative = makeCopy("missing-native", (d) => {
      fs.unlinkSync(path.join(d, "native_report.json"));
    });
    assert.equal(pMissingNative.integrity_mismatch, true);
    assert.equal(pMissingNative.motion_verification.passed, false);

    // Case c13-P4..P7: Legacy/unbound project copies (no report SHA binding) STILL reject false/missing checks!
    const makeUnboundCopy = (name, mutateReport) =>
      makeCopy(`unbound-${name}`, (d) => {
        const metaP = path.join(d, "bluedraft.meta.json");
        const metaJ = JSON.parse(fs.readFileSync(metaP, "utf8"));
        delete metaJ.character_report_sha256;
        delete metaJ.native_report_sha256;
        fs.writeFileSync(metaP, JSON.stringify(metaJ, null, 2));
        fs.rmSync(path.join(d, "native_report.json"), { force: true });
        const repP = path.join(d, "character_report.json");
        const repJ = JSON.parse(fs.readFileSync(repP, "utf8"));
        delete repJ.native_report_sha256;
        mutateReport(repJ);
        fs.writeFileSync(repP, JSON.stringify(repJ, null, 2));
      });

    const uHands = makeUnboundCopy("hands", (j) => {
      j.motion_verification.checks.coupled_hands_passed = false;
    });
    assert.equal(uHands.motion_verification.passed, false);
    assert.equal(uHands.motion_verification.check_failure_reason, "check_failed:coupled_hands_passed");

    const uBody = makeUnboundCopy("body", (j) => {
      j.motion_verification.checks.body_checks_passed = false;
    });
    assert.equal(uBody.motion_verification.passed, false);
    assert.equal(uBody.motion_verification.check_failure_reason, "check_failed:body_checks_passed");

    const uNoProp = makeUnboundCopy("noprop", (j) => {
      delete j.motion_verification.checks.hand_prop_clearance_passed;
    });
    assert.equal(uNoProp.motion_verification.passed, false);
    assert.equal(uNoProp.motion_verification.check_failure_reason, "missing_or_failed_prop_clearance");

    const uNegOrb = makeUnboundCopy("negorb", (j) => {
      j.motion_verification.checks.min_hand_orb_clearance_mm = -12;
    });
    assert.equal(uNegOrb.motion_verification.passed, false);
    assert.equal(uNegOrb.motion_verification.check_failure_reason, "invalid_hand_orb_clearance_mm");

    const uModeContradict = makeUnboundCopy("mode-contradict", (j) => {
      j.motion_verification.checks.prop_placement_mode = "fixed_world_target";
    });
    assert.equal(uModeContradict.motion_verification.passed, false);
    assert.equal(uModeContradict.motion_verification.check_failure_reason, "fixed_prop_mode_shift_contradiction");

    // Case c13-P8: Corrupt bluedraft.meta.json + forged character_report.json MUST fail closed (Auditor P1-1)!
    const pCorruptMeta = makeCopy("corrupt-meta", (d) => {
      fs.writeFileSync(path.join(d, "bluedraft.meta.json"), "{corrupt");
      const repP = path.join(d, "character_report.json");
      const repJ = JSON.parse(fs.readFileSync(repP, "utf8"));
      delete repJ.native_report_sha256;
      repJ.motion_verification.checks.prop_placement_mode = "fixed_world_contact_ik";
      repJ.motion_verification.checks.prop_target_shift_mm = 0;
      fs.writeFileSync(repP, JSON.stringify(repJ, null, 2));
    });
    assert.equal(pCorruptMeta.integrity_mismatch, true);
    assert.equal(pCorruptMeta.motion_verification.passed, false);

    // Case c13-P9: Empty native_report_sha256: "" in bluedraft.meta.json MUST fail closed (Auditor P1-1)!
    const pEmptyNativeSha = makeCopy("empty-native-sha", (d) => {
      const metaP = path.join(d, "bluedraft.meta.json");
      const metaJ = JSON.parse(fs.readFileSync(metaP, "utf8"));
      metaJ.native_report_sha256 = "";
      fs.writeFileSync(metaP, JSON.stringify(metaJ, null, 2));
    });
    assert.equal(pEmptyNativeSha.integrity_mismatch, true);
    assert.equal(pEmptyNativeSha.motion_verification.passed, false);

    // Case c13-P10: Symlinked character_report.json on legacy/unbound copy MUST fail closed (Auditor P1-2)!
    const outsideRep = path.join(tmpDir, "outside_char_report.json");
    fs.copyFileSync(path.join(origProjDir, "character_report.json"), outsideRep);
    const pSymlinkRep = makeCopy("symlink-report", (d) => {
      fs.rmSync(path.join(d, "bluedraft.meta.json"), { force: true });
      fs.rmSync(path.join(d, "native_report.json"), { force: true });
      fs.rmSync(path.join(d, "character_report.json"), { force: true });
      fs.symlinkSync(outsideRep, path.join(d, "character_report.json"));
    });
    assert.equal(pSymlinkRep.integrity_mismatch, true);
    assert.equal(pSymlinkRep.motion_verification.passed, false);

    // Case c13-P11: Missing or corrupt character_report.json MUST return structured mismatch instead of null (Auditor P1-3)!
    const pMissingRep = makeCopy("missing-report", (d) => {
      fs.unlinkSync(path.join(d, "character_report.json"));
    });
    assert.ok(pMissingRep, "missing character_report.json must return structured mismatch object, not null");
    assert.equal(pMissingRep.integrity_mismatch, true);
    assert.equal(pMissingRep.motion_verification.passed, false);

    const pCorruptRep = makeCopy("corrupt-report", (d) => {
      fs.writeFileSync(path.join(d, "character_report.json"), "{broken json");
    });
    assert.ok(pCorruptRep, "corrupt character_report.json must return structured mismatch object, not null");
    assert.equal(pCorruptRep.integrity_mismatch, true);
    assert.equal(pCorruptRep.motion_verification.passed, false);

    // 4. Rev15 cast diversity palettes (skin/hair/eye) + new expressive beats (present_showcase, nod_agree, shake_disagree)
    const rev15Single = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "rehearse",
        scope: "rev15",
        actorId: "aria_showcase",
        bodyPreset: "athletic",
        stature_m: 1.72,
        actionPreset: "present_showcase",
        skinTone: "rich_bronze",
        hairColor: "silver",
        eyeColor: "amber",
        emotion: "warm_smile",
        allowStyleMemory: false,
      },
    });
    assert.equal(rev15Single.status, 200, JSON.stringify(rev15Single.json));
    assert.equal(rev15Single.json.take.verified, true);
    assert.equal(rev15Single.json.take.skinTone, "rich_bronze");
    assert.equal(rev15Single.json.take.hairColor, "silver");
    assert.equal(rev15Single.json.take.eyeColor, "amber");
    assert.equal(rev15Single.json.take.checks.hand_self_overlap_passed, true);

    const rev15Dlg = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "rehearse_dialogue",
        ariaSkinTone: "warm_olive",
        ariaHairColor: "auburn",
        marcusSkinTone: "deep_espresso",
        marcusHairColor: "raven",
        ariaLine: "Let us verify our expressive dialogue scene.",
        marcusLine: "Looks crisp, balanced, and alive on every turn.",
      },
    });
    assert.equal(rev15Dlg.status, 200, JSON.stringify(rev15Dlg.json));
    assert.equal(rev15Dlg.json.take.verified, true);
    assert.equal(rev15Dlg.json.take.ariaSkinTone, "warm_olive");
    assert.equal(rev15Dlg.json.take.marcusSkinTone, "deep_espresso");
    assert.ok(rev15Dlg.json.take.checks.actors.every((a) => a.hand_self_overlap_passed === true && a.hand_self_overlap_audit_samples >= 1));

    // 5. Codex c14 migration blocker regression: genuine unedited legacy Rev13 takes & projects
    //    (intact SHA-256 & matching report/meta, simply predating 60 Hz hand_self_overlap_* fields!)
    //    MUST stay playable (GET 200), NEVER certify as verified (needsRecheck: true, verified: false),
    //    and MUST block save_to_project (HTTP 409 needs_recheck, zero project dirs created)!
    const stripHandOverlapFields = (obj) => {
      delete obj.hand_self_overlap_passed;
      delete obj.hand_self_overlap_samples;
      delete obj.hand_self_overlap_audit_samples;
      delete obj.max_hand_self_overlap_mm;
      delete obj.worst_hand_self_overlap_pair;
    };
    const legacySingleDir = path.join(studioRoot, rev15Single.json.take.takeId);
    const lRep = JSON.parse(fs.readFileSync(path.join(legacySingleDir, "report.json"), "utf8"));
    stripHandOverlapFields(lRep.checks);
    const lRepText = JSON.stringify(lRep, null, 2);
    const lMeta = JSON.parse(fs.readFileSync(path.join(legacySingleDir, "meta.json"), "utf8"));
    stripHandOverlapFields(lMeta.checks);
    lMeta.reportSha256 = sha256Buffer(Buffer.from(lRepText, "utf8"));
    fs.writeFileSync(path.join(legacySingleDir, "report.json"), lRepText);
    fs.writeFileSync(path.join(legacySingleDir, "meta.json"), JSON.stringify(lMeta, null, 2));

    const coldC14 = createCharacterStudio({ brain, bin: liveBin, liveDir, studioRoot });
    const c14Row = (await invokeHandler(coldC14, { method: "GET" })).json.takes.find(
      (x) => x.takeId === rev15Single.json.take.takeId,
    );
    assert.equal(c14Row.integrityOk, true, "legacy intact take remains structurally intact");
    assert.equal(c14Row.verified, false, "legacy take predating 60 Hz hand audit MUST NOT be verified");
    assert.equal(c14Row.needsRecheck, true, "legacy take must surface needsRecheck: true");
    const c14Play = await invokeHandler(coldC14, {
      method: "GET",
      query: `take=${encodeURIComponent(rev15Single.json.take.takeId)}&file=actor.glb`,
    });
    assert.equal(c14Play.status, 200, "legacy intact take must remain playable");
    const beforeC14 = fs.readdirSync(liveDir).length;
    const c14Save = await invokeHandler(coldC14, {
      method: "POST",
      body: { action: "save_to_project", takeId: rev15Single.json.take.takeId, title: "Legacy Should Block" },
    });
    assert.equal(c14Save.status, 409);
    assert.equal(c14Save.json.reason, "needs_recheck");
    assert.equal(fs.readdirSync(liveDir).length, beforeC14);

    // Same c14 migration rule for genuine unedited legacy Rev13 saved projects!
    const pLegacyProj = makeCopy("legacy-rev13-project", (d) => {
      const natP = path.join(d, "native_report.json");
      const natJ = JSON.parse(fs.readFileSync(natP, "utf8"));
      stripHandOverlapFields(natJ.checks);
      const natText = JSON.stringify(natJ, null, 2);
      const natSha = sha256Buffer(Buffer.from(natText, "utf8"));
      fs.writeFileSync(natP, natText);

      const repP = path.join(d, "character_report.json");
      const repJ = JSON.parse(fs.readFileSync(repP, "utf8"));
      stripHandOverlapFields(repJ.motion_verification.checks);
      repJ.native_report_sha256 = natSha;
      const repText = JSON.stringify(repJ, null, 2);
      const repSha = sha256Buffer(Buffer.from(repText, "utf8"));
      fs.writeFileSync(repP, repText);

      const metaP = path.join(d, "bluedraft.meta.json");
      const metaJ = JSON.parse(fs.readFileSync(metaP, "utf8"));
      metaJ.character_report_sha256 = repSha;
      metaJ.native_report_sha256 = natSha;
      fs.writeFileSync(metaP, JSON.stringify(metaJ, null, 2));
    });
    assert.equal(pLegacyProj.integrity_mismatch, false, "intact legacy project is not corrupted");
    assert.equal(pLegacyProj.motion_verification.passed, false, "legacy project without 60 Hz hand audit MUST NOT pass");
    assert.equal(pLegacyProj.motion_verification.needs_recheck, true);

    // Same c14 migration rule for legacy dialogue takes (missing per-actor hand_self_overlap_*)!
    const legacyDlgDir = path.join(studioRoot, rev15Dlg.json.take.takeId);
    const lSoc = JSON.parse(fs.readFileSync(path.join(legacyDlgDir, "social.json"), "utf8"));
    for (const ac of lSoc._actor_checks) stripHandOverlapFields(ac);
    const lSocText = JSON.stringify(lSoc, null, 2);
    const lDlgMeta = JSON.parse(fs.readFileSync(path.join(legacyDlgDir, "meta.json"), "utf8"));
    for (const ac of lDlgMeta.checks.actors) stripHandOverlapFields(ac);
    lDlgMeta.socialSha256 = sha256Buffer(Buffer.from(lSocText, "utf8"));
    fs.writeFileSync(path.join(legacyDlgDir, "social.json"), lSocText);
    fs.writeFileSync(path.join(legacyDlgDir, "meta.json"), JSON.stringify(lDlgMeta, null, 2));

    const c14DlgRow = (await invokeHandler(coldC14, { method: "GET" })).json.takes.find(
      (x) => x.takeId === rev15Dlg.json.take.takeId,
    );
    assert.equal(c14DlgRow.integrityOk, true);
    assert.equal(c14DlgRow.verified, false);
    assert.equal(c14DlgRow.needsRecheck, true);
    const c14DlgSave = await invokeHandler(coldC14, {
      method: "POST",
      body: { action: "save_to_project", takeId: rev15Dlg.json.take.takeId, title: "Legacy Dialogue Block" },
    });
    assert.equal(c14DlgSave.status, 409);
    assert.equal(c14DlgSave.json.reason, "needs_recheck");

    // 6. Codex c14 overhead fixed-world near-reach regressions (`above` 1.72 m athletic auto & `senna` 1.90 m tall_slender tripod_pen)
    //    MUST actually reach <= 25 mm of the orb during active hold (NEVER pass at 108..122 mm!), with 0 mm prop shift!
    for (const cfg of [
      { actorId: "c14_above", bodyPreset: "athletic", stature_m: 1.72, handPose: "auto" },
      { actorId: "c14_senna", bodyPreset: "tall_slender", stature_m: 1.9, handPose: "tripod_pen", withGlasses: true, emotion: "surprise" },
    ]) {
      const ov = await invokeHandler(handler, {
        method: "POST",
        body: {
          action: "rehearse",
          scope: "rev15",
          actionPreset: "reach_overhead",
          withStageProp: true,
          propMode: "fixed_ik",
          allowStyleMemory: false,
          ...cfg,
        },
      });
      assert.equal(ov.status, 200, JSON.stringify(ov.json));
      assert.equal(ov.json.take.verified, true, JSON.stringify(ov.json.take.checks));
      assert.equal(ov.json.take.checks.prop_placement_mode, "fixed_world_near_reach");
      assert.equal(ov.json.take.checks.hand_orb_goal_passed, true);
      assert.ok(ov.json.take.checks.prop_target_shift_mm < 0.05);
      assert.ok(ov.json.take.checks.min_hand_prop_clearance_mm >= 4.0);
      assert.ok(
        ov.json.take.checks.min_hand_orb_hold_clearance_mm <= 25.0,
        `${cfg.actorId} hold orb gap must be <= 25 mm, got ${ov.json.take.checks.min_hand_orb_hold_clearance_mm}`,
      );
    }

    // 7. Codex c14 `changed-gesture` tampering: changing ONLY `handPose` in a take copy's meta.json
    //    (`power_cylinder` -> `peace_sign`) MUST fail integrity, strip verified, reject GET 409, and reject save_to_project 409!
    const cylTake = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "rehearse",
        scope: "rev15",
        actorId: "c14_cyl_gesture",
        actionPreset: "walk_reach",
        bodyPreset: "athletic",
        stature_m: 1.72,
        handPose: "power_cylinder",
        withStageProp: true,
        propMode: "auto",
        allowStyleMemory: false,
      },
    });
    assert.equal(cylTake.status, 200, JSON.stringify(cylTake.json));
    assert.equal(cylTake.json.take.verified, true);
    const spoofId = "c14_spoof_gesture_01";
    fs.cpSync(path.join(studioRoot, cylTake.json.take.takeId), path.join(studioRoot, spoofId), { recursive: true });
    const spoofMetaPath = path.join(studioRoot, spoofId, "meta.json");
    const spoofMeta = JSON.parse(fs.readFileSync(spoofMetaPath, "utf8"));
    spoofMeta.takeId = spoofId;
    spoofMeta.handPose = "peace_sign";
    fs.writeFileSync(spoofMetaPath, JSON.stringify(spoofMeta, null, 2));
    const spoofRow = (await invokeHandler(coldC14, { method: "GET" })).json.takes.find((x) => x.takeId === spoofId);
    assert.equal(spoofRow.integrityOk, false, "tampered handPose MUST fail integrity");
    assert.equal(spoofRow.verified, false);
    assert.equal(spoofRow.handPose, "");
    const spoofGet = await invokeHandler(coldC14, {
      method: "GET",
      query: `take=${encodeURIComponent(spoofId)}&file=actor.glb`,
    });
    assert.equal(spoofGet.status, 409);
    assert.equal(spoofGet.json.reason, "meta_descriptor_mismatch:handPose");
    const spoofSave = await invokeHandler(coldC14, {
      method: "POST",
      body: { action: "save_to_project", takeId: spoofId, title: "Spoof Gesture Should Block" },
    });
    assert.equal(spoofSave.status, 409);
    assert.equal(spoofSave.json.reason, "meta_descriptor_mismatch:handPose");

    // 7b. Rev15.2 strict descriptor deletion/mutation hardening (takes + dialogue + saved projects):
    //     Deleting handPose, changing actionPreset/terrainKind, mutating dialogue emotion/transcript,
    //     or deleting keys in saved dialogue projects MUST ALL fail closed!
    for (const [label, mutator, expectedReason] of [
      ["del-handPose", (m) => { delete m.handPose; }, "meta_descriptor_mismatch:handPose"],
      ["bad-actionPreset", (m) => { m.actionPreset = "nod_agree"; }, "meta_descriptor_mismatch:actionPreset"],
      ["bad-terrainKind", (m) => { m.terrainKind = "stairs"; }, "meta_descriptor_mismatch:terrainKind"],
      ["null-stature", (m) => { m.stature_m = null; }, "meta_descriptor_mismatch:stature_m"],
      ["arr-wardrobe", (m) => { m.wardrobe = ["studio"]; }, "meta_descriptor_mismatch:wardrobe"],
      ["bad-propMode", (m) => { m.propMode = "fixed_ik"; }, "meta_descriptor_mismatch:propMode"],
    ]) {
      const tid = `rev152_${label.toLowerCase().replace(/[^a-z0-9]/g, "_")}`;
      fs.cpSync(path.join(studioRoot, cylTake.json.take.takeId), path.join(studioRoot, tid), { recursive: true });
      const mp = path.join(studioRoot, tid, "meta.json");
      const mm = JSON.parse(fs.readFileSync(mp, "utf8"));
      mm.takeId = tid;
      mutator(mm);
      fs.writeFileSync(mp, JSON.stringify(mm, null, 2));
      const gr = await invokeHandler(coldC14, { method: "GET", query: `take=${encodeURIComponent(tid)}&file=actor.glb` });
      assert.equal(gr.status, 409, `${label} must fail closed, got ${gr.status}`);
      assert.equal(gr.json.reason, expectedReason, `${label} reason mismatch`);
    }

    // Dialogue take + saved dialogue project descriptor tampering (key deletion & unbound summary fields!)
    const freshDlg = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "rehearse_dialogue",
        ariaEmotion: "warm_smile",
        marcusEmotion: "joy",
        ariaLine: "Checking dialogue integrity.",
        marcusLine: "Every field is bound.",
      },
    });
    assert.equal(freshDlg.status, 200, JSON.stringify(freshDlg.json));
    assert.equal(freshDlg.json.take.verified, true);
    const dlgSpoofId = "rev152_dlg_spoof_01";
    fs.cpSync(path.join(studioRoot, freshDlg.json.take.takeId), path.join(studioRoot, dlgSpoofId), { recursive: true });
    const dsp = path.join(studioRoot, dlgSpoofId, "social.json");
    const dso = JSON.parse(fs.readFileSync(dsp, "utf8"));
    dso._bound_take_id = dlgSpoofId;
    const dsoText = JSON.stringify(dso, null, 2);
    fs.writeFileSync(dsp, dsoText);
    const dmp = path.join(studioRoot, dlgSpoofId, "meta.json");
    const dmm = JSON.parse(fs.readFileSync(dmp, "utf8"));
    dmm.takeId = dlgSpoofId;
    dmm.socialSha256 = sha256Buffer(Buffer.from(dsoText, "utf8"));
    dmm.emotion = "anger / fear";
    fs.writeFileSync(dmp, JSON.stringify(dmm, null, 2));
    const dlgSpoofGet = await invokeHandler(coldC14, {
      method: "GET",
      query: `take=${encodeURIComponent(dlgSpoofId)}&file=actor.glb`,
    });
    assert.equal(dlgSpoofGet.status, 409);
    assert.equal(dlgSpoofGet.json.reason, "meta_descriptor_mismatch:emotion");

    // Save verified dialogue to project, then verify descriptor tampering on saved dialogue project fails closed!
    const dlgProjSave = await invokeHandler(handler, {
      method: "POST",
      body: { action: "save_to_project", takeId: freshDlg.json.take.takeId, title: "Verified Dialogue Rev152" },
    });
    assert.equal(dlgProjSave.status, 200, JSON.stringify(dlgProjSave.json));
    const dlgProjDir = path.join(liveDir, dlgProjSave.json.projectId);
    const dlgProjGlb = path.join(dlgProjDir, "actor.glb");
    const dlgProjBuf = fs.readFileSync(dlgProjGlb);
    const dlgProjOk = verifyProjectCharacterReport({
      dir: dlgProjDir,
      primaryGlbFull: dlgProjGlb,
      primaryGlbSha256: sha256Buffer(dlgProjBuf),
      primaryGlbSize: dlgProjBuf.length,
    });
    assert.equal(dlgProjOk.integrity_mismatch, false);
    assert.equal(dlgProjOk.motion_verification.passed, true);

    const dlgTamperDir = path.join(tmpDir, "dlg-proj-tamper");
    fs.cpSync(dlgProjDir, dlgTamperDir, { recursive: true });
    const dtRepPath = path.join(dlgTamperDir, "character_report.json");
    const dtRep = JSON.parse(fs.readFileSync(dtRepPath, "utf8"));
    delete dtRep.motion_verification.ariaEmotion;
    const dtRepText = JSON.stringify(dtRep, null, 2);
    fs.writeFileSync(dtRepPath, dtRepText);
    const dtMetaPath = path.join(dlgTamperDir, "bluedraft.meta.json");
    const dtMeta = JSON.parse(fs.readFileSync(dtMetaPath, "utf8"));
    dtMeta.character_report_sha256 = sha256Buffer(Buffer.from(dtRepText, "utf8"));
    fs.writeFileSync(dtMetaPath, JSON.stringify(dtMeta, null, 2));
    const dlgProjTampered = verifyProjectCharacterReport({
      dir: dlgTamperDir,
      primaryGlbFull: path.join(dlgTamperDir, "actor.glb"),
      primaryGlbSha256: sha256Buffer(dlgProjBuf),
      primaryGlbSize: dlgProjBuf.length,
    });
    assert.equal(dlgProjTampered.integrity_mismatch, true, "deleting ariaEmotion in saved dialogue project MUST fail closed");
    assert.equal(dlgProjTampered.motion_verification.passed, false);
    assert.equal(dlgProjTampered.motion_verification.needs_recheck, false);

    // 7c. Rev15.3 beat_ids disambiguation + legacy dialogue verified:false parity:
    //     (a) Legitimate `climb_stairs` + explicit `terrainKind: "ramp"` MUST succeed & remain playable (NOT self-brick!)
    //     (b) Spoofing its `actionPreset` to `"uphill_ramp"` MUST fail closed (`meta_descriptor_mismatch:actionPreset`)
    //     (c) Legacy dialogue take with `verified: false` MUST fail closed (`409 meta_social_contradiction`), NOT NEEDS RECHECK
    const climbOnRamp = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "rehearse",
        scope: "rev15",
        actorId: "climb_on_ramp",
        actionPreset: "climb_stairs",
        terrainKind: "ramp",
        allowStyleMemory: false,
      },
    });
    assert.equal(climbOnRamp.status, 200, JSON.stringify(climbOnRamp.json));
    assert.equal(climbOnRamp.json.take.verified, true);
    const corRow = climbOnRamp.json.takes.find((x) => x.takeId === climbOnRamp.json.take.takeId);
    assert.equal(corRow.integrityOk, true, "climb_stairs on ramp must not self-brick");
    assert.equal(corRow.verified, true);
    const corGet = await invokeHandler(coldC14, {
      method: "GET",
      query: `take=${encodeURIComponent(climbOnRamp.json.take.takeId)}&file=actor.glb`,
    });
    assert.equal(corGet.status, 200);

    const spoofPresetId = "rev153_spoof_ramp_preset";
    fs.cpSync(path.join(studioRoot, climbOnRamp.json.take.takeId), path.join(studioRoot, spoofPresetId), { recursive: true });
    const spmPath = path.join(studioRoot, spoofPresetId, "meta.json");
    const spm = JSON.parse(fs.readFileSync(spmPath, "utf8"));
    spm.takeId = spoofPresetId;
    spm.actionPreset = "uphill_ramp";
    fs.writeFileSync(spmPath, JSON.stringify(spm, null, 2));
    const spmGet = await invokeHandler(coldC14, {
      method: "GET",
      query: `take=${encodeURIComponent(spoofPresetId)}&file=actor.glb`,
    });
    assert.equal(spmGet.status, 409);
    assert.equal(spmGet.json.reason, "meta_descriptor_mismatch:actionPreset");

    const legDlgFalseMetaPath = path.join(legacyDlgDir, "meta.json");
    const legDlgFalseMeta = JSON.parse(fs.readFileSync(legDlgFalseMetaPath, "utf8"));
    legDlgFalseMeta.verified = false;
    fs.writeFileSync(legDlgFalseMetaPath, JSON.stringify(legDlgFalseMeta, null, 2));
    const legDlgFalseGet = await invokeHandler(coldC14, {
      method: "GET",
      query: `take=${encodeURIComponent(rev15Dlg.json.take.takeId)}&file=actor.glb`,
    });
    assert.equal(legDlgFalseGet.status, 409);
    assert.equal(legDlgFalseGet.json.reason, "meta_social_contradiction");

    // 8. Rev15 Auditor fail-closed edge cases:
    //    (a) Non-boolean `hand_self_overlap_passed: "false"` MUST hard-fail (needsRecheck: false)
    //    (b) `counts.finger_joints: null` MUST NOT bypass articulated-hand overlap validation
    //    (c) Legacy project with `passed: false` MUST stay UNVERIFIED (`needs_recheck: false`), not NEEDS RECHECK
    const { validateSingleChecks, validateArticulatedHandOverlapEvidence } = await import("../server/character-integrity.mjs");
    const nonBoolHand = validateArticulatedHandOverlapEvidence({ hand_self_overlap_passed: "false" });
    assert.equal(nonBoolHand.ok, false);
    assert.equal(nonBoolHand.needsRecheck, false);
    assert.equal(nonBoolHand.reason, "check_failed:hand_self_overlap_passed");

    const nullFingerChecks = {
      passed: true,
      proportions_passed: true,
      body_checks_passed: true,
      coupled_face_passed: true,
      coupled_hands_passed: true,
      ponytail_passed: true,
      sole_clearance_passed: true,
      morph_skin_fold_passed: true,
      skinned_carrier_at_scene_root: true,
      hand_self_overlap_passed: false,
    };
    const nullFingerVerdict = validateSingleChecks(nullFingerChecks, { finger_joints: null });
    assert.equal(nullFingerVerdict.ok, false);
    assert.equal(nullFingerVerdict.needsRecheck, false);
    assert.equal(nullFingerVerdict.reason, "invalid_finger_joints_count");

    const pLegacyFailed = makeCopy("legacy-failed-project", (d) => {
      const natP = path.join(d, "native_report.json");
      const natJ = JSON.parse(fs.readFileSync(natP, "utf8"));
      stripHandOverlapFields(natJ.checks);
      const natText = JSON.stringify(natJ, null, 2);
      const natSha = sha256Buffer(Buffer.from(natText, "utf8"));
      fs.writeFileSync(natP, natText);

      const repP = path.join(d, "character_report.json");
      const repJ = JSON.parse(fs.readFileSync(repP, "utf8"));
      stripHandOverlapFields(repJ.motion_verification.checks);
      repJ.motion_verification.passed = false;
      repJ.native_report_sha256 = natSha;
      const repText = JSON.stringify(repJ, null, 2);
      const repSha = sha256Buffer(Buffer.from(repText, "utf8"));
      fs.writeFileSync(repP, repText);

      const metaP = path.join(d, "bluedraft.meta.json");
      const metaJ = JSON.parse(fs.readFileSync(metaP, "utf8"));
      metaJ.character_report_sha256 = repSha;
      metaJ.native_report_sha256 = natSha;
      fs.writeFileSync(metaP, JSON.stringify(metaJ, null, 2));
    });
    assert.equal(pLegacyFailed.motion_verification.passed, false);
    assert.equal(pLegacyFailed.motion_verification.needs_recheck, false);
  } finally {
    brain.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("fixed near reaches require the complete hold for each declared beat", async () => {
  const { validateSingleChecks, verifyMetaMatchesExportDescriptor } = await import("../server/character-integrity.mjs");
  const goal = {
    beat_id: "reach_high", side: "right", passed: true, hold_samples: 85,
    within_goal_samples: 85, min_orb_hold_mm: 12.3, max_orb_hold_mm: 12.5,
  };
  const checks = {
    passed: true, proportions_passed: true, body_checks_passed: true, coupled_face_passed: true,
    coupled_hands_passed: true, ponytail_passed: true, sole_clearance_passed: true,
    morph_skin_fold_passed: true, skinned_carrier_at_scene_root: true,
    hand_self_overlap_passed: true, hand_self_overlap_samples: 0,
    hand_self_overlap_audit_samples: 157, max_hand_self_overlap_mm: 0,
    hand_prop_clearance_passed: true, prop_target_shift_mm: 0, min_hand_prop_clearance_mm: 9.4,
    prop_placement_mode: "fixed_world_near_reach", hand_orb_goal_passed: true,
    min_hand_orb_hold_clearance_mm: 12.3,
  };
  const validate = patch => validateSingleChecks({ ...checks, ...patch });
  const complete = { reach_orb_goals: [goal], max_hand_orb_hold_clearance_mm: 12.5 };
  assert.equal(validate(complete).ok, true);
  assert.equal(validate({}).needsRecheck, true);
  assert.equal(validate({ body_checks_passed: false }).needsRecheck, false);
  for (const patch of [
    { max_hand_orb_hold_clearance_mm: 12.5 }, { reach_orb_goals: [goal] },
    { ...complete, max_hand_orb_hold_clearance_mm: 12.7 },
    { ...complete, reach_orb_goals: [goal, goal] },
    ...[{ within_goal_samples: 8 }, { side: "both" }, { min_orb_hold_mm: 13 },
      { max_orb_hold_mm: 25.1 }, { hold_samples: 0, within_goal_samples: 0 }].map(delta => ({
      ...complete, reach_orb_goals: [{ ...goal, ...delta }],
    })),
  ]) {
    const verdict = validate(patch);
    assert.equal(verdict.ok, false);
    assert.equal(verdict.needsRecheck, false);
  }
  const descriptor = { beat_ids: ["prep", "reach_high", "settle"], beat_kinds: ["idle_breathe", "reach", "idle_breathe"] };
  const compare = beat_id => verifyMetaMatchesExportDescriptor({ actionPreset: "reach_overhead" }, {
    checks: { ...checks, ...complete, reach_orb_goals: [{ ...goal, beat_id }] }, export_descriptor: descriptor,
  });
  assert.equal(compare("reach_high").ok, true);
  assert.equal(compare("unrelated").ok, false);

  // Full on-disk + HTTP end-to-end check: intact pre-Rev15.4 overhead take & project missing
  // `max_hand_orb_hold_clearance_mm` & `reach_orb_goals` MUST stay playable (GET 200),
  // surface `needsRecheck: true` (`needs_recheck:missing_sustained_reach_audit`), and block save_to_project (409)!
  const liveBin = [process.env.BLUEDRAFT_PHASE4_BIN, process.env.BLUEDRAFT_BIN].find((p) => p && fs.existsSync(p));
  if (!liveBin) return;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-rev155-hold-mig-"));
  const brain = new DesignBrain(path.join(tmpDir, "brain"));
  const studioRoot = path.join(tmpDir, "studio");
  const liveDir = path.join(tmpDir, "live");
  fs.mkdirSync(liveDir, { recursive: true });
  try {
    const handler = createCharacterStudio({ brain, bin: liveBin, liveDir, studioRoot });
    const reh = await invokeHandler(handler, {
      method: "POST",
      body: {
        action: "rehearse",
        scope: "rev155",
        actorId: "ov_mig",
        actionPreset: "reach_overhead",
        bodyPreset: "athletic",
        stature_m: 1.72,
        withStageProp: true,
        propMode: "fixed_ik",
        allowStyleMemory: false,
      },
    });
    assert.equal(reh.status, 200, JSON.stringify(reh.json));
    assert.equal(reh.json.take.verified, true);
    const saved = await invokeHandler(handler, {
      method: "POST",
      body: { action: "save_to_project", takeId: reh.json.take.takeId, title: "Overhead Current" },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));

    // Simulate intact pre-Rev15.4 take (strip sustained-hold fields & recompute reportSha256)
    const takeDir = path.join(studioRoot, reh.json.take.takeId);
    const repObj = JSON.parse(fs.readFileSync(path.join(takeDir, "report.json"), "utf8"));
    delete repObj.checks.max_hand_orb_hold_clearance_mm;
    delete repObj.checks.reach_orb_goals;
    const repText = JSON.stringify(repObj, null, 2);
    fs.writeFileSync(path.join(takeDir, "report.json"), repText);
    const metaObj = JSON.parse(fs.readFileSync(path.join(takeDir, "meta.json"), "utf8"));
    delete metaObj.checks.max_hand_orb_hold_clearance_mm;
    delete metaObj.checks.reach_orb_goals;
    metaObj.reportSha256 = sha256Buffer(Buffer.from(repText, "utf8"));
    fs.writeFileSync(path.join(takeDir, "meta.json"), JSON.stringify(metaObj, null, 2));

    const cold = createCharacterStudio({ brain, bin: liveBin, liveDir, studioRoot });
    const row = (await invokeHandler(cold, { method: "GET" })).json.takes.find((t) => t.takeId === reh.json.take.takeId);
    assert.equal(row.integrityOk, true);
    assert.equal(row.verified, false);
    assert.equal(row.needsRecheck, true);
    assert.equal(row.recheckReason, "needs_recheck:missing_sustained_reach_audit");
    const playRes = await invokeHandler(cold, {
      method: "GET",
      query: `take=${encodeURIComponent(reh.json.take.takeId)}&file=actor.glb`,
    });
    assert.equal(playRes.status, 200);
    const saveBlocked = await invokeHandler(cold, {
      method: "POST",
      body: { action: "save_to_project", takeId: reh.json.take.takeId, title: "Should Block" },
    });
    assert.equal(saveBlocked.status, 409);
    assert.equal(saveBlocked.json.reason, "needs_recheck");

    // Simulate intact pre-Rev15.4 saved project -> unverified with needs_recheck: true
    const projDir = path.join(liveDir, saved.json.projectId);
    const natJ = JSON.parse(fs.readFileSync(path.join(projDir, "native_report.json"), "utf8"));
    delete natJ.checks.max_hand_orb_hold_clearance_mm;
    delete natJ.checks.reach_orb_goals;
    const natText = JSON.stringify(natJ, null, 2);
    const natSha = sha256Buffer(Buffer.from(natText, "utf8"));
    fs.writeFileSync(path.join(projDir, "native_report.json"), natText);
    const charJ = JSON.parse(fs.readFileSync(path.join(projDir, "character_report.json"), "utf8"));
    delete charJ.motion_verification.checks.max_hand_orb_hold_clearance_mm;
    delete charJ.motion_verification.checks.reach_orb_goals;
    charJ.native_report_sha256 = natSha;
    const charText = JSON.stringify(charJ, null, 2);
    const charSha = sha256Buffer(Buffer.from(charText, "utf8"));
    fs.writeFileSync(path.join(projDir, "character_report.json"), charText);
    const pmJ = JSON.parse(fs.readFileSync(path.join(projDir, "bluedraft.meta.json"), "utf8"));
    pmJ.character_report_sha256 = charSha;
    pmJ.native_report_sha256 = natSha;
    fs.writeFileSync(path.join(projDir, "bluedraft.meta.json"), JSON.stringify(pmJ, null, 2));

    const glbBuf = fs.readFileSync(path.join(projDir, "actor.glb"));
    const projCheck = verifyProjectCharacterReport({
      dir: projDir,
      primaryGlbFull: path.join(projDir, "actor.glb"),
      primaryGlbSha256: sha256Buffer(glbBuf),
      primaryGlbSize: glbBuf.length,
    });
    assert.equal(projCheck.integrity_mismatch, false);
    assert.equal(projCheck.motion_verification.passed, false);
    assert.equal(projCheck.motion_verification.needs_recheck, true);
    assert.equal(projCheck.motion_verification.check_failure_reason, "needs_recheck:missing_sustained_reach_audit");
  } finally {
    brain.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
