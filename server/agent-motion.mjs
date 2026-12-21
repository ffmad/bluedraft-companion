// Host-owned motion guidance and strict joint validation matching BlueDraft core.
// Pure data and deterministic checks only; never executes external commands or reads arbitrary paths.

export const MOTION_KINDS = Object.freeze([
  "hinge",
  "slide",
  "spin",
  "screw",
  "oscillate",
  "pop_pivot",
  "bayonet",
]);

export const MOTION_PROFILES = Object.freeze([
  "ping_pong",
  "momentary",
  "continuous",
  "ratchet_step",
  "flyback",
]);

export const DRIVEN_MODES = Object.freeze([
  "gear",
  "trigger_start",
  "trigger_reset",
  "step",
]);

const JOINT_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
const ALLOWED_JOINT_KEYS = new Set([
  "id",
  "kind",
  "parts",
  "part_ids",
  "axis",
  "pivot",
  "range",
  "motion_profile",
  "parent_joint",
  "lift",
  "pitch_per_rev",
  "freq_hz",
  "step_deg",
  "initial",
  "duration_s",
  "obstacles",
  "driven_by",
]);
const ALLOWED_DRIVEN_KEYS = new Set(["driver", "ratio", "mode", "gate_joint", "gate_min"]);

export const JOINT_CONTRACT = Object.freeze({
  hinge: Object.freeze({
    title: "Hinge (angular pivot)",
    units: "deg",
    profiles: Object.freeze(["ping_pong", "momentary", "ratchet_step", "flyback"]),
    defaultProfile: "ping_pong",
    rangeLimits: Object.freeze([-360, 360]),
    spanLimits: Object.freeze([1, 360]),
    requiredFields: Object.freeze(["id", "kind", "parts", "axis", "pivot", "range"]),
    optionalFields: Object.freeze(["motion_profile", "step_deg", "parent_joint", "initial", "duration_s", "obstacles", "driven_by"]),
    forbiddenFields: Object.freeze(["lift", "pitch_per_rev", "freq_hz"]),
    kinematics: "Pure rotation around unit axis passing through pivot (degrees).",
    pitfalls: Object.freeze([
      "Place pivot directly on the physical hinge barrel/knuckle seam, not at the part centroid.",
      "Check swept clearance against the housing wall across the full range.",
      "For multi-link articulated arms, chain links with parent_joint and assign each joint only its own direct parts.",
    ]),
    tomlExample:
      '[[joints]]\nid = "open_lid"\nkind = "hinge"\npart_ids = ["lid"]\npivot = [0.0, "H * 0.7", "-D * 0.5"]\naxis = [-1.0, 0.0, 0.0]\nrange = [0.0, 95.0]\nmotion_profile = "ping_pong"',
  }),
  slide: Object.freeze({
    title: "Slide (linear translation)",
    units: "mm",
    profiles: Object.freeze(["ping_pong", "momentary", "continuous", "flyback"]),
    defaultProfile: "ping_pong",
    rangeLimits: Object.freeze([-20000, 20000]),
    spanLimits: Object.freeze([0.1, 20000]),
    requiredFields: Object.freeze(["id", "kind", "parts", "axis", "pivot", "range"]),
    optionalFields: Object.freeze(["motion_profile", "parent_joint", "initial", "duration_s", "obstacles", "driven_by"]),
    forbiddenFields: Object.freeze(["lift", "pitch_per_rev", "freq_hz", "step_deg"]),
    kinematics: "Linear translation along unit axis by val in blueprint units (mm).",
    pitfalls: Object.freeze([
      "Express slide range in blueprint units (mm), not degrees; use [0, travel] or negate axis for reverse travel.",
      "Keep side clearances between sliding drawers/trays and carcass walls so sweep_clear passes.",
      "Use motion_profile = \"momentary\" for spring-return push buttons.",
    ]),
    tomlExample:
      '[[joints]]\nid = "drawer_open"\nkind = "slide"\npart_ids = ["drawer_box", "drawer_pull"]\npivot = [0.0, 24.0, 50.0]\naxis = [0.0, 0.0, 1.0]\nrange = [0.0, 72.0]\nmotion_profile = "ping_pong"',
  }),
  spin: Object.freeze({
    title: "Spin (continuous or rotary dial)",
    units: "deg",
    profiles: Object.freeze(["continuous", "ping_pong", "ratchet_step", "flyback"]),
    defaultProfile: "continuous",
    rangeLimits: Object.freeze([-3600, 3600]),
    spanLimits: Object.freeze([1, 3600]),
    requiredFields: Object.freeze(["id", "kind", "parts", "axis", "pivot", "range"]),
    optionalFields: Object.freeze(["motion_profile", "step_deg", "parent_joint", "initial", "duration_s", "obstacles", "driven_by"]),
    forbiddenFields: Object.freeze(["lift", "pitch_per_rev", "freq_hz"]),
    kinematics: "Rotation around unit axis through pivot. Range [0, 360] with motion_profile = \"continuous\" gives seamless free-spin.",
    pitfalls: Object.freeze([
      "Use range = [0, 360] and motion_profile = \"continuous\" for fans, wheels, reels and turntables.",
      "Use motion_profile = \"ratchet_step\" with explicit step_deg (e.g. 30 or 36) for detented dials/bezels.",
      "Center pivot on the rotor/hub axis of symmetry so blades or wheels do not wobble into the guard.",
    ]),
    tomlExample:
      '[[joints]]\nid = "blade_spin"\nkind = "spin"\npart_ids = ["hub", "blade_1", "blade_2", "blade_3"]\npivot = [0.0, 150.0, 14.0]\naxis = [0.0, 0.0, 1.0]\nrange = [0.0, 360.0]\nmotion_profile = "continuous"\nduration_s = 1.0',
  }),
  screw: Object.freeze({
    title: "Screw (helical twist + axial travel)",
    units: "deg",
    profiles: Object.freeze(["ping_pong", "continuous", "ratchet_step"]),
    defaultProfile: "ping_pong",
    rangeLimits: Object.freeze([-3600, 3600]),
    spanLimits: Object.freeze([30, 3600]),
    requiredFields: Object.freeze(["id", "kind", "parts", "axis", "pivot", "range"]),
    optionalFields: Object.freeze(["pitch_per_rev", "lift", "motion_profile", "step_deg", "parent_joint", "initial", "duration_s", "obstacles", "driven_by"]),
    forbiddenFields: Object.freeze(["freq_hz"]),
    kinematics: "Simultaneous rotation (val deg) and axial travel along axis: ((val - lo) / 360) * pitch_per_rev (or u * lift when lift is used instead of pitch_per_rev).",
    pitfalls: Object.freeze([
      "Always supply non-zero pitch_per_rev (mm per 360 deg turn, e.g. 4..8 mm) OR non-zero lift, never both.",
      "Point axis in the unscrew/withdrawal direction so positive rotation lifts the cap clear of the neck.",
      "Leave small radial clearance between cap skirt and threaded neck so the helical sweep does not collide.",
    ]),
    tomlExample:
      '[[joints]]\nid = "cap_unscrew"\nkind = "screw"\npart_ids = ["jar_lid"]\npivot = [0.0, 88.0, 0.0]\naxis = [0.0, 1.0, 0.0]\nrange = [0.0, 720.0]\npitch_per_rev = 6.0\nmotion_profile = "ping_pong"',
  }),
  oscillate: Object.freeze({
    title: "Oscillate (harmonic sweep)",
    units: "deg",
    profiles: Object.freeze(["ping_pong", "continuous"]),
    defaultProfile: undefined,
    rangeLimits: Object.freeze([-180, 180]),
    spanLimits: Object.freeze([1, 360]),
    requiredFields: Object.freeze(["id", "kind", "parts", "axis", "pivot", "range"]),
    optionalFields: Object.freeze(["freq_hz", "motion_profile", "parent_joint", "initial", "duration_s", "obstacles", "driven_by"]),
    forbiddenFields: Object.freeze(["lift", "pitch_per_rev", "step_deg"]),
    kinematics: "Harmonic sinusoidal sweep around axis: mid + amp * sin(2 * pi * freq_hz * t), resting at midpoint unless initial is set.",
    pitfalls: Object.freeze([
      "Set realistic freq_hz: 0.2..0.6 Hz for oscillating desk fans/pendulums, 2..8 Hz for mechanical escapements/balance wheels.",
      "Symmetric range like [-45, 45] rests cleanly at 0 deg; asymmetric ranges rest at midpoint (lo + hi) / 2.",
      "When carrying a spinning child (e.g. desk fan head -> blades), put the housing/guard on oscillate and blades on child spin via parent_joint.",
    ]),
    tomlExample:
      '[[joints]]\nid = "head_oscillate"\nkind = "oscillate"\npart_ids = ["motor_housing", "fan_guard"]\npivot = [0.0, 150.0, 0.0]\naxis = [0.0, 1.0, 0.0]\nrange = [-45.0, 45.0]\nfreq_hz = 0.35\nduration_s = 3.0',
  }),
  pop_pivot: Object.freeze({
    title: "Pop-Pivot (vertical lift then hinge)",
    units: "deg",
    profiles: Object.freeze(["ping_pong", "momentary"]),
    defaultProfile: "ping_pong",
    rangeLimits: Object.freeze([-180, 180]),
    spanLimits: Object.freeze([1, 180]),
    requiredFields: Object.freeze(["id", "kind", "parts", "axis", "pivot", "range", "lift"]),
    optionalFields: Object.freeze(["motion_profile", "parent_joint", "initial", "duration_s", "obstacles", "driven_by"]),
    forbiddenFields: Object.freeze(["pitch_per_rev", "freq_hz", "step_deg"]),
    kinematics: "First 25% lifts vertically along +Y by lift mm (smoothstep 0..0.25), then rotates around axis across 20..100%.",
    pitfalls: Object.freeze([
      "pop_pivot ALWAYS lifts along +Y regardless of axis; use bayonet if axial motion must follow a non-Y axis.",
      "Always supply non-zero lift (mm) sufficient to clear the recessed lip before rotation starts.",
    ]),
    tomlExample:
      '[[joints]]\nid = "flush_hatch"\nkind = "pop_pivot"\npart_ids = ["hatch_lid"]\npivot = [0.0, 40.0, -28.0]\naxis = [-1.0, 0.0, 0.0]\nrange = [0.0, 85.0]\nlift = 6.0\nmotion_profile = "ping_pong"',
  }),
  bayonet: Object.freeze({
    title: "Bayonet (axial seat/unseat + twist lock)",
    units: "deg",
    profiles: Object.freeze(["ping_pong", "momentary", "ratchet_step"]),
    defaultProfile: "ping_pong",
    rangeLimits: Object.freeze([-180, 180]),
    spanLimits: Object.freeze([5, 180]),
    requiredFields: Object.freeze(["id", "kind", "parts", "axis", "pivot", "range", "lift"]),
    optionalFields: Object.freeze(["motion_profile", "step_deg", "parent_joint", "initial", "duration_s", "obstacles", "driven_by"]),
    forbiddenFields: Object.freeze(["pitch_per_rev", "freq_hz"]),
    kinematics: "Axial translation along unit axis by lift mm over 0..30% of travel, followed by twist-lock rotation through range over 30..100%.",
    pitfalls: Object.freeze([
      "Always supply non-zero lift (axial engagement/withdrawal mm along axis) and a bounded lock twist (typically 30..90 deg).",
      "Align axis with the mating collar centerline and keep collar tabs clear during the axial segment.",
    ]),
    tomlExample:
      '[[joints]]\nid = "lens_mount"\nkind = "bayonet"\npart_ids = ["lens_barrel", "lens_ring"]\npivot = [0.0, 48.0, 32.0]\naxis = [0.0, 0.0, 1.0]\nrange = [0.0, 60.0]\nlift = 8.0\nmotion_profile = "ping_pong"',
  }),
});

