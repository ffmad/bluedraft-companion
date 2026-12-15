// Dimensionless observations about a single projection. These describe
// visible contours only. Missing segmentation is a reason to ask for a
// cleaner view, never evidence that an opening or support does not exist.
const side = 96,
  count = side * side;
const at = (x, y) => x + y * side;
const number = (value) => Math.round(value * 1e4) / 1e4;
const clamp = (n) => Math.max(0, Math.min(1, n));

function median(values) {
  values.sort((a, b) => a - b);
  return values[values.length >> 1];
}

function perimeter(n) {
  const points = [];
  for (let i = 0; i < n; i++) {
    points.push(i, (n - 1) * n + i);
    if (i > 0 && i < n - 1) points.push(n * i, n * i + n - 1);
  }
  return points;
}
const border = perimeter(side);
const detailSide = 256;
const detailBorder = perimeter(detailSide);

// On a single coloured backdrop, diffuse folds and cast shadows change
// intensity more than chromaticity. Fit a bounded colour ray to the border.
// Require broad agreement before using it. For neutral and dark surrounds
// retain the measured colour distance, since the direction is ill-defined.
function chromaticBackground(rgb, color, border) {
  const count = rgb.length / 3;
  const hi = Math.max(...color);
  if (hi < 56 || hi - Math.min(...color) < hi * 0.24) return null;
  // The four sides sample different illuminations. Keep only frequently
  // repeated border colours close to the dominant hue. Reject arbitrary
  // scenery instead of learning it as a background.
  const bins = new Map();
  for (const p of border) {
    const r = rgb[3 * p],
      g = rgb[3 * p + 1],
      b = rgb[3 * p + 2];
    const k = (r >> 4) * 256 + (g >> 4) * 16 + (b >> 4);
    const bin = bins.get(k) || [0, 0, 0, 0];
    bin[0] += r;
    bin[1] += g;
    bin[2] += b;
    bin[3]++;
    bins.set(k, bin);
  }
  const palette = [];
  const mean = (color[0] + color[1] + color[2]) / 3;
  const axis = color.map((x) => x - mean);
  const length = Math.hypot(...axis);
  for (const [r, g, b, size] of bins.values()) {
    if (size < 5) continue;
    const avg = (r + g + b) / 3;
    const sat = Math.hypot(r - avg, g - avg, b - avg);
    if (sat < 0.24 * length * size || r * axis[0] + g * axis[1] + b * axis[2] < 0.95 * length * sat) continue;
    palette.push([r / size, g / size, b / size, (size * size) / (r * r + g * g + b * b)]);
  }
  if (!palette.length) return null;
  const diff = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const r = rgb[3 * i],
      g = rgb[3 * i + 1],
      b = rgb[3 * i + 2];
    let best = Infinity;
    for (let j = 0; j < palette.length; j++) {
      const c = palette[j];
      const factor = Math.max(0.64, Math.min(1.36, (r * c[0] + g * c[1] + b * c[2]) * c[3]));
      const d = (r - factor * c[0]) ** 2 + (g - factor * c[1]) ** 2 + (b - factor * c[2]) ** 2;
      if (d < best) best = d;
    }
    diff[i] = Math.min(255, Math.round(Math.sqrt(best)));
  }
  const spread = median(border.map((i) => diff[i]));
  const threshold = Math.min(24, Math.max(14, spread * 3 + 5));
  const supported = border.filter((i) => diff[i] <= threshold).length / border.length;
  return supported >= 0.86 ? { diff, threshold, supported } : null;
}

