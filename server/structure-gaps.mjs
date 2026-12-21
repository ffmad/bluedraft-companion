// Pure JavaScript, browser-independent ES module for detecting and reopening
// foreground bridges that close exterior gaps (occluded undercuts and thin-
// protrusion openings) on single-photo silhouettes.
//
// Design invariants:
// - Strictly class-agnostic and palette-agnostic (no object labels or fixed RGB hues).
// - Zero image decoding, zero external dependencies, TypedArray-only hot paths (<4 ms @ 256px).
// - Returns null whenever background support, contrast, framing, or structural
//   evidence of separated projections / a real opening is insufficient.

const MIN_SIDE = 48;
const MAX_LONG_AXIS = 512;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function round4(v) {
  return Math.round(v * 1e4) / 1e4;
}

function quickMedianInt(arr, len) {
  if (len <= 0) return 0;
  const copy = new Int32Array(len);
  for (let i = 0; i < len; i++) copy[i] = arr[i];
  copy.sort();
  return copy[len >> 1];
}

// Perceptual-ish integer RGB distance scaled to [0..255]:
// combines luma step + chromaticity difference (sensitive to isoluminant boundaries).
function rgbDist(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  const luma = Math.abs(dr + (dg << 1) + db) >> 2;
  let mx = dr;
  if (dg > mx) mx = dg;
  if (db > mx) mx = db;
  let mn = dr;
  if (dg < mn) mn = dg;
  if (db < mn) mn = db;
  const v = (luma * 3 + (mx - mn) * 2) >> 2;
  return v > 255 ? 255 : v;
}

// Local 4-neighbor edge contrast (luma + chroma step).
function edgeContrast(rgb, i, j) {
  const o1 = i * 3;
  const o2 = j * 3;
  const dr = rgb[o1] - rgb[o2];
  const dg = rgb[o1 + 1] - rgb[o2 + 1];
  const db = rgb[o1 + 2] - rgb[o2 + 2];
  const luma = Math.abs(dr + (dg << 1) + db) >> 2;
  let mx = dr;
  if (dg > mx) mx = dg;
  if (db > mx) mx = db;
  let mn = dr;
  if (dg < mn) mn = dg;
  if (db < mn) mn = db;
  const v = luma + (mx - mn);
  return v > 255 ? 255 : v;
}

// Build a palette-agnostic border background model supporting:
// 1) uniform or smoothly shaded chromatic backdrops (ray-projected illumination),
// 2) neutral (white/gray/dark) backdrops, and
// 3) two-zone studio backdrops (e.g. wall + tabletop plane).
function fitBorderModel(rgb, w, h) {
  const perimCap = (w + h) * 2;
  const perimIdx = new Int32Array(perimCap);
  let perimCount = 0;

  const x0 = 1;
  const x1 = w - 2;
  const y0 = 1;
  const y1 = h - 2;
  for (let x = x0; x <= x1; x++) {
    perimIdx[perimCount++] = y0 * w + x;
    perimIdx[perimCount++] = y1 * w + x;
  }
  for (let y = y0 + 1; y < y1; y++) {
    perimIdx[perimCount++] = y * w + x0;
    perimIdx[perimCount++] = y * w + x1;
  }

  // Coarse 8x8x8 RGB histogram over perimeter pixels to extract 1..3 dominant modes.
  const binCnt = new Int32Array(512);
  const binR = new Int32Array(512);
  const binG = new Int32Array(512);
  const binB = new Int32Array(512);
  for (let k = 0; k < perimCount; k++) {
    const o = perimIdx[k] * 3;
    const r = rgb[o];
    const g = rgb[o + 1];
    const b = rgb[o + 2];
    const bin = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    binCnt[bin]++;
    binR[bin] += r;
    binG[bin] += g;
    binB[bin] += b;
  }

  const modes = [];
  const used = new Uint8Array(512);
  const minModeCount = Math.max(8, (perimCount * 0.04) | 0);
  for (let m = 0; m < 4; m++) {
    let bestBin = -1;
    let bestC = 0;
    for (let b = 0; b < 512; b++) {
      if (!used[b] && binCnt[b] > bestC) {
        bestC = binCnt[b];
        bestBin = b;
      }
    }
    if (bestBin < 0 || bestC < minModeCount) break;
    const br = bestBin >> 6;
    const bg = (bestBin >> 3) & 7;
    const bb = bestBin & 7;
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let sc = 0;
    for (let dr = -1; dr <= 1; dr++) {
      const nr = br + dr;
      if (nr < 0 || nr > 7) continue;
      for (let dg = -1; dg <= 1; dg++) {
        const ng = bg + dg;
        if (ng < 0 || ng > 7) continue;
        for (let db = -1; db <= 1; db++) {
          const nb = bb + db;
          if (nb < 0 || nb > 7) continue;
          const idx = (nr << 6) | (ng << 3) | nb;
          if (used[idx] || binCnt[idx] === 0) continue;
          used[idx] = 1;
          sr += binR[idx];
          sg += binG[idx];
          sb += binB[idx];
          sc += binCnt[idx];
        }
      }
    }
    const mr = sr / sc;
    const mg = sg / sc;
    const mb = sb / sc;
    const norm2 = mr * mr + mg * mg + mb * mb;
    const maxC = Math.max(mr, mg, mb);
    const minC = Math.min(mr, mg, mb);
    const chroma = maxC - minC;
    modes.push({
      r: mr,
      g: mg,
      b: mb,
      invNorm2: norm2 > 1 ? 1 / norm2 : 0,
      chroma,
      luma: (mr + 2 * mg + mb) * 0.25,
      chromatic: maxC >= 42 && chroma >= Math.max(18, maxC * 0.18),
      weight: sc / perimCount,
    });
  }
  if (modes.length === 0) return null;

  const dom = modes[0];
  const activeModes = [];
  for (let i = 0; i < modes.length; i++) {
    const md = modes[i];
    if (i === 0) {
      activeModes.push(md);
      continue;
    }
    if (dom.chromatic && md.chromatic) {
      const dot = md.r * dom.r + md.g * dom.g + md.b * dom.b;
      const cos = dot * Math.sqrt(md.invNorm2 * dom.invNorm2);
      if (cos >= 0.94) {
        activeModes.push(md);
        continue;
      }
    }
    if (activeModes.length < 2 && md.weight >= 0.18) {
      activeModes.push(md);
    }
  }

  // Smooth per-row left/right border tracks (handles studio gradients & wall/table split).
  const rowRefR = new Float32Array(h * 2);
  const rowRefG = new Float32Array(h * 2);
  const rowRefB = new Float32Array(h * 2);
  const rowValid = new Uint8Array(h);
  const padX = Math.max(2, Math.min(6, w >> 5));
  const stepX = Math.max(1, padX >> 1);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    let lr = 0;
    let lg = 0;
    let lb = 0;
    let rr = 0;
    let rg = 0;
    let rb = 0;
    for (let k = 0; k < 3; k++) {
      const ol = (row + Math.min(w - 1, 1 + k * stepX)) * 3;
      const or = (row + Math.max(0, w - 2 - k * stepX)) * 3;
      lr += rgb[ol];
      lg += rgb[ol + 1];
      lb += rgb[ol + 2];
      rr += rgb[or];
      rg += rgb[or + 1];
      rb += rgb[or + 2];
    }
    lr /= 3;
    lg /= 3;
    lb /= 3;
    rr /= 3;
    rg /= 3;
    rb /= 3;
    rowRefR[y * 2] = lr;
    rowRefG[y * 2] = lg;
    rowRefB[y * 2] = lb;
    rowRefR[y * 2 + 1] = rr;
    rowRefG[y * 2 + 1] = rg;
    rowRefB[y * 2 + 1] = rb;

    if (rgbDist(lr, lg, lb, rr, rg, rb) <= 44) {
      let okL = false;
      let okR = false;
      for (let m = 0; m < activeModes.length; m++) {
        const md = activeModes[m];
        if (rgbDist(lr, lg, lb, md.r, md.g, md.b) <= 46) okL = true;
        if (rgbDist(rr, rg, rb, md.r, md.g, md.b) <= 46) okR = true;
      }
      if (okL && okR) rowValid[y] = 1;
    }
  }

  const perimDist = new Int32Array(perimCount);
  const perimRay = new Int32Array(perimCount);
  const invW = w > 1 ? 1 / (w - 1) : 0;
  for (let k = 0; k < perimCount; k++) {
    const idx = perimIdx[k];
    const o = idx * 3;
    const r = rgb[o];
    const g = rgb[o + 1];
    const b = rgb[o + 2];
    const y = (idx / w) | 0;
    const x = idx - y * w;
    let bestD = 255;
    let bestRay = 255;
    if (rowValid[y]) {
      const t = x * invW;
      const er = rowRefR[y * 2] + (rowRefR[y * 2 + 1] - rowRefR[y * 2]) * t;
      const eg = rowRefG[y * 2] + (rowRefG[y * 2 + 1] - rowRefG[y * 2]) * t;
      const eb = rowRefB[y * 2] + (rowRefB[y * 2 + 1] - rowRefB[y * 2]) * t;
      const d = rgbDist(r, g, b, er, eg, eb);
      if (d < bestD) bestD = d;
    }
    for (let m = 0; m < activeModes.length; m++) {
      const md = activeModes[m];
      const d = rgbDist(r, g, b, md.r, md.g, md.b);
      if (d < bestD) bestD = d;
      if (md.chromatic) {
        const a = clamp((r * md.r + g * md.g + b * md.b) * md.invNorm2, 0.5, 1.45);
        const dr = r - a * md.r;
        const dg = g - a * md.g;
        const db = b - a * md.b;
        const rd = Math.min(255, Math.round(Math.sqrt((dr * dr + dg * dg + db * db) * 0.3333)));
        if (rd < bestRay) bestRay = rd;
      } else if (d < bestRay) {
        bestRay = d;
      }
    }
    perimDist[k] = bestD;
    perimRay[k] = bestRay;
  }

  const borderMad = quickMedianInt(perimDist, perimCount);
  const borderRayMad = quickMedianInt(perimRay, perimCount);
  const strictThresh = clamp(borderMad * 3 + 12, 14, 34);
  const rayThresh = clamp(borderRayMad * 3 + 8, 10, 22);

  let supported = 0;
  for (let k = 0; k < perimCount; k++) {
    if (perimDist[k] <= strictThresh || (dom.chromatic && perimRay[k] <= rayThresh)) supported++;
  }
  const borderSupport = supported / perimCount;

  // Reject textured / cluttered backgrounds via adjacent perimeter edge jitter.
  let highBorderGrad = 0;
  for (let k = 1; k < perimCount; k++) {
    const a = perimIdx[k - 1];
    const b = perimIdx[k];
    const ax = a % w;
    const ay = (a / w) | 0;
    const bx = b % w;
    const by = (b / w) | 0;
    if (Math.abs(ax - bx) + Math.abs(ay - by) === 1 && edgeContrast(rgb, a, b) > 26) {
      highBorderGrad++;
    }
  }
  const borderClutter = highBorderGrad / perimCount;

  return {
    modes: activeModes,
    dom,
    rowRefR,
    rowRefG,
    rowRefB,
    rowValid,
    borderMad,
    borderRayMad,
    strictThresh,
    rayThresh,
    borderSupport,
    borderClutter,
  };
}

