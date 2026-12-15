import { shallowRef } from "vue";
import type { Camera, Mesh } from "three";
import type { WebGPURenderer } from "three/webgpu";
import type { BlueprintPart } from "../types";
import { partCatalog, projectParts, type PlacedLabel } from "./partLabels";
import type { createPartLabelBatch } from "./partLabelBatch";

export function usePartLabels(requestRender: () => void) {
  const labels = shallowRef<PlacedLabel[]>([]);
  const gpuLabels = shallowRef(false);
  let batch: Awaited<ReturnType<typeof createPartLabelBatch>> | null = null;
  let projection: ReturnType<typeof projectParts> | null = null;
  let controller: AbortController | null = null;

  function dispose() {
    controller?.abort();
    controller = null;
    batch?.dispose();
    batch = null;
    gpuLabels.value = false;
    labels.value = [];
    projection?.dispose();
    projection = null;
  }

  function fallback(error: unknown) {
    console.warn("Using HTML part labels", error);
    batch?.dispose();
    batch = null;
    gpuLabels.value = false;
    requestRender();
  }

  function draw(
    renderer: WebGPURenderer, camera: Camera, canvas: HTMLCanvasElement | null,
    parts: BlueprintPart[], meshes: { partId: string; mesh: Mesh }[], units: string,
    w: number, h: number, selected: string | null,
  ) {
    if (!projection) {
      const catalog = partCatalog(parts, meshes, units);
      projection = projectParts(catalog, meshes, camera, requestRender);
      // Bound DOM measurement and atlas costs on large assemblies. The same
      // interactive HTML controls work while loading or when the font atlas is unavailable.
      if (canvas && catalog.length && catalog.length <= 128) {
        controller = new AbortController();
        const { signal } = controller;
        void import("./partLabelBatch").then(async ({ createPartLabelBatch }) => {
          if (signal.aborted) return;
          const next = await createPartLabelBatch(renderer, canvas, catalog, signal);
          if (signal.aborted) return next.dispose();
          batch = next;
          gpuLabels.value = true;
          requestRender();
        }).catch(error => { if (!signal.aborted) fallback(error); });
      }
    }
    const next = projection.project(w, h, selected);
    if (labels.value.length !== next.length || next.some((p, i) => {
      const q = labels.value[i];
      return p.id !== q.id || p.ax !== q.ax || p.ay !== q.ay || p.x !== q.x || p.y !== q.y;
    })) labels.value = next;
    try {
      batch?.render(labels.value, w, h);
    } catch (error) {
      fallback(error);
    }
  }
  return { labels, gpuLabels, draw, dispose };
}
