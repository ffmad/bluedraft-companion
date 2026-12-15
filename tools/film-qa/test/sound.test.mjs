import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleClock, compareAudio, levels, soundIssues } from '../src/sound.mjs';

const rate = 24000;
function track(pcm, origin = 0, channels = 1) {
  const samples = pcm.length / channels;
  return {
    pcm,
    samples,
    channels,
    rate,
    segments: [{ t: origin, index: 0, count: samples }],
    timeResolutionMs: 1000 / rate,
    gaps: [],
  };
}
function noise(len) {
  let seed = 3509;
  return Float32Array.from({ length: len }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return ((seed >>> 9) / 8388608 - 0.5) * 0.8;
  });
}
const media = { info: { duration: 3 }, pts: [0, 0.5, 1, 1.5, 2, 2.5], keyframes: [0] };
const range = [{ start: 0, end: 3, sourceStart: 0 }];

test('sample clocks account for priming, quantization and missing packets', () => {
  const frames = [0, 20, 41, 84, 105].map((ms, i) => ({
    pts_time: String((7000 + ms) / 1000),
    nb_samples: i === 0 ? 960 : 1024,
  }));
  const r = sampleClock(frames, 48000, 0.001, 7);
  assert.equal(r.samples, 5056);
  assert.equal(r.gaps.length, 1);
  assert.equal(r.gaps[0].samples, 1024);
  assert.deepEqual(
    r.segments.map((x) => x.index),
    [0, 3008],
  );
  assert.throws(() => sampleClock([{ nb_samples: 100 }], rate, 1 / rate, 0));
  assert.throws(() => sampleClock([{ nb_samples: 1e8, pts_time: '0' }], rate, 1 / rate, 0));
});

test('native-sample correlation measures both signs and separates signal lag from timestamps', () => {
  const pcm = noise(rate * 3);
  for (const n of [-2001, -3, 0, 11, 831]) {
    const shifted = Float32Array.from(pcm, (_, i) => 0.51 * (pcm[i - n] ?? 0));
    const ref = track(pcm),
      actual = track(shifted, 237);
    const r = compareAudio(actual, ref, range);
    assert.deepEqual(
      r.windows.map((x) => x.lagSamples),
      [n + 237, n + 237, n + 237],
    );
    const issues = soundIssues({ ...levels(actual, 3), reference: r }, media);
    assert.equal(
      issues.some((x) => x.type === 'audioShift'),
      Math.abs(n + 237) > rate * 0.008,
    );
  }
});
test('edits compare each source region with the correct excerpt and skip the replay', () => {
  const master = noise(rate * 6);
  const movie = Float32Array.from([
    ...new Float32Array(rate),
    ...master.slice(rate * 4, rate * 5),
    ...master.slice(rate * 1.5, rate * 2.5),
  ]);
  const r = compareAudio(track(movie), track(master), [
    { start: 0, end: 1, sourceStart: -1 },
    { start: 1, end: 2, sourceStart: 4 },
    { start: 2, end: 3, sourceStart: 1.5 },
  ]);
  assert.deepEqual(
    r.windows.map((w) => [w.time, w.source, w.lagSamples]),
    [
      [1.5, 4.5, 0],
      [2.5, 2, 0],
    ],
  );
});
test('no trustworthy offset for a sine wave, silence, missing material or a different source', () => {
  for (const pcm of [
    new Float32Array(rate * 3),
    Float32Array.from({ length: rate * 3 }, (_, i) => 0.3 * Math.sin((i * Math.PI) / 60)),
  ]) {
    const r = compareAudio(track(pcm), track(pcm), range);
    assert.equal(r.medianLagMs, null);
    assert.equal(r.matched, 0);
    assert.equal(soundIssues({ ...levels(track(pcm), 3), reference: r }, media)[0].type, 'audioUncertain');
  }
  const a = track(noise(rate * 3));
  const r = compareAudio(a, track(a.pcm.slice(0, rate / 5)), range);
  assert.equal(r.windows[0].state, 'missing');
  const b = track(a.pcm.slice().reverse());
  assert.equal(compareAudio(a, b, range).matched, 0);
});
test('soundtrack summary counts over-range samples and missing sound separately from silence', () => {
  const f = track(Float32Array.from([1, -1, 0, 0, 1.2, -1.2, 0, 0]), 3, 2);
  const m = levels(f, 0.02);
  assert.equal(m.overFullScaleSamples, 1);
  assert.equal(m.correlationLR, -1);
  assert.equal(m.peak.at(-1), null);
  assert.equal(soundIssues(m, media)[0].type, 'audioStereo');
});
