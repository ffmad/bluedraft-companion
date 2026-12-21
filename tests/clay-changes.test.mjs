import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

import { revisionFacts, diffClayGlbs, CLAY_DIFF_LIMITS } from "../server/clay-changes.mjs";

const SCULTA_BIN = process.env.SCULTA_BIN || "sculta";
const native = {skip: spawnSync(SCULTA_BIN,["--version"]).status!==0 && "Native Sculta required"};



// ---------------------------------------------------------------------------
// Synthetic pure-JS GLB 2.0 builder for controlled unit & adversarial tests
// ---------------------------------------------------------------------------
function pad4(buf, padByte = 0) {
  const rem = buf.length % 4;
  if (!rem) return buf;
  return Buffer.concat([buf, Buffer.alloc(4 - rem, padByte)]);
}

function packGlb(doc, binBuf = Buffer.alloc(0)) {
  const jsonBuf = pad4(Buffer.from(JSON.stringify(doc), "utf8"), 0x20);
  const binPadded = binBuf.length ? pad4(binBuf, 0x00) : Buffer.alloc(0);
  const totalLen = 12 + 8 + jsonBuf.length + (binPadded.length ? 8 + binPadded.length : 0);
  const out = Buffer.alloc(totalLen);
  out.write("glTF", 0, 4, "ascii");
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(jsonBuf.length, 12);
  out.write("JSON", 16, 4, "ascii");
  jsonBuf.copy(out, 20);
  if (binPadded.length) {
    const off = 20 + jsonBuf.length;
    out.writeUInt32LE(binPadded.length, off);
    out.write("BIN\0", off + 4, 4, "ascii");
    binPadded.copy(out, off + 8);
  }
  return out;
}

/** Generate triangles (in metres) for an axis-aligned box centered at (cx,cy,cz) with size (sx,sy,sz). */
function boxMeshData(sx, sy, sz, cx = 0, cy = 0, cz = 0, { flipDiagonals = false, subdivide = 1 } = {}) {
  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  const positions = [];
  const indices = [];
  const addQuad = (p00, p10, p11, p01) => {
    for (let u = 0; u < subdivide; u++) {
      for (let v = 0; v < subdivide; v++) {
        const lerp = (a, b, t) => a + (b - a) * t;
        const bilerp = (fu, fv) => [0, 1, 2].map((k) =>
          lerp(lerp(p00[k], p10[k], fu), lerp(p01[k], p11[k], fu), fv),
        );
        const u0 = u / subdivide, u1 = (u + 1) / subdivide;
        const v0 = v / subdivide, v1 = (v + 1) / subdivide;
        const base = positions.length / 3;
        positions.push(...bilerp(u0, v0), ...bilerp(u1, v0), ...bilerp(u1, v1), ...bilerp(u0, v1));
        if (!flipDiagonals) {
          indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
        } else {
          indices.push(base, base + 1, base + 3, base + 1, base + 2, base + 3);
        }
      }
    }
  };
  const v = (x, y, z) => [cx + x, cy + y, cz + z];
  addQuad(v(-hx, -hy, hz), v(hx, -hy, hz), v(hx, hy, hz), v(-hx, hy, hz));
  addQuad(v(hx, -hy, -hz), v(-hx, -hy, -hz), v(-hx, hy, -hz), v(hx, hy, -hz));
  addQuad(v(hx, -hy, hz), v(hx, -hy, -hz), v(hx, hy, -hz), v(hx, hy, hz));
  addQuad(v(-hx, -hy, -hz), v(-hx, -hy, hz), v(-hx, hy, hz), v(-hx, hy, -hz));
  addQuad(v(-hx, hy, hz), v(hx, hy, hz), v(hx, hy, -hz), v(-hx, hy, -hz));
  addQuad(v(-hx, -hy, -hz), v(hx, -hy, -hz), v(hx, -hy, hz), v(-hx, -hy, hz));
  return { positions, indices };
}

