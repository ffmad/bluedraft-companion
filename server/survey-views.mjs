// Choose the views before paying for dense depth. Only measured camera motion
// can justify a survey. The native classifier tests rotation on image tracks,
// independently of the estimated camera centers and the fitted scene.
const xyz = (p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
function camera(frame) {
  const { eye, target, up, inliers, pose_source, rgb_file } = frame;
  if (!rgb_file || !(inliers >= 6) || !["anchor", "keyframe_pnp", "frame_pnp"].includes(pose_source)) return;
  if (!xyz(eye) || !xyz(target) || !xyz(up)) return;
  const delta = target.map((x, i) => x - eye[i]);
  const norm = Math.hypot(...delta);
  if (norm <= 1e-9) return;
  const [x, y, z] = delta.map((v) => v / norm);
  if (Math.hypot(y * up[2] - z * up[1], z * up[0] - x * up[2], x * up[1] - y * up[0]) <= 1e-9) return;
  const error = Number.isFinite(frame.reproj_err_px) ? frame.reproj_err_px : 0.8;
  return { frame, eye, x, y, z, quality: inliers / (1 + error * error) };
}
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const angle = (a, b) =>
  (Math.acos(Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y + a.z * b.z))) * 180) / Math.PI;
const quantile = (xs, q) => xs[Math.floor(q * (xs.length - 1))];
const median = (xs) =>
  quantile(
    xs.sort((a, b) => a - b),
    0.5,
  );

export function selectSurveyKeyframes({ frames, intrinsics: k, points, metrics }) {
  const motion = metrics?.motion_evidence?.class;
  if (motion === "rotation_consistent") return { problem: "pan" };
  if (!k || !(k.width >= 8 && k.height >= 8 && k.fx > 0 && k.fy > 0)) return { problem: "video" };
  // Match the surface builder's aggregate pixel budget at higher resolutions.
  const cap = Math.min(12, Math.floor(6_400_000 / (k.width * k.height)));
  if (cap < 2) return { problem: "video" };
  const candidates = frames
    .map(camera)
    .filter(Boolean)
    .sort((a, b) => a.frame.frame_index - b.frame.frame_index);
  const typical = median(candidates.map(({ frame }) => frame.inliers));
  const threshold = typical >= 60 ? Math.max(12, Math.floor(0.25 * typical)) : 6;
  const strong = candidates.filter((c) => c.frame.inliers >= threshold);
  const poses = strong.length >= Math.min(cap, 4) ? strong : candidates;
  const n = poses.length;
  if (n < 2) return { selected: poses.map((c) => c.frame) };

  const center = [0, 1, 2].map((i) => poses.reduce((sum, p) => sum + p.eye[i], 0) / n);
  const radii = [];
  const stride = Math.max(1, Math.floor(points.length / 4000));
  for (let i = 0; i < points.length; i += stride) {
    const radius = distance(points[i], center);
    if (Number.isFinite(radius) && radius > 0.05) radii.push(radius);
  }
  const depth = Math.max(0.25, median(radii) || 1.5);
  const span = Math.max(...poses.map((a) => Math.max(...poses.map((b) => distance(a.eye, b.eye)))));
  if (span / depth < 0.035) return { problem: "pan" };
  // Legacy solvers can invent an arc when the camera just rotates. Avoid
  // overruling direct evidence of depth variation with this weaker proxy.
  if (motion !== "depth_variation" && radii.length >= 100) {
    const turn = poses.slice(1).reduce((v, p, i) => v + angle(poses[i], p), 0);
    const spread = (q) => (quantile(radii, 1 - q) - quantile(radii, q)) / depth;
    if (turn >= 30 && spread(0.25) < 0.16 && spread(0.1) < 0.35) return { problem: "pan" };
  }
  if (n <= cap) return { selected: poses.map((c) => c.frame) };

  // Divide the largest remaining view gap. Include excursions between the
  // endpoints so returning to the starting point doesn't erase a whole walk.
  const rotation = Math.max(8, Math.min(18, (0.16 * 360 * Math.atan(k.width / (2 * k.fx))) / Math.PI));
  const translation = Math.max(0.06, 0.11 * depth);
  const quality = Math.max(1, median(poses.map((c) => c.quality)));
  const costs = new Float64Array(n * n);
  const gaps = new Float64Array(n * n);
  function step(i, j) {
    const a = poses[i],
      b = poses[j];
    return (costs[i * n + j] ||= Math.hypot(angle(a, b) / rotation, distance(a.eye, b.eye) / translation));
  }
  function gap(i, j) {
    if (gaps[i * n + j]) return gaps[i * n + j];
    let max = step(i, j);
    for (let m = i + 1; m < j; m++) max = Math.max(max, Math.min(step(i, m), step(m, j)));
    return (gaps[i * n + j] = max);
  }
  const selected = [0, n - 1];
  while (selected.length < cap) {
    let split = -1,
      largest = -1;
    for (let i = 1; i < selected.length; i++) {
      const a = selected[i - 1],
        b = selected[i];
      if (b - a > 1 && gap(a, b) > largest) {
        largest = gap(a, b);
        split = i;
      }
    }
    if (split < 0) break;
    const a = selected[split - 1],
      b = selected[split];
    // A midpoint can fall on the return leg, hiding the view at the
    // turn. Resolve a real excursion before subdividing either leg.
    if (gap(a, b) > step(a, b)) {
      let turn = a + 1;
      for (let m = a + 1; m < b; m++) {
        if (Math.min(step(a, m), step(m, b)) === gap(a, b)) {
          turn = m;
          break;
        }
      }
      selected.splice(split, 0, turn);
      continue;
    }
    let best = a + 1,
      min = Infinity;
    for (let m = a + 1; m < b; m++) {
      const cost = Math.max(gap(a, m), gap(m, b)) - 0.04 * Math.min(1.5, poses[m].quality / quality);
      if (cost < min) {
        best = m;
        min = cost;
      }
    }
    selected.splice(split, 0, best);
  }
  return { selected: selected.map((i) => poses[i].frame) };
}
