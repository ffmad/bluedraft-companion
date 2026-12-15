/**
 * BlueDraft Local Visual Cue v2: Multi-Scale Repeating-Band Detector & Locator (`repeating-bands.mjs`)
 *
 * Small, deterministic, zero-dependency JS analyzer operating on upright square sRGB `scaleFill`
 * RGB24 rasters `rgb96` (96x96 = 27,648 B) and `rgb256` (256x256 = 196,608 B) from `bd-vision-encode`.
 *
 * Algorithm:
 * 1. Uniform-border flood-fill + separable interior erosion + 2D prefix sums (O(1) interior tile checks)
 *    prevent studio/turntable silhouettes from leaking 1/k^2 step-edge energy into interior descriptors.
 * 2. 4-level 2D Radix-2 FFT pyramid (`rgb256` @ 1.0x/1.5x + `rgb96` @ 1.0x/1.5x, 32x32 Hann tiles on
 *    plane-detrended log-value `log(max(R,G,B) + 0.04)`) with radial valley prominence, orthogonal-wedge
 *    rejection, bilinear 3-band persistence, and 3-third envelope uniformity.
 * 3. Cross-scale spatial/orientation/frequency clustering groups coherent tiles into candidate band regions.
 * 4. Complex quadrature demodulation (lock-in envelope) on `rgb256` extracts a pixel-tight normalized
 *    `[x, y, w, h]` locator and wave-normal projected `repeatCount`.
 * 5. Explicit ink / text / shadow vs. shaded-relief separation inside the localized region:
 *    - Orthogonal-to-mean-RGB frequency-locked chromaticity (`orthoChromaRatio` at `f_star` and `f_star/2`)
 *      with zero `1/s` dark-shadow blowup separates chromatic ink/labels/plaid/color-coded patterns.
 *    - Full-resolution `rgb256` directional gradient ratio along vs. across bands (`alongAcrossRatio`
 *      and `alongAcrossDarkRatio`) separates printed text lines and 2D grids from continuous grooves/ribs.
 *    - Weber log-contrast floor (`logContrastSpan`) rejects faint glaze/JPEG ripples while preserving
 *      dark materials; bimodal step check (`linContrastSpan`, `midToneFraction`, `bimodalTailFraction`)
 *      flags extreme binary black/white ink, barcodes, animal stripes, or hard cast shadows.
 *
 * Epistemic contract:
 * - Reports ONLY visible 2D image-space evidence, tight localization, and explicit abstention/absence guards.
 * - NEVER claims 3D topology, object identity, physical measurement, or material from a single photo.
 * - Explicitly notes that smoothly shaded achromatic painted stripes or soft-penumbra cast shadows
 *   cannot be separated from 3D relief in a single monocular RGB photo without alternate-view evidence.
 */

export const DETECTOR_VERSION = "repeating-bands-v2";

const N96 = 96;
const N256 = 256;
const BYTES_96 = N96 * N96 * 3;
const BYTES_256 = N256 * N256 * 3;
const M = 32;
const HALF = M >> 1;
const HALF1 = HALF + 1;
const M2 = M * M;

export const DEFAULT_THRESHOLDS = Object.freeze({
  presentScore: 0.34,
  ambiguousScore: 0.16,
  chromaticTriggerScore: 0.22,
  minDistinctSupport: 2,
  minRepeatCount: 4,
  minLogContrast: 0.28,
  maxAchromaticChromaRatio: 0.36,
  minRibPersistence: 0.60,
  minEnvelopeUniformity: 0.35,
  maxAlongAcrossRatio: 0.68,
  maxAlongAcrossDarkRatio: 0.85,
  binaryInkMinLinSpan: 0.72,
  binaryInkMaxMidFrac: 0.20,
  binaryInkMinBimodal: 0.30,
  minTileFundDominance: 0.40,
  minClusterFundDominance: 0.72,
  minAcEnergyFraction: 0.15,
  minContiguousCycles: 4.0,
  minPeriodAutoCorr: 0.30,
  minStripPeriodAutoCorr: 0.20,
  maxHalfPeriodAutoCorr: -0.48,
  minShiftBalance: 0.35,
});

// --- Module-load static lookup tables (allocated once; zero per-call GC) ---
const BYTE_NORM = new Float32Array(256);
const LOG_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const v = i / 255;
  BYTE_NORM[i] = v;
  LOG_LUT[i] = Math.log(v + 0.04);
}

const HANN = new Float32Array(M);
for (let i = 0; i < M; i++) HANN[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (M - 1)));

const BITREV = new Int32Array(M);
for (let i = 0; i < M; i++) {
  let x = i;
  let r = 0;
  for (let b = 0; b < 5; b++) {
    r = (r << 1) | (x & 1);
    x >>= 1;
  }
  BITREV[i] = r;
}

const COS_T = new Float32Array(HALF);
const SIN_T = new Float32Array(HALF);
for (let i = 0; i < HALF; i++) {
  const a = (-2 * Math.PI * i) / M;
  COS_T[i] = Math.cos(a);
  SIN_T[i] = Math.sin(a);
}

// Precomputed half-spectrum geometry for (fy in 0..31, fx in 0..16)
const SPEC_LEN = M * HALF1;
const SPEC_K = new Float32Array(SPEC_LEN);
const SPEC_ANG = new Float32Array(SPEC_LEN);
const SPEC_SFY = new Int8Array(SPEC_LEN);
const SPEC_V0 = new Int16Array(SPEC_LEN);
const SPEC_V1 = new Int16Array(SPEC_LEN);
const SPEC_V2 = new Int16Array(SPEC_LEN);
for (let fy = 0; fy < M; fy++) {
  const sfy = fy <= HALF ? fy : fy - M;
  for (let fx = 0; fx <= HALF; fx++) {
    const si = fy * HALF1 + fx;
    SPEC_SFY[si] = sfy;
    SPEC_K[si] = Math.hypot(fx, sfy);
    SPEC_ANG[si] = Math.atan2(sfy, fx);
    const vIdx = (frac) => {
      const rfx = Math.max(0, Math.min(HALF, Math.round(fx * frac)));
      const rfy = ((Math.round(sfy * frac) % M) + M) % M;
      return rfy * M + rfx;
    };
    SPEC_V0[si] = vIdx(0.45);
    SPEC_V1[si] = vIdx(0.58);
    SPEC_V2[si] = vIdx(0.70);
  }
}

// Reusable scratch buffers (single-threaded deterministic JS)
function allocPlane(N) {
  const n2 = N * N;
  return {
    N,
    R: new Float32Array(n2),
    G: new Float32Array(n2),
    B: new Float32Array(n2),
    V: new Float32Array(n2),
    logV: new Float32Array(n2),
    fg: new Uint8Array(n2),
    vis: new Uint8Array(n2),
    q: new Int32Array(n2),
    tmp: new Uint8Array(n2),
    interior: new Uint8Array(n2),
    pref: new Int32Array((N + 1) * (N + 1)),
    intPx: 0,
    hasUniformBg: false,
  };
}

const PL96 = allocPlane(N96);
const PL256 = allocPlane(N256);

const ROW_RE = new Float32Array(M);
const ROW_IM = new Float32Array(M);
const G_LOG = new Float32Array(M2);
const RAW_DET = new Float32Array(M2);
const G_PAR = new Float32Array(M2);
const G_P1 = new Float32Array(M2);
const G_P2 = new Float32Array(M2);
const F_RE = new Float32Array(M2);
const F_IM = new Float32Array(M2);
const C_RE = new Float32Array(M2);
const C_IM = new Float32Array(M2);
const P1_RE = new Float32Array(M2);
const P1_IM = new Float32Array(M2);
const P2_RE = new Float32Array(M2);
const P2_IM = new Float32Array(M2);
const POWER = new Float32Array(M2);
const BAND_P = new Float32Array(SPEC_LEN);

const U_LEN = 25;
const U_RAD = 12;
const TOP_B = new Float32Array(U_LEN);
const MID_B = new Float32Array(U_LEN);
const BOT_B = new Float32Array(U_LEN);

// Reusable demodulation buffers (max 128x128 = 16,384 cells at step=2 on 256x256)
const MAX_G = 128 * 128;
const D_RAW = new Float32Array(MAX_G);
const D_MASK = new Uint8Array(MAX_G);
const D_MEAN = new Float32Array(MAX_G);
const D_RE = new Float32Array(MAX_G);
const D_IM = new Float32Array(MAX_G);
const D_SRE = new Float32Array(MAX_G);
const D_SIM = new Float32Array(MAX_G);
const D_TMP = new Float32Array(MAX_G);
const D_AMP = new Float32Array(MAX_G);
const D_VIS = new Uint8Array(MAX_G);
const D_Q = new Int32Array(MAX_G);

