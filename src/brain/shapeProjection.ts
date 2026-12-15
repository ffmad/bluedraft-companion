// This is a comparison of *projected* masks at a common object height. We
// deliberately leave horizontal scale alone. Fitting the width independently
// makes a thick object and a thin plate match in profile.
// Degrees of camera yaw about +Y. Positive angles turn toward the
// object's right profile. Use fractions of a turn supplied by the viewer,
// never a sweep selecting whichever projection best fits the mask.
export type ProjectionAxis = "front" | "side" | number;
export interface Volume {
  positions: Float32Array;
  indices: Uint32Array;
}
export type Bounds = [number, number, number, number];
export interface Scan {
  mask: Uint8Array;
  size: [number, number];
  // Tight source rectangle in the orientation sent to the solver.
  bounds: Bounds;
}
export interface ProjectedCheck {
  size: number;
  classes: Uint8Array;
  agreement: number;
  extra: number;
  missed: number;
  measuredAspect: number;
  projectedAspect: number;
  clipped: boolean;
}
export const scanSize = 96;
export function unpackScan(packed: Uint8Array, size: Scan["size"], bounds: Bounds): Scan {
  const [w, h] = size;
  const [x, y, r, b] = bounds;
  if (
    packed.length !== (scanSize * scanSize) / 8 ||
    ![w, h, ...bounds].every(Number.isSafeInteger) ||
    Math.min(w, h) < 24 ||
    Math.max(w, h) > 448 ||
    x < 0 ||
    y < 0 ||
    r <= x ||
    b <= y ||
    r > w ||
    b > h
  )
    throw Error("The source outline is invalid.");
  const mask = new Uint8Array(scanSize * scanSize);
  for (let i = 0; i < mask.length; i++) mask[i] = (packed[i >> 3] >>> (7 - (i & 7))) & 1;
  if (!mask.some(Boolean)) throw Error("There is no subject in the outline.");
  return { mask, size, bounds };
}
export function edgeCount(scan: Scan) {
  const [x, y, r, b] = scan.bounds;
  return Number(x === 0) + Number(y === 0) + Number(r >= scan.size[0]) + Number(b >= scan.size[1]);
}
export function clipped(scan: Scan) {
  return edgeCount(scan) > 0;
}
function extents(p: Float32Array, axis: ProjectionAxis) {
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity;
  const yaw = axis === "front" ? 0 : axis === "side" ? 90 : axis;
  if (!Number.isFinite(yaw) || Math.abs(yaw) > 180)
    throw Error("Choose a camera angle between −180° and 180°.");
  const radians = (yaw * Math.PI) / 180;
  const horizontal = yaw === 90 || yaw === -90 ? 0 : Math.cos(radians),
    forward = Math.abs(yaw) === 180 ? 0 : -Math.sin(radians);
  for (let i = 0; i < p.length; i += 3) {
    const u = horizontal * p[i] + forward * p[i + 2],
      v = -p[i + 1];
    x0 = Math.min(x0, u);
    x1 = Math.max(x1, u);
    y0 = Math.min(y0, v);
    y1 = Math.max(y1, v);
  }
  const w = x1 - x0,
    h = y1 - y0;
  if (!(h > 0 && w > 0 && Number.isFinite(h + w))) throw Error("The mesh has no visible outline.");
  return { cx: (x0 + x1) * 0.5, cy: (y0 + y1) * 0.5, w, h, horizontal, forward };
}
export function dimensions({ positions }: Volume) {
  const { w: width, h: height } = extents(positions, "front");
  const { w: depth } = extents(positions, "side");
  return { width, height, depth, ratio: depth / width };
}

