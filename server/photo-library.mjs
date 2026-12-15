import { originOf, referenceBytes, referenceName } from "./photo-catalog.mjs";
import { RecognitionError } from "./visual-encoder.mjs";
import { hash } from "../packages/design-brain/embedding.mjs";

const pageSize = 8;
const bad = (message, status = 400) => {
  throw new RecognitionError(message, status);
};
const changed = () => bad("Reference changed. Reopen the library and choose it again.", 409);
// Only derived library images enter this small, process-local cache. A hit
// never authorizes a read. Check the scoped project, current bytes and source
// revision first. Library photos never share storage with uploaded queries.
export function libraryImages(encoder) {
  const tiles = new Map(),
    studies = new Map();
  let used = 0;
  const limit = 12 * 1024 * 1024;
  const put = (map, key, item) => {
    if (item.size > limit || map.has(key)) return;
    while (used + item.size > limit || map.size >= 256) {
      const victim = map.size ? map : map === tiles ? studies : tiles;
      const first = victim.keys().next().value;
      used -= victim.get(first).size;
      victim.delete(first);
    }
    used += item.size;
    map.set(key, item);
  };
  const thumbnail = async (digest, bytes) => {
    const hit = tiles.get(digest);
    if (hit) return hit.image;
    const { preview } = await encoder.encode(bytes, { raster: false, preview: true });
    if (!preview) bad("The preview is unavailable.", 503);
    put(tiles, digest, { image: preview, size: preview.byteLength });
    return preview;
  };
  const resolve = async (asset, ref, guards, signal) => {
    if (!ref || !identifiers(asset).includes(ref.file) || typeof ref.token !== "string")
      bad("Select a library preview.", 404);
    const bytes = await referenceBytes(asset, ref.file, guards);
    const key = hash(bytes);
    if (key !== ref.token) changed();
    if (signal?.aborted) bad("Library request cancelled.", 499);
    let study = studies.get(key);
    if (!study) {
      const result = await encoder.encode(bytes, { raster: true, studyImage: true });
      if (!result.studyImage || !result.print)
        bad("Update the local photo helper to choose a reference.", 503);
      study = {
        image: result.studyImage,
        signature: hash(result.studyImage),
        parent: { pixelKey: result.pixelKey, print: Buffer.from(result.print).toString("base64") },
        size: result.studyImage.byteLength + 1024,
      };
      put(studies, key, study);
    }
    if (ref.signature != null && ref.signature !== study.signature) changed();
    return {
      bytes: study.image,
      parent: { ...study.parent },
      libraryOrigin: originOf(asset),
      signature: study.signature,
    };
  };
  return { thumbnail, resolve };
}

export const selectedPhoto = (ref, study) => ({
  name: ref.file,
  view: "unknown",
  dataUrl: "data:image/jpeg;base64," + study.bytes.toString("base64"),
  libraryOrigin: study.libraryOrigin,
  parent: study.parent,
});

const identifiers = (asset) => [...new Set(asset.refs?.map((r) => r.name).filter(referenceName) || [])];
const title = (asset) => String(asset.displayName || asset.name || asset.id).slice(0, 180);

// Listing metadata never opens a photo. Open only the page someone has
// requested and return a larger redrawn image only for the selected tile.
// Never send the original (which can have GPS or other camera metadata).
export async function browsePhotos(lookup, encoder, input, signal, images = libraryImages(encoder)) {
  const available = lookup();
  const offset = input.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) bad("Invalid library page.");
  const cancelled = () => {
    if (signal?.aborted) bad("Library request cancelled.", 499);
  };
  if (input.action === "list") {
    const text = String(input.filter || "")
      .trim()
      .slice(0, 100)
      .toLowerCase();
    const groups = [];
    for (const asset of available) {
      const label = title(asset);
      const names = identifiers(asset);
      if (!names.length || (text && ![label, asset.id, ...names].some((s) => s.toLowerCase().includes(text))))
        continue;
      groups.push({ build: asset.id, title: label, count: names.length });
    }
    groups.sort((a, b) => a.title.localeCompare(b.title) || a.build.localeCompare(b.build));
    return { total: groups.length, items: groups.slice(offset, offset + 30) };
  }
  if (!["preview", "choose"].includes(input.action)) bad("Unknown library action.");
  const asset = available.find((p) => p.id === input.build);
  if (!asset) bad("Unknown or out-of-scope reference.", 404);
  const names = identifiers(asset);
  const identity = JSON.stringify([asset.dir, originOf(asset), asset.workspace, asset.id]);
  const guards = [];
  const validate = async () => {
    await Promise.all(guards.map((g) => g()));
    cancelled();
    const latest = lookup().find((p) => p.id === asset.id);
    if (
      !latest ||
      identity !== JSON.stringify([latest.dir, originOf(latest), latest.workspace, latest.id]) ||
      JSON.stringify(names) !== JSON.stringify(identifiers(latest))
    )
      changed();
  };
  if (input.action === "choose") {
    const data = await images.resolve(asset, input, guards, signal);
    await validate();
    return selectedPhoto(input, data);
  }
  const items = [];
  for (const file of names.slice(offset, offset + pageSize)) {
    cancelled();
    try {
      const bytes = await referenceBytes(asset, file, guards);
      const key = hash(bytes);
      const preview = await images.thumbnail(key, bytes);
      items.push({
        file,
        token: key,
        preview: "data:image/jpeg;base64," + preview.toString("base64"),
      });
    } catch (error) {
      if (![404, 409, 415, 422].includes(error.status)) throw error;
      items.push({ file, unavailable: true });
    }
  }
  await validate();
  return { items, total: names.length };
}
