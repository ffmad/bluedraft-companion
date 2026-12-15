import { test } from "node:test";
import assert from "node:assert/strict";
import {
  capturePayload, fileProblem, imagePoint, inspectFrame, photoBytes, qualityHint, videoBytes,
} from "../src/capture/captureQuality.ts";

const primary = new File(["photo"], "photo.jpg", { type: "image/jpeg" });
const side = new File(["side"], "side.PNG");
const video = new File(["video"], "clip.mov", { type: "video/quicktime" });
const first = { file: primary, point: [0.18, 0.76] };
const second = { file: side, point: [0.7, 0.1] };

test("object, room and video markers stay on their own source", () => {
  assert.deepEqual(capturePayload("object", first, second, 243.5),
    { kind: "object", primary, side, seed: first.point, widthMm: 243.5 });
  assert.deepEqual(capturePayload("room", first, undefined, 150), { kind: "room", primary });
  assert.deepEqual(capturePayload("room", first, second, 1),
    { kind: "room", primary, detail: side, detailSeed: second.point, placement: first.point, widthMm: 1 });
  assert.deepEqual(capturePayload("room", { file: primary }, { file: side }),
    { kind: "room", primary, detail: side });
  assert.deepEqual(capturePayload("video", { file: video }, undefined, 450), { kind: "video", primary: video });
  assert.deepEqual(capturePayload("video", { file: video }, second, 450),
    { kind: "video", primary: video, detail: side, detailSeed: second.point, widthMm: 450 });
});

test("an object clip carries only its first-frame point, even after editing other modes", () => {
  assert.equal(capturePayload("object-video", undefined, second), null);
  assert.deepEqual(capturePayload("object-video", { file: video }, second, 120),
    { kind: "object-video", primary: video });
  assert.deepEqual(capturePayload("object-video", { file: video, point: first.point }, second, 120),
    { kind: "object-video", primary: video, seed: first.point });
});

test("a measured width is optional and must be finite and in range", () => {
  assert.equal(capturePayload("object", undefined, second), null);
  assert.deepEqual(capturePayload("object", { file: primary }), { kind: "object", primary });
  for (const invalid of [0, -1, NaN, Infinity, 100001]) {
    assert.equal(capturePayload("object", first, undefined, invalid), null);
  }
  assert.equal(capturePayload("object", first, undefined, 100000).widthMm, 100000);
});

test("accepts HEIC, MP4, MOV and WebM and catches oversized or misplaced files", () => {
  for (const file of [primary, side, new File(["heic"], "camera.HEIC")]) {
    assert.equal(fileProblem(file, false), "");
    assert.ok(fileProblem(file, true));
  }
  for (const file of [video, new File(["webm"], "movie.webm"), new File(["mp4"], "clip.MP4")]) {
    assert.equal(fileProblem(file, true), "");
    assert.ok(fileProblem(file, false));
  }
  assert.ok(fileProblem(new File([], "empty.jpg"), false));
  for (const [file, size, clip] of [[primary, photoBytes, false], [video, videoBytes, true]]) {
    const sample = { name: file.name, type: file.type, size };
    assert.equal(fileProblem(sample, clip), "");
    assert.ok(fileProblem({ ...sample, size: size + 1 }, clip));
  }
});

test("pointer coordinates use the visible, oriented image bounds", () => {
  const portrait = { left: 212, top: 60, width: 160, height: 320 };
  assert.deepEqual(imagePoint(portrait, 252, 300), [0.25, 0.75]);
  assert.deepEqual(imagePoint(portrait, 180, 400), [0, 1]);
});

function frame(luminance) {
  const data = new Uint8ClampedArray(32 * 32 * 4);
  for (let i = 0; i < 32 * 32; i++) data.fill(luminance(i % 32), i * 4, i * 4 + 3);
  return inspectFrame({ data, width: 32, height: 32 });
}

test("exposure feedback takes priority over low detail, sharp edges need no warning", () => {
  assert.match(qualityHint(frame(() => 8)), /Low light/);
  assert.match(qualityHint(frame(() => 250)), /Very bright/);
  assert.match(qualityHint(frame(x => 48 + 4 * x)), /focus/);
  assert.equal(qualityHint(frame(x => x < 16 ? 48 : 176)), "");
});
