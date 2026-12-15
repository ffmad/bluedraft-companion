import url from "../capture/preview.wasm?url";
import { photoPrint, appearsCopied } from "../../packages/design-brain/photo-print.mjs";
import { gapWitnesses } from "../../packages/design-brain/outline.mjs";
import { openingTrial, inspectShape, meshTransfers, type Frame, type PairApi } from "./shapeFit";
import { clipped, type Volume } from "./shapeProjection";
import { locateCurves } from "../../packages/design-brain/round-edge.mjs";
import { singleEdge, exteriorEdges } from "./shapeRegion";
import type { Photo, Selection } from "./photos";
import { projectionMatte, type Proposal } from "./projectionMatte";

// One worker owns one study and one instance of the browser solver. It has
// no gallery, no write permission through the app and no replay cache.
const loaded = fetch(url).then(async (r) => {
  if (!r.ok) throw Error("The offline shape solver is unavailable.");
  const result = await WebAssembly.instantiate(await r.arrayBuffer(), {});
  return result.instance.exports as unknown as PairApi;
});
type Input = Pick<Photo, "dataUrl"> & { selection?: Selection | Proposal };
type Image = Frame & { print: Uint8Array | null; detail: Uint8Array };
const base64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function input(source: Input, flip = false): Promise<Image> {
  const data = source.dataUrl;
  const m = /^data:image\/(png|jpeg|webp);base64,/.exec(data);
  if (!m) throw Error("Select a photo from this study.");
  const blob = new Blob([base64(data.slice(m[0].length))], { type: "image/" + m[1] });
  const bmp = await createImageBitmap(blob, { imageOrientation: "from-image" });
  try {
    const scale = Math.min(1, 384 / Math.max(bmp.width, bmp.height));
    const width = Math.max(1, Math.round(bmp.width * scale)),
      height = Math.max(1, Math.round(bmp.height * scale));
    const draw = (w: number, h: number) => {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw Error("This browser cannot read the photo.");
      if (flip) {
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(bmp, 0, 0, w, h);
      const { data } = ctx.getImageData(0, 0, w, h);
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    };
    const small = draw(96, 96),
      rgb = new Uint8Array(96 * 96 * 3);
    for (let i = 0, j = 0; i < small.length; i += 4) {
      rgb[j++] = small[i];
      rgb[j++] = small[i + 1];
      rgb[j++] = small[i + 2];
    }
    const print = photoPrint(rgb, width, height);
    const pixels = draw(width, height);
    if (source.selection) {
      const hash = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
      const key = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("");
      if (key !== source.selection.source || source.selection.mask.length !== 12288)
        throw Error("Review the outline for this photo again.");
      const { alpha: mask, width: n } = projectionMatte(source.selection);
      // Orient the alpha in exactly the same transform as the source pixels.
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const ix = Math.floor((n * ((flip ? width - 1 - x : x) + 0.5)) / width),
            iy = Math.floor((n * (y + 0.5)) / height);
          pixels[(y * width + x) * 4 + 3] = mask[iy * n + ix] >= 128 ? 255 : 0;
        }
    }
    const finer = draw(256, 256);
    const detail = new Uint8Array(256 * 256 * 3);
    for (let i = 0, j = 0; i < finer.length; i += 4) {
      detail[j++] = finer[i];
      detail[j++] = finer[i + 1];
      detail[j++] = finer[i + 2];
    }
    return { width, height, pixels, print, detail, hints: gapWitnesses(detail) };
  } finally {
    bmp.close();
  }
}

type Archived = { source: Frame; model: Volume };
const archive = (source: Frame, model: Volume): Archived => ({
  source,
  model: { positions: model.positions.slice(), indices: model.indices.slice() },
});
let sidePrint: Image["print"] | undefined;
let initial: (Archived & { print: Image["print"]; trial?: Archived }) | undefined;

function alternative(api: PairApi, source?: Frame, profile?: Image, original?: Volume) {
  if (!source) return;
  try {
    const study = inspectShape(api, source, profile, original);
    if (study.assessment.front.clipped || !study.assessment.gaps.some((g) => g.blocked < 0.4)) return;
    return study;
  } catch {
    return;
  } // A rejected alternative never replaces the main estimate.
}
self.onmessage = async ({
  data,
}: {
  data: { id: number; front?: Input; profile?: Input; flip?: boolean; witness?: Input };
}) => {
  const { id, front, profile, flip, witness } = data;
  try {
    const api = await loaded;
    if (front) {
      // Preserve the last usable fit when a provisional mask is rejected.
      const source = await input(front);
      const draft = inspectShape(api, source);
      const excess = exteriorEdges(source.pixels, source.width, source.height, draft.front);
      const edge = singleEdge(
        draft.front,
        locateCurves(source.detail, { width: source.width, height: source.height }),
      );
      // Keep only the original positions and triangles to evaluate later
      // views. Never refit an estimate from a previous fit.
      const cut = openingTrial(api, source, draft);
      const trial = alternative(api, cut);
      sidePrint = undefined;
      initial = {
        ...archive(source, draft.model),
        print: source.print,
        trial: cut && trial ? archive(cut, trial.model) : undefined,
      };
      postMessage(
        { id, study: draft, trial, edge, excess, primary: true },
        { transfer: [...meshTransfers(draft), ...(trial ? meshTransfers(trial) : [])] },
      );
    } else if (witness && initial) {
      const shot = await input(witness);
      if (!shot.print || !initial.print || !sidePrint) throw Error("Choose a distinct, usable third view.");
      if (appearsCopied(shot.print, sidePrint) || appearsCopied(shot.print, initial.print))
        throw Error("This appears to repeat a fit photo. Try a different angle.");
      // Derive a fresh silhouette only. No pixels from this view are
      // provided to either candidate or to any library operation.
      const scan = inspectShape(api, shot).front;
      if (clipped(scan)) throw Error("The test outline touches an edge. Choose a wider photo.");
      postMessage({ id, witness: { ...scan, hints: shot.hints || [] } });
    } else if (profile && initial) {
      sidePrint = undefined;
      const { source, model } = initial;
      const side = await input(profile, !!flip);
      if (appearsCopied(initial.print, side.print))
        throw Error("These look like the same shot. Use a different angle.");
      const draft = inspectShape(api, source, side, model);
      sidePrint = side.print;
      const trial = initial.trial
        ? alternative(api, initial.trial.source, side, initial.trial.model)
        : undefined;
      postMessage(
        { id, study: draft, trial },
        { transfer: [...meshTransfers(draft), ...(trial ? meshTransfers(trial) : [])] },
      );
    } else throw Error("Start with a whole photo of the object.");
  } catch (e) {
    postMessage({
      id,
      error:
        e instanceof Error && e.name === "Error"
          ? e.message
          : "Unable to read the shape. Check the image and try again.",
    });
  }
};
