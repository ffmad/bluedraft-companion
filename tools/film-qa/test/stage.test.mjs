import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render, pcm24 } from '../src/stage/mix.mjs';
import { parseScene, RATE, families } from '../src/stage/scene.mjs';
import { path } from '../src/stage/acoustics.mjs';

function base(position = [0, 0, -3.43]) {
  return {
    schema: 'bluedraft.soundstage.v1',
    duration: 0.16,
    seed: 17,
    listener: { position: [0, 0, 0] },
    events: [{ id: 'click', at: 0.002, position, voice: 'pulse', duration: 0.04 }],
  };
}
const power = (x) => x.reduce((n, v) => n + v * v, 0);
const first = (x) => x.findIndex((y) => Math.abs(y) > 1e-6);
const sum = (x) => x.reduce((a, b) => a + b, 0);

test('causal propagation and fractional sample mass at 3.43 metres', () => {
  const a = render(base());
  assert.equal(first(a.l), 576);
  assert.deepEqual(a.l, a.r);
  const d = render(base([0, 0, -3.43 - 343 / (2 * RATE)]));
  assert.equal(first(d.l), 576);
  assert(Math.abs(d.l[577] - d.l[576]) < 1e-7);
  assert(Math.abs(sum(d.l) - sum(a.l)) / sum(a.l) < 0.002);
});
test('ears and lateral direction swap and attenuate with distance', () => {
  const a = render(base([-3.43, 0, 0])),
    b = render(base([3.43, 0, 0]));
  assert.deepEqual(a.l, b.r);
  assert.deepEqual(a.r, b.l);
  assert.equal(first(a.l), 563);
  assert.equal(first(b.l), 588);
  assert(power(a.l) > power(a.r) * 10);
  const c = render(base([0, 0, -1.715]));
  assert(power(c.l) > 3 * power(render(base()).l));
});
test('room images arrive at expected delay, screen damps direct path', () => {
  const s = base();
  s.room = { min: [-3, -1, -5], max: [3, 3, 3], walls: [0, 0, 0.61, 0, 0, 0], tail_db: -100 };
  const direct = render(base()),
    a = render(s),
    e = a.report.events[0];
  const delay = Math.hypot(3.43, 2) / 343;
  assert(Math.abs(e.reflections[0].delay_ms - delay * 1000) < 1e-6);
  assert.equal(first(a.l.map((x, i) => x - direct.l[i])), Math.floor(RATE * (0.002 + delay)));
  s.obstacles = [{ min: [-0.5, -0.1, -1.5], max: [0.5, 0.5, -1.2], loss_db: 15, cutoff_hz: 1200 }];
  const b = render(s);
  assert.equal(b.report.events[0].obstructed_fraction, 1);
  assert.equal(b.report.events[0].reflections[0].obstructed_fraction, 0);
  assert(power(b.l.subarray(0, 630)) < power(a.l.subarray(0, 630)) * 0.01);
});
test('moving listener and source use arrival clock including Doppler', () => {
  const test = base([
    [0, 0, 0, -3.43],
    [1, 0, 0, -37.73],
  ]);
  test.duration = 1;
  Object.assign(test.events[0], { voice: 'tone', pitch_hz: 1100, at: 0, duration: 0.9 });
  const audio = render(test);
  let rising = 0;
  for (let i = 9600; i < 33600; i++) if (audio.l[i] <= 0 && audio.l[i + 1] > 0) rising++;
  assert(Math.abs(rising - 500) <= 1, 'expected 1000 Hz, got ' + rising * 2);
  const s = base();
  s.listener.position = [
    [0, 0, 0, 0],
    [0.1, 0, 0, 3.43],
  ];
  const p = parseScene(s),
    way = path(p, p.events[0], 0);
  assert(Math.abs(way.t - 3.43 / (343 - 34.3)) < 1e-7);
});
test('stereo PCM24, deterministic voices and diffuse decay', () => {
  const input = base();
  input.duration = 2;
  input.room = { min: [-3, -1, -5], max: [3, 3, 3], tail_db: -15, decay_s: 0.4 };
  input.events = families
    .filter((f) => f !== 'recording')
    .map((voice, i) => ({
      id: voice,
      at: 0.02 + i * 0.025,
      duration: 0.21,
      position: [0.25, 0, -0.35],
      gain_db: 5,
      voice,
    }));
  const a = render(input),
    b = render(input);
  assert.deepEqual(a.l, b.l);
  assert(a.report.levels.peak_dbfs <= -1.19999);
  const late = power(a.l.subarray(25000, 32000));
  assert(late > 1e-10 && power(a.l.subarray(83000, 90000)) < 1e-7 * late);
  const wav = pcm24(a.l, a.r);
  assert.equal(wav.readUInt32LE(24), RATE);
  assert.equal(wav.readUInt16LE(34), 24);
  assert.equal(wav.length, 44 + 6 * RATE * 2);
});
test('a new event never changes the seed of earlier voices; invalid inputs rejected', () => {
  const s = base();
  s.events[0].voice = 'wood';
  const a = render(s);
  s.events.push({ ...s.events[0], id: 'other', at: 0.08 });
  assert.deepEqual(a.l.slice(0, 3600), render(s).l.slice(0, 3600));
  for (const bad of [
    { position: [NaN, 0, 3] },
    { at: -1 },
    { voice: 'recording', recording: '../bad.wav' },
    { voice: 'not-a-voice' },
    { gain: 20 },
    {
      position: [
        [0, 1, 0, 0],
        [0.01, 3, 0, 0],
      ],
    },
  ]) {
    const invalid = base();
    Object.assign(invalid.events[0], bad);
    assert.throws(() => render(invalid));
  }
});
