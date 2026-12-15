export type CaptureKind = "object" | "room" | "video" | "object-video";
export type Point = [number, number];
export type CapturePayload = {
  kind: CaptureKind;
  primary: File;
  detail?: File;
  side?: File;
  widthMm?: number;
  seed?: Point;
  detailSeed?: Point;
  placement?: Point;
};

export const videoSeconds = 120;
export const videoBytes = 200 * 1024 ** 2;
export const photoBytes = 24 * 1024 ** 2;
export const photoTypes = "image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif";
export const videoTypes = "video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm";

export function fileProblem(file: File, video: boolean): string {
  if (!file.size) return "This file is empty. Choose another capture.";
  const types = (video ? videoTypes : photoTypes).split(",");
  if (!types.includes(file.type.toLowerCase()) && !types.some(ext => ext.startsWith(".") && file.name.toLowerCase().endsWith(ext))) {
    return video ? "Choose an MP4, MOV or WebM clip." : "Choose a JPEG, PNG, WebP or HEIC photo.";
  }
  if (video && file.size > videoBytes) return "Choose a video up to 200 MiB.";
  if (!video && file.size > photoBytes) return "Choose a photo up to 24 MiB.";
  return "";
}

export function capturePayload(
  kind: CaptureKind,
  first?: { file: File; point?: Point },
  second?: { file: File; point?: Point },
  width?: number,
): CapturePayload | null {
  if (!first) return null;
  const result: CapturePayload = { kind, primary: first.file };
  if (kind === "object" || kind === "object-video") {
    if (first.point) result.seed = first.point;
    if (kind === "object-video") return result;
    if (second) result.side = second.file;
  } else if (second) {
    result.detail = second.file;
    if (second.point) result.detailSeed = second.point;
    if (kind === "room" && first.point) result.placement = first.point;
  }
  if (width !== undefined && (kind === "object" || second)) {
    if (!Number.isFinite(width) || width < 1 || width > 100000) return null;
    result.widthMm = width;
  }
  return result;
}

export type Quality = {
  exposure: "dark" | "bright" | "balanced";
  soft: boolean;
};

// Use a small, consistently scaled frame. The Laplacian is a detail proxy,
// so a smooth subject can trigger a hint but must never reject a capture.
export function inspectFrame({ data, width, height }: Pick<ImageData, "data" | "width" | "height">): Quality {
  const light = new Uint8ClampedArray(width * height);
  let total = 0;
  for (let i = 0; i < light.length; i++) {
    const p = i * 4;
    total += light[i] = (data[p] * 54 + data[p + 1] * 183 + data[p + 2] * 19) / 256;
  }
  let energy = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const lap = 4 * light[i] - light[i - 1] - light[i + 1] - light[i - width] - light[i + width];
      energy += lap * lap;
    }
  }
  const mean = total / light.length;
  return {
    exposure: mean < 48 ? "dark" : mean > 225 ? "bright" : "balanced",
    soft: energy / Math.max(1, (width - 2) * (height - 2)) < 55,
  };
}

export function qualityHint(quality: Quality): string {
  if (quality.exposure === "dark") return "Low light. Move closer to a window or add soft light.";
  if (quality.exposure === "bright") return "Very bright. Reduce glare or move out of direct sun.";
  if (quality.soft) return "Low detail. Hold still and check that the edges are in focus.";
  return "";
}

// The button exactly covers the oriented image, excluding any letterbox bars.
export function imagePoint(rect: Pick<DOMRect, "left" | "top" | "width" | "height">, x: number, y: number): Point {
  const unit = (n: number) => Math.max(0, Math.min(1, n));
  return [unit((x - rect.left) / rect.width), unit((y - rect.top) / rect.height)];
}