// Single-pass TypedArray pixel classification (zero Math.sqrt in inner loop for <3ms speed).
function classifyPixels(rgb, w, h, model) {
  const n = w * h;
  const dColor = new Uint8Array(n);
  const dRay = new Uint8Array(n);
  const isStrictBg = new Uint8Array(n);
  const isCoreBg = new Uint8Array(n);
  const isShadowBg = new Uint8Array(n);

  const { modes, dom, rowRefR, rowRefG, rowRefB, rowValid, strictThresh, rayThresh } = model;
  const nModes = modes.length;
  const invW = w > 1 ? 1 / (w - 1) : 0;

  const mR = new Float32Array(nModes);
  const mG = new Float32Array(nModes);
  const mB = new Float32Array(nModes);
  const mInvN2 = new Float32Array(nModes);
  const mChr = new Float32Array(nModes);
  const mLuma = new Float32Array(nModes);
  const mIsChr = new Uint8Array(nModes);
  for (let m = 0; m < nModes; m++) {
    mR[m] = modes[m].r;
    mG[m] = modes[m].g;
    mB[m] = modes[m].b;
    mInvN2[m] = modes[m].invNorm2;
    mChr[m] = modes[m].chroma;
    mLuma[m] = modes[m].luma;
    mIsChr[m] = modes[m].chromatic ? 1 : 0;
  }

  const coreColorLimit = Math.min(36, strictThresh + 4);
  const coreRayLimit = Math.min(20, rayThresh + 2);
  const shadowRayLimit = Math.min(25, rayThresh + 6);
  const rayStrictSq3 = rayThresh * rayThresh * 3;
  const rayCoreSq3 = coreRayLimit * coreRayLimit * 3;
  const rayShadowSq3 = shadowRayLimit * shadowRayLimit * 3;
  const neutralChromaMax = Math.max(14, dom.chroma + 11);

  for (let y = 0; y < h; y++) {
    const rv = rowValid[y];
    const rLr = rowRefR[y * 2];
    const rLg = rowRefG[y * 2];
    const rLb = rowRefB[y * 2];
    const rDr = rowRefR[y * 2 + 1] - rLr;
    const rDg = rowRefG[y * 2 + 1] - rLg;
    const rDb = rowRefB[y * 2 + 1] - rLb;
    const rowOff = y * w;

    for (let x = 0; x < w; x++) {
      const idx = rowOff + x;
      const o = idx * 3;
      const r = rgb[o];
      const g = rgb[o + 1];
      const b = rgb[o + 2];

      let maxP = r;
      if (g > maxP) maxP = g;
      if (b > maxP) maxP = b;
      let minP = r;
      if (g < minP) minP = g;
      if (b < minP) minP = b;
      const pChroma = maxP - minP;
      const pLuma = (r + (g << 1) + b) * 0.25;

      let refR = mR[0];
      let refG = mG[0];
      let refB = mB[0];
      let refChroma = mChr[0];
      let refIsChr = mIsChr[0];
      let refInvN2 = mInvN2[0];
      let refLuma = mLuma[0];
      let bestD = 255;

      if (rv) {
        const t = x * invW;
        const er = rLr + rDr * t;
        const eg = rLg + rDg * t;
        const eb = rLb + rDb * t;
        bestD = rgbDist(r, g, b, er, eg, eb);
        refR = er;
        refG = eg;
        refB = eb;
        const eMax = er > eg ? (er > eb ? er : eb) : eg > eb ? eg : eb;
        const eMin = er < eg ? (er < eb ? er : eb) : eg < eb ? eg : eb;
        refChroma = eMax - eMin;
        refIsChr = eMax >= 42 && refChroma >= (eMax * 0.18 > 18 ? eMax * 0.18 : 18) ? 1 : 0;
        const n2 = er * er + eg * eg + eb * eb;
        refInvN2 = n2 > 1 ? 1 / n2 : 0;
        refLuma = (er + 2 * eg + eb) * 0.25;
      } else {
        for (let m = 0; m < nModes; m++) {
          const d = rgbDist(r, g, b, mR[m], mG[m], mB[m]);
          if (d < bestD) {
            bestD = d;
            refR = mR[m];
            refG = mG[m];
            refB = mB[m];
            refChroma = mChr[m];
            refIsChr = mIsChr[m];
            refInvN2 = mInvN2[m];
            refLuma = mLuma[m];
          }
        }
      }

      dColor[idx] = bestD;

      if (refIsChr) {
        const rawA = (r * refR + g * refG + b * refB) * refInvN2;
        const a = rawA < 0.2 ? 0.2 : rawA > 2.2 ? 2.2 : rawA;
        const dr = r - a * refR;
        const dg = g - a * refG;
        const db = b - a * refB;
        const distSq3 = dr * dr + dg * dg + db * db;
        const adR = dr < 0 ? -dr : dr;
        const adG = dg < 0 ? -dg : dg;
        const adB = db < 0 ? -db : db;
        const rdApprox = ((adR + adG + adB) * 0.36) | 0;
        dRay[idx] = rdApprox > 255 ? 255 : rdApprox;

        if (bestD <= strictThresh || (distSq3 <= rayStrictSq3 && rawA >= 0.72 && rawA <= 1.32 && pChroma >= refChroma * 0.45)) {
          isStrictBg[idx] = 1;
        }
        const minCoreChr = refChroma * 0.50;
        if (
          (bestD <= coreColorLimit || (distSq3 <= rayCoreSq3 && rawA >= 0.62 && rawA <= 1.24)) &&
          pChroma >= (minCoreChr > 16 ? minCoreChr : 16)
        ) {
          isCoreBg[idx] = 1;
        }
        const minShadChr = refChroma * 0.34;
        if (
          distSq3 <= rayShadowSq3 &&
          rawA >= 0.28 &&
          rawA <= 1.18 &&
          pChroma >= (minShadChr > 12 ? minShadChr : 12)
        ) {
          isShadowBg[idx] = 1;
        }
      } else {
        const rawA = refLuma > 8 ? pLuma / refLuma : pLuma <= 20 ? 1.0 : 2.0;
        const lumaDiff = pLuma > refLuma ? pLuma - refLuma : refLuma - pLuma;
        const chromaExcess = pChroma > neutralChromaMax ? pChroma - neutralChromaMax : 0;
        const rd = Math.round(chromaExcess * 2 + lumaDiff * 0.35);
        dRay[idx] = rd > 255 ? 255 : rd;

        if (bestD <= strictThresh && pChroma <= neutralChromaMax + 4) {
          isStrictBg[idx] = 1;
        }
        if (bestD <= coreColorLimit && pChroma <= neutralChromaMax && rawA >= 0.72 && rawA <= 1.24) {
          isCoreBg[idx] = 1;
        }
        if (
          refLuma >= 64 &&
          pChroma <= neutralChromaMax &&
          rawA >= 0.35 &&
          rawA <= 1.15 &&
          lumaDiff <= Math.max(52, refLuma * 0.65)
        ) {
          isShadowBg[idx] = 1;
        }
      }
    }
  }

  return { dColor, dRay, isStrictBg, isCoreBg, isShadowBg };
}

