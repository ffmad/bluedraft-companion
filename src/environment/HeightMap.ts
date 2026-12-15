import type { Elevation } from "./document.ts";
import { clamp } from "./document.ts";

// PNGs are interpreted as luminance data. Numeric JSON grids retain metre values.
export async function loadElevation(f: File, extent: number): Promise<Elevation> {
  if (f.size > 16 * 1024 * 1024) throw Error("Choose a height map smaller than 16 MiB.");
  if (f.name.toLowerCase().endsWith(".json")) {
    const e = JSON.parse(await f.text());
    if (
      !Number.isInteger(e?.width) ||
      !Number.isInteger(e?.depth) ||
      Math.min(e.width, e.depth) < 2 ||
      Math.max(e.width, e.depth) > 768 ||
      !Array.isArray(e.heights) ||
      e.heights.length !== e.width * e.depth ||
      e.heights.some((h: any) => !Number.isFinite(h) || Math.abs(h) > 1e4)
    )
      throw Error("Provide a 2–768 sample grid with width, depth and heights in metres.");
    return { width: e.width, depth: e.depth, heights: e.heights.map((n: number) => +n.toFixed(4)) };
  }
  if (f.type !== "image/png") throw Error("Choose a greyscale PNG or a metric grid in JSON.");
  const head = new DataView(await f.slice(0, 24).arrayBuffer());
  if (
    head.byteLength !== 24 ||
    head.getUint32(0) !== 0x89504e47 ||
    head.getUint32(16) * head.getUint32(20) > 20000000
  )
    throw Error("Choose a valid PNG under 20 megapixels.");
  const image = await createImageBitmap(f, { colorSpaceConversion: "none" });
  const canvas = document.createElement("canvas");
  const factor = Math.min(1, 640 / Math.max(image.width, image.height));
  const width = (canvas.width = clamp(Math.round(image.width * factor), 2, 640)),
    depth = (canvas.height = clamp(Math.round(image.height * factor), 2, 640));
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(image, 0, 0, width, depth);
  image.close();
  const pixels = ctx.getImageData(0, 0, width, depth).data;
  const heights = [];
  for (let i = 0; i < pixels.length; i += 4)
    heights.push(
      +(((0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]) / 255) * extent).toFixed(4),
    );
  return { width, depth, heights };
}
