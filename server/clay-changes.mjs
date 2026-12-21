// Standalone, zero-dependency clay-checkpoint geometry differ for BlueDraft Companion.
// Compares two in-memory raw clay GLB 2.0 buffers by stable named part ID and returns
// bounded, deterministic, non-speculative part change facts (added, removed, position,
// size, and shape changes even at unchanged AABBs). Never reads files or resolves URIs.

import {claySection} from "./clay-section.mjs";

export const CLAY_DIFF_LIMITS = Object.freeze({
  maxGlbBytes: 32 * 1024 * 1024,
  maxJsonBytes: 4 * 1024 * 1024,
  maxNodes: 4096,
  maxDepth: 64,
  maxParts: 512,
  maxTotalTriangles: 600_000,
  maxPartTriangles: 250_000,
  maxGridEntries: 400_000,
  maxSamplesPerSide: 600,
  maxTriChecksTotal: 3_000_000,
  maxReportedParts: 128,
  maxSkipped: 64,
  maxWarnings: 32,
  boundsTolMm: 0.05,
  minShapeTolMm: 0.1,
  relShapeTol: 5e-4,
});

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"
const UNSUPPORTED_EXTENSIONS = new Set([
  "KHR_draco_mesh_compression",
  "EXT_meshopt_compression",
  "EXT_mesh_gpu_instancing",
]);
const RESERVED_NAMES = new Set(["__proto__", "constructor", "prototype"]);

const round = (n, d = 2) => {
  if (!Number.isFinite(n)) return 0;
  const p = 10 ** d;
  const v = Math.round(n * p) / p;
  return Object.is(v, -0) ? 0 : v;
};

