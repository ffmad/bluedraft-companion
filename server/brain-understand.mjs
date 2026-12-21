// Pre-Geometry Component & Relationship Understanding + Brain Reasoning Pipeline
// (`bluedraft.understanding.v2` — Brain-Before-Geometry).
//
// Pipeline order (strictly domain-agnostic, filename-agnostic, zero-click, offline):
//   Stage 1 (PERCEIVE):
//     1. Multi-mode exterior border + robust IRLS support-plane depth model
//     2. Salience + coherent basin peaks + neighbor valley separation
//     3. Support-surface detection (separates flat receding tabletops/crate-lids
//        flanking/undercutting a compact core BEFORE locking the subject!)
//     4. Tentative foreground core + multi-cue edge-snapped component decomposition
//     5. Exterior candidate component pool (coaxial_detached, adjacent_panel,
//        exterior_island) with original-pixel corridor/seam/edge evidence +
//        video checkpoint motion coherence + opening candidates
//   Stage 2 (REFINE IN BRAIN — BEFORE GEOMETRY):
//     6. Open Knowledge Library structural motif reasoner (`component-reasoner.mjs`)
//        and (when consented) Brain Relational Component-Graph Memory
//        (`brain.partMemory.reasonBeforeGeometry`) evaluate whole-scene identity,
//        pairwise component relationships, pixel survival, multi-view survival,
//        and non-damage guards BEFORE emitting the final silhouette & parts!
//   Stage 3 (CONDITION GEOMETRY & BLUEPRINT):
//     7. Apply verified support detachments, coaxial bridges, hinged/relational
//        attachments, peripheral trims, and opening protections; compute final
//        edge-snapped components, contacts, joint relational role hypotheses,
//        unexplained gaps, competing alternatives, and component-structured
//        native `[layout]` blueprint (`scene.bp.toml`).
import { digest } from "./component-depth.mjs";
import { boundary, interpolate } from "./component-boundary.mjs";
import { regions } from "./component-groups.mjs";
import {
  evaluatePreGeometryGraph,
  evaluateSupportMotifs,
  evaluateOpeningMotifs,
  evaluateCompetingInstances,
  evaluateCandidateSubjectRegions,
  synthesizeLayoutProposal,
  buildComponentRelationshipPlan,
  reconcileSubjectIntent,
  renderBrainPlanBlueprintToml,
} from "@bluedraft/brain";

export function xyxyToXywh(box) {
  if (!Array.isArray(box) || box.length < 4) return [0, 0, 1, 1];
  return [box[0], box[1], Math.max(1, box[2] - box[0]), Math.max(1, box[3] - box[1])];
}

const D = 384;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function dot384(a, b, offB = 0) {
  let s = 0;
  for (let k = 0; k < D; k++) s += a[k] * b[offB + k];
  return s;
}

function normalizeVectors(vectors, n) {
  const out = new Float32Array(n * D);
  for (let i = 0; i < n; i++) {
    const off = i * D;
    let s = 0;
    for (let k = 0; k < D; k++) s += vectors[off + k] * vectors[off + k];
    const r = s > 1e-10 && Number.isFinite(s) ? 1 / Math.sqrt(s) : 0;
    for (let k = 0; k < D; k++) out[off + k] = vectors[off + k] * r;
  }
  return out;
}

function meanVec(f, indices, weights = null) {
  if (!indices || !indices.length) return null;
  const acc = new Float64Array(D);
  let total = 0;
  for (let idx = 0; idx < indices.length; idx++) {
    const i = indices[idx];
    const wt = weights ? weights[idx] : 1;
    if (wt <= 0) continue;
    const off = i * D;
    for (let k = 0; k < D; k++) acc[k] += wt * f[off + k];
    total += wt;
  }
  if (total <= 1e-8) return null;
  let mag = 0;
  for (let k = 0; k < D; k++) mag += acc[k] * acc[k];
  if (!(mag > 1e-10)) return null;
  const r = 1 / Math.sqrt(mag);
  const out = new Float32Array(D);
  for (let k = 0; k < D; k++) out[k] = acc[k] * r;
  return out;
}

function clusterPrototypes(f, indices, maxK = 3, minSep = 0.16) {
  if (!indices.length) return [];
  const m0 = meanVec(f, indices);
  if (!m0) return [];
  let centers = [m0];
  const minDist = new Float32Array(indices.length).fill(2);
  for (let c = 1; c < maxK; c++) {
    const prev = centers[centers.length - 1];
    let best = -1, bestD = 0;
    for (let r = 0; r < indices.length; r++) {
      const gap = 1 - dot384(prev, f, indices[r] * D);
      if (gap < minDist[r]) minDist[r] = gap;
      if (minDist[r] > bestD) { bestD = minDist[r]; best = indices[r]; }
    }
    if (best < 0 || bestD < minSep) break;
    centers.push(f.slice(best * D, best * D + D));
  }
  for (let it = 0; it < 3; it++) {
    const bins = centers.map(() => []);
    for (const i of indices) {
      let best = -Infinity, slot = 0;
      for (let c = 0; c < centers.length; c++) {
        const s = dot384(centers[c], f, i * D);
        if (s > best) { best = s; slot = c; }
      }
      bins[slot].push(i);
    }
    const next = bins.filter((b) => b.length >= 2).map((b) => meanVec(f, b)).filter(Boolean);
    if (!next.length) break;
    centers = next;
  }
  return centers;
}

export function extractDepthGrid(dpt, w, h) {
  if (!dpt || dpt.length !== 8 + w * h * 196 * 4) return null;
  if (dpt.readUInt32LE(0) !== w * 14 || dpt.readUInt32LE(4) !== h * 14) return null;
  const z = new Float32Array(w * h);
  for (let y = 0, k = 0; y < h; y++) {
    for (let x = 0; x < w; x++, k++) {
      let s = 0;
      for (let j = 1; j < 14; j += 3) {
        for (let i = 1; i < 14; i += 3) {
          s += dpt.readFloatLE(8 + ((y * 14 + j) * w * 14 + x * 14 + i) * 4);
        }
      }
      z[k] = s / 25;
    }
  }
  const sorted = z.slice().sort();
  const lo = sorted[Math.floor(z.length * 0.02)];
  const hi = sorted[Math.floor(z.length * 0.98)];
  const span = Math.max(1e-5, hi - lo);
  for (let i = 0; i < z.length; i++) z[i] = clamp((z[i] - lo) / span, 0, 1);
  return z;
}

function fullDepthBuffer(dpt, w, h) {
  if (!dpt || dpt.length !== 8 + w * h * 196 * 4) return null;
  const data = dpt.byteOffset % 4 === 0 ? dpt : new Uint8Array(dpt);
  const raw = new Float32Array(data.buffer, data.byteOffset + 8, w * h * 196);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < raw.length; i += 7) {
    if (raw[i] < lo) lo = raw[i];
    if (raw[i] > hi) hi = raw[i];
  }
  const span = Math.max(1e-5, hi - lo);
  const out = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = clamp((raw[i] - lo) / span, 0, 1);
  return { data: out, dw: w * 14, dh: h * 14 };
}

// Fast 3x3 weighted linear plane fit z(x,y) = a*u + b*v + c (u,v in [0,1]) with IRLS Huber weights
function fitRobustPlane(z, indices, w, h, iters = 4) {
  if (!z || !indices || indices.length < 4) return null;
  const m = indices.length;
  const wt = new Float64Array(m).fill(1);
  let a = 0, b = 0, c = 0.5;
  for (let it = 0; it < iters; it++) {
    let sUU = 0, sUV = 0, sU = 0, sVV = 0, sV = 0, sW = 0;
    let sUZ = 0, sVZ = 0, sZ = 0;
    for (let k = 0; k < m; k++) {
      const idx = indices[k];
      const u = ((idx % w) + 0.5) / w;
      const v = (((idx / w) | 0) + 0.5) / h;
      const zv = z[idx];
      const wk = wt[k];
      sUU += wk * u * u; sUV += wk * u * v; sU += wk * u;
      sVV += wk * v * v; sV += wk * v; sW += wk;
      sUZ += wk * u * zv; sVZ += wk * v * zv; sZ += wk * zv;
    }
    // Solve symmetric 3x3 system via Cramer's rule
    const det =
      sUU * (sVV * sW - sV * sV) -
      sUV * (sUV * sW - sV * sU) +
      sU * (sUV * sV - sVV * sU);
    if (Math.abs(det) < 1e-10) break;
    a =
      (sUZ * (sVV * sW - sV * sV) -
        sUV * (sVZ * sW - sV * sZ) +
        sU * (sVZ * sV - sVV * sZ)) / det;
    b =
      (sUU * (sVZ * sW - sV * sZ) -
        sUZ * (sUV * sW - sV * sU) +
        sU * (sUV * sZ - sVZ * sU)) / det;
    c =
      (sUU * (sVV * sZ - sV * sVZ) -
        sUV * (sUV * sZ - sU * sVZ) +
        sUZ * (sUV * sV - sVV * sU)) / det;
    // Update Huber weights
    const delta = 0.035;
    for (let k = 0; k < m; k++) {
      const idx = indices[k];
      const u = ((idx % w) + 0.5) / w;
      const v = (((idx / w) | 0) + 0.5) / h;
      const r = Math.abs(z[idx] - (a * u + b * v + c));
      wt[k] = r <= delta ? 1 : delta / r;
    }
  }
  let sq = 0;
  for (let k = 0; k < m; k++) {
    const idx = indices[k];
    const u = ((idx % w) + 0.5) / w;
    const v = (((idx / w) | 0) + 0.5) / h;
    const r = z[idx] - (a * u + b * v + c);
    sq += r * r;
  }
  const rmse = Math.sqrt(sq / m);
  return { a, b, c, rmse };
}

// Compute local depth gradient & Laplacian curvature per patch
function computeDepthDerivatives(z, w, h) {
  const n = w * h;
  const gx = new Float32Array(n);
  const gy = new Float32Array(n);
  const curv = new Float32Array(n);
  if (!z) return { gx, gy, curv };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const zl = x > 0 ? z[i - 1] : z[i];
      const zr = x + 1 < w ? z[i + 1] : z[i];
      const zu = y > 0 ? z[i - w] : z[i];
      const zd = y + 1 < h ? z[i + w] : z[i];
      gx[i] = 0.5 * (zr - zl);
      gy[i] = 0.5 * (zd - zu);
      curv[i] = Math.abs(zl + zr + zu + zd - 4 * z[i]);
    }
  }
  return { gx, gy, curv };
}

// Support-plane-aware depth prominence:
// Fits a robust receding background/support plane to outer/lower low-curvature patches so
// tilted tabletops and crate lids stay near 0 prominence instead of masquerading as raised foreground!
function computeDepthProminence(z, w, h) {
  const n = w * h;
  const prom = new Float32Array(n);
  const planeProm = new Float32Array(n);
  if (!z) return { prom, planeProm, bgPlane: null };

  const { curv } = computeDepthDerivatives(z, w, h);
  const topZ = new Float32Array(w);
  for (let x = 0; x < w; x++) topZ[x] = Math.min(z[x], z[w + x]);

  // Fit background/support plane from outer rim + low-curvature outer band
  const planeSeeds = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const onOuter = x <= 1 || x >= w - 2 || y <= 1 || y >= h - 2;
      const onLowerFlank = y >= Math.floor(h * 0.45) && (x <= Math.floor(w * 0.22) || x >= Math.ceil(w * 0.78)) && curv[i] < 0.035;
      if (onOuter || onLowerFlank) planeSeeds.push(i);
    }
  }
  const bgPlane = fitRobustPlane(z, planeSeeds, w, h, 4);
  const hasRecedingPlane = bgPlane && bgPlane.b > 0.08 && bgPlane.rmse < 0.14;

  for (let y = 0; y < h; y++) {
    const leftZ = Math.min(z[y * w], z[y * w + 1]);
    const rightZ = Math.min(z[y * w + w - 1], z[y * w + w - 2]);
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const t = x / Math.max(1, w - 1);
      const u = (x + 0.5) / w;
      const horizRef = leftZ * (1 - t) + rightZ * t;
      const borderRef = Math.min(horizRef, 0.65 * horizRef + 0.35 * topZ[x]);
      const hProm = z[i] - borderRef;
      if (hasRecedingPlane) {
        const zP = bgPlane.a * u + bgPlane.b * v + bgPlane.c;
        const pRes = z[i] - zP;
        planeProm[i] = pRes;
        // Blend horizontal border prominence with plane-residual prominence without crushing flat
        // high-contrast objects resting on the plane (only dampens negative/near-zero plane residuals gently)
        prom[i] = pRes < 0.015 && hProm > 0.08 ? Math.max(pRes, 0.55 * hProm + 0.45 * pRes) : Math.max(pRes, 0.75 * hProm + 0.25 * pRes);
      } else {
        planeProm[i] = hProm;
        prom[i] = hProm;
      }
    }
  }
  return { prom, planeProm, bgPlane };
}

function bottleneckFlood(n, w, edges, sources) {
  const dist = new Uint16Array(n).fill(256);
  const bins = Array.from({ length: 256 }, () => []);
  for (const s of sources) {
    if (dist[s] > 0) { dist[s] = 0; bins[0].push(s); }
  }
  function visit(k, cost, edgeIdx) {
    const d = cost > edges[edgeIdx] ? cost : edges[edgeIdx];
    if (d >= 256 || d >= dist[k]) return;
    dist[k] = d;
    bins[d].push(k);
  }
  for (let cost = 0; cost < 256; cost++) {
    const q = bins[cost];
    while (q.length) {
      const j = q.pop();
      if (dist[j] !== cost) continue;
      if (j % w) visit(j - 1, cost, 2 * j);
      if ((j + 1) % w) visit(j + 1, cost, 2 * j + 2);
      if (j >= w) visit(j - w, cost, 2 * j + 1);
      if (j + w < n) visit(j + w, cost, 2 * (j + w) + 1);
    }
  }
  return dist;
}

function norm01(arr) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] < lo) lo = arr[i];
    if (arr[i] > hi) hi = arr[i];
  }
  const span = Math.max(1e-5, hi - lo);
  const out = new Float32Array(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = (arr[i] - lo) / span;
  return out;
}

function smooth3x3(arr, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0, tw = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const wt = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
          s += wt * arr[ny * w + nx];
          tw += wt;
        }
      }
      out[y * w + x] = s / tw;
    }
  }
  return out;
}

function buildEdges(f, z, w, h) {
  const n = w * h;
  const appEdges = new Uint8Array(n * 2);
  const depEdges = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) {
    const x = i % w, y = (i / w) | 0;
    const fi = f.subarray(i * D, (i + 1) * D);
    if (x > 0) {
      const c = dot384(fi, f, (i - 1) * D);
      appEdges[2 * i] = Math.round(255 * clamp((1 - c) * 1.7, 0, 1));
      depEdges[2 * i] = z ? Math.round(255 * clamp(3.0 * Math.abs(z[i] - z[i - 1]), 0, 1)) : 0;
    }
    if (y > 0) {
      const c = dot384(fi, f, (i - w) * D);
      appEdges[2 * i + 1] = Math.round(255 * clamp((1 - c) * 1.7, 0, 1));
      depEdges[2 * i + 1] = z ? Math.round(255 * clamp(3.0 * Math.abs(z[i] - z[i - w]), 0, 1)) : 0;
    }
  }
  return { appEdges, depEdges };
}

// Fast RGB -> approximate perceptual Lab-like triple (scaled ~[0,1]) for edge-snapped decomposition
function rgbToLab3(r, g, b) {
  const R = r / 255, G = g / 255, B = b / 255;
  const L = 0.299 * R + 0.587 * G + 0.114 * B;
  const a = 0.5 + 0.5 * (R - G);
  const bl = 0.5 + 0.5 * (0.5 * (R + G) - B);
  return [L, a, bl];
}

function computePatchLab(rgb, W, H, w, h) {
  const out = new Float32Array(w * h * 3);
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      let sL = 0, sA = 0, sB = 0, cnt = 0;
      for (const fy of [0.25, 0.5, 0.75]) {
        const iy = Math.min(H - 1, Math.floor(((py + fy) * H) / h));
        for (const fx of [0.25, 0.5, 0.75]) {
          const ix = Math.min(W - 1, Math.floor(((px + fx) * W) / w));
          const p = (iy * W + ix) * 3;
          const [L, a, bl] = rgbToLab3(rgb[p], rgb[p + 1], rgb[p + 2]);
          sL += L; sA += a; sB += bl; cnt++;
        }
      }
      const o = (py * w + px) * 3;
      out[o] = sL / cnt; out[o + 1] = sA / cnt; out[o + 2] = sB / cnt;
    }
  }
  return out;
}

function rgbDist(r1, g1, b1, r2, g2, b2) {
  return (Math.abs(r1 - r2) + Math.abs(g1 - g2) + Math.abs(b1 - b2)) / 3;
}

// Fast stride-2 cross-view checkpoint analysis (also retains normalized checkpoint grids for
// per-component multi-view survival verification!)
function analyzeCheckpoints(f0, w, h, rimModes, checkpoints) {
  const n = w * h;
  const persist = new Float32Array(n);
  if (!checkpoints || !checkpoints.length) {
    return { persist: null, motionCue: null, ckGrids: [], bgShiftMean: [0, 0] };
  }
  const targets = [];
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) targets.push(y * w + x);

  const shifts = [];
  const ckGrids = [];
  let totBgDx = 0, totBgDy = 0, totBgN = 0;
  for (const ck of checkpoints) {
    if (!ck?.field?.vectors || ck.field.width !== w || ck.field.height !== h) continue;
    const fc = normalizeVectors(ck.field.vectors, n);
    ckGrids.push(fc);
    let fgDx = 0, fgDy = 0, fgN = 0, bgDx = 0, bgDy = 0, bgN = 0;
    let fgMatchSum = 0, fgDispVar = 0;
    const fgDisps = [];
    const ckGrid = new Float32Array(n);

    for (const i of targets) {
      const fi = f0.subarray(i * D, (i + 1) * D);
      let bestSim = -1, bestJ = i;
      for (const j of targets) {
        const s = dot384(fi, fc, j * D);
        if (s > bestSim) { bestSim = s; bestJ = j; }
      }
      const x0 = i % w, y0 = (i / w) | 0;
      const x1 = bestJ % w, y1 = (bestJ / w) | 0;
      const u1 = (x1 + 0.5) / w, v1 = (y1 + 0.5) / h;
      const stayCenter = Math.exp(-((u1 - 0.5) ** 2 + (v1 - 0.5) ** 2) / 0.16);
      const val = Math.max(0, bestSim) * (0.35 + 0.65 * stayCenter);
      for (let dy = 0; dy <= 1 && y0 + dy < h; dy++) {
        for (let dx = 0; dx <= 1 && x0 + dx < w; dx++) {
          ckGrid[(y0 + dy) * w + (x0 + dx)] = val;
        }
      }
      const dx = (x1 - x0) / w, dy = (y1 - y0) / h;
      const isRim = x0 <= 1 || x0 >= w - 2 || y0 <= 1 || y0 >= h - 2;
      if (isRim && bestSim > 0.55) {
        bgDx += dx; bgDy += dy; bgN++;
      } else if (!isRim && bestSim > 0.55) {
        let rimSim = -1;
        for (const rm of rimModes) rimSim = Math.max(rimSim, dot384(rm, fi, 0));
        if (rimSim < 0.72) {
          fgDx += dx; fgDy += dy; fgN++;
          fgMatchSum += bestSim;
          fgDisps.push([dx, dy]);
        }
      }
    }
    for (let i = 0; i < n; i++) persist[i] += ckGrid[i] / checkpoints.length;
    if (fgN >= 4 && bgN >= 4) {
      fgDx /= fgN; fgDy /= fgN;
      bgDx /= bgN; bgDy /= bgN;
      totBgDx += bgDx; totBgDy += bgDy; totBgN++;
      for (const [dx, dy] of fgDisps) fgDispVar += (dx - fgDx) ** 2 + (dy - fgDy) ** 2;
      fgDispVar = Math.sqrt(fgDispVar / fgN);
      shifts.push({
        fg_shift: [fgDx, fgDy],
        bg_shift: [bgDx, bgDy],
        fg_bg_shift_diff: Math.hypot(fgDx - bgDx, fgDy - bgDy),
        fg_disp_std: fgDispVar,
        fg_match_mean: fgMatchSum / fgN,
      });
    }
  }
  return {
    persist,
    motionCue: shifts.length ? shifts : null,
    ckGrids,
    bgShiftMean: totBgN ? [totBgDx / totBgN, totBgDy / totBgN] : [0, 0],
  };
}

// Verify whether a specific set of patch indices persists & moves rigidly with the subject core across checkpoints!
function verifyComponentInCheckpoints(f0, w, h, patchIndices, coreShift, bgShift, ckGrids) {
  if (!ckGrids || !ckGrids.length || !patchIndices || !patchIndices.length) return null;
  const targets = [];
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) targets.push(y * w + x);

  // Sample up to 12 representative patches from this candidate component
  const step = Math.max(1, Math.floor(patchIndices.length / 12));
  const sample = [];
  for (let k = 0; k < patchIndices.length && sample.length < 12; k += step) sample.push(patchIndices[k]);

  let simSum = 0, dxSum = 0, dySum = 0, cnt = 0;
  for (const fc of ckGrids) {
    for (const i of sample) {
      const fi = f0.subarray(i * D, (i + 1) * D);
      let bestSim = -1, bestJ = i;
      for (const j of targets) {
        const s = dot384(fi, fc, j * D);
        if (s > bestSim) { bestSim = s; bestJ = j; }
      }
      simSum += bestSim;
      dxSum += ((bestJ % w) - (i % w)) / w;
      dySum += (((bestJ / w) | 0) - ((i / w) | 0)) / h;
      cnt++;
    }
  }
  if (!cnt) return null;
  const meanSim = simSum / cnt;
  const meanDx = dxSum / cnt;
  const meanDy = dySum / cnt;
  const distCore = Math.hypot(meanDx - coreShift[0], meanDy - coreShift[1]);
  const distBg = Math.hypot(meanDx - bgShift[0], meanDy - bgShift[1]);
  const coreBgSep = Math.hypot(coreShift[0] - bgShift[0], coreShift[1] - bgShift[1]);
  const persists = meanSim >= 0.50;
  const tracksBackground = coreBgSep >= 0.045 && distBg + 0.025 < distCore && distCore > 0.085;
  const coheresWithCore = persists && !tracksBackground && distCore <= Math.max(0.16, coreBgSep * 1.15);
  return {
    mean_sim: Number(meanSim.toFixed(3)),
    shift: [Number(meanDx.toFixed(3)), Number(meanDy.toFixed(3))],
    dist_core: Number(distCore.toFixed(3)),
    dist_bg: Number(distBg.toFixed(3)),
    persists,
    coheres_with_core: coheresWithCore,
    tracks_background: tracksBackground,
  };
}

