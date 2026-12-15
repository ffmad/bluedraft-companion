import { checksum, spatialTransfer, spatialType } from "../../packages/project-runtime/spatial-transfer.mjs";

// Old servers return the ordinary GLB. Always check the restored bytes
// before creating GPU resources. Retry an invalid packet exactly once.
export async function spatialModel(path: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const url = new URL(path, location.href);
  if (url.origin !== location.origin) throw Error("Only local capture models are supported.");
  for (const accept of [spatialType, "model/gltf-binary"]) {
    const response = await fetch(url, {
      headers: { Accept: accept },
      signal,
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) throw Error("Could not open the local model.");
    const model = await response.arrayBuffer();
    if (response.headers.get("content-type")?.split(";")[0] !== spatialType) return model;
    signal.throwIfAborted();
    try {
      const bytes = new Uint8Array(model);
      if (spatialTransfer(bytes, true) && checksum(bytes) === response.headers.get("x-spatial-crc32"))
        return model;
    } catch {
      /* fall back to plain bytes */
    }
  }
  throw Error("The model could not be verified. Reload the capture.");
}
