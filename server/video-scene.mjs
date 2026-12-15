// A local, inspectable reconstruction. The native coordinates are already
// right-handed, Y-up. Preserve their relative scale and the camera's roll.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ColorUtils, Document, getBounds, NodeIO, Primitive } from "@gltf-transform/core";
import { KHRMaterialsUnlit } from "@gltf-transform/extensions";
import { mergeDocuments, unpartition } from "@gltf-transform/functions";
import { Matrix4, Quaternion, Vector3 } from "three";

const io = new NodeIO().registerExtensions([KHRMaterialsUnlit]);
const linear = ([r, g, b]) => ColorUtils.convertSRGBToLinear([r / 255, g / 255, b / 255], []);
const xyz = (p) =>
  Array.isArray(p) && p.length === 3 && p.every((v) => Number.isFinite(v) && Number.isFinite(Math.fround(v)));
const rgb = (c) => xyz(c) && c.every((v) => v >= 0 && v <= 255);
const supported = (frame) =>
  ["anchor", "keyframe_pnp", "frame_pnp"].includes(frame.pose_source) && frame.inliers > 0;

export function referenceFrame(frames) {
  // More inliers help, but a one-pixel reprojection error halves their weight.
  // Never choose an interpolated pose just because its error field is zero.
  let best,
    tier = -1,
    score = -1;
  for (const frame of frames) {
    if (!supported(frame) || !xyz(frame.target) || !xyz(frame.up)) continue;
    const forward = new Vector3(...frame.target).sub(new Vector3(...frame.eye));
    if (!forward.cross(new Vector3(...frame.up)).lengthSq()) continue;
    // Prefer a registered depth overlay, then an available RGB still.
    const availability = frame.rgb_file ? (frame.depth_file ? 2 : 1) : 0;
    const weight = frame.inliers / (1 + frame.reproj_err_px ** 2);
    if (availability > tier || (availability === tier && weight > score)) {
      tier = availability;
      best = frame;
      score = weight;
    }
  }
  if (!best) throw Error("No supported camera pose for the video scene.");
  return best;
}

function cameraRotation(frame) {
  const rotation = new Matrix4().lookAt(
    new Vector3(...frame.eye),
    new Vector3(...frame.target),
    new Vector3(...frame.up),
  );
  return new Quaternion().setFromRotationMatrix(rotation).normalize().toArray();
}

// Give the mesh player the camera path without a second copy of the RGB
// cloud or any image paths. The original survey and downloads stay intact.
export function playbackTrack(data, video, photo) {
  const { frames, points, surfaces = [], scale, intrinsics } = data;
  const { width, height, fov_y_deg } = intrinsics;
  const pose = frames.find(f => f.frame_index === video.primaryFrame);
  return {
    scale,
    intrinsics: { width, height, fov_y_deg },
    frames: frames.map(f => {
      const { frame_index, time_ms, eye, target, up, pose_source } = f;
      return { frame_index, time_ms, eye, target, up, pose_source, registered: supported(f) };
    }),
    surfaces: surfaces.map(({ id, role }) => ({ id, role })),
    layers: {
      points: points.length,
      detail: video.estimatedPoints || 0,
      reference: video.combined ? {
        translation: pose.eye,
        rotation: cameraRotation(pose),
        scale: 1 / photo.room.relative_scale,
      } : undefined,
    },
  };
}