function fft1d32(re, im) {
  for (let i = 0; i < M; i++) {
    const j = BITREV[i];
    if (j > i) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let len = 2; len <= M; len <<= 1) {
    const half = len >> 1;
    const step = M / len;
    for (let i = 0; i < M; i += len) {
      for (let j = 0; j < half; j++) {
        const tw = j * step;
        const wr = COS_T[tw];
        const wi = SIN_T[tw];
        const u = i + j;
        const v = u + half;
        const tr = wr * re[v] - wi * im[v];
        const ti = wr * im[v] + wi * re[v];
        re[v] = re[u] - tr;
        im[v] = im[u] - ti;
        re[u] += tr;
        im[u] += ti;
      }
    }
  }
}

function fft2d32(grid, outRe, outIm) {
  outRe.set(grid);
  outIm.fill(0);
  for (let y = 0; y < M; y++) {
    const off = y * M;
    for (let x = 0; x < M; x++) {
      ROW_RE[x] = outRe[off + x];
      ROW_IM[x] = 0;
    }
    fft1d32(ROW_RE, ROW_IM);
    for (let x = 0; x < M; x++) {
      outRe[off + x] = ROW_RE[x];
      outIm[off + x] = ROW_IM[x];
    }
  }
  for (let x = 0; x < M; x++) {
    for (let y = 0; y < M; y++) {
      ROW_RE[y] = outRe[y * M + x];
      ROW_IM[y] = outIm[y * M + x];
    }
    fft1d32(ROW_RE, ROW_IM);
    for (let y = 0; y < M; y++) {
      outRe[y * M + x] = ROW_RE[y];
      outIm[y * M + x] = ROW_IM[y];
    }
  }
}

function pearsonShift(a, b, maxShift) {
  let best = -1;
  for (let sh = -maxShift; sh <= maxShift; sh++) {
    let ma = 0;
    let mb = 0;
    let cnt = 0;
    for (let i = 0; i < U_LEN; i++) {
      const j = i + sh;
      if (j >= 0 && j < U_LEN) {
        ma += a[i];
        mb += b[j];
        cnt++;
      }
    }
    if (cnt < 10) continue;
    ma /= cnt;
    mb /= cnt;
    let num = 0;
    let da = 0;
    let db = 0;
    for (let i = 0; i < U_LEN; i++) {
      const j = i + sh;
      if (j >= 0 && j < U_LEN) {
        const xa = a[i] - ma;
        const xb = b[j] - mb;
        num += xa * xb;
        da += xa * xa;
        db += xb * xb;
      }
    }
    const c = num / (Math.sqrt(da * db) + 1e-9);
    if (c > best) best = c;
  }
  return best;
}

function sampleBilinear32(grid, x, y) {
  if (x < 0 || y < 0 || x > 31 || y > 31) return null;
  const x0 = x | 0;
  const y0 = y | 0;
  const x1 = x0 < 31 ? x0 + 1 : 31;
  const y1 = y0 < 31 ? y0 + 1 : 31;
  const fx = x - x0;
  const fy = y - y0;
  const row0 = y0 * M;
  const row1 = y1 * M;
  const a = grid[row0 + x0];
  const b = grid[row0 + x1];
  const c = grid[row1 + x0];
  const d = grid[row1 + x1];
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

function angleDiffDeg(a, b) {
  const d = Math.abs(a - b) % 180;
  return d > 90 ? 180 - d : d;
}

function coerceBytes(input, expectedLen) {
  let bytes;
  if (typeof input === "string") {
    bytes = Buffer.from(input, "base64");
  } else if (input instanceof Uint8Array) {
    bytes = input;
  } else {
    return null;
  }
  if (bytes.byteLength !== expectedLen) return null;
  return bytes;
}

function fillPlane(pl, rgb, erodePx) {
  const { N, R, G, B, V, logV, fg, vis, q, tmp, interior, pref } = pl;
  const n2 = N * N;
  for (let i = 0, p = 0; i < n2; i++, p += 3) {
    const rb = rgb[p];
    const gb = rgb[p + 1];
    const bb = rgb[p + 2];
    R[i] = BYTE_NORM[rb];
    G[i] = BYTE_NORM[gb];
    B[i] = BYTE_NORM[bb];
    const vb = rb > gb ? (rb > bb ? rb : bb) : gb > bb ? gb : bb;
    V[i] = BYTE_NORM[vb];
    logV[i] = LOG_LUT[vb];
  }

  // Uniform studio/turntable border detection on 2px perimeter
  const bR = [];
  const bG = [];
  const bB = [];
  for (let y = 0; y < N; y++) {
    const ro = y * N;
    if (y < 2 || y >= N - 2) {
      for (let x = 0; x < N; x++) {
        bR.push(R[ro + x]);
        bG.push(G[ro + x]);
        bB.push(B[ro + x]);
      }
    } else {
      for (const x of [0, 1, N - 2, N - 1]) {
        bR.push(R[ro + x]);
        bG.push(G[ro + x]);
        bB.push(B[ro + x]);
      }
    }
  }
  const med = (a) => {
    a.sort((x, y) => x - y);
    return a[a.length >> 1];
  };
  const bgR = med(bR);
  const bgG = med(bG);
  const bgB = med(bB);
  let bMatch = 0;
  for (let k = 0; k < bR.length; k++) {
    if (Math.abs(bR[k] - bgR) + Math.abs(bG[k] - bgG) + Math.abs(bB[k] - bgB) < 0.18) bMatch++;
  }
  const hasUniformBg = bMatch / bR.length >= 0.65;
  pl.hasUniformBg = hasUniformBg;

  if (hasUniformBg) {
    vis.fill(0);
    let qh = 0;
    let qt = 0;
    const isBg = (i) => Math.abs(R[i] - bgR) + Math.abs(G[i] - bgG) + Math.abs(B[i] - bgB) < 0.20;
    for (let x = 0; x < N; x++) {
      if (!vis[x] && isBg(x)) { vis[x] = 1; q[qt++] = x; }
      const bot = (N - 1) * N + x;
      if (!vis[bot] && isBg(bot)) { vis[bot] = 1; q[qt++] = bot; }
    }
    for (let y = 1; y < N - 1; y++) {
      const l = y * N;
      if (!vis[l] && isBg(l)) { vis[l] = 1; q[qt++] = l; }
      const r = l + N - 1;
      if (!vis[r] && isBg(r)) { vis[r] = 1; q[qt++] = r; }
    }
    while (qh < qt) {
      const cur = q[qh++];
      const cx = cur % N;
      const cy = (cur / N) | 0;
      if (cx > 0 && !vis[cur - 1] && isBg(cur - 1)) { vis[cur - 1] = 1; q[qt++] = cur - 1; }
      if (cx + 1 < N && !vis[cur + 1] && isBg(cur + 1)) { vis[cur + 1] = 1; q[qt++] = cur + 1; }
      if (cy > 0 && !vis[cur - N] && isBg(cur - N)) { vis[cur - N] = 1; q[qt++] = cur - N; }
      if (cy + 1 < N && !vis[cur + N] && isBg(cur + N)) { vis[cur + N] = 1; q[qt++] = cur + N; }
    }
    for (let i = 0; i < n2; i++) fg[i] = vis[i] ? 0 : 1;
  } else {
    fg.fill(1);
  }

  // Separable erosion by erodePx
  tmp.fill(0);
  interior.fill(0);
  const need = 2 * erodePx + 1;
  for (let y = 0; y < N; y++) {
    let run = 0;
    const ro = y * N;
    for (let x = 0; x < N; x++) {
      run = fg[ro + x] ? run + 1 : 0;
      if (run >= need) tmp[ro + x - erodePx] = 1;
    }
  }
  let intPx = 0;
  for (let x = 0; x < N; x++) {
    let run = 0;
    for (let y = 0; y < N; y++) {
      run = tmp[y * N + x] ? run + 1 : 0;
      if (run >= need) {
        interior[(y - erodePx) * N + x] = 1;
        intPx++;
      }
    }
  }
  pl.intPx = intPx;

  // 2D prefix sum for O(1) 100%-interior tile validation
  const W = N + 1;
  pref.fill(0, 0, W);
  for (let y = 0; y < N; y++) {
    let rowSum = 0;
    const ro = y * N;
    const p0 = y * W;
    const p1 = (y + 1) * W;
    pref[p1] = 0;
    for (let x = 0; x < N; x++) {
      rowSum += interior[ro + x];
      pref[p1 + x + 1] = pref[p0 + x + 1] + rowSum;
    }
  }
}

function rectSum(pref, N, x0, y0, x1, y1) {
  const W = N + 1;
  return pref[y1 * W + x1] - pref[y0 * W + x1] - pref[y1 * W + x0] + pref[y0 * W + x0];
}

// Frequency-locked orthogonal-to-mean-RGB chromaticity ratio (zero 1/s dark-shadow noise)
function computeTileOrthoChroma(cand) {
  const { pl, px, py, scale, bestFx, bestFy } = cand;
  const N = pl.N;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  for (let y = 0; y < M; y++) {
    const sy = Math.min(N - 1, Math.round(py + y * scale));
    const ro = sy * N;
    for (let x = 0; x < M; x++) {
      const idx = ro + Math.min(N - 1, Math.round(px + x * scale));
      sumR += pl.R[idx];
      sumG += pl.G[idx];
      sumB += pl.B[idx];
    }
  }
  const inv = 1 / M2;
  const mR = sumR * inv;
  const mG = sumG * inv;
  const mB = sumB * inv;
  const mNorm = Math.hypot(mR, mG, mB) + 1e-9;
  const uR = mR / mNorm;
  const uG = mG / mNorm;
  const uB = mB / mNorm;

  // Orthonormal basis (o1, o2) perpendicular to material color vector u
  let aR = 1;
  let aG = 0;
  if (Math.abs(uR) > 0.8) {
    aR = 0;
    aG = 1;
  }
  const dotAU = aR * uR + aG * uG;
  let o1R = aR - dotAU * uR;
  let o1G = aG - dotAU * uG;
  let o1B = -dotAU * uB;
  const o1N = Math.hypot(o1R, o1G, o1B) + 1e-9;
  o1R /= o1N;
  o1G /= o1N;
  o1B /= o1N;
  const o2R = uG * o1B - uB * o1G;
  const o2G = uB * o1R - uR * o1B;
  const o2B = uR * o1G - uG * o1R;

  for (let y = 0; y < M; y++) {
    const wy = HANN[y];
    const sy = Math.min(N - 1, Math.round(py + y * scale));
    const ro = sy * N;
    for (let x = 0; x < M; x++) {
      const w = wy * HANN[x];
      const idx = ro + Math.min(N - 1, Math.round(px + x * scale));
      const ti = y * M + x;
      const r = pl.R[idx];
      const g = pl.G[idx];
      const b = pl.B[idx];
      G_PAR[ti] = (r * uR + g * uG + b * uB - mNorm) * w;
      G_P1[ti] = (r * o1R + g * o1G + b * o1B) * w;
      G_P2[ti] = (r * o2R + g * o2G + b * o2B) * w;
    }
  }
  fft2d32(G_PAR, C_RE, C_IM);
  fft2d32(G_P1, P1_RE, P1_IM);
  fft2d32(G_P2, P2_RE, P2_IM);

  let parP = 0;
  let perpP = 0;
  let perpSubP = 0;
  const hFx = bestFx * 0.5;
  const hFy = bestFy * 0.5;
  for (let fy = 0; fy < M; fy++) {
    const sfy = fy <= HALF ? fy : fy - M;
    const dy1 = sfy - bestFy;
    const dy2 = sfy - hFy;
    const dy1Sq = dy1 * dy1;
    const dy2Sq = dy2 * dy2;
    if (dy1Sq > 2.25 && dy2Sq > 2.25) continue;
    for (let fx = 0; fx <= HALF; fx++) {
      const dx1 = fx - bestFx;
      const dx2 = fx - hFx;
      const i = fy * M + fx;
      if (dx1 * dx1 + dy1Sq <= 2.25) {
        parP += C_RE[i] * C_RE[i] + C_IM[i] * C_IM[i];
        perpP += P1_RE[i] * P1_RE[i] + P1_IM[i] * P1_IM[i] + P2_RE[i] * P2_RE[i] + P2_IM[i] * P2_IM[i];
      }
      if (dx2 * dx2 + dy2Sq <= 2.25) {
        perpSubP += P1_RE[i] * P1_RE[i] + P1_IM[i] * P1_IM[i] + P2_RE[i] * P2_RE[i] + P2_IM[i] * P2_IM[i];
      }
    }
  }
  return Math.sqrt(Math.max(perpP, perpSubP)) / (Math.sqrt(parP) + 0.015 * M2 * 0.25);
}

function boxSmooth2d(src, dst, gw, gh, r) {
  for (let y = 0; y < gh; y++) {
    const ro = y * gw;
    let s = 0;
    let c = 0;
    const end0 = Math.min(gw - 1, r);
    for (let x = 0; x <= end0; x++) { s += src[ro + x]; c++; }
    for (let x = 0; x < gw; x++) {
      D_TMP[ro + x] = s / c;
      if (x + r + 1 < gw) { s += src[ro + x + r + 1]; c++; }
      if (x - r >= 0) { s -= src[ro + x - r]; c--; }
    }
  }
  for (let x = 0; x < gw; x++) {
    let s = 0;
    let c = 0;
    const end0 = Math.min(gh - 1, r);
    for (let y = 0; y <= end0; y++) { s += D_TMP[y * gw + x]; c++; }
    for (let y = 0; y < gh; y++) {
      dst[y * gw + x] = s / c;
      if (y + r + 1 < gh) { s += D_TMP[(y + r + 1) * gw + x]; c++; }
      if (y - r >= 0) { s -= D_TMP[(y - r) * gw + x]; c--; }
    }
  }
}

function smooth1d(arr, rad) {
  const n = arr.length;
  const out = new Float32Array(n);
  if (rad <= 0 || n === 0) {
    out.set(arr);
    return out;
  }
  let s = 0;
  let c = 0;
  const end0 = Math.min(n - 1, rad);
  for (let i = 0; i <= end0; i++) { s += arr[i]; c++; }
  for (let i = 0; i < n; i++) {
    out[i] = s / c;
    if (i + rad + 1 < n) { s += arr[i + rad + 1]; c++; }
    if (i - rad >= 0) { s -= arr[i - rad]; c--; }
  }
  return out;
}

function pearsonLagMinOv(arr, lag, minOv) {
  const m = arr.length - lag;
  if (m < minOv) return null;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < m; i++) {
    ma += arr[i];
    mb += arr[i + lag];
  }
  ma /= m;
  mb /= m;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < m; i++) {
    const a = arr[i] - ma;
    const b = arr[i + lag] - mb;
    num += a * b;
    da += a * a;
    db += b * b;
  }
  const den = Math.sqrt(da * db);
  return den > 1e-8 ? num / den : 0;
}

