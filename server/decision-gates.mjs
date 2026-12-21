// Domain-agnostic Gemini Decision 2 gates for BlueDraft:
// - Stage 1: Single-sheet / ortho reference quality & panel role verification
// - Stage 3: Clay-to-reference form review gate
// - Stage 5: Multimodal production studio + live WebGPU visual QA gate
// - Spatial: Opt-in tri-state OptionSet.questions resolution (privacy-locked!)
// - Router : Deterministic build-failure repair classification
import fs from "node:fs/promises";
import path from "node:path";
import {
  createDecision,
  evaluateNoulChecklist,
  fileToDecisionInput,
  loadDecisionMedia,
  resolveDecisionConfig,
  toTriState,
} from "./decision-client.mjs";

async function writeReceipt(dir, filename, payload) {
  const checksDir = path.join(dir, "checks");
  await fs.mkdir(checksDir, { recursive: true });
  const dest = path.join(checksDir, filename);
  await fs.writeFile(dest, JSON.stringify(payload, null, 2) + "\n", "utf8");
  return dest;
}

async function exists(p) {
  try {
    return (await fs.stat(p)).isFile();
  } catch {
    return false;
  }
}

/**
 * Phase 1 — Gate 1: Stage 1 Concept Sheet & Reference Quality Gate (~150 ms).
 */
