export function observeSelection(
  mask: Uint8Array,
  width: number,
  height: number,
):
  | {
      usable: true;
      openings: null | { count: number; box: [number, number, number, number] | null };
      support: null | { area: number };
    }
  | { usable: false; reason: string };

type Box = [number, number, number, number];
export function traceChoices(pixels: Uint8Array): { cut: number; boxes: Box[] }[];
export function tracePixels(pixels: Uint8Array, cut?: number): Uint8Array;
export function selectionGaps(pixels: Uint8Array): { box: Box; fill(): Uint8Array }[];
export interface GapWitness {
  box: Box;
  pixels: Uint16Array;
  size: number;
}
export function gapWitnesses(rgb: Uint8Array): GapWitness[];
