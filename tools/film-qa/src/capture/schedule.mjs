// Uniform midpoint exposure. The central sample runs last for exact depth,
// focus, contact shadows and grade. Opposite pairs keep the centroid fixed.
export const defaultAngle = 172.8;
export function settings({
  samples = 9,
  fps = 30,
  shutter = defaultAngle,
  jitter = 0,
  iris = 0,
  native = false,
} = {}) {
  if (!Number.isInteger(samples) || samples < 1 || samples > 65 || samples % 2 !== 1)
    throw Error('Use an odd sample count from 1 to 65');
  if (!Number.isInteger(fps) || fps < 1 || fps > 120) throw Error('Use 1–120 frames per second');
  for (const [k, x, max] of [
    ['shutter', shutter, 360],
    ['jitter', jitter, 1],
    ['iris', iris, 80],
  ])
    if (!Number.isFinite(x) || x < 0 || x > max) throw Error(k + ' must be from 0 to ' + max);
  if (native && (samples !== 3 || iris || jitter || shutter !== defaultAngle))
    throw Error('Native export uses the standard 3 samples, aperture and shutter');
  if ((samples < 3 && (jitter || iris)) || (iris && samples < 9))
    throw Error('Use 3+ samples for jitter, 9+ for a physical iris');
  return { samples, fps, shutter, jitter, iris, native };
}
const frac = (n) => n - Math.floor(n);
export function exposureAt(t, cuts, config, duration = 32) {
  const { samples, fps, shutter, jitter, iris } = settings(config);
  if (!Number.isFinite(t) || t < 0 || t >= duration || !cuts.every(Number.isFinite))
    throw Error('Outside film timeline');
  const width = shutter / 360 / fps;
  const h = (samples - 1) / 2;
  const span = (h / samples) * width;
  const still =
    !(span > 0) ||
    t < span ||
    t + span >= duration ||
    cuts.some((c) => c >= t - span - 1e-12 && c <= t + span + 1e-12);
  const steps = [];
  if (!still || jitter > 0 || iris > 0) {
    for (let i = 1; i <= h; i++) {
      const angle = Math.PI * frac(i * 0.6180339887498948);
      const r = iris * 0.5 * Math.sqrt(frac((i - 0.5) * 0.7548776662466927));
      const ax = Math.cos(angle) * r,
        ay = Math.sin(angle) * r;
      const dx = jitter * (frac(i * 0.7548776662466927) - 0.5);
      const dy = jitter * (frac(i * 0.5698402909980532) - 0.5);
      for (const sign of [-1, 1]) {
        const at = still ? t : t + ((sign * i) / samples) * width;
        steps.push({ at, dx: sign * dx, dy: sign * dy, ax: sign * ax, ay: sign * ay });
      }
    }
  }
  steps.push({ at: t, dx: 0, dy: 0, ax: 0, ay: 0 });
  return steps;
}
export function parseFrames(v, fps = 30) {
  const out = [];
  if (!v) throw Error('Select frames by number, e.g. --frames 16,90-104');
  for (const s of v.split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(s),
      a = Number(m?.[1]),
      b = Number(m?.[2] ?? a);
    if (!m || b < a || b >= fps * 32 || !Number.isSafeInteger(a) || a <= out.at(-1))
      throw Error('Use increasing frame numbers within [0,32s)');
    for (let n = a; n <= b; n++) out.push(n);
  }
  return out;
}
