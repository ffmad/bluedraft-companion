// Two small sketches help spot re-exports of a photograph.
// A feature vector alone can move substantially after a phone re-encodes a
// JPEG. Compare relative intensities over the *same* field of view instead.
// This is only used to withhold a second vote, never to establish identity.
const length = 256;
const v1 = 1;
const v2 = 2;
const stride = 24;
const printBytes = length + 6;

// Legacy v1 projection indices (preserved verbatim for existing v1 DB prints).
const indices = new Uint16Array(length * 128);
let state = 19836633;
for (let i = 0; i < indices.length; i++) {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  indices[i] = 3 * ((state >>> 8) % (stride * stride)) + ((i >> 7) % 3);
}

// v2 (262 B) mirror-paired fine-detail projection tables.
// Header (14 B): version(1) + signed int16 logAspect(2) + 8x8 hash(8) + sdY(1) + global Cb,Cr(2).
// Payload (248 B): two 124-byte halves (direct & horizontally mirrored), each split into:
//   - 44 B clipping-aware standardized 24x24 luminance differences
//   - 48 B soft-clamped 24x24 4-neighbor Laplacian fine-detail stencils (thin detail / rim sensitivity)
//   - 20 B soft-clamped 24x24 central gradient stencils
//   - 12 B exposure-invariant chromaticity (Cb, Cr) stencils
const v2Header = 14;
const v2Half = 124;
const nY = 44;
const nL = 48;
const nG = 20;
const nC = 12;

const rev8 = new Uint8Array(256);
const pop8 = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let r = 0;
  let c = 0;
  let x = i;
  for (let b = 0; b < 8; b++) if (i & (1 << b)) r |= 1 << (7 - b);
  while (x) {
    c += x & 1;
    x >>>= 1;
  }
  rev8[i] = r;
  pop8[i] = c;
}

let v2State = 918273645;
const nextRnd = () => (v2State = (Math.imul(v2State, 1664525) + 1013904223) >>> 0) >>> 8;
const yPairs = Array.from({ length: nY }, () =>
  Array.from({ length: 6 }, () => [
    nextRnd() % stride,
    nextRnd() % stride,
    nextRnd() % stride,
    nextRnd() % stride,
  ]),
);
const lStencils = Array.from({ length: nL }, () =>
  Array.from({ length: 3 }, () => [1 + (nextRnd() % (stride - 2)), 1 + (nextRnd() % (stride - 2))]),
);
const gStencils = Array.from({ length: nG }, () =>
  Array.from({ length: 4 }, () => [
    1 + (nextRnd() % (stride - 2)),
    1 + (nextRnd() % (stride - 2)),
    nextRnd() % 2,
  ]),
);
const cStencils = Array.from({ length: nC }, () =>
  Array.from({ length: 6 }, () => [nextRnd() % stride, nextRnd() % stride, nextRnd() % 2]),
);

function getInt16BE(u, off) {
  const v = (u[off] << 8) | u[off + 1];
  return v & 0x8000 ? v - 0x10000 : v;
}

function clampByte(v) {
  return 128 + Math.max(-127, Math.min(127, Math.round(v)));
}

/** Legacy v1 262-byte print generator (preserved for backward compatibility and tests). */
export function legacyPhotoPrint(pixels, width, height) {
  if (pixels?.length !== 96 * 96 * 3 || !(width > 0 && height > 0)) return null;
  const cells = new Uint8Array(stride * stride * 3);
  for (let y = 0; y < stride; y++)
    for (let x = 0; x < stride; x++)
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let j = 0; j < 4; j++)
          for (let i = 0; i < 4; i++) sum += pixels[((y * 4 + j) * 96 + x * 4 + i) * 3 + c];
        cells[3 * (stride * y + x) + c] = Math.round(sum / 16);
      }
  const result = new Uint8Array(printBytes);
  result[0] = v1;
  new DataView(result.buffer).setInt16(1, Math.round(1024 * Math.log2(width / height)));
  for (let c = 0; c < 3; c++) {
    let sum = 0;
    for (let i = c; i < cells.length; i += 3) sum += cells[i];
    result[3 + c] = Math.round(sum / (stride * stride));
  }
  let energy = 0;
  for (let i = 0, j = 0; i < length; i++) {
    let delta = 0;
    const end = j + 128;
    while (j < end) delta += cells[indices[j++]] - cells[indices[j++]];
    const sample = Math.max(-127, Math.min(127, Math.round(delta / 24)));
    result[6 + i] = 128 + sample;
    energy += sample * sample;
  }
  return energy > length * 4 ? result : null;
}

