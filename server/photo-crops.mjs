// Generalist paired per-item Reference-vs-Matched-Render crop sheet builder
// + Jolteon matched-log object visibility checker for photo_inventory.json.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

/**
 * Parse a normalized [x0, y0, x1, y1] bounding box in [0..1] from a photo_inventory item.
 * Supports:
 *   - explicit `item.ref_bbox = [x0, y0, x1, y1]` (pixels if > 1, normalized if <= 1)
 *   - string `item.region` containing `[x0..x1, y0..y1]` pixel bounds relative to `sourceDims`
 */
export function parseInventoryRegion(item, sourceDims) {
  const sw = Number(sourceDims?.[0] || 0);
  const sh = Number(sourceDims?.[1] || 0);
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  if (Array.isArray(item?.ref_bbox) && item.ref_bbox.length === 4 && item.ref_bbox.every(Number.isFinite)) {
    const [a, b, c, d] = item.ref_bbox;
    if (Math.max(a, b, c, d) <= 1.01) {
      const x0 = clamp01(Math.min(a, c));
      const y0 = clamp01(Math.min(b, d));
      const x1 = clamp01(Math.max(a, c));
      const y1 = clamp01(Math.max(b, d));
      return (x1 - x0 > 0.01 && y1 - y0 > 0.01) ? [x0, y0, x1, y1] : null;
    }
    if (sw > 0 && sh > 0) {
      const x0 = clamp01(Math.min(a, c) / sw);
      const y0 = clamp01(Math.min(b, d) / sh);
      const x1 = clamp01(Math.max(a, c) / sw);
      const y1 = clamp01(Math.max(b, d) / sh);
      return (x1 - x0 > 0.01 && y1 - y0 > 0.01) ? [x0, y0, x1, y1] : null;
    }
  }
  if (typeof item?.region === "string" && sw > 0 && sh > 0) {
    const m = item.region.match(/\[\s*(\d+(?:\.\d+)?)\s*\.\.\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\.\.\s*(\d+(?:\.\d+)?)\s*\]/);
    if (m) {
      const x0 = clamp01(Number(m[1]) / sw);
      const x1 = clamp01(Number(m[2]) / sw);
      const y0 = clamp01(Number(m[3]) / sh);
      const y1 = clamp01(Number(m[4]) / sh);
      return (x1 - x0 > 0.01 && y1 - y0 > 0.01) ? [x0, y0, x1, y1] : null;
    }
  }
  return null;
}

/**
 * Parse Jolteon render summary log into visible object UV boxes plus off-screen / occluded sets.
 */
export function parseJolteonLogObjects(log) {
  const visible = {};
  const offScreen = new Set();
  const occluded = new Set();
  for (const rawLine of String(log || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    const visMatch = line.match(
      /^([a-zA-Z0-9_.-]+):\s+uv=\[([0-9.]+)\.\.([0-9.]+),([0-9.]+)\.\.([0-9.]+)\]\s+fill=\S+\s+vis=([0-9.]+)%/
    );
    if (visMatch) {
      visible[visMatch[1]] = {
        u0: Number(visMatch[2]),
        u1: Number(visMatch[3]),
        v0: Number(visMatch[4]),
        v1: Number(visMatch[5]),
        vis: Number(visMatch[6]),
      };
      continue;
    }
    const zeroMatch = line.match(/hero\s+'([^']+)'\s+has\s+0\s+visible\s+pixels\s*\(([^)]+)\)/i);
    if (zeroMatch) {
      const name = zeroMatch[1];
      const reason = zeroMatch[2].toLowerCase();
      if (reason.includes("outside frustum")) offScreen.add(name);
      else occluded.add(name);
    }
  }
  return { visible, offScreen, occluded };
}

/**
 * Check that visible critical/high photo_inventory items were not completely clipped off-screen
 * or 100% occluded in renders/matched.png (ignores inferred_proxy and accepted_exception).
 */
export function checkInventoryVisibilityInMatched(photoInventory, matchedLog, knownMeshNames = null) {
  if (!photoInventory || !Array.isArray(photoInventory.items) || !matchedLog) {
    return { checked: 0, invisible: [] };
  }
  const parsed = parseJolteonLogObjects(matchedLog);
  const invisible = [];
  let checked = 0;
  for (const item of photoInventory.items) {
    const prio = String(item?.priority || "medium").toLowerCase();
    const st = String(item?.status || "omitted").toLowerCase();
    if ((prio !== "critical" && prio !== "high") || st !== "bound") continue;
    const rawBindings = typeof item?.binding === "string"
      ? [item.binding.trim()]
      : Array.isArray(item?.binding)
        ? item.binding.filter((v) => typeof v === "string" && v.trim()).map((v) => v.trim())
        : [];
    if (!rawBindings.length) continue;
    // Focus on mesh bindings (skip pure decal names when mesh names are known).
    const meshBindings = knownMeshNames instanceof Set && knownMeshNames.size > 0
      ? rawBindings.filter((b) => knownMeshNames.has(b))
      : rawBindings;
    if (!meshBindings.length) continue;
    checked++;
    const allZero = meshBindings.every((b) => parsed.offScreen.has(b) || parsed.occluded.has(b));
    if (allZero) {
      const reasons = meshBindings.map((b) => (parsed.offScreen.has(b) ? `${b}=outside_frustum` : `${b}=occluded`));
      invisible.push({
        id: item.id || "item",
        priority: prio,
        label: item.label || item.id || "item",
        bindings: meshBindings,
        reasons,
        visibilityException: item?.visibilityException === true,
      });
    }
  }
  return { checked, invisible };
}

