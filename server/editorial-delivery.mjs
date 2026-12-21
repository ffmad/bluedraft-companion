// Domain-agnostic multi-format delivery profile encoder (ProRes 422 HQ, WebM VP9, 9:16 Vertical,
// 1:1 Square, 720p Review Proxy) and quantitative + visual A/B revision comparison engine for
// BlueDraft Companion Editorial Studio & MCP.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { sha256File } from "./revision-store.mjs";

const exec = promisify(execFile);

const FF_COMMON = ["-hide_banner", "-nostdin", "-xerror", "-v", "error", "-protocol_whitelist", "file,pipe"];
const EXEC_LIMITS = { maxBuffer: 32 * 1024 * 1024, timeout: 600000, windowsHide: true };

const round3 = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function fail(msg) {
  throw Object.assign(Error(msg), { status: 400 });
}

export const DELIVERY_PROFILES = Object.freeze({
  prores_422hq: Object.freeze({
    id: "prores_422hq",
    label: "Apple ProRes 422 HQ (.mov)",
    fileName: "film_prores422hq.mov",
    contentType: "video/quicktime",
    videoCodec: "prores",
    audioCodec: "pcm_s24le",
    description: "10-bit 4:2:2 broadcast/DI archival master with uncompressed 24-bit 48 kHz PCM audio",
  }),
  webm_vp9: Object.freeze({
    id: "webm_vp9",
    label: "WebM VP9 + Opus (.webm)",
    fileName: "film_vp9.webm",
    contentType: "video/webm",
    videoCodec: "vp9",
    audioCodec: "opus",
    description: "Modern web streaming deliverable (VP9 yuv420p + Opus 192k)",
  }),
  social_vertical_9x16: Object.freeze({
    id: "social_vertical_9x16",
    label: "Social Vertical 9:16 (1080×1920)",
    fileName: "film_9x16.mp4",
    contentType: "video/mp4",
    videoCodec: "h264",
    audioCodec: "aac",
    width: 1080,
    height: 1920,
    description: "9:16 portrait delivery (smart reframed crop or blurred ambient fit) for Shorts/Reels",
  }),
  social_square_1x1: Object.freeze({
    id: "social_square_1x1",
    label: "Social Square 1:1 (1080×1080)",
    fileName: "film_1x1.mp4",
    contentType: "video/mp4",
    videoCodec: "h264",
    audioCodec: "aac",
    width: 1080,
    height: 1080,
    description: "1:1 square feed delivery centered on active picture",
  }),
  review_720p: Object.freeze({
    id: "review_720p",
    label: "Review Proxy 720p (.mp4)",
    fileName: "film_720p.mp4",
    contentType: "video/mp4",
    videoCodec: "h264",
    audioCodec: "aac",
    width: 1280,
    height: 720,
    description: "Lightweight 720p H.264 + 128k AAC proxy for quick dailies sharing",
  }),
});

