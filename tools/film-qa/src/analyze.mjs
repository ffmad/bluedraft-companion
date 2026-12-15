import { localProbe } from './regions.mjs';
import { pixels, round } from './media.mjs';
import { closest, toSource } from './clock.mjs';

export function summary(values) {
  const data = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!data.length) return null;
  const pct = (p) => round(data[Math.min(data.length - 1, Math.round((data.length - 1) * p))]);
  return {
    min: pct(0),
    p05: pct(0.05),
    p50: pct(0.5),
    p95: pct(0.95),
    max: pct(1),
    mean: round(data.reduce((x, y) => x + y, 0) / data.length),
  };
}

const luma = (b, i) => (b[i] * 54 + b[i + 1] * 183 + b[i + 2] * 19) >> 8;
export function measure(b, w, h, prev, before, ref) {
  const n = w * h;
  let ySum = 0,
    ySq = 0,
    black = 0,
    white = 0,
    edges = 0;
  let changed = 0,
    mad = 0,
    back = 0,
    flip = 0,
    reference = 0,
    peak = 0;
  const stride = w * 3;
  for (let j = 0, i = 0; j < n; j++, i += 3) {
    const y = luma(b, i);
    ySum += y;
    ySq += y * y;
    if (y < 5) black++;
    if (y > 250) white++;
    if (j >= w && j % w) edges += Math.abs(y - luma(b, i - stride)) + Math.abs(y - luma(b, i - 3));
    if (prev) {
      let d = 0;
      for (let k = i; k < i + 3; k++) {
        const cur = b[k] - prev[k];
        d += Math.abs(cur);
        if (before) {
          const old = prev[k] - before[k];
          back += Math.abs(b[k] - before[k]);
          if (cur * old < 0) flip += Math.min(Math.abs(cur), Math.abs(old));
        }
      }
      mad += d;
      if (d >= 18) changed++;
      if (d > peak) peak = d;
    }
    if (ref)
      reference +=
        Math.abs(b[i] - ref[i]) + Math.abs(b[i + 1] - ref[i + 1]) + Math.abs(b[i + 2] - ref[i + 2]);
  }
  return {
    luma: round(ySum / (255 * n)),
    contrast: round(Math.sqrt(Math.max(0, ySq / n - (ySum / n) ** 2)) / 255),
    edge: round(edges / (510 * (w - 1) * (h - 1))),
    black: round(black / n),
    white: round(white / n),
    delta: prev ? round(mad / (765 * n)) : null,
    changed: prev ? round(changed / n) : null,
    peak: prev ? round(peak / 765) : null,
    twoStep: before ? round(back / (765 * n)) : null,
    reverse: before ? round(flip / (765 * n)) : null,
    ...(ref ? { referenceDelta: round(reference / (765 * n)) } : {}),
  };
}

export async function scan(media, reference, links, options = {}) {
  const { mw, mh, pts } = media;
  const probe = options.local ? localProbe(mw, mh, media.crop) : null;
  const sameSize = reference && reference.mw === mw && reference.mh === mh;
  const iter = sameSize ? pixels(reference)[Symbol.asyncIterator]() : null;
  let prev = null,
    before = null,
    ref = null,
    refIndex = -1;
  const frames = [];
  let first;
  try {
    for await (const image of pixels(media)) {
      const i = frames.length;
      first ??= image;
      const match = links[i];
      if (iter && match) {
        if (match.frame < refIndex)
          throw Error('Comparison needs monotonically ordered presentation times');
        while (refIndex < match.frame) {
          const out = await iter.next();
          if (out.done) throw Error('Reference movie ended before matched frame');
          ref = out.value;
          refIndex++;
        }
      }
      const state = measure(image, mw, mh, prev, before, match ? ref : null);
      if (probe && before) {
        const regions = probe(before, prev, image);
        if (regions.length) frames[i - 1].regions = regions;
      }
      frames.push({
        index: i,
        time: pts[i],
        score: toSource(media.segments, pts[i]),
        ...state,
        ...(reference ? { match } : {}),
      });
      before = prev;
      prev = image;
    }
  } finally {
    if (iter) await iter.return();
  }
  if (frames.length !== pts.length) throw Error('Probe and decoder disagree about frame count');
  const wrap = measure(first, mw, mh, prev, null, null);
  return { frames, seamDelta: wrap.delta };
}

function groups(flags, minimum = 1) {
  const out = [];
  let start = -1;
  for (let i = 0; i <= flags.length; i++) {
    if (flags[i] && start < 0) start = i;
    if (!flags[i] && start >= 0) {
      if (i - start >= minimum) out.push([start, i - 1]);
      start = -1;
    }
  }
  return out;
}

