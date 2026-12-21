// Engine input is deliberately independent of Three, video, and the score.
export const RATE = 48000;
export const speed = 343;
export const families = [
  'pulse',
  'tone',
  'ceramic',
  'wood',
  'glass',
  'metal',
  'polymer',
  'slide',
  'pour',
  'air',
  'motor',
  'recording',
];

function fail(label, message) {
  throw Error(label + ' ' + message);
}
function keys(v, allowed, label) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(label, 'must be an object');
  for (const k of Object.keys(v)) if (!allowed.includes(k)) fail(label, 'unknown key ' + k);
}
function num(n, l, h, label) {
  if (!Number.isFinite(n) || n < l || n > h) fail(label, 'must be in [' + l + ', ' + h + ']');
  return n;
}
function vec(v, label) {
  if (!Array.isArray(v) || v.length !== 3) fail(label, 'needs three coordinates');
  return v.map((n) => num(n, -5000, 5000, label));
}
function unit(v, label) {
  const w = Math.hypot(...v);
  if (w < 1e-8) fail(label, 'cannot be zero');
  return v.map((x) => x / w);
}
function track(v, label, length, orient = false) {
  const frames = Array.isArray(v?.[0]) ? v : [[0, ...vec(v, label)]];
  if (frames.length > 7201) fail(label, 'too many samples');
  let prior;
  const result = [];
  for (const k of frames) {
    if (!Array.isArray(k) || k.length !== 4) fail(label, 'expected [seconds,x,y,z]');
    const t = num(k[0], 0, length, label);
    let xyz = vec(k.slice(1), label);
    if (orient) xyz = unit(xyz, label);
    if (prior) {
      const dt = t - prior.t;
      if (dt < 1 / RATE - 1e-10) fail(label, 'needs increasing times at least one sample apart');
      const travel = Math.hypot(...xyz.map((x, i) => x - prior.xyz[i]));
      if (orient) {
        if (travel > 1.98) fail(label, 'add intermediate direction keys for large turns');
      } else if (travel / dt > 80.0001)
        fail(label, 'exceeds the 80 m/s limit; render separate shots for jumps');
    }
    result.push((prior = { t, xyz }));
  }
  return result;
}
function scalarTrack(v, label, length, lo, hi) {
  if (!Array.isArray(v) || v.length === 0) fail(label, 'must be a non-empty array of [seconds, value]');
  if (v.length > 7201) fail(label, 'too many samples');
  let prior = null;
  const result = [];
  for (const k of v) {
    if (!Array.isArray(k) || k.length !== 2) fail(label, 'expected [seconds, value]');
    const t = num(k[0], 0, length, label + '.t');
    const val = num(k[1], lo, hi, label + '.value');
    if (prior && t - prior.t < 1 / RATE - 1e-10) fail(label, 'needs increasing times at least one sample apart');
    result.push((prior = { t, val }));
  }
  return result;
}
export function sampleScalar(track, t) {
  const end = track.length - 1;
  if (t <= track[0].t) return track[0].val;
  if (t >= track[end].t) return track[end].val;
  let l = 0,
    h = end;
  while (h - l > 1) {
    const m = (l + h) >> 1;
    if (track[m].t > t) h = m;
    else l = m;
  }
  const a = track[l],
    b = track[h],
    k = (t - a.t) / (b.t - a.t);
  return a.val + (b.val - a.val) * k;
}
function bounds(v, label) {
  const min = vec(v.min, label + '.min'),
    max = vec(v.max, label + '.max');
  if (min.some((x, i) => max[i] - x < 0.0001)) fail(label, 'requires min < max');
  return { min, max };
}
function parseRoom(v) {
  if (v === undefined) return null;
  keys(v, ['min', 'max', 'walls', 'tail_db', 'decay_s'], 'room');
  const walls = v.walls ?? [0.32, 0.32, 0.44, 0.2, 0.28, 0.28];
  if (!Array.isArray(walls) || walls.length !== 6) fail('room.walls', 'needs six linear reflection gains');
  return {
    ...bounds(v, 'room'),
    walls: walls.map((f) => num(f, 0, 0.98, 'wall gain')),
    tailDb: num(v.tail_db ?? -21, -100, 0, 'room.tail_db'),
    decay: num(v.decay_s ?? 0.64, 0.08, 4, 'room.decay_s'),
  };
}
function parseScreen(v, i) {
  const label = 'obstacles[' + i + ']';
  keys(v, ['min', 'max', 'loss_db', 'cutoff_hz'], label);
  return {
    ...bounds(v, label),
    lossDb: num(v.loss_db ?? 9, 0, 80, label + '.loss_db'),
    cutoff: num(v.cutoff_hz ?? 900, 30, 20000, label + '.cutoff_hz'),
  };
}
export function parseScene(v) {
  keys(
    v,
    [
      'schema',
      'duration',
      'seed',
      'listener',
      'room',
      'obstacles',
      'events',
      'title',
      'notes',
      'reference_m',
      'source',
    ],
    'scene',
  );
  if (v.schema !== 'bluedraft.soundstage.v1') throw Error('Unsupported soundstage schema');
  const duration = num(v.duration, 0.02, 120, 'duration'),
    seed = num(v.seed ?? 1, 0, 4294967295, 'seed');
  if (!Number.isInteger(seed)) throw Error('seed must be an integer');
  if (v.title !== undefined && (typeof v.title !== 'string' || v.title.length > 100))
    throw Error('title must be a short string');
  keys(v.listener, ['position', 'right'], 'listener');
  const position = track(v.listener.position, 'listener.position', duration);
  const right = track(v.listener.right ?? [1, 0, 0], 'listener.right', duration, true);
  const room = parseRoom(v.room);
  const outside = (points, id) => {
    if (room && points.some((p) => p.xyz.some((x, i) => x < room.min[i] || x > room.max[i])))
      fail(id, 'is outside the room');
  };
  outside(position, 'listener');
  const screens = v.obstacles ?? [];
  if (!Array.isArray(screens) || screens.length > 32) throw Error('Use up to 32 obstacles');
  if (!Array.isArray(v.events) || !v.events.length || v.events.length > 512)
    throw Error('Use 1 to 512 events');
  const ids = new Set();
  let effort = 0;
  const events = v.events.map((e, i) => {
    const name = 'events[' + i + ']';
    keys(
      e,
      [
        'id',
        'voice',
        'at',
        'duration',
        'position',
        'gain_db',
        'pitch_hz',
        'brightness',
        'recording',
        'loop',
        'gain_track',
        'lowpass_track',
        'pitch_track',
        'reverb_db',
      ],
      name,
    );
    if (typeof e.id !== 'string' || !e.id.match(/^[a-z0-9][a-z0-9_-]{0,63}$/i) || ids.has(e.id))
      fail(name, 'needs a unique id');
    ids.add(e.id);
    if (!families.includes(e.voice)) fail(name, 'unknown voice');
    if (e.voice === 'recording') {
      if (
        typeof e.recording !== 'string' ||
        !e.recording.match(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.wav$/i)
      )
        fail(name, 'needs a relative WAV path');
    } else if (e.recording !== undefined) fail(name, 'only recording voices take a WAV');
    if (e.loop !== undefined && typeof e.loop !== 'boolean') fail(name + '.loop', 'must be a boolean');
    if (e.loop && e.voice !== 'recording') fail(name, 'loop is only supported on recording voices');
    if (e.pitch_track !== undefined && !['recording', 'tone', 'slide', 'motor', 'air'].includes(e.voice)) {
      fail(name, 'pitch_track is not supported for voice ' + e.voice);
    }
    const at = num(e.at, 0, duration - 1 / RATE, name + '.at');
    const length = num(e.duration, 0.002, Math.min(120, duration - at + 1e-8), name + '.duration');
    effort += length;
    const pos = track(e.position, name + '.position', duration);
    outside(pos, e.id);
    return {
      id: e.id,
      at,
      voice: e.voice,
      recording: e.recording,
      loop: Boolean(e.loop),
      length,
      position: pos,
      db: num(e.gain_db ?? -12, -100, 6, name + '.gain_db'),
      hz: e.pitch_hz == null ? undefined : num(e.pitch_hz, 20, 10000, name + '.pitch_hz'),
      brightness: num(e.brightness ?? 0.5, 0, 1, name + '.brightness'),
      gainTrack: e.gain_track === undefined ? null : scalarTrack(e.gain_track, name + '.gain_track', duration, -80, 24),
      lowpassTrack:
        e.lowpass_track === undefined ? null : scalarTrack(e.lowpass_track, name + '.lowpass_track', duration, 40, 22000),
      pitchTrack: e.pitch_track === undefined ? null : scalarTrack(e.pitch_track, name + '.pitch_track', duration, 0.25, 4),
      reverbDb: e.reverb_db === undefined ? null : num(e.reverb_db, -100, 12, name + '.reverb_db'),
    };
  });
  if (effort > 600) throw Error('Total event duration exceeds 600 seconds');
  return {
    duration,
    seed,
    title: v.title || 'Soundstage',
    position,
    right,
    room,
    events,
    obstacles: screens.map(parseScreen),
    reference: num(v.reference_m ?? 0.75, 0.01, 100, 'reference_m'),
  };
}
export function sample(track, t) {
  const end = track.length - 1;
  if (t <= track[0].t) return track[0].xyz;
  if (t >= track[end].t) return track[end].xyz;
  let l = 0,
    h = end;
  while (h - l > 1) {
    const m = (l + h) >> 1;
    if (track[m].t > t) h = m;
    else l = m;
  }
  const a = track[l],
    b = track[h],
    k = (t - a.t) / (b.t - a.t);
  return a.xyz.map((x, i) => x + (b.xyz[i] - x) * k);
}
export function rightAt(track, t) {
  return unit(sample(track, t), 'listener.right');
}
