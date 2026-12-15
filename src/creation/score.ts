/** All animation is a pure function of score time. The player, scrubber and encoder
 * sample the same poses, including part arrivals and their little rebounds. */
export const DURATION = 32;
export const BEAT = 0.5;
export const chapters = [
  { at: 0, name: "Draw" },
  { at: 3, name: "Shape" },
  { at: 6, name: "Assemble" },
  { at: 16, name: "Finish" },
  { at: 22, name: "Play" },
] as const;
export function chapterName(index: number, info?: { parts: number; joints: number; title?: string }) {
  if (!info || info.title) return chapters[index].name;
  if (index === 2 && info.parts < 2) return "Detail";
  if (index === 4) return info.joints ? "Motion" : "Reveal";
  return chapters[index].name;
}
export function chapterAt(t: number) {
  return chapters.reduce((idx, c, i) => (t >= c.at ? i : idx), 0);
}
export const clamp = (x: number, max = 1) => Math.max(0, Math.min(max, x));
export const ramp = (a: number, b: number, x: number) => (a === b ? Number(x >= a) : clamp((x - a) / (b - a)));
export const ease = (x: number) => x * x * (3 - 2 * x);
export const smooth = (a: number, b: number, x: number) => ease(ramp(a, b, x));
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
export const pulse = (t: number, start: number, end: number, fade = 0.35) =>
  smooth(start, start + fade, t) * smooth(end, end - fade, t);
export const cycle = (x: number) => x - Math.floor(x);
export const impact = (t: number, at: number) => (t < at ? 0 : Math.exp(-12 * (t - at)));
export const beat = (t: number) => Math.exp(-6 * cycle(t / BEAT));

export type Cue = {
  /** Beginning of the reveal, time of contact, distance from contact. */
  start: number;
  land: number;
  lift: number;
  order: number;
  circuit?: boolean;
  focus?: boolean;
};
export function liftAt(t: number, c: Cue) {
  if (c.lift === 0) return 0;
  const p = ramp(Math.max(c.start, c.land - 1.25), c.land, t);
  const k = t - c.land;
  // Accelerate under gravity, land exactly, then damp a tiny recoil.
  const settle = k > 0 && k < 0.4 ? 0.018 * Math.sin(28 * k) * Math.exp(-12 * k) : 0;
  return c.lift * (1 - p * p * (1.6 - 0.6 * p) + settle);
}
export type Shot = [
  time: number,
  pan: number,
  elevation: number,
  roll: number,
  width: number,
  height: number,
  x: number,
  y: number,
  z: number,
  fov: number,
  softness?: number,
];
export type CameraPose = {
  pan: number;
  elevation: number;
  roll: number;
  width: number;
  height: number;
  x: number;
  y: number;
  z: number;
  fov: number;
};
/** Repeated times are hard editorial cuts. All other keys interpolate continuously. */
export function readCamera(keys: Shot[], t: number): CameraPose {
  const end = keys.findIndex((key) => key[0] > t);
  const a = keys[end < 0 ? keys.length - 1 : Math.max(0, end - 1)],
    b = end < 0 ? a : keys[end];
  const x = a === b ? 0 : ramp(a[0], b[0], t),
    k = lerp(x, ease(x), b[10] ?? 0.5);
  const at = (i: number) => lerp(a[i]!, b[i]!, k);
  return {
    pan: at(1),
    elevation: at(2),
    roll: at(3),
    width: at(4),
    height: at(5),
    x: at(6),
    y: at(7),
    z: at(8),
    fov: at(9),
  };
}
export type Score = {
  shots: Shot[];
  cue: (name: string, order: number) => Cue;
  /** Values are normalized clip times, never inferred movement of static objects. */
  phase: (name: string, t: number) => number;
  center?: [number, number, number];
  stock?: string;
  title?: string;
};
export function automaticScore(height: number, depth: number, count = 2): Score {
  const mid = height / 2,
    span = Math.max(height, depth, 5);
  const tall = smooth(0.45, 1.28, height / Math.max(0.01, depth));
  const key = (t: number, a: number, e: number, w = 1, roll = 0): Shot => [
    t,
    a,
    e * (1 - tall * 0.41),
    roll,
    14 * w,
    span * 1.65 * w,
    0,
    mid,
    0,
    25,
  ];
  const start = key(0, -17, 61, 1, -4);
  return {
    shots: [
      start,
      key(3, 18, 58, 1.02, 0),
      key(3, -31, 42, 0.84, -4),
      key(6, 12, 37, 0.83, 3),
      ...(count === 1
        ? [
            key(6, 28, 24, 0.62, -5),
            key(9.5, 2, 18, 0.69),
            key(9.5, -38, 12, 0.94),
            key(13, 8, 27, 0.95, 3),
            key(15.99, 46, 42, 1, 5),
          ]
        : [key(6, -31, 25, 0.89, -3), key(9.75, -4, 17, 0.99), key(12, 31, 25, 1.03, 3), key(15.99, 46, 42, 1, 5)]),
      key(16, -43, 37, 0.72, -6),
      key(18.97, -16, 40, 0.807, -1),
      key(19, 21, 51, 1.02, 1),
      key(21.98, 39, 38, 1.06, 4),
      key(22, -36, 32, 1, -4),
      key(25.5, 10, 29, 0.92),
      key(25.5, -19, 39, 0.83, 3),
      key(28, 22, 35, 1.015),
      key(30.4, 32, 40, 1.056, 0),
      [32, ...start.slice(1)] as Shot,
    ],
    cue: (_, order) =>
      order < 0.12
        ? { start: 3, land: 3, lift: 0, order }
        : { start: 4 + order * 4, land: 6.5 + order * 8, lift: 1.5 + order * 3.5, order },
    phase: (_, t) => cycle((t - 22) / 6.5),
  };
}
/** Duplicate keys are cuts. Derive both shutter limits and encoder keyframes
 * from the same edit list. Expose symmetrically except on a cut frame. */
export function shotCuts(keys: Shot[]) {
  return keys.filter((key, i) => i === 0 || keys[i - 1][0] === key[0]).map((key) => key[0]);
}
export function exposure(t: number, cuts: number[], fps: number) {
  const step = 0.16 / fps;
  // A calm frame either side of a cut, never a blend of two cameras.
  if (t < step || t > DURATION - step || cuts.some((sec) => Math.abs(sec - t) < step)) return [t];
  return [t - step, t + step, t];
}
