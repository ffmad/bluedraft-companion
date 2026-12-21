// Preserve the model, existing animation channels and binary payload. A
// downloaded copy gets one new glTF clip on the native Bluedraft pivot.
// Nothing is written back to the asset, registry, project or memory.
import { previewValues, previewDuration } from "../packages/simulation/naturalMotion.ts";

function requireRig(ok) {
  if (!ok) throw Object.assign(Error("Open a native animated Bluedraft model."), { status: 409 });
}
const near = (v, w) =>
  Array.isArray(v) && v.length === w.length && v.every((x, i) => Number.isFinite(x) && Math.abs(x - w[i]) < 1e-6);
const JSON_CHUNK = 0x4e4f534a,
  BIN_CHUNK = 0x004e4942;
export function readNativeRig(bytes, blueprint, mechanism) {
  if (
    bytes.length < 32 ||
    bytes.readUInt32LE(0) !== 0x46546c67 ||
    bytes.readUInt32LE(4) !== 2 ||
    bytes.readUInt32LE(8) !== bytes.length ||
    bytes.readUInt32LE(16) !== JSON_CHUNK
  )
    return null;
  const end = 20 + bytes.readUInt32LE(12);
  if (end > 16 * 1024 * 1024 || end % 4 || end + 8 > bytes.length || bytes.readUInt32LE(end + 4) !== BIN_CHUNK)
    return null;
  const length = bytes.readUInt32LE(end);
  if (end + 8 + length !== bytes.length || length % 4) return null;
  const g = JSON.parse(bytes.toString("utf8", 20, end));
  if (
    g.asset?.version !== "2.0" ||
    !Array.isArray(g.nodes) ||
    !Array.isArray(g.animations) ||
    !Array.isArray(g.accessors) ||
    !Array.isArray(g.bufferViews) ||
    !Array.isArray(g.buffers) ||
    g.buffers.length !== 1 ||
    g.buffers[0].uri ||
    !Number.isSafeInteger(g.buffers[0].byteLength) ||
    Math.ceil(g.buffers[0].byteLength / 4) * 4 !== length ||
    g.images?.some((i) => i.uri)
  )
    return null;
  const j = blueprint.joints[0],
    name = "pivot_" + j.id;
  const idx = g.nodes.findIndex((n) => n.name === name);
  if (idx < 0 || g.nodes.some((n, i) => n.name === name && i !== idx)) return null;
  const pivot = g.nodes[idx],
    scale = mechanism.mm / 1000;
  const clip = g.animations.find((c) => c.name === "joint_" + j.id);
  const path = mechanism.domain === "swing" ? "rotation" : "translation";
  if (
    !clip ||
    !g.scenes?.[g.scene ?? 0]?.nodes?.includes(idx) ||
    clip.channels?.length !== 1 ||
    clip.channels[0].target?.node !== idx ||
    clip.channels[0].target?.path !== path ||
    !pivot.children?.length ||
    pivot.matrix ||
    pivot.scale ||
    !near(pivot.rotation, [0, 0, 0, 1]) ||
    !near(
      pivot.translation,
      j.pivot.map((x) => x * scale),
    ) ||
    !j.part_ids.every((id) => pivot.children.some((k) => g.nodes[k]?.name === id))
  )
    return null;
  return { g, payload: bytes.subarray(end + 8), target: { node: idx, path }, j, scale };
}
function chunk(bytes, kind) {
  const header = Buffer.alloc(8);
  const pad = Buffer.alloc((4 - (bytes.length % 4)) % 4, kind === JSON_CHUNK ? 32 : 0);
  header.writeUInt32LE(bytes.length + pad.length, 0);
  header.writeUInt32LE(kind, 4);
  return [header, bytes, pad];
}
export function animatedMotionCopy(rig, reading, example) {
  requireRig(rig);
  const { g, payload, target, j, scale } = rig;
  const { mechanism: m, params } = reading;
  const duration = previewDuration(m, params, example.correction);
  const hz = 120;
  const times = Array.from({ length: 1 + Math.round(duration * hz) }, (_, i) => i / hz);
  const values = previewValues(m, params, example, times);
  const chunks = [payload];
  let offset = payload.length;
  function append(data, type, extra = {}) {
    const b = Buffer.alloc(4 * data.length);
    data.forEach((x, i) => {
      requireRig(Number.isFinite(x));
      b.writeFloatLE(x, 4 * i);
    });
    const bufferView = g.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: b.length }) - 1;
    offset += b.length;
    chunks.push(b);
    return g.accessors.push({ bufferView, componentType: 5126, count: times.length, type, ...extra }) - 1;
  }
  const input = append(times, "SCALAR", { min: [0], max: [Math.fround(duration)] });
  const rotation = target.path === "rotation";
  const axis = j.axis.map((x) => x / Math.hypot(...j.axis));
  const output = append(
    values.flatMap((value) => {
      requireRig(value >= Math.min(...j.range) - 1e-6 && value <= Math.max(...j.range) + 1e-6);
      if (!rotation) return j.pivot.map((x, i) => (x + value * axis[i]) * scale);
      const angle = (value * Math.PI) / 360;
      return [...axis.map((x) => x * Math.sin(angle)), Math.cos(angle)];
    }),
    rotation ? "VEC4" : "VEC3",
  );
  g.buffers[0].byteLength = offset;
  const label = rotation ? "Free swing" : "Free slide";
  let name = label,
    index = 1;
  const names = new Set(g.animations.map((a) => a.name));
  while (names.has(name)) name = label + " " + ++index;
  g.animations.unshift({
    name,
    samplers: [{ input, output, interpolation: "LINEAR" }],
    channels: [{ sampler: 0, target }],
  });
  const header = Buffer.alloc(12);
  header.write("glTF");
  header.writeUInt32LE(2, 4);
  const list = [
    header,
    ...chunk(Buffer.from(JSON.stringify(g)), JSON_CHUNK),
    ...chunk(Buffer.concat(chunks), BIN_CHUNK),
  ];
  header.writeUInt32LE(
    list.reduce((n, b) => n + b.length, 0),
    8,
  );
  return Buffer.concat(list);
}
