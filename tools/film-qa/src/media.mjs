import { execFile, spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const limits = { maxBuffer: 32 * 1024 * 1024, timeout: 300000, windowsHide: true };
const common = ['-v', 'error', '-protocol_whitelist', 'file,pipe'];
const ff = ['-hide_banner', '-nostdin', '-xerror', ...common, '-threads', '2', '-filter_threads', '2'];
export const round = (x) => Math.round(x * 1e6) / 1e6;
const rational = (s) => {
  const [a, b] = String(s).split('/').map(Number);
  return Number.isFinite(a / b) && a / b > 0 ? a / b : null;
};

export async function hash(path) {
  const h = createHash('sha256');
  for await (const b of createReadStream(path)) h.update(b);
  return h.digest('hex');
}

async function regular(path, maxBytes = Infinity) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > maxBytes)
    throw Error('Expected a local regular file within the size limit at ' + path);
  return path;
}

async function json(path) {
  return JSON.parse(await readFile(await regular(path, 4 * 1024 * 1024), 'utf8'));
}

export async function resolveSource(input) {
  const path = resolve(input);
  if (!(await lstat(path)).isDirectory()) return { path: await regular(path), label: basename(path) };
  const manifest = await json(join(path, 'delivery.json'));
  if (manifest.schema !== 'bluedraft.creation.delivery.v1')
    throw Error('Unsupported delivery schema in ' + path);
  return {
    path: await regular(join(path, 'film.mp4')),
    label: basename(path) + '/film.mp4',
    dir: path,
    manifest,
  };
}

async function probe(path, args) {
  const { stdout } = await run(
    'ffprobe',
    [...common, '-print_format', 'json', ...args, '-i', path],
    limits,
  );
  return JSON.parse(stdout);
}

export async function inspect(source, targetWidth = 192, roi = [0, 0, 1, 1]) {
  const { path } = source;
  const { streams } = await probe(path, [
    '-show_entries',
    'stream=index,codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,time_base,channels,sample_rate,duration,start_time,nb_frames:stream_side_data=rotation',
  ]);
  const v = streams.find((s) => s.codec_type === 'video');
  if (!v || !v.width || !v.height) throw Error('No video track in ' + source.label);
  const rotation = v.side_data_list?.find((d) => Number.isFinite(d.rotation))?.rotation || 0;
  if (rotation % 90) throw Error('Unsupported display rotation');
  const [width, height] = rotation % 180 ? [v.height, v.width] : [v.width, v.height];
  const audio = streams.find((s) => s.codec_type === 'audio');
  const fps = rational(v.avg_frame_rate) || rational(v.r_frame_rate);
  if (!fps || fps > 1000) throw Error('Missing or invalid frame rate');
  const { frames } = await probe(path, [
    '-select_streams',
    'v:0',
    '-show_entries',
    'frame=key_frame,best_effort_timestamp_time,pts_time,duration_time,pkt_duration_time',
  ]);
  if (!frames?.length || frames.length > 36000) throw Error('Use a clip with 1 to 36,000 decoded frames');
  const timestamps = frames.map((f) => Number(f.pts_time ?? f.best_effort_timestamp_time));
  if (!timestamps.every(Number.isFinite))
    throw Error('Missing presentation timestamps, cannot verify cadence');
  const pts = timestamps.map((t) => round(t - timestamps[0]));
  const lastDuration = Number(frames.at(-1).duration_time ?? frames.at(-1).pkt_duration_time);
  const duration = round(pts.at(-1) + (lastDuration > 0 ? lastDuration : 1 / fps));
  const [x, y, w, h] = roi;
  const crop = [
    Math.floor(x * width),
    Math.floor(y * height),
    Math.floor(w * width),
    Math.floor(h * height),
  ];
  if (crop[2] < 4 || crop[3] < 4) throw Error('Region is too small for motion QA');
  const factor = Math.min(targetWidth / Math.max(crop[2], crop[3]), 1);
  const mw = Math.max(4, Math.round(crop[2] * factor)),
    mh = Math.max(4, Math.round(crop[3] * factor));
  const info = {
    name: source.label,
    sha256: await hash(path),
    codec: v.codec_name,
    width,
    height,
    rotation,
    frames: pts.length,
    fps: round(fps),
    avgFrameRate: v.avg_frame_rate,
    duration,
    start: timestamps[0],
    timeBase: v.time_base,
    nominalFps: rational(v.r_frame_rate),
    streamDuration: Number(v.duration) || null,
    audio: audio
      ? {
          codec: audio.codec_name,
          channels: audio.channels,
          sampleRate: Number(audio.sample_rate),
          duration: Number(audio.duration) || null,
          start: Number(audio.start_time) || 0,
        }
      : null,
    sampledRegion: crop,
    measurementWidth: mw,
    measurementHeight: mh,
  };
  return {
    source,
    info,
    pts,
    mw,
    mh,
    crop,
    keyframes: frames.flatMap((f, i) => (f.key_frame === 1 ? [i] : [])),
  };
}

