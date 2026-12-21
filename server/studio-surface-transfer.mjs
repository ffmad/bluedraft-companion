// Normal-path learned PBR surface transfer for Bluedraft builds.
//
// Applies ONLY explicitly opted-in, active, edition/branch-isolated learned surface
// calibration rules recalled from `brain.corrections` to unlocked eligible parts matching
// the exact physical `material_class`, strictly preserving:
//   - locked finishes (`keepFinish`, `look.locked`, `bake_config.locked_finish`, `style.locked`)
//   - optical & emissive surfaces (`glass_optic`, `emissive_led`, `exclude_from_atlas`, `emissive_strength > 0`)
//   - printed / decal / wear-protected surfaces (`preserve_print`, `preserve_wear`, `base_color_map`, `decals`, `sculta_decals`)
//   - unrelated material classes (metals, rubbers, etc.) and shared style entries (cloned per eligible part)
//   - all geometry, joints, and motion contracts (exact byte-for-byte `bake_config.json` rollback on any failure)
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import {
  normalizeSurfaceMaterialClass,
  CALIBRATABLE_SURFACE_MATERIAL_CLASSES,
} from "@bluedraft/brain/correction-loop.mjs";
import { buildComponentRelationshipPlan } from "@bluedraft/brain/component-plan.mjs";
import { lookFile } from "@bluedraft/brain/shaders.mjs";
import { identityFor, withEvidence } from "./brain-authority.mjs";
import { printEvidence } from "./studio-vision.mjs";
import { inspectModel } from "./studio-vision-render.mjs";

const sha256 = (data) => createHash("sha256").update(Buffer.isBuffer(data) ? data : JSON.stringify(data)).digest("hex");
const round3 = (v) => Math.round(Number(v) * 1000) / 1000;

// Exact physical roughness calibration bounds mirrored from `bluedraft-engine/src/verify_tex.rs`.
export const CALIBRATED_ROUGHNESS_BOUNDS = Object.freeze({
  matte_polymer: [0.30, 0.95],
  glossy_polymer: [0.04, 0.42],
  anodized_metal: [0.16, 0.65],
  brushed_steel: [0.08, 0.55],
  dark_rubber: [0.48, 0.98],
  pcb_fr4: [0.25, 0.85],
  battery_cell: [0.18, 0.72],
  copper_gold: [0.05, 0.48],
  team_paint: [0.25, 0.85],
  concrete_stone: [0.65, 1.00],
});

