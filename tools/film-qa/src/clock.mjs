import { round } from './media.mjs';

// Mirror the edit list in src/creation/edit.ts. Keep the score mapping opt-in.
// A boundary is owned by the shot to its right. Source times can be negative
// while a delivery is still showing a recorded build.
export const HIGHLIGHTS = [
  [0, 1.5],
  [2.5, 5.5],
  [7.5, 9.5],
  [11.5, 12.5],
  [13.5, 15],
  [16.5, 17.5],
  [18.5, 19.5],
  [22, 23],
  [24, 25],
  [26, 26.5],
  [29.5, 32],
];
export function clock(delivery) {
  if (
    !delivery ||
    !['full', 'highlights'].includes(delivery.edit) ||
    !Number.isSafeInteger(delivery.introFrames) ||
    delivery.introFrames < 0
  )
    return null;
  const intro = round(delivery.introFrames / 30);
  const spans = delivery.edit === 'full' ? [[0, 32]] : HIGHLIGHTS;
  let p = intro;
  const segments = [];
  if (intro) segments.push({ start: 0, end: intro, sourceStart: -intro, sourceEnd: 0 });
  for (const [start, end] of spans) {
    segments.push({ start: p, end: round(p + end - start), sourceStart: start, sourceEnd: end });
    p = round(p + end - start);
  }
  return segments;
}

export function toSource(segments, time) {
  const s = segments?.find((s) => s.start <= time && time < s.end);
  return s ? round(s.sourceStart + time - s.start) : null;
}
export function fromSource(segments, time) {
  if (time === null) return null;
  const s = segments?.find((s) => s.sourceStart <= time && time < s.sourceEnd);
  return s ? round(s.start + time - s.sourceStart) : null;
}

export function closest(pts, t) {
  let lo = 0,
    hi = pts.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (pts[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && (lo === pts.length || t - pts[lo - 1] <= pts[lo] - t + 1e-9)) lo--;
  return lo;
}

export function alignment(a, b, align) {
  if (!b) return [];
  if (align === 'score' && (!a.segments || !b.segments))
    throw Error('Score alignment needs two valid Companion edit descriptions');
  const result = [];
  for (const t of a.pts) {
    const score = toSource(a.segments, t);
    const seek = align === 'score' ? fromSource(b.segments, score) : t;
    if (seek == null || seek < 0 || seek >= b.info.duration) {
      result.push(null);
      continue;
    }
    const index = closest(b.pts, seek);
    const offset = round(b.pts[index] - seek);
    const otherScore = toSource(b.segments, b.pts[index]);
    if (
      Math.abs(offset) > 0.55 / b.info.fps ||
      (align === 'score' && (otherScore === null || Math.abs(otherScore - score) > 0.55 / b.info.fps))
    ) {
      result.push(null);
      continue;
    }
    result.push({ frame: index, time: b.pts[index], offset });
  }
  return result;
}
