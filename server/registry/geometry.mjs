import { oak } from "./oak.mjs";
import { Document, WebIO, Logger, getBounds } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { mergeDocuments, unpartition } from "@gltf-transform/functions";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { BoxGeometry, CylinderGeometry, Color, Matrix4, Vector3 } from "three";

const logger = new Logger(Logger.Verbosity.SILENT);
const io = new WebIO()
  .setLogger(logger)
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ "meshopt.decoder": MeshoptDecoder });
const MB = 1024 * 1024;
export const maxAsset = 24 * MB;
export const mm = (n) => Math.round(n * 1000) / 1000;

export function check(ok, reason) {
  if (!ok) throw new Error(reason);
}

// All import paths, including re-opening an archive, use this gate. Never
// resolve glTF URIs, execute a publisher's scripts or load their firmware.
export async function decodeAsset(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const uint = (offset) => view.getUint32(offset, true);
  check(
    bytes.length <= maxAsset &&
      bytes.length >= 28 &&
      uint(0) === 0x46546c67 &&
      uint(4) === 2 &&
      uint(8) === bytes.length &&
      uint(16) === 0x4e4f534a,
    "Expected a self-contained GLB v2",
  );
  const len = uint(12);
  check(len < 4 * MB && len + 28 <= bytes.length, "Invalid glTF header");
  const meta = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + len)));
  check(
    Array.isArray(meta.buffers) &&
      meta.buffers.length &&
      meta.scenes?.length === 1 &&
      Array.isArray(meta.nodes) &&
      meta.nodes.length <= 4096,
    "Expected a single bounded scene",
  );
  const skins = meta.skins || [];
  const accessors = meta.accessors || [];
  const animations = meta.animations || [];
  check(
    !meta.extensionsUsed?.includes("EXT_mesh_gpu_instancing"),
    "GPU-instanced models require a baked mesh",
  );
  check(
    skins.length <= 16 &&
      skins.every(
        (s) =>
          s &&
          Array.isArray(s.joints) &&
          s.joints.length > 0 &&
          s.joints.length <= 256 &&
          s.joints.every((j) => Number.isSafeInteger(j) && j >= 0 && j < meta.nodes.length) &&
          (s.inverseBindMatrices === undefined ||
            (Number.isSafeInteger(s.inverseBindMatrices) &&
              s.inverseBindMatrices >= 0 &&
              s.inverseBindMatrices < accessors.length)),
      ),
    "Skinned models must stay within bounded skeleton limits",
  );
  check(
    animations.length <= 32 &&
      animations.every(
        (a) =>
          a &&
          Array.isArray(a.samplers) &&
          a.samplers.length <= 512 &&
          Array.isArray(a.channels) &&
          a.channels.length <= 512,
      ),
    "Embedded animations exceed clip limits",
  );
  check(
    [...meta.buffers, ...(meta.images || [])].every((r) => r && r.uri === undefined),
    "External or embedded URI resources are disabled",
  );
  let total = 0;
  const bound = (n, cap) => Number.isSafeInteger(n) && n >= 0 && n <= cap;
  for (const view of meta.bufferViews || []) {
    const c = view.extensions?.EXT_meshopt_compression;
    check(
      bound(view.byteLength, 64 * MB) &&
        (!c ||
          (bound(c.count, 4e6) &&
            bound(c.byteStride, 256) &&
            c.byteStride > 0 &&
            c.count * c.byteStride === view.byteLength)),
      "Invalid mesh buffer size",
    );
    total += view.byteLength;
  }
  check(
    total <= 64 * MB &&
      meta.buffers.every((b) => bound(b.byteLength, 64 * MB)) &&
      (meta.accessors || []).every((a) => !a.sparse && bound(a.count, 4e6) && a.bufferView !== undefined) &&
      (meta.accessors || []).reduce((n, a) => n + a.count, 0) <= 12e6,
    "Model exceeds static geometry limits",
  );
  const seen = new Set();
  let vertices = 0;
  function visit(i, depth) {
    const n = meta.nodes[i];
    check(bound(i, meta.nodes.length - 1) && n && depth < 100 && !seen.has(i), "Invalid node hierarchy");
    seen.add(i);
    if (n.mesh !== undefined)
      for (const p of meta.meshes[n.mesh].primitives) {
        vertices += meta.accessors[p.indices ?? p.attributes.POSITION].count;
        check(
          vertices <= 8e6 && !(p.targets && p.targets.length > 64),
          "Only bounded rigid or skinned models are supported",
        );
      }
    for (const child of n.children || []) visit(child, depth + 1);
  }
  for (const n of meta.scenes[0].nodes || []) visit(n, 0);
  check(vertices > 0, "Empty mesh");
  await MeshoptDecoder.ready;
  const doc = await io.readBinary(bytes);
  // A single buffer with decoded geometry can be assembled without stale
  // compressed buffer offsets. Keep WebP maps, quantization and PBR materials.
  for (const ext of doc.getRoot().listExtensionsUsed())
    if (ext.extensionName === "EXT_meshopt_compression") ext.dispose();
  const bounds = getBounds(doc.getRoot().listScenes()[0]);
  const size = bounds.min.map((n, i) => mm((bounds.max[i] - n) * 1000));
  check(
    size.every((n) => Number.isFinite(n) && n > 0 && n <= 1e6),
    "Invalid physical bounds",
  );
  const pivot = bounds.min.map((n, i) => (i === 1 ? n : (n + bounds.max[i]) / 2));
  const scene = doc.getRoot().listScenes()[0];
  const nodes = scene.listChildren();
  const floor = nodes.find((n) => n.getName() === "floor");
  // Only open the interior of a room if its bounds can be represented by
  // actual, individually measured solids. A label alone cannot authorize it.
  if (floor && nodes.length <= 384 && nodes.every((n) => n.getMesh() && !n.listChildren().length)) {
    const plane = rectangularTop(floor, getBounds(floor), pivot);
    if (
      plane &&
      plane.sizeMm[0] >= size[0] * 0.7 &&
      plane.sizeMm[1] >= size[2] * 0.7 &&
      plane.centerMm[1] < size[1] * 0.25
    ) {
      const solids = nodes.map((n) => {
        const { min, max } = getBounds(n);
        return {
          center: min.map((v, i) => mm(((i === 1 ? v : (v + max[i]) / 2) - pivot[i]) * 1000)),
          size: min.map((v, i) => mm((max[i] - v) * 1000)),
        };
      });
      return { doc, size, pivot, surface: false, plane: { ...plane, name: "floor" }, solids };
    }
  }
  const plane = rectangularTop(scene, bounds, pivot);
  return { doc, size, pivot, surface: !!plane, plane };
}

