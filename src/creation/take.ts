import { clamp, cycle, lerp, smooth, type CameraPose, readCamera } from "./score.ts";
export const turn = ["joint_spin_jog_left", "joint_spin_jog_right"];
export const level = ["joint_slide_ch_a", "joint_slide_ch_b"];
export const tempo = ["joint_slide_tempo_left", "joint_slide_tempo_right"];
export const fader = "joint_slide_crossfader";
export const rate = [5 / 9, 0.75];

import type { PoseValues } from "./motion";

export const startAt = 22,
  length = 8,
  stride = 11,
  hz = 120;
export const sliders = [fader, ...level, ...tempo];
export interface Take {
  rate: number;
  left: Float32Array;
  right: Float32Array;
  motion: Float32Array;
}

// Allocate on the UI thread and transfer once in each direction. There is
// no audio input. The worklet taps only its own two output channels.
export function spool(rate: number) {
  const left = new Float32Array(rate * length),
    right = new Float32Array(left.length);
  const motion = new Float32Array(length * stride * hz);
  return { left, right, motion, hz, stride };
}

export function usable(take: Take) {
  if (
    take.motion.length !== stride * length * hz ||
    take.left.length !== take.rate * length ||
    take.right.length !== take.left.length ||
    !take.motion.every(Number.isFinite)
  )
    return false;
  let energy = 0;
  for (let i = 0; i < take.left.length; i += 8) energy += take.left[i] ** 2 + take.right[i] ** 2;
  return Number.isFinite(energy) && Math.sqrt((4 * energy) / take.left.length) > 0.001;
}

export function takePose(take: Take, t: number): PoseValues {
  const pos = clamp(t - startAt, length) * hz,
    m = take.motion;
  const a = Math.min(Math.floor(pos), length * hz - 1),
    b = Math.min(a + 1, length * hz - 1);
  const value = (k: number) => {
    const x = m[a * stride + k],
      y = m[b * stride + k];
    // Cue pads jump to a new bar. Do not wind the disc through that jump.
    if (k < 2 && Math.abs(y - x) > 0.07) return x;
    return lerp(x, y, pos - a);
  };
  const state: PoseValues = {};
  for (let i = 0; i < 2; i++) state[turn[i]] = cycle(value(i) * rate[i]);
  for (let i = 0; i < sliders.length; i++) state[sliders[i]] = clamp(value(2 + i));
  return state;
}

// Match loudness across the edit. Splice on bar boundaries without mixing
// the performance with the original eight bars. Preserve the original PCM.
export function mixTrack(master: AudioBuffer, take: Take) {
  const output = new AudioBuffer({ length: master.length, sampleRate: master.sampleRate, numberOfChannels: 2 });
  const begin = master.sampleRate * startAt,
    total = master.sampleRate * length;
  let origEnergy = 0,
    mixEnergy = 0;
  for (let c = 0; c < 2; c++) {
    const dest = output.getChannelData(c),
      data = c ? take.right : take.left;
    dest.set(master.getChannelData(c));
    for (let i = 0; i < total; i++) {
      const src = (i * take.rate) / output.sampleRate;
      const a = Math.floor(src),
        b = Math.min(data.length - 1, a + 1);
      const v = lerp(data[a], data[b], src - a);
      origEnergy += dest[begin + i] ** 2;
      mixEnergy += v * v;
      dest[begin + i] = v;
    }
  }
  const gain = Math.max(0.65, Math.min(1.75, Math.sqrt(origEnergy / Math.max(mixEnergy, 1e-6))));
  for (let c = 0; c < 2; c++) {
    const out = output.getChannelData(c);
    for (let i = 0; i < total; i++) {
      const v = out[begin + i] * gain,
        a = Math.abs(v);
      const soft = a > 0.72 ? Math.sign(v) * (0.72 + 0.2 * Math.tanh((a - 0.72) / 0.2)) : v;
      out[begin + i] =
        soft * smooth(0, 0.003, i / output.sampleRate) * smooth(0, 0.016, (total - 1 - i) / output.sampleRate);
    }
    // Four milliseconds of the score on either side prevent an edit click.
    const fade = Math.round(0.004 * output.sampleRate);
    for (let i = 0; i < fade; i++) {
      const scale = smooth(0, fade, i);
      out[begin - 1 - i] *= scale;
      out[begin + total + i] *= scale;
    }
  }
  return output;
}

