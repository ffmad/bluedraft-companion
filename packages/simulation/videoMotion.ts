// Local analysis for one moving mechanism seen by a fixed camera.
// Samples are normalized by the longer frame edge. No images leave this module.
export type PathSample = [number, number, number]; // seconds, horizontal, vertical
export interface SwingObservation {
  period: number;
  damping: number;
  cycles: number;
  checkError: number;
  defaultError: number;
}
type Image = Uint8ClampedArray;

function mean(a: number[]) {
  return a.reduce((s, x) => s + x, 0) / a.length;
}
function covariance(a: number[], b: number[]) {
  const x = mean(a),
    y = mean(b);
  return mean(a.map((v, i) => (v - x) * (b[i] - y)));
}
function median(a: number[]) {
  return a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
}

// A temporal median leaves articulated parts that revisit many different
// positions, without tracking a user's face, recognizing objects or using audio.
export function movingPath(frames: Image[], w: number, h: number, times: number[]): PathSample[] {
  if (
    frames.length < 72 ||
    frames.length > 260 ||
    frames.length !== times.length ||
    w * h > 40000 ||
    frames.some((f) => f.length !== w * h * 4)
  )
    return [];
  const background = new Uint8ClampedArray(w * h * 4);
  const samples = new Uint8Array(17);
  for (let i = 0; i < background.length; i += 4)
    for (let channel = 0; channel < 3; channel++) {
      // Slightly nonuniform spacing avoids aliasing a periodic source.
      for (let k = 0; k < 17; k++)
        samples[k] =
          frames[Math.round(((k + 0.36 * Math.sin(k * 4.1)) * (frames.length - 1)) / 17)][i + channel];
      background[i + channel] = samples.sort()[8];
    }

  const scale = Math.max(w, h);
  const path: PathSample[] = [];
  const counts: number[] = [];
  const border = Math.max(2, Math.round(scale * 0.045));
  for (let k = 0; k < frames.length; k++) {
    const pixels = frames[k];
    let count = 0,
      edges = 0,
      sx = 0,
      sy = 0,
      sxx = 0;
    for (let y = 0, p = 0; y < h; y++)
      for (let x = 0; x < w; x++, p += 4) {
        const dr = pixels[p] - background[p],
          dg = pixels[p + 1] - background[p + 1],
          db = pixels[p + 2] - background[p + 2];
        if (dr * dr + dg * dg + db * db < 3 * 24 * 24) continue;
        if (x < border || x >= w - border || y < border || y >= h - border) edges++;
        count++;
        sx += x;
        sy += y;
        sxx += x * x;
      }
    // Cuts, moving borders, multiple independent subjects or a changing camera.
    if (count > w * h * 0.22 || edges > w * h * 0.009) return [];
    if (count < w * h * 0.001 || edges > 0.2 * count || sxx / count - (sx / count) ** 2 > (scale * 0.14) ** 2)
      continue;
    counts.push(count);
    path.push([times[k], +(sx / count / scale).toFixed(5), +(sy / count / scale).toFixed(5)]);
  }
  const mass = median(counts);
  if (path.length < frames.length * 0.9 || counts.some((m) => m < mass * 0.23 || m > mass * 2.7)) return [];
  return path;
}

// Solve for centre and two quadratures of a decaying oscillation. The camera
// needn't see the release itself. Only rate transfers, never a pixel scale.
function fitAt(track: PathSample[], period: number, damping: number) {
  const cos: number[] = [],
    sin: number[] = [],
    observed: number[] = [];
  for (const [t, x] of track) {
    const q = (t * 2 * Math.PI) / period,
      r = Math.exp((-t * damping) / 2);
    sin.push(Math.sin(q) * r);
    cos.push(Math.cos(q) * r);
    observed.push(x);
  }
  const cc = covariance(cos, cos),
    ss = covariance(sin, sin),
    cs = covariance(cos, sin);
  const cy = covariance(cos, observed),
    sy = covariance(sin, observed);
  const det = cc * ss - cs * cs;
  const a = (cy * ss - sy * cs) / det,
    b = (sy * cc - cy * cs) / det;
  const c = mean(observed) - a * mean(cos) - b * mean(sin);
  const error = (rows: PathSample[], d = damping) =>
    Math.sqrt(
      mean(
        rows.map(([t, x]) => {
          const q = (t * 2 * Math.PI) / period;
          return (x - c - Math.exp((-t * d) / 2) * (a * Math.cos(q) + b * Math.sin(q))) ** 2;
        }),
      ),
    );
  return { period, damping, error, loss: error(track), centre: c, amplitude: Math.hypot(a, b) };
}