const PROFILE_GUIDES = Object.freeze({
  ping_pong: {
    title: "Ping-pong motion profile",
    text: "Smoothly travels lo -> hi, holds briefly, then reverses hi -> lo. Default for lids, drawers, screw caps, pop-pivots, and bayonets.",
  },
  momentary: {
    title: "Momentary motion profile",
    text: "Spring-return press or tilt that snaps back to rest on release. Use for push buttons, triggers, latches, and rocker switches.",
  },
  continuous: {
    title: "Continuous motion profile",
    text: "Constant-rate forward sweep lo -> hi without reversing. Ideal for spinning blades, wheels, pulleys, turntables, and conveyor slides.",
  },
  ratchet_step: {
    title: "Ratchet-step motion profile",
    text: "Discrete detented steps of step_deg degrees across range. Requires positive step_deg <= (hi - lo). Use for click-stop aperture rings, camera dials, and selector switches.",
  },
  flyback: {
    title: "Flyback motion profile",
    text: "Sweeps forward lo -> hi (0..88%), then snaps swiftly back to lo (88..100%). Use for chronograph reset hands, gauges, and spring-reset levers.",
  },
});

const NESTED_GUIDE = Object.freeze({
  id: "nested",
  title: "Nested joints and ownership",
  rules: Object.freeze([
    "Author parent_joint on a child joint to inherit its parent's live transform cleanly in BlueDraft core, glTF export, verify_geo swept collision checks, and Companion Stage3D.",
    "For articulated chains (e.g. desk lamp base_swivel -> elbow -> head_tilt, or fan head_oscillate -> blade_spin), assign each joint ONLY its own direct rigid parts. Never repeat child parts in parent part_ids; core and viewer carry child joints automatically.",
    "Only share a part ID between parent and child when intentionally building a same-part 2-DOF control (such as a pull-out + spin watch crown or dual-axis rocker fulcrum).",
    "Never assign the same part to two unrelated (non-ancestor/descendant) joints, and never create a cycle in parent_joint or driven_by.",
    "Place every joint pivot in absolute rest-pose blueprint coordinates; core and viewer rebase child pivots relative to parent pivots automatically.",
  ]),
  tomlExample: [
    '[[joints]]',
    'id = "base_swivel"',
    'kind = "spin"',
    'part_ids = ["lower_arm"]',
    'pivot = [0.0, 22.0, 0.0]',
    'axis = [0.0, 1.0, 0.0]',
    'range = [-90.0, 90.0]',
    'motion_profile = "ping_pong"',
    '',
    '[[joints]]',
    'id = "elbow"',
    'kind = "hinge"',
    'parent_joint = "base_swivel"',
    'part_ids = ["upper_arm"]',
    'pivot = [0.0, 142.0, 0.0]',
    'axis = [1.0, 0.0, 0.0]',
    'range = [-35.0, 35.0]',
    'motion_profile = "ping_pong"',
    '',
    '[[joints]]',
    'id = "head_tilt"',
    'kind = "hinge"',
    'parent_joint = "elbow"',
    'part_ids = ["lamp_shade"]',
    'pivot = [0.0, 240.0, 30.0]',
    'axis = [1.0, 0.0, 0.0]',
    'range = [-30.0, 40.0]',
    'motion_profile = "ping_pong"',
  ].join("\n"),
});

