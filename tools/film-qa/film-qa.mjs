#!/usr/bin/env node
import { lstat, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveSource, inspect, snapshots, audioStats, verifyDelivery } from './src/media.mjs';
import { alignment, clock } from './src/clock.mjs';
import { diagnose, scan, pickFrames, descriptions, summary } from './src/analyze.mjs';
import { writeReport } from './src/report.mjs';
import { soundReview, soundIssues } from './src/sound.mjs';

const help = [
  'Offline Creation Film review',
  '',
  'node film-qa.mjs MOVIE_OR_DELIVERY --out NEW_DIRECTORY [options]',
  '',
  '  --against PATH     Second local movie or Companion export directory',
  '  --align MODE       time (default) or score for two Companion edits',
  '  --times LIST       Extra sample times in seconds, comma-separated',
  '  --around LIST      Retain the frames before and after each listed time too',
  '  --cuts LIST        Expected hard cuts in movie seconds',
  '  --holds LIST       Expected holds as start:end pairs, comma-separated',
  '  --fps N            Require a fixed presentation rate',
  '  --duration N       Require this duration in seconds within half a frame',
  '  --local            Inspect one-frame changes in small parts of a shot',
  '  --sound            Inspect decoded sound timing and waveform',
  '  --master PATH      Compare sound to a local WAV or movie (implies --sound)',
  '  --master-clock M   movie (default) or score for a Companion edit vs full master',
  '  --loop             Check the last and first frames as a loop',
  '  --roi x,y,w,h      Review normalized region within the full frame',
  '  --freeze N         Flag still runs this long (default 0.20 seconds)',
  '  --difference N     A/B mean absolute difference threshold 0–1 (default 0.08)',
  '  --grid PX          Motion analysis long edge 48–640 (default 192)',
  '  --count N          Evenly spread sample count including the ends (default 12)',
  '  --limit N          Maximum retained sample frames including alerts (default 60)',
  '  --size PX          Review image long edge 480–1920 (default 768)',
  '  --strict           Exit 2 on findings that need visual review',
  '',
  'Exit 0 analysis complete, 1 input/tool error, 2 failed checks or strict review.',
  'No video is uploaded or copied to the report. Review images contain source content.',
].join('\n');

function options() {
  const defs = Object.fromEntries(
    'out against master master-clock align times around cuts holds fps duration roi freeze difference grid count limit size'
      .split(' ')
      .map((k) => [k, { type: 'string' }]),
  );
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ...defs,
      local: { type: 'boolean' },
      sound: { type: 'boolean' },
      loop: { type: 'boolean' },
      strict: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (v.help) {
    console.log(help);
    return null;
  }
  if (positionals.length !== 1 || !v.out) throw Error(help);
  const num = (s, name, lo, hi, int = false) => {
    if (s == null) return null;
    const x = Number(s);
    if (!String(s).trim() || !Number.isFinite(x) || x < lo || x > hi || (int && !Number.isInteger(x)))
      throw Error(name + ' must be ' + (int ? 'an integer ' : '') + 'in [' + lo + ', ' + hi + ']');
    return x;
  };
  const times = (s, name) => (s === undefined ? [] : s.split(',').map((x) => num(x, name, 0, 1e7)));
  const roi = times(v.roi ?? '0,0,1,1', 'roi');
  if (roi.length !== 4 || roi[2] <= 0 || roi[3] <= 0 || roi[0] + roi[2] > 1 || roi[1] + roi[3] > 1)
    throw Error('Use a normalized ROI x,y,width,height inside [0,1]');
  const holds = (v.holds === undefined ? [] : v.holds.split(',')).map((range) => {
    const p = range.split(':').map((x) => num(x, 'holds', 0, 1e7));
    if (p.length !== 2 || p[1] <= p[0]) throw Error('Expected start:end hold ranges');
    return p;
  });
  const align = v.align ?? 'time';
  if (!['time', 'score'].includes(align) || (align === 'score' && !v.against))
    throw Error('Choose time or use score with --against');
  if ((v['master-clock'] && !v.master) || !['movie', 'score'].includes(v['master-clock'] ?? 'movie'))
    throw Error('Use --master-clock movie or score with --master');
  const opts = {
    input: positionals[0],
    out: resolve(v.out),
    against: v.against,
    master: v.master,
    sound: Boolean(v.sound || v.master),
    masterClock: v['master-clock'] ?? 'movie',
    roi,
    holds,
    align,
    times: times(v.times, 'times'),
    around: times(v.around, 'around'),
    cuts: times(v.cuts, 'cuts'),
    fps: num(v.fps, 'fps', 0.01, 1000),
    duration: num(v.duration, 'duration', 0.001, 1e7),
    freeze: num(v.freeze ?? 0.2, 'freeze', 0.001, 3600),
    difference: num(v.difference ?? 0.08, 'difference', 0, 1),
    grid: num(v.grid ?? 192, 'grid', 48, 640, true),
    limit: num(v.limit ?? 60, 'limit', 2, 240, true),
    count: num(v.count ?? 12, 'count', 2, 240, true),
    size: num(v.size ?? 768, 'size', 480, 1920, true),
    local: Boolean(v.local),
    loop: Boolean(v.loop),
    strict: Boolean(v.strict),
  };
  if (opts.limit < opts.times.length + opts.count)
    throw Error('Increase --limit to fit --count and --times');
  return opts;
}