// Some cameras hold each exposure over several decoded frames. Treating a
// held frame as several instantaneous positions biases a phase fit. Only for
// this case, estimate decay from pairs of complete, opposite turning points.
// Validate both cadence and amplitude on new cycles in the final third.
function steppedSwing(
  train: PathSample[],
  check: PathSample[],
  centre: number,
  amplitude: number,
  period: number,
): SwingObservation | null {
  type Lobe = { peak: number; start: number; end: number; count: number };
  function peaks(rows: PathSample[]) {
    let repeats = 0;
    const lobes: Lobe[] = [];
    let lastChange = rows[0][0];
    let previous = rows[0];
    for (const p of rows) {
      const [t, x, y] = p;
      if (Math.hypot(previous[1] - x, previous[2] - y) < 0.002) {
        repeats++;
        if (t - lastChange > period * 0.45) return null;
      } else lastChange = t;
      previous = p;
      const v = x - centre;
      if (Math.abs(v) < amplitude * 0.12) continue;
      const prev = lobes.at(-1);
      if (!prev || Math.sign(v) !== Math.sign(prev.peak)) {
        lobes.push({ peak: v, start: t, end: t, count: 1 });
      } else {
        prev.end = t;
        prev.count++;
        if (Math.abs(v) > Math.abs(prev.peak)) prev.peak = v;
      }
    }
    // Boundary lobes may contain only a small part of the excursion.
    const full = lobes.slice(1, -1);
    if (repeats < rows.length * 0.28 || repeats > rows.length * 0.84) return null;
    if (full.some((a) => a.count < 3 || Math.abs(a.peak) < amplitude * 0.25)) return null;
    return full.map((a) => ({ v: a.peak, t: (a.start + a.end) / 2 }));
  }
  const a = peaks(train),
    b = peaks(check);
  const arc = check.map((r) => (r[1] - centre) ** 2);
  if (
    !(
      covariance(
        arc,
        check.map((r) => r[2]),
      ) < 0
    )
  )
    return null;
  if (!a || !b || a.length < 9 || b.length < 4) return null;
  const cadence = (seq: NonNullable<typeof a>) => {
    const t = seq.map((p) => p.t);
    const idx = seq.map((_, i) => i);
    return (2 * covariance(idx, t)) / covariance(idx, idx);
  };
  const measured = cadence(a);
  if (measured < 0.4 || measured > 3 || check.at(-1)![0] < 4.25 * measured) return null;
  if (Math.abs(measured / period - 1) > 0.1 || Math.abs(cadence(b) / measured - 1) > 0.12) return null;
  for (const seq of [a, b]) {
    if (seq.slice(1).some((p, i) => Math.abs(((p.t - seq[i].t) * 2) / measured - 1) > 0.33)) return null;
  }
  // A pair cancels a static offset in the optical centre. Differences never
  // span the training/validation boundary.
  const pairs = (seq: NonNullable<typeof a>) =>
    seq.slice(1).map((p, i) => ({
      t: (p.t + seq[i].t) / 2,
      y: Math.abs(p.v - seq[i].v) / 2,
    }));
  const fitted = pairs(a),
    held = pairs(b);
  const t = fitted.map((p) => p.t),
    log = fitted.map((p) => Math.log(p.y));
  const damping = (-2 * covariance(t, log)) / covariance(t, t);
  if (!(damping >= 0.01 && damping <= 0.85)) return null;
  const initial = Math.exp(mean(log) + (damping * mean(t)) / 2);
  const loss = (seq: typeof fitted, rate: number) =>
    Math.sqrt(mean(seq.map((p) => (p.y / initial - Math.exp((-rate * p.t) / 2)) ** 2)));
  const err = loss(held, damping),
    baseline = loss(held, 0.35);
  if (loss(fitted, damping) > 0.065 || err > 0.075 || err + 0.04 >= baseline || err >= baseline * 0.7)
    return null;
  return {
    period: +measured.toFixed(5),
    damping: +damping.toFixed(5),
    cycles: Math.floor(check.at(-1)![0] / measured),
    checkError: +err.toFixed(5),
    defaultError: +baseline.toFixed(5),
  };
}

