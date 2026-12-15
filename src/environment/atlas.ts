import type { V3 } from "./document.ts";
// Monotonic camera-weighted chart. A uniform component always reserves
// space for the rest of the site. This changes neither positions nor normals.
export function focusAxis(eye: V3, aim: V3, span: number) {
  const d = Math.hypot(eye[0] - aim[0], eye[1] - aim[1], eye[2] - aim[2]);
  const width = Math.max(span * 0.033, Math.min(span * 0.23, d * 0.486));
  const amount = 0.645 * (1 - Math.max(0, Math.min(1, d / span - 0.32)));
  const axis = (k: number) => {
    const c = Math.min(span * 0.48, Math.max(-span * 0.48, eye[k] * 0.452 + aim[k] * 0.548));
    const warp = (x: number) => Math.atan((x - c) / width);
    const low = warp(-span * 0.5),
      range = warp(span * 0.5) - low;
    return (x: number) => (x / span + 0.5) * (1 - amount) + amount * ((warp(x) - low) / range);
  };
  return { x: axis(0), z: axis(2) };
}