const identityMat4 = () => new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function mulMat4(a, b) {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col++) {
    const c = col * 4;
    const b0 = b[c], b1 = b[c + 1], b2 = b[c + 2], b3 = b[c + 3];
    out[c] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[c + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[c + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function nodeLocalMat4(node) {
  if (node.matrix !== undefined) {
    if (!Array.isArray(node.matrix) || node.matrix.length !== 16 || !node.matrix.every(Number.isFinite)) {
      return null;
    }
    return Float64Array.from(node.matrix);
  }
  const t = node.translation ?? [0, 0, 0];
  const r = node.rotation ?? [0, 0, 0, 1];
  const s = node.scale ?? [1, 1, 1];
  if (
    !Array.isArray(t) || t.length !== 3 || !t.every(Number.isFinite) ||
    !Array.isArray(r) || r.length !== 4 || !r.every(Number.isFinite) ||
    !Array.isArray(s) || s.length !== 3 || !s.every(Number.isFinite)
  ) {
    return null;
  }
  const qLen = Math.hypot(r[0], r[1], r[2], r[3]);
  if (!(qLen > 1e-8)) return null;
  const x = r[0] / qLen, y = r[1] / qLen, z = r[2] / qLen, w = r[3] / qLen;
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  const sx = s[0], sy = s[1], sz = s[2];
  return new Float64Array([
    (1 - 2 * (yy + zz)) * sx, 2 * (xy + wz) * sx, 2 * (xz - wy) * sx, 0,
    2 * (xy - wz) * sy, (1 - 2 * (xx + zz)) * sy, 2 * (yz + wx) * sy, 0,
    2 * (xz + wy) * sz, 2 * (yz - wx) * sz, (1 - 2 * (xx + yy)) * sz, 0,
    t[0], t[1], t[2], 1,
  ]);
}

function asUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  return null;
}

function addWarning(warnings, message) {
  if (warnings.length < CLAY_DIFF_LIMITS.maxWarnings && !warnings.includes(message)) {
    warnings.push(message);
  }
}

function parseGlbScene(rawBytes, side, limits, warnings) {
  const bytes = asUint8Array(rawBytes);
  if (!bytes) {
    addWarning(warnings, `${side}: expected an in-memory Buffer or Uint8Array GLB.`);
    return { ok: false, parts: new Map(), skipped: [] };
  }
  if (bytes.byteLength < 28 || bytes.byteLength > limits.maxGlbBytes) {
    addWarning(warnings, `${side}: GLB byte length (${bytes.byteLength}) is out of bounds.`);
    return { ok: false, parts: new Map(), skipped: [] };
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== GLB_MAGIC || dv.getUint32(4, true) !== 2) {
    addWarning(warnings, `${side}: not a valid binary glTF 2.0 (GLB) header.`);
    return { ok: false, parts: new Map(), skipped: [] };
  }
  const declaredLen = dv.getUint32(8, true);
  if (declaredLen !== bytes.byteLength) {
    addWarning(warnings, `${side}: GLB length mismatch (header ${declaredLen} vs buffer ${bytes.byteLength}).`);
    return { ok: false, parts: new Map(), skipped: [] };
  }
  const jsonLen = dv.getUint32(12, true);
  const jsonType = dv.getUint32(16, true);
  if (jsonType !== CHUNK_JSON || jsonLen === 0 || jsonLen > limits.maxJsonBytes || 20 + jsonLen > bytes.byteLength) {
    addWarning(warnings, `${side}: invalid or truncated GLB JSON chunk.`);
    return { ok: false, parts: new Map(), skipped: [] };
  }

  let doc;
  try {
    doc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(20, 20 + jsonLen)));
  } catch {
    addWarning(warnings, `${side}: malformed JSON chunk in GLB.`);
    return { ok: false, parts: new Map(), skipped: [] };
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    addWarning(warnings, `${side}: GLB JSON root must be an object.`);
    return { ok: false, parts: new Map(), skipped: [] };
  }

  for (const ext of doc.extensionsRequired || []) {
    if (UNSUPPORTED_EXTENSIONS.has(ext)) {
      addWarning(warnings, `${side}: unsupported required glTF extension "${ext}" (raw uncompressed clay GLB required).`);
      return { ok: false, parts: new Map(), skipped: [] };
    }
  }
  if (Array.isArray(doc.buffers) && doc.buffers.some((b) => b && b.uri !== undefined)) {
    addWarning(warnings, `${side}: external or URI-encoded buffers are disallowed.`);
    return { ok: false, parts: new Map(), skipped: [] };
  }

  let binOffset = 0;
  let binLength = 0;
  const binHeader = 20 + jsonLen;
  if (binHeader < bytes.byteLength) {
    if (binHeader + 8 > bytes.byteLength) {
      addWarning(warnings, `${side}: truncated BIN chunk header.`);
      return { ok: false, parts: new Map(), skipped: [] };
    }
    binLength = dv.getUint32(binHeader, true);
    const binType = dv.getUint32(binHeader + 4, true);
    if (binType !== CHUNK_BIN || binHeader + 8 + binLength > bytes.byteLength) {
      addWarning(warnings, `${side}: invalid or truncated GLB BIN chunk.`);
      return { ok: false, parts: new Map(), skipped: [] };
    }
    binOffset = binHeader + 8;
  }

  const nodes = Array.isArray(doc.nodes) ? doc.nodes : [];
  const meshes = Array.isArray(doc.meshes) ? doc.meshes : [];
  const accessors = Array.isArray(doc.accessors) ? doc.accessors : [];
  const bufferViews = Array.isArray(doc.bufferViews) ? doc.bufferViews : [];

  if (nodes.length > limits.maxNodes) {
    addWarning(warnings, `${side}: scene exceeds max node limit (${nodes.length} > ${limits.maxNodes}).`);
    return { ok: false, parts: new Map(), skipped: [] };
  }

  let rootNodes = [];
  if (Array.isArray(doc.scenes) && doc.scenes.length > 0) {
    const sceneIdx = Number.isInteger(doc.scene) ? doc.scene : 0;
    const scene = doc.scenes[sceneIdx];
    if (!scene || !Array.isArray(scene.nodes)) {
      addWarning(warnings, `${side}: invalid default scene index.`);
      return { ok: false, parts: new Map(), skipped: [] };
    }
    rootNodes = scene.nodes;
  } else if (nodes.length > 0) {
    const childSet = new Set();
    for (const n of nodes) {
      if (Array.isArray(n?.children)) for (const c of n.children) childSet.add(c);
    }
    for (let i = 0; i < nodes.length; i++) if (!childSet.has(i)) rootNodes.push(i);
  }

  const parts = new Map();
  const skipped = [];
  const seenIds = new Set();
  const duplicateIds = new Set();
  let totalTriangles = 0;

  function recordSkip(id, reason, warnText) {
    if (skipped.length < limits.maxSkipped) skipped.push({ id, side, reason });
    if (warnText) addWarning(warnings, warnText);
  }

  function extractPrimitiveTriangles(prim, worldMat, outChunks) {
    if (!prim || typeof prim !== "object") return "malformed_primitive";
    if (prim.extensions) {
      for (const ext of Object.keys(prim.extensions)) {
        if (UNSUPPORTED_EXTENSIONS.has(ext)) return `unsupported_extension:${ext}`;
      }
    }
    if (Array.isArray(prim.targets) && prim.targets.length > 0) return "unsupported_morph_targets";
    const mode = prim.mode === undefined ? 4 : prim.mode;
    if (mode !== 4 && mode !== 5 && mode !== 6) return "unsupported_primitive_mode";

    const attrs = prim.attributes;
    if (!attrs || typeof attrs !== "object") return "missing_position_attribute";
    if (attrs.JOINTS_0 !== undefined || attrs.WEIGHTS_0 !== undefined) return "unsupported_skinned_mesh";
    const posIdx = attrs.POSITION;
    if (!Number.isInteger(posIdx) || posIdx < 0 || posIdx >= accessors.length) return "missing_position_attribute";
    const posAcc = accessors[posIdx];
    if (
      !posAcc || posAcc.sparse || posAcc.normalized ||
      posAcc.componentType !== 5126 || posAcc.type !== "VEC3" ||
      !Number.isSafeInteger(posAcc.count) || posAcc.count <= 0
    ) {
      return "unsupported_position_accessor";
    }
    const posBvIdx = posAcc.bufferView;
    if (!Number.isInteger(posBvIdx) || posBvIdx < 0 || posBvIdx >= bufferViews.length) return "invalid_position_bufferView";
    const posBv = bufferViews[posBvIdx];
    if (!posBv || (posBv.buffer !== undefined && posBv.buffer !== 0)) return "unsupported_external_buffer";
    if (posBv.extensions?.EXT_meshopt_compression) return "unsupported_extension:EXT_meshopt_compression";
    const posBvOff = posBv.byteOffset ?? 0;
    const posAccOff = posAcc.byteOffset ?? 0;
    if (
      !Number.isSafeInteger(posBvOff) || posBvOff < 0 ||
      !Number.isSafeInteger(posBv.byteLength) || posBv.byteLength < 0 ||
      !Number.isSafeInteger(posAccOff) || posAccOff < 0
    ) {
      return "invalid_position_bufferView";
    }
    const posStride = posBv.byteStride || 12;
    if (!Number.isSafeInteger(posStride) || posStride < 12) return "invalid_position_stride";
    const posStart = posBvOff + posAccOff;
    const posLastEnd = posStart + (posAcc.count - 1) * posStride + 12;
    if (posLastEnd > binLength || posLastEnd > posBvOff + posBv.byteLength) {
      return "truncated_position_buffer";
    }

    let idxCount = posAcc.count;
    let readIndex = (k) => k;
    if (prim.indices !== undefined) {
      const idxAccIdx = prim.indices;
      if (!Number.isInteger(idxAccIdx) || idxAccIdx < 0 || idxAccIdx >= accessors.length) return "invalid_index_accessor";
      const idxAcc = accessors[idxAccIdx];
      if (!idxAcc || idxAcc.sparse || idxAcc.type !== "SCALAR" || !Number.isSafeInteger(idxAcc.count)) {
        return "invalid_index_accessor";
      }
      const compBytes = idxAcc.componentType === 5121 ? 1 : idxAcc.componentType === 5123 ? 2 : idxAcc.componentType === 5125 ? 4 : 0;
      if (!compBytes) return "unsupported_index_type";
      const idxBvIdx = idxAcc.bufferView;
      if (!Number.isInteger(idxBvIdx) || idxBvIdx < 0 || idxBvIdx >= bufferViews.length) return "invalid_index_bufferView";
      const idxBv = bufferViews[idxBvIdx];
      if (!idxBv || (idxBv.buffer !== undefined && idxBv.buffer !== 0)) return "unsupported_external_buffer";
      if (idxBv.extensions?.EXT_meshopt_compression) return "unsupported_extension:EXT_meshopt_compression";
      const idxBvOff = idxBv.byteOffset ?? 0;
      const idxAccOff = idxAcc.byteOffset ?? 0;
      if (
        !Number.isSafeInteger(idxBvOff) || idxBvOff < 0 ||
        !Number.isSafeInteger(idxBv.byteLength) || idxBv.byteLength < 0 ||
        !Number.isSafeInteger(idxAccOff) || idxAccOff < 0
      ) {
        return "invalid_index_bufferView";
      }
      const idxStride = idxBv.byteStride || compBytes;
      if (!Number.isSafeInteger(idxStride) || idxStride < compBytes) return "invalid_index_stride";
      const idxStart = idxBvOff + idxAccOff;
      const idxLastEnd = idxAcc.count > 0 ? idxStart + (idxAcc.count - 1) * idxStride + compBytes : idxStart;
      if (idxLastEnd > binLength || idxLastEnd > idxBvOff + idxBv.byteLength) {
        return "truncated_index_buffer";
      }
      idxCount = idxAcc.count;
      const base = binOffset + idxStart;
      if (compBytes === 1) readIndex = (k) => bytes[base + k * idxStride];
      else if (compBytes === 2) readIndex = (k) => dv.getUint16(base + k * idxStride, true);
      else readIndex = (k) => dv.getUint32(base + k * idxStride, true);
    }

    const triCount = mode === 4 ? Math.floor(idxCount / 3) : Math.max(0, idxCount - 2);
    if (triCount <= 0) return null;
    if (totalTriangles + triCount > limits.maxTotalTriangles) return "triangle_budget_exceeded";

    // Transform vertices lazily into millimetres (glTF metres * 1000)
    const m0 = worldMat[0] * 1000, m1 = worldMat[1] * 1000, m2 = worldMat[2] * 1000;
    const m4 = worldMat[4] * 1000, m5 = worldMat[5] * 1000, m6 = worldMat[6] * 1000;
    const m8 = worldMat[8] * 1000, m9 = worldMat[9] * 1000, m10 = worldMat[10] * 1000;
    const m12 = worldMat[12] * 1000, m13 = worldMat[13] * 1000, m14 = worldMat[14] * 1000;
    const posBase = binOffset + posStart;

    const tris = new Float32Array(triCount * 9);
    let written = 0;

    const writeVertex = (vi, outOff) => {
      if (vi < 0 || vi >= posAcc.count) return false;
      const off = posBase + vi * posStride;
      const x = dv.getFloat32(off, true);
      const y = dv.getFloat32(off + 4, true);
      const z = dv.getFloat32(off + 8, true);
      const wx = m0 * x + m4 * y + m8 * z + m12;
      const wy = m1 * x + m5 * y + m9 * z + m13;
      const wz = m2 * x + m6 * y + m10 * z + m14;
      if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) return false;
      tris[outOff] = wx;
      tris[outOff + 1] = wy;
      tris[outOff + 2] = wz;
      return true;
    };

    for (let t = 0; t < triCount; t++) {
      let i0, i1, i2;
      if (mode === 4) {
        i0 = readIndex(t * 3);
        i1 = readIndex(t * 3 + 1);
        i2 = readIndex(t * 3 + 2);
      } else if (mode === 5) {
        i0 = readIndex(t);
        i1 = readIndex(t + (t & 1 ? 2 : 1));
        i2 = readIndex(t + (t & 1 ? 1 : 2));
      } else {
        i0 = readIndex(0);
        i1 = readIndex(t + 1);
        i2 = readIndex(t + 2);
      }
      if (i0 === i1 || i1 === i2 || i0 === i2) continue;
      const o = written * 9;
      if (!writeVertex(i0, o) || !writeVertex(i1, o + 3) || !writeVertex(i2, o + 6)) {
        return "invalid_vertex_or_index";
      }
      written++;
    }

    totalTriangles += written;
    if (written > 0) outChunks.push(written === triCount ? tris : tris.subarray(0, written * 9));
    return null;
  }

  const stackSet = new Set();
  let visitCount = 0;
  const maxVisits = limits.maxNodes * 2;
  function walk(nodeIdx, parentMat, depth) {
    if (++visitCount > maxVisits) {
      addWarning(warnings, `${side}: scene traversal exceeded node visit budget (${maxVisits}).`);
      return;
    }
    if (!Number.isInteger(nodeIdx) || nodeIdx < 0 || nodeIdx >= nodes.length) {
      addWarning(warnings, `${side}: invalid child node index ${nodeIdx}.`);
      return;
    }
    if (depth > limits.maxDepth) {
      addWarning(warnings, `${side}: node hierarchy exceeded max depth (${limits.maxDepth}).`);
      return;
    }
    if (stackSet.has(nodeIdx)) {
      addWarning(warnings, `${side}: cycle detected in node hierarchy at node ${nodeIdx}.`);
      return;
    }
    const node = nodes[nodeIdx];
    if (!node || typeof node !== "object") return;
    const localMat = nodeLocalMat4(node);
    if (!localMat) {
      const badId = typeof node.name === "string" && node.name.trim() ? node.name.trim() : `node_${nodeIdx}`;
      recordSkip(badId, "malformed_transform", `${side}: skipped "${badId}" due to malformed node transform.`);
      return;
    }
    const worldMat = mulMat4(parentMat, localMat);
    stackSet.add(nodeIdx);

    if (node.mesh !== undefined) {
      if (!Number.isInteger(node.mesh) || node.mesh < 0 || node.mesh >= meshes.length) {
        recordSkip(`node_${nodeIdx}`, "invalid_mesh_index", `${side}: node ${nodeIdx} references invalid mesh index.`);
      } else {
        const mesh = meshes[node.mesh];
        const rawName = (typeof node.name === "string" && node.name.trim()) || (typeof mesh?.name === "string" && mesh.name.trim()) || "";
        if (!rawName || RESERVED_NAMES.has(rawName)) {
          recordSkip(`node_${nodeIdx}`, "unnamed_part", `${side}: skipped unnamed mesh at node ${nodeIdx}.`);
        } else if (node.skin !== undefined) {
          seenIds.add(rawName);
          parts.delete(rawName);
          recordSkip(rawName, "unsupported_skinned_mesh", `${side}: skipped skinned part "${rawName}".`);
        } else if (node.extensions?.EXT_mesh_gpu_instancing) {
          seenIds.add(rawName);
          parts.delete(rawName);
          recordSkip(rawName, "unsupported_gpu_instancing", `${side}: skipped GPU-instanced part "${rawName}".`);
        } else if (seenIds.has(rawName)) {
          duplicateIds.add(rawName);
          parts.delete(rawName);
        } else if (parts.size >= limits.maxParts) {
          recordSkip(rawName, "part_limit_exceeded", `${side}: exceeded max part limit (${limits.maxParts}).`);
        } else {
          seenIds.add(rawName);
          const prims = Array.isArray(mesh?.primitives) ? mesh.primitives : [];
          const chunks = [];
          let errReason = null;
          let partTris = 0;
          for (const prim of prims) {
            const prevChunks = chunks.length;
            errReason = extractPrimitiveTriangles(prim, worldMat, chunks);
            if (errReason) break;
            if (chunks.length > prevChunks) partTris += chunks[chunks.length - 1].length / 9;
            if (partTris > limits.maxPartTriangles) {
              errReason = "part_triangle_budget_exceeded";
              break;
            }
          }
          if (errReason) {
            recordSkip(rawName, errReason, `${side}: skipped part "${rawName}" (${errReason}).`);
          } else if (chunks.length === 0) {
            recordSkip(rawName, "empty_geometry", `${side}: skipped empty part "${rawName}".`);
          } else {
            let totalFloats = 0;
            for (const c of chunks) totalFloats += c.length;
            const merged = chunks.length === 1 ? chunks[0] : new Float32Array(totalFloats);
            if (chunks.length > 1) {
              let off = 0;
              for (const c of chunks) {
                merged.set(c, off);
                off += c.length;
              }
            }
            const summary = summarizePartGeometry(merged);
            if (!summary) {
              recordSkip(rawName, "degenerate_geometry", `${side}: skipped zero-area part "${rawName}".`);
            } else {
              parts.set(rawName, { id: rawName, tris: merged, ...summary });
            }
          }
        }
      }
    }

    if (Array.isArray(node.children)) {
      for (const childIdx of node.children) walk(childIdx, worldMat, depth + 1);
    }
    stackSet.delete(nodeIdx);
  }

  const rootMat = identityMat4();
  for (const r of rootNodes) walk(r, rootMat, 0);

  for (const dupId of [...duplicateIds].sort()) {
    recordSkip(dupId, "ambiguous_duplicate_id", `${side}: skipped ambiguous duplicate part ID "${dupId}".`);
  }

  return { ok: true, parts, skipped };
}