const finite = (n, min, max) => typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
const vector = (v, min = -50000, max = 50000) =>
  Array.isArray(v) && v.length === 3 && v.every((n) => finite(n, min, max));

export function defaultMotionProfile(joint) {
  if (!joint || typeof joint !== "object") return "ping_pong";
  if (joint.kind === "oscillate") return undefined;
  if (joint.step_deg != null) return "ratchet_step";
  if (joint.kind === "spin") {
    const span = Array.isArray(joint.range) && joint.range.length === 2 ? Math.abs(joint.range[1] - joint.range[0]) : 0;
    return span >= 359 ? "continuous" : "ping_pong";
  }
  return "ping_pong";
}

function formatError(prefix, message) {
  return prefix ? prefix + " " + message : message;
}

/**
 * Strictly validate an array of joint definitions against BlueDraft core rules.
 * Rejects unsupported kinds, profiles, unknown fields, invalid bounds, cycles,
 * missing/contradictory parameters, and non-ancestor part ownership conflicts.
 */
export function validateJointSpecs(joints, partLookup, options = {}) {
  const {
    partsKey = "parts",
    maxJoints = 16,
    maxEnvelopeSpan = 20000,
    errorPrefix = "",
  } = options;
  const fail = (msg) => {
    throw Error(formatError(errorPrefix, msg));
  };
  const hasPart =
    partLookup instanceof Map || partLookup instanceof Set
      ? (id) => partLookup.has(id)
      : Array.isArray(partLookup)
        ? ((set) => (id) => set.has(id))(new Set(partLookup))
        : () => false;

  if (!Array.isArray(joints) || joints.length > maxJoints) {
    fail(`Use 0 to ${maxJoints} joints.`);
  }
  if (!joints.length) return [];

  const byId = new Map();
  const normalized = [];

  for (let idx = 0; idx < joints.length; idx++) {
    const j = joints[idx];
    if (!j || typeof j !== "object" || Array.isArray(j)) {
      fail(`Joint #${idx + 1} must be an object.`);
    }
    for (const k of Object.keys(j)) {
      if (!ALLOWED_JOINT_KEYS.has(k)) {
        fail(`Unsupported joint field "${k}" on ${j.id || "joint #" + (idx + 1)}.`);
      }
    }
    if (typeof j.id !== "string" || !JOINT_KEY_RE.test(j.id)) {
      fail(`Use a valid snake_case id on joint #${idx + 1}.`);
    }
    if (byId.has(j.id)) {
      fail(`Duplicate joint id "${j.id}".`);
    }
    if (typeof j.kind !== "string" || !Object.hasOwn(JOINT_CONTRACT, j.kind)) {
      fail(`Unsupported joint kind "${j.kind}" on "${j.id}". Supported kinds: ${MOTION_KINDS.join(", ")}.`);
    }
    const contract = JOINT_CONTRACT[j.kind];

    if (j.parts !== undefined && j.part_ids !== undefined)
      fail('Use parts or part_ids once per joint.');
    const rawParts = j[partsKey] ?? j.part_ids ?? j.parts;
    if (!Array.isArray(rawParts) || !rawParts.length) {
      fail(`Joint "${j.id}" must reference at least one moving part.`);
    }
    const seenParts = new Set();
    const partList = [];
    for (const pid of rawParts) {
      if (typeof pid !== "string" || !hasPart(pid)) {
        fail(`Joint "${j.id}" references unknown part "${pid}".`);
      }
      if (seenParts.has(pid)) {
        fail(`Joint "${j.id}" lists part "${pid}" more than once.`);
      }
      seenParts.add(pid);
      partList.push(pid);
    }

    if (!vector(j.axis, -1, 1)) {
      fail(`Joint "${j.id}" axis must be a 3-number unit vector.`);
    }
    const axisLen = Math.hypot(j.axis[0], j.axis[1], j.axis[2]);
    if (axisLen < 0.99 || axisLen > 1.01) {
      fail(`Joint "${j.id}" axis must be normalized (length ~1, got ${axisLen.toFixed(3)}).`);
    }
    if (!vector(j.pivot, -50000, 50000)) {
      fail(`Joint "${j.id}" pivot must be a finite [x, y, z] coordinate in mm.`);
    }
    if (!Array.isArray(j.range) || j.range.length !== 2) {
      fail(`Joint "${j.id}" requires range = [min, max].`);
    }
    const [lo, hi] = j.range;
    const [rMin, rMax] = contract.rangeLimits;
    if (!finite(lo, rMin, rMax) || !finite(hi, rMin, rMax) || hi <= lo) {
      fail(`Joint "${j.id}" (${j.kind}) range must satisfy ${rMin} <= min < max <= ${rMax}.`);
    }
    const span = hi - lo;
    const maxSpan =
      j.kind === "slide"
        ? Math.min(contract.spanLimits[1], Math.max(maxEnvelopeSpan * 2, 10))
        : contract.spanLimits[1];
    if (span < contract.spanLimits[0] || span > maxSpan) {
      fail(`Joint "${j.id}" (${j.kind}) travel span ${span} is outside allowed bounds [${contract.spanLimits[0]}, ${maxSpan}].`);
    }

    // Forbidden fields per kind
    for (const field of contract.forbiddenFields) {
      if (j[field] !== undefined && j[field] !== null) {
        fail(`Field "${field}" is not supported on ${j.kind} joint "${j.id}".`);
      }
    }

    // Motion profile validation
    const profile = j.motion_profile ?? defaultMotionProfile(j);
    if (j.motion_profile !== undefined && j.motion_profile !== null) {
      if (typeof j.motion_profile !== "string" || !MOTION_PROFILES.includes(j.motion_profile)) {
        fail(`Unknown motion_profile "${j.motion_profile}" on "${j.id}". Valid: ${MOTION_PROFILES.join(", ")}.`);
      }
      if (!contract.profiles.includes(j.motion_profile)) {
        fail(`motion_profile "${j.motion_profile}" is incompatible with ${j.kind} joint "${j.id}". Valid for ${j.kind}: ${contract.profiles.join(", ")}.`);
      }
    }

    // Specialized physical parameters
    const maxLinearLift = Math.min(500, Math.max(maxEnvelopeSpan, 50));
    let lift;
    if (j.lift !== undefined && j.lift !== null) {
      if (!finite(j.lift, -maxLinearLift, maxLinearLift) || Math.abs(j.lift) < 0.1) {
        fail(`Joint "${j.id}" lift must be a non-zero number between 0.1 and ${maxLinearLift} mm in magnitude.`);
      }
      lift = j.lift;
    }
    let pitch_per_rev;
    if (j.pitch_per_rev !== undefined && j.pitch_per_rev !== null) {
      if (!finite(j.pitch_per_rev, -200, 200) || Math.abs(j.pitch_per_rev) < 0.1) {
        fail(`Joint "${j.id}" pitch_per_rev must be a non-zero number with magnitude in [0.1, 200] mm/rev.`);
      }
      pitch_per_rev = j.pitch_per_rev;
    }
    if (j.kind === "pop_pivot" || j.kind === "bayonet") {
      if (lift === undefined) {
        fail(`${j.kind} joint "${j.id}" requires a non-zero lift (mm).`);
      }
    }
    if (j.kind === "screw") {
      if (pitch_per_rev !== undefined && lift !== undefined) {
        fail(`Screw joint "${j.id}" cannot set both pitch_per_rev and lift; specify one.`);
      }
      if (pitch_per_rev === undefined && lift === undefined) {
        fail(`Screw joint "${j.id}" requires non-zero pitch_per_rev (mm/rev) or lift (mm).`);
      }
      if (pitch_per_rev !== undefined) {
        const axialTravel = Math.abs((span / 360) * pitch_per_rev);
        const maxAxial = Math.max(maxEnvelopeSpan * 2, 50);
        if (axialTravel > maxAxial) {
          fail(`Screw joint "${j.id}" axial travel (${axialTravel.toFixed(1)} mm) exceeds safe envelope limit (${maxAxial} mm).`);
        }
      }
    }

    let freq_hz;
    if (j.freq_hz !== undefined && j.freq_hz !== null) {
      if (!finite(j.freq_hz, 0.05, 20)) {
        fail(`Oscillate joint "${j.id}" freq_hz must be between 0.05 and 20 Hz.`);
      }
      freq_hz = j.freq_hz;
    }

    let step_deg;
    if (j.step_deg !== undefined && j.step_deg !== null) {
      if (profile !== "ratchet_step") {
        fail(`step_deg on "${j.id}" is only valid with motion_profile = "ratchet_step".`);
      }
      if (!finite(j.step_deg, 1, Math.min(180, span))) {
        fail(`Joint "${j.id}" step_deg must be between 1 and ${Math.min(180, span)} degrees.`);
      }
      step_deg = j.step_deg;
    } else if (profile === "ratchet_step") {
      fail(`Joint "${j.id}" with motion_profile = "ratchet_step" requires step_deg.`);
    }

    let initial;
    if (j.initial !== undefined && j.initial !== null) {
      if (!finite(j.initial, lo, hi)) {
        fail(`Joint "${j.id}" initial (${j.initial}) must lie inside range [${lo}, ${hi}].`);
      }
      initial = j.initial;
    }

    let duration_s;
    if (j.duration_s !== undefined && j.duration_s !== null) {
      if (!finite(j.duration_s, 0.25, 30)) {
        fail(`Joint "${j.id}" duration_s must be between 0.25 and 30 seconds.`);
      }
      duration_s = j.duration_s;
    }

    let parent_joint;
    if (j.parent_joint !== undefined && j.parent_joint !== null) {
      if (typeof j.parent_joint !== "string" || !JOINT_KEY_RE.test(j.parent_joint)) {
        fail(`Joint "${j.id}" has invalid parent_joint.`);
      }
      if (j.parent_joint === j.id) {
        fail(`Joint "${j.id}" cannot be its own parent_joint.`);
      }
      parent_joint = j.parent_joint;
    }

    let obstacles;
    if (j.obstacles !== undefined && j.obstacles !== null) {
      if (!Array.isArray(j.obstacles) || j.obstacles.length > 32) {
        fail(`Joint "${j.id}" obstacles must be an array of part IDs.`);
      }
      obstacles = [];
      for (const oid of j.obstacles) {
        if (typeof oid !== "string" || !hasPart(oid)) {
          fail(`Joint "${j.id}" obstacle references unknown part "${oid}".`);
        }
        if (!obstacles.includes(oid)) obstacles.push(oid);
      }
    }

    let driven_by;
    if (j.driven_by !== undefined && j.driven_by !== null) {
      const db = j.driven_by;
      if (typeof db !== "object" || Array.isArray(db)) {
        fail(`Joint "${j.id}" driven_by must be an object.`);
      }
      for (const k of Object.keys(db)) {
        if (!ALLOWED_DRIVEN_KEYS.has(k)) {
          fail(`Unsupported driven_by field "${k}" on "${j.id}".`);
        }
      }
      if (typeof db.driver !== "string" || !JOINT_KEY_RE.test(db.driver) || db.driver === j.id) {
        fail(`Joint "${j.id}" driven_by.driver must reference another joint.`);
      }
      const mode = db.mode ?? "gear";
      if (!DRIVEN_MODES.includes(mode)) {
        fail(`Joint "${j.id}" driven_by.mode "${mode}" must be one of: ${DRIVEN_MODES.join(", ")}.`);
      }
      const ratio = db.ratio ?? 1;
      if (!finite(ratio, -1000, 1000) || Math.abs(ratio) < 1e-6) {
        fail(`Joint "${j.id}" driven_by.ratio must be a finite non-zero number.`);
      }
      if (db.gate_joint !== undefined && db.gate_joint !== null) {
        if (typeof db.gate_joint !== "string" || !JOINT_KEY_RE.test(db.gate_joint) || db.gate_joint === j.id) {
          fail(`Joint "${j.id}" driven_by.gate_joint must reference another joint.`);
        }
      }
      if (db.gate_min !== undefined && db.gate_min !== null && !finite(db.gate_min, -20000, 20000)) {
        fail(`Joint "${j.id}" driven_by.gate_min must be a finite number.`);
      }
      driven_by = {
        driver: db.driver,
        ratio,
        ...(db.mode ? { mode } : {}),
        ...(db.gate_joint ? { gate_joint: db.gate_joint } : {}),
        ...(db.gate_min !== undefined && db.gate_min !== null ? { gate_min: db.gate_min } : {}),
      };
    }

    const entry = {
      id: j.id,
      kind: j.kind,
      parts: partList,
      axis: j.axis,
      pivot: j.pivot,
      range: [lo, hi],
      ...(profile ? { motion_profile: profile } : {}),
      ...(parent_joint ? { parent_joint } : {}),
      ...(lift !== undefined ? { lift } : {}),
      ...(pitch_per_rev !== undefined ? { pitch_per_rev } : {}),
      ...(freq_hz !== undefined ? { freq_hz } : {}),
      ...(step_deg !== undefined ? { step_deg } : {}),
      ...(initial !== undefined ? { initial } : {}),
      ...(duration_s !== undefined ? { duration_s } : {}),
      ...(obstacles?.length ? { obstacles } : {}),
      ...(driven_by ? { driven_by } : {}),
    };
    byId.set(entry.id, entry);
    normalized.push(entry);
  }

  // Second pass: validate parent_joint references, acyclic hierarchy, driven_by DAG,
  // non-ancestor part ownership conflicts, and obstacle exclusions.
  const isAncestor = (candidateAncestor, childId) => {
    let cur = byId.get(childId)?.parent_joint;
    const seen = new Set([childId]);
    while (cur) {
      if (cur === candidateAncestor) return true;
      if (seen.has(cur)) return false;
      seen.add(cur);
      cur = byId.get(cur)?.parent_joint;
    }
    return false;
  };

  for (const j of normalized) {
    if (j.parent_joint) {
      if (!byId.has(j.parent_joint)) {
        fail(`Joint "${j.id}" references unknown parent_joint "${j.parent_joint}".`);
      }
      const seen = new Set([j.id]);
      let cur = j.parent_joint;
      while (cur) {
        if (seen.has(cur)) {
          fail(`Cyclic parent_joint chain involving "${j.id}" and "${cur}".`);
        }
        seen.add(cur);
        cur = byId.get(cur)?.parent_joint;
      }
    }
    if (j.driven_by) {
      if (!byId.has(j.driven_by.driver)) {
        fail(`Joint "${j.id}" driven_by references unknown driver "${j.driven_by.driver}".`);
      }
      const seen = new Set([j.id]);
      let cur = j.driven_by.driver;
      while (cur) {
        if (seen.has(cur)) {
          fail(`Cyclic driven_by coupling involving "${j.id}" and "${cur}".`);
        }
        seen.add(cur);
        cur = byId.get(cur)?.driven_by?.driver;
      }
      if (j.driven_by.gate_joint) {
        const gate = byId.get(j.driven_by.gate_joint);
        if (!gate) {
          fail(`Joint "${j.id}" driven_by.gate_joint references unknown joint "${j.driven_by.gate_joint}".`);
        }
        if (j.driven_by.gate_min !== undefined) {
          const [gLo, gHi] = gate.range;
          if (j.driven_by.gate_min < gLo || j.driven_by.gate_min > gHi) {
            fail(`Joint "${j.id}" driven_by.gate_min (${j.driven_by.gate_min}) must lie within gate "${gate.id}" range [${gLo}, ${gHi}].`);
          }
        }
      }
    }
  }

  // Enforce ownership: no part may belong to two joints unless one is an ancestor of the other.
  const ownersByPart = new Map();
  for (const j of normalized) {
    for (const pid of j.parts) {
      const prior = ownersByPart.get(pid) || [];
      for (const otherId of prior) {
        if (!isAncestor(otherId, j.id) && !isAncestor(j.id, otherId)) {
          fail(`Part "${pid}" cannot belong to unrelated joints "${otherId}" and "${j.id}". Use parent_joint for stacked motion.`);
        }
      }
      prior.push(j.id);
      ownersByPart.set(pid, prior);
    }
  }

  // Obstacles must not include any part moved by the joint itself or its descendants.
  for (const j of normalized) {
    if (!j.obstacles?.length) continue;
    const carried = new Set(j.parts);
    for (const other of normalized) {
      if (isAncestor(j.id, other.id)) {
        for (const pid of other.parts) carried.add(pid);
      }
    }
    for (const oid of j.obstacles) {
      if (carried.has(oid)) {
        fail(`Joint "${j.id}" cannot list its own moving or carried part "${oid}" in obstacles.`);
      }
    }
  }

  return normalized;
}

