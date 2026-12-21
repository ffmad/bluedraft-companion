// Local capture capabilities. Original media and rebuild inputs are private.
// Studio checks the origin before dispatch. No endpoint enumerates captures.
import { Readable } from "node:stream";
import { crc32 } from "node:zlib";
import { spatialType, spatialTransfer } from "../packages/project-runtime/spatial-transfer.mjs";
import { readLook, saveLook } from "./project-look.mjs";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { constants as zlib, createBrotliCompress, createGzip } from "node:zlib";

const execute = promisify(execFile);
const MiB = 1024 ** 2;
const photoLimit = 24 * MiB,
  videoLimit = 200 * MiB,
  jsonLimit = 8192;
const slots = ["primary", "detail", "side"];
const outputs = new Set([
  "object.glb",
  "room.glb",
  "scene.glb",
  "video.glb",
  "survey.glb",
  "combined.glb",
  "scene.json",
  "video.json",
  "track.json",
  "photo.json",
  "reference.png",
  "scene.bp.toml",
  "understanding.json",
]);
const route = /^\/api\/capture(?:\/([0-9a-f]{32})(?:\/([a-z.]+|source\/(?:primary|detail|side)))?)?$/;
const privateFile = { mode: 0o600, flag: "wx" };
// Only these fixed messages may cross the local runner boundary. Decoder
// diagnostics can include absolute paths and original camera metadata.
const problems = new Map([
  [
    "subject",
    "We couldn't separate the subject from its background. Tap the subject and retry, or use a clearer photo.",
  ],
  [
    "pan",
    "This clip looks like a pan. Walk sideways past the subject and keep nearby and distant details in view.",
  ],
  [
    "video",
    "Too few frames showed trackable detail and parallax. Move sideways slowly while keeping the scene in view.",
  ],
  ["object_video", "The clip could not be reconstructed. Keep one object in frame and move slowly around it in even light."],
  ["unclear_subject", "The outline was unclear. Tap inside the object on the first frame or film against a contrasting background."],
  ["insufficient_motion", "Too little change in viewpoint. Walk around the object so another side comes into view. Keep the whole object in frame."],
  ["unstable_tracking", "Tracking was lost. Move more slowly, keep the object in focus and avoid changing the zoom."],
  ["inconsistent_views", "The views disagree. Keep the object still and visible throughout one continuous camera move."],
  ["relative_motion", "The subject moved relative to the scene. Keep the object still while moving the camera smoothly around it."],
  ["no_surface", "Too few views agree on the surface. Record a wider arc in even light and keep the outline clear."],
  ["clip_length", "Trim the video to 2 minutes or less."],
  ["engine", "A recent BlueDraft executable is required. Install or update BlueDraft and try again."],
]);

class CaptureError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function requireValid(ok, message = "Invalid capture request.", status = 400) {
  if (!ok) throw new CaptureError(status, message);
}
function found(ok) {
  requireValid(ok, "Capture not found.", 404);
}
function json(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}
function parse(text) {
  requireValid(typeof text === "string" && Buffer.byteLength(text) <= jsonLimit, "Invalid capture options.");
  try {
    return JSON.parse(text);
  } catch {
    throw new CaptureError(400, "Invalid JSON.");
  }
}

function validate(options, patch = false) {
  requireValid(options && typeof options === "object" && !Array.isArray(options));
  const between = (v, a, b) => Number.isFinite(v) && v >= a && v <= b;
  if (!patch) requireValid(["room", "object", "video", "object-video"].includes(options.kind), "Choose a capture kind.");
  for (const [key, value] of Object.entries(options)) {
    if (key === "kind" && !patch) continue;
    if (options.kind === "object-video") requireValid(key === "seed", "Only the first frame can be marked.");
    if (["seed", "detailSeed", "placement"].includes(key)) {
      requireValid(
        Array.isArray(value) && value.length === 2 && value.every((v) => between(v, 0, 1)),
        "Select a point inside the image.",
      );
    } else if (key === "widthMm") {
      requireValid(between(value, 1, 100000), "Width must be 1 to 100000 mm.");
    } else if (key === "thickness") {
      requireValid(between(value, 0.2, 3), "Thickness must be 0.2 to 3.");
    } else throw new CaptureError(400, "Unexpected capture option.");
  }
  return options;
}