export async function runStage1SheetGate(dir, opts = {}) {
  const cfg = resolveDecisionConfig(opts);
  const refsDir = path.join(dir, "refs");
  const manifestPath = path.join(refsDir, "sheet_manifest.json");
  let manifest = null;
  if (await exists(manifestPath)) {
    try {
      manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    } catch { /* ignore */ }
  }

  if (!cfg.enabled) {
    return {
      schema: "bluedraft.decision-gate.v1",
      gate: "stage1",
      model: cfg.model,
      status: "skipped",
      passed: null,
      reason: "GEMINI_API_KEY not set (offline-first default)",
      elapsedMs: 0,
    };
  }

  const input = [
    {
      type: "text",
      text: "You are auditing concept and orthographic reference images for a 3D parametric CAD assembly. Evaluate every question strictly and objectively.",
    },
  ];

  const panelNames = [];
  if (manifest?.sheet_file && (await exists(path.join(refsDir, manifest.sheet_file)))) {
    input.push(
      ...(await fileToDecisionInput(path.join(refsDir, manifest.sheet_file), {
        label: `Master concept sheet (${manifest.grid?.join("x") || "multi-panel"}): ${manifest.sheet_file}`,
      })),
    );
  }
  const viewFiles = manifest?.views?.length
    ? manifest.views.map((v) => ({ name: v.name, file: path.join(refsDir, v.file) }))
    : ["hero.jpg", "front.jpg", "side.jpg", "back.jpg"].map((f) => ({
        name: f.replace(/\.[^.]+$/, ""),
        file: path.join(refsDir, f),
      }));

  for (const vf of viewFiles) {
    if (await exists(vf.file)) {
      panelNames.push(vf.name);
      input.push(
        ...(await fileToDecisionInput(vf.file, {
          label: `Panel '${vf.name}':`,
        })),
      );
    }
  }
  if (!panelNames.length) {
    return {
      schema: "bluedraft.decision-gate.v1",
      gate: "stage1",
      model: cfg.model,
      status: "skipped",
      passed: null,
      reason: "No reference images found in refs/",
      elapsedMs: 0,
    };
  }

  const questions = {
    consistent_design: {
      type: "noul",
      instructions:
        "Do all shown views depict the exact same physical product design, proportions, material split, and control layout?",
    },
    clean_studio_backdrop: {
      type: "noul",
      instructions:
        "Are all reference views on a clean studio backdrop free of human hands, cluttered props, text callouts, dimension arrows, or watermarks?",
    },
    ortho_views_flat: {
      type: "noul",
      instructions:
        "Are the orthographic elevation panels (front, side, back — excluding any 3/4 hero view) truly flat straight-on orthographic views without obvious 3D perspective taper or tilt?",
    },
    side_facing: {
      type: "choice",
      instructions: "In the 'side' profile view (if present), which horizontal direction is the front face of the product pointing?",
      criteria: {
        facing_left: "Front face points to the left side of the image.",
        facing_right: "Front face points to the right side of the image.",
        symmetric_or_unclear: "Side profile is symmetric front-to-back or no side panel is shown.",
      },
    },
  };

  const rubric = {
    consistent_design: { expect: true, summary: "All views depict one consistent design and layout" },
    clean_studio_backdrop: { expect: true, summary: "Views are free of clutter, hands, text callouts, and watermarks" },
    ortho_views_flat: { expect: true, summary: "Orthographic panels are flat without perspective distortion" },
  };

  for (const name of panelNames.slice(0, 6)) {
    questions[`role_${name}`] = {
      type: "choice",
      instructions: `Identify the actual camera angle shown in panel '${name}'.`,
      criteria: {
        hero_3q: "Angled 3/4 perspective hero studio shot.",
        front: "Straight-on front elevation.",
        back: "Straight-on rear/back elevation.",
        side: "Straight-on left or right side profile.",
        top_or_detail: "Top-down plan view, open/interior view, or multi-element kit layout.",
      },
    };
  }

  const resp = await createDecision({ input, questions, ...opts });
  if (resp.status !== "ok") {
    const out = {
      schema: "bluedraft.decision-gate.v1",
      gate: "stage1",
      model: resp.model,
      status: resp.status,
      passed: null,
      reason: resp.reason,
      elapsedMs: resp.elapsedMs,
    };
    await writeReceipt(dir, "decision_stage1.json", out);
    return out;
  }

  const evalRes = evaluateNoulChecklist(resp.answers, rubric, opts);
  const roleMismatches = [];
  for (const name of panelNames.slice(0, 6)) {
    const actual = resp.answers?.[`role_${name}`]?.choice;
    const low = name.toLowerCase();
    const expected = low.includes("hero")
      ? "hero_3q"
      : low === "front"
        ? "front"
        : low === "back" || low === "rear"
          ? "back"
          : low === "side" || low === "left" || low === "right"
            ? "side"
            : null;
    if (expected && actual && actual !== expected) {
      roleMismatches.push({ panel: name, expected, detected: actual });
    }
  }

  const finalBlockers = [
    ...evalRes.blockers,
    ...roleMismatches.map((m) => ({
      id: `role_${m.panel}`,
      summary: `Panel '${m.panel}' expected '${m.expected}' but detected '${m.detected}'`,
    })),
  ];
  const status = finalBlockers.length ? "failed" : evalRes.uncertain.length ? "escalate" : "passed";
  const receipt = {
    schema: "bluedraft.decision-gate.v1",
    gate: "stage1",
    model: resp.model,
    status,
    passed: status === "passed",
    elapsedMs: resp.elapsedMs,
    sideFacing: resp.answers?.side_facing?.choice || null,
    roleMismatches,
    blockers: finalBlockers,
    uncertain: evalRes.uncertain,
    probabilities: evalRes.probabilities,
    answers: resp.answers,
  };
  await writeReceipt(dir, "decision_stage1.json", receipt);
  return receipt;
}

/**
 * Phase 1 — Gate 2: Stage 3 Clay Form Review Gate (~160 ms).
 */
