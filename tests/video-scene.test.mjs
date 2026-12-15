import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DoubleSide, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { Document, NodeIO } from "@gltf-transform/core";
import { alignVideoReference, exportVideoScene, playbackTrack } from "../server/video-scene.mjs";
import { rankReferences } from "../server/reconstruct.mjs";

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), "bd-video-scene-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function survey() {
  const pose = { target: [0, 1, 0], up: [-0.48, 0.8, 0.36], reproj_err_px: 0.2, pose_source: "keyframe_pnp" };
  const still = { rgb_file: "private/keyframe.png" };
  const depth = { ...still, depth_file: "private/depth.png" };
  return {
    scale: "relative",
    intrinsics: { width: 320, height: 480, fov_y_deg: 65 },
    frames: [
      { ...pose, ...depth, frame_index: 3, eye: [0, 1, 4], pose_source: "interpolated_fallback", inliers: 500 },
      { ...pose, frame_index: 4, eye: [1, 1, 4], inliers: 250 },
      { ...pose, ...still, frame_index: 5, eye: [2, 1, 4], inliers: 210 },
      { ...pose, ...depth, frame_index: 6, eye: [3, 1, 4], inliers: 150 },
      { ...pose, ...depth, frame_index: 7, eye: [4, 1, 4], inliers: 180, reproj_err_px: 3 },
    ],
    points: [
      [0, 1, 0, 0, 128, 255],
      [1, 2, -2, 8, 0, 255],
    ],
    surfaces: [
      {
        id: "plane_3",
        role: "surface",
        color: [128, 255, 0],
        inliers: 25,
        corners: [
          [0, 0, 0],
          [2, 1, 0],
          [2, 1, -1],
          [0, 0, -1],
        ],
      },
    ],
  };
}

test("tracks and inferred photometric detail remain independently inspectable", async (t) => {
  const dir = await workspace(t);
  const data = survey();
  await exportVideoScene(dir, data, 6, [
    [2, 1, 4, 250, 140, 20],
    [1, 2, 3, 35, 255, 60],
  ]);
  const source = await readFile(join(dir, "video.glb"));
  const { scene } = await new GLTFLoader().parseAsync(
    source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength),
    "",
  );
  const estimated = scene.getObjectByName("Estimated_detail");
  const direct = scene.getObjectByName("Points");
  assert.equal(direct.geometry.getAttribute("position").count, data.points.length);
  assert.equal(estimated.userData.provenance, "inferred_multiview");
  assert.equal(estimated.geometry.getAttribute("position").count, 2);
  assert.equal(data.points.length, 2);
});

test("select the best supported depth fit even when another frame tracks more points", () => {
  const good = { report: { alignment: { support: 180, median_relative_error: 0.04 } } };
  const poorer = { report: { alignment: { support: 210, median_relative_error: 0.14 } } };
  const rejected = { report: { match: { score: 1, margin: 1, automatic: true } } };
  assert.deepEqual(rankReferences([poorer, rejected, good]), [good, poorer]);
  assert.deepEqual(rankReferences([rejected]), []);
});

test("video GLB loads as colored points, original trajectory, bounded patches and a rolled perspective camera", async (t) => {
  const dir = await workspace(t);
  const data = survey();
  assert.deepEqual(await exportVideoScene(dir, data), { primaryFrame: 6 });
  const file = join(dir, "video.glb");
  const bytes = await readFile(file);
  assert.equal(bytes.includes("private/"), false);
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o077, 0);

  const { scene, cameras } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, "");
  const find = (name) => scene.children.find((child) => child.userData.name === name);
  const values = (attribute) =>
    Array.from({ length: attribute.count }, (_, i) =>
      new Vector3().fromBufferAttribute(attribute, i).toArray(),
    ).flat();
  assert.equal(scene.userData.scale, "relative");
  const points = find("Points");
  assert.ok(points.isPoints && points.material.vertexColors);
  assert.deepEqual(values(points.geometry.attributes.position), [0, 1, 0, 1, 2, -2]);
  const colors = values(points.geometry.attributes.color);
  assert.deepEqual(colors, [...new Float32Array([0, 0.2158605001, 1, 8 / 255 / 12.92, 0, 1])]);
  const path = find("Camera path");
  assert.ok(path.isLine && !path.isLineSegments);
  assert.deepEqual(
    values(path.geometry.attributes.position),
    data.frames.flatMap((f) => f.eye),
  );
  assert.notEqual(path.geometry.attributes.color.getX(0), path.geometry.attributes.color.getX(1));

  const patch = find("Surface plane_3");
  assert.ok(patch.isMesh && patch.userData.inferred);
  assert.deepEqual(values(patch.geometry.attributes.position), data.surfaces[0].corners.flat());
  assert.deepEqual([...patch.geometry.index.array], [0, 1, 2, 0, 2, 3]);
  assert.equal(patch.material.side, DoubleSide);
  assert.ok(patch.material.transparent && patch.material.opacity > 0 && patch.material.opacity < 0.25);

  assert.equal(cameras.length, 1);
  const [camera] = cameras;
  assert.ok(camera.isPerspectiveCamera && camera.near > 0 && camera.far > 5);
  assert.equal(camera.userData.frame_index, 6);
  assert.equal(camera.fov, 65);
  assert.equal(camera.aspect, 2 / 3);
  assert.deepEqual(camera.position.toArray(), [3, 1, 4]);
  assert.ok(camera.getWorldDirection(new Vector3()).distanceTo(new Vector3(-0.6, 0, -0.8)) < 1e-6);
  const up = new Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
  assert.ok(up.distanceTo(new Vector3(...data.frames[3].up)) < 1e-6);
});

