import type { GapWitness } from "../../packages/design-brain/outline.mjs";
import {
  checkGaps,
  type GapReview,
  clipped,
  edgeCount,
  dimensions,
  unpackScan,
  compareProjection,
  type Bounds,
  type ProjectedCheck,
  type Scan,
  type Volume,
} from "./shapeProjection.ts";

export interface PairApi {
  memory: WebAssembly.Memory;
  reserve_pair(w: number, h: number, sw: number, sh: number): number;
  solve_pair(w: number, h: number, sw: number, sh: number): number;
  report_ptr(): number;
  report_len(): number;
  front_mask(): number;
  front_matte(): number;
  side_mask(): number;
}
export type Frame = { width: number; height: number; pixels: Uint8Array; hints?: GapWitness[] };
export interface Estimate extends Volume {
  normals: Float32Array;
  uv: Float32Array;
  texture: { rgba: Uint8Array; width: number; height: number };
}
interface FitInfo {
  profile: "registered" | "inferred" | "rejected" | "unusable";
  registration?: string;
  side_profile: boolean;
  depth_support: string;
  hypotheses?: { structural: number; silhouette?: number; combined: number } | null;
  segmentation: string;
  side_segmentation?: string;
  front_size: [number, number];
  front_bounds_px: Bounds;
  side_size: [number, number] | null;
  side_bounds_px: Bounds | null;
  mask_size: number;
  mask_bytes: number;
  mask_order: string;
  triangles: number;
}
interface Assessment {
  front: ProjectedCheck;
  side?: ProjectedCheck;
  depthRatio: number;
  gaps: GapReview[];
  profileGaps: GapReview[];
}
export interface StudyMatte {
  width: number;
  height: number;
  alpha: Uint8Array;
}
export interface ShapeStudy {
  matte?: StudyMatte;
  model: Estimate;
  info: FitInfo;
  assessment: Assessment;
  // A fitted profile can be compared with the unaltered first estimate.
  // Keep both comparisons on the very same independent source masks.
  first?: Assessment;
  front: Scan;
  side?: Scan;
}

function readMesh(mem: ArrayBuffer, ptr: number, info: FitInfo): Estimate {
  const [vertices, indices, width, height] = new Uint32Array(mem, ptr, 4);
  let offset = ptr + 16;
  if (
    vertices < 3 ||
    indices < 3 ||
    indices % 3 ||
    !width ||
    !height ||
    indices !== info.triangles * 3 ||
    vertices > 300000 ||
    width * height > 2048 * 2048 ||
    indices > 1800000 ||
    offset + vertices * 32 + indices * 4 + width * height * 3 > mem.byteLength
  )
    throw Error("Invalid draft mesh.");
  const read = (count: number) => {
    const result = new Float32Array(mem, offset, count).slice();
    offset += count * 4;
    if (!result.every(Number.isFinite)) throw Error("Invalid draft geometry.");
    return result;
  };
  const positions = read(vertices * 3);
  const normals = read(vertices * 3);
  const uv = read(vertices * 2);
  const triangles = new Uint32Array(mem, offset, indices).slice();
  if (!triangles.every((i) => i < vertices)) throw Error("Invalid draft indices.");
  const rgb = new Uint8Array(mem, offset + indices * 4, width * height * 3);
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < rgba.length; ) {
    rgba[i++] = rgb[j++];
    rgba[i++] = rgb[j++];
    rgba[i++] = rgb[j++];
    rgba[i++] = 255;
  }
  return { positions, normals, uv, indices: triangles, texture: { rgba, width, height } };
}

