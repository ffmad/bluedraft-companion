import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  evaluateMotionSafety,
  publishStageAtomic,
  recoverAcceptedPointer,
} from "../server/brain-capture.mjs";
import { buildBlueprintToml } from "../server/brain-understand.mjs";
import { buildSpatialBrainUnderstanding } from "../server/spatial.mjs";
import { compileDesign, analyzeDesignPlanWithBrain } from "../server/design-plan.mjs";
import { DesignBrain } from "@bluedraft/brain";

function makeValidOrbitJson(overrides = {}) {
  return {
    object: {
      mode: "orbit",
      check_iou: 0.84,
      subject_check: {
        status: "consistent",
        action: "none",
        findings: [],
        metrics: {
          fg_tracks_tested: 42,
          fg_median_parallax_deg: 14.5,
          fg_vs_bg_rot_err_px: 3.2,
          fg_ray_diam_ratio: 0.35,
          check_iou: 0.84,
        },
      },
      ...overrides,
    },
  };
}

test("evaluateMotionSafety passes verified rigid orbit and fails closed on every audit bypass", () => {
  const ok = evaluateMotionSafety(makeValidOrbitJson());
  assert.equal(ok.safe, true);
  assert.equal(ok.status, "verified");

  // Missing / null / non-string sc.status (e.g. ["consistent"]) must fail closed!
  for (const badStatus of [undefined, null, "", ["consistent"], 123, {}]) {
    const v = makeValidOrbitJson();
    v.object.subject_check.status = badStatus;
    const res = evaluateMotionSafety(v);
    assert.equal(res.safe, false, `must reject bad sc.status: ${JSON.stringify(badStatus)}`);
    assert.equal(res.status, "unknown");
  }

  // tap_off_surface rejected in BOTH orbit and uncertain with canonical reason "tap_off_surface"
  for (const mode of ["orbit", "uncertain"]) {
    const v = makeValidOrbitJson({ mode });
    v.object.subject_check.findings = ["tap_off_surface"];
    const res = evaluateMotionSafety(v);
    assert.equal(res.safe, false, `tap_off_surface must fail in mode=${mode}`);
    assert.equal(res.status, "rejected");
    assert.equal(res.reason, "tap_off_surface");
  }

  // relative_motion stays strictly rejected with reason "relative_motion" (never confused with tap_off_surface)
  {
    const v = makeValidOrbitJson({ mode: "orbit" });
    v.object.subject_check.findings = ["subject_motion_vs_camera"];
    const res = evaluateMotionSafety(v);
    assert.equal(res.safe, false);
    assert.equal(res.status, "rejected");
    assert.equal(res.reason, "relative_motion");
  }

  // Combined failure (Codex Blocker 2): fg_ray_diam_ratio=3.0 + tap_off_surface MUST return "relative_motion", NOT "tap_off_surface"!
  {
    const v = makeValidOrbitJson({ mode: "orbit" });
    v.object.subject_check.metrics.fg_ray_diam_ratio = 3.0;
    v.object.subject_check.findings = ["tap_off_surface"];
    const res = evaluateMotionSafety(v);
    assert.equal(res.safe, false);
    assert.equal(res.reason, "relative_motion");
    assert.ok(res.vetoes.includes("relative_motion:fg_ray_diam_ratio"));
    assert.ok(res.vetoes.includes("tap_off_surface"));
  }

  // Conflicting duplicate check_iou (top-level 0.84 vs metrics 0.10) MUST fail closed!
  {
    const v = makeValidOrbitJson({ mode: "orbit", check_iou: 0.84 });
    v.object.subject_check.metrics.check_iou = 0.10;
    const res = evaluateMotionSafety(v);
    assert.equal(res.safe, false);
    assert.equal(res.reason, "conflicting_check_iou");
  }

  // Valid turntable with axis_fit=true passes; axis_fit=false fails closed!
  {
    const okTurn = makeValidOrbitJson({ mode: "turntable", axis_fit: true });
    assert.equal(evaluateMotionSafety(okTurn).safe, true);
    const badTurn = makeValidOrbitJson({ mode: "turntable", axis_fit: false });
    assert.equal(evaluateMotionSafety(badTurn).safe, false);
  }

  // Zero parallax + unstable_outline rejected in orbit too
  {
    const v = makeValidOrbitJson({ mode: "orbit" });
    v.object.subject_check.findings = ["unstable_outline"];
    v.object.subject_check.metrics.fg_median_parallax_deg = 0;
    const res = evaluateMotionSafety(v);
    assert.equal(res.safe, false);
    assert.equal(res.status, "rejected");
  }

  // Negative fg_ray_diam_ratio / extreme rot_err / non-array findings
  {
    const v = makeValidOrbitJson();
    v.object.subject_check.metrics.fg_ray_diam_ratio = -0.1;
    assert.equal(evaluateMotionSafety(v).safe, false);
  }
  {
    const v = makeValidOrbitJson();
    v.object.subject_check.metrics.fg_vs_bg_rot_err_px = 135;
    assert.equal(evaluateMotionSafety(v).safe, false);
  }
  {
    const v = makeValidOrbitJson();
    v.object.subject_check.findings = "not_an_array";
    assert.equal(evaluateMotionSafety(v).safe, false);
  }
});

