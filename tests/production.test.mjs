import test from "node:test";
import assert from "node:assert/strict";
import { nativeOutput, stageMatches } from "../server/verified-model.mjs";
import {
  comparePose,
  computeFinishStatus,
  computeProduceExitCode,
  deriveCanonicalVerdicts,
  evaluatePhotoInventory,
  evaluateStrictRender,
  formatProduceSummary,
  matchedSizeForRef,
  validatePlan,
} from "../server/produce.mjs";
import { normalizeProduceVerdicts } from "../server/editorial-api.mjs";
import { clayPlan } from "../server/clay-review.mjs";
import { checkInventoryVisibilityInMatched, parseInventoryRegion, parseJolteonLogObjects } from "../server/photo-crops.mjs";
import { scaffoldFromPhotoInventory } from "../server/inventory-scaffold.mjs";

test("use the final model from a successful real native build only", () => {
  const files = ["part_baked.glb", "part_animated.glb"];
  const report = { schema_version: "bluedraft.build.v1", passed: true, dry_run: false, final_glb: files[1] };
  assert.equal(nativeOutput(report, files), files[1]);
  for (const change of [{passed:false}, {dry_run:true}, {final_glb:"missing.glb"}, {final_glb:"../part.glb"}]) {
    assert.equal(nativeOutput({...report,...change}, files), null);
  }
  assert.equal(nativeOutput(null, files), null);
});

test("capture waits for the right model even after the canvas has loaded", () => {
  const state = { id:"part", bridge:true, title:"Part", width:640, height:480 };
  const url = "/api/file/part/part_animated.glb";
  const model = { url, meshes:4 };
  assert.equal(stageMatches(state, "part", null), true);
  assert.equal(stageMatches(state, "part", url), false);
  for (const change of [{blockout:true}, {loading:true}, {url:"old.glb"}, {meshes:0}, {error:"load failed"}]) {
    assert.equal(stageMatches({...state,model:{...model,...change}}, "part", url), false);
  }
  assert.equal(stageMatches({...state,model}, "part", url+"?v=2"), true);
});

test("only explicitly named declarative production tasks and safe outputs", () => {
  const pose = {name:"half",clip:"open",time:0.3};
  const sample = {views:["hero.jolt"], poses:[pose], include:["refs/front.png"]};
  assert.deepEqual(validatePlan(sample), sample);
  for (const bad of [{exec:["script"]}, {views:["../scene.jolt"]}, {views:["four.jolt"]},
    {include:["../file"]}, {poses:[pose,pose]}, {poses:[{...pose,name:"../bad"}]}, {poses:[{...pose,time:-1}]}]) {
    assert.throws(() => validatePlan(bad));
  }
});

import { dependencies, renderCache } from "../server/render-cache.mjs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

test("an expected visual pose change fails on the rest frame or a missing image", () => {
  const same = {hero:{png:"a"}, "pose-end":{png:"a"}};
  const pose = {name:"end",expectChange:true};
  assert.throws(() => comparePose(pose,same), /identical/);
  assert.throws(() => comparePose(pose,{}), /Could not compare/);
  assert.match(comparePose({name:"end"},same), /identical/);
  assert.equal(comparePose(pose,{...same, "pose-end":{png:"b"}}),null);
});

test("edits must be finite variable changes", () => {
  assert.deepEqual(validatePlan({edit:{height:2}}).edit, {height:2});
  for (const edit of [{height:"100"}, {height:Infinity}, {"--bad":3}, {}]) {
    assert.throws(() => validatePlan({edit}));
  }
});

test("reuse only self-contained scenes, invalidate changed imports and damaged captures", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"bd-render-key-"));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const src = 'p = import("pose.glb", as="asset")\nenv("arch_overcast",ev=-1.45)\n';
  assert.deepEqual(dependencies(src),["pose.glb"]);
  assert.equal(dependencies(src+'env("studio.hdr")'),null);
  assert.equal(dependencies(src+'include("model")'),null);
  const write = (file,value) => fs.writeFile(path.join(dir,file),value);
  await fs.mkdir(path.join(dir,"checks"));
  await write("tool","executable");
  const exe = path.join(dir,"tool");
  await fs.chmod(exe,0o700);
  const png = path.join(dir,"hero.png");
  const log = path.join(dir,"hero.log");
  const model = Buffer.alloc(28);
  model.write("glTF");
  model.writeUInt32LE(8,12);
  model.write("{}      ",20);
  await write("pose.glb",model);
  await write("proof.jolt",src);
  let draws = 0;
  const check = async () => {
    const cache = await renderCache(dir,exe,true);
    const reused = await cache.check("hero",["eval","proof.jolt"],png,log, async () => {
      draws++;
      await write("hero.png","png");
      await write("hero.log","strict=PASS");
    });
    await write("checks/produce.json",JSON.stringify({renderProof:cache.entries}));
    return reused;
  };
  assert.equal(await check(),false);
  assert.equal(await check(),true);
  await write("hero.png","damage");
  assert.equal(await check(),false);
  await write("pose.glb",Buffer.concat([model,Buffer.from([9])]));
  assert.equal(await check(),false);
  assert.equal(draws,3);
});