// Count received bytes as well as checking Content-Length for chunked clients.
async function body(req, multipart, look = false) {
  const type = req.headers["content-type"] || "";
  const expected = multipart ? "multipart/form-data" : "application/json";
  requireValid(type.split(";")[0].trim().toLowerCase() === expected, "Unexpected request type.", 415);
  const max = multipart ? videoLimit + 2 * photoLimit + 65536 : jsonLimit;
  const check = (n) => requireValid(n <= max, "Capture request is too large.", 413);
  check(Number(req.headers["content-length"] || 0));
  async function* limited() {
    let n = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      n += chunk.length;
      check(n);
      yield chunk;
    }
  }
  const response = new Response(limited(), { headers: { "Content-Type": type } });
  if (look) return parse(await response.text());
  if (!multipart) return validate(parse(await response.text()), true);
  try {
    return await response.formData();
  } catch (error) {
    if (error instanceof CaptureError) throw error;
    throw new CaptureError(400, "Invalid multipart upload.");
  }
}

// Select decoder and generated extension from the bytes, never the supplied name.
function extension(bytes, video) {
  const tag = (at) => bytes.toString("latin1", at, at + 4);
  if (tag(4) === "ftyp") {
    const brand = tag(8);
    if (!video && /^(heic|heix|hevc|hevx|heif|mif1|msf1)$/.test(brand)) return "heic";
    if (video && brand === "qt  ") return "mov";
    if (video && /^(isom|iso[2-9]|mp4[12]|avc1|M4V |dash|MSNV)$/.test(brand)) return "mp4";
  }
  if (video) {
    if (bytes.readUInt32BE(0) === 0x1a45dfa3 && bytes.includes("webm")) return "webm";
    throw new CaptureError(415, "Choose an MP4, MOV or WebM clip.");
  }
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "jpg";
  if (bytes.readBigUInt64BE(0) === 0x89504e470d0a1a0an) return "png";
  if (tag(0) === "RIFF" && tag(8) === "WEBP") return "webp";
  throw new CaptureError(415, "Choose a JPEG, PNG, WebP or HEIC photo.");
}

async function saveUpload(dir, form, sideOnly = false) {
  for (const key of form.keys()) {
    requireValid(
      (sideOnly ? ["side", "options"] : [...slots, "options"]).includes(key) && form.getAll(key).length === 1,
      "Unexpected or repeated capture field.",
    );
  }
  const options = validate(parse(form.get("options")), sideOnly);
  if (sideOnly) requireValid(form.has("side"), "Choose a side image.");
  if (options.kind === "object-video")
    requireValid(!form.has("detail") && !form.has("side"), "Choose one object video.");
  const files = {};
  for (const key of slots) {
    if (!form.has(key) && (sideOnly || key !== "primary")) continue;
    const file = form.get(key);
    requireValid(
      file instanceof File && file.size >= 12 && !/[\\/\0]/.test(file.name),
      "Choose a valid capture file.",
    );
    const video = key === "primary" && (options.kind === "video" || options.kind === "object-video");
    requireValid(
      file.size <= (video ? videoLimit : photoLimit),
      video ? "Video exceeds 200 MiB." : "Photo exceeds 24 MiB.",
      413,
    );
    const ext = extension(Buffer.from(await file.slice(0, 256).arrayBuffer()), video);
    const source = path.join(dir, key + "." + ext);
    await fs.writeFile(source, file.stream(), privateFile);
    files[key] = ext;
    if (ext === "heic") {
      requireValid(process.platform === "darwin", "Convert this HEIC photo to JPEG first.", 415);
      const jpeg = path.join(dir, key + ".jpg");
      try {
        await execute("/usr/bin/sips", ["-s", "format", "jpeg", source, "--out", jpeg], { timeout: 30000 });
        await fs.chmod(jpeg, 0o600);
        await fs.unlink(source);
      } catch {
        throw new CaptureError(415, "Could not convert this HEIC photo. Try JPEG.");
      }
      files[key] = "jpg";
    }
  }
  return { options, files };
}

