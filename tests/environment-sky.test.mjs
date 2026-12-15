import test from "node:test";
import assert from "node:assert/strict";
import { packRadiance } from "../src/environment/rgbe.ts";
import { sunAzimuth, rendererPower, zUp } from "../src/environment/handoff.ts";

test("point and spot peak intensity survives native light normalization", () => {
  for (const cd of [0, 0.2, 1, 78, 243, 10000])
    assert.ok(Math.abs(rendererPower(cd) / (4 * Math.PI) - cd) < 1e-10);
  assert.deepEqual(zUp([-5, 1.2, -29]), [-5, 29, 1.2]);
});
test("the northern and southern bearings match the world-space key after converting Y up to Z up", () => {
  const rad = Math.PI / 180;
  for (let a = 0; a <= 360; a += 12) {
    const j = sunAzimuth(a);
    assert.ok(j >= 0 && j < 360);
    assert.ok(Math.abs(Math.sin(a * rad) - Math.sin(j * rad)) < 1e-8);
    assert.ok(Math.abs(Math.cos(a * rad) + Math.cos(j * rad)) < 1e-8);
  }
});
test("Radiance scanlines preserve the pole order, channel order and all literal block lengths", () => {
  for (const width of [8, 127, 128, 129, 2048]) {
    const n = 3,
      pixels = Uint8Array.from({ length: width * n * 4 }, (_, i) => (313 * i) % 255);
    const data = Buffer.from(packRadiance(pixels, width, n));
    const head = "#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 3 +X " + width + "\n";
    assert.equal(data.subarray(0, head.length).toString(), head);
    let p = head.length;
    for (let y = 0; y < n; y++) {
      assert.equal(data.readUInt16BE(p), 514);
      assert.equal(data.readUInt16BE(p + 2), width);
      p += 4;
      for (let k = 0; k < 4; k++) {
        for (let x = 0; x < width;) {
          const count = data[p++];
          assert.ok(count >= 1 && count <= 128);
          for (let j = 0; j < count; j++) assert.equal(data[p++], pixels[(y * width + x++) * 4 + k]);
        }
      }
    }
    assert.equal(p, data.length);
  }
  assert.throws(() => packRadiance(new Uint8Array(4), 1, 1));
});
