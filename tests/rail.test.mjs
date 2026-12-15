import { test } from "node:test";
import assert from "node:assert/strict";
import { railAt, at, fromPoint, spinValue } from "../packages/viewer/rail.ts";
const desktop = { w: 1280, h: 800, side: 60, top: 72, bottom: 115 };
test("dials follow a continuous, reversible path across the seam from both sides", () => {
  for (const sign of [-1, 1]) {
    const r = railAt(desktop, 460, 310, 140, sign * 0.5);
    assert.equal(r.direction, sign);
    let last = 0;
    for (let i = 1; i <= 130; i++) {
      const p = at(r, i * 0.02);
      const next = fromPoint(r, p.x, p.y, last);
      assert.ok(Math.abs(next - i * 0.02) < 1e-8);
      last = next;
    }
    assert.equal(fromPoint(r, r.x, r.y, last), last);
    assert.equal(spinValue(-13, 0), 347);
    assert.equal(spinValue(184, -180), -176);
  }
});
test("working travel handles remain usable in small and clipped projections", () => {
  for (const v of [
    desktop,
    { w: 390, h: 660, side: 0, top: 122, bottom: 108 },
    { w: 740, h: 245, side: 58, top: 62, bottom: 72 },
  ]) {
    for (const [x, y, size] of [
      [25, 33, 6],
      [225, 191, 55],
      [v.w - 5, v.h - 5, 156],
    ]) {
      const r = railAt(v, x, y, size, 0.3);
      assert.ok(r);
      for (let i = 0; i <= 10; i++) {
        const p = at(r, i / 10);
        assert.ok(p.x >= 23.99 && p.x < v.w - 23.99 - v.side);
        assert.ok(p.y >= v.top + 23.99 && p.y < v.h - 23.99 - v.bottom);
        assert.ok(Math.abs(i / 10 - fromPoint(r, p.x, p.y, i / 10)) < 1e-8);
      }
    }
  }
  assert.equal(railAt(desktop, -185, 10, 52), null);
  assert.equal(railAt(desktop, 215, 310, Infinity), null);
});