export async function runStage3ClayGate(dir, claySpec, { referencePath, sheetPath, comparisonPath }, opts = {}) {
  const cfg = resolveDecisionConfig(opts);
  if (!cfg.enabled) {
    return {
      schema: "bluedraft.decision-gate.v1",
      gate: "stage3",
      model: cfg.model,
      status: "skipped",
      passed: null,
      reason: "GEMINI_API_KEY not set (offline-first default)",
      elapsedMs: 0,
    };
  }

  const input = [
    {
      type: "text",
      text: `You are inspecting a neutral-clay 3D CAD geometry preview against its reference image. Focus ONLY on 3D form, silhouette, openings, proportions, and surface cleanliness (ignore textures/colors). Specific form question: ${claySpec.question}`,
    },
    ...(await fileToDecisionInput(referencePath, { label: "Reference image:" })),
    ...(await fileToDecisionInput(sheetPath, {
      label: "4-tile clay review sheet (top-left: matched angle, top-right: reverse, bottom-left: grazing light, bottom-right: discrepancy crop):",
    })),
  ];
  if (comparisonPath && (await exists(comparisonPath))) {
    input.push(...(await fileToDecisionInput(comparisonPath, { label: "Registered edge comparison & worst crop:" })));
  }

  const questions = {
    answers_form_question: {
      type: "noul",
      instructions: `Does the clay 3D geometry satisfactorily match the reference regarding: ${claySpec.question}`,
    },
    overall_proportions_match: {
      type: "noul",
      instructions: "Do the overall height, width, depth, and silhouette proportions of the clay model match the reference image?",
    },
    controls_and_openings_match: {
      type: "noul",
      instructions: "Are primary openings, recesses, buttons, dials, handles, and protruding features present in the right positions?",
    },
    clean_surface_under_grazing_light: {
      type: "noul",
      instructions: "Under the grazing-light tile (bottom-left), are the sculpted surfaces smooth and free of jagged spikes, torn triangles, or unintended steps?",
    },
    no_stray_floating_geometry: {
      type: "noul",
      instructions: "Is the clay model completely free of stray floating blocks, unintended protruding cutters, or detached debris?",
    },
    reverse_view_coherent: {
      type: "noul",
      instructions: "Does the reverse/rear angle (top-right) form a complete, closed, coherent back surface with no open missing faces?",
    },
  };

  const rubric = {
    answers_form_question: { expect: true, summary: `Form question: ${claySpec.question}` },
    overall_proportions_match: { expect: true, summary: "Overall silhouette & proportions match reference" },
    controls_and_openings_match: { expect: true, summary: "Primary openings, recesses, and controls match reference" },
    clean_surface_under_grazing_light: { expect: true, summary: "Surfaces are clean under grazing light" },
    no_stray_floating_geometry: { expect: true, summary: "No stray floating geometry or protruding cutters" },
    reverse_view_coherent: { expect: true, summary: "Reverse view is closed and coherent" },
  };

  const resp = await createDecision({ input, questions, ...opts });
  if (resp.status !== "ok") {
    const out = {
      schema: "bluedraft.decision-gate.v1",
      gate: "stage3",
      model: resp.model,
      status: resp.status,
      passed: null,
      reason: resp.reason,
      elapsedMs: resp.elapsedMs,
    };
    await writeReceipt(dir, "decision_stage3.json", out);
    return out;
  }

  const evalRes = evaluateNoulChecklist(resp.answers, rubric, opts);
  const receipt = {
    schema: "bluedraft.decision-gate.v1",
    gate: "stage3",
    model: resp.model,
    question: claySpec.question,
    elapsedMs: resp.elapsedMs,
    ...evalRes,
    answers: resp.answers,
  };
  await writeReceipt(dir, "decision_stage3.json", receipt);
  return receipt;
}

/**
 * Phase 1 — Gate 3: Stage 5 Multimodal Production Visual QA Gate (~200 ms).
 */
