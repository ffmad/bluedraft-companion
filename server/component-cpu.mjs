// Standalone, dependency-free CPU visual descriptor for BlueDraft's
// project-local component learner (component-fit.mjs / component-boundary.mjs).
//
// Input:  original packed RGB8 Uint8Array (length === width * height * 3)
// Output: { width, height, vectors: Float32Array } with aspect-preserving grid
//         <= 40x40 (<= 48x48 contract), uniform patch centers, 384 finite
//         nonzero channels per patch, zero external deps or pretrained weights.

export const channels = 384;

const MAX_SIDE = 40;
const SUB_SCALE = 4;
const SAL_WEIGHT = 1.2;
const RBF_IMG = [-0.4, -0.2, 0.0, 0.2, 0.4];
const RBF_SAL = [-1.5, -0.75, 0.0, 0.75, 1.5];
const FEATURE_BLOCKS = [
  [0, 30], // [A] Opponent color, global z-score & multi-scale center-surround
  [30, 55], // [B] Fine + pooled 8-bin HOG, gradients & structure tensor
  [55, 91], // [C] Multi-side MBD, global color-affinity compactness & border contrast
  [91, 165], // [D] Image & saliency-centered spatial RBF + Fourier basis
  [165, 245], // [E] Two-ring 8-offset directional appearance/barrier context
  [245, 384], // [F] Explicit saliency-gated & spatial-appearance bilinear interactions
];

function gridDims(width, height) {
  const maxSide = Math.min(MAX_SIDE, Math.max(width, height));
  if (width >= height) {
    return [maxSide, Math.max(1, Math.min(maxSide, Math.round((maxSide * height) / width)))];
  }
  return [Math.max(1, Math.min(maxSide, Math.round((maxSide * width) / height))), maxSide];
}

// Separable clamped O(N) box blur on a 2D patch grid.
function boxBlur(src, w, h, r, tmp, dst) {
  if (r <= 0 || (w <= 1 && h <= 1)) {
    dst.set(src);
    return;
  }
  const inv = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let s = (r + 1) * src[row];
    for (let k = 1; k <= r; k++) s += src[row + Math.min(w - 1, k)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = s * inv;
      s += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = (r + 1) * tmp[x];
    for (let k = 1; k <= r; k++) s += tmp[Math.min(h - 1, k) * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = s * inv;
      s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
}

// Fast 3-pass raster Minimum Barrier Distance (Zhang et al., ICCV 2015) from
// selected image borders (bitmask: 1=top, 2=bottom, 4=left, 8=right).
function computeMBD(c0, c1, c2, w, h, sideMask) {
  const m = w * h;
  const lo0 = new Float32Array(m);
  const hi0 = new Float32Array(m);
  const lo1 = new Float32Array(m);
  const hi1 = new Float32Array(m);
  const lo2 = new Float32Array(m);
  const hi2 = new Float32Array(m);
  const dist = new Float32Array(m);
  dist.fill(1e6);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const isSeed =
        ((sideMask & 1) !== 0 && y === 0) ||
        ((sideMask & 2) !== 0 && y === h - 1) ||
        ((sideMask & 4) !== 0 && x === 0) ||
        ((sideMask & 8) !== 0 && x === w - 1);
      lo0[i] = hi0[i] = c0[i];
      lo1[i] = hi1[i] = c1[i];
      lo2[i] = hi2[i] = c2[i];
      if (isSeed) dist[i] = 0;
    }
  }

  const relax = (i, j) => {
    const nlo0 = lo0[j] < c0[i] ? lo0[j] : c0[i];
    const nhi0 = hi0[j] > c0[i] ? hi0[j] : c0[i];
    const nlo1 = lo1[j] < c1[i] ? lo1[j] : c1[i];
    const nhi1 = hi1[j] > c1[i] ? hi1[j] : c1[i];
    const nlo2 = lo2[j] < c2[i] ? lo2[j] : c2[i];
    const nhi2 = hi2[j] > c2[i] ? hi2[j] : c2[i];
    const d = nhi0 - nlo0 + 0.85 * (nhi1 - nlo1) + 0.85 * (nhi2 - nlo2);
    if (d < dist[i]) {
      dist[i] = d;
      lo0[i] = nlo0;
      hi0[i] = nhi0;
      lo1[i] = nlo1;
      hi1[i] = nhi1;
      lo2[i] = nlo2;
      hi2[i] = nhi2;
    }
  };

  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) {
      const r = y * w;
      for (let x = 0; x < w; x++) {
        const i = r + x;
        if (x > 0) relax(i, i - 1);
        if (y > 0) relax(i, i - w);
      }
    }
    for (let y = h - 1; y >= 0; y--) {
      const r = y * w;
      for (let x = w - 1; x >= 0; x--) {
        const i = r + x;
        if (x + 1 < w) relax(i, i + 1);
        if (y + 1 < h) relax(i, i + w);
      }
    }
  }
  return dist;
}

function normalizePercentile95(arr, m) {
  const cp = Float32Array.from(arr);
  cp.sort();
  const p95 = Math.max(0.05, cp[Math.min(m - 1, Math.floor(m * 0.95))]);
  const out = new Float32Array(m);
  for (let i = 0; i < m; i++) out[i] = Math.min(2.0, arr[i] / p95);
  return out;
}

