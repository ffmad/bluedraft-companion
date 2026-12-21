// Two estimates share one set of visual features. Agreement can expose
// a poor fit, but it is not a second angle or independent confirmation.
import { cell } from "@bluedraft/brain/component-fit.mjs";
export function compareOutlines(lesson, current, input, point) {
  if (!current) return { mode: "project", reason: "missing_control" };
  if (!lesson?.available) {
    const reason = lesson?.reason ?? "insufficient_sources";
    return { mode: ["insufficient_sources", "unfamiliar"].includes(reason) ? "photo" : "project", reason };
  }
  const { roles, scores, width: w, height: h } = lesson;
  const { scores: now } = current;
  const n = w * h,
    c = roles.length;
  const local = new Uint32Array(c);
  let both = 0,
    union = 0;
  for (let i = 0; i < n; i++) {
    const agrees = now[2 * i] < 0.5;
    const k = cell(lesson, i);
    if (agrees || k) union++;
    if (k && agrees) both++;
    if (k === 0 || k === 255) continue;
    if (agrees) local[k]++;
  }
  const agreement = both / Math.max(1, union);
  // Nested depth edges on one image cannot establish which surface
  // the user wants. Keep the disagreement visible without picking the
  // larger subject just because it has a strong outer depth step.
  const inside =
    point &&
    Math.floor(((point[0] + 0.5) * w) / input.raster.width) +
      Math.floor(((point[1] + 0.5) * h) / input.raster.height) * w;
  if (point && scores[inside * c] >= 0.5 && now[inside * 2] < 0.5)
    return { mode: "photo", reason: "missed_point", agreement };
  // Keep the geometry built from a usable project mask. A simple average
  // erases small, off-centre subjects when background clutter is dominant.
  return {
    mode: "project",
    agreement,
    local,
    reason: agreement >= 0.5 ? "compatible" : "outline_disagreement",
  };
}
export function checkedGrid(lesson, check) {
  const roleEvidence = lesson.roleEvidence.map((r, i) => {
    if (r.status !== "inferred") return r;
    if (!check.local || check.local[i] * 2 < r.cells || check.agreement < 0.5)
      return { ...r, status: "check_subject" };
    return r;
  });
  return { ...lesson, roleEvidence };
}
