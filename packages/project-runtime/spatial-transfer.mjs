// A reversible prefilter for HTTP-compressed, data-heavy spatial models.
// Only the viewer asks for it. GLB files, downloads, texture bytes, triangle
// order, seams and the exact IEEE-754 values remain the originals.
// Layout v1 is deliberately narrow. Unrecognised accessors use ordinary GLB.
export const spatialType = "application/vnd.bluedraft.spatial.v1";

const little = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const header = new TextDecoder("utf-8", { fatal: true });
const table = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let j = 0; j < 8; j++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0);
  return i;
});
export function checksum(bytes) {
  let crc = -1;
  for (let i = 0; i < bytes.length; ++i) crc = table[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return (~crc >>> 0).toString(16).padStart(8, "0");
}

// Check all ranges before touching a byte. Work on tightly packed, independent
// buffers only. Nothing in an external document controls allocation sizes.
function layout(bytes) {
  if (
    !little ||
    bytes.length < 40 ||
    bytes.byteOffset % 4 ||
    bytes.length % 4 ||
    bytes.length > 12 * 1024 * 1024
  )
    return;
  const h = new Uint32Array(bytes.buffer, bytes.byteOffset, 5);
  if (
    h[0] !== 0x46546c67 ||
    h[1] !== 2 ||
    h[2] !== bytes.length ||
    h[4] !== 0x4e4f534a ||
    h[3] > 256 * 1024 ||
    h[3] % 4
  )
    return;
  const bin = 28 + h[3];
  if (bin > bytes.length) return;
  const tail = new Uint32Array(bytes.buffer, bytes.byteOffset + bin - 8, 2);
  if (tail[0] !== bytes.length - bin || tail[1] !== 0x004e4942) return;
  let tree;
  try {
    tree = JSON.parse(header.decode(bytes.subarray(20, bin - 8)));
  } catch {
    return;
  }
  if (
    tree?.asset?.generator !== "BlueDraft Spatial" ||
    !Array.isArray(tree.meshes) ||
    tree.meshes.length > 64 ||
    !tree.meshes.length ||
    !Array.isArray(tree.bufferViews) ||
    !Array.isArray(tree.accessors) ||
    tree.buffers?.length !== 1 ||
    tree.buffers[0]?.uri ||
    tree.buffers[0]?.byteLength !== tail[0]
  )
    return;
  const parts = [];
  let after = 0;
  for (const mesh of tree.meshes) {
    const p = mesh?.primitives?.[0];
    if (mesh?.primitives?.length !== 1 || !p || (p.mode ?? 4) !== 4) return;
    const list = [];
    for (const [i, name] of ["POSITION", "NORMAL", "TEXCOORD_0", "indices"].entries()) {
      const a = tree.accessors[i === 3 ? p.indices : p.attributes?.[name]];
      const v = tree.bufferViews[a?.bufferView],
        w = [3, 3, 2, 1][i];
      if (
        !a ||
        !v ||
        v.buffer !== 0 ||
        v.byteStride ||
        v.extensions ||
        a.sparse ||
        a.byteOffset ||
        !Number.isInteger(a.count) ||
        a.count <= 0 ||
        a.count > bytes.length / 4 ||
        a.type !== ["VEC3", "VEC3", "VEC2", "SCALAR"][i] ||
        a.componentType !== (i === 3 ? 5125 : 5126) ||
        a.count * w * 4 !== v.byteLength ||
        !Number.isInteger(v.byteOffset) ||
        v.byteOffset % 4 ||
        v.byteOffset < after ||
        v.byteOffset + v.byteLength > tail[0]
      )
        return;
      after = v.byteOffset + v.byteLength;
      list.push(new Uint32Array(bytes.buffer, bytes.byteOffset + bin + v.byteOffset, w * a.count));
    }
    const [xyz, nor, uv, tri] = list;
    if (nor.length !== xyz.length || 3 * uv.length !== 2 * xyz.length || tri.length % 3) return;
    parts.push(list);
  }
  return parts;
}

// Predict smooth normals from face incidence. At split UVs the solver shares
// normals across charts. Carry the residual, even for an entirely wrong guess.
function predict(xyz, indices) {
  const f = Math.fround;
  const rlen = (x, y, z) => {
    const length = f(Math.sqrt(f(f(f(x * x) + f(y * y)) + f(z * z))));
    const inv = f(1 / length);
    return Number.isFinite(inv) ? inv : 0;
  };
  const p = new Float32Array(xyz.buffer, xyz.byteOffset, xyz.length);
  const n = new Float32Array(p.length);
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i],
      b = 3 * indices[i + 1],
      c = 3 * indices[i + 2];
    if (a >= p.length || b >= p.length || c >= p.length) throw Error("Spatial index exceeds positions");
    const x = f(p[b] - p[a]),
      y = f(p[b + 1] - p[a + 1]),
      z = f(p[b + 2] - p[a + 2]);
    const u = f(p[c] - p[a]),
      v = f(p[c + 1] - p[a + 1]),
      w = f(p[c + 2] - p[a + 2]);
    const dx = f(f(y * w) - f(z * v)),
      dy = f(f(z * u) - f(x * w)),
      dz = f(f(x * v) - f(y * u));
    const r = rlen(dx, dy, dz);
    if (!r) continue;
    const X = f(dx * r),
      Y = f(dy * r),
      Z = f(dz * r);
    n[a] += X;
    n[a + 1] += Y;
    n[a + 2] += Z;
    n[b] += X;
    n[b + 1] += Y;
    n[b + 2] += Z;
    n[c] += X;
    n[c + 1] += Y;
    n[c + 2] += Z;
  }
  for (let i = 0; i < n.length; i += 3) {
    const r = rlen(n[i], n[i + 1], n[i + 2]);
    if (r) {
      n[i] *= r;
      n[i + 1] *= r;
      n[i + 2] *= r;
    } else {
      n[i] = n[i + 1] = 0;
      n[i + 2] = 1;
    }
  }
  return new Uint32Array(n.buffer);
}

// Lane-wise differences, zig-zag, then byte planes. Brotli or gzip handles
// the resulting runs. Decode in the same order as the original attributes.
function lanes(words, width, decode, prediction) {
  const size = words.length;
  const input = new Uint8Array(words.buffer, words.byteOffset, words.byteLength);
  const bytes = decode ? input.slice() : new Uint8Array(input.length);
  let j = 0;
  for (let k = 0; k < width; k++) {
    let prev = 0;
    for (let i = k; i < size; i += width, ++j) {
      const base = prediction ? prediction[i] : prev;
      if (decode) {
        const d =
          bytes[j] | (bytes[j + size] << 8) | (bytes[j + 2 * size] << 16) | (bytes[j + 3 * size] << 24);
        prev = words[i] = (base + ((d >>> 1) ^ -(d & 1))) >>> 0;
      } else {
        const delta = (words[i] - base) | 0;
        prev = words[i];
        const d = (delta << 1) ^ (delta >> 31);
        bytes[j] = d;
        bytes[j + size] = d >>> 8;
        bytes[j + 2 * size] = d >>> 16;
        bytes[j + 3 * size] = d >>> 24;
      }
    }
  }
  if (!decode) input.set(bytes);
}

export function spatialTransfer(bytes, decode) {
  const parts = layout(bytes);
  if (!parts) return false;
  for (const [p, n, t, i] of parts) {
    if (!decode) lanes(n, 3, false, predict(p, i));
    lanes(p, 3, decode);
    lanes(t, 2, decode);
    lanes(i, 3, decode);
    if (decode) lanes(n, 3, true, predict(p, i));
  }
  return true;
}
