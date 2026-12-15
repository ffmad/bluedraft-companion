// One drag coordinate system for mouse, touch, pen and keyboard. The view is
// sampled at pointer-down, so changing the part's bounds cannot chase the cursor.
export type Rail = { x: number; y: number; rx: number; ry: number; direction: 1 | -1 };
export type RailBounds = { w: number; h: number; top: number; bottom: number; side: number };
const limit = (v: number, a: number, b: number) => Math.max(a, Math.min(v, b));
const turn = Math.PI * 2;
export function railAt(view: RailBounds, cx: number, cy: number, size: number, face?: number): Rail | null {
  const { w, h, top, bottom, side } = view;
  const inset = 24,
    r = w - side - inset,
    b = h - bottom - inset,
    t = top + inset;
  if (
    ![w, h, cx, cy, size].every(Number.isFinite) ||
    cx < 0 ||
    cx > w ||
    cy < 0 ||
    cy > h ||
    b <= t ||
    r - inset < 98
  )
    return null;
  if (face !== undefined) {
    const k = limit(Math.abs(face), 0.48, 1);
    const major = Math.min(
      limit(size * 1.16, 61, Math.min(280, w * 0.31)),
      (r - inset) / 2,
      (b - t) / (2 * k),
      cx - inset,
      r - cx,
      (cy - t) / k,
      (b - cy) / k,
    );
    if (major >= 48) return { x: cx, y: cy, rx: major, ry: major * k, direction: face >= 0 ? 1 : -1 };
  }
  // Edge-on, tiny or heavily cropped controls still have a useful travel range.
  const half = Math.min(112, (r - inset) / 2);
  return {
    x: limit(cx, inset + half, r - half),
    y: limit(cy + limit(size + 38, 61, h * 0.27), t, b),
    rx: half,
    ry: 0,
    direction: 1,
  };
}
export function at(rail: Rail, t: number) {
  const { x, y, rx, ry, direction } = rail;
  if (!ry) return { x: x + rx * (2 * t - 1), y };
  const a = t * turn;
  return { x: x + direction * rx * Math.sin(a), y: y + ry * Math.cos(a) };
}
export function fromPoint(rail: Rail, x: number, y: number, last: number) {
  const { rx, ry, direction } = rail,
    u = (x - rail.x) / rx;
  if (!ry) return limit(u * 0.5 + 0.5, 0, 1);
  const v = (y - rail.y) / ry;
  if (u * u + v * v < 0.04) return last;
  const angle = Math.atan2(direction * u, v) / turn;
  return angle + Math.round(last - angle);
}
export const spinValue = (v: number, min: number) => min + ((((v - min) % 360) + 360) % 360);
