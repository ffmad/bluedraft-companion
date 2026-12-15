// A small, disposable index for a user-requested detail search. The primary
// descriptor and the evidence on both sides of a lesson stay full precision.
// Only shortlisted *library* crops are quantized, never an input photo.
export const detailRevision = "guided-v1.i8";
const maxRegions = 5;
const rectSize = 8;
const grid = 65535;
export function packRegions(regions, dimensions) {
  if (!Array.isArray(regions) || regions.length > maxRegions) throw Error("Invalid region list");
  const stride = rectSize + dimensions;
  const bytes = Buffer.alloc(regions.length * stride);
  for (const [i, { vector, box }] of regions.entries()) {
    if (
      vector.length !== dimensions ||
      box.length !== 4 ||
      !box.every((x) => Number.isFinite(x) && x >= 0 && x <= 1) ||
      box[2] < 1 / grid ||
      box[3] < 1 / grid ||
      box[0] + box[2] > 1.00001 ||
      box[1] + box[3] > 1.00001
    )
      throw Error("Invalid region dimensions");
    const base = i * stride;
    for (let j = 0; j < 4; j++) bytes.writeUInt16LE(Math.round(box[j] * grid), base + 2 * j);
    let peak = 0;
    for (const x of vector) peak = Math.max(peak, Math.abs(x));
    if (!Number.isFinite(peak) || !peak) throw Error("Empty region");
    for (let j = 0; j < dimensions; j++)
      bytes.writeInt8(Math.round((vector[j] / peak) * 127), base + rectSize + j);
  }
  return bytes;
}

export function unpackRegions(raw, dimensions) {
  const stride = rectSize + dimensions;
  if (!(raw instanceof Uint8Array) || raw.length % stride || raw.length > maxRegions * stride) return null;
  const bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  const records = [];
  for (let base = 0; base < bytes.length; base += stride) {
    const box = [0, 2, 4, 6].map((o) => bytes.readUInt16LE(base + o) / grid);
    if (!box[2] || !box[3] || box[0] + box[2] > 1.00003 || box[1] + box[3] > 1.00003) return null;
    // Renormalizing after quantization removes the need to store a scale.
    const vector = new Float32Array(dimensions);
    let norm = 0;
    for (let j = 0; j < dimensions; j++) {
      const n = bytes.readInt8(base + rectSize + j);
      norm += n * n;
      vector[j] = n;
    }
    if (!norm) return null;
    const scale = 1 / Math.sqrt(norm);
    for (let j = 0; j < dimensions; j++) vector[j] *= scale;
    records.push({ box, vector });
  }
  return records;
}
