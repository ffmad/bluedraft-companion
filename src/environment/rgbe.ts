// Radiance scanlines. Emit four literal channels so even rows beginning with
// 2,2,... in a dark sky can't be mistaken for an RLE prefix by other readers.
export function packRadiance(bytes: Uint8Array, w: number, h: number) {
  if (w < 8 || w > 32767 || !Number.isInteger(w) || !Number.isInteger(h) || h < 1 || bytes.length !== w * h * 4)
    throw Error("Invalid sky resolution.");
  const head = new TextEncoder().encode("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y " + h + " +X " + w + "\n");
  const out = new Uint8Array(head.length + h * (4 + 4 * (w + Math.ceil(w / 128))));
  out.set(head);
  let p = head.length;
  for (let y = 0; y < h; y++) {
    out[p++] = 2;
    out[p++] = 2;
    out[p++] = w >> 8;
    out[p++] = w & 255;
    for (let c = 0; c < 4; c++)
      for (let x = 0; x < w; x += 128) {
        const n = Math.min(128, w - x);
        out[p++] = n;
        let start = 4 * (w * y + x) + c;
        for (let k = 0; k < n; k++, start += 4) out[p++] = bytes[start];
      }
  }
  return out;
}
