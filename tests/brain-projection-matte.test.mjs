import { test } from "node:test";
import assert from "node:assert/strict";
import { proposedSurface, projectionMatte } from "../src/brain/projectionMatte.ts";

function fixture() {
  const mask = Buffer.alloc(96 * 96),
    support = Buffer.alloc((384 * 384) / 8);
  for (let y = 0; y < 384; y++)
    for (let x = 0; x < 384; x++) {
      if (x < 43 || x > 306 || y < 67 || y > 339 || (y >= 129 && y <= 189 && x >= 66 && x <= 111)) continue;
      const i = y * 384 + x;
      mask[(y >> 2) * 96 + (x >> 2)] = 255;
      support[i >> 3] |= 128 >> (i & 7);
    }
  return {
    method: "subject",
    source: "7".repeat(64),
    mask: mask.toString("base64"),
    support384: support.toString("base64"),
  };
}
test("a fine subject contour preserves an asymmetric cutout, pixel order and sub-thumbnail steps", () => {
  const proposal = fixture();
  const { width, height, alpha } = projectionMatte(proposal);
  assert.equal(width, 384);
  assert.equal(height, 384);
  const at = (x, y) => alpha[y * width + x];
  for (const [x, y, v] of [
    [42, 140, 0],
    [43, 140, 255],
    [65, 140, 255],
    [66, 140, 0],
    [111, 140, 0],
    [112, 140, 255],
    [78, 189, 0],
    [78, 190, 255],
    [306, 70, 255],
    [307, 70, 0],
  ])
    assert.equal(at(x, y), v);
  assert.equal(projectionMatte({ ...proposal, support384: undefined }).width, 96);
  assert.equal(
    projectionMatte({ ...proposal, support384: Buffer.alloc(18432).toString("base64") }).width,
    96,
  );
  assert.throws(() => projectionMatte({ ...proposal, support384: "a" }));
  assert.throws(() => projectionMatte({ ...proposal, mask: "a" }));
});
test("inference is separate from selections, detail crops, transparency and project assignment", () => {
  const projectionMask = fixture(),
    photo = { dataUrl: "data:image/jpeg;base64,xyz", view: "front" };
  const query = { projectionMask };
  assert.equal(proposedSurface(photo, query), projectionMask);
  for (const patch of [
    { selection: projectionMask },
    { parent: {} },
    { view: "detail" },
    { view: "context" },
    { dataUrl: "data:image/png;base64,xyz" },
  ])
    assert.equal(proposedSurface({ ...photo, ...patch }, query), undefined);
  assert.equal(proposedSurface(photo, { ...query, selected: true }), undefined);
  assert.equal(
    proposedSurface(photo, { projectionMask: { ...projectionMask, method: "contrast" } }),
    undefined,
  );
  assert.deepEqual(Object.keys(photo), ["dataUrl", "view"]);
});
