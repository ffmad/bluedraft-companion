import test from "node:test";
import assert from "node:assert/strict";
import { sceneMatch } from "../src/scene/search.ts";
test("Scene queries accept reordered words and keep portrait and landscape distinct", () => {
  const portrait = sceneMatch("9:16 loft paris");
  assert.ok(portrait("Páris-loft 9:16"));
  assert.equal(portrait("Paris Loft 16:9"), false);
  assert.equal(portrait("Paris Loft"), false);
  assert.ok(sceneMatch("16 ： 9")("16:9"));
  assert.equal(sceneMatch("1:1")("1:10"), false);
  assert.ok(sceneMatch("2.39:1")("Cinema 2.39:1"));
  assert.ok(sceneMatch("")("Paris"));
});
