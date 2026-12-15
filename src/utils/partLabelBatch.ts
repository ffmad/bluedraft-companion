// Loaded only when labels are enabled on a native WebGPU device.
import { TextBatch } from "ultra-text";
import { CanvasTarget, NoToneMapping, OrthographicCamera, Scene, type WebGPURenderer } from "three/webgpu";
import type { PartLabel, PlacedLabel } from "./partLabels";

export async function createPartLabelBatch(renderer: WebGPURenderer, canvas: HTMLCanvasElement,
    catalog: PartLabel[], signal: AbortSignal) {
  const text = await TextBatch.create(renderer, catalog.flatMap(p => [
    { text: p.name, visible: false, css: { fontSize: 14, fontWeight: 600, color: "#f0f7ff" } },
    { text: p.size, visible: false, css: { fontSize: 13, color: "#78d8ff" } },
  ]), { css: { fontFamily: "Arial, sans-serif" }, signal, quality: "high" });
  // Share the renderer and device, but keep the overlay out of both scene HDR
  // and the architectural post pipeline. The DOM underneath handles focus.
  const target = new CanvasTarget(canvas);
  const scene = new Scene();
  const camera = new OrthographicCamera(0, 1, 1, 0, 0.1, 10);
  camera.position.z = 3; // TextBatch places glyphs at z=1.
  scene.add(text);
  let previous: PlacedLabel[] = [];
  return {
    render(labels: PlacedLabel[], w: number, h: number) {
      if (!labels.length) return;
      const dpr = Math.max(1.5, renderer.getPixelRatio());
      const resize = w !== camera.right || h !== camera.top || dpr !== target.getPixelRatio();
      if (!resize && previous.length === labels.length && labels.every((p, i) =>
        p.index === previous[i].index && p.x === previous[i].x && p.y === previous[i].y
      )) return;
      if (resize) {
        camera.right = w;
        camera.top = h;
        camera.updateProjectionMatrix();
      }
      for (const p of previous) {
        text.setVisible(2 * p.index, false).setVisible(2 * p.index + 1, false);
      }
      for (const { index, x, y } of labels) {
        text.setPosition(index * 2, x, h - y + 9, 0).setVisible(index * 2, true);
        text.setPosition(index * 2 + 1, x, h - y - 10, 0).setVisible(index * 2 + 1, true);
      }
      previous = labels;
      const current = renderer.getCanvasTarget();
      const { toneMapping } = renderer;
      try {
        renderer.setCanvasTarget(target);
        // r187 subscribes to resize only on the active target. Resize after
        // binding so cached MSAA and depth attachments track the new canvas.
        if (resize) target.setDrawingBufferSize(w, h, dpr);
        renderer.toneMapping = NoToneMapping;
        renderer.render(scene, camera);
      } finally {
        renderer.toneMapping = toneMapping;
        renderer.setCanvasTarget(current);
      }
    },
    dispose() {
      text.dispose();
      target.dispose();
    },
  };
}