// 4-connected exterior flood fill from image border over allowed pixels.
function exteriorFlood(bgFlag, w, h, queue) {
  const n = w * h;
  const ext = new Uint8Array(n);
  let head = 0;
  let tail = 0;

  for (let x = 0; x < w; x++) {
    const top = x;
    const bot = (h - 1) * w + x;
    if (bgFlag[top] && !ext[top]) {
      ext[top] = 1;
      queue[tail++] = top;
    }
    if (bgFlag[bot] && !ext[bot]) {
      ext[bot] = 1;
      queue[tail++] = bot;
    }
  }
  for (let y = 1; y < h - 1; y++) {
    const l = y * w;
    const r = l + w - 1;
    if (bgFlag[l] && !ext[l]) {
      ext[l] = 1;
      queue[tail++] = l;
    }
    if (bgFlag[r] && !ext[r]) {
      ext[r] = 1;
      queue[tail++] = r;
    }
  }

  while (head < tail) {
    const p = queue[head++];
    const x = p % w;
    const y = (p / w) | 0;
    if (x > 0 && bgFlag[p - 1] && !ext[p - 1]) {
      ext[p - 1] = 1;
      queue[tail++] = p - 1;
    }
    if (x + 1 < w && bgFlag[p + 1] && !ext[p + 1]) {
      ext[p + 1] = 1;
      queue[tail++] = p + 1;
    }
    if (y > 0 && bgFlag[p - w] && !ext[p - w]) {
      ext[p - w] = 1;
      queue[tail++] = p - w;
    }
    if (y + 1 < h && bgFlag[p + w] && !ext[p + w]) {
      ext[p + w] = 1;
      queue[tail++] = p + w;
    }
  }
  return ext;
}