import { JolteonBatchWorker } from "../server/jolteon-worker.mjs";

test("JolteonBatchWorker falls back cleanly when binary lacks batch-worker", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bd-worker-fallback-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const stub = path.join(dir, "fake-jolteon");
  await fs.writeFile(stub, "#!/bin/sh\nexit 2\n");
  await fs.chmod(stub, 0o700);
  const worker = new JolteonBatchWorker(stub, dir);
  const res = await worker.render("missing.glb", { size: [64, 64], out: path.join(dir, "o.png") });
  assert.equal(res, null);
  await worker.close();
});

test("evaluateStrictRender exempts only same-assembly enclosed sub-parts and opposite-side panels", () => {
  const bp = {
    parts: [
      { id: "lower_shell", role: "shell_outer" },
      { id: "upper_lid", role: "shell_lid", aabb: { min: [-0.03, 0, 0.002], max: [0.03, 0.05, 0.015] } },
      { id: "kickstand", role: "shell_lid", aabb: { min: [-0.02, 0.01, -0.014], max: [0.02, 0.06, -0.010] } },
      { id: "lipo_battery", role: "internal" },
      { id: "cradle_deck", role: "internal" },
      { id: "copper_rim", role: "structure" },
      { id: "earbud_left", role: "removable", mesh_patterns: ["earbud_left*"] },
      { id: "rear_hinge_lid", role: "port_hardware" },
    ],
  };

  assert.deepEqual(evaluateStrictRender("PASS [30ms] strict=PASS", bp), { passed: true, exempted: [] });

  const enclosedLog = [
    "FAIL [32.1ms] strict=FAIL",
    "strict_failures:",
    "  - VIS_OK: hero 'lipo_battery' has 0 visible pixels (occluded behind 'lower_shell')",
    "  - VIS_OK: hero 'earbud_left_head' has 0 visible pixels (occluded behind 'upper_lid')",
    "  - VIS_OK: hero 'copper_rim' has 0 visible pixels (occluded behind 'rear_hinge_lid')",
    "  - VIS_OK: hero 'kickstand' has 0 visible pixels (occluded behind 'lower_shell')",
  ].join("\n");
  const ok = evaluateStrictRender(enclosedLog, bp);
  assert.equal(ok.passed, true);
  assert.equal(ok.exempted.length, 4);
  assert.equal(ok.exempted[1].part, "earbud_left");

  // Outer shell or front-facing shell_lid occluded MUST fail
  for (const badMesh of ["lower_shell", "upper_lid"]) {
    const shellOccluded = [
      "FAIL strict=FAIL",
      "strict_failures:",
      `  - VIS_OK: hero '${badMesh}' has 0 visible pixels (occluded behind 'lower_shell')`,
    ].join("\n");
    assert.equal(evaluateStrictRender(shellOccluded, bp).passed, false);
  }

  // External blocker (not in blueprint) MUST fail
  const wallOccluded = [
    "FAIL strict=FAIL",
    "strict_failures:",
    "  - VIS_OK: hero 'lipo_battery' has 0 visible pixels (occluded behind 'blocker_wall')",
  ].join("\n");
  assert.equal(evaluateStrictRender(wallOccluded, bp).passed, false);

  // Clipping / framing / noise / outside frustum MUST fail even alongside enclosed parts
  for (const extra of [
    "  - CLIP=0: hero clipped by frame edge (14 border px)",
    "  - FRAME_OK: hero too small in frame (fill=4x3%)",
    "  - NOISE_OK: unconverged frame (noise_p95=0.250 > 0.100)",
    "  - VIS_OK: hero 'lipo_battery' has 0 visible pixels (outside frustum)",
    "  - VIS_OK: scene has 0 visible hero pixels",
  ]) {
    assert.equal(evaluateStrictRender(enclosedLog + "\n" + extra, bp).passed, false);
  }
});

test("matchedSizeForRef preserves portrait and landscape photo aspect ratios with even pixels", () => {
  assert.deepEqual(matchedSizeForRef({ width: 576, height: 1024 }), [720, 1280]);
  assert.deepEqual(matchedSizeForRef({ width: 1920, height: 1080 }), [1280, 720]);
  assert.deepEqual(matchedSizeForRef({ width: 1000, height: 1000 }), [1280, 1280]);
  assert.deepEqual(matchedSizeForRef(null), [1600, 900]);
});