// Stage 1 Support-Surface Detector (Planar-First + Tight Core!):
// Identifies flat, receding planar surfaces (tabletops, desks, crate lids, shelves)
// sitting beneath/flanking a protruding core BEFORE locking the foreground mask!
// Keeps core tight (`cos >= 0.78`, Lab-bounded) so light objects on light desks NEVER leak into coreQ,
// and guards flat objects (`core_height_above_plane < 0.06` & small `area`) from losing their own cover!
function detectSupportSurfaces(f, zGrid, deriv, patchLab, isRim, primaryIdx, posSeeds, nearProto, rimModes, w, h) {
  const n = w * h;
  const supportMask = new Uint8Array(n);
  const supportSurfaces = [];
  if (!zGrid) return { supportMask, supportSurfaces };
  const { curv, gy } = deriv;

  // Build TIGHT compact core around primaryIdx (stops at appearance/Lab/depth transitions so desks never join core!)
  const pLab0 = [patchLab[primaryIdx * 3], patchLab[primaryIdx * 3 + 1], patchLab[primaryIdx * 3 + 2]];
  const coreVis = new Uint8Array(n);
  const coreQ = [...posSeeds];
  for (const s of posSeeds) coreVis[s] = 1;
  let coreMinX = w, coreMaxX = 0, coreMinY = h, coreMaxY = 0;
  for (let qi = 0; qi < coreQ.length && coreQ.length < Math.floor(n * 0.18); qi++) {
    const cur = coreQ[qi];
    const cx = cur % w, cy = (cur / w) | 0;
    if (cx < coreMinX) coreMinX = cx; if (cx > coreMaxX) coreMaxX = cx;
    if (cy < coreMinY) coreMinY = cy; if (cy > coreMaxY) coreMaxY = cy;
    for (const nb of [cx > 0 ? cur - 1 : -1, cx + 1 < w ? cur + 1 : -1, cy > 0 ? cur - w : -1, cy + 1 < h ? cur + w : -1]) {
      if (nb < 0 || coreVis[nb] || isRim[nb]) continue;
      const lD = Math.hypot(patchLab[nb * 3] - pLab0[0], patchLab[nb * 3 + 1] - pLab0[1], patchLab[nb * 3 + 2] - pLab0[2]);
      if (dot384(nearProto, f, nb * D) >= 0.78 && Math.abs(zGrid[nb] - zGrid[cur]) <= 0.08 && lD <= 0.28) {
        coreVis[nb] = 1;
        coreQ.push(nb);
      }
    }
  }
  const coreW = Math.max(2, coreMaxX - coreMinX + 1);
  const coreMeanY = coreQ.reduce((s, i) => s + ((i / w) | 0), 0) / Math.max(1, coreQ.length);
  const coreVec = meanVec(f, coreQ) || nearProto;

  // Scan ALL smooth receding planar patches flanking/beneath the core (including border-touching desk slabs!)
  const seedCand = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (coreVis[i] || isRim[i]) continue;
    const x = i % w, y = (i / w) | 0;
    if (y < Math.max(2, coreMinY)) continue;
    if (curv[i] > 0.042 || gy[i] < 0.002) continue;
    if (dot384(coreVec, f, i * D) >= 0.66) continue;
    // Seed either adjacent to core (within 3 patches) OR along lower flank columns!
    let nearCore = false;
    for (let dy = -3; dy <= 3 && !nearCore; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= h) continue;
      for (let dx = -3; dx <= 3; dx++) {
        const nx = x + dx;
        if (nx >= 0 && nx < w && coreVis[ny * w + nx]) { nearCore = true; break; }
      }
    }
    if (nearCore) seedCand[i] = 1;
  }

  const visited = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!seedCand[i] || visited[i]) continue;
    const seedVec = f.subarray(i * D, (i + 1) * D);
    const sL = patchLab[i * 3], sA = patchLab[i * 3 + 1], sB = patchLab[i * 3 + 2];
    const comp = [i];
    visited[i] = 1;
    let borderBits = 0;
    let minX = w, maxX = 0, minY = h, maxY = 0;
    let ySum = 0;
    let touchesCore = 0;

    for (let k = 0; k < comp.length && comp.length < Math.floor(n * 0.58); k++) {
      const cur = comp[k];
      const cx = cur % w, cy = (cur / w) | 0;
      if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
      ySum += cy;
      if (cx <= 1) borderBits |= 1;
      if (cx >= w - 2) borderBits |= 2;
      if (cy <= 1) borderBits |= 4;
      if (cy >= h - 2) borderBits |= 8;

      for (const nb of [cx > 0 ? cur - 1 : -1, cx + 1 < w ? cur + 1 : -1, cy > 0 ? cur - w : -1, cy + 1 < h ? cur + w : -1]) {
        if (nb < 0) continue;
        if (coreVis[nb]) { touchesCore++; continue; }
        if (visited[nb]) continue;
        const appLocal = dot384(seedVec, f, nb * D);
        const appNb = dot384(f.subarray(cur * D, (cur + 1) * D), f, nb * D);
        const labD = Math.hypot(patchLab[nb * 3] - sL, patchLab[nb * 3 + 1] - sA, patchLab[nb * 3 + 2] - sB);
        const depStep = Math.abs(zGrid[nb] - zGrid[cur]);
        const notCore = dot384(coreVec, f, nb * D) < 0.64;
        if ((appLocal >= 0.68 || (appNb >= 0.78 && labD <= 0.20)) && depStep <= 0.065 && curv[nb] <= 0.055 && notCore) {
          visited[nb] = 1;
          comp.push(nb);
        }
      }
    }

    if (comp.length < 14) continue;
    const plane = fitRobustPlane(zGrid, comp, w, h, 4);
    if (!plane) continue;

    const compW = maxX - minX + 1;
    const compMeanY = ySum / comp.length;
    const borderEdges =
      ((borderBits & 1) ? 1 : 0) +
      ((borderBits & 2) ? 1 : 0) +
      ((borderBits & 4) ? 1 : 0) +
      ((borderBits & 8) ? 1 : 0);
    const flankRatio = compW / coreW;
    const flanksBothSides = minX < coreMinX - 1 && maxX > coreMaxX + 1;
    const compVec = meanVec(f, comp);
    const cosCore = compVec ? dot384(coreVec, compVec, 0) : 1;
    let cosRim = -1;
    if (compVec) for (const rm of rimModes) cosRim = Math.max(cosRim, dot384(rm, compVec, 0));

    // Must fit a smooth receding plane, be distinct from core, and flank/surround or reach borders!
    const isBelowOrFlanking = (compMeanY > coreMeanY || flanksBothSides) && (flanksBothSides || borderEdges >= 1 || flankRatio >= 1.45);
    const isFlatReceding = plane.rmse <= 0.030 && plane.b >= 0.04;
    const isDistinctFromCore = cosCore <= 0.62;
    const isSubstantial = comp.length / n >= 0.09;

    if (isBelowOrFlanking && isFlatReceding && isDistinctFromCore && isSubstantial) {
      let coreAbove = 0, coreChecked = 0;
      for (const ci of coreQ) {
        const cu = ((ci % w) + 0.5) / w;
        const cv = (((ci / w) | 0) + 0.5) / h;
        coreAbove += zGrid[ci] - (plane.a * cu + plane.b * cv + plane.c);
        coreChecked++;
      }
      const meanCoreAbove = coreChecked ? coreAbove / coreChecked : 0;
      // Require protruding core OR clear 2-border / bilateral flanking slab
      if (meanCoreAbove >= 0.030 || flanksBothSides || borderEdges >= 2) {
        for (const ci of comp) supportMask[ci] = 1;
        // Coplanar support-plane extension: if the object splits a single desk/tabletop into
        // left and right halves in 2D, extend supportMask cleanly to ALL coplanar appearance-matching
        // patches lying on the exact same fitted 3D plane z = a*u + b*v + c!
        if (compVec) {
          for (let j = 0; j < n; j++) {
            if (supportMask[j] || coreVis[j]) continue;
            if (curv[j] > 0.038) continue;
            const ju = ((j % w) + 0.5) / w;
            const jv = (((j / w) | 0) + 0.5) / h;
            const zExp = plane.a * ju + plane.b * jv + plane.c;
            if (Math.abs(zGrid[j] - zExp) <= 0.024 && dot384(compVec, f, j * D) >= 0.66 && dot384(coreVec, f, j * D) < 0.70) {
              supportMask[j] = 1;
              comp.push(j);
            }
          }
        }
        // Protect flat resting objects (e.g. a thin book with meanCoreAbove < 0.07):
        // gently clear supportMask on the 1-patch immediate halo touching coreVis so the object's own edge is never clipped!
        if (meanCoreAbove < 0.075) {
          const toClear = [];
          for (let j = 0; j < n; j++) {
            if (!supportMask[j]) continue;
            const jx = j % w, jy = (j / w) | 0;
            if (
              (jx > 0 && coreVis[j - 1]) ||
              (jx + 1 < w && coreVis[j + 1]) ||
              (jy > 0 && coreVis[j - w]) ||
              (jy + 1 < h && coreVis[j + w])
            ) {
              toClear.push(j);
            }
          }
          for (const j of toClear) supportMask[j] = 0;
        }
        supportSurfaces.push({
          id: supportSurfaces.length + 1,
          patchCount: comp.length,
          area_frac: Number((comp.length / n).toFixed(4)),
          bbox_norm: [
            Number((minX / w).toFixed(3)),
            Number((minY / h).toFixed(3)),
            Number((compW / w).toFixed(3)),
            Number(((maxY - minY + 1) / h).toFixed(3)),
          ],
          plane_rmse: Number(plane.rmse.toFixed(4)),
          receding_slope: Number((plane.b / h).toFixed(4)),
          flank_ratio: Number(flankRatio.toFixed(2)),
          flanks_both_sides: flanksBothSides,
          border_edges: borderEdges,
          cos_core: Number(cosCore.toFixed(3)),
          cos_rim: Number(cosRim.toFixed(3)),
          core_height_above_plane: Number(meanCoreAbove.toFixed(4)),
          touches_core_patches: touchesCore,
          patchIndices: comp,
        });
      }
    }
  }

  // Pass 2: Draped / Elevated Pedestal Support Pad (`support_style: "pedestal_pad"`):
  // Catches curved/draped stools, plinths, and raised shelves directly beneath a subject
  // whose front skirt drops downward (negative receding slope / higher curvature), strictly
  // requiring stark appearance + Lab discontinuity, bottom contact with core, and bilateral
  // flanking or bottom-border support before submitting to executable Brain Library motifs!
  let cL = 0, cA = 0, cB = 0;
  for (const ci of coreQ) {
    cL += patchLab[ci * 3];
    cA += patchLab[ci * 3 + 1];
    cB += patchLab[ci * 3 + 2];
  }
  const invCore = 1 / Math.max(1, coreQ.length);
  cL *= invCore; cA *= invCore; cB *= invCore;

  const pedVisited = new Uint8Array(n);
  const scanX0 = Math.max(0, coreMinX - 3);
  const scanX1 = Math.min(w - 1, coreMaxX + 3);
  const scanY0 = Math.max(coreMinY + 1, coreMaxY - 1);
  for (let py = scanY0; py < h; py++) {
    for (let px = scanX0; px <= scanX1; px++) {
      const i = py * w + px;
      if (coreVis[i] || isRim[i] || supportMask[i] || pedVisited[i]) continue;
      if (dot384(coreVec, f, i * D) > 0.50) continue;
      const seedLabD = Math.hypot(patchLab[i * 3] - cL, patchLab[i * 3 + 1] - cA, patchLab[i * 3 + 2] - cB);
      if (seedLabD < 0.24) continue;

      const seedVec = f.subarray(i * D, (i + 1) * D);
      const sL = patchLab[i * 3], sA = patchLab[i * 3 + 1], sB = patchLab[i * 3 + 2];
      const comp = [i];
      pedVisited[i] = 1;
      let borderBits = 0;
      let minX = w, maxX = 0, minY = h, maxY = 0;
      let ySum = 0, touchesCore = 0, labContrastSum = 0;

      for (let k = 0; k < comp.length && comp.length < Math.floor(n * 0.48); k++) {
        const cur = comp[k];
        const cx = cur % w, cy = (cur / w) | 0;
        if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
        ySum += cy;
        labContrastSum += Math.hypot(patchLab[cur * 3] - cL, patchLab[cur * 3 + 1] - cA, patchLab[cur * 3 + 2] - cB);
        if (cx <= 1) borderBits |= 1;
        if (cx >= w - 2) borderBits |= 2;
        if (cy <= 1) borderBits |= 4;
        if (cy >= h - 2) borderBits |= 8;

        for (const nb of [cx > 0 ? cur - 1 : -1, cx + 1 < w ? cur + 1 : -1, cy > 0 ? cur - w : -1, cy + 1 < h ? cur + w : -1]) {
          if (nb < 0) continue;
          if (coreVis[nb]) { touchesCore++; continue; }
          if (pedVisited[nb] || supportMask[nb]) continue;
          const nby = (nb / w) | 0;
          if (nby < coreMinY + 1) continue;
          const appLocal = dot384(seedVec, f, nb * D);
          const appNb = dot384(f.subarray(cur * D, (cur + 1) * D), f, nb * D);
          const labD = Math.hypot(patchLab[nb * 3] - sL, patchLab[nb * 3 + 1] - sA, patchLab[nb * 3 + 2] - sB);
          const notCore = dot384(coreVec, f, nb * D) <= 0.54;
          if ((appLocal >= 0.68 || (appNb >= 0.78 && labD <= 0.20)) && notCore) {
            pedVisited[nb] = 1;
            comp.push(nb);
          }
        }
      }

      const areaFrac = comp.length / n;
      if (comp.length < 10 || areaFrac < 0.06 || areaFrac > 0.48) continue;
      const compW = maxX - minX + 1;
      const compMeanY = ySum / comp.length;
      const meanLabContrast = labContrastSum / comp.length;
      const flankRatio = compW / coreW;
      const flanksBothSides = minX <= coreMinX && maxX >= coreMaxX && flankRatio >= 1.15;
      const touchesBottom = (borderBits & 8) !== 0;
      const borderEdges =
        ((borderBits & 1) ? 1 : 0) +
        ((borderBits & 2) ? 1 : 0) +
        ((borderBits & 4) ? 1 : 0) +
        ((borderBits & 8) ? 1 : 0);
      const compVec = meanVec(f, comp);
      const cosCore = compVec ? dot384(coreVec, compVec, 0) : 1;
      let cosRim = -1;
      if (compVec) for (const rm of rimModes) cosRim = Math.max(cosRim, dot384(rm, compVec, 0));

      const strictlyBelow = compMeanY > coreMeanY + 1.2 && minY >= coreMinY + 1 && touchesCore >= 2;
      const supportFootprint = flanksBothSides || (touchesBottom && flankRatio >= 1.08);
      if (strictlyBelow && supportFootprint && cosCore <= 0.54 && meanLabContrast >= 0.24) {
        const plane = fitRobustPlane(zGrid, comp, w, h, 3);
        supportSurfaces.push({
          id: supportSurfaces.length + 1,
          support_style: "pedestal_pad",
          below_core: true,
          lab_contrast: Number(meanLabContrast.toFixed(3)),
          patchCount: comp.length,
          area_frac: Number(areaFrac.toFixed(4)),
          bbox_norm: [
            Number((minX / w).toFixed(3)),
            Number((minY / h).toFixed(3)),
            Number((compW / w).toFixed(3)),
            Number(((maxY - minY + 1) / h).toFixed(3)),
          ],
          plane_rmse: plane ? Number(plane.rmse.toFixed(4)) : 0.08,
          receding_slope: plane ? Number((plane.b / h).toFixed(4)) : 0,
          flank_ratio: Number(flankRatio.toFixed(2)),
          flanks_both_sides: flanksBothSides,
          border_edges: borderEdges,
          cos_core: Number(cosCore.toFixed(3)),
          cos_rim: Number(cosRim.toFixed(3)),
          core_height_above_plane: 0.08,
          touches_core_patches: touchesCore,
          patchIndices: comp,
        });
      }
    }
  }
  return { supportMask, supportSurfaces };
}

// Carve confirmed interior openings (handles, chair backrest/strut gaps) without
// shredding solid interiors or disconnecting thin supporting rims.
function carveOpenings(mask, rgb, W, H, fgGrid, w, h, fullDepth, brainOpts = {}) {
  const N = W * H;
  let fgCount = 0;
  for (let i = 0; i < N; i++) if (mask[i]) fgCount++;
  if (fgCount < 200) return { mask, openings: [], acceptedOpenings: [], rejectedOpenings: [], bgModes: [] };

  const dil = new Uint8Array(mask);
  const tmp = new Uint8Array(N);
  for (let step = 0; step < 5; step++) {
    tmp.set(dil);
    for (let y = 1; y < H - 1; y++) {
      const row = y * W;
      for (let x = 1; x < W - 1; x++) {
        const i = row + x;
        if (dil[i]) continue;
        if (dil[i - 1] || dil[i + 1] || dil[i - W] || dil[i + W]) tmp[i] = 255;
      }
    }
    dil.set(tmp);
  }

  const binCnt = new Int32Array(64);
  const binR = new Float64Array(64), binG = new Float64Array(64), binB = new Float64Array(64);
  let extN = 0;
  for (let y = 0; y < H; y += 2) {
    const py = Math.min(h - 1, Math.floor((y * h) / H));
    for (let x = 0; x < W; x += 2) {
      const i = y * W + x;
      if (dil[i]) continue;
      const px = Math.min(w - 1, Math.floor((x * w) / W));
      if (fgGrid[py * w + px] > 0.36) continue;
      const r = rgb[3 * i], g = rgb[3 * i + 1], b = rgb[3 * i + 2];
      const bin = ((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6);
      binCnt[bin]++; binR[bin] += r; binG[bin] += g; binB[bin] += b; extN++;
    }
  }
  const bgModes = [];
  if (extN >= 40) {
    const order = Array.from({ length: 64 }, (_, i) => i).sort((a, b) => binCnt[b] - binCnt[a]);
    for (const bin of order) {
      if (binCnt[bin] < Math.max(12, extN * 0.05)) break;
      const mr = binR[bin] / binCnt[bin], mg = binG[bin] / binCnt[bin], mb = binB[bin] / binCnt[bin];
      if (bgModes.some((m) => rgbDist(m[0], m[1], m[2], mr, mg, mb) < 26)) continue;
      bgModes.push([mr, mg, mb]);
      if (bgModes.length >= 3) break;
    }
  }

  let fgR = 0, fgG = 0, fgB = 0, fgHi = 0;
  for (let y = 0; y < H; y += 2) {
    const py = Math.min(h - 1, Math.floor((y * h) / H));
    for (let x = 0; x < W; x += 2) {
      const i = y * W + x;
      if (!mask[i]) continue;
      const px = Math.min(w - 1, Math.floor((x * w) / W));
      if (fgGrid[py * w + px] < 0.65) continue;
      fgR += rgb[3 * i]; fgG += rgb[3 * i + 1]; fgB += rgb[3 * i + 2]; fgHi++;
    }
  }
  if (fgHi < 30 || !bgModes.length) return { mask, openings: [], acceptedOpenings: [], rejectedOpenings: [], bgModes };
  fgR /= fgHi; fgG /= fgHi; fgB /= fgHi;

  const fgPx = interpolate(fgGrid, w, h, W, H);
  const depPx = fullDepth ? interpolate(fullDepth.data, fullDepth.dw, fullDepth.dh, W, H) : null;

  const cand = new Uint8Array(N);
  for (let y = 2; y < H - 2; y++) {
    const row = y * W;
    for (let x = 2; x < W - 2; x++) {
      const i = row + x;
      if (!mask[i]) continue;
      const fgS = fgPx[i];
      if (fgS > 0.62) continue;
      const r = rgb[3 * i], g = rgb[3 * i + 1], b = rgb[3 * i + 2];
      let dBg = 255;
      for (const m of bgModes) dBg = Math.min(dBg, rgbDist(r, g, b, m[0], m[1], m[2]));
      const dFg = rgbDist(r, g, b, fgR, fgG, fgB);
      const colorBgLike = dBg < 26 && dBg < 0.68 * dFg;
      const weakFgAndBg = fgS < 0.44 && dBg < 36;
      if (colorBgLike || weakFgAndBg) cand[i] = 1;
    }
  }

  const seen = new Uint8Array(N);
  const outMask = Buffer.from(mask);
  const openingCandidates = [];
  const pocketPixels = new Map();
  const queue = new Int32Array(N);

  for (let i = 0; i < N; i++) {
    if (!cand[i] || seen[i]) continue;
    let head = 0, tail = 0;
    queue[tail++] = i; seen[i] = 1;
    let minX = W, maxX = 0, minY = H, maxY = 0;
    let rimCount = 0, exteriorTouch = 0;
    let rimDepthSum = 0, rimDepthN = 0, pocketDepthSum = 0, pocketBgDistSum = 0;
    let bgHits = 0, fgProbSum = 0, lumSum = 0, lum2Sum = 0, hiHits = 0;

    while (head < tail) {
      const cur = queue[head++];
      const x = cur % W, y = (cur / W) | 0;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (depPx) pocketDepthSum += depPx[cur];
      fgProbSum += fgPx[cur];
      const r = rgb[3 * cur], g = rgb[3 * cur + 1], b = rgb[3 * cur + 2];
      const lum = (r + 2 * g + b) * 0.25;
      lumSum += lum; lum2Sum += lum * lum;
      if (lum > 230) hiHits++;
      let dBg = 255;
      for (const m of bgModes) dBg = Math.min(dBg, rgbDist(r, g, b, m[0], m[1], m[2]));
      pocketBgDistSum += dBg;
      if (dBg < 28) bgHits++;
      for (const nb of [cur - 1, cur + 1, cur - W, cur + W]) {
        if (nb < 0 || nb >= N) continue;
        if (!mask[nb]) exteriorTouch++;
        else if (cand[nb]) { if (!seen[nb]) { seen[nb] = 1; queue[tail++] = nb; } }
        else { rimCount++; if (depPx) { rimDepthSum += depPx[nb]; rimDepthN++; } }
      }
    }
    const area = tail;
    if (area < 28 || area > fgCount * 0.30) continue;
    const perim = rimCount + exteriorTouch;
    if (perim === 0 || rimCount / perim < 0.72) continue;
    const depthDrop = depPx && rimDepthN > 0 ? rimDepthSum / rimDepthN - pocketDepthSum / area : 0;
    const meanBgDist = pocketBgDistSum / area;
    const meanLum = lumSum / area;
    const lumStd = Math.sqrt(Math.max(0, lum2Sum / area - meanLum * meanLum));
    const cid = openingCandidates.length + 1;
    pocketPixels.set(cid, queue.slice(0, tail));
    openingCandidates.push({
      id: cid,
      bbox_norm: [minX / W, minY / H, (maxX - minX + 1) / W, (maxY - minY + 1) / H],
      area_px: area,
      area_frac: Number((area / fgCount).toFixed(4)),
      rim_enclosure: Number((rimCount / perim).toFixed(3)),
      depth_drop: Number(depthDrop.toFixed(4)),
      depth_behind_rim: depthDrop >= 0.025 || meanBgDist <= 22,
      bg_dist: Number(meanBgDist.toFixed(1)),
      bg_match_frac: Number((bgHits / area).toFixed(3)),
      mean_fg_prob: Number((fgProbSum / area).toFixed(3)),
      interior_luma_std: Number(lumStd.toFixed(1)),
      highlight_frac: Number((hiHits / area).toFixed(4)),
      enclosed_by_foreground: rimCount / perim >= 0.72,
    });
  }

  // CAUSAL BRAIN OPENING GATE: only pockets accepted by executable library motifs are carved!
  const openingEval = evaluateOpeningMotifs({
    openingCandidates,
    useLibrary: brainOpts.useLibrary !== false,
    library: brainOpts.library,
  });
  const openings = openingEval.accepted;
  for (const op of openings) {
    const pxList = pocketPixels.get(op.id);
    if (pxList) {
      for (let k = 0; k < pxList.length; k++) outMask[pxList[k]] = 0;
    }
  }

  // Record ALL enclosed holes (including those preserved by boundary())
  const extVisited = new Uint8Array(N);
  const bq = new Int32Array(N);
  let bh = 0, bt = 0;
  for (let x = 0; x < W; x++) {
    if (!outMask[x]) { extVisited[x] = 1; bq[bt++] = x; }
    const b = (H - 1) * W + x;
    if (!outMask[b] && !extVisited[b]) { extVisited[b] = 1; bq[bt++] = b; }
  }
  for (let y = 1; y < H - 1; y++) {
    const l = y * W, r = l + W - 1;
    if (!outMask[l] && !extVisited[l]) { extVisited[l] = 1; bq[bt++] = l; }
    if (!outMask[r] && !extVisited[r]) { extVisited[r] = 1; bq[bt++] = r; }
  }
  while (bh < bt) {
    const cur = bq[bh++];
    const x = cur % W, y = (cur / W) | 0;
    if (x > 0 && !outMask[cur - 1] && !extVisited[cur - 1]) { extVisited[cur - 1] = 1; bq[bt++] = cur - 1; }
    if (x + 1 < W && !outMask[cur + 1] && !extVisited[cur + 1]) { extVisited[cur + 1] = 1; bq[bt++] = cur + 1; }
    if (y > 0 && !outMask[cur - W] && !extVisited[cur - W]) { extVisited[cur - W] = 1; bq[bt++] = cur - W; }
    if (y + 1 < H && !outMask[cur + W] && !extVisited[cur + W]) { extVisited[cur + W] = 1; bq[bt++] = cur + W; }
  }
  const holeSeen = new Uint8Array(N);
  const allOpenings = [];
  for (let i = 0; i < N; i++) {
    if (outMask[i] || extVisited[i] || holeSeen[i]) continue;
    let h0 = 0, t0 = 0;
    bq[t0++] = i; holeSeen[i] = 1;
    let minX = W, maxX = 0, minY = H, maxY = 0;
    while (h0 < t0) {
      const cur = bq[h0++];
      const x = cur % W, y = (cur / W) | 0;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x > 0 && !outMask[cur - 1] && !extVisited[cur - 1] && !holeSeen[cur - 1]) { holeSeen[cur - 1] = 1; bq[t0++] = cur - 1; }
      if (x + 1 < W && !outMask[cur + 1] && !extVisited[cur + 1] && !holeSeen[cur + 1]) { holeSeen[cur + 1] = 1; bq[t0++] = cur + 1; }
      if (y > 0 && !outMask[cur - W] && !extVisited[cur - W] && !holeSeen[cur - W]) { holeSeen[cur - W] = 1; bq[t0++] = cur - W; }
      if (y + 1 < H && !outMask[cur + W] && !extVisited[cur + W] && !holeSeen[cur + W]) { holeSeen[cur + W] = 1; bq[t0++] = cur + W; }
    }
    if (t0 >= 25) {
      allOpenings.push({
        id: allOpenings.length + 1,
        bbox_norm: [
          Number((minX / W).toFixed(4)),
          Number((minY / H).toFixed(4)),
          Number(((maxX - minX + 1) / W).toFixed(4)),
          Number(((maxY - minY + 1) / H).toFixed(4)),
        ],
        area_px: t0,
        carved_by_aperture_pass: openings.some(
          (o) => Math.abs(o.bbox_norm[0] - minX / W) < 0.05 && Math.abs(o.bbox_norm[1] - minY / H) < 0.05,
        ),
      });
    }
  }
  return {
    mask: outMask,
    openings: allOpenings,
    acceptedOpenings: openings,
    rejectedOpenings: openingEval.rejected,
    bgModes,
  };
}