export async function runStage5VisualQaGate(
  dir,
  { blueprint = null, captures = [], browserScreenshots = [], referencePath = null, clayEvidence = null, photoInventory = null, pairedCropsPath = null } = {},
  opts = {},
) {
  const cfg = resolveDecisionConfig(opts);
  if (!cfg.enabled) {
    return {
      schema: "bluedraft.decision-gate.v1",
      gate: "stage5",
      model: cfg.model,
      status: "skipped",
      passed: null,
      reason: "GEMINI_API_KEY not set (offline-first default)",
      elapsedMs: 0,
    };
  }

  const hasDisplays = Boolean(blueprint?.sim?.displays?.length);
  const hasGlass = (blueprint?.parts || []).some((p) => String(p?.material_class || "").toLowerCase() === "glass_optic");
  const hasPoses = captures.some((c) => path.basename(c).startsWith("pose-"));

  const input = [
    {
      type: "text",
      text: `You are an adversarial 3D product QA supervisor auditing final studio path-traced renders and live WebGPU Bluedraft screenshots for "${blueprint?.name || path.basename(dir)}". Flag any real visual, material, decal, glass, display, explode, grounding, or UI defect.`,
    },
  ];

  let hasReference = false;
  let loadedReferenceSha256 = null;
  let loadedReferencePayloadSha256 = null;
  let referenceResized = false;
  if (referencePath && (await exists(referencePath))) {
    // Load & hash from ONE immutable source buffer (including the sips resize path) so receipt digest
    // and attached model input bytes can NEVER diverge!
    const loadedRef = await loadDecisionMedia(referencePath, { label: "Reference hero image:" }).catch(() => null);
    if (loadedRef && loadedRef.items.length > 0 && loadedRef.bytes > 0) {
      loadedReferenceSha256 = loadedRef.sourceSha256;
      loadedReferencePayloadSha256 = loadedRef.payloadSha256;
      referenceResized = loadedRef.resized;
      input.push(...loadedRef.items);
      hasReference = true;
    }
  }
  if (pairedCropsPath && (await exists(pairedCropsPath))) {
    input.push(...(await fileToDecisionInput(pairedCropsPath, {
      label: "Paired full-resolution Reference (left) vs Matched Render (right) detail crops for required photo_inventory items:",
    })));
  }
  const hasMatchedShot = captures.some((c) => path.basename(c) === "matched.png");
  for (const rel of captures.slice(0, 6)) {
    const abs = path.isAbsolute(rel) ? rel : path.join(dir, rel);
    if (await exists(abs)) {
      const base = path.basename(abs);
      const lbl = base === "matched.png"
        ? "Matched-angle studio render (same camera azimuth/elevation/FOV as clay review & reference):"
        : `Studio render (${base}):`;
      input.push(...(await fileToDecisionInput(abs, { label: lbl })));
    }
  }
  for (const shot of browserScreenshots.slice(0, 4)) {
    const abs = path.isAbsolute(shot) ? shot : path.join(dir, shot);
    if (await exists(abs)) {
      input.push(...(await fileToDecisionInput(abs, { label: `Live Bluedraft WebGPU screenshot (${path.basename(abs)}):` })));
    }
  }

  if (input.length <= 1) {
    return {
      schema: "bluedraft.decision-gate.v1",
      gate: "stage5",
      model: cfg.model,
      status: "skipped",
      passed: null,
      reason: "No render or browser captures available for visual QA",
      elapsedMs: 0,
    };
  }

  const unassessed = [];
  const questions = {};
  const rubric = {};
  const visibleInvItems = Array.isArray(photoInventory?.items)
    ? photoInventory.items.filter(i => {
        const prio = String(i?.priority || "").toLowerCase();
        const st = String(i?.status || "").toLowerCase();
        return (prio === "critical" || prio === "high") && st !== "inferred_proxy" && st !== "accepted_exception";
      })
    : [];
  if (hasReference) {
    const invItems = visibleInvItems.map(i => `${i.id ? `[${i.id}] ` : ""}${i.label || i.id}`);
    const invNote = invItems.length
      ? ` Specifically verify EVERY ONE of these required visible reference features is present with realistic surface texture/wear rather than flat untextured solids: ${invItems.join("; ")}.`
      : "";
    questions.faithful_to_reference = {
      type: "noul",
      instructions: (hasMatchedShot
        ? "Compare the matched-angle studio render (matched.png) directly against the Reference hero image. Does the final 3D product silhouette, material texture/wear, secondary details, and component layout faithfully match the reference?"
        : "Compare the studio renders against the Reference hero image. Does the final 3D product silhouette, material texture/wear, secondary details, and component layout faithfully match the reference?") + invNote,
    };
    rubric.faithful_to_reference = { expect: true, summary: "Final model matches reference silhouette, details, and material texture/wear" };
  } else {
    unassessed.push("faithful_to_reference");
  }
  const requiredDecals = visibleInvItems
    .filter(i => String(i?.representation || "").toLowerCase().includes("decal"))
    .map(i => i.label || i.id);
  Object.assign(questions, {
    grounded_with_clean_shadow: {
      type: "noul",
      instructions: "Is the product properly grounded on the studio floor with a natural contact shadow (not floating in mid-air or sunk into the floor)?",
    },
    materials_and_shading_clean: {
      type: "noul",
      instructions: "Are PBR metals, plastics, and finishes free of harsh fireflies, pitch-black shadow crush, UV stretching, Z-fighting, or broken shading artifacts?",
    },
    decals_and_graphics_clean: {
      type: "noul",
      instructions: requiredDecals.length
        ? `Are ALL required visible graphics/decals actually present, upright, sharp, and properly aligned (fail if any required graphic is missing): ${requiredDecals.join("; ")}?`
        : "Are any visible logos, markings, or text decals upright, sharp, and properly aligned (pass if no decals are present)?",
    },
    explode_view_clean: {
      type: "noul",
      instructions: "If an exploded WebGPU screenshot is shown, do parts separate cleanly with no broken ghosting or detached screen/glass overlays left floating in the wrong place (pass if no explode screenshot)?",
    },
    ui_chrome_unobstructed: {
      type: "noul",
      instructions: "In the live Bluedraft WebGPU screenshots, is the UI legible with no overlapping buttons, clipped labels, or broken canvas framing?",
    },
  });

  Object.assign(rubric, {
    grounded_with_clean_shadow: { expect: true, summary: "Product is properly grounded on studio floor" },
    materials_and_shading_clean: { expect: true, summary: "Materials and shading are free of artifacts/Z-fighting/fireflies" },
    decals_and_graphics_clean: { expect: true, summary: "Visible decals/markings are upright and sharp" },
    explode_view_clean: { expect: true, summary: "Exploded view separates parts cleanly without ghosting" },
    ui_chrome_unobstructed: { expect: true, summary: "Bluedraft UI has no overlapping or clipped controls" },
  });

  if (hasGlass) {
    questions.glass_clear_not_hazy = {
      type: "noul",
      instructions: "Are clear optical glass covers transparent and crisp without milky opaque haze blocking the interior/display behind them?",
    };
    rubric.glass_clear_not_hazy = { expect: true, summary: "Optical glass is transparent without opaque haze" };
  }
  if (hasDisplays) {
    questions.live_display_widgets_visible = {
      type: "noul",
      instructions: "In the live Bluedraft WebGPU screenshots, is the interactive screen/display clearly illuminated with legible, unclipped widgets and text?",
    };
    rubric.live_display_widgets_visible = { expect: true, summary: "Live interactive display widgets are visible and unclipped" };
  }
  if (hasPoses) {
    const jointSummary = (blueprint?.joints || [])
      .map((j) => {
        const range = Array.isArray(j.range) ? `[${j.range.join("..")}]` : "";
        const parts = Array.isArray(j.part_ids) ? j.part_ids.join(",") : "";
        return `${j.id || "joint"} (${j.kind || "move"} ${range} on ${parts || "assembly"})`;
      })
      .filter(Boolean)
      .join("; ");
    const intentNote = jointSummary
      ? ` Declared blueprint motion joints: ${jointSummary}. Intentional translations/lifts/openings along those declared joints are expected behavior, not broken detached parts.`
      : "";
    questions.posed_renders_coherent = {
      type: "noul",
      instructions: `Do the articulated pose render(s) show clean mechanical motion matching the declared joints without unintended collisions or broken detached parts?${intentNote}`,
    };
    rubric.posed_renders_coherent = { expect: true, summary: "Articulated pose renders show clean coherent motion" };
  }

  const resp = await createDecision({ input, questions, ...opts });
  if (resp.status !== "ok") {
    const out = {
      schema: "bluedraft.decision-gate.v1",
      gate: "stage5",
      model: resp.model,
      status: resp.status,
      passed: null,
      reason: resp.reason,
      elapsedMs: resp.elapsedMs,
    };
    await writeReceipt(dir, "decision_stage5.json", out);
    return out;
  }

  const evalRes = evaluateNoulChecklist(resp.answers, rubric, opts);
  const receipt = {
    schema: "bluedraft.decision-gate.v1",
    gate: "stage5",
    model: resp.model,
    elapsedMs: resp.elapsedMs,
    referencePath: hasReference ? path.relative(dir, referencePath) : null,
    referenceSha256: hasReference ? loadedReferenceSha256 : null,
    referencePayloadSha256: hasReference ? loadedReferencePayloadSha256 : null,
    referenceResized: hasReference ? referenceResized : false,
    matchedRender: hasMatchedShot ? "renders/matched.png" : null,
    clayEvidence: clayEvidence || null,
    unassessed,
    ...evalRes,
    answers: resp.answers,
  };
  await writeReceipt(dir, "decision_stage5.json", receipt);
  return receipt;
}