function bestLagCorr(arr, lo, hi, wantMin, minOv) {
  let best = wantMin ? 1 : -1;
  let found = false;
  const i0 = Math.max(1, Math.floor(lo));
  const i1 = Math.max(i0, Math.ceil(hi));
  for (let l = i0; l <= i1; l++) {
    const c = pearsonLagMinOv(arr, l, minOv);
    if (c === null) continue;
    found = true;
    if (wantMin ? c < best : c > best) best = c;
  }
  return found ? best : null;
}

// Verify genuine multi-cycle repetition directly inside the demodulated interior mask:
// splits 3 independent v-quantile transverse strips at 0.5px u-resolution, counts
// independently split alternating peak/trough half-cycles of consistent amplitude and
// spacing, measures lag-T / lag-(T/2) autocorrelation with overlap guards, and checks
// oscillation balance under wave-normal window shifts.
function verifyMaskedCycles(pixIdx, N, cosA, sinA, period256) {
  const empty = {
    stripCount: 0,
    acEnergyFraction: 0,
    periodAutoCorr: 0,
    minStripAutoCorr: 0,
    halfPeriodAutoCorr: 0,
    verifiedCycles: 0,
    contiguousCycles: 0,
    shiftBalance: 0,
  };
  if (pixIdx.length < 32 || !Number.isFinite(period256) || period256 < 2) return empty;

  const nP = pixIdx.length;
  const uPts = new Float32Array(nP);
  const vPts = new Float32Array(nP);
  const lPts = new Float32Array(nP);
  for (let k = 0; k < nP; k++) {
    const ii = pixIdx[k];
    const px = ii % N;
    const py = (ii / N) | 0;
    uPts[k] = px * cosA + py * sinA;
    vPts[k] = -px * sinA + py * cosA;
    lPts[k] = PL256.logV[ii];
  }
  const vSorted = Float32Array.from(vPts).sort();
  const vQ = (q) => vSorted[Math.min(nP - 1, Math.floor(q * nP))];
  const T2 = period256 * 2; // 0.5px oversampled wave period

  const evalStrip = (vLo, vHi) => {
    let sMinU = Infinity;
    let sMaxU = -Infinity;
    for (let k = 0; k < nP; k++) {
      const v = vPts[k];
      if (v < vLo || v > vHi) continue;
      const u = uPts[k];
      if (u < sMinU) sMinU = u;
      if (u > sMaxU) sMaxU = u;
    }
    if (!Number.isFinite(sMinU)) return null;
    const u0 = Math.floor(sMinU * 2);
    const len = Math.ceil(sMaxU * 2) - u0 + 1;
    if (len < 12) return null;

    const sums = new Float64Array(len);
    const cnts = new Float32Array(len);
    for (let k = 0; k < nP; k++) {
      const v = vPts[k];
      if (v < vLo || v > vHi) continue;
      const u2 = uPts[k] * 2 - u0;
      const b0 = Math.floor(u2);
      const frac = u2 - b0;
      if (b0 >= 0 && b0 < len) { sums[b0] += lPts[k] * (1 - frac); cnts[b0] += 1 - frac; }
      if (b0 + 1 >= 0 && b0 + 1 < len) { sums[b0 + 1] += lPts[k] * frac; cnts[b0 + 1] += frac; }
    }

    const nzC = [];
    for (let i = 0; i < len; i++) if (cnts[i] > 0) nzC.push(cnts[i]);
    if (nzC.length < 10) return null;
    nzC.sort((a, b) => a - b);
    const minC = Math.max(1.5, nzC[nzC.length >> 1] * 0.25);
    let a0 = 0;
    let a1 = len - 1;
    while (a0 < len && cnts[a0] < minC) a0++;
    while (a1 > a0 && cnts[a1] < minC) a1--;
    const slen = a1 - a0 + 1;
    if (slen < 10) return null;

    const prof = new Float32Array(slen);
    for (let i = 0; i < slen; i++) {
      prof[i] = cnts[a0 + i] > 0 ? sums[a0 + i] / cnts[a0 + i] : (i > 0 ? prof[i - 1] : 0);
    }
    const tr = smooth1d(prof, Math.max(3, Math.round(T2 * 0.72)));
    const acRaw = new Float32Array(slen);
    for (let i = 0; i < slen; i++) acRaw[i] = prof[i] - tr[i];
    const ac = smooth1d(acRaw, T2 >= 12 ? Math.round(T2 * 0.10) : 1);

    let mP = 0;
    for (let i = 0; i < slen; i++) mP += prof[i];
    mP /= slen;
    let eTot = 0;
    let eAc = 0;
    for (let i = 0; i < slen; i++) {
      const dp = prof[i] - mP;
      eTot += dp * dp;
      eAc += ac[i] * ac[i];
    }
    const acFrac = eAc / (eTot + 1e-9);

    const minOv1 = Math.max(10, Math.round(T2 * 1.2));
    const minOvH = Math.max(10, Math.round(T2 * 1.4));
    const rHalf = bestLagCorr(ac, T2 * 0.40, T2 * 0.60, true, minOvH);
    const r1 = bestLagCorr(ac, T2 * 0.85, T2 * 1.15, false, minOv1);

    // Independently split alternating peaks and troughs
    const minSep = Math.max(2, Math.round(T2 * 0.28));
    const exts = [];
    for (let i = 1; i < slen - 1; i++) {
      const isMax = ac[i] >= ac[i - 1] && ac[i] > ac[i + 1];
      const isMin = ac[i] <= ac[i - 1] && ac[i] < ac[i + 1];
      if (!isMax && !isMin) continue;
      const kind = isMax ? 1 : -1;
      const prev = exts[exts.length - 1];
      if (!prev) {
        exts.push({ i, val: ac[i], kind });
      } else if (prev.kind === kind) {
        if (kind === 1 ? ac[i] > prev.val : ac[i] < prev.val) exts[exts.length - 1] = { i, val: ac[i], kind };
      } else if (i - prev.i >= minSep) {
        exts.push({ i, val: ac[i], kind });
      }
    }
    const swings = [];
    const sps = [];
    for (let k = 1; k < exts.length; k++) {
      swings.push(Math.abs(exts[k].val - exts[k - 1].val));
      sps.push(exts[k].i - exts[k - 1].i);
    }
    const sSorted = [...swings].sort((a, b) => b - a);
    const refSw = sSorted[Math.min(1, sSorted.length - 1)] || sSorted[0] || 0;
    const thrSw = Math.max(0.06, refSw * 0.25);
    let run = 0;
    let bestRun = 0;
    let reg = 0;
    for (let k = 0; k < swings.length; k++) {
      if (swings[k] >= thrSw && sps[k] >= T2 * 0.24 && sps[k] <= T2 * 0.86) {
        reg++;
        run++;
        if (run > bestRun) bestRun = run;
      } else {
        run = 0;
      }
    }

    // Spatial shift balance across overlapping shifted windows along wave normal
    const winLen = Math.max(6, Math.floor(slen * 0.60));
    let eL = 0;
    let eR = 0;
    for (let i = 0; i < winLen; i++) {
      const aL = ac[i];
      const aR = ac[slen - winLen + i];
      eL += aL * aL;
      eR += aR * aR;
    }
    const rmsL = Math.sqrt(eL / winLen);
    const rmsR = Math.sqrt(eR / winLen);
    const shiftBal = Math.min(rmsL, rmsR) / (Math.max(rmsL, rmsR) + 1e-9);

    return {
      acFrac,
      rHalf,
      r1,
      cyc: reg / 2,
      ctg: bestRun / 2,
      shiftBal,
    };
  };

  const strips = [
    evalStrip(vQ(0.05), vQ(0.38)),
    evalStrip(vQ(0.33), vQ(0.67)),
    evalStrip(vQ(0.62), vQ(0.95)),
  ].filter(Boolean);
  if (strips.length === 0) return empty;

  const medOf = (fn, defVal = 0) => {
    const vals = strips.map(fn).filter((v) => v !== null && v !== undefined).sort((a, b) => a - b);
    return vals.length ? vals[vals.length >> 1] : defVal;
  };
  const minOf = (fn, defVal = 0) => {
    const vals = strips.map(fn).filter((v) => v !== null && v !== undefined).sort((a, b) => a - b);
    return vals.length ? vals[0] : defVal;
  };

  return {
    stripCount: strips.length,
    acEnergyFraction: medOf((s) => s.acFrac, 0),
    periodAutoCorr: medOf((s) => s.r1, 0),
    minStripAutoCorr: minOf((s) => s.r1, 0),
    halfPeriodAutoCorr: medOf((s) => s.rHalf, 0),
    verifiedCycles: medOf((s) => s.cyc, 0),
    contiguousCycles: medOf((s) => s.ctg, 0),
    shiftBalance: medOf((s) => s.shiftBal, 0),
  };
}

