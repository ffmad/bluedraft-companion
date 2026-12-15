import { test } from "node:test";
import assert from "node:assert/strict";
import { toDirection, fromDirection, interpolateLight } from "../packages/viewer/relight.ts";
import { lightingAt, lightAtShot, lightKeys, addShot, putShot, sample, removeShot } from "../src/scene/timeline.ts";
const cam = { eye: [1, 1, 1], target: [0, 0, 0], fov: 40 };
const doc = {
  aspect: "16:9",
  style: { look: "night", angle: 35, power: 1, ground: true, grid: false },
  shots: [0, 60].map((frame, i) => ({ id: String(i), frame, camera: cam, objects: {}, turns: 0, ease: "linear" })),
};
test("light azimuth has no seam; exposure follows photographic stops", () => {
  const a = { angle: 170, elevation: 26, power: 0.5 },
    b = { angle: -170, elevation: 78, power: 2 };
  assert.deepEqual(interpolateLight(a, b, 0.5), { angle: 180, power: 1, elevation: 52 });
  for (const v of [a, b]) {
    const p = fromDirection(toDirection(v));
    assert(Math.abs(p.angle - v.angle) < 0.00001);
    assert(Math.abs(p.elevation - v.elevation) < 0.00001);
  }
});
test("light keys survive insertion, a duplicate shot holds its light, fixed lighting and cuts", () => {
  const s = lightKeys(doc, 0, "sweep");
  const middle = lightingAt(s, 30);
  assert.equal(middle.angle, 35);
  assert.equal(lightingAt(s, 0).angle, -43);
  const slice = putShot(s, 30, sample(s, 30));
  assert.equal(slice.shots[1].light.angle, 35);
  const b = lightAtShot(s, 30, { power: 0.44 });
  assert(Math.abs(lightingAt(b, 30).power - 0.44) < 1e-6);
  const hold = addShot(b, 30);
  assert.deepEqual(lightingAt(hold.reel, hold.frame), lightingAt(b, 30));
  const stop = lightKeys(b, 30, "off");
  assert(!stop.shots.some((k) => k.light));
  assert.deepEqual(lightingAt(stop, 0), lightingAt(b, 30));
  const cut = { ...s, shots: s.shots.map((x) => ({ ...x, ease: "cut" })) };
  assert.equal(lightingAt(cut, 59).angle, -43);
  assert.equal(lightingAt(cut, 60).angle, 113);
  assert.equal(lightingAt(removeShot(b, b.shots[1].id), 30).power, 1);
});