function keepAnchoredComponent(mask, W, H, anchorIdx) {
  const N = W * H;
  let start = anchorIdx;
  if (!mask[start]) {
    const ax = anchorIdx % W, ay = (anchorIdx / W) | 0;
    let bestD = Infinity;
    for (let dy = -12; dy <= 12; dy++) {
      const y = ay + dy;
      if (y < 0 || y >= H) continue;
      for (let dx = -12; dx <= 12; dx++) {
        const x = ax + dx;
        if (x < 0 || x >= W) continue;
        if (mask[y * W + x] && dx * dx + dy * dy < bestD) {
          bestD = dx * dx + dy * dy;
          start = y * W + x;
        }
      }
    }
    if (!mask[start]) return null;
  }
  const out = Buffer.alloc(N);
  const q = new Int32Array(N);
  let h = 0, t = 0;
  q[t++] = start; out[start] = 255;
  while (h < t) {
    const cur = q[h++];
    const x = cur % W, y = (cur / W) | 0;
    if (x > 0 && mask[cur - 1] && !out[cur - 1]) { out[cur - 1] = 255; q[t++] = cur - 1; }
    if (x + 1 < W && mask[cur + 1] && !out[cur + 1]) { out[cur + 1] = 255; q[t++] = cur + 1; }
    if (y > 0 && mask[cur - W] && !out[cur - W]) { out[cur - W] = 255; q[t++] = cur - W; }
    if (y + 1 < H && mask[cur + W] && !out[cur + W]) { out[cur + W] = 255; q[t++] = cur + W; }
  }
  return { mask: out, area: t };
}

function countSubstantialComponents(mask, W, H, minFrac = 0.015) {
  const N = W * H;
  let tot = 0;
  for (let i = 0; i < N; i++) if (mask[i]) tot++;
  if (tot < 40) return 0;
  const minArea = Math.max(25, Math.floor(tot * minFrac));
  const seen = new Uint8Array(N);
  const q = new Int32Array(N);
  let cc = 0;
  for (let i = 0; i < N; i++) {
    if (!mask[i] || seen[i]) continue;
    let h = 0, t = 0;
    q[t++] = i; seen[i] = 1;
    while (h < t) {
      const cur = q[h++];
      const x = cur % W, y = (cur / W) | 0;
      if (x > 0 && mask[cur - 1] && !seen[cur - 1]) { seen[cur - 1] = 1; q[t++] = cur - 1; }
      if (x + 1 < W && mask[cur + 1] && !seen[cur + 1]) { seen[cur + 1] = 1; q[t++] = cur + 1; }
      if (y > 0 && mask[cur - W] && !seen[cur - W]) { seen[cur - W] = 1; q[t++] = cur - W; }
      if (y + 1 < H && mask[cur + W] && !seen[cur + W]) { seen[cur + W] = 1; q[t++] = cur + W; }
    }
    if (t >= minArea) cc++;
  }
  return cc;
}

// Measure original-pixel bridge evidence inside the coaxial corridor between a core component
// and a coaxially aligned detached exterior candidate.
// STRICTLY expects XYWH (`[x, y, w, h]`) for BOTH `coreBboxXywh` and `candBboxXywh`!
export function inspectCoaxialCorridor(rgb, W, H, depPx, bgModes, coreBboxXywh, candBboxXywh, isVertical) {
  let x0, x1, y0, y1;
  const [cX, cY, cW, cH] = coreBboxXywh;
  const [kX, kY, kW, kH] = candBboxXywh;
  if (isVertical) {
    // Strictly require non-overlapping vertical separation (never wrap an overlapping candidate
    // into a bogus 3px inverted strip on the far side of the object!).
    if (kY + kH <= cY) {
      y0 = clamp(kY + kH - 2, 1, H - 2);
      y1 = clamp(cY + 2, y0 + 2, H - 2);
    } else if (cY + cH <= kY) {
      y0 = clamp(cY + cH - 2, 1, H - 2);
      y1 = clamp(kY + 2, y0 + 2, H - 2);
    } else {
      return {
        bbox_px: [0, 0, 0, 0],
        invalid_overlap: true,
        edge_density: 0,
        depth_continuity: 0,
        non_bg_frac: 0,
        wall_edge_pair: false,
        is_vertical: true,
      };
    }
    const ovL = Math.max(cX, kX);
    const ovR = Math.min(cX + cW, kX + kW);
    const midX = ovR > ovL ? 0.5 * (ovL + ovR) : 0.5 * (kX + 0.5 * kW + cX + 0.5 * cW);
    const halfW = Math.max(6, Math.round(0.55 * Math.min(kW, cW)));
    x0 = clamp(Math.floor(midX - halfW), 1, W - 2);
    x1 = clamp(Math.ceil(midX + halfW), x0 + 2, W - 2);
  } else {
    if (kX + kW <= cX) {
      x0 = clamp(kX + kW - 2, 1, W - 2);
      x1 = clamp(cX + 2, x0 + 2, W - 2);
    } else if (cX + cW <= kX) {
      x0 = clamp(cX + cW - 2, 1, W - 2);
      x1 = clamp(kX + 2, x0 + 2, W - 2);
    } else {
      return {
        bbox_px: [0, 0, 0, 0],
        invalid_overlap: true,
        edge_density: 0,
        depth_continuity: 0,
        non_bg_frac: 0,
        wall_edge_pair: false,
        is_vertical: false,
      };
    }
    const ovT = Math.max(cY, kY);
    const ovB = Math.min(cY + cH, kY + kH);
    const midY = ovB > ovT ? 0.5 * (ovT + ovB) : 0.5 * (kY + 0.5 * kH + cY + 0.5 * cH);
    const halfH = Math.max(6, Math.round(0.55 * Math.min(kH, cH)));
    y0 = clamp(Math.floor(midY - halfH), 1, H - 2);
    y1 = clamp(Math.ceil(midY + halfH), y0 + 2, H - 2);
  }

  // Sample BOTH facing ends of the corridor cleanly:
  //   - vertical join: top row y0 vs bottom row y1
  //   - horizontal join: left col x0 vs right col x1
  let zA = 0, zAN = 0, zB = 0, zBN = 0;
  if (depPx) {
    if (isVertical) {
      for (let x = x0; x <= x1; x++) {
        zA += depPx[y0 * W + x]; zAN++;
        zB += depPx[y1 * W + x]; zBN++;
      }
    } else {
      for (let y = y0; y <= y1; y++) {
        zA += depPx[y * W + x0]; zAN++;
        zB += depPx[y * W + x1]; zBN++;
      }
    }
    zA /= Math.max(1, zAN);
    zB /= Math.max(1, zBN);
  }
  const zExpectedMin = Math.min(zA, zB) - 0.08;

  let total = 0, edgeHits = 0, leftEdges = 0, rightEdges = 0, nonBgHits = 0, depContHits = 0;
  const midX = 0.5 * (x0 + x1);
  const midY = 0.5 * (y0 + y1);

  for (let y = y0; y <= y1; y++) {
    const row = y * W;
    for (let x = x0; x <= x1; x++) {
      const i = row + x;
      total++;
      const pL = (i - 1) * 3, pR = (i + 1) * 3, pU = (i - W) * 3, pD = (i + W) * 3;
      const gX = (Math.abs(rgb[pR] - rgb[pL]) + Math.abs(rgb[pR + 1] - rgb[pL + 1]) + Math.abs(rgb[pR + 2] - rgb[pL + 2])) / 3;
      const gY = (Math.abs(rgb[pD] - rgb[pU]) + Math.abs(rgb[pD + 1] - rgb[pU + 1]) + Math.abs(rgb[pD + 2] - rgb[pU + 2])) / 3;
      const gPerp = isVertical ? gX : gY;
      if (gPerp >= 18) {
        edgeHits++;
        if (isVertical) {
          if (x < midX) leftEdges++; else rightEdges++;
        } else {
          if (y < midY) leftEdges++; else rightEdges++;
        }
      }
      if (bgModes.length) {
        const p = i * 3;
        let dBg = 255;
        for (const m of bgModes) dBg = Math.min(dBg, rgbDist(rgb[p], rgb[p + 1], rgb[p + 2], m[0], m[1], m[2]));
        if (dBg >= 16) nonBgHits++;
      }
      if (depPx && depPx[i] >= zExpectedMin) depContHits++;
    }
  }
  const spanLen = Math.max(1, isVertical ? y1 - y0 + 1 : x1 - x0 + 1);
  return {
    bbox_px: [x0, y0, x1 - x0 + 1, y1 - y0 + 1],
    is_vertical: Boolean(isVertical),
    edge_density: Number((edgeHits / Math.max(1, total)).toFixed(3)),
    wall_edge_pair: leftEdges >= Math.max(3, spanLen * 0.25) && rightEdges >= Math.max(3, spanLen * 0.25),
    non_bg_frac: Number((nonBgHits / Math.max(1, total)).toFixed(3)),
    depth_continuity: depPx ? Number((depContHits / Math.max(1, total)).toFixed(3)) : 0,
  };
}

// Compute outer perimeter pixel edge contrast of a patch cluster against exterior pixels
function measureOuterEdgeContrast(rgb, W, H, patchIndices, w, h) {
  const inSet = new Uint8Array(w * h);
  for (const idx of patchIndices) inSet[idx] = 1;
  let edgeSum = 0, edgeN = 0;
  for (const idx of patchIndices) {
    const px = idx % w, py = (idx / w) | 0;
    const isPerim =
      (px > 0 && !inSet[idx - 1]) ||
      (px + 1 < w && !inSet[idx + 1]) ||
      (py > 0 && !inSet[idx - w]) ||
      (py + 1 < h && !inSet[idx + w]);
    if (!isPerim) continue;
    const x0 = clamp(Math.floor((px * W) / w), 1, W - 2);
    const x1 = clamp(Math.ceil(((px + 1) * W) / w), x0 + 1, W - 2);
    const y0 = clamp(Math.floor((py * H) / h), 1, H - 2);
    const y1 = clamp(Math.ceil(((py + 1) * H) / h), y0 + 1, H - 2);
    let maxG = 0;
    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 2) {
        const i = y * W + x;
        const pL = (i - 1) * 3, pR = (i + 1) * 3, pU = (i - W) * 3, pD = (i + W) * 3;
        const g =
          (Math.abs(rgb[pR] - rgb[pL]) + Math.abs(rgb[pR + 1] - rgb[pL + 1]) + Math.abs(rgb[pR + 2] - rgb[pL + 2]) +
            Math.abs(rgb[pD] - rgb[pU]) + Math.abs(rgb[pD + 1] - rgb[pU + 1]) + Math.abs(rgb[pD + 2] - rgb[pU + 2])) /
          (6 * 255);
        if (g > maxG) maxG = g;
      }
    }
    edgeSum += maxG;
    edgeN++;
  }
  return edgeN ? Number((edgeSum / edgeN).toFixed(3)) : 0;
}

// =========================================================================
// MULTI-CUE EDGE-SNAPPED COMPONENT DECOMPOSITION (Pre-Geometry & Final!)
// =========================================================================
// Combines DINOv2 + depth + depth slope (gx, gy) + perceptual Lab color + spatial
// coordinates, applies seam-strength merging to avoid lighting-noise over-splits,
// and snaps part borders cleanly to pixel-level Lab & depth transitions!
function decomposeParts(mask, f, zGrid, deriv, patchLab, fullDepth, rgb, W, H, w, h, primaryIdx = -1, fgGrid = null) {
  const n = w * h;
  const fgPatches = [];
  let minPx = w, maxPx = -1, minPy = h, maxPy = -1;
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      let hits = 0;
      for (const fy of [0.25, 0.5, 0.75]) {
        const iy = Math.min(H - 1, Math.floor(((py + fy) * H) / h));
        for (const fx of [0.25, 0.5, 0.75]) {
          const ix = Math.min(W - 1, Math.floor(((px + fx) * W) / w));
          if (mask[iy * W + ix]) hits++;
        }
      }
      if (hits >= 4) {
        fgPatches.push(py * w + px);
        if (px < minPx) minPx = px; if (px > maxPx) maxPx = px;
        if (py < minPy) minPy = py; if (py > maxPy) maxPy = py;
      }
    }
  }
  const N = W * H;
  if (fgPatches.length < 5) {
    const ids = new Uint8Array(N);
    for (let i = 0; i < N; i++) if (mask[i]) ids[i] = 1;
    return finalizeParts(ids, mask, new Map([[1, fgPatches]]), zGrid, fullDepth, rgb, W, H, w, h, primaryIdx, fgGrid);
  }

  const spanX = Math.max(1, maxPx - minPx);
  const spanY = Math.max(1, maxPy - minPy);
  // Augmented vector: [384 DINOv2, depth, gx, gy, Lab(3), relX, relY]
  const AUG = D + 8;
  const aug = new Float32Array(fgPatches.length * AUG);
  for (let r = 0; r < fgPatches.length; r++) {
    const idx = fgPatches[r];
    const px = idx % w, py = (idx / w) | 0;
    const offSrc = idx * D, offDst = r * AUG;
    let mag = 0;
    for (let k = 0; k < D; k++) {
      const val = f[offSrc + k];
      aug[offDst + k] = val;
      mag += val * val;
    }
    const dz = zGrid ? 0.34 * (zGrid[idx] - 0.5) : 0;
    const dgx = deriv ? 0.24 * clamp(deriv.gx[idx] * 6, -1, 1) : 0;
    const dgy = deriv ? 0.24 * clamp(deriv.gy[idx] * 6, -1, 1) : 0;
    const lo = idx * 3;
    const dL = 0.24 * (patchLab[lo] - 0.5);
    const da = 0.24 * (patchLab[lo + 1] - 0.5);
    const db = 0.24 * (patchLab[lo + 2] - 0.5);
    const dx = 0.16 * ((px - minPx) / spanX - 0.5);
    const dy = 0.16 * ((py - minPy) / spanY - 0.5);
    aug[offDst + D] = dz;
    aug[offDst + D + 1] = dgx;
    aug[offDst + D + 2] = dgy;
    aug[offDst + D + 3] = dL;
    aug[offDst + D + 4] = da;
    aug[offDst + D + 5] = db;
    aug[offDst + D + 6] = dx;
    aug[offDst + D + 7] = dy;
    mag += dz * dz + dgx * dgx + dgy * dgy + dL * dL + da * da + db * db + dx * dx + dy * dy;
    const inv = 1 / Math.sqrt(Math.max(1e-8, mag));
    for (let k = 0; k < AUG; k++) aug[offDst + k] *= inv;
  }

  const dotAug = (a, bOff) => {
    let s = 0;
    for (let k = 0; k < AUG; k++) s += a[k] * aug[bOff + k];
    return s;
  };
  const meanAug = (rows) => {
    const acc = new Float64Array(AUG);
    for (const r of rows) {
      const off = r * AUG;
      for (let k = 0; k < AUG; k++) acc[k] += aug[off + k];
    }
    let m = 0;
    for (let k = 0; k < AUG; k++) m += acc[k] * acc[k];
    const inv = 1 / Math.sqrt(Math.max(1e-8, m));
    const out = new Float32Array(AUG);
    for (let k = 0; k < AUG; k++) out[k] = acc[k] * inv;
    return out;
  };

  // Finer adaptive farthest-first seeding (up to K=6, separation >= 0.20) so multi-part objects don't collapse to 1 blob!
  const allRows = Array.from({ length: fgPatches.length }, (_, i) => i);
  let centers = [meanAug(allRows)];
  const minDist = new Float32Array(fgPatches.length).fill(2);
  const maxK = Math.min(6, Math.max(1, Math.floor(fgPatches.length / 4)));
  for (let c = 1; c < maxK; c++) {
    const prev = centers[centers.length - 1];
    let farR = -1, farD = 0;
    for (let r = 0; r < fgPatches.length; r++) {
      const gap = 1 - dotAug(prev, r * AUG);
      if (gap < minDist[r]) minDist[r] = gap;
      if (minDist[r] > farD) { farD = minDist[r]; farR = r; }
    }
    if (farR < 0 || farD < 0.20) break;
    centers.push(aug.slice(farR * AUG, (farR + 1) * AUG));
  }

  const minClusterPatches = Math.max(2, Math.floor(0.025 * fgPatches.length));
  for (let it = 0; it < 5; it++) {
    const bins = centers.map(() => []);
    for (let r = 0; r < fgPatches.length; r++) {
      let best = -Infinity, slot = 0;
      for (let c = 0; c < centers.length; c++) {
        const s = dotAug(centers[c], r * AUG);
        if (s > best) { best = s; slot = c; }
      }
      bins[slot].push(r);
    }
    const next = bins.filter((b) => b.length >= minClusterPatches).map(meanAug);
    if (!next.length) break;
    centers = next;
  }

  // Merge overly similar clusters BEFORE upsampling (prevents noisy shading splits on uniform single-material surfaces)
  const K0 = centers.length;
  const clusterBins = Array.from({ length: K0 }, () => []);
  for (let r = 0; r < fgPatches.length; r++) {
    let best = -Infinity, slot = 0;
    for (let c = 0; c < K0; c++) {
      const s = dotAug(centers[c], r * AUG);
      if (s > best) { best = s; slot = c; }
    }
    clusterBins[slot].push(fgPatches[r]);
  }
  const activeBins = clusterBins.filter((b) => b.length >= 2);
  let merged = true;
  while (merged && activeBins.length > 1) {
    merged = false;
    let bestPair = null, bestSim = 0;
    const vecs = activeBins.map((b) => meanVec(f, b));
    const labs = activeBins.map((b) => {
      let sL = 0, sA = 0, sB = 0, sZ = 0;
      for (const idx of b) {
        sL += patchLab[idx * 3]; sA += patchLab[idx * 3 + 1]; sB += patchLab[idx * 3 + 2];
        if (zGrid) sZ += zGrid[idx];
      }
      return [sL / b.length, sA / b.length, sB / b.length, sZ / b.length];
    });
    for (let i = 0; i < activeBins.length; i++) {
      for (let j = i + 1; j < activeBins.length; j++) {
        if (!vecs[i] || !vecs[j]) continue;
        const dSim = dot384(vecs[i], vecs[j], 0);
        const labD = Math.hypot(labs[i][0] - labs[j][0], labs[i][1] - labs[j][1], labs[i][2] - labs[j][2]);
        const zD = Math.abs(labs[i][3] - labs[j][3]);
        // Only merge if DINOv2, Lab color, AND depth are all very close (same material & surface!)
        if (dSim >= 0.85 && labD <= 0.13 && zD <= 0.055 && dSim > bestSim) {
          bestSim = dSim;
          bestPair = [i, j];
        }
      }
    }
    if (bestPair) {
      activeBins[bestPair[0]].push(...activeBins[bestPair[1]]);
      activeBins.splice(bestPair[1], 1);
      merged = true;
    }
  }

  // Build final cluster centers from merged bins
  const finalCenters = [];
  const patchToRow = new Map();
  fgPatches.forEach((p, r) => patchToRow.set(p, r));
  for (const bin of activeBins) {
    const rows = bin.map((p) => patchToRow.get(p)).filter((r) => r !== undefined);
    if (rows.length) finalCenters.push(meanAug(rows));
  }
  const K = Math.max(1, finalCenters.length);
  const clusterMaps = Array.from({ length: K }, () => new Float32Array(n).fill(-1));
  for (let r = 0; r < fgPatches.length; r++) {
    const idx = fgPatches[r];
    for (let c = 0; c < K; c++) clusterMaps[c][idx] = dotAug(finalCenters[c], r * AUG);
  }
  const fgSet = new Uint8Array(n);
  for (const idx of fgPatches) fgSet[idx] = 1;
  for (let i = 0; i < n; i++) {
    if (fgSet[i]) continue;
    const x = i % w, y = (i / w) | 0;
    let bestD = Infinity, near = fgPatches[0];
    for (const j of fgPatches) {
      const dx = (j % w) - x, dy = ((j / w) | 0) - y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD) { bestD = d2; near = j; }
    }
    for (let c = 0; c < K; c++) clusterMaps[c][i] = clusterMaps[c][near];
  }

  const upMaps = clusterMaps.map((m) => interpolate(m, w, h, W, H));
  const depPx = fullDepth ? interpolate(fullDepth.data, fullDepth.dw, fullDepth.dh, W, H) : null;

  // Initial upsampled assignment
  const rawRoles = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    if (!mask[i]) continue;
    let best = -Infinity, bestC = 0;
    for (let c = 0; c < K; c++) {
      if (upMaps[c][i] > best) { best = upMaps[c][i]; bestC = c; }
    }
    rawRoles[i] = bestC + 1;
  }

  // Pixel-level Lab + depth edge snapping along part seams (makes part masks crisp on bezels, caps, labels, hinges!)
  if (K >= 2) {
    const cLab = Array.from({ length: K }, () => [0, 0, 0, 0, 0]); // L,a,b,z,count
    for (let i = 0; i < N; i += 2) {
      const c = rawRoles[i] - 1;
      if (c < 0) continue;
      const [L, a, b] = rgbToLab3(rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]);
      cLab[c][0] += L; cLab[c][1] += a; cLab[c][2] += b;
      if (depPx) cLab[c][3] += depPx[i];
      cLab[c][4]++;
    }
    for (let c = 0; c < K; c++) {
      const cnt = Math.max(1, cLab[c][4]);
      cLab[c][0] /= cnt; cLab[c][1] /= cnt; cLab[c][2] /= cnt; cLab[c][3] /= cnt;
    }

    // Mark pixels within 5px of a cluster seam (only snap boundary bands — fast & prevents interior speckle!)
    const nearSeam = new Uint8Array(N);
    for (let y = 1; y < H - 1; y++) {
      const row = y * W;
      for (let x = 1; x < W - 1; x++) {
        const i = row + x;
        const r0 = rawRoles[i];
        if (!r0) continue;
        if (
          (rawRoles[i - 1] && rawRoles[i - 1] !== r0) ||
          (rawRoles[i + 1] && rawRoles[i + 1] !== r0) ||
          (rawRoles[i - W] && rawRoles[i - W] !== r0) ||
          (rawRoles[i + W] && rawRoles[i + W] !== r0)
        ) {
          for (let dy = -4; dy <= 4; dy++) {
            const ny = y + dy;
            if (ny < 0 || ny >= H) continue;
            for (let dx = -4; dx <= 4; dx++) {
              const nx = x + dx;
              if (nx >= 0 && nx < W && rawRoles[ny * W + nx]) nearSeam[ny * W + nx] = 1;
            }
          }
        }
      }
    }
    const snapped = new Uint8Array(rawRoles);
    for (let i = 0; i < N; i++) {
      if (!nearSeam[i]) continue;
      const [L, a, b] = rgbToLab3(rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]);
      const zv = depPx ? depPx[i] : 0;
      let best = -Infinity, bestC = rawRoles[i] - 1;
      for (let c = 0; c < K; c++) {
        if (!cLab[c][4]) continue;
        const labD = Math.hypot(L - cLab[c][0], a - cLab[c][1], b - cLab[c][2]);
        const zD = depPx ? Math.abs(zv - cLab[c][3]) : 0;
        const score = upMaps[c][i] - 0.32 * labD - 0.25 * zD;
        if (score > best) { best = score; bestC = c; }
      }
    snapped[i] = bestC + 1;
    }
    // 1-pass 3x3 spatial majority filter on snapped seam pixels to prevent scattered micro-islands!
    const smoothRoles = new Uint8Array(snapped);
    for (let y = 1; y < H - 1; y++) {
      const row = y * W;
      for (let x = 1; x < W - 1; x++) {
        const i = row + x;
        if (!nearSeam[i]) continue;
        const cur = snapped[i];
        let same = 0, alt = 0, altCnt = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const v = snapped[(y + dy) * W + (x + dx)];
            if (!v) continue;
            if (v === cur) same++;
            else { if (v === alt) altCnt++; else if (altCnt === 0) { alt = v; altCnt = 1; } else altCnt--; }
          }
        }
        if (alt && same <= 2) smoothRoles[i] = alt;
      }
    }
    rawRoles.set(smoothRoles);
  }

  let fgPx = 0;
  for (let i = 0; i < N; i++) if (mask[i]) fgPx++;
  const reg = regions(rawRoles, W, H, Math.max(0.0006, (0.025 * fgPx) / N));
  const ids = new Uint8Array(reg.ids);

  // Assign dropped micro-fragments cleanly to nearest valid part
  const q = new Int32Array(N);
  let qh = 0, qt = 0;
  for (let i = 0; i < N; i++) if (ids[i] > 0) q[qt++] = i;
  if (qt === 0) {
    for (let i = 0; i < N; i++) if (mask[i]) ids[i] = 1;
  } else {
    while (qh < qt) {
      const cur = q[qh++];
      const lab = ids[cur];
      const x = cur % W, y = (cur / W) | 0;
      for (const nb of [x > 0 ? cur - 1 : -1, x + 1 < W ? cur + 1 : -1, y > 0 ? cur - W : -1, y + 1 < H ? cur + W : -1]) {
        if (nb >= 0 && mask[nb] && ids[nb] === 0) { ids[nb] = lab; q[qt++] = nb; }
      }
    }
    for (let i = 0; i < N; i++) if (mask[i] && ids[i] === 0) ids[i] = 1;
  }

  const counts = new Map();
  for (let i = 0; i < N; i++) if (ids[i]) counts.set(ids[i], (counts.get(ids[i]) || 0) + 1);
  const sortedIds = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  const remap = new Uint8Array(256);
  sortedIds.forEach((oldId, idx) => { remap[oldId] = idx + 1; });
  for (let i = 0; i < N; i++) if (ids[i]) ids[i] = remap[ids[i]];

  const partPatchIds = new Map();
  for (let py = 0; py < h; py++) {
    const iy = Math.min(H - 1, Math.floor(((py + 0.5) * H) / h));
    for (let px = 0; px < w; px++) {
      const ix = Math.min(W - 1, Math.floor(((px + 0.5) * W) / w));
      const pid = ids[iy * W + ix];
      if (!pid) continue;
      if (!partPatchIds.has(pid)) partPatchIds.set(pid, []);
      partPatchIds.get(pid).push(py * w + px);
    }
  }
  return finalizeParts(ids, mask, partPatchIds, zGrid, fullDepth, rgb, W, H, w, h, primaryIdx, fgGrid, f);
}

