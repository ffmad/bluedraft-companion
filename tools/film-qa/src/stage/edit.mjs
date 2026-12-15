import { clock, fromSource } from '../clock.mjs';
import { round } from '../media.mjs';
import { RATE } from './scene.mjs';
import { gain } from './acoustics.mjs';
import { statistics } from './mix.mjs';

const off = (t) => Math.round(t * RATE);
export function planEdit(info, delivery, scene, scoreClock) {
  if (!(info.duration > 0 && info.duration <= 120.001))
    throw Error('Picture duration must be at most 120 s');
  if (Math.abs(info.start) > 0.00001) throw Error('Use a zero-based video track');
  if (delivery) {
    const failed = delivery.checks.filter((c) => !c.ok);
    if (failed.length)
      throw Error('Source delivery failed checks: ' + failed.map((c) => c.name).join(', '));
    if (scene.source?.assembly && scene.source?.sha256 !== delivery.modelHash)
      throw Error('Assembly SHA-256 differs from delivery');
  }
  if (scene.source?.assembly && Math.abs(info.width / info.height - scene.source.aspect) > 0.002)
    throw Error('Scene camera aspect differs from picture');
  const segments = scoreClock
    ? clock(delivery)
    : [{ start: 0, end: info.duration, sourceStart: 0, sourceEnd: info.duration }];
  if (!segments || Math.abs(info.duration - segments.at(-1).end) > 0.0001)
    throw Error('Score clock requires a matching Companion delivery folder');
  const duration = scoreClock ? 32 : info.duration;
  if (Math.abs(scene.duration - duration) > 1 / RATE)
    throw Error('Soundstage duration must match the selected clock');
  return segments;
}
export function onCut(input, segments) {
  const out = new Float32Array(off(segments.at(-1).end));
  for (const { start, end, sourceStart, sourceEnd } of segments) {
    if (sourceStart < 0) continue;
    const offset = off(start),
      first = off(sourceStart),
      last = off(sourceEnd);
    if (Math.abs(off(end) - offset - (last - first)) > 1 || last > input.length + 1)
      throw Error('Invalid or missing source interval');
    out.set(input.subarray(first, Math.min(last, first + out.length - offset)), offset);
    const tail = Math.round(0.042 * RATE);
    if (!first) continue;
    // Match Companion editFilm. Bring the next ambience forward by 42ms.
    for (let d = 1; d <= Math.min(first, offset, tail); d++) {
      const x = d / tail,
        v = x * x * (3 - 2 * x);
      out[offset - d] = out[offset - d] * v + input[first - d] * (1 - v);
    }
  }
  return out;
}
export function visibleCues(events, segments) {
  const cues = [];
  for (const e of events) {
    const start = fromSource(segments, e.at);
    const spans = [];
    for (let i = 0; i < segments.length; i++) {
      const s = segments[i];
      if (s.sourceStart < 0) continue;
      const a = Math.max(s.sourceStart, e.at),
        b = Math.min(s.sourceEnd, e.at + e.duration);
      if (b > a)
        spans.push({
          begin: round(s.start + a - s.sourceStart),
          end: round(s.start + b - s.sourceStart),
          segment: i,
        });
    }
    if (spans.length)
      cues.push({ id: e.id, source: e.at, at: start ?? spans[0].begin, carry: start === null, spans });
  }
  return cues.sort((a, b) => a.at - b.at);
}
export function scoreAt(audio, count) {
  const l = new Float32Array(count),
    r = new Float32Array(count);
  if (!audio) return { l, r };
  const { pcm, rate, channels, gaps, segments } = audio;
  if (rate !== RATE || gaps.length || segments.length !== 1 || ![1, 2].includes(channels))
    throw Error('Use a continuous mono/stereo 48 kHz picture soundtrack');
  const [{ t, index, count: length }] = segments;
  if (Math.abs(t) > RATE * 0.04 || Math.abs(t + length - count) > RATE * 0.06)
    throw Error('Soundtrack start/end differs from picture');
  for (let i = Math.max(0, -t); i < Math.min(count - t, length); i++) {
    const k = (index + i) * channels;
    l[i + t] = pcm[k];
    r[i + t] = pcm[k + channels - 1];
  }
  return { l, r };
}
export function combine(score, fx, musicDb, fxDb) {
  if (![musicDb, fxDb].every((x) => Number.isFinite(x) && x >= -60 && x <= 18))
    throw Error('Use gains from -60 to +18 dB');
  const n = score.l.length;
  if ([score.r, fx.l, fx.r].some((x) => x.length !== n)) throw Error('Stem lengths differ');
  const music = gain(musicDb),
    effects = gain(fxDb);
  const l = new Float32Array(n),
    r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    score.l[i] *= music;
    score.r[i] *= music;
    fx.l[i] *= effects;
    fx.r[i] *= effects;
    l[i] = score.l[i] + fx.l[i];
    r[i] = score.r[i] + fx.r[i];
  }
  // One gain across all stems preserves the A/B balance without limiting.
  const high = Math.max(
    statistics(l, r).peak_dbfs,
    statistics(score.l, score.r).peak_dbfs,
    statistics(fx.l, fx.r).peak_dbfs,
  );
  const attenuation = Math.min(0, -1.8 - high),
    g = gain(attenuation);
  if (g < 1)
    for (const raw of [score.l, score.r, fx.l, fx.r, l, r]) for (let i = 0; i < n; i++) raw[i] *= g;
  return {
    l,
    r,
    report: {
      score_db: musicDb,
      fx_db: fxDb,
      trim_db: round(attenuation),
      score: statistics(score.l, score.r),
      fx: statistics(fx.l, fx.r),
      mix: statistics(l, r),
    },
  };
}