function background(rgb, edges = border) {
  const count = rgb.length / 3;
  const bins = new Map();
  for (const i of edges) {
    const key = ((rgb[i * 3] >> 5) << 6) | ((rgb[i * 3 + 1] >> 5) << 3) | (rgb[i * 3 + 2] >> 5);
    const bin = bins.get(key) || [];
    bin.push(i);
    bins.set(key, bin);
  }
  const cluster = [...bins.values()].sort((a, b) => b.length - a.length)[0];
  const color = [0, 1, 2].map((c) => median(cluster.map((i) => rgb[i * 3 + c])));
  const ray = chromaticBackground(rgb, color, edges);
  if (ray) return ray;
  const diff = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    let d = 0;
    for (let c = 0; c < 3; c++) d += (rgb[i * 3 + c] - color[c]) ** 2;
    diff[i] = Math.round(Math.sqrt(d / 3));
  }
  const mad = median(edges.map((i) => diff[i]));
  const threshold = Math.min(32, Math.max(13, mad * 3 + 6));
  return { diff, threshold, supported: edges.filter((i) => diff[i] <= threshold).length / edges.length };
}

function components(binary, target, diagonal = false, side = 96) {
  const count = binary.length;
  const labels = new Uint16Array(count),
    queue = new Uint16Array(count);
  const regions = [];
  for (let seed = 0; seed < count; seed++) {
    if (binary[seed] !== target || labels[seed]) continue;
    const label = regions.length + 1;
    labels[seed] = label;
    queue[0] = seed;
    let size = 1,
      edge = 0,
      left = side,
      top = side,
      right = 0,
      bottom = 0,
      xSum = 0,
      ySum = 0;
    for (let i = 0; i < size; i++) {
      const p = queue[i],
        x = p % side,
        y = (p / side) | 0;
      if (!x || x === side - 1 || !y || y === side - 1) edge++;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      xSum += x;
      ySum += y;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if ((!diagonal && dx && dy) || x + dx < 0 || x + dx >= side || y + dy < 0 || y + dy >= side)
            continue;
          const next = p + dx + side * dy;
          if (binary[next] !== target || labels[next]) continue;
          labels[next] = label;
          queue[size++] = next;
        }
    }
    regions.push({ label, edge, size, left, right, top, bottom, cx: xSum / size, cy: ySum / size });
  }
  return { labels, regions: regions.sort((a, b) => b.size - a.size) };
}

// The segmentation threshold tolerates blur around edges. Test the actual
// connected pixels again against the tighter background distribution.
// A dark decal can otherwise make a remarkably convincing side opening.
function segment(diff, threshold, strict = null) {
  const raw = Uint8Array.from(diff, (d) => Number(d > threshold));
  const { labels, regions } = components(raw, 1, true);
  const main = regions[0];
  if (!main || main.size < count * 0.035) return null;
  const mask = Uint8Array.from(labels, (l) => Number(l === main.label));
  const w = main.right - main.left + 1,
    h = main.bottom - main.top + 1;
  const other = regions.slice(1).reduce((sum, c) => sum + (c.size > 10 ? c.size : 0), 0);
  const negative = components(mask, 0);
  const holes = negative.regions.filter(
    (c) =>
      !c.edge &&
      c.size >= Math.max(16, w * h * 0.008) &&
      c.right - c.left >= 4 &&
      c.bottom - c.top >= 4 &&
      c.size / ((c.right - c.left + 1) * (c.bottom - c.top + 1)) >= 0.44,
  );
  if (strict !== null && holes[0]) {
    const hole = holes[0];
    let matches = 0;
    for (let y = hole.top; y <= hole.bottom; y++)
      for (let x = hole.left; x <= hole.right; x++) {
        const i = at(x, y);
        if (negative.labels[i] === hole.label && diff[i] <= strict) matches++;
      }
    hole.backdropFraction = number(matches / hole.size);
  }
  return { mask, main, holes, w, h, other };
}

function profile(mask, rect, vertical = true, spans) {
  const { left, right, top, bottom } = rect;
  const length = vertical ? bottom - top + 1 : right - left + 1;
  const width = vertical ? right - left + 1 : bottom - top + 1;
  const out = [];
  for (let band = 0; band < 10; band++) {
    const widths = [],
      samples = [];
    for (
      let j = Math.floor(((band + 0.12) * length) / 10);
      j < Math.ceil(((band + 0.88) * length) / 10);
      j++
    ) {
      let first = width,
        last = -1;
      for (let i = 0; i < width; i++) {
        const p = vertical ? at(left + i, top + j) : at(left + j, top + i);
        if (mask[p]) {
          first = Math.min(first, i);
          last = i;
        }
      }
      widths.push(Math.max(0, last - first + 1) / width);
      if (spans) samples.push({ first, last, row: j });
    }
    const mid = median(widths);
    out.push(number(mid));
    // Show a real scanline corresponding to the median. Never invent a
    // centered silhouette from a width. Crossings include interior holes.
    if (spans) {
      const sample = samples.find((r) => (r.last - r.first + 1) / width === mid);
      spans.push(
        sample && mid
          ? [
              (left + sample.first) / side,
              (left + sample.last + 1) / side,
              (top + sample.row + 0.5) / side,
            ].map(number)
          : null,
      );
    }
  }
  return out;
}

