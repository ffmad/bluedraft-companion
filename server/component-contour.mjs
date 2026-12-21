// Recover a single continuous silhouette only when the border independently
// suggests a quiet background. This is deliberately unusable on a busy scene.
const clip = (n, a, b) => Math.max(a, Math.min(b, n));
const median = (a) => {
  a.sort((a, b) => a - b);
  const k = a.length >> 1;
  return a.length % 2 ? a[k] : (a[k - 1] + a[k]) / 2;
};
export function intersection(a, b) {
  let count = 0,
    hit = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] || b[i]) count++;
    if (a[i] && b[i]) hit++;
  }
  return hit / Math.max(1, count);
}

// Close one pixel breaks before flood filling. The largest connected
// component must dominate, and the subject must have space on all sides.
function island(dist, w, h, level) {
  const n = w * h;
  const a = new Uint8Array(n),
    m = new Uint8Array(n);
  const offsets = [-w - 1, -w, -w + 1, -1, 0, 1, w - 1, w, w + 1];
  for (let y = 0; y < h; y++) {
    for (let i = y * w; i < (y + 1) * w; i++) {
      if (dist[i] <= level) continue;
      if (y > 0 && y < h - 1 && i % w && i % w !== w - 1) for (const k of offsets) a[i + k] = 1;
      else
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++)
            if (y + dy >= 0 && y + dy < h && (i % w) + dx >= 0 && (i % w) + dx < w) a[i + dx + dy * w] = 1;
    }
  }
  let all = 0;
  for (let y = 1; y < h - 1; y++)
    for (let i = y * w + 1; i < (y + 1) * w - 1; i++) {
      if (!a[i]) continue;
      let yes = true;
      for (const k of offsets)
        if (!a[i + k]) {
          yes = false;
          break;
        }
      if (yes) {
        m[i] = 1;
        all++;
      }
    }
  const order = new Uint32Array(all);
  let len = 0,
    lo = 0,
    max = 0;
  for (let i = 0; i < n; i++) {
    if (!m[i]) continue;
    const first = len;
    m[i] = 0;
    order[len++] = i;
    for (let j = first; j < len; j++) {
      const t = order[j];
      for (const k of offsets)
        if (m[t + k]) {
          m[t + k] = 0;
          order[len++] = t + k;
        }
    }
    if (len - first > max) {
      lo = first;
      max = len - first;
    }
  }
  for (let i = lo; i < lo + max; i++) m[order[i]] = 255;
  return { mask: m, fraction: max / Math.max(1, all) };
}

