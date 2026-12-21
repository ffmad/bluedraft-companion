import { vote } from "@bluedraft/brain/component-fit.mjs";
// Aggregate all foreground roles before resolving individual part identities.
// Align subpatch boundaries with the *current* frame's relative depth. A
// local constant depth has no effect on the direction of an edge.
export function interpolate(p, w, h, W, H) {
  const f = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const v = Math.max(0, Math.min(h - 1, ((y + 0.5) * h) / H - 0.5)),
      y0 = Math.floor(v),
      fy = v - y0;
    const a = y0 * w,
      b = Math.min(h - 1, y0 + 1) * w;
    for (let x = 0; x < W; x++) {
      const u = Math.max(0, Math.min(w - 1, ((x + 0.5) * w) / W - 0.5)),
        x0 = Math.floor(u),
        fx = u - x0,
        x1 = Math.min(w - 1, x0 + 1);
      const v1 = p[a + x0] * (1 - fx) + p[a + x1] * fx;
      f[y * W + x] = v1 + fy * (p[b + x0] * (1 - fx) + p[b + x1] * fx - v1);
    }
  }
  return f;
}

// Separable clamped box average, O(pixels) for any patch size.
function mean(f, w, h, r, t) {
  const n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const i = y * w;
    let s = (r + 1) * f[i];
    for (let j = 1; j <= r; j++) s += f[i + j];
    for (let x = 0; x < w; x++) {
      t[i + x] = s / n;
      s += f[i + Math.min(w - 1, x + r + 1)] - f[i + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = (r + 1) * t[x];
    for (let j = 1; j <= r; j++) s += t[j * w + x];
    for (let y = 0; y < h; y++) {
      f[y * w + x] = s / n;
      s += t[Math.min(h - 1, y + r + 1) * w + x] - t[Math.max(0, y - r) * w + x];
    }
  }
}
function guide(q, z, w, h, r) {
  const n = w * h;
  const a = new Float32Array(n),
    b = new Float32Array(n),
    t = new Float32Array(n);
  let lo = Infinity,
    hi = -Infinity;
  for (let j = 0; j < n; j++) {
    lo = Math.min(lo, z[j]);
    hi = Math.max(hi, z[j]);
  }
  if (!(hi - lo > 1e-5 && Number.isFinite(hi - lo))) return;
  const depth = z.slice();
  for (let j = 0; j < n; j++) {
    const u = (depth[j] = z[j] = (z[j] - lo) / (hi - lo));
    a[j] = q[j] * u;
    b[j] = u * u;
  }
  for (const m of [a, b, q, z]) mean(m, w, h, r, t);
  for (let j = 0; j < n; j++) {
    a[j] = (a[j] - q[j] * z[j]) / (0.0001 + Math.max(0, b[j] - z[j] * z[j]));
    b[j] = q[j] - a[j] * z[j];
  }
  mean(a, w, h, r, t);
  mean(b, w, h, r, t);
  for (let j = 0; j < n; j++) q[j] = a[j] * depth[j] + b[j];
}

// Interpolate the candidate scores themselves. Nearest-neighbour IDs
// produce visible stair steps and detach fragments at patch boundaries.
function projected(grid, p, margin) {
  const { width: W, height: H } = p;
  const { width: w, height: h, roles, scores } = grid;
  const patches = Buffer.alloc(W * H),
    c = roles.length;

  for (let y = 0; y < H; y++) {
    const v = Math.max(0, Math.min(h - 1, ((y + 0.5) * h) / H - 0.5)),
      y0 = Math.floor(v),
      fy = v - y0;
    const a = y0 * w,
      b = Math.min(h - 1, y0 + 1) * w;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (margin[i] < 0) continue;
      const u = Math.max(0, Math.min(w - 1, ((x + 0.5) * w) / W - 0.5)),
        x0 = Math.floor(u),
        fx = u - x0,
        x1 = Math.min(w - 1, x0 + 1);
      const a0 = (a + x0) * c,
        a1 = (a + x1) * c,
        b0 = (b + x0) * c,
        b1 = (b + x1) * c;
      let best = -Infinity,
        second = -Infinity,
        id = 0;
      for (let j = 1; j < c; j++) {
        const value =
          ((1 - fx) * scores[a0 + j] + fx * scores[a1 + j]) * (1 - fy) +
          ((1 - fx) * scores[b0 + j] + fx * scores[b1 + j]) * fy;
        if (value > best) {
          second = best;
          best = value;
          id = j;
        } else if (value > second) second = value;
      }
      const sim = grid.evidence;
      const match = sim
        ? ((1 - fx) * sim[a0 + id] + fx * sim[a1 + id]) * (1 - fy) +
          ((1 - fx) * sim[b0 + id] + fx * sim[b1 + id]) * fy
        : undefined;
      const label = vote(best, second, id, c, match, grid.support?.[id]);
      if (label !== 255) patches[i] = label;
    }
  }
  return patches;
}
// The native alpha importer otherwise keeps the largest island. Restrict
// both the cutout and its role map to the same 4-connected pixel region.
// Only consume the just-created scratch buffers. Never snap to another item.
export function selectIsland(mask, patches, width, point, area) {
  const start = point[0] + point[1] * width;
  if (!mask[start]) {
    mask.fill(0);
    patches?.fill(0);
    return 0;
  }
  const queue = new Uint32Array(area);
  let tail = 0;
  const visit = (i) => {
    if (mask[i] !== 255) return;
    queue[tail++] = i;
    mask[i] = 1;
  };
  visit(start);
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    if (i % width) visit(i - 1);
    if ((i + 1) % width) visit(i + 1);
    if (i >= width) visit(i - width);
    if (i + width < mask.length) visit(i + width);
  }
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 1) mask[i] = 255;
    else {
      mask[i] = 0;
      if (patches) patches[i] = 0;
    }
  }
  return tail;
}
export function boundary(grid, p, dpt, point, { maskOnly = false } = {}) {
  const { roles, width: w, height: h, scores } = grid,
    c = roles.length;
  const { width: W, height: H } = p;
  const margin = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const z = i * c;
    margin[i] = 0.5 - scores[z];
  }
  const scale = Math.min(1, 300 / Math.max(W, H));
  const u = Math.max(1, Math.round(W * scale)),
    v = Math.max(1, Math.round(H * scale));
  const coarse = interpolate(margin, w, h, u, v);
  const radius = Math.min(u - 1, v - 1, Math.round(0.75 * (u / w + v / h)));
  if (dpt != null) {
    if (
      !Buffer.isBuffer(dpt) ||
      dpt.length !== 8 + w * h * 196 * 4 ||
      dpt.readUInt32LE(0) !== w * 14 ||
      dpt.readUInt32LE(4) !== h * 14
    )
      throw Error("Depth field does not match the grid");
    const data = dpt.byteOffset % 4 === 0 ? dpt : new Uint8Array(dpt);
    const depth = new Float32Array(data.buffer, data.byteOffset + 8, w * h * 196);
    if (radius > 0) guide(coarse, interpolate(depth, w * 14, h * 14, u, v), u, v, radius);
  }
  const pixels = u === W && v === H ? coarse : interpolate(coarse, u, v, W, H);
  const patches = maskOnly ? null : projected(grid, p, pixels),
    mask = Buffer.alloc(W * H);
  let area = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (pixels[i] < 0) continue;
      area++;
      mask[i] = 255;
    }
  }
  if (point) area = selectIsland(mask, patches, W, point, area);
  return { patches, mask, ratio: area / (W * H) };
}
