// A locator for *projected edges*. Never infers that a surface is circular,
// raised, recessed or physically open. Inputs are upright sRGB, stretched to
// a square by the same local decoder that feeds the outline and band passes.
const n = 256,
  area = n * n,
  TAU = 2 * Math.PI;
const samples = 96;
const CS = Float64Array.from({ length: samples }, (_, i) => Math.cos((TAU * i) / samples));
const SN = Float64Array.from({ length: samples }, (_, i) => Math.sin((TAU * i) / samples));

function field(rgb) {
  const raw = new Float32Array(area),
    tmp = new Float32Array(area);
  for (let i = 0; i < area; i++) {
    raw[i] = (rgb[3 * i] + rgb[3 * i + 1] * 2 + rgb[3 * i + 2]) / 4;
  }
  for (let i = 2; i < area - 2; i++)
    tmp[i] = (raw[i - 2] + 4 * raw[i - 1] + 6 * raw[i] + 4 * raw[i + 1] + raw[i + 2]) / 16;
  for (let i = 2 * n; i < area - 2 * n; i++)
    raw[i] = (tmp[i - 2 * n] + 4 * tmp[i - n] + 6 * tmp[i] + 4 * tmp[i + n] + tmp[i + 2 * n]) / 16;
  const dx = new Float32Array(area),
    dy = new Float32Array(area),
    strength = new Float32Array(area);
  for (let i = n; i < area - n; i++) {
    dx[i] = raw[i + 1] - raw[i - 1];
    dy[i] = raw[i + n] - raw[i - n];
    strength[i] = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i]);
  }
  const px = new Float32Array(area),
    py = new Float32Array(area),
    edge = new Uint8Array(area);
  let count = 0;
  for (let y = 4; y < n - 4; y++)
    for (let x = 4, i = y * n + x; x < n - 4; x++, i++) {
      const s = strength[i];
      if (s < 9) continue;
      const ax = Math.abs(dx[i]),
        ay = Math.abs(dy[i]),
        major = ax >= ay ? 1 : n;
      const minor = (ax >= ay ? n : 1) * (dx[i] * dy[i] >= 0 ? 1 : -1);
      const k = ax >= ay ? ay / ax : ax / ay;
      const prev = strength[i - major] * (1 - k) + strength[i - major - minor] * k;
      const next = strength[i + major] * (1 - k) + strength[i + major + minor] * k;
      if (s < prev || s <= next) continue;
      const d = (0.5 * (next - prev)) / (2 * s - next - prev);
      px[i] = x + 0.5 + (major === 1 ? d : Math.sign(minor) * d * k);
      py[i] = y + 0.5 + (major === n ? d : Math.sign(minor) * d * k);
      dx[i] /= s;
      dy[i] /= s;
      edge[i] = 1;
      count++;
    }
  return { px, py, dx, dy, edge, strength, count };
}

const around = [
  1,
  -1,
  n,
  -n,
  n + 1,
  n - 1,
  -n + 1,
  -n - 1,
  2,
  -2,
  2 * n,
  -2 * n,
  n + 2,
  n - 2,
  -n - 2,
  -n + 2,
  2 * n + 1,
  2 * n - 1,
  -2 * n + 1,
  -2 * n - 1,
];

// Follow the local tangent rather than connecting every adjacent edge.
// A branch ends a chain when it would require a sharp change in direction.
function chains(f) {
  const { px, py, dx, dy, edge, strength } = f;
  const taken = new Uint8Array(area),
    result = [];
  function grow(start, sign, chain) {
    let i = start;
    for (;;) {
      let choice = -1,
        best = 0;
      for (const off of around) {
        const j = i + off;
        if (!edge[j] || taken[j]) continue;
        const cos = dx[i] * dx[j] + dy[i] * dy[j];
        if (cos < 0.858) continue;
        const x = px[j] - px[i],
          y = py[j] - py[i],
          r = Math.sqrt(x * x + y * y);
        const step = sign * (x * dy[i] - y * dx[i]);
        if (step < 0.12 || step < r * 0.78) continue;
        const score = step / r + cos - 0.2 * r;
        if (score > best) {
          best = score;
          choice = j;
        }
      }
      if (choice < 0) break;
      taken[choice] = 1;
      chain.push(choice);
      i = choice;
    }
  }
  for (let i = 0; i < area; i++)
    if (edge[i] && !taken[i] && strength[i] >= 14) {
      taken[i] = 1;
      const chain = [];
      grow(i, -1, chain);
      chain.reverse();
      chain.push(i);
      grow(i, 1, chain);
      if (chain.length >= 25) result.push(chain);
    }
  return result.sort((a, b) => b.length - a.length);
}