// Largest clear rectangle under an elevated part of the silhouette
// between two lower regions. Measured only in image coordinates. The
// projected contact line carries no assertion about load or attachment.
function footSpace({ mask, main, w, h }) {
  if (main.bottom === side - 1 || w < 20 || h < 16) return null;
  const gaps = [];
  for (let x = main.left; x <= main.right; x++) {
    let y = main.bottom;
    while (y >= main.top && !mask[at(x, y)]) y--;
    gaps.push(main.bottom - y);
  }
  // Median rejects isolated protrusions without assuming symmetry.
  const profile = gaps.map((g, i) => (i === 0 || i === w - 1 ? g : median(gaps.slice(i - 1, i + 2))));
  const ground = Math.max(1, Math.round(0.08 * h));
  const first = profile.findIndex((g) => g <= ground),
    last = profile.findLastIndex((g) => g <= ground);
  if (first < 0) return null;
  let best = 0,
    box = null,
    clearance = 0,
    span = 0;
  for (let i = first + 1; i < last; i++) {
    let height = h;
    for (let j = i; j < last; j++) {
      height = Math.min(height, profile[j]);
      if (height <= ground) break;
      const width = j - i + 1;
      if (width < Math.max(3, w * 0.07) || width * height <= best) continue;
      best = width * height;
      span = width / w;
      clearance = height / h;
      box = [(main.left + i) / side, (main.bottom + 1 - height) / side, width / side, height / side].map(
        number,
      );
    }
  }
  return {
    box,
    span: number(span),
    clearance: number(clearance),
    area: number(best / (w * h)),
    baseWidth: number((last - first + 1) / w),
    contact: number(profile.filter((d) => d <= ground).length / w),
  };
}

function stableFoot(shape, check) {
  const a = footSpace(shape),
    b = footSpace(check);
  if (!a || !b || Math.abs(a.clearance - b.clearance) > 0.12 || Math.abs(a.area - b.area) > 0.06) return null;
  return a;
}

export function observeOutline(rgb, width, height, onRegion) {
  const unseen = (reason) => ({ version: 1, usable: false, reason });
  if (rgb?.length !== count * 3 || !(width > 0 && height > 0)) return unseen("unavailable");
  const { diff, threshold, supported } = background(rgb);
  if (supported < 0.63) return unseen("clutter");
  const strict = Math.round(threshold * 0.4);
  let shape = segment(diff, threshold, strict);
  let recovered = false;
  // A painted edge as dark as the backdrop can split the *inside* of
  // a connected subject. Recover only if lowering the threshold connects
  // the fragments inside the same tight outer bounds at two levels.
  if (shape && shape.other > shape.main.size * 0.19) {
    const sameEnvelope = (s) =>
      s &&
      ["left", "right", "top", "bottom"].every((k) => Math.abs(s.main[k] - shape.main[k]) <= 2) &&
      s.other < s.main.size * 0.05 &&
      s.main.size >= (shape.main.size + shape.other) * 0.95;
    const alt = segment(diff, Math.max(5, Math.round(0.6 * threshold)));
    const second = segment(diff, Math.max(7, Math.round(0.78 * threshold)), strict);
    if (sameEnvelope(alt) && sameEnvelope(second) && second.main.size >= alt.main.size * 0.88) {
      shape = second;
      recovered = true;
    }
  }
  const observation = describeOutline(
    shape,
    segment(diff, recovered ? Math.max(5, Math.round(0.6 * threshold)) : threshold + 8),
    width,
    height,
    recovered,
  );
  if (observation.usable && !observation.touchesEdge && onRegion) onRegion(shape.mask);
  return observation;
}