test("publishStageAtomic reaps corrupt pid=-1 .reaping guard and serializes across symlinked paths + custom lockKey", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bd-cap-lock-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const stageA = path.join(root, "stageA");
  const stageB = path.join(root, "stageB");
  const finalDir = path.join(root, "out");
  await fs.mkdir(stageA, { recursive: true });
  await fs.mkdir(stageB, { recursive: true });
  await fs.writeFile(path.join(stageA, "marker.txt"), "A", "utf8");
  await fs.writeFile(path.join(stageB, "marker.txt"), "B", "utf8");

  // Inject dead primary lock + corrupt `{"pid": -1}` .reaping guard backdated > 1.6s!
  const lockDir = path.join(root, ".bd-lock-out");
  const reapGuard = `${lockDir}.reaping`;
  await fs.mkdir(lockDir, { recursive: true });
  await fs.writeFile(path.join(lockDir, "owner.json"), JSON.stringify({ pid: 999999, token: "dead" }), "utf8");
  await fs.mkdir(reapGuard, { recursive: true });
  await fs.writeFile(path.join(reapGuard, "owner.json"), JSON.stringify({ pid: -1, token: "corrupt" }), "utf8");
  const past = new Date(Date.now() - 2500);
  await fs.utimes(reapGuard, past, past);

  // Must reap corrupt `.reaping` guard cleanly and publish well under 1s!
  const t0 = Date.now();
  await publishStageAtomic(stageA, finalDir, null, { lockKey: "custom-key-1" });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 2500, `corrupt .reaping guard must reap promptly (took ${elapsed}ms)`);
  assert.equal(await fs.readFile(path.join(finalDir, "marker.txt"), "utf8"), "A");

  // Create a symlink alias to `root` and run publishStageAtomic (custom lockKey) concurrently with recoverAcceptedPointer!
  const aliasRoot = `${root}-alias`;
  await fs.symlink(root, aliasRoot);
  t.after(() => fs.rm(aliasRoot, { force: true }));

  const [pubRes, recRes] = await Promise.all([
    publishStageAtomic(stageB, path.join(aliasRoot, "out"), async () => {
      await new Promise((r) => setTimeout(r, 40));
    }, { lockKey: "custom-key-2" }),
    recoverAcceptedPointer(finalDir),
  ]);
  assert.ok(pubRes.generation);
  assert.ok(recRes.recovered || recRes.generation);
  assert.equal(await fs.readFile(path.join(finalDir, "marker.txt"), "utf8"), "B");
});

test("buildBlueprintToml emits valid native [layout] blueprint from component graph", () => {
  const toml = buildBlueprintToml({
    name: "Test Assembly",
    understanding: {
      subject: { bbox_px: [10, 10, 100, 120] },
      parts: [
        { id: 1, bbox_px: [20, 10, 60, 50], depth_mean: 0.42, depth_range: 0.12, fill_ratio: 0.85, area_px: 2500 },
        { id: 2, bbox_px: [10, 60, 100, 70], depth_mean: 0.45, depth_range: 0.16, fill_ratio: 0.90, area_px: 6000 },
      ],
      contacts_2d: [{ a: 1, b: 2, coaxial: true, seam_px: 40 }],
      pre_geometry_decisions: { coaxial_bridges: [] },
    },
  });
  assert.ok(toml && toml.includes("[layout]"), "must emit native [layout] blueprint");
  assert.ok(toml.includes("part_1") && toml.includes("part_2"));
});

