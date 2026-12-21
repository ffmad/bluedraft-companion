// Shared display logic. The solver predicts dimensions. Only a separate native
// geometry report can supply measurements. A saved report alone is historical.
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const kinds = new Set(["seat_face", "peg_socket"]);
const isPair = ids => Array.isArray(ids) && ids.length === 2 && ids[0] !== ids[1] &&
  ids.every(id => typeof id === "string" && id.length > 0);

function valid(row, authority) {
  if (!row || !kinds.has(row.kind)) return false;
  const expected = authority === "solver_prediction" ? "analytic_plus_parametric_sweep" :
    row.kind === "peg_socket" ? "continuous_swept_and_bore_sampled" : "continuous_swept_and_projected_union";
  const evidence = row.authority === authority && row.coverage === expected;
  const refused = row.passed === false && row.authority === "unsupported_unknown";
  return (evidence || refused) &&
    typeof row.id === "string" && row.id.length > 0 &&
    Number.isSafeInteger(row.constraint_index) && row.constraint_index >= 0 &&
    isPair(row.receiver_ids) && typeof row.passed === "boolean" &&
    Array.isArray(row.failure_codes) && row.failure_codes.every(c => typeof c === "string") &&
    row.passed === (row.failure_codes.length === 0) &&
    typeof row.coverage === "string" && row.coverage.length > 0 &&
    (!row.passed || (!row.travel_witness?.blocked && !row.travel_witness?.unresolved));
}

function completeMeasurement(p,m) {
  if (!m.passed) return true;
  const travel = m.travel_witness;
  if (travel?.blocked !== false || travel.unresolved !== false ||
      travel.method !== "continuous_swept_collision_and_containment" ||
      !Number.isFinite(m.f32_uncertainty_mm) || m.f32_uncertainty_mm < 0) return false;
  const thresholds = p.kind === "seat_face" ? ["min_contact_ratio","min_gap_mm","max_gap_mm"] :
    ["min_radial_clearance_mm","max_radial_clearance_mm","min_insertion_depth_mm"];
  const values = p.kind === "seat_face" ? ["contact_ratio","min_local_gap_mm","max_land_gap_mm"] :
    ["measured_radial_clearance_min_mm","measured_radial_clearance_max_mm","measured_axial_engagement_mm","bore_angular_coverage_ratio"];
  if (!thresholds.every(k => Number.isFinite(p.limits?.[k]) && p.limits[k] === m.limits?.[k]) ||
      !values.every(k => Number.isFinite(m.measurements?.[k]))) return false;

  // Recheck the reported extrema, even for a saved report marked as passing.
  // Older solvers could check just the two ends of a widened bore.
  const {measurements:x, limits:l, f32_uncertainty_mm:eps} = m;
  const within = (min, max, low, high) =>
    low <= high && min <= max && min >= low - eps && max <= high + eps;
  if (p.kind === "seat_face") {
    return l.min_contact_ratio > 0 && x.contact_ratio >= l.min_contact_ratio &&
      x.contact_ratio <= 1 + Number.EPSILON &&
      within(x.min_local_gap_mm, x.max_land_gap_mm, l.min_gap_mm, l.max_gap_mm);
  }
  return x.bore_angular_coverage_ratio >= 0.75 && x.bore_angular_coverage_ratio <= 1 &&
    x.sealed_slices === 0 && l.min_insertion_depth_mm > 0 &&
    x.measured_axial_engagement_mm >= l.min_insertion_depth_mm - eps &&
    within(x.measured_radial_clearance_min_mm, x.measured_radial_clearance_max_mm,
      l.min_radial_clearance_mm, l.max_radial_clearance_mm);
}

function samePair(p, m) {
  return p.id === m.id && p.kind === m.kind && p.constraint_index === m.constraint_index &&
    p.receiver_ids.every((v,i) => v === m.receiver_ids[i]) && completeMeasurement(p,m) &&
    (p.fit_class === "press" ? m.claim_scope === "dimensional_interference_only"
                            : m.claim_scope !== "dimensional_interference_only");
}

export function mateRows(bp, geo, modelHash) {
  const predictions = bp?.mates;
  const measured = geo?.mate_checks;
  if (!(predictions?.length || measured?.length) &&
      Array.isArray(predictions ?? []) && Array.isArray(measured ?? [])) return [];
  const unavailable = [{state:"unverified", id:"", pair:[], errors:[]}];
  if (!Array.isArray(predictions) || !predictions.length) return unavailable;
  const ids = new Set();
  for (const p of predictions) {
    if (!valid(p, "solver_prediction") || ids.has(p.id) ||
        p.fit_class === "press" && p.claim_scope !== "dimensional_interference_only") return unavailable;
    ids.add(p.id);
  }
  const index = new Map();
  let bound = Array.isArray(measured) && measured.length === predictions.length &&
    typeof bp.spec_hash === "string" && !!bp.spec_hash && bp.spec_hash === geo.spec_hash &&
    digest(geo.glb_sha256) && (!modelHash || geo.glb_sha256 === modelHash);
  if (bound) for (const m of measured) {
    if (!valid(m, "verified_mesh") || index.has(m.id) ||
        m.spec_hash !== bp.spec_hash || m.glb_sha256 !== geo.glb_sha256) { bound = false; break; }
    index.set(m.id, m);
  }
  // Never merge a partial set, even if the first few pairs match.
  bound &&= predictions.every(p => index.has(p.id) && samePair(p,index.get(p.id)));
  return predictions.map(p => {
    const mesh = bound ? index.get(p.id) : undefined;
    const state = !p.passed || mesh?.passed === false ? "failed" :
      !mesh ? (geo ? "unverified" : "prediction") : modelHash ? "measured" : "recorded";
    return {state, id:p.id, pair:p.receiver_ids, prediction:p, mesh,
      errors:[...new Set([...p.failure_codes, ...(mesh?.failure_codes || [])])]};
  });
}