// User-selected positive and negative space in a *projection*. The mask
// comes from an explicit action on that photograph. It never supplies
// background agreement, physical thickness, or an unseen opening.
export function observeSelection(mask, width, height) {
  const invalid = (reason) => ({ version: 1, source: "reviewed", usable: false, reason });
  if (!(mask instanceof Uint8Array) || mask.length !== count || !(width > 0 && height > 0))
    return invalid("unavailable");
  const shape = segment(mask, 127);
  if (!shape) return invalid("too_small");
  if (shape.main.edge >= 2) return invalid("clipped");
  if (shape.other > shape.main.size * 0.035) return invalid("multiple_objects");
  const check = segment(mask, 171);
  return { ...describeOutline(shape, check, width, height, false), source: "reviewed" };
}

function describeOutline(shape, check, width, height, recovered) {
  const unseen = (reason) => ({ version: 1, usable: false, reason });
  if (!shape || Math.min(shape.w, shape.h) < 13) return unseen("low_contrast");
  const { mask, main, holes, w, h, other } = shape;
  // A tight crop can put the foot of a bottle on the final scanline.
  // Large border runs are unreliable, small contacts remain explicit.
  if (main.edge > (w + h) * 0.6 || main.size > count * 0.92) return unseen("clipped");
  if (other > main.size * 0.19) return unseen("multiple_objects");
  // Reject contours whose identity changes when the background threshold moves.
  if (
    !check ||
    !check.main.size ||
    check.main.size / main.size < 0.81 ||
    Math.abs(check.w - w) > w * 0.15 ||
    Math.abs(check.h - h) > h * 0.15
  )
    return unseen("unstable");
  const spans = [],
    rows = profile(mask, main, true, spans),
    columns = profile(mask, main, false);
  const scale = w * h,
    opening = holes[0];
  const consistent = opening
    ? check.holes.some(
        (c) =>
          Math.hypot((c.cx - opening.cx) / w, (c.cy - opening.cy) / h) < 0.07 &&
          c.size / opening.size >= 0.65 &&
          c.size / opening.size <= 1.75,
      )
    : !check.holes.length;
  const x = opening ? Math.abs((opening.cx - main.left + 0.5) / w - 0.5) * 2 : 0;
  const y = opening ? (opening.cy - main.top + 0.5) / h : 0;
  return {
    version: 1,
    usable: true,
    recovered,
    support: stableFoot(shape, check),
    touchesEdge: main.edge > 0,
    box: [main.left / side, main.top / side, w / side, h / side].map(number),
    aspect: number((w * width) / (h * height)),
    fill: number(main.size / scale),
    rows,
    columns,
    spans,
    openings: consistent
      ? {
          count: holes.length,
          backdropFraction: opening?.backdropFraction ?? null,
          box: opening
            ? [
                opening.left / side,
                opening.top / side,
                (opening.right - opening.left + 1) / side,
                (opening.bottom - opening.top + 1) / side,
              ].map(number)
            : null,
          area: number((opening?.size || 0) / scale),
          fromCenter: number(x),
          fromTop: number(y),
        }
      : null,
  };
}