// Retain largest 4-connected foreground component; separately track non-backdrop competing clutter.
function largestComponent(mask, w, h, queue, dRay = null, rayLimit = 0, rgb = null, modes = null, modeLimit = 0) {
  const n = w * h;
  const seen = new Uint8Array(n);
  let bestStart = -1;
  let bestSize = 0;
  let totalFg = 0;
  let nonShadowOther = 0;
  let bestMinX = w;
  let bestMaxX = 0;
  let bestMinY = h;
  let bestMaxY = 0;
  let bestBorderHits = 0;

  const compSizes = [];
  const compIsBorderBackdrop = [];

  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    totalFg++;
    if (seen[i]) continue;
    let head = 0;
    let tail = 0;
    seen[i] = 1;
    queue[tail++] = i;
    let minX = w;
    let maxX = 0;
    let minY = h;
    let maxY = 0;
    let borderHits = 0;
    let bgHits = 0;

    while (head < tail) {
      const p = queue[head++];
      const x = p % w;
      const y = (p / w) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x === 0 || x === w - 1 || y === 0 || y === h - 1) borderHits++;
      if (dRay) {
        let isBgLike = dRay[p] <= rayLimit;
        if (!isBgLike && rgb && modes) {
          const o = p * 3;
          const r = rgb[o];
          const g = rgb[o + 1];
          const b = rgb[o + 2];
          for (let m = 0; m < modes.length; m++) {
            if (rgbDist(r, g, b, modes[m].r, modes[m].g, modes[m].b) <= modeLimit) {
              isBgLike = true;
              break;
            }
          }
        }
        if (isBgLike) bgHits++;
      }
      if (x > 0 && mask[p - 1] && !seen[p - 1]) {
        seen[p - 1] = 1;
        queue[tail++] = p - 1;
      }
      if (x + 1 < w && mask[p + 1] && !seen[p + 1]) {
        seen[p + 1] = 1;
        queue[tail++] = p + 1;
      }
      if (y > 0 && mask[p - w] && !seen[p - w]) {
        seen[p - w] = 1;
        queue[tail++] = p - w;
      }
      if (y + 1 < h && mask[p + w] && !seen[p + w]) {
        seen[p + w] = 1;
        queue[tail++] = p + w;
      }
    }

    const isBackdropIsland = dRay && ((borderHits > 0 && bgHits >= tail * 0.55) || bgHits >= tail * 0.70);
    compSizes.push(tail);
    compIsBorderBackdrop.push(isBackdropIsland ? 1 : 0);

    if (tail > bestSize) {
      bestSize = tail;
      bestStart = i;
      bestMinX = minX;
      bestMaxX = maxX;
      bestMinY = minY;
      bestMaxY = maxY;
      bestBorderHits = borderHits;
    }
  }

  for (let c = 0; c < compSizes.length; c++) {
    if (compSizes[c] !== bestSize && !compIsBorderBackdrop[c]) {
      nonShadowOther += compSizes[c];
    }
  }

  const out = new Uint8Array(n);
  if (bestStart < 0) {
    return { mask: out, size: 0, totalFg, nonShadowOther: 0, minX: 0, maxX: 0, minY: 0, maxY: 0, borderHits: 0 };
  }

  let head = 0;
  let tail = 0;
  out[bestStart] = 255;
  queue[tail++] = bestStart;
  while (head < tail) {
    const p = queue[head++];
    const x = p % w;
    const y = (p / w) | 0;
    if (x > 0 && mask[p - 1] && !out[p - 1]) {
      out[p - 1] = 255;
      queue[tail++] = p - 1;
    }
    if (x + 1 < w && mask[p + 1] && !out[p + 1]) {
      out[p + 1] = 255;
      queue[tail++] = p + 1;
    }
    if (y > 0 && mask[p - w] && !out[p - w]) {
      out[p - w] = 255;
      queue[tail++] = p - w;
    }
    if (y + 1 < h && mask[p + w] && !out[p + w]) {
      out[p + w] = 255;
      queue[tail++] = p + w;
    }
  }

  return {
    mask: out,
    size: bestSize,
    totalFg,
    nonShadowOther,
    minX: bestMinX,
    maxX: bestMaxX,
    minY: bestMinY,
    maxY: bestMaxY,
    borderHits: bestBorderHits,
  };
}

// Peel 1-pixel semi-transparent background fringe clinging to boundary without severing thin legs/handles.
function refineBoundary(mask, dColor, dRay, model, w, h) {
  const out = new Uint8Array(mask);
  const { strictThresh, rayThresh, dom } = model;
  const haloLimit = Math.min(44, strictThresh + 10);
  const haloRay = Math.min(22, rayThresh + 3);

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      if (!mask[i]) continue;
      if (mask[i - 1] && mask[i + 1] && mask[i - w] && mask[i + w]) continue;
      const bgLike = dom.chromatic
        ? dRay[i] <= haloRay && dColor[i] <= haloLimit
        : dColor[i] <= strictThresh;
      if (!bgLike) continue;
      const bgN =
        (mask[i - 1] ? 0 : 1) +
        (mask[i + 1] ? 0 : 1) +
        (mask[i - w] ? 0 : 1) +
        (mask[i + w] ? 0 : 1);
      if (bgN >= 2) {
        if ((mask[i - 1] && mask[i + 1]) || (mask[i - w] && mask[i + w])) continue;
        out[i] = 0;
      }
    }
  }
  return out;
}

// Measure flanking high-contrast foreground projections on both sides of a region.
function measureFlankingSupport(
  mask,
  candLabel,
  labelId,
  dColor,
  dRay,
  isShadowBg,
  dom,
  minX,
  maxX,
  minY,
  maxY,
  objBox,
  w,
  h,
  supportThresh,
) {
  const gw = maxX - minX + 1;
  const gh = maxY - minY + 1;
  const objW = objBox.maxX - objBox.minX + 1;
  const objH = objBox.maxY - objBox.minY + 1;
  const minSupRun = Math.max(2, Math.round(Math.min(objW, objH) * 0.015));

  const isStrongFg = (idx) => {
    if (!mask[idx] || isShadowBg[idx] || (candLabel && candLabel[idx] === labelId)) return false;
    return dom.chromatic ? dRay[idx] >= supportThresh || dColor[idx] >= supportThresh + 12 : dColor[idx] >= supportThresh;
  };

  let hFlankedRows = 0;
  let minWallL = w;
  let minWallR = w;
  for (let y = minY; y <= maxY; y++) {
    const row = y * w;
    let cL = -1;
    let cR = -1;
    for (let x = minX; x <= maxX; x++) {
      if (!candLabel || candLabel[row + x] === labelId) {
        if (cL < 0) cL = x;
        cR = x;
      }
    }
    if (cL < 0) continue;
    let leftRun = 0;
    let wl = 0;
    for (let x = cL - 1; x >= objBox.minX; x--) {
      if (mask[row + x]) wl++;
      else if (wl > 0) break;
      if (isStrongFg(row + x)) leftRun++;
    }
    let rightRun = 0;
    let wr = 0;
    for (let x = cR + 1; x <= objBox.maxX; x++) {
      if (mask[row + x]) wr++;
      else if (wr > 0) break;
      if (isStrongFg(row + x)) rightRun++;
    }
    if (leftRun >= minSupRun && rightRun >= minSupRun) hFlankedRows++;
    if (wl > 0 && wl < minWallL) minWallL = wl;
    if (wr > 0 && wr < minWallR) minWallR = wr;
  }
  const hFlankFrac = hFlankedRows / Math.max(1, gh);

  let vFlankedCols = 0;
  let minWallT = h;
  let minWallB = h;
  for (let x = minX; x <= maxX; x++) {
    let cT = -1;
    let cB = -1;
    for (let y = minY; y <= maxY; y++) {
      if (!candLabel || candLabel[y * w + x] === labelId) {
        if (cT < 0) cT = y;
        cB = y;
      }
    }
    if (cT < 0) continue;
    let topRun = 0;
    let wt = 0;
    for (let y = cT - 1; y >= objBox.minY; y--) {
      if (mask[y * w + x]) wt++;
      else if (wt > 0) break;
      if (isStrongFg(y * w + x)) topRun++;
    }
    let botRun = 0;
    let wb = 0;
    for (let y = cB + 1; y <= objBox.maxY; y++) {
      if (mask[y * w + x]) wb++;
      else if (wb > 0) break;
      if (isStrongFg(y * w + x)) botRun++;
    }
    if (topRun >= minSupRun && botRun >= minSupRun) vFlankedCols++;
    if (wt > 0 && wt < minWallT) minWallT = wt;
    if (wb > 0 && wb < minWallB) minWallB = wb;
  }
  const vFlankFrac = vFlankedCols / Math.max(1, gw);

  const orient = hFlankFrac >= vFlankFrac ? "horizontal" : "vertical";
  const flankFrac = Math.max(hFlankFrac, vFlankFrac);

  return {
    orient,
    flankFrac,
    hFlankFrac,
    vFlankFrac,
    openingSpan: orient === "horizontal" ? gw : gh,
    penetration: orient === "horizontal" ? gh : gw,
    wallL: minWallL < w ? minWallL : 0,
    wallR: minWallR < w ? minWallR : 0,
    wallT: minWallT < h ? minWallT : 0,
    wallB: minWallB < h ? minWallB : 0,
  };
}

