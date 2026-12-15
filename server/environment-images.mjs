// Three appends image views as async PNG encoders finish. Different completion
// order otherwise changes an entire GLB's SHA-256 on identical cold exports.
// Restrict reordering to the exporter's dedicated, tightly packed image tail.
// Input GLBs in the library and previously delivered files are never rewritten.
export function stableImageOrder(data) {
  const src = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (
    src.length < 28 ||
    src.readUInt32LE(0) !== 0x46546c67 ||
    src.readUInt32LE(4) !== 2 ||
    src.readUInt32LE(8) !== src.length ||
    src.readUInt32LE(16) !== 0x4e4f534a
  )
    return data;
  const bin = 28 + src.readUInt32LE(12);
  if (
    bin > src.length ||
    src.readUInt32LE(bin - 4) !== 0x004e4942 ||
    src.readUInt32LE(bin - 8) !== src.length - bin
  )
    return data;
  const tree = JSON.parse(src.toString("utf8", 20, bin - 8));
  const { images, bufferViews: views } = tree;
  if (
    !tree.asset?.generator?.startsWith("THREE.GLTFExporter ") ||
    !images ||
    images.length < 2 ||
    !views ||
    tree.buffers?.length !== 1 ||
    tree.buffers[0].byteLength !== src.length - bin ||
    tree.extensionsUsed?.some((k) => !k.startsWith("KHR_materials_") && k !== "KHR_lights_punctual")
  )
    return data;
  const first = views.length - images.length,
    order = images.map((i) => i.bufferView);
  if (
    first < 0 ||
    order.every((n, i) => n === first + i) ||
    new Set(order).size !== order.length ||
    order.some((n) => !Number.isInteger(n) || n < first || n >= views.length) ||
    tree.accessors?.some((a) => a.sparse || a.bufferView >= first)
  )
    return data;
  const start = views[first].byteOffset;
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    start % 4 !== 0 ||
    views.slice(0, first).some((v) => (v.byteOffset ?? 0) + v.byteLength > start)
  )
    return data;
  let offset = start;
  for (const v of views.slice(first)) {
    if (
      v.buffer !== 0 ||
      v.byteOffset !== offset ||
      !Number.isSafeInteger(v.byteLength) ||
      v.byteLength <= 0 ||
      v.byteLength % 4 !== 0 ||
      v.target ||
      v.byteStride
    )
      return data;
    offset += v.byteLength;
  }
  if (offset !== src.length - bin) return data;
  const chunks = order.map((n) => views[n]);
  offset = start;
  for (const [i, v] of chunks.entries()) {
    views[first + i] = { ...v, byteOffset: offset };
    images[i].bufferView = first + i;
    offset += v.byteLength;
  }
  const json = Buffer.from(JSON.stringify(tree));
  const length = Math.ceil(json.length / 4) * 4;
  const next = length + 28;
  const dst = Buffer.alloc(next + src.length - bin);
  src.copy(dst, 0, 0, 20);
  dst.writeUInt32LE(dst.length, 8);
  dst.writeUInt32LE(length, 12);
  json.copy(dst, 20);
  dst.fill(0x20, 20 + json.length, next - 8);
  src.copy(dst, next - 8, bin - 8, bin + start);
  offset = next + start;
  for (const v of chunks) {
    src.copy(dst, offset, bin + v.byteOffset, bin + v.byteOffset + v.byteLength);
    offset += v.byteLength;
  }
  return dst;
}
