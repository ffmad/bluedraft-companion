import test from "node:test";
import assert from "node:assert/strict";
import { TextureReadback } from "../src/environment/textureReadback.ts";

function fixture(compact = false) {
  const target = { width: 1, height: 1 };
  let serial = 0, live = 0, peak = 0;
  const renderer = {
    getRenderTarget: () => target,
    async readRenderTargetPixelsAsync(t, x, y, w, h) {
      assert.deepEqual([t, x, y, w, h], [target, 0, 0, 1, 1]);
      const value = ++serial;
      peak = Math.max(peak, ++live);
      await new Promise((resolve) => setTimeout(resolve, value % 2 === 0 ? 1 : 4));
      live--;
      return new Uint8Array(4).fill(value);
    },
  };
  return { renderer, reads: new TextureReadback(renderer, compact), target, live: () => live, peak: () => peak };
}

test("export readbacks retain draw order despite out-of-order WebGPU transfers", async () => {
  const { reads, target, live, peak } = fixture();
  const packets = Array.from({ length: 21 }, () => new Uint8Array(4));
  for (const pixels of packets) {
    await reads.reserve(pixels.byteLength);
    reads.read(target, pixels);
  }
  assert.equal(peak(), 8);
  await reads.finish();
  assert.equal(live(), 0);
  assert.deepEqual(packets.map((x) => x[0]), packets.map((_, i) => i + 1));
});

test("compact sets drain before a large pass and abort on failed or incomplete transfer", async () => {
  const { renderer, reads, target, live } = fixture(true);
  const pixels = new Uint8Array(4);
  assert.throws(() => reads.read({ ...target }, pixels), /bound/);
  assert.throws(() => reads.read(target, new Uint8Array(3)), /bound/);
  reads.read(target, pixels);
  await reads.reserve(32 * 1024 ** 2);
  assert.equal(live(), 0);
  assert.equal(pixels[0], 1);
  reads.read(target, pixels);
  renderer.readRenderTargetPixelsAsync = async () => { throw Error("device lost"); };
  reads.read(target, pixels);
  await assert.rejects(reads.finish(), (e) => e.cause.message === "device lost");
  await reads.dispose();
  assert.equal(live(), 0);
  const bad = fixture();
  bad.renderer.readRenderTargetPixelsAsync = async () => new Uint8Array(3);
  bad.reads.read(bad.target, pixels);
  await assert.rejects(bad.reads.finish(), /Failed to read/);
});
