import { cycle, lerp, smooth, type Cue, type Score, type Shot } from "./score.ts";

/** Art direction for the twin-deck performance. Coordinates are in tenths of
 * the largest side with Y up, origin at bottom center. No substitute meshes. */
export const matchesDeck = (names: Set<string>) =>
  [
    "jog_platter_left",
    "jog_platter_right",
    "top_aluminum_plate",
    "bottom_abs_chassis",
    "mainboard_pcb__main_pcb",
  ].every((n) => names.has(n));

// Time, azimuth, elevation, cant, minimum horizontal / vertical field,
// focus point, lens vertical FOV, interpolation softness.
const opening: Shot = [0, -8, 89.96, -8, 5.2, 4.0, -2.84, 1.11, 0.526, 17];
const shots: Shot[] = [
  opening,
  [1.0, 0, 89.96, 0, 7.5, 5.25, -2, 1.04, 0.42, 18, 0.34],
  [2.55, 0, 89.96, 0, 13.27, 8.88, 0, 0.89, 0, 18, 0.86],
  [3.15, 0, 89.96, 0, 13, 8.64, 0, 0.89, 0, 18, 1],
  [4, -23, 49, -3, 13.6, 9.25, 0, 0.45, 0.3, 25, 0.9],
  [4, -27, 29, -6, 4.27, 2.97, -2.775, 0.62, 0.51, 34],
  [4.685, -6, 34, 0, 4.65, 3.27, -2.74, 0.61, 0.52, 32, 0.19],
  [5.74, 22, 39, 2, 13.44, 9.32, 0, 0.74, 0.42, 26, 0.71],
  [6, 26, 41, 2, 13.63, 9.42, 0, 1.36, 0.43, 26, 0.42],
  // The board comes into view. Move between layers before the stack closes.
  [6, -44, 42, -6, 5.36, 3.5, -2, 2.23, -0.35, 33],
  [8, -16, 26, -3, 7.1, 4, 1.25, 1.04, 0.18, 32, 0.2],
  [8, 34, 13, -1, 13.74, 10.1, 0, 3.25, 0.22, 23],
  [9.5, 27, 14, 0, 13.8, 10.7, 0, 3, 0.25, 23, 0.22],
  [11.5, 13, 20, 1, 13, 9.7, 0, 2.11, 0.38, 24, 0.57],
  // The moving controls drop onto their shafts.
  [11.5, -34, 19, 6, 5.98, 4.2, 0, 2.19, -0.53, 26],
  [13.5, 16, 31, 0, 5.3, 3, 0, 1.16, -0.26, 29, 0.32],
  [13.5, 33, 26, -4, 13.46, 9.57, 0, 2.05, 0.32, 24],
  [14.57, 18, 38, -1, 13.48, 8.61, 0, 0.91, 0.39, 23, 0.36],
  [16, 0, 64, 0, 12.85, 8.55, 0, 0.68, 0.26, 22, 0.62],
  // Raking light follows the finish from bare to printed.
  [16, -37, 24, 7, 4.42, 2.98, -3.08, 1.2, 0.54, 31],
  [18, -14, 38, 0, 5.5, 3.52, 2.96, 1.13, 0.45, 32, 0.44],
  [18, 7, 82, 6, 13.5, 9.68, 0, 0.83, 0.09, 20],
  [20, 19, 47, -3, 13.5, 9.85, 0, 0.74, 0.36, 22, 0.55],
  [20, 28, 16, -6, 4.4, 2.77, 2.74, 1.04, 1.58, 29],
  [22, 6, 24, 2, 4.07, 2.45, 2.98, 1.08, 1.01, 28, 0.35],
  // Drop, spin, cut across the faders, then pull back for the whole product.
  [22, -39, 28, 5, 13.4, 8.36, 0, 0.65, 0.42, 26],
  [24, -13, 48, 1, 13.15, 8.45, 0, 0.72, 0.52, 27, 0.3],
  [24, -22, 69, 7, 5.18, 3.4, -2.87, 1, 0.6, 22],
  [25.5, 17, 44, -5, 5.8, 3, -2.41, 1.07, 0.53, 24, 0.26],
  [25.5, 30, 27, -4, 4, 2.22, 0.02, 1.2, 2.22, 28],
  [27, -21, 44, 3, 4.4, 2.4, -0.06, 1.12, 1.5, 27, 0.32],
  [27, -22, 24, 4, 5.2, 3.32, 2.36, 1, 0.55, 25],
  [28, -6, 50, 0, 6.65, 4, 2.57, 1, 0.46, 27, 0.38],
  [28, 37, 25, -2, 14, 8.57, 0, 0.44, 0.51, 22],
  [30.5, 20, 39, 0, 14.3, 9.6, 0, 0.65, 0.47, 23, 0.65],
  [31.2, 0, 78, 0, 13.2, 8.5, 0, 0.92, 0, 20, 0.65],
  [32, ...opening.slice(1)] as Shot,
];