test("evaluatePhotoInventory and computeFinishStatus enforce strict bindings and real clayEvidence hashes", () => {
  const known = new Set(["table_planks", "mural_paris_skyline", "wall"]);
  const invFail = evaluatePhotoInventory({
    items: [
      { id: "tote_bag", label: "Black printed tote bag", priority: "critical", status: "omitted" },
      { id: "plug", label: "EU power plug + cable", priority: "high", status: "bound", binding: {} }, // object binding rejected!
      { id: "partial", label: "Partial array binding", priority: "high", status: "bound", binding: ["wall", "missing_print"] }, // partial match rejected!
      { id: "bad_type", label: "Non-string entry", priority: "high", status: "bound", binding: ["wall", 42] }, // non-string entry rejected!
      { id: "wall_back", label: "Unseen rear face", priority: "high", status: "inferred_proxy" },
      { id: "oak_planks", label: "Uneven oak tabletop", priority: "critical", status: "bound", binding: "table_planks" },
    ],
  }, known);
  assert.equal(invFail.total, 6);
  assert.equal(invFail.bound, 1);
  assert.equal(invFail.omissions.length, 4);

  // Empty compiled asset scope fails closed on bound items
  const emptyScope = evaluatePhotoInventory({
    items: [{ id: "oak", label: "Oak", priority: "critical", status: "bound", binding: "table_planks" }],
  }, new Set());
  assert.equal(emptyScope.omissions.length, 1);

  // Malformed or empty photo_inventory.json fails explicitly instead of silently passing
  assert.equal(evaluatePhotoInventory({ items: [] }).omissions.length, 1);
  assert.equal(evaluatePhotoInventory({ __malformed: true }).omissions.length, 1);

  // Even if Decision 2 passes, critical/high photo inventory omissions MUST fail visualStatus & block releaseReady
  const blockedByInv = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [] },
    inventorySummary: invFail,
  });
  assert.equal(blockedByInv.visualStatus, "failed");
  assert.equal(blockedByInv.visualReview, "inventory_fail");
  assert.equal(blockedByInv.releaseReady, false);
  assert.equal(blockedByInv.visualBlockers.length, 4);

  // Escalated Decision 2 stays pending and NEVER releaseReady
  const escalated = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "escalate", blockers: [], uncertain: [{ id: "faithful_to_reference", summary: "uncertain", p: 0.52 }], unassessed: [] },
    inventorySummary: { total: 1, bound: 1, omissions: [] },
    clayEvidence: {
      geometryChanged: false,
      clayModelSha256: "abc123",
      currentRawSha256: "abc123",
      reference: "refs/ref_hero.jpg",
      referenceSha256: "refsha1",
      currentReferenceSha256: "refsha1",
    },
  });
  assert.equal(escalated.visualStatus, "pending");
  assert.equal(escalated.releaseReady, false);

  // Real produce.mjs clayEvidence payload shape (matching raw GLB + reference photo SHA-256) + clean Decision 2 -> releaseReady = true
  const ready = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [], referenceSha256: "refsha1" },
    inventorySummary: { total: 1, bound: 1, omissions: [] },
    clayEvidence: {
      geometryChanged: false,
      clayModelSha256: "abc123",
      currentRawSha256: "abc123",
      reference: "refs/ref_hero.jpg",
      referenceSha256: "refsha1",
      currentReferenceSha256: "refsha1",
    },
  });
  assert.equal(ready.visualStatus, "passed");
  assert.equal(ready.visualReview, "decision2_pass");
  assert.equal(ready.releaseReady, true);

  // Null clayEvidence in photo mode, mismatched hashes, missing clayModelSha256, missing reference hashes, or geometryChanged -> pending, NEVER releaseReady
  for (const clayEvidence of [
    null,
    { geometryChanged: true, clayModelSha256: "abc123", currentRawSha256: "def456", referenceSha256: "r1", currentReferenceSha256: "r1" },
    { geometryChanged: false, clayModelSha256: "abc123", currentRawSha256: "def456", referenceSha256: "r1", currentReferenceSha256: "r1" },
    { geometryChanged: false, clayModelSha256: null, currentRawSha256: "abc123", referenceSha256: "r1", currentReferenceSha256: "r1" },
    { geometryChanged: false, clayModelSha256: "abc123", currentRawSha256: "abc123", reference: "refs/ref_hero.jpg", referenceSha256: null, currentReferenceSha256: null },
  ]) {
    const staleClay = computeFinishStatus({
      technicalPassed: true,
      decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [] },
      inventorySummary: { total: 1, bound: 1, omissions: [] },
      clayEvidence,
      photoMode: true,
    });
    assert.equal(staleClay.visualStatus, "pending");
    assert.equal(staleClay.releaseReady, false);
  }

  // Critical or high inventory item with 0 visible pixels in matched.png withholds READY unless visibilityException=true.
  const invisibleCritical = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [], referenceSha256: "refsha1" },
    inventorySummary: {
      total: 2,
      bound: 2,
      omissions: [],
      invisibleInMatched: [{ id: "front_badge", priority: "critical", reasons: ["badge_mesh=occluded"] }],
    },
    clayEvidence: {
      geometryChanged: false,
      clayModelSha256: "abc123",
      currentRawSha256: "abc123",
      reference: "refs/ref_hero.jpg",
      referenceSha256: "refsha1",
      currentReferenceSha256: "refsha1",
    },
    photoMode: true,
  });
  assert.equal(invisibleCritical.releaseReady, false);
  assert.equal(invisibleCritical.verdicts.release.status, "needs_visual_review");
  assert.equal(invisibleCritical.verdicts.visual.review, "inventory_visibility_review");

  const exemptedInvisible = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [], referenceSha256: "refsha1" },
    inventorySummary: {
      total: 2,
      bound: 2,
      omissions: [],
      invisibleInMatched: [{ id: "rear_port", priority: "critical", visibilityException: true, reasons: ["rear_port=occluded"] }],
    },
    clayEvidence: {
      geometryChanged: false,
      clayModelSha256: "abc123",
      currentRawSha256: "abc123",
      reference: "refs/ref_hero.jpg",
      referenceSha256: "refsha1",
      currentReferenceSha256: "refsha1",
    },
    photoMode: true,
  });
  assert.equal(exemptedInvisible.releaseReady, true);
  assert.equal(exemptedInvisible.verdicts.release.status, "ready");

  // Photo mode with matching clay hashes but Decision 2 pass MISSING referenceSha256 MUST withhold READY & exit 1!
  const missingQaRef = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [] },
    inventorySummary: { total: 1, bound: 1, omissions: [] },
    clayEvidence: {
      geometryChanged: false,
      clayModelSha256: "abc123",
      currentRawSha256: "abc123",
      reference: "refs/ref_hero.jpg",
      referenceSha256: "refsha1",
      currentReferenceSha256: "refsha1",
    },
    photoMode: true,
  });
  assert.equal(missingQaRef.releaseReady, false);
  assert.equal(computeProduceExitCode(missingQaRef, { requireRelease: true }), 1);

  // Truthy non-boolean visibilityException (e.g. "false" or 1) MUST NOT exempt invisible critical items!
  const fakeExempt = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [], referenceSha256: "refsha1" },
    inventorySummary: {
      total: 2,
      bound: 2,
      omissions: [],
      invisibleInMatched: [{ id: "front_badge", priority: "critical", visibilityException: "false", reasons: ["badge=occluded"] }],
    },
    clayEvidence: {
      geometryChanged: false,
      clayModelSha256: "abc123",
      currentRawSha256: "abc123",
      reference: "refs/ref_hero.jpg",
      referenceSha256: "refsha1",
      currentReferenceSha256: "refsha1",
    },
    photoMode: true,
  });
  assert.equal(fakeExempt.releaseReady, false);

  // checkInventoryVisibilityInMatched preserves ONLY explicit boolean visibilityException === true end-to-end.
  const visParsed = checkInventoryVisibilityInMatched(
    {
      items: [
        { id: "a", priority: "critical", status: "bound", binding: "mesh_a", visibilityException: true },
        { id: "b", priority: "critical", status: "bound", binding: "mesh_b", visibilityException: "true" },
      ],
    },
    "hero 'mesh_a' has 0 visible pixels (occluded)\nhero 'mesh_b' has 0 visible pixels (occluded)\n",
    new Set(["mesh_a", "mesh_b"]),
  );
  assert.equal(visParsed.invisible.find((i) => i.id === "a")?.visibilityException, true);
  assert.equal(visParsed.invisible.find((i) => i.id === "b")?.visibilityException, false);

  // Technical blockers with technicalPassed=true MUST fail closed (never READY)!
  const techBlockerInconsistent = computeFinishStatus({
    technicalPassed: true,
    technicalBlockers: ["dfm gate failed"],
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [] },
  });
  assert.equal(techBlockerInconsistent.technicalPassed, false);
  assert.equal(techBlockerInconsistent.verdicts.technical.passed, false);
  assert.equal(techBlockerInconsistent.releaseReady, false);
  assert.equal(techBlockerInconsistent.verdicts.release.status, "blocked");
  assert.equal(computeProduceExitCode(techBlockerInconsistent, { requireRelease: true }), 1);

  // Stage 5 decisionQa referenceSha256 mismatch against clayEvidence.currentReferenceSha256 withholds READY.
  const qaRefDrift = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [], referenceSha256: "other_ref_hash" },
    inventorySummary: { total: 1, bound: 1, omissions: [] },
    clayEvidence: {
      geometryChanged: false,
      clayModelSha256: "abc123",
      currentRawSha256: "abc123",
      reference: "refs/ref_hero.jpg",
      referenceSha256: "refsha1",
      currentReferenceSha256: "refsha1",
    },
    photoMode: true,
  });
  assert.equal(qaRefDrift.releaseReady, false);
});