function buildGlbFromParts(partDefs, extraNodes = [], rootIndices = null) {
  const binChunks = [];
  const bufferViews = [];
  const accessors = [];
  const meshes = [];
  const nodes = [];
  let binLen = 0;

  const pushBin = (buf) => {
    const pad = (4 - (binLen % 4)) % 4;
    if (pad) { binChunks.push(Buffer.alloc(pad)); binLen += pad; }
    const off = binLen;
    binChunks.push(buf);
    binLen += buf.length;
    return off;
  };

  for (const def of partDefs) {
    const prims = [];
    for (const pr of def.primitives || [{ positions: def.positions, indices: def.indices, stride: def.stride, indexType: def.indexType, mode: def.mode, targets: def.targets, material: def.material }]) {
      const posCount = pr.positions.length / 3;
      const stride = pr.stride || 12;
      const posBuf = Buffer.alloc(posCount * stride);
      for (let i = 0; i < posCount; i++) {
        posBuf.writeFloatLE(pr.positions[i * 3], i * stride);
        posBuf.writeFloatLE(pr.positions[i * 3 + 1], i * stride + 4);
        posBuf.writeFloatLE(pr.positions[i * 3 + 2], i * stride + 8);
      }
      const posOff = pushBin(posBuf);
      const posBv = bufferViews.length;
      bufferViews.push({ buffer: 0, byteOffset: posOff, byteLength: posBuf.length, ...(pr.stride ? { byteStride: pr.stride } : {}) });
      const posAcc = accessors.length;
      accessors.push({ bufferView: posBv, componentType: 5126, count: posCount, type: "VEC3" });

      const primObj = { attributes: { POSITION: posAcc } };
      if (pr.mode !== undefined) primObj.mode = pr.mode;
      if (pr.targets !== undefined) primObj.targets = pr.targets;
      if (pr.material !== undefined) primObj.material = pr.material;

      if (pr.indices !== undefined && pr.indices !== null) {
        const compType = pr.indexType || 5123;
        const elemSize = compType === 5121 ? 1 : compType === 5123 ? 2 : 4;
        const idxBuf = Buffer.alloc(pr.indices.length * elemSize);
        for (let i = 0; i < pr.indices.length; i++) {
          if (compType === 5121) idxBuf.writeUInt8(pr.indices[i], i);
          else if (compType === 5123) idxBuf.writeUInt16LE(pr.indices[i], i * 2);
          else idxBuf.writeUInt32LE(pr.indices[i], i * 4);
        }
        const idxOff = pushBin(idxBuf);
        const idxBv = bufferViews.length;
        bufferViews.push({ buffer: 0, byteOffset: idxOff, byteLength: idxBuf.length });
        const idxAcc = accessors.length;
        accessors.push({ bufferView: idxBv, componentType: compType, count: pr.indices.length, type: "SCALAR" });
        primObj.indices = idxAcc;
      }
      prims.push(primObj);
    }
    const meshIdx = meshes.length;
    meshes.push({ ...(def.meshName ? { name: def.meshName } : {}), primitives: prims });
    const nodeObj = { mesh: meshIdx };
    if (def.name !== undefined) nodeObj.name = def.name;
    if (def.translation) nodeObj.translation = def.translation;
    if (def.rotation) nodeObj.rotation = def.rotation;
    if (def.scale) nodeObj.scale = def.scale;
    if (def.matrix) nodeObj.matrix = def.matrix;
    if (def.skin !== undefined) nodeObj.skin = def.skin;
    nodes.push(nodeObj);
  }
  for (const en of extraNodes) nodes.push(en);
  const binBuf = Buffer.concat(binChunks);
  const doc = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: rootIndices || nodes.map((_, i) => i) }],
    nodes,
    meshes,
    accessors,
    bufferViews,
    buffers: binBuf.length ? [{ byteLength: binBuf.length }] : [],
    materials: [
      { name: "clay_a", pbrMetallicRoughness: { baseColorFactor: [0.8, 0.8, 0.8, 1] } },
      { name: "clay_b", pbrMetallicRoughness: { baseColorFactor: [0.2, 0.5, 0.9, 1], metallicFactor: 0.9 } },
    ],
  };
  return packGlb(doc, binBuf);
}

