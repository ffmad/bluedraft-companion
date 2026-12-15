import test from "node:test";
import assert from "node:assert/strict";
import { crosses, flight, boomFreedom, transitPoint } from "../src/environment/flight.ts";

const span = { at: [0, 0, 0], depth: 20, width: 7, height: 5, yaw: 0 };
const env = { stage: { corridors: [span] } };
const shot = (x, y, z, sign = 1) => ({ eye: [x, y, z], target: [x, y, z - sign * 8], fov: 55 });
const field = {
  contains: () => true,
  pitch: 0.63,
  surface: (x, z) => ({ y: Math.max(0, 6 - Math.abs(z - 25)), cut: false }),
};

test("flyovers take a single smooth arc above ridges and decline obstructed paths", () => {
  const a = shot(0, 2, 42),
    b = shot(0, 2, 8);
  const plan = flight(env, field, a, b, []);
  assert.ok(plan && plan.lift >= 4);
  for (let i = 0; i <= 100; i++) {
    const [x, y, z] = transitPoint(a.eye, b.eye, i / 100, plan.lift);
    assert.ok(y > field.surface(x, z).y);
  }
  assert.equal(flight(env, field, a, b, [{ x: 0, y: 0, z: 25, yaw: 0, width: 10, depth: 0.05, height: 8 }]), null);
  assert.equal(flight(env, field, a, shot(0, 2, -5), []), null);
  assert.equal(flight(env, field, a, shot(0, 2, 8, -1), []), null);
  assert.equal(flight(env, field, shot(0, 1.5, -2), shot(1, 2, -8), []).lift, 0);
});
test("a very thin tilted obstacle cannot be skipped between camera samples", () => {
  const panel = { x: 0, y: 0, z: 0, yaw: 0.7, width: 4, depth: 0.02, height: 1.9 };
  assert.equal(crosses([0.07, 1, 12], [0.07, 1, -0.44], panel), true);
  assert.equal(crosses([0.07, 2.5, 12], [0.07, 2.5, -0.44], panel), false);
  assert.equal(crosses([4, 1, 12], [4, 1, -0.44], panel), false);
});
test("a side camera tucks in continuously before either end of a rotated passage", () => {
  const r = [{ ...span, yaw: 90 }];
  let v = 1;
  for (let i = 400; i >= 0; i--) {
    const f = boomFreedom(r, i / 10, 0, 10);
    assert.ok(f <= v && v - f < 0.008);
    v = f;
  }
  assert.equal(v, 0);
  assert.equal(boomFreedom(r, -20, 0, 10), 0);
  assert.equal(boomFreedom(r, -60, 0, 10), 1);
  assert.equal(boomFreedom([], 0, 0, 10), 1);
});