export async function* pixels({ source, crop: [x, y, w, h], mw, mh }) {
  const filter =
    'crop=' + [w, h, x, y].join(':') + ':exact=1,scale=' + mw + ':' + mh + ':flags=area,format=rgb24';
  const child = spawn(
    'ffmpeg',
    [
      ...ff,
      '-i',
      source.path,
      '-map',
      '0:v:0',
      '-an',
      '-sn',
      '-vf',
      filter,
      '-fps_mode',
      'passthrough',
      '-c:v',
      'rawvideo',
      '-threads:v',
      '1',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-1600);
  });
  const done = new Promise((resolve) => {
    child.once('error', (error) => resolve({ error }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  const size = mw * mh * 3;
  let bytes = Buffer.allocUnsafe(size),
    p = 0;
  try {
    for await (const chunk of child.stdout) {
      let off = 0;
      while (off < chunk.length) {
        const n = Math.min(size - p, chunk.length - off);
        chunk.copy(bytes, p, off, off + n);
        off += n;
        p += n;
        if (p === size) {
          yield bytes;
          bytes = Buffer.allocUnsafe(size);
          p = 0;
        }
      }
    }
    const { code, error } = await done;
    if (error) throw error;
    if (code !== 0 || p !== 0) throw Error('Decode failed or returned a partial frame. ' + stderr);
  } finally {
    if (child.exitCode === null) child.kill();
    await done;
  }
}

// Frame numbers, never input-side timestamps. A frame just before a cut must
// remain that exact decoded presentation even on a long-GOP or VFR movie.
export async function snapshots(media, ids, folder, prefix, size) {
  if (!ids.length) return new Map();
  const unique = [...new Set(ids)].sort((a, b) => a - b);
  const filter =
    "select='" +
    unique.map((i) => 'eq(n,' + i + ')').join('+') +
    "',scale='min(iw," +
    size +
    ")':'min(ih," +
    size +
    ")':force_original_aspect_ratio=decrease:flags=lanczos,format=yuvj444p";
  await run(
    'ffmpeg',
    [
      ...ff,
      '-i',
      media.source.path,
      '-map',
      '0:v:0',
      '-an',
      '-sn',
      '-vf',
      filter,
      '-fps_mode',
      'passthrough',
      '-frames:v',
      String(unique.length),
      '-threads:v',
      '1',
      '-q:v',
      '2',
      '-start_number',
      '0',
      '-n',
      prefix + '%04d.jpg',
    ],
    { ...limits, cwd: folder },
  );
  const index = new Map();
  for (const [i, n] of unique.entries()) {
    const name = prefix + String(i).padStart(4, '0') + '.jpg';
    await regular(join(folder, name));
    index.set(n, name);
  }
  return index;
}

export async function audioStats(media) {
  if (!media.info.audio) return null;
  const { stderr } = await run(
    'ffmpeg',
    [
      '-hide_banner',
      '-nostdin',
      '-nostats',
      '-v',
      'info',
      '-protocol_whitelist',
      'file,pipe',
      '-threads',
      '2',
      '-i',
      media.source.path,
      '-map',
      '0:a:0',
      '-vn',
      '-af',
      'astats=metadata=0:reset=0:measure_perchannel=none:measure_overall=Peak_level+RMS_level+Number_of_samples',
      '-f',
      'null',
      '-',
    ],
    limits,
  );
  const read = (name) =>
    stderr
      .split(name + ': ')
      .at(-1)
      .split(/[\r\n]/)[0]
      .trim();
  const db = (name) => {
    const s = read(name);
    if (s === '-inf') return '-inf';
    if (!Number.isFinite(Number(s))) throw Error('FFmpeg did not report ' + name);
    return round(Number(s));
  };
  return { peakDbfs: db('Peak level dB'), rmsDbfs: db('RMS level dB'), samples: db('Number of samples') };
}

export async function verifyDelivery(media) {
  const {
    source: { manifest: m, dir },
    info: v,
  } = media;
  if (!m) return null;
  const checks = [];
  const check = (name, ok) => checks.push({ name, ok: Boolean(ok) });
  const fileCheck = async (name, run) => {
    try {
      check(name, await run());
    } catch {
      check(name, false);
    }
  };
  check('Movie SHA-256', m.video?.sha256 === v.sha256);
  check('Dimensions', m.width === v.width && m.height === v.height);
  check('Codec', m.video?.codec === 'H.264' && v.codec === 'h264');
  check('Frame count', m.video?.frames === v.frames);
  check('Frame rate', m.video?.fps === 30 && Math.abs(v.fps - 30) < 0.01);
  const introFrames = m.build_replay ? Math.ceil((m.build_to_ready_ms * 30) / 1000) : 0;
  const base = m.edit === 'highlights' ? 16 : m.edit === 'full' ? 32 : null;
  check(
    'Edit length',
    base !== null &&
      Number.isSafeInteger(introFrames) &&
      introFrames >= 0 &&
      v.frames === base * 30 + introFrames,
  );
  check(
    'Audio',
    m.video?.audio === null
      ? !v.audio
      : m.video?.audio === 'AAC stereo 48 kHz' &&
          v.audio?.codec === 'aac' &&
          v.audio.channels === 2 &&
          v.audio.sampleRate === 48000,
  );
  check(
    'Audio alignment',
    !v.audio ||
      (v.audio.duration != null &&
        Math.abs(v.audio.duration - v.duration) <= 0.06 &&
        Math.abs(v.audio.start - v.start) <= 0.06),
  );
  const cover = join(dir, 'cover.png');
  await fileCheck('Cover SHA-256 and size', async () => {
    await regular(cover, 128 * 1024 ** 2);
    const b = await readFile(cover);
    return (
      b.toString('hex', 0, 8) === '89504e470d0a1a0a' &&
      b.readUInt32BE(16) === m.width &&
      b.readUInt32BE(20) === m.height &&
      createHash('sha256').update(b).digest('hex') === m.cover_sha256
    );
  });
  if (m.model_file != null)
    await fileCheck(
      'Model SHA-256',
      async () =>
        m.model_file === 'model.glb' &&
        (await hash(await regular(join(dir, 'model.glb')))) === m.model_sha256,
    );
  await fileCheck('Build, revision and model link', async () => {
    const build = await json(join(dir, 'build.json'));
    const ok = (b) =>
      b.cached_stages === 0 &&
      b.gltf?.errors === 0 &&
      b.checks &&
      Object.keys(b.checks).length > 0 &&
      Object.values(b.checks).every((g) => g.p0 === 0);
    return (
      build.schema === 'bluedraft.creation.run.v1' &&
      build.mode === 'strict' &&
      ok(build) &&
      ok(m) &&
      build.source?.revision &&
      build.source.revision === m.source?.revision &&
      /^[a-f0-9]{64}$/.test(m.model_sha256) &&
      build.model_sha256 === m.model_sha256 &&
      build.build_to_ready_ms === m.build_to_ready_ms
    );
  });
  return {
    edit: m.edit,
    buildReplay: !!m.build_replay,
    introFrames,
    graphics: m.graphics,
    revision: m.source?.revision ?? null,
    modelHash: m.model_sha256 ?? null,
    checks,
  };
}