// Small pivoted linear system for a centroid-relative conic fit. A line,
// open parabola, imaginary ellipse or poorly conditioned chain has no fit.
function solve(m) {
  for (let j = 0; j < 5; j++) {
    let row = j;
    for (let i = j + 1; i < 5; i++) if (Math.abs(m[6 * i + j]) > Math.abs(m[6 * row + j])) row = i;
    if (Math.abs(m[6 * row + j]) < 1e-8) return false;
    if (row !== j)
      for (let c = j; c < 6; c++) {
        const t = m[6 * j + c];
        m[6 * j + c] = m[6 * row + c];
        m[6 * row + c] = t;
      }
    const v = m[6 * j + j];
    for (let c = j; c < 6; c++) m[6 * j + c] /= v;
    for (let i = 0; i < 5; i++)
      if (i !== j) {
        const s = m[6 * i + j];
        for (let c = j; c < 6; c++) m[6 * i + c] -= s * m[6 * j + c];
      }
  }
  return true;
}

function fit(f, indices, start = 0, end = indices.length) {
  const { px, py } = f;
  let mx = 0,
    my = 0;
  for (let k = start; k < end; k++) {
    mx += px[indices[k]];
    my += py[indices[k]];
  }
  mx /= end - start;
  my /= end - start;
  const m = new Float64Array(30),
    v = new Float64Array(6);
  for (let k = start; k < end; k++) {
    const x = (px[indices[k]] - mx) / 32,
      y = (py[indices[k]] - my) / 32;
    v[0] = x * x;
    v[1] = 2 * x * y;
    v[2] = y * y;
    v[3] = x;
    v[4] = y;
    v[5] = 1;
    for (let a = 0; a < 5; a++) for (let b = a; b < 6; b++) m[a * 6 + b] += v[a] * v[b];
  }
  for (let a = 0; a < 5; a++) for (let b = 0; b < a; b++) m[a * 6 + b] = m[b * 6 + a];
  if (!solve(m)) return;
  const A = m[5],
    B = m[11],
    C = m[17],
    D = m[23],
    E = m[29];
  const det = A * C - B * B;
  if (!(det > 0 && A > 0)) return;
  const cx = (B * E - D * C) / (2 * det),
    cy = (B * D - A * E) / (2 * det);
  const a = 1 - (D * cx + E * cy) / 2,
    h = (A + C) * 0.5,
    d = Math.hypot(0.5 * (A - C), B);
  const major = 32 * Math.sqrt(a / (h - d)),
    minor = 32 * Math.sqrt(a / (h + d));
  if (!(major >= 14 && minor >= 8 && major <= 152 && minor >= 0.15 * major)) return;
  const x = mx + 32 * cx,
    y = my + 32 * cy;
  const angle = 0.5 * Math.atan2(-2 * B, C - A),
    c = Math.cos(angle),
    s = Math.sin(angle);
  const ex = Math.hypot(c * major, s * minor),
    ey = Math.hypot(s * major, c * minor);
  if (x - ex < 0 || x + ex > n || y - ey < 0 || y + ey > n) return;
  return { x, y, c, s, minor, major, ex, ey };
}

function assess(f, e) {
  const { x, y, c, s, major: a, minor: b } = e;
  const { edge, px, py, dx, dy, strength } = f;
  let count = 0,
    total = 0,
    direct = 0,
    reverse = 0,
    mag = 0;
  const visible = [],
    indices = [],
    polarity = new Int8Array(samples);
  for (let k = 0; k < samples; k++) {
    const u = CS[k],
      v = SN[k];
    const xx = x + c * a * u - s * b * v,
      yy = y + s * a * u + c * b * v;
    const norm = Math.sqrt((b * u) ** 2 + (a * v) ** 2);
    const nx = (c * b * u - s * a * v) / norm,
      ny = (s * b * u + c * a * v) / norm;
    let min = 100,
      pick = -1,
      dir = 0;
    const x0 = xx | 0,
      y0 = yy | 0;
    for (let j = (y0 - 2) * n + x0 - 2, r = 0; r < 5; r++, j += n)
      for (let i = j; i < j + 5; i++) {
        if (!edge[i]) continue;
        const dot = nx * dx[i] + ny * dy[i];
        if (Math.abs(dot) < 0.91) continue;
        const tx = px[i] - xx,
          ty = py[i] - yy,
          normal = tx * nx + ty * ny,
          tan = tx * ny - ty * nx;
        const cost = normal * normal + tan * tan * 0.37 + (1 - Math.abs(dot)) * 11;
        if (cost < min) {
          min = cost;
          pick = i;
          dir = dot;
        }
      }
    if (pick >= 0 && min < 3.2) {
      total += Math.max(0, 1 - min / 3.2);
      count++;
      indices.push(pick);
      visible.push(k);
      mag += strength[pick];
      polarity[k] = dir > 0 ? 1 : -1;
      if (dir > 0) direct++;
      else reverse++;
    }
  }
  if (count < samples * 0.44) return;
  const agreement = Math.max(direct, reverse) / count;
  const coverage = count / samples;
  const spread = Math.max(
    samples + visible[0] - visible.at(-1),
    ...visible.slice(1).map((v, i) => v - visible[i]),
  );
  const quality = total / samples;
  // A checkerboard or fabric can provide a nearby gradient at almost
  // any position. Count only coherent stretches of a single edge.
  let coherent = 0;
  const runs = [];
  for (let k = 0; k < samples; k++) {
    if (!polarity[k]) continue;
    let neighbours = 0;
    for (let j = -4; j <= 4; j++) if (polarity[(samples + k + j) % samples] === polarity[k]) neighbours++;
    if (neighbours < 7) continue;
    coherent++;
    const prev = runs.at(-1);
    if (prev && prev[1] === k) prev[1]++;
    else runs.push([k, k + 1]);
  }
  const continuity = coherent / samples;
  const score = quality * Math.sqrt(a * b) * (0.5 + agreement * 0.2 + continuity * 0.3);
  return { e, coverage, quality, agreement, spread, contrast: mag / count, score, indices, continuity, runs };
}