/**
 * Build a paired full-resolution Reference (left) vs Matched Render (right) crop sheet
 * for up to `maxItems` high-priority visible inventory items with defined photo regions.
 * Pure Node + ffmpeg (no Python dependency).
 */
export async function buildPairedDetailCropSheet({
  refPath,
  refDims,
  matchedPath,
  matchedDims,
  photoInventory,
  outPath,
  maxItems = 8,
  tileSize = 260,
}) {
  if (!refPath || !matchedPath || !photoInventory || !Array.isArray(photoInventory.items)) return null;
  const rw = Number(refDims?.width || refDims?.[0] || 0);
  const rh = Number(refDims?.height || refDims?.[1] || 0);
  const mw = Number(matchedDims?.width || matchedDims?.[0] || 0);
  const mh = Number(matchedDims?.height || matchedDims?.[1] || 0);
  if (!rw || !rh || !mw || !mh) return null;

  const sourceDims = Array.isArray(photoInventory.source_dimensions) && photoInventory.source_dimensions.length === 2
    ? photoInventory.source_dimensions
    : [rw, rh];

  // Prioritize visible critical/high items, putting decal/small-detail items first so tiny prints are never lost.
  const candidates = [];
  for (const item of photoInventory.items) {
    const prio = String(item?.priority || "medium").toLowerCase();
    const st = String(item?.status || "").toLowerCase();
    if ((prio !== "critical" && prio !== "high") || st !== "bound") continue;
    const normBox = parseInventoryRegion(item, sourceDims);
    if (!normBox) continue;
    const rep = String(item?.representation || "").toLowerCase();
    const area = (normBox[2] - normBox[0]) * (normBox[3] - normBox[1]);
    // Rank score: decals/small details highest, then critical, then high.
    const score =
      (rep.includes("decal") ? 100 : 0) +
      (prio === "critical" ? 30 : 10) +
      (area < 0.15 ? 25 : 0);
    candidates.push({ item, normBox, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  const chosen = candidates.slice(0, maxItems);
  if (!chosen.length) return null;

  const clampPx = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));
  const cropSpec = (normBox, W, H) => {
    // Expand crop by 12% margin so surrounding context is preserved for visual comparison.
    const [u0, v0, u1, v1] = normBox;
    const dx = (u1 - u0) * 0.12;
    const dy = (v1 - v0) * 0.12;
    const x0 = clampPx((u0 - dx) * W, 0, W - 8);
    const y0 = clampPx((v0 - dy) * H, 0, H - 8);
    const x1 = clampPx((u1 + dx) * W, x0 + 8, W);
    const y1 = clampPx((v1 + dy) * H, y0 + 8, H);
    return { x: x0, y: y0, w: Math.max(8, x1 - x0), h: Math.max(8, y1 - y0) };
  };

  // Layout pairs into a 2-column grid (each cell = Ref | Render side by side, 2*tileSize wide x tileSize tall)
  const cols = chosen.length === 1 ? 1 : 2;
  const rows = Math.ceil(chosen.length / cols);
  const filters = [];
  const pairLabels = [];

  for (let i = 0; i < chosen.length; i++) {
    const { normBox } = chosen[i];
    const rc = cropSpec(normBox, rw, rh);
    const mc = cropSpec(normBox, mw, mh);
    filters.push(
      `[0:v]crop=${rc.w}:${rc.h}:${rc.x}:${rc.y},scale=${tileSize}:${tileSize}:force_original_aspect_ratio=decrease,pad=${tileSize}:${tileSize}:(ow-iw)/2:(oh-ih)/2:color=0x1b1e24,format=rgb24[r${i}]`
    );
    filters.push(
      `[1:v]crop=${mc.w}:${mc.h}:${mc.x}:${mc.y},scale=${tileSize}:${tileSize}:force_original_aspect_ratio=decrease,pad=${tileSize}:${tileSize}:(ow-iw)/2:(oh-ih)/2:color=0x1b1e24,format=rgb24[m${i}]`
    );
    filters.push(`[r${i}][m${i}]hstack=inputs=2,pad=${tileSize * 2 + 8}:${tileSize + 8}:4:4:color=0x2d333f[p${i}]`);
    pairLabels.push(`[p${i}]`);
  }

  // Pad last row if odd count and cols === 2
  const cellW = tileSize * 2 + 8;
  const cellH = tileSize + 8;
  while (pairLabels.length < cols * rows) {
    const idx = pairLabels.length;
    filters.push(`color=c=0x14171c:s=${cellW}x${cellH}:d=1,format=rgb24[pad${idx}]`);
    pairLabels.push(`[pad${idx}]`);
  }

  if (pairLabels.length === 1) {
    filters.push(`${pairLabels[0]}copy[out]`);
  } else {
    const layout = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        layout.push(`${c * cellW}_${r * cellH}`);
      }
    }
    filters.push(`${pairLabels.join("")}xstack=inputs=${pairLabels.length}:layout=${layout.join("|")}[out]`);
  }

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await exec(
    process.env.FFMPEG_BIN || "ffmpeg",
    [
      "-nostdin", "-y", "-v", "error",
      "-i", refPath,
      "-i", matchedPath,
      "-filter_complex", filters.join(";"),
      "-map", "[out]",
      "-frames:v", "1",
      outPath,
    ],
    { timeout: 30000, maxBuffer: 4 * 1024 * 1024 },
  );

  return {
    path: outPath,
    items: chosen.map(({ item, normBox }) => ({ id: item.id, label: item.label, normBox })),
  };
}
