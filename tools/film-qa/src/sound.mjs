// Audio is measured on the presentation clock. Never infer signal timing
// from track duration or concatenate across a missing packet.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { endianness } from 'node:os';
import { closest } from './clock.mjs';
import { hash, round } from './media.mjs';

const run = promisify(execFile);
const flags = ['-v', 'error', '-protocol_whitelist', 'file,pipe'];
const bounds = { windowsHide: true, timeout: 120000, maxBuffer: 16 * 1024 * 1024 };
const db = (v) => (v > 0 ? round(20 * Math.log10(v)) : '-inf');
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const MAX_SAMPLES = 16 * 1024 * 1024; // per channel
const REVIEW_MS = 8;

export function sampleClock(frames, rate, tick, origin) {
  const segments = [],
    gaps = [];
  let samples = 0;
  // Coarse containers can round successive timestamps in opposite directions.
  const tolerance = Math.max(1, Math.ceil(tick * rate - 1e-8));
  for (const f of frames) {
    const t = Number(f.pts_time ?? f.best_effort_timestamp_time);
    if (!Number.isFinite(t) || !Number.isSafeInteger(f.nb_samples) || f.nb_samples < 1)
      throw Error('Audio needs decoded timestamps and sample counts');
    const start = Math.round((t - origin) * rate),
      last = segments.at(-1);
    const miss = last ? start - (last.t + last.count) : 0;
    if (!last || Math.abs(miss) > tolerance) {
      if (last) gaps.push({ time: round(start / rate), samples: miss, ms: round((1000 * miss) / rate) });
      segments.push({ t: start, index: samples, count: f.nb_samples });
    } else last.count += f.nb_samples;
    samples += f.nb_samples;
  }
  if (!samples || samples > MAX_SAMPLES)
    throw Error('Use up to ' + MAX_SAMPLES + ' samples per audio channel');
  return { segments, gaps, samples, rate };
}

// Read timing from decoded frames to honour AAC priming and edit lists.
export async function decodeAudio({ path, label }, origin) {
  const probe = async (args) =>
    JSON.parse(
      (await run('ffprobe', [...flags, ...args, '-print_format', 'json', '-i', path], bounds)).stdout,
    );
  const { streams } = await probe([
    '-show_entries',
    'stream=codec_type,channels,sample_rate,duration,time_base',
  ]);
  const stream = streams.find((s) => s.codec_type === 'audio');
  if (!stream) throw Error('Missing audio in ' + label);
  const rate = Number(stream.sample_rate),
    channels = stream.channels;
  const [a, b] = String(stream.time_base).split('/').map(Number);
  if (
    ![1, 2].includes(channels) ||
    !Number.isInteger(rate) ||
    rate < 8000 ||
    rate > 192000 ||
    !(a / b > 0 && a / b < 1)
  )
    throw Error('Sound inspection requires mono or stereo PCM at 8–192 kHz');
  if (Number(stream.duration) * rate > MAX_SAMPLES + 8192) throw Error('Use a shorter audio track');
  if (origin == null && streams.some((s) => s.codec_type === 'video')) {
    const v = await probe([
      '-select_streams',
      'v:0',
      '-read_intervals',
      '%+#64',
      '-show_entries',
      'frame=pts_time,best_effort_timestamp_time',
    ]);
    origin = Number(v.frames?.[0]?.pts_time ?? v.frames?.[0]?.best_effort_timestamp_time);
    if (!Number.isFinite(origin)) throw Error('Cannot locate first picture in reference master');
  }
  const f = await probe([
    '-select_streams',
    'a:0',
    '-show_entries',
    'frame=pts_time,best_effort_timestamp_time,nb_samples',
  ]);
  origin ??= Number(f.frames?.[0]?.pts_time ?? f.frames?.[0]?.best_effort_timestamp_time);
  if (!Number.isFinite(origin) || !f.frames?.length) throw Error('No audio samples on timeline');
  const clock = sampleClock(f.frames, rate, a / b, origin);
  const size = clock.samples * channels * 4;
  const { stdout } = await run(
    'ffmpeg',
    [
      '-hide_banner',
      '-nostdin',
      '-xerror',
      ...flags,
      '-threads',
      '2',
      '-i',
      path,
      '-map',
      '0:a:0',
      '-vn',
      '-sn',
      '-c:a',
      'pcm_f32le',
      '-f',
      'f32le',
      'pipe:1',
    ],
    { ...bounds, encoding: 'buffer', maxBuffer: size + 16384 },
  );
  if (stdout.length !== size) throw Error('Audio samples disagree with decoded timestamps');
  if (endianness() !== 'LE') stdout.swap32();
  const pcm = new Float32Array(stdout.buffer, stdout.byteOffset, size / 4);
  for (let i = 0; i < pcm.length; i++) if (!Number.isFinite(pcm[i])) throw Error('Invalid PCM value');
  return { ...clock, channels, pcm, timeResolutionMs: round((1000 * a) / b) };
}