// Complex quadrature demodulation on rgb256 -> pixel-tight locator, repeat count & full-res ink/text/relief stats
function refineAndMeasureCluster(cl) {
  const N = N256;
  const [bx0, by0, bw, bh] = cl.box;
  const period256 = N / cl.fNorm;
  const padPx = Math.max(4, Math.round(period256 * 0.5));
  const rx0 = Math.max(0, Math.floor(bx0 * N) - padPx);
  const ry0 = Math.max(0, Math.floor(by0 * N) - padPx);
  const rx1 = Math.min(N, Math.ceil((bx0 + bw) * N) + padPx);
  const ry1 = Math.min(N, Math.ceil((by0 + bh) * N) + padPx);
  const rw = rx1 - rx0;
  const rh = ry1 - ry0;

  const fallback = () => ({
    tightBox: cl.box.map((v) => +v.toFixed(4)),
    repeatCount: Math.max(1, Math.round(Math.max(bw, bh) * cl.fNorm)),
    alongAcrossRatio: 0,
    alongAcrossDarkRatio: 0,
    linContrastSpan: 0,
    logContrastSpan: 0,
    midToneFraction: 0,
    bimodalTailFraction: 0,
    wave: {
      stripCount: 0,
      acEnergyFraction: 0,
      periodAutoCorr: 0,
      minStripAutoCorr: 0,
      halfPeriodAutoCorr: 0,
      verifiedCycles: 0,
      contiguousCycles: 0,
      shiftBalance: 0,
    },
  });
  if (rw < 8 || rh < 8) return fallback();

  const step = 2;
  const gw = Math.ceil(rw / step);
  const gh = Math.ceil(rh / step);
  const gLen = gw * gh;
  const rad = Math.max(2, Math.min(12, Math.round((period256 * 0.65) / step)));
  const ang = (cl.normDeg * Math.PI) / 180;
  const cosA = Math.cos(ang);
  const sinA = Math.sin(ang);
  const kx = (2 * Math.PI * cosA) / period256;
  const ky = (2 * Math.PI * sinA) / period256;

  for (let gy = 0; gy < gh; gy++) {
    const py = Math.min(N - 1, ry0 + gy * step);
    const ro = py * N;
    const go = gy * gw;
    for (let gx = 0; gx < gw; gx++) {
      const px = Math.min(N - 1, rx0 + gx * step);
      D_RAW[go + gx] = PL256.logV[ro + px];
      D_MASK[go + gx] = PL256.interior[ro + px];
    }
  }
  boxSmooth2d(D_RAW, D_MEAN, gw, gh, rad);

  for (let gy = 0; gy < gh; gy++) {
    const py = ry0 + gy * step;
    const go = gy * gw;
    for (let gx = 0; gx < gw; gx++) {
      const px = rx0 + gx * step;
      const i = go + gx;
      const d = D_MASK[i] ? D_RAW[i] - D_MEAN[i] : 0;
      const ph = kx * px + ky * py;
      D_RE[i] = d * Math.cos(ph);
      D_IM[i] = d * Math.sin(ph);
    }
  }
  const sRad = Math.max(2, Math.min(14, Math.round((period256 * 0.9) / step)));
  boxSmooth2d(D_RE, D_SRE, gw, gh, sRad);
  boxSmooth2d(D_IM, D_SIM, gw, gh, sRad);

  const nonzero = [];
  for (let i = 0; i < gLen; i++) {
    if (!D_MASK[i]) {
      D_AMP[i] = 0;
      continue;
    }
    const a = Math.hypot(D_SRE[i], D_SIM[i]);
    D_AMP[i] = a;
    if (a > 0) nonzero.push(a);
  }
  if (nonzero.length < 16) return fallback();

  nonzero.sort((a, b) => a - b);
  const thr = nonzero[Math.floor(nonzero.length * 0.95)] * 0.40;

  // Seed flood-fill from peak demodulated amplitude inside the winning cluster's seed tile
  let bestSeedIdx = -1;
  let bestSeedAmp = -1;
  for (let gy = 0; gy < gh; gy++) {
    const ny = (ry0 + gy * step) / N;
    if (ny < cl.seed.y0 || ny > cl.seed.y1) continue;
    const go = gy * gw;
    for (let gx = 0; gx < gw; gx++) {
      const nx = (rx0 + gx * step) / N;
      if (nx < cl.seed.x0 || nx > cl.seed.x1) continue;
      const i = go + gx;
      if (D_AMP[i] > bestSeedAmp) {
        bestSeedAmp = D_AMP[i];
        bestSeedIdx = i;
      }
    }
  }
  if (bestSeedIdx < 0 || bestSeedAmp < thr) return fallback();

  D_VIS.fill(0, 0, gLen);
  let qh = 0;
  let qt = 0;
  D_VIS[bestSeedIdx] = 1;
  D_Q[qt++] = bestSeedIdx;
  let minX = gw;
  let minY = gh;
  let maxX = 0;
  let maxY = 0;
  let minU = Infinity;
  let maxU = -Infinity;

  while (qh < qt) {
    const cur = D_Q[qh++];
    const gx = cur % gw;
    const gy = (cur / gw) | 0;
    if (gx < minX) minX = gx;
    if (gx > maxX) maxX = gx;
    if (gy < minY) minY = gy;
    if (gy > maxY) maxY = gy;
    const px = rx0 + gx * step;
    const py = ry0 + gy * step;
    const u = px * cosA + py * sinA;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (gx > 0 && !D_VIS[cur - 1] && D_AMP[cur - 1] >= thr) { D_VIS[cur - 1] = 1; D_Q[qt++] = cur - 1; }
    if (gx + 1 < gw && !D_VIS[cur + 1] && D_AMP[cur + 1] >= thr) { D_VIS[cur + 1] = 1; D_Q[qt++] = cur + 1; }
    if (gy > 0 && !D_VIS[cur - gw] && D_AMP[cur - gw] >= thr) { D_VIS[cur - gw] = 1; D_Q[qt++] = cur - gw; }
    if (gy + 1 < gh && !D_VIS[cur + gw] && D_AMP[cur + gw] >= thr) { D_VIS[cur + gw] = 1; D_Q[qt++] = cur + gw; }
  }

  const tx0 = Math.max(0, (rx0 + minX * step) / N);
  const ty0 = Math.max(0, (ry0 + minY * step) / N);
  const tx1 = Math.min(1, (rx0 + (maxX + 1) * step) / N);
  const ty1 = Math.min(1, (ry0 + (maxY + 1) * step) / N);
  const geomRepeatCount = Math.max(2, Math.round((maxU - minU) / period256));

  // Full-resolution rgb256 ink / text / shadow vs. relief physics inside the exact demodulated mask
  const vs = [];
  const lvs = [];
  const pixIdx = [];
  for (let gy = minY; gy <= maxY; gy++) {
    const go = gy * gw;
    const pyBase = ry0 + gy * step;
    for (let gx = minX; gx <= maxX; gx++) {
      if (!D_VIS[go + gx]) continue;
      const pxBase = rx0 + gx * step;
      for (let dy = 0; dy < step; dy++) {
        const py = pyBase + dy;
        if (py <= 0 || py >= N - 1) continue;
        const ro = py * N;
        for (let dx = 0; dx < step; dx++) {
          const px = pxBase + dx;
          if (px <= 0 || px >= N - 1) continue;
          const ii = ro + px;
          if (!PL256.interior[ii]) continue;
          vs.push(PL256.V[ii]);
          lvs.push(PL256.logV[ii]);
          pixIdx.push(ii);
        }
      }
    }
  }

  let alongAcrossRatio = 0;
  let alongAcrossDarkRatio = 0;
  let linContrastSpan = 0;
  let logContrastSpan = 0;
  let midToneFraction = 0;
  let bimodalTailFraction = 0;

  if (vs.length >= 32) {
    const sv = Float32Array.from(vs).sort();
    const sl = Float32Array.from(lvs).sort();
    const nS = sv.length;
    const v05 = sv[Math.floor(0.05 * nS)];
    const v95 = sv[Math.floor(0.95 * nS)];
    linContrastSpan = v95 - v05;
    logContrastSpan = sl[Math.floor(0.95 * nS)] - sl[Math.floor(0.05 * nS)];

    const loM = v05 + 0.25 * linContrastSpan;
    const hiM = v05 + 0.75 * linContrastSpan;
    let mCnt = 0;
    let loCnt = 0;
    let hiCnt = 0;
    for (let i = 0; i < nS; i++) {
      const val = sv[i];
      if (val >= loM && val <= hiM) mCnt++;
      else if (val < loM) loCnt++;
      else hiCnt++;
    }
    midToneFraction = mCnt / nS;
    bimodalTailFraction = Math.min(loCnt, hiCnt) / nS;

    // Directional derivatives along (-sinA, cosA) vs across (cosA, sinA) directly on full-res rgb256
    let eaAll = 0;
    let ecAll = 0;
    let eaDark = 0;
    let ecDark = 0;
    let cntDark = 0;
    const darkThr = v05 + 0.45 * linContrastSpan;
    for (let k = 0; k < pixIdx.length; k++) {
      const ii = pixIdx[k];
      const gxV = 0.5 * (PL256.logV[ii + 1] - PL256.logV[ii - 1]);
      const gyV = 0.5 * (PL256.logV[ii + N] - PL256.logV[ii - N]);
      const gAcross = gxV * cosA + gyV * sinA;
      const gAlong = -gxV * sinA + gyV * cosA;
      const a2 = gAlong * gAlong;
      const c2 = gAcross * gAcross;
      eaAll += a2;
      ecAll += c2;
      if (PL256.V[ii] <= darkThr) {
        eaDark += a2;
        ecDark += c2;
        cntDark++;
      }
    }
    alongAcrossRatio = Math.sqrt(eaAll / (ecAll + 1e-8));
    alongAcrossDarkRatio = cntDark > 8 ? Math.sqrt(eaDark / (ecDark + 1e-8)) : alongAcrossRatio;
  }

  const wave = verifyMaskedCycles(pixIdx, N, cosA, sinA, period256);
  const repeatCount =
    wave.stripCount > 0 && wave.verifiedCycles > 0
      ? Math.max(1, Math.min(geomRepeatCount + 1, Math.round(wave.verifiedCycles)))
      : geomRepeatCount;

  return {
    tightBox: [+tx0.toFixed(4), +ty0.toFixed(4), +(tx1 - tx0).toFixed(4), +(ty1 - ty0).toFixed(4)],
    repeatCount,
    alongAcrossRatio,
    alongAcrossDarkRatio,
    linContrastSpan,
    logContrastSpan,
    midToneFraction,
    bimodalTailFraction,
    wave,
  };
}

