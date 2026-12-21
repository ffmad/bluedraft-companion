// Clusters of visible evidence. Pixel adjacency is not a physical joint.
// A private owner can select these surfaces in an editor. Never cut a
// guessed rear panel or fill an occlusion based on the projection.
const need = (ok) => {
  if (!ok) throw Error("Unsupported photo mesh layout");
};
const minRegionArea = 0.0005;
const maxGroups = 48;

export function regions(roles, w, h, minimum = minRegionArea) {
  const n = w * h,
    marks = new Uint32Array(n),
    ids = new Uint8Array(n),
    queue = new Uint32Array(n);
  const areas = [],
    threshold = Math.max(10, Math.round(minimum * n));
  let token = 0;
  for (let i = 0; i < n; i++) {
    const role = roles[i];
    if (!role || marks[i]) continue;
    const key = ++token;
    let l = w,
      t = h,
      r = 0,
      b = 0;
    let head = 0,
      end = 1;
    marks[i] = key;
    queue[0] = i;
    while (head < end) {
      const q = queue[head++],
        x = q % w,
        y = (q / w) | 0;
      l = Math.min(x, l);
      r = Math.max(x + 1, r);
      t = Math.min(y, t);
      b = Math.max(y + 1, b);
      if (x > 0 && roles[q - 1] === role && !marks[q - 1]) {
        marks[q - 1] = key;
        queue[end++] = q - 1;
      }
      if (x + 1 < w && roles[q + 1] === role && !marks[q + 1]) {
        marks[q + 1] = key;
        queue[end++] = q + 1;
      }
      if (y > 0 && roles[q - w] === role && !marks[q - w]) {
        marks[q - w] = key;
        queue[end++] = q - w;
      }
      if (y + 1 < h && roles[q + w] === role && !marks[q + w]) {
        marks[q + w] = key;
        queue[end++] = q + w;
      }
    }
    if (end >= threshold) areas.push({ key, role, box: [l, t, r - l, b - t], pixels: end });
  }
  areas.sort((a, b) => b.pixels - a.pixels || a.key - b.key);
  const out = areas.slice(0, maxGroups);
  const labels = new Uint8Array(token + 1);
  for (let i = 0; i < out.length; i++) labels[out[i].key] = i + 1;
  for (let i = 0; i < n; i++) ids[i] = labels[marks[i]];
  const links = new Map();
  const add = (a, b) => {
    if (a && b && a !== b) {
      const key = Math.min(a, b) * 256 + Math.max(a, b);
      links.set(key, (links.get(key) || 0) + 1);
    }
  };
  for (let i = 0; i < n; i++)
    if (ids[i]) {
      if (i % w) add(ids[i], ids[i - 1]);
      if (i >= w) add(ids[i], ids[i - w]);
    }
  const touch = [...links]
    .map(([k, pixels]) => ({ a: k >> 8, b: k & 255, pixels }))
    .filter((e) => e.pixels >= 3);
  return { ids, groups: out.map(({ key, ...row }, i) => ({ ...row, id: i + 1 })), touch };
}

function parse(bytes) {
  need(
    bytes.length >= 40 &&
      bytes.toString("ascii", 0, 4) === "glTF" &&
      bytes.readUInt32LE(4) === 2 &&
      bytes.readUInt32LE(8) === bytes.length,
  );
  const end = 20 + bytes.readUInt32LE(12);
  need(
    end < bytes.length - 8 &&
      bytes.toString("ascii", 16, 20) === "JSON" &&
      bytes.toString("ascii", end + 4, end + 8) === "BIN\0",
  );
  const doc = JSON.parse(bytes.toString("utf8", 20, end));
  const data = bytes.subarray(end + 8);
  need(
    doc.nodes.length === 1 &&
      doc.meshes.length === 1 &&
      doc.meshes[0].primitives.length === 1 &&
      doc.scenes.length === 1 &&
      doc.buffers.length === 1 &&
      !doc.buffers[0].uri,
  );
  need(
    !doc.animations &&
      !doc.skins &&
      !doc.extensionsRequired &&
      doc.nodes[0].mesh === 0 &&
      !doc.nodes[0].children,
  );
  const m = doc.meshes[0].primitives[0];
  need((m.mode ?? 4) === 4);
  function read(i, tag, n) {
    const a = doc.accessors[i],
      v = doc.bufferViews[a.bufferView];
    need(
      (a.componentType === tag || (tag === 5125 && a.componentType === 5123)) &&
        v.buffer === 0 &&
        !v.byteStride &&
        !a.sparse,
    );
    const start = (v.byteOffset ?? 0) + (a.byteOffset || 0);
    const Type = tag === 5126 ? Float32Array : a.componentType === 5123 ? Uint16Array : Uint32Array;
    need(
      start >= 0 &&
        start + n * a.count * Type.BYTES_PER_ELEMENT <= data.length &&
        (data.byteOffset + start) % Type.BYTES_PER_ELEMENT === 0,
    );
    return new Type(data.buffer, data.byteOffset + start, a.count * n);
  }
  const xyz = read(m.attributes.POSITION, 5126, 3),
    uv = read(m.attributes.TEXCOORD_0, 5126, 2),
    tri = read(m.indices, 5125, 1);
  need(3 * uv.length === 2 * xyz.length && tri.length % 3 === 0);
  return { doc, data, m, xyz, uv, tri };
}