// Verify whether an enclosed background-colored candidate sits inside a protruding
// thin loop (e.g., handle/arch) or hollow ring rather than interior artwork on a solid body.
function checkLoopGeometry(mask, minX, maxX, minY, maxY, objBox, w, h, flank) {
  const objW = objBox.maxX - objBox.minX + 1;
  const objH = objBox.maxY - objBox.minY + 1;
  const maxObj = Math.max(objW, objH);
  const gw = maxX - minX + 1;
  const gh = maxY - minY + 1;
  const thinLimit = Math.max(5, maxObj * 0.14);

  // Case A: Hollow ring / donut — all four bounding walls are thin relative to the opening.
  const maxWall = Math.max(flank.wallL, flank.wallR, flank.wallT, flank.wallB);
  const minWall = Math.min(flank.wallL, flank.wallR, flank.wallT, flank.wallB);
  if (minWall >= 2 && maxWall <= Math.max(10, maxObj * 0.24) && Math.min(gw, gh) >= Math.max(6, maxObj * 0.14)) {
    return true;
  }

  // Case B: Protruding thin loop on any side (+X, -X, -Y, +Y):
  // The thin side wall must protrude OUTSIDE the silhouette profile beyond the opening's span.
  // A painted background-colored dot near a flat/convex wall fails because the outer edge doesn't step out.
  const probeBand = Math.max(4, Math.round(maxObj * 0.08));

  // Right (+X) protrusion
  if (flank.wallR >= 2 && flank.wallR <= thinLimit && maxX + flank.wallR >= objBox.maxX - 8) {
    let midR = 0;
    for (let y = minY; y <= maxY; y++) {
      for (let x = objBox.maxX; x >= objBox.minX; x--) {
        if (mask[y * w + x]) {
          if (x > midR) midR = x;
          break;
        }
      }
    }
    let outR = 0;
    let outCnt = 0;
    for (let y = Math.max(objBox.minY, minY - probeBand * 3); y < Math.max(objBox.minY, minY - probeBand); y++) {
      for (let x = objBox.maxX; x >= objBox.minX; x--) {
        if (mask[y * w + x]) {
          outR += x;
          outCnt++;
          break;
        }
      }
    }
    for (let y = Math.min(objBox.maxY, maxY + probeBand); y <= Math.min(objBox.maxY, maxY + probeBand * 3); y++) {
      for (let x = objBox.maxX; x >= objBox.minX; x--) {
        if (mask[y * w + x]) {
          outR += x;
          outCnt++;
          break;
        }
      }
    }
    if (outCnt >= 4 && midR - outR / outCnt >= Math.max(4, gw * 0.4)) return true;
  }

  // Left (-X) protrusion
  if (flank.wallL >= 2 && flank.wallL <= thinLimit && minX - flank.wallL <= objBox.minX + 8) {
    let midL = w;
    for (let y = minY; y <= maxY; y++) {
      for (let x = objBox.minX; x <= objBox.maxX; x++) {
        if (mask[y * w + x]) {
          if (x < midL) midL = x;
          break;
        }
      }
    }
    let outL = 0;
    let outCnt = 0;
    for (let y = Math.max(objBox.minY, minY - probeBand * 3); y < Math.max(objBox.minY, minY - probeBand); y++) {
      for (let x = objBox.minX; x <= objBox.maxX; x++) {
        if (mask[y * w + x]) {
          outL += x;
          outCnt++;
          break;
        }
      }
    }
    for (let y = Math.min(objBox.maxY, maxY + probeBand); y <= Math.min(objBox.maxY, maxY + probeBand * 3); y++) {
      for (let x = objBox.minX; x <= objBox.maxX; x++) {
        if (mask[y * w + x]) {
          outL += x;
          outCnt++;
          break;
        }
      }
    }
    if (outCnt >= 4 && outL / outCnt - midL >= Math.max(4, gw * 0.4)) return true;
  }

  // Top (-Y) protrusion
  if (flank.wallT >= 2 && flank.wallT <= thinLimit && minY - flank.wallT <= objBox.minY + 8) {
    let midT = h;
    for (let x = minX; x <= maxX; x++) {
      for (let y = objBox.minY; y <= objBox.maxY; y++) {
        if (mask[y * w + x]) {
          if (y < midT) midT = y;
          break;
        }
      }
    }
    let outT = 0;
    let outCnt = 0;
    for (let x = Math.max(objBox.minX, minX - probeBand * 3); x < Math.max(objBox.minX, minX - probeBand); x++) {
      for (let y = objBox.minY; y <= objBox.maxY; y++) {
        if (mask[y * w + x]) {
          outT += y;
          outCnt++;
          break;
        }
      }
    }
    for (let x = Math.min(objBox.maxX, maxX + probeBand); x <= Math.min(objBox.maxX, maxX + probeBand * 3); x++) {
      for (let y = objBox.minY; y <= objBox.maxY; y++) {
        if (mask[y * w + x]) {
          outT += y;
          outCnt++;
          break;
        }
      }
    }
    if (outCnt >= 4 && outT / outCnt - midT >= Math.max(4, gh * 0.4)) return true;
  }

  // Bottom (+Y) protrusion
  if (flank.wallB >= 2 && flank.wallB <= thinLimit && maxY + flank.wallB >= objBox.maxY - 8) {
    let midB = 0;
    for (let x = minX; x <= maxX; x++) {
      for (let y = objBox.maxY; y >= objBox.minY; y--) {
        if (mask[y * w + x]) {
          if (y > midB) midB = y;
          break;
        }
      }
    }
    let outB = 0;
    let outCnt = 0;
    for (let x = Math.max(objBox.minX, minX - probeBand * 3); x < Math.max(objBox.minX, minX - probeBand); x++) {
      for (let y = objBox.maxY; y >= objBox.minY; y--) {
        if (mask[y * w + x]) {
          outB += y;
          outCnt++;
          break;
        }
      }
    }
    for (let x = Math.min(objBox.maxX, maxX + probeBand); x <= Math.min(objBox.maxX, maxX + probeBand * 3); x++) {
      for (let y = objBox.maxY; y >= objBox.minY; y--) {
        if (mask[y * w + x]) {
          outB += y;
          outCnt++;
          break;
        }
      }
    }
    if (outCnt >= 4 && midB - outB / outCnt >= Math.max(4, gh * 0.4)) return true;
  }

  return false;
}

