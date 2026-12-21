// Phase 4 Expressive Human, Eye, Face, Dialogue, Terrain & Camera Studio server route.
//
// Strictly follows the BlueDraft Brain-first + Codex Phase 4 CLI contract:
//   1. Queries `brain.character.planCharacterPerformance(...)` BEFORE invoking the Rust engine
//      so scoped consented expressive preferences causally shape eye/face/posture defaults while
//      explicit user parameters always win and anatomical invariants remain immutable.
//   2. Invokes `BLUEDRAFT_BIN motion` with pure path-free JSON on stdin and `--out <create-new>`
//      strictly for `export_human_glb`, verifying actual on-disk `glb_sha256` bytes.
//   3. Records Bucket 1 verified anatomical receipts ONLY when host checks pass; Bucket 2
//      expressive taste requires explicit `consented: true` and supports instant forget.
//   4. Local-host only (`onHost`), strict filename/ID confinement, zero raw host paths in responses.
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import {
  sha256Buffer,
  readRegularFileSafe,
  validateArticulatedHandOverlapEvidence,
  validateSingleChecks,
  validateDialogueChecks,
  verifyMetaMatchesNativeSingleReport,
  verifyMetaMatchesExportDescriptor,
  verifyDialogueMetaMatchesDescriptor,
  hasStagePropEvidence,
} from "./character-integrity.mjs";

const TAKE_ID_RE = /^[a-z0-9_-]{4,48}$/;
const SAFE_ACTOR_RE = /^[a-zA-Z0-9_-]{1,48}$/;
const ALLOWED_FILES = new Set([
  "actor.glb",
  "report.json",
  "plan.json",
  "camera.json",
  "dialogue.json",
  "secondary.json",
  "social.json",
]);

const VALID_WARDROBES = new Set(["studio", "emerald", "crimson", "charcoal", "amber"]);
const VALID_HAIRSTYLES = new Set(["classic", "short_crop", "side_part", "bob", "bun"]);
const VALID_SKIN_TONES = new Set(["auto", "fair", "warm_olive", "golden_tan", "rich_bronze", "deep_espresso"]);
const VALID_HAIR_COLORS = new Set(["auto", "raven", "espresso", "chestnut", "auburn", "blonde", "silver"]);
const VALID_EYE_COLORS = new Set(["auto", "cobalt", "emerald", "hazel", "amber", "brown"]);

const VALID_BODY_PRESETS = new Set([
  "adult_average",
  "athletic",
  "tall_slender",
  "child",
  "stylized_heroic",
]);
const VALID_POSTURES = new Set([
  "neutral",
  "confident",
  "tired",
  "guarded",
  "eager",
  "relaxed",
]);
const VALID_EMOTIONS = new Set([
  "neutral",
  "warm_smile",
  "joy",
  "smirk",
  "surprise",
  "fear",
  "anger",
  "sadness",
  "disgust",
  "skeptical",
  "focused",
  "embarrassed",
  "wink_left",
  "wink_right",
]);
const VALID_TERRAIN = new Set(["flat", "ramp", "stairs"]);
const VALID_ACTIONS = new Set([
  "walk_reach",
  "reach_overhead",
  "climb_stairs",
  "uphill_ramp",
  "explain_wave",
  "speak_gesture",
  "look_around",
  "crouch_inspect",
  "sit_bench",
  "bow_greet",
  "turn_greet",
  "shrug_question",
  "startle_recoil",
  "nod_agree",
  "shake_disagree",
  "present_showcase",
]);
const VALID_PROP_MODES = new Set(["auto", "fixed_ik", "off"]);
const VALID_GAZE_PRESETS = new Set([
  "auto",
  "camera",
  "near_vergence",
  "look_left",
  "look_right",
  "look_up",
  "look_down",
]);
const VALID_HAND_POSES = new Set([
  "auto",
  "open_relax",
  "wave_splay",
  "point_index",
  "precision_pinch",
  "power_cylinder",
  "thumbs_up",
  "peace_sign",
  "fist",
  "flat_palm_rest",
  "tripod_pen",
]);

function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function sha256Json(obj) {
  return createHash("sha256").update(JSON.stringify(obj)).digest("hex");
}

/**
 * Decode an actual glTF 2.0 `.glb` buffer and return exact measured structural & triangle counts
 * (unique mesh triangles vs scene-instanced triangles — NEVER hardcoded or estimated!).
 */
function measureGlbGeometry(buf) {
  const { json } = decodeGlb(buf);
  const accessors = Array.isArray(json.accessors) ? json.accessors : [];
  const meshes = Array.isArray(json.meshes) ? json.meshes : [];
  const nodes = Array.isArray(json.nodes) ? json.nodes : [];
  const skins = Array.isArray(json.skins) ? json.skins : [];
  const animations = Array.isArray(json.animations) ? json.animations : [];
  const materials = Array.isArray(json.materials) ? json.materials : [];

  const meshTriangles = new Array(meshes.length).fill(0);
  let primitives = 0;
  let uniqueTriangles = 0;
  for (let mi = 0; mi < meshes.length; mi++) {
    const prims = Array.isArray(meshes[mi]?.primitives) ? meshes[mi].primitives : [];
    primitives += prims.length;
    let mt = 0;
    for (const pr of prims) {
      const mode = typeof pr?.mode === "number" ? pr.mode : 4; // 4 = TRIANGLES
      if (mode !== 4) continue;
      let count = 0;
      if (typeof pr.indices === "number" && accessors[pr.indices]) {
        count = Number(accessors[pr.indices].count || 0);
      } else if (typeof pr?.attributes?.POSITION === "number" && accessors[pr.attributes.POSITION]) {
        count = Number(accessors[pr.attributes.POSITION].count || 0);
      }
      mt += Math.floor(count / 3);
    }
    meshTriangles[mi] = mt;
    uniqueTriangles += mt;
  }

  let meshNodes = 0;
  let instancedTriangles = 0;
  for (const n of nodes) {
    if (typeof n?.mesh === "number" && n.mesh >= 0 && n.mesh < meshTriangles.length) {
      meshNodes += 1;
      instancedTriangles += meshTriangles[n.mesh];
    }
  }

  const joints = skins.reduce((acc, sk) => acc + (Array.isArray(sk?.joints) ? sk.joints.length : 0), 0);
  const animationChannels = animations.reduce(
    (acc, anim) => acc + (Array.isArray(anim?.channels) ? anim.channels.length : 0),
    0,
  );

  return {
    meshes: meshes.length,
    primitives,
    mesh_nodes: meshNodes,
    unique_triangles: uniqueTriangles,
    instanced_triangles: instancedTriangles,
    skins: skins.length,
    joints,
    materials: materials.length,
    animations: animations.length,
    animation_channels: animationChannels,
  };
}

function assertRealDirSafe(dirPath, realParentDir = null) {
  let st;
  try {
    st = fs.lstatSync(dirPath);
  } catch {
    return { ok: false, reason: "missing_dir" };
  }
  if (st.isSymbolicLink()) {
    return { ok: false, reason: "symlink_forbidden" };
  }
  if (!st.isDirectory()) {
    return { ok: false, reason: "not_a_directory" };
  }
  let realPath;
  try {
    realPath = fs.realpathSync(dirPath);
  } catch {
    return { ok: false, reason: "unreadable_dir" };
  }
  if (realParentDir && !realPath.startsWith(realParentDir + path.sep)) {
    return { ok: false, reason: "path_escape" };
  }
  return { ok: true, realPath };
}

async function writeFileAtomic(filePath, content) {
  const tmpPath = `${filePath}.${randomBytes(4).toString("hex")}.tmp`;
  await fsp.writeFile(tmpPath, content);
  await fsp.rename(tmpPath, filePath);
}

function summarizeFailedChecks(auditRep) {
  const ch = auditRep?.checks;
  if (!ch || typeof ch !== "object") return null;
  const reasons = [];
  if (ch.proportions_passed === false) reasons.push("anatomical proportions failed");
  if (ch.body_checks_passed === false) reasons.push("body kinematics / balance check failed");
  if (ch.coupled_face_passed === false) reasons.push("face / eye tracking check failed");
  if (ch.coupled_hands_passed === false) reasons.push("hand pose self-collision or joint limit check failed");
  if (ch.ponytail_passed === false) reasons.push("ponytail collision check failed");
  if (ch.morph_skin_fold_passed === false) reasons.push("facial morph skin-fold check failed");
  if (ch.sole_clearance_passed === false) {
    const mm = typeof ch.min_skinned_sole_clearance_mm === "number" ? ` (${ch.min_skinned_sole_clearance_mm.toFixed(1)} mm)` : "";
    reasons.push(`floor / terrain sole clearance failed${mm}`);
  }
  if (ch.hand_orb_goal_passed === false) {
    const orbMm =
      typeof ch.min_hand_orb_hold_clearance_mm === "number"
        ? ` (${ch.min_hand_orb_hold_clearance_mm.toFixed(1)} mm > 25 mm near-reach goal)`
        : "";
    reasons.push(`hand could not reach the fixed target orb cleanly without colliding with the plinth${orbMm}`);
  } else if (ch.hand_prop_clearance_passed === false) {
    const mm = typeof ch.min_hand_prop_clearance_mm === "number" ? ` (${ch.min_hand_prop_clearance_mm.toFixed(1)} mm` : "";
    const part = typeof ch.closest_hand_prop_part === "string" ? ` on ${ch.closest_hand_prop_part})` : mm ? ")" : "";
    reasons.push(`hand-to-prop collision${mm}${part}`);
  }
  if (reasons.length === 0) return null;
  return `Character verification failed: ${reasons.join("; ")}.`;
}

/**
 * Strictly verify an on-disk take bundle against its bound take identity, complete report bytes,
 * positive verification consistency, symlink confinement, and SHA-256 digest BEFORE serving,
 * listing as verified, or exporting to Projects.
 */
