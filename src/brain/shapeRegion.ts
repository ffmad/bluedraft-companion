import type { EdgeProjection } from "../../packages/design-brain/round-edge.mjs";
import type { Query } from "./photos";
import { selectionGaps } from "../../packages/design-brain/outline.mjs";
import { scanSize, type Scan } from "./shapeProjection.ts";

// A strong contour can identify a small *part* of the intended subject.
// Round projected boundaries include discs, markings, reflections and rims.
// Check their filled support, not just whether the bounding boxes coincide.
export function singleEdge(scan: Scan, edges: EdgeProjection[]) {
  for (const e of edges) {
    if (e.coverage < 0.76) continue;
    const [a, b] = e.major,
      [c, d] = e.minor,
      det = a * d - b * c;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-6) continue;
    let overlap = 0,
      total = 0;
    for (let j = 0; j < scanSize; j++)
      for (let i = 0; i < scanSize; i++) {
        const x = (i + 0.5) / scanSize - e.center[0],
          y = (j + 0.5) / scanSize - e.center[1];
        const inside = (x * d - y * c) ** 2 + (y * a - x * b) ** 2 <= det * det;
        const selected = scan.mask[scanSize * j + i];
        if (inside || selected) total++;
        if (inside && selected) overlap++;
      }
    if (total > 0 && overlap / total >= 0.89) return e;
  }
  return undefined;
}

// Compare gradients near but outside the recovered region with the
// texture of the outer frame. Do not count a strong outline itself.
// A patterned backdrop may also account for excess edges; this is a
// request to inspect a selection, never proof of a particular part.
export function exteriorEdges(
  pixels: Uint8Array,
  width: number,
  height: number,
  scan: Scan,
): number | undefined {
  const n = 128,
    size = n * n,
    dist = new Uint8Array(size);
  if (pixels.length !== width * height * 4 || width < 4 || height < 4) return;
  const src = new Int32Array(size);
  let area = 0;
  for (let y = 0; y < n; y++) {
    const sy = Math.floor(((y + 0.5) * height) / n) * width,
      my = Math.floor(((y + 0.5) * scanSize) / n) * scanSize;
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      src[i] = 4 * (sy + Math.floor(((x + 0.5) * width) / n));
      if (scan.mask[my + Math.floor(((x + 0.5) * scanSize) / n)]) area++;
      else dist[i] = Math.min(35, x ? dist[i - 1] + 1 : 35, y ? dist[i - n] + 1 : 35);
    }
  }
  // Two-pass Manhattan distance transform, saturated past the sampling ring.
  for (let i = size - 1; i >= 0; i--)
    dist[i] = Math.min(dist[i], i % n === n - 1 ? 35 : dist[i + 1] + 1, i >= size - n ? 35 : dist[i + n] + 1);
  const radius = Math.min(34, Math.max(12, Math.round(0.7 * Math.sqrt(area / Math.PI))));
  const strong = (i: number) => {
    for (let c = 0; c < 3; c++) {
      const a = pixels[src[i - n - 1] + c],
        b = pixels[src[i - n + 1] + c],
        d = pixels[src[i + n - 1] + c],
        f = pixels[src[i + n + 1] + c];
      const dx = b + f - a - d + 2 * (pixels[src[i + 1] + c] - pixels[src[i - 1] + c]);
      const dy = d + f - a - b + 2 * (pixels[src[i + n] + c] - pixels[src[i - n] + c]);
      if (dx * dx + dy * dy >= (4 * 22) ** 2) return 1;
    }
    return 0;
  };
  let outer = 0,
    outerEdges = 0,
    ring = 0,
    ringEdges = 0;
  for (let y = 2; y < n - 2; y++)
    for (let x = 2; x < n - 2; x++) {
      const i = y * n + x;
      if (dist[i] < 4) continue;
      const edge = Math.min(y, x, n - 1 - x, n - 1 - y);
      if (edge >= 6 && dist[i] > radius) continue;
      const hit = strong(i);
      if (edge < 6) {
        outer++;
        outerEdges += hit;
      }
      if (edge >= 3 && dist[i] <= radius) {
        ring++;
        ringEdges += hit;
      }
    }
  if (outer < 64 || ring < 64) return;
  return Math.max(0, ringEdges / ring - outerEdges / outer);
}
export type RegionRisk = "frame" | "selection" | "edge" | "extent" | "round" | "surround";
export const requiresConfirmation = (risk?: RegionRisk) => !!risk && risk !== "round" && risk !== "surround";
export function scopeRisk(
  scan: Scan,
  edge?: EdgeProjection,
  q?: Query,
  excess?: number,
): RegionRisk | undefined {
  if (q?.selected) return;
  const agreement = (other?: number[]) => {
    if (!other) return;
    const [x, y, w, h] = other;
    const [l, t, r, b] = scan.bounds,
      [W, H] = scan.size;
    const area = ((r - l) * (b - t)) / (W * H);
    const overlap =
      Math.max(0, Math.min(r / W, x + w) - Math.max(l / W, x)) *
      Math.max(0, Math.min(b / H, y + h) - Math.max(t / H, y));
    return overlap / (area + w * h - overlap);
  };
  const contour = q?.outline?.usable ? agreement(q.outline.box) : undefined;
  const trace = agreement(q?.trace?.box);
  if (
    q?.trace?.state === "isolated_single_border_clipped" ||
    q?.trace?.state === "clipped" ||
    (q?.outline?.usable && q.outline.touchesEdge && (contour ?? 0) < 0.85)
  )
    return "frame";
  const round = !!(edge || (q?.curves && singleEdge(scan, q.curves)));
  if (q?.trace?.state === "multiple_objects" || q?.trace?.state === "ambiguous_multi_object") {
    // A detector may split a printed motif into several subjects even
    // though the closed outer contour has a clean surround.
    if (round && excess !== undefined && excess < 0.08) return "round";
    return "selection";
  }
  if (round && (excess === undefined || excess >= 0.08)) return "edge";
  if ((contour ?? 1) < 0.58 || (trace ?? 1) < 0.58) return "extent";
  if (round) return "round";
  if (excess !== undefined && excess >= 0.1) return "surround";
}