/**
 * Detect and localize repeating parallel image-space bands from `rgb96` + `rgb256` RGB24 rasters.
 *
 * @param {Uint8Array|Buffer|string} rgb96Input 27,648-byte upright square sRGB RGB24 raster (or base64).
 * @param {Uint8Array|Buffer|string} rgb256Input 196,608-byte upright square sRGB RGB24 raster (or base64).
 * @param {object} [opts]
 * @param {number|null} [opts.width=null] Optional original upright pixel width (for aspect metadata).
 * @param {number|null} [opts.height=null] Optional original upright pixel height (for aspect metadata).
 * @param {object} [opts.thresholds=DEFAULT_THRESHOLDS]
 */
export function detectRepeatingBands(
  rgb96Input,
  rgb256Input,
  { width = null, height = null, thresholds = DEFAULT_THRESHOLDS } = {}
) {
  const rgb96 = coerceBytes(rgb96Input, BYTES_96);
  if (!rgb96) {
    return {
      ok: false,
      version: DETECTOR_VERSION,
      status: "invalid_input",
      present: false,
      reason: "invalid_rgb96_length_or_type",
      error: "expected 27648-byte Uint8Array/Buffer or base64 for rgb96",
    };
  }
  const rgb256 = coerceBytes(rgb256Input, BYTES_256);
  if (!rgb256) {
    return {
      ok: false,
      version: DETECTOR_VERSION,
      status: "invalid_input",
      present: false,
      reason: "invalid_rgb256_length_or_type",
      error: "expected 196608-byte Uint8Array/Buffer or base64 for rgb256",
    };
  }

  fillPlane(PL96, rgb96, 2);
  fillPlane(PL256, rgb256, 4);

  const levels = [
    { pl: PL256, scale: 1.0, stride: 16, kMin: 3.2, kMax: 11.5 },
    { pl: PL256, scale: 1.5, stride: 24, kMin: 3.5, kMax: 11.5 },
    { pl: PL96, scale: 1.0, stride: 8, kMin: 3.2, kMax: 11.5 },
    { pl: PL96, scale: 1.5, stride: 12, kMin: 3.5, kMax: 11.5 },
  ];

  const cands = [];
  let validTileCount = 0;
  let contrastTileCount = 0;

  for (let li = 0; li < levels.length; li++) {
    const { pl, scale, stride, kMin, kMax } = levels[li];
    const N = pl.N;
    const span = Math.round(M * scale);
    const margin = N === N256 ? 4 : 3;
    const needArea = span * span;

    for (let py = margin; py <= N - span - margin; py += stride) {
      for (let px = margin; px <= N - span - margin; px += stride) {
        if (rectSum(pl.pref, N, px, py, px + span, py + span) < needArea) continue;
        validTileCount++;

        let sumLog = 0;
        let sumV = 0;
        for (let y = 0; y < M; y++) {
          const sy = Math.min(N - 1, Math.round(py + y * scale));
          const ro = sy * N;
          for (let x = 0; x < M; x++) {
            const idx = ro + Math.min(N - 1, Math.round(px + x * scale));
            sumLog += pl.logV[idx];
            sumV += pl.V[idx];
          }
        }
        const inv = 1 / M2;
        const muLog = sumLog * inv;
        const muV = sumV * inv;

        const center = 15.5;
        let sxx = 0;
        let syy = 0;
        let sxv = 0;
        let syv = 0;
        for (let y = 0; y < M; y++) {
          const dy = (y - center) / center;
          const sy = Math.min(N - 1, Math.round(py + y * scale));
          const ro = sy * N;
          for (let x = 0; x < M; x++) {
            const dx = (x - center) / center;
            const dv = pl.logV[ro + Math.min(N - 1, Math.round(px + x * scale))] - muLog;
            sxx += dx * dx;
            syy += dy * dy;
            sxv += dx * dv;
            syv += dy * dv;
          }
        }
        const bx = sxv / sxx;
        const by = syv / syy;

        let varLog = 0;
        let varLin = 0;
        for (let y = 0; y < M; y++) {
          const wy = HANN[y];
          const dy = (y - center) / center;
          const sy = Math.min(N - 1, Math.round(py + y * scale));
          const ro = sy * N;
          for (let x = 0; x < M; x++) {
            const w = wy * HANN[x];
            const dx = (x - center) / center;
            const idx = ro + Math.min(N - 1, Math.round(px + x * scale));
            const ti = y * M + x;
            const vl = pl.logV[idx] - muLog - bx * dx - by * dy;
            const vv = pl.V[idx] - muV;
            RAW_DET[ti] = vl;
            G_LOG[ti] = vl * w;
            varLog += vl * vl;
            varLin += vv * vv;
          }
        }
        const rmsLog = Math.sqrt(varLog * inv);
        const rmsLin = Math.sqrt(varLin * inv);
        if (rmsLog < 0.035 || rmsLin < 0.010) continue;
        contrastTileCount++;

        fft2d32(G_LOG, F_RE, F_IM);
        for (let i = 0; i < M2; i++) POWER[i] = F_RE[i] * F_RE[i] + F_IM[i] * F_IM[i];

        let totalBandP = 0;
        let bestP = 0;
        let bestFx = 0;
        let bestFy = 0;
        let bestK = 0;
        let bestAng = 0;
        let bestValR = 0;
        let bandCnt = 0;

        for (let fy = 0; fy < M; fy++) {
          const rowOff = fy * M;
          const sRow = fy * HALF1;
          for (let fx = 0; fx <= HALF; fx++) {
            const si = sRow + fx;
            const sfy = SPEC_SFY[si];
            if (fx === 0 && sfy <= 0) continue;
            const k = SPEC_K[si];
            if (k < kMin || k > kMax) continue;
            const p = POWER[rowOff + fx];
            totalBandP += p;
            BAND_P[bandCnt++] = p;

            const vp0 = POWER[SPEC_V0[si]];
            const vp1 = POWER[SPEC_V1[si]];
            const vp2 = POWER[SPEC_V2[si]];
            const valleyP = vp0 < vp1 ? (vp0 < vp2 ? vp0 : vp2) : vp1 < vp2 ? vp1 : vp2;
            const valR = p / (valleyP + 1e-9);
            if (valR < 2.2 || p <= bestP) continue;

            let isMax = true;
            for (let dfy = -1; dfy <= 1 && isMax; dfy++) {
              const nfy = (fy + dfy + M) & 31;
              const nRow = nfy * M;
              for (let dfx = -1; dfx <= 1; dfx++) {
                if (!dfx && !dfy) continue;
                const nfx = fx + dfx;
                if (nfx < 0 || nfx > HALF) continue;
                if (POWER[nRow + nfx] > p) {
                  isMax = false;
                  break;
                }
              }
            }
            if (isMax) {
              bestP = p;
              bestFx = fx;
              bestFy = sfy;
              bestK = k;
              bestAng = SPEC_ANG[si];
              bestValR = valR;
            }
          }
        }
        if (bestP <= 0 || totalBandP <= 1e-6) continue;

        let peakClusterP = 0;
        let wedgeP = 0;
        let orthoWedgeP = 0;
        let lowWedgeP = 0;
        const wLim = Math.PI / 9;
        const oLim = Math.PI / 2 - wLim;
        for (let fy = 0; fy < M; fy++) {
          const rowOff = fy * M;
          const sRow = fy * HALF1;
          for (let fx = 0; fx <= HALF; fx++) {
            const si = sRow + fx;
            const sfy = SPEC_SFY[si];
            if (fx === 0 && sfy <= 0) continue;
            const k = SPEC_K[si];
            if (k < kMin) {
              // Track same-orientation low-frequency step-edge energy (k=1..kMin)
              // so a single sharp step cliff cannot alias as a repeating fundamental.
              if (k >= 0.9) {
                let daL = Math.abs(SPEC_ANG[si] - bestAng);
                if (daL > Math.PI / 2) daL = Math.PI - daL;
                if (daL <= wLim) lowWedgeP += POWER[rowOff + fx];
              }
              continue;
            }
            if (k > kMax) continue;
            const p = POWER[rowOff + fx];
            const dfx = fx - bestFx;
            const dfy = sfy - bestFy;
            if (dfx * dfx + dfy * dfy <= 2.25) peakClusterP += p;
            let da = Math.abs(SPEC_ANG[si] - bestAng);
            if (da > Math.PI / 2) da = Math.PI - da;
            if (da <= wLim) wedgeP += p;
            else if (da >= oLim) orthoWedgeP += p;
          }
        }
        const fundDom = peakClusterP / (peakClusterP + lowWedgeP + 1e-9);
        if (fundDom < thresholds.minTileFundDominance) continue;
        const peakConc = peakClusterP / totalBandP;
        const angConc = wedgeP / totalBandP;
        const orthoRatio = orthoWedgeP / (wedgeP + 1e-9);
        const subBand = BAND_P.subarray(0, bandCnt).sort();
        const peakSNR = bestP / (subBand[bandCnt >> 1] || 1e-9);
        if (peakSNR < 12) continue;

        const dirPurity = angConc * Math.max(0, 1 - orthoRatio * 1.5);
        const valFactor = Math.min(1, Math.log10(bestValR) / 1.2);
        const fundFactor = Math.min(1, fundDom / 0.65);
        const fftScore = peakConc * dirPurity * valFactor * fundFactor * Math.min(1, rmsLog / 0.08);
        if (fftScore < 0.05) continue;

        // Bilinear 3-band persistence + 3-third envelope uniformity along detected angle
        const cosT = Math.cos(bestAng);
        const sinT = Math.sin(bestAng);
        for (let ui = 0; ui < U_LEN; ui++) {
          const u = ui - U_RAD;
          let sT = 0; let cT = 0;
          let sM = 0; let cM = 0;
          let sB = 0; let cB = 0;
          const bxU = 15.5 + u * cosT;
          const byU = 15.5 + u * sinT;
          for (let v = -10; v <= 10; v++) {
            const val = sampleBilinear32(RAW_DET, bxU - v * sinT, byU + v * cosT);
            if (val === null) continue;
            if (v <= -4) { sT += val; cT++; }
            else if (v >= 4) { sB += val; cB++; }
            else { sM += val; cM++; }
          }
          TOP_B[ui] = cT ? sT / cT : 0;
          MID_B[ui] = cM ? sM / cM : 0;
          BOT_B[ui] = cB ? sB / cB : 0;
        }
        const corrTB = pearsonShift(TOP_B, BOT_B, 3);
        const corrTM = pearsonShift(TOP_B, MID_B, 1);
        const corrMB = pearsonShift(MID_B, BOT_B, 1);
        const ribP = Math.max(0, Math.min(corrTM, corrMB)) * 0.5 + Math.max(0, corrTB) * 0.5;

        const thirdLen = Math.floor(U_LEN / 3);
        let minE = Infinity;
        let maxE = 1e-9;
        for (let t = 0; t < 3; t++) {
          let mu = 0;
          const st = t * thirdLen;
          for (let i = st; i < st + thirdLen; i++) mu += MID_B[i];
          mu /= thirdLen;
          let e = 0;
          for (let i = st; i < st + thirdLen; i++) {
            const d = MID_B[i] - mu;
            e += d * d;
          }
          const rms = Math.sqrt(e / thirdLen);
          if (rms < minE) minE = rms;
          if (rms > maxE) maxE = rms;
        }
        const envU = minE / maxE;
        const fullScore = fftScore * Math.max(0, ribP) * Math.min(1, envU / 0.35);
        if (fullScore < thresholds.ambiguousScore) continue;

        const fNorm = bestK / (span / N);
        const normDeg = (((bestAng * 180) / Math.PI) % 180 + 180) % 180;
        cands.push({
          pl, px, py, span, N, scale, bestFx, bestFy,
          cx: (px + span * 0.5) / N,
          cy: (py + span * 0.5) / N,
          x0: px / N,
          y0: py / N,
          x1: (px + span) / N,
          y1: (py + span) / N,
          fNorm,
          normDeg,
          fullScore,
          ribP,
          envU,
          orthoRatio,
          fundDom,
        });
      }
    }
  }

  // Cluster coherent tiles across scales by proximity + orientation + normalized spatial frequency
  cands.sort((a, b) => b.fullScore - a.fullScore);
  const used = new Uint8Array(cands.length);
  const clusters = [];
  for (let i = 0; i < cands.length; i++) {
    if (used[i]) continue;
    const seed = cands[i];
    const members = [seed];
    used[i] = 1;
    for (let m = 0; m < members.length; m++) {
      const a = members[m];
      for (let j = i + 1; j < cands.length; j++) {
        if (used[j]) continue;
        const b = cands[j];
        if (angleDiffDeg(a.normDeg, b.normDeg) > 18) continue;
        const fRatio = a.fNorm > b.fNorm ? a.fNorm / b.fNorm : b.fNorm / a.fNorm;
        if (fRatio > 1.45) continue;
        const pad = 0.06;
        if (a.x0 - pad <= b.x1 && b.x0 - pad <= a.x1 && a.y0 - pad <= b.y1 && b.y0 - pad <= a.y1) {
          used[j] = 1;
          members.push(b);
        }
      }
    }
    const distinct = [];
    for (const c of members) {
      if (!distinct.some((d) => Math.hypot(d.cx - c.cx, d.cy - c.cy) < 0.06)) distinct.push(c);
    }
    let bx0 = 1; let by0 = 1; let bx1 = 0; let by1 = 0;
    for (const c of members) {
      if (c.x0 < bx0) bx0 = c.x0;
      if (c.y0 < by0) by0 = c.y0;
      if (c.x1 > bx1) bx1 = c.x1;
      if (c.y1 > by1) by1 = c.y1;
    }
    const topK = distinct.slice(0, 5);
    const wSum = topK.reduce((s, c) => s + c.fullScore, 0);
    const avgF = topK.reduce((s, c) => s + c.fNorm * c.fullScore, 0) / wSum;
    const fundVals = topK.map((c) => c.fundDom).sort((a, b) => a - b);
    const medFundDom = fundVals[fundVals.length >> 1];
    clusters.push({
      seed,
      distinct,
      topK,
      distinctCount: distinct.length,
      peakScore: seed.fullScore,
      ribP: seed.ribP,
      envU: seed.envU,
      orthoRatio: seed.orthoRatio,
      fundDom: medFundDom,
      normDeg: seed.normDeg,
      fNorm: avgF,
      box: [bx0, by0, bx1 - bx0, by1 - by0],
    });
  }

  clusters.sort((a, b) => {
    const sa = a.peakScore * (a.distinctCount >= thresholds.minDistinctSupport ? 1.15 : 0.75);
    const sb = b.peakScore * (b.distinctCount >= thresholds.minDistinctSupport ? 1.15 : 0.75);
    return sb - sa;
  });

  const aspectRatio =
    width && height && width > 0 && height > 0
      ? +(Math.max(width, height) / Math.min(width, height)).toFixed(2)
      : null;
  const interiorCoverage96 = +(PL96.intPx / (N96 * N96)).toFixed(4);
  const interiorCoverage256 = +(PL256.intPx / (N256 * N256)).toFixed(4);
  const hasUniformBackground = PL256.hasUniformBg || PL96.hasUniformBg;
  const monocularCaveat =
    "Single-view RGB cue only: cannot rule out smoothly shaded achromatic painted stripes or soft-penumbra cast shadows without alternate-angle or grazing-light evidence; makes zero 3D topology, identity, measurement, or material claims.";

  const topCl = clusters[0] || null;

  if (validTileCount === 0) {
    return {
      ok: true,
      version: DETECTOR_VERSION,
      status: "insufficient_interior_resolution",
      present: false,
      visibility: "too_small_or_narrow",
      reason: "no_interior_32x32_tile_fits_foreground",
      locator: null,
      orientationDeg: null,
      waveNormalDeg: null,
      repeatCount: null,
      reliefSeparation: {
        verdict: "untested",
        orthoChromaRatio: null,
        alongAcrossRatio: null,
        alongAcrossDarkRatio: null,
        linContrastSpan: null,
        logContrastSpan: null,
        midToneFraction: null,
        bimodalTailFraction: null,
        monocularCaveat,
      },
      diagnostics: {
        validTileCount: 0,
        interiorCoverage96,
        interiorCoverage256,
        hasUniformBackground,
        aspectRatio,
        peakScore: 0,
        distinctSupportTiles: 0,
        clusterCount: 0,
        ribPersistence: 0,
        envelopeUniformity: 0,
        orthoLeakage: 0,
        periodNorm: null,
      },
      epistemicNote:
        "Foreground interior too small or narrow at 96/256px after silhouette erosion; crop closer before assessing interior repetition.",
    };
  }

  if (!topCl) {
    const lowContrast = contrastTileCount === 0;
    return {
      ok: true,
      version: DETECTOR_VERSION,
      status: "absent_low_periodicity",
      present: false,
      visibility: lowContrast ? "low_texture_or_flat" : "clear_interior_support",
      reason: lowContrast ? "insufficient_interior_contrast" : "no_coherent_repeating_bands_resolved",
      locator: null,
      orientationDeg: null,
      waveNormalDeg: null,
      repeatCount: null,
      reliefSeparation: {
        verdict: "low_contrast_or_weak",
        orthoChromaRatio: null,
        alongAcrossRatio: null,
        alongAcrossDarkRatio: null,
        linContrastSpan: null,
        logContrastSpan: null,
        midToneFraction: null,
        bimodalTailFraction: null,
        monocularCaveat,
      },
      diagnostics: {
        validTileCount,
        interiorCoverage96,
        interiorCoverage256,
        hasUniformBackground,
        aspectRatio,
        peakScore: 0,
        distinctSupportTiles: 0,
        clusterCount: 0,
        ribPersistence: 0,
        envelopeUniformity: 0,
        orthoLeakage: 0,
        periodNorm: null,
      },
      epistemicNote:
        "No coherent parallel periodic interior cue resolved across 96/256px tiles; absence here does not prove a physically smooth surface (sub-pixel micro-ribs, extreme foreshortening, or occluded geometry are not ruled out).",
    };
  }

  // Evaluate top <= 3 candidate clusters so a genuine repeating surface is not
  // shadowed by a stronger step-edge or frame-clutter artifact.
  function evaluateCluster(cl) {
    const chromaVals = cl.topK.map((c) => computeTileOrthoChroma(c)).sort((a, b) => a - b);
    const orthoChromaRatio = chromaVals[chromaVals.length >> 1];
    const ref = refineAndMeasureCluster(cl);
    const w = ref.wave;

    const isChromatic = orthoChromaRatio >= thresholds.maxAchromaticChromaRatio;
    const isFragmentedTextOrGrid =
      ref.alongAcrossRatio >= thresholds.maxAlongAcrossRatio ||
      ref.alongAcrossDarkRatio >= thresholds.maxAlongAcrossDarkRatio;
    const isFlatBinaryInkOrShadow =
      ref.linContrastSpan >= thresholds.binaryInkMinLinSpan &&
      ref.midToneFraction <= thresholds.binaryInkMaxMidFrac &&
      ref.bimodalTailFraction >= thresholds.binaryInkMinBimodal;
    const hasContrast = ref.logContrastSpan >= thresholds.minLogContrast;

    const waveVerified =
      cl.fundDom >= thresholds.minClusterFundDominance &&
      w.stripCount >= 2 &&
      w.acEnergyFraction >= thresholds.minAcEnergyFraction &&
      w.contiguousCycles >= thresholds.minContiguousCycles &&
      w.periodAutoCorr >= thresholds.minPeriodAutoCorr &&
      w.minStripAutoCorr >= thresholds.minStripPeriodAutoCorr &&
      w.halfPeriodAutoCorr <= thresholds.maxHalfPeriodAutoCorr &&
      w.shiftBalance >= thresholds.minShiftBalance;

    const nonPeriodicArtifact =
      w.stripCount === 0 ||
      w.contiguousCycles < 2.5 ||
      w.acEnergyFraction < 0.10 ||
      w.periodAutoCorr < 0.10 ||
      w.halfPeriodAutoCorr > -0.35;

    let status;
    let visibility;
    let reason;
    let reliefVerdict;
    let epistemicNote;
    let rankTier = 1; // 3=present, 2=ambiguous_relief_sep, 1=ambiguous_weak, 0=absent

    const isChromaticHit = isChromatic && cl.peakScore >= thresholds.chromaticTriggerScore;
    const isBinaryHit = isFlatBinaryInkOrShadow && cl.peakScore >= thresholds.chromaticTriggerScore;
    const isFragmentedHit = isFragmentedTextOrGrid && cl.peakScore >= thresholds.chromaticTriggerScore;

    if (nonPeriodicArtifact && !isChromaticHit && !isBinaryHit && !isFragmentedHit) {
      status = "absent_low_periodicity";
      visibility = "clear_interior_support";
      reason = "unverified_cycle_or_step_edge_artifact";
      reliefVerdict = "low_contrast_or_weak";
      epistemicNote =
        "Candidate peak did not verify as repeating parallel cycles across independent strips (consistent with an isolated step edge, curved rim, or mixed background); abstaining.";
      rankTier = 0;
    } else if (isChromaticHit) {
      status = "ambiguous_chromatic_pattern";
      visibility = "clear_interior_support";
      reason = "high_orthogonal_chromaticity_at_band_frequency";
      reliefVerdict = "chromatic_ink_or_print";
      epistemicNote =
        "Localized periodic bands co-vary strongly in hue perpendicular to the material mean RGB (consistent with printed labels, plaid, painted stripes, or color-coded hardware rather than single-material shaded relief); abstain and verify.";
      rankTier = 2;
    } else if (isBinaryHit) {
      status = "ambiguous_flat_ink_or_shadow";
      visibility = "clear_interior_support";
      reason = "extreme_bimodal_contrast_with_sparse_midtones";
      reliefVerdict = "flat_binary_ink_or_shadow";
      epistemicNote =
        "Localized bands show an extreme bimodal black/white step histogram with sparse mid-tone shading (consistent with flat binary ink, barcodes, painted stripes, or hard cast shadows rather than smoothly shaded relief); verify from an alternate angle.";
      rankTier = 2;
    } else if (isFragmentedHit) {
      status = "ambiguous_fragmented_or_text";
      visibility = "clear_interior_support";
      reason = "high_along_band_gradient_fragmentation";
      reliefVerdict = "fragmented_text_or_grid";
      epistemicNote =
        "High gradient energy runs along the dark bands relative to across-band variation (consistent with printed text characters, dashed markings, or 2D grid breaks rather than continuous parallel grooves/slats); abstain and verify.";
      rankTier = 2;
    } else if (!hasContrast) {
      status = "absent_low_periodicity";
      visibility = "low_texture_or_flat";
      reason = "below_minimum_weber_log_contrast";
      reliefVerdict = "low_contrast_or_weak";
      epistemicNote =
        "Detected faint ripple is below the minimum Weber contrast floor (consistent with subtle glaze variation or compression ringing); cannot confirm repeating bands.";
      rankTier = 0;
    } else if (
      waveVerified &&
      cl.peakScore >= thresholds.presentScore &&
      cl.distinctCount >= thresholds.minDistinctSupport &&
      ref.repeatCount >= thresholds.minRepeatCount &&
      cl.ribP >= thresholds.minRibPersistence &&
      cl.envU >= thresholds.minEnvelopeUniformity
    ) {
      status = "present_repeating_bands";
      visibility = "clear_interior_support";
      reason = "coherent_achromatic_shaded_bands_localized";
      reliefVerdict = "achromatic_shaded_candidate";
      epistemicNote =
        "Localized achromatic periodic shading bands consistent with parallel slats, fins, ribs, louvers, or pleats; " +
        monocularCaveat;
      rankTier = 3;
    } else {
      status = "ambiguous_localized_or_weak";
      visibility = "partial_or_localized";
      reason =
        w.contiguousCycles < thresholds.minContiguousCycles || ref.repeatCount < thresholds.minRepeatCount
          ? "fewer_than_four_verified_cycles"
          : !waveVerified
            ? "unstable_strip_or_period_coherence"
            : cl.distinctCount < thresholds.minDistinctSupport
              ? "single_localized_tile_support"
              : "below_high_confidence_periodicity_threshold";
      reliefVerdict = "low_contrast_or_weak";
      epistemicNote =
        "Weak, narrowly localized, or strip-inconsistent 2D periodicity detected; insufficient verified cycles or spatial stability to commit—verify with a tighter crop or alternate angle.";
      rankTier = 1;
    }
    return { cl, orthoChromaRatio, ref, status, visibility, reason, reliefVerdict, epistemicNote, rankTier };
  }

  let bestEval = null;
  const maxTry = Math.min(3, clusters.length);
  for (let ci = 0; ci < maxTry; ci++) {
    const ev = evaluateCluster(clusters[ci]);
    if (!bestEval || ev.rankTier > bestEval.rankTier) {
      bestEval = ev;
    }
    if (bestEval.rankTier === 3) break;
  }

  const { cl: winCl, orthoChromaRatio, ref, status, visibility, reason, reliefVerdict, epistemicNote } = bestEval;
  const waveNormalDeg = +winCl.normDeg.toFixed(1);
  const orientationDeg = +((winCl.normDeg + 90) % 180).toFixed(1);
  const isAbsent = status === "absent_low_periodicity";

  return {
    ok: true,
    version: DETECTOR_VERSION,
    status,
    present: status === "present_repeating_bands",
    visibility,
    reason,
    locator: isAbsent ? null : ref.tightBox,
    orientationDeg: isAbsent ? null : orientationDeg,
    waveNormalDeg: isAbsent ? null : waveNormalDeg,
    repeatCount: isAbsent ? null : ref.repeatCount,
    reliefSeparation: {
      verdict: reliefVerdict,
      orthoChromaRatio: +orthoChromaRatio.toFixed(4),
      alongAcrossRatio: +ref.alongAcrossRatio.toFixed(4),
      alongAcrossDarkRatio: +ref.alongAcrossDarkRatio.toFixed(4),
      linContrastSpan: +ref.linContrastSpan.toFixed(4),
      logContrastSpan: +ref.logContrastSpan.toFixed(4),
      midToneFraction: +ref.midToneFraction.toFixed(4),
      bimodalTailFraction: +ref.bimodalTailFraction.toFixed(4),
      monocularCaveat,
    },
    diagnostics: {
      validTileCount,
      interiorCoverage96,
      interiorCoverage256,
      hasUniformBackground,
      aspectRatio,
      peakScore: +winCl.peakScore.toFixed(4),
      distinctSupportTiles: winCl.distinctCount,
      clusterCount: clusters.length,
      ribPersistence: +winCl.ribP.toFixed(4),
      envelopeUniformity: +winCl.envU.toFixed(4),
      orthoLeakage: +winCl.orthoRatio.toFixed(4),
      periodNorm: +(1 / winCl.fNorm).toFixed(4),
      fundDominance: +winCl.fundDom.toFixed(4),
      acEnergyFraction: +ref.wave.acEnergyFraction.toFixed(4),
      periodAutoCorr: +ref.wave.periodAutoCorr.toFixed(4),
      minStripAutoCorr: +ref.wave.minStripAutoCorr.toFixed(4),
      halfPeriodAutoCorr: +ref.wave.halfPeriodAutoCorr.toFixed(4),
      verifiedCycles: +ref.wave.verifiedCycles.toFixed(1),
      contiguousCycles: +ref.wave.contiguousCycles.toFixed(1),
      shiftBalance: +ref.wave.shiftBalance.toFixed(4),
    },
    epistemicNote,
  };
}
