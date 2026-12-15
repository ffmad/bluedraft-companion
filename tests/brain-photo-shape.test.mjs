import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gapWitnesses } from "../packages/design-brain/outline.mjs";
import { inspectShape, openingTrial } from "../src/brain/shapeFit.ts";
import { compareProjection } from "../src/brain/shapeProjection.ts";

const wasm = await readFile(new URL("../src/capture/preview.wasm", import.meta.url));
const solver = async () => (await WebAssembly.instantiate(wasm, {})).instance.exports;
function photo({ open = false, paint = false, side = false, alpha = false, left = 42, split = false } = {}) {
  const pixels = new Uint8Array(256 * 256 * 4);
  const rgb = new Uint8Array(256 * 256 * 3);
  for (let y = 0; y < 256; y++)
    for (let x = 0; x < 256; x++) {
      const i = x + 256 * y;
      const fg = x >= (side ? 80 : left) && x < (side ? 176 : 214) && y >= 32 && y < 224;
      const patch = y >= 80 && y < 158 && x >= 126 && x < 174;
      const clear = (patch && (open || paint)) || (split && y >= 110 && y < 128 && x > 138);
      const c = fg && !clear ? [195, 115, 67] : paint && patch ? [40, 40, 40] : [15, 15, 15];
      rgb.set(c, i * 3);
      pixels.set([...c, alpha && (!fg || (open && patch)) ? 0 : 255], i * 4);
    }
  return { width: 256, height: 256, pixels, hints: gapWitnesses(rgb) };
}

test("two-photo preview consumes exact reservations and clears every output after a bad request", async () => {
  const api = await solver();
  const frame = photo({ alpha: true });
  const shape = inspectShape(api, frame);
  assert.equal(shape.info.profile, "inferred");
  assert.equal(shape.info.side_profile, false);
  assert.equal(api.side_mask(), 0);
  const matte = api.front_matte();
  assert.ok(matte);
  assert.equal(new Uint8Array(api.memory.buffer, matte, 256 * 256)[86 * 256 + 115], 255);
  assert.equal(api.solve_pair(256, 256, 0, 0), 0);
  for (const f of ["report_ptr", "report_len", "side_mask", "front_mask", "front_matte"])
    assert.equal(api[f](), 0);
  assert.equal(api.reserve_pair(256, 256, 0, 31), 0);
  assert.equal(api.reserve_pair(256, 256, 24, 0), 0);
  assert.ok(api.reserve_pair(192, 128, 96, 96));
  assert.equal(api.solve_pair(128, 192, 96, 96), 0);
  assert.equal(api.solve_pair(192, 128, 96, 96), 0);
  assert.ok(api.reserve_rgba(160, 124));
  assert.equal(api.solve(124, 160, NaN, NaN), 0);
});

test("the profile changes the estimate without rewriting or scoring on top of the original", async () => {
  const api = await solver();
  const frame = photo({ alpha: true });
  const side = photo({ side: true, alpha: true });
  const front = inspectShape(api, frame);
  const keep = front.model.positions.slice();
  assert.throws(() => inspectShape(api, frame, frame, front.model), /same shot/);
  const result = inspectShape(api, frame, side, front.model);
  assert.equal(result.info.profile, "registered");
  assert.deepEqual(front.model.positions, keep);
  assert.ok(result.assessment.side.agreement > 0.9);
  assert.deepEqual(result.first.side, compareProjection(front.model, result.side, "side"));
  const before = result.model.positions.slice();
  const yaw = compareProjection(result.model, result.front, -45);
  assert.ok(yaw.agreement > 0 && yaw.agreement < 1);
  assert.throws(() => compareProjection(result.model, result.front, NaN), /angle/);
  assert.deepEqual(before, result.model.positions);
  const cropped = photo({ alpha: true, left: 0 });
  const truncated = inspectShape(api, cropped);
  assert.equal(truncated.assessment.front.clipped, true);
  assert.throws(() => inspectShape(api, cropped, side, truncated.model), /touches the edge/);
});

test("a local topology trial uncovers a filled patch but cannot change the input or an authored matte", async () => {
  const api = await solver();
  const image = photo({ open: true }),
    keep = image.pixels.slice();
  const baseline = inspectShape(api, image);
  assert.equal(image.hints.length, 1);
  assert.ok(baseline.assessment.gaps[0].blocked > 0.95);
  const trial = openingTrial(api, image, baseline);
  assert.ok(trial);
  const altered = inspectShape(api, trial);
  assert.ok(altered.assessment.gaps[0].blocked < 0.1);
  assert.deepEqual(altered.front.bounds, baseline.front.bounds);
  assert.deepEqual(image.pixels, keep);
  const authored = photo({ paint: true, alpha: true });
  authored.hints = image.hints;
  assert.equal(openingTrial(api, authored, inspectShape(api, authored)), undefined);
  assert.equal(photo({ paint: true }).hints.length, 0);
  assert.equal(photo({ split: true, open: true }).hints.length, 0);
  assert.equal(gapWitnesses(new Uint8Array(256)).length, 0);
});