/**
 * Phase 2 — BlueDraft Spatial Opt-In Tri-State Auto-Triage (`OptionSet.questions -> Answer`).
 * Privacy-locked: refuses to transmit private captures unless `allowCaptureUpload: true`
 * (or `BLUEDRAFT_DECISION_ALLOW_CAPTURE=1`) is explicitly granted by the user.
 */
export async function runSpatialTriageGate(dir, { optionSet, mediaPaths = [], allowCaptureUpload = false } = {}, opts = {}) {
  const cfg = resolveDecisionConfig(opts);
  const consent = allowCaptureUpload === true || process.env.BLUEDRAFT_DECISION_ALLOW_CAPTURE === "1";
  if (!consent) {
    return {
      schema: "bluedraft.decision-gate.v1",
      gate: "spatial",
      model: cfg.model,
      status: "skipped",
      reason: "Privacy lock: private spatial captures remain strictly local unless --allow-capture-upload is explicitly set.",
      answers: {},
      elapsedMs: 0,
    };
  }
  if (!cfg.enabled) {
    return {
      schema: "bluedraft.decision-gate.v1",
      gate: "spatial",
      model: cfg.model,
      status: "skipped",
      reason: "GEMINI_API_KEY not set (offline-first default)",
      answers: {},
      elapsedMs: 0,
    };
  }
  const qMap = optionSet?.questions || {};
  const claims = Array.isArray(optionSet?.claims) ? optionSet.claims.filter((c) => c && c.id && c.decision == null) : [];
  const entries = Object.entries(qMap);
  if (!entries.length && !claims.length) {
    return {
      schema: "bluedraft.decision-gate.v1",
      gate: "spatial",
      model: cfg.model,
      status: "skipped",
      reason: "OptionSet contains no pending questions",
      answers: {},
      elapsedMs: 0,
    };
  }

  let resolvedMedia = [...mediaPaths];
  if (!resolvedMedia.length && dir) {
    const refDir = path.join(dir, "refs");
    const refFiles = await fs.readdir(refDir).catch(() => []);
    for (const f of refFiles.sort()) {
      if (/\.(jpe?g|png|webp)$/i.test(f)) resolvedMedia.push(path.join(refDir, f));
    }
  }

  const input = [
    {
      type: "text",
      text: "You are resolving structural evidence questions for a 3D physical capture reconstruction. Answer strictly from what is directly visible in the provided capture media; never guess unseen geometry.",
    },
  ];
  for (const mp of resolvedMedia.slice(0, 6)) {
    if (await exists(mp)) {
      input.push(...(await fileToDecisionInput(mp, { label: `Capture media (${path.basename(mp)}):` })));
    }
  }

  const questions = {};
  for (const [id, prompt] of entries) {
    questions[id] = {
      type: "noul",
      instructions: String(prompt),
    };
  }
  for (const c of claims) {
    if (Array.isArray(c.choices) && c.choices.length >= 2) {
      const criteria = {};
      for (const ch of c.choices) criteria[String(ch)] = "";
      questions[c.id] = {
        type: "choice",
        instructions: String(c.message || `Select the best interpretation choice for ${c.id}.`),
        criteria,
      };
    } else {
      questions[c.id] = {
        type: "noul",
        instructions: String(c.message || `Confirm ${c.id}?`),
      };
    }
  }

  const resp = await createDecision({ input, questions, ...opts });
  if (resp.status !== "ok") {
    const out = {
      schema: "bluedraft.decision-gate.v1",
      gate: "spatial",
      model: resp.model,
      status: resp.status,
      reason: resp.reason,
      answers: {},
      elapsedMs: resp.elapsedMs,
    };
    await writeReceipt(dir, "decision_spatial.json", out);
    return out;
  }

  const hi = opts.hi ?? 0.85;
  const lo = opts.lo ?? 0.15;
  const resolvedAnswers = {};
  const probabilities = {};
  const unresolvedIds = [];
  for (const [id] of entries) {
    const p = typeof resp.answers?.[id]?.noul === "number" ? resp.answers[id].noul : NaN;
    probabilities[id] = Number.isFinite(p) ? Number(p.toFixed(3)) : null;
    const tri = toTriState(p, { hi, lo });
    resolvedAnswers[id] = tri;
    if (tri === "unknown") unresolvedIds.push(id);
  }
  for (const c of claims) {
    const ans = resp.answers?.[c.id];
    if (ans?.type === "choice") {
      const conf = typeof ans.confidence === "number" ? ans.confidence : NaN;
      probabilities[c.id] = Number.isFinite(conf) ? Number(conf.toFixed(3)) : null;
      resolvedAnswers[c.id] = Number.isFinite(conf) && conf >= 0.70 ? ans.choice : "unknown";
      if (resolvedAnswers[c.id] === "unknown") unresolvedIds.push(c.id);
    } else {
      const p = typeof ans?.noul === "number" ? ans.noul : NaN;
      probabilities[c.id] = Number.isFinite(p) ? Number(p.toFixed(3)) : null;
      const tri = toTriState(p, { hi, lo });
      resolvedAnswers[c.id] = tri;
      if (tri === "unknown") unresolvedIds.push(c.id);
    }
  }

  const receipt = {
    schema: "bluedraft.decision-gate.v1",
    gate: "spatial",
    model: resp.model,
    status: unresolvedIds.length ? "escalate" : "passed",
    passed: unresolvedIds.length === 0,
    elapsedMs: resp.elapsedMs,
    thresholds: { hi, lo },
    resolvedAnswers,
    unresolvedIds,
    probabilities,
  };
  await writeReceipt(dir, "decision_spatial.json", receipt);
  return receipt;
}

