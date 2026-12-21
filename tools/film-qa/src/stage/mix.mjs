import { parseScene, RATE } from './scene.mjs';
import { gain, spatialize, diffuse } from './acoustics.mjs';
import { signal } from './voices.mjs';
const round = (x) => Math.round(x * 1e6) / 1e6;
const db = (x) => (x <= 1e-10 ? -200 : round(20 * Math.log10(x)));

export function statistics(left, right) {
  let peak = 0,
    l = 0,
    r = 0,
    dot = 0;
  for (let i = 0; i < left.length; i++) {
    const a = left[i],
      b = right[i];
    peak = Math.max(peak, Math.abs(a), Math.abs(b));
    l += a * a;
    r += b * b;
    dot += a * b;
  }
  if (!Number.isFinite(peak)) throw Error('Non-finite sample');
  return {
    peak_dbfs: db(peak),
    rms_l: db(Math.sqrt(l / left.length)),
    rms_r: db(Math.sqrt(r / right.length)),
    correlation: l * r > 0 ? round(dot / Math.sqrt(l * r)) : null,
  };
}
export function protect(l, r, ceilingDb) {
  const before = statistics(l, r);
  const trim = Math.min(0, ceilingDb - before.peak_dbfs);
  if (trim < 0) {
    const g = gain(trim);
    for (let i = 0; i < l.length; i++) {
      l[i] *= g;
      r[i] *= g;
    }
  }
  return { trim_db: round(trim), ...statistics(l, r) };
}
export function render(input, recordings = new Map()) {
  const scene = parseScene(input),
    count = Math.round(scene.duration * RATE);
  const l = new Float32Array(count),
    r = new Float32Array(count);
  const customReverb = Boolean(scene.room && scene.events.some((e) => e.reverbDb != null));
  const wl = customReverb ? new Float32Array(count) : null;
  const wr = customReverb ? new Float32Array(count) : null;
  const cues = [];
  for (const e of scene.events) {
    const wave = signal(e, scene.seed, recordings);
    const evL = customReverb ? new Float32Array(count) : l;
    const evR = customReverb ? new Float32Array(count) : r;
    const direct = spatialize(scene, e, wave, evL, evR);
    const reflections = [];
    if (scene.room)
      for (let i = 0; i < 6; i++)
        if (scene.room.walls[i]) {
          const side = spatialize(scene, e, wave, evL, evR, i);
          reflections.push({
            wall: i,
            delay_ms: round(1000 * (side.first.t - e.at)),
            obstructed_fraction: round(side.blocked),
          });
        }
    if (customReverb) {
      const sendGain =
        e.reverbDb == null ? 1 : e.reverbDb <= -100 ? 0 : gain(e.reverbDb - scene.room.tailDb);
      for (let i = 0; i < count; i++) {
        l[i] += evL[i];
        r[i] += evR[i];
        if (sendGain > 0) {
          wl[i] += evL[i] * sendGain;
          wr[i] += evR[i] * sendGain;
        }
      }
    }
    const a = direct.first;
    cues.push({
      id: e.id,
      voice: e.voice,
      gain_db: e.db,
      at: e.at,
      duration: e.length,
      arrival: round(a.t),
      arrival_l: round(a.L.at / RATE),
      arrival_r: round(a.R.at / RATE),
      start_pan: round(a.pan),
      nearest_m: round(direct.nearest),
      farthest_m: round(direct.farthest),
      obstructed_fraction: round(direct.blocked),
      reflections,
    });
  }
  if (customReverb) {
    const wetOnlyL = wl.slice();
    const wetOnlyR = wr.slice();
    diffuse(scene.room, wl, wr);
    for (let i = 0; i < count; i++) {
      l[i] += wl[i] - wetOnlyL[i];
      r[i] += wr[i] - wetOnlyR[i];
    }
  } else {
    diffuse(scene.room, l, r);
  }
  // Truncate a continuing tail gently at the picture boundary. The cue
  // receipt reports events whose expected direct arrival lands after it.
  const release = Math.min(Math.floor(count / 10), Math.round(0.02 * RATE));
  for (let n = 0; n < release; n++) {
    const k = count - 1 - n,
      g = 0.5 - 0.5 * Math.cos((Math.PI * n) / release);
    l[k] *= g;
    r[k] *= g;
  }
  const levels = protect(l, r, -1.2);
  return {
    l,
    r,
    report: {
      schema: 'bluedraft.soundstage-result.v1',
      title: scene.title,
      rate: RATE,
      duration: count / RATE,
      sample_count: count,
      levels,
      events: cues,
      inaudible_late_events: cues
        .filter((e) => Math.min(e.arrival_l, e.arrival_r) >= scene.duration)
        .map((e) => e.id),
    },
  };
}

// Keep archival stems PCM24. Float masters and browser decode can differ by
// one least-significant bit; the exported byte hashes refer to this encoding.
export function pcm24(l, r) {
  if (!l.length || l.length !== r.length) throw Error('Expected equal, nonempty channels');
  const b = Buffer.alloc(44 + l.length * 6);
  b.write('RIFF');
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 6, 28);
  b.writeUInt16LE(6, 32);
  b.writeUInt16LE(24, 34);
  b.write('data', 36);
  b.writeUInt32LE(b.length - 44, 40);
  for (let i = 0; i < l.length; i++) {
    if (!Number.isFinite(l[i]) || !Number.isFinite(r[i]) || Math.max(Math.abs(l[i]), Math.abs(r[i])) > 1)
      throw Error('Invalid PCM amplitude');
    b.writeIntLE(Math.round(l[i] * 8388607), 44 + i * 6, 3);
    b.writeIntLE(Math.round(r[i] * 8388607), 47 + i * 6, 3);
  }
  return b;
}