async function prepare(path, settings) {
  const media = await inspect(await resolveSource(path), settings.grid, settings.roi);
  media.delivery = await verifyDelivery(media);
  media.segments = clock(media.delivery);
  return media;
}

async function render(report, media, reference, opts) {
  const { out } = opts;
  await mkdir(dirname(out), { recursive: true });
  await mkdir(out, { mode: 0o700 });
  try {
    const folder = join(out, 'frames');
    await mkdir(folder);
    const selection = pickFrames(report, opts);
    const ids = selection.map((a) => a.frame);
    const primary = await snapshots(media, ids, folder, 'a-', opts.size);
    const referenceIds = ids.map((i) => report.frames[i].match?.frame).filter(Number.isInteger);
    const second = reference ? await snapshots(reference, referenceIds, folder, 'b-', opts.size) : null;
    report.samples = selection.map((item) => {
      const f = report.frames[item.frame];
      return {
        ...item,
        image: 'frames/' + primary.get(item.frame),
        ...(f.match ? { reference: 'frames/' + second.get(f.match.frame) } : {}),
      };
    });
    await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    await writeReport(report, out);
  } catch (e) {
    await rm(out, { recursive: true, force: true });
    throw e;
  }
}

async function main() {
  const opts = options();
  if (!opts) return;
  const { input, out, against, master, ...settings } = opts;
  const exists = await lstat(out).then(
    () => true,
    (e) => {
      if (e.code !== 'ENOENT') throw e;
      return false;
    },
  );
  if (exists) throw Error('Choose a new report directory. Destination exists.');
  const media = await prepare(input, opts);
  if (
    [...settings.times, ...settings.around, ...settings.cuts].some((t) => t >= media.info.duration) ||
    settings.holds.some(([a, b]) => a >= media.info.duration || b > media.info.duration + 0.000001)
  )
    throw Error('Time outside movie');
  if (settings.sound && !media.info.audio)
    throw Error('Sound inspection needs a movie with an audio track');
  if (settings.masterClock === 'score' && !media.segments)
    throw Error('Score master needs a Companion delivery');
  const sound = settings.sound
    ? await soundReview(media, master ? await resolveSource(master) : null, settings.masterClock)
    : null;
  const reference = against ? await prepare(against, opts) : null;
  const matches = alignment(media, reference, opts.align);
  const { frames, seamDelta } = await scan(media, reference, matches, opts);
  const audio = await audioStats(media);
  const changes = diagnose(frames, media.info, media.delivery, audio, { ...opts, seamDelta });
  const issues = changes.map((c) => ({
    ...c,
    description: descriptions[c.type],
    keyframe: media.keyframes.includes(c.frame),
  }));
  if (sound) issues.push(...soundIssues(sound, media));
  if (reference?.delivery)
    for (const c of reference.delivery.checks.filter((c) => !c.ok))
      issues.unshift({
        type: 'integrity',
        severity: 'error',
        frame: 0,
        lastFrame: 0,
        time: 0,
        end: 0,
        detail: 'Reference ' + c.name,
        description: descriptions.integrity,
      });
  const referenceInfo = reference
    ? {
        video: reference.info,
        delivery: reference.delivery,
        sameModel:
          media.delivery?.modelHash && reference.delivery?.modelHash
            ? media.delivery.modelHash === reference.delivery.modelHash
            : null,
        sameRevision:
          media.delivery?.revision && reference.delivery?.revision
            ? media.delivery.revision === reference.delivery.revision
            : null,
        clock: reference.segments,
        matched: matches.filter(Boolean).length,
        compared: frames.filter((f) => Number.isFinite(f.referenceDelta)).length,
        sameGrid: media.mw === reference.mw && media.mh === reference.mh,
        maxOffset: summary(matches.map((m) => (m ? Math.abs(m.offset) : null)))?.max ?? null,
      }
    : null;
  if (referenceInfo?.matched === 0) throw Error('No aligned presentation times common to the two inputs');
  const version = JSON.parse(await readFile(new URL('package.json', import.meta.url), 'utf8')).version;
  const state = issues.some((i) => i.severity === 'error')
    ? 'error'
    : issues.some((i) => i.severity === 'review')
      ? 'review'
      : 'measured';
  const metrics = Object.fromEntries(
    ['luma', 'contrast', 'edge', 'delta', 'reverse', 'interval', 'referenceDelta'].map((k) => [
      k,
      summary(frames.map((f) => f[k])),
    ]),
  );
  const report = {
    schema: 'bluedraft.film-qa.v1',
    version,
    state,
    video: media.info,
    settings,
    audio,
    ...(sound ? { sound } : {}),
    delivery: media.delivery,
    clock: media.segments,
    keyframes: media.keyframes,
    comparison: referenceInfo,
    metrics: { ...metrics, seamDelta },
    issues,
    frames,
  };
  await render(report, media, reference, opts);
  console.log(
    JSON.stringify({
      state,
      frames: frames.length,
      duration: media.info.duration,
      issues: Object.fromEntries(
        ['error', 'review', 'cut', 'expected'].map((k) => [
          k,
          issues.filter((x) => x.severity === k).length,
        ]),
      ),
      samples: report.samples.length,
      ...(sound?.reference
        ? { masterLagMs: sound.reference.medianLagMs, masterMatches: sound.reference.matched }
        : {}),
      report: join(out, 'index.html'),
    }),
  );
  if (state === 'error' || (opts.strict && state === 'review')) process.exitCode = 2;
}

main().catch((e) => {
  console.error('film-qa: ' + e.message);
  process.exitCode = 1;
});