async function directory(dir) {
  const entry = await fs.lstat(dir).catch(() => null);
  found(entry?.isDirectory());
  return dir;
}

// All callers supply literal names or names derived from fixed allowlists.
async function regular(file) {
  const entry = await fs.lstat(file).catch(() => null);
  found(entry?.isFile() && entry.nlink === 1);
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  return handle;
}
async function readRecord(dir, name) {
  const handle = await regular(path.join(dir, name));
  try {
    return JSON.parse(await handle.readFile("utf8"));
  } finally {
    await handle.close();
  }
}
function sourceName(files, key) {
  const ext = files?.[key];
  found(["jpg", "png", "webp", "mov", "mp4", "webm"].includes(ext));
  return key + "." + ext;
}
async function rebuild(dir, previous, changes) {
  const { options, files } = await readRecord(previous, ".inputs.json");
  const profile = changes instanceof FormData ? await saveUpload(dir, changes, true) : null;
  if (profile) {
    requireValid(options.kind === "object" || files.detail, "A profile requires an object.");
    changes = profile.options;
  }
  found(files?.primary);
  for (const slot of slots) {
    if (slot === "side" && profile) {
      files.side = profile.files.side;
      continue;
    }
    if (!files[slot]) continue;
    const name = sourceName(files, slot);
    const input = await regular(path.join(previous, name));
    await pipeline(
      input.createReadStream(),
      createWriteStream(path.join(dir, name), { flags: "wx", mode: 0o600 }),
    );
  }
  const prior = readLook({dir:previous,canDelete:true});
  if (prior.look) saveLook({dir,canDelete:true}, undefined, {revision:"new",look:prior.look});
  return { files, options: validate({ ...options, ...changes }) };
}

async function build(req, root, previous, run, transfer, extra = {}) {
  const sideUpdate = previous && req.headers["content-type"]?.startsWith("multipart/form-data");
  const payload = await body(req, !previous || sideUpdate);
  if (!previous && payload.has("study") && !await transfer?.redeem(payload))
    throw new CaptureError(410,"Please upload the complete image.");
  const id = randomBytes(16).toString("hex");
  const dir = path.join(root, id);
  await fs.mkdir(dir, { mode: 0o700 });
  try {
    const inputs = previous ? await rebuild(dir, previous, payload) : await saveUpload(dir, payload);
    const paths = {};
    for (const slot of slots) {
      if (inputs.files[slot]) paths[slot] = path.join(dir, sourceName(inputs.files, slot));
    }
    await fs.writeFile(path.join(dir, ".inputs.json"), JSON.stringify(inputs), privateFile);
    let result;
    try {
      result = await run({ dir, ...paths, options: inputs.options, brain: extra.brain || null, brainScope: extra.brainScope || null });
    } catch (error) {
      const message = problems.get(error?.captureProblem);
      if (message) throw new CaptureError(422, message);
      throw error;
    }
    const manifest = { ...result, id };
    await fs.writeFile(path.join(dir, ".manifest.json"), JSON.stringify(manifest), privateFile);
    return manifest;
  } catch (error) {
    await fs.rm(dir, { recursive: true, force: true });
    throw error;
  }
}

async function preview(res, dir, slot) {
  const { files } = await readRecord(dir, ".inputs.json");
  found(["jpg", "png", "webp"].includes(files[slot]));
  const source = path.join(dir, sourceName(files, slot));
  const handle = await regular(source);
  await handle.close();
  // Decode one still, autorotate and omit metadata. Never send the original.
  try {
    const { stdout } = await execute(
      "ffmpeg",
      [
        "-nostdin",
        "-loglevel",
        "error",
        "-protocol_whitelist",
        "file",
        "-f",
        "image2",
        "-pattern_type",
        "none",
        "-i",
        source,
        "-frames:v",
        "1",
        "-vf",
        "scale='min(1600,iw)':'min(1600,ih)':force_original_aspect_ratio=decrease",
        "-map_metadata",
        "-1",
        "-q:v",
        "3",
        "-c:v",
        "mjpeg",
        "-f",
        "image2pipe",
        "pipe:1",
      ],
      { encoding: "buffer", maxBuffer: 8 * MiB, timeout: 20000 },
    );
    if (!stdout.length) throw Error();
    res.writeHead(200, { "Content-Type": "image/jpeg" });
    res.end(stdout);
  } catch {
    throw new CaptureError(422, "Unable to generate this photo preview.");
  }
}

