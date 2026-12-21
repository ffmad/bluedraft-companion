import { createHash } from "node:crypto";
const N = 80;
export function estimate(raw, guide) {
  if (
    raw.length !== 512 * 512 * 3 ||
    guide.sections.length !== 10 ||
    !guide.sections.every((x) => Number.isFinite(x) && x >= 0 && x <= 1) ||
    !(guide.ratio > 0.06 && guide.ratio < 2.2)
  )
    throw Error();
  const out = Buffer.alloc(37 + N * N * N);
  out.write("BDV1");
  out[4] = N;
  createHash("sha256").update(raw).digest().copy(out, 5);
  const active = (x, y) => {
    const idx = (y * 512 + x) * 3;
    return Math.max(Math.abs(raw[idx] - 127), Math.abs(raw[idx + 1] - 127), Math.abs(raw[idx + 2] - 127)) > 6;
  };
  // Input is a solver-isolated centred 512 px RGB cutout with 15% margin.
  let xmin = N,
    ymin = N,
    xmax = 0,
    ymax = 0;
  const mask = new Uint8Array(N * N);
  for (let y = 1; y < N - 1; y++)
    for (let x = 1; x < N - 1; x++) {
      let hits = 0;
      for (const dx of [-0.25, 0.25])
        for (const dy of [-0.25, 0.25])
          hits += active(Math.floor(((x + 0.5 + dx) * 512) / N), Math.floor(((y + 0.5 + dy) * 512) / N));
      if (hits < 2) continue;
      mask[y * N + x] = 1;
      xmin = Math.min(xmin, x);
      xmax = Math.max(xmax, x);
      ymin = Math.min(ymin, y);
      ymax = Math.max(ymax, y);
    }
  const span = Math.min(N - 4, (xmax - xmin + 1) * guide.ratio);
  for (let y = ymin; y <= ymax; y++) {
    const band = Math.min(9, Math.max(0, ((y - ymin + 0.5) / (ymax - ymin + 1)) * 10 - 0.5));
    const i = Math.floor(band),
      j = Math.min(9, i + 1);
    const width = guide.sections[i] * (1 - (band - i)) + guide.sections[j] * (band - i);
    // Estimate a section for each visible interval; avoid filling gaps in a source ray.
    for (let left = xmin; left <= xmax; ) {
      if (!mask[y * N + left]) {
        left++;
        continue;
      }
      let right = left + 1;
      while (right <= xmax && mask[y * N + right]) right++;
      for (let x = left; x < right; x++) {
        const u = (2 * (x + 0.5 - left)) / (right - left) - 1;
        const half = Math.max(1, Math.round(span * 0.5 * width * Math.pow(1 - u * u, 0.28)));
        for (let z = N / 2 - half; z < N / 2 + half; z++) out[37 + x + N * (N - 1 - y + N * z)] = 255;
      }
      left = right;
    }
  }
  return out;
}
