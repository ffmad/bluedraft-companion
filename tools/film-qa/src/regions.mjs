import { round } from './media.mjs';

// A stationary difference can be invisible to a global average. Look for a
// coherent set of pixels that switches colour for a single presentation.
// Compare both temporal neighbours in a small window before accepting a
// candidate, so an edge moving through a point can explain the change.
export function localProbe(w, h, crop = [0, 0, w, h]) {
  const n = w * h;
  const radius = Math.max(1, Math.min(8, Math.round(Math.max(w, h) * 0.015)));
  const minimum = Math.max(6, Math.ceil(n / 6500));
  const markers = new Uint16Array(n);
  const queue = new Int32Array(n);
  const [ox, oy, width, height] = crop;
  const colorDistance = (a, i, b, j) =>
    Math.abs(a[i] - b[j]) + Math.abs(a[i + 1] - b[j + 1]) + Math.abs(a[i + 2] - b[j + 2]);
  function carried(a, b, c, x, y, threshold) {
    const i = (y * w + x) * 3;
    const start = Math.max(0, x - radius),
      end = Math.min(w - 1, x + radius);
    for (let row = Math.max(0, y - radius); row <= Math.min(h - 1, y + radius); row++) {
      for (let j = (row * w + start) * 3; j <= (row * w + end) * 3; j += 3) {
        if (colorDistance(a, j, b, i) <= threshold || colorDistance(c, j, b, i) <= threshold) return true;
      }
    }
    return false;
  }
  return function find(a, b, c) {
    markers.fill(0);
    let possible = 0;
    for (let p = 0, i = 0; p < n; p++, i += 3) {
      const rise = colorDistance(b, i, a, i);
      if (rise < 116) continue;
      const swing = Math.min(rise, colorDistance(b, i, c, i));
      if (swing < 116) continue;
      const residual = colorDistance(a, i, c, i);
      if (residual > Math.max(48, swing * 0.42)) continue;
      markers[p] = swing;
      possible++;
    }
    // A widespread return belongs to the full-frame tests.
    if (possible < minimum || possible > n * 0.2) return [];
    // A missing small object may reveal a colour already present just outside
    // its boundary. Keep those pixels together until we have checked context.
    const hits = [];
    for (let start = 0; start < n; start++) {
      if (!markers[start]) continue;
      let sum = markers[start],
        head = 0,
        count = 1,
        x0 = w,
        y0 = h,
        x1 = -1,
        y1 = -1;
      queue[0] = start;
      markers[start] = 0;
      while (head < count) {
        const p = queue[head++],
          x = p % w,
          y = Math.floor(p / w);
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
        for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++) {
          for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) {
            const id = j * w + i;
            if (!markers[id]) continue;
            queue[count++] = id;
            sum += markers[id];
            markers[id] = 0;
          }
        }
      }
      if (count < minimum || x0 === x1 || y0 === y1) continue;
      const strength = sum / (765 * count);
      if (strength < 0.19) continue;
      // Compare the ring around the component across all three frames. Moving
      // edges have supporting pixels outside the box. A momentary hole can
      // borrow nearby colours and still have a stationary surround.
      let near = 0,
        support = 0;
      const stride = Math.max(1, Math.floor(count / 16));
      for (let i = 0; i < count; i += stride) {
        const p = queue[i];
        near++;
        if (carried(a, b, c, p % w, Math.floor(p / w), Math.max(35, strength * 170))) support++;
      }
      const pad = 2 * radius + 1;
      let surrounding = 0,
        moving = 0,
        energy = 0;
      const checkX = Math.max(1, Math.floor((x1 - x0 + 1) / 48));
      const checkY = Math.max(1, Math.floor((y1 - y0 + 1) / 48));
      for (let y = Math.max(0, y0 - pad); y <= Math.min(h - 1, y1 + pad); y += checkY) {
        for (let x = Math.max(0, x0 - pad); x <= Math.min(w - 1, x1 + pad); x += checkX) {
          if (x >= x0 && x <= x1 && y >= y0 && y <= y1) continue;
          const i = 3 * (y * w + x);
          const change = Math.max(
            colorDistance(a, i, b, i),
            colorDistance(b, i, c, i),
            colorDistance(a, i, c, i),
          );
          if (change > 46) moving++;
          energy += Math.max(0, change - 18);
          surrounding++;
        }
      }
      const carriedRatio = support / near;
      const drift = moving / Math.max(1, surrounding);
      const spill = energy / Math.max(1, sum);
      const compact = count / ((x1 - x0 + 1) * (y1 - y0 + 1));
      const isolated =
        drift <= 0.13 && spill <= 1.05 && (carriedRatio <= 0.4 || (drift <= 0.035 && spill <= 0.35));
      // A strong self-contained change over a busy background still deserves
      // attention when neither neighbour has those colours anywhere nearby.
      const novel =
        carriedRatio < 0.08 && compact > 0.56 && strength > 0.36 && (drift < 0.6 || strength > 0.62);
      if (!surrounding || !(isolated || novel)) continue;
      const left = Math.floor((x0 * width) / w),
        top = Math.floor((y0 * height) / h);
      const rect = [
        ox + left,
        oy + top,
        Math.ceil(((x1 + 1) * width) / w) - left,
        Math.ceil(((y1 + 1) * height) / h) - top,
      ];
      hits.push({
        rect,
        pixels: count,
        coverage: round(count / n),
        strength: round(strength),
        movingSurround: round(drift),
      });
    }
    return hits.sort((a, b) => b.strength * b.pixels - a.strength * a.pixels).slice(0, 4);
  };
}
