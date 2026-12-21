// Automatic component-conditioned photo & video capture (v4):
//   - Brain-first 3-way ablation support: useLibrary (false/true) + optional private brain memory
//   - Complete byte-equivalent unassisted fallback bundle (GLB, mask, parts, blueprint, evidence)
//     keeping rejected assisted attempts cleanly separate in `rejected_attempt.json`
//   - Strict `unknown != verified` motion safety check (absent `subject_check` is never verified!)
//   - Immutable generation directories + serialized revalidation + atomic accepted pointer
//     (never destroys prior output on rename failure or concurrent withdrawal/forget)
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { photoPrint } from "@bluedraft/brain/photo-print.mjs";
import { cropPrint } from "@bluedraft/brain/component-crop.mjs";
import { sharp } from "./structure.mjs";
import { digest } from "./component-depth.mjs";
import { splitSurface } from "./component-groups.mjs";
import { runCapture } from "./reconstruct.mjs";
import {
  privateOrbit,
  extractFirstFrame as firstFrame,
  clipDigest,
  fingerprint,
  readFrame,
  saveOutline,
  runCheckedOutlines,
} from "./brain-frame.mjs";
import { understandView, buildBlueprintToml } from "./brain-understand.mjs";

const exec = promisify(execFile);
const commitQueues = new Map();
// Process-wide map tracking active async FS target locks so sync real-FS commit paths
// NEVER spin Atomics.wait against an async coroutine in the same Node process (eliminating S2 deadlock!).
const activeAsyncTargetLocks = new Map();

// Canonicalize target path via parent realpath so symlinked parents (/tmp vs /private/tmp)
// ALWAYS share one authoritative commit queue and filesystem lock key!
function canonicalTargetPath(p) {
  const abs = path.resolve(p);
  const parent = path.dirname(abs);
  const base = path.basename(abs);
  try {
    return path.join(fsSync.realpathSync(parent), base);
  } catch {
    return abs;
  }
}

function problem(kind, detail = null) {
  const err = new Error(detail ? `${kind}: ${JSON.stringify(detail)}` : kind);
  err.captureProblem = kind;
  err.detail = detail;
  return err;
}

// Serialize concurrent publish/revocation critical sections on the same target or lock key.
export function withCommitLock(lockKey, fn) {
  const key = String(lockKey);
  const prev = commitQueues.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  const done = () => {
    if (commitQueues.get(key) === cleanup) commitQueues.delete(key);
  };
  const cleanup = next.then(done, done);
  commitQueues.set(key, cleanup);
  return next;
}

async function loadPhotoFrame(file) {
  const bytes = await fs.readFile(file);
  const im = sharp(bytes);
  const oriented = im.rotate().removeAlpha().toColourspace("srgb");
  const { data: rgb, info } = await oriented.clone().raw().toBuffer({ resolveWithObject: true });
  const pngBytes = await oriented.clone().png({ compressionLevel: 1 }).toBuffer();
  const small = await oriented.clone().resize(96, 96, { fit: "fill" }).raw().toBuffer();
  return {
    width: info.width,
    height: info.height,
    rgb,
    bytes: pngBytes,
    origin: digest(bytes),
    source: digest(pngBytes),
    rgbHash: digest(rgb),
    print: photoPrint(small, info.width, info.height),
    crop: cropPrint(small),
  };
}

function interiorSeedOf(mask, w, h) {
  let sx = 0, sy = 0, cnt = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (mask[row + x]) { sx += x; sy += y; cnt++; }
    }
  }
  if (cnt < 25) return null;
  const cx = Math.round(sx / cnt), cy = Math.round(sy / cnt);
  if (mask[cy * w + cx]) return [(cx + 0.5) / w, (cy + 0.5) / h];
  let bestD = Infinity, bx = cx, by = cy;
  for (let y = 0; y < h; y += 2) {
    const row = y * w;
    for (let x = 0; x < w; x += 2) {
      if (!mask[row + x]) continue;
      const d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (d < bestD) { bestD = d; bx = x; by = y; }
    }
  }
  return [(bx + 0.5) / w, (by + 0.5) / h];
}

function countSubstantialMaskCC(mask, w, h, minFrac = 0.015) {
  const N = w * h;
  let tot = 0;
  for (let i = 0; i < N; i++) if (mask[i]) tot++;
  if (tot < 40) return 0;
  const minArea = Math.max(25, Math.floor(tot * minFrac));
  const seen = new Uint8Array(N);
  const q = new Int32Array(N);
  let cc = 0;
  for (let i = 0; i < N; i++) {
    if (!mask[i] || seen[i]) continue;
    let hd = 0, tl = 0;
    q[tl++] = i; seen[i] = 1;
    while (hd < tl) {
      const cur = q[hd++];
      const x = cur % w, y = (cur / w) | 0;
      if (x > 0 && mask[cur - 1] && !seen[cur - 1]) { seen[cur - 1] = 1; q[tl++] = cur - 1; }
      if (x + 1 < w && mask[cur + 1] && !seen[cur + 1]) { seen[cur + 1] = 1; q[tl++] = cur + 1; }
      if (y > 0 && mask[cur - w] && !seen[cur - w]) { seen[cur - w] = 1; q[tl++] = cur - w; }
      if (y + 1 < h && mask[cur + w] && !seen[cur + w]) { seen[cur + w] = 1; q[tl++] = cur + w; }
    }
    if (tl >= minArea) cc++;
  }
  return cc;
}

// Fast binary GLB spatially-welded substantial connected-component check.
// Welds vertices sharing quantized 3D position (1e-4) so UV/normal seams never count as splits.
function countGlbSubstantialComponents(glbBytes) {
  try {
    if (!glbBytes || glbBytes.length < 40 || glbBytes.toString("ascii", 0, 4) !== "glTF") return null;
    const jsonLen = glbBytes.readUInt32LE(12);
    const doc = JSON.parse(glbBytes.toString("utf8", 20, 20 + jsonLen));
    const bin = glbBytes.subarray(20 + jsonLen + 8);
    const prim = doc.meshes?.[0]?.primitives?.[0];
    if (!prim || prim.indices == null || prim.attributes?.POSITION == null) return null;
    const posAcc = doc.accessors[prim.attributes.POSITION];
    const idxAcc = doc.accessors[prim.indices];
    const pv = doc.bufferViews[posAcc.bufferView];
    const pStart = (pv.byteOffset || 0) + (posAcc.byteOffset || 0);
    const pos = new Float32Array(bin.buffer, bin.byteOffset + pStart, posAcc.count * 3);
    const iv = doc.bufferViews[idxAcc.bufferView];
    const iStart = (iv.byteOffset || 0) + (idxAcc.byteOffset || 0);
    const IdxT = idxAcc.componentType === 5123 ? Uint16Array : Uint32Array;
    const idx = new IdxT(bin.buffer, bin.byteOffset + iStart, idxAcc.count);

    const posMap = new Map();
    const weld = new Int32Array(posAcc.count);
    let uniqueN = 0;
    for (let i = 0; i < posAcc.count; i++) {
      const k = `${Math.round(pos[3 * i] * 1e4)},${Math.round(pos[3 * i + 1] * 1e4)},${Math.round(pos[3 * i + 2] * 1e4)}`;
      let wid = posMap.get(k);
      if (wid === undefined) { wid = uniqueN++; posMap.set(k, wid); }
      weld[i] = wid;
    }

    const parent = new Int32Array(uniqueN);
    const sz = new Int32Array(uniqueN);
    for (let i = 0; i < uniqueN; i++) { parent[i] = i; sz[i] = 1; }
    const find = (x) => {
      while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
      return x;
    };
    const unite = (a, b) => {
      let ra = find(a), rb = find(b);
      if (ra === rb) return;
      if (sz[ra] < sz[rb]) { const t = ra; ra = rb; rb = t; }
      parent[rb] = ra;
      sz[ra] += sz[rb];
    };
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const a = weld[idx[t]], b = weld[idx[t + 1]], c = weld[idx[t + 2]];
      unite(a, b);
      unite(b, c);
    }
    const compFaces = new Map();
    const totalFaces = Math.floor(idx.length / 3);
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const r = find(weld[idx[t]]);
      compFaces.set(r, (compFaces.get(r) || 0) + 1);
    }
    let substantial = 0;
    const thresh = Math.max(20, Math.floor(totalFaces * 0.02));
    for (const fCnt of compFaces.values()) if (fCnt >= thresh) substantial++;
    return { total_components: compFaces.size, substantial_components: substantial, faces: totalFaces };
  } catch {
    return null;
  }
}

