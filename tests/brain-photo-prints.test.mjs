import test from "node:test";
import assert from "node:assert/strict";
import {
  photoPrint,
  legacyPhotoPrint,
  appearsCopied,
  validParentPrint,
} from "../packages/design-brain/photo-print.mjs";

function mkScene(seed, { mirror = false, gain = 1.0, bias = 0, swapRB = false, thinMark = false } = {}) {
  const rgb = new Uint8Array(96 * 96 * 3);
  for (let y = 0; y < 96; y++) {
    for (let x = 0; x < 96; x++) {
      const sx = mirror ? 95 - x : x;
      const v1 = Math.sin((sx + seed * 13) * 0.14) * Math.cos((y + seed * 7) * 0.11);
      const v2 = ((sx * 3 + y * 5 + seed * 19) % 37) / 37;
      let r = Math.max(0, Math.min(255, Math.round((120 + 60 * v1 + 35 * v2) * gain + bias)));
      let g = Math.max(0, Math.min(255, Math.round((105 + 50 * v1 - 15 * v2) * gain + bias)));
      let b = Math.max(0, Math.min(255, Math.round((85 + 40 * v1 - 25 * v2) * gain + bias)));
      if (thinMark && sx >= 40 && sx <= 56 && y >= 24 && y <= 72) {
        r = 15;
        g = 18;
        b = 20; // localized thin feature/shadow change
      }
      if (swapRB) [r, b] = [b, r];
      const i = (y * 96 + x) * 3;
      rgb[i] = r;
      rgb[i + 1] = g;
      rgb[i + 2] = b;
    }
  }
  return rgb;
}

test("recompression and fine detail prints share one bounded record and returns null on flat fields", () => {
  const p = photoPrint(mkScene(1), 640, 480);
  assert.equal(p.length, 524);
  assert.equal(p[262], 2);
  assert.equal(photoPrint(new Uint8Array(96 * 96 * 3).fill(140), 640, 480), null);
});

test("v2 catches mirror flip, moderate exposure up/down, compound mirror+exposure, and aspect crossing 1.0 symmetrically", () => {
  const base = photoPrint(mkScene(1), 1001, 1000);
  const cands = [
    photoPrint(mkScene(1, { mirror: true }), 1001, 1000),
    photoPrint(mkScene(1, { gain: 1.18, bias: 4 }), 999, 1000),
    photoPrint(mkScene(1, { gain: 0.82, bias: -4 }), 1001, 1000),
    photoPrint(mkScene(1, { mirror: true, gain: 1.15 }), 999, 1000),
  ];
  for (const c of cands) {
    assert.equal(appearsCopied(base, c), true);
    assert.equal(appearsCopied(c, base), true);
  }
});

test("v2 rejects recolored copies, localized thin-detail changes, distinct scenes, and aspect changes", () => {
  const base = photoPrint(mkScene(1), 640, 480);
  const recolored = photoPrint(mkScene(1, { swapRB: true }), 640, 480);
  const thinEdit = photoPrint(mkScene(1, { thinMark: true }), 640, 480);
  const other = photoPrint(mkScene(2), 640, 480);
  const croppedAspect = photoPrint(mkScene(1), 640, 640);
  for (const neg of [recolored, thinEdit, other, croppedAspect]) {
    assert.equal(appearsCopied(base, neg), false);
    assert.equal(appearsCopied(neg, base), false);
  }
});

test("preserves original v1 votes in either order, including derived detail provenance", () => {
  const rgb = mkScene(3);
  const a1 = legacyPhotoPrint(rgb, 640, 480);
  const b1 = legacyPhotoPrint(rgb, 640, 480);
  const m1 = legacyPhotoPrint(mkScene(3, { mirror: true }), 640, 480);
  const a2 = photoPrint(rgb, 640, 480);
  const key = (b) => Buffer.from(b).toString("base64");
  assert.equal(validParentPrint(key(a2)), true);
  assert.equal(validParentPrint(key(a1)), true);
  assert.equal(validParentPrint(key(a1) + "%"), false);
  assert.equal(validParentPrint(key(a2.subarray(0, 510))), false);
  assert.equal(a1.length, 262);
  assert.equal(a1[0], 1);
  assert.equal(appearsCopied(a1, b1), true);
  assert.equal(appearsCopied(a1, m1), false);
  assert.equal(appearsCopied(a1, a2), true);
  assert.equal(appearsCopied(a2, a1), true);
});