export const descriptions = {
  integrity: 'File or build evidence disagrees with the delivery record.',
  fps: 'Measured rate differs from the requested export rate.',
  duration: 'Decoded duration differs from the expected length.',
  timestamp: 'Presentation timestamp repeats or runs backwards.',
  cadence: 'Displayed interval differs from the nominal frame duration.',
  blackout: 'Nearly black picture. Check the intended fade or background.',
  whiteout: 'Nearly white picture. Check the intended flash or transition.',
  hold: 'A run of nearly identical frames. Check whether the hold is intentional.',
  repeat: 'A single repeated pose interrupts visible movement.',
  return: 'A full-frame change reverses immediately. Check for an isolated bad frame.',
  local:
    'Colour changes for one frame in this area. Check the adjacent frames for a pop or an intended effect.',
  flutter: 'Repeated rapid colour reversals. Inspect camera motion, shimmering detail or lighting.',
  splice: 'Large isolated change. Inspect as a potential editorial cut.',
  seam: 'Last and first poses differ more than a typical moving frame.',
  audio: 'An audio track is present but its sampled signal is silent.',
  clipping: 'Decoded audio reaches full scale. Inspect the original mix for clipping.',
  different: 'Large difference from the aligned reference. Confirm the revision.',
};

export function diagnose(frames, info, delivery, audio, options = {}) {
  const { fps, duration } = info;
  const issues = [];
  const last = frames.length - 1;
  const add = (type, from, to = from, value = null, severity = 'review', detail = '') => {
    issues.push({
      type,
      severity,
      frame: from,
      lastFrame: to,
      time: frames[from].time,
      end: frames[to + 1]?.time ?? duration,
      value,
      ...(detail ? { detail } : {}),
    });
  };
  for (const c of delivery?.checks ?? []) if (!c.ok) add('integrity', 0, 0, null, 'error', c.name);
  const rate = options.fps || (delivery ? 30 : info.nominalFps || fps);
  if (options.fps && Math.abs(fps - options.fps) > 0.01) add('fps', 0, 0, fps, 'error');
  if (options.duration && Math.abs(duration - options.duration) > 0.5 / rate)
    add('duration', 0, 0, duration, 'error');
  if (audio?.rmsDbfs === '-inf' || audio?.rmsDbfs < -84) add('audio', 0, 0, audio.rmsDbfs);
  if (audio?.peakDbfs >= 0) add('clipping', 0, 0, audio.peakDbfs);
  const pts = frames.map((f) => f.time);
  const cutKeys = new Set((options.cuts ?? []).map((t) => closest(pts, t)));
  const held = (t) => (options.holds ?? []).some(([a, b]) => a <= t && t < b);
  const cadence = Array(frames.length).fill(false);
  const freeze = Array(frames.length).fill(false);
  const cuts = new Set(cutKeys);
  const flashed = new Set();
  for (let i = 1; i <= last; i++) {
    const f = frames[i],
      p = frames[i - 1],
      n = frames[i + 1],
      dt = round(f.time - p.time);
    f.interval = dt;
    if (dt <= 0) add('timestamp', i, i, dt, 'error');
    else if (Math.abs(dt * rate - 1) > 0.16) cadence[i] = true;
    if (!cutKeys.has(i) && !held(f.time) && f.delta < 0.00035 && f.changed < 0.0005) freeze[i] = true;
    if (!n || cutKeys.has(i) || cutKeys.has(i + 1)) continue;
    if (
      Math.min(f.delta, n.delta) > 0.042 &&
      n.twoStep < Math.min(f.delta, n.delta) * 0.27 &&
      f.changed > 0.09
    ) {
      flashed.add(i);
      add('return', i, i, f.delta);
    }
  }
  for (const [a, b] of groups(cadence))
    add('cadence', a, b, frames[a].interval, options.fps || delivery ? 'error' : 'review');
  for (const kind of ['black', 'white']) {
    for (const [a, b] of groups(frames.map((f) => f[kind] > 0.987)))
      add(kind === 'black' ? 'blackout' : 'whiteout', a, b, frames[a][kind]);
  }
  for (const [a, b] of groups(freeze)) {
    if (b - a + 1 >= Math.max(2, Math.ceil((options.freeze ?? 0.2) * fps)))
      add('hold', a - 1, b, b - a + 2);
    else if (
      a >= 2 &&
      b < last &&
      frames[a - 1].delta > 0.004 &&
      frames[b + 1].delta > 0.004 &&
      !cutKeys.has(a - 1) &&
      !cutKeys.has(b + 1)
    )
      add('repeat', a, b, b - a + 1);
  }
  for (let i = 1; i <= last; i++) {
    const f = frames[i];
    if (flashed.has(i) || flashed.has(i - 1)) continue;
    const neighbors = [];
    for (let j = Math.max(1, i - 3); j <= Math.min(last, i + 3); j++)
      if (i !== j) neighbors.push(frames[j].delta);
    const base = summary(neighbors)?.p50 ?? 0;
    if (cutKeys.has(i) || (f.delta > 0.048 && f.delta > base * 3.5 && f.changed > 0.17)) {
      cuts.add(i);
      add('splice', i, i, f.delta, cutKeys.has(i) ? 'expected' : 'cut');
    }
  }
  for (let i = 1; i < last; i++) {
    const regions = frames[i].regions;
    if (!regions) continue;
    // A declared or detected cut occupies the boundary before frame i.
    if (cuts.has(i) || cuts.has(i + 1) || flashed.has(i)) {
      delete frames[i].regions;
      continue;
    }
    const [x, y, width, height] = regions[0].rect;
    add('local', i, i, regions[0].strength, 'review', width + ' × ' + height + ' px near ' + x + ', ' + y);
    issues.at(-1).regions = regions;
  }
  const flicker = frames.map((f, i) => {
    if (i < 2 || cuts.has(i) || cuts.has(i - 1)) return false;
    return f.reverse > 0.005 && f.reverse > Math.max(f.delta, frames[i - 1].delta) * 0.44;
  });
  for (const [a, b] of groups(flicker, 3))
    add('flutter', a - 2, b, summary(frames.slice(a, b + 1).map((f) => f.reverse)).mean);
  for (const [a, b] of groups(
    frames.map((f) => f.referenceDelta != null && f.referenceDelta > (options.difference ?? 0.08)),
  ))
    add('different', a, b, summary(frames.slice(a, b + 1).map((f) => f.referenceDelta)).max);
  // Use motion immediately around the join. A hard cut elsewhere in a short
  // clip must not raise the loop threshold enough to hide a visible jump.
  const opening = summary(frames.slice(1, 6).map((f) => f.delta))?.p50 || 0;
  const ending = summary(frames.slice(-5).map((f) => f.delta))?.p50 || 0;
  if (options.loop && options.seamDelta > Math.max(0.015, opening * 1.8, ending * 1.8))
    add('seam', last, last, options.seamDelta);
  const levels = ['error', 'review', 'cut', 'expected'];
  issues.sort((a, b) => a.frame - b.frame || levels.indexOf(a.severity) - levels.indexOf(b.severity));
  return issues;
}