/**
 * Phase 2 — Deterministic Build/Verify Failure Repair Router (~120 ms).
 * Classifies build/verify diagnostics into deterministic CLI auto-remediations vs coding-LLM edits.
 */
export async function runRepairRouterGate(dir, diagnosticsText, opts = {}) {
  const cfg = resolveDecisionConfig(opts);
  const text = String(diagnosticsText || "").slice(0, 12000);

  // Pure deterministic fast-path works offline too!
  const deterministicRoute = (() => {
    const low = text.toLowerCase();
    if (low.includes("blueprint_drift") && !low.includes("floating_parts") && !low.includes("z_fighting")) {
      return { route: "sync_bounds", command: "bluedraft build <spec> --sync-bounds --strict" };
    }
    if (low.includes("texel_density_mismatch") || low.includes("decal_low_texel_density")) {
      return { route: "texel_balance", command: "Adjust atlas_groups resolution / enable auto_balance_texels in bake_config.json" };
    }
    if (low.includes("optical_atlas_waste") || low.includes("display_atlas")) {
      return { route: "auto_display_atlas", command: "Re-run bluedraft build to auto-split dedicated 1024px display atlas" };
    }
    if (low.includes("silhouette iou") && low.includes("ortho")) {
      return { route: "regen_or_fit_ortho", command: "Run bluedraft fit-vars or verify refs/ ortho alignment" };
    }
    return null;
  })();

  if (!cfg.enabled) {
    return {
      schema: "bluedraft.decision-gate.v1",
      gate: "router",
      model: cfg.model,
      status: deterministicRoute ? "passed" : "skipped",
      route: deterministicRoute?.route || "coding_llm",
      deterministic: Boolean(deterministicRoute),
      suggestedAction: deterministicRoute?.command || "Escalate to coding LLM for blueprint/geometry patch",
      reason: "Offline heuristic router (GEMINI_API_KEY not set)",
      elapsedMs: 0,
    };
  }

  const resp = await createDecision({
    input: [{ type: "text", text: `BlueDraft build/verification failure log:\n${text}` }],
    questions: {
      repair_route: {
        type: "choice",
        instructions: "Classify the root cause of this BlueDraft failure into the narrowest safe remediation route.",
        criteria: {
          sync_bounds: "Only numeric blueprint_drift P1s where compiled geometry bounds drifted from literal .bp.toml sizes (fixable via --sync-bounds).",
          texel_balance: "Texel density mismatch, VRAM budget overshoot, or low decal px/mm fixable strictly in bake_config.json atlas sizing.",
          auto_display_atlas: "Optical glass or live display sharing the main atlas (fixable via exclude_from_atlas / dedicated display group).",
          regen_ortho: "Reference orthographic image itself is tilted, swapped, or inconsistent with the other views.",
          coding_llm: "True 3D geometry defect (floating_parts, Z-fighting, swept kinematic collision, non-manifold mesh, or Sculta/TOML logic error) requiring a code edit.",
        },
      },
      safe_for_auto_heal: {
        type: "noul",
        instructions: "Can this failure be resolved purely by a deterministic config/CLI action without editing 3D Sculta geometry?",
      },
    },
    ...opts,
  });

  if (resp.status !== "ok") {
    const out = {
      schema: "bluedraft.decision-gate.v1",
      gate: "router",
      model: resp.model,
      status: "error",
      route: deterministicRoute?.route || "coding_llm",
      reason: resp.reason,
      elapsedMs: resp.elapsedMs,
    };
    await writeReceipt(dir, "decision_router.json", out);
    return out;
  }

  const route = resp.answers?.repair_route?.choice || "coding_llm";
  const autoHealProb = resp.answers?.safe_for_auto_heal?.noul ?? 0;
  const deterministic = route !== "coding_llm" && autoHealProb >= 0.85;
  const receipt = {
    schema: "bluedraft.decision-gate.v1",
    gate: "router",
    model: resp.model,
    status: "passed",
    route: deterministic ? route : "coding_llm",
    rawChoice: route,
    autoHealProb: Number(autoHealProb.toFixed(3)),
    deterministic,
    elapsedMs: resp.elapsedMs,
  };
  await writeReceipt(dir, "decision_router.json", receipt);
  return receipt;
}
