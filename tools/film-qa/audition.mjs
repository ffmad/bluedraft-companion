#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile, lstat } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { loadSoundstage } from './soundstage.mjs';
import { resolveSource, inspect, verifyDelivery, round } from './src/media.mjs';
import { render, pcm24 } from './src/stage/mix.mjs';
import { RATE } from './src/stage/scene.mjs';
import { compareAudio, decodeAudio, levels } from './src/sound.mjs';
import { combine, onCut, planEdit, scoreAt, visibleCues } from './src/stage/edit.mjs';
import { verifyCapture } from './src/stage/receipt.mjs';
import { listenPage } from './src/stage/listen.mjs';
const usage =
  'node audition.mjs MOVIE_OR_DELIVERY --scene SCENE.json --out NEW_DIRECTORY [--title NAME] [--score WAV] [--score-clock | --capture capture.json] [--score-db=-4] [--effects-db=3] [--copy-picture] [--wav]';
const sha = (b) => createHash('sha256').update(b).digest('hex');
function encode(picture, mix, master, copy) {
  const video = copy
    ? ['-c:v', 'copy']
    : [
        '-vf',
        "scale=w='min(iw,960)':h='min(ih,960)':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,setsar=1",
        '-fps_mode',
        'passthrough',
        '-c:v',
        'libx264',
        '-threads:v',
        '3',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        'veryfast',
        '-crf',
        '19',
      ];
  return new Promise((ok, no) => {
    const ff = spawn(
      'ffmpeg',
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-n',
        '-xerror',
        '-protocol_whitelist',
        'file,pipe',
        '-threads',
        '2',
        '-filter_threads',
        '2',
        '-i',
        picture,
        '-f',
        'wav',
        '-i',
        'pipe:0',
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-map_metadata',
        '-1',
        '-map_chapters',
        '-1',
        ...video,
        '-c:a',
        'aac',
        '-b:a',
        '224k',
        '-movflags',
        '+faststart',
        mix,
      ],
      { stdio: ['pipe', 'ignore', 'pipe'], timeout: 300000 },
    );
    let error = '',
      pipe;
    ff.stderr.on('data', (s) => {
      error += s.toString().slice(0, 2000);
      error = error.slice(-4096);
    });
    ff.on('error', no);
    ff.stdin.on('error', (e) => {
      pipe = e;
    });
    ff.on('close', (c) => {
      if (c === 0 && !pipe) ok();
      else no(Error('FFmpeg encode: ' + (error || pipe || c)));
    });
    ff.stdin.end(master);
  });
}
async function externalScore(file, scene, segments) {
  const source = await resolveSource(file);
  if (source.dir || (await lstat(source.path)).size > 64 * 1024 * 1024)
    throw Error('Use a score WAV of at most 64 MiB');
  const bytes = await readFile(source.path);
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE')
    throw Error('Expected a WAV score');
  const audio = await decodeAudio(source, 0);
  const n = Math.round(scene.duration * RATE);
  if (audio.rate !== RATE || audio.samples !== n || audio.segments[0].t !== 0)
    throw Error('Score must be 48 kHz and exactly match the soundstage duration');
  const raw = scoreAt(audio, n);
  return {
    channels: { l: onCut(raw.l, segments), r: onCut(raw.r, segments) },
    info: { name: source.label, sha256: sha(bytes), channels: audio.channels, rate: RATE, samples: n },
  };
}