export function levels(audio, duration) {
  const { segments, rate, channels, pcm } = audio;
  const count = Math.min(4096, Math.max(2, Math.ceil(duration * 125)));
  const peaks = new Float32Array(count),
    powers = new Float64Array(count),
    numbers = new Uint32Array(count);
  let left = 0,
    right = 0,
    cross = 0,
    outOfRange = 0,
    first = null,
    last = null,
    tail = 0;
  for (const seg of segments) {
    for (let j = 0; j < seg.count; j++) {
      const i = (j + seg.index) * channels;
      const l = pcm[i],
        r = channels === 2 ? pcm[i + 1] : l;
      const peak = Math.max(Math.abs(l), Math.abs(r)),
        t = seg.t + j;
      left += l * l;
      right += r * r;
      cross += l * r;
      if (peak > 1) outOfRange++;
      if (peak > 0.001) {
        first ??= t;
        last = t;
      }
      const k = Math.floor((t * count) / (duration * rate));
      if (k < 0 || k >= count) {
        if (k >= count) tail = Math.max(tail, peak);
        continue;
      }
      peaks[k] = Math.max(peaks[k], peak);
      powers[k] += 0.5 * (l * l + r * r);
      numbers[k]++;
    }
  }
  const firstPts = segments[0].t,
    endPts = segments.reduce((max, s) => Math.max(max, s.t + s.count), -Infinity);
  return {
    sampleRate: rate,
    channels,
    sampleCount: audio.samples,
    startMs: round((1000 * firstPts) / rate),
    tailMs: round(1000 * (endPts / rate - duration)),
    tailPeakDbfs: db(tail),
    firstAboveMinus60: first == null ? null : round(first / rate),
    lastAboveMinus60: last == null ? null : round(last / rate),
    ptsResolutionMs: audio.timeResolutionMs,
    breaks: audio.gaps,
    overFullScaleSamples: outOfRange,
    channelRmsDbfs: [left, right].slice(0, channels).map((v) => db(Math.sqrt(v / audio.samples))),
    correlationLR: channels === 2 && left && right ? round(cross / Math.sqrt(left * right)) : null,
    stepSec: round(duration / count),
    peak: Array.from(peaks, (v, i) => (numbers[i] ? round(v) : null)),
    rms: Array.from(powers, (v, i) => (numbers[i] ? round(Math.sqrt(v / numbers[i])) : null)),
  };
}

function locate(sound, t) {
  for (const s of sound.segments) if (t >= s.t && t < s.t + s.count) return s;
  return null;
}

