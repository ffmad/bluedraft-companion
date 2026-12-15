import { test } from 'node:test';
import assert from 'node:assert/strict';
import { measure, diagnose, pickFrames } from '../src/analyze.mjs';
import { alignment, clock, toSource, fromSource, closest } from '../src/clock.mjs';
const make = (v, w = 8, h = 6) => Buffer.alloc(w * h * 3, v);

function strip(values, opts = {}) {
  const bandwidth = opts.fps ?? 30;
  const images = values.map((v) => make(v));
  const frames = images.map((b, i) => ({
    index: i,
    time: i / bandwidth,
    ...measure(b, 8, 6, images[i - 1], images[i - 2]),
  }));
  const video = { duration: frames.length / bandwidth, fps: bandwidth };
  return { frames, video, issues: diagnose(frames, video, null, null, opts) };
}
test('time mapping preserves cuts, skipped spans and negative build times', () => {
  const s = clock({ edit: 'highlights', introFrames: 169 });
  assert.equal(s.length, 12);
  assert.equal(toSource(s, 0), -5.633333);
  assert.equal(toSource(s, 5.633333), 0);
  assert.equal(toSource(s, 7.133333), 2.5);
  assert.equal(fromSource(s, 1.5), null);
  assert.equal(fromSource(s, 32), null);
  for (const segment of s)
    for (const t of [segment.start, segment.end - 0.033333]) {
      assert(Math.abs(fromSource(s, toSource(s, t)) - t) < 1e-6);
    }
});
test('align edits only where footage overlaps and leave the end of a shorter movie empty', () => {
  const media = (edit) => ({
    segments: clock({ edit, introFrames: 0 }),
    pts: Array.from({ length: edit === 'full' ? 960 : 480 }, (_, i) => i / 30),
    info: { fps: 30, duration: edit === 'full' ? 32 : 16 },
  });
  const a = media('full'),
    b = media('highlights');
  const links = alignment(a, b, 'score');
  assert.equal(links.filter(Boolean).length, 480);
  assert.equal(links[45], null);
  assert.equal(links[75].frame, 45);
  assert.equal(links[959].frame, 479);
  assert.equal(alignment(a, b, 'time')[480], null);
  assert.equal(closest([0, 1, 2], 0.5), 0);
  assert.throws(() => alignment(a, { ...b, segments: null }, 'score'));
});
test('identity cut is a reviewable edit, never a one-frame return', () => {
  const { issues } = strip([18, 19, 20, 142, 143, 144]);
  assert.deepEqual(
    issues.map((i) => [i.type, i.frame, i.severity]),
    [['splice', 3, 'cut']],
  );
  assert.equal(strip([18, 19, 20, 142, 143, 144], { cuts: [0.1] }).issues[0].severity, 'expected');
});
test('detects a one-frame flash and no spurious cuts', () => {
  const { issues } = strip([72, 74, 76, 255, 78, 80, 82]);
  assert.deepEqual(
    issues.map((i) => [i.type, i.frame]),
    [
      ['return', 3],
      ['whiteout', 3],
    ],
  );
});
test('one repeated pose, a static interval and a declared hold have distinct outcomes', () => {
  const values = [15, 21, 37, 37, 59, 82, 87, 88, 88, 88, 88, 88, 88, 88, 88, 88, 97];
  const { issues } = strip(values);
  assert(issues.some((i) => i.type === 'repeat' && i.frame === 3));
  assert(issues.some((i) => i.type === 'hold' && i.frame === 7 && i.lastFrame === 15));
  assert(!strip(values, { holds: [[7 / 30, 16 / 30]] }).issues.some((i) => i.type === 'hold'));
});
test('sustained low-amplitude flicker differs from an even pan', () => {
  assert(strip([90, 95, 90, 95, 90, 95, 90, 95]).issues.some((i) => i.type === 'flutter'));
  assert.equal(strip([90, 95, 100, 105, 110, 115, 120, 125]).issues.length, 0);
});
test('timestamps and contract mismatches are technical errors', () => {
  const { frames, video } = strip([90, 94, 98, 102, 106]);
  frames[2].time = frames[1].time;
  const issues = diagnose(frames, video, { checks: [{ name: 'Hash', ok: false }] }, null, { fps: 30 });
  assert(issues.every((i) => i.severity === 'error'));
  assert.deepEqual(
    issues.map((i) => i.type),
    ['integrity', 'timestamp', 'cadence'],
  );
});
test('luma alone cannot hide a chromatic fault', () => {
  const a = Buffer.alloc(144),
    b = Buffer.alloc(144);
  for (let i = 0; i < 144; i += 3) {
    a[i] = 180;
    b[i + 1] = 53;
  }
  const m = measure(b, 8, 6, a, null, a);
  assert(m.delta > 0.27 && m.referenceDelta === m.delta);
});
test('first, last, requested and adjacent sample frames are deterministic', () => {
  const movie = strip([20, 30, 43, 70, 50, 51, 52, 53, 55, 58, 62, 68, 73, 72, 89, 89, 94]);
  const config = { times: [0.1], count: 3, limit: 12 };
  const chosen = pickFrames(movie, config);
  assert.equal(chosen[0].frame, 0);
  assert.equal(chosen.at(-1).frame, movie.frames.length - 1);
  assert(chosen.some((e) => e.frame === 3));
  assert.deepEqual(pickFrames(movie, config), chosen);
});