export async function audition(
  movie,
  scenePath,
  out,
  {
    scoreClock = false,
    score,
    capture,
    copy = false,
    wav = false,
    scoreDb = -4,
    effectsDb = 3,
    title,
  } = {},
) {
  const source = await resolveSource(movie),
    media = await inspect(source),
    info = media.info;
  if (copy && info.codec !== 'h264') throw Error('Use an H.264 source to copy the picture');
  const delivery = await verifyDelivery(media);
  const { input, recordings, receipt } = await loadSoundstage(scenePath);
  if (title !== undefined) {
    if (typeof title !== 'string' || title.length > 100 || !title.trim()) throw Error('Use a short title');
    input.title = title.trim();
  }
  if (capture && (scoreClock || delivery)) throw Error('Use a capture with its stand-alone clip only');
  const registration = capture ? await verifyCapture(capture, media, input) : null;
  const segments = registration?.segments ?? planEdit(info, delivery, input, scoreClock);
  const separate = score ? await externalScore(score, input, segments) : null;
  const stage = render(input, recordings);
  const fx = { l: onCut(stage.l, segments), r: onCut(stage.r, segments) };
  const music =
    separate?.channels ?? scoreAt(info.audio ? await decodeAudio(source, info.start) : null, fx.l.length);
  const mixed = combine(music, fx, scoreDb, effectsDb);
  const n = fx.l.length;
  const master = pcm24(mixed.l, mixed.r);
  await mkdir(dirname(resolve(out)), { recursive: true });
  await mkdir(out);
  if (wav) await writeFile(join(out, 'master.wav'), master, { flag: 'wx' });
  const path = join(out, 'mix.mp4');
  await encode(source.path, path, master, copy);
  const exportMedia = await inspect(await resolveSource(path));
  const result = exportMedia.info;
  const delta =
    result.frames === info.frames
      ? exportMedia.pts.reduce((m, x, i) => Math.max(m, Math.abs(x - media.pts[i])), 0)
      : Infinity;
  if (
    delta > 0.001 ||
    Math.abs(result.start - info.start) > 0.001 ||
    Math.abs(result.duration - info.duration) > 0.001
  )
    throw Error('Frame count, timing or duration changed on export');
  const audio = await decodeAudio(exportMedia.source, result.start);
  const check = levels(audio, result.duration);
  const pcm = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    pcm[2 * i] = mixed.l[i];
    pcm[2 * i + 1] = mixed.r[i];
  }
  const alignment = compareAudio(
    audio,
    { rate: RATE, channels: 2, segments: [{ index: 0, t: 0, count: n }], pcm },
    [{ start: 0, end: result.duration, sourceStart: 0 }],
  );
  if (check.overFullScaleSamples > 0) throw Error('AAC exceeds full scale. Lower mix gain.');
  if (
    audio.gaps.length ||
    audio.rate !== RATE ||
    audio.channels !== 2 ||
    Math.abs(audio.segments[0].t) > 48 ||
    Math.abs(audio.samples - n) > 2400 ||
    alignment.maxAbsoluteLagMs > 8
  )
    throw Error('Audio gaps, format or alignment changed on export');
  const cues = visibleCues(stage.report.events, segments);
  const report = {
    schema: 'bluedraft.audition.v1',
    scene: receipt,
    stage: stage.report,
    picture: info,
    sourceModel: registration?.model ?? delivery?.modelHash ?? null,
    capture: registration,
    score: separate?.info ?? null,
    mode: copy ? 'copy' : '960px review',
    clock: registration ? 'capture' : scoreClock ? 'score' : 'picture',
    segments,
    cues,
    gain: mixed.report,
    master_sha256: sha(master),
    mix: result,
    max_pts_error_s: round(delta),
    audio: {
      samples: audio.samples,
      start: audio.segments[0].t,
      alignment,
      peak: Math.max(...check.peak),
      tail_dbfs: check.tailPeakDbfs,
      over_full_scale_samples: check.overFullScaleSamples,
    },
  };
  const page = await listenPage({ scene: input, segments, cues, report, music, fx });
  for (const [name, data] of [
    ['mix.json', JSON.stringify(report, null, 2) + '\n'],
    ['index.html', page],
  ])
    await writeFile(join(out, name), data, { flag: 'wx' });
  return report;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { positionals: p, values: v } = parseArgs({
      allowPositionals: true,
      options: {
        scene: { type: 'string' },
        title: { type: 'string' },
        out: { type: 'string' },
        score: { type: 'string' },
        capture: { type: 'string' },
        'score-clock': { type: 'boolean' },
        'score-db': { type: 'string' },
        'effects-db': { type: 'string' },
        'copy-picture': { type: 'boolean' },
        wav: { type: 'boolean' },
        help: { type: 'boolean' },
      },
      allowNegative: true,
    });
    if (v.help) console.log(usage);
    else {
      if (p.length !== 1 || !v.out || !v.scene) throw Error(usage);
      const report = await audition(p[0], v.scene, v.out, {
        title: v.title,
        score: v.score,
        capture: v.capture,
        scoreClock: v['score-clock'],
        copy: v['copy-picture'],
        wav: v.wav,
        scoreDb: Number(v['score-db'] ?? -4),
        effectsDb: Number(v['effects-db'] ?? 3),
      });
      const a = report.audio.alignment;
      console.log(
        report.mix.frames,
        'frames ·',
        report.cues.length,
        'cues ·',
        a.matched + '/' + a.checked,
        'windows · max lag',
        a.maxAbsoluteLagMs ?? 'unknown',
        'ms ·',
        join(v.out, 'index.html'),
      );
      if (!a.matched) console.warn('No distinctive signal matches. Manual sync review required.');
    }
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
