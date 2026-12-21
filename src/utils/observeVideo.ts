import {
  movingPath,
  slidePath,
  observeSwing,
  observeSlide,
  type PathSample,
} from "../../packages/simulation/videoMotion";

function decode(video: HTMLVideoElement, event: string, signal: AbortSignal, begin: () => void) {
  return new Promise<void>((resolve, reject) => {
    function finish(err?: Error) {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      video.removeEventListener(event, ok);
      video.removeEventListener("error", stop);
      if (err) reject(err);
      else resolve();
    }
    const ok = () => finish(),
      stop = () => finish(Error("Stopped video analysis."));
    const timer = setTimeout(stop, 2200);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    video.addEventListener(event, ok, { once: true });
    video.addEventListener("error", stop, { once: true });
    try {
      begin();
    } catch {
      stop();
    }
  });
}

// The original clip is only available to this local decoder. The host gets a
// bounded anonymous path to recheck, never a File, object URL, name or audio.
export async function readVideoMotion(file: File, signal: AbortSignal): Promise<PathSample[] | null> {
  const url = URL.createObjectURL(file),
    video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  const deadline = performance.now() + 9500;
  try {
    await decode(video, "loadeddata", signal, () => {
      video.src = url;
      video.load();
    });
    if (!Number.isFinite(video.duration) || video.duration < 1.5 || !video.videoWidth || !video.videoHeight)
      return null;
    const span = Math.min(12, video.duration - 0.15);
    const size = 176 / Math.max(video.videoWidth, video.videoHeight);
    const canvas = document.createElement("canvas");
    const w = (canvas.width = Math.round(video.videoWidth * size)),
      h = (canvas.height = Math.round(video.videoHeight * size));
    if (Math.min(w, h) < 52) return null;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    const frames: Uint8ClampedArray[] = [],
      times: number[] = [];
    for (let i = 0; i < Math.floor(span * 18); i++) {
      if (signal.aborted || performance.now() > deadline) return null;
      const t = 0.05 + i / 18;
      await decode(video, "seeked", signal, () => {
        video.currentTime = t;
      });
      if (video.readyState < 2) return null;
      ctx.drawImage(video, 0, 0, w, h);
      frames.push(ctx.getImageData(0, 0, w, h).data);
      times.push(+t.toFixed(5));
    }
    const path = movingPath(frames, w, h, times);
    if (observeSwing(path)) return path;
    const slide = slidePath(frames, w, h, times);
    return observeSlide(slide) ? slide : null;
  } catch {
    return null;
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