// Smooth Gaussian color-affinity summary over a ~12x12 reference grid:
// measures spatial compactness of each patch's color, border-color likelihood,
// and non-local MBD / gradient transfer to matching colors elsewhere in the frame.
function colorAffinityGlobal(L, A, B, mAll, mNoBot, G, w, h) {
  const m = w * h;
  const sx = Math.max(1, Math.floor(w / 12));
  const sy = Math.max(1, Math.floor(h / 12));
  const refI = [];
  const refX = [];
  const refY = [];
  const refBdr = [];
  for (let y = sy >> 1; y < h; y += sy) {
    for (let x = sx >> 1; x < w; x += sx) {
      refI.push(y * w + x);
      refX.push((x + 0.5) / w);
      refY.push((y + 0.5) / h);
      refBdr.push(x <= 1 || x >= w - 2 || y <= 1 || y >= h - 2 ? 1 : 0);
    }
  }
  const nr = refI.length;
  const rL = new Float32Array(nr);
  const rA = new Float32Array(nr);
  const rB = new Float32Array(nr);
  const rM = new Float32Array(nr);
  const rMB = new Float32Array(nr);
  const rG = new Float32Array(nr);
  for (let k = 0; k < nr; k++) {
    const j = refI[k];
    rL[k] = L[j];
    rA[k] = A[j];
    rB[k] = B[j];
    rM[k] = mAll[j];
    rMB[k] = mNoBot[j];
    rG[k] = G[j];
  }

  const spread = new Float32Array(m);
  const bdrAff = new Float32Array(m);
  const colMBD = new Float32Array(m);
  const colNoBot = new Float32Array(m);
  const colEdge = new Float32Array(m);
  const inv2s = 1 / (2 * 0.14 * 0.14);

  for (let i = 0; i < m; i++) {
    const li = L[i];
    const ai = A[i];
    const bi = B[i];
    let wSum = 1e-5;
    let wx = 0;
    let wy = 0;
    let wx2 = 0;
    let wy2 = 0;
    let wb = 0;
    let wm = 0;
    let wmb = 0;
    let wg = 0;
    for (let k = 0; k < nr; k++) {
      const dL = li - rL[k];
      const dA = ai - rA[k];
      const dB = bi - rB[k];
      const d2 = dL * dL + 1.5 * dA * dA + 1.5 * dB * dB;
      if (d2 > 0.25) continue;
      const wt = Math.exp(-d2 * inv2s);
      wSum += wt;
      const rx = refX[k];
      const ry = refY[k];
      wx += wt * rx;
      wy += wt * ry;
      wx2 += wt * rx * rx;
      wy2 += wt * ry * ry;
      if (refBdr[k]) wb += wt;
      wm += wt * rM[k];
      wmb += wt * rMB[k];
      wg += wt * rG[k];
    }
    const inv = 1 / wSum;
    const mx = wx * inv;
    const my = wy * inv;
    const vr = Math.max(0, wx2 * inv - mx * mx + wy2 * inv - my * my);
    spread[i] = Math.exp(-vr * 8);
    bdrAff[i] = wb * inv;
    colMBD[i] = wm * inv;
    colNoBot[i] = wmb * inv;
    colEdge[i] = wg * inv;
  }
  return { spread, bdrAff, colMBD, colNoBot, colEdge };
}