export function contourVector(g, mode) {
  if (!g?.usable || g.version !== 1 || g.rows?.length !== 10 || g.columns?.length !== 10) return null;
  if (mode === "span") {
    const s = g.support;
    if (!s) return null;
    return [clamp(s.area / 0.12), clamp(s.clearance / 0.32), clamp(s.span / 0.6), s.contact, s.baseWidth];
  }
  const o = g.openings;
  if (mode === "cutout") {
    // This explicit predicate asks only about one photographed projection.
    // Do not silently substitute it for gap geometry when that is uncertain.
    if (!o || !Number.isSafeInteger(o.count) || o.count < 0) return null;
    if (g.source === "reviewed" && !o.confirmed) return null;
    if (o.count && !o.confirmed && g.source !== "proposal" && !(o.backdropFraction >= 0.5)) return null;
    return [Number(o.count > 0)];
  }
  if (mode === "opening") {
    // Presence, scale and relative position of a *visible* gap. Tiny
    // marks in a printed texture alone do not qualify as open geometry.
    if (!o) return null;
    return [
      clamp(o.area / 0.032),
      clamp(Math.sqrt(o.area) * 2.8),
      o.fromCenter,
      o.fromTop,
      clamp(o.count / 3),
      Number(o.count > 0),
    ];
  }
  const c = g.columns;
  // Absolute width alone confuses depth of a step with its presence.
  // Also describe how close each section gets to the outer envelope.
  // The smooth response saturates once a band is well inside the shape.
  const nearEdge = (x) => Math.exp(-(((1 - x) / 0.25) ** 2));
  // Keep handedness out of this comparison. Preserve the vertical axis.
  return [
    ...g.rows,
    ...c.slice(0, 5).map((x, i) => (x + c[9 - i]) * 0.5),
    g.fill,
    clamp(0.5 + 0.25 * Math.log2(g.aspect)),
    ...g.rows.slice(1).map((x, i) => clamp(0.5 + x - g.rows[i])),
    ...g.rows.map(nearEdge),
  ];
}

function statistics(examples) {
  return examples[0].map((_, i) => {
    const mean = examples.reduce((n, x) => n + x[i], 0) / examples.length;
    const sd = Math.sqrt(examples.reduce((n, x) => n + (x[i] - mean) ** 2, 0) / examples.length);
    return { mean, sd };
  });
}

// Contrastive diagonal metric. Give weight to dimensions that separate the
// reviewed groups and stay consistent inside each group. The same learned
// weights apply to every query until the reviewer changes an example.
export function learnContour(examples, mode) {
  const features = new Map();
  for (const ex of examples) {
    const f = contourVector(ex.geometry, mode);
    if (!f?.every(Number.isFinite)) return null;
    features.set(ex, f);
  }
  const group = (role) => examples.filter((ex) => ex.role === role).map((ex) => features.get(ex));
  const support = group("for"),
    counter = group("against");
  if (!support.length || !counter.length) return null;
  if (
    mode === "cutout" &&
    (support.some((x) => x[0] !== support[0][0]) ||
      counter.some((x) => x[0] !== counter[0][0]) ||
      counter[0][0] === support[0][0])
  )
    return null;
  const yes = statistics(support),
    no = statistics(counter);
  // Absent openings have neither a horizontal nor a vertical position.
  // The padding zeros in contourVector are never training data. Learn a
  // positional contrast only if both groups include a visible opening.
  const position = (i) => mode === "opening" && (i === 2 || i === 3);
  let locate = false;
  if (mode === "opening") {
    const a = support.filter((f) => f[5]);
    const b = counter.filter((f) => f[5]);
    if (a.length && b.length) {
      locate = true;
      const u = statistics(a),
        v = statistics(b);
      for (const i of [2, 3]) {
        yes[i] = u[i];
        no[i] = v[i];
      }
    }
  }
  const weights = yes.map(({ mean, sd }, i) => {
    if (position(i) && !locate) return 0;
    const contrast = Math.abs(mean - no[i].mean);
    // A hard negative should narrow the boundary without erasing the
    // useful contrast against earlier examples.
    return Math.max(0, contrast - 0.06) ** 2 / (1 + ((sd + no[i].sd) / 0.15) ** 2);
  });
  const total = weights.reduce((a, b) => a + b, 0);
  if (total < 0.01) return null;
  const bandwidth = mode === "outline" ? 0.25 : 0.27;
  const compare = (q, ex, account) => {
    const a = contourVector(q.geometry, mode),
      b = features.get(ex);
    if (!a || !b) return null;
    let d2 = weights.reduce((s, w, i) => {
      if (position(i) && (!locate || !a[5] || !b[5])) return s;
      const term = (w / total + 0.25 / weights.length) * (a[i] - b[i]) ** 2;
      account?.(i, term);
      return s + term;
    }, 0);
    // A single discriminative band does not explain a silhouette.
    // Require a compatible aspect and nearby profile too. Preserve
    // evidence against an over-generalization even for distant shapes.
    if (mode === "outline") {
      const ratio = Math.abs(Math.log2(q.geometry.aspect / ex.geometry.aspect));
      const aspectPenalty = (0.19 * ratio) ** 2;
      const errors = a.slice(0, 10).map((x, i) => Math.abs(x - b[i]));
      const peak = Math.max(...errors),
        profilePenalty = 0.3 * peak ** 2;
      d2 += aspectPenalty;
      d2 += profilePenalty;
      account?.(16, aspectPenalty);
      account?.(errors.indexOf(peak), profilePenalty);
    }
    return Math.exp(-d2 / (2 * bandwidth * bandwidth));
  };
  const contrast = yes
    .map((y, i) => ({
      dimension: i,
      weight: number(weights[i] / total),
      positive: number(y.mean),
      negative: number(no[i].mean),
    }))
    .sort((a, b) => b.weight - a.weight)
    .filter((x) => x.weight > 0.04)
    .slice(0, 3);
  // The two distances must describe the same input photograph. Never
  // attribute a comparison between different cameras to one local feature.
  const explain = (q, positive, negative) => {
    if (!positive || !negative || !q) return null;
    const deltas = Array(weights.length).fill(0);
    const coefficient = 1 / (2 * bandwidth * bandwidth);
    if (
      compare(q, positive, (i, v) => {
        deltas[i] -= v * coefficient;
      }) === null ||
      compare(q, negative, (i, v) => {
        deltas[i] += v * coefficient;
      }) === null
    )
      return null;
    return explainContour(mode, deltas, [q.geometry, positive.geometry, negative.geometry]);
  };
  return { compare, contrast, explain };
}

