import test from "node:test";
import assert from "node:assert/strict";
import { locateCurves } from "../packages/design-brain/round-edge.mjs";
function field(width, height, draw) {
  const rgb = Buffer.alloc(256 * 256 * 3);
  for (let y = 0; y < 256; y++)
    for (let x = 0; x < 256; x++) {
      const offset = (y * 256 + x) * 3;
      rgb.fill(draw(((x + 0.5) / 256) * width, ((y + 0.5) / 256) * height), offset, offset + 3);
    }
  return rgb;
}
function ellipse(x, y, cx, cy, a, b, ang) {
  const c = Math.cos(ang),
    s = Math.sin(ang);
  return Math.hypot((c * (x - cx) + s * (y - cy)) / a, (c * (y - cy) - s * (x - cx)) / b);
}

test("projected axes preserve image aspect, with no assumptions about object depth", () => {
  for (const [width, height, ratio, angle] of [
    [480, 800, 1, 0],
    [880, 520, 0.71, 0.36],
    [500, 500, 0.38, -0.8],
    [400, 620, 0.58, 0.91],
  ]) {
    const m = 0.32 * Math.min(width, height);
    const rgb = field(width, height, (x, y) =>
      ellipse(x, y, 0.48 * width, 0.55 * height, m, m * ratio, angle) < 1 ? 184 : 37,
    );
    const curves = locateCurves(rgb, { width, height });
    assert.equal(curves.length, 1);
    const [p] = curves;
    assert(Math.abs(p.ratio - ratio) < 0.025);
    assert(Math.abs(p.center[0] - 0.48) < 0.012 && Math.abs(p.center[1] - 0.55) < 0.012);
    const length = ([u, v]) => Math.hypot(u * width, v * height);
    assert(Math.abs(length(p.major) - m) < 0.03 * m);
    assert(Math.abs(length(p.minor) - m * ratio) < 0.03 * m);
    assert.ok(p.coverage > 0.9);
    assert.deepEqual(locateCurves(rgb, { width, height }), curves);
    for (const [x, y] of p.strokes.flat())
      assert(
        Math.abs(ellipse(x * width, y * height, 0.48 * width, 0.55 * height, m, m * ratio, angle) - 1) <
          0.035,
      );
  }
});
test("separate curved objects stay distinct and the overlay omits a blocked arc", () => {
  const rgb = field(640, 480, (x, y) => {
    if (x < 100 && Math.abs(y - 220) < 40) return 39;
    return [196, 454].some((cx) => Math.abs(ellipse(x, y, cx, 220, 114, 91, 0.2) - 1) < 0.1) ? 175 : 39;
  });
  const hits = locateCurves(rgb, { width: 640, height: 480 }).sort((a, b) => a.center[0] - b.center[0]);
  assert.equal(hits.length, 2);
  assert(hits[0].center[0] < 0.4 && hits[1].center[0] > 0.6);
  assert(hits[0].strokes.flat().every(([x, y]) => x * 640 >= 100 || Math.abs(y * 480 - 220) >= 34));
});
test("incomplete outlines, checker patterns, plane edges and unavailable inputs do not suggest a round part", () => {
  for (const draw of [
    () => 120,
    (x, y) => (x > 100 && x < 420 && y > 180 && y < 450 ? 200 : 24),
    (x, y) => ((((x / 13) | 0) + ((y / 13) | 0)) % 2 ? 164 : 56),
    (x, y) => (ellipse(x, y, 256, -60, 155, 230, 0) < 1 ? 220 : 27),
    (x, y) => Math.round(140 + 82 * Math.cos(0.38 * (0.7 * x - 0.6 * y))),
  ])
    assert.deepEqual(locateCurves(field(512, 512, draw), { width: 512, height: 512 }), []);
  assert.deepEqual(locateCurves(new Uint8Array(9)), []);
  assert.deepEqual(locateCurves(Buffer.alloc(256 * 256 * 3), { width: Infinity, height: 0 }), []);
});