test("without depth, prefer RGB support then a registered pose even with no planes", async (t) => {
  const data = survey();
  data.surfaces = [];
  data.frames.length = 3;
  assert.deepEqual(await exportVideoScene(await workspace(t), data), { primaryFrame: 5 });
  data.frames.length = 2;
  assert.deepEqual(await exportVideoScene(await workspace(t), data), { primaryFrame: 4 });
});

test("invalid measurements and unsupported trajectories leave no partial GLB", async (t) => {
  const dir = await workspace(t);
  const data = survey();
  await assert.rejects(exportVideoScene(dir, { ...data, points: [[NaN, 0, 0, 20, 20, 20]] }), /point/);
  await assert.rejects(exportVideoScene(dir, { ...data, surfaces: [{ corners: [] }] }), /surface/);
  data.frames.forEach((frame) => {
    frame.pose_source = "interpolated_fallback";
  });
  await assert.rejects(exportVideoScene(dir, data), /supported camera pose/);
  assert.deepEqual(await readdir(dir), []);
});

async function referenceScene(dir) {
  const doc = new Document();
  const scene = doc.createScene();
  doc.getRoot().setDefaultScene(scene);
  const triangle = doc
    .createAccessor()
    .setBuffer(doc.createBuffer())
    .setType("VEC3")
    .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
  for (const [name, position, scale] of [
    ["Visible room", [0, 0, -10], 1],
    ["Subject", [0, 2, -6], 0.4],
  ]) {
    const primitive = doc
      .createPrimitive()
      .setAttribute("POSITION", triangle)
      .setMaterial(doc.createMaterial(name));
    scene.addChild(
      doc
        .createNode(name)
        .setMesh(doc.createMesh().addPrimitive(primitive))
        .setTranslation(position)
        .setScale([scale, scale, scale]),
    );
  }
  await new NodeIO().write(join(dir, "scene.glb"), doc);
}

test("aligned reference keeps room and subject independent, removes width scale and preserves both source files", async (t) => {
  const dir = await workspace(t);
  const data = survey();
  const { primaryFrame } = await exportVideoScene(dir, data);
  await referenceScene(dir);
  const inputs = () => Promise.all(["video.glb", "scene.glb"].map((name) => readFile(join(dir, name))));
  const before = await inputs();
  const photo = { room: { relative_scale: 2 }, alignment: { method: "sparse_inverse_depth" } };
  assert.equal(await alignVideoReference(dir, data, primaryFrame, photo), true);
  assert.deepEqual(await inputs(), before);

  const bytes = await readFile(join(dir, "combined.glb"));
  const { scene, scenes, cameras } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, "");
  assert.equal(scenes.length, 1);
  assert.equal(cameras.length, 1);
  assert.equal(scene.getObjectByName("Points").geometry.attributes.position.count, data.points.length);
  assert.equal(scene.getObjectByName("Camera_path").geometry.attributes.position.count, data.frames.length);
  const group = scene.getObjectByName("Aligned_reference");
  assert.equal(group.userData.frame_index, primaryFrame);
  const track = playbackTrack(data, { primaryFrame, combined:true, estimatedPoints:7 }, photo);
  assert.equal(track.layers.points, data.points.length);
  assert.equal(track.layers.detail, 7);
  assert.equal(track.layers.reference.scale, group.scale.x);
  assert.deepEqual(track.layers.reference.rotation, group.quaternion.toArray());
  assert.deepEqual(track.layers.reference.translation, group.position.toArray());
  assert.deepEqual(track.frames.map(f => f.eye), data.frames.map(f => f.eye));
  assert.equal(track.frames[0].registered, false);
  assert.equal(track.frames[1].registered, true);
  assert.equal(track.points, undefined);
  assert.ok(!JSON.stringify(track).includes("private/"));
  assert.equal(playbackTrack(data, { primaryFrame }).layers.reference, undefined);
  const [room, subject] = group.children;
  assert.deepEqual(
    group.children.map((n) => n.userData.name),
    ["Visible room", "Subject"],
  );
  assert.equal(room.material.name, "Visible room");
  assert.equal(subject.material.name, "Subject");
  // The room center is five survey units forward. The subject is three
  // units forward and one unit along the rolled camera's local up axis.
  assert.ok(room.getWorldPosition(new Vector3()).distanceTo(new Vector3(0, 1, 0)) < 1e-6);
  assert.ok(subject.getWorldPosition(new Vector3()).distanceTo(new Vector3(0.72, 1.8, 1.96)) < 1e-6);
  assert.ok(subject.getWorldScale(new Vector3()).distanceTo(new Vector3(0.2, 0.2, 0.2)) < 1e-6);
});

test("missing calibration, unsupported poses and frame mismatches do not create a combined scene", async (t) => {
  const dir = await workspace(t);
  const data = survey();
  const room = { relative_scale: 2 },
    alignment = { method: "sparse_inverse_depth" };
  for (const photo of [
    { room },
    { alignment },
    { room: { relative_scale: 0 }, alignment },
    { room: { relative_scale: Number.MIN_VALUE }, alignment },
    { room, alignment: { method: "unknown" } },
  ]) {
    assert.equal(await alignVideoReference(dir, data, 6, photo), false);
  }
  assert.equal(await alignVideoReference(dir, data, 3, { room, alignment }), false);
  await exportVideoScene(dir, data);
  await referenceScene(dir);
  assert.equal(await alignVideoReference(dir, data, 7, { room, alignment }), false);
  assert.deepEqual((await readdir(dir)).sort(), ["scene.glb", "video.glb"]);
});