// Pixel-centre coverage of every projected triangle, independent of material,
// camera near plane, light and triangle orientation. The silhouette is the
// union, so no depth buffer or GPU readback is necessary.
function paint(out: Uint8Array, n: number, xy: Float32Array, indices: Uint32Array) {
  for (let i = 0; i < indices.length; i += 3) {
    const a = 2 * indices[i],
      b = 2 * indices[i + 1],
      c = 2 * indices[i + 2];
    const x = xy[a],
      y = xy[a + 1],
      bx = xy[b],
      by = xy[b + 1],
      cx = xy[c],
      cy = xy[c + 1];
    const dx = bx - x,
      dy = by - y,
      ex = cx - x,
      ey = cy - y;
    const area = dx * ey - ex * dy;
    if (Math.abs(area) < 1e-8) continue;
    const lowX = Math.max(0, Math.ceil(Math.min(x, bx, cx) - 0.5));
    const highX = Math.min(n - 1, Math.floor(Math.max(x, bx, cx) - 0.5));
    const lowY = Math.max(0, Math.ceil(Math.min(y, by, cy) - 0.5));
    const highY = Math.min(n - 1, Math.floor(Math.max(y, by, cy) - 0.5));
    const winding = area > 0 ? 1 : -1,
      limit = Math.abs(area);
    for (let r = lowY; r <= highY; r++) {
      const row = r * n,
        v = r + 0.5 - y;
      for (let col = lowX; col <= highX; col++) {
        if (out[row + col] & 2) continue;
        const u = col + 0.5 - x;
        const p = (u * ey - v * ex) * winding,
          q = (dx * v - dy * u) * winding;
        if (p >= -1e-7 && q >= -1e-7 && p + q <= limit + 1e-7) out[row + col] |= 2;
      }
    }
  }
}

export function compareProjection(
  model: Volume,
  scan: Scan,
  axis: ProjectionAxis,
  size = 256,
): ProjectedCheck {
  if (!Number.isInteger(size) || size < 64 || size > 512)
    throw Error("Choose a supported comparison resolution.");
  const e = extents(model.positions, axis);
  const [x, y, r, b] = scan.bounds;
  const measuredAspect = (r - x) / (b - y),
    projectedAspect = e.w / e.h;
  const cx = (x + r) * 0.5,
    cy = (y + b) * 0.5;
  const scale = (size * 0.9) / Math.max(1, projectedAspect, measuredAspect);
  const pxRatio = scale / e.h;
  const xy = new Float32Array((model.positions.length * 2) / 3);
  for (let i = 0, j = 0; i < model.positions.length; i += 3) {
    xy[j++] =
      (model.positions[i] * e.horizontal + model.positions[i + 2] * e.forward - e.cx) * pxRatio + size / 2;
    xy[j++] = (-model.positions[i + 1] - e.cy) * pxRatio + size / 2;
  }
  const classes = new Uint8Array(size * size);
  for (let row = 0; row < size; row++) {
    const sy = Math.floor(((((row + 0.5 - size / 2) * (b - y)) / scale + cy) * scanSize) / scan.size[1]);
    if (sy < 0 || sy >= scanSize) continue;
    for (let col = 0; col < size; col++) {
      const sx = Math.floor(((((col + 0.5 - size / 2) * (b - y)) / scale + cx) * scanSize) / scan.size[0]);
      if (sx >= 0 && sx < scanSize) classes[row * size + col] = scan.mask[scanSize * sy + sx];
    }
  }
  paint(classes, size, xy, model.indices);
  let overlap = 0,
    missing = 0,
    extra = 0;
  for (const v of classes) {
    if (v === 3) overlap++;
    else if (v === 1) missing++;
    else if (v === 2) extra++;
  }
  if (!overlap && !missing) throw Error("Cannot compare an empty reference.");
  const total = overlap + missing + extra;
  return {
    size,
    classes,
    agreement: overlap / total,
    missed: missing / total,
    extra: extra / total,
    measuredAspect,
    projectedAspect,
    clipped: clipped(scan),
  };
}

// Map a background-colour witness from photo coordinates into the exact
// comparison canvas. A match in a small patch must not disappear into the
// average overlap of a large object.
import type { GapWitness } from "../../packages/design-brain/outline.mjs";
export interface WitnessScan extends Scan {
  hints: GapWitness[];
}
export type GapReview = { box: GapWitness["box"]; blocked: number };
export function checkGaps(hints: GapWitness[], scan: Scan, check: ProjectedCheck): GapReview[] {
  const { size, classes, measuredAspect, projectedAspect } = check;
  const [x, y, r, b] = scan.bounds;
  const k = (size * 0.9) / Math.max(1, projectedAspect, measuredAspect) / (b - y);
  return hints.map(({ pixels, size: n, box }) => {
    let occluded = 0;
    for (const p of pixels) {
      const px = (((p % n) + 0.5) * scan.size[0]) / n;
      const py = ((Math.floor(p / n) + 0.5) * scan.size[1]) / n;
      const col = Math.floor((px - (x + r) / 2) * k + size / 2);
      const row = Math.floor((py - (y + b) / 2) * k + size / 2);
      if (row >= 0 && col >= 0 && row < size && col < size && classes[row * size + col] & 2) occluded++;
    }
    return { box, blocked: occluded / pixels.length };
  });
}