// Combine terms about the same visible measurement. Signed contributions
// sum to log(similarity_for / similarity_against), including the extra
// aspect and peak-width penalties. These are influences, not probabilities.
function explainContour(mode, deltas, shapes) {
  const groups = new Map();
  function include(index, kind, band, read, region) {
    const key = kind + "/" + band;
    let row = groups.get(key);
    if (!row) {
      const [input, positive, negative] = shapes.map((g) => ({
        value: number(read(g)),
        box: region?.(g) ?? null,
        aspect: number((g.aspect * g.box[3]) / g.box[2]),
      }));
      row = { kind, band, input, positive, negative, effect: 0 };
      groups.set(key, row);
    }
    row.effect += deltas[index];
  }
  if (mode === "cutout") {
    include(
      0,
      "visible_gap",
      null,
      (g) => Number(g.openings.count > 0),
      (g) => g.openings.box,
    );
  } else if (mode === "opening") {
    // Relative location has no independent meaning if a gap is absent.
    const allVisible = shapes.every((g) => g.openings.count > 0);
    const area = (g) => g.openings.area;
    const box = (g) => g.openings.box;
    const dimensions = [
      ["gap_area", area],
      ["gap_area", area],
      ["gap_offset", (g) => g.openings.fromCenter],
      ["gap_height", (g) => g.openings.fromTop],
      ["gap_count", (g) => g.openings.count],
      ["gap", area],
    ];
    for (let i = 0; i < dimensions.length; i++) {
      const [kind, read] = allVisible ? dimensions[i] : ["gap", area];
      include(i, kind, null, read, box);
    }
  } else if (mode === "span") {
    const dimensions = ["space", "rise", "run", "contact", "base"];
    const keys = ["area", "clearance", "span", "contact", "baseWidth"];
    for (let i = 0; i < 5; i++)
      include(
        i,
        dimensions[i],
        null,
        (g) => g.support[keys[i]],
        (g) => (i < 3 ? g.support.box : [g.box[0], g.box[1] + 0.92 * g.box[3], g.box[2], 0.08 * g.box[3]]),
      );
  } else {
    const stripe = (g, i) => {
      const [x, y, w, h] = g.box;
      const line = g.spans?.[i];
      return line ? [line[0], y + (h * i) / 10, line[1] - line[0], h / 10] : [x, y + (h * i) / 10, w, h / 10];
    };
    for (let i = 0; i < deltas.length; i++) {
      if (i < 10 || i >= 26) {
        const band = i < 10 ? i : i - 26;
        include(
          i,
          "width",
          band,
          (g) => g.rows[band],
          (g) => stripe(g, band),
        );
      } else if (i < 15) {
        const n = i - 10;
        include(i, "height", n, (g) => (g.columns[n] + g.columns[9 - n]) / 2);
      } else if (i === 15)
        include(
          i,
          "fill",
          null,
          (g) => g.fill,
          (g) => g.box,
        );
      else if (i === 16)
        include(
          i,
          "aspect",
          null,
          (g) => g.aspect,
          (g) => g.box,
        );
      else {
        const n = i - 16;
        include(
          i,
          "step",
          n,
          (g) => g.rows[n] - g.rows[n - 1],
          (g) => [g.box[0], g.box[1] + (g.box[3] * (n - 1)) / 10, g.box[2], g.box[3] * 0.2],
        );
      }
    }
  }
  return [...groups.values()].sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect));
}

