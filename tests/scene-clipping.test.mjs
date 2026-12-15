import { test } from "node:test";
import assert from "node:assert/strict";
import { Box3, Vector3 } from "three";
import { clipping } from "../packages/viewer/clipping.ts";
import { MechatronicsSim } from "../packages/simulation/simEngine.ts";
test("thin display and decal surfaces retain distinct depth containing reversed, inside and oblique shots", () => {
  const box = new Box3(new Vector3(-0.06, 0, -0.05), new Vector3(0.06, 0.1, 0.05));
  for (const z of [-0.45, 0.45]) {
    const { near, far } = clipping(box, { eye: [0.09, 0.16, z], target: [0, 0.04, 0] });
    const precision = (0.5 ** 2 * (far - near)) / (far * near * 2 ** 24);
    assert(precision < 0.000005);
    assert(near < 0.1 && far > 1);
  }
  const inside = clipping(box, { eye: [0, 0.05, 0], target: [0, 0.05, 0.02] });
  assert(inside.near < 0.001 && inside.near > 0);
});
test("display time comes from the scene, including after a rewind", () => {
  const sim = new MechatronicsSim(
    { vars: [], rules: [] },
    (s) => new Date(2000, 0, 1, 10, 8, 0, Math.round(s * 1000)),
  );
  const initial = sim.buildEnv({});
  for (let i = 0; i < 30; i++) sim.step(1 / 30, [], {});
  assert.equal(sim.buildEnv({}).wall_s, 1);
  sim.reset();
  assert.deepEqual(sim.buildEnv({}), initial);
});