function verifyTakeBundleIntegrity(takeDir, expectedTakeId, expectedRoot = null) {
  let realRoot = null;
  if (expectedRoot) {
    const rCheck = assertRealDirSafe(expectedRoot);
    if (!rCheck.ok) {
      return { ok: false, reason: rCheck.reason, meta: null };
    }
    realRoot = rCheck.realPath;
  }
  const dCheck = assertRealDirSafe(takeDir, realRoot);
  if (!dCheck.ok) {
    return { ok: false, reason: dCheck.reason === "missing_dir" ? "missing_meta" : dCheck.reason, meta: null };
  }
  const realTakeDir = dCheck.realPath;

  const metaRead = readRegularFileSafe(path.join(realTakeDir, "meta.json"), realTakeDir);
  if (!metaRead.ok) {
    return {
      ok: false,
      reason: metaRead.reason === "missing" ? "missing_meta" : metaRead.reason,
      meta: null,
    };
  }
  let meta;
  try {
    meta = JSON.parse(metaRead.buf.toString("utf8"));
  } catch {
    return { ok: false, reason: "corrupt_meta", meta: null };
  }
  if (!meta || typeof meta !== "object" || Array.isArray(meta) || meta.takeId !== expectedTakeId) {
    return {
      ok: false,
      reason: "take_id_mismatch",
      meta: meta && typeof meta === "object" && !Array.isArray(meta) ? meta : null,
    };
  }
  if (meta.mode !== "single" && meta.mode !== "dialogue") {
    return { ok: false, reason: "invalid_mode", meta };
  }
  const boundSha = typeof meta.glbSha256 === "string" ? meta.glbSha256 : "";
  if (!/^[a-f0-9]{64}$/.test(boundSha)) {
    return { ok: false, reason: "missing_bound_sha", meta };
  }
  if (typeof meta.glbBytes !== "number" || !Number.isInteger(meta.glbBytes) || meta.glbBytes <= 0) {
    return { ok: false, reason: "missing_glb_bytes", meta };
  }
  const glbRead = readRegularFileSafe(path.join(realTakeDir, "actor.glb"), realTakeDir);
  if (!glbRead.ok) {
    return {
      ok: false,
      reason: glbRead.reason === "missing" ? "missing_glb" : glbRead.reason,
      meta,
    };
  }
  const glbBuf = glbRead.buf;
  const actualSha = sha256Buffer(glbBuf);
  if (actualSha !== boundSha) {
    return { ok: false, reason: "glb_sha_mismatch", meta, actualSha, actualBytes: glbBuf.length };
  }
  if (glbBuf.length !== meta.glbBytes) {
    return { ok: false, reason: "glb_size_mismatch", meta, actualSha, actualBytes: glbBuf.length };
  }
  let measuredGeometry;
  try {
    measuredGeometry = measureGlbGeometry(glbBuf);
  } catch {
    return { ok: false, reason: "corrupt_glb", meta, actualSha, actualBytes: glbBuf.length };
  }

  const isDialogue = meta.mode === "dialogue";
  let effectiveVerified = false;
  let needsRecheck = false;
  let recheckReason = null;
  let verifiedReportBuf = null;
  let verifiedSocialBuf = null;
  if (isDialogue) {
    if (measuredGeometry.skins < 2) {
      return { ok: false, reason: "dialogue_skin_count_mismatch", meta, actualSha, actualBytes: glbBuf.length };
    }
    const boundSocialSha = typeof meta.socialSha256 === "string" ? meta.socialSha256 : "";
    if (!/^[a-f0-9]{64}$/.test(boundSocialSha)) {
      return { ok: false, reason: "missing_social_digest_binding", meta, actualSha, actualBytes: glbBuf.length };
    }
    const socialRead = readRegularFileSafe(path.join(realTakeDir, "social.json"), realTakeDir);
    if (!socialRead.ok) {
      return {
        ok: false,
        reason: socialRead.reason === "missing" ? "missing_social_report" : socialRead.reason,
        meta,
        actualSha,
        actualBytes: glbBuf.length,
      };
    }
    if (sha256Buffer(socialRead.buf) !== boundSocialSha) {
      return { ok: false, reason: "social_digest_mismatch", meta, actualSha, actualBytes: glbBuf.length };
    }
    verifiedSocialBuf = socialRead.buf;
    let social;
    try {
      social = JSON.parse(socialRead.buf.toString("utf8"));
    } catch {
      return { ok: false, reason: "corrupt_social_report", meta, actualSha, actualBytes: glbBuf.length };
    }
    if (social?.schema !== "bluedraft.social-scene.v1") {
      return { ok: false, reason: "social_schema_mismatch", meta, actualSha, actualBytes: glbBuf.length };
    }
    if (typeof social?._merged_glb_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(social._merged_glb_sha256) || social._merged_glb_sha256 !== actualSha) {
      return { ok: false, reason: "social_sha_mismatch", meta, actualSha, actualBytes: glbBuf.length };
    }
    if (typeof social?._bound_take_id !== "string" || social._bound_take_id !== expectedTakeId) {
      return { ok: false, reason: "social_take_id_mismatch", meta, actualSha, actualBytes: glbBuf.length };
    }
    if (!Array.isArray(social?._actor_digests) || social._actor_digests.length < 2) {
      return { ok: false, reason: "social_actor_digests_missing", meta, actualSha, actualBytes: glbBuf.length };
    }
    if (!Array.isArray(social?._actor_checks) || social._actor_checks.length < 2) {
      return { ok: false, reason: "social_actor_checks_missing", meta, actualSha, actualBytes: glbBuf.length };
    }
    const socialPassed =
      social.status === "ok" &&
      social.checks?.passed === true &&
      social._actor_checks.every((a) => a?.status === "ok" && a?.passed === true);
    const dialogueVerdict = validateDialogueChecks(meta.checks, social);
    if (!dialogueVerdict.ok && !dialogueVerdict.needsRecheck) {
      return {
        ok: false,
        reason: !socialPassed ? "social_checks_failed" : dialogueVerdict.reason || "meta_checks_contradiction",
        meta,
        actualSha,
        actualBytes: glbBuf.length,
      };
    }
    if (Boolean(meta.checks?.passed) !== socialPassed) {
      return { ok: false, reason: "meta_social_contradiction", meta, actualSha, actualBytes: glbBuf.length };
    }
    const dlgDescVerdict = verifyDialogueMetaMatchesDescriptor(meta, social);
    if (!dlgDescVerdict.ok) {
      return { ok: false, reason: dlgDescVerdict.reason || "meta_descriptor_mismatch", meta, actualSha, actualBytes: glbBuf.length };
    }
    if (dialogueVerdict.needsRecheck && meta.verified === true) {
      needsRecheck = true;
      recheckReason = dialogueVerdict.reason;
      effectiveVerified = false;
    } else if (dialogueVerdict.needsRecheck) {
      return { ok: false, reason: "meta_social_contradiction", meta, actualSha, actualBytes: glbBuf.length };
    } else {
      effectiveVerified = meta.verified === true && socialPassed && dialogueVerdict.ok;
    }
  } else {
    if (measuredGeometry.skins < 1) {
      return { ok: false, reason: "single_skin_count_mismatch", meta, actualSha, actualBytes: glbBuf.length };
    }
    const boundRepSha = typeof meta.reportSha256 === "string" ? meta.reportSha256 : "";
    if (!/^[a-f0-9]{64}$/.test(boundRepSha)) {
      return { ok: false, reason: "missing_report_digest_binding", meta, actualSha, actualBytes: glbBuf.length };
    }
    const reportRead = readRegularFileSafe(path.join(realTakeDir, "report.json"), realTakeDir);
    if (!reportRead.ok) {
      return {
        ok: false,
        reason: reportRead.reason === "missing" ? "missing_report" : reportRead.reason,
        meta,
        actualSha,
        actualBytes: glbBuf.length,
      };
    }
    if (sha256Buffer(reportRead.buf) !== boundRepSha) {
      return { ok: false, reason: "report_digest_mismatch", meta, actualSha, actualBytes: glbBuf.length };
    }
    verifiedReportBuf = reportRead.buf;
    let report;
    try {
      report = JSON.parse(reportRead.buf.toString("utf8"));
    } catch {
      return { ok: false, reason: "corrupt_report", meta, actualSha, actualBytes: glbBuf.length };
    }
    if (report?.schema !== "bluedraft.human-glb.v1") {
      return { ok: false, reason: "report_schema_mismatch", meta, actualSha, actualBytes: glbBuf.length };
    }
    if (report?.glb_sha256 !== actualSha) {
      return { ok: false, reason: "report_sha_mismatch", meta, actualSha, actualBytes: glbBuf.length };
    }
    if (report?.glb_bytes !== glbBuf.length) {
      return { ok: false, reason: "report_size_mismatch", meta, actualSha, actualBytes: glbBuf.length };
    }
    if (typeof report?.id !== "string" || !meta.actorId || report.id !== meta.actorId) {
      return { ok: false, reason: "report_actor_mismatch", meta, actualSha, actualBytes: glbBuf.length };
    }
    // Compare mutable meta.checks / meta.counts strictly against immutable native report.json FIRST!
    const matchVerdict = verifyMetaMatchesNativeSingleReport(meta.checks, meta.counts, report, {
      withStageProp: Object.prototype.hasOwnProperty.call(meta, "withStageProp")
        ? meta.withStageProp
        : undefined,
    });
    if (!matchVerdict.ok) {
      return {
        ok: false,
        reason: matchVerdict.reason || "meta_report_contradiction",
        meta,
        actualSha,
        actualBytes: glbBuf.length,
      };
    }
    const descVerdict = verifyMetaMatchesExportDescriptor(meta, report);
    if (!descVerdict.ok) {
      return {
        ok: false,
        reason: descVerdict.reason || "meta_descriptor_mismatch",
        meta,
        actualSha,
        actualBytes: glbBuf.length,
      };
    }
    const reportVerdict = validateSingleChecks(report.checks, report.counts, {
      withStageProp: hasStagePropEvidence(report.checks, report.counts, { withStageProp: meta.withStageProp === true }),
    });
    const metaVerdict = validateSingleChecks(meta.checks, meta.counts, {
      requireNestedBody: true,
      withStageProp: meta.withStageProp === true,
    });
    const legacyRecheckOnly =
      meta.verified === true &&
      report.status === "ok" &&
      report.checks?.passed === true &&
      meta.checks?.passed === true &&
      (reportVerdict.ok || reportVerdict.needsRecheck) &&
      (metaVerdict.ok || metaVerdict.needsRecheck) &&
      (reportVerdict.needsRecheck || metaVerdict.needsRecheck);
    if (legacyRecheckOnly) {
      needsRecheck = true;
      recheckReason = reportVerdict.reason || metaVerdict.reason;
      effectiveVerified = false;
    } else {
      const reportPassed = report.status === "ok" && reportVerdict.ok;
      if (meta.verified === true && (!reportPassed || !metaVerdict.ok)) {
        return {
          ok: false,
          reason: !reportPassed ? reportVerdict.reason || "report_checks_failed" : metaVerdict.reason || "meta_checks_contradiction",
          meta,
          actualSha,
          actualBytes: glbBuf.length,
        };
      }
      if (Boolean(meta.checks?.passed) !== reportPassed) {
        return { ok: false, reason: "meta_report_contradiction", meta, actualSha, actualBytes: glbBuf.length };
      }
      effectiveVerified = meta.verified === true && reportPassed && metaVerdict.ok;
    }
    // Canonicalize checks/counts directly from immutable native report.json so downstream callers never see drifted values!
    meta = {
      ...meta,
      counts: report.counts,
      checks: {
        ...report.checks,
        body: meta.checks?.body || null,
        face: meta.checks?.face || null,
        secondary: meta.checks?.secondary || null,
      },
    };
  }
  return {
    ok: true,
    reason: null,
    needsRecheck,
    recheckReason,
    meta: { ...meta, verified: effectiveVerified, needsRecheck, recheckReason },
    glbBuf,
    reportBuf: verifiedReportBuf,
    socialBuf: verifiedSocialBuf,
    actualSha,
    actualBytes: glbBuf.length,
    measuredGeometry,
    realTakeDir,
  };
}

function decodeGlb(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 28 || buf.toString("ascii", 0, 4) !== "glTF") {
    throw Object.assign(Error("Invalid GLB binary header."), { status: 500 });
  }
  const jLen = buf.readUInt32LE(12);
  const jType = buf.readUInt32LE(16);
  if (jType !== 0x4e4f534a || 20 + jLen > buf.length) {
    throw Object.assign(Error("Invalid GLB JSON chunk."), { status: 500 });
  }
  const json = JSON.parse(buf.toString("utf8", 20, 20 + jLen));
  let bin = Buffer.alloc(0);
  const binOff = 20 + jLen;
  if (binOff + 8 <= buf.length) {
    const bLen = buf.readUInt32LE(binOff);
    const bType = buf.readUInt32LE(binOff + 4);
    if (bType === 0x004e4942 && binOff + 8 + bLen <= buf.length) {
      bin = buf.subarray(binOff + 8, binOff + 8 + bLen);
    }
  }
  return { json, bin };
}

function encodeGlb(jsonObj, binBuf) {
  const jRaw = Buffer.from(JSON.stringify(jsonObj), "utf8");
  const jPad = (4 - (jRaw.length % 4)) % 4;
  const jChunk = jPad ? Buffer.concat([jRaw, Buffer.alloc(jPad, 0x20)]) : jRaw;
  const bPad = (4 - (binBuf.length % 4)) % 4;
  const bChunk = bPad ? Buffer.concat([binBuf, Buffer.alloc(bPad, 0x00)]) : binBuf;
  const total = 12 + 8 + jChunk.length + 8 + bChunk.length;
  const out = Buffer.alloc(total);
  out.write("glTF", 0, "ascii");
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jChunk.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jChunk.copy(out, 20);
  const bHdr = 20 + jChunk.length;
  out.writeUInt32LE(bChunk.length, bHdr);
  out.writeUInt32LE(0x004e4942, bHdr + 4);
  bChunk.copy(out, bHdr + 8);
  return out;
}

/**
 * Merge multiple verified pure-Rust `export_human_glb` actors into ONE spec-compliant glTF 2.0 `.glb`
 * with exact world stage placement and unified multi-actor timeline (`0` gltf_validator errors/warnings).
 */
