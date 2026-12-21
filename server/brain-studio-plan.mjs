import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  COMPONENT_PLAN_SCHEMA,
  MAX_STUDIO_PLAN_CHARS,
  buildComponentRelationshipPlan,
  verifyComponentPlanBinding,
  createConsumerReceipt,
  formatBrainPlanDigest,
  sha256Hex,
} from "@bluedraft/brain";
import { buildSpatialBrainUnderstanding } from "./spatial.mjs";
import { analyzeDesignPlanWithBrain } from "./design-plan.mjs";

export const PART_MEMORY_DISCLOSURE = Object.freeze({
  kept: "Scoped component-graph signatures stored privately in ~/.bluedraft/brain/brain.sqlite: quantized 384-D normalized visual patch prototypes (mean + cluster centers), relative component boxes, pairwise structural relations, and perceptual/RGB digests. Raw photos and file paths are never stored.",
  sent: `Only a bounded pre-geometry Component-Relationship Plan digest (max ${MAX_STUDIO_PLAN_CHARS.toLocaleString("en-US")} characters; user overrides, hard rules, and observed parts first) is exposed to studio prompts and brain_plan inspection when enabled.`,
  control: "Turning learning off immediately advances the scope generation, pausing new writes and donor recall while keeping saved items inspectable until removed. Unattended build completion never auto-promotes unreviewed masks.",
});

const RECENT_LEARN_TTL_MS = 10 * 60 * 1000;
const recentLearnCache = new Map();

function pruneRecentLearnCache(now = Date.now()) {
  for (const [k, ts] of recentLearnCache.entries()) {
    if (now - ts > RECENT_LEARN_TTL_MS) recentLearnCache.delete(k);
  }
}

function normalizeOriginDigest(origin) {
  if (!origin) return null;
  const s = String(origin).trim();
  if (!s) return null;
  return /^[a-f0-9]{64}$/.test(s) ? s : sha256Hex(`origin:${s}`);
}

function sanitizeScopeSlug(raw, fallback) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.~-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 120);
  return s && /^[a-z0-9][a-z0-9_.~-]{0,119}$/.test(s) ? s : fallback;
}

export function resolvePartMemoryScope({
  scope = null,
  spaceProject = null,
  proj = null,
  edition = "default",
  branch = "main",
  solver = null,
} = {}) {
  const rawScope =
    scope ||
    proj?.workspace ||
    (typeof spaceProject === "string" && spaceProject.startsWith("ws-") ? spaceProject.slice(3) : null) ||
    "live";
  const normalizedScope = ["global", "all"].includes(String(rawScope).trim().toLowerCase()) ? "live" : rawScope;
  const safeScope = sanitizeScopeSlug(normalizedScope, "live");
  const safeSpaceProject = sanitizeScopeSlug(spaceProject || `ws-${safeScope}`, `ws-${safeScope}`);
  return {
    scope: safeScope,
    spaceProject: safeSpaceProject,
    edition: sanitizeScopeSlug(edition, "default"),
    branch: sanitizeScopeSlug(branch, "main"),
    ...(solver ? { solver } : {}),
  };
}

/**
 * Deterministic second-look quality vetting gate (Ikitai memory-vetting pattern).
 * Refuses degenerate masks, ambiguous multi-subject frames, zero-part parses, or
 * unverified video motion BEFORE writing any donor to ~/.bluedraft/brain/brain.sqlite.
 */
export function evaluateCaptureLearningQuality({
  frame,
  mask,
  understanding = null,
  safety = null,
  modality = "photo",
} = {}) {
  const reasons = [];
  const fw = Number(frame?.width) || 0;
  const fh = Number(frame?.height) || 0;
  const totalPx = fw * fh;
  if (fw < 48 || fh < 48 || totalPx <= 0) {
    reasons.push("frame_too_small");
  }
  let fgPx = 0;
  if (!mask || mask.length !== totalPx) {
    reasons.push("invalid_mask");
  } else {
    for (let i = 0; i < totalPx; i++) {
      if (mask[i] >= 128) fgPx++;
    }
  }
  const fgRatio = totalPx > 0 ? fgPx / totalPx : 0;
  if (totalPx > 0 && mask && mask.length === totalPx) {
    if (fgRatio < 0.02) reasons.push("coverage_too_small");
    if (fgRatio > 0.92) reasons.push("coverage_too_large");
  }

  const intentNeeded = Boolean(
    understanding?.subject_intent?.needed ||
      understanding?.component_plan?.subject_intent?.needed ||
      understanding?.subject_intent_needed,
  );
  if (intentNeeded) {
    reasons.push("ambiguous_subject_intent");
  }

  const partsList = Array.isArray(understanding?.parts)
    ? understanding.parts
    : Array.isArray(understanding?.component_plan?.entities)
      ? understanding.component_plan.entities
      : [];
  const partsCount = partsList.length;
  if (partsCount < 1) {
    reasons.push("no_structural_parts");
  }

  if (modality === "video") {
    if (!safety || safety.safe !== true || safety.status !== "verified") {
      reasons.push("unverified_video_motion");
    }
  }

  return {
    ok: reasons.length === 0,
    reasons,
    metrics: {
      fgRatio: Number(fgRatio.toFixed(4)),
      partsCount,
      modality,
    },
  };
}