test("spatial.mjs buildSpatialBrainUnderstanding runs Brain-First before emit-layout and writes spatial/brain_understanding.json", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bd-spatial-brain-test-"));
  const brainDir = path.join(root, "brain");
  const spatialDir = path.join(root, "spatial");
  await fs.mkdir(spatialDir, { recursive: true });
  const brain = new DesignBrain(brainDir, { modelDir: "off" });
  t.after(async () => {
    brain.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  await fs.writeFile(
    path.join(spatialDir, "observations.json"),
    JSON.stringify({
      depth: {
        objects: [
          { min_m: [-0.2, 0.0, 1.0], max_m: [0.2, 0.3, 1.2], cylindrical_score: 0.1, views: 3 },
          { min_m: [-0.15, 0.3, 1.02], max_m: [0.15, 0.6, 1.18], cylindrical_score: 0.1, views: 3 },
        ],
        patches: [],
        openings: [{ center_m: [0, 0.45, 1.1], size_m: [0.08, 0.08, 0.02], views: 2 }],
      },
    }),
    "utf8",
  );

  const summary = buildSpatialBrainUnderstanding(spatialDir, { brain });
  assert.equal(summary.advisory_only, true);
  assert.equal(summary.modality, "spatial");
  assert.equal(summary.components_analyzed, 2);
  // Strict unknown != verified: raw 3D openings without measured bg/depth metrics are NEVER fabricated as verified!
  assert.equal(summary.openings_verified, 0);
  assert.equal(summary.observed_openings_unverified, 1);
  assert.equal(summary.layout_parts, 2);
  const written = JSON.parse(await fs.readFile(path.join(spatialDir, "brain_understanding.json"), "utf8"));
  assert.equal(written.advisory_only, true);
  assert.equal(written.layout_proposal.parts.length, 2);
});

test("design-plan.mjs analyzeDesignPlanWithBrain and compileDesign run Brain checks BEFORE native files without breaking allowlist", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bd-design-brain-test-"));
  const brain = new DesignBrain(dir, { modelDir: "off" });
  t.after(async () => {
    brain.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const plan = {
    parts: [
      { id: "base", shape: "box", at: [0, 0, 0], size: [80, 20, 60], color: "#334455", finish: "metal" },
      { id: "cap", shape: "rounded", at: [0, 20, 0], size: [60, 12, 48], color: "#d0d8e0", finish: "satin", on: "base" },
      { id: "floater", shape: "box", at: [90, 50, 0], size: [10, 10, 10], color: "#884422", finish: "matte" },
    ],
  };

  const check = analyzeDesignPlanWithBrain(plan, { brain });
  assert.equal(check.advisory_only, true);
  assert.equal(check.modality, "blueprint");
  assert.equal(check.part_count, 3);
  assert.deepEqual(check.grounded_parts, ["part_base"]);
  assert.equal(check.support_links.length, 1);
  assert.deepEqual(check.floating_parts, ["floater"]);
  assert.equal(check.layout_proposal.parts.length, 3);

  let observedCheck = null;
  const compiled = compileDesign(plan, { name: "Brain Checked Widget", brain, onBrainCheck: (c) => { observedCheck = c; } });
  assert.deepEqual(Object.keys(compiled).sort(), ["bake_config.json", "root.bp.toml", "root.sculta"]);
  assert.equal(observedCheck.part_count, 3);
  assert.deepEqual(observedCheck.floating_parts, ["floater"]);

  // Causal pre-geometry gating when enforceBrainSupport is enabled
  assert.throws(
    () => compileDesign(plan, { name: "Strict Support Widget", brain, enforceBrainSupport: true }),
    /floating parts: floater/,
  );

  // Same-input / changed-prior / stale-digest consumer matrix through compileDesign
  let receiptSame = null;
  compileDesign(plan, {
    name: "Same Prior",
    brain,
    brainPlan: check.component_plan,
    sourceDigest: check.component_plan.source_digest,
    onBrainReceipt: (r) => { receiptSame = r; },
  });
  assert.equal(receiptSame.binding_valid, true);
  assert.equal(receiptSame.stale_plan, false);
  assert.equal(receiptSame.applied_ids.length, 3);
  assert.equal(receiptSame.rejected_ids.length, 0);

  // Changed prior: alter cap size in plan -> consumer receipt records real geometry delta!
  const changedPrior = structuredClone(check.component_plan);
  changedPrior.entities[1].geometry_hint.size_mm = [95, 25, 48];
  const { sha256Hex } = await import("@bluedraft/brain");
  const { plan_id: _pid, plan_digest: _pd, ...bodyChanged } = changedPrior;
  changedPrior.plan_digest = sha256Hex(bodyChanged);
  let receiptChanged = null;
  compileDesign(plan, {
    name: "Changed Prior",
    brain,
    brainPlan: changedPrior,
    sourceDigest: changedPrior.source_digest,
    onBrainReceipt: (r) => { receiptChanged = r; },
  });
  assert.ok(receiptChanged.geometry_deltas.some((d) => d.max_delta_mm >= 30), "changed prior must surface measurable geometry delta");

  // Stale digest rejected cleanly when rejectStaleBrainPlan=true
  assert.throws(
    () => compileDesign(plan, {
      name: "Stale Plan",
      brain,
      brainPlan: check.component_plan,
      sourceDigest: "f".repeat(64),
      rejectStaleBrainPlan: true,
    }),
    /stale or invalid/i,
  );
});

test("Full Studio brain-studio-plan prepares pre-geometry IR, detects stale sources, and reconciles solved receipts", async (t) => {
  const { prepareStudioBrainPlan, reconcileStudioPlanReceipt } = await import("../server/brain-studio-plan.mjs");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bd-studio-ir-test-"));
  const spatialDir = path.join(root, "spatial");
  await fs.mkdir(spatialDir, { recursive: true });
  const brain = new DesignBrain(path.join(root, "brain"), { modelDir: "off" });
  t.after(async () => {
    brain.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  await fs.writeFile(
    path.join(spatialDir, "observations.json"),
    JSON.stringify({
      depth: {
        objects: [
          { min_m: [-0.2, 0.0, 1.0], max_m: [0.2, 0.25, 1.2], views: 3 },
          { min_m: [-0.15, 0.25, 1.02], max_m: [0.15, 0.55, 1.18], views: 3 },
        ],
        patches: [],
        openings: [],
      },
    }),
  );

  const prep = await prepareStudioBrainPlan({ work: root, request: { name: "Studio Test", brief: "Two stacked blocks", photos: [] }, brain });
  assert.equal(prep.origin, "spatial/observations.json");
  assert.equal(prep.stale, false);
  assert.equal(prep.plan.entities.length, 2);

  // Reconcile solved Full Studio blueprint.json (applying part_1, omitting part_2)
  const receipt = reconcileStudioPlanReceipt({
    consumer: "full-studio",
    plan: prep.plan,
    blueprintJson: {
      parts: [{ id: "part_1", size: [400, 250, 200], pos: [0, 125, 0] }],
    },
    actualChecks: ["sculta_measure", "bluedraft_solve"],
    expectedSourceDigest: prep.source_digest,
  });
  assert.equal(receipt.binding_valid, true);
  assert.deepEqual(receipt.applied_ids, ["part_1"]);
  assert.equal(receipt.rejected_ids.length, 1);
  assert.equal(receipt.rejected_ids[0].id, "part_2");
});

test("evaluateCaptureLearningQuality rejects degenerate masks, ambiguous subject intent, empty parts, and unverified video motion", async () => {
  const { evaluateCaptureLearningQuality } = await import("../server/brain-studio-plan.mjs");
  const frame = { width: 100, height: 100 };
  const makeMask = (fgCount) => {
    const m = new Uint8Array(10000);
    for (let i = 0; i < fgCount; i++) m[i] = 255;
    return m;
  };
  const goodUnderstanding = {
    parts: [{ id: 1, role: "body" }],
    subject_intent: { needed: false },
  };

  // Valid photo capture passes
  const passPhoto = evaluateCaptureLearningQuality({
    frame,
    mask: makeMask(3500),
    understanding: goodUnderstanding,
    modality: "photo",
  });
  assert.equal(passPhoto.ok, true);
  assert.deepEqual(passPhoto.reasons, []);

  // Tiny coverage (<2%) rejected
  const tiny = evaluateCaptureLearningQuality({
    frame,
    mask: makeMask(100),
    understanding: goodUnderstanding,
    modality: "photo",
  });
  assert.equal(tiny.ok, false);
  assert.ok(tiny.reasons.includes("coverage_too_small"));

  // Full-frame flood (>92%) rejected
  const flood = evaluateCaptureLearningQuality({
    frame,
    mask: makeMask(9500),
    understanding: goodUnderstanding,
    modality: "photo",
  });
  assert.equal(flood.ok, false);
  assert.ok(flood.reasons.includes("coverage_too_large"));

  // Ambiguous multi-subject intent rejected
  const ambig = evaluateCaptureLearningQuality({
    frame,
    mask: makeMask(3500),
    understanding: { parts: [{ id: 1 }], subject_intent: { needed: true } },
    modality: "photo",
  });
  assert.equal(ambig.ok, false);
  assert.ok(ambig.reasons.includes("ambiguous_subject_intent"));

  // Video without verified motion safety rejected; verified passes
  const unverifiedVideo = evaluateCaptureLearningQuality({
    frame,
    mask: makeMask(3500),
    understanding: goodUnderstanding,
    modality: "video",
    safety: { safe: true, status: "unverified_preview" },
  });
  assert.equal(unverifiedVideo.ok, false);
  assert.ok(unverifiedVideo.reasons.includes("unverified_video_motion"));

  const verifiedVideo = evaluateCaptureLearningQuality({
    frame,
    mask: makeMask(3500),
    understanding: goodUnderstanding,
    modality: "video",
    safety: { safe: true, status: "verified" },
  });
  assert.equal(verifiedVideo.ok, true);
});

test("brain-studio-plan resolves private scopes cleanly, bounds prompt digests, and withdraws per-origin without wiping siblings", async (t) => {
  const {
    resolvePartMemoryScope,
    summarizeBrainPlanForPrompt,
    withdrawReviewedCaptureFromBrain,
    removeOriginsWithoutDismissalFromBrain,
  } = await import("../server/brain-studio-plan.mjs");
  const { photoPrint } = await import("@bluedraft/brain/photo-print.mjs");
  const { sha256Hex, buildComponentRelationshipPlan } = await import("@bluedraft/brain");

  // Scope normalization never leaks invalid 'global' or 'all' into projectKey()
  assert.equal(resolvePartMemoryScope({ scope: "global", spaceProject: null }).scope, "live");
  assert.equal(resolvePartMemoryScope({ scope: "all", spaceProject: "ws-wz2100" }).scope, "live");
  assert.equal(resolvePartMemoryScope({ scope: "wz2100", spaceProject: "ws-wz2100" }).scope, "wz2100");

  // Bounded prompt digest obeys hard character limit
  const bigPlan = buildComponentRelationshipPlan({
    modality: "photo",
    sourceDigest: "d".repeat(64),
    spanMm: 180,
    subjectBboxPx: [0, 0, 120, 120],
    coreParts: Array.from({ length: 20 }, (_, i) => ({
      id: i + 1,
      role: `part_${i + 1}`,
      bbox_px: [(i % 5) * 20, Math.floor(i / 5) * 20, 18, 18],
      depth_mean: 0.5,
      depth_range: [0.4, 0.6],
      area_frac: 0.05,
      meanFgProb: 0.9,
      touchesExterior: true,
    })),
  });
  const bounded = summarizeBrainPlanForPrompt(bigPlan, { origin: "test", maxChars: 1100 });
  assert.ok(JSON.stringify(bounded).length <= 1100);

  // Per-origin withdraw & archive pruning keep sibling donors intact
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bd-pm-helper-test-"));
  const brain = new DesignBrain(path.join(root, "brain"), { modelDir: "off" });
  t.after(async () => {
    brain.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  const solver = "e".repeat(64);
  const scope = resolvePartMemoryScope({ scope: "studio-test", spaceProject: "ws-studio-test", solver });
  const makeDonor = (seed, rawOrigin) => {
    let s = seed >>> 0;
    const next = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) >>> 24;
    const rgbBytes = Uint8Array.from({ length: 96 * 96 * 3 }, next);
    const vectors = new Float32Array(16 * 384);
    const labels = new Uint8Array(16);
    for (let i = 0; i < 16; i++) {
      const fg = i >= 5 && i <= 10;
      labels[i] = fg ? 1 : 0;
      vectors[i * 384 + (fg ? 10 : 80)] = 1;
    }
    return {
      origin: sha256Hex(`origin:${rawOrigin}`),
      revision: sha256Hex(`rev:${rawOrigin}`),
      rgb: sha256Hex(rgbBytes),
      print: photoPrint(rgbBytes, 96, 96),
      width: 4,
      height: 4,
      vectors,
      roles: ["background", "part_1"],
      labels,
      reviewed: true,
      consentBasis: "auto_approved",
    };
  };

  brain.partMemory.learn(scope, makeDonor(11, "proj-a/ref_hero.png"));
  brain.partMemory.learn(scope, makeDonor(22, "proj-b/ref_hero.png"));
  assert.equal(brain.partMemory.status(scope).count, 2);

  // Missing origin without clearAll: true MUST fail safely (prevent accidental scope wipe!)
  assert.throws(
    () => withdrawReviewedCaptureFromBrain({ brain, scope, origin: null }),
    /clearAll/,
  );

  // Per-origin withdraw removes ONLY proj-a, preserving proj-b!
  const wA = withdrawReviewedCaptureFromBrain({ brain, scope, origin: "proj-a/ref_hero.png" });
  assert.equal(wA.deleted, 1);
  assert.equal(brain.partMemory.status(scope).count, 1);

  // Exact target matching in reconcileStudioPlanReceipt must NOT match part_1 to part_10
  const { reconcileStudioPlanReceipt } = await import("../server/brain-studio-plan.mjs");
  const exactPlan = buildComponentRelationshipPlan({
    modality: "studio",
    sourceDigest: "e".repeat(64),
    coreParts: [{ id: 1, role: "base", size_mm: [40, 20, 40], pos_mm: [0, 10, 0] }],
  });
  const noSubstr = reconcileStudioPlanReceipt({
    consumer: "unit",
    plan: exactPlan,
    blueprintJson: { parts: [{ id: "part_10", size: [40, 20, 40], pos: [0, 10, 0] }] },
  });
  assert.equal(noSubstr.applied_ids.length, 0, "part_1 must never substring-match part_10");
  assert.equal(noSubstr.rejected_ids[0].id, "part_1");

  // Archive pruning removes proj-b WITHOUT stamping sticky dismissal
  const pB = removeOriginsWithoutDismissalFromBrain({
    brain,
    scope,
    removedOrigins: ["proj-b/ref_hero.png"],
  });
  assert.equal(pB.pruned, 1);
  assert.equal(brain.partMemory.status(scope).count, 0);

  // Because archive pruning did not stamp sticky dismissal, auto_approved can re-learn proj-b if unarchived
  const relearned = brain.partMemory.learn(scope, makeDonor(22, "proj-b/ref_hero.png"));
  assert.equal(relearned.stored, true);
});

test("Findings 5, 9, 10: spatial preserves >24 real 3D patches & survey delta_overlays, reconcile converts units & flags duplicate IDs, and teachOwnerConfirmedCapture blocks stale/null/unattended learning", async (t) => {
  const {
    prepareStudioBrainPlan,
    reconcileStudioPlanReceipt,
    teachOwnerConfirmedCapture,
    resolvePartMemoryScope,
  } = await import("../server/brain-studio-plan.mjs");
  const { photoPrint } = await import("@bluedraft/brain/photo-print.mjs");
  const { sha256Hex, buildComponentRelationshipPlan } = await import("@bluedraft/brain");

  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bd-int-findings-test-"));
  const spatialDir = path.join(root, "spatial");
  await fs.mkdir(spatialDir, { recursive: true });
  const brain = new DesignBrain(path.join(root, "brain"), { modelDir: "off" });
  t.after(async () => {
    brain.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  // Finding 5: 30 patches + interpretation.json must NOT truncate at 24, must NOT fabricate depth, and must set delta_overlays
  const patches = Array.from({ length: 30 }, (_, i) => ({
    center_m: [i * 0.25, 0.5, 1.0],
    size_m: [0.2, 1.0, 0.1],
    views: 3,
  }));
  await fs.writeFile(
    path.join(spatialDir, "observations.json"),
    JSON.stringify({ depth: { objects: [], patches, openings: [] } }),
    "utf8",
  );
  await fs.writeFile(
    path.join(spatialDir, "interpretation.json"),
    JSON.stringify({ source: "bundle", revision: "sp_rev_42", ready: true }),
    "utf8",
  );
  const spatialSummary = buildSpatialBrainUnderstanding(spatialDir, { brain, writeArtifact: false });
  assert.equal(spatialSummary.components_analyzed, 30, "must preserve >24 patches without slicing at 24");
  assert.equal(spatialSummary.plan_mode, "delta_overlays");
  assert.equal(spatialSummary.spatial_revision, "sp_rev_42");
  assert.ok(spatialSummary.interpretation_digest);
  assert.equal(spatialSummary.component_plan.producer, "spatial-brain-v2");

  // Finding 10: stale understanding.json falls through to fresh spatial/observations.json
  const stalePlan = buildComponentRelationshipPlan({
    modality: "photo",
    sourceDigest: "0".repeat(64),
    coreParts: [{ id: 1, role: "stale_part", size_mm: [100, 100, 100] }],
  });
  stalePlan.plan_digest = "f".repeat(64); // tampered/invalid digest
  await fs.writeFile(path.join(root, "understanding.json"), JSON.stringify({ component_plan: stalePlan }), "utf8");
  const recoveredPrep = await prepareStudioBrainPlan({ work: root, request: { name: "Fresh", photos: [] }, brain });
  assert.equal(recoveredPrep.origin, "spatial/observations.json");
  assert.equal(recoveredPrep.replaced_stale_origin, "understanding.json");
  assert.equal(recoveredPrep.valid, true);

  // Finding 10: reconcileStudioPlanReceipt converts units="m" -> mm and detects duplicate solved IDs
  const unitPlan = buildComponentRelationshipPlan({
    modality: "studio",
    sourceDigest: "7".repeat(64),
    coreParts: [{ id: 1, role: "base", size_mm: [400, 250, 200], pos_mm: [0, 125, 0] }],
  });
  const meterReceipt = reconcileStudioPlanReceipt({
    consumer: "unit",
    plan: unitPlan,
    blueprintJson: {
      units: "m",
      parts: [{ id: "part_1", size: [0.4, 0.25, 0.2], pos: [0, 0.125, 0] }],
    },
    expectedSourceDigest: "7".repeat(64),
  });
  assert.equal(meterReceipt.units, "m");
  assert.equal(meterReceipt.unit_scale_to_mm, 1000);
  assert.equal(meterReceipt.unique_solved_ids, true);
  assert.equal(meterReceipt.geometry_deltas[0].max_delta_mm, 0);

  const dupReceipt = reconcileStudioPlanReceipt({
    consumer: "unit",
    plan: unitPlan,
    blueprintJson: {
      units: "mm",
      parts: [
        { id: "part_1", size: [400, 250, 200] },
        { id: "part_1", size: [100, 100, 100] },
      ],
    },
    expectedSourceDigest: "7".repeat(64),
  });
  assert.equal(dupReceipt.unique_solved_ids, false);
  assert.deepEqual(dupReceipt.duplicate_actual_ids, ["part_1"]);
  assert.equal(dupReceipt.binding_valid, false);
  assert.equal(dupReceipt.applied_ids.length, 0);
  assert.equal(dupReceipt.rejected_ids[0].reason, "duplicate_actual_part_id");

  // Finding 9: teachOwnerConfirmedCapture rejects unconfirmed, unattended, null outputHash, and stale frame/revision
  const fw = 96, fh = 96;
  const rgbBytes = new Uint8Array(fw * fh * 3);
  for (let py = 0; py < fh; py++) {
    for (let px = 0; px < fw; px++) {
      const p = (py * fw + px) * 3;
      const inBox = px >= 24 && px < 72 && py >= 24 && py < 72;
      const leftHalf = px < 48;
      rgbBytes[p] = inBox ? (leftHalf ? 220 : 175) : (py < 48 ? 45 : 95);
      rgbBytes[p + 1] = inBox ? (py < 48 ? 195 : 140) : (leftHalf ? 60 : 120);
      rgbBytes[p + 2] = inBox ? 70 : 165;
    }
  }
  const rgbHash = sha256Hex(rgbBytes);
  const reviewedMask = new Uint8Array(fw * fh);
  for (let y = 24; y < 72; y++) {
    for (let x = 24; x < 72; x++) reviewedMask[y * fw + x] = 255;
  }
  const reviewedPlan = buildComponentRelationshipPlan({
    modality: "photo",
    sourceDigest: rgbHash,
    subjectBboxPx: [24, 24, 72, 72],
    coreParts: [{ id: 1, role: "body", bbox_px: [24, 24, 48, 48], touchesExterior: true, isPrimaryAnchor: true }],
  });
  const understanding = {
    parts: [{ id: 1, role: "body", bbox_px: [24, 24, 48, 48] }],
    subject_intent: { needed: false },
    component_plan: reviewedPlan,
  };
  const vectors = new Float32Array(16 * 384);
  for (let gy = 0; gy < 4; gy++) {
    for (let gx = 0; gx < 4; gx++) {
      const i = gy * 4 + gx;
      const isFg = gx >= 1 && gx <= 2 && gy >= 1 && gy <= 2;
      vectors[i * 384 + (isFg ? 12 : 70)] = 1;
    }
  }
  const decodedFrame = { width: fw, height: fh, rgbHash };
  const decodedField = { width: 4, height: 4, vectors, solver: "a".repeat(64) };
  const decodedFingerprint = { print: photoPrint(rgbBytes, fw, fh), crop: null };
  const teachScope = resolvePartMemoryScope({ scope: "owner-ws", spaceProject: "ws-owner-ws", solver: "a".repeat(64) });

  // Missing ownerConsent rejected
  await assert.rejects(
    () =>
      teachOwnerConfirmedCapture({
        brain,
        scope: teachScope,
        reviewedFrameHash: rgbHash,
        reviewedMask,
        understanding,
        expectedPlanRevision: reviewedPlan.revision,
        expectedOutputHash: "c".repeat(64),
        ownerConsent: false,
        decodedFrame,
        decodedField,
        decodedFingerprint,
      }),
    (err) => err.code === "MISSING_OWNER_CONSENT",
  );

  // Unattended auto_approved forbidden
  await assert.rejects(
    () =>
      teachOwnerConfirmedCapture({
        brain,
        scope: teachScope,
        reviewedFrameHash: rgbHash,
        reviewedMask,
        understanding,
        expectedPlanRevision: reviewedPlan.revision,
        expectedOutputHash: "c".repeat(64),
        ownerConsent: true,
        consentBasis: "auto_approved",
        decodedFrame,
        decodedField,
        decodedFingerprint,
      }),
    (err) => err.code === "UNATTENDED_LEARNING_FORBIDDEN",
  );

  // Null expectedOutputHash forbidden
  await assert.rejects(
    () =>
      teachOwnerConfirmedCapture({
        brain,
        scope: teachScope,
        reviewedFrameHash: rgbHash,
        reviewedMask,
        understanding,
        expectedPlanRevision: reviewedPlan.revision,
        expectedOutputHash: null,
        ownerConsent: true,
        decodedFrame,
        decodedField,
        decodedFingerprint,
      }),
    (err) => err.code === "MISSING_OUTPUT_HASH",
  );

  // Stale frame hash rejected
  await assert.rejects(
    () =>
      teachOwnerConfirmedCapture({
        brain,
        scope: teachScope,
        reviewedFrameHash: rgbHash,
        reviewedMask,
        understanding,
        expectedPlanRevision: reviewedPlan.revision,
        expectedOutputHash: "c".repeat(64),
        ownerConsent: true,
        decodedFrame: { width: fw, height: fh, rgbHash: "d".repeat(64) },
        decodedField,
        decodedFingerprint,
      }),
    (err) => err.code === "STALE_FRAME_HASH",
  );

  // Valid owner-confirmed exact reviewed frame/mask/revision/output succeeds cleanly!
  const taught = await teachOwnerConfirmedCapture({
    brain,
    scope: teachScope,
    reviewedFrameHash: rgbHash,
    reviewedMask,
    understanding,
    expectedPlanRevision: reviewedPlan.revision,
    expectedOutputHash: "c".repeat(64),
    ownerConsent: true,
    origin: "hero_confirmed.png",
    label: "Hero Confirmed",
    decodedFrame,
    decodedField,
    decodedFingerprint,
  });
  assert.equal(taught.ok, true);
  assert.equal(taught.stored, true);
  assert.equal(taught.outputHash, "c".repeat(64));
  assert.equal(taught.planRevision, reviewedPlan.revision);
});