// A good match on a local feature must not hide a proportion that lies
// outside the entire training set. Both signs contribute to the envelope.
// Work only on projected outlines. E.g. a base comparison intentionally
// tolerates completely different upper profiles.
export function unsupportedProfile(query, examples) {
  const g = query.geometry;
  if (!contourVector(g, "outline") || !g.box) return null;
  const peers = examples.filter(
    (e) =>
      !query.view || query.view === "unknown" || !e.view || e.view === "unknown" || e.view === query.view,
  );
  if (!["for", "against"].every((role) => peers.some((e) => e.role === role))) return null;
  if (!peers.every((e) => e.geometry?.box && contourVector(e.geometry, "outline"))) return null;
  // Clear the grid uncertainty at the coarsest scale as well as a fifth of
  // the enclosing width. This is an inspection threshold, not a confidence.
  const pixels = side * Math.min(g.box[2], ...peers.map((e) => e.geometry.box[2]));
  const minimum = Math.max(0.2, 3 / pixels);
  let peak = null;
  for (let i = 0; i < g.rows.length; i++) {
    const values = peers.map((e) => e.geometry.rows[i]);
    const lo = Math.min(...values),
      hi = Math.max(...values);
    const value = g.rows[i],
      gap = Math.max(0, lo - value, value - hi);
    if (gap >= minimum && (!peak || gap > peak.gap)) peak = { band: i, value, lo, hi, gap: number(gap) };
  }
  return peak;
}

// Trace the same foreground probabilities at several cut levels. A thin
// bridge can disappear and make a large enclosed area look open. Never
// patch the missing pixels from a primitive or the expected class.
const bandBox = (region) =>
  [
    region.left / side,
    region.top / side,
    (region.right - region.left + 1) / side,
    (region.bottom - region.top + 1) / side,
  ].map(number);

export function traceChoices(pixels) {
  if (!(pixels instanceof Uint8Array) || pixels.length !== count) return [];
  const start = segment(pixels, 127);
  if (!start || start.main.edge >= 2 || start.other > start.main.size * 0.035) return [];
  const choices = new Map();
  // Demand a common envelope and matching gap counts at nearby levels.
  // Leave new openings unsupported unless both cuts retain the same region.
  for (const [cut, witness] of [
    [128, 172],
    [96, 82],
    [160, 188],
    [56, 72],
    [200, 218],
    [32, 20],
  ]) {
    const first = cut === 128 ? start : segment(pixels, cut - 1);
    const check = segment(pixels, witness - 1);
    if (!first || !check || choices.has(first.holes.length) || first.holes.length !== check.holes.length)
      continue;
    if (
      [first, check].some(
        (p) =>
          p.main.edge >= 2 ||
          p.other > p.main.size * 0.035 ||
          Math.abs(p.main.size - start.main.size) > start.main.size * 0.2 ||
          ["left", "top", "right", "bottom"].some((k) => Math.abs(p.main[k] - start.main[k]) > 3),
      )
    )
      continue;
    if (
      first.holes.some(
        (r, i) =>
          Math.hypot(r.cx - check.holes[i].cx, r.cy - check.holes[i].cy) > 2.5 ||
          check.holes[i].size / r.size < 0.65 ||
          check.holes[i].size / r.size > 1.75,
      )
    )
      continue;
    choices.set(first.holes.length, { cut, boxes: first.holes.map(bandBox) });
  }
  return [...choices.values()];
}

