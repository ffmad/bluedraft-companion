import { test } from "node:test";
import assert from "node:assert/strict";
import { compareProjection, dimensions, unpackScan } from "../src/brain/shapeProjection.ts";

function part(x, y, z, w, h, depth) {
  const p = new Float32Array(24);
  for (let i = 0; i < 8; i++)
    p.set([x + (i & 1 ? w : 0), y + (i & 2 ? h : 0), z + (i & 4 ? depth : 0)], i * 3);
  return { positions: p, indices: new Uint32Array([0, 2, 1, 1, 2, 3, 1, 5, 3, 3, 5, 7]) };
}
function scan(x, y, w, h, cut = (i, j) => false) {
  const a = new Uint8Array(1152);
  for (let j = y; j < y + h; j++)
    for (let i = x; i < x + w; i++) {
      const k = 96 * j + i;
      if (!cut(i, j)) a[k >> 3] |= 128 >> (k & 7);
    }
  return unpackScan(a, [96, 96], [x, y, x + w, y + h]);
}
test("an incorrect side remains visible even when the front fits perfectly", () => {
  const box = part(-0.5, 4, 0.5, 1, 1, 0.25);
  assert.deepEqual(dimensions(box), { height: 1, width: 1, depth: 0.25, ratio: 0.25 });
  const front = compareProjection(box, scan(20, 15, 56, 56), "front");
  assert.equal(front.agreement, 1);
  const side = compareProjection(box, scan(40, 10, 28, 56), "side");
  assert.ok(Math.abs(side.agreement - 0.5) < 0.01);
  assert.equal(side.extra, 0);
  assert.ok(side.missed > 0.49);
  assert.ok(Math.abs(compareProjection(box, scan(4, 10, 14, 56), "side").agreement - 1) < 0.01);
});
test("a missing cutout is counted as excess material, and clipping is observable", () => {
  const box = part(0, 0, 0, 1, 1, 1);
  const result = compareProjection(
    box,
    scan(0, 4, 88, 88, (i, j) => i >= 22 && i < 66 && j >= 26 && j < 70),
    "front",
  );
  assert.ok(Math.abs(result.extra - 0.25) < 0.01);
  assert.equal(result.clipped, true);
  assert.equal(result.missed, 0);
  assert.ok(Math.abs(result.missed + result.extra + result.agreement - 1) < 1e-6);
});
test("the side camera sees positive Z on the left, and upper parts stay above lower ones", () => {
  const tiny = part(0, 1, 1, 1, 1, 1);
  const base = part(0, 0, 0, 1, 1, 2);
  const m = {
    positions: Float32Array.of(...tiny.positions, ...base.positions),
    indices: Uint32Array.of(...tiny.indices, ...base.indices.map((i) => i + 8)),
  };
  const left = compareProjection(
    m,
    scan(8, 8, 80, 80, (i, j) => j < 48 && i >= 48),
    "side",
  );
  const right = compareProjection(
    m,
    scan(8, 8, 80, 80, (i, j) => j < 48 && i < 48),
    "side",
  );
  assert.equal(left.agreement, 1);
  assert.ok(right.agreement < 0.52);
});
test("non-square source coordinates do not stretch an outline", () => {
  const s = scan(12, 24, 72, 48);
  s.size = [192, 96];
  s.bounds = [24, 24, 168, 72];
  const result = compareProjection(part(0, 0, 0, 3, 1, 1), s, "front");
  assert.equal(result.measuredAspect, 3);
  assert.equal(result.agreement, 1);
  assert.throws(() => unpackScan(new Uint8Array(1152), s.size, s.bounds), /no subject/);
});