function evalScultaGlb(source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-clay-sculta-"));
  try {
    const src = path.join(dir, "scene.sculta");
    const out = path.join(dir, "scene.glb");
    fs.writeFileSync(src, source, "utf8");
    execFileSync(SCULTA_BIN, ["eval", "--strict", "--scene", "--out", out, src], { cwd: dir, timeout: 30000 });
    return fs.readFileSync(out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 1. Invariance tests: reordering, subdivision, diagonal flips, materials,
//    interleaved strides, unindexed soup, and equivalent nested rigid transforms
// ---------------------------------------------------------------------------
test("ignores vertex/triangle reordering, diagonal flips, planar subdivision, materials, stride, and equivalent nested transforms", () => {
  const raw = boxMeshData(0.10, 0.06, 0.04, 0, 0.03, 0);
  const before = buildGlbFromParts([
    { name: "main_body", positions: raw.positions, indices: raw.indices, indexType: 5123, material: 0 },
  ]);

  // Subdivided 3x3, flipped diagonals, reversed triangle order, unindexed, interleaved stride=24,
  // different material, wrapped in 2 nested cancelling rigid transforms (translate + rotate 90deg Y, then inverse!)
  const sub = boxMeshData(0.10, 0.06, 0.04, 0, 0.03, 0, { flipDiagonals: true, subdivide: 3 });
  const unindexedPos = [];
  const triCount = sub.indices.length / 3;
  // Reverse triangle order & permute vertices per triangle
  for (let t = triCount - 1; t >= 0; t--) {
    const a = sub.indices[t * 3 + 1];
    const b = sub.indices[t * 3 + 2];
    const c = sub.indices[t * 3];
    unindexedPos.push(
      sub.positions[a * 3], sub.positions[a * 3 + 1], sub.positions[a * 3 + 2],
      sub.positions[b * 3], sub.positions[b * 3 + 1], sub.positions[b * 3 + 2],
      sub.positions[c * 3], sub.positions[c * 3 + 1], sub.positions[c * 3 + 2],
    );
  }
  const s = Math.SQRT1_2; // 90 deg around Y
  // Parent rotates +90 deg Y and translates (+0.2, +0.1, -0.3); child translates back in rotated frame & rotates -90 deg Y
  // Check: M_parent = T(0.2,0.1,-0.3) * R(+90Y), M_child = R(-90Y) * T(-0.2,-0.1,0.3) -> product = I!
  // Put T(-0.2,-0.1,0.3) in a third inner node so both TRS and nesting are exercised:
  const after = buildGlbFromParts(
    [
      { name: "main_body", positions: unindexedPos, indices: null, stride: 24, material: 1, translation: [-0.2, -0.1, 0.3] },
    ],
    [
      { name: "outer_group", translation: [0.2, 0.1, -0.3], rotation: [0, s, 0, s], children: [2] },
      { name: "inner_group", rotation: [0, -s, 0, s], children: [0] },
    ],
    [1],
  );

  const res = diffClayGlbs(before, after);
  assert.equal(res.ok, true);
  assert.equal(res.comparedCount, 1);
  assert.equal(res.unchangedCount, 1);
  assert.equal(res.changedCount, 0);
  assert.equal(res.addedCount, 0);
  assert.equal(res.removedCount, 0);
  assert.equal(res.warnings.length, 0);
});

// ---------------------------------------------------------------------------
// 2. Core requirement: shape changes at IDENTICAL AABBs (real Sculta CAD)
//    - edge radius / fillet change
//    - wall thickness / hollowing change
//    - 90-degree in-place rotation inside symmetric AABB
// ---------------------------------------------------------------------------
test("detects edge-radius, wall-thickness, and in-place asymmetric shape edits when AABBs are identical", native, () => {

  const before = evalScultaGlb([
    'units("mm")',
    'housing = box(100, 60, 40) | move(0, 0, 20) | smooth(36) | unwrap(angle=45, margin=0.01)',
    'cup = cyl(35, 70, segs=48) | cut(cyl(32, 66, segs=48), at=(0, 0, 4)) | move(120, 0, 35) | smooth(36) | unwrap(angle=20, margin=0.01)',
    'l_bracket = (box(40, 40, 12) | move(0, 0, 6)) | add(box(12, 40, 40) | move(-14, 0, 20)) | move(-120, 0, 0) | smooth(36) | unwrap(angle=45, margin=0.01)',
    'static_foot = cyl(20, 10, segs=32) | move(0, 100, 5) | smooth(36) | unwrap(angle=20, margin=0.01)',
  ].join("\n") + "\n");

  const after = evalScultaGlb([
    'units("mm")',
    // Exact same 100x60x40 AABB, rounded all edges via bevel(all, 4.5, segs=4)
    'housing = box(100, 60, 40) | bevel(all, 4.5, segs=4) | move(0, 0, 20) | smooth(36) | unwrap(angle=45, margin=0.01)',
    // Exact same outer D=70, H=70 AABB, thickened inner wall (inner r: 32 -> 26mm, +6mm wall)
    'cup = cyl(35, 70, segs=48) | cut(cyl(26, 66, segs=48), at=(0, 0, 4)) | move(120, 0, 35) | smooth(36) | unwrap(angle=20, margin=0.01)',
    // Exact same 40x40x40 AABB, upright flange moved to opposite (+X) edge
    'l_bracket = (box(40, 40, 12) | move(0, 0, 6)) | add(box(12, 40, 40) | move(14, 0, 20)) | move(-120, 0, 0) | smooth(36) | unwrap(angle=45, margin=0.01)',
    // Unchanged part with different material color (must NOT trigger)
    'static_foot = cyl(20, 10, segs=32) | move(0, 100, 5) | smooth(36) | unwrap(angle=20, margin=0.01) | mat("alt", color=(0.2, 0.7, 0.3), metallic=0.8, roughness=0.2)',
  ].join("\n") + "\n");

  const res = diffClayGlbs(before, after);
  assert.equal(res.ok, true);
  assert.equal(res.comparedCount, 4);
  assert.equal(res.unchangedCount, 1, "static_foot must remain unchanged");
  assert.equal(res.changedCount, 3, `expected 3 changed parts, got ${JSON.stringify(res.changed)}`);

  const byId = new Map(res.changed.map((c) => [c.id, c]));

  const housing = byId.get("housing");
  assert.ok(housing, "housing edge-radius edit detected");
  assert.equal(housing.unchangedBounds, true);
  assert.deepEqual(housing.kinds, ["shape"]);
  const facts=revisionFacts(before,after,"first","second");
  const profile=facts.items.find(v=>v.id==="housing").section;
  assert.ok(profile.before.length>0&&profile.after.length>0);
  assert.notDeepEqual(profile.before,profile.after);
  assert.ok([...profile.before,...profile.after].flat().every(n=>Math.abs(n)<profile.extent+.001));
  assert.equal(revisionFacts(after,after,"same","same").identical,true);
  assert.ok(housing.maxSurfaceDeltaMm > 1.5, `housing fillet max delta ${housing.maxSurfaceDeltaMm}mm`);
  assert.ok(housing.areaDeltaPct < -1, `housing rounded area decreased (${housing.areaDeltaPct}%)`);
  assert.match(housing.summary, /same bounds/i);

  const cup = byId.get("cup");
  assert.ok(cup, "cup inner wall thickness edit detected");
  assert.equal(cup.unchangedBounds, true);
  assert.deepEqual(cup.kinds, ["shape"]);
  assert.ok(cup.maxSurfaceDeltaMm >= 5.5 && cup.maxSurfaceDeltaMm <= 6.5, `cup wall delta ~6mm, got ${cup.maxSurfaceDeltaMm}`);

  const bracket = byId.get("l_bracket");
  assert.ok(bracket, "l_bracket mirrored flange detected within same bounds");
  assert.equal(bracket.unchangedBounds, true);
  assert.deepEqual(bracket.kinds, ["shape"]);
  assert.ok(bracket.centroidShiftMm > 5, `bracket centroid shifted (${bracket.centroidShiftMm}mm)`);
});

// ---------------------------------------------------------------------------
// 3. Added, removed, pure rigid translation (NO false shape), pure resize,
//    and rigid nested parent-node rotation
// ---------------------------------------------------------------------------
test("separates added, removed, pure rigid translation, pure resize, and nested rigid transform edits", () => {
  const b1 = boxMeshData(0.05, 0.02, 0.05);
  const b2 = boxMeshData(0.04, 0.04, 0.04);
  const b3 = boxMeshData(0.06, 0.01, 0.02, 0.03, 0, 0);

  const before = buildGlbFromParts(
    [
      { name: "shifted_tray", positions: b1.positions, indices: b1.indices },
      { name: "resized_block", positions: b2.positions, indices: b2.indices },
      { name: "old_clip", positions: b1.positions, indices: b1.indices },
      { name: "nested_arm", positions: b3.positions, indices: b3.indices },
    ],
    [{ name: "pivot_arm", translation: [0, 0.05, 0], children: [3] }],
    [0, 1, 2, 4],
  );

  const b2Bigger = boxMeshData(0.05, 0.04, 0.04); // +10mm in X
  const ang = (20 * Math.PI) / 180;
  const after = buildGlbFromParts(
    [
      { name: "shifted_tray", positions: b1.positions, indices: b1.indices, translation: [0.006, 0.002, 0] },
      { name: "resized_block", positions: b2Bigger.positions, indices: b2Bigger.indices },
      { name: "new_cap", positions: b1.positions, indices: b1.indices },
      { name: "nested_arm", positions: b3.positions, indices: b3.indices },
    ],
    [{ name: "pivot_arm", translation: [0, 0.05, 0], rotation: [0, 0, Math.sin(ang / 2), Math.cos(ang / 2)], children: [3] }],
    [0, 1, 2, 4],
  );

  const res = diffClayGlbs(before, after);
  assert.equal(res.ok, true);
  assert.equal(res.addedCount, 1);
  assert.equal(res.added[0].id, "new_cap");
  assert.equal(res.removedCount, 1);
  assert.equal(res.removed[0].id, "old_clip");
  assert.equal(res.comparedCount, 3);
  assert.equal(res.changedCount, 3);

  const byId = new Map(res.changed.map((c) => [c.id, c]));
  const tray = byId.get("shifted_tray");
  assert.deepEqual(tray.kinds, ["position"], "pure translation must NOT report shape change");
  assert.deepEqual(tray.posDeltaMm, [6, 2, 0]);
  assert.ok(tray.maxSurfaceDeltaMm < 0.05);

  const block = byId.get("resized_block");
  assert.deepEqual(block.kinds, ["size"]);
  assert.deepEqual(block.sizeDeltaMm, [10, 0, 0]);

  const arm = byId.get("nested_arm");
  assert.ok(arm.kinds.includes("position") || arm.kinds.includes("size") || arm.kinds.includes("shape"));
});

// ---------------------------------------------------------------------------
// 4. Materially different control (real Sculta Desktop Teapot/Carafe)
// ---------------------------------------------------------------------------
test("independent control (tabletop carafe with lid, handle, coaster/infuser)", native, () => {
  const before = evalScultaGlb([
    'units("mm")',
    'carafe_body = cyl(45, 110, segs=48) | move(0, 0, 55) | smooth(36) | unwrap(angle=15, margin=0.01)',
    'handle_arc = box(22, 12, 64) | cut(box(14, 20, 48), at=(4, 0, 0)) | move(56, 0, 58) | smooth(36) | unwrap(angle=45, margin=0.01)',
    'lid_knob = cyl(14, 14, segs=32) | move(0, 0, 117) | smooth(36) | unwrap(angle=20, margin=0.01)',
    'coaster = cyl(52, 6, segs=48) | move(0, 0, -4) | smooth(36) | unwrap(angle=20, margin=0.01)',
  ].join("\n") + "\n");

  const after = evalScultaGlb([
    'units("mm")',
    // Unchanged carafe_body (different material only)
    'carafe_body = cyl(45, 110, segs=48) | move(0, 0, 55) | smooth(36) | unwrap(angle=15, margin=0.01) | mat("glass", color=(0.7,0.8,0.85), metallic=0.0, roughness=0.15)',
    // Same outer AABB on handle_arc, smaller finger cutout (thicker grip wall)
    'handle_arc = box(22, 12, 64) | cut(box(10, 20, 36), at=(4, 0, 0)) | move(56, 0, 58) | smooth(36) | unwrap(angle=45, margin=0.01)',
    // lid_knob shifted +4 mm in Sculta Z (= +4 mm glTF Y)
    'lid_knob = cyl(14, 14, segs=32) | move(0, 0, 121) | smooth(36) | unwrap(angle=20, margin=0.01)',
    // coaster removed; infuser_basket added
    'infuser_basket = cyl(24, 50, segs=32) | move(0, 0, 70) | smooth(36) | unwrap(angle=20, margin=0.01)',
  ].join("\n") + "\n");

  const res = diffClayGlbs(before, after);
  assert.equal(res.ok, true);
  assert.equal(res.comparedCount, 3);
  assert.equal(res.unchangedCount, 1);
  assert.deepEqual(res.added.map((a) => a.id), ["infuser_basket"]);
  assert.deepEqual(res.removed.map((r) => r.id), ["coaster"]);

  const byId = new Map(res.changed.map((c) => [c.id, c]));
  assert.equal(byId.get("handle_arc").unchangedBounds, true);
  assert.deepEqual(byId.get("handle_arc").kinds, ["shape"]);
  assert.deepEqual(byId.get("lid_knob").kinds, ["position"]);
  assert.deepEqual(byId.get("lid_knob").posDeltaMm, [0, 4, 0]);
});

// ---------------------------------------------------------------------------
// 5. Ambiguous / unsupported parts & CPU budget -> skipped + warned, NEVER false equal
// ---------------------------------------------------------------------------
test("skips duplicate IDs, unnamed parts, skinned/morphed/line meshes, and CPU budget overflow without false equality", () => {
  const b = boxMeshData(0.04, 0.04, 0.04);
  const before = buildGlbFromParts([
    { name: "leg", positions: b.positions, indices: b.indices, translation: [-0.05, 0, 0] },
    { name: "leg", positions: b.positions, indices: b.indices, translation: [0.05, 0, 0] },
    { name: "", positions: b.positions, indices: b.indices },
    { name: "flex_skin", positions: b.positions, indices: b.indices, skin: 0 },
    { name: "morph_part", positions: b.positions, indices: b.indices, targets: [{ POSITION: 0 }] },
    { name: "wire_guide", positions: b.positions, indices: b.indices, mode: 1 },
    { name: "good_base", positions: b.positions, indices: b.indices },
  ]);
  const after = buildGlbFromParts([
    { name: "leg", positions: b.positions, indices: b.indices, translation: [-0.05, 0, 0] },
    { name: "good_base", positions: b.positions, indices: b.indices },
  ]);

  const res = diffClayGlbs(before, after);
  assert.equal(res.ok, true);
  assert.equal(res.comparedCount, 1);
  assert.equal(res.unchangedCount, 1);
  // Ambiguous duplicate "leg" on before must NOT be falsely reported as added/removed!
  assert.equal(res.addedCount, 0);
  assert.equal(res.removedCount, 0);
  const skipReasons = new Set(res.skipped.map((s) => `${s.id}:${s.reason}`));
  assert.ok(skipReasons.has("leg:ambiguous_duplicate_id"));
  assert.ok(skipReasons.has("flex_skin:unsupported_skinned_mesh"));
  assert.ok(skipReasons.has("morph_part:unsupported_morph_targets"));
  assert.ok(skipReasons.has("wire_guide:unsupported_primitive_mode"));
  assert.ok(res.skipped.some((s) => s.reason === "unnamed_part"));
  assert.ok(res.warnings.length >= 4);

  // CPU budget guard: tiny budget triggers skip instead of false equality
  const tinyBudget = diffClayGlbs(after, after, { maxTriChecksTotal: 5 });
  assert.equal(tinyBudget.ok, true);
  assert.equal(tinyBudget.comparedCount, 0);
  assert.ok(tinyBudget.skipped.some((s) => s.reason === "cpu_budget_exceeded"));
});

// ---------------------------------------------------------------------------
// 6. Malformed & adversarial inputs: zero throws, zero invented changes, no FS reads
// ---------------------------------------------------------------------------
test("handles malformed, truncated, compressed, cyclic, and non-buffer inputs safely", () => {
  const valid = buildGlbFromParts([{ name: "cube", ...boxMeshData(0.05, 0.05, 0.05) }]);

  const badInputs = [
    null,
    undefined,
    "/etc/passwd", // string path must be rejected, never read
    Buffer.alloc(0),
    Buffer.from("not-a-glb-file-at-all-1234567890"),
    valid.subarray(0, valid.length - 10), // truncated
    packGlb({ asset: { version: "2.0" }, extensionsRequired: ["KHR_draco_mesh_compression"], nodes: [], meshes: [] }),
    packGlb({ asset: { version: "2.0" }, extensionsRequired: ["EXT_meshopt_compression"], nodes: [], meshes: [] }),
    packGlb({ asset: { version: "2.0" }, buffers: [{ uri: "file:///etc/passwd", byteLength: 16 }], nodes: [], meshes: [] }),
  ];

  for (const bad of badInputs) {
    const res = diffClayGlbs(bad, valid);
    assert.equal(res.ok, false, `expected ok=false for malformed input`);
    assert.equal(res.comparedCount, 0);
    assert.equal(res.changedCount, 0);
    assert.ok(res.warnings.length > 0);
  }

  // Bad JSON chunk
  const badJson = Buffer.from(valid);
  badJson.write("{broken!!", 20, "utf8");
  assert.equal(diffClayGlbs(badJson, valid).ok, false);

  // Cyclic hierarchy + zero quaternion + NaN vertex + out-of-bounds index -> must never crash or lie
  const cyclic = packGlb({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: "a", children: [1] },
      { name: "b", children: [0] },
    ],
  });
  const cycRes = diffClayGlbs(cyclic, valid);
  assert.equal(cycRes.ok, true);
  assert.ok(cycRes.warnings.some((w) => /cycle/i.test(w)));

  const nanBox = boxMeshData(0.05, 0.05, 0.05);
  nanBox.positions[0] = Number.NaN;
  const nanGlb = buildGlbFromParts([{ name: "cube", positions: nanBox.positions, indices: nanBox.indices }]);
  const nanRes = diffClayGlbs(nanGlb, valid);
  assert.equal(nanRes.ok, true);
  assert.equal(nanRes.comparedCount, 0);
  assert.ok(nanRes.skipped.some((s) => s.id === "cube" && s.reason === "invalid_vertex_or_index"));

  const badQuatGlb = buildGlbFromParts([{ name: "cube", ...boxMeshData(0.05, 0.05, 0.05), rotation: [0, 0, 0, 0] }]);
  const qRes = diffClayGlbs(badQuatGlb, valid);
  assert.equal(qRes.ok, true);
  assert.equal(qRes.comparedCount, 0);
  assert.ok(qRes.skipped.some((s) => s.id === "cube" && s.reason === "malformed_transform"));

  // Exponential DAG node-blowup guard (25-level diamond DAG = 2^25 paths if unbounded)
  const dagNodes = [];
  for (let i = 0; i < 24; i++) dagNodes.push({ name: `g${i}`, children: [i + 1, i + 1] });
  dagNodes.push({ name: "leaf" });
  const dagGlb = packGlb({ asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: dagNodes });
  const tDag = performance.now();
  const dagRes = diffClayGlbs(dagGlb, valid);
  assert.equal(dagRes.ok, true);
  assert.ok(performance.now() - tDag < 500, "DAG blowup halted quickly");
  assert.ok(dagRes.warnings.some((w) => /visit budget/i.test(w)));
});



test("A new version compares against the last authenticated clay snapshot of the same parent run",async t=>{
  const {pinParentClay}=await import("../server/build-session.mjs");
  const {createHash}=await import("node:crypto");
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"clay-parent-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const src=path.join(root,"src"),dst=path.join(root,"dst"),store=".bluedraft-checkpoints";
  fs.mkdirSync(path.join(src,store),{recursive:true});
  fs.mkdirSync(dst);
  const raw=Buffer.from("glTF test stub");
  const hash=createHash("sha256").update(raw).digest("hex");
  const relPath=store+"/"+hash.slice(0,16)+".glb";
  const artifact={hash,relPath};
  const e={stage:3,phase:"geometry",producer:"companion-build",status:"paused",runId:"live",artifact};
  const record=events=>fs.writeFileSync(path.join(src,"live_stage.json"),JSON.stringify({events,runId:"live"}));
  fs.writeFileSync(path.join(src,relPath),raw);
  record([{...e,runId:"prior"},{...e,status:"running"}]);
  assert.equal(pinParentClay(src,dst),undefined);
  record([{...e,artifact:{...artifact,relPath:"../stale.glb"}}]);
  assert.equal(pinParentClay(src,dst),undefined);
  record([e,{...e,runId:"stale",artifact:null}]);
  fs.writeFileSync(path.join(src,relPath),"glTF changed");
  assert.equal(pinParentClay(src,dst),undefined);
  fs.writeFileSync(path.join(src,relPath),raw);
  const expected=store+"/"+hash+".glb";
  assert.deepEqual(pinParentClay(src,dst),{hash,relPath:expected});
  fs.writeFileSync(path.join(src,relPath),"glTF new");
  assert.deepEqual(fs.readFileSync(path.join(dst,expected)),raw);
  assert.equal(pinParentClay(src,dst),undefined);
});