test("clayPlan preserves valid explicit eye/target pose and photo-crops checks matched visibility + regions", () => {
  const plan = clayPlan({
    clay: {
      model: "raw.glb",
      reference: "refs/ref_hero.jpg",
      question: "Does silhouette match?",
      az: -10,
      el: 18,
      fov: 50,
      eye: [-0.4, -2.5, 1.7],
      target: [0.05, 0.0, 0.85],
    },
  });
  assert.deepEqual(plan.eye, [-0.4, -2.5, 1.7]);
  assert.deepEqual(plan.target, [0.05, 0.0, 0.85]);

  // Parse pixel region string and normalized ref_bbox
  const r1 = parseInventoryRegion({ region: "M2 [288..576, 512..1024]" }, [576, 1024]);
  assert.deepEqual(r1, [0.5, 0.5, 1.0, 1.0]);
  const r2 = parseInventoryRegion({ ref_bbox: [0.1, 0.2, 0.4, 0.8] }, [576, 1024]);
  assert.deepEqual(r2, [0.1, 0.2, 0.4, 0.8]);

  // Visibility checker flags high-priority items whose mesh bindings have 0 visible pixels in matched.log
  const log = [
    "objs(3):",
    "  main_table: uv=[0.20..0.85,0.45..0.65] fill=65x20% vis=95% border=0 dom=#a08050",
    "strict_failures:",
    "  - VIS_OK: hero 'side_outlet' has 0 visible pixels (outside frustum)",
  ].join("\n");
  const parsed = parseJolteonLogObjects(log);
  assert.equal(parsed.visible.main_table.vis, 95);
  assert.ok(parsed.offScreen.has("side_outlet"));

  const vis = checkInventoryVisibilityInMatched({
    items: [
      { id: "table", label: "Table", priority: "critical", status: "bound", binding: ["main_table"] },
      { id: "outlet", label: "Side outlet", priority: "high", status: "bound", binding: ["side_outlet"] },
      { id: "rear", label: "Unseen rear", priority: "high", status: "inferred_proxy", binding: ["side_outlet"] },
    ],
  }, log, new Set(["main_table", "side_outlet"]));
  assert.equal(vis.checked, 2);
  assert.equal(vis.invisible.length, 1);
  assert.equal(vis.invisible[0].id, "outlet");

  // Starter scaffold turns photo_inventory.json into aligned part_styles & decals without typos
  const scaf = scaffoldFromPhotoInventory({
    items: [
      { id: "cup", label: "Branded cup", priority: "high", status: "bound", representation: "geometry+decal", binding: ["coffee__cup", "cup_logo"] },
      { id: "glass", label: "Glass", priority: "high", status: "bound", representation: "geometry+transmissive_pbr", binding: ["water_glass"] },
      { id: "wood", label: "Wood top", priority: "critical", status: "bound", representation: "geometry+pbr_plate", binding: ["table_planks"] },
      { id: "back", label: "Hidden rear", priority: "high", status: "inferred_proxy", binding: ["back_wall"] },
    ],
  });
  assert.deepEqual(scaf.bakeConfigStub.decals.map(d => d.name), ["cup_logo"]);
  assert.deepEqual(scaf.bakeConfigStub.exclude_from_atlas, ["water_glass"]);
  assert.equal(scaf.bakeConfigStub.part_styles.water_glass.transmission, 1.0);
  assert.equal(scaf.bakeConfigStub.part_styles.table_planks.plate.dir, "plates/table_planks");
});