// Keep local disk-to-browser reads cheap. For remote captures stream a lossless
// response from the already-checked handle, without caching private model bytes.
function captureEncoding(req) {
  const host = req.headers.host || "";
  if (
    /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host) &&
    !req.headers["x-forwarded-host"] &&
    !req.headers["x-forwarded-for"] &&
    !req.headers.forwarded
  ) {
    return null;
  }
  const accepted = new Map();
  for (const entry of (req.headers["accept-encoding"] || "").split(",")) {
    const match = /^\s*(br|gzip|identity|\*)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/i.exec(entry);
    if (match) accepted.set(match[1].toLowerCase(), Number(match[2] ?? 1));
  }
  const br = accepted.get("br") ?? accepted.get("*") ?? 0;
  const gzip = accepted.get("gzip") ?? accepted.get("*") ?? 0;
  const best = Math.max(br, gzip);
  if (!best || best < (accepted.get("identity") ?? 0)) return null;
  return br >= gzip ? "br" : "gzip";
}

// One bit per GLB triangle, LSB first. Pose records, masks, source frame
// indices and stereo evidence never leave the private observations folder.
async function photoCoverage(req, dir, object) {
  const digest = req.headers["x-capture-sha256"];
  const count = object.triangles;
  if (!/^[0-9a-f]{64}$/.test(digest) || String(count) !== req.headers["x-capture-triangles"]) return;
  const folder = await directory(path.join(dir, "observations"));
  const index = await readRecord(folder, "index.json");
  const { faces, frames } = index;
  if (index.schema !== "bluedraft.observations.v1" || index.glb_sha256 !== digest ||
      faces?.path !== "faces.bin" || faces.count !== count || faces.stride !== 7 ||
      faces.order !== "GLB triangles" || faces.fields?.at(-1) !== "source_index_u8" || faces.no_source !== 255 ||
      !Array.isArray(frames) || frames.length !== object.frames.length ||
      frames.some((f, i) => f.frame_index !== object.frames[i])) return;
  const mesh = await regular(path.join(dir, "object.glb"));
  const hash = createHash("sha256");
  for await (const bytes of mesh.createReadStream()) hash.update(bytes);
  if (hash.digest("hex") !== digest) return;
  const file = await regular(path.join(folder, "faces.bin"));
  try {
    if ((await file.stat()).size !== count * 7) return;
    const records = await file.readFile();
    if (createHash("sha256").update(records).digest("hex") !== faces.sha256) return;
    const bits = Buffer.alloc(Math.ceil(count / 8));
    for (let i = 0; i < count; i++) {
      const source = records[i * 7 + 6];
      if (source === 255) continue;
      if (source >= frames.length) return;
      bits[i >> 3] |= 1 << (i & 7);
    }
    return bits;
  } finally {
    await file.close();
  }
}

