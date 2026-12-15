import type { LiveStatus } from "./live";

// The client sees a subset of the native stages. Keep the first observation
// of each transition at its real time, including unpacking and model loading.
// Native work can overlap, so adding up the stage durations would be wrong.
export const statusLabels: Record<string, string> = {
  unpack: "Opening source",
  preflight: "Checking source",
  solve: "Solving constraints",
  shape: "Building geometry",
  geometry: "Verifying parts",
  assemble: "Assembling parts",
  bake: "Baking materials",
  animate: "Adding motion",
  verify: "Checking textures",
  validate: "Validating model",
  complete: "Opening the film",
};
const cues = [
  ["unpack", "preflight"],
  ["solve", "shape"],
  ["geometry", "assemble"],
  ["bake"],
  ["animate", "verify", "validate"],
];
export type Milestone = { at: number; stage: string };
export interface Journal {
  elapsed: number;
  events: Milestone[];
  tones: { at: number; index: number }[];
  plan?: { at: number; outlines: number[][] };
  raw?: { at: number; mesh: ArrayBuffer };
}

export function observeRun(now = performance.now.bind(performance)) {
  const start = now();
  const seconds = () => Math.max(0, now() - start) / 1000;
  const journal: Journal = { events: [], tones: [], elapsed: 0 };
  let lastTone = -1;
  function record(status: LiveStatus) {
    const at = seconds();
    if (!journal.plan && status.outlines?.length) journal.plan = { at, outlines: status.outlines };
    if (!journal.raw && status.study) journal.raw = { at, mesh: status.study };
    const stage = status.stage || "unpack";
    if (!Object.hasOwn(statusLabels, stage) || journal.events.at(-1)?.stage === stage) return;
    journal.events.push({ at, stage });
    const index = cues.findIndex((group) => group.includes(stage));
    if (index > lastTone) {
      journal.tones.push({ at, index });
      lastTone = index;
      return index;
    }
  }
  function finish() {
    journal.elapsed = seconds();
    return journal;
  }
  return { record, finish, currentTone: () => lastTone };
}

export function phaseAt(log: Journal, time: number) {
  let stage = "unpack";
  for (const mark of log.events) {
    if (mark.at > time) break;
    stage = mark.stage;
  }
  return stage;
}

// Each actual advance strikes a new voicing of the first chord. The two
// render paths use the same offsets, pitch envelope and dynamics.
export function chime(index: number) {
  const patterns = [
    [
      [0, 30, 0.267, 4.3],
      [0, 42, 0.15, 3.7],
      [0, 61, 0.116, 2.8],
      [0.061, 80, 0.049, 1.94],
      [0.187, 85, 0.04, 1.6],
    ],
    [
      [0, 54, 0.134, 4.3],
      [0.125, 61, 0.082, 3.58],
      [0.375, 64, 0.087, 3.2],
      [0.75, 68, 0.085, 3.8],
      [1.125, 73, 0.066, 3.33],
    ],
    [
      [0, 61, 0.136, 2.2],
      [0, 42, 0.135, 2.8],
      [0.062, 80, 0.072, 1.14],
    ],
    [
      [0, 47, 0.214, 2.5],
      [0, 66, 0.105, 2.75],
      [0.25, 69, 0.1, 1.93],
      [0.5, 73, 0.09, 2.37],
      [0.75, 76, 0.071, 1.8],
    ],
    [
      [0, 37, 0.188, 2.45],
      [0, 56, 0.1, 2.34],
      [0, 71, 0.099, 1.92],
      [0.19, 76, 0.076, 1.7],
      [0.38, 80, 0.11, 1.78],
    ],
  ];
  return patterns[index].flatMap(([delay, midi, amp, time], i) => {
    const freq = 440 * 2 ** ((midi - 69) / 12);
    return [
      [1, midi < 47 ? 1.065 : 1.004, 1, 1],
      [2.002, 1.003, 0.35, 0.5],
      [4.03, 1.02, 0.21, 0.105],
      [1.009, 1.001, 0.25, 1.15],
    ].map(([ratio, detune, level, tail]) => ({
      hz: freq * ratio,
      detune,
      delay,
      pan: midi < 50 ? 0 : Math.sin(index + i * 2) * 0.45,
      gain: amp * level,
      duration: tail * time,
    }));
  });
}
export function printChimes(log: Journal, pcm: Float32Array, sampleRate: number, intro: number, channel: number) {
  const stop = Math.floor(sampleRate * intro);
  for (const { at, index } of log.tones) {
    for (const { hz, detune, gain, duration, delay, pan } of chime(index)) {
      const head = Math.round((at + delay) * sampleRate);
      const count = Math.min(stop - head, Math.floor(duration * sampleRate));
      const amp = Math.sqrt(1 + (channel ? pan : -pan)) * gain;
      let angle = 0,
        delta = (Math.PI * 2 * hz) / sampleRate;
      const attack = 0.006 * sampleRate;
      const rate = Math.pow(0.00001 / gain, 1 / (duration * sampleRate - attack));
      let v = 1;
      for (let i = 0; i < count; i++) {
        if (i > attack) v *= rate;
        const a = i < attack ? i / attack : v;
        pcm[head + i] += Math.sin(angle) * amp * a * Math.min(1, (count - i) / 1600);
        angle += delta * (i < 0.047 * sampleRate ? Math.pow(detune, 1 - i / (0.047 * sampleRate)) : 1);
      }
    }
  }
  const a = Math.round(0.375 * sampleRate);
  for (let i = a; i < stop; i++) pcm[i] += pcm[i - a] * 0.244 * Math.min(1, (stop - i) / 1700);
}