export function validateDeliveryProfiles(rawProfiles, rawSocialFit = "blur_pad") {
  if (rawProfiles === undefined || rawProfiles === null) return [];
  if (!Array.isArray(rawProfiles)) fail("`profiles` must be an array of delivery profile IDs");
  if (rawProfiles.length > 8) fail("At most 8 delivery profiles may be requested per export");
  if (!["blur_pad", "crop"].includes(rawSocialFit)) {
    fail(`Unsupported socialFit mode: ${rawSocialFit} (expected blur_pad|crop)`);
  }
  const seen = new Set();
  const out = [];
  for (const p of rawProfiles) {
    if (typeof p !== "string" || !Object.prototype.hasOwnProperty.call(DELIVERY_PROFILES, p)) {
      fail(`Unsupported delivery profile: ${p} (expected ${Object.keys(DELIVERY_PROFILES).join("|")})`);
    }
    if (!seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}

async function probeMediaStreams(filePath) {
  const { stdout } = await exec(
    "ffprobe",
    [
      "-v",
      "error",
      "-protocol_whitelist",
      "file,pipe",
      "-show_entries",
      "stream=codec_type,codec_name,width,height,nb_frames,r_frame_rate,sample_rate,channels:format=duration,size",
      "-print_format",
      "json",
      "-i",
      filePath,
    ],
    EXEC_LIMITS,
  );
  const parsed = JSON.parse(stdout || "{}");
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const video = streams.find((s) => s.codec_type === "video") || null;
  const audio = streams.find((s) => s.codec_type === "audio") || null;
  return {
    video,
    audio,
    duration: parsed.format?.duration ? Number(parsed.format.duration) : null,
    bytes: parsed.format?.size ? Number(parsed.format.size) : null,
  };
}

function parseSourceLetterboxRatio(letterbox) {
  if (!letterbox || letterbox === "none" || letterbox === "16:9") return null;
  if (typeof letterbox === "number") return Number.isFinite(letterbox) && letterbox > 1 ? letterbox : null;
  if (typeof letterbox === "string") {
    const m = /^([0-9]+(?:\.[0-9]+)?)\s*:\s*([0-9]+(?:\.[0-9]+)?)$/.exec(letterbox.trim());
    if (m) {
      const num = Number(m[1]);
      const den = Number(m[2]);
      if (Number.isFinite(num) && Number.isFinite(den) && den > 0) return num / den;
    }
    const n = Number(letterbox);
    return Number.isFinite(n) && n > 1 ? n : null;
  }
  return null;
}

/**
 * Deterministically transcode one verified delivery profile from the verified revision `film.mp4`
 * (and uncompressed 24-bit `master.wav` for ProRes archival when available).
 */
export async function transcodeDeliveryProfile({
  profileId,
  srcFilmPath,
  srcMasterWavPath = null,
  hasAudio = false,
  fps = 24,
  expectedFrames = null,
  sourceWidth = null,
  sourceHeight = null,
  sourceLetterbox = null,
  outDir,
  socialFit = "blur_pad",
}) {
  const spec = DELIVERY_PROFILES[profileId];
  if (!spec) fail(`Unsupported delivery profile: ${profileId}`);

  const outPath = path.join(outDir, spec.fileName);
  const t0 = performance.now();
  const gop = Math.max(1, Math.round(fps || 24));
  const args = [...FF_COMMON];

  if (profileId === "prores_422hq") {
    args.push("-i", srcFilmPath);
    const useMasterWav = Boolean(hasAudio && srcMasterWavPath);
    if (useMasterWav) args.push("-i", srcMasterWavPath);
    args.push("-map", "0:v:0");
    if (useMasterWav) args.push("-map", "1:a:0");
    else if (hasAudio) args.push("-map", "0:a:0");
    args.push(
      "-c:v",
      "prores_ks",
      "-profile:v",
      "3",
      "-vendor",
      "apl0",
      "-pix_fmt",
      "yuv422p10le",
      "-color_primaries",
      "bt709",
      "-color_trc",
      "bt709",
      "-colorspace",
      "bt709",
    );
    if (hasAudio) {
      args.push("-c:a", "pcm_s24le", "-ar", "48000", "-ac", "2");
    } else {
      args.push("-an");
    }
    args.push("-movflags", "+faststart", "-y", outPath);
  } else if (profileId === "webm_vp9") {
    args.push("-i", srcFilmPath, "-map", "0:v:0");
    if (hasAudio) args.push("-map", "0:a:0");
    args.push(
      "-c:v",
      "libvpx-vp9",
      "-b:v",
      "0",
      "-crf",
      "28",
      "-deadline",
      "realtime",
      "-cpu-used",
      "5",
      "-row-mt",
      "1",
      "-pix_fmt",
      "yuv420p",
      "-g",
      String(gop * 2),
    );
    if (hasAudio) {
      args.push("-c:a", "libopus", "-b:a", "192k", "-ar", "48000", "-ac", "2");
    } else {
      args.push("-an");
    }
    args.push("-y", outPath);
  } else if (profileId === "social_vertical_9x16" || profileId === "social_square_1x1") {
    const W = spec.width;
    const H = spec.height;
    args.push("-i", srcFilmPath);
    // Strip baked cinema letterbox mattes before social reframing so blurred ambient
    // backdrops and center-fill crops never inherit double black bars.
    let preCrop = "";
    const lbRatio = parseSourceLetterboxRatio(sourceLetterbox);
    if (lbRatio && Number.isFinite(sourceWidth) && Number.isFinite(sourceHeight) && sourceWidth > 0 && sourceHeight > 0) {
      const srcAspect = sourceWidth / sourceHeight;
      if (lbRatio > srcAspect + 0.02) {
        const activeH = Math.round(sourceWidth / lbRatio / 2) * 2;
        const barH = Math.floor((sourceHeight - activeH) / 2);
        if (barH >= 2) {
          const safeBar = barH + 2;
          const cropH = Math.max(2, Math.floor((sourceHeight - 2 * safeBar) / 2) * 2);
          const cropY = Math.floor((sourceHeight - cropH) / 2);
          if (cropH < sourceHeight - 2) {
            preCrop = `crop=iw:${cropH}:0:${cropY},`;
          }
        }
      }
    }
    let filterComplex;
    if (socialFit === "crop") {
      filterComplex = `[0:v:0]${preCrop}scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,format=yuv420p[vout]`;
    } else {
      // Blur-ambient reframing: preserves 100% of active widescreen composition over a darkened soft-blurred backdrop
      filterComplex =
        `[0:v:0]${preCrop}split=2[bg][fg];` +
        `[bg]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=28:2,eq=brightness=-0.16:saturation=0.85[bg2];` +
        `[fg]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg2];` +
        `[bg2][fg2]overlay=(W-w)/2:(H-h)/2,setsar=1,format=yuv420p[vout]`;
    }
    args.push("-filter_complex", filterComplex, "-map", "[vout]");
    if (hasAudio) {
      args.push("-map", "0:a:0", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2");
    } else {
      args.push("-an");
    }
    args.push(
      "-c:v",
      "libx264",
      "-profile:v",
      "high",
      "-crf",
      "18",
      "-preset",
      "fast",
      "-g",
      String(gop),
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      "-y",
      outPath,
    );
  } else if (profileId === "review_720p") {
    args.push(
      "-i",
      srcFilmPath,
      "-map",
      "0:v:0",
      "-vf",
      "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p",
      "-c:v",
      "libx264",
      "-profile:v",
      "main",
      "-crf",
      "22",
      "-preset",
      "fast",
      "-g",
      String(gop),
      "-pix_fmt",
      "yuv420p",
    );
    if (hasAudio) {
      args.push("-map", "0:a:0", "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2");
    } else {
      args.push("-an");
    }
    args.push("-movflags", "+faststart", "-y", outPath);
  }

  await exec("ffmpeg", args, EXEC_LIMITS);
  const [st, sha256, probed] = await Promise.all([
    fs.stat(outPath),
    sha256File(outPath),
    probeMediaStreams(outPath),
  ]);
  if (!st.isFile() || st.size === 0 || !probed.video) {
    throw Error(`Delivery profile ${profileId} produced invalid or empty video output`);
  }
  if (spec.width && probed.video.width !== spec.width) {
    throw Error(`Delivery profile ${profileId} width mismatch: got ${probed.video.width}, expected ${spec.width}`);
  }
  if (spec.height && probed.video.height !== spec.height) {
    throw Error(`Delivery profile ${profileId} height mismatch: got ${probed.video.height}, expected ${spec.height}`);
  }
  if (hasAudio && !probed.audio) {
    throw Error(`Delivery profile ${profileId} missing expected audio track`);
  }

  return {
    id: profileId,
    label: spec.label,
    file: spec.fileName,
    contentType: spec.contentType,
    sha256,
    bytes: st.size,
    videoCodec: probed.video.codec_name,
    width: probed.video.width,
    height: probed.video.height,
    audioCodec: probed.audio?.codec_name ?? null,
    duration: round3(probed.duration),
    expectedFrames,
    socialFit: profileId.startsWith("social_") ? socialFit : null,
    wallMs: Math.round(performance.now() - t0),
  };
}

// ============================================================================
// Quantitative A/B Revision Diff & Frame-Level Pixel Compare
// ============================================================================

function deltaNum(a, b) {
  return typeof a === "number" && Number.isFinite(a) && typeof b === "number" && Number.isFinite(b)
    ? round3(b - a)
    : null;
}

/**
 * Compute structured quantitative telemetry & timeline diff between two verified revisions `revA` and `revB`.
 */
export function compareEditorialRevisions(revA, revB) {
  const mA = revA.manifest?.metadata || {};
  const mB = revB.manifest?.metadata || {};
  const qA = mA.qa || {};
  const qB = mB.qa || {};
  const artA = revA.manifest?.artifacts || {};
  const artB = revB.manifest?.artifacts || {};

  const framesA = Number(qA.video?.frames ?? mA.summary?.framesTotal ?? 0);
  const framesB = Number(qB.video?.frames ?? mB.summary?.framesTotal ?? 0);
  const commonFrames = Math.min(framesA, framesB);

  const lA = qA.audio?.loudness || null;
  const lB = qB.audio?.loudness || null;

  const shotIdsA = (mA.shots || []).map((s) => s.id);
  const shotIdsB = (mB.shots || []).map((s) => s.id);
  const shotsMapA = new Map((mA.shots || []).map((s) => [s.id, s]));
  const shotsMapB = new Map((mB.shots || []).map((s) => [s.id, s]));
  const changedShots = [];
  for (const id of new Set([...shotIdsA, ...shotIdsB])) {
    const a = shotsMapA.get(id);
    const b = shotsMapB.get(id);
    if (!a || !b || a.pictureSha256 !== b.pictureSha256 || a.framesTotal !== b.framesTotal) {
      changedShots.push({
        id,
        status: !a ? "added" : !b ? "removed" : "modified",
        framesA: a?.framesTotal ?? null,
        framesB: b?.framesTotal ?? null,
      });
    }
  }

  const fA = qA.finish || null;
  const fB = qB.finish || null;
  const physA = qA.physicsQa?.contactSummary || null;
  const physB = qB.physicsQa?.contactSummary || null;

  return {
    schema: "bluedraft.editorial.compare.v1",
    revA: {
      revisionId: revA.revisionId,
      promotedAt: revA.manifest?.promotedAt ?? null,
      frames: framesA,
      fps: qA.video?.fps ?? mA.fps ?? null,
      size: [qA.video?.width ?? mA.size?.[0] ?? null, qA.video?.height ?? mA.size?.[1] ?? null],
      filmSha256: artA["film.mp4"]?.sha256 ?? null,
      pictureSha256: artA["picture.mp4"]?.sha256 ?? null,
      rawPictureSha256: artA["picture_raw.mp4"]?.sha256 ?? artA["picture.mp4"]?.sha256 ?? null,
      loudness: lA
        ? { integratedLufs: lA.integratedLufs, lraLu: lA.lraLu, truePeakDbfs: lA.truePeakDbfs }
        : null,
      syncLagMs: qA.audio?.sync?.maxAbsoluteLagMs ?? null,
      finish: fA
        ? { preset: fA.preset, letterbox: fA.letterbox, titleCount: fA.titleCount, captionsCount: fA.captionsCount }
        : null,
      qaOk: Boolean(qA.ok),
      filmQaOk: qA.filmQa?.ok ?? null,
      worstContactMm: physA?.worstAbsGapMm ?? null,
    },
    revB: {
      revisionId: revB.revisionId,
      promotedAt: revB.manifest?.promotedAt ?? null,
      frames: framesB,
      fps: qB.video?.fps ?? mB.fps ?? null,
      size: [qB.video?.width ?? mB.size?.[0] ?? null, qB.video?.height ?? mB.size?.[1] ?? null],
      filmSha256: artB["film.mp4"]?.sha256 ?? null,
      pictureSha256: artB["picture.mp4"]?.sha256 ?? null,
      rawPictureSha256: artB["picture_raw.mp4"]?.sha256 ?? artB["picture.mp4"]?.sha256 ?? null,
      loudness: lB
        ? { integratedLufs: lB.integratedLufs, lraLu: lB.lraLu, truePeakDbfs: lB.truePeakDbfs }
        : null,
      syncLagMs: qB.audio?.sync?.maxAbsoluteLagMs ?? null,
      finish: fB
        ? { preset: fB.preset, letterbox: fB.letterbox, titleCount: fB.titleCount, captionsCount: fB.captionsCount }
        : null,
      qaOk: Boolean(qB.ok),
      filmQaOk: qB.filmQa?.ok ?? null,
      worstContactMm: physB?.worstAbsGapMm ?? null,
    },
    diff: {
      commonFrames,
      framesDelta: framesB - framesA,
      filmBitIdentical: Boolean(artA["film.mp4"]?.sha256 && artA["film.mp4"]?.sha256 === artB["film.mp4"]?.sha256),
      pictureBitIdentical: Boolean(
        artA["picture.mp4"]?.sha256 && artA["picture.mp4"]?.sha256 === artB["picture.mp4"]?.sha256,
      ),
      rawPictureBitIdentical: Boolean(
        (artA["picture_raw.mp4"]?.sha256 || artA["picture.mp4"]?.sha256) &&
          (artA["picture_raw.mp4"]?.sha256 || artA["picture.mp4"]?.sha256) ===
            (artB["picture_raw.mp4"]?.sha256 || artB["picture.mp4"]?.sha256),
      ),
      audioBitIdentical: Boolean(
        artA["master.wav"]?.sha256 && artA["master.wav"]?.sha256 === artB["master.wav"]?.sha256,
      ),
      lufsDelta: deltaNum(lA?.integratedLufs, lB?.integratedLufs),
      lraDelta: deltaNum(lA?.lraLu, lB?.lraLu),
      truePeakDeltaDb: deltaNum(lA?.truePeakDbfs, lB?.truePeakDbfs),
      syncLagDeltaMs: deltaNum(qA.audio?.sync?.maxAbsoluteLagMs, qB.audio?.sync?.maxAbsoluteLagMs),
      worstContactDeltaMm: deltaNum(physA?.worstAbsGapMm, physB?.worstAbsGapMm),
      finishChanged: JSON.stringify(fA || null) !== JSON.stringify(fB || null),
      changedShots,
    },
  };
}

async function extractFrameRgbBuffer(filmPath, frameNum, maxWidth = 960) {
  const { stdout } = await exec(
    "ffmpeg",
    [
      ...FF_COMMON,
      "-i",
      filmPath,
      "-vf",
      `select='eq(n\\,${frameNum})',scale='min(${maxWidth},iw)':-2`,
      "-fps_mode",
      "passthrough",
      "-frames:v",
      "1",
      "-f",
      "image2pipe",
      "-vcodec",
      "png",
      "pipe:1",
    ],
    { ...EXEC_LIMITS, encoding: "buffer" },
  );
  if (!stdout || stdout.length < 32) {
    throw Object.assign(Error(`Frame ${frameNum} could not be extracted from ${path.basename(filmPath)}`), { status: 400 });
  }
  const { data, info } = await sharp(stdout).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, png: stdout };
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Compute exact per-frame pixel metrics (PSNR, MAE, changed pixel %) between two verified revision films
 * and render an inspectable comparison PNG (`mode`: `"diff"` 4x heatmap | `"side_by_side"` | `"wipe"`).
 */
export async function renderRevisionFrameCompare({
  filmPathA,
  filmPathB,
  labelA,
  labelB,
  frame,
  mode = "diff",
  split = 0.5,
  outPngPath = null,
}) {
  if (!Number.isInteger(frame) || frame < 0 || frame > 36000) {
    fail(`Invalid compare frame: ${frame}`);
  }
  if (!["diff", "side_by_side", "wipe"].includes(mode)) {
    fail(`Unsupported compare mode: ${mode} (expected diff|side_by_side|wipe)`);
  }
  const splitFrac = clamp(Number.isFinite(Number(split)) ? Number(split) : 0.5, 0.05, 0.95);

  const [imgA, imgBOrig] = await Promise.all([
    extractFrameRgbBuffer(filmPathA, frame, mode === "side_by_side" ? 640 : 960),
    extractFrameRgbBuffer(filmPathB, frame, mode === "side_by_side" ? 640 : 960),
  ]);

  let imgB = imgBOrig;
  if (imgB.width !== imgA.width || imgB.height !== imgA.height) {
    const resized = await sharp(imgBOrig.png)
      .resize(imgA.width, imgA.height, { fit: "fill" })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    imgB = { data: resized.data, width: resized.info.width, height: resized.info.height, png: imgBOrig.png };
  }

  const W = imgA.width;
  const H = imgA.height;
  const pxCount = W * H;
  let sumSq = 0;
  let sumAbs = 0;
  let maxDiff = 0;
  let changedPx = 0;

  const diffBuf = mode === "diff" ? Buffer.alloc(pxCount * 3) : null;
  for (let p = 0; p < pxCount; p++) {
    const o = p * 3;
    const dr = Math.abs(imgA.data[o] - imgB.data[o]);
    const dg = Math.abs(imgA.data[o + 1] - imgB.data[o + 1]);
    const db = Math.abs(imgA.data[o + 2] - imgB.data[o + 2]);
    sumSq += dr * dr + dg * dg + db * db;
    sumAbs += dr + dg + db;
    const mag = Math.max(dr, dg, db);
    if (mag > maxDiff) maxDiff = mag;
    if (mag >= 4) changedPx++;

    if (diffBuf) {
      // Darkened grayscale context of B + 4x amplified cyan->amber->magenta error heatmap
      const luma = Math.round((0.299 * imgB.data[o] + 0.587 * imgB.data[o + 1] + 0.114 * imgB.data[o + 2]) * 0.28);
      if (mag < 3) {
        diffBuf[o] = luma;
        diffBuf[o + 1] = luma;
        diffBuf[o + 2] = luma;
      } else {
        const amp = clamp(mag * 4, 0, 255);
        diffBuf[o] = clamp(luma + Math.round(amp * 1.0), 0, 255);
        diffBuf[o + 1] = clamp(luma + Math.round(amp < 128 ? amp * 0.85 : (255 - amp) * 0.9), 0, 255);
        diffBuf[o + 2] = clamp(luma + Math.round(amp < 128 ? 180 - amp : (amp - 128) * 1.6), 0, 255);
      }
    }
  }

  const mse = sumSq / (pxCount * 3);
  const psnrDb = mse <= 1e-9 ? 99.0 : round3(10 * Math.log10((255 * 255) / mse));
  const mae = round3(sumAbs / (pxCount * 3));
  const changedPct = round3((changedPx / pxCount) * 100);

  let outBuf;
  const barH = 34;
  if (mode === "diff") {
    const heatPng = await sharp(diffBuf, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
    const hdrSvg = Buffer.from(
      `<svg width="${W}" height="${H + barH}" xmlns="http://www.w3.org/2000/svg">
        <rect width="${W}" height="${H + barH}" fill="#0c111b"/>
        <text x="12" y="22" font-family="Menlo, Consolas, monospace" font-size="13" fill="#e2e8f0">${escapeXml(
          `DIFF 4x · f${frame} · PSNR ${psnrDb} dB · MAE ${mae} · ${changedPct}% px changed (max Δ${maxDiff})`,
        )}</text>
      </svg>`,
      "utf8",
    );
    outBuf = await sharp(hdrSvg).composite([{ input: heatPng, left: 0, top: barH }]).png().toBuffer();
  } else if (mode === "side_by_side") {
    const gap = 8;
    const totalW = W * 2 + gap;
    const [pngA, pngB] = await Promise.all([
      sharp(imgA.data, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer(),
      sharp(imgB.data, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer(),
    ]);
    const bgSvg = Buffer.from(
      `<svg width="${totalW}" height="${H + barH}" xmlns="http://www.w3.org/2000/svg">
        <rect width="${totalW}" height="${H + barH}" fill="#0c111b"/>
        <text x="12" y="22" font-family="Menlo, Consolas, monospace" font-size="13" fill="#93c5fd">${escapeXml(`A: ${labelA} · f${frame}`)}</text>
        <text x="${W + gap + 12}" y="22" font-family="Menlo, Consolas, monospace" font-size="13" fill="#86efac">${escapeXml(`B: ${labelB} · f${frame} (PSNR ${psnrDb} dB)`)}</text>
      </svg>`,
      "utf8",
    );
    outBuf = await sharp(bgSvg)
      .composite([
        { input: pngA, left: 0, top: barH },
        { input: pngB, left: W + gap, top: barH },
      ])
      .png()
      .toBuffer();
  } else {
    // Wipe split
    const splitX = Math.max(1, Math.min(W - 1, Math.round(W * splitFrac)));
    const wipeBuf = Buffer.alloc(pxCount * 3);
    for (let y = 0; y < H; y++) {
      const rowOff = y * W * 3;
      imgA.data.copy(wipeBuf, rowOff, rowOff, rowOff + splitX * 3);
      imgB.data.copy(wipeBuf, rowOff + splitX * 3, rowOff + splitX * 3, rowOff + W * 3);
      // 2px crisp white wipe divider
      for (let dx = -1; dx <= 0; dx++) {
        const cx = clamp(splitX + dx, 0, W - 1);
        const o = rowOff + cx * 3;
        wipeBuf[o] = 255;
        wipeBuf[o + 1] = 255;
        wipeBuf[o + 2] = 255;
      }
    }
    const wipePng = await sharp(wipeBuf, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
    const bgSvg = Buffer.from(
      `<svg width="${W}" height="${H + barH}" xmlns="http://www.w3.org/2000/svg">
        <rect width="${W}" height="${H + barH}" fill="#0c111b"/>
        <text x="12" y="22" font-family="Menlo, Consolas, monospace" font-size="13" fill="#e2e8f0">${escapeXml(
          `WIPE ${Math.round(splitFrac * 100)}% · A: ${labelA} | B: ${labelB} · f${frame} (PSNR ${psnrDb} dB)`,
        )}</text>
      </svg>`,
      "utf8",
    );
    outBuf = await sharp(bgSvg).composite([{ input: wipePng, left: 0, top: barH }]).png().toBuffer();
  }

  if (outPngPath) {
    await fs.mkdir(path.dirname(outPngPath), { recursive: true });
    await fs.writeFile(outPngPath, outBuf);
  }

  return {
    frame,
    mode,
    width: W,
    height: H,
    metrics: {
      psnrDb,
      mae,
      maxChannelDelta: maxDiff,
      changedPixelsPct: changedPct,
      identical: maxDiff === 0,
    },
    png: outBuf,
  };
}