// Copy and binarize the chosen cut. Edits are reversible and never change
// the encoder's proposal or the original file.
export function tracePixels(pixels, cut = 128) {
  if (
    !(pixels instanceof Uint8Array) ||
    pixels.length !== count ||
    !Number.isInteger(cut) ||
    cut < 1 ||
    cut > 255
  )
    throw new RangeError("Invalid trace");
  return Uint8Array.from(pixels, (v) => (v >= cut ? 255 : 0));
}

// Give every substantial cutout its own target in review, not just the
// largest one. Filling replaces *only* that connected negative region.
export function selectionGaps(pixels) {
  if (!(pixels instanceof Uint8Array) || pixels.length !== count) return [];
  const shape = segment(pixels, 127);
  if (!shape?.holes.length) return [];
  const { labels } = components(shape.mask, 0);
  return shape.holes.map((h) => ({
    box: bandBox(h),
    fill: () => Uint8Array.from(pixels, (v, i) => (labels[i] === h.label ? 255 : v)),
  }));
}

// Independent check against the higher-resolution colour samples. A deep
// shadow can look like a cutout on a black backdrop. Even an exact colour
// match is a *candidate* for a different construction, never a measurement.
// Keep this separate from the stored 96px observations and learned vectors.
export function gapWitnesses(rgb) {
  const n = detailSide;
  if (!(rgb instanceof Uint8Array) || rgb.length !== n * n * 3) return [];
  const { diff, threshold, supported } = background(rgb, detailBorder);
  if (supported < 0.82) return [];
  const isolate = (cut) => {
    const binary = Uint8Array.from(diff, (d) => Number(d > cut));
    const subjects = components(binary, 1, true, n);
    const main = subjects.regions[0];
    if (!main || main.size < n * n * 0.035 || main.edge || subjects.regions[1]?.size > main.size * 0.19)
      return;
    const mask = Uint8Array.from(subjects.labels, (t) => Number(t === main.label));
    const { labels, regions } = components(mask, 0, false, n);
    return { main, labels, regions };
  };
  const a = isolate(threshold);
  if (!a) return [];
  const min = Math.max(24, a.main.size * 0.0015);
  const candidates = a.regions.filter(
    (c) => !c.edge && c.size >= min && c.right - c.left >= 3 && c.bottom - c.top >= 3,
  );
  if (!candidates.length) return [];
  const b = isolate(threshold + 8);
  if (!b || Math.abs(b.main.size / a.main.size - 1) > 0.25) return [];
  const out = [];
  for (const c of candidates.slice(0, 12)) {
    let core = 0,
      anchor = -1;
    const pixels = [];
    for (let y = c.top; y <= c.bottom; y++)
      for (let x = c.left; x <= c.right; x++) {
        const i = y * n + x;
        if (a.labels[i] !== c.label) continue;
        if (diff[i] <= threshold * 0.4) core++;
        if (anchor === -1) anchor = b.labels[i];
        pixels.push(i);
      }
    if (core < 0.6 * c.size || !anchor) continue;
    // A small change of threshold must leave this gap enclosed. This
    // rejects open bays and glossy recesses that merge with the backdrop.
    const r = b.regions.find((g) => g.label === anchor);
    if (!r || r.edge || r.size > c.size * 1.5 || pixels.some((i) => b.labels[i] !== anchor)) continue;
    out.push({
      box: [c.left / n, c.top / n, (c.right - c.left + 1) / n, (c.bottom - c.top + 1) / n],
      pixels: Uint16Array.from(pixels),
      size: n,
    });
  }
  return out;
}