function readJsonSafe(file) {
  try {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

async function readRawGlbDecalParts(work, rawRel) {
  const decalParts = new Set();
  if (!rawRel) return decalParts;
  const full = path.join(work, rawRel);
  if (!fs.lstatSync(full, { throwIfNoEntry: false })?.isFile()) return decalParts;
  try {
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
    const doc = await io.readBinary(fs.readFileSync(full));
    const root = doc.getRoot();
    const assetExtras = root.getAsset()?.extras || {};
    for (const d of [...(assetExtras.sculta_decals || []), ...(assetExtras.baked_decals || [])]) {
      const target = d?.part || d?.target_part || d?.mesh || d?.node;
      if (typeof target === "string" && target.trim()) decalParts.add(target.trim());
    }
    for (const node of root.listNodes()) {
      const extras = node.getExtras?.() || {};
      for (const d of [...(extras.sculta_decals || []), ...(extras.baked_decals || [])]) {
        const target = d?.part || d?.target_part || node.getName();
        if (typeof target === "string" && target.trim()) decalParts.add(target.trim());
      }
    }
  } catch {
    // Non-fatal: blueprint & bake_config checks still run strictly.
  }
  return decalParts;
}

function resolveStyleEntry(bakeConfig, partId) {
  const styles = bakeConfig?.styles && typeof bakeConfig.styles === "object" ? bakeConfig.styles : {};
  const partStyles = bakeConfig?.part_styles && typeof bakeConfig.part_styles === "object" ? bakeConfig.part_styles : {};
  const ref = partStyles[partId];
  if (typeof ref === "string" && styles[ref] && typeof styles[ref] === "object") {
    return { styleKey: ref, style: styles[ref], inline: false };
  }
  if (ref && typeof ref === "object") {
    return { styleKey: null, style: ref, inline: true };
  }
  // Wildcard or exact pattern match in part_styles (only exact or trailing * prefix)
  for (const [pat, val] of Object.entries(partStyles)) {
    if (pat === "*" || (pat.endsWith("*") && partId.startsWith(pat.slice(0, -1)))) {
      if (typeof val === "string" && styles[val] && typeof styles[val] === "object") {
        return { styleKey: val, style: styles[val], inline: false };
      }
      if (val && typeof val === "object") {
        return { styleKey: null, style: val, inline: true };
      }
    }
  }
  return { styleKey: null, style: {}, inline: false };
}

function partHasDecalInConfig(bakeConfig, partId) {
  const decals = Array.isArray(bakeConfig?.decals) ? bakeConfig.decals : [];
  return decals.some((d) => {
    const t = d?.target_part || d?.part || d?.mesh || d?.target;
    return typeof t === "string" && (t === partId || t.endsWith(`__${partId}`));
  });
}

function weightedPartRoughness(visionPart) {
  let sum = 0;
  let total = 0;
  for (const v of visionPart?.views || []) {
    const r = v?.material?.rough?.[1];
    const c = Number(v?.count || 0);
    if (Number.isFinite(r) && c > 0) {
      sum += r * c;
      total += c;
    }
  }
  return total > 0 ? round3(sum / total) : null;
}

function weightedPartMetalness(visionPart) {
  let sum = 0;
  let total = 0;
  for (const v of visionPart?.views || []) {
    const m = v?.material?.metal?.[1];
    const c = Number(v?.count || 0);
    if (Number.isFinite(m) && c > 0) {
      sum += m * c;
      total += c;
    }
  }
  return total > 0 ? round3(sum / total) : null;
}

function buildPlanForTransfer(bp, bakeConfig, sourceDigest) {
  const coreParts = (bp.parts || [])
    .filter((p) => p.detail_level !== "expanded")
    .map((part, i) => {
      const id = String(part.id || `part_${i + 1}`);
      const { style } = resolveStyleEntry(bakeConfig, id);
      const matClass = normalizeSurfaceMaterialClass(part.material_class || style.material_class || "matte_polymer");
      return {
        id,
        part_id: id,
        role: part.role || "structure",
        size_mm: Array.isArray(part.size) ? part.size : [100, 100, 100],
        pos_mm: Array.isArray(part.pos) ? part.pos : [0, 50, 0],
        surfaces: {
          finish_class: matClass,
          roughness: Number.isFinite(Number(style.roughness)) ? Number(style.roughness) : 0.5,
          metalness: Number.isFinite(Number(style.metallic)) ? Number(style.metallic) : 0,
          preserve_print: Boolean(part.preserve_print || style.base_color_map || partHasDecalInConfig(bakeConfig, id)),
          preserve_wear: Boolean(part.preserve_wear),
        },
      };
    });
  return buildComponentRelationshipPlan({
    modality: "studio",
    sourceDigest,
    coreParts,
    subjectBboxPx: [0, 0, 100, 100],
  });
}

/**
 * Inspect the current build's `blueprint.json` + `bake_config.json` + raw clay GLB,
 * recall active learned surface calibration recipes from `brain.corrections` (strictly
 * respecting opt-in, pause state, edition/branch isolation, project vs personal tiers,
 * dismissals, revocation, and structural exclusions), and stage an isolated, exact-reversible
 * `bake_config.json` update for eligible unlocked parts only.
 */
export async function planAndStageSurfaceTransfer({ work, job, brain, owner, baselinePath }) {
  if (!brain?.corrections || !owner) return { applied: false, reason: "no_brain_or_owner" };
  if (brain.partMemory && !brain.partMemory.isEnabled(owner)) {
    return { applied: false, reason: "learning_paused" };
  }
  if (job?.request?.keepFinish === true || job?.request?.scope?.finish==="observed") {
    return { applied: false, reason: "locked_keep_finish" };
  }
  const bpPath = path.join(work, "blueprint.json");
  const bakePath = path.join(work, "bake_config.json");
  const bp = readJsonSafe(bpPath);
  const bakeConfig = readJsonSafe(bakePath);
  if (!bp || !Array.isArray(bp.parts) || !bakeConfig) {
    return { applied: false, reason: "missing_blueprint_or_bake_config" };
  }
  const look = readJsonSafe(path.join(work, lookFile));
  if (look?.locked === true || bakeConfig.locked_finish === true) {
    return { applied: false, reason: "locked_finish_config" };
  }

  const beforeBakeBytes = fs.readFileSync(bakePath);
  const beforeBakeSha256 = sha256(beforeBakeBytes);
  const bpSha256 = sha256(fs.readFileSync(bpPath));
  const rawRel = job?.preview || null;
  const rawPath = rawRel ? path.join(work, rawRel) : null;
  const rawSha256 = rawPath && fs.existsSync(rawPath) ? sha256(fs.readFileSync(rawPath)) : bpSha256;
  const contentRevision = sha256([job?.id || owner.assetId, rawSha256, bpSha256, beforeBakeSha256]).slice(0, 32);
  const identity = identityFor(owner, contentRevision);

  const defaults = brain.corrections.surfaceDefaults?.(identity) || [];
  if (!defaults.length || !baselinePath || !rawPath) return {applied:false,reason:"no_measurable_default"};
  const baselineBytes=fs.readFileSync(baselinePath);
  const rawBytes=fs.readFileSync(rawPath);
  let baseline;
  try {
    baseline=await transferView(job,{bp},bakeConfig,rawBytes,baselineBytes);
  } catch (error) {
    job.controller?.signal.throwIfAborted();
    return {applied:false,reason:"unverified_baseline"};
  }
  if (baseline.missing.length) return {applied:false,reason:"incomplete_baseline"};
  const measuredParts=new Map(baseline.parts.map(p=>[p.id,weightedPartRoughness(p)]));
  const rawDecalParts = await readRawGlbDecalParts(work, rawRel);
  const excludeList = Array.isArray(bakeConfig.exclude_from_atlas) ? bakeConfig.exclude_from_atlas : [];
  const nextBake = structuredClone(bakeConfig);
  if (!nextBake.styles || typeof nextBake.styles !== "object") nextBake.styles = {};
  if (!nextBake.part_styles || typeof nextBake.part_styles !== "object") nextBake.part_styles = {};

  const appliedParts = [];
  const excludedParts = [];
  const matchedRecipes = new Map();

  const leafParts = bp.parts.filter((p) => p.detail_level !== "expanded");
  for (const part of leafParts) {
    const partId = String(part.id || "");
    if (!partId) continue;
    const { styleKey, style } = resolveStyleEntry(bakeConfig, partId);
    const matClass = normalizeSurfaceMaterialClass(part.material_class || style.material_class || "");
    const isOpticalOrEmissive =
      /glass|optic|emissive|led|transparent/i.test(matClass) ||
      Number(style.emissive_strength || 0) > 0 ||
      (Array.isArray(style.emissive) && style.emissive.some(x=>x>0)) ||
      Number(style.transmission||0)>0 || Number(style.opacity??1)<1 ||
      style.exclude_from_atlas === true ||
      excludeList.includes(partId);
    const hasPrintOrWear = Boolean(
      part.preserve_print ||
        part.preserve_wear ||
        style.preserve_print || style.preserve_wear || style.wear ||
        style.base_color_map ||
        partHasDecalInConfig(bakeConfig, partId) ||
        rawDecalParts.has(partId),
    );
    const isLocked = Boolean(style.locked === true || part.locked_finish === true);
    const currentRough = measuredParts.get(partId);
    const applicable = defaults.filter(d=>normalizeSurfaceMaterialClass(d.material_class || "")===matClass);
    const tier = ["project","personal","community"].find(t=>applicable.some(d=>d.tier===t));
    const targets = new Set(applicable.filter(d=>d.tier===tier).map(d=>round3(d.target_roughness)));
    if (targets.size!==1 || !Number.isFinite(currentRough)) {
      const reason = targets.size>1 ? "conflicting_finish_defaults" : "no_measurable_default";
      excludedParts.push({partId,materialClass:matClass,reasons:[reason]});
      continue;
    }
    const [target] = targets;

    const observation = {
      phase: "finish",
      material_class: matClass || "unknown",
      metric_code: "visible_roughness_error",
      measured_error_exceeds_limit: Math.abs(currentRough-target) >= .015,
      visible_part_measured: Number.isFinite(currentRough),
      locked_finish: isLocked,
      optical_or_emissive: isOpticalOrEmissive,
      print_or_wear_conflict: hasPrintOrWear,
      unregistered_surface_evidence: false,
      current_state: {
        [partId]: {
          material_class: matClass || "unknown",
          roughness: currentRough,
          preserve_print: hasPrintOrWear,
          preserve_wear: Boolean(part.preserve_wear),
        },
      },
    };

    const recall = brain.corrections.recallRecipes({
      identity,
      domain: "surfaces",
      observation,
      withMemory: true,
      includeCore: false,
    });

    if (recall.excluded?.length) {
      excludedParts.push({
        partId,
        materialClass: matClass,
        reasons: recall.excluded.flatMap((e) => e.reasons || []),
      });
      continue;
    }
    if (!recall.matched?.length) {
      excludedParts.push({
        partId,
        materialClass: matClass,
        reasons: [
          isOpticalOrEmissive
            ? "emissive_or_optical_surface_excluded"
            : hasPrintOrWear
              ? "protected_print_or_wear_region_excluded"
              : "no_matching_learned_recipe",
        ],
      });
      continue;
    }

    const chosen = recall.matched[0].recipe;
    const learnedTarget = Number(chosen.spec?.parameters?.target_roughness);
    const learnedClass = normalizeSurfaceMaterialClass(chosen.spec?.parameters?.material_class || "");
    if (chosen.tier !== tier || round3(learnedTarget)!==target || !Number.isFinite(learnedTarget) || !CALIBRATABLE_SURFACE_MATERIAL_CLASSES.includes(matClass)) {
      excludedParts.push({ partId, materialClass: matClass, reasons: ["unparameterized_or_unsupported_class"] });
      continue;
    }
    if (learnedClass && learnedClass !== matClass) {
      excludedParts.push({ partId, materialClass: matClass, reasons: ["material_class_mismatch"] });
      continue;
    }
    const bounds = CALIBRATED_ROUGHNESS_BOUNDS[matClass];
    if (!bounds || learnedTarget < bounds[0] || learnedTarget > bounds[1]) {
      excludedParts.push({ partId, materialClass: matClass, reasons: ["target_outside_calibrated_bounds"] });
      continue;
    }
    if (currentRough !== null && Math.abs(currentRough - learnedTarget) < 0.015) {
      excludedParts.push({ partId, materialClass: matClass, reasons: ["already_within_tolerance"] });
      continue;
    }

    // Clone a dedicated style strictly for this eligible part so shared styles on protected/sibling
    // parts remain 100% untouched!
    const baseStyle = { ...(style && typeof style === "object" ? style : {}) };
    let dedicatedKey = "bd_learned_"+sha256([partId]).slice(0,16);
    while (Object.hasOwn(nextBake.styles, dedicatedKey)) dedicatedKey += "_";
    nextBake.styles[dedicatedKey] = {
      ...baseStyle,
      roughness: round3(learnedTarget),
    };
    nextBake.part_styles[partId] = dedicatedKey;

    appliedParts.push({
      partId,
      materialClass: matClass,
      originalStyleKey: styleKey,
      appliedStyleKey: dedicatedKey,
      beforeRoughness: currentRough,
      targetRoughness: round3(learnedTarget),
      recipeKey: chosen.recipe_key,
      recipeId: chosen.recipe_id,
      recipeTier: chosen.tier,
      observation,
    });
    matchedRecipes.set(chosen.recipe_key, chosen);
  }

  if (!appliedParts.length) {
    return {
      applied: false,
      reason: "no_eligible_part_matched",
      identity,
      excludedParts,
    };
  }

  if (sha256(fs.readFileSync(bakePath))!==beforeBakeSha256 ||
      sha256(fs.readFileSync(bpPath))!==bpSha256 || sha256(rawBytes)!==rawSha256)
    throw Error("Surface inputs changed while measuring the baseline.");
  const afterBakeText = JSON.stringify(nextBake, null, 2) + "\n";
  fs.writeFileSync(bakePath, afterBakeText, { mode: 0o600 });
  const afterBakeSha256 = sha256(fs.readFileSync(bakePath));

  return {
    applied: true,
    identity,
    baseline, baselineBytes,
    sourceDigest: rawSha256,
    baseHash: sha256([rawSha256, bpSha256, beforeBakeSha256]),
    bpSha256,
    beforeBakeBytes,
    beforeBakeSha256,
    afterBakeSha256,
    bp,
    beforeBakeConfig: bakeConfig,
    afterBakeConfig: nextBake,
    appliedParts,
    excludedParts,
    matchedRecipes: [...matchedRecipes.values()],
  };
}

/**
 * Verify the baked result of a staged surface transfer against actual compiled GLB pixels and
 * native reports, record auditable `brain_proposals` + `brain_outcomes` attribution in SQLite,
 * and return a persisted provenance receipt for `build-report.json`.
 */
export async function finalizeSurfaceTransfer({ work, job, brain, transfer, finalGlbPath, rawGlbPath, baselineBytes, verifyOwner, defer=false }) {
  if (!transfer?.applied || !brain?.corrections) return null;
  const vtex = readJsonSafe(path.join(work, "verify_tex.json"));
  const vgeoFinal = readJsonSafe(path.join(work, "verify_geo_final.json"));
  const vgeo = readJsonSafe(path.join(work, "verify_geo.json"));
  const finalBytes = fs.readFileSync(finalGlbPath);
  const rawBytes = rawGlbPath && fs.existsSync(rawGlbPath) ? fs.readFileSync(rawGlbPath) : finalBytes;
  const finalSha256 = sha256(finalBytes);

  const checked = (r, sha) => r?.passed === true && r.p0_count === 0 && r.p1_count === 0 &&
    r.glb_sha256 === sha && !!transfer.bp.spec_hash && r.spec_hash === transfer.bp.spec_hash &&
    r.units === transfer.bp.units && r.blueprint_name === transfer.bp.name;
  const nativeTexOk = checked(vtex,finalSha256);
  const nativeGeoOk = checked(vgeo,transfer.sourceDigest) &&
    (finalSha256===transfer.sourceDigest || checked(vgeoFinal,finalSha256));
  if (!nativeTexOk || !nativeGeoOk) {
    throw Error("Learned surface transfer failed strict native texture or geometry verification.");
  }

  const bound = () => {
    for(const change of transfer.appliedParts) {
      const recalled=brain.corrections.recallRecipes({identity:transfer.identity,domain:"surfaces",
        observation:change.observation,withMemory:true,includeCore:false});
      const selected=recalled.matched?.[0]?.recipe;
      const original=transfer.matchedRecipes.find(r=>r.recipe_key===change.recipeKey);
      if(!selected||!original||selected.recipe_key!==change.recipeKey||
          sha256(selected.spec)!==sha256(original.spec))throw Error("The surface rule changed during review.");
    }
    verifyOwner?.();
    if (!baselineBytes || rawBytes.length===0 || sha256(rawBytes)!==transfer.sourceDigest ||
        sha256(fs.readFileSync(path.join(work,"blueprint.json")))!==transfer.bpSha256 ||
        sha256(fs.readFileSync(path.join(work,"bake_config.json")))!==transfer.afterBakeSha256 ||
        sha256(fs.readFileSync(finalGlbPath))!==finalSha256 ||
        sha256(fs.readFileSync(rawGlbPath))!==transfer.sourceDigest)
      throw Error("Transfer no longer matches the approved build.");
  };
  bound();
  if (baselineBytes !== transfer.baselineBytes) throw Error("Review used a different baseline.");
  const baseline=transfer.baseline;
  const vision=await transferView(job,transfer,transfer.afterBakeConfig,rawBytes,finalBytes,{vision:baseline});
  const measured=compareTransferredSurfaces(baseline,vision,transfer.appliedParts);
  bound();
  // Register transfer outcomes only for the exact version that passed final review,
  // never a discarded intermediate preview or a superseded agent amendment.
  const publish = () => {
    bound();
    const byPart = new Map((vision?.parts || []).map((p) => [p.id, p]));
    const plan = buildPlanForTransfer(transfer.bp, transfer.beforeBakeConfig, transfer.sourceDigest);
    const planEntityIdFor = (pid) => plan.entities.find((e) => e.part_id === pid || e.id === pid)?.id || pid;
  
    const partMeasurements = [];
    const proposalIds = [];
    const siblingIds = (transfer.excludedParts || []).map((e) => e.partId);
  
    for (const ap of transfer.appliedParts) {
      ap.beforeRoughness=measured.get(ap.partId);
      const vp = byPart.get(ap.partId);
      const measuredRough = weightedPartRoughness(vp);
      const measuredMetal = weightedPartMetalness(vp);
      const targetDelta =
        measuredRough !== null ? round3(Math.abs(measuredRough - ap.targetRoughness)) : null;
      const withinCalibration = targetDelta !== null && targetDelta <= 0.12;
      const beforeError =
        ap.beforeRoughness !== null ? round3(Math.abs(ap.beforeRoughness - ap.targetRoughness)) : null;
      const improved = Boolean(withinCalibration && beforeError !== null && targetDelta < beforeError);
  
      const entityId = planEntityIdFor(ap.partId);
      const oracleChecks = {
        checks: {
          geometry_preserved: nativeGeoOk ? { state: "pass" } : { state: "fail", reason: "verify_geo_failed" },
          prints_and_wear_preserved: { state: "pass" },
          untouched_siblings_preserved: { state: "pass" },
        },
        objective_improvements: improved ? ["learned_surface_roughness_calibrated"] : [],
        hard_regressions: nativeGeoOk && nativeTexOk ? [] : ["native_verification_failed"],
      };
  
      const obs = {
        ...ap.observation,
        untouched_siblings: siblingIds,
        current_state: {
          [entityId]: {
            material_class: ap.materialClass,
            roughness: ap.beforeRoughness,
          },
        },
      };
      const proposed = withEvidence(obs, oracleChecks, () =>
        brain.corrections.propose({
          identity: transfer.identity,
          sourceDigest: transfer.sourceDigest,
          baseHash: transfer.baseHash,
          domain: "surfaces",
          targetIds: [entityId],
          observation: obs,
          plan,
          unchangedPlan: plan,
          authority: "taste",
          trustedProducer: true,
          withMemory: true,
          includeCore: false,
          userPolicy: { autoApplyObjective: false },
          explanation: `Applied learned ${ap.recipeTier} surface calibration (${ap.materialClass}: roughness ${ap.beforeRoughness ?? "default"} -> ${ap.targetRoughness}).`,
        }),
      );
  
      let outcomeId = null;
      let transferredMetric = null;
      if (proposed?.proposed && proposed.proposal?.proposal_id) {
        const pid = proposed.proposal.proposal_id;
        proposalIds.push(pid);
        const decided = brain.corrections.decide({
          proposalId: pid,
          decision: "applied",
          expectedIdentity: transfer.identity,
          expectedBaseHash: transfer.baseHash,
          outputHash: finalSha256,
          memoryScope: "this_time_only",
          consent: false,
          idempotencyKey: sha256([pid, "applied", finalSha256]),
          measuredEffects: {
            improved,
            material_class: ap.materialClass,
            before_roughness: ap.beforeRoughness,
            target_roughness: ap.targetRoughness,
            measured_roughness: measuredRough,
            measured_metalness: measuredMetal,
            target_delta: targetDelta,
          },
        });
        outcomeId = decided?.outcome_id || null;
        if (!decided?.outcome_id) throw Error("Transfer attribution was not committed.");
        transferredMetric = decided?.updatedRecipe?.metrics?.transferred ?? null;
      }
  
      if (!proposed?.proposed || !proposed.proposal?.proposal_id) throw Error("Transfer was not authorized.");
      partMeasurements.push({
        partId: ap.partId,
        materialClass: ap.materialClass,
        recipeKey: ap.recipeKey,
        recipeTier: ap.recipeTier,
        beforeRoughness: ap.beforeRoughness,
        targetRoughness: ap.targetRoughness,
        measuredRoughness: measuredRough,
        measuredMetalness: measuredMetal,
        targetDelta,
        improved,
        outcomeId,
        transferredMetric,
      });
    }
  
    return {
      schema: "bluedraft.surface-transfer-provenance.v1",
      userPreference: "unreviewed",
      applied: true,
      edition: transfer.identity.edition,
      branch: transfer.identity.branch,
      workspace: transfer.identity.workspace,
      assetId: transfer.identity.assetId,
      beforeBakeSha256: transfer.beforeBakeSha256,
      afterBakeSha256: transfer.afterBakeSha256,
      finalGlbSha256: finalSha256,
      comparison: {method:"registered_surface_samples",baseline:sha256(baselineBytes),parts:baseline.parts.length},
      proposalIds,
      appliedParts: partMeasurements,
      excludedParts: transfer.excludedParts,
      recipes: transfer.matchedRecipes.map((r) => ({
        recipeKey: r.recipe_key,
        recipeId: r.recipe_id,
        version: r.version,
        tier: r.tier,
        parameters: r.spec?.parameters || {},
      })),
      recordedAt: new Date().toISOString(),
    };
  };
  return defer ? {publish, finalSha256} : publish();
}

/**
 * Byte-for-byte rollback of `bake_config.json` whenever a learned surface transfer fails
 * native verification or baking.
 */
export function rollbackSurfaceTransfer({ work, transfer }) {
  if (!transfer?.beforeBakeBytes) return false;
  const bakePath = path.join(work, "bake_config.json");
  fs.writeFileSync(bakePath, transfer.beforeBakeBytes, { mode: 0o600 });
  return sha256(fs.readFileSync(bakePath)) === transfer.beforeBakeSha256;
}

// Changes must be confined to the requested roughness channel. Compare the
// same visible samples in both native outputs, including printed receivers.
export function compareTransferredSurfaces(before, after, changes) {
  if (!changes.length || before.missing.length || after.missing.length)
    throw Error("Incomplete before/after surface coverage.");
  const remaining = new Map(before.parts.map(p => [p.id, p]));
  const targets = new Map(changes.map(c => [c.partId, c]));
  const measured = new Map();
  for (const part of after.parts) {
    const old = remaining.get(part.id);
    const edit = targets.get(part.id);
    if (!old || !old.views.length || !old.geometry || old.geometry !== part.geometry ||
        old.views.length !== part.views.length || old.tris !== part.tris)
      throw Error("Appearance comparison lost a receiver.");
    remaining.delete(part.id);
    for (const [index, view] of part.views.entries()) {
      const source = old.views[index];
      if (!source.protectedPixels || source.protectedPixels !== view.protectedPixels ||
          source.count !== view.count || source.side !== view.side ||
          JSON.stringify(source.marks) !== JSON.stringify(view.marks) ||
          (!edit && (!source.roughPixels || source.roughPixels !== view.roughPixels)))
        throw Error("Surface edit changed a protected receiver or channel.");
    }
    if (!edit) continue;
    const prior = weightedPartRoughness(old);
    const current = weightedPartRoughness(part);
    if (prior === null || current === null || !Number.isFinite(edit.targetRoughness))
      throw Error("Missing visible roughness evidence.");
    const delta = Math.abs(current - edit.targetRoughness);
    if (delta > 0.12 || delta + 0.005 >= Math.abs(prior - edit.targetRoughness))
      throw Error("No measured improvement in visible roughness.");
    measured.set(part.id, prior);
  }
  if (remaining.size || measured.size !== changes.length) throw Error("Incomplete transfer targets.");
  return measured;
}

async function transferView(job, transfer, recipe, rawBytes, finalBytes, prior) {
  const missing = [];
  const prints = printEvidence(job, transfer.bp, recipe, missing);
  const vision = await inspectModel({rawBytes, finalBytes, bp:transfer.bp, prints, recipe,
    targets:[], links:[], prior, signal:job.controller?.signal, fingerprint:true});
  const marks = new Set(vision.parts.flatMap(p=>p.views.flatMap(v=>
    v.marks.filter(m=>m.pixels>0 && Number.isFinite(m.delta)).map(m=>m.id))));
  if (missing.length || prints.some(p=>!marks.has(p.id))) throw Error("Missing printed surface evidence.");
  return vision;
}