test("computeFinishStatus cleanly splits technical, visual, and release verdicts without downgrading blockers", () => {
  // 1. Technical failure skips visual QA explicitly and blocks release.
  const techFail = computeFinishStatus({
    technicalPassed: false,
    technicalBlockers: ["verify-geo: 2 non-manifold edges"],
    decisionQa: null,
    decisionEnabled: true,
  });
  assert.equal(techFail.verdicts.technical.status, "failed");
  assert.equal(techFail.verdicts.technical.passed, false);
  assert.deepEqual(techFail.verdicts.technical.blockers, ["verify-geo: 2 non-manifold edges"]);
  assert.equal(techFail.verdicts.visual.status, "skipped");
  assert.equal(techFail.verdicts.visual.review, "skipped_technical_failed");
  assert.match(techFail.verdicts.visual.skipReason, /Technical checks failed/);
  assert.equal(techFail.verdicts.release.status, "blocked");
  assert.equal(techFail.verdicts.release.ready, false);
  assert.equal(computeProduceExitCode(techFail), 1);
  assert.equal(computeProduceExitCode(techFail, { requireRelease: true }), 1);

  // 2. Technical pass + Decision 2 disabled (offline): visual is SKIPPED (never passed), release needs visual review.
  const offline = computeFinishStatus({
    technicalPassed: true,
    decisionQa: null,
    decisionEnabled: false,
  });
  assert.equal(offline.verdicts.technical.status, "passed");
  assert.equal(offline.verdicts.visual.status, "skipped");
  assert.equal(offline.verdicts.visual.passed, false);
  assert.equal(offline.verdicts.release.status, "needs_visual_review");
  assert.equal(offline.verdicts.release.ready, false);
  assert.equal(computeProduceExitCode(offline), 0);
  assert.equal(computeProduceExitCode(offline, { requireRelease: true }), 1);
  assert.match(formatProduceSummary(offline), /technical: PASS \| visual: SKIPPED .* \| release: NEEDS_VISUAL_REVIEW/);

  // 3. Technical pass + Decision 2 visual blocker: NEVER downgraded to warnings, fails visual & blocks exit even without --require-release.
  const d2Fail = computeFinishStatus({
    technicalPassed: true,
    decisionQa: {
      status: "failed",
      blockers: [{ id: "missing_handle", summary: "Mug handle absent", p: 0.97 }],
      uncertain: [],
      unassessed: [],
    },
  });
  assert.equal(d2Fail.verdicts.technical.passed, true);
  assert.equal(d2Fail.verdicts.visual.status, "failed");
  assert.equal(d2Fail.verdicts.visual.blockers.length, 1);
  assert.equal(d2Fail.warnings.length, 0, "Decision 2 visual blockers must NEVER be downgraded into warnings");
  assert.equal(d2Fail.verdicts.release.status, "blocked");
  assert.equal(d2Fail.verdicts.release.ready, false);
  assert.equal(computeProduceExitCode(d2Fail), 1, "Explicit visual blocker must exit 1");
  assert.equal(computeProduceExitCode(d2Fail, { requireRelease: true }), 1);
  assert.match(formatProduceSummary(d2Fail), /VISUAL BLOCKER: Decision 2 QA blocker \[missing_handle\]/);

  // 4. Malformed Decision 2 ("passed" with non-empty blockers) fails closed.
  const inconsistent = computeFinishStatus({
    technicalPassed: true,
    decisionQa: {
      status: "passed",
      blockers: [{ id: "clip", summary: "Floating sub-part", p: 0.91 }],
      uncertain: [],
      unassessed: [],
    },
  });
  assert.equal(inconsistent.verdicts.visual.status, "failed");
  assert.equal(inconsistent.verdicts.release.status, "blocked");
  assert.equal(inconsistent.releaseReady, false);
  assert.equal(computeProduceExitCode(inconsistent), 1);

  // 5. Existing visual blockers with Decision 2 disabled still fail visual (never masked as skipped).
  const existingBlocked = computeFinishStatus({
    technicalPassed: true,
    decisionQa: null,
    decisionEnabled: false,
    existingBlockers: ["Reference silhouette mismatch"],
  });
  assert.equal(existingBlocked.verdicts.visual.status, "failed");
  assert.equal(existingBlocked.verdicts.visual.review, "visual_blockers");
  assert.equal(existingBlocked.verdicts.release.status, "blocked");
  assert.equal(computeProduceExitCode(existingBlocked), 1);

  // 6. Escalated/uncertain Decision 2 or stale clay surfaces distinct "uncertain" visual status.
  const uncertain = computeFinishStatus({
    technicalPassed: true,
    decisionQa: {
      status: "uncertain",
      blockers: [],
      uncertain: [{ id: "finish", summary: "Matte vs satin uncertain", p: 0.51 }],
      unassessed: ["rear_view"],
    },
  });
  assert.equal(uncertain.verdicts.visual.status, "uncertain");
  assert.equal(uncertain.verdicts.visual.uncertain.length, 2);
  assert.equal(uncertain.verdicts.release.status, "needs_visual_review");
  assert.equal(uncertain.releaseReady, false);
  assert.equal(computeProduceExitCode(uncertain), 0);
  assert.equal(computeProduceExitCode(uncertain, { requireRelease: true }), 1);
  assert.match(formatProduceSummary(uncertain), /VISUAL UNCERTAIN:/);

  // 7. Full pass (technical + visual + fresh clay with ref hashes + clean inventory + clean parity) => release ready.
  const allPass = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [], referenceSha256: "refdeadbeef" },
    inventorySummary: { total: 2, bound: 2, omissions: [] },
    clayEvidence: {
      geometryChanged: false,
      clayModelSha256: "deadbeef",
      currentRawSha256: "deadbeef",
      reference: "refs/hero.jpg",
      referenceSha256: "refdeadbeef",
      currentReferenceSha256: "refdeadbeef",
    },
    parityReport: { passed: true, blockers: [] },
  });
  assert.equal(allPass.verdicts.technical.status, "passed");
  assert.equal(allPass.verdicts.visual.status, "passed");
  assert.equal(allPass.verdicts.release.status, "ready");
  assert.equal(allPass.verdicts.release.ready, true);
  assert.deepEqual(allPass.verdicts.release.reasons, []);
  assert.equal(computeProduceExitCode(allPass, { requireRelease: true }), 0);
  assert.match(formatProduceSummary(allPass), /technical: PASS \| visual: PASSED \(decision2_pass\) \| release: READY/);

  // 8. Failed Stage 3 clay review MUST block release even if Stage 5 passed.
  const clayFailed = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [] },
    clayEvidence: {
      geometryChanged: false,
      clayModelSha256: "deadbeef",
      currentRawSha256: "deadbeef",
      reference: "refs/hero.jpg",
      referenceSha256: "ref1",
      currentReferenceSha256: "ref1",
      visualReview: "decision2_fail",
      decisionGate: { status: "failed", blockers: [{ id: "open_back", summary: "Opening not hollow", p: 0.95 }] },
    },
  });
  assert.equal(clayFailed.verdicts.visual.status, "failed");
  assert.equal(clayFailed.verdicts.visual.review, "clay_fail");
  assert.equal(clayFailed.releaseReady, false);
  assert.equal(computeProduceExitCode(clayFailed), 1);

  // 9. Replaced reference photo (referenceSha256 !== currentReferenceSha256) marks clay stale.
  const replacedRef = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [] },
    clayEvidence: {
      geometryChanged: false,
      clayModelSha256: "deadbeef",
      currentRawSha256: "deadbeef",
      reference: "refs/hero.jpg",
      referenceSha256: "oldrefhash",
      currentReferenceSha256: "newrefhash",
    },
  });
  assert.equal(replacedRef.verdicts.visual.status, "uncertain");
  assert.equal(replacedRef.releaseReady, false);
  assert.match(replacedRef.verdicts.visual.uncertain[0], /reference photo SHA-256/);

  // 10. Decision 2 status="error" or "skipped" payload preserves reason as skipped (never swallowed into pending).
  const qaErrorObj = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "error", passed: null, reason: "503 backend unavailable" },
  });
  assert.equal(qaErrorObj.verdicts.visual.status, "skipped");
  assert.equal(qaErrorObj.verdicts.visual.review, "decision2_error");
  assert.equal(qaErrorObj.verdicts.visual.skipReason, "503 backend unavailable");
  assert.equal(qaErrorObj.releaseReady, false);

  const qaSkippedObj = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "skipped", passed: null, reason: "No captures available" },
  });
  assert.equal(qaSkippedObj.verdicts.visual.status, "skipped");
  assert.equal(qaSkippedObj.verdicts.visual.skipReason, "No captures available");

  // 11. Stage 1 reference sheet failure blocks release.
  const s1Fail = computeFinishStatus({
    technicalPassed: true,
    stage1Decision: { status: "failed", blockers: [{ id: "sheet_drift", summary: "Rear view contradicts front", p: 0.93 }] },
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [] },
  });
  assert.equal(s1Fail.verdicts.visual.status, "failed");
  assert.equal(s1Fail.verdicts.visual.review, "stage1_fail");
  assert.equal(s1Fail.releaseReady, false);

  // 12. Technical failure with parity fail stays skipped_technical_failed (not misclassified as parity_fail).
  const techFailReel = computeFinishStatus({
    technicalPassed: false,
    technicalBlockers: ["build failed"],
    parityReport: { passed: false, blockers: ["Missing parity_report.json"] },
  });
  assert.equal(techFailReel.verdicts.visual.status, "skipped");
  assert.equal(techFailReel.verdicts.visual.review, "skipped_technical_failed");
  assert.equal(techFailReel.verdicts.release.status, "blocked");

  // 13. computeProduceExitCode fails closed on failed dry-run/clay, incompatible --require-release modes, and inconsistent flags.
  assert.equal(computeProduceExitCode({ preflight: { ok: false } }, { dryRun: true }), 1);
  assert.equal(computeProduceExitCode({ preflight: { ok: true } }, { dryRun: true }), 0);
  assert.equal(computeProduceExitCode({ preflight: { ok: true } }, { dryRun: true, requireRelease: true }), 1);
  assert.equal(computeProduceExitCode({ visualReview: "decision2_fail" }, { clay: true }), 1);
  assert.equal(computeProduceExitCode({ visualReview: "decision2_pass" }, { clay: true }), 0);
  assert.equal(computeProduceExitCode({ visualReview: "decision2_pass" }, { clay: true, requireRelease: true }), 1);
  // Inconsistent payload: releaseReady=true despite failed technical or visual flags MUST exit 1!
  assert.equal(
    computeProduceExitCode(
      { technicalPassed: false, visualStatus: "passed", releaseReady: true, verdicts: { technical: { passed: false }, visual: { status: "passed", passed: true }, release: { ready: true, status: "ready" } } },
      { requireRelease: true },
    ),
    1,
  );
  assert.equal(
    computeProduceExitCode(
      { technicalPassed: true, visualStatus: "failed", releaseReady: true, verdicts: { technical: { passed: true }, visual: { status: "passed", passed: true }, release: { ready: true, status: "ready" } } },
      { requireRelease: true },
    ),
    1,
  );
  assert.equal(
    computeProduceExitCode(
      { technicalPassed: true, visualStatus: "pending", releaseReady: true, verdicts: { technical: { passed: true }, visual: { status: "pending", passed: false }, release: { ready: true, status: "ready" } } },
      { requireRelease: true },
    ),
    1,
  );
});

