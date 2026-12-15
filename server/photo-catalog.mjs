// Only reusable, allowlisted library references enter this cache. Never key an
// authorization decision by a vector or a path. Resolve the scope on each call.
import fs from "node:fs/promises";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { photoContour } from "../packages/design-brain/photo-contour.mjs";
import { hash } from "../packages/design-brain/embedding.mjs";
import { readPhoto, maxPhotoBytes, RecognitionError } from "./visual-encoder.mjs";

const PAGE_SIZE = 8192;
const MAX_NEW = 128;

export function referenceName(name) {
  return (
    typeof name === "string" &&
    !name.startsWith(".") &&
    !/[\\/\0]/.test(name) &&
    /\.(?:jpe?g|png|webp|heic|heif|avif)$/i.test(name)
  );
}

export const originOf = (p) => p.iteration?.projectId || p.projectId || p.id;

async function directory(p) {
  const root = await fs.realpath(p.dir);
  const dir = path.join(root, "refs");
  if (!(await fs.lstat(dir)).isDirectory() || (await fs.realpath(dir)) !== dir)
    throw new RecognitionError("Reference folder is unavailable.", 404);
  return dir;
}

// A whole batch can be probed concurrently. Bound the scratch space to
// 64 KiB per file, even for 12 MiB photos on a coarse-timestamp volume.
async function contentStamp(file, expected) {
  const fd = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = await fd.stat({ bigint: true });
    if (!s.isFile() || s.dev !== expected.dev || s.ino !== expected.ino || s.size !== expected.size)
      throw new RecognitionError("Reference changed during analysis.", 409);
    const size = Number(s.size), buffer = Buffer.allocUnsafe(Math.min(65536, size));
    const digest = createHash("sha256");
    for (let offset = 0; offset < size; ) {
      const { bytesRead } = await fd.read(buffer, 0, Math.min(size - offset, buffer.length), offset);
      if (!bytesRead) throw new RecognitionError("Reference changed during analysis.", 409);
      digest.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    return digest.digest("hex");
  } finally {
    await fd.close();
  }
}