const KEYWORD_SUGGESTIONS = [
  ["screw", /\b(screw|thread\w*|jar|bottle\s*cap|lid\s*twist|unscrew|bolt|corkscrew|viss\w*|bocal)\b/i],
  ["bayonet", /\b(bayonet|twist[- ]?lock|quarter[- ]?turn|lens\s*mount|baïonnette)\b/i],
  ["pop_pivot", /\b(pop[- ]?(?:up|out|pivot)|flush\s*(?:lid|hatch|flap|handle)|recessed\s*lid)\b/i],
  ["oscillate", /\b(oscillat\w*|swivel\s*back|pendulum|balance\s*wheel|metronome|sweep\s*(?:head|neck)|desk\s*fan|table\s*fan)\b/i],
  ["spin", /\b(spin\w*|rotat\w*|fan\b|blade\w*|propeller|rotor|wheel|dial|knob|turntable|reel|turret|bezel|spinner)\b/i],
  ["slide", /\b(slid\w*|drawer|tray|piston|telescop\w*|rail|track|push\s*button|plunger|shutter|tiroir|couliss\w*)\b/i],
  ["hinge", /\b(hinge\w*|fold\w*|flip|swing|door|lid|arm|lamp|elbow|clamshell|lever|tilt|charnière|pliable|articulat\w*)\b/i],
];

