// Local-only, long-lived photo worker. Only server-created paths cross this
// boundary. Query bytes are never passed as command arguments or logged.
import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { visionRoute } from "./vision-route.mjs";
import { randomUUID } from "node:crypto";
import { photoPrint } from "../packages/design-brain/photo-print.mjs";
import { hash } from "../packages/design-brain/embedding.mjs";

export const maxPhotoBytes = 12 * 1024 * 1024;
export const featureSpace = "vision.featureprint.r2.srgb.gray50.scalefill.unit_f32.v1";
export const dimension = 768;
// The only large response is a user-requested, metadata-free study image.
const maxReply = 640 * 1024;
const maxStudy = 4 * 1024 * 1024;
const maxOutstanding = 12;
const errorLabels = {
  image_dimensions_out_of_bounds: "Image dimensions exceed the local decoder limit.",
  unsupported_or_invalid_image: "Choose a valid JPEG, PNG, WebP or HEIC photo.",
  decode_failed: "This photo could not be decoded.",
  file_too_large: "Choose a smaller photo.",
  vision_failed: "The local vision encoder could not analyze this photo.",
};

export class RecognitionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function checkPhoto(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) throw new RecognitionError("Choose a photo.", 415);
  if (bytes.length > maxPhotoBytes) throw new RecognitionError("Choose a photo under 12 MB.", 413);
  const header = bytes.toString("latin1", 0, 12);
  if (
    !header.startsWith("\xff\xd8\xff") &&
    !header.startsWith("\x89PNG\r\n\x1a\n") &&
    !(header.startsWith("RIFF") && header.endsWith("WEBP")) &&
    !/^ftyp(heic|heix|mif1|hevc|avif)$/.test(header.slice(4))
  )
    throw new RecognitionError(errorLabels.unsupported_or_invalid_image, 415);
  return bytes;
}

export function fromUpload(item) {
  if (typeof item?.dataUrl !== "string" || item.dataUrl.length > Math.ceil((maxPhotoBytes * 4) / 3) + 64)
    throw new RecognitionError("Choose a photo under 12 MB.", 413);
  const prefix = /^data:image\/(?:jpe?g|png|webp|heic|heif|avif);base64,/i.exec(item.dataUrl);
  if (!prefix) throw new RecognitionError(errorLabels.unsupported_or_invalid_image, 415);
  return checkPhoto(Buffer.from(item.dataUrl.slice(prefix[0].length), "base64"));
}

export async function readPhoto(filename) {
  // Caller establishes the directory and the allowlist. Prevent a swap to a
  // symlink, pipe or an oversized file between metadata lookup and read.
  const file = await fs.open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxPhotoBytes || stat.size < 12)
      throw new RecognitionError("Choose a regular photo file under 12 MB.", 415);
    const bytes = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const { bytesRead } = await file.read(bytes, offset, stat.size - offset, offset);
      if (bytesRead === 0) throw new RecognitionError("Photo changed during analysis. Try again.", 409);
      offset += bytesRead;
    }
    return checkPhoto(bytes);
  } finally {
    await file.close();
  }
}

export const helperPath = () =>
  process.env.BLUEDRAFT_VISION_HELPER ||
  path.join(os.homedir(), ".bluedraft", "models", "vision", "bd-vision-encode");

const unavailable = () =>
  new RecognitionError(
    "Photo recognition is unavailable on this host. Run bluedraft-companion brain setup-vision on the local Mac.",
    503,
  );
const invalid = () => new RecognitionError("The local photo encoder returned incompatible features.", 502);

function unitVector(vector) {
  if (
    typeof vector !== "string" ||
    vector.length !== (dimension * 4 * 4) / 3 ||
    /[^A-Za-z0-9+/]/.test(vector)
  )
    throw invalid();
  const buf = Buffer.from(vector, "base64");
  if (buf.length !== dimension * 4) throw invalid();
  const v = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  let norm = 0;
  for (const x of v) norm += x * x;
  if (!Number.isFinite(norm) || Math.abs(norm - 1) > 0.001) throw invalid();
  return v;
}
const validBox = (box) =>
  Array.isArray(box) &&
  box.length === 4 &&
  box.every((n) => Number.isFinite(n) && n >= 0 && n <= 1) &&
  box[2] > 0 &&
  box[3] > 0 &&
  box[0] + box[2] <= 1.00001 &&
  box[1] + box[3] <= 1.00001;