export function splitSurface(bytes, bounds, assignment, width, height) {
  const { doc, data, m, xyz, uv, tri } = parse(bytes);
  const { ids, groups, touch } = assignment;
  const [left, top, right, bottom] = bounds;
  need(ids.length === width * height && right > left && bottom > top);
  const chart = doc.materials?.[m.material]?.extras;
  need(chart && Number.isFinite(chart.frontEnd));
  const front = chart?.frontEnd ?? 0.5,
    wall = chart?.wall?.start_v ?? 1;
  const faces = new Uint8Array(tri.length / 3),
    counts = new Uint32Array(groups.length + 1);
  const span = right - left,
    dx = (right + left) * 0.5,
    dy = (bottom + top) * 0.5;
  for (let i = 0; i < tri.length; i += 3) {
    const a = tri[i],
      b = tri[i + 1],
      c = tri[i + 2];
    need(a * 3 < xyz.length && b * 3 < xyz.length && c * 3 < xyz.length);
    let slot = 0;
    if (
      Math.max(uv[a * 2], uv[b * 2], uv[c * 2]) <= front &&
      Math.max(uv[2 * a + 1], uv[2 * b + 1], uv[2 * c + 1]) <= wall
    ) {
      const x = Math.floor(dx + (xyz[3 * a] + xyz[3 * b] + xyz[3 * c]) * (span / 3));
      const y = Math.floor(dy - (xyz[3 * a + 1] + xyz[3 * b + 1] + xyz[3 * c + 1]) * (span / 3));
      const area =
        (xyz[3 * b] - xyz[3 * a]) * (xyz[3 * c + 1] - xyz[3 * a + 1]) -
        (xyz[3 * c] - xyz[3 * a]) * (xyz[3 * b + 1] - xyz[3 * a + 1]);
      if (x >= 0 && y >= 0 && x < width && y < height && area > 0) slot = ids[x + width * y];
    }
    faces[i / 3] = slot;
    counts[slot] += 3;
  }
  // Keep the complete vertex buffer and every triangle. Only index order
  // changes. The source GLB and its hash remain the reference for the build.
  const stride = new Uint32Array(counts.length);
  let count = 0;
  for (let i = 0; i < counts.length; i++) {
    stride[i] = count;
    count += counts[i];
  }
  const next = stride.slice(),
    sorted = new tri.constructor(tri.length);
  for (let k = 0; k < faces.length; k++) {
    const i = faces[k],
      j = next[i];
    sorted[j] = tri[3 * k];
    sorted[j + 1] = tri[3 * k + 1];
    sorted[j + 2] = tri[3 * k + 2];
    next[i] += 3;
  }
  const dst = Buffer.from(data),
    accessor = doc.accessors[m.indices],
    view = doc.bufferViews[accessor.bufferView];
  need(view.byteLength === tri.byteLength && !accessor.byteOffset && m.indices === doc.accessors.length - 1);
  Buffer.from(sorted.buffer).copy(dst, view.byteOffset ?? 0);
  const node = doc.nodes[0];
  doc.nodes = [];
  doc.meshes = [];
  doc.scenes[0].nodes = [];
  doc.accessors.pop();
  const visible = new Set();
  for (let slot = 0; slot < counts.length; slot++) {
    if (!counts[slot]) continue;
    const name = slot ? "Region_" + String(slot).padStart(2, "0") : "Unresolved";
    const index = doc.accessors.length,
      mesh = doc.meshes.length;
    doc.accessors.push({
      bufferView: accessor.bufferView,
      byteOffset: stride[slot] * tri.BYTES_PER_ELEMENT,
      count: counts[slot],
      type: "SCALAR",
      componentType: accessor.componentType,
    });
    doc.scenes[0].nodes.push(mesh);
    doc.nodes.push({ ...node, name, mesh });
    doc.meshes.push({ name, primitives: [{ ...m, indices: index }] });
    if (slot) visible.add(slot);
  }
  const json = Buffer.from(JSON.stringify(doc));
  const pad = (4 - (json.length % 4)) % 4;
  const header = Buffer.from(bytes.subarray(0, 20));
  header.writeUInt32LE(json.length + pad, 12);
  header.writeUInt32LE(28 + json.length + pad + dst.length, 8);
  const raw = Buffer.concat([
    header,
    json,
    Buffer.alloc(pad, 32),
    bytes.subarray(20 + bytes.readUInt32LE(12), 28 + bytes.readUInt32LE(12)),
    dst,
  ]);
  return {
    raw,
    unresolved: counts[0] / 3,
    groups: groups.filter((g) => visible.has(g.id)).map((g) => ({ ...g, triangles: counts[g.id] / 3 })),
    touch: touch.filter((e) => visible.has(e.a) && visible.has(e.b)),
  };
}