export type Interest = "left" | "right" | "mixer";
const windows = [
  [24, 25.5],
  [25.5, 27],
  [27, 28],
] as const;
export function editList(take: Take): Interest[] {
  // Preserve the authored beats. Reframe the inserts to follow the
  // performer's hands, with the original left/mix/right sequence at rest.
  const m = take.motion;
  return windows.map(([start, end], index) => {
    let left = index === 0 ? 0.15 : 0,
      right = index === 2 ? 0.15 : 0,
      mixer = index === 1 ? 0.15 : 0;
    for (let n = Math.round((start - startAt) * hz); n < (end - startAt) * hz; n++) {
      const i = n * stride;
      left += m[i + 7] / hz;
      right += m[i + 8] / hz;
      for (let j = 2; j <= 4; j++) mixer += Math.min(0.25, Math.abs(m[i + j] - m[i + j - stride]));
    }
    if (mixer >= Math.max(left, right)) return "mixer";
    return left >= right ? "left" : "right";
  });
}
export function performanceCamera(
  at: number,
  interests: Interest[],
  shots: Parameters<typeof readCamera>[0],
): CameraPose {
  const active = windows.findIndex(([from, to]) => at >= from && at < to);
  if (active < 0) return readCamera(shots, at);
  const slot = interests[active] === "left" ? 0 : interests[active] === "mixer" ? 1 : 2;
  // One continuous move rather than a jump cut to the same start angle.
  let first = active,
    last = active;
  while (first > 0 && interests[first - 1] === interests[active]) first--;
  while (last + 1 < windows.length && interests[last + 1] === interests[active]) last++;
  const a = windows[first][0],
    b = windows[last][1],
    [c, d] = windows[slot];
  return readCamera(shots, c + ((at - a) * (d - c)) / (b - a));
}

// Reconstruct the accent from the mechanical control states. No screen
// coordinates are retained. Accumulate signed travel across the -π/π seam.
export function scratchTrail(take: Take, t: number, side: number) {
  const n = Math.min(length * hz - 1, Math.floor((t - startAt) * hz));
  const m = take.motion;
  let end = n;
  while (end >= 0 && n - end < 30 && !m[end * stride + 7 + side]) end--;
  if (end < 0 || n - end >= 30) return;
  let travel = 0;
  const position = (i: number) => m[i * stride + 9 + side];
  for (let k = end; k > Math.max(end - 30, 0) && m[(k - 1) * stride + 7 + side]; k--) {
    const d = position(k) - position(k - 1);
    travel += Math.atan2(Math.sin(d), Math.cos(d)) * Math.exp((-(end - k) * 9) / hz);
  }
  return { angle: position(end), travel: Math.max(-Math.PI, Math.min(Math.PI, travel)), fade: 1 - (n - end) / 30 };
}

export function faderTrail(take: Take, t: number, channel: number) {
  const n = Math.min(length * hz - 1, Math.floor((t - startAt) * hz));
  if (n < 1) return;
  const value = (i: number) => take.motion[i * stride + 2 + channel];
  for (let i = n; i > Math.max(0, n - 30); i--) {
    if (Math.abs(value(i) - value(i - 1)) > 0.0008) return { value: value(n), fade: 1 - (n - i) / 30 };
  }
}

// Sample the audio next to the current shutter time. This is stable when
// scrubbing and while rendering faster than the device audio clock.
export function deckPeak(take: Take, t: number) {
  const end = Math.min(take.left.length, Math.floor((t - startAt) * take.rate));
  let peak = 0;
  for (let k = end - 1; k >= Math.max(0, end - 0.08 * take.rate); k--) {
    const amplitude = Math.max(Math.abs(take.left[k]), Math.abs(take.right[k]));
    peak = Math.max(peak, amplitude * (1 - ((end - k) * 7) / take.rate));
  }
  return clamp((peak - 0.09) * 2.55);
}