function fileSha256(filePath) {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function safeReadJson(filePath) {
  try {
    if (!fs.lstatSync(filePath, { throwIfNoEntry: false })?.isFile()) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function summarizeBrainPlanForPrompt(
  plan,
  { origin = "unknown", stale = false, maxChars = MAX_STUDIO_PLAN_CHARS } = {},
) {
  return formatBrainPlanDigest(plan, { origin, stale, maxChars });
}

/**
 * Prepare a versioned, source-bound Pre-Geometry Component-Relationship Plan BEFORE
 * Full Studio authoring or iterative edits begin (Stage 1 -> Stage 2 -> Stage 3).
 *
 * Priority order (never fabricates geometry when no visual/structural source exists):
 *   1. Existing `understanding.json` (`component_plan`) in `work`
 *   2. Existing `spatial/observations.json` in `work`
 *   3. Primary reference photo in `request.photos` (via local offline encoder + Brain)
 *   4. Existing structured `request.previousPlan`
 *   5. Empty/advisory brief stub bound to the request digest
 */
export async function prepareStudioBrainPlan({ work, request = {}, brain = null, brainScope = null, viewOnly = false } = {}) {
  // Helper: align decoded RGB hash with Capture (fall back to file bytes only if sharp/frame decode unavailable)
  async function photoSourceDigests(filePath) {
    const rawBytes = fs.readFileSync(filePath);
    const fileDigest = createHash("sha256").update(rawBytes).digest("hex");
    try {
      const { readFrame } = await import("./brain-frame.mjs");
      const frame = await readFrame(rawBytes);
      return { rgbHash: frame.rgbHash, fileDigest, frame, rawBytes };
    } catch {
      return { rgbHash: null, fileDigest, frame: null, rawBytes };
    }
  }

  // Only allow private donor recall when a non-global private scope + spaceProject was explicitly resolved server-side
  const resolvedRecallScope =
    brainScope &&
    brainScope.scope &&
    brainScope.spaceProject &&
    !["global", "all"].includes(String(brainScope.scope).toLowerCase())
      ? resolvePartMemoryScope(brainScope)
      : null;

  // 1. Existing understanding.json with component_plan (reject stale/invalid understanding cleanly!)
  let staleUnderstanding = null;
  const undPath = work && !viewOnly ? path.join(work, "understanding.json") : null;
  const und = undPath ? safeReadJson(undPath) : null;
  if (und?.component_plan?.schema === COMPONENT_PLAN_SCHEMA || und?.component_plan?.schema === "bluedraft.component-plan.v2") {
    const firstPhoto = request?.photos?.[0] && work ? path.join(work, request.photos[0]) : null;
    let expectedSourceDigest = null;
    if (firstPhoto && fs.lstatSync(firstPhoto, { throwIfNoEntry: false })?.isFile()) {
      const digests = await photoSourceDigests(firstPhoto);
      // Match Capture's decoded RGB hash first; allow fileDigest only if understanding explicitly recorded file_bytes
      expectedSourceDigest =
        und.component_plan.source_hash_kind === "file_bytes"
          ? digests.fileDigest
          : digests.rgbHash || digests.fileDigest;
    }
    const binding = verifyComponentPlanBinding(und.component_plan, { expectedSourceDigest });
    if (binding.valid && !binding.stale) {
      return {
        plan: und.component_plan,
        summary: summarizeBrainPlanForPrompt(und.component_plan, { origin: "understanding.json", stale: false }),
        origin: "understanding.json",
        source_digest: und.component_plan.source_digest,
        stale: false,
        valid: true,
        binding,
      };
    }
    // Never treat stale or tampered understanding.json as fresh; allow step 2/3 to recompute from live source,
    // and surface stale/invalid honestly if no fresh perception path succeeds.
    staleUnderstanding = {
      plan: und.component_plan,
      summary: summarizeBrainPlanForPrompt(und.component_plan, { origin: "understanding.json", stale: true }),
      origin: "understanding.json",
      source_digest: und.component_plan.source_digest,
      stale: true,
      valid: false,
      binding,
    };
  }

  // 2. Existing spatial/observations.json (or spatial/brain_understanding.json)
  const spatialDir = work && !viewOnly ? path.join(work, "spatial") : null;
  const obsPath = spatialDir ? path.join(spatialDir, "observations.json") : null;
  if (obsPath && fs.lstatSync(obsPath, { throwIfNoEntry: false })?.isFile()) {
    const obsDigest = fileSha256(obsPath);
    const bu = buildSpatialBrainUnderstanding(spatialDir, { brain, writeArtifact: false });
    if (bu?.component_plan) {
      const binding = verifyComponentPlanBinding(bu.component_plan, {
        expectedSourceDigest: obsDigest,
        expectedSpatialRevision: bu.spatial_revision || null,
      });
      return {
        plan: bu.component_plan,
        summary: summarizeBrainPlanForPrompt(bu.component_plan, {
          origin: "spatial/observations.json",
          stale: binding.stale || !binding.valid,
        }),
        origin: "spatial/observations.json",
        source_digest: obsDigest,
        stale: binding.stale || !binding.valid,
        valid: binding.valid && !binding.stale,
        binding,
        ...(staleUnderstanding ? { replaced_stale_origin: "understanding.json" } : {}),
      };
    }
  }

  // 3. Primary reference photo (local offline perception + Brain understanding BEFORE Turn 1)
  const firstRel = Array.isArray(request?.photos) && request.photos.length ? request.photos[0] : null;
  const firstPhotoPath = firstRel && work ? path.join(work, firstRel) : null;
  if (
    firstPhotoPath &&
    process.env.BLUEDRAFT_BRAIN_FIRST !== "off" &&
    process.env.BLUEDRAFT_DEPTH !== "off" &&
    fs.lstatSync(firstPhotoPath, { throwIfNoEntry: false })?.isFile()
  ) {
    let enc = null;
    try {
      const { default: sharp } = await import("sharp");
      const meta = await sharp(firstPhotoPath).metadata();
      if ((meta.width || 0) >= 48 && (meta.height || 0) >= 48) {
        const { openBrainEncoder, readFrame, fingerprint } = await import("./brain-frame.mjs");
        const { understandView } = await import("./brain-understand.mjs");
        enc = await openBrainEncoder("auto");
        const bytes = fs.readFileSync(firstPhotoPath);
        const frame = await readFrame(bytes);
        const fp = await fingerprint(frame);
        const field = await enc.describe(frame, true);
        const activeScope = resolvedRecallScope ? { ...resolvedRecallScope, solver: resolvedRecallScope.solver || enc.solver } : null;
        const u = understandView({
          frame,
          field,
          modality: "photo",
          brain: activeScope ? brain : null,
          scope: activeScope,
          useLibrary: true,
          origin: normalizeOriginDigest(firstRel),
          print: fp.print,
          crop: fp.crop,
        });
        const plan = u?.understanding?.component_plan;
        if (plan?.schema === COMPONENT_PLAN_SCHEMA || plan?.schema === "bluedraft.component-plan.v2") {
          return {
            plan,
            summary: summarizeBrainPlanForPrompt(plan, { origin: firstRel, stale: false }),
            origin: firstRel,
            // Private, in-memory pixel labels. Keep outside the prompt, plan and checkpoints.
            vision: {backend:enc.backend,solver:enc.solver,ids:u.partIds, mask:u.mask, understanding:u.understanding, width:frame.width, height:frame.height, rgbHash:frame.rgbHash,
              subjectBboxPx:u.understanding.subject?.bbox_px, planDigest:plan.plan_digest},
            source_digest: plan.source_digest,
            stale: false,
            binding: verifyComponentPlanBinding(plan),
          };
        }
      }
    } catch {
      // Optional neural encoder unavailable — fall through to structured/brief plan cleanly
    } finally {
      enc?.close?.();
    }
  }

  // 4. Existing structured previousPlan
  if (request?.previousPlan?.parts?.length) {
    const check = analyzeDesignPlanWithBrain(request.previousPlan, { brain });
    if (check?.component_plan) {
      const binding = verifyComponentPlanBinding(check.component_plan);
      return {
        plan: check.component_plan,
        summary: summarizeBrainPlanForPrompt(check.component_plan, { origin: "previousPlan", stale: false }),
        origin: "previousPlan",
        source_digest: check.component_plan.source_digest,
        stale: false,
        valid: binding.valid,
        binding,
      };
    }
  }

  // If step 1 encountered a stale/invalid understanding.json and no fresh source replaced it,
  // surface that stale/invalid status honestly instead of masking it behind a fresh brief stub.
  if (staleUnderstanding) {
    return staleUnderstanding;
  }

  // 5. Text-only brief stub (explicitly empty entity list — never fabricates parts)
  const sourceDigest = sha256Hex({
    brief: String(request?.brief || ""),
    name: String(request?.name || ""),
    photos: request?.photos || [],
  });
  const plan = buildComponentRelationshipPlan({
    modality: "studio",
    sourceDigest,
    sourceMeta: { name: request?.name || null },
    coreParts: [],
    observedRelations: [],
  });
  return {
    plan,
    summary: summarizeBrainPlanForPrompt(plan, { origin: "brief_only", stale: false }),
    origin: "brief_only",
    source_digest: sourceDigest,
    stale: false,
    binding: verifyComponentPlanBinding(plan),
  };
}

/**
 * Reconcile a downstream geometry build (Full Studio `blueprint.json` or compiled design plan)
 * against the pre-geometry Brain Component-Relationship Plan and produce a standard consumer receipt.
 * Enforces explicit unit normalization (`m`/`cm`/`in` -> `mm`), unique solved part IDs, and
 * exact 1-to-1 target mapping (never substring matching or silent Map overwrites).
 */
export function reconcileStudioPlanReceipt({
  consumer = "full-studio",
  plan,
  blueprintJson = null,
  compiledParts = null,
  actualChecks = [],
  expectedSourceDigest = null,
  expectedRevision = null,
  entityMap = null,
  units = null,
} = {}) {
  const rawUnits = String(
    units || blueprintJson?.units || blueprintJson?.meta?.units || "mm",
  )
    .trim()
    .toLowerCase();
  const unitScaleToMm =
    rawUnits === "m" || rawUnits === "meter" || rawUnits === "meters"
      ? 1000
      : rawUnits === "cm"
        ? 10
        : rawUnits === "in" || rawUnits === "inch" || rawUnits === "inches"
          ? 25.4
          : 1;

  const toVec3Mm = (raw, scale) => {
    if (!Array.isArray(raw) || raw.length !== 3) return null;
    const nums = raw.map((v) => Number(v) * scale);
    return nums.every(Number.isFinite) ? nums : null;
  };

  const actualList = [];
  if (Array.isArray(compiledParts)) {
    for (const p of compiledParts) {
      actualList.push({
        id: String(p?.id || ""),
        size_mm:
          toVec3Mm(p?.size_mm, 1) ||
          toVec3Mm(p?.size_m, 1000) ||
          toVec3Mm(p?.size, unitScaleToMm),
        pos_mm:
          toVec3Mm(p?.pos_mm, 1) ||
          toVec3Mm(p?.pos_m, 1000) ||
          toVec3Mm(p?.pos, unitScaleToMm),
      });
    }
  } else if (blueprintJson && typeof blueprintJson === "object") {
    const parts = Array.isArray(blueprintJson.parts)
      ? blueprintJson.parts
      : Array.isArray(blueprintJson.solved_parts)
        ? blueprintJson.solved_parts
        : Object.entries(blueprintJson.parts || {}).map(([id, v]) => ({ id, ...v }));
    for (const p of parts) {
      const szRaw = Array.isArray(p?.size) ? p.size : Array.isArray(p?.extents) ? p.extents : null;
      const posRaw = Array.isArray(p?.pos) ? p.pos : Array.isArray(p?.center) ? p.center : null;
      actualList.push({
        id: String(p?.id || p?.name || ""),
        size_mm:
          toVec3Mm(p?.size_mm, 1) ||
          toVec3Mm(p?.size_m, 1000) ||
          toVec3Mm(szRaw, unitScaleToMm),
        pos_mm:
          toVec3Mm(p?.pos_mm, 1) ||
          toVec3Mm(p?.pos_m, 1000) ||
          toVec3Mm(posRaw, unitScaleToMm),
      });
    }
  }

  // Detect duplicate or empty solved part IDs explicitly (never silently overwrite in Map!)
  const actualById = new Map();
  const duplicateActualIds = [];
  const seenActualIds = new Set();
  for (const a of actualList) {
    if (!a.id) {
      if (!duplicateActualIds.includes("(empty_id)")) duplicateActualIds.push("(empty_id)");
      continue;
    }
    if (seenActualIds.has(a.id)) {
      if (!duplicateActualIds.includes(a.id)) duplicateActualIds.push(a.id);
      continue;
    }
    seenActualIds.add(a.id);
    actualById.set(a.id, a);
  }
  const duplicateSet = new Set(duplicateActualIds);

  const explicitMap = entityMap && typeof entityMap === "object" ? entityMap : null;
  const appliedIds = [];
  const rejectedIds = [];
  const geometryDeltas = [];
  const targetMappings = [];
  const claimedActualIds = new Set();

  for (const ent of plan?.entities || []) {
    // Exact target ID resolution only — NEVER substring `.includes()` (which falsely matched part_1 to part_10!)
    const mappedId = explicitMap?.[ent.id] || explicitMap?.[ent.part_id] || null;
    const bareId = ent.id.startsWith("part_") ? ent.id.slice(5) : null;
    const direct =
      (mappedId ? actualById.get(String(mappedId)) : null) ||
      actualById.get(ent.id) ||
      actualById.get(ent.part_id) ||
      actualById.get(`lyr_${ent.id}`) ||
      (bareId ? actualById.get(bareId) : null) ||
      null;

    if (direct && duplicateSet.has(direct.id)) {
      rejectedIds.push({ id: ent.id, actual_id: direct.id, reason: "duplicate_actual_part_id" });
      continue;
    }
    if (direct && claimedActualIds.has(direct.id)) {
      rejectedIds.push({ id: ent.id, actual_id: direct.id, reason: "ambiguous_shared_actual_id" });
      continue;
    }

    if (direct) {
      claimedActualIds.add(direct.id);
      appliedIds.push(ent.id);
      targetMappings.push({ entity_id: ent.id, actual_id: direct.id });
      if (Array.isArray(direct.size_mm) && direct.size_mm.length === 3 && Array.isArray(ent.geometry_hint?.size_mm)) {
        const planned = ent.geometry_hint.size_mm;
        const diffs = [0, 1, 2].map((i) => Math.abs((direct.size_mm[i] || 0) - (planned[i] || 0)));
        const maxDelta = Number(Math.max(...diffs).toFixed(2));
        const maxRef = Math.max(1, ...planned.map(Math.abs));
        geometryDeltas.push({
          entity_id: ent.id,
          actual_id: direct.id,
          planned_size_mm: planned,
          actual_size_mm: direct.size_mm.map((v) => Number((v || 0).toFixed(2))),
          max_delta_mm: maxDelta,
          rel_delta: Number((maxDelta / maxRef).toFixed(3)),
        });
      }
    } else if (actualList.length > 0) {
      rejectedIds.push({ id: ent.id, reason: "not_present_in_solved_geometry" });
    }
  }

  const receipt = createConsumerReceipt({
    consumer,
    plan,
    appliedIds,
    rejectedIds,
    geometryDeltas,
    actualChecks,
    expectedSourceDigest,
    expectedRevision,
  });
  const uniqueSolvedIds = duplicateActualIds.length === 0;
  if (!uniqueSolvedIds) {
    receipt.binding_valid = false;
    if (!Array.isArray(receipt.binding_reasons)) receipt.binding_reasons = [];
    if (!receipt.binding_reasons.includes("duplicate_solved_part_ids")) {
      receipt.binding_reasons.push("duplicate_solved_part_ids");
    }
  }
  return {
    ...receipt,
    units: rawUnits,
    unit_scale_to_mm: unitScaleToMm,
    unique_solved_ids: uniqueSolvedIds,
    duplicate_actual_ids: duplicateActualIds,
    target_mappings: targetMappings,
  };
}

function buildPatchGridLabels({ frame, field, mask, understanding, partIds = null, rolesOverride = null }) {
  const gw = field.width;
  const gh = field.height;
  const fw = frame.width;
  const fh = frame.height;
  const rawParts = Array.isArray(understanding?.parts) ? understanding.parts : [];
  const roles = Array.isArray(rolesOverride) && rolesOverride.length >= 2 && rolesOverride[0] === "background"
    ? rolesOverride.map((r) => String(r).replace(/[^a-zA-Z0-9_]/g, "_"))
    : ["background"];
  const partIdToRoleIdx = new Map();
  const partBoxes = [];
  for (let idx = 0; idx < rawParts.length; idx++) {
    const p = rawParts[idx];
    const pid = p.id ?? idx + 1;
    const rname = String(p.role && p.role !== "structure" ? `${p.role}_${pid}` : `part_${pid}`).replace(/[^a-zA-Z0-9_]/g, "_");
    if (!roles.includes(rname)) roles.push(rname);
    const roleIdx = roles.indexOf(rname);
    partIdToRoleIdx.set(Number(pid), roleIdx);
    const bbox = Array.isArray(p.bbox_px) && p.bbox_px.length === 4 ? p.bbox_px : null;
    partBoxes.push({
      roleIdx,
      bbox,
      area: bbox ? Math.max(1, bbox[2] * bbox[3]) : Infinity,
    });
  }
  partBoxes.sort((a, b) => a.area - b.area);
  if (roles.length === 1) roles.push("part_1");

  const labels = new Uint8Array(gw * gh);
  const singlePartWholeMask = rawParts.length <= 1;
  for (let gy = 0; gy < gh; gy++) {
    const py = Math.min(fh - 1, Math.floor(((gy + 0.5) * fh) / gh));
    for (let gx = 0; gx < gw; gx++) {
      const px = Math.min(fw - 1, Math.floor(((gx + 0.5) * fw) / gw));
      const idxG = gy * gw + gx;
      const pIdx = py * fw + px;
      if (mask[pIdx] < 128) {
        labels[idxG] = 0;
        continue;
      }
      let assigned = 0;
      if (partIds && partIds[pIdx] > 0) {
        const rawPid = Number(partIds[pIdx]);
        if (partIdToRoleIdx.has(rawPid)) {
          assigned = partIdToRoleIdx.get(rawPid);
        } else if (rolesOverride && rawPid < roles.length) {
          assigned = rawPid;
        }
      } else if (!partIds) {
        for (const pb of partBoxes) {
          if (pb.bbox) {
            const [bx, by, bw, bh] = pb.bbox;
            if (px >= bx && px <= bx + bw && py >= by && py <= by + bh) {
              assigned = pb.roleIdx;
              break;
            }
          }
        }
      }
      // Never mislabel uncertain/unassigned foreground patches as part_1 on multi-part objects;
      // mark them 255 (ignored in part-memory.mjs) unless this is a verified single-part mask.
      labels[idxG] = assigned || (singlePartWholeMask ? 1 : 255);
    }
  }
  return { roles, labels };
}

/**
 * Owner-confirmed capture teaching API (Finding 9).
 * Requires exact reviewed frame hash, reviewed pixel mask (and optional reviewed partIds/roles),
 * bound component_plan revision, verified outputHash, and explicit ownerConsent === true.
 * NEVER recomputes an unreviewed library-only mask and NEVER runs unattended auto_approved learning.
 */
export async function teachOwnerConfirmedCapture({
  brain,
  scope,
  imagePath = null,
  reviewedFrameHash,
  reviewedMask,
  reviewedPartIds = null,
  reviewedRoles = null,
  understanding,
  expectedPlanRevision,
  expectedOutputHash,
  ownerConsent = false,
  consentBasis = "owner_explicit",
  origin = null,
  label = null,
  modality = "photo",
  safety = null,
  startedAt = undefined,
  maxDonors = undefined,
  // Optional deterministic test/host hooks (when frame/field already decoded by host server)
  decodedFrame = null,
  decodedField = null,
  decodedFingerprint = null,
} = {}) {
  if (!brain?.partMemory) throw Object.assign(Error("Brain partMemory is unavailable."), { code: "BRAIN_UNAVAILABLE" });
  if (ownerConsent !== true) {
    throw Object.assign(Error("Explicit owner confirmation (`ownerConsent: true`) is required before teaching the Brain."), {
      code: "MISSING_OWNER_CONSENT",
    });
  }
  if (consentBasis === "auto_approved") {
    throw Object.assign(Error("Unattended `auto_approved` learning is forbidden; owner confirmation is required."), {
      code: "UNATTENDED_LEARNING_FORBIDDEN",
    });
  }
  if (!scope?.scope || !scope?.spaceProject) {
    throw Object.assign(Error("Scoped Brain target (`scope`, `spaceProject`) is required."), { code: "MISSING_SCOPE" });
  }
  if (!reviewedFrameHash || !/^[a-f0-9]{64}$/.test(String(reviewedFrameHash))) {
    throw Object.assign(Error("Exact 64-hex `reviewedFrameHash` is required."), { code: "MISSING_REVIEWED_FRAME_HASH" });
  }
  if (!expectedPlanRevision || !String(expectedPlanRevision).trim()) {
    throw Object.assign(Error("Explicit `expectedPlanRevision` is required."), { code: "MISSING_PLAN_REVISION" });
  }
  if (!expectedOutputHash || !String(expectedOutputHash).trim()) {
    throw Object.assign(Error("Verified `expectedOutputHash` is required; null output learning is forbidden."), {
      code: "MISSING_OUTPUT_HASH",
    });
  }
  if (!reviewedMask || !(reviewedMask instanceof Uint8Array || ArrayBuffer.isView(reviewedMask) || Array.isArray(reviewedMask))) {
    throw Object.assign(Error("Exact `reviewedMask` is required; unattended mask recomputation is forbidden."), {
      code: "MISSING_REVIEWED_MASK",
    });
  }
  if (!understanding || typeof understanding !== "object") {
    throw Object.assign(Error("Exact reviewed `understanding` is required."), { code: "MISSING_UNDERSTANDING" });
  }
  if (!decodedFrame && (!imagePath || !fs.lstatSync(imagePath, { throwIfNoEntry: false })?.isFile())) {
    throw Object.assign(Error("A local image file or verified decodedFrame is required."), { code: "MISSING_IMAGE" });
  }

  // Verify plan binding & revision BEFORE doing any encoder work
  const compPlan = understanding.component_plan || null;
  if (!compPlan || compPlan.revision !== expectedPlanRevision) {
    throw Object.assign(Error("Stale or missing reviewed component_plan revision."), { code: "STALE_PLAN_REVISION" });
  }
  const planBinding = verifyComponentPlanBinding(compPlan, {
    expectedSourceDigest: reviewedFrameHash,
    expectedRevision: expectedPlanRevision,
  });
  if (!planBinding.valid || planBinding.stale) {
    throw Object.assign(
      Error(`Stale or invalid component_plan binding: ${planBinding.reasons.join(", ")}`),
      { code: "STALE_PLAN_BINDING", binding: planBinding },
    );
  }

  const nowMs = Date.now();
  const learnStartedAt =
    startedAt != null && Number.isFinite(Number(startedAt)) && Number(startedAt) > 0
      ? Number(startedAt)
      : nowMs;
  const baseScope = resolvePartMemoryScope(scope);
  const capturedGen =
    typeof brain.partMemory.captureGeneration === "function"
      ? brain.partMemory.captureGeneration(baseScope).generation
      : null;

  if (typeof brain.partMemory.isEnabled === "function" && !brain.partMemory.isEnabled(baseScope)) {
    return {
      ok: true,
      stored: false,
      skipped: true,
      reason: "memory_disabled",
      scope: baseScope,
    };
  }

  const rawOrigin = origin || (imagePath ? path.basename(imagePath) : reviewedFrameHash);
  const originDigest = normalizeOriginDigest(rawOrigin);

  let frame = decodedFrame;
  let fp = decodedFingerprint;
  let field = decodedField;
  let enc = null;
  try {
    if (!frame || !fp || !field) {
      const { openBrainEncoder, readFrame, fingerprint } = await import("./brain-frame.mjs");
      if (!frame) {
        const bytes = fs.readFileSync(imagePath);
        frame = await readFrame(bytes);
      }
      if (!fp) fp = await fingerprint(frame);
      if (!field) {
        enc = await openBrainEncoder("auto");
        field = await enc.describe(frame, true);
      }
    }

    if (frame.rgbHash !== reviewedFrameHash) {
      throw Object.assign(Error("Image frame hash no longer matches `reviewedFrameHash`; rejecting stale capture."), {
        code: "STALE_FRAME_HASH",
      });
    }

    const maskBytes = reviewedMask instanceof Uint8Array ? reviewedMask : Uint8Array.from(reviewedMask);
    const totalPx = frame.width * frame.height;
    if (maskBytes.length !== totalPx) {
      throw Object.assign(Error(`reviewedMask length (${maskBytes.length}) does not match frame pixels (${totalPx}).`), {
        code: "INVALID_REVIEWED_MASK",
      });
    }
    const partIdBytes =
      reviewedPartIds != null
        ? reviewedPartIds instanceof Uint8Array || reviewedPartIds instanceof Uint16Array
          ? reviewedPartIds
          : Uint16Array.from(reviewedPartIds)
        : null;
    if (partIdBytes && partIdBytes.length !== totalPx) {
      throw Object.assign(Error(`reviewedPartIds length (${partIdBytes.length}) does not match frame pixels (${totalPx}).`), {
        code: "INVALID_REVIEWED_PART_IDS",
      });
    }

    const effScope = { ...baseScope, solver: scope.solver || enc?.solver || field?.solver || "owner-confirmed" };
    const quality = evaluateCaptureLearningQuality({
      frame,
      mask: maskBytes,
      understanding,
      safety,
      modality,
    });
    if (!quality.ok) {
      return {
        ok: false,
        stored: false,
        skipped: true,
        reason: "quality_gate_rejected",
        quality,
        scope: effScope,
        origin: originDigest,
      };
    }

    const { roles, labels } = buildPatchGridLabels({
      frame,
      field,
      mask: maskBytes,
      understanding,
      partIds: partIdBytes,
      rolesOverride: reviewedRoles,
    });

    const maskHash = sha256Hex(Buffer.from(maskBytes));
    const labelHash = sha256Hex(Buffer.from(labels));
    const revisionDigest = sha256Hex({
      rgb: frame.rgbHash,
      maskHash,
      labelHash,
      roles,
      planRevision: expectedPlanRevision,
      outputHash: expectedOutputHash,
    });

    const learned = brain.partMemory.learn(effScope, {
      origin: originDigest,
      revision: revisionDigest,
      rgb: frame.rgbHash,
      print: fp.print,
      crop: fp.crop,
      width: field.width,
      height: field.height,
      vectors: field.vectors,
      roles,
      labels,
      reviewed: true,
      consentBasis: consentBasis || "owner_explicit",
      modality,
      label,
      startedAt: learnStartedAt,
      expectedGeneration: capturedGen,
      sourceHash: frame.rgbHash,
      maskHash,
      labelHash,
      planRevision: expectedPlanRevision,
      outputHash: expectedOutputHash,
      ...(Number.isInteger(maxDonors) ? { maxDonors } : {}),
    });

    return {
      ok: true,
      scope: effScope,
      origin: originDigest,
      revision: revisionDigest,
      rgbHash: frame.rgbHash,
      maskHash,
      labelHash,
      planRevision: expectedPlanRevision,
      outputHash: expectedOutputHash,
      quality,
      ...learned,
    };
  } finally {
    enc?.close?.();
  }
}

/**
 * Legacy-named wrapper preserved for compatibility; strictly enforces owner-confirmed exact
 * reviewed frame/mask/understanding/revision/output binding with ZERO unattended recomputation
 * and ZERO null-output learning (Finding 9).
 */
export async function teachReviewedCaptureToBrain({
  brain,
  scope,
  imagePath,
  understanding = null,
  mask = null,
  partIds = null,
  roles = null,
  reviewedFrameHash = null,
  expectedPlanRevision = null,
  origin = null,
  label = null,
  reviewed = false,
  consentBasis = "owner_reviewed",
  modality = "photo",
  safety = null,
  startedAt = undefined,
  maxDonors = undefined,
  outputHash = null,
  decodedFrame = null,
  decodedField = null,
  decodedFingerprint = null,
} = {}) {
  const frameHash =
    reviewedFrameHash ||
    understanding?.component_plan?.source_digest ||
    understanding?.source_digest ||
    null;
  const planRev = expectedPlanRevision || understanding?.component_plan?.revision || null;
  return teachOwnerConfirmedCapture({
    brain,
    scope,
    imagePath,
    reviewedFrameHash: frameHash,
    reviewedMask: mask,
    reviewedPartIds: partIds,
    reviewedRoles: roles,
    understanding,
    expectedPlanRevision: planRev,
    expectedOutputHash: outputHash,
    ownerConsent: reviewed === true,
    consentBasis,
    origin,
    label,
    modality,
    safety,
    startedAt,
    maxDonors,
    decodedFrame,
    decodedField,
    decodedFingerprint,
  });
}

export function withdrawReviewedCaptureFromBrain({ brain, scope, origin = null, clearAll = false, now = undefined } = {}) {
  if (!brain?.partMemory) throw Error("Brain partMemory is unavailable.");
  if (!scope?.scope || !scope?.spaceProject) throw Error("Scoped Brain target (`scope`, `spaceProject`) is required.");
  const effScope = resolvePartMemoryScope(scope);
  const originDigest = normalizeOriginDigest(origin);
  if (!originDigest && !clearAll) {
    throw Error("Provide an explicit `origin` to withdraw or set `clearAll: true` to clear the entire scope.");
  }
  const targetOrigin = clearAll ? null : originDigest;
  // Clear in-memory dedup cache for this scope/origin so explicit re-teaching works immediately.
  const prefix = `${effScope.scope}:${effScope.spaceProject}:${targetOrigin || ""}`;
  for (const k of recentLearnCache.keys()) {
    if (k.startsWith(prefix)) recentLearnCache.delete(k);
  }
  const withdrawArg = now !== undefined ? { origin: targetOrigin, now } : targetOrigin;
  return brain.partMemory.withdraw(effScope, withdrawArg);
}

export function pruneProjectDonorsFromBrain({ brain, scope, validOrigins = [] } = {}) {
  if (!brain?.partMemory) throw Error("Brain partMemory is unavailable.");
  if (!scope?.scope || !scope?.spaceProject) throw Error("Scoped Brain target (`scope`, `spaceProject`) is required.");
  const effScope = resolvePartMemoryScope(scope);
  const digests = [];
  for (const item of validOrigins || []) {
    const d = normalizeOriginDigest(item);
    if (d) digests.push(d);
  }
  return brain.partMemory.pruneMissingOrigins(effScope, digests);
}

export function removeOriginsWithoutDismissalFromBrain({ brain, scope, removedOrigins = [] } = {}) {
  if (!brain?.partMemory) return { deleted: 0, pruned: 0, prunedOrigins: [] };
  if (!scope?.scope || !scope?.spaceProject) return { deleted: 0, pruned: 0, prunedOrigins: [] };
  const effScope = resolvePartMemoryScope(scope);
  const digests = [];
  for (const item of removedOrigins || []) {
    const d = normalizeOriginDigest(item);
    if (d) digests.push(d);
  }
  if (!digests.length) return { deleted: 0, pruned: 0, prunedOrigins: [] };
  for (const o of digests) {
    const prefix = `${effScope.scope}:${effScope.spaceProject}:${o}`;
    for (const k of recentLearnCache.keys()) {
      if (k.startsWith(prefix)) recentLearnCache.delete(k);
    }
  }
  // Atomic single-transaction SQL deletion by exact source lineage (no snapshot-of-survivors race!)
  if (typeof brain.partMemory.deleteOrigins === "function") {
    const res = brain.partMemory.deleteOrigins(effScope, digests);
    return { ...res, pruned: res.deleted, prunedOrigins: res.deletedOrigins };
  }
  return { deleted: 0, pruned: 0, prunedOrigins: [] };
}