/**
 * Host-owned motion context for agentTools.context() — analogous to materialContext().
 * Suggests candidate native joint kinds strictly as guidance without enforcing guesses.
 */
export function motionContext(request = {}) {
  const scope = request?.scope || {};
  const text = [request?.idea, request?.brief?.split("Requested detail")[0], scope.movingParts, request?.changes]
    .filter(Boolean)
    .join(" ")
    .slice(0, 4000);
  const explicitFixed = scope.motion === "fixed";
  const suggestedKinds = explicitFixed
    ? []
    : KEYWORD_SUGGESTIONS.filter(([, re]) => re.test(text)).map(([kind]) => kind);
  const requested = !explicitFixed && (scope.motion === "movable" || suggestedKinds.length > 0);
  const picks = suggestedKinds.length ? suggestedKinds.slice(0, 3) : requested ? ["hinge", "slide", "spin"] : [];

  return {
    requested,
    kinds: MOTION_KINDS,
    profiles: MOTION_PROFILES,
    suggestedKinds,
    rules: [
      "Keep at least one stationary base part grounded at y = 0.",
      "Choose the physical joint kind that matches the mechanism: hinge (swing/arm/lid), slide (drawer/button/tray), spin (blades/wheels/dials), screw (threaded cap/leadscrew with pitch_per_rev), oscillate (harmonic sweep with freq_hz), pop_pivot (+Y lift then pivot), bayonet (axial insert along axis then twist-lock).",
      "Match motion_profile to physics: continuous for free-spinning rotors ([0, 360]), ratchet_step + step_deg for detented dials, momentary for spring-return pushers, flyback for quick-reset hands, ping_pong for open/close mechanisms.",
      "For multi-link chains (articulated lamp, oscillating desk fan), link child joints via parent_joint and assign each joint ONLY its direct parts; core and viewer carry descendant joints automatically.",
      "Only share a part ID between parent and child for intentional same-part 2-DOF controls (e.g. pull+spin crown).",
      "Ensure physical clearance across rest, mid-travel, and extreme states so bluedraft verify-geo passes.",
    ],
    examples: Object.fromEntries(picks.map((k) => [k, JOINT_CONTRACT[k].tomlExample])),
    ...(picks.length > 1 || /\b(lamp|arm|elbow|oscillat|fan|crown|multi[- ]?dof|articulat)\b/i.test(text)
      ? { nestedExample: NESTED_GUIDE.tomlExample }
      : {}),
  };
}

