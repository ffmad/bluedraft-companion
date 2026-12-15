import { test } from "node:test";
import assert from "node:assert/strict";
import { embeddedImages } from "../src/utils/embeddedImages.ts";

test("embedded bitmaps decode once without fetching a blob URL and failed maps block a film", async (t) => {
  let decodes = 0, closed = 0, delegated = 0;
  const previous = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "createImageBitmap", previous);
    else delete globalThis.createImageBitmap;
  });
  globalThis.createImageBitmap = async (blob, opts) => {
    decodes++;
    assert.equal(blob.type, "image/png");
    assert.deepEqual(opts, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    if (blob.size < 4) throw Error("truncated");
    return { close: () => { closed++; } };
  };
  const parser = {
    json: { images: [
      { mimeType: "image/png", bufferView: 0, extras: { type: "baked" } },
      { mimeType: "image/png", bufferView: 1 },
      { uri: "remote.png" },
    ] },
    getDependency: async (type, index) => {
      assert.equal(type, "bufferView");
      return new ArrayBuffer(index ? 1 : 4);
    },
    async loadImageSource() { delegated++; },
  };
  const plugin = embeddedImages(parser);
  plugin.beforeRoot();
  const bitmap = { isImageBitmapLoader: true };
  const a = await parser.loadImageSource(0, bitmap);
  const b = await parser.loadImageSource(0, bitmap);
  assert.notEqual(a, b);
  assert.equal(a.image, b.image);
  assert.equal(a.userData.type, "baked");
  assert.equal(decodes, 1);
  await parser.loadImageSource(2, bitmap);
  await parser.loadImageSource(0, { isKTX2Loader: true });
  assert.equal(delegated, 2);
  await plugin.afterRoot();
  assert.equal(closed, 0);
  await assert.rejects(parser.loadImageSource(1, bitmap), /truncated/);
  await assert.rejects(plugin.afterRoot(), /embedded GLB texture.*truncated/);
  assert.equal(closed, 1);
});