import { scopeRisk, singleEdge } from "../src/brain/shapeRegion.ts";
test("a profile comparison asks before treating a lone internal face or clipped extent as the intended subject", () => {
  const c = scan(24, 32, 48, 32, (x, y) => ((x + 0.5 - 48) / 24) ** 2 + ((y + 0.5 - 48) / 16) ** 2 > 1);
  const e = { major: [0.25, 0], minor: [0, 1 / 6], coverage: 0.98, center: [0.5, 0.5] };
  assert.equal(singleEdge(c, [e]), e);
  assert.equal(
    singleEdge(c, [
      { ...e, coverage: 0.25 },
      { ...e, center: [0.1, 0.1] },
    ]),
    undefined,
  );
  assert.equal(scopeRisk(c, e), "edge");
  assert.equal(scopeRisk(c, e, { selected: true }), undefined);
  assert.equal(scopeRisk(c, null, { outline: { usable: true, box: [0, 0, 0.95, 0.96] } }), "extent");
  assert.equal(scopeRisk(c, null, { outline: { usable: true, touchesEdge: true } }), "frame");
  assert.equal(scopeRisk(c, null, { outline: { usable: true, box: [0.25, 1 / 3, 0.5, 1 / 3] } }), undefined);
});

import { exteriorEdges, requiresConfirmation } from "../src/brain/shapeRegion.ts";
test("a circular outline with a clean surround is a reminder, not a forced correction", () => {
  const mask = scan(24, 24, 48, 48, (x, y) => Math.hypot(x + 0.5 - 48, y + 0.5 - 48) > 24);
  const e = { major: [0.25, 0], minor: [0, 0.25], coverage: 0.92, center: [0.5, 0.5] };
  const rgb = new Uint8Array(128 * 128 * 4);
  for (let i = 0; i < 128 * 128; i++) {
    const r = Math.hypot((i % 128) + 0.5 - 64, Math.floor(i / 128) + 0.5 - 64);
    rgb[4 * i] = r < 32 ? 177 : 0;
  }
  const clear = exteriorEdges(rgb, 128, 128, mask);
  assert.equal(clear, 0);
  const q = { outline: { usable: true, touchesEdge: true, box: [0.25, 0.25, 0.5, 0.5] } };
  assert.equal(requiresConfirmation(scopeRisk(mask, e, q, clear)), false);
  assert.equal(scopeRisk(mask, e, { ...q, trace: { box: [0, 0, 0.95, 0.9] } }, clear), "extent");
  for (let i = 0; i < 128 * 128; i++) {
    const r = Math.hypot((i % 128) + 0.5 - 64, Math.floor(i / 128) + 0.5 - 64);
    if (r > 36 && r < 51) rgb[4 * i + 1] = i % 4 < 2 ? 255 : 0;
  }
  const outside = exteriorEdges(rgb, 128, 128, mask);
  assert(outside > 0.1);
  assert.equal(requiresConfirmation(scopeRisk(mask, e, q, outside)), true);
  assert.equal(requiresConfirmation(scopeRisk(mask, undefined, q, outside)), false);
});

import { alternativeRegion, maskPath } from "../src/brain/shapeRegion.ts";
test("a filled cutout changes the proposed construction even with matching boxes and almost identical occupancy", () => {
  const a = scan(8, 16, 80, 64);
  const b = scan(8, 16, 80, 64, (i, j) => i >= 20 && i < 31 && j >= 23 && j < 36);
  const proposal = (m) => ({
    method: "subject",
    mask: Buffer.from(m.mask.map((v) => (v ? 255 : 0))).toString("base64"),
  });
  assert.equal(alternativeRegion(a, proposal(a)), undefined);
  const change = alternativeRegion(a, proposal(b));
  assert(change.inspect && change.openings && change.disagreement < 0.05);
  assert.notEqual(maskPath(change.border), maskPath(change.candidate));
  assert.equal(alternativeRegion(a, proposal(scan(8, 16, 40, 32))).inspect, true);
  assert.equal(alternativeRegion(a, proposal(scan(8, 16, 74, 64))).inspect, false);
  assert.equal(alternativeRegion(b, undefined), undefined);
});