// Motion/rigidity post-check on optic77 video.json's `object.subject_check` diagnostic.
// STRICT allowlist + physical-domain `unknown != verified`:
//   - Rejects `"weak_evidence"`, `"rejected"`, `"inconsistent"`, `"unknown"`, `action === "reject"`,
//     `insufficient_subject_tracks`, and `subject_motion_vs_camera`.
//   - Requires integer `fg_tracks_tested >= 8`, non-negative finite parallax & rot_err,
//     finite `check_iou` in `[0, 1]` in BOTH `orbit` and `uncertain`, and non-negative `fg_ray_diam_ratio`.
export function evaluateMotionSafety(videoJson) {
  const obj = videoJson?.object;
  if (!obj || typeof obj !== "object") {
    return { safe: false, status: "rejected", reason: "object_video", metrics: {} };
  }
  const sc = obj.subject_check;
  if (!sc || typeof sc !== "object") {
    return { safe: false, status: "unknown", reason: "subject_check_missing_unknown", metrics: {} };
  }
  if (sc.findings !== undefined && sc.findings !== null && !Array.isArray(sc.findings)) {
    return { safe: false, status: "unknown", reason: "subject_check_findings_malformed_unknown", metrics: {} };
  }
  const findings = Array.isArray(sc.findings) ? sc.findings : [];
  const m = sc.metrics && typeof sc.metrics === "object" ? sc.metrics : null;
  if (!m || Object.keys(m).length === 0) {
    return { safe: false, status: "unknown", reason: "subject_check_metrics_missing_unknown", metrics: {} };
  }

  // 1. Explicit rejection signals & strict allowlist on `sc.action`
  if (findings.includes("subject_motion_vs_camera")) {
    return { safe: false, status: "rejected", reason: "relative_motion", metrics: m };
  }
  if (sc.action !== undefined && sc.action !== null) {
    if (typeof sc.action !== "string") {
      return { safe: false, status: "unknown", reason: "subject_check_action_malformed_unknown", metrics: m };
    }
    const act = sc.action.toLowerCase();
    if (act === "reject") {
      return { safe: false, status: "rejected", reason: "subject_check_action_rejected", metrics: m };
    }
    if (act !== "none" && act !== "remark") {
      return { safe: false, status: "unknown", reason: `subject_check_action_${act}_unknown`, metrics: m };
    }
  }

  // 2. Strict allowlist on `obj.mode` and `sc.status` (catches missing, null, non-string, `"weak_evidence"`, `"rejected"`, etc.!)
  const validTurntable = obj.mode === "turntable" && obj.axis_fit !== false;
  if (obj.mode !== "orbit" && obj.mode !== "uncertain" && !validTurntable) {
    return { safe: false, status: "unknown", reason: "subject_mode_unverified_unknown", vetoes: ["mode_unverified"], metrics: m };
  }
  if (typeof sc.status !== "string" || !sc.status.trim()) {
    return { safe: false, status: "unknown", reason: "subject_check_status_missing_or_malformed_unknown", vetoes: ["status_malformed"], metrics: m };
  }
  const st = sc.status.trim().toLowerCase();
  if (st === "rejected" || st === "inconsistent") {
    return { safe: false, status: "rejected", reason: `subject_check_status_${st}`, vetoes: [`status_${st}`], metrics: m };
  }
  if (st === "weak_evidence") {
    return { safe: false, status: "unknown", reason: "subject_check_weak_evidence_unknown", vetoes: ["weak_evidence"], metrics: m };
  }
  if (st !== "consistent" && st !== "warn") {
    return { safe: false, status: "unknown", reason: `subject_check_status_${st}_unknown`, vetoes: [`status_${st}`], metrics: m };
  }
  if (findings.includes("insufficient_subject_tracks")) {
    return { safe: false, status: "unknown", reason: "insufficient_subject_tracks_unknown", vetoes: ["insufficient_subject_tracks"], metrics: m };
  }

  // 3. Validate physical domains of ALL required witness metrics BEFORE threshold checks!
  //    Also reject conflicting duplicate `check_iou` between top-level `obj.check_iou` and `metrics.check_iou`.
  const tracksValid = Number.isInteger(m.fg_tracks_tested) && m.fg_tracks_tested >= 0;
  const parallaxValid = Number.isFinite(m.fg_median_parallax_deg) && m.fg_median_parallax_deg >= 0 && m.fg_median_parallax_deg <= 180;
  const rotErrValid = Number.isFinite(m.fg_vs_bg_rot_err_px) && m.fg_vs_bg_rot_err_px >= 0;
  const hasTopIou = obj.check_iou !== undefined && obj.check_iou !== null;
  const hasMetricIou = m.check_iou !== undefined && m.check_iou !== null;
  if (hasTopIou && hasMetricIou) {
    if (!Number.isFinite(obj.check_iou) || !Number.isFinite(m.check_iou) || Math.abs(obj.check_iou - m.check_iou) > 0.05) {
      return { safe: false, status: "rejected", reason: "conflicting_check_iou", vetoes: ["conflicting_check_iou"], metrics: m };
    }
  }
  const rawCheckIou = hasTopIou && hasMetricIou ? Math.min(obj.check_iou, m.check_iou) : hasTopIou ? obj.check_iou : m.check_iou;
  const checkIouValid = Number.isFinite(rawCheckIou) && rawCheckIou >= 0 && rawCheckIou <= 1;
  const rayDiamValid = Number.isFinite(m.fg_ray_diam_ratio) && m.fg_ray_diam_ratio >= 0;

  if (!tracksValid || !parallaxValid || !rotErrValid || !checkIouValid || !rayDiamValid) {
    return { safe: false, status: "unknown", reason: "subject_check_evidence_incomplete_or_invalid_domain_unknown", vetoes: ["invalid_domain"], metrics: m };
  }
  if (m.fg_tracks_tested < 8) {
    return { safe: false, status: "unknown", reason: "subject_check_too_few_tracks_unknown", vetoes: ["too_few_tracks"], metrics: m };
  }
  const checkIou = rawCheckIou;

  // 4. Compute ALL vetoes BEFORE choosing return reason!
  //    Relative-motion / rigidity vetoes ALWAYS take precedence over `tap_off_surface`
  //    so a moving subject with a bad tap NEVER becomes eligible for retry/fallback.
  const vetoes = [];
  if (m.fg_ray_diam_ratio > 2.2) vetoes.push("relative_motion:fg_ray_diam_ratio");
  if (m.fg_vs_bg_rot_err_px > 120) vetoes.push("relative_motion:fg_vs_bg_rot_err_px");
  if (m.fg_median_parallax_deg < 1.0 && m.fg_vs_bg_rot_err_px > 60) vetoes.push("relative_motion:low_parallax_high_rot");
  if (obj.mode === "uncertain") {
    const tooFewTracks = m.fg_tracks_tested < 16;
    const unstableRot = m.fg_vs_bg_rot_err_px > 28 && checkIou < 0.45;
    const lowParAndUnstable =
      findings.includes("low_subject_parallax") &&
      findings.includes("unstable_outline") &&
      (checkIou < 0.55 || m.fg_vs_bg_rot_err_px > 20);
    if (tooFewTracks || unstableRot || lowParAndUnstable) vetoes.push("relative_motion:uncertain_rigidity");
  }
  if (m.fg_median_parallax_deg < 2.0 && m.fg_vs_bg_rot_err_px > 35 && checkIou < 0.40) {
    vetoes.push("relative_motion:near_zero_parallax_rot");
  }
  if (findings.includes("tap_off_surface")) vetoes.push("tap_off_surface");
  if (checkIou < 0.25) vetoes.push("unstable_outline_low_check_iou");
  if (m.fg_median_parallax_deg === 0 && findings.includes("unstable_outline")) vetoes.push("zero_parallax_unstable_outline");

  if (vetoes.some((v) => v.startsWith("relative_motion:"))) {
    return { safe: false, status: "rejected", reason: "relative_motion", vetoes, metrics: m };
  }
  if (vetoes.includes("zero_parallax_unstable_outline")) {
    return { safe: false, status: "rejected", reason: "zero_parallax_unstable_outline", vetoes, metrics: m };
  }
  if (vetoes.includes("unstable_outline_low_check_iou")) {
    return { safe: false, status: "rejected", reason: "unstable_outline_low_check_iou", vetoes, metrics: m };
  }
  if (vetoes.includes("tap_off_surface")) {
    return { safe: false, status: "rejected", reason: "tap_off_surface", vetoes, metrics: m };
  }
  return { safe: true, status: "verified", reason: "rigid_verified", vetoes: [], metrics: m };
}

