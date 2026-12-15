import test from "node:test";
import assert from "node:assert/strict";
import {
  DETECTOR_VERSION,
  DEFAULT_THRESHOLDS,
  detectRepeatingBands,
} from "../packages/design-brain/repeating-bands.mjs";
function makeRaster(N, pixelFn) {
  const buf = Buffer.alloc(N * N * 3);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const [r, g, b] = pixelFn(x / N, y / N, x, y);
      const off = (y * N + x) * 3;
      buf[off] = Math.max(0, Math.min(255, Math.round(r)));
      buf[off + 1] = Math.max(0, Math.min(255, Math.round(g)));
      buf[off + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }
  return buf;
}

function boxIoU(a, b) {
  const ax1 = a[0] + a[2],
    ay1 = a[1] + a[3];
  const bx1 = b[0] + b[2],
    by1 = b[1] + b[3];
  const ix = Math.max(0, Math.min(ax1, bx1) - Math.max(a[0], b[0]));
  const iy = Math.max(0, Math.min(ay1, by1) - Math.max(a[1], b[1]));
  const inter = ix * iy;
  const uni = a[2] * a[3] + b[2] * b[3] - inter;
  return uni > 0 ? inter / uni : 0;
}

function runUnitTests() {
  // 1. Invalid inputs fail closed cleanly without throwing
  assert.equal(detectRepeatingBands(null, null).ok, false);
  assert.equal(detectRepeatingBands(Buffer.alloc(100), Buffer.alloc(196608)).ok, false);
  assert.equal(detectRepeatingBands(Buffer.alloc(27648), Buffer.alloc(100)).ok, false);
  assert.equal(detectRepeatingBands("not-valid", Buffer.alloc(196608)).ok, false);

  // 2. Localized vertical shaded relief (8 cycles inside [0.22..0.78, 0.20..0.80] on white studio bg)
  const gtBox = [0.22, 0.2, 0.56, 0.6];
  const vertFn = (u, v) => {
    if (u >= 0.22 && u <= 0.78 && v >= 0.2 && v <= 0.8) {
      const phase = ((u - 0.22) / 0.56) * 8 * 2 * Math.PI;
      const val = 115 + 50 * Math.sin(phase);
      return [val, val, val];
    }
    return [242, 242, 242];
  };
  const v96 = makeRaster(96, vertFn);
  const v256 = makeRaster(256, vertFn);
  const resBuf = detectRepeatingBands(v96, v256);

  // Verify Buffer, offset Uint8Array subarray, and base64 produce bit-identical JSON
  const padded96 = new Uint8Array(v96.length + 13);
  padded96.set(v96, 7);
  const padded256 = new Uint8Array(v256.length + 19);
  padded256.set(v256, 11);
  const resU8 = detectRepeatingBands(
    padded96.subarray(7, 7 + v96.length),
    padded256.subarray(11, 11 + v256.length),
  );
  const resB64 = detectRepeatingBands(v96.toString("base64"), v256.toString("base64"));
  assert.deepEqual(resU8, resBuf, "Uint8Array subarray must match Buffer identically");
  assert.deepEqual(resB64, resBuf, "base64 must match Buffer identically");

  assert.equal(resBuf.ok, true);
  assert.equal(resBuf.status, "present_repeating_bands");
  assert.equal(resBuf.present, true);
  assert.ok(Math.abs(resBuf.orientationDeg - 90) <= 5, `expected ~90 deg, got ${resBuf.orientationDeg}`);
  assert.ok(Math.abs(resBuf.repeatCount - 8) <= 2, `expected ~8 repeats, got ${resBuf.repeatCount}`);
  const iou = boxIoU(resBuf.locator, gtBox);
  assert.ok(
    iou >= 0.65,
    `expected tight locator IoU >= 0.65, got ${iou.toFixed(3)} box=${JSON.stringify(resBuf.locator)}`,
  );
  assert.equal(resBuf.reliefSeparation.verdict, "achromatic_shaded_candidate");
  assert.ok(resBuf.reliefSeparation.monocularCaveat.includes("zero 3D topology"));

  // 3. Horizontal shaded relief (10 cycles on white studio bg)
  const horizFn = (u, v) => {
    if (u >= 0.15 && u <= 0.85 && v >= 0.18 && v <= 0.82) {
      const val = 115 + 50 * Math.sin(((v - 0.18) / 0.64) * 10 * 2 * Math.PI);
      return [val * 0.95, val * 0.9, val * 0.82]; // warm tinted monochrome
    }
    return [242, 242, 242];
  };
  const hRes = detectRepeatingBands(makeRaster(96, horizFn), makeRaster(256, horizFn));
  assert.equal(hRes.status, "present_repeating_bands");
  assert.ok(
    hRes.orientationDeg <= 5 || hRes.orientationDeg >= 175,
    `expected ~0 deg, got ${hRes.orientationDeg}`,
  );
  assert.ok(Math.abs(hRes.repeatCount - 10) <= 2, `expected ~10 repeats, got ${hRes.repeatCount}`);

  // 4. Chromatic colored stripes (dark crimson on white print) -> ambiguous_chromatic_pattern
  const chromFn = (u) => {
    const t = 0.5 + 0.5 * Math.sin(u * 14 * 2 * Math.PI);
    return [240 - 80 * t, 240 - 215 * t, 240 - 215 * t];
  };
  const cRes = detectRepeatingBands(makeRaster(96, chromFn), makeRaster(256, chromFn));
  assert.equal(cRes.present, false);
  assert.equal(cRes.status, "ambiguous_chromatic_pattern");
  assert.equal(cRes.reliefSeparation.verdict, "chromatic_ink_or_print");

  // 5. Isoluminant alternating red/cyan stripes -> never present
  const isoFn = (u) => {
    const t = 0.5 + 0.5 * Math.sin(u * 12 * 2 * Math.PI);
    return [200 * t + 40 * (1 - t), 40 * t + 200 * (1 - t), 40 * t + 200 * (1 - t)];
  };
  const isoRes = detectRepeatingBands(makeRaster(96, isoFn), makeRaster(256, isoFn));
  assert.equal(isoRes.present, false);

  // 6. Razor-sharp binary B&W flat ink square wave -> ambiguous_flat_ink_or_shadow
  const binFn = (u) => (Math.sin(u * 14 * 2 * Math.PI) >= 0 ? [250, 250, 250] : [8, 8, 8]);
  const binRes = detectRepeatingBands(makeRaster(96, binFn), makeRaster(256, binFn));
  assert.equal(binRes.present, false);
  assert.equal(binRes.status, "ambiguous_flat_ink_or_shadow");
  assert.equal(binRes.reliefSeparation.verdict, "flat_binary_ink_or_shadow");

  // 7. Dashed text-like horizontal lines -> ambiguous_fragmented_or_text (never present)
  const textFn = (u, v) => {
    const inLine = Math.sin(v * 20 * 2 * Math.PI) < -0.25;
    const inStroke = Math.sin(u * 55 * 2 * Math.PI) > -0.1 && Math.sin(u * 7 * 2 * Math.PI) > -0.6;
    const val = inLine && inStroke ? 35 : 235;
    return [val, val, val];
  };
  const txtRes = detectRepeatingBands(makeRaster(96, textFn), makeRaster(256, textFn));
  assert.equal(txtRes.present, false, `text-like lines must not commit: ${txtRes.status}`);

  // 8. 2D checkerboard -> never present
  const chkFn = (u, v) => {
    const s = Math.sin(u * 14 * 2 * Math.PI) * Math.sin(v * 14 * 2 * Math.PI);
    const val = 130 + 60 * s;
    return [val, val, val];
  };
  const chkRes = detectRepeatingBands(makeRaster(96, chkFn), makeRaster(256, chkFn));
  assert.equal(chkRes.present, false, `2D checkerboard must not commit: ${chkRes.status}`);

  // 9. Faint low-contrast ripple (glaze/ringing on mid-grey surface inside studio bg) -> absent_low_periodicity
  const faintFn = (u, v) => {
    if (u >= 0.15 && u <= 0.85 && v >= 0.15 && v <= 0.85) {
      const val = 165 + 4 * Math.sin(u * 14 * 2 * Math.PI);
      return [val, val, val];
    }
    return [245, 245, 245];
  };
  const faintRes = detectRepeatingBands(makeRaster(96, faintFn), makeRaster(256, faintFn));
  assert.equal(faintRes.present, false);
  assert.equal(faintRes.status, "absent_low_periodicity");

  // 10. Smooth linear gradient (non-uniform border, zero periodic contrast after plane detrend) -> low_texture_or_flat
  const gradFn = (u, v) => {
    const val = 60 + 140 * u + 30 * v;
    return [val, val, val];
  };
  const flatRes = detectRepeatingBands(makeRaster(96, gradFn), makeRaster(256, gradFn));
  assert.equal(flatRes.present, false);
  assert.equal(flatRes.status, "absent_low_periodicity");
  assert.equal(flatRes.visibility, "low_texture_or_flat");

  // 11. Tiny 18x18 object on uniform studio white -> insufficient_interior_resolution
  const tinyFn = (u, v) =>
    Math.abs(u - 0.5) < 0.04 && Math.abs(v - 0.5) < 0.04 ? [50, 50, 50] : [250, 250, 250];
  const tinyRes = detectRepeatingBands(makeRaster(96, tinyFn), makeRaster(256, tinyFn));
  assert.equal(tinyRes.present, false);
  assert.equal(tinyRes.status, "insufficient_interior_resolution");
  assert.equal(tinyRes.locator, null);
}
test(
  "Periodic regions localize to the panel. A print, text, shadow or a faint ripple cannot establish relief.",
  runUnitTests,
);
test("Adversarial step-edge / rim-glare / isolated-bar / double-rail negatives never commit", () => {
  // A. Single curved marble rim + specular highlight + black apron (synthetic twin of table.png)
  const rimFn = (u, v) => {
    const edgeY = 0.42 + 0.12 * u + 0.06 * (u - 0.5) * (u - 0.5);
    const d = v - edgeY;
    if (d < -0.04) {
      // Bright veined slab with slight specular ridge
      const glare = 18 * Math.exp(-Math.pow((d + 0.08) / 0.03, 2));
      const v0 = 205 + glare - 12 * u;
      return [v0, v0 * 0.99, v0 * 0.96];
    }
    if (d < 0.025) {
      // Beveled rim band
      const t = (d + 0.04) / 0.065;
      const v0 = 215 * (1 - t) + 125 * t;
      return [v0, v0 * 0.98, v0 * 0.95];
    }
    // Deep matte dark apron
    const v0 = 18 + 8 * Math.sin(u * 4);
    return [v0, v0, v0 + 2];
  };
  const rimRes = detectRepeatingBands(makeRaster(96, rimFn), makeRaster(256, rimFn));
  assert.equal(rimRes.present, false, `curved rim+apron must not commit: ${rimRes.status}`);
  assert.equal(rimRes.status, "absent_low_periodicity");
  assert.equal(rimRes.locator, null);

  // B. Single bright road stripe + dark curb shadow
  const stripeFn = (u, v) => {
    const d = (v - 0.5) * 0.92 + (u - 0.5) * 0.39;
    let val = 105 + 10 * Math.sin(u * 5 + v * 3);
    if (Math.abs(d) < 0.028) val = 235;
    else if (d >= 0.028 && d < 0.062) val = 42;
    return [val, val, val];
  };
  const stripeRes = detectRepeatingBands(makeRaster(96, stripeFn), makeRaster(256, stripeFn));
  assert.equal(stripeRes.present, false, `single stripe+curb must not commit: ${stripeRes.status}`);

  // C. Double parallel mechanical rails (2 cycles only, below 4-cycle threshold)
  const doubleRailFn = (u, v) => {
    if (u > 0.12 && u < 0.88 && v > 0.3 && v < 0.62) {
      const r1 = Math.exp(-Math.pow((v - 0.4) / 0.018, 2));
      const r2 = Math.exp(-Math.pow((v - 0.5) / 0.018, 2));
      const val = 55 + 165 * Math.max(r1, r2);
      return [val, val, val];
    }
    return [135, 132, 128];
  };
  const railRes = detectRepeatingBands(makeRaster(96, doubleRailFn), makeRaster(256, doubleRailFn));
  assert.equal(railRes.present, false, `double rail (2 bars) must not commit: ${railRes.status}`);

  // D. Hard high-contrast frame border step edge around smooth object
  const borderFn = (u, v) => {
    if (u < 0.06 || u > 0.94 || v < 0.06 || v > 0.94) return [18, 18, 18];
    if (u < 0.095 || u > 0.905 || v < 0.095 || v > 0.905) return [232, 232, 232];
    const val = 128 + 18 * (u - 0.5) - 14 * (v - 0.5);
    return [val, val, val];
  };
  const borderRes = detectRepeatingBands(makeRaster(96, borderFn), makeRaster(256, borderFn));
  assert.equal(borderRes.present, false, `frame border must not commit: ${borderRes.status}`);
});