async function stamp(file, bytes) {
  const s = await fs.lstat(file, { bigint: true });
  if (!s.isFile() || s.size < 12n || s.size > maxPhotoBytes)
    throw new RecognitionError("Invalid reference.", 415);
  // ctime catches a same-size edit with a restored mtime, except on volumes
  // (e.g. HFS+) where multiple writes can share the exact same clock tick.
  const id = [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join("/");
  if (s.ctimeNs % 1000000n !== 0n) return id;
  return id + "/" + (bytes ? hash(bytes) : await contentStamp(file, s));
}

async function stillCurrent(file, expected) {
  try {
    if ((await stamp(file)) === expected && (await fs.realpath(file)) === file) return;
  } catch {
    /* removed or reclassified during encoding */
  }
  throw new RecognitionError("Reference changed during analysis. Try again.", 409);
}

async function stableRead(file, before) {
  const bytes = await readPhoto(file);
  if ((await stamp(file, bytes)) !== before) throw new RecognitionError("Reference changed during analysis.", 409);
  return bytes;
}

export async function referenceBytes(p, name, guards) {
  if (!referenceName(name) || !p.refs?.some((r) => r.name === name))
    throw new RecognitionError("Unknown reference.", 404);
  try {
    const file = path.join(await directory(p), name);
    const start = await stamp(file);
    const data = await stableRead(file, start);
    guards?.push(() => stillCurrent(file, start));
    return data;
  } catch (err) {
    if (err instanceof RecognitionError) throw err;
    throw new RecognitionError("Reference is no longer available.", 404);
  }
}

function* ordered(allowed) {
  // Breadth first across projects to avoid starving smaller collections.
  const queues = allowed
    .filter((p) => p.refs?.length)
    .map((p) => ({
      p,
      refs: p.refs.filter((r) => referenceName(r.name)),
      seen: new Set(),
    }));
  for (let i = 0; queues.some((q) => q.refs.length > i); i++) {
    for (const q of queues) if (q.refs[i]) yield { q, name: q.refs[i].name };
  }
}

function remember(map, k, v) {
  if (map.size >= PAGE_SIZE && !map.has(k)) map.delete(map.keys().next().value);
  map.set(k, v);
}

const cancelled = (signal) => {
  if (signal?.aborted) throw new RecognitionError("Photo request cancelled.", 499);
};

export function createPhotoCatalog(encoder, memory) {
  const preparing = new Map(),
    paths = new Map(),
    vectors = new Map(),
    compositions = new Map();

  function describe(bytes, digest) {
    if (!preparing.has(digest)) {
      const work = encoder
        .encode(bytes, { raster: true })
        .then((f) => ({
          space: f.space,
          vector: f.features[0].vector,
          pixelKey: f.pixelKey,
          digest,
          print: f.print,
          contour: photoContour(f),
        }))
        .finally(() => preparing.delete(digest));
      preparing.set(digest, work);
    }
    return preparing.get(digest);
  }

  // Probe files in small batches. Read large files serially, only on a miss.
  async function probe({ q, name }) {
    try {
      q.dir ??= directory(q.p);
      const file = path.join(await q.dir, name);
      const token = await stamp(file);
      const entry = paths.get(file);
      return { q, name, file, token, digest: entry?.token === token ? entry.digest : null };
    } catch {
      return null;
    }
  }

  // Optional reranking only. Never store alternate vectors for transient
  // queries. Recheck the origin and the file even on a gallery cache hit.
  async function loadSubject(file, token, digest) {
    await stillCurrent(file, token);
    if (compositions.has(digest)) return compositions.get(digest);
    const bytes = await stableRead(file, token);
    if (hash(bytes) !== digest) throw new RecognitionError("Reference changed during analysis.", 409);
    const f = await encoder.encode(bytes, { raster: false, composition: true });
    if (f.space !== encoder.space || !f.composition)
      throw new RecognitionError("Update the local Vision helper for foreground comparison.", 503);
    await stillCurrent(file, token);
    if (f.composition.state !== "unavailable") {
      if (compositions.size >= 256) compositions.delete(compositions.keys().next().value);
      compositions.set(digest, f.composition);
    }
    return f.composition;
  }

  async function loadDetail(file, token, digest) {
    // A descriptor hit never grants access. This closure belongs to one
    // approved reference read in the current request, after checking scope.
    await stillCurrent(file, token);
    const stored = memory().detail(digest);
    if (stored) return { regions: stored };
    const bytes = await stableRead(file, token);
    if (hash(bytes) !== digest) throw new RecognitionError("Reference changed during analysis.", 409);
    const f = await encoder.encode(bytes, { raster: false, detailRegions: true });
    if (f.space !== encoder.space) throw new RecognitionError("Unexpected photo encoder.", 502);
    return memory().packDetails(f.features.slice(1));
  }

  return async function gallery(allowed, signal, needShape = false) {
    const catalog = [],
      batch = [];
    let skipped = 0,
      cached = 0,
      encoded = 0,
      pending = 0,
      truncated = false,
      files = 0,
      hashed = 0;
    const queue = ordered(allowed);
    const flush = () => {
      if (!batch.length) return;
      memory().cache(batch);
      for (const data of batch) remember(vectors, data.digest, data);
      batch.length = 0;
    };
    const fresh = new Map();
    while (files < PAGE_SIZE) {
      cancelled(signal);
      const probes = [];
      for (let i = 0; i < 32; i++) {
        const item = queue.next();
        if (item.done) break;
        files++;
        probes.push(probe(item.value));
      }
      if (!probes.length) break;
      for (const item of await Promise.all(probes)) {
        cancelled(signal);
        if (!item) {
          skipped++;
          continue;
        }
        const { q, name, file, token } = item;
        let bytes,
          digest = item.digest;
        if (!digest) {
          try {
            bytes = await stableRead(file, token);
          } catch {
            skipped++;
            continue;
          }
          digest = hash(bytes);
          hashed++;
          remember(paths, file, { token, digest });
        }
        if (q.seen.has(digest)) continue;
        q.seen.add(digest);
        let data = fresh.get(digest) || vectors.get(digest);
        if (!data) {
          data = memory().lookup(digest);
          if (data) remember(vectors, digest, data);
        }
        if (data && (!needShape || data.contour || encoded >= MAX_NEW)) {
          // Do not lose older appearance matches when an optional shape
          // refresh reaches this request's decoding budget.
          if (needShape && !data.contour) pending++;
          memory().remember(digest);
          cached++;
        } else {
          if (encoded >= MAX_NEW) {
            pending++;
            continue;
          }
          if (!bytes) {
            try {
              bytes = await stableRead(file, token);
            } catch {
              skipped++;
              continue;
            }
            if (hash(bytes) !== digest) {
              paths.delete(file);
              skipped++;
              continue;
            }
          }
          try {
            data = await describe(bytes, digest);
            fresh.set(digest, data);
            encoded++;
            batch.push(data);
            if (batch.length === 16) flush();
          } catch (e) {
            if (!(e instanceof RecognitionError) || e.status !== 422) throw e;
            skipped++;
            continue;
          }
        }
        const { p } = q;
        const url = "/api/file/" + encodeURIComponent(p.id) + "/refs/" + encodeURIComponent(name);
        catalog.push({
          ...data,
          digest,
          origin: originOf(p),
          fileName: name,
          shape: data.contour?.shape,
          verify: () => stillCurrent(file, token),
          loadSubject: () => loadSubject(file, token, digest),
          loadDetail: () => loadDetail(file, token, digest),
          source: { build: p.id, title: p.displayName || p.name, url },
        });
      }
    }
    if (files === PAGE_SIZE) truncated = !queue.next().done;
    flush();
    cancelled(signal);
    return {
      catalog,
      stats: { referenceCount: catalog.length, cached, encoded, hashed, skipped, pending, truncated },
    };
  };
}