// Compare foreground occupancy at the same pixel coordinates. Comparing
// only rectangles cannot reveal a missing foot or a filled loop.
export function alternativeRegion(scan: Scan, proposal: Query["projectionMask"]) {
  if (!proposal || proposal.mask.length !== 12288) return;
  const candidate = Uint8Array.from(atob(proposal.mask), (b) => (b.charCodeAt(0) >= 128 ? 255 : 0));
  if (candidate.length !== scan.mask.length) return;
  const border = scan.mask.map((p) => (p ? 255 : 0));
  let union = 0,
    changed = 0;
  for (let i = 0; i < candidate.length; i++) {
    if (border[i] || candidate[i]) union++;
    if (border[i] !== candidate[i]) changed++;
  }
  if (!union) return;
  const disagreement = changed / union;
  const openings = selectionGaps(candidate).length !== selectionGaps(border).length;
  if (disagreement < 0.06 && !openings) return;
  return { border, candidate, proposal, disagreement, openings, inspect: disagreement > 0.2 || openings };
}
// Render the exact mask as merged horizontal runs in its photo frame.
export function maskPath(mask: Uint8Array) {
  const runs: string[] = [];
  for (let y = 0; y < scanSize; y++)
    for (let x = 0; x < scanSize; ) {
      const offset = y * scanSize;
      if (!mask[offset + x]) {
        x++;
        continue;
      }
      const start = x++;
      while (x < scanSize && mask[offset + x]) x++;
      runs.push("M" + start + " " + y + "H" + x + "v1H" + start + "Z");
    }
  return runs.join("");
}