function mergeHumanActorGlbs(entries) {
  const merged = {
    asset: { version: "2.0", generator: "bluedraft-companion social_scene glb composer" },
    scene: 0,
    scenes: [{ nodes: [] }],
    nodes: [],
    materials: [],
    meshes: [],
    skins: [],
    animations: [{ name: "social_dialogue", samplers: [], channels: [] }],
    buffers: [{ byteLength: 0 }],
    bufferViews: [],
    accessors: [],
  };
  const binParts = [];
  let binLength = 0;

  for (const entry of entries) {
    const { json, bin } = decodeGlb(fs.readFileSync(entry.glbPath));
    const pad = (4 - (binLength % 4)) % 4;
    if (pad > 0) {
      binParts.push(Buffer.alloc(pad, 0));
      binLength += pad;
    }
    const binOff = binLength;
    binParts.push(bin);
    binLength += bin.length;

    const bvOff = merged.bufferViews.length;
    const accOff = merged.accessors.length;
    const matOff = merged.materials.length;
    const meshOff = merged.meshes.length;
    const nodeOff = merged.nodes.length;
    const skinOff = merged.skins.length;
    const sampOff = merged.animations[0].samplers.length;
    const prefix = entry.id;

    for (const bv of json.bufferViews || []) {
      merged.bufferViews.push({
        ...bv,
        buffer: 0,
        byteOffset: (bv.byteOffset || 0) + binOff,
      });
    }
    for (const acc of json.accessors || []) {
      merged.accessors.push({
        ...acc,
        bufferView: acc.bufferView + bvOff,
      });
    }
    for (const mat of json.materials || []) {
      merged.materials.push({
        ...mat,
        name: `${prefix}_${mat.name || "mat"}`,
      });
    }
    for (const mesh of json.meshes || []) {
      merged.meshes.push({
        ...mesh,
        name: `${prefix}_${mesh.name || "mesh"}`,
        primitives: (mesh.primitives || []).map((prim) => {
          const attributes = {};
          for (const [k, v] of Object.entries(prim.attributes || {})) {
            attributes[k] = v + accOff;
          }
          const outPrim = { ...prim, attributes };
          if (typeof prim.indices === "number") outPrim.indices = prim.indices + accOff;
          if (typeof prim.material === "number") outPrim.material = prim.material + matOff;
          if (Array.isArray(prim.targets)) {
            outPrim.targets = prim.targets.map((t) => {
              const nt = {};
              for (const [tk, tv] of Object.entries(t)) nt[tk] = tv + accOff;
              return nt;
            });
          }
          return outPrim;
        }),
      });
    }
    for (const skin of json.skins || []) {
      merged.skins.push({
        ...skin,
        name: `${prefix}_${skin.name || "skin"}`,
        joints: (skin.joints || []).map((j) => j + nodeOff),
        ...(typeof skin.inverseBindMatrices === "number"
          ? { inverseBindMatrices: skin.inverseBindMatrices + accOff }
          : {}),
      });
    }

    const rootNodes = json.scenes?.[0]?.nodes || [0];
    const skeletonRootLocal = rootNodes.find((idx) => typeof json.nodes?.[idx]?.skin !== "number") ?? 0;
    const skinnedCarriersLocal = rootNodes.filter((idx) => typeof json.nodes?.[idx]?.skin === "number");

    for (const n of json.nodes || []) {
      const outN = { ...n, name: `${prefix}_${n.name || "node"}` };
      if (Array.isArray(n.children)) outN.children = n.children.map((c) => c + nodeOff);
      if (typeof n.mesh === "number") outN.mesh = n.mesh + meshOff;
      if (typeof n.skin === "number") outN.skin = n.skin + skinOff;
      merged.nodes.push(outN);
    }

    const yawRad = ((Number(entry.facing_yaw_deg) || 0) * Math.PI) / 180;
    let sy = Math.sin(yawRad * 0.5);
    let cy = Math.cos(yawRad * 0.5);
    const qLen = Math.hypot(sy, cy) || 1;
    sy = Math.abs(sy / qLen) < 1e-12 ? 0 : sy / qLen;
    cy = Math.abs(cy / qLen) < 1e-12 ? 0 : cy / qLen;

    const wrapperIdx = merged.nodes.length;
    merged.nodes.push({
      name: `${prefix}_stage_root`,
      translation: entry.position_m || [0, 0, 0],
      rotation: [0, sy, 0, cy],
      children: [nodeOff + skeletonRootLocal],
    });
    merged.scenes[0].nodes.push(wrapperIdx);
    for (const carrierLocal of skinnedCarriersLocal) {
      merged.scenes[0].nodes.push(nodeOff + carrierLocal);
    }

    const anim0 = json.animations?.[0];
    if (anim0) {
      for (const s of anim0.samplers || []) {
        merged.animations[0].samplers.push({
          ...s,
          input: s.input + accOff,
          output: s.output + accOff,
        });
      }
      for (const ch of anim0.channels || []) {
        merged.animations[0].channels.push({
          sampler: ch.sampler + sampOff,
          target: {
            ...ch.target,
            node: ch.target.node + nodeOff,
          },
        });
      }
    }
  }

  const finalBin = Buffer.concat(binParts);
  merged.buffers[0].byteLength = finalBin.length;
  return { bytes: encodeGlb(merged, finalBin), json: merged };
}

function worldToActorLocal(pt, actorPos, facingYawDeg) {
  const dx = pt[0] - actorPos[0];
  const dy = pt[1] - actorPos[1];
  const dz = pt[2] - actorPos[2];
  const yaw = ((Number(facingYawDeg) || 0) * Math.PI) / 180;
  // Rotate by -yaw around Y to convert world -> actor local (+Z forward)
  const c = Math.cos(-yaw);
  const s = Math.sin(-yaw);
  return [
    Number((dx * c + dz * s).toFixed(4)),
    Number(dy.toFixed(4)),
    Number((-dx * s + dz * c).toFixed(4)),
  ];
}

function slugify(text, fallback = "character") {
  const s = String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return s || fallback;
}

function cleanErrorMessage(raw, fallback = "Character studio request failed.") {
  const s = String(raw || "").replace(/\x1b\[[0-9;]*m/g, "").trim();
  if (!s) return fallback;
  const first = s
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("at ") && !line.startsWith("note:") && !line.startsWith("stack backtrace:"));
  return (first || fallback).replace(/\/Users\/[^\s:]+|\/private\/tmp\/[^\s:]+/g, "<local>").slice(0, 220);
}

function tryRenderHeroThumb(glbPath, outPngPath, timeoutMs = 4500) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const child = spawn(
      "jolteon",
      ["render", glbPath, "--backend", "gpu", "--mode", "fast", "--res", "512x512", "--out", outPngPath],
      { stdio: ["ignore", "ignore", "ignore"] },
    );
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
      finish(false);
    }, timeoutMs);
    child.on("error", () => {
      clearTimeout(timer);
      finish(false);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish(code === 0 && fs.existsSync(outPngPath));
    });
  });
}

function runMotionCli(bin, args, stdinJson, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ["motion", ...args], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(Object.assign(Error("Character engine timed out."), { status: 504 }));
    }, timeoutMs);

    child.stdout.on("data", (d) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(
        Object.assign(
          Error(cleanErrorMessage(`Local BlueDraft CLI unavailable (${err.code || err.message}).`)),
          { status: 409 },
        ),
      );
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (code !== 0) {
        const cleanErr = cleanErrorMessage(stderr || stdout, `exit ${code}`);
        reject(
          Object.assign(
            Error(`Character engine rejected request: ${cleanErr}`),
            { status: 409 },
          ),
        );
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch {
        reject(
          Object.assign(
            Error("Character engine returned invalid JSON."),
            { status: 502 },
          ),
        );
      }
    });
    child.stdin.end(JSON.stringify(stdinJson));
  });
}