function isPidDead(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e?.code === "ESRCH";
  }
}

async function readTargetLockOwner(lockDir, fsOps) {
  try {
    return JSON.parse(await fsOps.readFile(path.join(lockDir, "owner.json"), "utf8"));
  } catch {
    return null;
  }
}

async function isTargetLockProvablyDead(lockDir, fsOps) {
  const meta = await readTargetLockOwner(lockDir, fsOps);
  if (meta && Number.isInteger(meta.pid) && meta.pid > 0) {
    return { dead: isPidDead(meta.pid), token: meta.token || null };
  }
  // Orphan lockdir without owner.json (crash mid-acquire or legacy orphan dir):
  // wait 2s grace window before treating as abandoned so an active creator finishes writing owner.json.
  try {
    const statFn = fsOps.stat || fsOps.lstat;
    const st = await statFn(lockDir);
    if (st && Number.isFinite(st.mtimeMs)) {
      return { dead: Date.now() - st.mtimeMs > 2000, token: null };
    }
    return { dead: false, token: null };
  } catch {
    return { dead: false, token: null };
  }
}

async function releaseTargetLockAsync(lockDir, expectedToken, fsOps) {
  if (!lockDir || !expectedToken) return;
  try {
    const meta = await readTargetLockOwner(lockDir, fsOps);
    if (meta && meta.token === expectedToken) {
      const trash = `${lockDir}.rel-${expectedToken.slice(0, 8)}`;
      await fsOps.rename(lockDir, trash);
      await fsOps.rm(trash, { recursive: true, force: true }).catch(() => {});
    }
  } catch {}
}

async function tryReapDeadTargetLock(lockDir, fsOps) {
  const probe = await isTargetLockProvablyDead(lockDir, fsOps);
  if (!probe.dead) return false;
  const reapGuard = `${lockDir}.reaping`;
  const reapToken = randomBytes(12).toString("hex");
  try {
    await fsOps.mkdir(reapGuard);
    try {
      const tmpOwn = path.join(reapGuard, `.owner-${process.pid}-${reapToken.slice(0, 8)}.tmp`);
      await fsOps.writeFile(
        tmpOwn,
        JSON.stringify({ pid: process.pid, token: reapToken, createdAt: Date.now() }),
        "utf8",
      );
      await fsOps.rename(tmpOwn, path.join(reapGuard, "owner.json"));
    } catch {
      await fsOps.rm(reapGuard, { recursive: true, force: true }).catch(() => {});
      return false;
    }
  } catch (e) {
    if (e?.code === "EEXIST") {
      const gMeta = await readTargetLockOwner(reapGuard, fsOps);
      const validGuardPid = gMeta && Number.isInteger(gMeta.pid) && gMeta.pid > 0;
      const guardDead = validGuardPid
        ? isPidDead(gMeta.pid)
        : await (async () => {
            try {
              const statFn = fsOps.stat || fsOps.lstat;
              const st = await statFn(reapGuard);
              return Number.isFinite(st?.mtimeMs) && Date.now() - st.mtimeMs > 1500;
            } catch {
              return false;
            }
          })();
      if (guardDead) {
        try {
          const trash = `${reapGuard}.stale-${randomBytes(4).toString("hex")}`;
          await fsOps.rename(reapGuard, trash);
          await fsOps.rm(trash, { recursive: true, force: true }).catch(() => {});
        } catch {}
      }
    }
    return false;
  }
  try {
    const recheck = await isTargetLockProvablyDead(lockDir, fsOps);
    if (recheck.dead && recheck.token === probe.token) {
      await fsOps.rm(lockDir, { recursive: true, force: true });
      return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    await releaseTargetLockAsync(reapGuard, reapToken, fsOps);
  }
}

// Synchronous dead-lock & stale-`.reaping` reaper (shared by `runRealFsCommitCriticalSync` — closes Blocker S1!)
function readTargetLockOwnerSync(lockDir) {
  try {
    return JSON.parse(fsSync.readFileSync(path.join(lockDir, "owner.json"), "utf8"));
  } catch {
    return null;
  }
}

function isTargetLockProvablyDeadSync(lockDir) {
  const meta = readTargetLockOwnerSync(lockDir);
  if (meta && Number.isInteger(meta.pid) && meta.pid > 0) {
    return { dead: isPidDead(meta.pid), token: meta.token || null };
  }
  try {
    const st = fsSync.statSync(lockDir);
    return { dead: Date.now() - st.mtimeMs > 2000, token: null };
  } catch {
    return { dead: false, token: null };
  }
}

function releaseTargetLockSync(lockDir, expectedToken) {
  if (!lockDir || !expectedToken) return;
  try {
    const meta = readTargetLockOwnerSync(lockDir);
    if (meta && meta.token === expectedToken) {
      const trash = `${lockDir}.rel-${expectedToken.slice(0, 8)}`;
      fsSync.renameSync(lockDir, trash);
      fsSync.rmSync(trash, { recursive: true, force: true });
    }
  } catch {}
}

function writeTargetOwnerAtomicSync(lockDir, token) {
  const tmpOwn = path.join(lockDir, `.owner-${process.pid}-${token.slice(0, 8)}.tmp`);
  fsSync.writeFileSync(tmpOwn, JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }), "utf8");
  fsSync.renameSync(tmpOwn, path.join(lockDir, "owner.json"));
}