function finalizeParts(ids, mask, partPatchIds, zGrid, fullDepth, rgb, W, H, w, h, primaryIdx = -1, fgGrid = null, f = null) {
  const depPx = fullDepth ? interpolate(fullDepth.data, fullDepth.dw, fullDepth.dh, W, H) : null;
  let subjMinX = W, subjMaxX = 0, subjMinY = H, subjMaxY = 0, subjPx = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!mask[i]) continue;
      subjPx++;
      if (x < subjMinX) subjMinX = x; if (x > subjMaxX) subjMaxX = x;
      if (y < subjMinY) subjMinY = y; if (y > subjMaxY) subjMaxY = y;
    }
  }
  const subjW = Math.max(1, subjMaxX - subjMinX + 1);
  const subjH = Math.max(1, subjMaxY - subjMinY + 1);

  const stats = new Map();
  const seamMap = new Map();
  const touchesExteriorSet = new Set();

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const pid = ids[i];
      if (!pid) continue;
      let st = stats.get(pid);
      if (!st) {
        st = {
          id: pid, px: 0, minX: W, maxX: 0, minY: H, maxY: 0,
          r: 0, g: 0, b: 0, luma2: 0, luma: 0, hi: 0,
          zSum: 0, zMin: Infinity, zMax: -Infinity,
          clipL: false, clipR: false, clipT: false, clipB: false,
        };
        stats.set(pid, st);
      }
      st.px++;
      if (x < st.minX) st.minX = x; if (x > st.maxX) st.maxX = x;
      if (y < st.minY) st.minY = y; if (y > st.maxY) st.maxY = y;
      if (x <= 1) st.clipL = true; if (x >= W - 2) st.clipR = true;
      if (y <= 1) st.clipT = true; if (y >= H - 2) st.clipB = true;
      const r = rgb[3 * i], g = rgb[3 * i + 1], b = rgb[3 * i + 2];
      st.r += r; st.g += g; st.b += b;
      const lum = (r + 2 * g + b) * 0.25;
      st.luma += lum; st.luma2 += lum * lum;
      if (lum > 230) st.hi++;
      if (depPx) {
        const zv = depPx[i];
        st.zSum += zv;
        if (zv < st.zMin) st.zMin = zv;
        if (zv > st.zMax) st.zMax = zv;
      }

      if ((x > 0 && !mask[i - 1]) || (x + 1 < W && !mask[i + 1]) || (y > 0 && !mask[i - W]) || (y + 1 < H && !mask[i + W])) {
        touchesExteriorSet.add(pid);
      }
      for (const nb of [x > 0 ? i - 1 : -1, y > 0 ? i - W : -1]) {
        if (nb < 0) continue;
        const qid = ids[nb];
        if (!qid || qid === pid) continue;
        const a = Math.min(pid, qid), bId = Math.max(pid, qid);
        const key = (a << 8) | bId;
        let sm = seamMap.get(key);
        if (!sm) { sm = { a, b: bId, px: 0, dzSum: 0 }; seamMap.set(key, sm); }
        sm.px++;
        if (depPx) sm.dzSum += Math.abs(depPx[i] - depPx[nb]);
      }
    }
  }

  // Identify primary anchor part & graph articulation nodes (never trim a bridge part!)
  let primaryPartId = -1;
  if (primaryIdx >= 0) {
    const px = Math.min(W - 1, Math.floor((((primaryIdx % w) + 0.5) * W) / w));
    const py = Math.min(H - 1, Math.floor(((((primaryIdx / w) | 0) + 0.5) * H) / h));
    primaryPartId = ids[py * W + px] || 1;
  }

  // Compute TRUE graph articulation points (cut-vertices) on the component adjacency graph!
  // Only protect a part as `isBridgeArticulation` if removing it actually disconnects the component graph!
  const adjList = new Map();
  const allPartIds = [...stats.keys()];
  for (const id of allPartIds) adjList.set(id, []);
  for (const sm of seamMap.values()) {
    if (sm.px < 4) continue;
    adjList.get(sm.a)?.push(sm.b);
    adjList.get(sm.b)?.push(sm.a);
  }
  const trueArticulation = new Set();
  if (allPartIds.length >= 3) {
    for (const candidate of allPartIds) {
      if (candidate === primaryPartId) continue;
      const start = allPartIds.find((id) => id !== candidate);
      const vis = new Set([start]);
      const qA = [start];
      while (qA.length) {
        const cur = qA.pop();
        for (const nb of adjList.get(cur) || []) {
          if (nb !== candidate && !vis.has(nb)) { vis.add(nb); qA.push(nb); }
        }
      }
      if (vis.size < allPartIds.length - 1) trueArticulation.add(candidate);
    }
  }

  const parts = [];
  const groupsForSplit = [];
  for (const st of [...stats.values()].sort((a, b) => a.id - b.id)) {
    const cx = 0.5 * (st.minX + st.maxX);
    const cy = 0.5 * (st.minY + st.maxY);
    const meanLum = st.luma / st.px;
    const lumStd = Math.sqrt(Math.max(0, st.luma2 / st.px - meanLum * meanLum));
    const clipped = [];
    if (st.clipL) clipped.push("left");
    if (st.clipR) clipped.push("right");
    if (st.clipT) clipped.push("top");
    if (st.clipB) clipped.push("bottom");
    const pIdxs = partPatchIds.get(st.id) || [];
    let meanFg = 0.7;
    if (fgGrid && pIdxs.length) {
      let s = 0;
      for (const k of pIdxs) s += fgGrid[k];
      meanFg = s / pIdxs.length;
    }
    const partObj = {
      id: st.id,
      role: "unknown",
      role_status: "abstained",
      abstain_reason: "no_donors",
      patchIndices: pIdxs,
      area_px: st.px,
      area_frac: Number((st.px / Math.max(1, subjPx)).toFixed(4)),
      bbox_px: [st.minX, st.minY, st.maxX - st.minX + 1, st.maxY - st.minY + 1],
      bbox_norm: [
        Number((st.minX / W).toFixed(4)),
        Number((st.minY / H).toFixed(4)),
        Number(((st.maxX - st.minX + 1) / W).toFixed(4)),
        Number(((st.maxY - st.minY + 1) / H).toFixed(4)),
      ],
      rel_size_vs_subject: [
        Number(((st.maxX - st.minX + 1) / subjW).toFixed(3)),
        Number(((st.maxY - st.minY + 1) / subjH).toFixed(3)),
      ],
      relY: Number(((cy - subjMinY) / subjH).toFixed(3)),
      relX: Number(((cx - subjMinX) / subjW).toFixed(3)),
      depth_mean: depPx ? Number((st.zSum / st.px).toFixed(4)) : null,
      depth_range: depPx ? [Number(st.zMin.toFixed(4)), Number(st.zMax.toFixed(4))] : null,
      meanFgProb: Number(meanFg.toFixed(3)),
      isPrimaryAnchor: st.id === primaryPartId,
      touchesExterior: touchesExteriorSet.has(st.id),
      isBridgeArticulation: trueArticulation.has(st.id),
      surface: {
        mean_rgb: [Math.round(st.r / st.px), Math.round(st.g / st.px), Math.round(st.b / st.px)],
        luma_std: Number(lumStd.toFixed(1)),
        highlight_frac: Number((st.hi / st.px).toFixed(4)),
      },
      occlusion: { border_clipped: clipped, rear_inferred: true, scale: "relative" },
    };
    parts.push(partObj);
    groupsForSplit.push({ id: st.id, role: st.id, box: partObj.bbox_px, pixels: st.px });
  }

  const partById = new Map(parts.map((p) => [p.id, p]));
  // Compute mean unit DINOv2 descriptor per part for domain-agnostic visual continuity on contacts
  const partFeatVec = new Map();
  if (f) {
    for (const pt of parts) {
      if (!pt.patchIndices || !pt.patchIndices.length) continue;
      const acc = new Float64Array(D);
      for (const idx of pt.patchIndices) {
        const off = idx * D;
        for (let k = 0; k < D; k++) acc[k] += f[off + k];
      }
      let m = 0;
      for (let k = 0; k < D; k++) m += acc[k] * acc[k];
      if (m > 1e-10) {
        const r = 1 / Math.sqrt(m);
        const v = new Float32Array(D);
        for (let k = 0; k < D; k++) v[k] = acc[k] * r;
        partFeatVec.set(pt.id, v);
      }
    }
  }
  const contacts2d = [];
  const contacts3d = [];
  const touchForSplit = [];

  for (const sm of seamMap.values()) {
    if (sm.px < 4) continue;
    const pa = partById.get(sm.a), pb = partById.get(sm.b);
    const dy = (pa?.relY ?? 0) - (pb?.relY ?? 0);
    const dx = (pa?.relX ?? 0) - (pb?.relX ?? 0);
    const spatial = Math.abs(dy) >= Math.abs(dx) ? (dy < 0 ? "a_above_b" : "a_below_b") : (dx < 0 ? "a_left_of_b" : "a_right_of_b");
    const meanJump = depPx ? sm.dzSum / sm.px : null;
    const depthConsistent = meanJump != null && meanJump <= 0.075;
    const partDepthDiff = pa?.depth_mean != null && pb?.depth_mean != null ? Math.abs(pa.depth_mean - pb.depth_mean) : null;
    const perimA = pa ? 2 * ((pa.bbox_px?.[2] || 10) + (pa.bbox_px?.[3] || 10)) : 40;
    const perimB = pb ? 2 * ((pb.bbox_px?.[2] || 10) + (pb.bbox_px?.[3] || 10)) : 40;
    const seamFracMinPerim = sm.px / Math.max(1, Math.min(perimA, perimB));
    const va = partFeatVec.get(sm.a), vb = partFeatVec.get(sm.b);
    const featCos = va && vb ? dot384(va, vb) : null;
    const coaxial = pa && pb ? Math.abs(pa.relX - pb.relX) <= 0.24 * Math.max(pa.rel_size_vs_subject[0], pb.rel_size_vs_subject[0], 0.25) : false;
    const entry = {
      a: sm.a,
      b: sm.b,
      seam_px: sm.px,
      seam_frac_min_perim: Number(seamFracMinPerim.toFixed(4)),
      spatial_relation: spatial,
      coaxial,
      seam_depth_jump: meanJump != null ? Number(meanJump.toFixed(4)) : null,
      part_depth_diff: partDepthDiff != null ? Number(partDepthDiff.toFixed(4)) : null,
      feature_cos: featCos != null ? Number(featCos.toFixed(4)) : null,
      depth_consistent: depthConsistent,
    };
    contacts2d.push(entry);
    touchForSplit.push({ a: sm.a, b: sm.b, pixels: sm.px });
    if (depthConsistent) {
      contacts3d.push({
        ...entry,
        kind: "proposed_3d_contact",
        provenance: "proposed_from_relative_depth_continuity",
        verified_3d: false,
      });
    }
  }

  return {
    ids,
    groupsForSplit,
    touchForSplit,
    parts,
    contacts_2d: contacts2d,
    contacts_3d: contacts3d,
    subject_bbox_px: [subjMinX, subjMinY, subjMaxX + 1, subjMaxY + 1],
  };
}

// Pure pixel-provenance binding helper: maps accepted coaxial bridge anchor & newly-added candidate
// pixels directly onto final decomposed component IDs (`finalDecomp.ids`), NEVER using bbox containment
// and NEVER bleeding coarse patch rectangles onto pre-existing disjoint parts!
export function bindCoaxialBridgeEndpointsByPixels(
  bridges,
  sourceIdsForBridge,
  finalDecomp,
  candById,
  W,
  H,
  w,
  h,
  prevMaskForBridge = null,
) {
  if (!bridges || !bridges.length) return [];
  const finalIds = finalDecomp.ids;
  const partArea = new Map();
  for (const p of finalDecomp.parts || []) partArea.set(p.id, Math.max(1, p.area_px || 1));

  return bridges.map((br) => {
    const srcIds = typeof sourceIdsForBridge === "function" ? sourceIdsForBridge(br) : sourceIdsForBridge;
    const prevMask = typeof prevMaskForBridge === "function" ? prevMaskForBridge(br) : prevMaskForBridge;
    const anchorHits = new Map();
    const candHits = new Map();
    let anchorTotal = 0;
    let candTotal = 0;

    if (srcIds && br.anchor_part_id != null) {
      const aid = br.anchor_part_id;
      for (let i = 0; i < W * H; i++) {
        if (srcIds[i] !== aid) continue;
        const fid = finalIds[i];
        if (!fid) continue;
        anchorTotal++;
        anchorHits.set(fid, (anchorHits.get(fid) || 0) + 1);
      }
    }

    const cand = candById?.get ? candById.get(br.candidate_id) : null;
    if (cand?.patchIndices?.length) {
      for (const pIdx of cand.patchIndices) {
        const px = pIdx % w, py = (pIdx / w) | 0;
        const x0 = clamp(Math.floor((px * W) / w), 0, W - 1);
        const x1 = clamp(Math.ceil(((px + 1) * W) / w) - 1, x0, W - 1);
        const y0 = clamp(Math.floor((py * H) / h), 0, H - 1);
        const y1 = clamp(Math.ceil(((py + 1) * H) / h) - 1, y0, H - 1);
        for (let y = y0; y <= y1; y++) {
          const row = y * W;
          for (let x = x0; x <= x1; x++) {
            const p = row + x;
            const fid = finalIds[p];
            if (!fid) continue;
            // Intersect candidate provenance with NEWLY added foreground pixels (excluding pre-existing parts!)
            // so coarse patch boxes never bleed into disjoint pre-existing components!
            if (prevMask && prevMask[p]) continue;
            if (!prevMask && srcIds && srcIds[p]) continue;
            candTotal++;
            candHits.set(fid, (candHits.get(fid) || 0) + 1);
          }
        }
      }
    }

    const endpointSet = new Set();
    for (const [fid, cnt] of anchorHits.entries()) {
      const pArea = partArea.get(fid) || 1;
      if (cnt >= Math.max(12, pArea * 0.20) || (anchorTotal > 0 && cnt >= Math.max(12, anchorTotal * 0.25))) {
        endpointSet.add(fid);
      }
    }
    for (const [fid, cnt] of candHits.entries()) {
      const pArea = partArea.get(fid) || 1;
      if (cnt >= Math.max(12, pArea * 0.20) || (candTotal > 0 && cnt >= Math.max(12, candTotal * 0.25))) {
        endpointSet.add(fid);
      }
    }

    return {
      ...br,
      resolved_endpoint_part_ids: [...endpointSet].sort((a, b) => a - b),
      anchor_provenance_px: anchorTotal,
      candidate_provenance_px: candTotal,
      endpoint_provenance: "pixel_overlap",
    };
  });
}

