#!/usr/bin/env node
import { readFile, stat, realpath, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve, dirname, relative, isAbsolute, sep, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseScene, RATE } from './src/stage/scene.mjs';
import { render, pcm24 } from './src/stage/mix.mjs';
import { hash } from './src/media.mjs';
import { decodeAudio } from './src/sound.mjs';
const sha256 = (v) => createHash('sha256').update(v).digest('hex');
export async function loadSoundstage(file) {
  const path = await realpath(file),
    dir = dirname(path);
  const s = await stat(path);
  if (!s.isFile() || s.size > 8 * 1024 * 1024) throw Error('Scene JSON must be a regular file up to 8 MiB');
  const bytes = await readFile(path);
  const input = JSON.parse(bytes.toString('utf8'));
  const scene = parseScene(input),
    recordings = new Map(),
    samples = [];
  let sum = 0;
  for (const e of scene.events) {
    const name = e.recording;
    if (!name || recordings.has(name)) continue;
    if (samples.length >= 64) throw Error('Use at most 64 distinct WAVs');
    const samplePath = await realpath(resolve(dir, name)),
      rel = relative(dir, samplePath);
    if (isAbsolute(rel) || rel.startsWith('..' + sep) || rel === '..')
      throw Error('Recording outside scene folder');
    const st = await stat(samplePath);
    if (!st.isFile() || st.size > 48 * 1024 * 1024) throw Error('Use regular WAV files up to 48 MiB');
    const magic = (await readFile(samplePath)).subarray(0, 12);
    if (magic.toString('ascii', 0, 4) !== 'RIFF' || magic.toString('ascii', 8, 12) !== 'WAVE')
      throw Error('Not a WAV file');
    const a = await decodeAudio({ path: samplePath, label: name });
    if (a.channels !== 1 || a.rate !== RATE || a.gaps.length)
      throw Error('Use continuous mono 48 kHz WAV files');
    sum += a.samples;
    if (sum > RATE * 600) throw Error('Recordings exceed ten minutes');
    recordings.set(name, a.pcm);
    samples.push({ path: name, sha256: await hash(samplePath), samples: a.samples });
  }
  return { input, recordings, receipt: { name: basename(path), sha256: sha256(bytes), samples } };
}
export async function produce(file, out) {
  const { input, recordings, receipt } = await loadSoundstage(file);
  const { l, r, report } = render(input, recordings);
  const wav = pcm24(l, r);
  Object.assign(report, { scene: receipt, wav_sha256: sha256(wav) });
  await mkdir(dirname(resolve(out)), { recursive: true });
  await mkdir(out);
  await writeFile(join(out, 'stage.wav'), wav, { flag: 'wx' });
  await writeFile(join(out, 'stage.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  return report;
}
const help = 'node soundstage.mjs SCENE.json --out NEW_DIRECTORY';
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { positionals: p, values: v } = parseArgs({
      allowPositionals: true,
      options: { out: { type: 'string' }, help: { type: 'boolean' } },
    });
    if (v.help) console.log(help);
    else {
      if (p.length !== 1 || !v.out) throw Error(help);
      const a = await produce(p[0], v.out);
      console.log(
        a.title,
        '·',
        a.events.length,
        'cues ·',
        a.duration,
        's · peak',
        a.levels.peak_dbfs,
        'dBFS ·',
        a.wav_sha256,
      );
      if (a.inaudible_late_events.length) console.warn('No arrival in range', a.inaudible_late_events);
    }
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