/**
 * Detail-sensitive print for reflections and changed exposure.
 * Tolerates resize/recompression, moderate affine exposure shifts, and horizontal mirror flips
 * while remaining sensitive to thin local details, color changes, and 3D viewpoint shifts.
 */
function detailPrint(pixels, width, height) {
  if (pixels?.length !== 96 * 96 * 3 || !(width > 0 && height > 0)) return null;
  const Y = new Float32Array(stride * stride);
  const Cb = new Float32Array(stride * stride);
  const Cr = new Float32Array(stride * stride);

  for (let y = 0; y < stride; y++) {
    for (let x = 0; x < stride; x++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (let j = 0; j < 4; j++) {
        const row = (y * 4 + j) * 96;
        for (let i = 0; i < 4; i++) {
          const p = (row + x * 4 + i) * 3;
          sr += pixels[p];
          sg += pixels[p + 1];
          sb += pixels[p + 2];
        }
      }
      const r = sr / 16;
      const g = sg / 16;
      const b = sb / 16;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const denom = Math.max(24, lum);
      const idx = y * stride + x;
      Y[idx] = lum;
      Cb[idx] = (b - lum) / denom;
      Cr[idx] = (r - lum) / denom;
    }
  }

  // Clipping-aware mean & spread over unclipped highlights (Y < 244)
  let sum = 0;
  let unclipped = 0;
  for (let i = 0; i < Y.length; i++) {
    if (Y[i] < 244) {
      sum += Y[i];
      unclipped++;
    }
  }
  const useAll = unclipped < 128;
  const denomN = useAll ? Y.length : unclipped;
  if (useAll) {
    sum = 0;
    for (let i = 0; i < Y.length; i++) sum += Y[i];
  }
  const meanY = sum / denomN;
  let varSum = 0;
  for (let i = 0; i < Y.length; i++) {
    if (useAll || Y[i] < 244) {
      const d = Y[i] - meanY;
      varSum += d * d;
    }
  }
  const sdY = Math.sqrt(varSum / denomN);
  // No useful visual fingerprint on a featureless field.
  if (!Number.isFinite(sdY) || sdY < 4) return null;

  const invSd = 1 / sdY;
  const squash = (g) => {
    const s = g * invSd * 45;
    return s / (Math.abs(s) + 8);
  };

  const buildFine = (lumGrid) => {
    const dx = new Float32Array(stride * stride);
    const dy = new Float32Array(stride * stride);
    const lap = new Float32Array(stride * stride);
    for (let y = 1; y < stride - 1; y++) {
      for (let x = 1; x < stride - 1; x++) {
        const i = y * stride + x;
        dx[i] = squash(lumGrid[i + 1] - lumGrid[i - 1]);
        dy[i] = squash(lumGrid[i + stride] - lumGrid[i - stride]);
        lap[i] = squash(
          4 * lumGrid[i] - lumGrid[i - 1] - lumGrid[i + 1] - lumGrid[i - stride] - lumGrid[i + stride],
        );
      }
    }
    return { dx, dy, lap };
  };

  // Build exact horizontally mirrored grids so Half 1 of A matches Half 0 of mirror(A) bit-for-bit.
  const Ym = new Float32Array(stride * stride);
  const Cbm = new Float32Array(stride * stride);
  const Crm = new Float32Array(stride * stride);
  for (let y = 0; y < stride; y++) {
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      const im = y * stride + (stride - 1 - x);
      Ym[i] = Y[im];
      Cbm[i] = Cb[im];
      Crm[i] = Cr[im];
    }
  }
  const fine0 = buildFine(Y);
  const fine1 = buildFine(Ym);

  const result = new Uint8Array(printBytes);
  const dv = new DataView(result.buffer);
  result[0] = v2;
  dv.setInt16(1, Math.max(-32000, Math.min(32000, Math.round(1024 * Math.log2(width / height)))), false);

  // 8-byte 8x8 luminance sign hash (mirror computed at compare time via rev8[] -> 0 extra bytes)
  for (let gy = 0; gy < 8; gy++) {
    let rowBits = 0;
    for (let gx = 0; gx < 8; gx++) {
      let s = 0;
      for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) s += Y[(gy * 3 + j) * stride + (gx * 3 + i)];
      if (s / 9 >= meanY) rowBits |= 1 << gx;
    }
    result[3 + gy] = rowBits;
  }

  let mCb = 0;
  let mCr = 0;
  for (let i = 0; i < Cb.length; i++) {
    mCb += Cb[i];
    mCr += Cr[i];
  }
  result[11] = Math.min(255, Math.round(sdY));
  result[12] = clampByte((mCb / Cb.length) * 120);
  result[13] = clampByte((mCr / Cr.length) * 120);

  const fillHalf = (offset, lumGrid, fine, cbGrid, crGrid) => {
    let p = offset;
    for (let k = 0; k < nY; k++) {
      let s = 0;
      for (const [x1, y1, x2, y2] of yPairs[k])
        s += (lumGrid[y1 * stride + x1] - lumGrid[y2 * stride + x2]) * invSd;
      result[p++] = clampByte(s * 16);
    }
    for (let k = 0; k < nL; k++) {
      let s = 0;
      for (const [x, y] of lStencils[k]) s += fine.lap[y * stride + x];
      result[p++] = clampByte(s * 48);
    }
    for (let k = 0; k < nG; k++) {
      let s = 0;
      for (const [x, y, axis] of gStencils[k]) s += (axis === 0 ? fine.dx : fine.dy)[y * stride + x];
      result[p++] = clampByte(s * 38);
    }
    for (let k = 0; k < nC; k++) {
      let s = 0;
      for (const [x, y, ch] of cStencils[k]) s += (ch === 0 ? cbGrid : crGrid)[y * stride + x];
      result[p++] = clampByte(s * 24);
    }
  };

  fillHalf(v2Header, Y, fine0, Cb, Cr);
  fillHalf(v2Header + v2Half, Ym, fine1, Cbm, Crm);
  return result;
}

