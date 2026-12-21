// Explicit outline-only control for a new project. It never reads a part
// dictionary or supplies training marks. Compare the current image against
// itself using two spherical clusters seeded on the subject and the rim.
export function focusOutline(input, point) {
  const { width: w, height: h, vectors: v, raster } = input;
  const n = w * h,
    d = 384;
  if (!Number.isInteger(n) || n < 4 || v.length !== d * n) return;
  const xx = point ? (point[0] + 0.5) / raster.width : 0.5;
  const yy = point ? (point[1] + 0.5) / raster.height : 0.5;
  const f = new Float32Array(v.length),
    cls = new Uint8Array(n);
  for (let j = 0; j < n; j++) {
    let mag = 0;
    for (let k = j * d; k < (j + 1) * d; k++) mag += v[k] * v[k];
    if (!(mag > 1e-8 && Number.isFinite(mag))) return;
    const s = 1 / Math.sqrt(mag);
    for (let k = j * d; k < (j + 1) * d; k++) f[k] = v[k] * s;
    const x = ((j % w) + 0.5) / w,
      y = (Math.floor(j / w) + 0.5) / h;
    const gap = (x - xx) ** 2 + (y - yy) ** 2;
    const rim = Math.max(Math.abs(x - 0.5), Math.abs(y - 0.5)) > 0.435;
    cls[j] = gap < (point ? 0.11 : 0.22) ** 2 ? 2 : rim && gap > 0.17 ** 2 ? 1 : 0;
  }
  const scores = new Float32Array(n * 2),
    fg = new Float64Array(d),
    bg = new Float64Array(d);
  const prior = point ? new Float32Array(n) : null;
  for (let pass = 0; pass < 3; pass++) {
    fg.fill(0);
    bg.fill(0);
    for (let j = 0; j < n; j++)
      if (cls[j]) {
        const a = cls[j] === 1 ? bg : fg;
        for (let k = 0; k < d; k++) a[k] += f[j * d + k];
      }
    const pos = Math.hypot(...fg),
      neg = Math.hypot(...bg);
    if (!pos || !neg) return;
    for (let k = 0; k < d; k++) fg[k] = fg[k] / pos - bg[k] / neg;
    if (Math.hypot(...fg) < 0.1) return;
    for (let j = 0; j < n; j++) {
      let diff = 0;
      for (let k = 0; k < d; k++) diff += f[j * d + k] * fg[k];
      if (prior) {
        if (!pass) prior[j] = diff;
        // The explicit point should still matter after reassignment.
        diff = 0.5 * (diff + prior[j]) - 0.08;
      }
      cls[j] = diff > 0 ? 2 : 1;
      scores[j * 2 + 1] = Math.min(1, Math.max(0, diff + 0.5));
      scores[j * 2] = 1 - scores[j * 2 + 1];
    }
  }
  if (point && cls[Math.floor(yy * h) * w + Math.floor(xx * w)] !== 2) return;
  return { scores, width: w, height: h, roles: ["background", "subject"] };
}
