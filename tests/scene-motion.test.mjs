import { test } from "node:test";
import assert from "node:assert/strict";
import { Group } from "three";
import { bakeMotion, sampleClock } from "../src/scene/motionData.ts";
import { identity } from "../src/scene/timeline.ts";
function doc() {
  return {
    aspect: "16:9",
    clips: {},
    shots: [0, 41, 71].map((f, i) => ({
      frame: f,
      turns: 0,
      ease: i === 1 ? "cut" : "linear",
      camera: { eye: [i, 1, 3], target: [0, 0, 0], fov: 30 + 5 * i },
      objects: { root: { ...identity(), rotation: [0, i * 180, 0] } },
    })),
  };
}
test("export samples the full arc, holds through cuts, and stores only moving paths", async () => {
  const d = doc();
  const objects = new Group(),
    child = new Group();
  objects.add(child);
  const clip = await bakeMotion(
    { objects, pose: (data) => (child.rotation.y = (data.root.rotation[1] * Math.PI) / 180) },
    d,
    new AbortController().signal,
    () => {},
  );
  assert.equal(sampleClock(d).length, 73);
  assert.ok(clip.times[42] - clip.times[41] < 0.00011);
  assert.deepEqual(
    clip.tracks.map((x) => x.property),
    ["translation", "rotation", "rotation", "yfov"],
  );
  const q = clip.tracks.find((t) => t.node === child);
  assert.ok(Math.abs(q.values[41 * 4 + 3] - 1) < 1e-5 && Math.abs(q.values[42 * 4 + 1] - 1) < 1e-5);
  assert.ok(Math.abs(q.values.at(-1) + 1) < 1e-6);
  assert.equal(child.rotation.y, 0);
});
test("a cancelled bake never runs a pose or returns a partial take", async () => {
  const c = new AbortController();
  c.abort();
  await assert.rejects(
    bakeMotion({ objects: new Group(), pose: () => assert.fail() }, doc(), c.signal, () => {}),
    { name: "AbortError" },
  );
});
import { trimRange, frameRange, exportLength, retime } from "../src/scene/timeline.ts";
test("trimming inside a shot preserves the exact motion, rebases keys at zero and respects hard cuts", async () => {
  const full = doc();
  const d = trimRange(full, 41, 62);
  assert.deepEqual(frameRange(d), [41, 62]);
  assert.equal(exportLength(d), 21);
  assert.equal(sampleClock(d)[0], 41);
  const objects = new Group(),
    child = new Group();
  objects.add(child);
  const data = await bakeMotion(
    {
      objects,
      pose: (values, clips, f) => {
        child.position.y = values.root.rotation[1];
      },
    },
    d,
    new AbortController().signal,
    () => {},
  );
  assert.equal(data.times[0], 0);
  assert.equal(data.times.length, 22);
  assert.ok(Math.abs(data.times.at(-1) - 0.7) < 1e-6);
  assert.equal(child.position.y, 180);
  assert.equal(data.lens.fov, 35);
  assert.equal(data.lens.position.x, 1);
  assert.deepEqual(trimRange(d, 0, 71), full);
  assert.deepEqual(frameRange(retime(d, 142)), [82, 124]);
  assert.deepEqual(frameRange(trimRange(full, 710, -1)), [70, 71]);
});
