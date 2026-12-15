import { resizeDelta } from "../../packages/project-runtime/cutout-delta.mjs";
// A ticket lives for just this view. The API refuses an expired token or
// a single mismatching pixel before allocating any capture. Then resend the
// existing full upload. Do not retry after a network or build failure.
export type Ticket = { key: string; until: number };

const sha = async (source: ArrayBuffer) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", source)), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");

// Decode straight 8-bit RGBA PNG pixels directly from IDAT without passing
// through a premultiplied 2D canvas, and bail out on any color-profile, gamma,
// orientation, animation or bit-depth feature that re-encoding would alter.
async function decodeSafeRgbaPng(
  bytes: Uint8Array,
): Promise<{ width: number; height: number; data: Uint8Array } | undefined> {
  if (bytes.length < 33) return;
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0,
    height = 0,
    seenIhdr = false,
    seenIend = false;
  const idats: Uint8Array[] = [];
  for (let pos = 8; pos + 12 <= bytes.length; ) {
    const len = view.getUint32(pos);
    const dataStart = pos + 8;
    const end = dataStart + len + 4;
    if (end > bytes.length) return;
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    if (!seenIhdr) {
      if (type !== "IHDR" || len !== 13) return;
      width = view.getUint32(dataStart);
      height = view.getUint32(dataStart + 4);
      const bitDepth = bytes[dataStart + 8];
      const colorType = bytes[dataStart + 9];
      const compression = bytes[dataStart + 10];
      const filter = bytes[dataStart + 11];
      const interlace = bytes[dataStart + 12];
      if (
        !width ||
        !height ||
        width > 1280 ||
        height > 1280 ||
        bitDepth !== 8 ||
        colorType !== 6 ||
        compression !== 0 ||
        filter !== 0 ||
        interlace !== 0
      )
        return;
      seenIhdr = true;
    } else if (type === "IDAT") {
      idats.push(bytes.subarray(dataStart, dataStart + len));
    } else if (type === "IEND") {
      seenIend = true;
      break;
    } else if (
      type === "iCCP" ||
      type === "cICP" ||
      type === "cHRM" ||
      type === "eXIf" ||
      type === "tRNS" ||
      type === "acTL" ||
      type === "fcTL"
    ) {
      return;
    } else if (type === "gAMA") {
      if (len !== 4 || view.getUint32(dataStart) !== 45455) return;
    }
    pos = end;
  }
  if (!seenIhdr || !seenIend || !idats.length) return;
  const stride = width * 4;
  const expected = height * (1 + stride);
  const inflated = new Uint8Array(expected);
  const reader = new Blob(idats as BlobPart[])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"))
    .getReader();
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > expected) {
        await reader.cancel();
        return;
      }
      inflated.set(value, offset);
      offset += value.length;
    }
  } catch {
    return;
  } finally {
    reader.releaseLock();
  }
  if (offset !== expected) return;
  const data = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const src = y * (1 + stride);
    const dst = y * stride;
    const filter = inflated[src];
    if (filter === 0) {
      data.set(inflated.subarray(src + 1, src + 1 + stride), dst);
    } else if (filter === 1) {
      for (let x = 0; x < stride; x++) {
        const left = x >= 4 ? data[dst + x - 4] : 0;
        data[dst + x] = (inflated[src + 1 + x] + left) & 255;
      }
    } else if (filter === 2) {
      for (let x = 0; x < stride; x++) {
        const up = y > 0 ? data[dst - stride + x] : 0;
        data[dst + x] = (inflated[src + 1 + x] + up) & 255;
      }
    } else if (filter === 3) {
      for (let x = 0; x < stride; x++) {
        const left = x >= 4 ? data[dst + x - 4] : 0;
        const up = y > 0 ? data[dst - stride + x] : 0;
        data[dst + x] = (inflated[src + 1 + x] + ((left + up) >>> 1)) & 255;
      }
    } else if (filter === 4) {
      for (let x = 0; x < stride; x++) {
        const a = x >= 4 ? data[dst + x - 4] : 0;
        const b = y > 0 ? data[dst - stride + x] : 0;
        const c = x >= 4 && y > 0 ? data[dst - stride + x - 4] : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a),
          pb = Math.abs(p - b),
          pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        data[dst + x] = (inflated[src + 1 + x] + pr) & 255;
      }
    } else {
      return;
    }
  }
  return { width, height, data };
}

export async function cutoutTransfer(
  ticket: Ticket,
  primary: File,
  cutout: boolean,
  beforeResize?: ImageData,
): Promise<FormData | undefined> {
  if (ticket.until <= Date.now() || !globalThis.crypto?.subtle) return;
  const form = new FormData();
  form.set("study", ticket.key);
  form.set("options", JSON.stringify({ kind: "object" }));
  if (!cutout) {
    form.set("pixels", await sha(await primary.arrayBuffer()));
    form.set("primary", new Blob([]), "source");
    return form;
  }
  if (typeof CompressionStream === "undefined" || typeof DecompressionStream === "undefined") return;
  const decoded = await decodeSafeRgbaPng(new Uint8Array(await primary.arrayBuffer()));
  if (!decoded) return;
  const { width, height, data } = decoded;
  const packet = new Uint8Array(8 + data.length);
  new DataView(packet.buffer).setUint32(0, width, true);
  new DataView(packet.buffer).setUint32(4, height, true);
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a === 0) {
      if ((data[i] | data[i + 1] | data[i + 2]) !== 0) return;
    } else if (a < 255 || beforeResize) {
      packet[i + 8] = data[i];
      packet[i + 9] = data[i + 1];
      packet[i + 10] = data[i + 2];
    }
    packet[i + 11] = a;
  }
  if (
    beforeResize &&
    !resizeDelta(
      beforeResize.data,
      beforeResize.width,
      beforeResize.height,
      packet.subarray(8),
      width,
      height,
      false,
    )
  )
    return;
  const stream = new Blob([packet]).stream().pipeThrough(new CompressionStream("gzip"));
  const [compressed, digest] = await Promise.all([
    new Response(stream).blob(),
    sha(data.buffer as ArrayBuffer),
  ]);
  if (compressed.size >= primary.size || ticket.until <= Date.now()) return;
  form.set("pixels", digest);
  form.set("primary", compressed, "edges");
  return form;
}