function compositionOf(data) {
  if (data?.version !== "declutter-square-blur-v1") {
    throw new RecognitionError("Update the local Vision helper to reduce background distractions.", 503);
  }
  const { state, reason, box, embedding } = data;
  if (state === "applied" && reason === "cluttered_single_subject" && validBox(box)) {
    return { state, reason, box, vector: unitVector(embedding) };
  }
  const kept = [
    "uniform_background",
    "isolated_single_border_clipped",
    "subject_fills_frame",
    "subject_too_small",
    "subject_border_clipped",
    "subject_crop_too_small",
    "ambiguous_full_frame",
    "ambiguous_multi_object",
    "ambiguous_weak_or_fragmented",
    "no_foreground_detected",
  ];
  const failed = [
    "requires_macos_14_or_newer",
    "unsupported_os",
    "vision_failed",
    "composition_featureprint_failed",
  ];
  if (
    box != null ||
    embedding != null ||
    !(
      (state === "unchanged" && kept.includes(reason)) ||
      (state === "unavailable" && failed.includes(reason))
    )
  )
    throw invalid();
  return { state, reason };
}

function decoded(reply, options) {
  if (reply.ok !== true)
    throw new RecognitionError(errorLabels[reply.error] || "Could not analyze this photo.", 422);
  if (
    reply.space !== featureSpace ||
    reply.dimensions !== dimension ||
    ![reply.width, reply.height].every((x) => Number.isInteger(x) && x > 0 && x <= 16384) ||
    !Array.isArray(reply.features) ||
    reply.features.length > 6 ||
    reply.features[0]?.kind !== "whole"
  )
    throw invalid();
  const features = reply.features.map(({ box, kind, vector }, i) => {
    if (
      !["whole", "salient", "quadrant", "foreground"].includes(kind) ||
      !validBox(box) ||
      (!i && box.join(",") !== "0,0,1,1") ||
      typeof vector !== "string"
    )
      throw invalid();
    return { box, kind, vector: unitVector(vector) };
  });
  const output = { space: reply.space, width: reply.width, height: reply.height, features };
  if (options.composition) output.composition = compositionOf(reply.composition);
  if (options.raster) {
    const rgb = Buffer.from(reply.rgb96 || "", "base64");
    if (rgb.length !== 96 * 96 * 3) throw invalid();
    output.rgb = rgb;
    output.pixelKey = hash(rgb);
    output.print = photoPrint(rgb, reply.width, reply.height);
  }
  if (options.raster256 && reply.rgb256) {
    const rgb256 = Buffer.from(reply.rgb256, "base64");
    if (rgb256.length !== 256 * 256 * 3) throw invalid();
    output.rgb256 = rgb256;
  }
  if (options.detailRegions && reply.detailRegions !== "guided-v1")
    throw new RecognitionError("Update the local Vision helper to compare details.", 503);
  if (options.foreground) {
    const hint = reply.foreground;
    const boxOk = (box) =>
      Array.isArray(box) &&
      box.length === 4 &&
      box.every((n) => Number.isFinite(n) && n >= 0 && n <= 1) &&
      box[2] &&
      box[3] &&
      box[0] + box[2] <= 1.001 &&
      box[1] + box[3] <= 1.001;
    if (!hint || hint.version !== "vision-fg-instance-v1")
      throw new RecognitionError("Update the local Vision helper to suggest an outline.", 503);
    if (
      !Array.isArray(hint.instances) ||
      hint.instances.length > 8 ||
      !hint.instances.every((item) => boxOk(item.box))
    )
      throw invalid();
    const states = new Set([
      "isolated_single",
      "isolated_single_border_clipped",
      "ambiguous_multi_object",
      "no_foreground_detected",
      "ambiguous_full_frame",
      "ambiguous_weak_or_fragmented",
      "unsupported_os",
      "vision_failed",
    ]);
    if (!states.has(hint.status)) throw invalid();
    const mask = hint.mask96;
    if (
      mask != null &&
      (typeof mask !== "string" || mask.length !== 12288 || Buffer.from(mask, "base64").length !== 9216)
    )
      throw invalid();
    const plane = options.modelMask && hint.status === "isolated_single" ? reply.support384 : undefined;
    if (
      plane != null &&
      (typeof plane !== "string" || plane.length !== 24576 || !/^[A-Za-z0-9+/]+$/.test(plane))
    )
      throw invalid();
    output.foreground = {
      ...(plane ? { support384: plane } : {}),
      status: hint.status,
      mask: hint.status === "isolated_single" ? mask : undefined,
      boxes:
        hint.status === "ambiguous_multi_object"
          ? hint.instances.map((item) => item.box).sort((a, b) => a[0] - b[0] || a[1] - b[1])
          : [],
    };
  }
  if (options.studyImage) {
    if (!reply.studyImage)
      throw new RecognitionError(
        "Run bluedraft-companion brain setup-vision to enable the photo picker.",
        503,
      );
    const bytes = Buffer.from(reply.studyImage, "base64");
    if (bytes.length < 10 || bytes.length > maxStudy || bytes.readUInt16BE(0) !== 0xffd8) throw invalid();
    output.studyImage = bytes;
  }
  if (options.preview) {
    const jpeg = Buffer.from(reply.preview || "", "base64");
    if (jpeg.length < 10 || jpeg.length > 160 * 1024 || jpeg.readUInt16BE(0) !== 0xffd8) throw invalid();
    output.preview = jpeg;
  }
  return output;
}