// Estimate period from alternating crossings, then minimize training error.
// Reserve the final third for an independent-in-time check, never a second fit.
// This is one clip, not independent hardware trials or a calibrated constant.
export function observeSwing(raw: unknown): SwingObservation | null {
  if (
    !Array.isArray(raw) ||
    raw.length < 68 ||
    raw.length > 260 ||
    raw.some(
      (p, i) =>
        !Array.isArray(p) ||
        p.length !== 3 ||
        !p.every(Number.isFinite) ||
        p[0] < 0 ||
        p[0] > 16 ||
        p[1] < 0 ||
        p[1] > 1 ||
        p[2] < 0 ||
        p[2] > 1 ||
        (i > 0 && (p[0] - raw[i - 1][0] < 0.025 || p[0] - raw[i - 1][0] > 0.26)),
    )
  )
    return null;
  const track = (raw as PathSample[]).map(([t, x, y]): PathSample => [t - raw[0][0], x, y]);
  const duration = track.at(-1)![0];
  if (duration < 4) return null;
  const train = track.filter(([t]) => t < (duration * 2) / 3),
    check = track.slice(train.length);
  if (train.length < 44 || check.length < 20) return null;
  const x = train.map((p) => p[1]),
    y = train.map((p) => p[2]);
  const amplitude = (Math.max(...x) - Math.min(...x)) / 2;
  if (amplitude < 0.04 || amplitude > 0.46) return null;
  const frequencyCrossings: number[] = [];
  const centre = median([...x]);
  let sign = 0;
  for (let i = 1; i < train.length - 1; i++) {
    const v = (x[i - 1] + x[i] * 2 + x[i + 1]) / 4 - centre;
    if (Math.abs(v) < amplitude * 0.09) continue;
    if (sign !== Math.sign(v)) {
      if (sign) frequencyCrossings.push(train[i][0]);
      sign = Math.sign(v);
    }
  }
  if (frequencyCrossings.length < 5) return null;
  const half = frequencyCrossings.slice(1).map((t, i) => t - frequencyCrossings[i]);
  const t0 = mean(half) * 2;
  if (t0 < 0.4 || t0 > 3 || duration / t0 < 4.25 || half.some((h) => Math.abs((2 * h) / t0 - 1) > 0.39))
    return null;
  // A hanging mass rises on both sides of its rest position. Reject translating
  // objects and camera pans even if their horizontal path looks periodic.
  const u = x.map((t) => (t - centre) ** 2);
  const curvature = -covariance(u, y);
  if (!(curvature > 0 && curvature / Math.sqrt(covariance(u, u) * covariance(y, y)) > 0.52)) return null;
  let best = fitAt(train, t0, 0.1),
    step = t0 * 0.032,
    dragStep = 0.08;
  for (let k = 0; k < 5; k++) {
    const { period, damping } = best;
    for (let a = -4; a <= 4; a++)
      for (let b = -4; b <= 4; b++) {
        const d = damping + b * dragStep;
        if (d < 0 || d > 1.2) continue;
        const trial = fitAt(train, period + a * step, d);
        if (trial.loss < best.loss) best = trial;
      }
    step *= 0.32;
    dragStep *= 0.32;
  }
  const e = best.error(check) / best.amplitude,
    base = best.error(check, 0.35) / best.amplitude;
  if (
    !(
      best.loss < 0.115 * best.amplitude &&
      best.damping >= 0.01 &&
      best.damping <= 0.85 &&
      e < 0.16 &&
      e + 0.025 < base &&
      e < 0.8 * base
    )
  )
    return steppedSwing(train, check, centre, amplitude, t0);
  return {
    period: +best.period.toFixed(5),
    damping: +best.damping.toFixed(5),
    cycles: Math.floor(duration / best.period),
    checkError: +e.toFixed(5),
    defaultError: +base.toFixed(5),
  };
}