export async function exportVideoScene(dir, data, preferred, inferred = []) {
  const { points, surfaces = [], frames, intrinsics } = data;
  if (
    !points?.length ||
    !frames ||
    frames.length < 2 ||
    frames.some((f) => !xyz(f.eye) || !Number.isSafeInteger(f.frame_index) || f.frame_index < 0)
  )
    throw Error("Expected colored points and a registered camera path.");
  const { width, height, fov_y_deg: yfov } = intrinsics || {};
  if (![width, height, yfov].every((v) => Number.isFinite(v) && v > 0) || yfov >= 180)
    throw Error("Invalid video camera intrinsics.");
  const primary =
    preferred === undefined
      ? referenceFrame(frames)
      : referenceFrame(frames.filter((frame) => frame.frame_index === preferred));
  const doc = new Document();
  const scene = doc.createScene("Video survey").setExtras({ scale: data.scale });
  doc.getRoot().setDefaultScene(scene);
  const buffer = doc.createBuffer();
  const unlit = doc.createExtension(KHRMaterialsUnlit);
  const vec3 = (values) =>
    doc.createAccessor().setBuffer(buffer).setType("VEC3").setArray(new Float32Array(values));
  function add(name, mode, positions, material) {
    const primitive = doc
      .createPrimitive()
      .setMode(mode)
      .setAttribute("POSITION", vec3(positions))
      .setMaterial(material.setExtension("KHR_materials_unlit", unlit.createUnlit()));
    const node = doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(primitive));
    scene.addChild(node);
    return { primitive, node };
  }

  function cloud(name, samples) {
    const positions = [],
      colors = [];
    for (const [x, y, z, r, g, b] of samples) {
      if (!xyz([x, y, z]) || !rgb([r, g, b])) throw Error("Invalid colored point.");
      positions.push(x, y, z);
      colors.push(...linear([r, g, b]));
    }
    const layer = add(name, Primitive.Mode.POINTS, positions, doc.createMaterial(name + " colors"));
    layer.primitive.setAttribute("COLOR_0", vec3(colors));
    return layer.node;
  }
  cloud("Points", points);
  if (inferred.length) cloud("Estimated detail", inferred).setExtras({ provenance: "inferred_multiview" });

  // Follow every recorded pose in order. Distinguish uncertain poses in amber.
  const path = add(
    "Camera path",
    Primitive.Mode.LINE_STRIP,
    frames.flatMap((f) => f.eye),
    doc.createMaterial("Tracking"),
  );
  path.primitive.setAttribute(
    "COLOR_0",
    vec3(frames.flatMap((f) => (supported(f) ? [0.04, 0.82, 1] : [1, 0.51, 0.14]))),
  );

  // Use only the fitted rectangle. These translucent candidates do not imply
  // solid geometry, measured thickness or complete walls.
  for (const { id, role, corners, color, inliers } of surfaces) {
    if (corners?.length !== 4 || !corners.every(xyz) || !rgb(color)) throw Error("Invalid surface candidate.");
    const material = doc
      .createMaterial("Inferred " + role)
      .setDoubleSided(true)
      .setAlphaMode("BLEND")
      .setBaseColorFactor([...linear(color), 0.16]);
    const patch = add("Surface " + id, Primitive.Mode.TRIANGLES, corners.flat(), material);
    patch.node.setExtras({ inferred: true, role, inliers });
    patch.primitive.setIndices(
      doc
        .createAccessor()
        .setBuffer(buffer)
        .setType("SCALAR")
        .setArray(new Uint16Array([0, 1, 2, 0, 2, 3])),
    );
  }

  const { min, max } = getBounds(scene);
  const span = new Vector3(...max).distanceTo(new Vector3(...min));
  if (!(span > 0)) throw Error("Empty video reconstruction.");
  const camera = doc
    .createCamera("Reference camera")
    .setType("perspective")
    .setAspectRatio(width / height)
    .setYFov((yfov * Math.PI) / 180)
    .setZNear(span * 0.0001)
    .setZFar(span * 2);
  const primaryFrame = primary.frame_index;
  scene.addChild(
    doc
      .createNode("Reference camera")
      .setCamera(camera)
      .setTranslation(primary.eye)
      .setRotation(cameraRotation(primary))
      .setExtras({ frame_index: primaryFrame }),
  );

  // Embed only geometry and camera data, never source paths or captured frames.
  await writeFile(join(dir, "video.glb"), await io.writeBinary(doc), { flag: "wx", mode: 0o600 });
  return { primaryFrame };
}

// Native inverse-depth fitting already puts the reference mesh in the
// selected frame's camera space. Only undo its optional physical-width
// scaling before applying the reference camera's pose in the survey.
export async function alignVideoReference(dir, data, primaryFrame, photo) {
  const scale = photo?.room?.relative_scale;
  if (photo?.alignment?.method !== "sparse_inverse_depth" || !Number.isFinite(scale) || scale <= 0) return false;
  const inverseScale = 1 / scale;
  if (!Number.isFinite(inverseScale)) return false;
  const frame = data.frames.find((f) => f.frame_index === primaryFrame);
  if (!frame?.rgb_file || !frame.depth_file || !supported(frame)) return false;

  const load = async (name) => io.readBinary(await readFile(join(dir, name)));
  const [survey, reference] = await Promise.all([load("video.glb"), load("scene.glb")]);
  const scene = survey.getRoot().getDefaultScene();
  const camera = scene
    .listChildren()
    .find((node) => node.getCamera() && node.getExtras().frame_index === primaryFrame);
  if (!camera) return false;

  const group = survey
    .createNode("Aligned reference")
    .setTranslation(camera.getTranslation())
    .setRotation(camera.getRotation())
    .setScale([inverseScale, inverseScale, inverseScale])
    .setExtras({ frame_index: primaryFrame, alignment: photo.alignment.method });
  const imported = mergeDocuments(survey, reference).get(reference.getRoot().getDefaultScene());
  for (const child of imported.listChildren()) group.addChild(child);
  imported.dispose();
  scene.addChild(group);
  await survey.transform(unpartition());

  await writeFile(join(dir, "combined.glb"), await io.writeBinary(survey), { flag: "wx", mode: 0o600 });
  return true;
}