// Windowed normalized correlation. Average into short blocks, then use
// first differences to stop a bass line masking a displaced attack.
// Refine in native samples near the best unambiguous coarse lag.
function filtered(pcm, channels, first, last, stride) {
  const dst = new Float32Array(Math.max(0, Math.floor((last - first) / stride) - 1) * channels);
  for (let c = 0; c < channels; c++) {
    let prev = 0;
    for (let i = first, n = -1; i + stride <= last; i += stride, n++) {
      let sum = 0;
      for (let j = 0; j < stride; j++) sum += pcm[(i + j) * channels + c];
      if (n >= 0) dst[n * channels + c] = (sum - prev) / stride;
      prev = sum;
    }
  }
  return dst;
}
function cosine(a, b, k, len) {
  let x = 0,
    y = 0,
    xy = 0;
  for (let i = 0; i < len; i++) {
    const v = a[i],
      w = b[i + k];
    x += v * v;
    y += w * w;
    xy += v * w;
  }
  return x * y > 1e-16 ? xy / Math.sqrt(x * y) : 0;
}
function alignWindow(film, ref, time, source, span) {
  const rate = film.rate,
    channels = film.channels;
  const length = Math.round(rate * span),
    center = Math.round(time * rate),
    start = center - Math.floor(length / 2);
  const refStart = Math.round(source * rate) - Math.floor(length / 2);
  const a = locate(film, center),
    b = locate(ref, refStart);
  if (!a || !b || refStart + length > b.t + b.count) return { state: 'missing' };
  const radius = Math.round(rate * 0.18);
  const stride = Math.max(1, Math.round(rate / 4000));
  const from = Math.ceil(Math.max(-radius, a.t - start) / stride) * stride;
  const to = Math.floor(Math.min(radius, a.t + a.count - start - length) / stride) * stride;
  if (to - from < 0.04 * rate) return { state: 'missing' };
  const x = refStart - b.t + b.index,
    y = start - a.t + a.index;
  const anchor = filtered(ref.pcm, channels, x, x + length, stride);
  const matches = [],
    lags = [];
  let best = -2,
    lag = null;
  // An offset falling halfway through an averaging block can decorrelate
  // even identical broadband sounds. In that case try staggered phases.
  for (const phase of new Set([0, Math.round(stride / 3), Math.round((2 * stride) / 3)])) {
    if (phase && best > 0.86) break;
    const initial = from + phase;
    const zone = filtered(film.pcm, channels, y + initial, y + length + to, stride);
    for (let i = initial; i <= to; i += stride) {
      const value = cosine(anchor, zone, ((i - initial) / stride) * channels, anchor.length);
      matches.push(value);
      lags.push(i);
      if (value > best) {
        best = value;
        lag = i;
      }
    }
  }
  let second = -2;
  for (let i = 0; i < matches.length; i++)
    if (Math.abs(lags[i] - lag) > 0.004 * rate) second = Math.max(second, matches[i]);
  const margin = round(best - second);
  const info = { coarse: round(best), margin };
  if (best < 0.55) return { ...info, state: 'weak' };
  if (margin < 0.08) return { ...info, state: 'ambiguous' };
  const lo = Math.max(from, lag - stride * 2),
    hi = Math.min(to, lag + stride * 2);
  const mix = ref.pcm.subarray(x * channels, (x + length) * channels);
  let corr = -2,
    at = null;
  for (let i = lo; i <= hi; i++) {
    const v = cosine(mix, film.pcm, (y + i) * channels, mix.length);
    if (v > corr) {
      corr = v;
      at = i;
    }
  }
  if (corr < 0.65) return { ...info, correlation: round(corr), state: 'weak' };
  if (at === lo || at === hi) return { ...info, correlation: round(corr), state: 'boundary' };
  return {
    ...info,
    correlation: round(corr),
    state: 'matched',
    lagSamples: at,
    lagMs: round((1000 * at) / rate),
  };
}