// =========================================================================
// MAIN PRE-GEOMETRY ENTRYPOINT: PERCEIVE -> BRAIN REFINE -> CONDITION GEOM
// =========================================================================
export function understandView({
  frame,
  field,
  modality = undefined,
  checkpoints = [],
  brain = null,
  scope = null,
  useLibrary = true,
  useRelations = true,
  relationMode = undefined,
  disableSupportDetachment = false,
  library = undefined,
  origin = null,
  print = null,
  crop = null,
  manualPoint = null,
  priorComponents = null,
}) {
  const brainOpts = { useLibrary: useLibrary !== false, library };
  const effRelationMode =
    relationMode === "true" || relationMode === "shuffled" || relationMode === "none"
      ? relationMode
      : useRelations === false
        ? "none"
        : "true";
  const relationsEnabled = effRelationMode !== "none";
  const effModality = modality || (checkpoints && checkpoints.length ? "video" : "photo");
  const hasCheckpoints = Array.isArray(checkpoints) && checkpoints.length > 0;
  const { width: W, height: H, rgb } = frame;
  const { width: w, height: h, vectors, dpt } = field;
  const n = w * h;
  const f = normalizeVectors(vectors, n);
  const zGrid = extractDepthGrid(dpt, w, h);
  const fullDep = fullDepthBuffer(dpt, w, h);
  const depPx = fullDep ? interpolate(fullDep.data, fullDep.dw, fullDep.dh, W, H) : null;
  const deriv = computeDepthDerivatives(zGrid, w, h);
  const patchLab = computePatchLab(rgb, W, H, w, h);
  const { prom: depthProm } = computeDepthProminence(zGrid, w, h);

  // 1. Multi-mode exterior border appearance model
  const rimIndices = [];
  const isRim = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const x = i % w, y = (i / w) | 0;
    if (x === 0 || x === w - 1 || y === 0 || y === h - 1) {
      rimIndices.push(i);
      isRim[i] = 1;
    }
  }
  const rimModes = clusterPrototypes(f, rimIndices, 3, 0.16);

  // 2. Patch appearance novelty + support-plane-aware depth prominence + checkpoints
  const appNov = new Float32Array(n);
  const posDepth = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let maxSim = -1;
    for (const rm of rimModes) {
      const s = dot384(rm, f, i * D);
      if (s > maxSim) maxSim = s;
    }
    appNov[i] = clamp(1 - maxSim, 0, 2);
    posDepth[i] = Math.max(0, depthProm[i]);
  }
  const appN = norm01(appNov);
  const depN = norm01(posDepth);

  const { persist, motionCue, ckGrids, bgShiftMean } = analyzeCheckpoints(f, w, h, rimModes, checkpoints);
  const perN = persist ? norm01(persist) : null;
  const isVideo = effModality === "video";

  // 3. Combined salience field with border-margin attenuation
  const rawSal = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i % w + 0.5) / w, y = (((i / w) | 0) + 0.5) / h;
    const edgeDist = Math.min(x, 1 - x, y, 1 - y);
    const marginWeight = clamp((edgeDist - 0.04) / 0.14, 0.15, 1.0);
    const ctr = Math.exp(-((x - 0.5) ** 2 + (y - 0.5) ** 2) / (isVideo ? 0.16 : 0.28));
    const base = perN
      ? 0.30 * appN[i] + 0.24 * depN[i] + 0.22 * perN[i] + 0.24 * ctr
      : 0.42 * appN[i] + 0.34 * depN[i] + 0.24 * ctr;
    rawSal[i] = base * marginWeight;
  }
  const sal = smooth3x3(rawSal, w, h);

  // 4. Coherent object basin peaks with support-plane penalty
  const peaks = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const v = sal[i];
      if (v < 0.36) continue;
      let isMax = true;
      for (let dy = -1; dy <= 1 && isMax; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (sal[(y + dy) * w + (x + dx)] > v) { isMax = false; break; }
        }
      }
      if (!isMax) continue;
      const pv = f.subarray(i * D, (i + 1) * D);
      const vis = new Uint8Array(n);
      const q = [i]; vis[i] = 1;
      let borderEdges = 0;
      for (let qi = 0; qi < q.length && q.length < Math.floor(n * 0.35); qi++) {
        const cur = q[qi];
        const cx = cur % w, cy = (cur / w) | 0;
        if (cx === 0) borderEdges |= 1;
        if (cx === w - 1) borderEdges |= 2;
        if (cy === 0) borderEdges |= 4;
        if (cy === h - 1) borderEdges |= 8;
        for (const nb of [cx > 0 ? cur - 1 : -1, cx + 1 < w ? cur + 1 : -1, cy > 0 ? cur - w : -1, cy + 1 < h ? cur + w : -1]) {
          if (nb >= 0 && !vis[nb] && dot384(pv, f, nb * D) >= 0.72) { vis[nb] = 1; q.push(nb); }
        }
      }
      const basinCount = q.length;
      const borderCount = ((borderEdges & 1) ? 1 : 0) + ((borderEdges & 2) ? 1 : 0) + ((borderEdges & 4) ? 1 : 0) + ((borderEdges & 8) ? 1 : 0);
      // Penalize flat low-curvature broad planes touching frame borders
      let flatPen = 1.0;
      if (zGrid && basinCount >= 14) {
        const pl = fitRobustPlane(zGrid, q, w, h, 2);
        if (pl && pl.rmse < 0.025 && pl.b > 0.08 && borderCount >= 1) flatPen = 0.65;
      }
      const supportPenalty = (borderCount >= 2 ? 0.55 : borderCount === 1 && basinCount > n * 0.22 ? 0.72 : 1.0) * flatPen;
      const massBonus = 0.68 + 0.32 * clamp(Math.sqrt(basinCount / 28), 0, 1.15);
      let sup = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sup += sal[(y + dy) * w + (x + dx)];
      const score = (0.55 * v + 0.45 * (sup / 9)) * massBonus * supportPenalty;
      let bMinX = w, bMaxX = 0, bMinY = h, bMaxY = 0, bZSum = 0;
      for (const bi of q) {
        const bx = bi % w, by = (bi / w) | 0;
        if (bx < bMinX) bMinX = bx; if (bx > bMaxX) bMaxX = bx;
        if (by < bMinY) bMinY = by; if (by > bMaxY) bMaxY = by;
        if (zGrid) bZSum += zGrid[bi];
      }
      peaks.push({
        idx: i,
        x,
        y,
        u: (x + 0.5) / w,
        v: (y + 0.5) / h,
        score,
        sal: v,
        basin: basinCount,
        borderCount,
        depth: zGrid ? zGrid[i] : 0.5,
        depth_mean: zGrid ? bZSum / Math.max(1, q.length) : 0.5,
        area_frac: q.length / n,
        bbox_norm: [bMinX / w, bMinY / h, (bMaxX - bMinX + 1) / w, (bMaxY - bMinY + 1) / h],
        patchIndices: q,
      });
    }
  }
  peaks.sort((a, b) => b.score - a.score);

  const distinctPeaks = [];
  for (const pk of peaks) {
    if (distinctPeaks.some((o) => Math.hypot(o.x - pk.x, o.y - pk.y) < 3.0)) continue;
    distinctPeaks.push(pk);
    if (distinctPeaks.length >= 6) break;
  }

  // =========================================================================
  // STAGE 1A (UPSTREAM PRE-LOCK BRAIN): MULTI-REGION CANDIDATE GRAPH
  // Extract K candidate regions + pairwise contacts BEFORE locking primaryIdx!
  // =========================================================================
  const { appEdges, depEdges } = buildEdges(f, zGrid, w, h);
  const valleyEdges = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) {
    const x = i % w, y = (i / w) | 0;
    const bgLikeI = clamp(1 - (0.6 * appN[i] + 0.4 * depN[i]), 0, 1);
    if (x > 0) valleyEdges[2 * i] = Math.round(255 * Math.max(bgLikeI, clamp(1 - (0.6 * appN[i - 1] + 0.4 * depN[i - 1]), 0, 1)));
    if (y > 0) valleyEdges[2 * i + 1] = Math.round(255 * Math.max(bgLikeI, clamp(1 - (0.6 * appN[i - w] + 0.4 * depN[i - w]), 0, 1)));
  }

  const candidateRegions = distinctPeaks.map((pk, idx) => ({
    id: idx + 1,
    idx: pk.idx,
    x: pk.x,
    y: pk.y,
    seed: [Number(pk.u.toFixed(4)), Number(pk.v.toFixed(4))],
    salience: Number(pk.score.toFixed(4)),
    area_frac: Number(pk.area_frac.toFixed(4)),
    depth_mean: Number(pk.depth_mean.toFixed(4)),
    borderCount: pk.borderCount,
    bbox_norm: pk.bbox_norm.map((v) => Number(v.toFixed(4))),
    patchIndices: pk.patchIndices,
  }));

  const inAnyBasin = new Uint8Array(n);
  const regionMeans = new Map();
  const regionPatchSets = new Map();
  for (const reg of candidateRegions) {
    const pset = new Set(reg.patchIndices);
    regionPatchSets.set(reg.id, pset);
    for (const pi of reg.patchIndices) inAnyBasin[pi] = 1;
    const mv = meanVec(f, reg.patchIndices);
    if (mv) regionMeans.set(reg.id, mv);
  }
  const preBgMaskGrid = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (isRim[i] || (!inAnyBasin[i] && sal[i] < 0.24)) preBgMaskGrid[i] = 1;
  }

  const regionContacts = [];
  for (let aIdx = 0; aIdx < candidateRegions.length; aIdx++) {
    const ra = candidateRegions[aIdx];
    const setA = regionPatchSets.get(ra.id);
    const mvA = regionMeans.get(ra.id);
    // Real measured bottleneck background valley & appearance barrier from basin A to all other basins!
    const valFromA = bottleneckFlood(n, w, valleyEdges, [ra.idx]);
    const appFromA = bottleneckFlood(n, w, appEdges, [ra.idx]);
    for (let bIdx = aIdx + 1; bIdx < candidateRegions.length; bIdx++) {
      const rb = candidateRegions[bIdx];
      const setB = regionPatchSets.get(rb.id);
      const mvB = regionMeans.get(rb.id);
      let touches = 0;
      for (const pi of ra.patchIndices) {
        const px = pi % w, py = (pi / w) | 0;
        if (
          (px > 0 && setB.has(pi - 1)) ||
          (px + 1 < w && setB.has(pi + 1)) ||
          (py > 0 && setB.has(pi - w)) ||
          (py + 1 < h && setB.has(pi + w))
        ) {
          touches++;
        }
      }
      const seamFrac = touches / Math.max(1, Math.min(ra.patchIndices.length, rb.patchIndices.length));
      const fCos = mvA && mvB ? dot384(mvA, mvB, 0) : null;
      const xOv = Math.max(
        0,
        Math.min(ra.bbox_norm[0] + ra.bbox_norm[2], rb.bbox_norm[0] + rb.bbox_norm[2]) -
          Math.max(ra.bbox_norm[0], rb.bbox_norm[0]),
      );
      const minW = Math.max(1e-4, Math.min(ra.bbox_norm[2], rb.bbox_norm[2]));
      const dGap = Math.abs(ra.depth_mean - rb.depth_mean);
      const coaxial = xOv / minW >= 0.42 && dGap < 0.14;
      const realValley = valFromA[rb.idx] / 255;
      const realApp = appFromA[rb.idx] / 255;
      regionContacts.push({
        a: ra.id,
        b: rb.id,
        seam_patches: touches,
        seam_frac: Number(seamFrac.toFixed(3)),
        feature_cos: fCos != null ? Number(fCos.toFixed(3)) : null,
        depth_gap: Number(dGap.toFixed(4)),
        barrier_valley: Number(realValley.toFixed(3)),
        barrier_app: Number(realApp.toFixed(3)),
        coaxial,
      });
    }
  }

  let preLockRegionScores = null;
  if (candidateRegions.length > 0 && brain?.partMemory && scope && origin && print) {
    preLockRegionScores = brain.partMemory.scoreCandidateRegions(scope, {
      origin,
      rgb: frame.rgbHash,
      print,
      crop,
      width: w,
      height: h,
      vectors,
      bgMaskGrid: preBgMaskGrid,
      candidateRegions,
    });
  }

  const candidateSelection = evaluateCandidateSubjectRegions({
    candidateRegions,
    regionContacts,
    manualPoint,
    brainRegionScores: preLockRegionScores,
    useLibrary: brainOpts.useLibrary,
    library: brainOpts.library,
  });

  const selectedRegion = candidateRegions.find((r) => r.id === candidateSelection.selected_region_id) || candidateRegions[0] || null;
  let primarySeed, primaryIdx;
  if (manualPoint) {
    primarySeed = [clamp(manualPoint[0], 0.01, 0.99), clamp(manualPoint[1], 0.01, 0.99)];
    primaryIdx = Math.min(h - 1, Math.floor(primarySeed[1] * h)) * w + Math.min(w - 1, Math.floor(primarySeed[0] * w));
  } else if (selectedRegion) {
    primaryIdx = selectedRegion.idx;
    primarySeed = [selectedRegion.seed[0], selectedRegion.seed[1]];
  } else {
    let bestI = ((h >> 1) * w) + (w >> 1), bestV = -1;
    for (let i = 0; i < n; i++) if (!isRim[i] && sal[i] > bestV) { bestV = sal[i]; bestI = i; }
    primaryIdx = bestI;
    primarySeed = [((bestI % w) + 0.5) / w, (((bestI / w) | 0) + 0.5) / h];
  }

  // 5. Neighbor valley separation + Upstream Brain Rival Suppression + Stage 1 Support-Surface Detection BEFORE mask lock!
  const fromPrimaryApp = bottleneckFlood(n, w, appEdges, [primaryIdx]);
  const fromPrimaryDep = bottleneckFlood(n, w, depEdges, [primaryIdx]);
  const valleyFromPrimary = bottleneckFlood(n, w, valleyEdges, [primaryIdx]);

  const neighbors = [];
  const neighborPatchMask = new Uint8Array(n);
  const negativeSeeds = [...rimIndices];
  const primaryScore = selectedRegion ? selectedRegion.salience : sal[primaryIdx];
  const primaryDepth = zGrid ? zGrid[primaryIdx] : 0.5;

  // Apply upstream Brain-suppressed competing rival basins BEFORE round 0 fgProtos locks!
  const suppressedRegionIds = new Set(candidateSelection.suppressed_region_ids || []);
  for (const reg of candidateRegions) {
    if (!suppressedRegionIds.has(reg.id) || reg.idx === primaryIdx) continue;
    const bValley = valleyFromPrimary[reg.idx] / 255;
    const dGap = Math.abs(reg.depth_mean - primaryDepth);
    // Keep strictly safe against suppressing same-object parts: only suppress when separated by valley/depth or Brain explicitly preferred chosen!
    if (bValley < 0.45 && dGap < 0.14 && !candidateSelection.selected_by_brain) continue;
    let addedSup = 0;
    for (const j of reg.patchIndices) {
      if (j === primaryIdx || neighborPatchMask[j]) continue;
      if (valleyFromPrimary[j] / 255 >= 0.45 || dGap >= 0.16 || candidateSelection.selected_by_brain) {
        neighborPatchMask[j] = 1;
        negativeSeeds.push(j);
        addedSup++;
      }
    }
    if (addedSup > 0) {
      neighbors.push({
        id: neighbors.length + 1,
        source: "upstream_brain_candidate_suppression",
        region_id: reg.id,
        seed: reg.seed,
        salience: reg.salience,
        depth: reg.depth_mean,
        depth_gap: Number(dGap.toFixed(4)),
        barrier_valley: Number(bValley.toFixed(3)),
        patches: addedSup,
      });
    }
  }

  for (const pk of distinctPeaks) {
    if (pk.idx === primaryIdx || neighborPatchMask[pk.idx]) continue;
    const distPatch = Math.hypot(pk.x - (primaryIdx % w), pk.y - ((primaryIdx / w) | 0));
    if (distPatch < 4.5) continue;
    const bApp = fromPrimaryApp[pk.idx] / 255;
    const bDep = fromPrimaryDep[pk.idx] / 255;
    const bValley = valleyFromPrimary[pk.idx] / 255;
    const depthGap = Math.abs(pk.depth - primaryDepth);
    const coreCos = dot384(f.subarray(primaryIdx * D, (primaryIdx + 1) * D), f, pk.idx * D);
    const hasBgValley = bValley >= 0.64 && bApp >= 0.30;
    const hasDepthPlaneJump = depthGap >= 0.22 && bDep >= 0.22 && bApp >= 0.28;
    if (!((hasBgValley || hasDepthPlaneJump) && coreCos < 0.72)) continue;

    const pkVec = f.subarray(pk.idx * D, (pk.idx + 1) * D);
    const nPatches = [];
    for (let dy = -2; dy <= 2; dy++) {
      const ny = pk.y + dy;
      if (ny < 0 || ny >= h) continue;
      for (let dx = -2; dx <= 2; dx++) {
        const nx = pk.x + dx;
        if (nx < 0 || nx >= w) continue;
        const j = ny * w + nx;
        if (j === primaryIdx) continue;
        if (dot384(pkVec, f, j * D) >= 0.78 && valleyFromPrimary[j] / 255 >= 0.55) {
          neighborPatchMask[j] = 1;
          negativeSeeds.push(j);
          nPatches.push(j);
        }
      }
    }
    if (nPatches.length) {
      neighbors.push({
        id: neighbors.length + 1,
        seed: [Number(pk.u.toFixed(4)), Number(pk.v.toFixed(4))],
        salience: Number(pk.score.toFixed(4)),
        depth: Number(pk.depth.toFixed(4)),
        depth_gap: Number(depthGap.toFixed(4)),
        barrier_app: Number(bApp.toFixed(3)),
        barrier_dep: Number(bDep.toFixed(3)),
        barrier_valley: Number(bValley.toFixed(3)),
        core_cos: Number(coreCos.toFixed(3)),
        patches: nPatches.length,
      });
    }
  }
  const multiSubjectAmbiguity = !manualPoint && neighbors.some((nb) => nb.salience >= 0.80 * primaryScore);

  const pVec = f.subarray(primaryIdx * D, (primaryIdx + 1) * D);
  const posSeeds = [primaryIdx];
  const px0 = primaryIdx % w, py0 = (primaryIdx / w) | 0;
  for (let dy = -1; dy <= 1; dy++) {
    const ny = py0 + dy;
    if (ny < 0 || ny >= h) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const nx = px0 + dx;
      if (nx < 0 || nx >= w) continue;
      const j = ny * w + nx;
      if (j !== primaryIdx && !neighborPatchMask[j] && dot384(pVec, f, j * D) >= 0.78) posSeeds.push(j);
    }
  }
  const nearProto = meanVec(f, posSeeds) || pVec;

  // Detect candidate receding support planes, then run CAUSAL Brain Library motif verification
  // BEFORE injecting any support mask into negativeSeeds! (If useLibrary=false or support motifs
  // are removed from library, supportMask stays empty -> 0 support detachments!)
  const { supportSurfaces: rawSupportSurfaces } = detectSupportSurfaces(
    f, zGrid, deriv, patchLab, isRim, primaryIdx, posSeeds, nearProto, rimModes, w, h,
  );
  const supportEval = disableSupportDetachment
    ? {
        library_digest: null,
        active_motif_count: 0,
        accepted: [],
        rejected: rawSupportSurfaces.map((s) => ({
          kind: "support_detachment",
          id: s.id,
          reason: "bounded_pose_alternate_disabled_support_detachment",
          evaluated_motifs: 0,
          rejects_fired: [],
        })),
      }
    : evaluateSupportMotifs({
        supportSurfaces: rawSupportSurfaces,
        useLibrary: brainOpts.useLibrary,
        library: brainOpts.library,
      });
  const acceptedSupIds = new Set(supportEval.accepted.map((s) => s.id));
  const supportSurfaces = rawSupportSurfaces.filter((s) => acceptedSupIds.has(s.id));
  const supportMask = new Uint8Array(n);
  for (const sup of supportSurfaces) {
    for (const idx of sup.patchIndices || []) supportMask[idx] = 1;
  }

  // Add ONLY Brain-accepted support-surface negative seeds into the spatial barrier graph
  for (let i = 0; i < n; i++) {
    if (supportMask[i]) negativeSeeds.push(i);
  }

  const negModes = [...rimModes];
  if (neighbors.length) {
    const nbIdx = [];
    for (let i = 0; i < n; i++) if (neighborPatchMask[i]) nbIdx.push(i);
    negModes.push(...clusterPrototypes(f, nbIdx, 2, 0.18));
  }

  // =========================================================================
  // STAGE 1B (UPSTREAM PRE-LOCK BRAIN): RELATIONAL PARTNER BASIN PROMOTION
  // Runs BEFORE round 0 fgProtos / boundary() locks so consented Brain
  // component relationships can unite distinct multi-material partner parts
  // (e.g. bright screen + dark deck, backrest + seat, lens + body) upstream!
  // Strict mode-invariant donors + unknown != verified video rigidity gate.
  // =========================================================================
  const preLockPartnerProtos = [];
  const preLockPromotedBasins = [];
  let preLockDonors = [];
  if (brain?.partMemory && scope && origin && print && selectedRegion && selectedRegion.patchIndices.length >= 4) {
    const primaryBasinPatches = selectedRegion.patchIndices.filter((i) => !supportMask[i] && !neighborPatchMask[i] && !isRim[i]);
    if (primaryBasinPatches.length >= 4) {
      const inPrim = new Uint8Array(n);
      for (const i of primaryBasinPatches) inPrim[i] = 1;

      // Gather candidate partner basins STRICTLY from real salient peak basins (`candidateRegions`),
      // excluding suppressed rivals, supports, and frame-edge slabs — never flooding unverified
      // low-salience adjacent background/shelf strips into global round-0 fgProtos!
      const rawPartnerBasins = [];
      const claimed = new Uint8Array(n);
      for (const i of primaryBasinPatches) claimed[i] = 1;

      for (const reg of candidateRegions) {
        if (reg.id === selectedRegion.id || suppressedRegionIds.has(reg.id)) continue;
        if (reg.borderCount > 0 || reg.area_frac > 0.35) continue;
        const cleanIdx = reg.patchIndices.filter((i) => !claimed[i] && !supportMask[i] && !neighborPatchMask[i] && !isRim[i]);
        if (cleanIdx.length < 4) continue;
        const dGap = Math.abs(reg.depth_mean - primaryDepth);
        if (dGap > 0.28) continue;
        // Reject flat receding support planes from being promoted as object parts
        if (zGrid && cleanIdx.length >= 12) {
          const pl = fitRobustPlane(zGrid, cleanIdx, w, h, 2);
          if (pl && pl.rmse < 0.024 && pl.b > 0.04) continue;
        }
        for (const i of cleanIdx) claimed[i] = 1;
        rawPartnerBasins.push({
          id: rawPartnerBasins.length + 1,
          source: "salient_peak_basin",
          patchIndices: cleanIdx,
        });
      }

      if (rawPartnerBasins.length > 0) {
        // Compute union bbox across primary + partner basins so directional offsets (above/below/left/right) are exact!
        let uMinX = w, uMaxX = 0, uMinY = h, uMaxY = 0;
        const allPts = [...primaryBasinPatches, ...rawPartnerBasins.flatMap((b) => b.patchIndices)];
        for (const pi of allPts) {
          const px = pi % w, py = (pi / w) | 0;
          if (px < uMinX) uMinX = px; if (px > uMaxX) uMaxX = px;
          if (py < uMinY) uMinY = py; if (py > uMaxY) uMaxY = py;
        }
        const uSpanX = Math.max(1, uMaxX - uMinX + 1);
        const uSpanY = Math.max(1, uMaxY - uMinY + 1);
        const relCentroid = (idxs) => {
          let sx = 0, sy = 0;
          for (const pi of idxs) {
            sx += ((pi % w) - uMinX + 0.5) / uSpanX;
            sy += (((pi / w) | 0) - uMinY + 0.5) / uSpanY;
          }
          return [sx / idxs.length, sy / idxs.length];
        };
        const [ancRelX, ancRelY] = relCentroid(primaryBasinPatches);
        const preFgMask = new Uint8Array(n);
        for (const i of primaryBasinPatches) preFgMask[i] = 1;
        const preBgMask = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
          if (!preFgMask[i] && (isRim[i] || supportMask[i] || neighborPatchMask[i] || (!claimed[i] && sal[i] < 0.28))) {
            preBgMask[i] = 1;
          }
        }

        const partnerExt = rawPartnerBasins.map((pb) => {
          const [rx, ry] = relCentroid(pb.patchIndices);
          let seam = 0;
          for (const pi of pb.patchIndices) {
            const px = pi % w, py = (pi / w) | 0;
            if (
              (px > 0 && inPrim[pi - 1]) ||
              (px + 1 < w && inPrim[pi + 1]) ||
              (py > 0 && inPrim[pi - w]) ||
              (py + 1 < h && inPrim[pi + w])
            ) seam++;
          }
          return {
            id: pb.id,
            kind: seam >= 1 ? "adjacent_panel" : "exterior_island",
            patchIndices: pb.patchIndices,
            patches: pb.patchIndices.length,
            seam_patches: seam,
            relX: Number(rx.toFixed(4)),
            relY: Number(ry.toFixed(4)),
          };
        });

        const preReason = brain.partMemory.reasonBeforeGeometry(scope, {
          origin,
          rgb: frame.rgbHash,
          print,
          crop,
          width: w,
          height: h,
          vectors,
          fgMaskGrid: preFgMask,
          bgMaskGrid: preBgMask,
          coreParts: [
            {
              id: 1,
              patchIndices: primaryBasinPatches,
              relX: Number(ancRelX.toFixed(4)),
              relY: Number(ancRelY.toFixed(4)),
              relArea: Number((primaryBasinPatches.length / Math.max(1, allPts.length)).toFixed(4)),
              isPrimaryAnchor: true,
              touchesExterior: true,
              meanFgProb: 0.9,
            },
          ],
          exteriorCandidates: partnerExt,
          observedRelations: [],
          useRelations: relationsEnabled,
          relationMode: effRelationMode,
          modality: effModality,
        });

        if (preReason?.available) {
          preLockDonors = preReason.matchedDonors || [];
          let preCoreShift = [0, 0];
          if (isVideo && hasCheckpoints && ckGrids.length) {
            const pcEv = verifyComponentInCheckpoints(f, w, h, primaryBasinPatches, [0, 0], bgShiftMean, ckGrids);
            if (pcEv) preCoreShift = pcEv.shift;
          }
          const seedSetPre = new Set(posSeeds);
          for (const prop of preReason.candidateProposals || []) {
            if (prop.disputed || (prop.kind !== "add_component" && prop.kind !== "bridge_gap")) continue;
            if ((prop.score ?? 0) < 0.22 || (prop.roleCos ?? 0) < 0.56) continue;
            const pb = rawPartnerBasins.find((b) => b.id === prop.candidateId);
            if (!pb) continue;
            // Strict unknown != verified on video: NEVER promote a pre-lock partner basin without verified rigid checkpoints!
            if (isVideo) {
              if (!hasCheckpoints || !ckGrids.length) continue;
              const ckEv = verifyComponentInCheckpoints(f, w, h, pb.patchIndices, preCoreShift, bgShiftMean, ckGrids);
              if (!ckEv || !ckEv.persists || !ckEv.coheres_with_core || ckEv.tracks_background) continue;
            }
            const meanAppNov = pb.patchIndices.reduce((s, idx) => s + appN[idx], 0) / pb.patchIndices.length;
            if (meanAppNov < 0.30) continue;
            const pv = meanVec(f, pb.patchIndices);
            if (!pv) continue;
            // Strict raw background-rim separation (never promote a bright/white shelf or floor matching the border rim!)
            let maxCosRim = -1;
            for (const rm of rimModes) maxCosRim = Math.max(maxCosRim, dot384(rm, pv, 0));
            if (maxCosRim > 0.64) continue;
            preLockPartnerProtos.push(pv);
            for (const idx of pb.patchIndices) {
              if (!seedSetPre.has(idx) && !supportMask[idx] && !neighborPatchMask[idx] && !isRim[idx]) {
                posSeeds.push(idx);
                seedSetPre.add(idx);
              }
            }
            preLockPromotedBasins.push({
              basin_id: pb.id,
              source: pb.source,
              patches: pb.patchIndices.length,
              score: prop.score,
              roleCos: prop.roleCos,
              predictedComponent: prop.predictedComponent,
              expectedDir: prop.expectedDir,
              basis: prop.basis,
              donorOrigin: prop.donorOrigin,
            });
          }
        }
      }
    }
  }

  // If Frame 0 already verified multi-component prototypes for this SAME video object (`priorComponents`),
  // include them in fgProtos AND seed high-confidence non-support matches into `posSeeds` so multi-part
  // objects (screen + keyboard, cap + translucent shoulder + body) stay united across every camera angle!
  const priorProtos = [
    ...(Array.isArray(priorComponents) ? priorComponents.filter((v) => v && v.length === D) : []),
    ...preLockPartnerProtos,
  ];
  if (priorProtos.length) {
    const seedSet = new Set(posSeeds);
    for (let i = 0; i < n; i++) {
      if (seedSet.has(i) || isRim[i] || supportMask[i] || neighborPatchMask[i]) continue;
      let bestP = -1;
      for (const pv of priorProtos) bestP = Math.max(bestP, dot384(pv, f, i * D));
      let bestRim = -1;
      for (const rm of rimModes) bestRim = Math.max(bestRim, dot384(rm, f, i * D));
      if (bestP >= 0.76 && bestP - bestRim >= 0.16 && (!zGrid || depthProm[i] >= -0.02)) {
        posSeeds.push(i);
        seedSet.add(i);
      }
    }
  }

  const insideApp = bottleneckFlood(n, w, appEdges, posSeeds);
  const outsideApp = bottleneckFlood(n, w, appEdges, negativeSeeds);
  const insideDep = bottleneckFlood(n, w, depEdges, posSeeds);
  const outsideDep = bottleneckFlood(n, w, depEdges, negativeSeeds);

  // 6. Initial tentative foreground probability field (NO blind flat-plane linkedSurface flood!)
  const fgGrid = new Float32Array(n);
  const scores2 = new Float32Array(2 * n);
  let fgProtos = priorProtos.length ? [nearProto, ...priorProtos] : [nearProto];

  for (let round = 0; round < 2; round++) {
    const fgCollect = [];
    for (let i = 0; i < n; i++) {
      let sFg = -1;
      for (const fp of fgProtos) sFg = Math.max(sFg, dot384(fp, f, i * D));
      let sBg = -1;
      for (const nm of negModes) sBg = Math.max(sBg, dot384(nm, f, i * D));
      const simDiff = sFg - sBg;
      const appDiff = Math.tanh(((outsideApp[i] - insideApp[i]) / 255) * 7.5);
      const depDiff = zGrid ? Math.tanh(((outsideDep[i] - insideDep[i]) / 255) * 11.0) : 0;
      const dBonus = zGrid ? 0.21 * clamp(depthProm[i] * 2.5, -0.45, 1.0) : 0;
      // Guarded multi-material linkage: NEVER crosses into detected support planes or low-curvature receding slabs,
      // while still linking upright multi-material parts (e.g. bright screen + dark deck)!
      const notSupport = !supportMask[i] && !(zGrid && deriv.curv[i] < 0.018 && deriv.gy[i] > 0.014 && depthProm[i] < 0.045);
      const linkedSurface =
        zGrid && notSupport && !neighborPatchMask[i] && depDiff > 0.30 && appDiff >= -0.14 && appN[i] > 0.44 && !isRim[i]
          ? 0.15
          : 0;
      const nbPen = neighborPatchMask[i] ? -0.45 : 0;
      const supPen = supportMask[i] ? -0.52 : 0;
      const prob = clamp(0.5 + 0.46 * simDiff + 0.21 * appDiff + 0.22 * depDiff + dBonus + linkedSurface + nbPen + supPen - 0.04, 0, 1);
      fgGrid[i] = prob;
      scores2[2 * i] = 1 - prob;
      scores2[2 * i + 1] = prob;
      if ((prob >= 0.60 || (round === 0 && linkedSurface > 0 && prob >= 0.52)) && !neighborPatchMask[i] && !supportMask[i]) {
        fgCollect.push(i);
      }
    }
    if (round === 0 && fgCollect.length >= 6) {
      const updated = clusterPrototypes(f, fgCollect, 4, 0.18);
      if (updated.length) fgProtos = priorProtos.length ? [nearProto, ...priorProtos, ...updated] : [nearProto, ...updated];
    }
  }

  const anchorPx = [
    Math.min(W - 1, Math.max(0, Math.round(primarySeed[0] * (W - 1)))),
    Math.min(H - 1, Math.max(0, Math.round(primarySeed[1] * (H - 1)))),
  ];
  const anchorIdx = anchorPx[1] * W + anchorPx[0];
  let bnd = boundary({ width: w, height: h, roles: ["background", "subject"], scores: scores2 }, frame, dpt, anchorPx, { maskOnly: true });
  let mask = bnd.mask;

  if (bnd.ratio < 0.008 || !mask[anchorIdx]) {
    const relaxed = new Float32Array(2 * n);
    for (let i = 0; i < n; i++) {
      const p = supportMask[i] ? Math.min(0.25, fgGrid[i]) : clamp(fgGrid[i] + 0.10, 0, 1);
      relaxed[2 * i] = 1 - p;
      relaxed[2 * i + 1] = p;
    }
    const b2 = boundary({ width: w, height: h, roles: ["background", "subject"], scores: relaxed }, frame, dpt, anchorPx, { maskOnly: true });
    if (b2.ratio >= 0.008 && b2.ratio <= 0.88 && b2.mask[anchorIdx]) {
      mask = b2.mask;
      bnd = b2;
    }
  }

  // Initial opening detection (gated by executable Brain Library opening motifs!) + anchored cleanup
  const initialCarved = carveOpenings(mask, rgb, W, H, fgGrid, w, h, fullDep, brainOpts);
  mask = initialCarved.mask;
  let openings = initialCarved.openings;
  let acceptedOpenings = initialCarved.acceptedOpenings || [];
  let rejectedOpenings = initialCarved.rejectedOpenings || [];
  const bgModes = initialCarved.bgModes || [];
  const anchoredInit = keepAnchoredComponent(mask, W, H, anchorIdx);
  if (anchoredInit && anchoredInit.area >= 50) mask = anchoredInit.mask;

  // =========================================================================
  // STAGE 1B: PRE-GEOMETRY COMPONENT & RELATIONSHIP GRAPH CONSTRUCTION
  // =========================================================================
  const fgPatchMask = new Uint8Array(n);
  const bgPatchMask = new Uint8Array(n);
  let fgPatchCount = 0;
  let sbMinX = w, sbMaxX = 0, sbMinY = h, sbMaxY = 0;
  for (let py = 0; py < h; py++) {
    const iy = Math.min(H - 1, Math.floor(((py + 0.5) * H) / h));
    for (let px = 0; px < w; px++) {
      const ix = Math.min(W - 1, Math.floor(((px + 0.5) * W) / w));
      const idx = py * w + px;
      if (mask[iy * W + ix]) {
        fgPatchMask[idx] = 1;
        fgPatchCount++;
        if (px < sbMinX) sbMinX = px; if (px > sbMaxX) sbMaxX = px;
        if (py < sbMinY) sbMinY = py; if (py > sbMaxY) sbMaxY = py;
      } else if (fgGrid[idx] < 0.36 && !neighborPatchMask[idx]) {
        bgPatchMask[idx] = 1;
      }
    }
  }
  const sbW = Math.max(1, sbMaxX - sbMinX + 1);
  const sbH = Math.max(1, sbMaxY - sbMinY + 1);
  const sbDiag = Math.max(4, Math.hypot(sbW, sbH));

  // Measure core checkpoint displacement (for multi-view survival check of candidates & peripheral parts!)
  const fgPatchList = [];
  for (let i = 0; i < n; i++) if (fgPatchMask[i]) fgPatchList.push(i);
  let coreShift = [0, 0];
  if (isVideo && ckGrids.length && fgPatchList.length) {
    const cEv = verifyComponentInCheckpoints(f, w, h, fgPatchList, [0, 0], bgShiftMean, ckGrids);
    if (cEv) coreShift = cEv.shift;
  }

  // Helper: attach explicit checkpoint evidence & `unknown != verified` status onto any part list!
  function attachPartCheckpointStatus(partsList) {
    for (const part of partsList) {
      if (!isVideo) {
        part.checkpoint_status = "not_applicable_photo";
        part.checkpoint_evidence = null;
      } else if (!hasCheckpoints || !ckGrids.length) {
        part.checkpoint_status = "unknown_no_checkpoints";
        part.checkpoint_evidence = null;
      } else if (part.patchIndices && part.patchIndices.length) {
        const ev = verifyComponentInCheckpoints(f, w, h, part.patchIndices, coreShift, bgShiftMean, ckGrids);
        part.checkpoint_evidence = ev;
        part.checkpoint_status = !ev
          ? "unknown_unmatched"
          : ev.persists && ev.coheres_with_core && !ev.tracks_background
            ? "verified_rigid"
            : "rejected_nonrigid";
      } else {
        part.checkpoint_status = "unknown_unmatched";
        part.checkpoint_evidence = null;
      }
    }
  }

  // Decompose tentative core into components BEFORE Brain reasoning!
  let preDecomp = decomposeParts(mask, f, zGrid, deriv, patchLab, fullDep, rgb, W, H, w, h, primaryIdx, fgGrid);
  attachPartCheckpointStatus(preDecomp.parts);

  // CAUSAL COMPETING-INSTANCE GATE (ask_subject_intent + prevent merging weakly-bridged separate objects!)
  const competingEval = evaluateCompetingInstances({
    neighbors,
    coreParts: preDecomp.parts,
    observedRelations: preDecomp.contacts_2d,
    primaryScore,
    manualPoint,
    useLibrary: brainOpts.useLibrary,
    library: brainOpts.library,
  });
  if (competingEval.split_part_ids.length) {
    const splitSet = new Set(competingEval.split_part_ids);
    const trialSplit = Buffer.from(mask);
    let splitRemoved = 0;
    for (let i = 0; i < W * H; i++) {
      if (trialSplit[i] && splitSet.has(preDecomp.ids[i])) {
        trialSplit[i] = 0;
        splitRemoved++;
      }
    }
    const ancSplit = keepAnchoredComponent(trialSplit, W, H, anchorIdx);
    if (ancSplit && ancSplit.area >= 80 && ancSplit.mask[anchorIdx] && splitRemoved >= 40) {
      mask = ancSplit.mask;
      // Refresh patch masks and preDecomp after removing weakly-bridged competing instance!
      fgPatchMask.fill(0);
      bgPatchMask.fill(0);
      fgPatchCount = 0;
      sbMinX = w; sbMaxX = 0; sbMinY = h; sbMaxY = 0;
      for (let py = 0; py < h; py++) {
        const iy = Math.min(H - 1, Math.floor(((py + 0.5) * H) / h));
        for (let px = 0; px < w; px++) {
          const ix = Math.min(W - 1, Math.floor(((px + 0.5) * W) / w));
          const idx = py * w + px;
          if (mask[iy * W + ix]) {
            fgPatchMask[idx] = 1;
            fgPatchCount++;
            if (px < sbMinX) sbMinX = px; if (px > sbMaxX) sbMaxX = px;
            if (py < sbMinY) sbMinY = py; if (py > sbMaxY) sbMaxY = py;
          } else if (fgGrid[idx] < 0.36 && !neighborPatchMask[idx]) {
            bgPatchMask[idx] = 1;
          }
        }
      }
      preDecomp = decomposeParts(mask, f, zGrid, deriv, patchLab, fullDep, rgb, W, H, w, h, primaryIdx, fgGrid);
      attachPartCheckpointStatus(preDecomp.parts);
    }
  }

  // Extract exterior candidate components (coaxial_detached, adjacent_panel, exterior_island)
  const extSeen = new Uint8Array(n);
  const exteriorCandidates = [];
  const coreGyMean = fgPatchList.length ? fgPatchList.reduce((s, i) => s + deriv.gy[i], 0) / fgPatchList.length : 0;

  for (let i = 0; i < n; i++) {
    if (fgPatchMask[i] || neighborPatchMask[i] || supportMask[i] || extSeen[i] || isRim[i]) continue;
    // Allow touching adjacent panels even if salience is moderate (e.g. bright upright screen beside dark deck!)
    const x0 = i % w, y0 = (i / w) | 0;
    const touchesCoreNow =
      (x0 > 0 && fgPatchMask[i - 1]) ||
      (x0 + 1 < w && fgPatchMask[i + 1]) ||
      (y0 > 0 && fgPatchMask[i - w]) ||
      (y0 + 1 < h && fgPatchMask[i + w]);
    if (sal[i] < 0.44 && fgGrid[i] < 0.36 && !(touchesCoreNow && appN[i] >= 0.40 && depthProm[i] >= 0.02)) continue;

    // Grow coherent exterior candidate region by local appearance + non-support continuity
    const seedVec = f.subarray(i * D, (i + 1) * D);
    const comp = [i];
    extSeen[i] = 1;
    let borderBits = 0;
    const seamCoords = [];
    let seamDepJumpSum = 0;
    let seamDepN = 0;

    for (let k = 0; k < comp.length && comp.length <= Math.max(14, Math.floor(fgPatchCount * 1.1)); k++) {
      const cur = comp[k];
      const cx = cur % w, cy = (cur / w) | 0;
      if (cx <= 1) borderBits |= 1;
      if (cx >= w - 2) borderBits |= 2;
      if (cy <= 1) borderBits |= 4;
      if (cy >= h - 2) borderBits |= 8;

      for (const nb of [cx > 0 ? cur - 1 : -1, cx + 1 < w ? cur + 1 : -1, cy > 0 ? cur - w : -1, cy + 1 < h ? cur + w : -1]) {
        if (nb < 0) continue;
        if (fgPatchMask[nb]) {
          seamCoords.push([cx, cy]);
          if (zGrid) { seamDepJumpSum += Math.abs(zGrid[cur] - zGrid[nb]); seamDepN++; }
          continue;
        }
        if (neighborPatchMask[nb] || supportMask[nb] || extSeen[nb] || isRim[nb]) continue;
        const appLocal = dot384(seedVec, f, nb * D);
        const appNb = dot384(f.subarray(cur * D, (cur + 1) * D), f, nb * D);
        const depStep = zGrid ? Math.abs(zGrid[nb] - zGrid[cur]) : 0;
        const salientOrCoherent = (sal[nb] >= 0.40 || fgGrid[nb] >= 0.34 || appLocal >= 0.72) && (appLocal >= 0.62 || appNb >= 0.74) && depStep <= 0.09;
        if (salientOrCoherent) {
          extSeen[nb] = 1;
          comp.push(nb);
        }
      }
    }
    if (comp.length < 2 || comp.length > Math.max(18, fgPatchCount * 1.05)) continue;

    const candVec = meanVec(f, comp);
    if (!candVec) continue;
    let cosSubj = -1, cosRim = -1;
    for (const fp of fgProtos) cosSubj = Math.max(cosSubj, dot384(fp, candVec, 0));
    for (const rm of rimModes) cosRim = Math.max(cosRim, dot384(rm, candVec, 0));

    let cMinX = w, cMaxX = 0, cMinY = h, cMaxY = 0, cZSum = 0, cGySum = 0;
    for (const cIdx of comp) {
      const cx = cIdx % w, cy = (cIdx / w) | 0;
      if (cx < cMinX) cMinX = cx; if (cx > cMaxX) cMaxX = cx;
      if (cy < cMinY) cMinY = cy; if (cy > cMaxY) cMaxY = cy;
      if (zGrid) cZSum += zGrid[cIdx];
      cGySum += deriv.gy[cIdx];
    }
    const cW = cMaxX - cMinX + 1;
    const cH = cMaxY - cMinY + 1;
    const cMeanX = 0.5 * (cMinX + cMaxX);
    const cMeanY = 0.5 * (cMinY + cMaxY);
    const cMeanZ = zGrid ? cZSum / comp.length : 0.5;
    const cGyMean = cGySum / comp.length;

    // Nearest core patch & core component ID
    let minGap = Infinity, nearestFg = -1;
    for (const cIdx of comp) {
      const cx = cIdx % w, cy = (cIdx / w) | 0;
      for (const j of fgPatchList) {
        const d = Math.hypot((j % w) - cx, ((j / w) | 0) - cy);
        if (d < minGap) { minGap = d; nearestFg = j; }
      }
    }
    const gapNorm = minGap / sbDiag;
    const depthDiff = zGrid && nearestFg >= 0 ? Math.abs(cMeanZ - zGrid[nearestFg]) : 0;
    let nearestCorePartId = 1;
    if (nearestFg >= 0) {
      const nix = Math.min(W - 1, Math.floor((((nearestFg % w) + 0.5) * W) / w));
      const niy = Math.min(H - 1, Math.floor(((((nearestFg / w) | 0) + 0.5) * H) / h));
      nearestCorePartId = preDecomp.ids[niy * W + nix] || 1;
    }

    const borderEdges =
      ((borderBits & 1) ? 1 : 0) + ((borderBits & 2) ? 1 : 0) + ((borderBits & 4) ? 1 : 0) + ((borderBits & 8) ? 1 : 0);

    // Check whether this candidate itself looks like an undetected flat support plane (safety guard!)
    let isSupportLike = false;
    if (zGrid && comp.length >= 10) {
      const pl = fitRobustPlane(zGrid, comp, w, h, 3);
      if (pl && pl.rmse <= 0.028 && pl.b >= 0.06 && cMeanY > 0.5 * (sbMinY + sbMaxY) && (borderEdges >= 1 || cW > sbW * 1.35)) {
        isSupportLike = true;
      }
    }

    const candBboxPx = [
      Math.floor((cMinX / w) * W),
      Math.floor((cMinY / h) * H),
      Math.max(4, Math.ceil((cW / w) * W)),
      Math.max(4, Math.ceil((cH / h) * H)),
    ];
    const outerEdgeContrast = measureOuterEdgeContrast(rgb, W, H, comp, w, h);

    // Classify candidate structural type: adjacent_panel vs coaxial_detached vs exterior_island
    const seamPatches = seamCoords.length;
    const seamDepthJump = seamDepN ? seamDepJumpSum / seamDepN : depthDiff;
    let seamLinearity = 0;
    let seamSpanRatio = 0;
    if (seamPatches >= 2) {
      let sMinX = w, sMaxX = 0, sMinY = h, sMaxY = 0;
      for (const [sx, sy] of seamCoords) {
        if (sx < sMinX) sMinX = sx; if (sx > sMaxX) sMaxX = sx;
        if (sy < sMinY) sMinY = sy; if (sy > sMaxY) sMaxY = sy;
      }
      const sSpanX = sMaxX - sMinX + 1, sSpanY = sMaxY - sMinY + 1;
      const major = Math.max(sSpanX, sSpanY), minor = Math.min(sSpanX, sSpanY);
      seamLinearity = Number((1 - (minor - 1) / Math.max(1, major)).toFixed(3));
      seamSpanRatio = Number((major / Math.max(2, Math.min(sbW, cW))).toFixed(3));
    }

    // Check coaxial alignment with subject core (either vertical stack or horizontal collinear)
    const coreMidX = 0.5 * (sbMinX + sbMaxX);
    const coreMidY = 0.5 * (sbMinY + sbMaxY);
    const vAxialOff = Math.abs(cMeanX - coreMidX) / Math.max(2, Math.max(sbW, cW));
    const hAxialOff = Math.abs(cMeanY - coreMidY) / Math.max(2, Math.max(sbH, cH));
    const isVertAligned = vAxialOff <= 0.36 && (cMaxY < sbMinY || cMinY > sbMaxY);
    const isHorizAligned = hAxialOff <= 0.36 && (cMaxX < sbMinX || cMinX > sbMaxX);

    const coreSubjectXywh = xyxyToXywh(preDecomp.subject_bbox_px);
    const nearestPartObj = preDecomp.parts.find((p) => p.id === nearestCorePartId) || preDecomp.parts[0] || null;

    let kind = "exterior_island";
    let corridor = null;
    let axialOffsetNorm = Math.min(vAxialOff, hAxialOff);
    if (seamPatches >= 2) {
      kind = "adjacent_panel";
    } else if (minGap >= 1.1 && gapNorm <= 0.34 && (isVertAligned || isHorizAligned)) {
      kind = "coaxial_detached";
      axialOffsetNorm = isVertAligned ? vAxialOff : hAxialOff;
      // Prefer facing nearest core part bbox if strictly separated along bridge axis, else coreSubjectXywh!
      const partBox = nearestPartObj?.bbox_px || null;
      let baseBox = coreSubjectXywh;
      if (partBox) {
        const partSeparated = isVertAligned
          ? candBboxPx[1] + candBboxPx[3] <= partBox[1] || partBox[1] + partBox[3] <= candBboxPx[1]
          : candBboxPx[0] + candBboxPx[2] <= partBox[0] || partBox[0] + partBox[2] <= candBboxPx[0];
        if (partSeparated) baseBox = partBox;
      }
      corridor = inspectCoaxialCorridor(rgb, W, H, depPx, bgModes, baseBox, candBboxPx, isVertAligned);
    }

    let ckEv = null;
    let ckStatus = "not_applicable_photo";
    if (isVideo) {
      if (!hasCheckpoints || !ckGrids.length) {
        ckStatus = "unknown_no_checkpoints";
      } else {
        ckEv = verifyComponentInCheckpoints(f, w, h, comp, coreShift, bgShiftMean, ckGrids);
        ckStatus = !ckEv
          ? "unknown_unmatched"
          : ckEv.persists && ckEv.coheres_with_core && !ckEv.tracks_background
            ? "verified_rigid"
            : "rejected_nonrigid";
      }
    }

    exteriorCandidates.push({
      id: exteriorCandidates.length + 1,
      kind,
      patchIndices: comp,
      patches: comp.length,
      area_ratio_vs_core: Number((comp.length / Math.max(1, fgPatchCount)).toFixed(3)),
      bbox_px: candBboxPx,
      bbox_norm: [
        Number((cMinX / w).toFixed(3)),
        Number((cMinY / h).toFixed(3)),
        Number((cW / w).toFixed(3)),
        Number((cH / h).toFixed(3)),
      ],
      relX: Number(((cMeanX - sbMinX) / sbW).toFixed(3)),
      relY: Number(((cMeanY - sbMinY) / sbH).toFixed(3)),
      width_ratio_vs_core: Number((cW / sbW).toFixed(3)),
      height_ratio_vs_core: Number((cH / sbH).toFixed(3)),
      gap_norm: Number(gapNorm.toFixed(3)),
      axial_offset_norm: Number(axialOffsetNorm.toFixed(3)),
      depth_diff: Number(depthDiff.toFixed(4)),
      seam_patches: seamPatches,
      seam_depth_jump: Number(seamDepthJump.toFixed(4)),
      seam_linearity: seamLinearity,
      seam_span_ratio: seamSpanRatio,
      slope_diff: Number(Math.abs(cGyMean - coreGyMean).toFixed(4)),
      cos_subj: Number(cosSubj.toFixed(3)),
      cos_rim: Number(cosRim.toFixed(3)),
      outer_edge_contrast: outerEdgeContrast,
      border_edges: borderEdges,
      is_support_like: isSupportLike,
      nearest_core_part_id: nearestCorePartId,
      nearest_core_part_bbox: nearestPartObj?.bbox_px || null,
      corridor,
      checkpoint_status: ckStatus,
      checkpoint_evidence: ckEv,
    });
  }

  // =========================================================================
  // STAGE 2: AGNOSTIC BRAIN REASONING BEFORE GEOMETRY GENERATION!
  // =========================================================================
  const sceneGraph = {
    coreParts: preDecomp.parts,
    observedRelations: preDecomp.contacts_2d,
    exteriorCandidates,
    supportSurfaces,
    acceptedSupportDetachments: supportEval.accepted,
    acceptedOpenings,
    competingInstances: competingEval.competing_instances,
    subjectIntentNeeded: competingEval.subject_intent_needed,
    openings,
  };

  // First run Arm L (Executable Brain Library only, or Arm H when useLibrary=false)
  const libDecisionsArm1 = evaluatePreGeometryGraph({
    sceneGraph,
    brainProposal: null,
    modality: effModality,
    hasCheckpoints,
    useLibrary: brainOpts.useLibrary,
    library: brainOpts.library,
  });
  libDecisionsArm1.rejected_hypotheses.push(...supportEval.rejected, ...rejectedOpenings);

  // Helper to apply a set of verified pre-geometry decisions using the EXACT active `partsById` map!
  const candById = new Map(exteriorCandidates.map((c) => [c.id, c]));
  const partByIdPre = new Map(preDecomp.parts.map((p) => [p.id, p]));

  function applyStructuralDecisions(baseMask, baseFgGrid, baseScores2, baseOpenings, decisions, activePartsById) {
    let curMask = Buffer.from(baseMask);
    const curFg = new Float32Array(baseFgGrid);
    const curScores = new Float32Array(baseScores2);
    const appliedEdits = [];

    let fgAreaBefore = 0;
    for (let i = 0; i < W * H; i++) if (curMask[i]) fgAreaBefore++;
    const ccBefore = countSubstantialComponents(curMask, W, H);

    // 1. Apply accepted coaxial bridges (candidate + verified corridor) & adjacent/relational attachments
    const toInclude = [
      ...decisions.accepted_bridges.map((b) => ({ ...b, isBridge: true })),
      ...decisions.accepted_attachments.map((a) => ({ ...a, isBridge: false })),
    ];

    if (toInclude.length) {
      const modFg = new Float32Array(curFg);
      const modScores = new Float32Array(curScores);
      const allowedBoxes = [];
      for (const item of toInclude) {
        const cand = candById.get(item.candidate_id);
        if (!cand) continue;
        for (const idx of cand.patchIndices) {
          modFg[idx] = Math.max(modFg[idx], 0.72);
          modScores[2 * idx] = 1 - modFg[idx];
          modScores[2 * idx + 1] = modFg[idx];
        }
        allowedBoxes.push(cand.bbox_px);
        if (item.isBridge && item.corridor_bbox) {
          const [cx, cy, cw, ch] = item.corridor_bbox;
          const pMinX = clamp(Math.floor((cx / W) * w), 0, w - 1);
          const pMaxX = clamp(Math.ceil(((cx + cw) / W) * w), pMinX, w - 1);
          const pMinY = clamp(Math.floor((cy / H) * h), 0, h - 1);
          const pMaxY = clamp(Math.ceil(((cy + ch) / H) * h), pMinY, h - 1);
          for (let py = pMinY; py <= pMaxY; py++) {
            for (let px = pMinX; px <= pMaxX; px++) {
              const idx = py * w + px;
              if (supportMask[idx] || neighborPatchMask[idx]) continue;
              modFg[idx] = Math.max(modFg[idx], 0.64);
              modScores[2 * idx] = 1 - modFg[idx];
              modScores[2 * idx + 1] = modFg[idx];
            }
          }
          allowedBoxes.push(item.corridor_bbox);
        }
      }

      const bAdd = boundary({ width: w, height: h, roles: ["background", "subject"], scores: modScores }, frame, dpt, null, { maskOnly: true });
      const trialMask = Buffer.from(curMask);
      let trialAdd = 0;
      for (const [bx, by, bw, bh] of allowedBoxes) {
        const x0 = clamp(bx - 4, 0, W - 1), x1 = clamp(bx + bw + 4, 0, W - 1);
        const y0 = clamp(by - 4, 0, H - 1), y1 = clamp(by + bh + 4, 0, H - 1);
        for (let y = y0; y <= y1; y++) {
          const row = y * W;
          for (let x = x0; x <= x1; x++) {
            const pIdx = row + x;
            if (!trialMask[pIdx] && bAdd.mask[pIdx]) {
              trialMask[pIdx] = 255;
              trialAdd++;
            }
          }
        }
      }
      // For verified coaxial bridges, connect across corridor along the TRUE bridge axis (vertical X-band OR horizontal Y-band)!
      for (const item of toInclude) {
        if (!item.isBridge || !item.corridor_bbox) continue;
        const [bx, by, bw, bh] = item.corridor_bbox;
        const isVert = item.corridor_is_vertical !== false;
        const x0 = clamp(bx, 0, W - 1), x1 = clamp(bx + bw - 1, 0, W - 1);
        const y0 = clamp(by, 0, H - 1), y1 = clamp(by + bh - 1, 0, H - 1);
        const zRef = depPx ? depPx[anchorIdx] - 0.14 : 0;
        for (let y = y0; y <= y1; y++) {
          const row = y * W;
          for (let x = x0; x <= x1; x++) {
            const pIdx = row + x;
            if (trialMask[pIdx]) continue;
            const p = pIdx * 3;
            let dBg = 255;
            for (const m of bgModes) dBg = Math.min(dBg, rgbDist(rgb[p], rgb[p + 1], rgb[p + 2], m[0], m[1], m[2]));
            const inCenterBand = isVert
              ? Math.abs(x - (x0 + 0.5 * bw)) <= Math.max(3, bw * 0.34)
              : Math.abs(y - (y0 + 0.5 * bh)) <= Math.max(3, bh * 0.34);
            if (bAdd.mask[pIdx] || (depPx && depPx[pIdx] >= zRef && (dBg >= 12 || inCenterBand))) {
              trialMask[pIdx] = 255;
              trialAdd++;
            }
          }
        }
      }

      const nextArea = fgAreaBefore + trialAdd;
      const ccAfter = countSubstantialComponents(trialMask, W, H);
      if (trialAdd >= 20 && nextArea <= fgAreaBefore * 2.15 && ccAfter <= Math.max(1, ccBefore)) {
        curMask = trialMask;
        curFg.set(modFg);
        curScores.set(modScores);
        for (const item of toInclude) {
          appliedEdits.push({
            action: item.isBridge ? "coaxial_bridge" : item.relation,
            candidate_id: item.candidate_id,
            brain_backed: item.brain_backed,
            brain_role: item.brain_role || null,
            donor_source: item.brain_donor || null,
            motif: item.motif?.id || null,
            cues_passed: item.cues_passed || [],
          });
        }
      }
    }

    // 2. Apply accepted peripheral distractor trims using the EXACT graph-bound `activePartsById`!
    if (decisions.accepted_trims.length) {
      const modFg = new Float32Array(curFg);
      const modScores = new Float32Array(curScores);
      const trimBoxes = [];
      for (const tr of decisions.accepted_trims) {
        const part = activePartsById.get(tr.part_id);
        if (!part) continue;
        for (const idx of part.patchIndices) {
          modFg[idx] = clamp(modFg[idx] - 0.45, 0.04, 0.30);
          modScores[2 * idx] = 1 - modFg[idx];
          modScores[2 * idx + 1] = modFg[idx];
        }
        trimBoxes.push(part.bbox_px);
      }
      if (trimBoxes.length) {
        const bTrim = boundary({ width: w, height: h, roles: ["background", "subject"], scores: modScores }, frame, dpt, anchorPx, { maskOnly: true });
        if (bTrim.mask[anchorIdx] && bTrim.ratio >= 0.008) {
          const trialMask = Buffer.from(curMask);
          let trialRem = 0;
          for (const [bx, by, bw, bh] of trimBoxes) {
            const x0 = clamp(bx - 2, 0, W - 1), x1 = clamp(bx + bw + 2, 0, W - 1);
            const y0 = clamp(by - 2, 0, H - 1), y1 = clamp(by + bh + 2, 0, H - 1);
            for (let y = y0; y <= y1; y++) {
              const row = y * W;
              for (let x = x0; x <= x1; x++) {
                const pIdx = row + x;
                if (trialMask[pIdx] && !bTrim.mask[pIdx]) {
                  trialMask[pIdx] = 0;
                  trialRem++;
                }
              }
            }
          }
          const anchoredTrim = keepAnchoredComponent(trialMask, W, H, anchorIdx);
          const finalTrim = anchoredTrim && anchoredTrim.area >= 50 ? anchoredTrim.mask : trialMask;
          const ccAfter = countSubstantialComponents(finalTrim, W, H);
          let fgAfterTrim = 0;
          for (let i = 0; i < W * H; i++) if (finalTrim[i]) fgAfterTrim++;
          if (trialRem >= 25 && finalTrim[anchorIdx] && fgAfterTrim >= Math.max(120, fgAreaBefore * 0.32) && ccAfter <= Math.max(1, ccBefore)) {
            curMask = finalTrim;
            curFg.set(modFg);
            curScores.set(modScores);
            for (const tr of decisions.accepted_trims) {
              appliedEdits.push({
                action: "trim_distractor_component",
                part_id: tr.part_id,
                brain_backed: Boolean(tr.brain_backed),
                donor_source: tr.donor_source || null,
                motif: tr.motif || null,
                reason: tr.reason || null,
              });
            }
          }
        }
      }
    }

    // Re-protect confirmed openings (via Brain opening motifs!) & keep clean anchored connectivity
    const reCarved = carveOpenings(curMask, rgb, W, H, curFg, w, h, fullDep, brainOpts);
    curMask = reCarved.mask;
    const anc = keepAnchoredComponent(curMask, W, H, anchorIdx);
    if (anc && anc.area >= 50) curMask = anc.mask;

    // Exact net pixel deltas comparing baseMask -> final curMask (zero inconsistent area traces!)
    let netAdded = 0, netRemoved = 0;
    for (let i = 0; i < W * H; i++) {
      if (!baseMask[i] && curMask[i]) netAdded++;
      else if (baseMask[i] && !curMask[i]) netRemoved++;
    }

    // Verify WHICH accepted bridge/attachment candidates actually retained newly added foreground pixels
    // after `keepAnchoredComponent` (eliminating unapplied phantom bridges leaking into blueprints!).
    const retainedBridgeIds = new Set();
    const retainedAttachIds = new Set();
    const appliedCandSet = new Set(appliedEdits.map((e) => e.candidate_id).filter((id) => id != null));
    for (const item of [
      ...decisions.accepted_bridges.map((b) => ({ id: b.candidate_id, isBridge: true })),
      ...decisions.accepted_attachments.map((a) => ({ id: a.candidate_id, isBridge: false })),
    ]) {
      if (!appliedCandSet.has(item.id)) continue;
      const cand = candById.get(item.id);
      if (!cand?.patchIndices?.length) continue;
      let addedRetained = 0;
      for (const pIdx of cand.patchIndices) {
        const px = pIdx % w, py = (pIdx / w) | 0;
        const x0 = clamp(Math.floor((px * W) / w), 0, W - 1);
        const x1 = clamp(Math.ceil(((px + 1) * W) / w) - 1, x0, W - 1);
        const y0 = clamp(Math.floor((py * H) / h), 0, H - 1);
        const y1 = clamp(Math.ceil(((py + 1) * H) / h) - 1, y0, H - 1);
        for (let y = y0; y <= y1; y++) {
          const row = y * W;
          for (let x = x0; x <= x1; x++) {
            const p = row + x;
            if (!baseMask[p] && curMask[p]) addedRetained++;
          }
        }
      }
      if (addedRetained >= 12) {
        if (item.isBridge) retainedBridgeIds.add(item.id);
        else retainedAttachIds.add(item.id);
      }
    }

    const retainedTrimPartIds = new Set();
    for (const ed of appliedEdits) {
      if (ed.action === "trim_distractor_component" && ed.part_id != null) retainedTrimPartIds.add(ed.part_id);
    }

    return {
      mask: curMask,
      fgGrid: curFg,
      scores2: curScores,
      openings: reCarved.openings,
      acceptedOpenings: reCarved.acceptedOpenings || [],
      addedPx: netAdded,
      removedPx: netRemoved,
      appliedEdits,
      retainedBridgeIds,
      retainedAttachIds,
      retainedTrimPartIds,
    };
  }

  // Snapshot pre-Arm1 mask for exact newly-added candidate pixel provenance!
  const preArm1MaskSnapshot = Buffer.from(mask);
  // Apply Arm 1 (Executable Brain Library only — or no-op if useLibrary=false)
  const arm1Applied = applyStructuralDecisions(mask, fgGrid, scores2, openings, libDecisionsArm1, partByIdPre);
  // Filter Arm 1 decisions strictly to bridges/attachments that ACTUALLY entered & survived in the mask!
  const droppedArm1Bridges = libDecisionsArm1.accepted_bridges.filter((b) => !arm1Applied.retainedBridgeIds.has(b.candidate_id));
  const droppedArm1Atts = libDecisionsArm1.accepted_attachments.filter((a) => !arm1Applied.retainedAttachIds.has(a.candidate_id));
  const droppedArm1Trims = libDecisionsArm1.accepted_trims.filter((t) => !arm1Applied.retainedTrimPartIds.has(t.part_id));
  libDecisionsArm1.accepted_bridges = libDecisionsArm1.accepted_bridges.filter((b) => arm1Applied.retainedBridgeIds.has(b.candidate_id));
  libDecisionsArm1.accepted_attachments = libDecisionsArm1.accepted_attachments.filter((a) => arm1Applied.retainedAttachIds.has(a.candidate_id));
  libDecisionsArm1.accepted_trims = libDecisionsArm1.accepted_trims.filter((t) => arm1Applied.retainedTrimPartIds.has(t.part_id));
  for (const db of droppedArm1Bridges) {
    libDecisionsArm1.rejected_hypotheses.push({ kind: "coaxial_bridge", candidate_id: db.candidate_id, reason: "bridge_not_retained_in_final_mask" });
  }
  for (const da of droppedArm1Atts) {
    libDecisionsArm1.rejected_hypotheses.push({ kind: "adjacent_panel_attachment", candidate_id: da.candidate_id, reason: "attachment_not_retained_in_final_mask" });
  }
  for (const dt of droppedArm1Trims) {
    libDecisionsArm1.rejected_hypotheses.push({ kind: "trim_distractor", part_id: dt.part_id, reason: "trim_not_applied_in_final_mask" });
  }
  mask = arm1Applied.mask;
  fgGrid.set(arm1Applied.fgGrid);
  scores2.set(arm1Applied.scores2);
  openings = arm1Applied.openings;

  const arm1MaskHash = digest(mask);
  const arm1MaskSnapshot = Buffer.from(mask);
  const arm1OpeningsSnapshot = openings.map((o) => ({ ...o }));

  // Refresh patch masks after Arm 1 structural refinement
  fgPatchMask.fill(0);
  bgPatchMask.fill(0);
  for (let py = 0; py < h; py++) {
    const iy = Math.min(H - 1, Math.floor(((py + 0.5) * H) / h));
    for (let px = 0; px < w; px++) {
      const ix = Math.min(W - 1, Math.floor(((px + 0.5) * W) / w));
      const idx = py * w + px;
      if (mask[iy * W + ix]) fgPatchMask[idx] = 1;
      else if (fgGrid[idx] < 0.36 && !neighborPatchMask[idx]) bgPatchMask[idx] = 1;
    }
  }

  // Compute Arm 1 decomposition ONCE and attach checkpoint status so BOTH Arm 2 graph reasoning
  // AND any unassisted fallback bundle use the EXACT verified Arm 1 graph & prototypes!
  const arm1Decomp =
    arm1Applied.addedPx > 0 || arm1Applied.removedPx > 0
      ? decomposeParts(arm1MaskSnapshot, f, zGrid, deriv, patchLab, fullDep, rgb, W, H, w, h, primaryIdx, fgGrid)
      : preDecomp;
  attachPartCheckpointStatus(arm1Decomp.parts);

  function buildProtosFromDecomp(dcp) {
    const out = [];
    for (const part of dcp.parts) {
      if (part.area_frac < 0.06 || !part.patchIndices?.length) continue;
      const pv = meanVec(f, part.patchIndices);
      if (pv) out.push(pv);
    }
    return out;
  }

  function buildUnderstandingObject({
    maskBuf,
    maskHashStr,
    dcp,
    opList,
    decs,
    memTrace,
    roleRec,
  }) {
    let mPx = 0;
    for (let i = 0; i < W * H; i++) if (maskBuf[i]) mPx++;
    const cleanP = dcp.parts.map(({ patchIndices, checkpoint_evidence, ...rest }) => ({
      ...rest,
      patch_support: patchIndices.length,
    }));
    const cleanS = supportSurfaces.map(({ patchIndices, ...rest }) => rest);
    return {
      maskPx: mPx,
      understanding: {
        schema: "bluedraft.understanding.v3",
        pipeline_order: "perceive_scene_graph -> executable_brain_reasoning -> condition_geometry",
        brain_mode: !brainOpts.useLibrary
          ? (memTrace.enabled ? "memory_only_no_library" : "harness_only_no_brain")
          : (memTrace.enabled ? (relationsEnabled ? "library_plus_memory" : "library_plus_memory_norel") : "executable_library_only"),
        mode: manualPoint ? "user_assisted_fallback" : "automatic",
        modality: effModality,
        has_checkpoints: hasCheckpoints,
        image_size: [W, H],
        patch_grid: [w, h],
        subject: {
          seed: [Number(primarySeed[0].toFixed(4)), Number(primarySeed[1].toFixed(4))],
          mask_sha256: maskHashStr,
          unassisted_mask_sha256: arm1MaskHash,
          area_px: mPx,
          area_ratio: Number((mPx / (W * H)).toFixed(4)),
          bbox_px: dcp.subject_bbox_px,
          substantial_components: countSubstantialComponents(maskBuf, W, H),
          multi_subject_ambiguity: multiSubjectAmbiguity || Boolean(decs.subject_intent_needed),
          subject_intent_needed: Boolean(decs.subject_intent_needed),
          scale: "relative",
          rear_inferred: true,
        },
        support_surfaces: cleanS,
        neighbors,
        openings: opList,
        parts: cleanP,
        contacts_2d: dcp.contacts_2d,
        contacts_3d: dcp.contacts_3d,
        pre_geometry_decisions: {
          library_digest: decs.library_digest,
          active_motif_count: decs.active_motif_count,
          motifs_applied: decs.motifs_applied,
          support_detachments: decs.accepted_support_detachments.length,
          coaxial_bridges: decs.accepted_bridges,
          attached_components: decs.accepted_attachments,
          trimmed_components: decs.accepted_trims,
          competing_instances: decs.competing_instances || [],
          subject_intent_needed: Boolean(decs.subject_intent_needed),
          rejected_hypotheses: decs.rejected_hypotheses,
        },
        unexplained_gaps: decs.unexplained_gaps,
        alternatives: decs.alternatives,
        motion_cue: motionCue,
        memory_trace: memTrace,
        role_recognition: roleRec,
        uncertainties: [
          ...(decs.subject_intent_needed ? ["ask_subject_intent:competing_instances_detected"] : []),
          ...(multiSubjectAmbiguity ? ["multiple_salient_subjects_detected"] : []),
          ...(decs.unexplained_gaps.length ? [`${decs.unexplained_gaps.length}_unexplained_gaps_flagged`] : []),
          ...(effModality === "video" && !hasCheckpoints ? ["video_checkpoints_unknown"] : []),
          ...(!roleRec.available ? [`role_recognition_abstained:${roleRec.reason}`] : []),
          "rear_geometry_and_absolute_scale_inferred",
        ],
      },
    };
  }

  // Snapshot the COMPLETE self-contained unassisted Arm 1 bundle BEFORE Arm 2 touches anything!
  const unassistedMemoryTrace = {
    enabled: false,
    available: false,
    reason: "empty_brain_arm",
    version: null,
    excluded: 0,
    donors: [],
    mask_hash_before: arm1MaskHash,
    mask_hash_after: arm1MaskHash,
    mask_changed: false,
    added_px: 0,
    removed_px: 0,
    geometry_edits: [],
  };
  const unassistedRoleRec = {
    enabled: false,
    available: false,
    reason: "empty_brain_arm",
    excluded: 0,
    matchedDonors: [],
  };
  const libDecisionsArm1Bound = {
    ...libDecisionsArm1,
    accepted_bridges: bindCoaxialBridgeEndpointsByPixels(
      libDecisionsArm1.accepted_bridges,
      () => preDecomp.ids,
      arm1Decomp,
      candById,
      W,
      H,
      w,
      h,
      () => preArm1MaskSnapshot,
    ),
  };

  const arm1Built = buildUnderstandingObject({
    maskBuf: arm1MaskSnapshot,
    maskHashStr: arm1MaskHash,
    dcp: arm1Decomp,
    opList: arm1OpeningsSnapshot,
    decs: libDecisionsArm1Bound,
    memTrace: unassistedMemoryTrace,
    roleRec: unassistedRoleRec,
  });
  const arm1ComponentProtos = buildProtosFromDecomp(arm1Decomp);
  arm1Built.understanding.pre_lock_candidates = {
    count: candidateRegions.length,
    selected_region_id: candidateSelection.selected_region_id,
    selected_by_brain: Boolean(candidateSelection.selected_by_brain),
    suppressed_region_ids: candidateSelection.suppressed_region_ids || [],
    competing_candidates: candidateSelection.competing_candidates || [],
    promoted_partner_basins: preLockPromotedBasins,
  };
  arm1Built.understanding.layout_proposal = synthesizeLayoutProposal({
    sceneGraph: { coreParts: arm1Decomp.parts },
    decisions: libDecisionsArm1Bound,
    spanMm: 100,
    depthWidthRatio: 0.55,
  });
  arm1Built.understanding.component_plan = buildComponentRelationshipPlan({
    modality: effModality,
    sourceDigest: frame?.rgbHash || null,
    spanMm: 100,
    depthWidthRatio: 0.55,
    subjectBboxPx: arm1Built.understanding.subject?.bbox_px || null,
    coreParts: arm1Decomp.parts,
    observedRelations: arm1Built.understanding.contacts_2d || [],
    supportDecisions: { accepted: arm1Built.understanding.support_surfaces || [] },
    openingDecisions: { accepted: arm1OpeningsSnapshot || [] },
    competingDecisions: libDecisionsArm1Bound,
    candidateSelection,
    graphDecisions: libDecisionsArm1Bound,
    layoutProposal: arm1Built.understanding.layout_proposal,
    userOverrides: manualPoint ? { manual_point: manualPoint } : null,
    libraryDigest: libDecisionsArm1Bound?.library_digest || null,
  });
  arm1Built.understanding.subject.subject_intent_needed = arm1Built.understanding.component_plan.subject_intent.needed;
  const unassistedBundle = {
    mask: arm1MaskSnapshot,
    maskHash: arm1MaskHash,
    ratio: arm1Built.maskPx / (W * H),
    seed: primarySeed,
    partIds: arm1Decomp.ids,
    componentProtos: arm1ComponentProtos,
    assignment: { ids: arm1Decomp.ids, groups: arm1Decomp.groupsForSplit, touch: arm1Decomp.touchForSplit },
    understanding: arm1Built.understanding,
  };

  // =========================================================================
  // STAGE 2B: ARM 2 CONSENTED BRAIN RELATIONAL COMPONENT REASONING
  // =========================================================================
  let memoryTrace = {
    enabled: !!(brain?.partMemory && scope && origin && print),
    available: false,
    reason: brain?.partMemory && scope ? "not_queried" : "empty_brain_arm",
    version: null,
    excluded: 0,
    donors: [],
    mask_hash_before: arm1MaskHash,
    mask_hash_after: arm1MaskHash,
    mask_changed: false,
    added_px: 0,
    removed_px: 0,
    geometry_edits: [],
  };

  let finalDecisions = libDecisionsArm1;
  let brainProp = null;

  if (brain?.partMemory && scope && origin && print) {
    const arm1DoneIds = new Set([
      ...libDecisionsArm1.accepted_bridges.map((b) => b.candidate_id),
      ...libDecisionsArm1.accepted_attachments.map((a) => a.candidate_id),
    ]);
    const remainingExt = exteriorCandidates.filter((c) => !arm1DoneIds.has(c.id));

    const arm2SceneGraph = {
      coreParts: arm1Decomp.parts,
      observedRelations: arm1Decomp.contacts_2d,
      exteriorCandidates: remainingExt,
      supportSurfaces,
      acceptedSupportDetachments: supportEval.accepted,
      acceptedOpenings,
      competingInstances: competingEval.competing_instances,
      subjectIntentNeeded: competingEval.subject_intent_needed,
      openings,
    };

    brainProp = brain.partMemory.reasonBeforeGeometry(scope, {
      origin,
      rgb: frame.rgbHash,
      print,
      crop,
      width: w,
      height: h,
      vectors,
      fgMaskGrid: fgPatchMask,
      bgMaskGrid: bgPatchMask,
      coreParts: arm2SceneGraph.coreParts,
      exteriorCandidates: arm2SceneGraph.exteriorCandidates,
      observedRelations: arm2SceneGraph.observedRelations,
      useRelations: relationsEnabled,
      relationMode: effRelationMode,
      modality: effModality,
    });

    memoryTrace.use_relations = relationsEnabled;
    memoryTrace.relation_mode = effRelationMode;
    memoryTrace.available = brainProp.available;
    memoryTrace.reason = brainProp.reason || (brainProp.available ? "evaluated" : "abstained");
    memoryTrace.version = brainProp.version;
    memoryTrace.excluded = brainProp.excluded || 0;
    memoryTrace.disputed_patches = brainProp.disputedPatches || 0;
    memoryTrace.donors = brainProp.matchedDonors || [];

    if (brainProp.available) {
      const brainDecisions = evaluatePreGeometryGraph({
        sceneGraph: arm2SceneGraph,
        brainProposal: brainProp,
        modality: effModality,
        hasCheckpoints,
        useLibrary: brainOpts.useLibrary,
        library: brainOpts.library,
      });
      const brainOnlyDecisions = {
        ...brainDecisions,
        accepted_support_detachments: [],
        accepted_bridges: brainDecisions.accepted_bridges.filter((b) => b.brain_backed),
        accepted_attachments: brainDecisions.accepted_attachments.filter((a) => a.brain_backed),
        accepted_trims: brainDecisions.accepted_trims.filter((t) => t.brain_backed),
      };
      // Pass EXACT active `arm1Decomp.parts` ID map (NEVER stale preDecomp!)
      const partByIdArm1 = new Map(arm1Decomp.parts.map((p) => [p.id, p]));
      const arm2Applied = applyStructuralDecisions(mask, fgGrid, scores2, openings, brainOnlyDecisions, partByIdArm1);

      // Additionally check tight relational neighborhood trim/rescue ONLY on verified low-confidence perimeter fringes
      // (strictly gated by non-support, pixel edge contrast, AND multi-view rigidity on video!)
      let nextMask = arm2Applied.mask;
      let brainEdits = [...arm2Applied.appliedEdits];
      let bAdded = arm2Applied.addedPx;
      let bRemoved = arm2Applied.removedPx;

      if (bAdded === 0 && bRemoved === 0) {
        const { patchAddScore, patchTrimScore, conflictMask } = brainProp;
        // Conservative perimeter trim (e.g. adjacent cat fur clinging to bottle in 105658) — NEVER removes high-confidence core!
        const trimCand = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
          if (!fgPatchMask[i] || i === primaryIdx || conflictMask[i]) continue;
          if (fgGrid[i] < 0.56 && patchTrimScore[i] >= 0.20) trimCand[i] = 1;
        }
        const trimSeen = new Uint8Array(n);
        const trimmedClusters = [];
        for (let i = 0; i < n; i++) {
          if (!trimCand[i] || trimSeen[i]) continue;
          const comp = [i]; trimSeen[i] = 1;
          let touchesOut = false, sSum = 0;
          for (let k = 0; k < comp.length; k++) {
            const cur = comp[k]; sSum += patchTrimScore[cur];
            const cx = cur % w, cy = (cur / w) | 0;
            for (const nb of [cx > 0 ? cur - 1 : -1, cx + 1 < w ? cur + 1 : -1, cy > 0 ? cur - w : -1, cy + 1 < h ? cur + w : -1]) {
              if (nb < 0) continue;
              if (!fgPatchMask[nb]) touchesOut = true;
              else if (trimCand[nb] && !trimSeen[nb]) { trimSeen[nb] = 1; comp.push(nb); }
            }
          }
          if (touchesOut && comp.length >= 2 && comp.length <= Math.max(6, fgPatchCount * 0.35)) {
            const ckEv = isVideo && hasCheckpoints && ckGrids.length ? verifyComponentInCheckpoints(f, w, h, comp, coreShift, bgShiftMean, ckGrids) : null;
            // Strict unknown != verified: on video without verified non-coherence, do NOT trim!
            const videoOkToTrim = !isVideo || (Boolean(ckEv) && !ckEv.coheres_with_core);
            if (videoOkToTrim) {
              trimmedClusters.push({ comp, meanTrim: sSum / comp.length });
            }
          }
        }
        // Conservative adjacent rescue (strictly non-support, strong edge contrast, AND multi-view coherent on video!)
        const addCand = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
          if (fgPatchMask[i] || neighborPatchMask[i] || supportMask[i] || isRim[i] || conflictMask[i]) continue;
          if (patchAddScore[i] >= 0.20 && fgGrid[i] >= 0.28) addCand[i] = 1;
        }
        const addSeen = new Uint8Array(n);
        const rescuedClusters = [];
        for (let i = 0; i < n; i++) {
          if (!addCand[i] || addSeen[i]) continue;
          const comp = [i]; addSeen[i] = 1;
          let touchesMask = false, zTouchSum = 0, zTouchN = 0, zCompSum = 0, sSum = 0;
          for (let k = 0; k < comp.length; k++) {
            const cur = comp[k]; sSum += patchAddScore[cur];
            if (zGrid) zCompSum += zGrid[cur];
            const cx = cur % w, cy = (cur / w) | 0;
            for (const nb of [cx > 0 ? cur - 1 : -1, cx + 1 < w ? cur + 1 : -1, cy > 0 ? cur - w : -1, cy + 1 < h ? cur + w : -1]) {
              if (nb < 0) continue;
              if (fgPatchMask[nb]) { touchesMask = true; if (zGrid) { zTouchSum += zGrid[nb]; zTouchN++; } }
              else if (addCand[nb] && !addSeen[nb]) { addSeen[nb] = 1; comp.push(nb); }
            }
          }
          const zJump = zGrid && zTouchN > 0 ? Math.abs(zCompSum / comp.length - zTouchSum / zTouchN) : 0;
          const meanAddScore = sSum / comp.length;
          // Reject tiny 2-3 patch boundary jitter smears (e.g. fresh-chair +160px / fresh-cereal_box +177px);
          // require a genuinely substantial coherent cluster (>= 5 patches, or >= 4 with strong relational margin)!
          const minRescuedPatches = isVideo ? 5 : 4;
          if (
            touchesMask &&
            comp.length >= minRescuedPatches &&
            comp.length <= Math.max(8, fgPatchCount * 0.40) &&
            zJump <= 0.13 &&
            meanAddScore >= 0.23
          ) {
            const edgeC = measureOuterEdgeContrast(rgb, W, H, comp, w, h);
            const ckEv = isVideo && hasCheckpoints && ckGrids.length ? verifyComponentInCheckpoints(f, w, h, comp, coreShift, bgShiftMean, ckGrids) : null;
            // Strict unknown != verified: on video without verified rigid checkpoint support, abstain!
            const videoVerified = !isVideo || (Boolean(ckEv) && ckEv.persists && ckEv.coheres_with_core && !ckEv.tracks_background);
            if (edgeC >= 0.12 && videoVerified) {
              rescuedClusters.push({ comp, meanAdd: meanAddScore, zJump });
            }
          }
        }

        if (trimmedClusters.length || rescuedClusters.length) {
          const modScores = new Float32Array(scores2);
          const modFg = new Float32Array(fgGrid);
          for (const rc of rescuedClusters) {
            for (const idx of rc.comp) {
              modFg[idx] = clamp(modFg[idx] + Math.min(0.40, 0.22 + 0.60 * rc.meanAdd), 0.56, 0.90);
              modScores[2 * idx] = 1 - modFg[idx];
              modScores[2 * idx + 1] = modFg[idx];
            }
          }
          for (const tc of trimmedClusters) {
            for (const idx of tc.comp) {
              modFg[idx] = clamp(modFg[idx] - Math.min(0.40, 0.22 + 0.60 * tc.meanTrim), 0.08, 0.40);
              modScores[2 * idx] = 1 - modFg[idx];
              modScores[2 * idx + 1] = modFg[idx];
            }
          }
          const bMod = boundary({ width: w, height: h, roles: ["background", "subject"], scores: modScores }, frame, dpt, anchorPx, { maskOnly: true });
          if (bMod.mask[anchorIdx] && bMod.ratio >= 0.008 && bMod.ratio <= 0.88) {
            const carvedMod = carveOpenings(bMod.mask, rgb, W, H, modFg, w, h, fullDep, brainOpts);
            const ancMod = keepAnchoredComponent(carvedMod.mask, W, H, anchorIdx);
            const candMask = ancMod && ancMod.area >= 50 ? ancMod.mask : carvedMod.mask;
            let fgBefore = 0, aPx = 0, rPx = 0, nArea = 0;
            for (let i = 0; i < W * H; i++) {
              if (mask[i]) fgBefore++;
              if (candMask[i]) nArea++;
              if (!mask[i] && candMask[i]) aPx++;
              if (mask[i] && !candMask[i]) rPx++;
            }
            const ccBefore = countSubstantialComponents(mask, W, H);
            const ccAfter = countSubstantialComponents(candMask, W, H);
            if (aPx + rPx >= 25 && nArea >= fgBefore * 0.60 && nArea <= fgBefore * 1.75 && ccAfter <= Math.max(1, ccBefore)) {
              nextMask = candMask;
              fgGrid.set(modFg);
              openings = carvedMod.openings;
              bAdded = aPx;
              bRemoved = rPx;
              if (rescuedClusters.length) {
                brainEdits.push({
                  action: "include_verified_component_region",
                  regions: rescuedClusters.length,
                  patches: rescuedClusters.reduce((s, r) => s + r.comp.length, 0),
                  added_px: aPx,
                  donor_sources: memoryTrace.donors.map((d) => d.source),
                });
              }
              if (trimmedClusters.length) {
                brainEdits.push({
                  action: "trim_verified_background_fringe",
                  regions: trimmedClusters.length,
                  patches: trimmedClusters.reduce((s, r) => s + r.comp.length, 0),
                  removed_px: rPx,
                  donor_sources: memoryTrace.donors.map((d) => d.source),
                });
              }
            }
          }
        }
      } else {
        fgGrid.set(arm2Applied.fgGrid);
        openings = arm2Applied.openings;
      }

      mask = nextMask;
      // Exact pixel-wise net deltas comparing arm1MaskSnapshot -> final mask (zero inconsistent area traces!)
      let exactAdd = 0, exactRem = 0;
      for (let i = 0; i < W * H; i++) {
        if (!arm1MaskSnapshot[i] && mask[i]) exactAdd++;
        else if (arm1MaskSnapshot[i] && !mask[i]) exactRem++;
      }
      memoryTrace.added_px = exactAdd;
      memoryTrace.removed_px = exactRem;
      memoryTrace.net_area_delta = exactAdd - exactRem;
      memoryTrace.geometry_edits = brainEdits;
      const retainedArm2Bridges = brainOnlyDecisions.accepted_bridges.filter((b) => arm2Applied.retainedBridgeIds.has(b.candidate_id));
      const retainedArm2Atts = brainOnlyDecisions.accepted_attachments.filter((a) => arm2Applied.retainedAttachIds.has(a.candidate_id));
      const retainedArm2Trims = brainOnlyDecisions.accepted_trims.filter((t) => arm2Applied.retainedTrimPartIds.has(t.part_id));
      const droppedArm2 = [
        ...brainOnlyDecisions.accepted_bridges
          .filter((b) => !arm2Applied.retainedBridgeIds.has(b.candidate_id))
          .map((b) => ({ kind: "coaxial_bridge", candidate_id: b.candidate_id, reason: "bridge_not_retained_in_final_mask" })),
        ...brainOnlyDecisions.accepted_attachments
          .filter((a) => !arm2Applied.retainedAttachIds.has(a.candidate_id))
          .map((a) => ({ kind: "adjacent_panel_attachment", candidate_id: a.candidate_id, reason: "attachment_not_retained_in_final_mask" })),
        ...brainOnlyDecisions.accepted_trims
          .filter((t) => !arm2Applied.retainedTrimPartIds.has(t.part_id))
          .map((t) => ({ kind: "trim_distractor", part_id: t.part_id, reason: "trim_not_applied_to_final_mask" })),
      ];
      finalDecisions = {
        ...libDecisionsArm1,
        motifs_applied: [...new Set([...(libDecisionsArm1.motifs_applied || []), ...(brainDecisions.motifs_applied || [])])],
        accepted_bridges: [...libDecisionsArm1.accepted_bridges, ...retainedArm2Bridges],
        accepted_attachments: [...libDecisionsArm1.accepted_attachments, ...retainedArm2Atts],
        accepted_trims: [...libDecisionsArm1.accepted_trims, ...retainedArm2Trims],
        rejected_hypotheses: [...libDecisionsArm1.rejected_hypotheses, ...brainDecisions.rejected_hypotheses, ...droppedArm2],
        unexplained_gaps: brainDecisions.unexplained_gaps,
        alternatives: [...libDecisionsArm1.alternatives, ...brainDecisions.alternatives],
      };
    }
  }

  const upstreamBrainChanged = Boolean(
    brain?.partMemory &&
      (candidateSelection.selected_by_brain ||
        preLockPromotedBasins.length > 0 ||
        (candidateSelection.suppressed_region_ids?.length > 0 && preLockRegionScores?.available)),
  );
  memoryTrace.pre_lock = {
    candidate_regions: candidateRegions.length,
    selected_region_id: candidateSelection.selected_region_id,
    selected_by_brain: Boolean(candidateSelection.selected_by_brain),
    suppressed_region_ids: candidateSelection.suppressed_region_ids || [],
    competing_candidates: candidateSelection.competing_candidates || [],
    promoted_partner_basins: preLockPromotedBasins,
    pre_lock_donors: preLockDonors,
    upstream_brain_changed: upstreamBrainChanged,
  };

  // Preserve exact byte-equivalent unassisted Arm 1 fallback whenever upstream pre-lock Brain changed anything!
  const finalUnassisted =
    upstreamBrainChanged && brain?.partMemory
      ? understandView({
          frame,
          field,
          modality,
          checkpoints,
          brain: null,
          scope: null,
          useLibrary,
          useRelations,
          relationMode,
          disableSupportDetachment,
          library,
          origin,
          print,
          crop,
          manualPoint,
          priorComponents,
        }).unassisted
      : unassistedBundle;

  const finalMaskHash = digest(mask);
  memoryTrace.mask_hash_before = finalUnassisted.maskHash;
  memoryTrace.mask_hash_after = finalMaskHash;
  memoryTrace.mask_changed = finalMaskHash !== finalUnassisted.maskHash;
  if (upstreamBrainChanged && finalUnassisted?.mask) {
    let uAdd = 0, uRem = 0;
    for (let i = 0; i < W * H; i++) {
      if (!finalUnassisted.mask[i] && mask[i]) uAdd++;
      else if (finalUnassisted.mask[i] && !mask[i]) uRem++;
    }
    memoryTrace.added_px = uAdd;
    memoryTrace.removed_px = uRem;
    memoryTrace.net_area_delta = uAdd - uRem;
    if (!memoryTrace.available && (preLockDonors.length > 0 || preLockRegionScores?.available)) {
      memoryTrace.available = true;
      memoryTrace.reason = "upstream_pre_lock_brain_guided";
      if (!memoryTrace.donors.length && preLockDonors.length) memoryTrace.donors = preLockDonors;
    }
  }

  // Refresh final patch masks
  fgPatchMask.fill(0);
  bgPatchMask.fill(0);
  for (let py = 0; py < h; py++) {
    const iy = Math.min(H - 1, Math.floor(((py + 0.5) * H) / h));
    for (let px = 0; px < w; px++) {
      const ix = Math.min(W - 1, Math.floor(((px + 0.5) * W) / w));
      const idx = py * w + px;
      if (mask[iy * W + ix]) fgPatchMask[idx] = 1;
      else if (fgGrid[idx] < 0.36 && !neighborPatchMask[idx]) bgPatchMask[idx] = 1;
    }
  }

  // =========================================================================
  // STAGE 3: FINAL COMPONENT GRAPH + JOINT RELATIONAL ROLE RECOGNITION
  // =========================================================================
  // If Arm 2 didn't change the mask, clone arm1Decomp parts cleanly so unassistedBundle stays immutable!
  const decomp = memoryTrace.mask_changed
    ? decomposeParts(mask, f, zGrid, deriv, patchLab, fullDep, rgb, W, H, w, h, primaryIdx, fgGrid)
    : {
        ...arm1Decomp,
        parts: arm1Decomp.parts.map((p) => ({ ...p })),
      };
  if (memoryTrace.mask_changed) attachPartCheckpointStatus(decomp.parts);

  let roleRecognition = {
    enabled: !!(brain?.partMemory && scope && origin && print),
    available: false,
    reason: brain?.partMemory && scope ? "not_queried" : "empty_brain_arm",
    excluded: 0,
    matchedDonors: [],
  };
  if (brain?.partMemory && scope && origin && print) {
    const rr = brain.partMemory.recognizePartRoles(scope, {
      origin,
      rgb: frame.rgbHash,
      print,
      crop,
      width: w,
      height: h,
      vectors,
      fgMaskGrid: fgPatchMask,
      bgMaskGrid: bgPatchMask,
      parts: decomp.parts.map((p) => ({
        id: p.id,
        patchIndices: p.patchIndices,
        relX: p.relX,
        relY: p.relY,
        relArea: p.area_frac,
      })),
      observedRelations: decomp.contacts_2d,
      useRelations: relationsEnabled,
      relationMode: effRelationMode,
    });
    roleRecognition = {
      enabled: true,
      available: rr.available,
      reason: rr.reason || (rr.available ? "matched" : "abstained"),
      version: rr.version,
      excluded: rr.excluded,
      matchedDonors: rr.matchedDonors,
    };
    const predById = new Map(rr.partPredictions.map((p) => [p.id, p]));
    for (const part of decomp.parts) {
      const pr = predById.get(part.id);
      if (pr) {
        part.role = pr.role;
        part.role_status = pr.status;
        part.abstain_reason = pr.abstain_reason;
        part.role_score = pr.score;
        part.role_raw_cos = pr.raw_cos;
        part.role_margin = pr.margin;
        part.donor_source = pr.donor_source;
        part.relational_support = pr.relational_support;
        part.top_hypotheses = pr.top_hypotheses;
      }
    }
  }

  const arm1BridgeCands = new Set(libDecisionsArm1.accepted_bridges.map((b) => b.candidate_id));
  const finalDecisionsBound = {
    ...finalDecisions,
    accepted_bridges: bindCoaxialBridgeEndpointsByPixels(
      finalDecisions.accepted_bridges,
      (br) => (arm1BridgeCands.has(br.candidate_id) ? preDecomp.ids : arm1Decomp.ids),
      decomp,
      candById,
      W,
      H,
      w,
      h,
      (br) => (arm1BridgeCands.has(br.candidate_id) ? preArm1MaskSnapshot : arm1MaskSnapshot),
    ),
  };

  const finalBuilt = buildUnderstandingObject({
    maskBuf: mask,
    maskHashStr: finalMaskHash,
    dcp: decomp,
    opList: openings,
    decs: finalDecisionsBound,
    memTrace: memoryTrace,
    roleRec: roleRecognition,
  });
  finalBuilt.understanding.pre_lock_candidates = {
    count: candidateRegions.length,
    selected_region_id: candidateSelection.selected_region_id,
    selected_by_brain: Boolean(candidateSelection.selected_by_brain),
    suppressed_region_ids: candidateSelection.suppressed_region_ids || [],
    competing_candidates: candidateSelection.competing_candidates || [],
    promoted_partner_basins: preLockPromotedBasins,
  };
  finalBuilt.understanding.subject.unassisted_mask_sha256 = finalUnassisted.maskHash;
  finalBuilt.understanding.layout_proposal = synthesizeLayoutProposal({
    sceneGraph: { coreParts: decomp.parts },
    decisions: finalDecisionsBound,
    spanMm: 100,
    depthWidthRatio: 0.55,
  });
  const reconciledSubjectIntent = reconcileSubjectIntent({
    finalCompetingDecisions: finalDecisionsBound,
    candidateSelection,
    coreParts: decomp.parts,
    manualPoint,
  });
  finalBuilt.understanding.subject.subject_intent_needed = reconciledSubjectIntent.needed;
  finalBuilt.understanding.component_plan = buildComponentRelationshipPlan({
    modality: effModality,
    sourceDigest: frame?.rgbHash || null,
    spanMm: 100,
    depthWidthRatio: 0.55,
    subjectBboxPx: finalBuilt.understanding.subject?.bbox_px || null,
    coreParts: decomp.parts,
    observedRelations: finalBuilt.understanding.contacts_2d || [],
    supportDecisions: { accepted: finalBuilt.understanding.support_surfaces || [] },
    openingDecisions: { accepted: openings || [] },
    competingDecisions: finalDecisionsBound,
    candidateSelection,
    graphDecisions: finalDecisionsBound,
    layoutProposal: finalBuilt.understanding.layout_proposal,
    userOverrides: manualPoint ? { manual_point: manualPoint } : null,
    libraryDigest: finalDecisionsBound?.library_digest || null,
    brainVersion: memoryTrace?.version ?? null,
  });
  const componentProtos = memoryTrace.mask_changed ? buildProtosFromDecomp(decomp) : arm1ComponentProtos;

  return {
    mask,
    unassistedMask: finalUnassisted.mask,
    unassistedMaskHash: finalUnassisted.maskHash,
    unassisted: finalUnassisted,
    maskHash: finalMaskHash,
    ratio: finalBuilt.maskPx / (W * H),
    seed: primarySeed,
    partIds: decomp.ids,
    componentProtos,
    assignment: { ids: decomp.ids, groups: decomp.groupsForSplit, touch: decomp.touchForSplit },
    understanding: finalBuilt.understanding,
  };
}

