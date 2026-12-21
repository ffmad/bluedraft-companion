// Host-owned sequence guidance, strict timeline validation, and native TOML lowering
// matching BlueDraft core (schema.rs, solve.rs, animate.rs, verify_geo.rs) and Companion viewers.
// Pure data and deterministic checks only; zero runtime dependencies, never runs binaries or reads files.

export const SEQUENCE_EASINGS = Object.freeze(["smooth", "linear", "snap", "spring", "pulse"]);
export const SEQUENCE_CAMERAS = Object.freeze(["hero", "front", "left", "side", "back", "top", "bottom"]);
export const SEQUENCE_LIMITS = Object.freeze({
  maxSequences: 8,
  maxStepsPerSequence: 24,
  maxTotalSteps: 96,
  minDurationS: 0.5,
  maxDurationS: 10,
  hardMaxDurationS: 30,
  minStepDurationS: 0.05,
  maxLabelChars: 80,
  maxDescriptionChars: 200,
});

const SEQUENCE_ID_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
const RESERVED_IDS = new Set(["__proto__", "constructor", "prototype", "toString", "valueOf", "open_sequence"]);
const ALLOWED_SEQUENCE_KEYS = new Set(["id", "label", "description", "camera", "duration_s", "loop", "steps"]);
const ALLOWED_STEP_KEYS = new Set(["joint", "start_s", "duration_s", "from", "to", "easing"]);
const TIME_ALIAS_KEYS = new Set(["end_s", "t_start", "t_end"]);
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;
const UNSAFE_TEXT_RE = /\[\[|\]\]|:\/\/|["\\]|\.\.[/\\]|(?:^|\s)[~/](?=[\w.~-])|(?:^|\s)[a-z]:[/\\]/i;

const EASING_DETAILS = Object.freeze({
  smooth: "Cubic smoothstep ease-in-out (default); holds at `to` after step end.",
  linear: "Constant speed from `from` to `to`; best for continuous rotation or steady linear travel.",
  snap: "Fast cubic ease-out (`1-(1-t)^3`); crisp start, quick settle at `to`.",
  spring: "Damped overshoot (28.45% past `to` near t=0.195 before settling); use only when physical clearance exists.",
  pulse: "Smoothstep `from -> to -> from` within `duration_s`, returning to `from` after step end.",
});

const COMPACT_EXAMPLES = Object.freeze({
  ordered_overlap: Object.freeze({
    id: "open_and_lift",
    label: "Open lid and lift tray",
    camera: "hero",
    duration_s: 3.4,
    loop: false,
    steps: Object.freeze([
      Object.freeze({ joint: "lid_hinge", start_s: 0, duration_s: 1.2, from: 0, to: 95, easing: "smooth" }),
      Object.freeze({ joint: "inner_tray", start_s: 0.7, duration_s: 1.1, from: 0, to: 35, easing: "smooth" }),
      Object.freeze({ joint: "inner_tray", start_s: 2.0, duration_s: 0.9, to: 0 }),
      Object.freeze({ joint: "lid_hinge", start_s: 2.3, duration_s: 1.0, to: 0 }),
    ]),
  }),
  nested_chain: Object.freeze({
    id: "deploy_head",
    label: "Sweep arm while tilting head",
    camera: "front",
    duration_s: 3.0,
    loop: true,
    steps: Object.freeze([
      Object.freeze({ joint: "base_swivel", start_s: 0, duration_s: 1.4, from: 0, to: 60, easing: "smooth" }),
      Object.freeze({ joint: "head_tilt", start_s: 0.4, duration_s: 1.0, from: 0, to: 35, easing: "snap" }),
      Object.freeze({ joint: "head_tilt", start_s: 1.7, duration_s: 0.9, to: 0 }),
      Object.freeze({ joint: "base_swivel", start_s: 1.8, duration_s: 1.1, to: 0 }),
    ]),
  }),
});

const SEQUENCE_RULES = Object.freeze([
  "Use model.sequences only when ordering or overlapping real model.joints; never add unrequested default sequences.",
  "Reference only declared model.joints ids (never gear/step driven_by followers); keep from/to inside each joint's range (unscaled mm for slide, deg for angular).",
  "Use start_s and duration_s (not end_s). Different joints and parent_joint chains may overlap; steps on the same joint must not overlap or jump instantaneously.",
  "Easings: smooth (default), linear, snap, spring (allow 29% extra travel at the target), pulse (returns to from). Omit from, to, and easing on oscillate joints.",
  "Use 0.5–10 seconds. The exporter samples up to 193 frames, so keep quick movements long enough to see.",
]);

const MOTION_CUE_RE = /\b(mov\w*|hinge\w*|lid|door|drawer|tray|slid\w*|spin\w*|rotat\w*|swivel|oscillat\w*|tilt\w*|fold\w*|unfold\w*|flip\w*|lift\w*|retract\w*|extend\w*|pivot\w*|arm|fan|blade\w*|turntable|dial|button|pusher|latch|clamp|crank|lever|shutter|cover|cap|hatch|panel|articulat\w*|kinematic|joint\w*|sequenc\w*|animat\w*)\b/i;
const TIMELINE_CUE_RE = /\b(sequenc\w*|choreograph\w*|timeline|step[- ]by[- ]step|in order|one after another|followed by|after that|first\b.{1,50}\bthen\b|after\s+(?:the\s+)?[\w-]+\s+(?:opens?|lifts?|slides?|tilts?|turns?|spins?|extends?|closes?|folds?|unfolds?)|then\s+(?:opens?|closes?|lifts?|lowers?|raises?|slides?|tilts?|turns?|spins?|rotates?|press(?:es)?|push(?:es)?|extends?|retracts?|unfolds?|folds?|swings?|pivots?|snaps?|resets?|deploys?)|while\s+(?:the\s+)?[a-z_]+|simultaneous\w*|at the same time|overlap\w*|stagger\w*|unfold\w*|deploy\w*|cycle|reveal|opens?\s+(?:[\w-]+\s+){0,3}and\s+(?:lifts?|raises?|slides?|extends?|tilts?|spins?|rotates?|turns?|reveals?|deploys?|unfolds?)|lifts?\s+(?:[\w-]+\s+){0,3}and\s+(?:tilts?|turns?|rotates?|swings?|opens?|slides?)|press(?:es)?\s+.{1,40}\s+then|encha[iî]n\w*|en m[êe]me temps|puis)\b/i;
const NESTED_CUE_RE = /\b(nested|parent_joint|chain|lamp|arm|elbow|wrist|boom|turret|head|gimbal|crane|pantograph|oscillat\w*\s+fan|multi[- ]?dof|articulat\w*)\b/i;

const round = (n) => Number(Number(n).toFixed(6));
const finite = (n, min, max) => typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
const optNum = (v, fallback) => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) : fallback);
const formatError = (prefix, msg) => (prefix ? `${prefix} ${msg}` : msg);
const humanizeId = (id) => {
  const words = String(id).replace(/_+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "Sequence";
};

function cleanPlainText(value, field, maxLen, owner, fail) {
  if (typeof value !== "string") fail(`${field} on sequence "${owner}" must be a plain-language string.`);
  const trimmed = value.trim();
  if (!trimmed) fail(`${field} on sequence "${owner}" cannot be empty.`);
  if (trimmed.length > maxLen) fail(`${field} on sequence "${owner}" must be at most ${maxLen} characters.`);
  if (CONTROL_CHAR_RE.test(trimmed) || UNSAFE_TEXT_RE.test(trimmed)) {
    fail(`${field} on sequence "${owner}" contains disallowed control or markup characters.`);
  }
  return trimmed;
}

/**
 * Canonical rest value matching BlueDraft core animate.rs::joint_rest_value
 * and Companion viewer kinematics.ts::defaultJointRestValue.
 */
export function jointRestValue(joint) {
  if (!joint || typeof joint !== "object") return 0;
  if (typeof joint.initial === "number" && Number.isFinite(joint.initial)) return joint.initial;
  const [lo, hi] = Array.isArray(joint.range) ? joint.range : [0, 0];
  if (joint.kind === "oscillate") return 0.5 * ((Number(lo) || 0) + (Number(hi) || 0));
  if (lo < 0 && hi > 0) return 0;
  return Number(lo) || 0;
}

/** Exact easing curve matching BlueDraft core animate.rs::ease_value. */
export function easeValue(easing, u) {
  const t = Math.max(0, Math.min(1, Number(u) || 0));
  if (easing === "linear") return t;
  if (easing === "snap") { const inv = 1 - t; return 1 - inv * inv * inv; }
  if (easing === "spring") return t >= 1 ? 1 : 1 - Math.exp(-6 * t) * Math.cos(14 * t);
  if (easing === "pulse") {
    const s = t < 0.5 ? t * 2 : (t - 0.5) * 2;
    const smooth = s * s * (3 - 2 * s);
    return t < 0.5 ? smooth : 1 - smooth;
  }
  return t * t * (3 - 2 * t);
}

function buildJointMap(joints, fail) {
  const map = new Map();
  if (!joints) return map;
  const entries = joints instanceof Map ? [...joints.values()] : Array.isArray(joints) ? joints : null;
  if (!entries) fail("Validated joints must be an array or Map.");
  for (const j of entries) {
    if (!j || typeof j !== "object" || typeof j.id !== "string" || !SEQUENCE_ID_RE.test(j.id)) {
      fail("Each validated joint must provide a valid id.");
    }
    if (!Array.isArray(j.range) || j.range.length !== 2 || !Number.isFinite(j.range[0]) || !Number.isFinite(j.range[1]) || j.range[0] >= j.range[1]) {
      fail(`Joint "${j.id}" must have a finite ascending numeric range [min, max].`);
    }
    map.set(j.id, j);
  }
  return map;
}

/**
 * Strictly validate declarative sequence timelines against validated model.joints and BlueDraft core rules.
 * Rejects static-scope motion, unknown fields/easings/cameras/joints, untrusted IDs or control strings,
 * out-of-range endpoints, same-joint overlaps, instantaneous mid-clip jumps, zero travel, and faked overrides.
 */
export function validateSequenceSpecs(sequences, joints, options = {}) {
  const {
    maxSequences,
    maxStepsPerSequence,
    maxTotalSteps,
    minDurationS,
    maxDurationS,
    minStepDurationS,
    staticOnly = false,
    motion = options?.scope?.motion,
    errorPrefix = "",
  } = options || {};

  const fail = (msg) => { throw Error(formatError(errorPrefix, msg)); };
  const seqCap = Math.max(0, Math.min(16, Math.trunc(optNum(maxSequences, SEQUENCE_LIMITS.maxSequences))));
  const stepCap = Math.max(1, Math.min(48, Math.trunc(optNum(maxStepsPerSequence, SEQUENCE_LIMITS.maxStepsPerSequence))));
  const totalStepCap = Math.max(1, Math.min(192, Math.trunc(optNum(maxTotalSteps, SEQUENCE_LIMITS.maxTotalSteps))));
  const minDur = Math.max(0.5, optNum(minDurationS, SEQUENCE_LIMITS.minDurationS));
  const maxDur = Math.max(minDur, Math.min(SEQUENCE_LIMITS.hardMaxDurationS, optNum(maxDurationS, SEQUENCE_LIMITS.maxDurationS)));
  const minStepDur = Math.max(0.01, Math.min(maxDur, optNum(minStepDurationS, SEQUENCE_LIMITS.minStepDurationS)));

  if (!Array.isArray(sequences)) fail("sequences must be an array.");
  if (!sequences.length) return [];
  if (staticOnly || motion === "fixed") fail("This design was requested as static; sequences are not allowed.");
  if (sequences.length > seqCap) fail(`Use 0 to ${seqCap} sequences.`);

  const jointMap = buildJointMap(joints, fail);
  if (!jointMap.size) fail("Sequences require at least one validated joint in model.joints.");

  const seenIds = new Set();
  const seenLower = new Set();
  const normalized = [];
  let totalSteps = 0;

  for (let sIdx = 0; sIdx < sequences.length; sIdx++) {
    const raw = sequences[sIdx];
    const tag = `sequence #${sIdx + 1}`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail(`Sequence #${sIdx + 1} must be an object.`);
    for (const k of Object.keys(raw)) {
      if (!ALLOWED_SEQUENCE_KEYS.has(k)) {
        fail(`Unsupported sequence field "${k}" on ${typeof raw.id === "string" && raw.id ? `"${raw.id}"` : tag}.`);
      }
    }
    if (typeof raw.id !== "string" || !SEQUENCE_ID_RE.test(raw.id) || RESERVED_IDS.has(raw.id)) {
      fail(`Use a valid snake_case id on ${tag}.`);
    }
    const lowerId = raw.id.toLowerCase();
    if (seenIds.has(raw.id) || seenLower.has(lowerId)) fail(`Duplicate sequence id "${raw.id}".`);
    seenIds.add(raw.id);
    seenLower.add(lowerId);

    const label = raw.label === undefined
      ? humanizeId(raw.id)
      : cleanPlainText(raw.label, "label", SEQUENCE_LIMITS.maxLabelChars, raw.id, fail);
    const description = raw.description === undefined
      ? undefined
      : cleanPlainText(raw.description, "description", SEQUENCE_LIMITS.maxDescriptionChars, raw.id, fail);

    let camera;
    if (raw.camera !== undefined) {
      if (typeof raw.camera !== "string" || !SEQUENCE_CAMERAS.includes(raw.camera)) {
        fail(`Unsupported camera "${raw.camera}" on sequence "${raw.id}". Supported: ${SEQUENCE_CAMERAS.join(", ")}.`);
      }
      camera = raw.camera;
    }

    let loop;
    if (raw.loop !== undefined) {
      if (typeof raw.loop !== "boolean") fail(`loop on sequence "${raw.id}" must be a boolean.`);
      loop = raw.loop;
    }

    if (!Array.isArray(raw.steps) || !raw.steps.length) fail(`Sequence "${raw.id}" requires at least 1 step.`);
    if (raw.steps.length > stepCap) fail(`Sequence "${raw.id}" exceeds the ${stepCap}-step limit.`);
    totalSteps += raw.steps.length;
    if (totalSteps > totalStepCap) fail(`Total sequence steps across all sequences cannot exceed ${totalStepCap}.`);

    const parsedSteps = [];
    let maxStepEnd = 0;

    for (let stIdx = 0; stIdx < raw.steps.length; stIdx++) {
      const st = raw.steps[stIdx];
      const stepTag = `step #${stIdx + 1} of sequence "${raw.id}"`;
      if (!st || typeof st !== "object" || Array.isArray(st)) fail(`${stepTag} must be an object.`);
      for (const k of Object.keys(st)) {
        if (TIME_ALIAS_KEYS.has(k)) fail(`Use start_s and duration_s (not "${k}") on ${stepTag}.`);
        if (!ALLOWED_STEP_KEYS.has(k)) fail(`Unsupported field "${k}" on ${stepTag}.`);
      }
      if (typeof st.joint !== "string" || !SEQUENCE_ID_RE.test(st.joint) || !jointMap.has(st.joint)) {
        fail(`Unknown joint "${st.joint}" on ${stepTag}. Reference an existing model.joints id.`);
      }
      const joint = jointMap.get(st.joint);

      if (joint.driven_by) {
        const mode = joint.driven_by.mode || "gear";
        if (mode === "gear" || mode === "step") {
          fail(`Joint "${joint.id}" is mechanically driven_by "${joint.driven_by.driver}" (${mode}); animate the driver joint instead of overriding the follower in sequence "${raw.id}".`);
        }
      }

      if (!finite(st.start_s, 0, maxDur)) fail(`start_s on ${stepTag} must be a finite number in [0, ${maxDur}].`);
      if (!finite(st.duration_s, minStepDur, maxDur)) fail(`duration_s on ${stepTag} must be a finite number in [${minStepDur}, ${maxDur}].`);
      const stepEnd = st.start_s + st.duration_s;
      if (stepEnd > maxDur + 1e-6) fail(`${stepTag} ends at ${round(stepEnd)}s, exceeding the ${maxDur}s limit.`);
      if (stepEnd > maxStepEnd) maxStepEnd = stepEnd;

      if (joint.kind === "oscillate") {
        if (st.from !== undefined || st.to !== undefined) {
          fail(`Oscillate joint "${joint.id}" on ${stepTag} sweeps its full range at freq_hz; omit "from" and "to".`);
        }
        if (st.easing !== undefined) {
          fail(`Oscillate joint "${joint.id}" on ${stepTag} uses harmonic sine motion; omit "easing".`);
        }
        parsedSteps.push({ idx: stIdx, joint: joint.id, start_s: round(st.start_s), duration_s: round(st.duration_s), oscillate: true });
        continue;
      }

      const [lo, hi] = joint.range;
      const units = joint.kind === "slide" ? "mm" : "deg";
      if (st.from !== undefined && !finite(st.from, lo - 1e-6, hi + 1e-6)) {
        fail(`from (${st.from}) on ${stepTag} is outside joint "${joint.id}" range [${lo}, ${hi}] (${units}).`);
      }
      if (st.to !== undefined && !finite(st.to, lo - 1e-6, hi + 1e-6)) {
        fail(`to (${st.to}) on ${stepTag} is outside joint "${joint.id}" range [${lo}, ${hi}] (${units}).`);
      }

      let easing = "smooth";
      if (st.easing !== undefined) {
        if (typeof st.easing !== "string" || !SEQUENCE_EASINGS.includes(st.easing)) {
          fail(`Unsupported easing "${st.easing}" on ${stepTag}. Supported: ${SEQUENCE_EASINGS.join(", ")}.`);
        }
        easing = st.easing;
      }

      parsedSteps.push({
        idx: stIdx,
        joint: joint.id,
        start_s: round(st.start_s),
        duration_s: round(st.duration_s),
        rawFrom: st.from === undefined ? undefined : round(Math.max(lo, Math.min(hi, st.from))),
        rawTo: st.to === undefined ? undefined : round(Math.max(lo, Math.min(hi, st.to))),
        easing,
        oscillate: false,
      });
    }

    let duration_s;
    if (raw.duration_s === undefined) {
      duration_s = round(Math.max(minDur, maxStepEnd));
    } else {
      if (!finite(raw.duration_s, minDur, maxDur)) {
        fail(`duration_s on sequence "${raw.id}" must be a finite number in [${minDur}, ${maxDur}].`);
      }
      if (maxStepEnd > raw.duration_s + 1e-6) {
        fail(`Sequence "${raw.id}" has a step ending at ${round(maxStepEnd)}s after sequence duration_s (${raw.duration_s}s).`);
      }
      duration_s = round(raw.duration_s);
    }

    // Per-joint chronological checks: forbid same-joint overlap, instantaneous mid-clip jumps,
    // and zero travel while allowing concurrent overlap across distinct or nested parent/child joints.
    const byJoint = new Map();
    for (const st of parsedSteps) {
      if (!byJoint.has(st.joint)) byJoint.set(st.joint, []);
      byJoint.get(st.joint).push(st);
    }

    // Use the same sample times as animate.rs::sequence_emitted_times.
    const frames=Math.min(193, Math.max(25, Math.ceil(duration_s*24)));
    const times=Array.from({length:frames},(_,i)=>Math.fround(duration_s*(i/(frames-1))));
    const resolvedByIdx = new Map();
    for (const [jid, list] of byJoint) {
      const joint = jointMap.get(jid);
      list.sort((a, b) => a.start_s - b.start_s || a.idx - b.idx);
      let prevEnd = -1;
      let cur = round(jointRestValue(joint));

      for (let i = 0; i < list.length; i++) {
        const st = list[i];
        if (i > 0 && prevEnd > st.start_s + 1e-6) {
          fail(`Overlapping steps on the same joint "${jid}" in sequence "${raw.id}" (${round(prevEnd)}s > ${st.start_s}s). Overlap different joints instead, or place steps on "${jid}" sequentially.`);
        }
        prevEnd = st.start_s + st.duration_s;

        if (st.oscillate || st.easing === "pulse") {
          const freq=joint.freq_hz ?? 4;
          if (st.oscillate && 2*freq*duration_s >= frames-1) {
            fail(`Motion of "${jid}" at ${freq} Hz would alias in the exported clip. Reduce freq_hz or shorten the clip.`);
          }
          const visible = times.some(t => {
            const dt=t-st.start_s;
            if(dt<=0 || dt>=st.duration_s)return false;
            return Math.abs(st.oscillate ? Math.sin(2*Math.PI*freq*dt) : easeValue("pulse",dt/st.duration_s))>1e-5;
          });
          if(!visible)fail(`The ${st.oscillate?"oscillation":"pulse"} on "${jid}" falls between exported frames. Lengthen that step.`);
        }
        if (st.oscillate) {
          resolvedByIdx.set(st.idx, { joint: st.joint, start_s: st.start_s, duration_s: st.duration_s });
          cur = round(jointRestValue(joint));
          continue;
        }

        const effectiveFrom = st.rawFrom !== undefined ? st.rawFrom : cur;
        if (st.rawFrom !== undefined && st.start_s > 1e-6 && Math.abs(st.rawFrom - cur) > 1e-3) {
          fail(`Step on joint "${jid}" at ${st.start_s}s in sequence "${raw.id}" jumps instantaneously from ${cur} to ${st.rawFrom}. Omit "from" or match the previous value (${cur}).`);
        }
        const effectiveTo = st.rawTo !== undefined ? st.rawTo : round(joint.range[1]);
        if (Math.abs(effectiveTo - effectiveFrom) <= 1e-4) {
          fail(`Step on joint "${jid}" at ${st.start_s}s in sequence "${raw.id}" has zero travel (${effectiveFrom} -> ${effectiveTo}).`);
        }

        if (st.easing === "spring") {
          // The largest overshoot is the first extremum of 1 - exp(-6u) cos(14u).
          const peak=effectiveFrom+(effectiveTo-effectiveFrom)*easeValue("spring",(Math.PI-Math.atan(6/14))/14);
          if(peak<joint.range[0]-1e-6 || peak>joint.range[1]+1e-6)
            fail(`The spring on "${jid}" overshoots to ${round(peak)} outside [${joint.range}]. Leave 29% extra travel past the target or use smooth.`);
        }
        resolvedByIdx.set(st.idx, {
          joint: st.joint,
          start_s: st.start_s,
          duration_s: st.duration_s,
          from: effectiveFrom,
          to: effectiveTo,
          easing: st.easing,
        });
        cur = st.easing === "pulse" ? effectiveFrom : effectiveTo;
      }
    }

    const steps = [...parsedSteps]
      .sort((a, b) => a.start_s - b.start_s || a.idx - b.idx)
      .map((st) => resolvedByIdx.get(st.idx));

    const entry = { id: raw.id, label, duration_s, steps };
    if (description !== undefined) entry.description = description;
    if (camera !== undefined) entry.camera = camera;
    if (loop !== undefined) entry.loop = loop;
    normalized.push(entry);
  }

  return normalized;
}

/**
 * Shared TOML lowering for [[sequences]] and [[sequences.steps]] alongside jointLines().
 * Linear slide endpoints bind to `dim` (e.g. "35 * S") or scale by `scaleFactor`; angular
 * endpoints stay in degrees. Oscillate steps omit from/to/easing honestly.
 */
export function sequenceLines(sequences, joints = [], scaleFactor = 1, dim) {
  if (!Array.isArray(sequences) || !sequences.length) return [];
  if (typeof dim !== "function" && (!Number.isFinite(scaleFactor) || scaleFactor <= 0)) {
    throw Error("scaleFactor must be a positive finite number.");
  }
  const json = JSON.stringify;
  const jointMap = new Map();
  for (const j of joints instanceof Map ? joints.values() : Array.isArray(joints) ? joints : []) {
    if (j && typeof j.id === "string") jointMap.set(j.id, j);
  }
  const linearVal = (v) => (typeof dim === "function" ? json(dim(round(v))) : String(round(v * scaleFactor)));

  const bp = [];
  for (const seq of sequences) {
    bp.push("", "[[sequences]]", "id = " + json(seq.id), "label = " + json(seq.label));
    if (seq.description !== undefined) bp.push("description = " + json(seq.description));
    if (seq.camera !== undefined) bp.push("camera = " + json(seq.camera));
    bp.push("duration_s = " + round(seq.duration_s));
    if (seq.loop !== undefined) bp.push("loop = " + (seq.loop ? "true" : "false"));

    for (const st of seq.steps || []) {
      const joint = jointMap.get(st.joint);
      const isSlide = joint?.kind === "slide";
      bp.push("[[sequences.steps]]", "joint = " + json(st.joint), "start_s = " + round(st.start_s), "duration_s = " + round(st.duration_s));
      if (joint?.kind !== "oscillate") {
        if (st.from !== undefined) bp.push("from = " + (isSlide ? linearVal(st.from) : round(st.from)));
        if (st.to !== undefined) bp.push("to = " + (isSlide ? linearVal(st.to) : round(st.to)));
        if (st.easing !== undefined) bp.push("easing = " + json(st.easing));
      }
    }
  }
  return bp;
}

/**
 * Compact host-owned sequence context for agentTools.context().
 * Emits { requested: false } when static or when multi-step/overlapping motion is not requested.
 */
export function sequenceContext(request = {}) {
  const scope = request?.scope || {};
  if (scope.motion === "fixed") return { requested: false, easings: SEQUENCE_EASINGS, cameras: SEQUENCE_CAMERAS };
  const text = [request?.idea, request?.brief?.split("Requested detail")[0], scope.movingParts, request?.changes]
    .filter(Boolean)
    .join(" ")
    .slice(0, 4000);
  const explicit = scope.sequence === true || (Array.isArray(scope.sequences) && scope.sequences.length > 0);
  const requested = explicit || (TIMELINE_CUE_RE.test(text) && (scope.motion === "movable" || MOTION_CUE_RE.test(text)));
  if (!requested) return { requested: false, easings: SEQUENCE_EASINGS, cameras: SEQUENCE_CAMERAS };

  const examples = NESTED_CUE_RE.test(text)
    ? { ordered_overlap: COMPACT_EXAMPLES.ordered_overlap, nested_chain: COMPACT_EXAMPLES.nested_chain }
    : { ordered_overlap: COMPACT_EXAMPLES.ordered_overlap };

  return {
    requested: true,
    easings: SEQUENCE_EASINGS,
    cameras: SEQUENCE_CAMERAS,
    limits: {
      maxSequences: SEQUENCE_LIMITS.maxSequences,
      maxStepsPerSequence: SEQUENCE_LIMITS.maxStepsPerSequence,
      durationRangeS: [SEQUENCE_LIMITS.minDurationS, SEQUENCE_LIMITS.maxDurationS],
      minStepDurationS: SEQUENCE_LIMITS.minStepDurationS,
    },
    rules: SEQUENCE_RULES,
    examples,
  };
}

/**
 * On-demand sequence reference for agentTools.query({ tool: "sequence_guide", query })
 * or delegated from motion_guide("sequences").
 */
export function sequenceGuide(topic = "overview") {
  const key = String(topic || "overview").trim().toLowerCase();
  if (key === "overview" || key === "sequences") {
    return {
      id: "overview",
      title: "BlueDraft structured model.sequences choreography",
      fields: {
        sequence: ["id", "label?", "description?", "camera?", "duration_s?", "loop?", "steps[]"],
        step: ["joint", "start_s", "duration_s", "from?", "to?", "easing?"],
      },
      easings: EASING_DETAILS,
      cameras: SEQUENCE_CAMERAS,
      limits: {
        maxSequences: SEQUENCE_LIMITS.maxSequences,
        maxStepsPerSequence: SEQUENCE_LIMITS.maxStepsPerSequence,
        durationRangeS: [SEQUENCE_LIMITS.minDurationS, SEQUENCE_LIMITS.maxDurationS],
        minStepDurationS: SEQUENCE_LIMITS.minStepDurationS,
      },
      rules: SEQUENCE_RULES,
      examples: COMPACT_EXAMPLES,
    };
  }
  if (key === "easings") {
    return {
      id: "easings",
      title: "BlueDraft sequence step easings",
      easings: EASING_DETAILS,
      oscillateNote: "Oscillate joints sweep their declared range harmonically at freq_hz; omit from, to, and easing.",
    };
  }
  if (key === "overlap") {
    return {
      id: "overlap",
      title: "Ordering and overlapping sequence steps",
      rules: [
        "Steps on different joints (including parent_joint and child joints) may start at the same time or overlap freely.",
        "Steps on the same joint must be sequential (previous start_s + duration_s <= next start_s) and continuous (no instantaneous mid-timeline jump).",
        "Omit from on subsequent steps of the same joint to continue smoothly from the prior step's end value.",
        "When an inner part moves only after a separately-opening lid or door clears it, set explicit obstacles on the inner joint so solo sweep checks skip the closed lid while composed sequence checks verify the real timeline.",
      ],
      example: COMPACT_EXAMPLES.ordered_overlap,
    };
  }
  if (key === "nested") {
    return {
      id: "nested",
      title: "Sequencing nested parent_joint chains and driven_by links",
      rules: [
        "Parent and child joints linked via parent_joint are independent DOFs and may be sequenced sequentially or overlapping; glTF composes parent * child transforms automatically.",
        "Do not add direct steps for gear/step driven_by follower joints; animate their driver joint so mechanical ratios stay coupled.",
        "Ensure combined parent + child poses stay collision-free across the whole timeline (checked by bluedraft verify-geo).",
      ],
      example: COMPACT_EXAMPLES.nested_chain,
    };
  }
  if (key === "examples") return { id: "examples", title: "Compact model.sequences examples", examples: COMPACT_EXAMPLES };
  if (Object.hasOwn(EASING_DETAILS, key)) return { id: key, easing: key, behavior: EASING_DETAILS[key] };
  throw Error("Unknown sequence guide topic. Available: overview, easings, overlap, nested, examples, " + SEQUENCE_EASINGS.join(", "));
}
