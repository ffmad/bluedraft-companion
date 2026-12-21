import { type Reel, aspects, FPS, frameRange } from "./timeline";
import { Vector2 } from "three";
import type { SceneStage } from "./stage";
export function dimensionsFor(doc: Reel, full = true) {
  const [w, h] = aspects[doc.aspect];
  const n = (v: number) => (full ? v : Math.round(v / 3) * 2);
  return { w: n(w), h: n(h) };
}
export function basename(title: string) {
  return (
    title
      .normalize("NFKC")
      .replace(/[^\p{L}\p{N}_-]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "Bluedraft"
  );
}
export function download(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  try {
    document.body.appendChild(a);
    a.click();
  } finally {
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}
function stillImage(camera: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) =>
    camera.toBlob(
      (image) => (image ? resolve(image) : reject(new Error("The frame could not be saved."))),
      "image/png",
    ),
  );
}
/** A deterministic frame clock, no viewfinder chrome in the capture. Rendering
 * the real scene avoids resizing a screen recording or depending on rAF. */
export async function capture(
  stage: SceneStage,
  reel: Reel,
  frame: number,
  video: boolean,
  full: boolean,
  signal: AbortSignal,
  progress: (p: number) => void,
) {
  const { w, h } = dimensionsFor(reel, full);
  stage.setSize(w, h);
  const size = stage.renderer.getDrawingBufferSize(new Vector2());
  if (size.width !== w || size.height !== h || stage.canvas.width !== w || stage.canvas.height !== h)
    throw Error("This resolution is unavailable on this device. Try a smaller export.");
  const name = basename(reel.title);
  if (!video) {
    stage.draw(reel, frame, true);
    const result = await stillImage(stage.canvas);
    signal.throwIfAborted();
    download(result, name + "-" + String(frame).padStart(4, "0") + ".png");
    return;
  }
  const { encodeFilm } = await import("../creation/encode");
  signal.throwIfAborted();
  const [first, last] = frameRange(reel);
  const length = last - first;
  const bytes = await encodeFilm({
    frame: stage.canvas,
    edit: {
      duration: length / FPS,
      keys: reel.shots.filter((s) => s.frame >= first && s.frame < last).map((s) => (s.frame - first) / FPS),
    },
    render: (time) => stage.draw(reel, first + Math.round(time * FPS), true),
    audio: null,
    signal,
    progress,
  });
  signal.throwIfAborted();
  download(bytes, name + ".mp4");
}