export function inspectShape(api: PairApi, source: Frame, side?: Frame, initial?: Volume): ShapeStudy {
  if (typeof api.reserve_pair !== "function") throw Error("Reload Companion to update the shape solver.");
  if (!!side !== !!initial) throw Error("Check the front view first.");
  function valid(image: Frame) {
    const { width: w, height: h } = image;
    return (
      Number.isInteger(w) &&
      Number.isInteger(h) &&
      Math.min(w, h) >= 24 &&
      Math.max(w, h) <= 448 &&
      image.pixels.length === w * h * 4
    );
  }
  if (!valid(source) || (side && !valid(side))) throw Error("Choose a larger, less narrow photo.");
  const dims = [source.width, source.height, side?.width || 0, side?.height || 0] as const;
  const src = api.reserve_pair(...dims);
  if (!src) throw Error("Unable to reserve space for this photo.");
  const input = new Uint8Array(api.memory.buffer, src, source.pixels.length + (side?.pixels.length || 0));
  input.set(source.pixels);
  if (side) input.set(side.pixels, source.pixels.length);
  const mesh = api.solve_pair(...dims);
  if (!mesh)
    throw Error(
      side
        ? "The profile could not be fitted. Try a side photo against a plain background."
        : "Could not isolate one shape. Use Find outline or choose a clearer photo.",
    );
  const mem = api.memory.buffer;
  const ptr = api.report_ptr(),
    length = api.report_len();
  if (!ptr || !length || length > 16384) throw Error("No fit report from the shape solver.");
  const info: FitInfo = JSON.parse(new TextDecoder().decode(new Uint8Array(mem, ptr, length)));
  if (
    info.mask_size !== 96 ||
    info.mask_bytes !== 1152 ||
    info.mask_order !== "row_major_msb" ||
    !api.front_mask() ||
    info.front_size[0] !== source.width ||
    info.front_size[1] !== source.height ||
    info.side_profile !== (info.profile === "registered") ||
    (!side && info.profile !== "inferred") ||
    (info.side_profile && (!side || !api.side_mask())) ||
    (side && (!info.side_size || info.side_size[0] !== side.width || info.side_size[1] !== side.height))
  )
    throw Error("Invalid fit report.");
  const front = unpackScan(
    new Uint8Array(mem, api.front_mask(), 1152),
    info.front_size,
    info.front_bounds_px,
  );
  if (edgeCount(front) >= 3)
    throw Error(
      "This outline reaches most edges. Try Find outline to separate the background, or use a wider photo.",
    );
  const mask = api.side_mask();
  const profile =
    side && mask && info.side_bounds_px && info.side_size
      ? unpackScan(new Uint8Array(mem, mask, 1152), info.side_size, info.side_bounds_px)
      : undefined;
  if (side && (!profile || !info.side_profile)) {
    if (info.registration === "duplicate")
      throw Error("These look like the same shot. Use a different angle.");
    if (info.registration === "appearance_conflict")
      throw Error("The views look too different. Check the object and lighting.");
    throw Error("The side view did not align. The original estimate is unchanged.");
  }
  if (side && (clipped(front) || clipped(profile!)))
    throw Error("A subject touches the edge. Use wider photos before comparing depth.");
  const model = readMesh(mem, mesh, info);
  const score = (volume: Volume): Assessment => {
    const f = compareProjection(volume, front, "front");
    const s = profile ? compareProjection(volume, profile, "side") : undefined;
    return {
      depthRatio: dimensions(volume).ratio,
      front: f,
      side: s,
      gaps: checkGaps(source.hints || [], front, f),
      profileGaps: s && profile ? checkGaps(side?.hints || [], profile, s) : [],
    };
  };
  // Copy before the solver handles another view. A chosen cutout needs
  // the actual raster used for the fit, not a polygon drawn over a preview.
  const ptrMatte = api.front_matte();
  const { width, height } = source;
  const matte = ptrMatte
    ? { width, height, alpha: new Uint8Array(mem, ptrMatte, width * height).slice() }
    : undefined;
  return {
    model,
    matte,
    info,
    front,
    side: profile,
    assessment: score(model),
    ...(initial ? { first: score(initial) } : {}),
  };
}

export function meshTransfers(study: ShapeStudy): Transferable[] {
  const { positions, normals, uv, indices, texture } = study.model;
  return [
    positions.buffer,
    normals.buffer,
    uv.buffer,
    indices.buffer,
    texture.rgba.buffer,
    ...(study.matte ? [study.matte.alpha.buffer] : []),
  ] as ArrayBuffer[];
}

// A trial is strictly local. Keep every original boundary pixel, and
// subtract only the candidate regions that the actual mesh fills. A
// user-supplied matte is never changed, even in this ephemeral branch.
export function openingTrial(api: PairApi, frame: Frame, study: ShapeStudy): Frame | undefined {
  const { width, height, hints } = frame;
  if (study.info.segmentation !== "contrast" || study.assessment.front.clipped || !hints?.length) return;
  const cuts = hints.filter((_, i) => study.assessment.gaps[i]?.blocked >= 0.6);
  if (!cuts.length) return;
  const ptr = api.front_matte();
  if (!ptr) return;
  const mask = new Uint8Array(api.memory.buffer, ptr, width * height);
  const n = cuts[0].size,
    remove = new Uint8Array(n * n);
  for (const gap of cuts) for (const i of gap.pixels) remove[i] = 1;
  const pixels = frame.pixels.slice();
  let changed = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = x + width * y;
      const cut = remove[Math.floor(((y + 0.5) * n) / height) * n + Math.floor(((x + 0.5) * n) / width)];
      if (cut && mask[i]) changed++;
      pixels[4 * i + 3] = cut ? 0 : mask[i];
    }
  if (!changed) return;
  return { width, height, pixels, hints };
}