import { localProbe } from '../src/regions.mjs';
test('local probe detects an isolated pop over a moving background and preserves source coordinates', () => {
  const w = 180,
    h = 110;
  const still = (x) => {
    const b = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++)
      for (let i = 0; i < w; i++)
        b.fill(35 + Math.floor((i + x) / 3), 3 * (y * w + i), 3 * (y * w + i + 1));
    return b;
  };
  const a = still(0),
    b = still(1),
    c = still(2);
  for (let y = 44; y < 50; y++) b.fill(212, 3 * (y * w + 90), 3 * (y * w + 95));
  const hit = localProbe(w, h, [72, 120, 360, 220])(a, b, c);
  assert.equal(hit.length, 1);
  assert.deepEqual(hit[0].rect, [252, 208, 10, 12]);
  assert.equal(hit[0].pixels, 30);
  assert(measure(b, w, h, a, null).delta < 0.004);
  const { video, frames } = strip([48, 50, 52, 54, 56]);
  frames[2].regions = hit;
  assert(diagnose(frames, video).some((i) => i.type === 'local' && i.frame === 2));
  assert(!diagnose(frames, video, null, null, { cuts: [3 / 30] }).some((i) => i.type === 'local'));
});
test('small object in motion, one-pixel noise, extended changes and whole-frame flashes are not local pops', () => {
  const w = 150,
    h = 96,
    probe = localProbe(w, h);
  function frame(x) {
    const f = make(78, w, h);
    for (let y = 12; y < 25; y++) f.fill(232, 3 * (w * y + x), 3 * (w * y + x + 2));
    return f;
  }
  assert.deepEqual(probe(frame(42), frame(44), frame(46)), []);
  const a = make(76, w, h),
    b = Buffer.from(a);
  b.fill(255, 59, 62);
  assert.deepEqual(probe(a, b, a), []);
  assert.deepEqual(probe(a, frame(28), frame(28)), []);
  assert.deepEqual(probe(a, make(175, w, h), a), []);
});

test('small object disappears exposing a pre-existing background colour, even beside the image border', () => {
  const w = 288,
    h = 162,
    probe = localProbe(w, h);
  const scene = make(102, w, h),
    missing = Buffer.from(scene);
  for (let j = 0; j < 5; j++) scene.fill(29, j * w * 3, (j * w + 6) * 3);
  assert.deepEqual(probe(scene, missing, scene)[0].rect, [0, 0, 6, 5]);
});

test('requested three-frame neighbourhoods are kept, clamped and de-duplicated before optional samples', () => {
  const d = strip([14, 24, 31, 39, 47, 57, 67, 71, 85, 86, 87], { fps: 10 });
  const options = { times: [], around: [0, 0.4, 0.5, 1], limit: 8, count: 3 };
  const keep = pickFrames(d, options);
  assert.deepEqual(
    keep.map((s) => s.frame),
    [0, 1, 3, 4, 5, 6, 9, 10],
  );
  assert.throws(() => pickFrames(d, { ...options, limit: 7 }), /limit/);
});