test("CLI produce rejects --require-release combined with --clay or --dry-run (exit code 2)", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { fileURLToPath } = await import("node:url");
  const exec = promisify(execFile);
  const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/bluedraft-companion.mjs");
  for (const modeFlag of ["--clay", "--dry-run"]) {
    let err = null;
    try {
      await exec(process.execPath, [bin, "produce", "dummy.bp.toml", modeFlag, "--require-release", "--json"]);
    } catch (e) {
      err = e;
    }
    assert.ok(err, `Expected non-zero exit for produce ${modeFlag} --require-release`);
    assert.equal(err.code, 2);
    assert.match((err.stdout || err.stderr || ""), /cannot be combined/);
  }
});

test("Canonical verdict derivation agrees across CLI exit codes, summary output, and Studio normalizeProduceVerdicts on all contradictory reports", () => {
  const basePass = computeFinishStatus({
    technicalPassed: true,
    decisionQa: { status: "passed", blockers: [], uncertain: [], unassessed: [], referenceSha256: "ref1" },
    inventorySummary: { total: 1, bound: 1, omissions: [] },
    clayEvidence: {
      geometryChanged: false,
      clayModelSha256: "m1",
      currentRawSha256: "m1",
      reference: "refs/hero.jpg",
      referenceSha256: "ref1",
      currentReferenceSha256: "ref1",
    },
    photoMode: true,
  });

  const cloneBase = () => structuredClone(basePass);

  // Truth table of contradictory reports: every row MUST produce consistent verdicts across
  // `deriveCanonicalVerdicts`, `normalizeProduceVerdicts`, `computeProduceExitCode({ requireRelease: true })`,
  // `computeProduceExitCode({})` (default non-strict), and `formatProduceSummary()`!
  const cases = [
    {
      name: "clean pass",
      report: cloneBase(),
      expectRelease: "ready",
      expectStrictExit: 0,
      expectDefaultExit: 0,
      expectSummaryRe: /technical: PASS \| visual: PASSED .* \| release: READY/,
    },
    {
      name: "nested verdicts.visual.state=failed with stale ready=true",
      report: (() => {
        const r = cloneBase();
        r.verdicts.visual.state = "failed";
        return r;
      })(),
      expectRelease: "blocked",
      expectStrictExit: 1,
      expectDefaultExit: 1,
      expectSummaryRe: /visual: FAILED .* \| release: BLOCKED/,
    },
    {
      name: "top-level visualState=skipped with stale ready=true",
      report: (() => {
        const r = cloneBase();
        r.visualState = "skipped";
        return r;
      })(),
      expectRelease: "needs_visual_review",
      expectStrictExit: 1,
      expectDefaultExit: 0,
      expectSummaryRe: /visual: SKIPPED .* \| release: NEEDS_VISUAL_REVIEW/,
    },
    {
      name: "nested verdicts.visual.status=failed with stale ready=true",
      report: (() => {
        const r = cloneBase();
        r.verdicts.visual.status = "failed";
        return r;
      })(),
      expectRelease: "blocked",
      expectStrictExit: 1,
      expectDefaultExit: 1,
      expectSummaryRe: /visual: FAILED .* \| release: BLOCKED/,
    },
    {
      name: "nested verdicts.visual.uncertain non-empty with stale ready=true",
      report: (() => {
        const r = cloneBase();
        r.verdicts.visual.uncertain = ["Handle curvature ambiguous (p=0.52)"];
        return r;
      })(),
      expectRelease: "needs_visual_review",
      expectStrictExit: 1,
      expectDefaultExit: 0,
      expectSummaryRe: /visual: UNCERTAIN .* \| release: NEEDS_VISUAL_REVIEW/,
    },
    {
      name: "nested verdicts.visual.passed=false with stale ready=true",
      report: (() => {
        const r = cloneBase();
        r.verdicts.visual.passed = false;
        return r;
      })(),
      expectRelease: "needs_visual_review",
      expectStrictExit: 1,
      expectDefaultExit: 0,
      expectSummaryRe: /visual: PENDING .* \| release: NEEDS_VISUAL_REVIEW/,
    },
    {
      name: "top-level blockers non-empty with stale technicalPassed=true and ready=true",
      report: (() => {
        const r = cloneBase();
        r.blockers = ["verify_geo failed"];
        return r;
      })(),
      expectRelease: "blocked",
      expectStrictExit: 1,
      expectDefaultExit: 1,
      expectSummaryRe: /technical: FAIL \| .* \| release: BLOCKED/,
    },
    {
      name: "top-level releaseReady=false with passed visual",
      report: (() => {
        const r = cloneBase();
        r.releaseReady = false;
        return r;
      })(),
      expectRelease: "needs_visual_review",
      expectStrictExit: 1,
      expectDefaultExit: 0,
      expectSummaryRe: /release: NEEDS_VISUAL_REVIEW/,
    },
    {
      name: "top-level releaseStatus=blocked with passed visual",
      report: (() => {
        const r = cloneBase();
        r.releaseStatus = "blocked";
        return r;
      })(),
      expectRelease: "blocked",
      expectStrictExit: 1,
      expectDefaultExit: 1,
      expectSummaryRe: /release: BLOCKED/,
    },
  ];

  for (const c of cases) {
    const canon = deriveCanonicalVerdicts(c.report);
    const studio = normalizeProduceVerdicts(c.report);
    assert.deepEqual(studio, canon, `[${c.name}] Studio normalizeProduceVerdicts must equal deriveCanonicalVerdicts`);
    assert.equal(canon.release.status, c.expectRelease, `[${c.name}] release.status`);
    assert.equal(canon.release.ready, c.expectRelease === "ready", `[${c.name}] release.ready`);
    assert.equal(
      computeProduceExitCode(c.report, { requireRelease: true }),
      c.expectStrictExit,
      `[${c.name}] strict exit code`,
    );
    assert.equal(
      computeProduceExitCode(c.report, { requireRelease: false }),
      c.expectDefaultExit,
      `[${c.name}] default non-strict exit code`,
    );
    assert.match(formatProduceSummary(c.report), c.expectSummaryRe, `[${c.name}] summary text`);
  }
});
