export interface EdgeProjection {
  center: [number, number];
  major: [number, number];
  minor: [number, number];
  box: [number, number, number, number];
  coverage: number;
  ratio: number;
  strokes: [number, number][][];
}
export function locateCurves(rgb: Uint8Array, sizes: { width: number; height: number }): EdgeProjection[];
