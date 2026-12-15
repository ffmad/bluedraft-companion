import type { Photo } from "./photos";
import type { StudyMatte } from "./shapeFit";

function bytes(value: string) {
  const str = atob(value);
  const array = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) array[i] = str.charCodeAt(i);
  return array;
}

// The source is the oriented, metadata-free study image. Only a deliberate
// action in the desk can create a capture. Never use a search result,
// inferred counterpart, or the third view reserved for checking a prediction.
export async function modelSource(
  photo: Photo,
  matte?: StudyMatte,
  flip = false,
  beforeResize?: (bitmap: ImageBitmap) => void,
): Promise<File> {
  const match = /^data:image\/(jpeg|png|webp);base64,/.exec(photo.dataUrl);
  if (!match) throw Error("Open a JPEG, PNG or WebP to build the model.");
  const original = bytes(photo.dataUrl.slice(match[0].length));
  const source = new File([original], "view." + (match[1] === "jpeg" ? "jpg" : match[1]), {
    type: "image/" + match[1],
  });
  if (photo.selection) {
    const hash = await crypto.subtle.digest("SHA-256", original);
    if (
      Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join("") !==
      photo.selection.source
    )
      throw Error("This outline belongs to a different photo.");
    if (!matte) matte = { alpha: bytes(photo.selection.mask), width: 96, height: 96 };
  }
  if (!matte && !flip) return source;
  const image = await createImageBitmap(source, { imageOrientation: "from-image" });
  try {
    const scale = Math.min(1, 1280 / Math.max(image.width, image.height));
    const w = Math.max(1, Math.round(image.width * scale)),
      h = Math.max(1, Math.round(image.height * scale));
    const canvas = new OffscreenCanvas(w, h),
      ctx = canvas.getContext("2d");
    if (!ctx) throw Error("This browser cannot prepare the image.");
    if (flip) {
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(image, 0, 0, w, h);
    if (scale < 1) beforeResize?.(image);
    if (matte) {
      const { width, height, alpha } = matte;
      if (
        width < 1 ||
        height < 1 ||
        width * height !== alpha.length ||
        !alpha.some((x) => x >= 128) ||
        !alpha.some((x) => x < 128)
      )
        throw Error("Check the outline before building.");
      const cutout = new OffscreenCanvas(width, height);
      const c = cutout.getContext("2d");
      if (!c) throw Error("This browser cannot prepare the outline.");
      const ink = c.createImageData(width, height);
      for (let i = 0; i < alpha.length; i++) ink.data[4 * i + 3] = alpha[i];
      c.putImageData(ink, 0, 0);
      ctx.globalCompositeOperation = "destination-in";
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(cutout, 0, 0, w, h);
    }
    return new File([await canvas.convertToBlob({ type: "image/png" })], "projection.png", {
      type: "image/png",
    });
  } finally {
    image.close();
  }
}