export function contour(rgb, w, h) {
  if (
    !(rgb instanceof Uint8Array) ||
    !Number.isInteger(w) ||
    !Number.isInteger(h) ||
    w * h * 3 !== rgb.length ||
    Math.min(w, h) < 32 ||
    Math.max(w, h) > 768
  )
    return;
  const n = w * h;
  const edge = [];
  const l = [[], [], []],
    r = [[], [], []],
    base = [[], [], []];
  for (let y = 0; y < h; y++) {
    for (let c = 0; c < 3; c++) {
      const i = 3 * y * w + c,
        last = i + 3 * w;
      l[c].push(median([rgb[i], rgb[i + 3], rgb[last - 6], rgb[last - 3]]));
    }
    for (let x = 0; x < w; x++)
      if (Math.min(y, x, h - y - 1, w - x - 1) < 2) {
        const j = y * w + x;
        edge.push(j);
        for (let c = 0; c < 3; c++) base[c].push(rgb[3 * j + c]);
      }
  }
  const bg = base.map(median);
  let e = 0;
  for (const i of edge) for (let c = 0; c < 3; c++) e += (rgb[3 * i + c] - bg[c]) ** 2;
  const rms = Math.sqrt(e / edge.length);
  if (rms > 18) return;
  for (let y = 0; y < h; y++) {
    const fallback = Math.hypot(...l.map((a, c) => a[y] - bg[c])) > 3 * rms;
    for (let c = 0; c < 3; c++) {
      const a = l[c];
      const reflect = (i) => (i < 0 ? -1 - i : i >= h ? 2 * h - 1 - i : i);
      r[c].push(
        fallback
          ? bg[c]
          : median([a[reflect(y - 2)], a[reflect(y - 1)], a[y], a[reflect(y + 1)], a[reflect(y + 2)]]),
      );
    }
  }
  const dist = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    for (let i = y * w; i < (y + 1) * w; i++) {
      const a = rgb[3 * i] - r[0][y],
        b = rgb[3 * i + 1] - r[1][y],
        c = rgb[3 * i + 2] - r[2][y];
      const shade = (a + b + c) / 3;
      const chroma = Math.max(Math.abs(a - shade), Math.abs(b - shade), Math.abs(c - shade));
      dist[i] = Math.sqrt(shade * shade + 9 * chroma * chroma);
    }
  }
  const sorted = edge.map((i) => dist[i]).sort((a, b) => a - b);
  const k = 0.95 * (sorted.length - 1),
    floor = Math.floor(k);
  const q = sorted[floor] + (k - floor) * (sorted[floor + 1] - sorted[floor]);
  const level = clip(1.5 * q + 3, 11, 58);
  const { mask, fraction } = island(dist, w, h, level);
  const stable = intersection(mask, island(dist, w, h, level * 1.55).mask);
  if (fraction < 0.75 || stable < 0.8) return;
  let count = 0,
    min = w,
    max = -1,
    top = h,
    bottom = -1;
  for (let j = 0; j < n; j++)
    if (mask[j]) {
      const x = j % w,
        y = (j / w) | 0;
      min = Math.min(min, x);
      max = Math.max(max, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      count++;
    }
  const width = max - min + 1,
    height = bottom - top + 1;
  if (Math.min(width, height) < 10 || count / (width * height) < 0.07 || count / n > 0.92) return;
  const bands = [];
  for (let b = 0; b < 10; b++) {
    let sum = 0,
      rows = 0;
    for (let y = top + Math.floor((b * height) / 10); y < top + Math.floor(((b + 1) * height) / 10); y++) {
      let left = min,
        right = max;
      while (left <= max && !mask[y * w + left]) left++;
      while (right >= left && !mask[y * w + right]) right--;
      if (right >= left) {
        sum += right - left + 1;
        rows++;
      }
    }
    if (!rows) return;
    bands.push(clip(sum / (rows * width), 0.03, 1));
  }
  return { mask, bounds: { top, width, height, bands }, coverage: count / n, stable };
}

export async function contourOf(photo) {
  const { img, width: w, height: h } = photo;
  // Keep contour discovery bounded while preserving the original pixel
  // grid for feature lookup, paired scale checks and cutout generation.
  const limit = Math.max(w, h);
  if (limit > 4096 || Math.min(w, h) < 32) return;
  const factor = Math.min(1, 768 / limit);
  const x = Math.round(w * factor),
    y = Math.round(h * factor);
  if (Math.min(x, y) < 32) return;
  const copy = img.clone().toColourspace("srgb");
  if (factor < 1) copy.resize(x, y, { fit: "fill" });
  const shape = contour(await copy.raw().toBuffer(), x, y);
  if (!shape || factor === 1) return shape;
  const mask = new Uint8Array(w * h);
  const col = Uint16Array.from({ length: w }, (_, i) => Math.floor(((i + 0.5) * x) / w));
  for (let j = 0; j < h; j++) {
    const start = Math.floor(((j + 0.5) * y) / h) * x;
    for (let i = 0; i < w; i++) mask[j * w + i] = shape.mask[start + col[i]];
  }
  const b = shape.bounds,
    top = Math.round((b.top * h) / y);
  return {
    ...shape,
    mask,
    bounds: {
      ...b,
      top,
      width: Math.round((b.width * w) / x),
      height: Math.round(((b.top + b.height) * h) / y) - top,
    },
  };
}
