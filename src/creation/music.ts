import { DURATION } from "./score.ts";

/** Original 120 bpm arrangement for the 16-bar cut. No fetch, samples or
 * wall-clock state. Both live playback and offline export use this PCM. */
export const RATE = 48000;
const TAU = 2 * Math.PI;
const hz = (note: number) => 440 * Math.pow(2, (note - 69) / 12);
const sat = (x: number) => x / Math.sqrt(1 + x * x);
const clip = (v: number) => Math.min(1, Math.max(0, v));
const sine = (p: number) => Math.sin(TAU * p);
const n = Math.round(RATE * DURATION);

export function synthesize() {
  let state = 8303;
  function noise() {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 2147483648 - 1;
  }
  const left = new Float32Array(n),
    right = new Float32Array(n);
  const send = new Float32Array(n),
    sidechain = new Float32Array(n);
  const seconds = (s: number) => Math.round(s * RATE);
  function note(
    at: number,
    len: number,
    amp: number,
    pan: number,
    wet: number,
    voice: (t: number, i: number) => number,
  ) {
    const start = seconds(at),
      end = Math.min(seconds(len), n - start);
    const gl = Math.sqrt((1 - pan) * 0.5),
      gr = Math.sqrt((1 + pan) * 0.5);
    for (let i = 0; i < end; i++) {
      const sample = amp * voice(i / RATE, i) * Math.min(1, i / 16, (end - i) / 180);
      const j = start + i;
      if (j < 0) continue;
      left[j] += sample * gl;
      right[j] += sample * gr;
      send[j] += sample * wet;
    }
  }
  function kick(at: number, amp = 1) {
    const start = seconds(at);
    note(at, 0.48, amp, 0, 0.02, (t, i) => {
      const env = Math.exp(-8 * t),
        p = 47 * t + 2.06 * (1 - Math.exp(-68 * t)) + 0.29 * (1 - Math.exp(-630 * t));
      sidechain[start + i] = Math.min(1, amp * 1.5) * Math.exp(-14 * t);
      return sat(1.9 * sine(p)) * env + 0.37 * noise() * Math.exp(-620 * t) + 0.16 * sine(p * 2) * env;
    });
  }
  function click(at: number, f: number, amp: number, pan = 0, metal = false) {
    const d = metal ? 13 : 52;
    note(at, metal ? 0.52 : 0.14, amp, pan, 0.35, (t) => {
      const p = f * t + 0.23 * (1 - Math.exp(-630 * t));
      return (
        Math.exp(-d * t) * (0.58 * sine(p) + 0.26 * sine(p * 2.67) + 0.12 * sine(p * 3.816)) +
        noise() * Math.exp(-200 * t) * 0.64
      );
    });
  }
  function hat(at: number, amp: number, pan: number, open = false) {
    let a = 0,
      b = 0;
    note(at, open ? 0.3 : 0.09, amp, pan, 0.17, (t) => {
      const v = noise();
      a += (v - a) * 0.63;
      b += (a - b) * 0.73;
      return (v - b + 0.19 * sine(7800 * t + 2 * sine(2281 * t))) * Math.exp(-(open ? 16 : 82) * t);
    });
  }
  function clap(at: number, amp: number) {
    for (let k = 0; k < 4; k++) {
      let lp = 0,
        hp = 0;
      note(at - 0.009 + k * 0.009, 0.21, amp * (k === 3 ? 0.86 : 0.56), k % 2 ? 0.28 : -0.28, 0.28, (t) => {
        lp += (noise() - lp) * 0.61;
        hp += (lp - hp) * 0.14;
        return (lp - hp) * Math.exp(-(k === 3 ? 22 : 204) * t);
      });
    }
    note(at, 0.21, amp * 0.36, 0.12, 0.2, (t) => sine(176 * t + 0.45 * (1 - Math.exp(-210 * t))) * Math.exp(-36 * t));
  }
  function sub(at: number, key: number, len: number, amp: number, wide = false) {
    const f = hz(key);
    note(at, len, amp, 0, 0.042, (t, i) => {
      const a = Math.min(1, 86 * t, (len - t) * 19);
      const p = f * t + 0.12 * (1 - Math.exp(-80 * t));
      const edge = (wide ? 0.48 : 0.24) * Math.exp(-6 * t);
      const tone =
        sine(p) + (0.26 + edge) * sine(2 * p) + 0.21 * sine(3 * p) + edge * (0.48 * sine(5 * p) + 0.27 * sine(7 * p));
      return a * sat(tone * 1.27) * (1 - 0.72 * sidechain[seconds(at) + i]);
    });
  }
  function mallet(at: number, key: number, amp: number, pan: number, len = 0.92) {
    const f = hz(key);
    note(at, len, amp, pan, 0.56, (t) => {
      const p = t * f;
      const hit = sine(p + 0.37 * sine(p * 2.005) * Math.exp(-16 * t));
      return (hit + 0.23 * sine(p * 1.005) + 0.2 * sine(2 * p * 1.001)) * Math.exp(-5 * t) * Math.min(1, t * 340);
    });
  }
  function pad(at: number, keys: number[], amp: number, len: number, attack: number) {
    keys.forEach((key, i) => {
      const f = hz(key);
      for (const side of [-1, 1]) {
        const pitch = f * (1 + side * (0.0017 + 0.0004 * i));
        note(at + i * 0.0035, len, amp * (1 - 0.09 * i), 0.54 * side, 0.42, (t, k) => {
          const p = t * pitch;
          const bright = 0.18 + 0.26 * Math.exp(-4 * t);
          const vel = Math.min(1, t / attack, (len - t) / 0.34);
          return (
            vel *
            (sine(p) + bright * sine(p * 2) + bright * 0.65 * sine(p * 3) + bright * 0.37 * sine(p * 4)) *
            (1 - 0.63 * sidechain[seconds(at + i * 0.0035) + k])
          );
        });
      }
    });
  }
  function sweep(at: number, end: number, amp: number, pan: number) {
    const len = end - at;
    let lp = 0,
      band = 0,
      body = 0,
      slow = 0;
    note(at, len, amp, pan, 0.4, (t) => {
      const x = t / len,
        cut = 0.028 + (0.34 + 0.12 * pan) * x * x;
      lp += cut * band;
      band += cut * (noise() - lp - 0.72 * band);
      body += 0.032 * (lp - body);
      slow += 0.011 * (body - slow);
      return (band * 0.6 + body - slow) * x * x * clip((len - t) * 90);
    });
  }
  function latch(at: number, pan: number, gain: number) {
    click(at, 1740 + pan * 350, 0.31 * gain, pan);
    click(at + 0.013, 396 + pan * 83, 0.23 * gain, pan);
    note(
      at,
      0.15,
      0.44 * gain,
      pan * 0.55,
      0.13,
      (t) => sat(1.8 * sine(87 * t + 0.72 * (1 - Math.exp(-126 * t)))) * Math.exp(-30 * t),
    );
    let metal = 0;
    note(at - 0.043, 0.081, 0.18 * gain, pan, 0.12, (t) => {
      metal += 0.29 * (noise() - metal);
      const click = Math.cos(135 * t + 1480 * t * t);
      return metal * (0.45 + 0.55 * click) * Math.sin((Math.PI * t) / 0.081);
    });
  }
  // A single tracing head and an open ninth.
  kick(0, 0.62);
  click(0.025, 1848, 0.24, -0.46, true);
  for (let j = 0; j < 10; j++) hat(j * 0.077 + 0.022, 0.126 - j * 0.008, j * 0.124 - 0.67);
  for (const [i, key] of [73, 76, 80, 85].entries())
    mallet(i * [0, 0.375, 0.375, 0.5][i], key, 0.148 - i * 0.015, -0.42 + 0.24 * i);
  pad(0, [42, 52, 57, 61, 68], 0.045, 2.81, 0.48);
  sweep(1.64, 3, 0.17, 0.21);
  // Machine pulse, then per-component sync.
  for (let j = 0; j < 24; j++) {
    const t = 3 + 0.5 * j;
    if (j < 6 ? j % 2 === 0 : j % 4 !== 3 || t >= 10) kick(t, j < 6 ? 0.59 : 0.75);
    if (t >= 6 && j % 2 === 1) clap(t, 0.256);
    if (t >= 5) hat(t + 0.25, 0.176, j % 2 ? 0.34 : -0.4, j % 4 === 1);
    if (t >= 8 && j % 4 === 3) hat(t + 0.396, 0.14, 0.6);
    if (j % 2 === 0) click(t + 0.135, 1275, 0.088, -0.3);
  }
  const chords = [
    [45, 52, 56, 61, 64],
    [42, 49, 52, 56, 61],
    [38, 45, 52, 54, 61],
    [40, 47, 54, 56, 61],
  ];
  const roots = [33, 30, 26, 28];
  for (let b = 0; b < 6; b++) {
    const bar = 3 + 2 * b,
      slot = (b + 1) % 4,
      root = roots[slot];
    sub(bar, root, 0.702, 0.4);
    sub(bar + 0.75, root + 12, 0.22, 0.26, true);
    sub(bar + 1.1, root, 0.65, 0.36, true);
    pad(bar, chords[slot], 0.038, 1.95, 0.08);
    for (let j = 0; j < 4; j++)
      if (b < 4 || j === 3)
        mallet(
          bar + [0, 0.378, 0.75, 1.27][j],
          chords[slot][[2, 4, 3, 1][j]] + 12,
          0.087 + 0.016 * (j % 2),
          0.47 * sine(j * 0.31 + b * 0.21),
          0.66,
        );
  }
  for (const [t, pan, gain] of [
    [5.5, -0.4, 0.81],
    [6.28, 0.41, 0.77],
    [7.36, -0.3, 0.74],
    [7.5, 0.39, 0.61],
    [7.72, -0.1, 0.63],
    [8, 0, 1.22],
    [9, -0.76, 0.83],
    [9.22, 0.76, 0.83],
    [9.5, 0.21, 0.85],
    [10.5, 0, 1.46],
    [11, -0.51, 0.78],
    [11.25, 0.51, 0.78],
    [12, 0, 1.24],
    [12.25, -0.3, 1],
    [12.5, 0.3, 1],
    [13, 0, 0.94],
    [14, -0.49, 1.38],
    [14.5, 0.49, 1.38],
  ])
    latch(t, pan, gain);
  sweep(4.28, 5.56, 0.19, -0.26);
  sweep(7.11, 8, 0.126, 0.3);
  sweep(9.6, 10.5, 0.19, -0.05);
  sweep(13.48, 14, 0.16, -0.34);
  sweep(14, 14.5, 0.16, 0.34);
  click(14.5, 924, 0.2, 0.41, true);
  // Expose the two finish sweeps. Leave space before the downbeat.
  pad(14.55, [42, 49, 57, 61, 64], 0.046, 3.78, 0.48);
  sub(15, 30, 2.23, 0.37);
  for (const [i, key] of [73, 80, 76, 83, 85, 88].entries())
    mallet(15.5 + i * 0.375, key, 0.104, 0.49 * sine(i * 0.28));
  sweep(15.7, 17.97, 0.164, -0.32);
  sweep(17.87, 19.94, 0.21, 0.37);
  kick(18, 0.71);
  pad(18, [40, 47, 54, 56, 64], 0.046, 2.22, 0.04);
  sub(18, 28, 1.39, 0.35);
  for (let i = 0; i < 7; i++) click(18 + i * 0.244, 738 + 82 * i, 0.102, 0.28);
  for (let i = 0; i < 4; i++) {
    const t = 20.46 + i * 0.253;
    latch(t, 0.38 - 0.21 * i, 0.65);
    mallet(t, [73, 76, 80, 85][i], 0.14, 0.36 - i * 0.24, 0.55);
  }
  sweep(20.58, 21.89, 0.32, 0.05);
  // Performance. A short, reversible pitch gesture follows the left platter.
  for (let i = 0; i < 16; i++) {
    const t = 22 + 0.5 * i;
    if (i !== 5) kick(t, 0.94);
    if (i % 2) clap(t, 0.43);
    hat(t + 0.25, 0.23, i % 2 ? 0.32 : -0.31, true);
    hat(t + 0.144, 0.107, -0.44);
    if (i % 4 !== 1) hat(t + 0.395, 0.12, 0.37);
  }
  for (const [i, slot] of [1, 2, 0, 3].entries()) {
    const t = 22 + i * 2,
      root = roots[slot];
    for (const [j, dt] of [0, 0.36, 0.738, 1.13, 1.51, 1.77].entries()) {
      sub(t + dt, root + ([2, 5].includes(j) ? 12 : 0), j % 3 === 0 ? 0.32 : 0.2, 0.48, true);
    }
    pad(t + 0.112, chords[slot], 0.054, 0.72, 0.024);
    pad(t + 1.23, chords[slot], 0.041, 0.68, 0.049);
    for (let j = 0; j < 4; j++) {
      const off = t + [0.21, 0.62, 1.0, 1.49][j];
      const notes = chords[slot].slice(1);
      notes.forEach((noteNo, k) => {
        const pitch = hz(noteNo + 12);
        const pan = (k - 1.5) * 0.33;
        note(off + k * 0.0013, 0.34, 0.061, pan, 0.36, (t) => {
          const p = pitch * t;
          const bright = Math.exp(-13 * t);
          return (
            sat(
              sine(p) +
                0.57 * sine(p * 0.995) +
                0.36 * sine(p * 2) +
                bright * (0.39 * sine(3 * p) + 0.17 * sine(4 * p) + 0.14 * sine(5 * p)),
            ) *
            Math.exp(-9 * t) *
            clip(86 * t)
          );
        });
      });
    }
    for (const [j, key] of [3, 4, 2, 4, 1].entries())
      mallet(t + [0, 0.265, 0.74, 1.26, 1.76][j], chords[slot][key] + 12, 0.13, Math.sin(j * 1.24) * 0.56, 0.44);
  }
  // Rock a slice of the actual groove backwards and forwards, taking
  // the low end out so the scratch leaves room for the kick.
  for (let k = 0; k < 3; k++) {
    const len = [0.3, 0.32, 0.36][k];
    let lo = 0,
      hi = 0;
    note([23.98, 24.28, 24.6][k], len, 0.45, -0.37, 0.16, (t) => {
      const u = 0.5 - 0.5 * Math.cos((Math.PI * t) / len),
        rate = Math.sin((Math.PI * t) / len);
      const frame = seconds(22.14 + (k === 1 ? 1 - u : u) * 0.51);
      const v = sat(left[frame] + right[frame]);
      lo += 0.065 * (v - lo);
      hi += 0.51 * (v - lo - hi);
      return (hi + 0.06 * noise()) * clip(rate * 2.4);
    });
  }
  for (const [t, p] of [
    [25.84, 0.42],
    [26.32, -0.56],
    [26.61, 0.53],
  ])
    latch(t, p, 0.84);
  kick(30, 0.75);
  pad(30, [42, 49, 57, 61, 68], 0.041, 1.98, 0.02);
  sub(30, 30, 1.2, 0.44);
  mallet(30, 85, 0.151, 0.1, 1.44);
  sweep(30.84, 31.95, 0.117, -0.1);

  // A short pitched rasp follows the circular cut under the first sweep.
  // Its two passes land just to the left and right of the kick.
  for (const [at, pan, gain] of [
    [4.065, -0.56, 0.098],
    [4.465, 0.46, 0.073],
  ]) {
    let bright = 0,
      body = 0;
    note(at, 0.927, gain, pan, 0.16, (t) => {
      bright += (noise() - bright) * 0.39;
      body += (bright - body) * 0.125;
      const phase = t * (14 - 6.8 * t);
      const contact = 0.56 + 0.26 * sine(phase) + 0.18 * sine(phase * 3.01);
      const f = t * (624 - 341 * t);
      const vibration = sine(f + 5 * bright + 0.14 * sine(f * 2.7)) + 0.51 * sine(f * 3.02 + 0.11 * sine(f * 1.5));
      return (contact * (bright - body) * 1.51 + 0.17 * vibration) * clip(t * 19) * clip((0.927 - t) * 3.4);
    });
  }

  // Decorrelated early reflections and a tempo-synced cross delay.
  const a = new Float32Array(seconds(0.173)),
    b = new Float32Array(seconds(0.198));
  const delay = new Float32Array(seconds(0.375));
  let lpf = 0,
    rpf = 0,
    ml = 0,
    mr = 0;
  for (let i = 0; i < n; i++) {
    const li = i % a.length,
      ri = i % b.length,
      di = i % delay.length;
    lpf += 0.42 * (a[li] - lpf);
    rpf += 0.41 * (b[ri] - rpf);
    const echo = delay[di];
    a[li] = send[i] + 0.54 * rpf + 0.14 * echo;
    b[ri] = send[i] + 0.55 * lpf - 0.12 * echo;
    delay[di] = send[i] + 0.25 * echo;
    const l = left[i] + 0.31 * lpf + 0.18 * echo,
      r = right[i] + 0.31 * rpf + 0.11 * echo;
    ml += 0.002 * (l - ml);
    mr += 0.002 * (r - mr);
    const fade = clip((n - i) / 4800) * clip(i / 126);
    left[i] = sat(1.41 * (l - ml)) * fade * 0.921;
    right[i] = sat(1.41 * (r - mr)) * fade * 0.921;
  }
  return [left, right] as const;
}