// A single horizontal opening with short pauses at both ends. Use the centre
// between moving edges, so a stationary backdrop never becomes a template.
// Keep timing only. An unknown camera cannot supply travel or friction in SI.
export function slidePath(frames: Image[], w: number, h: number, times: number[]): PathSample[] {
  if (
    frames.length < 23 ||
    frames.length > 260 ||
    frames.length !== times.length ||
    w * h > 40000 ||
    frames.some((f) => f.length !== w * h * 4)
  )
    return [];
  const out: PathSample[] = [];
  const scale = Math.max(w, h),
    border = Math.ceil(scale * 0.035);
  for (let k = 2; k < frames.length; k++) {
    const p = frames[k],
      q = frames[k - 2];
    let count = 0,
      edge = 0,
      sx = 0,
      sy = 0,
      sxx = 0,
      syy = 0;
    for (let y = 0, i = 0; y < h; y++)
      for (let x = 0; x < w; x++, i += 4) {
        const ds = (p[i] - q[i]) ** 2 + (p[i + 1] - q[i + 1]) ** 2 + (p[i + 2] - q[i + 2]) ** 2;
        if (ds < 3 * 30 ** 2) continue;
        if (x < border || x >= w - border || y < border || y >= h - border) edge++;
        count++;
        sx += x;
        sy += y;
        sxx += x * x;
        syy += y * y;
      }
    if (count > w * h * 0.14 || edge > w * h * 0.002) return [];
    if (count < Math.max(15, w * h * 0.00085)) continue;
    if (
      k < 4 ||
      k >= frames.length - 2 ||
      edge > 0.08 * count ||
      sxx / count - (sx / count) ** 2 > (scale * 0.17) ** 2 ||
      syy / count - (sy / count) ** 2 > (scale * 0.19) ** 2
    )
      return [];
    out.push([times[k - 1], +(sx / count / scale).toFixed(5), +(sy / count / scale).toFixed(5)]);
  }
  return out;
}
export function openingProgress(t: number, curve: number) {
  const x = Math.min(1, Math.max(0, t));
  const eased = curve > 0 ? x * x * (3 - 2 * x) : x * (2 - x);
  return x + Math.abs(curve) * (eased - x);
}
export function observeSlide(raw: unknown) {
  if (
    !Array.isArray(raw) ||
    raw.length < 14 ||
    raw.length > 82 ||
    raw.some(
      (p, i) =>
        !Array.isArray(p) ||
        p.length !== 3 ||
        !p.every(Number.isFinite) ||
        p[0] < 0 ||
        p[0] > 16 ||
        p[1] < 0 ||
        p[1] > 1 ||
        p[2] < 0 ||
        p[2] > 1 ||
        (i > 0 && (p[0] - raw[i - 1][0] < 0.025 || p[0] - raw[i - 1][0] > 0.12)),
    )
  )
    return null;
  const pts = raw as PathSample[];
  const first = pts[0],
    last = pts[pts.length - 1];
  const start = first[0],
    duration = last[0] - start;
  const span = last[1] - first[1];
  if (duration < 0.7 || duration > 4.5 || Math.abs(span) < 0.14 || Math.abs(span) > 0.8) return null;
  let backtrack = 0;
  for (let i = 1; i < pts.length; i++) {
    const step = (pts[i][1] - pts[i - 1][1]) / span;
    if (step > 0.21 || step < -0.055 || Math.abs(pts[i][2] - first[2]) > 0.04) return null;
    backtrack += Math.max(0, -step);
  }
  if (backtrack > 0.09) return null;
  // Alternate frames for selection and verification. Require a bounded
  // interpolation error on the unused frames and abstain on irregular motion.
  const loss = (curve: number, skip: number) => {
    const errors = pts
      .filter((_, i) => i % 2 === skip)
      .map(([t, x]) => (openingProgress((t - start) / duration, curve) - (x - first[1]) / span) ** 2);
    return Math.sqrt(mean(errors));
  };
  let curve = 0;
  for (let i = -10; i <= 10; i++) if (loss(i / 10, 0) < loss(curve, 0)) curve = i / 10;
  const checkError = loss(curve, 1);
  if (loss(curve, 0) > 0.038 || checkError > 0.044) return null;
  return {
    domain: "slide" as const,
    seconds: +duration.toFixed(4),
    curve,
    checkError: +checkError.toFixed(5),
  };
}
export function observeMotion(raw: unknown) {
  return observeSwing(raw) ?? observeSlide(raw);
}