// Undo the thumbnail's nonuniform stretch. The singular values of
// diag(width,height) R diag(a,b) give axes in the camera image.
// Ratios never carry over to physical dimensions.
function project(hit, width, height) {
  const { x, y, major: a, minor: b, c, s, ex, ey } = hit.e;
  const xx = width * width * (c * c * a * a + s * s * b * b);
  const yy = height * height * (s * s * a * a + c * c * b * b);
  const xy = width * height * c * s * (a * a - b * b);
  const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
  const long = Math.sqrt((xx + yy + Math.hypot(xx - yy, 2 * xy)) / 2);
  const short = (width * height * a * b) / long;
  const round = (t) => Math.round(t * 10000) / 10000;
  const q = (dx, dy) => [round((x + dx) / n), round((y + dy) / n)];
  const pt = (i) => q(c * a * CS[i] - s * b * SN[i], s * a * CS[i] + c * b * SN[i]);
  // Never draw unseen portions of a curve. Keep occasional fragments
  // separate so a gap cannot be bridged by a line in the viewer.
  const strokes = hit.runs
    .filter(([l, r]) => r - l >= 3)
    .map(([l, r]) => Array.from({ length: r - l }, (_, i) => pt(l + i)));
  const halfAxis = (r, t) => [
    round((r * Math.cos(t)) / (width * n)),
    round((r * Math.sin(t)) / (height * n)),
  ];
  return {
    center: q(0, 0),
    box: [(x - ex) / n, (y - ey) / n, (2 * ex) / n, (2 * ey) / n].map(round),
    major: halfAxis(long, angle),
    minor: halfAxis(short, angle + Math.PI / 2),
    ratio: round(short / long),
    coverage: round(strokes.reduce((sum, s) => sum + s.length, 0) / samples),
    strokes,
  };
}

export function locateCurves(rgb, { width, height } = {}) {
  if (
    !rgb ||
    rgb.length !== area * 3 ||
    ![width, height].every((d) => Number.isFinite(d) && d >= 128 && d <= 65536)
  )
    return [];
  const f = field(rgb);
  if (f.count < 48) return [];
  const candidates = [],
    seen = new Set();
  let tested = 0;
  const cs = chains(f);
  for (const chain of cs) {
    if (tested >= 160) break;
    const len = chain.length;
    for (const fraction of [1, 0.66, 0.4, 0.25]) {
      const size = Math.floor(len * fraction);
      if (size < 25) break;
      for (let p = 0; p <= len - size; p += Math.ceil(size * 0.52)) {
        const e = fit(f, chain, p, p + size);
        if (!e) continue;
        const id = [e.x, e.y, e.ex, e.ey].map((q) => Math.round(q / 1.5)).join();
        if (seen.has(id)) continue;
        seen.add(id);
        tested++;
        let info = assess(f, e);
        if (!info) continue;
        for (let i = 0; i < 3; i++) {
          const refit = fit(f, info.indices);
          const better = refit && assess(f, refit);
          if (!better || better.quality < info.quality + 0.001) break;
          info = better;
        }
        candidates.push(info);
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const selected = [];
  for (const hit of candidates) {
    if (
      hit.coverage < 0.79 ||
      hit.quality < 0.61 ||
      hit.spread > 16 ||
      hit.contrast < 14 ||
      hit.agreement < 0.72 ||
      hit.continuity < 0.6
    )
      continue;
    const e = hit.e;
    // Local decorative patterns are easier to fit accidentally than a
    // substantial border. Focus can promote a small feature into a study.
    if (Math.PI * e.major * e.minor < 0.021 * area) continue;
    if (
      selected.some(
        ({ e: q }) =>
          Math.hypot((e.x - q.x) / Math.max(e.ex, q.ex), (e.y - q.y) / Math.max(e.ey, q.ey)) < 0.9,
      )
    )
      continue;
    selected.push(hit);
    if (selected.length === 3) break;
  }
  return selected
    .map((hit) => project(hit, width, height))
    .filter((p) => p.ratio >= 0.18 && p.coverage >= 0.54);
}