/**
 * On-demand motion reference for agentTools.query({ tool: "motion_guide", query }) — analogous to guideFor().
 */
export function motionGuide(topic = "overview") {
  const key = String(topic || "overview").trim().toLowerCase();
  if (key === "overview") {
    return {
      id: "overview",
      title: "BlueDraft native motion kinds and profiles",
      kinds: Object.fromEntries(
        MOTION_KINDS.map((k) => [
          k,
          {
            units: JOINT_CONTRACT[k].units,
            defaultProfile: JOINT_CONTRACT[k].defaultProfile ?? "harmonic",
            profiles: JOINT_CONTRACT[k].profiles,
            requiredFields: JOINT_CONTRACT[k].requiredFields,
            kinematics: JOINT_CONTRACT[k].kinematics,
          },
        ])
      ),
      profiles: PROFILE_GUIDES,
      nestedRules: NESTED_GUIDE.rules,
    };
  }
  if (key === "nested") return NESTED_GUIDE;
  if (Object.hasOwn(JOINT_CONTRACT, key)) {
    return { id: key, ...JOINT_CONTRACT[key] };
  }
  if (Object.hasOwn(PROFILE_GUIDES, key)) {
    return { id: key, ...PROFILE_GUIDES[key] };
  }
  throw Error(
    "Unknown motion guide topic. Available: overview, nested, " +
      MOTION_KINDS.join(", ") +
      ", " +
      MOTION_PROFILES.join(", ")
  );
}

