import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parse } from '../capture.mjs';
import { movieEncoder } from '../src/capture/encoder.mjs';
import { inspect, resolveSource } from '../src/media.mjs';
import { adapt } from '../src/capture/bundle.mjs';
import { settings, exposureAt, parseFrames } from '../src/capture/schedule.mjs';
import { shear } from '../src/capture/optics.mjs';
const tiny = (a, b = 0) => assert(Math.abs(a - b) < 1e-12);
test('all odd shutter groups resolve central depth last with zero temporal and lens bias', () => {
  for (let n = 1; n <= 65; n += 2) {
    const config = settings({ samples: n, iris: n >= 9 ? 6 : 0, jitter: n > 1 ? 0.88 : 0 });
    const list = exposureAt(1, [0, 2], config);
    assert.equal(list.length, n);
    for (const f of ['at', 'dx', 'dy', 'ax', 'ay'])
      tiny(list.reduce((v, p) => v + p[f], 0) / n, f === 'at' ? 1 : 0);
    for (const p of list) {
      assert(Math.abs(p.at - 1) < 0.008);
      assert(Math.hypot(p.ax, p.ay) <= config.iris / 2);
      assert(Math.max(Math.abs(p.dx), Math.abs(p.dy)) < 0.5);
    }
    assert.deepEqual(list.at(-1), { at: 1, dx: 0, dy: 0, ax: 0, ay: 0 });
  }
  const a = exposureAt(12, [0], settings({ samples: 3 })).map((k) => k.at);
  assert.deepEqual(a, [12 - 0.16 / 30, 12 + 0.16 / 30, 12]);
});
test('sample windows never straddle cuts and stationary jitter keeps time fixed', () => {
  const cuts = [0, 3.1555, 4, 8.777, 14.79998];
  for (const fps of [24, 30, 60, 120]) {
    const c = settings({ fps, samples: 15, shutter: 360 });
    for (let f = 0; f < 32 * fps; f++) {
      const t = f / fps;
      const seq = exposureAt(t, cuts, c);
      for (const p of seq) {
        assert(p.at >= 0 && p.at < 32);
        assert.equal(
          cuts.findLastIndex((k) => k <= t),
          cuts.findLastIndex((k) => k <= p.at),
        );
      }
    }
    assert.equal(exposureAt(4, cuts, c).length, 1);
    assert.equal(exposureAt(4 - 7 / (15 * fps), cuts, c).length, 1);
    const group = exposureAt(4, cuts, { ...c, jitter: 0.5 });
    assert(group.length === 15 && group.every((p) => p.at === 4));
  }
});
test('aperture offsets preserve each point on the focus plane; nearer projection has exact parallax', () => {
  for (const x of [2, 0.06, 65]) {
    const p = { ax: 3, ay: -0.4, dx: 0, dy: 0 },
      k = shear(p, 1.43, 2, 1920, 1080, x, 0.5 * x);
    const f = 0.5 * x;
    tiny((1.43 * (x - k.x)) / f - k.sx, (1.43 * x) / f);
    tiny((2 * (x - k.y)) / f - k.sy, (2 * x) / f);
    tiny((1.43 * (x - k.x)) / (f / 2) - k.sx - (1.43 * x) / (f / 2), (-1.43 * 0.003) / 0.5);
  }
  const a = shear({ dx: 0.15, dy: 0.22, ax: 0, ay: 0 }, 1, 1, 800, 600, 1, 4);
  tiny(-a.sx * 400, 0.15);
  tiny(-a.sy * 300, 0.22);
});
test('capture requires reviewed lens, finite frame plan and supported sizes', () => {
  assert.throws(() => adapt('new shader'), /changed/);
  assert.deepEqual(parseFrames('1,26-29,33'), [1, 26, 27, 28, 29, 33]);
  const args = ['a.glb', '--out', 'new'];
  const k = parse([...args, '--frames', '0', '--native']);
  assert.equal(k.config.samples, 3);
  for (const s of ['-2', '', '2-1', '2,2', '960', '0,88-94,90']) assert.throws(() => parseFrames(s));
  for (const s of [
    ['--size', '4096x4096'],
    ['--fps', '0'],
    ['--samples', '8'],
    ['--native', '--samples', '5'],
    ['--graphics', 'test'],
    ['--iris-mm', 'NaN'],
    ['--shutter', '361'],
    ['--clip'],
  ])
    assert.throws(() => parse([...args, '--frames', '1,4', ...s]));
});
test('real streaming encoder preserves exact frame count, colorspace tags and frame cadence', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'capture-movie-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const png = execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=176x100:r=24',
    '-frames:v',
    '1',
    '-threads',
    '1',
    '-c:v',
    'png',
    '-f',
    'image2pipe',
    '-',
  ]);
  const path = join(dir, 'test.mp4');
  const enc = movieEncoder(path, 24);
  try {
    for (let i = 0; i < 13; i++) await enc.write(png);
    await enc.end();
  } finally {
    enc.abort();
  }
  const m = await inspect(await resolveSource(path));
  assert.equal(m.info.frames, 13);
  assert.equal(m.info.fps, 24);
  assert(m.pts.every((p, i) => Math.abs(p - i / 24) < 1e-6));
  const ff = JSON.parse(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'stream=color_space,color_transfer,color_primaries',
      '-of',
      'json',
      path,
    ]),
  );
  assert.equal(ff.streams[0].color_transfer, 'iec61966-2-1');
  assert.equal(ff.streams[0].color_space, 'bt709');
});