function partCue(name: string, order: number): Cue {
  const right = name.includes("right");
  const cue = (start: number, land: number, lift: number, circuit = false) => ({ start, land, lift, circuit, order });
  if (/bottom|rubber/.test(name)) return cue(3, 3, 0);
  if (name.includes("mainboard")) {
    if (name.endsWith("main_pcb")) return cue(5.56, 8, 1.96, true);
    if (/pcb_gold|pcb_dsp/.test(name)) return cue(5.78, 7.36, 2.64, true);
    if (/pcb_pots|pcb_faders/.test(name)) return cue(6, 7.72, 3.9, true);
    return cue(5.76, 7.5, 3.13, true);
  }
  if (name.includes("jog_assembly"))
    return cue(7.55, 9 + Number(right) * 0.22, 1.35 + (/guide|disc/.test(name) ? 0.8 : 0), true);
  if (/ipad|jog_led/.test(name)) return cue(7.85, 9.5, 2.54);
  if (/top_aluminum/.test(name)) return cue(7.95, 10.5, 3.25);
  if (/status_led/.test(name)) return cue(8.13, 10.75, 3.5);
  if (/deck_buttons/.test(name)) return cue(8.2, 11 + Number(right) * 0.25, 3.72);
  if (/knobs/.test(name)) return cue(8.4, 12, 4.75);
  if (/chroma/.test(name)) return cue(8.4, name.endsWith("cyan") ? 12.25 : 12.5, 4.96);
  if (/platter/.test(name)) return cue(8.5, right ? 14.5 : 14, 5.45);
  return cue(8.45, 13 + (order - 0.5) * 0.52, 4.82);
}

function slide(t: number, keys: number[][]) {
  return keys.reduce((v, [at, target, d = 0.32]) => lerp(v, target, smooth(at, at + d, t)), 0.17);
}

export const twinDeck: Score = {
  title: "DDJ-WeGO3",
  shots,
  center: [-2.842, 1.24, 0.526],
  stock: "bottom_abs_chassis",
  cue: partCue,
  phase(name, t) {
    const dt = t - 22;
    if (name.includes("spin_jog")) {
      if (name.endsWith("right")) return cycle(dt * 0.75);
      // Linear play into three scratch strokes and back to 33 1/3 rpm.
      const rolling = ((dt - Math.max(0, Math.min(0.98, t - 23.98))) * 5) / 9;
      return cycle(
        rolling + 0.31 * smooth(23.98, 24.28, t) - 0.31 * smooth(24.28, 24.6, t) + 0.31 * smooth(24.6, 24.96, t),
      );
    }
    if (name.includes("crossfader"))
      return slide(t, [
        [22, 0.04],
        [23, 0.42],
        [24, 0.06],
        [25.56, 0.426, 0.31],
        [26.13, 0.066, 0.19],
        [26.43, 0.38, 0.23],
        [27, 0.23],
        [28, 0.13],
        [29, 0.24],
      ]);
    if (name.endsWith("ch_a"))
      return slide(t, [
        [22, 0.38],
        [24, 0.07],
        [26.56, 0.39],
        [28, 0.08],
        [29, 0.28],
      ]);
    if (name.endsWith("ch_b"))
      return slide(t, [
        [22, 0.09],
        [23, 0.32],
        [25, 0.29],
        [26.7, 0.1],
        [28.2, 0.39],
      ]);
    return cycle(dt / 5 + (name.endsWith("right") ? 0.36 : 0.05));
  },
};