// =========================================================================
// COMPONENT-RELATIONAL NATIVE `[layout]` BLUEPRINT EMISSION (FROM BRAIN IR)
// =========================================================================
// Emits a real constrained native `[layout]` + `[[constraints]]` blueprint
// directly from the versioned Brain Component-Relationship Plan IR (`on=ground`,
// `on=<parent>.top`, hollow `rz` rings for openings, `grounded`/`clear` constraints).
export function buildBlueprintToml({ name = "Component-Graph First Draft", understanding, depthWidthRatio = 0.55 }) {
  const plan =
    understanding?.component_plan ||
    (understanding?.parts?.length
      ? buildComponentRelationshipPlan({
          modality: understanding?.modality || "photo",
          spanMm: 100,
          depthWidthRatio,
          subjectBboxPx: understanding?.subject?.bbox_px || null,
          coreParts: understanding.parts,
          observedRelations: understanding.contacts_2d || [],
          supportDecisions: { accepted: understanding.support_surfaces || [] },
          openingDecisions: { accepted: understanding.openings || [] },
          graphDecisions: understanding.pre_geometry_decisions || null,
          layoutProposal: understanding.layout_proposal || null,
        })
      : null);
  if (!plan?.entities?.length) return null;
  const rendered = renderBrainPlanBlueprintToml(plan, { name });
  return rendered?.toml || null;
}