test("Tilted gently curved repeating bands remain present and shift-stable", () => {
  const mkShifted = (du, dv) => (u, v) => {
    const su = u + du;
    const sv = v + dv;
    if (su >= 0.18 && su <= 0.82 && sv >= 0.18 && sv <= 0.82) {
      const ang = (22 * Math.PI) / 180;
      const rotU = (su - 0.5) * Math.cos(ang) + (sv - 0.5) * Math.sin(ang);
      const rotV = -(su - 0.5) * Math.sin(ang) + (sv - 0.5) * Math.cos(ang);
      // Slight gentle curve (phase shift across strips)
      const curvedU = rotU + 0.05 * rotV * rotV;
      const val = 120 + 52 * Math.sin((curvedU / 0.072) * 2 * Math.PI);
      return [val, val * 0.98, val * 0.95];
    }
    return [235, 233, 228];
  };
  let hits = 0;
  for (const [du, dv] of [
    [0, 0],
    [3 / 256, 0],
    [-3 / 256, 0],
    [0, 3 / 256],
    [0, -3 / 256],
  ]) {
    const fn = mkShifted(du, dv);
    const res = detectRepeatingBands(makeRaster(96, fn), makeRaster(256, fn));
    if (res.status === "present_repeating_bands") {
      hits++;
      assert.ok(res.repeatCount >= 6 && res.repeatCount <= 11, `unexpected rep=${res.repeatCount}`);
    }
  }
  assert.equal(hits, 5, `expected 5/5 shift-stable hits on curved genuine ribs, got ${hits}/5`);
});