// Shared lowering for both the shape planner and measured Sculta projects.
// Axes and angles are unitless. Distances bind to the editable scene scale
// where the engine accepts expressions. Scalar fields use its solved value.
export function jointLines(joints,scaleFactor,dim,partId=id=>id) {
  const json=JSON.stringify;
  const round=n=>Number(n.toFixed(6));
  const dims=arr=>json(arr.map(dim));
  const bp=[];
  for(const j of joints){
    const linearRange=j.kind==="slide";
    bp.push(
      '',
      '[[joints]]',
      'id = '+json(j.id),
      'kind = '+json(j.kind),
      'part_ids = '+json(j.parts.map(partId)),
      'pivot = '+dims(j.pivot),
      'axis = '+json(j.axis.map(round)),
      'range = '+(linearRange?dims(j.range):json(j.range.map(round)))
    );
    if(j.motion_profile)bp.push('motion_profile = '+json(j.motion_profile));
    if(j.parent_joint)bp.push('parent_joint = '+json(j.parent_joint));
    if(j.initial!==undefined)bp.push('initial = '+round(linearRange?j.initial*scaleFactor:j.initial));
    if(j.lift!==undefined)bp.push('lift = '+json(dim(j.lift)));
    if(j.pitch_per_rev!==undefined)bp.push('pitch_per_rev = '+round(j.pitch_per_rev*scaleFactor));
    if(j.freq_hz!==undefined)bp.push('freq_hz = '+round(j.freq_hz));
    if(j.step_deg!==undefined)bp.push('step_deg = '+round(j.step_deg));
    if(j.duration_s!==undefined)bp.push('duration_s = '+round(j.duration_s));
    if(j.obstacles?.length)bp.push('obstacles = '+json(j.obstacles.map(partId)));
    if(j.driven_by){
      const db=j.driven_by;
      const gateIsSlide=joints.find(x=>x.id===db.gate_joint)?.kind==="slide";
      const fields=['driver = '+json(db.driver),'ratio = '+round(db.ratio)];
      if(db.mode)fields.push('mode = '+json(db.mode));
      if(db.gate_joint)fields.push('gate_joint = '+json(db.gate_joint));
      if(db.gate_min!==undefined)fields.push('gate_min = '+round(gateIsSlide?db.gate_min*scaleFactor:db.gate_min));
      bp.push('driven_by = { '+fields.join(', ')+' }');
    }
  }
  return bp;
}