// Detect genuine deep exterior undercuts strictly between two separated high-contrast
// projections in `mask` (horizontal row-flanked OR vertical col-flanked bays).
function detectExteriorUndercuts(rgb, mask, box, dColor, dRay, isCoreBg, isShadowBg, model, w, h, queue, supportThresh) {
  const n = w * h;
  const objW = box.maxX - box.minX + 1;
  const objH = box.maxY - box.minY + 1;
  const fgArea = box.size;
  const bays = [];
  const bayFlag = new Uint8Array(n);
  const seen = new Uint8Array(n);

  for (let axis = 0; axis < 2; axis++) {
    const isHoriz = axis === 0;
    if (axis > 0) {
      bayFlag.fill(0);
      seen.fill(0);
    }
    if (isHoriz) {
      for (let y = box.minY; y <= box.maxY; y++) {
        const row = y * w;
        let first = -1;
        let last = -1;
        for (let x = box.minX; x <= box.maxX; x++) {
          if (mask[row + x]) {
            if (first < 0) first = x;
            last = x;
          }
        }
        if (first >= 0 && last > first + 4) {
          for (let x = first + 1; x < last; x++) {
            if (!mask[row + x]) bayFlag[row + x] = 1;
          }
        }
      }
    } else {
      for (let x = box.minX; x <= box.maxX; x++) {
        let first = -1;
        let last = -1;
        for (let y = box.minY; y <= box.maxY; y++) {
          if (mask[y * w + x]) {
            if (first < 0) first = y;
            last = y;
          }
        }
        if (first >= 0 && last > first + 4) {
          for (let y = first + 1; y < last; y++) {
            if (!mask[y * w + x]) bayFlag[y * w + x] = 1;
          }
        }
      }
    }

    const minPen = Math.max(8, Math.round((isHoriz ? objH : objW) * 0.14));
    const minSpan = Math.max(5, Math.round((isHoriz ? objW : objH) * 0.08));
    const minArea = Math.max(64, Math.round(fgArea * 0.025));

    for (let sy = box.minY; sy <= box.maxY; sy++) {
      const sRow = sy * w;
      for (let sx = box.minX; sx <= box.maxX; sx++) {
        const start = sRow + sx;
        if (!bayFlag[start] || seen[start]) continue;
      let head = 0;
      let tail = 0;
      seen[start] = 1;
      queue[tail++] = start;
      let minX = w;
      let maxX = 0;
      let minY = h;
      let maxY = 0;
      let coreCnt = 0;
      let mouthTouch = 0;
      let rimSum = 0;
      let rimCnt = 0;

      while (head < tail) {
        const p = queue[head++];
        const x = p % w;
        const y = (p / w) | 0;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (isCoreBg[p] || isShadowBg[p]) coreCnt++;

        // Neighbors
        if (x > 0) {
          const q = p - 1;
          if (bayFlag[q]) {
            if (!seen[q]) {
              seen[q] = 1;
              queue[tail++] = q;
            }
          } else if (mask[q]) {
            rimSum += edgeContrast(rgb, p, q);
            rimCnt++;
          } else {
            mouthTouch++;
          }
        }
        if (x + 1 < w) {
          const q = p + 1;
          if (bayFlag[q]) {
            if (!seen[q]) {
              seen[q] = 1;
              queue[tail++] = q;
            }
          } else if (mask[q]) {
            rimSum += edgeContrast(rgb, p, q);
            rimCnt++;
          } else {
            mouthTouch++;
          }
        }
        if (y > 0) {
          const q = p - w;
          if (bayFlag[q]) {
            if (!seen[q]) {
              seen[q] = 1;
              queue[tail++] = q;
            }
          } else if (mask[q]) {
            rimSum += edgeContrast(rgb, p, q);
            rimCnt++;
          } else {
            mouthTouch++;
          }
        }
        if (y + 1 < h) {
          const q = p + w;
          if (bayFlag[q]) {
            if (!seen[q]) {
              seen[q] = 1;
              queue[tail++] = q;
            }
          } else if (mask[q]) {
            rimSum += edgeContrast(rgb, p, q);
            rimCnt++;
          } else {
            mouthTouch++;
          }
        }
      }

      const area = tail;
      if (area < minArea || mouthTouch < 4) continue;
      const gw = maxX - minX + 1;
      const gh = maxY - minY + 1;
      const pen = isHoriz ? gh : gw;
      const span = isHoriz ? gw : gh;
      if (pen < minPen || span < minSpan) continue;
      const coreFrac = coreCnt / area;
      const meanRim = rimCnt > 0 ? rimSum / rimCnt : 0;
      if (coreFrac < 0.72 || meanRim < 26) continue;

      // Verify genuine non-shadow, high-contrast foreground projections flanking BOTH sides along the bay.
      const minSup = Math.max(2, Math.round(Math.min(objW, objH) * 0.015));
      let flankedLines = 0;
      const totalLines = isHoriz ? gh : gw;
      const strongSup = (idx) =>
        mask[idx] &&
        !isShadowBg[idx] &&
        (model.dom.chromatic ? dRay[idx] >= supportThresh || dColor[idx] >= supportThresh + 12 : dColor[idx] >= supportThresh);
      if (isHoriz) {
        for (let y = minY; y <= maxY; y++) {
          const row = y * w;
          let leftOk = 0;
          let rightOk = 0;
          for (let x = minX - 1; x >= box.minX; x--) {
            if (strongSup(row + x)) {
              leftOk++;
              if (leftOk >= minSup) break;
            }
          }
          for (let x = maxX + 1; x <= box.maxX; x++) {
            if (strongSup(row + x)) {
              rightOk++;
              if (rightOk >= minSup) break;
            }
          }
          if (leftOk >= minSup && rightOk >= minSup) flankedLines++;
        }
      } else {
        for (let x = minX; x <= maxX; x++) {
          let topOk = 0;
          let botOk = 0;
          for (let y = minY - 1; y >= box.minY; y--) {
            if (strongSup(y * w + x)) {
              topOk++;
              if (topOk >= minSup) break;
            }
          }
          for (let y = maxY + 1; y <= box.maxY; y++) {
            if (strongSup(y * w + x)) {
              botOk++;
              if (botOk >= minSup) break;
            }
          }
          if (topOk >= minSup && botOk >= minSup) flankedLines++;
        }
      }

      const flankFrac = flankedLines / Math.max(1, totalLines);
      if (flankFrac < 0.65) continue;

      const quality =
        0.35 * clamp(coreFrac / 0.9, 0, 1) +
        0.35 * clamp((flankFrac - 0.55) / 0.4, 0, 1) +
        0.15 * clamp(pen / (isHoriz ? objH * 0.35 : objW * 0.35), 0, 1) +
        0.15 * clamp((meanRim - 20) / 45, 0, 1);

      bays.push({
        axis: isHoriz ? "horizontal" : "vertical",
        area,
        pen,
        span,
        coreFrac,
        flankFrac,
        meanRim,
        quality,
      });
      }
    }
  }

  return bays;
}

/**
 * Detect and reopen foreground bridges closing exterior gaps or real thin-protrusion
 * openings on a single-photo RGB image.
 *
 * @param {Uint8Array} rgb Interleaved 8-bit RGB buffer (length === width * height * 3).
 * @param {number} width Image width in pixels (48..512).
 * @param {number} height Image height in pixels (48..512).
 * @returns {null | { mask: Uint8Array, confidence: number, evidence: Record<string, number> }}
 */
