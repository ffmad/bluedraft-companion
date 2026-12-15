import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { loadSoundstage, produce } from '../soundstage.mjs';
import { hash } from '../src/media.mjs';
import { signal } from '../src/stage/voices.mjs';
import { decodeAudio } from '../src/sound.mjs';
import { render } from '../src/stage/mix.mjs';
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'film-stage-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
test('workshop, partial occultation, changing listener, stereo receiver, validated PCM and output protection', async (t) => {
  const dir = await temp(t);
  const file = fileURLToPath(new URL('../examples/traverse.json', import.meta.url));
  const dest = join(dir, 'mix');
  const r = await produce(file, dest);
  const wav = join(dest, 'stage.wav');
  assert.equal(await hash(wav), r.wav_sha256);
  assert.deepEqual(JSON.parse(await readFile(join(dest, 'stage.json'))), r);
  const a = await decodeAudio({ path: wav, label: 'mix' });
  assert.equal(a.rate, 48000);
  assert.equal(a.channels, 2);
  assert.equal(a.samples, 6 * 48000);
  assert.equal(a.gaps.length, 0);
  const motor = r.events[2];
  assert(motor.obstructed_fraction > 0.1 && motor.obstructed_fraction < 0.55);
  assert(motor.nearest_m + 1 < motor.farthest_m);
  assert(r.events[0].start_pan < -0.5);
  assert(r.events[4].start_pan > 0);
  await assert.rejects(produce(file, dest), /EEXIST/);
});
test('recording onset preserved, silence/short rejected, unsupported channels and escaping symlinks blocked', async (t) => {
  const dir = await temp(t),
    other = await temp(t);
  const wav = join(dir, 'cloth.wav'),
    file = join(dir, 'scene.json');
  const config = {
    schema: 'bluedraft.soundstage.v1',
    duration: 0.35,
    listener: { position: [0, 0, 0] },
    events: [
      {
        id: 'cloth',
        voice: 'recording',
        at: 0.02,
        position: [0.4, 0.3, -1.5],
        duration: 0.1,
        recording: 'cloth.wav',
      },
    ],
  };
  await writeFile(file, JSON.stringify(config));
  function make(p, channels = 1) {
    execFileSync('ffmpeg', [
      '-nostdin',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=312:sample_rate=48000:duration=0.14',
      '-ac',
      String(channels),
      p,
    ]);
  }
  make(wav);
  const a = await loadSoundstage(file);
  assert.equal(a.receipt.samples[0].sha256, await hash(wav));
  assert(render(a.input, a.recordings).report.levels.peak_dbfs > -40);
  const e = { id: 'test', recording: 'click.wav', voice: 'recording', length: 0.035 };
  const impulse = new Float32Array(1800);
  impulse[0] = 0.95;
  assert.equal(signal(e, 1, new Map([[e.recording, impulse]]))[0], impulse[0]);
  assert.throws(() => signal(e, 1, new Map([[e.recording, new Float32Array(1800)]])), /silent/);
  a.input.events[0].duration = 0.2;
  assert.throws(() => render(a.input, a.recordings), /too short/);
  make(join(dir, 'stereo.wav'), 2);
  config.events[0].recording = 'stereo.wav';
  await writeFile(file, JSON.stringify(config));
  await assert.rejects(loadSoundstage(file), /mono/);
  make(join(other, 'outside.wav'));
  await symlink(join(other, 'outside.wav'), join(dir, 'link.wav'));
  config.events[0].recording = 'link.wav';
  await writeFile(file, JSON.stringify(config));
  await assert.rejects(loadSoundstage(file), /outside scene/);
});
