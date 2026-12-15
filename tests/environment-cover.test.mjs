import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { coverAtlas } from "../src/environment/coverAtlas.ts";

test("portable cover keeps linear corner colours, independent triangles and padded edges", () => {
  const source = new T.Float32BufferAttribute(
    [0.3, 0.08, 0.06, 0.06, 0.28, 0.13, 0.7, 0.8, 0.9, 0, 0, 0, 1, 1, 1, 0.25, 0.25, 0.25],
    3,
  );
  const { map, uv } = coverAtlas(source, "Range");
  const { data, width, height } = map.image;
  const at = (x, y) => {
    const i = 4 * (width * y + x);
    return new T.Color().setRGB(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255, T.SRGBColorSpace);
  };
  const pixel = (i, k = 0) => at(Math.floor(uv.getX(i) * width) + k, Math.floor(uv.getY(i) * height));
  for (let i = 0; i < 6; i++) {
    const actual = pixel(i),
      expected = new T.Color().fromBufferAttribute(source, i);
    assert.ok(actual.toArray().every((v, j) => Math.abs(v - expected.toArray()[j]) < 0.005));
  }
  assert.deepEqual(pixel(1, 4), pixel(1));
  assert.deepEqual(pixel(3, -4), pixel(3));
  assert.equal(map.flipY, false);
  assert.equal(map.colorSpace, T.SRGBColorSpace);
  assert.throws(() => coverAtlas(new T.Float32BufferAttribute([1, 0, 0], 3), "Point"));
  map.dispose();
});
