import { draftingModel, drawStudy } from "./draft";
import type { Journal } from "./journal";
import type { CreationScene } from "./scene";
import { smooth } from "./score";
import { machineStudy } from "./study";

// Recompose the recorded observations at export size. Only the exploded
// product on the opening slate comes from the completed model. The drawing
// and raw mesh are the same artifacts collected by the live UI in this run.
export function replayFrames(log: Journal, onReady: () => void) {
  const paper = document.createElement("canvas"),
    hardware = document.createElement("canvas");
  const drawing = log.plan && draftingModel(log.plan.outlines);
  const abort = new AbortController();
  const age = (...stages: string[]) => log.events.find((e) => stages.includes(e.stage))?.at ?? Infinity;
  const baked = age("bake", "animate", "verify", "validate");
  const ready = age("verify", "validate", "complete");
  let mesh: Awaited<ReturnType<typeof machineStudy>>;
  const available = log.raw
    ? machineStudy(hardware, log.raw.mesh, abort.signal).then(
        (result) => {
          if (abort.signal.aborted) {
            result?.dispose();
            return;
          }
          mesh = result;
          onReady();
        },
        () => {},
      )
    : Promise.resolve();
  function paint(seconds: number, scene: CreationScene, frame: HTMLCanvasElement, out: HTMLCanvasElement) {
    const w = out.width,
      h = out.height,
      pixel = Math.min(w, h);
    const c = out.getContext("2d", { alpha: false })!;
    const reveal = seconds - (log.plan?.at ?? Infinity);
    const start = Math.max(0.49, (log.plan?.at ?? Infinity) + 0.17);
    const cover = drawing ? 1 - smooth(start, start + 0.46, seconds) : 1;
    if (cover > 0) {
      const parts = scene.info.parts > 1;
      scene.cover(
        {
          pan: 27 - Math.min(seconds, 2) * 13,
          elevation: parts ? 21 : 32,
          step: "final",
          zoom: 1,
          seconds: 0,
          controls: {},
        },
        parts ? 2 : 4,
        { x: 0, y: w < h ? 0.073 : 0.088, width: 1.044, height: w < h ? 0.635 : 0.56 },
      );
      c.drawImage(frame, 0, 0);
      if (cover >= 1) return;
    }
    c.save();
    if (cover > 0) {
      const head = (w + 0.55 * h) * (1 - cover) - h * 0.55;
      c.beginPath();
      c.moveTo(0, 0);
      c.lineTo(head + 0.55 * h, 0);
      c.lineTo(head, h);
      c.lineTo(0, h);
      c.clip();
    }
    const grad = c.createRadialGradient(w * 0.49, h * 0.42, 0, w * 0.49, h * 0.42, Math.max(w, h) * 0.59);
    grad.addColorStop(0, "#084866");
    grad.addColorStop(0.69, "#001a2e");
    grad.addColorStop(1, "#020a17");
    c.fillStyle = grad;
    c.fillRect(0, 0, w, h);
    const step = pixel / 19;
    c.fillStyle = "#a0dfff0b";
    for (let x = w / 2 - Math.ceil((w * 0.5) / step) * step; x < w; x += step) c.fillRect(x, 0, 1, h);
    for (let y = h / 2 - Math.ceil((h * 0.5) / step) * step; y < h; y += step) c.fillRect(0, y, w, 1);
    if (paper.width !== w || paper.height !== h) {
      paper.width = w;
      paper.height = h;
    }
    const p = paper.getContext("2d")!;
    const view = drawStudy(
      p,
      drawing,
      w,
      h,
      seconds,
      reveal,
      seconds - baked,
      seconds - ready,
      mesh && log.raw ? seconds - log.raw.at : -1,
    );
    c.drawImage(paper, 0, 0);
    if (view && mesh && view.age >= 0) {
      mesh.draw(view, w, h, 1);
      c.drawImage(hardware, 0, 0);
    }
    c.restore();
    if (cover > 0) {
      const dx = (w + 0.55 * h) * (1 - cover);
      c.save();
      c.beginPath();
      c.moveTo(dx, 0);
      c.lineTo(dx - 0.55 * h, h);
      c.strokeStyle = "#affeef";
      c.lineWidth = pixel * 0.002;
      c.shadowBlur = pixel * 0.024;
      c.shadowColor = "#36ecff";
      c.stroke();
      c.restore();
    }
  }
  function dispose() {
    abort.abort();
    mesh?.dispose();
  }
  return { paint, available, dispose };
}
