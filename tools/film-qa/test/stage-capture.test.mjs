import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { alignCapture } from '../src/stage/receipt.mjs';
import { audition } from '../audition.mjs';
import { hash } from '../src/media.mjs';

const series = (count, fn) => Array.from({ length: count }, (_, i) => fn(i));
function pair() {
  const scene = {
    schema: 'bluedraft.soundstage.v1',
    title: 'Swing',
    duration: 2,
    listener: {
      position: series(61, (n) => [n / 30, n / 100, 1, 2]),
      right: series(61, (n) => [n / 30, 0, 1, 0]),
    },
    events: [
      { id: 'early', voice: 'tone', at: 0.1, duration: 0.1, position: [1, 0, 0] },
      { id: 'late', voice: 'pour', at: 1.2, duration: 0.72, position: [1, 0, 0] },
    ],
    source: { assembly: 'fixture.glb', sha256: 'f'.repeat(64), three: '187', aspect: 1, scale: 5, fps: 30 },
  };
  const media = {
    info: { width: 120, height: 120, duration: 1, start: 0, fps: 30, sha256: 'a'.repeat(64) },
    pts: series(30, (i) => i / 30),
  };
  const r = {
    schema: 'bluedraft.capture.v1',
    output: 'clip',
    input: { sha256: scene.source.sha256 },
    movie: { sha256: media.info.sha256 },
    config: { fps: 30 },
    renderer: { three: '187', backend: 'WebGPU' },
    frames: series(30, (i) => ({
      index: i + 30,
      seconds: (i + 30) / 30,
      position: [(i + 30) / 20, 5, 10],
      quaternion: [0, 0, Math.SQRT1_2, Math.SQRT1_2],
    })),
  };
  return { scene, media, r };
}
test('registers a camera move to the correct score excerpt and rejects silent mismatches', () => {
  const { scene, media, r } = pair();
  const check = () => alignCapture(media, scene, r);
  assert.deepEqual(check().segments, [{ start: 0, end: 1, sourceStart: 1, sourceEnd: 2 }]);
  assert.equal(check().max_position_um, 0);
  for (const [field, bad, pattern] of [
    ['position', [0, 5, 10], /frame 34/],
    ['quaternion', [0, 0, 0, 1], /frame 34/],
    ['index', 35, /frame or time/],
    ['seconds', 1.5, /frame or time/],
  ]) {
    const orig = r.frames[4][field];
    r.frames[4][field] = bad;
    assert.throws(check, pattern);
    r.frames[4][field] = orig;
  }
  r.movie.sha256 = 'f'.repeat(64);
  assert.throws(check, /movie/);
  r.movie.sha256 = media.info.sha256;
  r.input.sha256 = '0'.repeat(64);
  assert.throws(check, /assembly/);
});
test('external WAV and physical events share one verified capture clock and one audio encode', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'audition-clock-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const dest = (k) => join(folder, k);
  const write = (k, x) => writeFile(dest(k), JSON.stringify(x));
  const { scene, r } = pair();
  const ff = (filter, out, opts = []) =>
    execFileSync('ffmpeg', [
      '-nostdin',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      filter,
      ...opts,
      dest(out),
    ]);
  ff('testsrc2=s=120x120:r=30:d=1', 'source.mp4', ['-c:v', 'libx264', '-threads', '1']);
  ff("aevalsrc='if(gt(t,1),0.01*sin(2200*t*t),0)':s=48000:d=2", 'full.wav');
  ff('sine=duration=1:sample_rate=48000', 'cut.wav');
  r.movie.sha256 = await hash(dest('source.mp4'));
  await write('scene.json', scene);
  await write('capture.json', r);
  const play = (score) =>
    audition(dest('source.mp4'), dest('scene.json'), dest('review'), {
      copy: true,
      capture: dest('capture.json'),
      score: dest(score),
    });
  await assert.rejects(play('cut.wav'), /soundstage duration/);
  const result = await play('full.wav');
  assert.equal(result.score.sha256, await hash(dest('full.wav')));
  assert.equal(result.capture.sha256, await hash(dest('capture.json')));
  assert.equal(result.mix.frames, 30);
  assert.equal(result.audio.alignment.matched, 1);
  assert(result.gain.score.peak_dbfs > -50);
  assert.equal(result.cues.length, 1);
  assert.equal(result.cues[0].at, 0.2);
  assert.match(await readFile(dest('review/index.html'), 'utf8'), /"score":true/);
});