async function serve(req, res, dir, name) {
  if (!name) return json(res, 200, await readRecord(dir, ".manifest.json"));
  if (name.startsWith("source/")) return preview(res, dir, name.slice(7));
  if (name === "coverage") {
    const capture = await readRecord(dir, ".manifest.json");
    found(capture.kind === "object-video" && capture.objectVideo?.status === "ok");
    const bits = await photoCoverage(req, dir, capture.objectVideo).catch(() => null);
    if (!bits) return res.writeHead(204).end();
    return res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": bits.length }).end(bits);
  }
  found(outputs.has(name));
  // An object clip's raw video.json includes camera tracks and private frame
  // references. Only expose its filtered summary and the original model.
  if (name !== "object.glb" && name !== "scene.json")
    found((await readRecord(dir, ".inputs.json")).options?.kind !== "object-video");
  const file = await regular(path.join(dir, name));
  const type =
    name === "reference.png"
      ? "image/png"
      : name.endsWith(".glb")
        ? "model/gltf-binary"
        : name.endsWith(".json")
          ? "application/json"
          : "application/toml";
  const { size } = await file.stat();
  const encoding = size >= 16384 && /\.(glb|json)$/.test(name) && captureEncoding(req);
  res.setHeader("Content-Type", type);
  res.setHeader("Vary", name.endsWith(".glb") ? "Accept-Encoding, Accept" : "Accept-Encoding");
  if (!encoding) {
    res.writeHead(200, { "Content-Length": size });
    return pipeline(file.createReadStream(), res);
  }
  // Only an explicit viewer request may receive the reversible predictor.
  // Cap memory/CPU and keep the stream path for unrelated or larger assets.
  let packet;
  if (name.endsWith(".glb") && req.headers.accept === spatialType && size <= 8 * MiB) {
    const data = Buffer.allocUnsafe(size);
    try {
      const {bytesRead} = await file.read(data,0,size,0);
      if (bytesRead === size) {
        const crc = crc32(data).toString(16).padStart(8,"0");
        if (spatialTransfer(data,false)) {
          packet = data;
          res.setHeader("Content-Type",spatialType);
          res.setHeader("X-Spatial-CRC32",crc);
        }
      }
    } catch { /* reread the original, never a partial transform */ }
    if (packet) await file.close();
  }
  const encoder =
    encoding === "br"
      ? createBrotliCompress({ params: { [zlib.BROTLI_PARAM_QUALITY]: !packet && name.endsWith(".glb") ? 5 : 4 } })
      : createGzip({ level: 3 });
  res.writeHead(200, { "Content-Encoding": encoding });
  await pipeline(packet ? Readable.from([packet]) : file.createReadStream({start:0}), encoder, res);
}

export async function captureRoute(req, res, { store, run, warm, transfer, pathname, brain = null, brainScope = null }) {
  if (pathname !== "/api/capture" && !pathname.startsWith("/api/capture/")) return false;
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Referrer-Policy", "no-referrer");
  try {
    if (warm && pathname === "/api/capture/warm" && req.method === "POST") {
      requireValid(
        req.headers["x-capture-warm"] === "1" &&
          !req.headers["transfer-encoding"] &&
          !Number(req.headers["content-length"] || 0),
      );
      void warm();
      res.writeHead(204);
      res.end();
      return true;
    }
    const match = route.exec(pathname);
    found(match && req.url.split("?")[0] === pathname);
    const [, id, name] = match;
    const create = req.method === "POST" && (!id || name === "rebuild");
    const get = req.method === "GET" && id;
    const look = !!id && name==="look" && (get || req.method==="PUT");
    found(create || get || look);
    const root = path.resolve(store);
    if (create && !id) await fs.mkdir(root, { recursive: true, mode: 0o700 });
    await directory(root);
    const dir = id && (await directory(path.join(root, id)));
    if (look) {
      await directory(dir);
      const project={dir,canDelete:true};
      try {
        json(res,200,get ? readLook(project) : saveLook(project,undefined,await body(req,false,true)));
      } catch(error) {
        if (!error.status) throw error;
        throw new CaptureError(error.status,error.message);
      }
    } else if (create) json(res, 200, await build(req, root, dir, run, transfer, { brain, brainScope }));
    else await serve(req, res, dir, name);
  } catch (error) {
    req.resume();
    if (res.headersSent) res.destroy();
    else if (error?.code === "ENOSPC" || error?.code === "EDQUOT" || error?.captureProblem === "storage")
      json(res, 507, { error: "Insufficient storage on the Bluedraft computer. Free some disk space and retry." });
    else if (error instanceof CaptureError) json(res, error.status, { error: error.message });
    else json(res, 500, { error: "Local capture processing failed. Check the media and try again." });
  }
  return true;
}
