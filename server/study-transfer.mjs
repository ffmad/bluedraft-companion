import { resizeDelta } from "../packages/project-runtime/cutout-delta.mjs";
// A private, single-use handoff from a direct photo upload to a deliberate
// Build. No source files, query index, browser history or catalogue entries.
// The short-lived in-memory envelope can only be opened with the random key
// sent back in the uploading tab's no-store response.
import { createCipheriv, createDecipheriv, randomBytes, createHash } from "node:crypto";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

const unpack = promisify(gunzip);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hex = /^[a-f0-9]{64}$/;
const maxBytes = 4 * 1024 * 1024;
const maxBase64 = Math.ceil((maxBytes * 4) / 3) + 4;
const ttl = 20_000;

let codec;
function imageCodec() {
  if (codec) return codec;
  // Use the optional host codec if present. The bundled glTF image pipeline
  // also ships Sharp. If neither works we use the ordinary upload untouched.
  const local = createRequire(import.meta.url);
  try {
    codec = local("sharp");
  } catch {
    const pipeline = createRequire(local.resolve("@gltf-transform/functions"));
    codec = createRequire(pipeline.resolve("ndarray-pixels"))("sharp");
  }
  return codec;
}

function matchesFormat(bytes, format) {
  if (format === "png") {
    return bytes.length >= 8 && bytes.readBigUInt64BE(0) === 0x89504e470d0a1a0an;
  }
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

export function studyTransfer({ now = Date.now } = {}) {
  const envelopes = new Map();
  function remove(id) {
    const envelope = envelopes.get(id);
    if (envelope) {
      clearTimeout(envelope.timer);
      envelopes.delete(id);
    }
    return envelope;
  }
  function offer(body) {
    if (body?.images?.length !== 1 || body.modelSupport !== true || body.assetId) return;
    const item = body.images[0];
    if (
      !item ||
      item.reference ||
      item.libraryRef ||
      item.selection ||
      item.parent ||
      item.libraryOrigin ||
      item.sourceHash
    )
      return;
    const match = typeof item.dataUrl === "string" && /^data:image\/(jpeg|png);base64,/.exec(item.dataUrl);
    if (!match) return;
    const b64 = item.dataUrl.slice(match[0].length);
    if (b64.length < 21844 || b64.length > maxBase64) return;
    const bytes = Buffer.from(b64, "base64");
    if (bytes.length < 16384 || bytes.length > maxBytes || !matchesFormat(bytes, match[1])) return;
    const key = randomBytes(32);
    const id = sha(key);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const sealed = Buffer.concat([cipher.update(bytes), cipher.final()]);
    if (envelopes.size >= 4) remove(envelopes.keys().next().value);
    envelopes.set(id, {
      iv,
      sealed,
      tag: cipher.getAuthTag(),
      until: now() + ttl,
      timer: setTimeout(() => remove(id), ttl).unref(),
    });
    return key.toString("hex");
  }
  async function redeem(form) {
    // Nothing here can write. A stale ticket, modified source, changed mask,
    // decoder difference or unsupported platform all ask for a normal upload.
    const key = form.get("study");
    if (typeof key !== "string" || !hex.test(key)) return false;
    const secret = Buffer.from(key, "hex");
    const entry = remove(sha(secret));
    if (!entry || entry.until <= now()) return false;
    try {
      const claim = form.get("pixels");
      const file = form.get("primary");
      if (
        typeof claim !== "string" ||
        !hex.test(claim) ||
        !(file instanceof File) ||
        file.size > maxBytes ||
        [...form.keys()].sort().join() !== "options,pixels,primary,study" ||
        JSON.parse(form.get("options"))?.kind !== "object"
      )
        return false;
      const decipher = createDecipheriv("aes-256-gcm", secret, entry.iv);
      decipher.setAuthTag(entry.tag);
      const source = Buffer.concat([decipher.update(entry.sealed), decipher.final()]);
      let output, name;
      if (file.size === 0) {
        if (sha(source) !== claim) return false;
        output = source;
        name = source[0] === 137 ? "view.png" : "view.jpg";
      } else {
        output = await restoreCutout(source, Buffer.from(await file.arrayBuffer()), claim);
        if (!output) return false;
        name = "cutout.png";
      }
      form.delete("pixels");
      form.delete("study");
      form.set("primary", new File([output], name));
      return true;
    } catch {
      return false;
    }
  }
  return { offer, redeem };
}

const maxPixels = 1280 * 1280;
async function restoreCutout(bytes, packet, hash) {
  // Opaque pixels reuse the source or its resized prediction plus signed residuals.
  // Fractional edges carry the exact straight-alpha RGB values as well as alpha.
  const patch = await unpack(packet, { maxOutputLength: 8 + maxPixels * 4 });
  if (patch.length < 8) return;
  const width = patch.readUInt32LE(0),
    height = patch.readUInt32LE(4);
  if (!width || !height || width > 1280 || height > 1280 || patch.length !== 8 + width * height * 4) return;
  const sharp = imageCodec();
  const input = sharp(bytes, { limitInputPixels: 1600 * 1600, failOn: "warning" });
  const metadata = await input.metadata();
  const swapped = metadata.orientation >= 5 && metadata.orientation <= 8;
  const srcWidth = swapped ? metadata.height : metadata.width;
  const srcHeight = swapped ? metadata.width : metadata.height;
  if (metadata.depth !== "uchar" || !["png", "jpeg"].includes(metadata.format)) return;
  const oriented = metadata.orientation && metadata.orientation !== 1 ? input.rotate() : input;
  let rgba = await oriented.toColourspace("srgb").ensureAlpha().raw().toBuffer();
  if (srcWidth !== width || srcHeight !== height) {
    if (!resizeDelta(rgba, srcWidth, srcHeight, patch.subarray(8), width, height, true)) return;
    rgba = patch.subarray(8);
  } else {
    if (rgba.length !== patch.length - 8) return;
    for (let i = 0; i < rgba.length; i += 4) {
      if (patch[i + 11] === 255) continue;
      if (!patch[i + 11]) rgba.writeUInt32LE(0, i);
      else rgba.writeUInt32LE(patch.readUInt32LE(i + 8), i);
    }
  }
  if (sha(rgba) !== hash) return;
  return sharp(rgba, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 2 })
    .toBuffer();
}
