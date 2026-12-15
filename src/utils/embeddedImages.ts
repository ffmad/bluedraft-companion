import { Texture } from "three/webgpu";
import type { GLTFLoaderPlugin, GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";

// A GLB already holds the image bytes. Avoid a second trip through a blob URL
// and Response.blob(), which can fail for large atlases under storage pressure.
// Let Three handle extension decoders, external URL policy, texture samplers
// and color-space assignments as usual.
export function embeddedImages(parser: GLTFParser): GLTFLoaderPlugin {
  const original = parser.loadImageSource.bind(parser);
  const sources = new Map<number, Promise<Texture>>();
  return {
    name: "BlueDraftEmbeddedImages",
    beforeRoot() {
      if (typeof createImageBitmap !== "function") return null;
      parser.loadImageSource = (index, loader) => {
        const image = parser.json.images?.[index];
        if (!("isImageBitmapLoader" in loader && loader.isImageBitmapLoader) ||
            image?.bufferView == null || !/^image\/(png|jpeg|webp|avif)$/.test(image.mimeType)) {
          return original(index, loader);
        }
        const cached = sources.get(index);
        if (cached) return cached.then(t => t.clone());
        const pending = parser.getDependency("bufferView", image.bufferView).then(async (bytes: ArrayBuffer) => {
          const bitmap = await createImageBitmap(new Blob([bytes], { type: image.mimeType }), {
            premultiplyAlpha: "none", colorSpaceConversion: "none",
          });
          const texture = new Texture(bitmap);
          texture.needsUpdate = true;
          texture.userData = { ...image.extras, mimeType: image.mimeType };
          return texture;
        });
        sources.set(index, pending);
        return pending;
      };
      return null;
    },
    // GLTFLoader tolerates failed maps. A finished film must report a broken
    // embedded texture instead of silently dropping material information.
    async afterRoot() {
      const images = await Promise.allSettled(sources.values());
      const failed = images.find(x => x.status === "rejected");
      if (!failed) return;
      for (const result of images) {
        if (result.status === "fulfilled") {
          result.value.dispose();
          (result.value.image as ImageBitmap).close();
        }
      }
      throw new Error("Could not decode an embedded GLB texture. " + String(failed.reason));
    },
  };
}