function appearsCopiedV1(a, b) {
  if (Math.abs((a[1] - b[1]) * 256 + a[2] - b[2]) > 12) return false;
  for (let c = 3; c < 6; c++) if (Math.abs(a[c] - b[c]) > 4) return false;
  // Conservative RMS tolerance of 1.6 quantization steps. Always report
  // this as a possible copy, distinct from digest or raster equality.
  const budget = length * 1.6 ** 2;
  let sum = 0;
  for (let i = 6; i < printBytes; i++) {
    const d = a[i] - b[i];
    sum += d * d;
    if (sum > budget) return false;
  }
  return true;
}

function scoreV2Orientation(a, b, mirror) {
  const oa0 = v2Header;
  const oa1 = v2Header + v2Half;
  const ob0 = mirror ? oa1 : oa0;
  const ob1 = mirror ? oa0 : oa1;

  // 1. Exposure-invariant local chroma check (fast early reject on recolored copies)
  const cOff = nY + nL + nG;
  let cSum = 0;
  for (let i = 0; i < nC; i++) {
    cSum += Math.abs(a[oa0 + cOff + i] - b[ob0 + cOff + i]);
    cSum += Math.abs(a[oa1 + cOff + i] - b[ob1 + cOff + i]);
  }
  if (cSum > 14 * 2 * nC) return false;

  // 2. Standardized 24x24 luminance correlation >= 0.980
  let yNum = 0;
  let yDa = 0;
  let yDb = 0;
  for (let i = 0; i < nY; i++) {
    const a0 = a[oa0 + i] - 128;
    const b0 = b[ob0 + i] - 128;
    const a1 = a[oa1 + i] - 128;
    const b1 = b[ob1 + i] - 128;
    yNum += a0 * b0 + a1 * b1;
    yDa += a0 * a0 + a1 * a1;
    yDb += b0 * b0 + b1 * b1;
  }
  if (yDa <= 1 || yDb <= 1 || yNum <= 0 || yNum * yNum < 0.98 * 0.98 * yDa * yDb) return false;

  // 3. Soft-clamped 24x24 Laplacian fine-detail correlation >= 0.960
  let lNum = 0;
  let lDa = 0;
  let lDb = 0;
  for (let i = 0; i < nL; i++) {
    const a0 = a[oa0 + nY + i] - 128;
    const b0 = b[ob0 + nY + i] - 128;
    const a1 = a[oa1 + nY + i] - 128;
    const b1 = b[ob1 + nY + i] - 128;
    lNum += a0 * b0 + a1 * b1;
    lDa += a0 * a0 + a1 * a1;
    lDb += b0 * b0 + b1 * b1;
  }
  if (lDa <= 1 || lDb <= 1 || lNum <= 0 || lNum * lNum < 0.96 * 0.96 * lDa * lDb) return false;

  // 4. Soft-clamped 24x24 central gradient correlation >= 0.960
  let gNum = 0;
  let gDa = 0;
  let gDb = 0;
  const gOff = nY + nL;
  for (let i = 0; i < nG; i++) {
    const a0 = a[oa0 + gOff + i] - 128;
    const b0 = b[ob0 + gOff + i] - 128;
    const a1 = a[oa1 + gOff + i] - 128;
    const b1 = b[ob1 + gOff + i] - 128;
    gNum += a0 * b0 + a1 * b1;
    gDa += a0 * a0 + a1 * a1;
    gDb += b0 * b0 + b1 * b1;
  }
  if (gDa <= 1 || gDb <= 1 || gNum <= 0 || gNum * gNum < 0.96 * 0.96 * gDa * gDb) return false;
  return true;
}

