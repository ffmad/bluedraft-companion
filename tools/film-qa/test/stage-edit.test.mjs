import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { combine, planEdit, onCut, visibleCues, scoreAt } from '../src/stage/edit.mjs';
import { clock } from '../src/clock.mjs';
import { audition } from '../audition.mjs';
import { hash } from '../src/media.mjs';
test('highlights and recorded-build edit preserve sample locations and match the pre-cut fade', () => {
  const input = new Float32Array(32 * 48000);
  input.fill(0.5);
  input.fill(-0.5, 2.25 * 48000, 4 * 48000);
  const intro = 169 * 1600;
  const segments = clock({ edit: 'highlights', introFrames: 169 });
  const out = onCut(input, segments);
  assert.equal(out.length, 16 * 48000 + intro);
  assert.equal(out[intro - 1], 0);
  assert.equal(out[intro], 0.5);
  const cut = intro + 1.5 * 48000;
  assert.equal(out[cut - 2016], 0.5);
  assert.equal(out[cut - 1008], 0);
  assert.equal(out[cut], -0.5);
  const events = visibleCues(
    [
      { id: 'start', at: 0, duration: 0.3 },
      { id: 'omitted', at: 1.6, duration: 0.1 },
      { id: 'carry', at: 2.2, duration: 0.6 },
      { id: 'span', at: 21, duration: 4.8 },
    ],
    segments,
  );
  assert.deepEqual(
    events.map((e) => e.id),
    ['start', 'carry', 'span'],
  );
  assert.equal(events[1].carry, true);
  assert.equal(events[2].spans.length, 2);
  assert(Math.abs(events[1].at - cut / 48000) < 0.000001);
});
test('mismatched footage, model and camera cannot silently apply a score', () => {
  const info = { width: 1600, height: 900, start: 0, duration: 16 };
  const scene = { duration: 32, source: { assembly: 'assembly.glb', aspect: 16 / 9, sha256: 'a' } };
  const delivery = { checks: [], modelHash: 'a', edit: 'highlights', introFrames: 0 };
  assert.equal(planEdit(info, delivery, scene, true).length, 11);
  assert.throws(() => planEdit(info, { ...delivery, modelHash: 'b' }, scene, true), /SHA/);
  assert.throws(() => planEdit({ ...info, width: 400 }, delivery, scene, true), /aspect/);
  assert.throws(() => planEdit(info, delivery, scene, false), /duration/);
  assert.throws(() => planEdit(info, null, scene, true), /delivery/);
});
test('movie-bed alignment and uniform attenuation preserve mono and stems', () => {
  const a = scoreAt(
    {
      pcm: new Float32Array([0, 0.5, 1]),
      rate: 48000,
      channels: 1,
      gaps: [],
      segments: [{ t: 1, index: 0, count: 3 }],
    },
    4,
  );
  assert.deepEqual(a.l, a.r);
  assert.deepEqual([...a.l], [0, 0, 0.5, 1]);
  const b = { l: a.l.slice(), r: a.r.slice() };
  const c = combine(a, b, 1, 1);
  assert(c.report.trim_db < 0);
  assert(c.report.mix.peak_dbfs < -1.79);
  for (let i = 0; i < c.l.length; i++) assert(Math.abs(c.l[i] - a.l[i] - b.l[i]) < 1e-6);
});
test('real H.264 copy, no original audio, stereo roundtrip, local page and untrusted title', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'audition-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const source = join(folder, 'source.mp4'),
    output = join(folder, 'listen'),
    file = join(folder, 'stage.json');
  execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=240x134:r=30:d=1',
    '-an',
    '-c:v',
    'libx264',
    '-threads',
    '1',
    source,
  ]);
  const id = await hash(source);
  const scene = {
    schema: 'bluedraft.soundstage.v1',
    title: '</script><img src=x>',
    duration: 1,
    listener: { position: [0, 0, 0] },
    events: [{ id: 'water', voice: 'pour', at: 0.1, duration: 0.81, position: [0, 1, -0.5] }],
  };
  await writeFile(file, JSON.stringify(scene));
  const r = await audition(source, file, output, { copy: true, wav: true });
  const s = await readFile(join(output, 'index.html'), 'utf8');
  assert(!s.includes(scene.title));
  assert(s.includes('mix.mp4'));
  assert.equal(r.master_sha256, await hash(join(output, 'master.wav')));
  assert.equal(r.mix.frames, 30);
  assert.equal(r.max_pts_error_s, 0);
  assert.equal(r.audio.alignment.matched, 1);
  assert.equal(r.audio.alignment.medianLagMs, 0);
  const extract = (p) =>
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-i',
      p,
      '-map',
      '0:v',
      '-c:v',
      'copy',
      '-f',
      'h264',
      '-',
    ]);
  assert.deepEqual(extract(source), extract(join(output, 'mix.mp4')));
  assert.equal(await hash(source), id);
});
