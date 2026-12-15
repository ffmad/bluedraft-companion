// Shared by the local API and editor. The CLI makes the final decision on
// spatial constraints and verifies the source digest and revision on save.
export type Point = [number, number];
export const tools = ["edge", "keep_open", "unknown", "lattice", "plate"] as const;
export type Kind = typeof tools[number];
export type Mark = { kind: Kind; points_px: Point[]; radius_px?: number; pitch_px?: number };

export function minPoints(kind: Kind) {
  return kind === "edge" || kind === "keep_open" ? 2 : 3;
}
export function maxPoints(kind: Kind) {
  return kind === "plate" ? 3 : 32;
}

export function validMark(value: unknown, size: Point = [1024, 1024]): value is Mark {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some(k => !["kind", "points_px", "radius_px", "pitch_px"].includes(k))) return false;
  const { kind, points_px: points, radius_px, pitch_px } = value as Mark;
  if (!tools.includes(kind) || !Array.isArray(points)
    || points.length < minPoints(kind) || points.length > maxPoints(kind)) return false;
  if (radius_px !== undefined && (kind === "lattice" || kind === "unknown"
    || !Number.isFinite(radius_px) || radius_px <= 0 || radius_px > 64)) return false;
  if (pitch_px !== undefined && (kind !== "lattice"
    || !Number.isFinite(pitch_px) || pitch_px < 1 || pitch_px > 256)) return false;
  if (!points.every((p, i) => Array.isArray(p) && p.length === 2 &&
    p.every((n, j) => Number.isFinite(n) && n >= 0 && n <= size[j]) &&
    (!i || Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) > 1e-4))) return false;
  if (minPoints(kind) === 3) {
    const area2 = points.reduce((sum, [x, y], i) => {
      const [u, v] = points[(i + 1) % points.length];
      return sum + x * v - y * u;
    }, 0);
    if (Math.abs(area2) <= 1e-4) return false;
  }
  return true;
}

// The third click specifies signed distance to the first edge. Use a
// projection so the preview matches the generated plate even at an angle.
export function outline({ kind, points_px: points }: Mark): Point[] {
  if (kind !== "plate" || points.length !== 3) return points;
  const [[x, y], [a, b], [c, d]] = points;
  const dx = a - x, dy = b - y;
  const t = (dx * (d - y) - dy * (c - x)) / (dx * dx + dy * dy);
  if (!Number.isFinite(t)) return points;
  return [[x, y], [a, b], [a - dy * t, b + dx * t], [x - dy * t, y + dx * t]];
}

export function imagePoint(bounds: Pick<DOMRect, "left" | "top" | "width" | "height">,
  [w, h]: Point, x: number, y: number): Point {
  const coord = (offset: number, span: number, limit: number) =>
    Math.min(limit, Math.max(0, Math.round(100 * limit * offset / span) / 100));
  return [coord(x - bounds.left, bounds.width, w), coord(y - bounds.top, bounds.height, h)];
}
