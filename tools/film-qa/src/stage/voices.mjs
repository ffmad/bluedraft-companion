// Original synthetic sound effects. Values are artistic modal models,
// not measured acoustic coefficients of a particular ceramic or timber.
import { RATE, sampleScalar } from './scene.mjs';
const TAU = 2 * Math.PI;
function noiseFor(seed, id) {
  for (const c of id) seed = Math.imul(seed ^ c.charCodeAt(0), 16777619);
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  };
}
const profiles = {
  ceramic: [1130, [1, 1.57, 2.246, 3.71, 4.46, 6.14], 0.115],
  metal: [730, [1, 2.02, 2.88, 3.37, 4.17, 5.63, 7.82], 0.32],
  wood: [182, [1, 1.81, 2.7, 4.7, 6.64, 8.75], 0.046],
  glass: [1580, [1, 1.462, 2.02, 2.741, 3.287, 4.003, 5.21], 0.28],
  polymer: [404, [1, 1.62, 2.855, 3.28, 5.7], 0.029],
};
function bell(voice, out, rng, hz, brightness) {
  const [base, ratios, decay] = profiles[voice];
  const pitch = hz || base;
  const snap = 0.17 + 0.2 * brightness;
  for (let j = 0; j < ratios.length; j++) {
    const f = pitch * ratios[j] * (1 + 0.003 * rng());
    if (f > RATE * 0.39) continue;
    const g = Math.exp(-1 / (RATE * decay * (1 - j * 0.083)));
    let amplitude = (0.9 + 0.1 * rng()) / (1 + j * (1.24 - 0.8 * brightness));
    const factor = 2 * Math.cos((TAU * f) / RATE);
    let y1 = 0,
      y2 = -Math.sin((TAU * f) / RATE);
    for (let i = 0; i < out.length && amplitude > 1e-6; i++) {
      const y = factor * y1 - y2;
      y2 = y1;
      y1 = y;
      out[i] += amplitude * y;
      amplitude *= g;
    }
  }
  for (let i = 0; i < Math.min(out.length, 1600); i++)
    out[i] += rng() * snap * Math.exp(-i / (RATE * 0.003));
}
function water(out, rng, hz) {
  let x = 0,
    y = 0;
  for (let i = 0; i < out.length; i++) {
    const r = rng();
    x += 0.423 * (r - x);
    y += 0.058 * (x - y);
    out[i] += (x - y) * 0.37 + 0.06 * r;
    if (rng() < 0.9972) continue;
    const p = (hz || 1270) * (1.45 + 0.81 * rng() - (0.36 * i) / out.length);
    const amount = 0.06 + (0.43 * (rng() + 1) ** 2) / 4;
    let phase = 0;
    for (let j = 0; j < Math.min(1600, out.length - i); j++) {
      phase += (p / RATE) * (1 + j * 0.00042);
      out[i + j] += amount * Math.min(j / 35, 1) * Math.sin(phase * TAU) * Math.exp(-j / 356);
    }
  }
}
function friction(out, rng, hz, voice, brightness, pitchTrack = null, at = 0) {
  const pitch = hz || (voice === 'slide' ? 170 : voice === 'motor' ? 107 : 315);
  const coeff = (f) => 1 - Math.exp((-TAU * f) / RATE);
  const high = coeff(voice === 'air' ? 720 + 5800 * brightness : 350 + 2600 * brightness),
    low = coeff(voice === 'air' ? 170 : 65);
  let slow = 0,
    fast = 0,
    dust = 0,
    phi = 0,
    wave = 0,
    drag = 0;
  for (let i = 0; i < out.length; i++) {
    const r = rng();
    fast += (r - fast) * high;
    slow += (fast - slow) * low;
    wave += 0.0008 * (r - wave);
    const t = i / RATE,
      x = i / out.length;
    const flow = voice === 'air' ? 1 : Math.sin(x * Math.PI);
    const rpm = pitchTrack
      ? sampleScalar(pitchTrack, at + t)
      : voice === 'motor'
        ? 0.53 + 0.47 * Math.sin(x * Math.PI) ** 0.3
        : 0.89 + 0.11 * flow;
    phi += ((TAU * pitch) / RATE) * (rpm + wave * 0.14);
    const texture = fast - slow;
    if (voice === 'slide') {
      if (rng() < 0.001 + 0.002 * flow) dust = rng() * 0.3;
      dust *= 0.976;
      drag += 0.045 * (r - drag);
      out[i] =
        Math.sqrt(flow) *
        (texture * 1.42 +
          drag * Math.cos(1.86 * phi) +
          dust * Math.sin(3.4 * phi) +
          (0.052 + wave) * Math.sin(phi) * (0.78 + 0.22 * Math.sin(13 * t)));
    } else if (voice === 'motor') {
      out[i] =
        (0.15 * Math.sin(phi) +
          0.06 * Math.sin(phi * 2) +
          0.09 * Math.sin(phi * 4) +
          0.04 * Math.sin(phi * 6) +
          0.47 * texture) *
        rpm;
    } else {
      out[i] = texture * (0.84 + 0.16 * Math.sin(3 * t) + 1.75 * wave);
    }
  }
}
export function signal(e, seed, recordings = new Map()) {
  const count = Math.round(e.length * RATE);
  const out = new Float32Array(count),
    rng = noiseFor(seed, e.id);
  const hz = e.hz;
  if (e.voice === 'recording') {
    const data = recordings.get(e.recording);
    if (!(data instanceof Float32Array) || data.length === 0)
      throw Error('Missing or too short WAV for ' + e.id);
    if (e.pitchTrack) {
      let srcPos = 0;
      const maxIdx = data.length - 1;
      for (let i = 0; i < count; i++) {
        if (e.loop) {
          const wrapped = srcPos % data.length;
          const j0 = Math.floor(wrapped);
          const j1 = j0 < maxIdx ? j0 + 1 : 0;
          const frac = wrapped - j0;
          out[i] = data[j0] * (1 - frac) + data[j1] * frac;
        } else {
          if (srcPos >= maxIdx) break;
          const j0 = Math.floor(srcPos);
          const frac = srcPos - j0;
          out[i] = data[j0] * (1 - frac) + data[j0 + 1] * frac;
        }
        srcPos += sampleScalar(e.pitchTrack, e.at + i / RATE);
      }
    } else if (e.loop) {
      for (let i = 0; i < count; i++) out[i] = data[i % data.length];
    } else {
      if (data.length < count) throw Error('Missing or too short WAV for ' + e.id);
      out.set(data.subarray(0, count));
    }
  } else if (e.voice === 'pulse') {
    out[0] = 1;
    return out;
  } else if (e.voice === 'tone') {
    if (e.pitchTrack) {
      const baseHz = hz || 440;
      let phase = 0;
      for (let i = 0; i < count; i++) {
        out[i] = Math.sin(phase);
        phase += (TAU * baseHz * sampleScalar(e.pitchTrack, e.at + i / RATE)) / RATE;
      }
    } else {
      const angular = (TAU * (hz || 440)) / RATE;
      for (let i = 0; i < count; i++) out[i] = Math.sin(i * angular);
    }
  } else if (Object.hasOwn(profiles, e.voice)) bell(e.voice, out, rng, hz, e.brightness);
  else if (e.voice === 'pour') water(out, rng, hz);
  else friction(out, rng, hz, e.voice, e.brightness, e.pitchTrack, e.at);
  const impact = Object.hasOwn(profiles, e.voice);
  const edge = Math.min(
    count / 3,
    RATE * (impact ? 0.00035 : e.voice === 'air' ? 0.3 : e.voice === 'recording' ? 0 : 0.03),
  );
  const fade = Math.min(count / 3, RATE * (e.voice === 'air' ? 0.4 : impact ? 0.02 : 0.075));
  let peak = 0;
  for (let i = 0; i < count; i++) {
    const f = Math.min(
      1,
      edge ? i / edge : 1,
      (count - 1 - i) / (e.voice === 'recording' ? Math.min(fade, RATE * 0.002) : fade),
    );
    out[i] *= f * f * (3 - 2 * f);
    peak = Math.max(Math.abs(out[i]), peak);
  }
  if (!Number.isFinite(peak) || peak < 1e-9) throw Error('Invalid or silent voice ' + e.id);
  if (e.voice !== 'recording') for (let i = 0; i < count; i++) out[i] /= peak;
  return out;
}
