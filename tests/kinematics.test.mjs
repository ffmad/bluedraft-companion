import { test } from "node:test";
import assert from "node:assert/strict";
import { Group, Mesh, BoxGeometry, Vector3 } from "three";
import { matchMesh, bindJoints, applyJoints, applySequence } from "../packages/viewer/kinematics.ts";
test("nested joints keep absolute pivot origins, dimensions and rest geometry", () => {
  const root = new Group();
  root.position.set(0.3, 0.7, 0.2);
  const box = new Mesh(new BoxGeometry(0.1, 0.1, 0.1));
  box.position.x = 0.5;
  box.name = "case__dial";
  root.add(box);
  const joints = [0, 1, 2].map((i) => ({
    id: "j" + i,
    parent_joint: i ? "j" + (i - 1) : undefined,
    kind: "hinge",
    part_ids: i === 2 ? ["dial"] : [],
    pivot: [(i + 1) * 100, 0, 0],
    axis: [0, 1, 0],
    range: [0, 90],
  }));
  const vals = {};
  const rig = bindJoints(
    root,
    joints.reverse(),
    [{ mesh: box, partId: matchMesh([{ id: "dial" }], box.name).partId, baseLocalPos: new Vector3() }],
    0.001,
    vals,
  );
  const where = () =>
    box
      .getWorldPosition(new Vector3())
      .toArray()
      .map((x) => Math.round(x * 1000));
  assert.deepEqual(where(), [800, 700, 200]);
  applyJoints(rig, { j2: 90 }, 0.001);
  assert.deepEqual(where(), [600, 700, 0]);
  applyJoints(rig, { j0: 90 }, 0.001);
  assert.deepEqual(where(), [400, 700, -200]);
  applyJoints(rig, vals, 0.001);
  assert.deepEqual(where(), [800, 700, 200]);
});
test("seeking a blueprint sequence resets previously reached steps", () => {
  const seq = {
      steps: [
        { joint: "open", start_s: 2, duration_s: 2, to: 60, easing: "linear" },
        { joint: "open", start_s: 5, duration_s: 2, from: 60, to: 10 },
      ],
    },
    joint = { id: "open", range: [5, 90] },
    values = {};
  for (const [time, expected] of [
    [9, 10],
    [3, 32.5],
    [4.9, 60],
    [1, 5],
  ]) {
    applySequence(seq, time, [joint], values);
    assert.equal(values.open, expected);
  }
});
test("pauseable countdown sim idles at 0% tick when paused and decrements live when running", async () => {
  const { MechatronicsSim } = await import("../packages/simulation/simEngine.ts");
  const sim = new MechatronicsSim({
    vars: [
      { id: "remaining_s", kind: "number", initial: 1500, min: 0, max: 3600 },
      { id: "running", kind: "bool", initial: false },
    ],
    rules: [
      { trigger: "joint_press", source: "start_press", target_var: "running", op: "toggle" },
      { trigger: "joint_delta", source: "dial_rotate", target_var: "remaining_s", op: "add", scale: 10 },
      { trigger: "tick", condition: "running && remaining_s > 0", target_var: "remaining_s", op: "countdown" },
    ],
  });
  const joints = [
    { id: "start_press", kind: "slide", part_ids: ["btn"], pivot: [0, 0, 0], axis: [0, -1, 0], range: [0, 2.4] },
    { id: "dial_rotate", kind: "spin", part_ids: ["dial"], pivot: [0, 0, 0], axis: [0, 0, -1], range: [0, 360], motion_profile: "continuous" },
  ];
  // Initial idle tick: paused -> needsContinuousTick must be false
  const r0 = sim.step(0.05, joints, { start_press: 0, dial_rotate: 0 });
  assert.equal(r0.needsContinuousTick, false);
  assert.equal(sim.vars.remaining_s, 1500);
  // Press button -> toggles running=true & enables continuous tick
  const r1 = sim.step(0.05, joints, { start_press: 2.0, dial_rotate: 0 });
  assert.equal(sim.vars.running, true);
  assert.equal(r1.needsContinuousTick, true);
  // Advance 0.1s -> decrements remaining_s
  const r2 = sim.step(0.1, joints, { start_press: 0, dial_rotate: 0 });
  assert.equal(r2.needsContinuousTick, true);
  assert.ok(sim.vars.remaining_s < 1500 && sim.vars.remaining_s > 1499.8);
  // Spin dial +6 deg -> adds 60s
  const beforeSpin = sim.vars.remaining_s;
  sim.step(0.05, joints, { start_press: 0, dial_rotate: 6 });
  assert.ok(Math.abs(sim.vars.remaining_s - (beforeSpin + 60 - 0.05)) < 0.02);
});

test("Sequence carries endpoints, handles bipolar rest and follows native snap, spring, pulse and oscillator curves",()=>{
  const axis={id:"a",range:[-20,90],kind:"hinge"}, values={a:86};
  const first={joint:"a",start_s:1,duration_s:1,to:30};
  const second={...first,start_s:2,to:90};
  const at=(t,easing,part=axis)=>{
    applySequence({steps:[{...second,easing},first]},t,[part],values);
    return values.a;
  };
  assert.equal(at(.5,"linear"),0);
  assert.equal(at(2,"linear"),30);
  assert.equal(at(2.5,"snap"),82.5);
  assert.equal(at(2.5,"spring"),30+60*(1-Math.exp(-3)*Math.cos(7)));
  assert.equal(at(2.5,"pulse"),90);
  assert.equal(at(3.1,"pulse"),30);
  const rotor={...axis,kind:"oscillate",range:[-20,20],freq_hz:1};
  assert.equal(at(2.25,"linear",rotor),20);
  assert.equal(at(3.25,"linear",rotor),0);
});
