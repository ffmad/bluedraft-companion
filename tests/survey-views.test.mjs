import test from "node:test";
import assert from "node:assert/strict";
import { selectSurveyKeyframes } from "../server/survey-views.mjs";

function visit(centers) {
  return {
    frames: centers.map((x, i) => ({
      frame_index: i,
      eye: [x, 0, 0],
      target: [x, 0, -1],
      up: [0, 1, 0],
      pose_source: i === 0 ? "anchor" : "frame_pnp",
      is_keyframe: i === 0,
      inliers: 80,
      reproj_err_px: 0.5,
      rgb_file: "keyframes/kf_" + String(i).padStart(4, "0") + ".png",
    })),
    intrinsics: { width: 480, height: 270, fx: 350, fy: 350 },
    points: Array.from({ length: 80 }, (_, i) => [0, 0, -1 - i / 40, 0, 0, 0]),
  };
}

test("a rotation fit vetoes even an apparently strong translated reconstruction before estimating depth", () => {
  const moving = visit([0, 0.6, 1]);
  assert.equal(selectSurveyKeyframes(moving).selected.length, 3);
  moving.metrics = { motion_evidence: { class: "rotation_consistent" } };
  assert.equal(selectSurveyKeyframes(moving).problem, "pan");
  assert.equal(selectSurveyKeyframes(visit([0, 0, 0])).problem, "pan");
});

test("sample RGB-only registered viewpoints, preserving excursions and the native budget", () => {
  const scene = visit(Array.from({ length: 81 }, (_, i) => Math.min(i, 80 - i) / 40));
  scene.frames[31].inliers = 8;
  scene.frames[32].pose_source = "interpolated_fallback";
  scene.frames[33].rgb_file = null;
  const before = structuredClone(scene);
  const { selected } = selectSurveyKeyframes(scene);
  assert.deepEqual(scene, before);
  assert.equal(selected.length, 12);
  assert.equal(selected[0], scene.frames[0]);
  assert.equal(selected.at(-1), scene.frames.at(-1));
  assert.ok(selected.some((f) => f.eye[0] > 0.9));
  assert.ok(selected.every((f) => ![31, 32, 33].includes(f.frame_index) && !f.depth_file));
  assert.ok(selected.every((f, i) => !i || f.frame_index > selected[i - 1].frame_index));
  scene.intrinsics = { width: 1280, height: 720, fx: 1000, fy: 1000 };
  assert.ok(selectSurveyKeyframes(scene).selected.length * 1280 * 720 <= 6_400_000);
});

test("keep one strong image as a reference without inventing a second baseline", () => {
  const scene = visit([0, 0.1, 0.2, 0.3]);
  scene.frames[1].pose_source = "keyframe_relative_fallback";
  scene.frames[2].target = scene.frames[2].eye;
  scene.frames[3].up = [0, 0, -1];
  assert.deepEqual(selectSurveyKeyframes(scene).selected, [scene.frames[0]]);
});
