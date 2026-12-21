// Contrast alone can turn a shadow between two substantial lobes into
// empty space. Let the standard solver handle any narrow, ambiguous join.
function pinched(histogram, area) {
  const start = histogram.findIndex((x) => x > 0),
    end = histogram.findLastIndex((x) => x > 0);
  const radius = Math.max(1, Math.floor((end - start + 1) / 60));
  let accumulated = 0;
  const peaks = new Uint16Array(histogram.length + 1);
  for (let i = end; i >= start; --i) peaks[i] = Math.max(peaks[i + 1], histogram[i]);
  let left = 0;
  for (let i = start; i <= end; ++i) {
    if (accumulated > 0.15 * area && accumulated < 0.85 * area && i > start + radius && i < end - radius) {
      let width = 0;
      for (let j = i - radius; j <= i + radius; ++j) width += histogram[j];
      if (width * 4 < (2 * radius + 1) * Math.min(left, peaks[i + 1])) return true;
    }
    left = Math.max(left, histogram[i]);
    accumulated += histogram[i];
  }
  return false;
}

// Rescue a fragmented projection only when a consistent surround is present.
// Pixel distances are relative to the border distribution, not a hue key.
export function isolateContrast(rgb, w, h) {
  if (!(rgb instanceof Uint8Array) || rgb.length !== 3 * w * h || w < 48 || h < 48 || w > 512 || h > 512)
    return;
  const border = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) border.push(y * w + x);
    }
  const quantile = (values, q) => values.sort((a, b) => a - b)[Math.floor(q * values.length)];
  const ref = [0, 1, 2].map((k) =>
    quantile(
      border.map((i) => rgb[3 * i + k]),
      0.5,
    ),
  );
  const distance = new Uint16Array(w * h);
  for (let i = 0; i < w * h; i++) {
    let d = 0;
    for (let j = 0; j < 3; j++) d += (ref[j] - rgb[3 * i + j]) ** 2;
    distance[i] = Math.round(Math.sqrt(d));
  }
  const noise = quantile(
    border.map((i) => distance[i]),
    0.98,
  );
  if (noise > 26 || border.some((i) => distance[i] > Math.max(42, noise * 3))) return;
  const threshold = Math.max(21, noise * 1.45);
  function component(t) {
    // Three-of-nine continuity suppresses sensor noise, with one short
    // closing step to bridge thin specular bands.
    const n = w * h,
      near = new Uint8Array(n),
      core = new Uint8Array(n);
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (distance[i] < t) continue;
        let k = 0;
        for (let j = -w; j <= w; j += w) for (let dx = -1; dx <= 1; dx++) k += distance[i + j + dx] >= t;
        if (k >= 3) core[i] = 1;
      }
    for (let i = w; i < n - w; i++)
      if (core[i]) near[i] = near[i - 1] = near[i + 1] = near[i - w] = near[i + w] = 1;
    const queue = new Int32Array(n);
    let best = [],
      others = 0;
    for (let start = 0; start < n; start++) {
      if (!near[start]) continue;
      let head = 0,
        tail = 1;
      near[start] = 0;
      queue[0] = start;
      const group = [];
      while (head < tail) {
        const i = queue[head++];
        if (core[i]) group.push(i);
        for (const j of [i - w, i + w, i - 1, i + 1])
          if (near[j]) {
            near[j] = 0;
            queue[tail++] = j;
          }
      }
      if (group.length > best.length) {
        others += best.length;
        best = group;
      } else if (group.length > 12) others += group.length;
    }
    if (best.length < n * 0.035 || best.length > n * 0.86 || others > best.length * 0.15) return;
    const mask = new Uint8Array(n);
    for (const i of best) {
      const x = i % w,
        y = Math.floor(i / w);
      if (x < 2 || x >= w - 2 || y < 2 || y >= h - 2) return;
      mask[i] = 255;
    }
    // Close pinholes, without inventing links between components.
    for (let i = w; i < n - w; i++)
      if (!mask[i] && ((mask[i - 1] && mask[i + 1]) || (mask[i - w] && mask[i + w]))) mask[i] = 255;
    return { mask, size: best.length };
  }
  const a = component(threshold),
    b = a && component(threshold * 1.16);
  if (!b) return;
  let common = 0,
    total = 0;
  for (let i = 0; i < w * h; i++) {
    if (a.mask[i] || b.mask[i]) total++;
    if (a.mask[i] && b.mask[i]) common++;
  }
  if (common < 0.78 * total) return;
  const rows = new Uint16Array(h),
    cols = new Uint16Array(w);
  for (let i = 0; i < a.mask.length; ++i)
    if (a.mask[i]) {
      rows[Math.floor(i / w)]++;
      cols[i % w]++;
    }
  if (pinched(rows, a.size) || pinched(cols, a.size)) return;
  const small = new Uint8Array(96 * 96);
  for (let y = 0; y < 96; y++)
    for (let x = 0; x < 96; x++)
      small[y * 96 + x] = a.mask[Math.floor(((y + 0.5) * h) / 96) * w + Math.floor(((x + 0.5) * w) / 96)];
  return {
    mask: a.mask,
    small,
    confidence: common / total,
    evidence: { gapCount: 0, contrastRecovery: true },
  };
}