export function compareAudio(film, ref, ranges) {
  if (film.rate !== ref.rate || film.channels !== ref.channels)
    throw Error('Master and movie need the same audio sample rate and channel count');
  const windows = [];
  for (const seg of ranges) {
    if (seg.sourceStart < 0) continue;
    const width = seg.end - seg.start;
    if (width < 0.26) continue;
    const span = Math.min(0.25, width * 0.44);
    const n = Math.max(1, Math.round(width));
    if (!Number.isFinite(n) || windows.length + n > 960) throw Error('Too many master windows');
    for (let i = 0; i < n; i++) {
      const offset = (width * (i + 0.5)) / n,
        time = round(seg.start + offset),
        source = round(seg.sourceStart + offset);
      windows.push({ time, source, ...alignWindow(film, ref, time, source, span) });
    }
  }
  const strong = windows.filter((w) => w.state === 'matched');
  const lags = strong.map((w) => w.lagMs).sort((a, b) => a - b);
  const median = lags.length
    ? round((lags[Math.floor(lags.length / 2)] + lags[Math.floor((lags.length - 1) / 2)]) / 2)
    : null;
  return {
    searchMs: 180,
    reviewMs: REVIEW_MS,
    matched: strong.length,
    checked: windows.length,
    medianLagMs: median,
    maxAbsoluteLagMs: lags.length ? Math.max(Math.abs(lags[0]), Math.abs(lags.at(-1))) : null,
    windows,
  };
}

export async function soundReview(media, master, clock) {
  if (!(media.info.duration > 0 && media.info.duration <= 900))
    throw Error('Sound analysis needs up to 15 minutes of presentation time');
  const film = await decodeAudio(media.source, media.info.start);
  const result = levels(film, media.info.duration);
  if (master) {
    const ref = await decodeAudio(master);
    const ranges =
      clock === 'score' ? media.segments : [{ start: 0, end: media.info.duration, sourceStart: 0 }];
    if (!ranges) throw Error('Score master needs a Companion delivery with edit metadata');
    result.reference = {
      name: master.label,
      sha256: await hash(master.path),
      clock,
      ...compareAudio(film, ref, ranges),
    };
  }
  return result;
}

export function soundIssues(sound, media) {
  const issues = [];
  const flag = (type, at, detail, description) => {
    const time = clamp(at, 0, media.info.duration),
      frame = closest(media.pts, time);
    issues.push({
      type,
      severity: 'review',
      frame,
      lastFrame: frame,
      time: round(time),
      end: round(time),
      detail,
      description,
      keyframe: Array.isArray(media?.keyframes) ? media.keyframes.includes(frame) : false,
    });
  };
  for (const gap of sound.breaks.slice(0, 32))
    flag('audioClock', gap.time, gap.ms + ' ms', 'Discontinuity between decoded audio packets');
  if (Math.abs(sound.startMs) > 25)
    flag(
      'audioClock',
      0,
      'Start ' + sound.startMs + ' ms',
      'First decoded audio sample relative to first picture',
    );
  if (Math.abs(sound.tailMs) > 45)
    flag(
      'audioClock',
      media.info.duration,
      'Tail ' + sound.tailMs + ' ms',
      'End of decoded audio relative to final picture interval',
    );
  if (sound.correlationLR != null && sound.correlationLR < -0.4)
    flag(
      'audioStereo',
      0,
      'L/R correlation ' + sound.correlationLR,
      'Opposite-polarity stereo may vanish in mono',
    );
  const r = sound.reference;
  if (r) {
    const uncertain = r.windows.filter((w) => w.state !== 'matched');
    if (!r.checked || uncertain.length)
      flag(
        'audioUncertain',
        uncertain[0]?.time ?? 0,
        r.checked - r.matched + ' uncertain of ' + r.checked,
        'No confident match to the master at some points',
      );
    const outliers = r.windows
      .filter((w) => Math.abs(w.lagMs) > REVIEW_MS)
      .sort((a, b) => Math.abs(b.lagMs) - Math.abs(a.lagMs));
    if (outliers.length)
      flag(
        'audioShift',
        outliers[0].time,
        outliers.length + ' windows, worst ' + outliers[0].lagMs + ' ms',
        'Positive lag means the movie audio is late relative to its master',
      );
  }
  return issues;
}