function appearsCopiedV2(a, b) {
  // Screen for aspect changes before comparing the two orientations.
  if (Math.abs(getInt16BE(a, 1) - getInt16BE(b, 1)) > 45) return false;
  // Screen for significant changes in chromaticity.
  if (Math.abs(a[12] - b[12]) > 14 || Math.abs(a[13] - b[13]) > 14) return false;
  // Cheap 64-bit direct & mirrored prefilter (mirror via rev8[] lookup table -> 0 extra bytes)
  let hd = 0;
  let hm = 0;
  for (let i = 0; i < 8; i++) {
    const ai = a[3 + i];
    const bi = b[3 + i];
    hd += pop8[ai ^ bi];
    hm += pop8[ai ^ rev8[bi]];
  }
  if (hd > 14 && hm > 14) return false;
  if (hd <= 14 && scoreV2Orientation(a, b, false)) return true;
  if (hm <= 14 && scoreV2Orientation(a, b, true)) return true;
  return false;
}

// Keeping the original low-frequency print both preserves heavily compressed
// matches and lets new queries compare against lessons saved before v2.
// No example needs to be rebuilt from a lossy thumbnail.
export function photoPrint(pixels, width, height) {
  const coarse = legacyPhotoPrint(pixels, width, height);
  const detail = detailPrint(pixels, width, height);
  if (!coarse && !detail) return null;
  const out = new Uint8Array(2 * printBytes);
  if (coarse) out.set(coarse);
  if (detail) out.set(detail, printBytes);
  return out;
}

export const oldPhotoPrint = (data) => data?.length === printBytes && data[0] === v1;
const isPair = (data) => data?.length === printBytes * 2;
export function validParentPrint(encoded) {
  if (
    typeof encoded !== "string" ||
    (encoded.length !== 4 * Math.ceil(printBytes / 3) &&
      encoded.length !== 4 * Math.ceil((2 * printBytes) / 3))
  )
    return false;
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded) return false;
  if (oldPhotoPrint(bytes)) return true;
  return (
    isPair(bytes) &&
    [0, v1].includes(bytes[0]) &&
    [0, v2].includes(bytes[printBytes]) &&
    (bytes[0] === v1 || bytes[printBytes] === v2)
  );
}

export function appearsCopied(a, b) {
  if (!a || !b) return false;
  if (
    a[0] === v1 &&
    b[0] === v1 &&
    (oldPhotoPrint(a) || isPair(a)) &&
    (oldPhotoPrint(b) || isPair(b)) &&
    appearsCopiedV1(a, b)
  )
    return true;
  return (
    isPair(a) &&
    isPair(b) &&
    a[printBytes] === v2 &&
    b[printBytes] === v2 &&
    appearsCopiedV2(a.subarray(printBytes), b.subarray(printBytes))
  );
}
