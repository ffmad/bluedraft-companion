import { test } from "node:test";
import assert from "node:assert/strict";
import { turnCamera, orbitOf, angleDifference } from "../packages/viewer/cameraPath.ts";
import {
  sample,
  identity,
  addShot,
  putShot,
  moveShot,
  editShot,
  retime,
  changeArrival,
  clipTime,
  lengthInFrames,
  removeShot,
  patchObject,
  addSource,
  removeSource,
  MAX_FRAMES,
  timecode,
} from "../src/scene/timeline.ts";

const camera = { eye: [0, 0, 5], target: [0, 0, 0], fov: 36 };
export function fixture() {
  const root = { id: "root", project: "test", revision: "a1", asset: "test.glb" };
  const pose = identity();
  pose.joints = { dial: 0 };
  const raised = { ...pose, at: [0, 1, 2], rotation: [0, 720, 0], size: 2, joints: { dial: 120 } };
  return {
    schema: 1,
    title: "Study",
    aspect: "16:9",
    sources: [root],
    clips: {},
    style: { look: "night", ground: true, angle: 0, power: 1, grid: false },
    shots: [
      { id: "a", frame: 0, ease: "linear", turns: 0, camera, objects: { root: pose }, caption: "" },
      { id: "b", frame: 120, ease: "linear", turns: 1, camera, objects: { root: raised }, caption: "" },
    ],
  };
}
test("reverse seeks, hard cuts, repeated 360 turns and exact-key object edits preserve other poses", () => {
  const original = fixture(),
    copy = structuredClone(original);
  const at = sample(original, 60);
  assert.deepEqual(at.objects.root.at, [0, 0.5, 1]);
  assert.equal(at.objects.root.rotation[1], 360);
  assert.equal(at.objects.root.joints.dial, 60);
  assert.ok(at.camera.eye[2] < -4.99);
  const cut = editShot(original, 120, { ease: "cut" });
  assert.deepEqual(sample(cut, 119.999).camera, camera);
  assert.equal(sample(cut, 120).objects.root.joints.dial, 120);
  const revised = patchObject(original, 60, "root", { joints: { dial: -3 } });
  assert.deepEqual(
    revised.shots.map((k) => k.frame),
    [0, 60, 120],
  );
  assert.equal(sample(revised, 60).objects.root.joints.dial, -3);
  assert.equal(sample(original, 5).objects.root.joints.dial, 5);
  assert.deepEqual(original, copy);
  assert.equal(clipTime({ start: 30, speed: 1.5, loop: true }, 2, 90), 1);
  assert.equal(clipTime({ start: 30, speed: 1.5, loop: false }, 2, 90), 2);
  assert.equal(clipTime({ start: 30, speed: 1.5, loop: true }, 2, 0), 0);
  assert.equal(timecode(1874), "01:02.14");
});
test("inserting a key keeps the original orbit direction over the seam in both directions", () => {
  for (const delta of [0, 0.3, -0.3, 2.9, -2.9])
    for (const n of [-1, 0, 1])
      for (const split of [5, 30, 60, 90, 119]) {
        const start = fixture();
        start.shots[1].camera = turnCamera(camera, delta);
        start.shots[1].turns = n;
        const edited = putShot(start, split, sample(start, split));
        for (const t of [1, 18, 43, 69, 103, 118]) {
          const theta = (doc) => orbitOf(sample(doc, t).camera).theta;
          assert.ok(Math.abs(angleDifference(theta(start), theta(edited))) < 1e-6, [delta, n, split, t]);
        }
      }
});
test("a duplicated key adds time; moving and retiming cannot overlap or invert frames", () => {
  const a = fixture();
  const { reel: b, frame } = addShot(a, 0);
  assert.equal(frame, 60);
  assert.deepEqual(
    b.shots.map((k) => k.frame),
    [0, 60, 180],
  );
  assert.equal(b.shots[1].turns, 0);
  const id = b.shots[1].id;
  const reordered = moveShot(b, id, 2);
  assert.equal(reordered.shots[2].id, id);
  assert.deepEqual(
    reordered.shots.map((k) => k.frame),
    [0, 60, 180],
  );
  assert.deepEqual(
    changeArrival(b, id, 360).shots.map((k) => k.frame),
    [0, 179, 180],
  );
  assert.equal(lengthInFrames(changeArrival(b, id, 75, true)), 195);
  assert.equal(lengthInFrames(changeArrival(b, id, 8000, true)), MAX_FRAMES);
  assert.deepEqual(
    retime(b, 1).shots.map((k) => k.frame),
    [0, 1, 2],
  );
  assert.equal(removeShot(b, "a").shots[0].frame, 0);
  assert.equal(removeShot(a, "a"), a);
});
test("multi-source removal never removes unrelated actors or the primary source", () => {
  const stage = addSource(
    fixture(),
    { id: "b", project: "alt", asset: "x", revision: "r" },
    { b: identity(), "b/door": identity() },
  );
  const both = addSource(stage, { id: "b2", project: "alt", asset: "x", revision: "r" }, { b2: identity() });
  const result = removeSource(both, "b");
  assert.deepEqual(Object.keys(result.shots[0].objects), ["root", "b2"]);
  assert.equal(removeSource(result, "root"), result);
});