// Find a pair of coplanar triangles forming a large rectangle. Use its real
// edges, so a rounded table's bevel is excluded from the usable footprint.
function rectangularTop(scene, { min, max }, pivot) {
  const eps = 0.00001;
  const candidates = new Map();
  let plane = null;
  const v = new Vector3(),
    pos = [0, 0, 0];
  scene.traverse((n) => {
    if (!n.getMesh()) return;
    const matrix = new Matrix4().fromArray(n.getWorldMatrix());
    for (const prim of n.getMesh().listPrimitives()) {
      if (prim.getMode() !== 4) continue;
      const points = prim.getAttribute("POSITION"),
        indices = prim.getIndices();
      const count = (indices ?? points).getCount();
      const xs = [],
        zs = [];
      for (let t = 0; t + 2 < count; t += 3) {
        let i = 0;
        for (; i < 3; i++) {
          points.getElement(indices ? indices.getScalar(t + i) : t + i, pos);
          v.fromArray(pos).applyMatrix4(matrix);
          if (Math.abs(v.y - max[1]) > eps) break;
          xs[i] = v.x;
          zs[i] = v.z;
        }
        if (i < 3) continue;
        const left = Math.min(...xs),
          right = Math.max(...xs),
          near = Math.min(...zs),
          far = Math.max(...zs);
        if (right - left < 0.9 * (max[0] - min[0]) || far - near < 0.9 * (max[2] - min[2])) continue;
        let mask = 0;
        for (let j = 0; j < 3; j++) {
          const x = Math.abs(xs[j] - left) < eps ? 0 : Math.abs(xs[j] - right) < eps ? 1 : -1;
          const z = Math.abs(zs[j] - near) < eps ? 0 : Math.abs(zs[j] - far) < eps ? 1 : -1;
          if (x < 0 || z < 0) break;
          mask |= 1 << (x + 2 * z);
        }
        const opposite = { 7: 14, 14: 7, 11: 13, 13: 11 }[mask];
        if (!opposite) continue;
        const key = [left, right, near, far].map((x) => mm(x * 1000)).join(",");
        const seen = candidates.get(key) || 0;
        if (
          seen & (1 << opposite) &&
          (!plane || (right - left) * (far - near) * 1e6 > plane.sizeMm[0] * plane.sizeMm[1])
        ) {
          plane = {
            name: "top",
            sizeMm: [mm((right - left) * 1000), mm((far - near) * 1000)],
            centerMm: [(left + right) / 2, max[1], (near + far) / 2].map((x, k) => mm((x - pivot[k]) * 1000)),
          };
        }
        if (candidates.size < 128 || seen) candidates.set(key, seen | (1 << mask));
      }
    }
  });
  return plane;
}

