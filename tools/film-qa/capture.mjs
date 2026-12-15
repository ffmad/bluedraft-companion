#!/usr/bin/env node
// One new output folder per run. No Companion server, project scripts,
// package installation or source writes. Only use trusted local checkouts.
import { resolve, join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { stat, readFile, mkdir, writeFile } from 'node:fs/promises';
import { launch } from './src/capture/browser.mjs';
import { digest } from './src/capture/bundle.mjs';
import { parseFrames, settings } from './src/capture/schedule.mjs';
import { movieEncoder } from './src/capture/encoder.mjs';
import { inspect, resolveSource, round } from './src/media.mjs';

const usage = `node capture.mjs ASSEMBLY.glb --frames 239,724 --out NEW_FOLDER
   [--look look.bdlook.json] [--size 1920x1080] [--fps 30] [--samples 9]
   [--shutter 172.8] [--jitter 0] [--iris-mm 0] [--graphics clean|minimal|story]
   [--presentation technical|paper] [--clip] [--native] [--companion CHECKOUT]
Frame indices are zero-based on the full 32 s score. Use a continuous range
such as --frames 709-748 with --clip for a silent H.264 preview.`;
export function parse(argv) {
  const { values: v, positionals: p } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: Object.fromEntries(
      [
        'out',
        'size',
        'companion',
        'look',
        'frames',
        'fps',
        'samples',
        'shutter',
        'jitter',
        'iris-mm',
        'presentation',
        'graphics',
        'native',
        'clip',
        'help',
      ].map((k) => [k, { type: ['native', 'clip', 'help'].includes(k) ? 'boolean' : 'string' }]),
    ),
  });
  if (v.help) return null;
  if (!v.out || p.length !== 1) throw Error(usage);
  const m = /^(\d+)x(\d+)$/.exec(v.size ?? '1920x1080');
  const width = Number(m?.[1]),
    height = Number(m?.[2]);
  if (
    !m ||
    Math.min(width, height) < 96 ||
    Math.max(width, height) > 4096 ||
    width * height > 4096 * 2160 ||
    width % 2 ||
    height % 2
  )
    throw Error('Select even dimensions from 96 to 4096, at most 4096 × 2160 pixels');
  const config = settings({
    samples: Number(v.samples ?? (v.native ? 3 : 9)),
    fps: Number(v.fps ?? 30),
    shutter: v.shutter == null ? undefined : Number(v.shutter),
    jitter: Number(v.jitter ?? 0),
    iris: Number(v['iris-mm'] ?? 0),
    native: !!v.native,
  });
  const frames = parseFrames(v.frames, config.fps);
  if (v.clip && frames.at(-1) - frames[0] + 1 !== frames.length)
    throw Error('Clip output requires consecutive frames');
  const graphics = v.graphics ?? 'clean';
  if (!['clean', 'minimal', 'story'].includes(graphics)) throw Error('Unknown graphics style');
  if (v.presentation !== undefined && !['technical', 'paper'].includes(v.presentation))
    throw Error('Unknown presentation');
  const root = v.companion ? resolve(v.companion) : fileURLToPath(new URL('../../', import.meta.url));
  return {
    frames,
    input: resolve(p[0]),
    out: resolve(v.out),
    root,
    look: v.look,
    display: { width, height, graphics, presentation: v.presentation },
    clip: !!v.clip,
    config,
  };
}
async function read(path, limit) {
  const st = await stat(path);
  if (!st.isFile() || st.size > limit) throw Error('Use a regular local file within the size limit');
  return readFile(path);
}
export async function capture({ frames, input, out, root, look, display, clip, config }, signal) {
  const start = performance.now();
  const data = await read(input, 256 * 1024 * 1024);
  if (
    data.length < 28 ||
    data.toString('utf8', 0, 4) !== 'glTF' ||
    data.readUInt32LE(4) !== 2 ||
    data.readUInt32LE(8) !== data.length ||
    data.toString('utf8', 16, 20) !== 'JSON'
  )
    throw Error('Use a self-contained GLB 2.0 binary');
  const doc = JSON.parse(data.toString('utf8', 20, 20 + data.readUInt32LE(12)));
  if ([...(doc.buffers ?? []), ...(doc.images ?? [])].some((d) => d.uri !== undefined))
    throw Error('Only buffer-view assets are supported');
  const recipe = look ? await read(look, 128 * 1024) : null;
  const params = { ...display, look: recipe ? JSON.parse(recipe.toString('utf8')) : null };
  const job = {
    schema: 'bluedraft.capture.v1',
    input: { file: basename(input), sha256: digest(data) },
    look: recipe ? { file: basename(look), sha256: digest(recipe) } : null,
    params,
    config,
    output: clip ? 'clip' : 'stills',
    frames: [],
  };
  await mkdir(dirname(out), { recursive: true });
  await mkdir(out);
  const tab = await launch(root, data, params, config.native);
  let enc;
  try {
    job.renderer = tab.info;
    signal?.throwIfAborted();
    if (tab.info.adapter?.fallback) throw Error('Refusing a software fallback');
    job.startup_ms = round(performance.now() - start);
    console.error(
      tab.info.product,
      tab.info.backend,
      tab.info.adapter?.architecture || '',
      tab.info.board.join('×'),
      tab.info.context,
      tab.info.info.parts,
      'parts',
    );
    const path = join(out, 'clip.mp4');
    if (clip) enc = movieEncoder(path, config.fps);
    for (const i of frames) {
      signal?.throwIfAborted();
      const a = performance.now();
      const { data: png, log } = await tab.frame(i, config);
      const name = 'frame-' + String(i).padStart(5, '0') + '.png';
      if (enc) await enc.write(png);
      else {
        log.file = name;
        await writeFile(join(out, name), png, { flag: 'wx' });
      }
      log.elapsed_ms = round(performance.now() - a);
      if (job.frames.length === 0) job.first_frame_ms = round(performance.now() - start);
      job.frames.push(log);
      if (!clip || job.frames.length === 1 || job.frames.length % 30 === 0)
        console.error(i, log.samples, 'samples', Math.round(log.elapsed_ms), 'ms', log.sha256.slice(0, 10));
    }
    await tab.finish();
    tab.close();
    if (enc) {
      await enc.end();
      const movie = await inspect(await resolveSource(path));
      if (
        movie.info.frames !== frames.length ||
        movie.info.width !== display.width ||
        movie.info.height !== display.height ||
        movie.info.codec !== 'h264' ||
        movie.pts.some((p, i) => Math.abs(p - i / config.fps) > 0.0001) ||
        Math.abs(movie.info.duration - frames.length / config.fps) > 0.0001
      )
        throw Error('Encoded movie failed dimensions or frame timing');
      job.movie = movie.info;
    }
    job.total_ms = round(performance.now() - start);
    await writeFile(join(out, 'capture.json'), JSON.stringify(job, null, 2) + '\n', { flag: 'wx' });
    return job;
  } finally {
    tab.close();
    enc?.abort();
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  try {
    const plan = parse(process.argv.slice(2));
    if (!plan) console.log(usage);
    else {
      const r = await capture(plan, abort.signal);
      for (const w of r.renderer.warnings) console.warn(w);
      console.log(
        r.frames.length,
        'frames',
        Math.round(r.total_ms) + ' ms',
        join(plan.out, 'capture.json'),
      );
    }
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
  }
}