// Backpressure bounds both the number of staged files and the private working
// set. A timed-out or malformed reply invalidates this worker, never the next.
export function createPhotoEncoder({ binary = helperPath(), idleMs = 45_000, timeoutMs = 15_000 } = {}) {
  let current,
    idle,
    closed = false,
    queued = 0;
  const pending = new Map();
  function stop(child, error) {
    if (!child || child !== current) return;
    clearTimeout(idle);
    current = null;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
    child.stdin.destroy();
    child.kill();
  }
  function start() {
    if (closed) throw unavailable();
    clearTimeout(idle);
    if (current) return current;
    const device = visionRoute(binary);
    const child = spawn(binary, [], {
      stdio: ["pipe", "pipe", "ignore"],
      env: {
        PATH: "/usr/bin:/bin",
        HOME: os.homedir(),
        TMPDIR: os.tmpdir(),
        ...device.env,
      },
    });
    current = child;
    let buffer = "";
    const fail = () => stop(child, unavailable());
    child.once("error", fail);
    child.once("close", fail);
    child.stdin.on("error", fail);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (current !== child) return;
      buffer += chunk;
      for (;;) {
        const end = buffer.indexOf("\n");
        const size = end === -1 ? buffer.length : end;
        if (
          size > maxReply &&
          (size > maxReply + Math.ceil((maxStudy * 4) / 3) ||
            ![...pending.values()].some((p) => p.options.studyImage))
        )
          return stop(child, invalid());
        if (end === -1) break;
        let reply;
        try {
          reply = JSON.parse(buffer.slice(0, end));
        } catch {
          return stop(child, invalid());
        }
        buffer = buffer.slice(end + 1);
        const entry = pending.get(reply?.id);
        if (!entry || (size > maxReply && !entry.options.studyImage)) return stop(child, invalid());
        pending.delete(reply.id);
        clearTimeout(entry.timer);
        try {
          const result = decoded(reply, entry.options);
          device.observe(reply);
          entry.resolve(result);
        } catch (e) {
          entry.reject(e instanceof RecognitionError ? e : invalid());
        }
        if (!pending.size) {
          idle = setTimeout(() => stop(child, unavailable()), idleMs);
          idle.unref();
        }
      }
    });
    return child;
  }
  async function encode(
    bytes,
    {
      regions = false,
      raster = true,
      raster256 = false,
      preview = false,
      studyImage = false,
      detailRegions = false,
      foreground = false,
      modelMask = false,
      composition = false,
    } = {},
  ) {
    if (closed) throw unavailable();
    checkPhoto(bytes);
    if (queued >= maxOutstanding)
      throw new RecognitionError("Photo analysis is busy. Try again in a moment.", 429);
    queued++;
    let dir;
    try {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), "bd-vision-"));
      const file = path.join(dir, "input");
      await fs.writeFile(file, bytes, { flag: "wx", mode: 0o600 });
      const child = start();
      const options = {
        regions,
        raster,
        raster256,
        preview,
        ...(studyImage ? { studyImage: true } : {}),
        ...(detailRegions ? { detailRegions: true } : {}),
        ...(foreground ? { foreground: true } : {}),
        ...(foreground && modelMask ? { modelMask: true } : {}),
        ...(composition ? { composition: true } : {}),
      };
      const id = randomUUID();
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => stop(child, new RecognitionError("Photo analysis timed out. Try again.", 504)),
          timeoutMs,
        );
        pending.set(id, { options, resolve, reject, timer });
        child.stdin.write(JSON.stringify({ id, path: file, ...options }) + "\n");
      });
    } finally {
      queued--;
      if (dir) await fs.rm(dir, { recursive: true, force: true });
    }
  }
  return {
    space: featureSpace,
    encode,
    close() {
      closed = true;
      stop(current, unavailable());
    },
  };
}