/**
 * Exact continuous surface integrals (AABB, total area, area-weighted centroid).
 * Invariant to vertex/triangle ordering, vertex duplication, diagonal flips, and planar subdivision.
 */
function summarizePartGeometry(tris) {
  const nTris = tris.length / 9;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let totalArea = 0;
  let cx = 0, cy = 0, cz = 0;

  for (let i = 0; i < nTris; i++) {
    const o = i * 9;
    const ax = tris[o], ay = tris[o + 1], az = tris[o + 2];
    const bx = tris[o + 3], by = tris[o + 4], bz = tris[o + 5];
    const cx0 = tris[o + 6], cy0 = tris[o + 7], cz0 = tris[o + 8];

    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx0 - ax, acy = cy0 - ay, acz = cz0 - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const area = 0.5 * Math.hypot(nx, ny, nz);
    if (!(area > 1e-8)) continue;

    if (ax < minX) minX = ax; if (ax > maxX) maxX = ax;
    if (ay < minY) minY = ay; if (ay > maxY) maxY = ay;
    if (az < minZ) minZ = az; if (az > maxZ) maxZ = az;
    if (bx < minX) minX = bx; if (bx > maxX) maxX = bx;
    if (by < minY) minY = by; if (by > maxY) maxY = by;
    if (bz < minZ) minZ = bz; if (bz > maxZ) maxZ = bz;
    if (cx0 < minX) minX = cx0; if (cx0 > maxX) maxX = cx0;
    if (cy0 < minY) minY = cy0; if (cy0 > maxY) maxY = cy0;
    if (cz0 < minZ) minZ = cz0; if (cz0 > maxZ) maxZ = cz0;

    totalArea += area;
    cx += area * (ax + bx + cx0) / 3;
    cy += area * (ay + by + cy0) / 3;
    cz += area * (az + bz + cz0) / 3;
  }

  if (!(totalArea > 1e-6) || !Number.isFinite(minX)) return null;
  const size = [maxX - minX, maxY - minY, maxZ - minZ];
  const center = [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
  const centroid = [cx / totalArea, cy / totalArea, cz / totalArea];
  const diag = Math.hypot(size[0], size[1], size[2]);
  return {
    triCount: nTris,
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    size,
    center,
    centroid,
    areaMm2: totalArea,
    diagMm: diag,
  };
}

/**
 * Exact squared Euclidean distance from point (px, py, pz) to triangle (a, b, c)
 * (Christer Ericson, Real-Time Collision Detection §5.1.5). Zero allocations.
 */
function pointTriangleDistSq(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = apx - abx * v, dy = apy - aby * v, dz = apz - abz * v;
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = apx - acx * w, dy = apy - acy * w, dz = apz - acz * w;
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const dx = bpx - (cx - bx) * w, dy = bpy - (cy - by) * w, dz = bpz - (cz - bz) * w;
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = apx - abx * v - acx * w;
  const dy = apy - aby * v - acy * w;
  const dz = apz - abz * v - acz * w;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Deterministic spatial-grid surface sampler.
 * Every emitted point lies EXACTLY on a real surface triangle (vertices, long-edge midpoints,
 * or centroids), so identical physical surfaces measure 0.000 mm distance regardless of
 * vertex/triangle permutation, diagonal flips, or planar subdivision.
 * Keeps both farthest and nearest points from part centroid per 9x9x9 cell to catch both
 * outward features (corners, fillets, bosses) and inward features (cavities, dimples, grooves).
 */
function sampleSurfacePoints(part, maxSamples) {
  const { tris, min, size, centroid, diagMm } = part;
  const nTris = tris.length / 9;
  const G = 9;
  const sx = size[0] > 1e-6 ? G / size[0] : 0;
  const sy = size[1] > 1e-6 ? G / size[1] : 0;
  const sz = size[2] > 1e-6 ? G / size[2] : 0;
  const cx = centroid[0], cy = centroid[1], cz = centroid[2];
  const longEdgeSq = (diagMm * 0.12) ** 2;

  const cells = new Map();
  const consider = (x, y, z) => {
    const ix = Math.max(0, Math.min(G - 1, Math.floor((x - min[0]) * sx)));
    const iy = Math.max(0, Math.min(G - 1, Math.floor((y - min[1]) * sy)));
    const iz = Math.max(0, Math.min(G - 1, Math.floor((z - min[2]) * sz)));
    const key = ix + iy * G + iz * G * G;
    const dx = x - cx, dy = y - cy, dz = z - cz;
    const r2 = dx * dx + dy * dy + dz * dz;
    let rec = cells.get(key);
    if (!rec) {
      cells.set(key, { maxR2: r2, fx: x, fy: y, fz: z, minR2: r2, nx: x, ny: y, nz: z });
      return;
    }
    if (r2 > rec.maxR2) {
      rec.maxR2 = r2; rec.fx = x; rec.fy = y; rec.fz = z;
    }
    if (r2 < rec.minR2) {
      rec.minR2 = r2; rec.nx = x; rec.ny = y; rec.nz = z;
    }
  };

  for (let i = 0; i < nTris; i++) {
    const o = i * 9;
    const ax = tris[o], ay = tris[o + 1], az = tris[o + 2];
    const bx = tris[o + 3], by = tris[o + 4], bz = tris[o + 5];
    const cx0 = tris[o + 6], cy0 = tris[o + 7], cz0 = tris[o + 8];
    consider(ax, ay, az);
    consider(bx, by, bz);
    consider(cx0, cy0, cz0);
    consider((ax + bx + cx0) / 3, (ay + by + cy0) / 3, (az + bz + cz0) / 3);
    // Subdivide long edges so low-poly flat boxes still probe edges & faces cleanly
    const dab = (bx - ax) ** 2 + (by - ay) ** 2 + (bz - az) ** 2;
    if (dab > longEdgeSq) consider((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
    const dbc = (cx0 - bx) ** 2 + (cy0 - by) ** 2 + (cz0 - bz) ** 2;
    if (dbc > longEdgeSq) consider((bx + cx0) * 0.5, (by + cy0) * 0.5, (bz + cz0) * 0.5);
    const dca = (ax - cx0) ** 2 + (ay - cy0) ** 2 + (az - cz0) ** 2;
    if (dca > longEdgeSq) consider((cx0 + ax) * 0.5, (cy0 + ay) * 0.5, (cz0 + az) * 0.5);
  }

  const keys = [...cells.keys()].sort((a, b) => a - b);
  const pts = [];
  const bothPerCell = keys.length * 2 <= maxSamples;
  const stride = keys.length > maxSamples ? keys.length / maxSamples : 1;
  const count = Math.min(keys.length, maxSamples);

  for (let i = 0; i < count; i++) {
    const rec = cells.get(keys[Math.floor(i * stride)]);
    pts.push(rec.fx, rec.fy, rec.fz);
    if (bothPerCell) {
      const sep2 = (rec.fx - rec.nx) ** 2 + (rec.fy - rec.ny) ** 2 + (rec.fz - rec.nz) ** 2;
      if (sep2 > 1e-6) pts.push(rec.nx, rec.ny, rec.nz);
    }
  }
  return new Float32Array(pts);
}

/**
 * Uniform 3D triangle grid for fast exact point-to-triangle distance queries with branch-and-bound.
 */
function buildTriangleGrid(part, maxEntries) {
  const { tris, min, size } = part;
  const nTris = tris.length / 9;
  const G = Math.max(4, Math.min(20, Math.ceil(Math.cbrt(Math.max(1, nTris / 4)))));
  const cellX = Math.max(size[0] / G, 1e-4);
  const cellY = Math.max(size[1] / G, 1e-4);
  const cellZ = Math.max(size[2] / G, 1e-4);
  const invX = 1 / cellX, invY = 1 / cellY, invZ = 1 / cellZ;

  const grid = new Array(G * G * G);
  const large = [];
  let entries = 0;

  for (let t = 0; t < nTris; t++) {
    const o = t * 9;
    const ax = tris[o], ay = tris[o + 1], az = tris[o + 2];
    const bx = tris[o + 3], by = tris[o + 4], bz = tris[o + 5];
    const cx = tris[o + 6], cy = tris[o + 7], cz = tris[o + 8];
    const x0 = Math.max(0, Math.min(G - 1, Math.floor((Math.min(ax, bx, cx) - min[0]) * invX)));
    const x1 = Math.max(0, Math.min(G - 1, Math.floor((Math.max(ax, bx, cx) - min[0]) * invX)));
    const y0 = Math.max(0, Math.min(G - 1, Math.floor((Math.min(ay, by, cy) - min[1]) * invY)));
    const y1 = Math.max(0, Math.min(G - 1, Math.floor((Math.max(ay, by, cy) - min[1]) * invY)));
    const z0 = Math.max(0, Math.min(G - 1, Math.floor((Math.min(az, bz, cz) - min[2]) * invZ)));
    const z1 = Math.max(0, Math.min(G - 1, Math.floor((Math.max(az, bz, cz) - min[2]) * invZ)));
    const span = (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1);
    if (span > 48 || entries + span > maxEntries) {
      large.push(t);
      continue;
    }
    entries += span;
    for (let iz = z0; iz <= z1; iz++) {
      const zOff = iz * G * G;
      for (let iy = y0; iy <= y1; iy++) {
        const yzOff = zOff + iy * G;
        for (let ix = x0; ix <= x1; ix++) {
          const idx = yzOff + ix;
          let bucket = grid[idx];
          if (!bucket) { bucket = []; grid[idx] = bucket; }
          bucket.push(t);
        }
      }
    }
  }
  return { G, min, cellX, cellY, cellZ, invX, invY, invZ, grid, large, tris };
}

function directedSurfaceDistance(samplePts, shiftX, shiftY, shiftZ, targetGrid, budget) {
  const { G, min, cellX, cellY, cellZ, invX, invY, invZ, grid, large, tris } = targetGrid;
  const nPts = samplePts.length / 3;
  const stamp = new Int32Array(tris.length / 9);
  let maxSq = 0, witness;
  let sumSq = 0;

  for (let p = 0; p < nPts; p++) {
    const px = samplePts[p * 3] + shiftX;
    const py = samplePts[p * 3 + 1] + shiftY;
    const pz = samplePts[p * 3 + 2] + shiftZ;
    const mark = p + 1;
    let bestSq = Infinity;

    const testTri = (t) => {
      if (stamp[t] === mark) return;
      stamp[t] = mark;
      budget.checks++;
      const o = t * 9;
      const d2 = pointTriangleDistSq(
        px, py, pz,
        tris[o], tris[o + 1], tris[o + 2],
        tris[o + 3], tris[o + 4], tris[o + 5],
        tris[o + 6], tris[o + 7], tris[o + 8],
      );
      if (d2 < bestSq) bestSq = d2;
    };

    for (let i = 0; i < large.length; i++) {
      testTri(large[i]);
      if (budget.checks > budget.max) return null;
    }

    const qx = Math.max(0, Math.min(G - 1, Math.floor((px - min[0]) * invX)));
    const qy = Math.max(0, Math.min(G - 1, Math.floor((py - min[1]) * invY)));
    const qz = Math.max(0, Math.min(G - 1, Math.floor((pz - min[2]) * invZ)));
    const maxR = Math.max(qx, G - 1 - qx, qy, G - 1 - qy, qz, G - 1 - qz);

    for (let r = 0; r <= maxR; r++) {
      if (r > 0 && bestSq < Infinity) {
        // Exact lower bound to any cell in shell r: minimum distance from p to the outer boundary of shell (r-1)
        const bx0 = min[0] + Math.max(0, qx - (r - 1)) * cellX;
        const bx1 = min[0] + Math.min(G, qx + r) * cellX;
        const by0 = min[1] + Math.max(0, qy - (r - 1)) * cellY;
        const by1 = min[1] + Math.min(G, qy + r) * cellY;
        const bz0 = min[2] + Math.max(0, qz - (r - 1)) * cellZ;
        const bz1 = min[2] + Math.min(G, qz + r) * cellZ;
        const dx = px < bx0 ? bx0 - px : px > bx1 ? px - bx1 : 0;
        const dy = py < by0 ? by0 - py : py > by1 ? py - by1 : 0;
        const dz = pz < bz0 ? bz0 - pz : pz > bz1 ? pz - bz1 : 0;
        // If p lies inside the (r-1) box, minimum distance to shell r is distance to nearest box face
        let minShellDist;
        if (dx === 0 && dy === 0 && dz === 0) {
          minShellDist = Math.min(
            qx - (r - 1) > 0 ? px - bx0 : Infinity,
            qx + r < G ? bx1 - px : Infinity,
            qy - (r - 1) > 0 ? py - by0 : Infinity,
            qy + r < G ? by1 - py : Infinity,
            qz - (r - 1) > 0 ? pz - bz0 : Infinity,
            qz + r < G ? bz1 - pz : Infinity,
          );
        } else {
          minShellDist = Math.hypot(dx, dy, dz);
        }
        if (minShellDist * minShellDist >= bestSq) break;
      }

      const x0 = Math.max(0, qx - r), x1 = Math.min(G - 1, qx + r);
      const y0 = Math.max(0, qy - r), y1 = Math.min(G - 1, qy + r);
      const z0 = Math.max(0, qz - r), z1 = Math.min(G - 1, qz + r);
      for (let iz = z0; iz <= z1; iz++) {
        const zEdge = iz === qz - r || iz === qz + r;
        const zOff = iz * G * G;
        for (let iy = y0; iy <= y1; iy++) {
          const yzEdge = zEdge || iy === qy - r || iy === qy + r;
          const yzOff = zOff + iy * G;
          for (let ix = x0; ix <= x1; ix++) {
            if (r > 0 && !yzEdge && ix !== qx - r && ix !== qx + r) continue;
            const bucket = grid[yzOff + ix];
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k++) testTri(bucket[k]);
            if (budget.checks > budget.max) return null;
          }
        }
      }
      if (bestSq <= 1e-10) break;
    }

    if (bestSq > maxSq) {
      maxSq = bestSq;
      witness = [px,py,pz];
    }
    sumSq += bestSq;
  }

  return { witness, maxMm: Math.sqrt(maxSq), rmsMm: Math.sqrt(sumSq / Math.max(1, nPts)) };
}

function formatVecMm(v) {
  const axes = ["X", "Y", "Z"];
  const bits = [];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(v[i]) >= 0.05) bits.push(`${v[i] > 0 ? "+" : ""}${round(v[i], 2)} ${axes[i]}`);
  }
  return bits.length ? `${bits.join(", ")} mm` : "0 mm";
}

function summarizeChange(entry) {
  const { kinds, unchangedBounds, posDeltaMm, sizeDeltaMm, maxSurfaceDeltaMm, areaDeltaPct } = entry;
  const parts = [];
  if (kinds.includes("position")) parts.push(`moved (${formatVecMm(posDeltaMm)})`);
  if (kinds.includes("size")) parts.push(`resized (${formatVecMm(sizeDeltaMm)})`);
  if (kinds.includes("shape")) {
    const areaNote = Math.abs(areaDeltaPct) >= 0.5 ? `, area ${areaDeltaPct > 0 ? "+" : ""}${areaDeltaPct}%` : "";
    parts.push(
      unchangedBounds
        ? `shape changed within same bounds (max ${maxSurfaceDeltaMm} mm surface delta${areaNote})`
        : `shape changed (max ${maxSurfaceDeltaMm} mm surface delta${areaNote})`,
    );
  }
  if (!parts.length) return "Unchanged";
  const text = parts.join("; ");
  return text[0].toUpperCase() + text.slice(1);
}

/**
 * Compare two consecutive raw clay GLB 2.0 buffers (beforeBytes -> afterBytes)
 * and return bounded, deterministic, non-speculative part change facts by stable part ID.
 */
export function diffClayGlbs(beforeBytes, afterBytes, options = {}) {
  const limits = {
    ...CLAY_DIFF_LIMITS,
    ...(options && typeof options === "object" ? options : {}),
  };
  const warnings = [];
  const before = parseGlbScene(beforeBytes, "before", limits, warnings);
  const after = parseGlbScene(afterBytes, "after", limits, warnings);

  if (!before.ok || !after.ok) {
    const skipped = [...before.skipped, ...after.skipped].slice(0, limits.maxSkipped);
    return {
      ok: false,
      comparedCount: 0,
      unchangedCount: 0,
      changedCount: 0,
      addedCount: 0,
      removedCount: 0,
      skippedCount: skipped.length,
      added: [],
      removed: [],
      changed: [],
      skipped,
      warnings,
      summary: "Clay comparison unavailable due to invalid or unsupported GLB input.",
    };
  }

  // Never report an ambiguous/skipped named part from one checkpoint as falsely added/removed on the other.
  const skipped = [];
  const excludedIds = new Set();
  const skipSeen = new Set();
  for (const s of [...before.skipped, ...after.skipped]) {
    if (s.reason !== "unnamed_part" && !s.id.startsWith("node_")) excludedIds.add(s.id);
    const k = `${s.side}:${s.id}:${s.reason}`;
    if (!skipSeen.has(k)) {
      skipSeen.add(k);
      skipped.push(s);
    }
  }

  const addedAll = [];
  const removedAll = [];
  const changedAll = [];
  let comparedCount = 0;
  let unchangedCount = 0;
  const budget = { checks: 0, max: limits.maxTriChecksTotal };

  const allIds = [...new Set([...before.parts.keys(), ...after.parts.keys()])].sort();

  for (const id of allIds) {
    if (excludedIds.has(id)) continue;
    const prev = before.parts.get(id);
    const cur = after.parts.get(id);

    if (!prev && cur) {
      addedAll.push({
        id,
        sizeMm: cur.size.map((v) => round(v, 2)),
        centerMm: cur.center.map((v) => round(v, 2)),
        areaMm2: round(cur.areaMm2, 1),
      });
      continue;
    }
    if (prev && !cur) {
      removedAll.push({
        id,
        sizeMm: prev.size.map((v) => round(v, 2)),
        centerMm: prev.center.map((v) => round(v, 2)),
        areaMm2: round(prev.areaMm2, 1),
      });
      continue;
    }

    // Both checkpoints contain this stable named part: compare bounds & aligned continuous geometry.
    const posDelta = [0, 1, 2].map((i) => cur.center[i] - prev.center[i]);
    const sizeDelta = [0, 1, 2].map((i) => cur.size[i] - prev.size[i]);
    const maxPosDelta = Math.max(...posDelta.map(Math.abs));
    const maxSizeDelta = Math.max(...sizeDelta.map(Math.abs));
    const positionChanged = maxPosDelta >= limits.boundsTolMm;
    const sizeChanged = maxSizeDelta >= limits.boundsTolMm;
    const unchangedBounds = !positionChanged && !sizeChanged;

    const alignedCentroidShiftMm = Math.hypot(
      cur.centroid[0] - posDelta[0] - prev.centroid[0],
      cur.centroid[1] - posDelta[1] - prev.centroid[1],
      cur.centroid[2] - posDelta[2] - prev.centroid[2],
    );
    const areaDeltaPct = prev.areaMm2 > 1e-6 ? ((cur.areaMm2 - prev.areaMm2) / prev.areaMm2) * 100 : 0;

    // Exact symmetric point-to-triangle distance after removing pure AABB center translation
    const ptsPrev = sampleSurfacePoints(prev, limits.maxSamplesPerSide);
    const ptsCur = sampleSurfacePoints(cur, limits.maxSamplesPerSide);
    const gridPrev = buildTriangleGrid(prev, limits.maxGridEntries);
    const gridCur = buildTriangleGrid(cur, limits.maxGridEntries);

    const dPrevToCur = directedSurfaceDistance(ptsPrev, posDelta[0], posDelta[1], posDelta[2], gridCur, budget);
    const dCurToPrev = dPrevToCur
      ? directedSurfaceDistance(ptsCur, -posDelta[0], -posDelta[1], -posDelta[2], gridPrev, budget)
      : null;

    if (!dPrevToCur || !dCurToPrev) {
      skipped.push({ id, side: "both", reason: "cpu_budget_exceeded" });
      addWarning(warnings, `Skipped part "${id}" after reaching CPU comparison budget.`);
      continue;
    }

    comparedCount++;
    const maxSurfaceDeltaMm = Math.max(dPrevToCur.maxMm, dCurToPrev.maxMm);
    const rmsSurfaceDeltaMm = Math.sqrt(0.5 * (dPrevToCur.rmsMm ** 2 + dCurToPrev.rmsMm ** 2));
    const diagMm = Math.max(prev.diagMm, cur.diagMm);
    const shapeTolMm = Math.max(limits.minShapeTolMm, diagMm * limits.relShapeTol);

    let shapeChanged = false;
    if (!sizeChanged) {
      shapeChanged = maxSurfaceDeltaMm >= shapeTolMm;
    } else {
      // Beyond pure axis-aligned scaling displacement (half the AABB extent delta)
      const pureResizeBound = 0.5 * Math.hypot(sizeDelta[0], sizeDelta[1], sizeDelta[2]);
      shapeChanged = maxSurfaceDeltaMm > pureResizeBound + shapeTolMm;
    }

    const kinds = [];
    if (positionChanged) kinds.push("position");
    if (sizeChanged) kinds.push("size");
    if (shapeChanged) kinds.push("shape");

    if (!kinds.length) {
      unchangedCount++;
      continue;
    }

    const entry = {
      id,
      kinds,
      unchangedBounds,
      posDeltaMm: posDelta.map((v) => round(v, 2)),
      sizeDeltaMm: sizeDelta.map((v) => round(v, 2)),
      centerMm: cur.center.map(v=>round(v,3)),
      sizeMm: cur.size.map(v=>round(v,3)),
      // Only anchor a lens when both revisions share the same frame.
      // A sampled witness is a location to inspect, not a fabricated pin.
      ...(unchangedBounds && maxSurfaceDeltaMm > 0 ? {
        detailMm: (dPrevToCur.maxMm >= dCurToPrev.maxMm ? dPrevToCur : dCurToPrev).witness.map(v=>round(v,3))
      } : {}),
      maxSurfaceDeltaMm: round(maxSurfaceDeltaMm, 2),
      rmsSurfaceDeltaMm: round(rmsSurfaceDeltaMm, 2),
      areaDeltaPct: round(areaDeltaPct, 1),
      centroidShiftMm: round(alignedCentroidShiftMm, 2),
      summary: "",
    };
    if(entry.detailMm && changedAll.length<6 && limits.sections)
      entry.section=claySection(prev.tris,cur.tris,entry.detailMm,cur.center,maxSurfaceDeltaMm);
    entry.summary = summarizeChange(entry);
    changedAll.push(entry);
  }

  changedAll.sort((a, b) => {
    const scoreA = a.maxSurfaceDeltaMm + Math.max(...a.posDeltaMm.map(Math.abs)) + Math.max(...a.sizeDeltaMm.map(Math.abs));
    const scoreB = b.maxSurfaceDeltaMm + Math.max(...b.posDeltaMm.map(Math.abs)) + Math.max(...b.sizeDeltaMm.map(Math.abs));
    return scoreB - scoreA || a.id.localeCompare(b.id);
  });

  if (addedAll.length > limits.maxReportedParts) addWarning(warnings, `Truncated added parts list to ${limits.maxReportedParts} of ${addedAll.length}.`);
  if (removedAll.length > limits.maxReportedParts) addWarning(warnings, `Truncated removed parts list to ${limits.maxReportedParts} of ${removedAll.length}.`);
  if (changedAll.length > limits.maxReportedParts) addWarning(warnings, `Truncated changed parts list to ${limits.maxReportedParts} of ${changedAll.length}.`);

  const summaryBits = [];
  if (changedAll.length) {
    const sameBoundsCount = changedAll.filter((c) => c.unchangedBounds).length;
    summaryBits.push(
      sameBoundsCount
        ? `${changedAll.length} modified (${sameBoundsCount} within same bounds)`
        : `${changedAll.length} modified`,
    );
  }
  if (addedAll.length) summaryBits.push(`+${addedAll.length} added`);
  if (removedAll.length) summaryBits.push(`-${removedAll.length} removed`);
  if (skipped.length) summaryBits.push(`${skipped.length} skipped`);

  const summary = summaryBits.length
    ? `${comparedCount} parts compared: ${summaryBits.join(", ")}.`
    : comparedCount > 0
      ? `${comparedCount} parts compared: no geometry changes detected.`
      : "No comparable named parts found.";

  return {
    ok: true,
    comparedCount,
    unchangedCount,
    changedCount: changedAll.length,
    addedCount: addedAll.length,
    removedCount: removedAll.length,
    skippedCount: skipped.length,
    added: addedAll.slice(0, limits.maxReportedParts),
    removed: removedAll.slice(0, limits.maxReportedParts),
    changed: changedAll.slice(0, limits.maxReportedParts),
    skipped: skipped.slice(0, limits.maxSkipped),
    warnings,
    summary,
  };
}

// Derived only from local compiler output at review time. Keep the build
// receipt small. Never expose arbitrary GLB metadata or user-supplied paths.
export function revisionFacts(previous,current,before,after) {
  if(before===after)return {before,after,items:[],count:0,identical:true};
  const diff=diffClayGlbs(previous,current,{maxGlbBytes:16*1024*1024,maxNodes:1500,
    maxTotalTriangles:140000,maxPartTriangles:70000,maxTriChecksTotal:1200000,maxReportedParts:24,sections:true});
  if(!diff.ok)return {before,after,count:0,items:[],partial:true};
  const items=[];
  for(const [kind,list] of [["changed",diff.changed],["added",diff.added],["removed",diff.removed]]){
    for(const {id,centerMm,sizeMm,detailMm,section,kinds,maxSurfaceDeltaMm,posDeltaMm,sizeDeltaMm} of list){
      if(items.length>=24 || id.length>100 || /[\u0000-\u001f\u007f]/.test(id))continue;
      items.push({id,kind,centerMm,sizeMm,detailMm,section,kinds,maxSurfaceDeltaMm,posDeltaMm,sizeDeltaMm});
    }
  }
  const count=diff.changedCount+diff.addedCount+diff.removedCount;
  return {before,after,count,items,partial:!!(diff.skippedCount||diff.warnings.length||count!==items.length)};
}
