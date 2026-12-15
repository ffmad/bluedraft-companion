import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { starter, parseDocument, encodeDocument, weatherOnly } from "../src/environment/document.ts";
import { nearestStation } from "../src/environment/navigation.ts";
import { Route } from "../src/environment/field.ts";
import { Glass } from "../src/environment/glass.ts";
import { strokeLight } from "../src/environment/storm.ts";

test("named lighting sets round-trip without moving the ocean or the mountain range", () => {
  const d = starter("isles");
  d.stage.looks = [
    {
      label: "Winter",
      climate: { ...starter("range").stage.climate, water: 43, range: 2, strike: 0.4, strikeBearing: 52 },
    },
  ];
  const doc = parseDocument(encodeDocument(d)),
    look = doc.stage.looks[0];
  assert.equal(look.climate.water, undefined);
  assert.equal(look.climate.range, undefined);
  assert.equal(look.climate.strike, 0.4);
  const before = doc.stage.climate.range;
  Object.assign(doc.stage.climate, weatherOnly(look.climate));
  assert.equal(doc.stage.climate.water, 0);
  assert.equal(doc.stage.climate.range, before);
  d.stage.looks.push(d.stage.looks[0]);
  assert.throws(() => parseDocument(encodeDocument(d)), /Duplicate lighting/);
  d.stage.looks.pop();
  d.stage.looks[0].climate.strike = -1;
  assert.throws(() => parseDocument(encodeDocument(d)));
});
test("a held strike and the reduced-motion path are explicit and deterministic", () => {
  assert.equal(strokeLight(0.9, true, 0, false), 0);
  assert.equal(strokeLight(0.9, true, 8, false), 0.9);
  assert.equal(strokeLight(0.9, true, 26, false), 0.9);
  assert.equal(strokeLight(0.9, true, 8, true), 0);
  assert.equal(strokeLight(0.9, false, 3, true), 0.9);
  assert.equal(strokeLight(0.9, true, 8.1, false) < 0.9, true);
});
test("road picks respect end stops and reach the covered extension", () => {
  const r = new Route(Float32Array.of(0, 0, 0, 0, 0, -1, 0, 0, 0, -12, 12, 0, -1, 0));
  assert.deepEqual(nearestStation(r, 0, -17, 2, 21), { s: 17, d: 0 });
  assert.deepEqual(nearestStation(r, 0, -90, 2, 21), { s: 21, d: 69 });
  assert.deepEqual(nearestStation(r, 0, 0, 2, 21), { s: 2, d: 2 });
  assert.deepEqual(nearestStation(r, 0, -11, 2, 8), { s: 8, d: 3 });
});
test("the glass follows the mounted eye across rotated scaled parents and vanishes on exit", () => {
  const cam = new T.PerspectiveCamera(),
    g = new T.Group(),
    glass = new Glass();
  g.rotation.y = 1.2;
  g.scale.setScalar(2.1);
  const climate = starter("range").stage.climate;
  const ride = { aperture: { depth: 0.8, offset: -0.11, tilt: 3, width: 1.2, height: 0.6, moisture: 0.65 } };
  cam.rotation.y = g.rotation.y + Math.PI;
  glass.set(cam, climate, g, ride);
  assert(glass.params.paneWet.value.x > 0);
  const dir = new T.Vector3(0, 0, -1).applyMatrix3(glass.params.paneFromEye.value);
  assert(Math.abs(dir.z - 1 / 2.1) < 0.000001 && Math.abs(dir.x) < 0.000001);
  glass.set(cam, climate);
  assert.equal(glass.params.paneWet.value.x, 0);
});
