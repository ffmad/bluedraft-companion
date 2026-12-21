import { RATE, sample, sampleScalar, rightAt, speed } from './scene.mjs';
const relative = (x, y) => [x[0] - y[0], x[1] - y[1], x[2] - y[2]];
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const gain = (db) => 10 ** (db / 20);

function inside(a, b, box) {
  let min = 0,
    max = 1;
  for (let i = 0; i < 3; i++) {
    const d = b[i] - a[i];
    if (Math.abs(d) < 1e-10) {
      if (a[i] <= box.min[i] || a[i] >= box.max[i]) return false;
    } else {
      const t0 = (box.min[i] - a[i]) / d,
        t1 = (box.max[i] - a[i]) / d;
      min = Math.max(min, Math.min(t0, t1));
      max = Math.min(max, Math.max(t0, t1));
    }
    if (min >= max) return false;
  }
  return true;
}

// Paths are indexed by emission time. Solve for listener location at arrival
// with a fixed-point iteration. A source's reflected path uses its image
// behind the chosen wall. This keeps delays changing continuously in motion.
export function path(s, e, emit, wall = -1) {
  const origin = sample(e.position, emit),
    image = origin.slice();
  const axis = wall >> 1;
  let plane;
  if (wall >= 0) {
    plane = (wall % 2 ? s.room.max : s.room.min)[axis];
    image[axis] = 2 * plane - origin[axis];
  }
  let to = sample(s.position, emit),
    d = distance(to, image),
    t = emit + d / speed;
  if (s.position.length > 1)
    for (let i = 0; i < 12; i++) {
      to = sample(s.position, t);
      d = distance(to, image);
      const next = emit + d / speed;
      if (Math.abs(t - next) < 1e-10) {
        t = next;
        break;
      }
      t = next;
    }
  const dir = relative(image, to),
    right = rightAt(s.right, t);
  const lateral = dir[0] * right[0] + dir[1] * right[1] + dir[2] * right[2];
  const pan = clamp(lateral / Math.max(0.12, d), -1, 1);
  const itd = pan * Math.min(0.000265, (0.46 * d) / speed);
  let df = 0,
    c = wall < 0 ? Infinity : 5600,
    blocks = 0;
  let via = null;
  if (wall >= 0) {
    const u = Math.abs(dir[axis]) < 1e-10 ? 0 : (plane - to[axis]) / dir[axis];
    via = to.map((x, i) => x + dir[i] * u);
  }
  for (const box of s.obstacles) {
    if (via ? inside(origin, via, box) || inside(via, to, box) : inside(origin, to, box)) {
      blocks++;
      df += box.lossDb;
      c = Math.min(c, box.cutoff);
    }
  }
  if (e.lowpassTrack) {
    c = Math.min(c, sampleScalar(e.lowpassTrack, emit));
  }
  const envDb = e.gainTrack ? sampleScalar(e.gainTrack, emit) : 0;
  const base = (gain(e.db + envDb - df) * (wall >= 0 ? s.room.walls[wall] : 1)) / Math.hypot(1, d / s.reference);
  const theta = ((1 + pan * 0.92) * Math.PI) / 4;
  const lowpass = (hz) => (hz === Infinity ? 1 : 1 - Math.exp((-2 * Math.PI * hz) / RATE));
  const ear = (sign, gain) => {
    const shadow = Math.max(0, -sign * pan);
    const cutoff = shadow < 0.001 ? c : Math.min(c, 20000 / shadow - 16300);
    return { at: (t - itd * sign) * RATE, gain: base * gain, filter: lowpass(cutoff) };
  };
  return { L: ear(-1, Math.cos(theta)), R: ear(1, Math.sin(theta)), d, t, pan, blocks };
}

// A block maps emitted samples to received samples. Different receiving
// durations generate the pitch shift of motion. Each source and ear carries
// its own filter state so occlusion need not be stepped each frame.
function span(output, signal, x0, x1, a, b, last) {
  const n = b.at - a.at;
  if (!(n > 0)) throw Error('Non-monotone receiver time. Use slower turns or cut to a separate scene.');
  const start = Math.max(0, Math.ceil(a.at)),
    end = Math.min(output.length, Math.ceil(b.at));
  const dx = (x1 - x0) / n,
    dg = (b.gain - a.gain) / n,
    df = (b.filter - a.filter) / n;
  for (let i = start; i < end; i++) {
    const dt = i - a.at,
      x = x0 + dx * dt,
      j = Math.floor(x + 1e-9),
      p = Math.max(0, x - j);
    const value = (signal[j] || 0) * (1 - p) + (signal[j + 1] || 0) * p;
    last += (value - last) * (a.filter + df * dt);
    output[i] += last * (a.gain + dg * dt);
  }
  return last;
}
export function spatialize(scene, event, signal, left, right, wall = -1) {
  let a = path(scene, event, event.at, wall);
  const first = a;
  // Include the interval just before the first emitted sample. Fractional
  // arrivals then distribute a click over both neighbouring samples.
  const lead = path(scene, event, event.at - 1 / RATE, wall);
  let l = span(left, signal, -1, 0, lead.L, a.L, 0),
    r = span(right, signal, -1, 0, lead.R, a.R, 0),
    nearest = a.d,
    farthest = a.d,
    blocked = 0;
  const tail = Math.ceil(RATE * 0.055);
  const block = 96;
  for (let i = 0; i < signal.length + tail; i += block) {
    const next = Math.min(i + block, signal.length + tail);
    const b = path(scene, event, event.at + next / RATE, wall);
    l = span(left, signal, i, next, a.L, b.L, l);
    r = span(right, signal, i, next, a.R, b.R, r);
    if (i < signal.length) {
      nearest = Math.min(nearest, b.d);
      farthest = Math.max(farthest, b.d);
      if (a.blocks) blocked += Math.min(next, signal.length) - i;
    }
    a = b;
  }
  return { wall, first, nearest, farthest, blocked: blocked / signal.length };
}

// A quiet diffuse tail from an eight-line feedback delay network. The
// Householder reflection is orthogonal; all feedback gains are below 1.
// This approximates late reverberation. Only the six early images are
// geometrically positioned.
export function diffuse(room, l, r) {
  if (!room || room.tailDb <= -100 || room.walls.every((x) => !x)) return;
  const diag = Math.hypot(...relative(room.max, room.min));
  const scale = clamp(diag / 8, 0.6, 2.8);
  const lines = [1433, 1621, 1801, 1999, 2311, 2609, 2963, 3179].map(
    (n) => new Float32Array(Math.round(n * scale) | 1),
  );
  const atten = lines.map((row) => 10 ** ((-3 * row.length) / (room.decay * RATE)));
  const mem = new Float64Array(lines.length),
    pos = new Uint32Array(lines.length);
  const wet = gain(room.tailDb) / Math.sqrt(8);
  for (let i = 0; i < l.length; i++) {
    let sum = 0,
      x = 0,
      y = 0;
    for (let j = 0; j < 8; j++) {
      const value = lines[j][pos[j]];
      mem[j] += 0.54 * (value - mem[j]);
      sum += mem[j];
      x += j & 1 ? value : -value;
      y += j & 2 ? value : -value;
    }
    for (let j = 0; j < 8; j++) {
      const source = j & 4 ? l[i] : r[i];
      lines[j][pos[j]] = (j % 3 ? source : -source) + (sum * 0.25 - mem[j]) * atten[j];
      if (++pos[j] === lines[j].length) pos[j] = 0;
    }
    l[i] += x * wet;
    r[i] += y * wet;
  }
}