export function cpuFeatures(rgb, width, height) {
  if (!(rgb instanceof Uint8Array)) {
    throw new TypeError("cpuFeatures expects rgb as a Uint8Array");
  }
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
    throw new RangeError("cpuFeatures expects positive integer width and height");
  }
  if (rgb.length !== width * height * 3) {
    throw new RangeError(`cpuFeatures expects rgb.length === ${width * height * 3}, got ${rgb.length}`);
  }

  const [gw, gh] = gridDims(width, height);
  const m = gw * gh;
  const maxDim = Math.max(gw, gh);
  const hw = gw * SUB_SCALE;
  const hh = gh * SUB_SCALE;
  const hm = hw * hh;

  // 1. Sub-patch opponent color pyramid (4x4 sub-cells per patch)
  const hL = new Float32Array(hm);
  const hA = new Float32Array(hm);
  const hB = new Float32Array(hm);
  if (width >= hw && height >= hh) {
    const hCnt = new Uint32Array(hm);
    const stepY = Math.max(1, Math.floor(height / (hh * 2)));
    const stepX = Math.max(1, Math.floor(width / (hw * 2)));
    for (let y = 0; y < height; y += stepY) {
      const gy2 = Math.min(hh - 1, Math.floor((y * hh) / height));
      const rowOff = y * width;
      const hRow = gy2 * hw;
      for (let x = 0; x < width; x += stepX) {
        const gx2 = Math.min(hw - 1, Math.floor((x * hw) / width));
        const o = (rowOff + x) * 3;
        const r = rgb[o] * (1 / 255);
        const g = rgb[o + 1] * (1 / 255);
        const b = rgb[o + 2] * (1 / 255);
        const hi = hRow + gx2;
        hL[hi] += 0.299 * r + 0.587 * g + 0.114 * b;
        hA[hi] += r - g;
        hB[hi] += 0.5 * (r + g) - b;
        hCnt[hi]++;
      }
    }
    for (let i = 0; i < hm; i++) {
      const c = hCnt[i];
      if (c > 0) {
        const inv = 1 / c;
        hL[i] *= inv;
        hA[i] *= inv;
        hB[i] *= inv;
      }
    }
  } else {
    // Small-input fallback: sample exact nearest pixel at each sub-cell center
    for (let hy = 0; hy < hh; hy++) {
      const sy = Math.min(height - 1, Math.floor(((hy + 0.5) * height) / hh));
      const rowOff = sy * width;
      const hRow = hy * hw;
      for (let hx = 0; hx < hw; hx++) {
        const sx = Math.min(width - 1, Math.floor(((hx + 0.5) * width) / hw));
        const o = (rowOff + sx) * 3;
        const r = rgb[o] * (1 / 255);
        const g = rgb[o + 1] * (1 / 255);
        const b = rgb[o + 2] * (1 / 255);
        const hi = hRow + hx;
        hL[hi] = 0.299 * r + 0.587 * g + 0.114 * b;
        hA[hi] = r - g;
        hB[hi] = 0.5 * (r + g) - b;
      }
    }
  }

  // 2. Patch-level opponent statistics, 8-bin HOG & structure tensor
  const pL = new Float32Array(m);
  const pA = new Float32Array(m);
  const pB = new Float32Array(m);
  const pStdL = new Float32Array(m);
  const pStdC = new Float32Array(m);
  const pSat = new Float32Array(m);
  const hog = new Float32Array(m * 8);
  const pGx = new Float32Array(m);
  const pGy = new Float32Array(m);
  const pGmag = new Float32Array(m);
  const pCoh = new Float32Array(m);
  const pLap = new Float32Array(m);
  const pHori = new Float32Array(m);
  const invN = 1 / (SUB_SCALE * SUB_SCALE);

  for (let py = 0; py < gh; py++) {
    for (let px = 0; px < gw; px++) {
      const pi = py * gw + px;
      let sL = 0;
      let sA = 0;
      let sB = 0;
      let sL2 = 0;
      let sC2 = 0;
      let gxx = 0;
      let gyy = 0;
      let gxy = 0;
      let sGx = 0;
      let sGy = 0;
      let sGm = 0;
      let sLap = 0;
      const hBase = pi * 8;
      for (let dy = 0; dy < SUB_SCALE; dy++) {
        const hy = py * SUB_SCALE + dy;
        const hyU = hy > 0 ? hy - 1 : 0;
        const hyD = hy + 1 < hh ? hy + 1 : hh - 1;
        const hRow = hy * hw;
        const hRowU = hyU * hw;
        const hRowD = hyD * hw;
        for (let dx = 0; dx < SUB_SCALE; dx++) {
          const hx = px * SUB_SCALE + dx;
          const hxL = hx > 0 ? hx - 1 : 0;
          const hxR = hx + 1 < hw ? hx + 1 : hw - 1;
          const hi = hRow + hx;
          const lv = hL[hi];
          const av = hA[hi];
          const bv = hB[hi];
          sL += lv;
          sA += av;
          sB += bv;
          sL2 += lv * lv;
          sC2 += av * av + bv * bv;
          const gx =
            0.5 * (hL[hRow + hxR] - hL[hRow + hxL]) +
            0.25 * (hA[hRow + hxR] - hA[hRow + hxL]) +
            0.25 * (hB[hRow + hxR] - hB[hRow + hxL]);
          const gy =
            0.5 * (hL[hRowD + hx] - hL[hRowU + hx]) +
            0.25 * (hA[hRowD + hx] - hA[hRowU + hx]) +
            0.25 * (hB[hRowD + hx] - hB[hRowU + hx]);
          const gm = Math.hypot(gx, gy);
          sGx += gx;
          sGy += gy;
          sGm += gm;
          gxx += gx * gx;
          gyy += gy * gy;
          gxy += gx * gy;
          sLap += Math.abs(4 * lv - hL[hRow + hxL] - hL[hRow + hxR] - hL[hRowU + hx] - hL[hRowD + hx]);
          if (gm > 1e-4) {
            let ang = Math.atan2(gy, gx);
            if (ang < 0) ang += Math.PI;
            const binF = (ang / Math.PI) * 8;
            const b0 = Math.floor(binF) & 7;
            const b1 = (b0 + 1) & 7;
            const f1 = binF - Math.floor(binF);
            hog[hBase + b0] += gm * (1 - f1);
            hog[hBase + b1] += gm * f1;
          }
        }
      }
      const mL = sL * invN;
      const mA = sA * invN;
      const mB = sB * invN;
      pL[pi] = mL;
      pA[pi] = mA;
      pB[pi] = mB;
      pStdL[pi] = Math.sqrt(Math.max(0, sL2 * invN - mL * mL));
      pStdC[pi] = Math.sqrt(Math.max(0, sC2 * invN - (mA * mA + mB * mB)));
      pSat[pi] = Math.hypot(mA, mB);
      pGx[pi] = sGx * invN;
      pGy[pi] = sGy * invN;
      pGmag[pi] = sGm * invN;
      pLap[pi] = sLap * invN;
      const tr = gxx + gyy + 1e-6;
      pCoh[pi] = Math.hypot(gxx - gyy, 2 * gxy) / tr;
      pHori[pi] = (gyy - gxx) / tr;
    }
  }

  // 3. Multi-scale box-blurred center-surround pyramid & pooled HOG
  const tmp = new Float32Array(m);
  const L1 = new Float32Array(m);
  const L3 = new Float32Array(m);
  const L7 = new Float32Array(m);
  const A1 = new Float32Array(m);
  const A3 = new Float32Array(m);
  const A7 = new Float32Array(m);
  const B1 = new Float32Array(m);
  const B3 = new Float32Array(m);
  const B7 = new Float32Array(m);
  const G1 = new Float32Array(m);
  const G3 = new Float32Array(m);
  const G7 = new Float32Array(m);
  const S3 = new Float32Array(m);
  const C3 = new Float32Array(m);
  const H3 = new Float32Array(m);
  const r1 = 1;
  const r2 = Math.max(2, Math.round(maxDim * 0.08));
  const r3 = Math.max(5, Math.round(maxDim * 0.18));

  boxBlur(pL, gw, gh, r1, tmp, L1);
  boxBlur(pL, gw, gh, r2, tmp, L3);
  boxBlur(pL, gw, gh, r3, tmp, L7);
  boxBlur(pA, gw, gh, r1, tmp, A1);
  boxBlur(pA, gw, gh, r2, tmp, A3);
  boxBlur(pA, gw, gh, r3, tmp, A7);
  boxBlur(pB, gw, gh, r1, tmp, B1);
  boxBlur(pB, gw, gh, r2, tmp, B3);
  boxBlur(pB, gw, gh, r3, tmp, B7);
  boxBlur(pGmag, gw, gh, r1, tmp, G1);
  boxBlur(pGmag, gw, gh, r2, tmp, G3);
  boxBlur(pGmag, gw, gh, r3, tmp, G7);
  boxBlur(pSat, gw, gh, r2, tmp, S3);
  boxBlur(pCoh, gw, gh, r2, tmp, C3);
  boxBlur(pHori, gw, gh, r2, tmp, H3);

  const hogS = new Float32Array(m * 8);
  const hbTmp = new Float32Array(m);
  const hbOut = new Float32Array(m);
  const rHog = Math.max(2, Math.round(maxDim * 0.06));
  for (let b = 0; b < 8; b++) {
    for (let i = 0; i < m; i++) hbTmp[i] = hog[i * 8 + b];
    boxBlur(hbTmp, gw, gh, rHog, tmp, hbOut);
    for (let i = 0; i < m; i++) hogS[i * 8 + b] = hbOut[i];
  }

  let gL = 0;
  let gA = 0;
  let gB = 0;
  let gL2 = 0;
  let gA2 = 0;
  let gB2 = 0;
  for (let i = 0; i < m; i++) {
    const lv = pL[i];
    const av = pA[i];
    const bv = pB[i];
    gL += lv;
    gA += av;
    gB += bv;
    gL2 += lv * lv;
    gA2 += av * av;
    gB2 += bv * bv;
  }
  gL /= m;
  gA /= m;
  gB /= m;
  const gStdL = Math.sqrt(Math.max(1e-4, gL2 / m - gL * gL));
  const gStdA = Math.sqrt(Math.max(1e-4, gA2 / m - gA * gA));
  const gStdB = Math.sqrt(Math.max(1e-4, gB2 / m - gB * gB));

  // 4. Border prototypes, multi-side MBD & global color affinity
  const bZones = [[], [], [], [], [], []];
  const sideSum = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const i = y * gw + x;
      const isT = y <= 1;
      const isB = y >= gh - 2;
      const isL = x <= 1;
      const isR = x >= gw - 2;
      if (isT) {
        sideSum[0][0] += pL[i];
        sideSum[0][1] += pA[i];
        sideSum[0][2] += pB[i];
        sideSum[0][3]++;
      }
      if (isB) {
        sideSum[1][0] += pL[i];
        sideSum[1][1] += pA[i];
        sideSum[1][2] += pB[i];
        sideSum[1][3]++;
      }
      if (isL) {
        sideSum[2][0] += pL[i];
        sideSum[2][1] += pA[i];
        sideSum[2][2] += pB[i];
        sideSum[2][3]++;
      }
      if (isR) {
        sideSum[3][0] += pL[i];
        sideSum[3][1] += pA[i];
        sideSum[3][2] += pB[i];
        sideSum[3][3]++;
      }
      if (isT || isB || isL || isR) {
        const zy = y < gh / 3 ? 0 : y < (2 * gh) / 3 ? 2 : 4;
        const zx = x < gw / 2 ? 0 : 1;
        bZones[zy + zx].push(i);
      }
    }
  }
  const protos = [];
  for (const s of sideSum) {
    if (s[3] > 0) protos.push([s[0] / s[3], s[1] / s[3], s[2] / s[3]]);
  }
  for (const z of bZones) {
    if (z.length > 0) {
      let s0 = 0;
      let s1 = 0;
      let s2 = 0;
      for (const i of z) {
        s0 += pL[i];
        s1 += pA[i];
        s2 += pB[i];
      }
      protos.push([s0 / z.length, s1 / z.length, s2 / z.length]);
    }
  }

  const mAll = normalizePercentile95(computeMBD(L1, A1, B1, gw, gh, 15), m);
  const mRaw = normalizePercentile95(computeMBD(pL, pA, pB, gw, gh, 15), m);
  const mNoBot = normalizePercentile95(computeMBD(L1, A1, B1, gw, gh, 13), m);
  const mTop = normalizePercentile95(computeMBD(L1, A1, B1, gw, gh, 1), m);
  const mBot = normalizePercentile95(computeMBD(L1, A1, B1, gw, gh, 2), m);
  const mLR = normalizePercentile95(computeMBD(L1, A1, B1, gw, gh, 12), m);

  const mAll3 = new Float32Array(m);
  const mAll7 = new Float32Array(m);
  const mNB3 = new Float32Array(m);
  boxBlur(mAll, gw, gh, r2, tmp, mAll3);
  boxBlur(mAll, gw, gh, r3, tmp, mAll7);
  boxBlur(mNoBot, gw, gh, r2, tmp, mNB3);

  const gAff = colorAffinityGlobal(L1, A1, B1, mAll, mNoBot, G1, gw, gh);
  const colM3 = new Float32Array(m);
  const sp3 = new Float32Array(m);
  boxBlur(gAff.colMBD, gw, gh, r2, tmp, colM3);
  boxBlur(gAff.spread, gw, gh, r2, tmp, sp3);

  // 5. Unsupervised saliency field & centroid/spread estimation
  const dBorderMin = new Float32Array(m);
  const dBorderAvg = new Float32Array(m);
  const dSide = [new Float32Array(m), new Float32Array(m), new Float32Array(m), new Float32Array(m)];
  const sal = new Float32Array(m);
  let wSum = 0;
  let cxS = 0;
  let cyS = 0;
  for (let y = 0; y < gh; y++) {
    const yn = (y + 0.5) / gh;
    for (let x = 0; x < gw; x++) {
      const xn = (x + 0.5) / gw;
      const i = y * gw + x;
      let dMin = 10;
      let dAvg = 0;
      for (let p = 0; p < protos.length; p++) {
        const pr = protos[p];
        const d = Math.hypot(pL[i] - pr[0], 1.4 * (pA[i] - pr[1]), 1.4 * (pB[i] - pr[2]));
        if (d < dMin) dMin = d;
        dAvg += d;
        if (p < 4) dSide[p][i] = d;
      }
      dBorderMin[i] = dMin;
      dBorderAvg[i] = dAvg / Math.max(1, protos.length);
      const centerW = Math.exp(-2.2 * ((xn - 0.5) * (xn - 0.5) + (yn - 0.5) * (yn - 0.5)));
      const sv =
        (0.4 * mAll[i] +
          0.2 * mNoBot[i] +
          0.18 * gAff.colMBD[i] +
          0.1 * gAff.spread[i] +
          0.12 * Math.min(1.5, dMin * 3.0)) *
        (0.45 + 0.55 * centerW);
      sal[i] = sv;
      const w2 = sv * sv;
      wSum += w2;
      cxS += xn * w2;
      cyS += yn * w2;
    }
  }
  cxS = wSum > 1e-6 ? cxS / wSum : 0.5;
  cyS = wSum > 1e-6 ? cyS / wSum : 0.5;
  let vxS = 0;
  let vyS = 0;
  for (let y = 0; y < gh; y++) {
    const yn = (y + 0.5) / gh;
    for (let x = 0; x < gw; x++) {
      const xn = (x + 0.5) / gw;
      const w2 = sal[y * gw + x] * sal[y * gw + x];
      vxS += (xn - cxS) * (xn - cxS) * w2;
      vyS += (yn - cyS) * (yn - cyS) * w2;
    }
  }
  const sxS = Math.max(0.12, Math.sqrt(wSum > 1e-6 ? vxS / wSum : 0.04));
  const syS = Math.max(0.12, Math.sqrt(wSum > 1e-6 ? vyS / wSum : 0.04));
  const sal3 = new Float32Array(m);
  boxBlur(sal, gw, gh, r2, tmp, sal3);

  // 6. Assemble 384-channel patch descriptors + per-block RMS balancing
  const vec = new Float32Array(m * channels);
  const off1 = Math.max(1, Math.round(maxDim * 0.08));
  const off2 = Math.max(2, Math.round(maxDim * 0.16));

  for (let y = 0; y < gh; y++) {
    const yn = (y + 0.5) / gh - 0.5;
    const yUp = Math.max(0, y - off1);
    const yDn = Math.min(gh - 1, y + off1);
    const yUp2 = Math.max(0, y - off2);
    const yDn2 = Math.min(gh - 1, y + off2);
    for (let x = 0; x < gw; x++) {
      const xn = (x + 0.5) / gw - 0.5;
      const xLt = Math.max(0, x - off1);
      const xRt = Math.min(gw - 1, x + off1);
      const xLt2 = Math.max(0, x - off2);
      const xRt2 = Math.min(gw - 1, x + off2);
      const i = y * gw + x;
      const u = Math.max(-2.5, Math.min(2.5, ((x + 0.5) / gw - cxS) / sxS));
      const v = Math.max(-2.5, Math.min(2.5, ((y + 0.5) / gh - cyS) / syS));
      const rImg = Math.hypot(xn, yn);
      const rSal = Math.hypot(u, v);
      const base = i * channels;
      let c = 0;

      // [A] Opponent color, global z-score & multi-scale center-surround (30)
      const zL = (pL[i] - gL) / gStdL;
      const zA = (pA[i] - gA) / gStdA;
      const zB = (pB[i] - gB) / gStdB;
      const csL1 = pL[i] - L1[i];
      const csL3 = pL[i] - L3[i];
      const csL7 = pL[i] - L7[i];
      const csA3 = pA[i] - A3[i];
      const csA7 = pA[i] - A7[i];
      const csB3 = pB[i] - B3[i];
      const csB7 = pB[i] - B7[i];
      const csMag3 = Math.hypot(csL3, csA3, csB3);
      const csMag7 = Math.hypot(csL7, csA7, csB7);
      vec[base + c++] = pL[i] - 0.5;
      vec[base + c++] = pA[i];
      vec[base + c++] = pB[i];
      vec[base + c++] = pSat[i];
      vec[base + c++] = L1[i] - 0.5;
      vec[base + c++] = A1[i];
      vec[base + c++] = B1[i];
      vec[base + c++] = L3[i] - 0.5;
      vec[base + c++] = A3[i];
      vec[base + c++] = B3[i];
      vec[base + c++] = S3[i];
      vec[base + c++] = L7[i] - 0.5;
      vec[base + c++] = A7[i];
      vec[base + c++] = B7[i];
      vec[base + c++] = zL * 0.4;
      vec[base + c++] = zA * 0.4;
      vec[base + c++] = zB * 0.4;
      vec[base + c++] = csL1 * 3;
      vec[base + c++] = csL3 * 2.5;
      vec[base + c++] = csL7 * 2;
      vec[base + c++] = csA3 * 2.5;
      vec[base + c++] = csA7 * 2;
      vec[base + c++] = csB3 * 2.5;
      vec[base + c++] = csB7 * 2;
      vec[base + c++] = csMag3 * 2;
      vec[base + c++] = csMag7 * 2;
      vec[base + c++] = pStdL[i] * 3;
      vec[base + c++] = pStdC[i] * 3;
      vec[base + c++] = pLap[i] * 3;
      vec[base + c++] = pCoh[i] - 0.5;

      // [B] Fine + pooled 8-bin HOG & structure tensor (25)
      const hb = i * 8;
      let hNorm = 1e-4;
      let hsNorm = 1e-4;
      for (let b = 0; b < 8; b++) {
        hNorm += hog[hb + b] * hog[hb + b];
        hsNorm += hogS[hb + b] * hogS[hb + b];
      }
      hNorm = 1 / Math.sqrt(hNorm);
      hsNorm = 1 / Math.sqrt(hsNorm);
      for (let b = 0; b < 8; b++) vec[base + c++] = hog[hb + b] * hNorm;
      for (let b = 0; b < 8; b++) vec[base + c++] = hogS[hb + b] * hsNorm;
      vec[base + c++] = pGx[i] * 3;
      vec[base + c++] = pGy[i] * 3;
      vec[base + c++] = pGmag[i] * 3;
      vec[base + c++] = G1[i] * 3;
      vec[base + c++] = G3[i] * 3;
      vec[base + c++] = G7[i] * 3;
      vec[base + c++] = (pGmag[i] - G3[i]) * 3;
      vec[base + c++] = C3[i] - 0.5;
      vec[base + c++] = H3[i];

      // [C] Multi-side MBD, global color affinity & border contrast (36)
      const sVal = sal[i];
      const s3v = sal3[i];
      const dMin = dBorderMin[i];
      const dAvg = dBorderAvg[i];
      const mGx = mAll[y * gw + Math.min(gw - 1, x + 1)] - mAll[y * gw + Math.max(0, x - 1)];
      const mGy = mAll[Math.min(gh - 1, y + 1) * gw + x] - mAll[Math.max(0, y - 1) * gw + x];
      const sw = SAL_WEIGHT;
      vec[base + c++] = (mAll[i] - 0.5) * sw;
      vec[base + c++] = (mRaw[i] - 0.5) * sw;
      vec[base + c++] = (mNoBot[i] - 0.5) * sw;
      vec[base + c++] = (mAll3[i] - 0.5) * sw;
      vec[base + c++] = (mAll7[i] - 0.5) * sw;
      vec[base + c++] = (mNB3[i] - 0.5) * sw;
      vec[base + c++] = (mAll[i] - mAll3[i]) * sw;
      vec[base + c++] = (mAll[i] - mAll7[i]) * sw;
      vec[base + c++] = (mNoBot[i] - mAll[i]) * sw;
      vec[base + c++] = (mTop[i] - 0.5) * sw;
      vec[base + c++] = (mBot[i] - 0.5) * sw;
      vec[base + c++] = (mLR[i] - 0.5) * sw;
      vec[base + c++] = (mTop[i] - mBot[i]) * sw;
      vec[base + c++] = mGx * 2 * sw;
      vec[base + c++] = mGy * 2 * sw;
      vec[base + c++] = Math.hypot(mGx, mGy) * 2 * sw;
      vec[base + c++] = (gAff.spread[i] - 0.5) * sw;
      vec[base + c++] = (sp3[i] - 0.5) * sw;
      vec[base + c++] = (gAff.bdrAff[i] - 0.5) * sw;
      vec[base + c++] = (gAff.colMBD[i] - 0.5) * sw;
      vec[base + c++] = (colM3[i] - 0.5) * sw;
      vec[base + c++] = (gAff.colNoBot[i] - 0.5) * sw;
      vec[base + c++] = gAff.colEdge[i] * 2.5 * sw;
      vec[base + c++] = (Math.exp(-dMin * 4) - 0.5) * sw;
      vec[base + c++] = (Math.exp(-dMin * 8) - 0.5) * sw;
      vec[base + c++] = (Math.exp(-dMin * 16) - 0.5) * sw;
      vec[base + c++] = (Math.min(1.5, dMin * 2.5) - 0.5) * sw;
      vec[base + c++] = (Math.min(1.5, dAvg * 2.0) - 0.5) * sw;
      vec[base + c++] = (Math.exp(-dSide[0][i] * 6) - 0.5) * sw;
      vec[base + c++] = (Math.exp(-dSide[1][i] * 6) - 0.5) * sw;
      vec[base + c++] = (Math.exp(-dSide[2][i] * 6) - 0.5) * sw;
      vec[base + c++] = (Math.exp(-dSide[3][i] * 6) - 0.5) * sw;
      vec[base + c++] = (sVal - 0.5) * sw;
      vec[base + c++] = (s3v - 0.5) * sw;
      vec[base + c++] = (sVal - s3v) * sw;
      vec[base + c++] = Math.tanh((mAll[i] - 0.35) * 4) * sw;

      // [D] Image & saliency-centered spatial RBF + Fourier basis (74)
      vec[base + c++] = xn * 2;
      vec[base + c++] = yn * 2;
      vec[base + c++] = rImg * 2 - 0.5;
      vec[base + c++] = xn * yn * 4;
      vec[base + c++] = u * 0.5;
      vec[base + c++] = v * 0.5;
      vec[base + c++] = rSal * 0.5 - 0.5;
      vec[base + c++] = Math.exp(-0.5 * rSal * rSal) - 0.5;
      for (let r = 0; r < 5; r++) {
        const dy = yn - RBF_IMG[r];
        for (let k = 0; k < 5; k++) {
          const dx = xn - RBF_IMG[k];
          vec[base + c++] = Math.exp(-(dx * dx + dy * dy) / 0.045) - 0.25;
        }
      }
      for (let r = 0; r < 5; r++) {
        const dv = v - RBF_SAL[r];
        for (let k = 0; k < 5; k++) {
          const du = u - RBF_SAL[k];
          vec[base + c++] = Math.exp(-(du * du + dv * dv) / 0.9) - 0.25;
        }
      }
      for (let freq = 1; freq <= 2; freq++) {
        vec[base + c++] = Math.sin(xn * Math.PI * 2 * freq) * 0.5;
        vec[base + c++] = Math.cos(xn * Math.PI * 2 * freq) * 0.5;
        vec[base + c++] = Math.sin(yn * Math.PI * 2 * freq) * 0.5;
        vec[base + c++] = Math.cos(yn * Math.PI * 2 * freq) * 0.5;
        vec[base + c++] = Math.sin(u * 1.2 * freq) * 0.5;
        vec[base + c++] = Math.cos(u * 1.2 * freq) * 0.5;
        vec[base + c++] = Math.sin(v * 1.2 * freq) * 0.5;
        vec[base + c++] = Math.cos(v * 1.2 * freq) * 0.5;
      }

      // [E] Two-ring 8-offset directional context (80)
      const nbrs = [
        yUp * gw + x,
        yDn * gw + x,
        y * gw + xLt,
        y * gw + xRt,
        yUp2 * gw + x,
        yDn2 * gw + x,
        y * gw + xLt2,
        y * gw + xRt2,
      ];
      for (let ni = 0; ni < 8; ni++) {
        const j = nbrs[ni];
        const dCol = Math.hypot(L1[i] - L1[j], 1.3 * (A1[i] - A1[j]), 1.3 * (B1[i] - B1[j]));
        vec[base + c++] = L3[j] - 0.5;
        vec[base + c++] = A3[j];
        vec[base + c++] = B3[j];
        vec[base + c++] = mAll3[j] - 0.5;
        vec[base + c++] = G3[j] * 2.5;
        vec[base + c++] = gAff.colMBD[j] - 0.5;
        vec[base + c++] = Math.exp(-dCol * 6) - 0.5;
        vec[base + c++] = (L1[i] - L1[j]) * 2;
        vec[base + c++] = (mAll[i] - mAll[j]) * 1.5;
        vec[base + c++] = C3[j] - 0.5;
      }

      // [F] Explicit saliency-gated & spatial-appearance bilinear interactions (139)
      const sGate = Math.tanh((0.55 * mAll[i] + 0.25 * mNoBot[i] + 0.2 * gAff.colMBD[i]) * 2.2);
      const bGate = 1 - sGate;
      for (let r = 0; r < 5; r++) {
        const dv = v - RBF_SAL[r];
        for (let k = 0; k < 5; k++) {
          const du = u - RBF_SAL[k];
          vec[base + c++] = sGate * Math.exp(-(du * du + dv * dv) / 0.9);
        }
      }
      for (let r = 0; r < 5; r++) {
        const dy = yn - RBF_IMG[r];
        for (let k = 0; k < 5; k++) {
          const dx = xn - RBF_IMG[k];
          vec[base + c++] = sGate * Math.exp(-(dx * dx + dy * dy) / 0.045);
        }
      }
      const nUp = yUp * gw + x;
      const nDn = yDn * gw + x;
      const nLt = y * gw + xLt;
      const nRt = y * gw + xRt;
      const edgeX = Math.min(x / gw, (gw - 1 - x) / gw);
      const edgeY = Math.min(y / gh, (gh - 1 - y) / gh);
      const inter = [
        sGate * (pL[i] - 0.5),
        sGate * pA[i],
        sGate * pB[i],
        sGate * pSat[i],
        sGate * pGmag[i] * 3,
        sGate * G3[i] * 3,
        sGate * pStdL[i] * 3,
        sGate * pCoh[i],
        sGate * H3[i],
        sGate * u * 0.5,
        sGate * v * 0.5,
        sGate * xn * 2,
        sGate * yn * 2,
        sGate * gAff.spread[i],
        sGate * (1 - gAff.bdrAff[i]),
        bGate * (pL[i] - 0.5),
        bGate * pA[i],
        bGate * pB[i],
        bGate * G3[i] * 3,
        bGate * gAff.bdrAff[i],
        v * (pL[i] - 0.5),
        v * pA[i],
        v * pB[i],
        v * pSat[i],
        v * G3[i] * 2,
        v * C3[i],
        v * H3[i],
        u * (pL[i] - 0.5),
        u * pA[i],
        u * pB[i],
        u * G3[i] * 2,
        yn * (pL[i] - 0.5),
        yn * pA[i],
        yn * pB[i],
        yn * G3[i] * 2,
        yn * pSat[i],
        yn * mNoBot[i],
        mAll[i] * dMin * 2,
        mAll[i] * G3[i] * 3,
        mAll[i] * pSat[i] * 2,
        mNoBot[i] * gAff.spread[i],
        gAff.colMBD[i] * gAff.spread[i],
        (mTop[i] - mBot[i]) * v,
        (mTop[i] - mBot[i]) * yn * 2,
        (L3[nUp] - L3[nDn]) * sGate * 2,
        (A3[nUp] - A3[nDn]) * sGate * 2,
        (B3[nUp] - B3[nDn]) * sGate * 2,
        (G3[nUp] - G3[nDn]) * sGate * 3,
        (mAll3[nUp] - mAll3[nDn]) * 2,
        (mAll3[nLt] - mAll3[nRt]) * 2,
        edgeX * 2 - 0.5,
        edgeY * 2 - 0.5,
        Math.min(edgeX, edgeY) * 3 - 0.5,
        pL[i] * pL[i] - 0.25,
        pA[i] * pA[i],
        pB[i] * pB[i],
        pA[i] * pB[i],
        pL[i] * pA[i],
        pL[i] * pB[i],
        Math.exp(-rSal * rSal * 0.25) - 0.5,
        Math.exp(-rSal * rSal * 1.0) - 0.5,
        Math.exp(-(xn * xn + yn * yn) / 0.08) - 0.5,
        Math.exp(-(xn * xn + yn * yn) / 0.2) - 0.5,
        sGate * rSal * 0.5,
      ];
      for (let k = 0; k < inter.length; k++) vec[base + c++] = inter[k];
      for (let b = 0; b < 8; b++) vec[base + c++] = sGate * hogS[hb + b] * hsNorm;
      for (let b = 0; b < 8; b++) vec[base + c++] = v * hogS[hb + b] * hsNorm;
      for (let b = 0; b < 8; b++) vec[base + c++] = u * hogS[hb + b] * hsNorm;
      vec[base + c++] = 0.2;

      // Equal per-block RMS normalization so Ridge + Int8 quantization in
      // component-fit.mjs treat all 6 feature groups with balanced conditioning.
      for (let bi = 0; bi < FEATURE_BLOCKS.length; bi++) {
        const s = FEATURE_BLOCKS[bi][0];
        const e = FEATURE_BLOCKS[bi][1];
        let ss = 1e-6;
        for (let k = s; k < e; k++) {
          const val = vec[base + k];
          ss += val * val;
        }
        const sc = Math.sqrt((e - s) / ss) * 0.35;
        for (let k = s; k < e; k++) vec[base + k] *= sc;
      }
    }
  }

  return { width: gw, height: gh, vectors: vec };
}