export function proposeGaps(rgb, width, height) {
  if (
    !(rgb instanceof Uint8Array) ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < MIN_SIDE ||
    height < MIN_SIDE ||
    width > MAX_LONG_AXIS ||
    height > MAX_LONG_AXIS ||
    rgb.length !== width * height * 3
  ) {
    return null;
  }

  const w = width;
  const h = height;
  const n = w * h;
  const minDim = w < h ? w : h;

  // 1. Fit palette-agnostic perimeter background model; abstain on weak/cluttered surrounds.
  const model = fitBorderModel(rgb, w, h);
  if (!model) return null;
  if (model.borderSupport < 0.74 || model.borderClutter > 0.14 || model.borderMad > 22) {
    return null;
  }

  // 2. Single-pass pixel classification.
  const { dColor, dRay, isStrictBg, isCoreBg, isShadowBg } = classifyPixels(rgb, w, h, model);

  // Reusable BFS queue buffer across floods & component scans.
  const queue = new Int32Array(n);

  // 3. Exterior flood over strict ray+color background -> clean initial silhouette.
  const extStrict = exteriorFlood(isStrictBg, w, h, queue);
  const rawFg = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!extStrict[i]) rawFg[i] = 255;
  }
  const base = largestComponent(
    rawFg,
    w,
    h,
    queue,
    dRay,
    Math.min(28, model.rayThresh + 8),
    rgb,
    model.modes,
    Math.min(48, model.strictThresh + 18),
  );
  const baseArea = base.size;
  if (baseArea < n * 0.025 || baseArea > n * 0.85) return null;

  // Reject clipped/cutoff subjects touching substantial portions of the frame perimeter.
  const perimLen = 2 * (w + h);
  if (base.borderHits > Math.max(4, Math.round(perimLen * 0.04))) return null;

  // Reject multi-object clutter scenes (ignoring border-touching background shadow folds).
  if (base.nonShadowOther > baseArea * 0.22) return null;

  const objW = base.maxX - base.minX + 1;
  const objH = base.maxY - base.minY + 1;
  if (objW < 24 || objH < 24) return null;

  // Foreground-vs-background contrast gate (abstain on low-contrast hazy subjects).
  const fgSamples = new Int32Array(Math.min(4096, baseArea));
  let fgSampleCount = 0;
  const step = Math.max(1, (baseArea / 2048) | 0);
  let seenFg = 0;
  for (let i = 0; i < n; i++) {
    if (!base.mask[i]) continue;
    if (seenFg % step === 0 && fgSampleCount < fgSamples.length) {
      fgSamples[fgSampleCount++] = model.dom.chromatic ? Math.max(dRay[i], dColor[i] >> 1) : dColor[i];
    }
    seenFg++;
  }
  const fgContrastMed = quickMedianInt(fgSamples, fgSampleCount);
  if (fgContrastMed < Math.max(24, model.strictThresh + 10)) return null;

  // 4. Stage A: Reopen bridged exterior bays & enclosed thin-protrusion openings still inside base.mask.
  const candFlag = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (base.mask[i] && (isCoreBg[i] || isShadowBg[i])) candFlag[i] = 1;
  }

  const candLabel = new Int32Array(n);
  const trialQueue = new Int32Array(n);
  const supportThresh = Math.max(22, Math.min(46, Math.round(fgContrastMed * 0.55)));
  const minBayArea = Math.max(28, Math.round(baseArea * 0.006));
  const minLoopArea = Math.max(24, Math.round(baseArea * 0.004));
  const maxSingleGapArea = Math.round(baseArea * 0.42);

  let nextLabel = 0;
  const interiorAccepted = [];
  let interiorRemoved = 0;
  let bridgedBayCount = 0;
  let enclosedLoopCount = 0;

  for (let start = 0; start < n; start++) {
    if (!candFlag[start] || candLabel[start]) continue;
    const lbl = ++nextLabel;
    let head = 0;
    let tail = 0;
    candLabel[start] = lbl;
    queue[tail++] = start;

    let minX = w;
    let maxX = 0;
    let minY = h;
    let maxY = 0;
    let coreCnt = 0;
    let strictCoreCnt = 0;
    let extTouch = 0;
    let borderTouch = 0;
    let rimContrastSum = 0;
    let rimCount = 0;

    while (head < tail) {
      const p = queue[head++];
      const x = p % w;
      const y = (p / w) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x === 0 || x === w - 1 || y === 0 || y === h - 1) borderTouch++;
      if (isCoreBg[p]) {
        coreCnt++;
        if (dColor[p] <= model.strictThresh) strictCoreCnt++;
      }

      if (x > 0) {
        const q = p - 1;
        if (!base.mask[q]) extTouch++;
        else if (candFlag[q]) {
          if (!candLabel[q]) {
            candLabel[q] = lbl;
            queue[tail++] = q;
          }
        } else {
          rimContrastSum += edgeContrast(rgb, p, q);
          rimCount++;
        }
      }
      if (x + 1 < w) {
        const q = p + 1;
        if (!base.mask[q]) extTouch++;
        else if (candFlag[q]) {
          if (!candLabel[q]) {
            candLabel[q] = lbl;
            queue[tail++] = q;
          }
        } else {
          rimContrastSum += edgeContrast(rgb, p, q);
          rimCount++;
        }
      }
      if (y > 0) {
        const q = p - w;
        if (!base.mask[q]) extTouch++;
        else if (candFlag[q]) {
          if (!candLabel[q]) {
            candLabel[q] = lbl;
            queue[tail++] = q;
          }
        } else {
          rimContrastSum += edgeContrast(rgb, p, q);
          rimCount++;
        }
      }
      if (y + 1 < h) {
        const q = p + w;
        if (!base.mask[q]) extTouch++;
        else if (candFlag[q]) {
          if (!candLabel[q]) {
            candLabel[q] = lbl;
            queue[tail++] = q;
          }
        } else {
          rimContrastSum += edgeContrast(rgb, p, q);
          rimCount++;
        }
      }
    }

    const area = tail;
    if (borderTouch > 0 || area > maxSingleGapArea) continue;
    const gw = maxX - minX + 1;
    const gh = maxY - minY + 1;
    if (gw < 4 || gh < 4) continue;
    const fillRatio = area / (gw * gh);
    const coreFrac = coreCnt / area;
    const strictCoreFrac = strictCoreCnt / area;
    const meanRimContrast = rimCount > 0 ? rimContrastSum / rimCount : 0;

    if (coreCnt < 16 || meanRimContrast < 22) continue;

    const flank = measureFlankingSupport(
      base.mask,
      candLabel,
      lbl,
      dColor,
      dRay,
      isShadowBg,
      model.dom,
      minX,
      maxX,
      minY,
      maxY,
      base,
      w,
      h,
      supportThresh,
    );

    let kind = null;
    let gapQuality = 0;

    if (extTouch >= 3) {
      // Bridged exterior bay (e.g. shadow-closed arch/leg mouth on chromatic or neutral backdrop).
      const refSpan = flank.orient === "horizontal" ? objH : objW;
      const crossSpan = flank.orient === "horizontal" ? objW : objH;
      const minPen = Math.max(6, Math.round(refSpan * 0.085));
      const minOpen = Math.max(4, Math.round(crossSpan * 0.045));
      const minCoreF = model.dom.chromatic ? 0.38 : 0.48;
      const minStrictBay = model.dom.chromatic ? 0.28 : 0.40;
      const enclosureRatio = rimCount / Math.max(1, rimCount + extTouch);

      if (
        area >= minBayArea &&
        coreFrac >= minCoreF &&
        strictCoreFrac >= minStrictBay &&
        flank.penetration >= minPen &&
        flank.openingSpan >= minOpen &&
        flank.flankFrac >= 0.52 &&
        enclosureRatio >= 0.42 &&
        fillRatio >= 0.25 &&
        meanRimContrast >= 26
      ) {
        kind = "bridged_bay";
        gapQuality =
          0.35 * clamp(coreFrac / 0.75, 0, 1) +
          0.35 * clamp((flank.flankFrac - 0.45) / 0.45, 0, 1) +
          0.15 * clamp(enclosureRatio / 0.75, 0, 1) +
          0.15 * clamp((meanRimContrast - 20) / 45, 0, 1);
      }
    } else if (extTouch === 0) {
      // Enclosed real opening bounded by a thin protruding loop / hollow ring.
      const isLoop = checkLoopGeometry(base.mask, minX, maxX, minY, maxY, base, w, h, flank);
      const strictMin = model.dom.chromatic ? 0.62 : 0.72;
      if (
        isLoop &&
        area >= minLoopArea &&
        area <= maxSingleGapArea &&
        coreFrac >= 0.75 &&
        strictCoreFrac >= strictMin &&
        fillRatio >= 0.38 &&
        flank.hFlankFrac >= 0.75 &&
        flank.vFlankFrac >= 0.75 &&
        meanRimContrast >= 36
      ) {
        kind = "enclosed_opening";
        gapQuality =
          0.4 * clamp(strictCoreFrac / 0.9, 0, 1) +
          0.3 * clamp(coreFrac / 0.9, 0, 1) +
          0.3 * clamp((meanRimContrast - 30) / 50, 0, 1);
      }
    }

    if (!kind) continue;

    // Individual non-severance check (must not split subject into disconnected fragments).
    const trial = new Uint8Array(base.mask);
    for (let k = 0; k < area; k++) trial[queue[k]] = 0;
    const after = largestComponent(trial, w, h, trialQueue);
    if (after.size < Math.round((baseArea - area) * 0.965) || after.size < n * 0.02) continue;

    const pixels = new Int32Array(area);
    for (let k = 0; k < area; k++) pixels[k] = queue[k];
    interiorAccepted.push({
      kind,
      area,
      coreFrac,
      flankFrac: flank.flankFrac,
      meanRimContrast,
      quality: gapQuality,
      pixels,
    });
    if (kind === "bridged_bay") bridgedBayCount++;
    else enclosedLoopCount++;
    interiorRemoved += area;
  }

  if (interiorRemoved > baseArea * 0.45) return null;

  // Apply interior reopenings to obtain candidate full mask.
  const combined = new Uint8Array(base.mask);
  for (let g = 0; g < interiorAccepted.length; g++) {
    const px = interiorAccepted[g].pixels;
    for (let k = 0; k < px.length; k++) combined[px[k]] = 0;
  }

  const refined = refineBoundary(combined, dColor, dRay, model, w, h);
  let finalComp = largestComponent(refined, w, h, queue);
  const nonGapBase = baseArea - interiorRemoved;
  if (finalComp.size < nonGapBase * 0.92 || finalComp.size < n * 0.02) {
    const safeComp = largestComponent(combined, w, h, queue);
    if (safeComp.size < nonGapBase * 0.95 || safeComp.size < n * 0.02) return null;
    finalComp = safeComp;
  }

  // 5. Stage B: Detect deep exterior undercuts cleanly opened between separated projections
  // (e.g., legs/arches/stands where contrast-barrier flood closes the mouth while our ray/color
  // mask cleanly keeps the bay open).
  const openUndercuts = detectExteriorUndercuts(
    rgb,
    finalComp.mask,
    finalComp,
    dColor,
    dRay,
    isCoreBg,
    isShadowBg,
    model,
    w,
    h,
    queue,
    supportThresh,
  );

  if (interiorAccepted.length === 0 && openUndercuts.length === 0) return null;

  // Measure total structural gap area (interior reopened + verified open exterior undercuts).
  let openBayArea = 0;
  let weightedQuality = 0;
  let totalEvidenceArea = 0;
  let maxFlank = 0;
  let coreWeighted = 0;
  let rimWeighted = 0;

  for (let g = 0; g < interiorAccepted.length; g++) {
    const ag = interiorAccepted[g];
    weightedQuality += ag.quality * ag.area;
    totalEvidenceArea += ag.area;
    if (ag.flankFrac > maxFlank) maxFlank = ag.flankFrac;
    coreWeighted += ag.coreFrac * ag.area;
    rimWeighted += ag.meanRimContrast * ag.area;
  }
  for (let u = 0; u < openUndercuts.length; u++) {
    const bay = openUndercuts[u];
    openBayArea += bay.area;
    weightedQuality += bay.quality * bay.area;
    totalEvidenceArea += bay.area;
    if (bay.flankFrac > maxFlank) maxFlank = bay.flankFrac;
    coreWeighted += bay.coreFrac * bay.area;
    rimWeighted += bay.meanRim * bay.area;
  }

  // Also compute color-only-vs-final gap pixels (quantifies how much shadow bridge was directly cut).
  let shadowBridgeCut = 0;
  for (let i = 0; i < n; i++) {
    if (!finalComp.mask[i] && dColor[i] > model.strictThresh && (isStrictBg[i] || isShadowBg[i])) {
      // Count only inside object's bounding box
      const y = (i / w) | 0;
      const x = i - y * w;
      if (x >= finalComp.minX && x <= finalComp.maxX && y >= finalComp.minY && y <= finalComp.maxY) {
        shadowBridgeCut++;
      }
    }
  }

  const meanQuality = totalEvidenceArea > 0 ? weightedQuality / totalEvidenceArea : 0;
  const meanCoreRatio = totalEvidenceArea > 0 ? coreWeighted / totalEvidenceArea : 0;
  const meanRimContrast = totalEvidenceArea > 0 ? rimWeighted / totalEvidenceArea : 0;
  const bgScore = clamp((model.borderSupport - 0.72) / 0.25, 0, 1);
  const contrastScore = clamp((fgContrastMed - 22) / 55, 0, 1);
  const confidence = round4(clamp(0.55 * meanQuality + 0.25 * bgScore + 0.2 * contrastScore, 0.05, 0.99));

  if (confidence < 0.45) return null;

  return {
    mask: finalComp.mask,
    confidence,
    evidence: {
      width: w,
      height: h,
      gapCount: interiorAccepted.length + openUndercuts.length,
      bridgedBayCount,
      openUndercutCount: openUndercuts.length,
      enclosedOpeningCount: enclosedLoopCount,
      baseForegroundPixels: baseArea,
      finalForegroundPixels: finalComp.size,
      reopenedInteriorPixels: interiorRemoved,
      openUndercutPixels: openBayArea,
      shadowBridgePixelsInBox: shadowBridgeCut,
      gapAreaFraction: round4((interiorRemoved + openBayArea) / finalComp.size),
      coreBackdropFraction: round4(meanCoreRatio),
      maxFlankingSupport: round4(maxFlank),
      meanRimContrast: round4(meanRimContrast),
      borderSupport: round4(model.borderSupport),
      borderMad: model.borderMad,
      foregroundContrastMedian: fgContrastMed,
      chromaticBackdrop: model.dom.chromatic ? 1 : 0,
      minDim,
    },
  };
}