function fixture(doc, p, cache) {
  const [w, h, d] = p.size.map((n) => n / 1000);
  const key = JSON.stringify([p.size, p.shape]);
  let attrs = cache.geometry.get(key);
  if (!attrs) {
    const geom =
      p.shape === "cylinder"
        ? new CylinderGeometry(w / 2, w / 2, h, 32).toNonIndexed()
        : p.shape === "box"
          ? new BoxGeometry(w, h, d).toNonIndexed()
          : new RoundedBoxGeometry(w, h, d, 1, Math.min(0.006, w * 0.12, h * 0.12, d * 0.12));
    attrs = ["position", "normal", "uv"].map((name, i) =>
      doc
        .createAccessor()
        .setType(i === 2 ? "VEC2" : "VEC3")
        .setArray(geom.getAttribute(name).array)
        .setBuffer(cache.buffer),
    );
    cache.geometry.set(key, attrs);
    geom.dispose();
  }
  const mk = [p.color, p.metal, p.roughness, p.finish].join("-");
  if (!cache.material.has(mk)) {
    const rgb = new Color(p.color).toArray();
    cache.material.set(
      mk,
      doc
        .createMaterial(mk)
        .setBaseColorFactor([...rgb, 1])
        .setRoughnessFactor(p.roughness)
        .setMetallicFactor(p.metal),
    );
    if (p.finish === "oak" || p.finish === "parquet") {
      cache[p.finish] ??= doc
        .createTexture(p.finish)
        .setImage(oak(p.finish === "parquet"))
        .setMimeType("image/png");
      cache.material.get(mk).setBaseColorTexture(cache[p.finish]);
    }
  }
  const primitive = doc
    .createPrimitive()
    .setMaterial(cache.material.get(mk))
    .setAttribute("POSITION", attrs[0])
    .setAttribute("NORMAL", attrs[1])
    .setAttribute("TEXCOORD_0", attrs[2]);
  return doc.createMesh(p.id).addPrimitive(primitive);
}

// Keep each instance as a separate transform. The source origin can be
// asymmetric (the espresso machine handle projects beyond the boiler).
export async function compose(name, placed, assets) {
  const doc = new Document().setLogger(logger);
  const scene = doc.createScene(name);
  doc.getRoot().setDefaultScene(scene);
  const cache = { buffer: doc.createBuffer(), geometry: new Map(), material: new Map() };
  let decodedBudget = 0;
  for (const p of placed) {
    const half = (p.yaw * Math.PI) / 360;
    const root = doc
      .createNode(p.id)
      .setRotation([0, Math.sin(half), 0, Math.cos(half)])
      .setTranslation([p.x / 1000, (p.base + (p.asset ? 0 : p.size[1] / 2)) / 1000, p.z / 1000]);
    scene.addChild(root);
    if (!p.asset) {
      root.setMesh(fixture(doc, p, cache));
      continue;
    }
    const { doc: source, pivot, info } = assets.get(p.asset);
    decodedBudget +=
      source
        .getRoot()
        .listAccessors()
        .reduce((sum, a) => sum + a.getArray().byteLength, 0) +
      source
        .getRoot()
        .listTextures()
        .reduce((sum, t) => sum + (t.getImage()?.byteLength ?? 0), 0);
    check(decodedBudget <= 64 * MB, "Scene exceeds decoded geometry budget");
    const merged = mergeDocuments(doc, source);
    const imported = merged.get(source.getRoot().listScenes()[0]);
    const origin = doc.createNode(p.id + "-origin").setTranslation(pivot.map((x) => -x));
    root
      .setExtras({
        bluedraft: { slug: info.slug, creator: info.creator, sha256: info.sha256, license: info.license },
      })
      .addChild(origin);
    const skeletalNodes = new Set();
    for (const srcSkin of source.getRoot().listSkins()) {
      const dstSkin = merged.get(srcSkin);
      if (!dstSkin) continue;
      if (dstSkin.getSkeleton()) skeletalNodes.add(dstSkin.getSkeleton());
      for (const j of dstSkin.listJoints()) skeletalNodes.add(j);
    }
    for (const srcAnim of source.getRoot().listAnimations()) {
      const dstAnim = merged.get(srcAnim);
      if (!dstAnim) continue;
      dstAnim.setName(p.id + "__" + (dstAnim.getName() || "anim"));
      for (const ch of dstAnim.listChannels()) {
        const tgt = ch.getTargetNode();
        if (tgt) skeletalNodes.add(tgt);
      }
    }
    const skinnedNodes = [];
    imported.traverse((n) => {
      if (n.getMesh() || skeletalNodes.has(n)) {
        n.setName(p.id + "__" + (n.getName() || (n.getMesh() ? "mesh" : "joint")));
      }
      if (n.getSkin()) skinnedNodes.push(n);
    });
    // Per glTF 2.0 §3.7.3.1, skinned mesh nodes MUST sit at scene root (parent transforms
    // are ignored on skinned meshes; the skeleton hierarchy under `origin` carries placement).
    const skinnedSet = new Set(skinnedNodes);
    for (const n of imported.listChildren()) {
      if (!skinnedSet.has(n)) origin.addChild(n);
    }
    for (const sn of skinnedNodes) {
      sn.setTranslation([0, 0, 0]).setRotation([0, 0, 0, 1]).setScale([1, 1, 1]);
      scene.addChild(sn);
    }
    imported.dispose();
  }
  await doc.transform(unpartition());
  const bytes = await io.writeBinary(doc);
  check(bytes.length <= 32 * MB, "Scene GLB exceeds the 32 MiB project budget");
  return typeof Buffer === "undefined" ? bytes : Buffer.from(bytes);
}