export function pickFrames(analysis, options) {
  const { frames, issues, video } = analysis;
  const pts = frames.map((f) => f.time),
    last = frames.length - 1;
  const selected = new Map();
  const exact = new Set(options.times.map((t) => closest(pts, t)));
  for (const t of options.around ?? []) {
    const i = closest(pts, t);
    for (const n of [i - 1, i, i + 1]) if (n >= 0 && n <= last) exact.add(n);
  }
  if (exact.size > options.limit) throw Error('Increase --limit to fit the requested frame neighbourhoods');
  const add = (n, tag) => {
    if (n < 0 || n > last) return;
    const entry = selected.get(n);
    if (entry) {
      if (!entry.includes(tag)) entry.push(tag);
    } else if (selected.size < options.limit) selected.set(n, [tag]);
  };
  for (const t of options.times) {
    if (t < 0 || t >= video.duration) throw Error('Time outside movie: ' + t);
    add(closest(pts, t), 'selected');
  }
  for (const t of options.around ?? []) {
    const i = closest(pts, t);
    for (const n of [i - 1, i, i + 1]) add(n, 'around');
  }
  add(0, 'start');
  add(last, 'end');
  const samples = Math.min(options.count, frames.length);
  for (let i = 1; i < samples - 1; i++) add(closest(pts, (video.duration * i) / (samples - 1)), 'strip');
  for (const severity of ['error', 'review', 'cut', 'expected']) {
    for (const issue of issues.filter((x) => x.severity === severity)) {
      for (const n of [issue.frame, issue.frame - 1, issue.lastFrame, issue.lastFrame + 1])
        add(n, issue.type);
    }
  }
  return [...selected].sort((a, b) => a[0] - b[0]).map(([i, tags]) => ({ frame: i, time: pts[i], tags }));
}
