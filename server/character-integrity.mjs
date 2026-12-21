// Shared fail-closed verification for Character Studio takes and saved character projects.
//
// Single source of truth used by BOTH `server/character-studio.mjs` (take listing, file serving,
// and save-to-project) AND `server/studio-server.mjs` (project manifest & Verify panel) so
// duplicate mutable metadata can never override immutable native Rust check reports.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const SHA256_RE = /^[a-f0-9]{64}$/;
const VALID_PROP_MODES = new Set([
  "auto_fitted_preview",
  "fixed_world_target",
  "fixed_world_near_reach",
  "fixed_world_contact_ik",
]);

const SINGLE_REQUIRED_CHECK_FLAGS = [
  "passed",
  "proportions_passed",
  "body_checks_passed",
  "coupled_face_passed",
  "coupled_hands_passed",
  "ponytail_passed",
  "sole_clearance_passed",
  "morph_skin_fold_passed",
  "skinned_carrier_at_scene_root",
];

const SINGLE_META_EXTRA_CHECK_KEYS = new Set(["body", "face", "secondary"]);

export function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

export function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

export function deepEqualJson(a, b) {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") {
    return Number.isFinite(a) && Number.isFinite(b) && a === b;
  }
  if (a === null || b === null || typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqualJson(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!deepEqualJson(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

export function readRegularFileSafe(filePath, realParentDir = null) {
  let st;
  try {
    st = fs.lstatSync(filePath);
  } catch {
    return { ok: false, reason: "missing" };
  }
  if (st.isSymbolicLink()) {
    return { ok: false, reason: "symlink_forbidden" };
  }
  if (!st.isFile()) {
    return { ok: false, reason: "not_regular_file" };
  }
  let realPath;
  try {
    realPath = fs.realpathSync(filePath);
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  if (realParentDir && !realPath.startsWith(realParentDir + path.sep)) {
    return { ok: false, reason: "path_escape" };
  }
  try {
    return { ok: true, buf: fs.readFileSync(realPath), realPath, stat: st };
  } catch {
    return { ok: false, reason: "unreadable" };
  }
}

export function hasStagePropEvidence(checks, counts = null, opts = {}) {
  if (opts?.withStageProp === true) return true;
  if (Number(counts?.stage_prop_triangles || 0) > 0) return true;
  if (!isPlainObject(checks)) return false;
  return (
    checks.hand_prop_clearance_passed != null ||
    checks.hand_orb_goal_passed != null ||
    checks.min_hand_prop_clearance_mm != null ||
    checks.min_hand_orb_clearance_mm != null ||
    checks.min_hand_orb_hold_clearance_mm != null ||
    checks.max_hand_orb_hold_clearance_mm != null ||
    checks.reach_orb_goals != null ||
    checks.prop_placement_mode != null ||
    checks.prop_orb_center_world_m != null ||
    checks.prop_target_shift_mm != null ||
    checks.closest_hand_prop_part != null ||
    checks.closest_hand_prop_time_s != null
  );
}

/**
 * Strictly require affirmative 60 Hz exported-mesh articulated-hand self-overlap coverage.
 * Returns `{ ok: true }` only when sample-backed zero-overlap evidence is affirmatively present;
 * returns `{ ok: false, needsRecheck: true }` for intact legacy pre-Rev14.2 evidence missing those
 * fields (playable but NOT certifiable!), and `{ ok: false, needsRecheck: false }` on actual overlap/invalid values.
 */
export function validateArticulatedHandOverlapEvidence(obj, { hasArticulatedHands = true } = {}) {
  if (!isPlainObject(obj)) {
    return hasArticulatedHands
      ? { ok: false, needsRecheck: false, reason: "missing_hand_checks" }
      : { ok: true, needsRecheck: false, reason: null };
  }
  // Reject explicit failure or invalid/non-boolean/negative overlap values FIRST (even if
  // `hasArticulatedHands === false`, a failing or malformed hand overlap field must NEVER pass!).
  if (
    obj.hand_self_overlap_passed !== undefined &&
    obj.hand_self_overlap_passed !== null &&
    obj.hand_self_overlap_passed !== true
  ) {
    return { ok: false, needsRecheck: false, reason: "check_failed:hand_self_overlap_passed" };
  }
  if (
    obj.hand_self_overlap_samples !== undefined &&
    obj.hand_self_overlap_samples !== null &&
    (typeof obj.hand_self_overlap_samples !== "number" ||
      !Number.isInteger(obj.hand_self_overlap_samples) ||
      obj.hand_self_overlap_samples !== 0)
  ) {
    return { ok: false, needsRecheck: false, reason: "check_failed:hand_self_overlap_samples" };
  }
  if (
    obj.max_hand_self_overlap_mm !== undefined &&
    obj.max_hand_self_overlap_mm !== null &&
    (typeof obj.max_hand_self_overlap_mm !== "number" ||
      !Number.isFinite(obj.max_hand_self_overlap_mm) ||
      obj.max_hand_self_overlap_mm < 0 ||
      obj.max_hand_self_overlap_mm > 0.05)
  ) {
    return { ok: false, needsRecheck: false, reason: "invalid_hand_self_overlap_mm" };
  }
  if (
    obj.hand_self_overlap_audit_samples !== undefined &&
    obj.hand_self_overlap_audit_samples !== null &&
    (typeof obj.hand_self_overlap_audit_samples !== "number" ||
      !Number.isInteger(obj.hand_self_overlap_audit_samples) ||
      obj.hand_self_overlap_audit_samples < 1)
  ) {
    return { ok: false, needsRecheck: false, reason: "invalid_hand_self_overlap_audit_samples" };
  }
  if (!hasArticulatedHands) return { ok: true, needsRecheck: false, reason: null };
  // Require affirmative sample-backed presence — intact legacy exports lacking these fields are `needs_recheck`!
  if (
    obj.hand_self_overlap_passed !== true ||
    typeof obj.hand_self_overlap_samples !== "number" ||
    typeof obj.hand_self_overlap_audit_samples !== "number" ||
    typeof obj.max_hand_self_overlap_mm !== "number"
  ) {
    return { ok: false, needsRecheck: true, reason: "needs_recheck:missing_hand_self_overlap_audit" };
  }
  return { ok: true, needsRecheck: false, reason: null };
}

/**
 * Strictly validate all required single-actor character check flags, numeric clearances,
 * exported hand self-overlap checks, and stage-prop requirements.
 */
export function validateSingleChecks(checks, counts = null, opts = {}) {
  if (!isPlainObject(checks)) {
    return { ok: false, needsRecheck: false, reason: "missing_checks" };
  }
  for (const key of SINGLE_REQUIRED_CHECK_FLAGS) {
    if (checks[key] !== true) {
      return { ok: false, needsRecheck: false, reason: `check_failed:${key}` };
    }
  }
  if (
    checks.min_skinned_sole_clearance_mm != null &&
    (typeof checks.min_skinned_sole_clearance_mm !== "number" ||
      !Number.isFinite(checks.min_skinned_sole_clearance_mm) ||
      checks.min_skinned_sole_clearance_mm < -0.5)
  ) {
    return { ok: false, needsRecheck: false, reason: "invalid_sole_clearance" };
  }
  if (
    checks.min_outward_winding_ratio != null &&
    (typeof checks.min_outward_winding_ratio !== "number" ||
      !Number.isFinite(checks.min_outward_winding_ratio) ||
      checks.min_outward_winding_ratio < 0.98)
  ) {
    return { ok: false, needsRecheck: false, reason: "invalid_winding_ratio" };
  }

  const propExpected = hasStagePropEvidence(checks, counts, opts);
  if (propExpected) {
    if (checks.hand_prop_clearance_passed !== true) {
      return { ok: false, needsRecheck: false, reason: "missing_or_failed_prop_clearance" };
    }
    if (
      typeof checks.min_hand_prop_clearance_mm !== "number" ||
      !Number.isFinite(checks.min_hand_prop_clearance_mm) ||
      checks.min_hand_prop_clearance_mm < 0
    ) {
      return { ok: false, needsRecheck: false, reason: "invalid_hand_prop_clearance_mm" };
    }
    if (
      checks.min_hand_orb_clearance_mm != null &&
      (typeof checks.min_hand_orb_clearance_mm !== "number" ||
        !Number.isFinite(checks.min_hand_orb_clearance_mm) ||
        checks.min_hand_orb_clearance_mm < 0)
    ) {
      return { ok: false, needsRecheck: false, reason: "invalid_hand_orb_clearance_mm" };
    }
    if (
      checks.hand_orb_goal_passed !== undefined &&
      checks.hand_orb_goal_passed !== null &&
      checks.hand_orb_goal_passed !== true
    ) {
      return { ok: false, needsRecheck: false, reason: "check_failed:hand_orb_goal_passed" };
    }
      if (
        checks.min_hand_orb_hold_clearance_mm != null &&
        (typeof checks.min_hand_orb_hold_clearance_mm !== "number" ||
          !Number.isFinite(checks.min_hand_orb_hold_clearance_mm) ||
          checks.min_hand_orb_hold_clearance_mm < 0)
      ) {
        return { ok: false, needsRecheck: false, reason: "invalid_hand_orb_hold_clearance_mm" };
      }
      if (
        checks.max_hand_orb_hold_clearance_mm != null &&
        (typeof checks.max_hand_orb_hold_clearance_mm !== "number" ||
          !Number.isFinite(checks.max_hand_orb_hold_clearance_mm) ||
          checks.max_hand_orb_hold_clearance_mm < 0)
      ) {
        return { ok: false, needsRecheck: false, reason: "invalid_max_hand_orb_hold_clearance_mm" };
      }
      if (checks.prop_placement_mode != null) {
        if (typeof checks.prop_placement_mode !== "string" || !VALID_PROP_MODES.has(checks.prop_placement_mode)) {
          return { ok: false, needsRecheck: false, reason: "invalid_prop_placement_mode" };
        }
        if (
          checks.prop_target_shift_mm != null &&
          (typeof checks.prop_target_shift_mm !== "number" ||
            !Number.isFinite(checks.prop_target_shift_mm) ||
            checks.prop_target_shift_mm < 0)
        ) {
          return { ok: false, needsRecheck: false, reason: "invalid_prop_target_shift_mm" };
        }
        if (
          (checks.prop_placement_mode === "fixed_world_target" ||
            checks.prop_placement_mode === "fixed_world_near_reach" ||
            checks.prop_placement_mode === "fixed_world_contact_ik") &&
          typeof checks.prop_target_shift_mm === "number" &&
          checks.prop_target_shift_mm > 0.1
        ) {
          return { ok: false, needsRecheck: false, reason: "fixed_prop_mode_shift_contradiction" };
        }
        if (checks.prop_placement_mode === "fixed_world_near_reach") {
          if (checks.hand_orb_goal_passed !== true) {
            return { ok: false, needsRecheck: false, reason: "missing_or_failed_orb_goal" };
          }
          if (
            typeof checks.min_hand_orb_hold_clearance_mm !== "number" ||
            checks.min_hand_orb_hold_clearance_mm > 25.05
          ) {
            return { ok: false, needsRecheck: false, reason: "fixed_near_reach_orb_goal_exceeded" };
          }
          const goals = checks.reach_orb_goals;
          const maxHold = checks.max_hand_orb_hold_clearance_mm;
          // The older solver reported only the nearest sample across the entire clip.
          // Missing both fields can be migrated. Partial or contradictory proof is invalid.
          if (goals !== undefined || maxHold !== undefined) {
            if (!Array.isArray(goals) || !goals.length || !Number.isFinite(maxHold) || maxHold > 25) {
              return { ok: false, needsRecheck: false, reason: "invalid_reach_orb_goals" };
            }
            let worstMin = 0, worstMax = 0;
            const ids = new Set();
            for (const g of goals) {
              if (
                !isPlainObject(g) || g.passed !== true ||
                typeof g.beat_id !== "string" || !g.beat_id.trim() || ids.has(g.beat_id) ||
                !["left", "right"].includes(g.side) ||
                !Number.isSafeInteger(g.hold_samples) || g.hold_samples < 1 ||
                g.within_goal_samples !== g.hold_samples ||
                !Number.isFinite(g.min_orb_hold_mm) || g.min_orb_hold_mm < 0 ||
                !Number.isFinite(g.max_orb_hold_mm) || g.max_orb_hold_mm > 25 ||
                g.min_orb_hold_mm > g.max_orb_hold_mm
              ) {
                return { ok: false, needsRecheck: false, reason: "reach_orb_goal_beat_failed" };
              }
              ids.add(g.beat_id);
              worstMin = Math.max(worstMin, g.min_orb_hold_mm);
              worstMax = Math.max(worstMax, g.max_orb_hold_mm);
            }
            if (checks.min_hand_orb_hold_clearance_mm !== worstMin || maxHold !== worstMax) {
              return { ok: false, needsRecheck: false, reason: "reach_orb_goal_summary_mismatch" };
            }
          }
        }
      }
  } else if (
    (checks.hand_prop_clearance_passed !== undefined &&
      checks.hand_prop_clearance_passed !== null &&
      checks.hand_prop_clearance_passed !== true) ||
    (checks.hand_orb_goal_passed !== undefined &&
      checks.hand_orb_goal_passed !== null &&
      checks.hand_orb_goal_passed !== true)
  ) {
    return { ok: false, needsRecheck: false, reason: "check_failed:hand_prop_clearance_passed" };
  }

  if (opts?.requireNestedBody) {
    if (!isPlainObject(checks.body) || checks.body.passed !== true) {
      return { ok: false, needsRecheck: false, reason: "check_failed:body.passed" };
    }
    if (checks.face != null && (!isPlainObject(checks.face) || checks.face.passed !== true)) {
      return { ok: false, needsRecheck: false, reason: "check_failed:face.passed" };
    }
    if (checks.secondary != null && (!isPlainObject(checks.secondary) || checks.secondary.passed !== true)) {
      return { ok: false, needsRecheck: false, reason: "check_failed:secondary.passed" };
    }
  }

  // Strictly validate `counts.finger_joints` so null/empty/non-integer values can NEVER bypass hand audits!
  if (counts != null && counts.finger_joints !== undefined) {
    if (
      typeof counts.finger_joints !== "number" ||
      !Number.isInteger(counts.finger_joints) ||
      counts.finger_joints < 0
    ) {
      return { ok: false, needsRecheck: false, reason: "invalid_finger_joints_count" };
    }
  }
  const hasArticulatedHands = !(counts != null && counts.finger_joints === 0);
  const handAudit = validateArticulatedHandOverlapEvidence(checks, { hasArticulatedHands });
  if (!handAudit.ok) {
    return handAudit;
  }
  // Check all unrelated evidence before granting read-only legacy playback.
  if (checks.prop_placement_mode === "fixed_world_near_reach" && checks.reach_orb_goals === undefined) {
    return { ok: false, needsRecheck: true, reason: "needs_recheck:missing_sustained_reach_audit" };
  }

  return { ok: true, needsRecheck: false, reason: null };
}

/**
 * Strictly validate dialogue check structure and optional immutable `social.json` payload,
 * including affirmative per-actor 60 Hz articulated-hand self-overlap coverage on BOTH actors!
 */
export function validateDialogueChecks(checks, social = null) {
  if (!isPlainObject(checks)) {
    return { ok: false, needsRecheck: false, reason: "missing_checks" };
  }
  if (
    checks.passed !== true ||
    checks.sole_clearance_passed !== true ||
    checks.morph_skin_fold_passed !== true
  ) {
    return { ok: false, needsRecheck: false, reason: "dialogue_top_checks_failed" };
  }
  if (
    checks.min_outward_winding_ratio != null &&
    (typeof checks.min_outward_winding_ratio !== "number" ||
      !Number.isFinite(checks.min_outward_winding_ratio) ||
      checks.min_outward_winding_ratio < 0.98)
  ) {
    return { ok: false, needsRecheck: false, reason: "invalid_winding_ratio" };
  }
  if (!isPlainObject(checks.social) || checks.social.passed !== true) {
    return { ok: false, needsRecheck: false, reason: "dialogue_social_checks_failed" };
  }
  if (
    !Array.isArray(checks.actors) ||
    checks.actors.length < 2 ||
    !checks.actors.every((a) => isPlainObject(a) && a.passed === true)
  ) {
    return { ok: false, needsRecheck: false, reason: "dialogue_actor_checks_failed" };
  }
  let anyActorNeedsRecheck = false;
  if (social != null) {
    if (!isPlainObject(social) || social.status !== "ok" || social.checks?.passed !== true) {
      return { ok: false, needsRecheck: false, reason: "social_checks_failed" };
    }
    if (
      !Array.isArray(social._actor_checks) ||
      social._actor_checks.length < 2 ||
      !social._actor_checks.every((a) => isPlainObject(a) && a.status === "ok" && a.passed === true)
    ) {
      return { ok: false, needsRecheck: false, reason: "social_actor_checks_failed" };
    }
    if (!deepEqualJson(checks.social, social.checks)) {
      return { ok: false, needsRecheck: false, reason: "meta_social_checks_mismatch" };
    }
    if (checks.actors.length !== social._actor_checks.length) {
      return { ok: false, needsRecheck: false, reason: "meta_social_actor_count_mismatch" };
    }
    for (let i = 0; i < social._actor_checks.length; i++) {
      const sa = social._actor_checks[i];
      const ma = checks.actors[i];
      if (
        ma.id !== sa.id ||
        ma.passed !== sa.passed ||
        !deepEqualJson(ma.min_sole_mm ?? null, sa.min_sole_mm ?? null) ||
        !deepEqualJson(ma.hand_self_overlap_passed ?? null, sa.hand_self_overlap_passed ?? null) ||
        !deepEqualJson(ma.hand_self_overlap_samples ?? null, sa.hand_self_overlap_samples ?? null) ||
        !deepEqualJson(ma.hand_self_overlap_audit_samples ?? null, sa.hand_self_overlap_audit_samples ?? null) ||
        !deepEqualJson(ma.max_hand_self_overlap_mm ?? null, sa.max_hand_self_overlap_mm ?? null)
      ) {
        return { ok: false, needsRecheck: false, reason: "meta_social_actor_mismatch" };
      }
      if (
        sa.min_sole_mm != null &&
        (typeof sa.min_sole_mm !== "number" || !Number.isFinite(sa.min_sole_mm) || sa.min_sole_mm < -0.5)
      ) {
        return { ok: false, needsRecheck: false, reason: "invalid_actor_sole_clearance" };
      }
      const saHand = validateArticulatedHandOverlapEvidence(sa, { hasArticulatedHands: true });
      if (!saHand.ok) {
        if (saHand.needsRecheck) anyActorNeedsRecheck = true;
        else return saHand;
      }
    }
  }
  for (const ma of checks.actors) {
    if (
      ma.min_sole_mm != null &&
      (typeof ma.min_sole_mm !== "number" || !Number.isFinite(ma.min_sole_mm) || ma.min_sole_mm < -0.5)
    ) {
      return { ok: false, needsRecheck: false, reason: "invalid_actor_sole_clearance" };
    }
    const maHand = validateArticulatedHandOverlapEvidence(ma, { hasArticulatedHands: true });
    if (!maHand.ok) {
      if (maHand.needsRecheck) anyActorNeedsRecheck = true;
      else return maHand;
    }
  }
  if (anyActorNeedsRecheck) {
    return { ok: false, needsRecheck: true, reason: "needs_recheck:missing_actor_hand_self_overlap_audit" };
  }
  return { ok: true, needsRecheck: false, reason: null };
}

/**
 * Verify that mutable metadata (`meta.json` or `character_report.json`'s `motion_verification`)
 * exactly matches every immutable native field in `report.json` (`bluedraft.human-glb.v1`).
 */
export function verifyMetaMatchesNativeSingleReport(metaChecks, metaCounts, nativeReport, opts = {}) {
  if (!isPlainObject(nativeReport) || !isPlainObject(nativeReport.checks)) {
    return { ok: false, reason: "corrupt_native_report" };
  }
  if (!isPlainObject(metaChecks)) {
    return { ok: false, reason: "missing_meta_checks" };
  }
  const repChecks = nativeReport.checks;
  for (const [k, v] of Object.entries(repChecks)) {
    if (!Object.prototype.hasOwnProperty.call(metaChecks, k)) {
      return { ok: false, reason: `meta_missing_report_check:${k}` };
    }
    if (!deepEqualJson(metaChecks[k], v)) {
      return { ok: false, reason: `meta_report_check_mismatch:${k}` };
    }
  }
  for (const k of Object.keys(metaChecks)) {
    if (!Object.prototype.hasOwnProperty.call(repChecks, k) && !SINGLE_META_EXTRA_CHECK_KEYS.has(k)) {
      return { ok: false, reason: `meta_unexpected_check_key:${k}` };
    }
  }
  if (isPlainObject(nativeReport.counts)) {
    if (!isPlainObject(metaCounts) || !deepEqualJson(metaCounts, nativeReport.counts)) {
      return { ok: false, reason: "meta_report_counts_mismatch" };
    }
  }
  if (opts?.withStageProp !== undefined) {
    if (typeof opts.withStageProp !== "boolean") {
      return { ok: false, reason: "invalid_meta_prop_flag" };
    }
    const reportHasProp = hasStagePropEvidence(repChecks, nativeReport.counts);
    if (opts.withStageProp !== reportHasProp) {
      return { ok: false, reason: "meta_prop_flag_mismatch" };
    }
  }
  return { ok: true, reason: null };
}

const ACTION_PRESET_BEAT_KINDS = {
  walk_reach: ["idle_breathe", "walk", "reach"],
  reach_overhead: ["idle_breathe", "reach", "idle_breathe"],
  climb_stairs: ["idle_breathe", "walk"],
  uphill_ramp: ["idle_breathe", "walk"],
  explain_wave: ["wave", "gesture_explain"],
  speak_gesture: ["weight_shift", "gesture_explain"],
  look_around: ["look_around", "idle_breathe"],
  crouch_inspect: ["idle_breathe", "sit_crouch", "idle_breathe"],
  sit_bench: ["idle_breathe", "sit_crouch", "idle_breathe"],
  bow_greet: ["idle_breathe", "bow", "idle_breathe"],
  turn_greet: ["turn_in_place", "wave", "turn_in_place"],
  shrug_question: ["idle_breathe", "shrug", "idle_breathe"],
  startle_recoil: ["idle_breathe", "startle_recoil", "idle_breathe"],
  nod_agree: ["idle_breathe", "nod_agree", "idle_breathe"],
  shake_disagree: ["idle_breathe", "shake_disagree", "idle_breathe"],
  present_showcase: ["idle_breathe", "present_showcase", "idle_breathe"],
};

const ACTION_PRESET_BEAT_IDS = {
  walk_reach: ["breathe", "walk", "reach"],
  reach_overhead: ["prep", "reach_high", "settle"],
  climb_stairs: ["prep", "stairs"],
  uphill_ramp: ["prep", "ramp"],
  explain_wave: ["wave", "explain"],
  speak_gesture: ["shift", "explain"],
  look_around: ["scan", "breathe"],
  crouch_inspect: ["prep", "crouch", "rise"],
  sit_bench: ["prep", "sit", "stand"],
  bow_greet: ["prep", "bow", "rise"],
  turn_greet: ["turn_in", "wave", "turn_back"],
  shrug_question: ["prep", "shrug", "settle"],
  startle_recoil: ["prep", "recoil", "settle"],
  nod_agree: ["prep", "nod", "settle"],
  shake_disagree: ["prep", "shake", "settle"],
  present_showcase: ["prep", "present", "settle"],
};

const VALID_TERRAIN_KINDS = new Set(["flat", "ramp", "stairs"]);

/**
 * Strictly verify that mutable presentation/request metadata (`meta.json` or `character_report.json`'s
 * `motion_verification`) cannot spoof OR delete gesture (`handPose`), actionPreset, terrainKind,
 * emotion, wardrobe, palette, stature, or prop mode against the immutable `export_descriptor`
 * emitted by native Rust `export_human_glb`.
 */
export function verifyMetaMatchesExportDescriptor(meta, nativeReport) {
  const desc = nativeReport?.export_descriptor;
  if (nativeReport?.checks?.prop_placement_mode === "fixed_world_near_reach" &&
      nativeReport.checks.reach_orb_goals !== undefined) {
    const goals = nativeReport.checks.reach_orb_goals;
    const ids = Array.isArray(desc?.beat_kinds) && Array.isArray(desc.beat_ids)
      ? desc.beat_ids.filter((id, i) => desc.beat_kinds[i] === "reach") : [];
    if (!ids.length || !Array.isArray(goals) || !deepEqualJson(ids, goals.map(g => g?.beat_id))) {
      return { ok: false, reason: "reach_orb_goal_descriptor_mismatch" };
    }
  }
  if (!isPlainObject(desc)) {
    return { ok: true, reason: null };
  }
  if (!isPlainObject(meta)) {
    return { ok: false, reason: "missing_meta" };
  }
  if (Array.isArray(desc.hand_poses)) {
    if (typeof meta.handPose !== "string") {
      return { ok: false, reason: "meta_descriptor_mismatch:handPose" };
    }
    if (desc.hand_poses.length === 0) {
      if (meta.handPose !== "auto") {
        return { ok: false, reason: "meta_descriptor_mismatch:handPose" };
      }
    } else if (!desc.hand_poses.includes(meta.handPose)) {
      return { ok: false, reason: "meta_descriptor_mismatch:handPose" };
    }
  }
  const stringPairs = [
    ["bodyPreset", "body_preset"],
    ["wardrobe", "wardrobe"],
    ["hairstyle", "hairstyle"],
    ["skinTone", "skin_tone"],
    ["hairColor", "hair_color"],
    ["eyeColor", "eye_color"],
  ];
  for (const [mk, dk] of stringPairs) {
    if (typeof desc[dk] === "string") {
      if (typeof meta[mk] !== "string" || meta[mk] !== desc[dk]) {
        return { ok: false, reason: `meta_descriptor_mismatch:${mk}` };
      }
    }
  }
  const boolPairs = [
    ["withPonytail", "with_ponytail"],
    ["withGlasses", "with_glasses"],
    ["withTerrainMesh", "with_terrain_mesh"],
    ["withStageProp", "with_stage_prop"],
  ];
  for (const [mk, dk] of boolPairs) {
    if (typeof desc[dk] === "boolean") {
      if (typeof meta[mk] !== "boolean" || meta[mk] !== desc[dk]) {
        return { ok: false, reason: `meta_descriptor_mismatch:${mk}` };
      }
    }
  }
  if (typeof desc.stature_m === "number") {
    if (
      typeof meta.stature_m !== "number" ||
      !Number.isFinite(meta.stature_m) ||
      Math.abs(meta.stature_m - desc.stature_m) > 0.002
    ) {
      return { ok: false, reason: "meta_descriptor_mismatch:stature_m" };
    }
  }
  if (Array.isArray(desc.emotions) && desc.emotions.length > 0) {
    if (typeof meta.emotion !== "string" || meta.emotion !== desc.emotions[0]) {
      return { ok: false, reason: "meta_descriptor_mismatch:emotion" };
    }
    const lastEmo = desc.emotions[desc.emotions.length - 1];
    const endOk =
      typeof meta.endEmotion === "string" &&
      (meta.endEmotion === lastEmo || (meta.endEmotion === "" && desc.emotions[0] === lastEmo));
    if (!endOk) {
      return { ok: false, reason: "meta_descriptor_mismatch:endEmotion" };
    }
  }
  if (Array.isArray(desc.beat_kinds) && desc.beat_kinds.length > 0) {
    const expectedBeats =
      typeof meta.actionPreset === "string" ? ACTION_PRESET_BEAT_KINDS[meta.actionPreset] : null;
    if (!expectedBeats || !deepEqualJson(desc.beat_kinds, expectedBeats)) {
      return { ok: false, reason: "meta_descriptor_mismatch:actionPreset" };
    }
    if (Array.isArray(desc.beat_ids) && desc.beat_ids.length > 0) {
      const expectedIds = ACTION_PRESET_BEAT_IDS[meta.actionPreset];
      if (!expectedIds || !deepEqualJson(desc.beat_ids, expectedIds)) {
        return { ok: false, reason: "meta_descriptor_mismatch:actionPreset" };
      }
    } else {
      // Legacy fallback only when `desc.beat_ids` is absent on pre-Rev15.3 descriptors
      if (meta.actionPreset === "climb_stairs" && desc.terrain_kind === "ramp") {
        return { ok: false, reason: "meta_descriptor_mismatch:actionPreset" };
      }
      if (meta.actionPreset === "uphill_ramp" && desc.terrain_kind === "stairs") {
        return { ok: false, reason: "meta_descriptor_mismatch:actionPreset" };
      }
      if (meta.actionPreset === "crouch_inspect" && desc.prop_kind === "studio_bench") {
        return { ok: false, reason: "meta_descriptor_mismatch:actionPreset" };
      }
      if (meta.actionPreset === "sit_bench" && desc.prop_kind === "inspect_pedestal") {
        return { ok: false, reason: "meta_descriptor_mismatch:actionPreset" };
      }
    }
  }
  if (typeof desc.terrain_kind === "string") {
    if (typeof meta.terrainKind !== "string" || meta.terrainKind !== desc.terrain_kind) {
      return { ok: false, reason: "meta_descriptor_mismatch:terrainKind" };
    }
  } else if (typeof desc.with_terrain_mesh === "boolean") {
    if (typeof meta.terrainKind !== "string" || !VALID_TERRAIN_KINDS.has(meta.terrainKind)) {
      return { ok: false, reason: "meta_descriptor_mismatch:terrainKind" };
    }
    if ((meta.terrainKind === "flat") !== (desc.with_terrain_mesh === false)) {
      return { ok: false, reason: "meta_descriptor_mismatch:terrainKind" };
    }
  }
  if (typeof desc.with_stage_prop === "boolean") {
    if (typeof meta.propMode !== "string") {
      return { ok: false, reason: "meta_descriptor_mismatch:propMode" };
    }
    const mode = nativeReport?.checks?.prop_placement_mode ?? null;
    if (desc.with_stage_prop === false) {
      if (meta.propMode !== "off") {
        return { ok: false, reason: "meta_descriptor_mismatch:propMode" };
      }
    } else if (mode === "auto_fitted_preview" || mode === "fixed_world_target") {
      if (meta.propMode !== "auto") {
        return { ok: false, reason: "meta_descriptor_mismatch:propMode" };
      }
    } else if (mode === "fixed_world_near_reach" || mode === "fixed_world_contact_ik") {
      if (meta.propMode !== "fixed_ik") {
        return { ok: false, reason: "meta_descriptor_mismatch:propMode" };
      }
    } else {
      return { ok: false, reason: "meta_descriptor_mismatch:propMode" };
    }
  }
  return { ok: true, reason: null };
}

/**
 * Strictly verify that dialogue take/project presentation metadata matches every key bound inside
 * immutable `social.json` (`_take_descriptor`), rejecting both mutations AND deleted keys.
 */
export function verifyDialogueMetaMatchesDescriptor(meta, social) {
  const desc = social?._take_descriptor;
  if (!isPlainObject(desc)) {
    return { ok: true, reason: null };
  }
  if (!isPlainObject(meta)) {
    return { ok: false, reason: "missing_meta" };
  }
  for (const [dk, dv] of Object.entries(desc)) {
    if (!Object.prototype.hasOwnProperty.call(meta, dk) || !deepEqualJson(meta[dk], dv)) {
      return { ok: false, reason: `meta_descriptor_mismatch:${dk}` };
    }
  }
  return { ok: true, reason: null };
}

/**
 * Detect whether a project directory carries character evidence or claims character verification
 * (including broken/symlinked `character_report.json` or `bluedraft.meta.json` bindings!).
 */
export function hasProjectCharacterEvidence(dir) {
  if (!dir) return false;
  for (const name of ["character_report.json", "native_report.json"]) {
    try {
      fs.lstatSync(path.join(dir, name));
      return true;
    } catch {}
  }
  try {
    const st = fs.lstatSync(path.join(dir, "bluedraft.meta.json"));
    if (st.isFile() && !st.isSymbolicLink()) {
      const m = JSON.parse(fs.readFileSync(path.join(dir, "bluedraft.meta.json"), "utf8"));
      if (
        isPlainObject(m) &&
        (m.motion_verified === true ||
          Object.prototype.hasOwnProperty.call(m, "character_report_sha256") ||
          Object.prototype.hasOwnProperty.call(m, "native_report_sha256"))
      ) {
        return true;
      }
    }
  } catch {}
  return false;
}

function makeMismatchReport(staleReason, actualGlbSha256, raw = null) {
  const base = isPlainObject(raw) ? raw : {};
  const rawMotion = isPlainObject(base.motion_verification) ? base.motion_verification : {};
  return {
    ...base,
    actual_glb_sha256: actualGlbSha256 || null,
    integrity_mismatch: true,
    stale_reason: staleReason,
    measured_geometry: null,
    motion_verification: {
      ...rawMotion,
      passed: false,
      needs_recheck: false,
      check_failure_reason: staleReason,
      checks: null,
      counts: null,
      brainReceipts: null,
    },
  };
}

/**
 * Shared project-boundary verifier called by `studio-server.mjs` when assembling
 * `GET /api/project/:id` manifests and the Workbench Verify panel.
 *
 * Single-read, symlink-confined, fail-closed: reads & hashes `character_report.json`,
 * `bluedraft.meta.json`, and `native_report.json` atomically from regular files inside `dir`.
 */
export function verifyProjectCharacterReport({
  dir,
  primaryGlbFull,
  primaryGlbSha256,
  primaryGlbSize,
  primaryGlbSymlink = false,
}) {
  if (!dir) return null;
  let realDir = null;
  try {
    const dst = fs.lstatSync(dir);
    if (dst.isSymbolicLink() || !dst.isDirectory()) {
      return hasProjectCharacterEvidence(dir)
        ? makeMismatchReport("Project directory failed confinement check (symlink or non-directory).", primaryGlbSha256)
        : null;
    }
    realDir = fs.realpathSync(dir);
  } catch {
    return null;
  }

  // 1. Inspect bluedraft.meta.json safely (fail closed if symlinked or corrupt JSON!).
  const projectMetaFile = readRegularFileSafe(path.join(realDir, "bluedraft.meta.json"), realDir);
  let projectMeta = null;
  let metaCorruptReason = null;
  if (projectMetaFile.ok) {
    try {
      const parsed = JSON.parse(projectMetaFile.buf.toString("utf8"));
      if (isPlainObject(parsed)) {
        projectMeta = parsed;
      } else {
        metaCorruptReason = "bluedraft.meta.json must contain a JSON object.";
      }
    } catch {
      metaCorruptReason = "bluedraft.meta.json contains corrupt JSON.";
    }
  } else if (projectMetaFile.reason !== "missing") {
    metaCorruptReason = `bluedraft.meta.json failed confinement check (${projectMetaFile.reason}).`;
  }

  // 2. Inspect character_report.json and native_report.json presence via lstat / readRegularFileSafe!
  const charRepFile = readRegularFileSafe(path.join(realDir, "character_report.json"), realDir);
  const nativeFile = readRegularFileSafe(path.join(realDir, "native_report.json"), realDir);
  const metaClaimsCharacter = Boolean(
    projectMeta &&
      (projectMeta.motion_verified === true ||
        projectMeta.character_report_sha256 !== undefined ||
        projectMeta.native_report_sha256 !== undefined),
  );
  const hasAnyEvidence =
    charRepFile.reason !== "missing" ||
    nativeFile.reason !== "missing" ||
    metaClaimsCharacter;
  if (!hasAnyEvidence) {
    return null;
  }

  // Single-read parse of character_report.json from the exact verified regular-file buffer (zero TOCTOU!).
  if (!charRepFile.ok) {
    const reason =
      charRepFile.reason === "missing"
        ? "character_report.json is missing despite project character verification claims."
        : `character_report.json failed confinement check (${charRepFile.reason}).`;
    return makeMismatchReport(reason, primaryGlbSha256);
  }
  let characterReportRaw;
  try {
    characterReportRaw = JSON.parse(charRepFile.buf.toString("utf8"));
  } catch {
    return makeMismatchReport("character_report.json contains corrupt JSON.", primaryGlbSha256);
  }
  if (!isPlainObject(characterReportRaw)) {
    return makeMismatchReport("character_report.json must contain a JSON object.", primaryGlbSha256);
  }

  const boundSha =
    typeof characterReportRaw.glb_sha256 === "string"
      ? characterReportRaw.glb_sha256
      : typeof characterReportRaw.glbSha256 === "string"
        ? characterReportRaw.glbSha256
        : "";
  const hasValidBoundSha = SHA256_RE.test(boundSha);
  const rawRelPath = typeof characterReportRaw.glb_path === "string" ? characterReportRaw.glb_path.trim() : "";
  const normReportRel = rawRelPath ? path.posix.normalize(rawRelPath.replaceAll("\\", "/")) : "";
  const actualRel = primaryGlbFull ? path.relative(dir, primaryGlbFull).replaceAll("\\", "/") : "";
  const glbPathMatches =
    Boolean(primaryGlbFull) &&
    Boolean(normReportRel) &&
    !normReportRel.startsWith("..") &&
    !normReportRel.startsWith("/") &&
    actualRel === normReportRel;
  const glbBytesMatches =
    typeof characterReportRaw.glb_bytes === "number" &&
    Number.isInteger(characterReportRaw.glb_bytes) &&
    characterReportRaw.glb_bytes > 0 &&
    primaryGlbSize === characterReportRaw.glb_bytes;
  const schemaOk = characterReportRaw.schema === "bluedraft.character-motion-report.v1";

  let staleReason = null;
  if (primaryGlbSymlink) {
    staleReason = "Primary GLB file is a symlink or escapes the project directory.";
  } else if (!primaryGlbFull) {
    staleReason = "Primary GLB file is missing from project directory.";
  } else if (!hasValidBoundSha) {
    staleReason = "character_report.json is missing a valid 64-hex glb_sha256 binding.";
  } else if (!glbPathMatches) {
    staleReason = "Primary GLB relative path does not match character_report.json glb_path.";
  } else if (!glbBytesMatches) {
    staleReason = "Primary GLB byte size does not match character_report.json glb_bytes.";
  } else if (!primaryGlbSha256 || primaryGlbSha256 !== boundSha) {
    staleReason = "Primary GLB on disk does not match the saved character_report.json SHA-256 digest.";
  } else if (!schemaOk) {
    staleReason = "character_report.json has an unrecognized or modified schema.";
  } else if (metaCorruptReason) {
    staleReason = metaCorruptReason;
  }

  // Verify project-level bindings in bluedraft.meta.json (explicit null/empty digests fail closed!).
  if (!staleReason && projectMeta) {
    if (Object.prototype.hasOwnProperty.call(projectMeta, "glb_sha256")) {
      if (typeof projectMeta.glb_sha256 !== "string" || projectMeta.glb_sha256 !== primaryGlbSha256) {
        staleReason = "Project bluedraft.meta.json glb_sha256 does not match actor.glb.";
      }
    }
    if (!staleReason && Object.prototype.hasOwnProperty.call(projectMeta, "character_report_sha256")) {
      if (typeof projectMeta.character_report_sha256 !== "string" || !SHA256_RE.test(projectMeta.character_report_sha256)) {
        staleReason = "character_report_sha256 binding in bluedraft.meta.json is invalid.";
      } else if (sha256Buffer(charRepFile.buf) !== projectMeta.character_report_sha256) {
        staleReason = "character_report.json was modified after project save (SHA-256 mismatch).";
      }
    }
  }

  // Verify native_report.json whenever bound in meta/report OR present on disk!
  const rawMotion = isPlainObject(characterReportRaw.motion_verification)
    ? characterReportRaw.motion_verification
    : null;
  const hasMetaNativeSha = Boolean(projectMeta && Object.prototype.hasOwnProperty.call(projectMeta, "native_report_sha256"));
  const hasRepNativeSha = Object.prototype.hasOwnProperty.call(characterReportRaw, "native_report_sha256");
  const metaNativeSha = projectMeta?.native_report_sha256;
  const repNativeSha = characterReportRaw.native_report_sha256;
  let boundNativeSha = null;
  if (!staleReason) {
    if (hasMetaNativeSha) {
      if (typeof metaNativeSha !== "string" || !SHA256_RE.test(metaNativeSha)) {
        staleReason = "bluedraft.meta.json native_report_sha256 is invalid or empty.";
      } else {
        boundNativeSha = metaNativeSha;
      }
    }
    if (!staleReason && hasRepNativeSha) {
      if (typeof repNativeSha !== "string" || !SHA256_RE.test(repNativeSha)) {
        staleReason = "character_report.json native_report_sha256 is invalid or empty.";
      } else if (boundNativeSha && boundNativeSha !== repNativeSha) {
        staleReason = "bluedraft.meta.json and character_report.json disagree on native_report_sha256.";
      } else {
        boundNativeSha = repNativeSha;
      }
    }
  }

  let nativeReport = null;
  if (!staleReason && (boundNativeSha || nativeFile.reason !== "missing")) {
    if (!nativeFile.ok) {
      staleReason =
        nativeFile.reason === "missing"
          ? "Bound native_report.json is missing from project directory."
          : `native_report.json failed confinement check (${nativeFile.reason}).`;
    } else if (boundNativeSha && sha256Buffer(nativeFile.buf) !== boundNativeSha) {
      staleReason = "Bound native_report.json failed SHA-256 verification.";
    } else {
      try {
        const parsedNative = JSON.parse(nativeFile.buf.toString("utf8"));
        if (!isPlainObject(parsedNative)) {
          staleReason = "native_report.json must contain a JSON object.";
        } else {
          nativeReport = parsedNative;
        }
      } catch {
        staleReason = "native_report.json contains corrupt JSON.";
      }
    }
  }

  if (!staleReason && nativeReport && rawMotion) {
    if (rawMotion.mode === "dialogue") {
      if (nativeReport.schema !== "bluedraft.social-scene.v1") {
        staleReason = "Bound native_report.json schema mismatch for dialogue project.";
      } else if (nativeReport._merged_glb_sha256 !== primaryGlbSha256) {
        staleReason = "Bound native dialogue report does not match actor.glb SHA-256.";
      } else {
        const dCheck = validateDialogueChecks(rawMotion.checks, nativeReport);
        if (!dCheck.ok && !dCheck.needsRecheck) {
          staleReason = `Dialogue verification contradicts native report (${dCheck.reason}).`;
        } else {
          const ddCheck = verifyDialogueMetaMatchesDescriptor(rawMotion, nativeReport);
          if (!ddCheck.ok) {
            staleReason = `Dialogue presentation metadata contradicts native report (${ddCheck.reason}).`;
          }
        }
      }
    } else {
      if (nativeReport.schema !== "bluedraft.human-glb.v1") {
        staleReason = "Bound native_report.json schema mismatch for single-actor project.";
      } else if (nativeReport.status !== "ok") {
        staleReason = "Bound native_report.json did not pass native verification.";
      } else if (nativeReport.glb_sha256 !== primaryGlbSha256 || nativeReport.glb_bytes !== primaryGlbSize) {
        staleReason = "Bound native report does not match actor.glb digest or size.";
      } else if (typeof nativeReport.id !== "string" || !rawMotion.actorId || nativeReport.id !== rawMotion.actorId) {
        staleReason = "Bound native report actor ID does not match character_report.json.";
      } else {
        const mCheck = verifyMetaMatchesNativeSingleReport(rawMotion.checks, rawMotion.counts, nativeReport, {
          withStageProp: Object.prototype.hasOwnProperty.call(rawMotion, "withStageProp")
            ? rawMotion.withStageProp
            : undefined,
        });
        if (!mCheck.ok) {
          staleReason = `character_report.json metrics contradict native report (${mCheck.reason}).`;
        } else {
          const dCheck = verifyMetaMatchesExportDescriptor(rawMotion, nativeReport);
          if (!dCheck.ok) {
            staleReason = `character_report.json presentation metadata contradicts native report (${dCheck.reason}).`;
          }
        }
      }
    }
  }

  if (staleReason) {
    return makeMismatchReport(staleReason, primaryGlbSha256, characterReportRaw);
  }

  let checkVerdict = { ok: false, needsRecheck: false, reason: "missing_motion_verification" };
  if (rawMotion) {
    if (rawMotion.mode === "dialogue") {
      checkVerdict = validateDialogueChecks(rawMotion.checks, nativeReport);
    } else {
      checkVerdict = validateSingleChecks(rawMotion.checks, rawMotion.counts, {
        requireNestedBody: true,
        withStageProp: rawMotion.withStageProp === true,
      });
    }
  }
  const needsRecheck = Boolean(rawMotion?.passed === true && !checkVerdict.ok && checkVerdict.needsRecheck);
  const motionPassed = rawMotion?.passed === true && checkVerdict.ok;

  return {
    ...characterReportRaw,
    actual_glb_sha256: primaryGlbSha256,
    integrity_mismatch: false,
    stale_reason: null,
    measured_geometry: characterReportRaw.measured_geometry || null,
    motion_verification: rawMotion
      ? {
          ...rawMotion,
          passed: motionPassed,
          needs_recheck: needsRecheck,
          check_failure_reason: motionPassed ? null : checkVerdict.reason,
          checks: rawMotion.checks || null,
          counts: rawMotion.counts || null,
          brainReceipts: rawMotion.brainReceipts || null,
        }
      : null,
  };
}