function tryReapDeadTargetLockSync(lockDir) {
  const probe = isTargetLockProvablyDeadSync(lockDir);
  if (!probe.dead) return false;
  const reapGuard = `${lockDir}.reaping`;
  const reapToken = randomBytes(12).toString("hex");
  try {
    fsSync.mkdirSync(reapGuard, { mode: 0o700 });
    try {
      writeTargetOwnerAtomicSync(reapGuard, reapToken);
    } catch {
      try { fsSync.rmSync(reapGuard, { recursive: true, force: true }); } catch {}
      return false;
    }
  } catch (e) {
    if (e?.code === "EEXIST") {
      const gMeta = readTargetLockOwnerSync(reapGuard);
      const validGuardPid = gMeta && Number.isInteger(gMeta.pid) && gMeta.pid > 0;
      const guardDead = validGuardPid
        ? isPidDead(gMeta.pid)
        : (() => { try { return Date.now() - fsSync.statSync(reapGuard).mtimeMs > 1500; } catch { return false; } })();
      if (guardDead) {
        try {
          const trash = `${reapGuard}.stale-${randomBytes(4).toString("hex")}`;
          fsSync.renameSync(reapGuard, trash);
          fsSync.rmSync(trash, { recursive: true, force: true });
        } catch {}
      }
    }
    return false;
  }
  try {
    const recheck = isTargetLockProvablyDeadSync(lockDir);
    if (recheck.dead && recheck.token === probe.token) {
      fsSync.rmSync(lockDir, { recursive: true, force: true });
      return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    releaseTargetLockSync(reapGuard, reapToken);
  }
}

// Owner-aware, live-owner-safe target commit lock with serialized stale recovery & ownership-checked release.
async function withFsTargetLock(lockDir, fsOps, fn, timeoutMs = 5000) {
  if (!lockDir) return fn();
  const lockKey = path.resolve(lockDir);
  const token = randomBytes(12).toString("hex");
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      await fsOps.mkdir(lockDir);
      try {
        const tmpOwner = path.join(lockDir, `.owner-${process.pid}-${token.slice(0, 8)}.tmp`);
        await fsOps.writeFile(
          tmpOwner,
          JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }),
          "utf8",
        );
        await fsOps.rename(tmpOwner, path.join(lockDir, "owner.json"));
      } catch (wErr) {
        await fsOps.rm(lockDir, { recursive: true, force: true }).catch(() => {});
        throw wErr;
      }
      break;
    } catch (e) {
      if (e?.code !== "EEXIST") throw e;
      if (await tryReapDeadTargetLock(lockDir, fsOps)) continue;
      if (Date.now() >= deadline) throw Error(`Timed out acquiring target commit lock: ${lockDir}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }
  activeAsyncTargetLocks.set(lockKey, token);
  try {
    return await fn();
  } finally {
    if (activeAsyncTargetLocks.get(lockKey) === token) activeAsyncTargetLocks.delete(lockKey);
    await releaseTargetLockAsync(lockDir, token, fsOps);
  }
}

// Recover any crash-interrupted legacy-directory migration strictly inside the target lock!
async function recoverMigrationJournalLocked(resolvedFinal, fsOps) {
  const parentDir = path.dirname(resolvedFinal);
  const baseName = path.basename(resolvedFinal);
  const journalFile = path.join(parentDir, `.bd-migration-${baseName}.json`);
  let rawJournal = null;
  try {
    rawJournal = await fsOps.readFile(journalFile, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return { recoveredMigration: false };
    throw e; // Propagate non-ENOENT I/O errors rather than silently ignoring them!
  }
  const journal = JSON.parse(rawJournal);
  const lstatStrict = async (p) => {
    try {
      return await fsOps.lstat(p);
    } catch (e) {
      if (e?.code === "ENOENT") return null;
      throw e;
    }
  };
  const curTarget = await lstatStrict(resolvedFinal);
  if (!curTarget && journal?.backup_dir) {
    const backupPath = path.join(parentDir, journal.backup_dir);
    const bakStat = await lstatStrict(backupPath);
    if (bakStat) {
      await fsOps.rename(backupPath, resolvedFinal);
      await fsOps.rm(journalFile, { force: true }).catch(() => {});
      return { recoveredMigration: true, restoredBackup: journal.backup_dir };
    }
  }
  // Target already exists (migration completed before crash) or backup already moved -> retire journal
  await fsOps.rm(journalFile, { force: true }).catch(() => {});
  return { recoveredMigration: false };
}

// Recover derived `.bd-accepted-<name>.json` pointer (and any crashed legacy migration!)
// strictly serialized through `withCommitLock(resolvedFinal)` + owner-aware target lock (closes Blocker S2!).
export async function recoverAcceptedPointer(finalDir, fsOps = fs) {
  const resolvedFinal = canonicalTargetPath(finalDir);
  const parentDir = path.dirname(resolvedFinal);
  const baseName = path.basename(resolvedFinal);
  const ptrFile = path.join(parentDir, `.bd-accepted-${baseName}.json`);
  const targetLockDir = path.join(parentDir, `.bd-lock-${baseName}`);

  return withCommitLock(resolvedFinal, () =>
    withFsTargetLock(targetLockDir, fsOps, async () => {
      const mig = await recoverMigrationJournalLocked(resolvedFinal, fsOps);
      const st = await fsOps.lstat(resolvedFinal);
      if (typeof st.isSymbolicLink !== "function" || !st.isSymbolicLink()) {
        return {
          recovered: Boolean(mig.recoveredMigration),
          restoredBackup: mig.restoredBackup || null,
          reason: mig.recoveredMigration ? "restored_legacy_backup" : "target_not_symlink",
          pointerFile: ptrFile,
        };
      }
      const genName = await fsOps.readlink(resolvedFinal);
      const genDir = path.resolve(parentDir, genName);
      let meta = null;
      try {
        meta = JSON.parse(await fsOps.readFile(path.join(genDir, ".bd-generation.json"), "utf8"));
      } catch {
        meta = { generation: genName, target: baseName };
      }
      const tmpPtr = path.join(parentDir, `.bd-ptr-recover-${baseName}-${Date.now()}-${randomBytes(4).toString("hex")}.json`);
      const payload = JSON.stringify(
        {
          schema: "bluedraft.accepted_pointer.v1",
          target: baseName,
          generation: meta.generation || genName,
          generation_dir: genName,
          previous_backup: meta.previous_backup || null,
          committed_utc: meta.created_utc || new Date().toISOString(),
          recovered_utc: new Date().toISOString(),
        },
        null,
        2,
      );
      try {
        await fsOps.writeFile(tmpPtr, payload, "utf8");
        await fsOps.rename(tmpPtr, ptrFile);
        return { recovered: true, generation: meta.generation || genName, generationDir: genDir, pointerFile: ptrFile };
      } catch (err) {
        await fsOps.rm(tmpPtr, { force: true }).catch(() => {});
        throw err;
      }
    }),
  );
}

// Synchronous zero-await commit critical section for real OS filesystem:
// Acquires scopeLockSync (when active) -> targetLockSync -> recovers any crashed legacy journal ->
// runs verifySync() -> performs authoritative swap + journaled legacy rollback + derived pointer sync
// ALL INSIDE LOCK with ZERO event-loop yields (eliminating in-process deadlock, unlocked ENOENT,
// and out-of-order stale pointer overwrites!).
function runRealFsCommitCriticalSync({
  resolvedFinal,
  parentDir,
  baseName,
  genId,
  genName,
  genDir,
  tmpLink,
  ptrFile,
  tmpPtr,
  backupDir,
  createdUtc,
  targetLockDir,
  verifySync,
  scopeLockSync,
}) {
  const execUnderTargetLock = () => {
    const token = randomBytes(12).toString("hex");
    let acquiredTarget = false;
    if (targetLockDir) {
      const lockKey = path.resolve(targetLockDir);
      // Fail fast if THIS process holds an async target lock (prevents S2 event-loop deadlock!)
      if (activeAsyncTargetLocks.has(lockKey)) {
        const err = new Error(`Same-process async operation holds target commit lock: ${targetLockDir}`);
        err.code = "EBUSY_SAME_PROCESS_TARGET_LOCK";
        throw err;
      }
      const deadline = Date.now() + 5000;
      const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
      while (true) {
        try {
          fsSync.mkdirSync(targetLockDir, { mode: 0o700 });
          try {
            writeTargetOwnerAtomicSync(targetLockDir, token);
          } catch (wErr) {
            try { fsSync.rmSync(targetLockDir, { recursive: true, force: true }); } catch {}
            throw wErr;
          }
          acquiredTarget = true;
          break;
        } catch (e) {
          if (e?.code !== "EEXIST") throw e;
          const curOwn = readTargetLockOwnerSync(targetLockDir);
          if (curOwn?.pid === process.pid) {
            const err = new Error(`Same-process PID ${process.pid} already holds target commit lock: ${targetLockDir}`);
            err.code = "EBUSY_SAME_PROCESS_TARGET_LOCK";
            throw err;
          }
          if (tryReapDeadTargetLockSync(targetLockDir)) continue;
          if (Date.now() >= deadline) throw Error(`Timed out acquiring target commit lock: ${targetLockDir}`);
          Atomics.wait(sleepBuf, 0, 0, 10);
        }
      }
    }

    const journalFile = path.join(parentDir, `.bd-migration-${baseName}.json`);
    const tmpJournal = path.join(parentDir, `.bd-mig-${baseName}-${genId}.tmp`);
    let movedLegacyToBackup = false;
    let committed = false;

    const lstatSyncOrNull = (p) => {
      try { return fsSync.lstatSync(p); }
      catch (e) { if (e?.code === "ENOENT") return null; throw e; }
    };

    try {
      // 1. Auto-recover any crash-interrupted prior legacy migration strictly under lock.
      //    ONLY remove journalFile INSIDE the try block AFTER confirming restoration or target existence (closes S3!).
      const existingJournal = lstatSyncOrNull(journalFile);
      if (existingJournal) {
        const j = JSON.parse(fsSync.readFileSync(journalFile, "utf8"));
        const curT = lstatSyncOrNull(resolvedFinal);
        if (!curT && j?.backup_dir) {
          const bak = path.join(parentDir, j.backup_dir);
          if (lstatSyncOrNull(bak)) fsSync.renameSync(bak, resolvedFinal);
        }
        try { fsSync.rmSync(journalFile, { force: true }); } catch {}
      }

      // 2. Final synchronous version verification BEFORE touching resolvedFinal
      if (verifySync) verifySync();

      const existing = lstatSyncOrNull(resolvedFinal);
      const isLegacyRealDir = existing && !existing.isSymbolicLink();

      if (isLegacyRealDir) {
        // Journal legacy migration BEFORE moving resolvedFinal -> backupDir
        fsSync.writeFileSync(
          tmpJournal,
          JSON.stringify({ schema: "bluedraft.migration.v1", target: baseName, backup_dir: path.basename(backupDir), gen_dir: genName, started_utc: createdUtc }),
          "utf8",
        );
        fsSync.renameSync(tmpJournal, journalFile);
        fsSync.renameSync(resolvedFinal, backupDir);
        movedLegacyToBackup = true;
        if (verifySync) verifySync();
        fsSync.renameSync(tmpLink, resolvedFinal);
        committed = true;
        try { fsSync.rmSync(journalFile, { force: true }); } catch {}
      } else {
        fsSync.renameSync(tmpLink, resolvedFinal);
        committed = true;
      }

      // 3. Update derived `.bd-accepted-<name>.json` STRICTLY INSIDE target lock!
      let pointerSynced = false;
      let pointerError = null;
      const ptrPayload = JSON.stringify(
        {
          schema: "bluedraft.accepted_pointer.v1",
          target: baseName,
          generation: genId,
          generation_dir: genName,
          previous_backup: movedLegacyToBackup ? path.basename(backupDir) : null,
          committed_utc: createdUtc,
        },
        null,
        2,
      );
      try {
        fsSync.writeFileSync(tmpPtr, ptrPayload, "utf8");
        fsSync.renameSync(tmpPtr, ptrFile);
        pointerSynced = true;
      } catch (ptrErr) {
        pointerError = ptrErr?.message || String(ptrErr);
        try { fsSync.rmSync(tmpPtr, { force: true }); } catch {}
      }

      return { committed, pointerSynced, pointerError };
    } catch (err) {
      // Roll back legacy backup STRICTLY INSIDE target lock!
      // NEVER delete journalFile if lstat or rename fails with EIO — keep journal intact for recovery (closes S3!).
      if (!committed && movedLegacyToBackup) {
        try {
          const cur = lstatSyncOrNull(resolvedFinal);
          if (!cur) fsSync.renameSync(backupDir, resolvedFinal);
          try { fsSync.rmSync(journalFile, { force: true }); } catch {}
        } catch {}
      }
      try { fsSync.rmSync(tmpJournal, { force: true }); } catch {}
      throw err;
    } finally {
      if (acquiredTarget && targetLockDir) {
        releaseTargetLockSync(targetLockDir, token);
      }
    }
  };

  return scopeLockSync ? scopeLockSync(execUnderTargetLock) : execUnderTargetLock();
}

// Atomic immutable-generation publication with ONE authoritative commit swap, journaled legacy
// migration recovery, derived pointer sync INSIDE lock, and zero-deadlock cross-writer locking!
export async function publishStageAtomic(stageFilesDir, finalDir, verifyBeforeCommit, opts = {}) {
  const fsOps = opts.fsOps || fs;
  const isRealFs = fsOps === fs;
  const verifySync = opts.verifySync || null;
  const scopeLock = typeof opts.scopeLock === "function" ? opts.scopeLock : null;
  const scopeLockSync = typeof opts.scopeLockSync === "function" ? opts.scopeLockSync : null;
  const resolvedFinal = canonicalTargetPath(finalDir);
  const lockKey = opts.lockKey ? String(opts.lockKey) : resolvedFinal;
  const parentDir = path.dirname(resolvedFinal);
  const baseName = path.basename(resolvedFinal);

  const runUnderTargetQueue = async () => {
    await fsOps.mkdir(parentDir, { recursive: true });
    const genId = `${Date.now()}-${randomBytes(6).toString("hex")}`;
    const genName = `.bd-gen-${baseName}-${genId}`;
    const genDir = path.join(parentDir, genName);
    const tmpLink = path.join(parentDir, `.bd-link-${baseName}-${genId}`);
    const ptrFile = path.join(parentDir, `.bd-accepted-${baseName}.json`);
    const tmpPtr = path.join(parentDir, `.bd-ptr-${baseName}-${genId}.json`);
    const backupDir = path.join(parentDir, `.bd-prev-${baseName}-${genId}`);
    const targetLockDir = opts.useTargetFsLock === false ? null : path.join(parentDir, `.bd-lock-${baseName}`);
    let committed = false;

    const lstatOrNull = async (p) => {
      try {
        return await fsOps.lstat(p);
      } catch (e) {
        if (e?.code === "ENOENT") return null;
        throw e;
      }
    };

    const isGenerationReferenced = async () => {
      try {
        const st = await fsOps.lstat(resolvedFinal);
        if (st && typeof st.isSymbolicLink === "function" && st.isSymbolicLink()) {
          const linkTarget = await fsOps.readlink(resolvedFinal);
          if (linkTarget === genName || path.resolve(parentDir, linkTarget) === genDir) return true;
        }
      } catch {}
      return false;
    };

    try {
      await fsOps.cp(stageFilesDir, genDir, { recursive: true });
      const createdUtc = new Date().toISOString();
      await fsOps.writeFile(
        path.join(genDir, ".bd-generation.json"),
        JSON.stringify(
          { schema: "bluedraft.generation.v1", generation: genId, target: baseName, generation_dir: genName, created_utc: createdUtc },
          null,
          2,
        ),
        "utf8",
      );

      // Run caller async pre-commit hook BEFORE acquiring synchronous cross-writer locks
      if (verifyBeforeCommit) await verifyBeforeCommit();
      if (verifySync) verifySync();

      // Prepare temporary symlink targeting the immutable sibling generation dir
      await fsOps.symlink(genName, tmpLink, "dir");

      let pointerSynced = false;
      let pointerError = null;

      if (isRealFs && !scopeLock) {
        // Real OS filesystem fast path: synchronous zero-await critical section under scopeLockSync -> targetLock
        const crit = runRealFsCommitCriticalSync({
          resolvedFinal,
          parentDir,
          baseName,
          genId,
          genName,
          genDir,
          tmpLink,
          ptrFile,
          tmpPtr,
          backupDir,
          createdUtc,
          targetLockDir,
          verifySync,
          scopeLockSync,
        });
        committed = crit.committed;
        pointerSynced = crit.pointerSynced;
        pointerError = crit.pointerError;
      } else {
        // Async fsOps path (custom/injected fsOps in unit tests or explicit async scopeLock):
        // Journaled legacy migration, rollback, AND derived pointer update ALL execute STRICTLY INSIDE targetLock!
        const runAuthoritativeSwapAndPointer = async () => {
          const journalFile = path.join(parentDir, `.bd-migration-${baseName}.json`);
          const tmpJournal = path.join(parentDir, `.bd-mig-${baseName}-${genId}.tmp`);
          let movedLegacyToBackup = false;
          try {
            await recoverMigrationJournalLocked(resolvedFinal, fsOps);
            const existing = await lstatOrNull(resolvedFinal);
            const isLegacyRealDir = existing && typeof existing.isSymbolicLink === "function" && !existing.isSymbolicLink();
            if (verifySync) verifySync();
            if (isLegacyRealDir) {
              await fsOps.writeFile(
                tmpJournal,
                JSON.stringify({ schema: "bluedraft.migration.v1", target: baseName, backup_dir: path.basename(backupDir), gen_dir: genName, started_utc: createdUtc }),
                "utf8",
              );
              await fsOps.rename(tmpJournal, journalFile);
              await fsOps.rename(resolvedFinal, backupDir);
              movedLegacyToBackup = true;
              if (verifySync) verifySync();
              await fsOps.rename(tmpLink, resolvedFinal);
              committed = true;
              await fsOps.rm(journalFile, { force: true }).catch(() => {});
            } else {
              await fsOps.rename(tmpLink, resolvedFinal);
              committed = true;
            }

            // Derived `.bd-accepted-<name>.json` update STRICTLY INSIDE target lock!
            const ptrPayload = JSON.stringify(
              {
                schema: "bluedraft.accepted_pointer.v1",
                target: baseName,
                generation: genId,
                generation_dir: genName,
                previous_backup: movedLegacyToBackup ? path.basename(backupDir) : null,
                committed_utc: createdUtc,
              },
              null,
              2,
            );
            try {
              await fsOps.writeFile(tmpPtr, ptrPayload, "utf8");
              await fsOps.rename(tmpPtr, ptrFile);
              pointerSynced = true;
            } catch (ptrErr) {
              pointerError = ptrErr?.message || String(ptrErr);
              await fsOps.rm(tmpPtr, { force: true }).catch(() => {});
            }
          } catch (swapErr) {
            // Roll back legacy backup STRICTLY INSIDE target lock!
            // Treat non-ENOENT lstat errors as unsafe (do NOT overwrite target AND do NOT delete journal on EIO — closes S3!).
            if (!committed && movedLegacyToBackup) {
              try {
                const currentAtFinal = await lstatOrNull(resolvedFinal);
                if (!currentAtFinal) {
                  await fsOps.rename(backupDir, resolvedFinal);
                }
                await fsOps.rm(journalFile, { force: true }).catch(() => {});
              } catch {}
            }
            await fsOps.rm(tmpJournal, { force: true }).catch(() => {});
            throw swapErr;
          }
        };

        const runWithTargetLock = () => withFsTargetLock(targetLockDir, fsOps, runAuthoritativeSwapAndPointer);
        if (scopeLock) {
          await scopeLock(runWithTargetLock);
        } else {
          await runWithTargetLock();
        }
      }

      return {
        generation: genId,
        generationDir: genDir,
        pointerFile: ptrFile,
        pointerSynced,
        pointerError,
      };
    } catch (err) {
      if (!committed) {
        await fsOps.rm(tmpLink, { force: true }).catch(() => {});
        await fsOps.rm(tmpPtr, { force: true }).catch(() => {});
        // Belt-and-suspenders: NEVER delete a generation directory referenced by resolvedFinal!
        if (!(await isGenerationReferenced())) {
          await fsOps.rm(genDir, { recursive: true, force: true }).catch(() => {});
        }
      }
      throw err;
    }
  };

  // Always serialize on canonical `resolvedFinal` (shared with `recoverAcceptedPointer`) even when a custom lockKey is supplied!
  return lockKey === resolvedFinal
    ? withCommitLock(resolvedFinal, runUnderTargetQueue)
    : withCommitLock(lockKey, () => withCommitLock(resolvedFinal, runUnderTargetQueue));
}

export async function autoPhotoCapture({
  dir,
  primary,
  encoder,
  brain = null,
  scope = null,
  useLibrary = true,
  useRelations = true,
  relationMode = undefined,
  library = undefined,
  manualPoint = null,
  beforeCommit = null,
  lockKey = null,
}) {
  const t0 = performance.now();
  const frame = await loadPhotoFrame(primary);
  const expectedVersion = brain?.partMemory && scope ? brain.partMemory.status(scope).version : null;

  const field = await encoder.describe(frame, true);
  if (!field?.dpt) throw Error("Local depth unavailable from encoder");

  const u = understandView({
    frame,
    field,
    modality: "photo",
    brain,
    scope,
    useLibrary,
    useRelations,
    relationMode,
    library,
    origin: frame.origin,
    print: frame.print,
    crop: frame.crop,
    manualPoint,
  });

  return privateOrbit(async (tmp) => {
    const runSpatialPhoto = async (maskBuf, subName) => {
      const sDir = path.join(tmp, subName);
      await fs.mkdir(sDir, { recursive: true });
      const cutPath = path.join(tmp, `${subName}_cutout.png`);
      const dptPath = path.join(tmp, `${subName}_depth.dpt`);
      const cutout = await sharp(frame.rgb, { raw: { width: frame.width, height: frame.height, channels: 3 } })
        .joinChannel(Buffer.from(maskBuf), { raw: { width: frame.width, height: frame.height, channels: 1 } })
        .png({ compressionLevel: 1 })
        .toBuffer();
      await Promise.all([fs.writeFile(cutPath, cutout), fs.writeFile(dptPath, field.dpt)]);
      await exec(
        process.env.BLUEDRAFT_BIN || "bluedraft",
        ["spatial", "photo", cutPath, "--out", sDir, "--object-depth", dptPath],
        { timeout: 120000, maxBuffer: 8 * 1024 * 1024 },
      );
      return sDir;
    };

    let activeBundle = u;
    let stageDir;
    let brainReverted = false;
    let rejectedAttempt = null;

    try {
      stageDir = await runSpatialPhoto(u.mask, "stage");
    } catch (err) {
      if (u.understanding.memory_trace?.mask_changed && u.unassisted) {
        stageDir = await runSpatialPhoto(u.unassisted.mask, "stage_unassisted");
        activeBundle = u.unassisted;
        brainReverted = true;
        rejectedAttempt = {
          revert_reason: `spatial_photo_failed:${err.message?.slice(0, 120) || "error"}`,
          rejected_mask_sha256: u.maskHash,
          memory_trace: u.understanding.memory_trace,
          pre_geometry_decisions: u.understanding.pre_geometry_decisions,
        };
      } else {
        throw err;
      }
    }

    let glbBytes = await fs.readFile(path.join(stageDir, "object.glb"));
    let topoCheck = countGlbSubstantialComponents(glbBytes);

    if (
      !brainReverted &&
      u.understanding.memory_trace?.mask_changed &&
      u.unassisted &&
      topoCheck &&
      topoCheck.substantial_components >= 2
    ) {
      try {
        const altDir = await runSpatialPhoto(u.unassisted.mask, "stage_unassisted");
        const altGlb = await fs.readFile(path.join(altDir, "object.glb"));
        const altTopo = countGlbSubstantialComponents(altGlb);
        if (altTopo && altTopo.substantial_components < topoCheck.substantial_components) {
          const prevCC = topoCheck.substantial_components;
          stageDir = altDir;
          glbBytes = altGlb;
          topoCheck = altTopo;
          activeBundle = u.unassisted;
          brainReverted = true;
          rejectedAttempt = {
            revert_reason: `brain_fractured_mesh_cc_${prevCC}_restored_cc_${altTopo.substantial_components}`,
            rejected_mask_sha256: u.maskHash,
            memory_trace: u.understanding.memory_trace,
            pre_geometry_decisions: u.understanding.pre_geometry_decisions,
          };
        }
      } catch {
        // Keep primary stageDir if unassisted also failed
      }
    }

    const photoMetaText = await fs.readFile(path.join(stageDir, "photo.json"), "utf8");
    const photoMeta = JSON.parse(photoMetaText);

    // Always build regions, blueprint, and understanding from the ACTIVE bundle!
    // When reverted, activeBundle === u.unassisted, so GLB, mask, parts, assignment,
    // understanding, and substantive blueprint match unassisted Arm 1 cleanly!
    const outUnderstanding = JSON.parse(JSON.stringify(activeBundle.understanding));

    let regionsRaw = null, regionsSha = null;
    try {
      const split = splitSurface(glbBytes, photoMeta.object.bounds_px, activeBundle.assignment, frame.width, frame.height);
      if (split?.raw) {
        regionsRaw = split.raw;
        regionsSha = digest(split.raw);
      }
    } catch (err) {
      outUnderstanding.uncertainties.push(`regions_split_skipped:${err.message}`);
    }

    const bpToml = buildBlueprintToml({
      name: "Component-Graph Photo First Draft",
      understanding: outUnderstanding,
      depthWidthRatio: photoMeta?.object?.fit?.depth_width_ratio || 0.45,
    });
    const bpSha = bpToml ? digest(Buffer.from(bpToml, "utf8")) : null;
    const glbSha = digest(glbBytes);

    outUnderstanding.blueprint_note = "component_relational_layout_inferred_depth_relative_100mm_width";
    outUnderstanding.outputs = {
      glb_sha256: glbSha,
      regions_glb_sha256: regionsSha,
      blueprint_sha256: bpSha,
      mesh_topology: topoCheck,
      brain_reverted_preserved_unassisted: brainReverted,
      elapsed_ms: Number((performance.now() - t0).toFixed(1)),
    };

    if (regionsRaw) await fs.writeFile(path.join(stageDir, "regions.glb"), regionsRaw);
    if (bpToml) await fs.writeFile(path.join(stageDir, "scene.bp.toml"), bpToml, "utf8");
    await fs.writeFile(path.join(stageDir, "understanding.json"), JSON.stringify(outUnderstanding, null, 2));
    if (rejectedAttempt) {
      await fs.writeFile(path.join(stageDir, "rejected_attempt.json"), JSON.stringify(rejectedAttempt, null, 2));
    }

    const verifySync =
      expectedVersion !== null && brain?.partMemory && scope
        ? () => brain.partMemory.current(scope, expectedVersion)
        : null;
    const scopeLockSync =
      expectedVersion !== null && brain?.partMemory?.withCommitLockSync && scope
        ? (fn) => brain.partMemory.withCommitLockSync(scope, fn)
        : null;

    await publishStageAtomic(
      stageDir,
      dir,
      async () => {
        if (beforeCommit) await beforeCommit();
        if (verifySync) verifySync();
      },
      { verifySync, scopeLockSync, lockKey: lockKey || path.resolve(dir) },
    );

    return {
      status: "ok",
      glb_sha256: glbSha,
      regions_glb_sha256: regionsSha,
      blueprint_sha256: bpSha,
      reverted_to_unassisted: brainReverted,
      rejected_attempt: rejectedAttempt,
      understanding: outUnderstanding,
      elapsed_ms: performance.now() - t0,
    };
  });
}

export async function autoVideoCapture({
  dir,
  primary,
  encoder,
  brain = null,
  scope = null,
  useLibrary = true,
  useRelations = true,
  relationMode = undefined,
  library = undefined,
  manualPoint = null,
  beforeCommit = null,
  enableRecheck = true,
  lockKey = null,
}) {
  const t0 = performance.now();
  const expectedVersion = brain?.partMemory && scope ? brain.partMemory.status(scope).version : null;

  const [frame0, origin] = await Promise.all([firstFrame(primary, undefined, true), clipDigest(primary)]);
  const fp0 = await fingerprint(frame0);

  const ckSlice = (frame0.checkpoints || []).slice(0, 2);
  const [field0, ...ckFields] = await Promise.all([
    encoder.describe(frame0, true),
    ...ckSlice.map((ck) => encoder.describe(ck, false)),
  ]);
  const ckPairs = ckSlice.map((ck, i) => ({ frame: ck, field: ckFields[i] }));

  // Pre-geometry understanding + Brain relational reasoning (explicit modality="video")
  const u0 = understandView({
    frame: frame0,
    field: field0,
    modality: "video",
    checkpoints: ckPairs,
    brain,
    scope,
    useLibrary,
    useRelations,
    relationMode,
    library,
    origin,
    print: fp0.print,
    crop: fp0.crop,
    manualPoint,
  });

  const makeCheckView = (useBrainInRecheck, statsRef, bundle, disableSupportDetachment = false) =>
    enableRecheck
      ? async ({ index, width, height, rgb, mask: provisional }) => {
          statsRef.calls++;
          if (statsRef.calls > 8) return null;
          try {
            let provPx = 0;
            for (let i = 0; i < provisional.length; i++) if (provisional[i]) provPx++;
            const provRatio = provPx / Math.max(1, width * height);
            const areaRatio = provRatio / Math.max(0.005, bundle.ratio);
            const provCC = countSubstantialMaskCC(provisional, width, height);
            if (statsRef.calls > 3 && provCC === 1 && areaRatio >= 0.80 && areaRatio <= 1.25) return null;

            const seedLater = interiorSeedOf(provisional, width, height);
            if (!seedLater) return null;
            const pngBytes = await sharp(rgb, { raw: { width, height, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer();
            const fLater = await readFrame(pngBytes);
            const fieldLater = await encoder.describe(fLater, true);
            const fpLater = await fingerprint(fLater);
            const uLater = understandView({
              frame: fLater,
              field: fieldLater,
              modality: "video",
              checkpoints: [],
              brain: useBrainInRecheck ? brain : null,
              scope: useBrainInRecheck ? scope : null,
              useLibrary,
              useRelations,
              relationMode,
              disableSupportDetachment,
              library,
              origin,
              print: fpLater.print,
              crop: fpLater.crop,
              manualPoint: seedLater,
              priorComponents: bundle.componentProtos,
            });
            if (uLater.ratio < 0.008 || uLater.ratio > 0.88) return null;
            const laterCC = countSubstantialMaskCC(uLater.mask, width, height);
            if (provCC === 1 && laterCC > 1) return null;
            let inter = 0, uni = 0;
            for (let i = 0; i < provisional.length; i++) {
              const a = !!provisional[i], b = !!uLater.mask[i];
              if (a && b) inter++;
              if (a || b) uni++;
            }
            const iou = inter / Math.max(1, uni);
            if (iou < 0.25 || iou > 0.96) return null;
            statsRef.modified++;
            if (uLater.understanding.memory_trace?.mask_changed) {
              statsRef.laterFrameMemoryEdits.push({
                frame: index,
                added_px: uLater.understanding.memory_trace.added_px,
                removed_px: uLater.understanding.memory_trace.removed_px,
                donors: uLater.understanding.memory_trace.donors,
                edits: uLater.understanding.memory_trace.geometry_edits,
              });
            }
            return uLater.mask;
          } catch {
            return null;
          }
        }
      : undefined;

  return privateOrbit(async (tmp) => {
    // Probe clip duration once so fps budget matches native reconstruct-video limits
    let clipLen = 0;
    try {
      const probe = await exec(
        "ffprobe",
        [
          "-v", "error",
          "-protocol_whitelist", "file,pipe",
          "-select_streams", "v:0",
          "-show_entries", "format=duration",
          "-of", "default=noprint_wrappers=1:nokey=1",
          primary,
        ],
        { timeout: 12000 },
      );
      clipLen = Number(probe.stdout.trim());
    } catch {
      clipLen = 0;
    }
    const fps = Number.isFinite(clipLen) && clipLen > 29.6 ? (356 / clipLen).toFixed(3) : "12";

    const runVideoPass = async (bundle, useBrainRecheck, subName, statsOut, disableSupportInRecheck = false) => {
      const sDir = path.join(tmp, subName);
      await fs.mkdir(sDir, { recursive: true });
      const mDir = path.join(tmp, `${subName}_mask`);
      await fs.mkdir(mDir, { recursive: true });
      const maskPath = await saveOutline(mDir, frame0, { mask: bundle.mask, hash: bundle.maskHash });
      const bin = process.env.BLUEDRAFT_BIN || "bluedraft";
      const checkViewFn = makeCheckView(useBrainRecheck, statsOut, bundle, disableSupportInRecheck);

      if (frame0.nativeFirstFrame) {
        const vArgs = [
          "reconstruct-video",
          primary,
          "--out",
          sDir,
          "--fps",
          fps,
          "--object",
          "--object-seed",
          bundle.seed.join(","),
          "--object-mask",
          maskPath,
          "--check-subject",
        ];
        if (checkViewFn) {
          await runCheckedOutlines(vArgs, checkViewFn);
        } else {
          await exec(bin, ["spatial", ...vArgs], { timeout: 180000, maxBuffer: 8 * 1024 * 1024 });
        }
      } else {
        await runCapture({
          dir: sDir,
          primary,
          options: { kind: "object-video", seed: bundle.seed },
        });
      }

      const vJson = JSON.parse(await fs.readFile(path.join(sDir, "video.json"), "utf8"));
      if (vJson?.object?.status === "rejected") {
        throw problem(vJson.object.reason || "object_video", vJson.object);
      }
      const safety = evaluateMotionSafety(vJson);
      const glbBytes = await fs.readFile(path.join(sDir, "object.glb"));
      const topo = countGlbSubstantialComponents(glbBytes);
      return { sDir, cap: { objectVideo: vJson?.object }, vJson, safety, glbBytes, topo, stats: statsOut };
    };

    const brainTouchedFrame0 = Boolean(u0.understanding.memory_trace?.mask_changed);
    const primaryStats = { calls: 0, modified: 0, laterFrameMemoryEdits: [] };
    let activeBundle = u0;
    let pass = null;
    let brainReverted = false;
    let boundedPoseAlternate = null;
    let rejectedAttempt = null;
    let primaryErr = null;

    try {
      pass = await runVideoPass(u0, Boolean(brain && scope), "stage", primaryStats);
    } catch (err) {
      primaryErr = err;
    }

    // Strict allowlist for recoverable Brain-induced fallback causes.
    // NEVER retry on `relative_motion`, `conflicting_check_iou`, `insufficient_motion`, `pan`, or `inconsistent_views`.
    // Also require same-instance spatial overlap between Brain mask and unassisted mask so fallback cannot swap objects.
    const RECOVERABLE_PRIMARY_ERRORS = new Set(["unclear_subject", "no_surface", "unstable_tracking"]);
    const hadBrainInfluence = Boolean(brain && scope && (brainTouchedFrame0 || primaryStats.laterFrameMemoryEdits.length > 0));
    const primaryErrCode = primaryErr?.captureProblem || "";
    const recoverablePrimaryErr = primaryErr != null && RECOVERABLE_PRIMARY_ERRORS.has(primaryErrCode);
    const hasHardMotionVeto = Boolean(
      pass?.safety?.vetoes?.some((v) => v.startsWith("relative_motion:") || v === "conflicting_check_iou"),
    );
    const brainTapOffSurface = Boolean(
      pass && !pass.safety.safe && !hasHardMotionVeto && pass.safety.reason === "tap_off_surface",
    );
    const fracturedMesh = Boolean(pass && pass.safety.safe && pass.topo && pass.topo.substantial_components >= 2);

    const sameInstanceOverlapOk = (() => {
      if (!u0?.mask || !u0?.unassisted?.mask || u0.mask.length !== u0.unassisted.mask.length) return false;
      let areaA = 0, areaB = 0, inter = 0;
      for (let i = 0; i < u0.mask.length; i++) {
        const a = u0.mask[i] === 255;
        const b = u0.unassisted.mask[i] === 255;
        if (a) areaA++;
        if (b) areaB++;
        if (a && b) inter++;
      }
      const minArea = Math.max(1, Math.min(areaA, areaB));
      return inter / minArea >= 0.25;
    })();

    const needsFallbackCheck =
      hadBrainInfluence &&
      sameInstanceOverlapOk &&
      (recoverablePrimaryErr || brainTapOffSurface || fracturedMesh);

    if (needsFallbackCheck && u0.unassisted) {
      const unassistedStats = { calls: 0, modified: 0, laterFrameMemoryEdits: [] };
      try {
        const unassistedPass = await runVideoPass(u0.unassisted, false, "stage_unassisted", unassistedStats);
        const shouldRevert =
          (recoverablePrimaryErr && unassistedPass.safety.safe) ||
          (brainTapOffSurface && unassistedPass.safety.safe) ||
          (fracturedMesh &&
            unassistedPass.safety.safe &&
            unassistedPass.topo &&
            pass.topo &&
            unassistedPass.topo.substantial_components < pass.topo.substantial_components);
        if (shouldRevert) {
          const prevReason = recoverablePrimaryErr
            ? `brain_capture_failed:${primaryErrCode}`
            : brainTapOffSurface
              ? "brain_seed_tap_off_surface_restored_verified_unassisted"
              : `brain_fractured_mesh_cc_${pass.topo?.substantial_components}_restored_cc_${unassistedPass.topo?.substantial_components}`;
          rejectedAttempt = {
            revert_reason: prevReason,
            rejected_mask_sha256: u0.maskHash,
            rejected_safety: pass?.safety || null,
            memory_trace: u0.understanding.memory_trace,
            pre_geometry_decisions: u0.understanding.pre_geometry_decisions,
            later_frame_memory_edits: primaryStats.laterFrameMemoryEdits,
          };
          pass = unassistedPass;
          activeBundle = u0.unassisted;
          primaryErr = null;
          brainReverted = true;
        }
      } catch {
        // Unassisted also failed — keep primary result/error
      }
    }

    // Bounded pose-support alternate (NEVER unconditional Arm H fallback; NEVER bypasses motion safety!):
    // Only triggers when Executable Library support detachment shrank the subject core below viable SfM
    // tracking area (< 4.5% of frame) and caused a pose/tracking refusal (never `relative_motion`).
    // Keeps Executable Library bridges/panels/openings & Brain memory active while disabling only support
    // detachment, and accepts ONLY after independent motion safety + target-coherence verification!
    const errProb = primaryErr?.captureProblem || "";
    const isPoseSupportLoss =
      primaryErr != null &&
      errProb !== "relative_motion" &&
      useLibrary !== false &&
      (u0.understanding.pre_geometry_decisions?.support_detachments || 0) > 0 &&
      u0.ratio < 0.045;
    if (isPoseSupportLoss) {
      const altStats = { calls: 0, modified: 0, laterFrameMemoryEdits: [] };
      try {
        const uAlt = understandView({
          frame: frame0,
          field: field0,
          modality: "video",
          checkpoints: ckPairs,
          brain,
          scope,
          useLibrary,
          useRelations,
          relationMode,
          disableSupportDetachment: true,
          library,
          origin,
          print: fp0.print,
          crop: fp0.crop,
          manualPoint,
        });
        if (uAlt.ratio >= u0.ratio * 2.0 && uAlt.ratio <= 0.72) {
          const altPass = await runVideoPass(uAlt, Boolean(brain && scope), "stage_pose_alt", altStats, true);
          const scMetrics = altPass.vJson?.object?.subject_check?.metrics || {};
          const checkIou = Number.isFinite(altPass.vJson?.object?.check_iou)
            ? altPass.vJson.object.check_iou
            : scMetrics.check_iou;
          const motionOk = altPass.safety.safe && altPass.safety.status === "verified";
          const targetOk =
            scMetrics.seed_in_frame0_mask !== false &&
            Number.isFinite(checkIou) &&
            checkIou >= 0.45 &&
            altPass.topo &&
            altPass.topo.substantial_components === 1;
          if (motionOk && targetOk) {
            rejectedAttempt = {
              revert_reason: `bounded_pose_support_alternate:${errProb || primaryErr.message}`,
              rejected_mask_sha256: u0.maskHash,
              rejected_ratio: u0.ratio,
              memory_trace: u0.understanding.memory_trace,
              pre_geometry_decisions: u0.understanding.pre_geometry_decisions,
            };
            boundedPoseAlternate = {
              applied: true,
              prior_error: errProb || primaryErr.message,
              prior_ratio: Number(u0.ratio.toFixed(4)),
              alternate_ratio: Number(uAlt.ratio.toFixed(4)),
              independent_motion_status: altPass.safety.status,
              independent_check_iou: Number(checkIou.toFixed(4)),
              target_cc: altPass.topo.substantial_components,
            };
            pass = altPass;
            activeBundle = uAlt;
            primaryErr = null;
          }
        }
      } catch {
        // Bounded alternate also failed or was unsafe — keep original refusal
      }
    }

    if (primaryErr) throw primaryErr;
    if (!pass.safety.safe) throw problem(pass.safety.reason, pass.safety.metrics);

    // Emit blueprint and understanding strictly from the ACTIVE bundle!
    const outUnderstanding = JSON.parse(JSON.stringify(activeBundle.understanding));
    const bpToml = buildBlueprintToml({
      name: "Component-Graph Video First Draft",
      understanding: outUnderstanding,
      depthWidthRatio: 0.55,
    });
    const bpSha = bpToml ? digest(Buffer.from(bpToml, "utf8")) : null;
    const glbSha = digest(pass.glbBytes);

    outUnderstanding.video_recheck = {
      calls: pass.stats.calls,
      modified: pass.stats.modified,
      later_frame_memory_edits: pass.stats.laterFrameMemoryEdits,
    };
    if (pass.stats.laterFrameMemoryEdits.length && outUnderstanding.memory_trace) {
      outUnderstanding.memory_trace.later_frame_edits = pass.stats.laterFrameMemoryEdits;
    }
    outUnderstanding.object_video = pass.cap?.objectVideo || null;
    outUnderstanding.motion_safety = pass.safety;
    outUnderstanding.blueprint_note = "component_relational_layout_inferred_depth_relative_100mm_width";
    outUnderstanding.outputs = {
      glb_sha256: glbSha,
      blueprint_sha256: bpSha,
      mesh_topology: pass.topo,
      brain_reverted_preserved_unassisted: brainReverted,
      bounded_pose_alternate: boundedPoseAlternate,
      elapsed_ms: Number((performance.now() - t0).toFixed(1)),
    };

    if (bpToml) await fs.writeFile(path.join(pass.sDir, "scene.bp.toml"), bpToml, "utf8");
    await fs.writeFile(path.join(pass.sDir, "understanding.json"), JSON.stringify(outUnderstanding, null, 2));
    if (rejectedAttempt) {
      await fs.writeFile(path.join(pass.sDir, "rejected_attempt.json"), JSON.stringify(rejectedAttempt, null, 2));
    }

    const verifySync =
      expectedVersion !== null && brain?.partMemory && scope
        ? () => brain.partMemory.current(scope, expectedVersion)
        : null;
    const scopeLockSync =
      expectedVersion !== null && brain?.partMemory?.withCommitLockSync && scope
        ? (fn) => brain.partMemory.withCommitLockSync(scope, fn)
        : null;

    await publishStageAtomic(
      pass.sDir,
      dir,
      async () => {
        if (beforeCommit) await beforeCommit();
        if (verifySync) verifySync();
      },
      { verifySync, scopeLockSync, lockKey: lockKey || path.resolve(dir) },
    );

    return {
      status: "ok",
      glb_sha256: glbSha,
      blueprint_sha256: bpSha,
      reverted_to_unassisted: brainReverted,
      rejected_attempt: rejectedAttempt,
      understanding: outUnderstanding,
      elapsed_ms: performance.now() - t0,
    };
  });
}