function buildPerformanceSpec(input) {
  const actorId = SAFE_ACTOR_RE.test(String(input.actorId || ""))
    ? String(input.actorId)
    : "aria_live";
  const bodyPreset = VALID_BODY_PRESETS.has(input.bodyPreset)
    ? input.bodyPreset
    : "athletic";
  const stature = Math.max(0.85, Math.min(2.25, Number(input.stature_m) || 1.72));
  const actionPreset = VALID_ACTIONS.has(input.actionPreset)
    ? input.actionPreset
    : "walk_reach";
  const gazePreset = VALID_GAZE_PRESETS.has(input.gazePreset) ? input.gazePreset : "auto";
  const emotion = VALID_EMOTIONS.has(input.emotion) ? input.emotion : "warm_smile";
  const endEmotion = VALID_EMOTIONS.has(input.endEmotion) ? input.endEmotion : "";
  const activeEndEmotion = endEmotion || emotion;
  const explicitPosture = VALID_POSTURES.has(input.posture) ? input.posture : undefined;
  const terrainKind = VALID_TERRAIN.has(input.terrainKind)
    ? input.terrainKind
    : actionPreset === "climb_stairs"
      ? "stairs"
      : actionPreset === "uphill_ramp"
        ? "ramp"
        : "flat";
  const fps = Math.max(24, Math.min(60, Math.round(Number(input.fps) || 30)));
  const ambientLux = Math.max(1, Math.min(100000, Number(input.ambient_lux) || 350));
  const dialogueText = String(input.dialogueText || "").trim().slice(0, 320);

  // Explicit eye style overrides only if caller explicitly specified them (including exact numeric 0!)
  const explicitEyeStyle = { ambient_lux: ambientLux };
  let explicitBlinkRate = null;
  let explicitVorGain = null;
  if (input.blink_rate_per_min !== undefined && input.blink_rate_per_min !== null && input.blink_rate_per_min !== "") {
    const n = Number(input.blink_rate_per_min);
    if (Number.isFinite(n)) {
      explicitBlinkRate = Math.max(0, Math.min(30, n));
      explicitEyeStyle.blink_rate_per_min = explicitBlinkRate;
    }
  }
  if (input.vor_gain !== undefined && input.vor_gain !== null && input.vor_gain !== "") {
    const n = Number(input.vor_gain);
    if (Number.isFinite(n)) {
      explicitVorGain = Math.max(0.7, Math.min(1.0, n));
      explicitEyeStyle.vor_gain = explicitVorGain;
    }
  }
  if (typeof input.micro_saccades === "boolean") {
    explicitEyeStyle.micro_saccades = input.micro_saccades;
  }

  let terrain = null;
  if (terrainKind === "ramp") {
    const slopeDeg = Math.max(-24, Math.min(24, Number(input.slope_deg) || 12));
    terrain = { kind: "ramp", slope_deg: slopeDeg, start_s_m: 0.0 };
  } else if (terrainKind === "stairs") {
    const riser = Math.max(0.06, Math.min(0.20, Number(input.riser_m) || 0.15));
    const tread = Math.max(0.24, Math.min(0.45, Number(input.tread_m) || 0.30));
    terrain = { kind: "stairs", riser_m: riser, tread_m: tread, start_s_m: 0.0 };
  }

  const eyeY = Number((0.935 * stature).toFixed(3));
  let beats;
  let gazeTarget = [0.0, eyeY, 2.4];
  let endPosZ = 0.0;

  switch (actionPreset) {
    case "climb_stairs":
      beats = [
        { id: "prep", kind: "idle_breathe", duration_s: 0.4, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "stairs", kind: "walk", duration_s: 2.4, distance_m: 1.5, ...(explicitPosture ? { posture: explicitPosture } : {}) },
      ];
      gazeTarget = [0.0, eyeY + 0.55, 2.8];
      endPosZ = 1.5;
      break;
    case "uphill_ramp":
      beats = [
        { id: "prep", kind: "idle_breathe", duration_s: 0.4, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "ramp", kind: "walk", duration_s: 2.0, distance_m: 1.6, ...(explicitPosture ? { posture: explicitPosture } : {}) },
      ];
      gazeTarget = [0.0, eyeY + 0.35, 3.0];
      endPosZ = 1.6;
      break;
    case "explain_wave":
      beats = [
        { id: "wave", kind: "wave", duration_s: 1.1, side: "right", ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "explain", kind: "gesture_explain", duration_s: 1.6, ...(explicitPosture ? { posture: explicitPosture } : {}) },
      ];
      gazeTarget = [0.0, eyeY, 1.8];
      break;
    case "speak_gesture":
      beats = [
        { id: "shift", kind: "weight_shift", duration_s: 0.7, side: "left", ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "explain", kind: "gesture_explain", duration_s: 2.1, ...(explicitPosture ? { posture: explicitPosture } : {}) },
      ];
      gazeTarget = [0.0, eyeY, 1.6];
      break;
    case "look_around":
      beats = [
        { id: "scan", kind: "look_around", duration_s: 1.8, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "breathe", kind: "idle_breathe", duration_s: 0.8, ...(explicitPosture ? { posture: explicitPosture } : {}) },
      ];
      gazeTarget = [0.55, eyeY - 0.05, 1.8];
      break;
    case "crouch_inspect":
      beats = [
        { id: "prep", kind: "idle_breathe", duration_s: 0.4, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "crouch", kind: "sit_crouch", duration_s: 1.6, crouch_m: 0.34, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "rise", kind: "idle_breathe", duration_s: 0.7, ...(explicitPosture ? { posture: explicitPosture } : {}) },
      ];
      gazeTarget = [0.0, Number((stature * 0.44).toFixed(3)), 0.72];
      break;
    case "sit_bench":
      beats = [
        { id: "prep", kind: "idle_breathe", duration_s: 0.35, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        {
          id: "sit",
          kind: "sit_crouch",
          duration_s: 2.0,
          crouch_m: Number((stature * 0.225).toFixed(3)),
          ...(explicitPosture ? { posture: explicitPosture } : {}),
        },
        { id: "stand", kind: "idle_breathe", duration_s: 0.55, ...(explicitPosture ? { posture: explicitPosture } : {}) },
      ];
      gazeTarget = [0.0, Number((eyeY - stature * 0.225).toFixed(3)), 1.75];
      break;
    case "bow_greet":
      beats = [
        { id: "prep", kind: "idle_breathe", duration_s: 0.35, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "bow", kind: "bow", duration_s: 1.8, angle_deg: 28.0, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "rise", kind: "idle_breathe", duration_s: 0.55, ...(explicitPosture ? { posture: explicitPosture } : {}) },
      ];
      gazeTarget = [0.0, eyeY, 2.0];
      break;
    case "reach_overhead": {
      const rx = Number((-0.140 * stature).toFixed(3));
      const ry = Number((stature * 1.035).toFixed(3));
      const rz = Number((0.165 * stature).toFixed(3));
      beats = [
        { id: "prep", kind: "idle_breathe", duration_s: 0.4, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        {
          id: "reach_high",
          kind: "reach",
          duration_s: 1.6,
          side: "right",
          target_world_m: [rx, ry, rz],
          ...(explicitPosture ? { posture: explicitPosture } : {}),
        },
        { id: "settle", kind: "idle_breathe", duration_s: 0.6, ...(explicitPosture ? { posture: explicitPosture } : {}) },
      ];
      gazeTarget = [rx, Number((ry + 0.04).toFixed(3)), Number((rz + 0.14).toFixed(3))];
      break;
    }
    case "turn_greet":
      beats = [
        { id: "turn_in", kind: "turn_in_place", duration_s: 0.8, angle_deg: 40.0, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "wave", kind: "wave", duration_s: 1.1, side: "right", ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "turn_back", kind: "turn_in_place", duration_s: 0.8, angle_deg: -40.0, ...(explicitPosture ? { posture: explicitPosture } : {}) },
      ];
      gazeTarget = [0.35, eyeY, 1.9];
      break;
    case "shrug_question":
      beats = [
        { id: "prep", kind: "idle_breathe", duration_s: 0.35, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "shrug", kind: "shrug", duration_s: 1.55, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "settle", kind: "idle_breathe", duration_s: 0.45, ...(explicitPosture ? { posture: explicitPosture } : {}) },
      ];
      gazeTarget = [0.0, eyeY, 1.9];
      break;
    case "startle_recoil":
      beats = [
        { id: "prep", kind: "idle_breathe", duration_s: 0.3, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "recoil", kind: "startle_recoil", duration_s: 1.45, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "settle", kind: "idle_breathe", duration_s: 0.5, ...(explicitPosture ? { posture: explicitPosture } : {}) },
      ];
      gazeTarget = [0.0, eyeY, 1.75];
      break;
    case "nod_agree":
      beats = [
        { id: "prep", kind: "idle_breathe", duration_s: 0.3, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "nod", kind: "nod_agree", duration_s: 1.4, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "settle", kind: "idle_breathe", duration_s: 0.4, ...(explicitPosture ? { posture: explicitPosture } : {}) },
      ];
      gazeTarget = [0.0, eyeY, 2.0];
      break;
    case "shake_disagree":
      beats = [
        { id: "prep", kind: "idle_breathe", duration_s: 0.3, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "shake", kind: "shake_disagree", duration_s: 1.5, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "settle", kind: "idle_breathe", duration_s: 0.4, ...(explicitPosture ? { posture: explicitPosture } : {}) },
      ];
      gazeTarget = [0.0, eyeY, 1.9];
      break;
    case "present_showcase":
      beats = [
        { id: "prep", kind: "idle_breathe", duration_s: 0.3, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "present", kind: "present_showcase", duration_s: 1.7, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "settle", kind: "idle_breathe", duration_s: 0.45, ...(explicitPosture ? { posture: explicitPosture } : {}) },
      ];
      gazeTarget = [0.0, eyeY, 2.1];
      break;
    case "walk_reach":
    default: {
      // Scale reach coordinates proportionally with stature (equals [-0.22, 1.479, 1.54] at 1.72 m!)
      const reachX = Number((-0.1279 * stature).toFixed(3));
      const reachY = Number((stature * 0.86).toFixed(3));
      const reachZ = Number((1.1 + 0.2558 * stature).toFixed(3));
      beats = [
        { id: "breathe", kind: "idle_breathe", duration_s: 0.4, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        { id: "walk", kind: "walk", duration_s: 1.2, distance_m: 1.1, ...(explicitPosture ? { posture: explicitPosture } : {}) },
        {
          id: "reach",
          kind: "reach",
          duration_s: 1.0,
          side: "right",
          target_world_m: [reachX, reachY, reachZ],
          ...(explicitPosture ? { posture: explicitPosture } : {}),
        },
      ];
      // Default gaze aims at the reach hand/orb location; when `reach_plinth` is active, Rust locks gaze to the EXACT solved orb center!
      gazeTarget = [reachX, reachY, Number((reachZ + 0.14).toFixed(3))];
      endPosZ = 1.1;
      break;
    }
  }

  const makePresetGaze = (refY, refZ) =>
    gazePreset === "camera"
      ? [0.0, refY, Number((refZ + 2.2).toFixed(3))]
      : gazePreset === "near_vergence"
        ? [0.0, Number((refY - 0.04).toFixed(3)), Number((refZ + 0.45).toFixed(3))]
        : gazePreset === "look_left"
          ? [1.15, refY, Number((refZ + 1.4).toFixed(3))]
          : gazePreset === "look_right"
            ? [-1.15, refY, Number((refZ + 1.4).toFixed(3))]
            : gazePreset === "look_up"
              ? [0.0, Number((refY + 0.72).toFixed(3)), Number((refZ + 1.4).toFixed(3))]
              : gazePreset === "look_down"
                ? [0.0, Number((refY - 0.65).toFixed(3)), Number((refZ + 1.2).toFixed(3))]
                : null;
  const midEyeY =
    actionPreset === "sit_bench"
      ? Number((eyeY - stature * 0.225).toFixed(3))
      : actionPreset === "crouch_inspect"
        ? Number((eyeY - 0.34).toFixed(3))
        : eyeY;
  const startGazeTarget = makePresetGaze(eyeY, 0.0) || [0.0, eyeY, 2.4];
  const finalGazeTarget = makePresetGaze(midEyeY, endPosZ) || gazeTarget;

  const totalDur = beats.reduce((acc, b) => acc + b.duration_s, 0);
  // Align the face beat split cleanly with the primary focus action beat so `gaze_at_orb` covers the full reach/inspect window!
  let faceSplitS = Number((totalDur * 0.48).toFixed(3));
  if (actionPreset === "reach_overhead" || actionPreset === "crouch_inspect") {
    faceSplitS = Number((beats[0]?.duration_s ?? 0.4).toFixed(3));
  } else if (
    actionPreset === "shrug_question" ||
    actionPreset === "startle_recoil" ||
    actionPreset === "nod_agree" ||
    actionPreset === "shake_disagree" ||
    actionPreset === "present_showcase"
  ) {
    faceSplitS = Number((beats[0]?.duration_s ?? 0.3).toFixed(3));
  } else if (actionPreset === "walk_reach") {
    faceSplitS = Number(((beats[0]?.duration_s ?? 0.4) + (beats[1]?.duration_s ?? 1.2)).toFixed(3));
  }
  const performance = {
    op: "human_perform",
    id: actorId,
    fps,
    ...(terrain ? { terrain } : {}),
    body: { stature_m: stature, preset: bodyPreset },
    beats,
    coupled_face: {
      style: explicitEyeStyle,
      beats: [
        { start_s: 0.0, end_s: faceSplitS, emotion, intensity: 0.9, gaze_world_m: startGazeTarget },
        { start_s: faceSplitS, end_s: Number(totalDur.toFixed(3)), emotion: activeEndEmotion, intensity: 1.0, gaze_world_m: finalGazeTarget },
      ],
    },
  };

  return {
    actorId,
    bodyPreset,
    stature,
    eyeY,
    endPosZ,
    emotion,
    endEmotion,
    gazePreset,
    explicitPosture: explicitPosture || "",
    explicitBlinkRate,
    explicitVorGain,
    ambientLux,
    actionPreset,
    terrainKind,
    dialogueText,
    totalDur,
    performance,
  };
}

export function createCharacterStudio({ brain, bin, liveDir, refreshProjects, studioRoot = null } = {}) {
  const resolveBin = () => (typeof bin === "function" ? bin() : bin) || process.env.BLUEDRAFT_BIN || "bluedraft";
  const baseRoot = () =>
    studioRoot || path.join(os.homedir(), ".bluedraft", "character-studio");

  function identityFor(scope = "live", actorId = "aria_live") {
    return {
      workspace: slugify(scope, "live"),
      projectId: "character-studio",
      assetId: SAFE_ACTOR_RE.test(actorId) ? actorId : "aria_live",
      edition: "remake",
      branch: "main",
    };
  }

  async function probeCapabilities() {
    try {
      const cap = await runMotionCli(resolveBin(), [], { op: "capabilities" }, 5000);
      const hasPhase4 = Boolean(cap?.export_human_glb && cap?.human_perform && cap?.face_perform);
      return { available: hasPhase4, capabilities: cap };
    } catch (err) {
      return { available: false, error: err.message, capabilities: null };
    }
  }

  async function listTakes() {
    const dir = path.resolve(baseRoot());
    const rootCheck = assertRealDirSafe(dir);
    if (!rootCheck.ok) return [];
    const entries = await fsp.readdir(rootCheck.realPath, { withFileTypes: true }).catch(() => []);
    const out = [];
    for (const ent of entries) {
      if (ent.isSymbolicLink() || !ent.isDirectory() || !TAKE_ID_RE.test(ent.name)) continue;
      const takeDir = path.join(rootCheck.realPath, ent.name);
      const integrity = verifyTakeBundleIntegrity(takeDir, ent.name, rootCheck.realPath);
      if (!integrity.meta) continue;
      if (integrity.ok) {
        out.push({
          ...integrity.meta,
          integrityOk: true,
          integrityError: null,
          measuredGeometry: integrity.measuredGeometry,
        });
      } else {
        const raw = integrity.meta && typeof integrity.meta === "object" && !Array.isArray(integrity.meta) ? integrity.meta : {};
        out.push({
          takeId: ent.name,
          mode: raw.mode === "dialogue" ? "dialogue" : "single",
          actorId: typeof raw.actorId === "string" && SAFE_ACTOR_RE.test(raw.actorId) ? raw.actorId : "actor",
          title: typeof raw.title === "string" && raw.title.trim() ? raw.title.slice(0, 80) : ent.name,
          createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
          emotion: "",
          glbUrl: `/api/character-studio?take=${encodeURIComponent(ent.name)}&file=actor.glb`,
          glbBytes: 0,
          glbSha256: "",
          duration_s: 0,
          stature_m: 1.72,
          actionPreset:
            typeof raw.actionPreset === "string" && (VALID_ACTIONS.has(raw.actionPreset) || raw.actionPreset === "social_dialogue")
              ? raw.actionPreset
              : "walk_reach",
          handPose: "",
          terrainKind: "flat",
          dialogueText: "",
          verified: false,
          integrityOk: false,
          integrityError: integrity.reason,
          measuredGeometry: null,
          counts: null,
          checks: null,
          cameraShots: null,
          headTrack: [],
          schedule: [],
          brainPlan: null,
          brainReceipts: null,
        });
      }
    }
    out.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    return out.slice(0, 24);
  }

  return async function handleCharacterStudio({ req, res, onHost, url, readBody, sendJson }) {
    if (!onHost) {
      sendJson(res, 403, { error: "Character Studio is available on the local host only." });
      return;
    }

    // Serve take GLB / JSON files safely via GET
    if (req.method === "GET") {
      const takeId = url.searchParams.get("take") || "";
      const file = url.searchParams.get("file") || "";
      if (takeId && file) {
        if (!TAKE_ID_RE.test(takeId) || !ALLOWED_FILES.has(file)) {
          sendJson(res, 400, { error: "Invalid take or filename." });
          return;
        }
        const root = path.resolve(baseRoot());
        const takeDir = path.resolve(root, takeId);
        const target = path.resolve(takeDir, file);
        if (!target.startsWith(root + path.sep) || !takeDir.startsWith(root + path.sep)) {
          sendJson(res, 400, { error: "Invalid take or filename." });
          return;
        }
        const integrity = verifyTakeBundleIntegrity(takeDir, takeId, root);
        if (integrity.reason === "missing_meta" || integrity.reason === "missing_dir") {
          sendJson(res, 404, { error: "Take not found." });
          return;
        }
        if (integrity.reason === "symlink_forbidden" || integrity.reason === "path_escape") {
          sendJson(res, 403, { error: "Symlinks and path escapes are forbidden in Character Studio takes.", reason: integrity.reason });
          return;
        }
        if (!integrity.ok) {
          sendJson(res, 409, {
            error: "Take artifact failed SHA-256 / report integrity check (missing, stale, or modified file).",
            reason: integrity.reason,
          });
          return;
        }
        let data;
        if (file === "actor.glb") {
          data = integrity.glbBuf;
        } else if (file === "report.json" && integrity.reportBuf) {
          data = integrity.reportBuf;
        } else if (file === "social.json" && integrity.socialBuf) {
          data = integrity.socialBuf;
        } else {
          const targetRead = readRegularFileSafe(path.join(integrity.realTakeDir, file), integrity.realTakeDir);
          if (!targetRead.ok) {
            if (targetRead.reason === "missing") {
              sendJson(res, 404, { error: "Take file not found." });
              return;
            }
            if (targetRead.reason === "symlink_forbidden" || targetRead.reason === "path_escape") {
              sendJson(res, 403, { error: "Symlinks are not permitted in take directories.", reason: targetRead.reason });
              return;
            }
            sendJson(res, 409, { error: "Take file could not be safely read.", reason: targetRead.reason });
            return;
          }
          data = targetRead.buf;
        }
        const mime = file.endsWith(".glb") ? "model/gltf-binary" : "application/json; charset=utf-8";
        res.writeHead(200, {
          "Content-Type": mime,
          "Content-Length": data.length,
          "X-BlueDraft-GLB-SHA256": integrity.actualSha,
          "Cross-Origin-Resource-Policy": "same-origin",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        });
        res.end(data);
        return;
      }

      const scope = url.searchParams.get("scope") || "live";
      const actorId = url.searchParams.get("actorId") || "aria_live";
      const cap = await probeCapabilities();
      const takes = await listTakes();
      const prefs = brain?.character
        ? brain.character.recallExpressivePreferences({ identity: identityFor(scope, actorId) }).preferences
        : {};
      sendJson(res, 200, {
        ok: true,
        phase4Available: cap.available,
        capabilities: cap.capabilities,
        capabilityError: cap.available ? null : cap.error || "Installed bluedraft CLI does not yet include Phase 4 character ops.",
        takes,
        preferences: prefs,
      });
      return;
    }

    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed." });
      return;
    }

    const hdrs = req.headers || {};
    if (
      hdrs["x-bluedraft-build"] !== "1" ||
      !/^application\/json\b/i.test(String(hdrs["content-type"] || ""))
    ) {
      sendJson(res, 403, { error: "Use the local BlueDraft app." });
      return;
    }

    let body;
    try {
      body = JSON.parse(await readBody(req, 1024 * 1024));
    } catch {
      sendJson(res, 400, { error: "Invalid JSON body." });
      return;
    }
    const action = String(body?.action || "");

    try {
      if (action === "status") {
        const cap = await probeCapabilities();
        const takes = await listTakes();
        const prefs = brain?.character
          ? brain.character.recallExpressivePreferences({
              identity: identityFor(body.scope, body.actorId),
            }).preferences
          : {};
        sendJson(res, 200, { ok: true, phase4Available: cap.available, capabilities: cap.capabilities, takes, preferences: prefs });
        return;
      }

      if (action === "plan") {
        const spec = buildPerformanceSpec(body);
        const identity = identityFor(body.scope, spec.actorId);
        const plan = brain?.character
          ? brain.character.planCharacterPerformance({
              identity,
              request: spec.performance,
              allowStyleMemory: body.allowStyleMemory !== false,
            })
          : null;
        sendJson(res, 200, { ok: true, plan, spec: { actorId: spec.actorId, stature: spec.stature, actionPreset: spec.actionPreset, terrainKind: spec.terrainKind } });
        return;
      }

      if (action === "remember_style") {
        if (!brain?.character) {
          sendJson(res, 500, { error: "Design Brain character memory is unavailable." });
          return;
        }
        if (body.consented !== true) {
          sendJson(res, 400, { error: "Explicit consent is required to remember expressive style preferences." });
          return;
        }
        const identity = identityFor(body.scope, body.actorId);
        const saved = [];
        for (const domain of ["eye_feel", "face_feel", "posture_feel"]) {
          if (body[domain] && typeof body[domain] === "object" && Object.keys(body[domain]).length > 0) {
            saved.push(
              brain.character.recordExpressivePreference({
                identity,
                domain,
                params: body[domain],
                consented: true,
                assetScoped: body.assetScoped === true,
              }),
            );
          }
        }
        const preferences = brain.character.recallExpressivePreferences({ identity }).preferences;
        sendJson(res, 200, { ok: true, savedCount: saved.length, preferences });
        return;
      }

      if (action === "forget_style") {
        if (!brain?.character) {
          sendJson(res, 500, { error: "Design Brain character memory is unavailable." });
          return;
        }
        const identity = identityFor(body.scope, body.actorId);
        const result = brain.character.forgetCharacterMemory({
          identity,
          bucket: body.bucket === "all" ? "all" : "expressive",
        });
        const preferences = brain.character.recallExpressivePreferences({ identity }).preferences;
        sendJson(res, 200, { ok: true, ...result, preferences });
        return;
      }

      if (action === "rehearse") {
        const spec = buildPerformanceSpec(body);
        const identity = identityFor(body.scope, spec.actorId);
        const allowStyleMemory = body.allowStyleMemory !== false;

        // 1. BRAIN-FIRST PLANNING: recall verified receipts + scoped consented style BEFORE running Rust!
        const rigDigest = sha256Json({
          body: spec.performance.body,
          terrain: spec.performance.terrain || null,
          actionPreset: spec.actionPreset,
        });
        const binding = {
          project_rev: "phase4_v1",
          asset_rev: spec.actionPreset,
          rig_digest: rigDigest,
        };
        const brainPlan = brain?.character
          ? brain.character.planCharacterPerformance({
              identity,
              binding,
              request: spec.performance,
              allowStyleMemory,
            })
          : null;

        const plannedPerf = brainPlan ? brainPlan.patched_request : spec.performance;
        // Strip top-level `op` from nested performance object if present (human_perform accepts optional op, clean either way)
        const cliBin = resolveBin();

        // 2. Optional speech prosody & Cohen-Massaro viseme compilation via `direct_dialogue`
        let dialogueReport = null;
        if (spec.dialogueText.length > 0) {
          dialogueReport = await runMotionCli(cliBin, [], {
            op: "direct_dialogue",
            id: `${spec.actorId}_speech`,
            text: spec.dialogueText,
            emotion: spec.emotion,
            fps: plannedPerf.fps,
            include_body: false,
            style: plannedPerf.coupled_face?.style || {},
          });
          if (Array.isArray(dialogueReport?.visemes) && dialogueReport.visemes.length > 0) {
            plannedPerf.coupled_face = {
              ...(plannedPerf.coupled_face || {}),
              visemes: dialogueReport.visemes,
            };
          }
        }

        // 3. Compile verified animated 26-bone + 18-morph + eye-tracked GLB via CLI `--out` (create-new, ZERO path fields in stdin!)
        const takeId = `${slugify(spec.actorId, "actor").slice(0, 24)}_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
        const rootDir = path.resolve(baseRoot());
        await fsp.mkdir(rootDir, { recursive: true });
        const rootSafe = assertRealDirSafe(rootDir);
        if (!rootSafe.ok) {
          throw Object.assign(Error("Character studio storage root failed confinement check."), { status: 403 });
        }
        const takeDir = path.join(rootSafe.realPath, takeId);
        await fsp.mkdir(takeDir, { recursive: false });
        const glbPath = path.join(takeDir, "actor.glb");
        try {

        const withPonytail = body.withPonytail === true;
        const withGlasses = body.withGlasses === true;
        const wardrobe = VALID_WARDROBES.has(body.wardrobe) ? body.wardrobe : "studio";
        const hairstyle = VALID_HAIRSTYLES.has(body.hairstyle) ? body.hairstyle : "classic";
        const skinTone = VALID_SKIN_TONES.has(body.skinTone) ? body.skinTone : "auto";
        const hairColor = VALID_HAIR_COLORS.has(body.hairColor) ? body.hairColor : "auto";
        const eyeColor = VALID_EYE_COLORS.has(body.eyeColor) ? body.eyeColor : "auto";
        const handPose = VALID_HAND_POSES.has(body.handPose) ? body.handPose : "auto";
        const withTerrainMesh = spec.terrainKind !== "flat";
        const propEligible =
          spec.actionPreset === "walk_reach" ||
          spec.actionPreset === "reach_overhead" ||
          spec.actionPreset === "crouch_inspect" ||
          spec.actionPreset === "sit_bench";
        const isReachPlinthAction =
          spec.actionPreset === "walk_reach" || spec.actionPreset === "reach_overhead";
        const requestedPropMode = VALID_PROP_MODES.has(body.propMode)
          ? body.propMode
          : body.withStageProp === false
            ? "off"
            : "auto";
        const propMode = propEligible
          ? isReachPlinthAction
            ? requestedPropMode
            : body.withStageProp === false || requestedPropMode === "off"
              ? "off"
              : "auto"
          : "off";
        const withStageProp = propEligible && propMode !== "off";
        const useFixedContactIk = isReachPlinthAction && propMode === "fixed_ik";
        const stagePropSpec = withStageProp
          ? spec.actionPreset === "sit_bench"
            ? {
                kind: "studio_bench",
                target_world_m: [0.0, Number((spec.stature * 0.262).toFixed(3)), -0.23],
              }
            : spec.actionPreset === "crouch_inspect"
              ? {
                  kind: "inspect_pedestal",
                  target_world_m: [0.0, Number((spec.stature * 0.44).toFixed(3)), 0.72],
                  radius_m: 0.042,
                  fit_to_reach: false,
                  gaze_at_orb: spec.gazePreset === "auto",
                }
              : spec.actionPreset === "reach_overhead"
                ? {
                    kind: "reach_plinth",
                    target_world_m: [
                      Number((-0.140 * spec.stature).toFixed(3)),
                      Number((spec.stature * 1.035).toFixed(3)),
                      Number((0.165 * spec.stature).toFixed(3)),
                    ],
                    radius_m: 0.044,
                    fit_to_reach: !useFixedContactIk,
                    ...(useFixedContactIk ? { solve_near_reach: true } : {}),
                    gaze_at_orb: spec.gazePreset === "auto",
                  }
                : {
                    kind: "reach_plinth",
                    target_world_m: [
                      Number((-0.1279 * spec.stature).toFixed(3)),
                      Number((spec.stature * 0.86).toFixed(3)),
                      Number((1.1 + 0.2558 * spec.stature).toFixed(3)),
                    ],
                    radius_m: 0.044,
                    fit_to_reach: !useFixedContactIk,
                    ...(useFixedContactIk ? { solve_near_reach: true } : {}),
                    gaze_at_orb: spec.gazePreset === "auto",
                  }
          : null;
        const glbReq = {
          op: "export_human_glb",
          id: spec.actorId,
          with_ponytail: withPonytail,
          with_glasses: withGlasses,
          with_terrain_mesh: withTerrainMesh,
          ...(stagePropSpec ? { with_stage_prop: stagePropSpec } : {}),
          wardrobe,
          hairstyle,
          ...(skinTone !== "auto" ? { skin_tone: skinTone } : {}),
          ...(hairColor !== "auto" ? { hair_color: hairColor } : {}),
          ...(eyeColor !== "auto" ? { eye_color: eyeColor } : {}),
          performance: plannedPerf,
        };
        if (handPose !== "auto") {
          const handLen = Number((0.1075 * spec.stature).toFixed(4));
          glbReq.coupled_hands = {
            op: "hand_perform",
            id: `${spec.actorId}_hands`,
            duration_s: spec.totalDur,
            fps: plannedPerf.fps,
            hand_length_m: handLen,
            beats: [
              {
                id: "pose_main",
                pose: handPose,
                start_s: 0.0,
                end_s: spec.totalDur,
                side: "both",
                intensity: 0.92,
                ...(handPose === "precision_pinch" ? { grasp_radius_m: Number((handLen * 0.044).toFixed(4)) } : {}),
                ...(handPose === "power_cylinder" ? { grasp_radius_m: Number((handLen * 0.145).toFixed(4)) } : {}),
              },
            ],
          };
        }
        let report;
        try {
          report = await runMotionCli(cliBin, ["--out", glbPath], glbReq, 60000);
        } catch (err) {
          await fsp.rm(takeDir, { recursive: true, force: true }).catch(() => {});
          if (/--out|character checks failed/i.test(String(err?.message || ""))) {
            const diag = await runMotionCli(cliBin, [], glbReq, 30000).catch(() => null);
            const friendly = summarizeFailedChecks(diag);
            if (friendly) {
              throw Object.assign(Error(friendly), { status: 409 });
            }
            throw Object.assign(
              Error("Character verification failed for the selected pose, stature, or stage prop configuration."),
              { status: 409 },
            );
          }
          throw err;
        }

        if (!fs.existsSync(glbPath)) {
          await fsp.rm(takeDir, { recursive: true, force: true }).catch(() => {});
          throw Object.assign(Error("Character engine did not write actor.glb."), { status: 500 });
        }
        const diskSha = sha256File(glbPath);
        if (typeof report?.glb_sha256 !== "string" || report.glb_sha256 !== diskSha) {
          await fsp.rm(takeDir, { recursive: true, force: true }).catch(() => {});
          throw Object.assign(Error("GLB digest mismatch or missing glb_sha256 between report and written bytes."), { status: 500 });
        }

        const singleReportVerdict = validateSingleChecks(report?.checks, report?.counts, { withStageProp });
        // Old binaries may still return a positive clip-wide minimum. Require each
        // requested hand and beat before recording verified evidence in the Brain.
        if (useFixedContactIk) {
          const goals = report?.checks?.reach_orb_goals;
          const reaches = plannedPerf.beats.filter(b => b.kind === "reach");
          if (report?.status !== "ok" || !singleReportVerdict.ok ||
              report.checks.prop_placement_mode !== "fixed_world_near_reach" ||
              !Array.isArray(goals) || !reaches.length || goals.length !== reaches.length ||
              reaches.some((b, i) => goals[i]?.beat_id !== b.id || goals[i]?.side !== b.side)) {
            await fsp.rm(takeDir, { recursive: true, force: true }).catch(() => {});
            throw Object.assign(Error("Rehearse with a Bluedraft engine that verifies each hand throughout the hold."), { status: 409 });
          }
        }

        // 4. Compute real cinematographic camera views via `frame_character_shot` anchored at actor local origin
        //    so live head tracking in CharacterStudio smoothly translates every shot with the actor!
        //    For climbing terrain (`stairs` / `ramp`), give `full_body` and `medium` a clear 3/4 side-profile
        //    so the upper stair risers never occlude the actor's climbing feet!
        const cameraShots = {};
        for (const shotKind of ["full_body", "medium", "medium_closeup", "close_up"]) {
          if (spec.actionPreset === "reach_overhead" && shotKind === "full_body") {
            const h = spec.stature;
            cameraShots.full_body = {
              eye: [1.05, Number((h * 0.86).toFixed(3)), 3.45],
              target: [-0.04, Number((h * 0.62).toFixed(3)), 0.08],
              fov: 38,
            };
            continue;
          }
          if (withTerrainMesh && (shotKind === "full_body" || shotKind === "medium")) {
            const h = spec.stature;
            cameraShots[shotKind] =
              shotKind === "full_body"
                ? {
                    eye: [3.65, Number((h * 0.78).toFixed(3)), 0.75],
                    target: [0.0, Number((h * 0.56).toFixed(3)), 0.45],
                    fov: 36,
                  }
                : {
                    eye: [2.45, Number((h * 0.84).toFixed(3)), 0.65],
                    target: [0.0, Number((h * 0.70).toFixed(3)), 0.30],
                    fov: 35,
                  };
            continue;
          }
          try {
            const shot = await runMotionCli(cliBin, [], {
              op: "frame_character_shot",
              id: `${spec.actorId}_${shotKind}`,
              shot_kind: shotKind,
              duration_s: 0.5,
              fps: 24,
              vertical_fov_deg: shotKind === "close_up" ? 28 : 34,
              actors: [
                {
                  id: spec.actorId,
                  position_m: [0.0, 0.0, 0.0],
                  facing: [0.0, 0.0, 1.0],
                  stature_m: spec.stature,
                },
              ],
            });
            const f0 = shot?.frames?.[0];
            if (f0) {
              cameraShots[shotKind] = {
                eye: f0.position_m,
                target: f0.target_m,
                fov: shot.vertical_fov_deg,
                focus_distance_m: f0.focus_distance_m,
                eye_ndc_y: shot.checks?.subject_eye_screen_ndc_y,
              };
            }
          } catch {
            // non-fatal fallback if camera op unavailable
          }
        }

        // 5. Optional live face + body detailed audit for UI telemetry & Bucket 1 Brain receipt
        //    Propagate solved fixed-world contact IK offsets AND exact solved cue orb gaze so `bodyAudit` matches the exported GLB!
        const auditPerf = JSON.parse(JSON.stringify(plannedPerf));
        if (
          typeof report?.checks?.solved_contact_backoff_m === "number" &&
          Array.isArray(auditPerf?.beats)
        ) {
          for (const b of auditPerf.beats) {
            if (b?.kind === "reach") {
              b.contact_backoff_m = report.checks.solved_contact_backoff_m;
              if (typeof report.checks.solved_approach_clearance_m === "number") {
                b.approach_clearance_m = report.checks.solved_approach_clearance_m;
              }
              if (typeof report.checks.solved_contact_elevate_m === "number") {
                b.contact_elevate_m = report.checks.solved_contact_elevate_m;
              }
            }
          }
        }
        if (
          spec.gazePreset === "auto" &&
          Array.isArray(report?.checks?.prop_orb_center_world_m) &&
          report.checks.prop_orb_center_world_m.length === 3 &&
          Array.isArray(auditPerf?.coupled_face?.beats) &&
          auditPerf.coupled_face.beats.length > 0
        ) {
          const ft = typeof report.checks.prop_focus_time_s === "number" ? report.checks.prop_focus_time_s : null;
          let matchedAny = false;
          if (ft !== null) {
            const nBeats = auditPerf.coupled_face.beats.length;
            for (let bi = 0; bi < nBeats; bi++) {
              const b = auditPerf.coupled_face.beats[bi];
              const bs = Number(b.start_s ?? 0);
              const be = Number(b.end_s ?? spec.totalDur);
              const inBeat = ft >= bs - 1e-6 && (ft < be - 1e-6 || (bi + 1 === nBeats && ft <= be + 1e-4));
              if (inBeat) {
                b.gaze_world_m = report.checks.prop_orb_center_world_m;
                matchedAny = true;
                break;
              }
            }
          }
          if (!matchedAny) {
            auditPerf.coupled_face.beats[auditPerf.coupled_face.beats.length - 1].gaze_world_m =
              report.checks.prop_orb_center_world_m;
          }
        }
        let bodyAudit = null;
        try {
          bodyAudit = await runMotionCli(cliBin, [], {
            ...auditPerf,
            op: "human_perform",
          });
        } catch {
          bodyAudit = null;
        }

        // 6. Optional XPBD ponytail secondary dynamics verification
        let secondaryReport = null;
        if (body.withPonytail === true && Array.isArray(bodyAudit?.head_poses) && bodyAudit.head_poses.length >= 2) {
          try {
            secondaryReport = await runMotionCli(cliBin, [], {
              op: "simulate_secondary_chain",
              id: `${spec.actorId}_hair`,
              root_local_m: [0.0, 0.04, -0.095],
              segment_rest_local_m: [
                [0.0, -0.06, -0.02],
                [0.0, -0.07, -0.01],
                [0.0, -0.07, 0.0],
                [0.0, -0.07, 0.0],
              ],
              stiffness: 0.18,
              damping: 0.14,
              wind_mps: [0.0, 0.0, 2.0],
              anchor_poses: bodyAudit.head_poses.slice(0, 60),
              colliders: [
                { id: "cranium", a_m: [0.0, 0.03, 0.0], b_m: [0.0, 0.07, 0.0], radius_m: 0.092, attach_to_anchor: true },
                { id: "neck", a_m: [0.0, -0.14, 0.0], b_m: [0.0, 0.0, 0.0], radius_m: 0.055, attach_to_anchor: true },
              ],
            });
          } catch {
            secondaryReport = null;
          }
        }

        // 7. Record Bucket 1 verified anatomical receipts in Brain ONLY if host checks genuinely passed!
        let brainReceipts = null;
        if (brain?.character && report?.checks?.passed === true && bodyAudit?.checks?.passed === true) {
          const faceChecks = bodyAudit?.coupled_face?.checks;
          const bRec = brain.character.recordAnatomicalReceipt({
            identity,
            kind: "human_body",
            binding: { ...binding, result_digest: diskSha },
            stature_m: spec.stature,
            checks: bodyAudit.checks,
            state: "verified",
          });
          let fRec = null;
          if (faceChecks?.passed === true) {
            fRec = brain.character.recordAnatomicalReceipt({
              identity,
              kind: "face",
              binding: { ...binding, result_digest: diskSha },
              stature_m: spec.stature,
              interpupillary_m: bodyAudit?.coupled_face?.capabilities?.interpupillary_m ?? null,
              checks: faceChecks,
              state: "verified",
            });
          }
          brainReceipts = { human_body: bRec.receipt_id, face: fRec?.receipt_id || null };
        }

        const headTrack = Array.isArray(bodyAudit?.head_poses)
          ? bodyAudit.head_poses
              .filter((hp) => typeof hp?.time_s === "number" && Array.isArray(hp?.position_m) && hp.position_m.length === 3)
              .map((hp) => [
                Number(hp.time_s.toFixed(4)),
                Number(hp.position_m[0].toFixed(4)),
                Number(hp.position_m[1].toFixed(4)),
                Number(hp.position_m[2].toFixed(4)),
              ])
          : [];
        const headRef = headTrack.length > 0 ? headTrack[0].slice(1) : [0, Number((spec.stature * 0.9).toFixed(4)), 0];
        const allVerified =
          report?.status === "ok" &&
          singleReportVerdict.ok &&
          bodyAudit?.checks?.passed === true &&
          (bodyAudit?.coupled_face ? bodyAudit.coupled_face.checks?.passed === true : true) &&
          (secondaryReport ? secondaryReport.checks?.passed === true : true);
        const measuredGeometry = measureGlbGeometry(fs.readFileSync(glbPath));
        const reportJsonText = JSON.stringify(report, null, 2);
        const reportSha256 = sha256Buffer(Buffer.from(reportJsonText, "utf8"));

        const summary = {
          takeId,
          mode: "single",
          actorId: spec.actorId,
          title: `${spec.actorId} · ${spec.actionPreset.replaceAll("_", " ")}`,
          createdAt: new Date().toISOString(),
          verified: allVerified,
          integrityOk: true,
          integrityError: null,
          glbUrl: `/api/character-studio?take=${encodeURIComponent(takeId)}&file=actor.glb`,
          glbBytes: report.glb_bytes,
          glbSha256: diskSha,
          reportSha256,
          measuredGeometry,
          duration_s: spec.totalDur,
          bodyPreset: spec.bodyPreset,
          stature_m: spec.stature,
          actionPreset: spec.actionPreset,
          posture: spec.explicitPosture,
          terrainKind: spec.terrainKind,
          emotion: spec.emotion,
          endEmotion: spec.endEmotion,
          gazePreset: spec.gazePreset,
          ambient_lux: spec.ambientLux,
          blink_rate_per_min: spec.explicitBlinkRate,
          vor_gain: spec.explicitVorGain,
          wardrobe,
          hairstyle,
          skinTone,
          hairColor,
          eyeColor,
          handPose,
          withPonytail,
          withGlasses,
          withTerrainMesh,
          withStageProp,
          propMode,
          dialogueText: spec.dialogueText,
          counts: report.counts,
          checks: {
            ...report.checks,
            body: bodyAudit?.checks || null,
            face: bodyAudit?.coupled_face?.checks || null,
            secondary: secondaryReport?.checks || null,
          },
          cameraShots,
          headRef,
          headTrack,
          brainPlan: brainPlan
            ? {
                memory_applied: brainPlan.memory_applied,
                memory_keys_applied: brainPlan.memory_keys_applied,
                anatomy_status: brainPlan.anatomy_status,
                resolved_style: brainPlan.resolved_style,
                provenance: brainPlan.provenance,
                causal_fingerprint: brainPlan.causal_fingerprint,
              }
            : null,
          brainReceipts,
        };

        // Write bound report + sidecars FIRST, then atomically publish meta.json LAST!
        await writeFileAtomic(path.join(takeDir, "report.json"), reportJsonText);
        if (brainPlan) {
          await writeFileAtomic(path.join(takeDir, "plan.json"), JSON.stringify(brainPlan, null, 2));
        }
        await writeFileAtomic(path.join(takeDir, "camera.json"), JSON.stringify(cameraShots, null, 2));
        if (dialogueReport) {
          await writeFileAtomic(
            path.join(takeDir, "dialogue.json"),
            JSON.stringify({ text: spec.dialogueText, checks: dialogueReport.checks, visemes: dialogueReport.visemes }, null, 2),
          );
        }
        if (secondaryReport) {
          await writeFileAtomic(path.join(takeDir, "secondary.json"), JSON.stringify({ checks: secondaryReport.checks }, null, 2));
        }
        await writeFileAtomic(path.join(takeDir, "meta.json"), JSON.stringify(summary, null, 2));

        const takes = await listTakes();
        sendJson(res, 200, { ok: true, take: summary, takes });
        return;
        } catch (err) {
          await fsp.rm(takeDir, { recursive: true, force: true }).catch(() => {});
          throw err;
        }
      }

      if (action === "rehearse_dialogue") {
        const cliBin = resolveBin();
        const fps = Math.max(24, Math.min(30, Math.round(Number(body.fps) || 24)));
        const ambientLux = Math.max(1, Math.min(100000, Number(body.ambient_lux) || 350));
        const ariaLine = String(
          body.ariaLine || "Are the joint limits and balance checks holding on this prototype?",
        )
          .trim()
          .slice(0, 180);
        const marcusLine = String(
          body.marcusLine || "Yes, zero foot slip and smooth eye tracking on every frame.",
        )
          .trim()
          .slice(0, 180);
        const ariaReply = String(body.ariaReply || "").trim().slice(0, 180);
        const ariaEmotion = VALID_EMOTIONS.has(body.ariaEmotion) ? body.ariaEmotion : "warm_smile";
        const marcusEmotion = VALID_EMOTIONS.has(body.marcusEmotion) ? body.marcusEmotion : "joy";
        const ariaWardrobe = VALID_WARDROBES.has(body.ariaWardrobe) ? body.ariaWardrobe : "studio";
        const marcusWardrobe = VALID_WARDROBES.has(body.marcusWardrobe) ? body.marcusWardrobe : "emerald";
        const ariaHairstyle = VALID_HAIRSTYLES.has(body.ariaHairstyle) ? body.ariaHairstyle : "classic";
        const marcusHairstyle = VALID_HAIRSTYLES.has(body.marcusHairstyle) ? body.marcusHairstyle : "short_crop";
        const ariaSkinTone = VALID_SKIN_TONES.has(body.ariaSkinTone) ? body.ariaSkinTone : "auto";
        const marcusSkinTone = VALID_SKIN_TONES.has(body.marcusSkinTone) ? body.marcusSkinTone : "auto";
        const ariaHairColor = VALID_HAIR_COLORS.has(body.ariaHairColor) ? body.ariaHairColor : "auto";
        const marcusHairColor = VALID_HAIR_COLORS.has(body.marcusHairColor) ? body.marcusHairColor : "auto";
        const ariaGlasses = body.ariaGlasses === true;
        const marcusGlasses = body.marcusGlasses === true;
        const separation = Math.max(0.95, Math.min(2.2, Number(body.separation_m) || 1.38));
        const halfSep = Number((separation * 0.5).toFixed(3));

        const actorSpecs = [
          {
            id: "aria",
            label: "Aria",
            position_m: [0.0, 0.0, -halfSep],
            facing_yaw_deg: 0.0,
            facing: [0.0, 0.0, 1.0],
            stature_m: 1.72,
            preset: "athletic",
            posture: "confident",
            attitude: "confident",
            wardrobe: ariaWardrobe,
            hairstyle: ariaHairstyle,
            skin_tone: ariaSkinTone,
            hair_color: ariaHairColor,
            with_glasses: ariaGlasses,
            with_ponytail: body.withPonytail !== false,
          },
          {
            id: "marcus",
            label: "Marcus",
            position_m: [0.0, 0.0, halfSep],
            facing_yaw_deg: 180.0,
            facing: [0.0, 0.0, -1.0],
            stature_m: 1.80,
            preset: "adult_average",
            posture: "relaxed",
            attitude: "warm",
            wardrobe: marcusWardrobe,
            hairstyle: marcusHairstyle,
            skin_tone: marcusSkinTone,
            hair_color: marcusHairColor,
            with_glasses: marcusGlasses,
            with_ponytail: false,
          },
        ];

        const turns = [
          {
            speaker_id: "aria",
            listener_id: "marcus",
            text: ariaLine,
            emotion: ariaEmotion,
            listener_emotion: "focused",
            turn_gap_s: 0.24,
          },
          {
            speaker_id: "marcus",
            listener_id: "aria",
            text: marcusLine,
            emotion: marcusEmotion,
            listener_emotion: "warm_smile",
            turn_gap_s: 0.20,
          },
        ];
        if (ariaReply.length > 0) {
          turns.push({
            speaker_id: "aria",
            listener_id: "marcus",
            text: ariaReply,
            emotion: "joy",
            listener_emotion: "warm_smile",
            turn_gap_s: 0.18,
          });
        }

        // 1. Coordinate synchronized Argyle-Cook gaze, proxemics & turn-taking via pure-Rust `social_scene`!
        const socialReport = await runMotionCli(
          cliBin,
          [],
          {
            op: "social_scene",
            id: "studio_dialogue",
            fps,
            actors: actorSpecs.map((a) => ({
              id: a.id,
              position_m: a.position_m,
              facing_yaw_deg: a.facing_yaw_deg,
              stature_m: a.stature_m,
              preset: a.preset,
              posture: a.posture,
              attitude: a.attitude,
            })),
            turns,
          },
          60000,
        );

        const takeId = `dialogue_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
        const rootDir = path.resolve(baseRoot());
        await fsp.mkdir(rootDir, { recursive: true });
        const rootSafe = assertRealDirSafe(rootDir);
        if (!rootSafe.ok) {
          throw Object.assign(Error("Character studio storage root failed confinement check."), { status: 403 });
        }
        const takeDir = path.join(rootSafe.realPath, takeId);
        await fsp.mkdir(takeDir, { recursive: false });

        // 2. Compile BOTH animated actors via verified pure-Rust `export_human_glb` and merge into ONE GLB!
        const compiledActors = [];
        const actorReports = [];
        try {
          for (let i = 0; i < actorSpecs.length; i++) {
            const spec = actorSpecs[i];
            const socialActor = socialReport.actors.find((a) => a.id === spec.id);
            if (!socialActor || !Array.isArray(socialActor.body_beats) || socialActor.body_beats.length === 0) {
              throw Object.assign(Error(`Missing social_scene timeline for actor '${spec.id}'.`), { status: 500 });
            }
            const localFaceBeats = (socialActor.face_beats || []).map((fb) => {
              const out = { ...fb };
              if (Array.isArray(fb.gaze_world_m) && fb.gaze_world_m.length === 3) {
                out.gaze_world_m = worldToActorLocal(fb.gaze_world_m, spec.position_m, spec.facing_yaw_deg);
              }
              return out;
            });
            const partPath = path.join(takeDir, `${spec.id}.glb`);
            const rep = await runMotionCli(
              cliBin,
              ["--out", partPath],
              {
                op: "export_human_glb",
                id: spec.id,
                with_ponytail: spec.with_ponytail,
                with_glasses: spec.with_glasses,
                wardrobe: spec.wardrobe,
                hairstyle: spec.hairstyle,
                ...(spec.skin_tone && spec.skin_tone !== "auto" ? { skin_tone: spec.skin_tone } : {}),
                ...(spec.hair_color && spec.hair_color !== "auto" ? { hair_color: spec.hair_color } : {}),
                performance: {
                  op: "human_perform",
                  id: spec.id,
                  fps,
                  body: { stature_m: spec.stature_m, preset: spec.preset },
                  beats: socialActor.body_beats,
                  coupled_face: {
                    seed: 902101 + i * 97,
                    style: { ambient_lux: ambientLux },
                    beats: localFaceBeats,
                    visemes: socialActor.visemes || [],
                  },
                },
              },
              60000,
            );
            const partSha = sha256File(partPath);
            if (typeof rep?.glb_sha256 !== "string" || rep.glb_sha256 !== partSha) {
              throw Object.assign(Error(`GLB digest mismatch for dialogue actor '${spec.id}'.`), { status: 500 });
            }
            compiledActors.push({ ...spec, glbPath: partPath });
            actorReports.push(rep);
          }

          const merged = mergeHumanActorGlbs(compiledActors);
          const glbPath = path.join(takeDir, "actor.glb");
          await fsp.writeFile(glbPath, merged.bytes);
          // Clean up temporary individual actor GLBs after merge
          for (const ca of compiledActors) {
            await fsp.rm(ca.glbPath, { force: true }).catch(() => {});
          }

          const diskSha = sha256File(glbPath);
          const camActors = actorSpecs.map((a) => ({
            id: a.id,
            position_m: a.position_m,
            facing: a.facing,
            stature_m: a.stature_m,
          }));
          const cameraShots = {};
          // Keep ALL 5 shots strictly on the SAME 180° line-of-action hemisphere (+X) by passing BOTH actors!
          const shotSpecs = [
            { key: "two_shot", shot_kind: "two_shot", subject_id: "aria", fov: 36, actors: camActors },
            { key: "ots_aria", shot_kind: "over_the_shoulder", subject_id: "marcus", fov: 32, actors: camActors },
            { key: "ots_marcus", shot_kind: "over_the_shoulder", subject_id: "aria", fov: 32, actors: camActors },
            { key: "close_up_aria", shot_kind: "close_up", subject_id: "aria", fov: 28, actors: camActors },
            { key: "close_up_marcus", shot_kind: "close_up", subject_id: "marcus", fov: 28, actors: camActors },
          ];
          for (const ss of shotSpecs) {
            try {
              const shot = await runMotionCli(cliBin, [], {
                op: "frame_character_shot",
                id: `dialogue_${ss.key}`,
                shot_kind: ss.shot_kind,
                duration_s: 0.5,
                fps: 24,
                vertical_fov_deg: ss.fov,
                subject_id: ss.subject_id,
                line_of_action_side: 1.0,
                actors: ss.actors,
              });
              const f0 = shot?.frames?.[0];
              if (f0) {
                cameraShots[ss.key] = {
                  eye: f0.position_m,
                  target: f0.target_m,
                  fov: shot.vertical_fov_deg,
                  focus_distance_m: f0.focus_distance_m,
                  eye_ndc_y: shot.checks?.subject_eye_screen_ndc_y,
                };
              }
            } catch {
              // non-fatal camera fallback
            }
          }

          const allActorsOk = actorReports.every(
            (r) =>
              r?.status === "ok" &&
              r?.checks?.passed === true &&
              validateArticulatedHandOverlapEvidence(r?.checks).ok,
          );
          const allVerified = socialReport?.status === "ok" && socialReport?.checks?.passed === true && allActorsOk;
          const totalTris = actorReports.reduce(
            (acc, r) => acc + (r?.counts?.body_triangles || 0) + (r?.counts?.head_triangles || 0),
            0,
          );
          const totalChannels = actorReports.reduce((acc, r) => acc + (r?.counts?.animation_channels || 0), 0);
          const measuredGeometry = measureGlbGeometry(merged.bytes);
          const actorDigests = actorReports.map((r) => ({
            id: r.id,
            glb_sha256: r.glb_sha256,
            glb_bytes: r.glb_bytes,
          }));
          const actorChecksBound = actorReports.map((r) => ({
            id: r.id,
            status: r.status,
            passed: r.checks?.passed === true,
            min_sole_mm: r.checks?.min_skinned_sole_clearance_mm ?? null,
            hand_self_overlap_passed: r.checks?.hand_self_overlap_passed === true,
            hand_self_overlap_samples: r.checks?.hand_self_overlap_samples ?? null,
            hand_self_overlap_audit_samples: r.checks?.hand_self_overlap_audit_samples ?? null,
            max_hand_self_overlap_mm: r.checks?.max_hand_self_overlap_mm ?? null,
          }));
          const dialogueTextJoined = [ariaLine, marcusLine, ariaReply].filter(Boolean).join(" — ");
          const dialogueEmotionPair = `${ariaEmotion} / ${marcusEmotion}`;
          const socialBoundObj = {
            ...socialReport,
            _bound_take_id: takeId,
            _merged_glb_sha256: diskSha,
            _actor_digests: actorDigests,
            _actor_checks: actorChecksBound,
            _take_descriptor: {
              actionPreset: "social_dialogue",
              emotion: dialogueEmotionPair,
              stature_m: 1.76,
              terrainKind: "flat",
              dialogueText: dialogueTextJoined,
              ariaEmotion,
              marcusEmotion,
              ariaWardrobe,
              marcusWardrobe,
              ariaHairstyle,
              marcusHairstyle,
              ariaSkinTone,
              marcusSkinTone,
              ariaHairColor,
              marcusHairColor,
              ariaGlasses,
              marcusGlasses,
              withPonytail: actorSpecs[0].with_ponytail,
              separation_m: separation,
              ariaLine,
              marcusLine,
              ariaReply,
            },
          };
          const socialJsonText = JSON.stringify(socialBoundObj, null, 2);
          const socialSha256 = sha256Buffer(Buffer.from(socialJsonText, "utf8"));

          const summary = {
            takeId,
            mode: "dialogue",
            actorId: "aria_marcus_dialogue",
            title: "Aria & Marcus · Two-person dialogue",
            createdAt: new Date().toISOString(),
            verified: allVerified,
            integrityOk: true,
            integrityError: null,
            glbUrl: `/api/character-studio?take=${encodeURIComponent(takeId)}&file=actor.glb`,
            glbBytes: merged.bytes.length,
            glbSha256: diskSha,
            socialSha256,
            actorDigests,
            measuredGeometry,
            duration_s: socialReport.duration_s,
            stature_m: 1.76,
            actionPreset: "social_dialogue",
            terrainKind: "flat",
            emotion: `${ariaEmotion} / ${marcusEmotion}`,
            ariaLine,
            marcusLine,
            ariaReply,
            ariaEmotion,
            marcusEmotion,
            ariaWardrobe,
            marcusWardrobe,
            ariaHairstyle,
            marcusHairstyle,
            ariaSkinTone,
            marcusSkinTone,
            ariaHairColor,
            marcusHairColor,
            ariaGlasses,
            marcusGlasses,
            separation_m: separation,
            ambient_lux: ambientLux,
            withPonytail: actorSpecs[0].with_ponytail,
            dialogueText: [ariaLine, marcusLine, ariaReply].filter(Boolean).join(" — "),
            schedule: socialReport.schedule || [],
            counts: {
              bones: 52,
              finger_joints: 60,
              ponytail_segments: actorSpecs[0].with_ponytail ? 4 : 0,
              morph_targets: 18,
              body_triangles: totalTris,
              head_triangles: 0,
              animation_channels: totalChannels,
              actors: 2,
            },
            checks: {
              passed: allVerified,
              sole_clearance_passed: actorReports.every((r) => r?.checks?.sole_clearance_passed === true),
              morph_skin_fold_passed: actorReports.every((r) => r?.checks?.morph_skin_fold_passed === true),
              min_outward_winding_ratio: Math.min(
                ...actorReports.map((r) => Number(r?.checks?.min_outward_winding_ratio ?? 1)),
              ),
              social: socialReport.checks,
              actors: actorReports.map((r) => ({
                id: r.id,
                passed: r.checks?.passed === true,
                min_sole_mm: r.checks?.min_skinned_sole_clearance_mm ?? null,
                hand_self_overlap_passed: r.checks?.hand_self_overlap_passed === true,
                hand_self_overlap_samples: r.checks?.hand_self_overlap_samples ?? null,
                hand_self_overlap_audit_samples: r.checks?.hand_self_overlap_audit_samples ?? null,
                max_hand_self_overlap_mm: r.checks?.max_hand_self_overlap_mm ?? null,
              })),
            },
            cameraShots,
            headRef: [0, 1.55, 0],
            headTrack: [],
            brainPlan: null,
            brainReceipts: null,
          };

          // Write bound social.json + camera.json FIRST, then atomically publish meta.json LAST!
          await writeFileAtomic(path.join(takeDir, "social.json"), socialJsonText);
          await writeFileAtomic(path.join(takeDir, "camera.json"), JSON.stringify(cameraShots, null, 2));
          await writeFileAtomic(path.join(takeDir, "meta.json"), JSON.stringify(summary, null, 2));

          const takes = await listTakes();
          sendJson(res, 200, { ok: true, take: summary, takes });
          return;
        } catch (err) {
          await fsp.rm(takeDir, { recursive: true, force: true }).catch(() => {});
          throw err;
        }
      }

      if (action === "save_to_project") {
        const takeId = String(body.takeId || "");
        if (!TAKE_ID_RE.test(takeId)) {
          sendJson(res, 400, { error: "Invalid takeId." });
          return;
        }
        const root = path.resolve(baseRoot());
        const takeDir = path.resolve(root, takeId);
        const integrity = verifyTakeBundleIntegrity(takeDir, takeId, root);
        if (integrity.reason === "missing_meta" || integrity.reason === "missing_dir") {
          sendJson(res, 404, { error: "Saved character take not found." });
          return;
        }
        if (integrity.reason === "symlink_forbidden" || integrity.reason === "path_escape") {
          sendJson(res, 403, { error: "Symlinks and path escapes are forbidden in Character Studio takes.", reason: integrity.reason });
          return;
        }
        if (!integrity.ok) {
          sendJson(res, 409, {
            error: "Cannot save take to Projects: actor.glb or report failed SHA-256 / verification consistency check.",
            reason: integrity.reason,
          });
          return;
        }
        if (integrity.needsRecheck) {
          sendJson(res, 409, {
            error: integrity.recheckReason === "needs_recheck:missing_sustained_reach_audit"
              ? "Rehearse again to verify that the hand stays in range throughout each hold before saving."
              : "Take predates 60 Hz articulated-hand self-overlap verification. Re-rehearse to certify before saving to Projects.",
            reason: "needs_recheck",
          });
          return;
        }
        if (integrity.meta.verified !== true) {
          sendJson(res, 409, {
            error: "Cannot save an unverified character take as a verified project.",
            reason: "unverified_take",
          });
          return;
        }
        if (!liveDir) {
          sendJson(res, 409, { error: "No writable live project workspace is configured." });
          return;
        }
        const liveResolved = path.resolve(liveDir);
        await fsp.mkdir(liveResolved, { recursive: true });
        const liveSafe = assertRealDirSafe(liveResolved);
        if (!liveSafe.ok) {
          sendJson(res, 403, { error: "Project workspace root failed confinement check." });
          return;
        }
        const meta = integrity.meta;
        const measured = integrity.measuredGeometry;
        const slug = `${slugify(body.title || meta.actorId, "character")}-${Date.now().toString(36).slice(-4)}-${randomBytes(2).toString("hex")}`;
        const destDir = path.join(liveSafe.realPath, slug);
        await fsp.mkdir(destDir, { recursive: false });
        try {
          const destGlb = path.join(destDir, "actor.glb");
          // Write exact verified bytes atomically (zero TOCTOU race) and re-verify digest on disk!
          await writeFileAtomic(destGlb, integrity.glbBuf);
          const writtenSha = sha256File(destGlb);
          if (writtenSha !== integrity.actualSha) {
            await fsp.rm(destDir, { recursive: true, force: true }).catch(() => {});
            sendJson(res, 500, { error: "Copied GLB failed post-write SHA-256 verification." });
            return;
          }

          const displayName = String(body.title || meta.title || slug).slice(0, 80);
          // Bind immutable native Rust report (`report.json` or `social.json`) alongside `character_report.json`
          // so downstream project verification compares mutable summaries directly against native evidence!
          const nativeBuf = meta.mode === "dialogue" ? integrity.socialBuf : integrity.reportBuf;
          let nativeReportSha256 = null;
          if (nativeBuf) {
            await writeFileAtomic(path.join(destDir, "native_report.json"), nativeBuf);
            nativeReportSha256 = sha256Buffer(nativeBuf);
          }

          // Preserve take-specific motion evidence SEPARATELY from GeoVerifyReport; NEVER fabricate verify_geo.json!
          const characterReport = {
            schema: "bluedraft.character-motion-report.v1",
            takeId: meta.takeId,
            displayName,
            createdAt: meta.createdAt,
            exportedAt: new Date().toISOString(),
            glb_path: "actor.glb",
            glb_sha256: writtenSha,
            glb_bytes: integrity.actualBytes,
            native_report_sha256: nativeReportSha256,
            measured_geometry: measured,
            motion_verification:
              meta.mode === "dialogue"
                ? {
                    passed: Boolean(meta.verified),
                    mode: "dialogue",
                    actorId: meta.actorId,
                    actionPreset: meta.actionPreset || "social_dialogue",
                    emotion: meta.emotion,
                    stature_m: meta.stature_m,
                    terrainKind: meta.terrainKind || "flat",
                    dialogueText: meta.dialogueText || "",
                    ariaEmotion: meta.ariaEmotion,
                    marcusEmotion: meta.marcusEmotion,
                    ariaWardrobe: meta.ariaWardrobe,
                    marcusWardrobe: meta.marcusWardrobe,
                    ariaHairstyle: meta.ariaHairstyle,
                    marcusHairstyle: meta.marcusHairstyle,
                    ariaSkinTone: meta.ariaSkinTone,
                    marcusSkinTone: meta.marcusSkinTone,
                    ariaHairColor: meta.ariaHairColor,
                    marcusHairColor: meta.marcusHairColor,
                    ariaGlasses: Boolean(meta.ariaGlasses),
                    marcusGlasses: Boolean(meta.marcusGlasses),
                    withPonytail: Boolean(meta.withPonytail),
                    separation_m: meta.separation_m,
                    ariaLine: meta.ariaLine || "",
                    marcusLine: meta.marcusLine || "",
                    ariaReply: meta.ariaReply || "",
                    duration_s: meta.duration_s,
                    checks: meta.checks || null,
                    counts: meta.counts || null,
                    brainReceipts: meta.brainReceipts || null,
                  }
                : {
                    passed: Boolean(meta.verified),
                    mode: "single",
                    actorId: meta.actorId,
                    bodyPreset: meta.bodyPreset || "athletic",
                    actionPreset: meta.actionPreset,
                    handPose: meta.handPose || "auto",
                    wardrobe: meta.wardrobe || "studio",
                    hairstyle: meta.hairstyle || "classic",
                    skinTone: meta.skinTone || "auto",
                    hairColor: meta.hairColor || "auto",
                    eyeColor: meta.eyeColor || "auto",
                    terrainKind: meta.terrainKind || "flat",
                    withPonytail: Boolean(meta.withPonytail),
                    withGlasses: Boolean(meta.withGlasses),
                    withTerrainMesh: Boolean(meta.withTerrainMesh),
                    emotion: meta.emotion,
                    endEmotion: meta.endEmotion || "",
                    gazePreset: meta.gazePreset || "auto",
                    withStageProp: Boolean(meta.withStageProp),
                    propMode: meta.propMode || (meta.withStageProp ? "auto" : "off"),
                    duration_s: meta.duration_s,
                    stature_m: meta.stature_m,
                    checks: meta.checks || null,
                    counts: meta.counts || null,
                    brainReceipts: meta.brainReceipts || null,
                  },
            geometry_verification: {
              status: "unknown",
              tested: false,
              watertight_meshes: null,
              zfight_total_area: null,
              blueprint_drift_max: null,
              note: "Static mesh geometry verification (watertightness, z-fighting, blueprint drift) was not run on this animated character export.",
            },
          };
          const characterReportText = JSON.stringify(characterReport, null, 2);
          const characterReportSha256 = sha256Buffer(Buffer.from(characterReportText, "utf8"));
          await writeFileAtomic(path.join(destDir, "character_report.json"), characterReportText);

          // Optional best-effort studio thumbnail render via local Metal 3 `jolteon` (~55 ms)
          const rendersDir = path.join(destDir, "renders");
          await fsp.mkdir(rendersDir, { recursive: true });
          await tryRenderHeroThumb(destGlb, path.join(rendersDir, "hero.png"));
          await writeFileAtomic(
            path.join(destDir, "bluedraft.meta.json"),
            JSON.stringify(
              {
                id: slug,
                name: displayName,
                displayName,
                taxonomy: ["characters", "human"],
                description: `Animated human performance (${meta.actionPreset}, ${meta.emotion}). Motion verified; static mesh geometry QA untested.`,
                primaryGlb: "actor.glb",
                glb_sha256: writtenSha,
                character_report_sha256: characterReportSha256,
                native_report_sha256: nativeReportSha256,
                motion_verified: Boolean(meta.verified),
                geo_verified: null,
                stats: {
                  meshes: measured.meshes,
                  primitives: measured.primitives,
                  mesh_nodes: measured.mesh_nodes,
                  unique_triangles: measured.unique_triangles,
                  instanced_triangles: measured.instanced_triangles,
                  triangles: measured.unique_triangles,
                  bones: Number(meta.counts?.bones || 26),
                  finger_joints: Number(meta.counts?.finger_joints || 30),
                  morph_targets: Number(meta.counts?.morph_targets || 18),
                  animation_channels: measured.animation_channels,
                },
              },
              null,
              2,
            ),
          );
          refreshProjects?.("character-studio");
          sendJson(res, 200, {
            ok: true,
            projectId: slug,
            glb_sha256: writtenSha,
            measured_geometry: measured,
            geo_verified: null,
          });
          return;
        } catch (err) {
          await fsp.rm(destDir, { recursive: true, force: true }).catch(() => {});
          throw err;
        }
      }

      sendJson(res, 400, { error: `Unsupported character studio action '${action}'.` });
    } catch (err) {
      const status = Number(err?.status) || 400;
      sendJson(res, status, { error: cleanErrorMessage(err?.message, "Character studio error.") });
    }
  };
}
