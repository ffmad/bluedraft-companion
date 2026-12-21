// Optional, local stateless-shot cache. No hard links to editable outputs.
// An entry is committed by one directory rename, after all bytes verify.
import { constants } from "node:fs";
import {
  access,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { delimiter, join, resolve } from "node:path";
import { arch, cpus, platform, release, endianness } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const fileHash = async (path) => sha(await readFile(path));
export const keyOf = (object) => sha(JSON.stringify(object));
const digest = /^[0-9a-f]{64}$/;
// Node 24 can silently fall back to a full copy on APFS. Use the system
// clone for large local plates. No shell, links or shared writable inodes.
// Each caller independently verifies the destination before using it.
const clone = promisify(execFile);
async function copy(src, dest, size) {
  if (platform() === "darwin" && size >= 1024 * 1024) {
    try {
      await clone("/bin/cp", ["-c", resolve(src), resolve(dest)]);
      return;
    } catch {
      // Other volumes or a restricted process may require a normal copy.
    }
  }
  await copyFile(src, dest, constants.COPYFILE_FICLONE);
}
export async function cloneOrCopyFile(src, dest, size = null) {
  const bytes = size ?? (await stat(src)).size;
  return copy(src, dest, bytes);
}
const system = [platform(), arch(), release(), cpus()[0]?.model, endianness()];
const stages = ["raw", "raw-geo", "finish", "movie"];

export async function encoderStamp() {
  for (const root of (process.env.PATH ?? "").split(delimiter)) {
    const bin = join(root, "ffmpeg");
    if (
      !(await access(bin, constants.X_OK).then(
        () => true,
        () => false,
      ))
    )
      continue;
    const [{ stdout }, digest] = await Promise.all([promisify(execFile)(bin, ["-version"]), fileHash(bin)]);
    return keyOf([system, stdout, digest]);
  }
  throw Error("Cannot fingerprint ffmpeg on PATH");
}

export function rawStamp(assets, mount, worker, air, options = {}) {
  if (!digest.test(worker?.binary_sha256)) throw Error("Shot cache requires a full renderer SHA-256");
  const {
    output_format = "rgba8",
    temporal = false,
    pan_group = null,
    seed = null,
  } = options || {};
  return keyOf({
    contract: "stateless-shot-v2",
    system,
    assets,
    mount,
    worker,
    air: !!air,
    backend: worker?.backend ?? "unknown",
    output_format,
    temporal: Boolean(temporal),
    pan_group,
    seed,
  });
}

export function frameKey(stamp, frame) {
  // Hash actual evaluated values without epsilon comparisons. Strip destination
  // paths, NEVER the output format (rgba8 vs exr), seed, sampling, clock,
  // temporal neighbours, pan group, mask, or strict flags.
  const { out, exr_out, depth_out, mask_out, ...request } = frame;
  const explicitFormat = request.output_format;
  const inferredFormat =
    explicitFormat ??
    (exr_out || (typeof out === "string" && /\.exr$/i.test(out)) ? "exr" : "rgba8");
  const normalized = {
    ...request,
    output_format: inferredFormat,
    ...(exr_out !== undefined ? { has_exr_out: Boolean(exr_out) } : {}),
    ...(depth_out !== undefined ? { has_depth_out: Boolean(depth_out) } : {}),
    ...(mask_out !== undefined ? { has_mask_out: Boolean(mask_out) } : {}),
  };
  return keyOf([stamp, normalized]);
}

/**
 * Compute a strict, stateless geometry-plate key independent of frame index and weather `clock_s`.
 * Used ONLY to reuse identical raw beauty/depth/mask plates across held frames or weather-only
 * re-renders while the air/weather finisher still runs with each frame's distinct `clock_s` & weather.
 * Returns null if the frame is non-strict or uses temporal accumulation.
 */
export function rawGeometryKey(stamp, frame) {
  if (!stamp || !frame || frame.strict === false || frame.temporal === true) return null;
  const { out, exr_out, depth_out, mask_out, frame: _frameIdx, clock_s: _clockS, ...request } = frame;
  const explicitFormat = request.output_format;
  const inferredFormat =
    explicitFormat ??
    (exr_out || (typeof out === "string" && /\.exr$/i.test(out)) ? "exr" : "rgba8");
  const normalized = {
    contract: "raw-geometry-v1",
    ...request,
    output_format: inferredFormat,
    ...(exr_out !== undefined ? { has_exr_out: Boolean(exr_out) } : {}),
    ...(depth_out !== undefined ? { has_depth_out: Boolean(depth_out) } : {}),
    ...(mask_out !== undefined ? { has_mask_out: Boolean(mask_out) } : {}),
  };
  return keyOf([stamp, normalized]);
}

export function finishKey(stamp, f, response) {
  return keyOf([
    stamp,
    response.png_sha256,
    response.depth_sha256,
    f.eye,
    f.target,
    f.fov,
    f.actors,
    f.light_weights,
    f.clock_s,
    f.size,
  ]);
}

async function directory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const s = await lstat(path);
  if (!s.isDirectory() || s.mode & 0o077) throw Error("Shot cache directory must be private: " + path);
}

export async function openShotCache(root, input, mb = 3072) {
  if (!Number.isSafeInteger(mb) || mb <= 0) throw Error("Expected a positive --cache-mb limit");
  const limit = mb * 1024 * 1024;
  // Separate projects even when their filenames and camera plans coincide.
  // Set exports can opt into a stable local scope across dated folders.
  // A scope is not a hit. The full data and tool hashes must still agree.
  const delivery = await readFile(join(input, "delivery.json"), "utf8").catch((err) => {
    if (err.code !== "ENOENT") throw err;
  });
  const scope = delivery && JSON.parse(delivery).cache?.scope;
  const id = digest.test(scope) ? keyOf(["project", scope]) : sha(await realpath(input));
  const namespace = join(root, "companion-shot-v1");
  await directory(namespace);
  const project = join(namespace, id);
  await directory(project);
  const stats = { scope: id, limit_bytes: limit, corrupt: 0, evicted: 0, writes: 0 };
  for (const stage of stages) {
    await directory(join(project, stage));
    stats[stage] = { hits: 0, misses: 0 };
  }
  const pathOf = (stage, key) => {
    if (!stages.includes(stage) || !digest.test(key)) throw Error("Invalid shot cache key");
    return join(project, stage, key);
  };

  // Evict only entries created here. A name resembling a hash or a
  // temporary folder is insufficient evidence of ownership.
  const marker = ".companion-shot";
  const entryFiles = new Set([marker, "entry.json", "png", "out", "exr_out", "mask_out", "depth_out", "video"]);
  async function inspect(path) {
    try {
      const dir = await lstat(path);
      if (!dir.isDirectory()) return null;
      const entries = await readdir(path, { withFileTypes: true });
      if (
        !entries.some((d) => d.name === marker) ||
        entries.some((d) => !d.isFile() || !entryFiles.has(d.name))
      )
        return null;
      const info = await Promise.all(entries.map((d) => lstat(join(path, d.name))));
      if (info.some((f) => !f.isFile() || f.nlink !== 1)) return null;
      if ((await readFile(join(path, marker), "utf8")) !== id) return null;
      return { path, bytes: info.reduce((sum, f) => sum + f.size, 0), mtimeMs: dir.mtimeMs };
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
  }

  async function discard(path) {
    if (!(await inspect(path))) return false;
    // Detach first. Never delete a new writer's files while pruning.
    const stale = join(project, ".stale-" + randomUUID());
    try {
      await rename(path, stale);
      await rm(stale, { recursive: true, force: true });
      return true;
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
  }
  // Hints only. Entries can be evicted, replaced or corrupt between this
  // initial listing and the verified copy. They never authorize reuse.
  const initialRaw = new Set();
  const initialRawGeo = new Set();
  async function prune(index = false) {
    const all = [];
    let used = 0;
    for (const stage of stages) {
      stats[stage].entries = 0;
      const parent = join(project, stage);
      for (const d of await readdir(parent, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const path = join(parent, d.name);
        const temp = /^\.tmp-[a-zA-Z0-9]{6}$/.test(d.name);
        if (!temp && !digest.test(d.name)) continue;
        const entry = await inspect(path);
        if (!entry) continue;
        if (temp) {
          if (Date.now() - entry.mtimeMs > 86400000) await discard(path);
          continue;
        }
        if (index && stage === "raw" && !temp) initialRaw.add(d.name);
        if (index && stage === "raw-geo" && !temp) initialRawGeo.add(d.name);
        stats[stage].entries++;
        all.push({ ...entry, stage });
        used += entry.bytes;
      }
    }
    for (const item of all.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (used <= limit) break;
      if (!(await discard(item.path))) continue;
      stats[item.stage].entries--;
      used -= item.bytes;
      stats.evicted++;
    }
    stats.bytes = used;
  }

  // Periodic pruning also bounds a long sequence before completion.
  let pendingBytes = 0;
  let pruning = Promise.resolve();
  await prune(true);
  return {
    likelyRaw: (key) => initialRaw.has(key),
    likelyRawGeo: (key) => initialRawGeo.has(key),
    stats,
    prune,
    async get(stage, key, files, validate) {
      const path = pathOf(stage, key);
      let reason = "absent";
      try {
        if (
          !(await lstat(path)).isDirectory() ||
          !(await lstat(join(path, "entry.json"))).isFile() ||
          !(await lstat(join(path, marker))).isFile() ||
          (await readFile(join(path, marker), "utf8")) !== id
        )
          throw Error("Entry outside managed store");
        const bytes = await readFile(join(path, "entry.json"));
        reason = "integrity";
        const { record, checksum } = JSON.parse(bytes);
        if (record?.key !== key || checksum !== keyOf(record) || !validate(record.info))
          throw Error("Invalid shot cache metadata");
        for (const [name, dest] of Object.entries(files)) {
          const src = join(path, name);
          const cached = await lstat(src);
          if (!cached.isFile()) throw Error("Invalid cached file");
          await copy(src, dest, cached.size);
          if ((await fileHash(dest)) !== record.info.hashes[name]) throw Error("Damaged cache entry");
        }
        await utimes(path, new Date(), new Date()).catch(() => {});
        stats[stage].hits++;
        return { hit: record.info };
      } catch (e) {
        if (reason === "integrity" || e.code !== "ENOENT") {
          if (["ENOSPC", "EACCES", "EPERM"].includes(e.code)) throw e;
          stats.corrupt++;
          reason = "integrity";
          await discard(path);
          // An encoder using -n must never see a partial cache hit.
          await Promise.all(Object.values(files).map((dest) => rm(dest, { force: true })));
        }
        stats[stage].misses++;
        return { reason };
      }
    },
    async put(stage, key, files, info) {
      const path = pathOf(stage, key);
      const parent = join(project, stage);
      const tmp = await mkdtemp(join(parent, ".tmp-"));
      try {
        await writeFile(join(tmp, marker), id, { mode: 0o600 });
        let size = 0;
        for (const [name, src] of Object.entries(files)) {
          const dest = join(tmp, name);
          const bytes = (await stat(src)).size;
          size += bytes;
          if (size > limit) return;
          await copy(src, dest, bytes);
          if (!digest.test(info.hashes[name]) || (await fileHash(dest)) !== info.hashes[name])
            throw Error("Changed output while caching " + stage);
        }
        const record = { key, info };
        await writeFile(join(tmp, "entry.json"), JSON.stringify({ record, checksum: keyOf(record) }), {
          mode: 0o600,
        });
        try {
          await rename(tmp, path);
          stats.writes++;
          pendingBytes += size;
          if (pendingBytes >= Math.min(limit, 256 * 1024 * 1024)) {
            pendingBytes = 0;
            pruning = pruning.then(prune);
            await pruning;
          }
        } catch (e) {
          if (!["ENOTEMPTY", "EEXIST"].includes(e.code)) throw e;
        }
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    },
  };
}

// Overlap independent file reads, preserving requested render order and
// observing later errors even if the consumer aborts on an earlier frame.
export async function* restoreAhead(frames, load, width) {
  const pending = [];
  let head = 0;
  try {
    for (const frame of frames) {
      const began = performance.now();
      while (head < frames.length && pending.length < width) {
        const f = frames[head++];
        pending.push(
          load(f).then(
            (value) => ({ value }),
            (error) => ({ error }),
          ),
        );
      }
      const result = await pending.shift();
      if ("error" in result) throw result.error;
      yield { frame, began, ...result.value };
    }
  } finally {
    await Promise.all(pending);
  }
}

// On a partial retry start the GPU on missing frames immediately. The
// other queue can only restore, never send a second request to the worker.
// A stale hint is still a normal miss, handled after the two queues join.
// Serialize delivery so the weather queue keeps its exact memory bound.
export async function processFrames(frames, lookup, width, likely, draw, deliver) {
  const loads = [],
    renders = [];
  if (likely) for (const frame of frames) (likely(frame) ? loads : renders).push(frame);
  if (!loads.length || !renders.length) {
    for await (const item of restoreAhead(frames, lookup, width)) {
      const response = item.hit ? item.hit.response : await draw(item);
      await deliver(item, response);
    }
    return false;
  }
  const late = [];
  let delivery = Promise.resolve(),
    failed;
  async function lane(list, restoreOnly) {
    try {
      for await (const item of restoreAhead(list, lookup, width)) {
        if (failed) return;
        if (restoreOnly && !item.hit) {
          late.push(item);
          continue;
        }
        const response = item.hit ? item.hit.response : await draw(item);
        if (failed) return;
        delivery = delivery.then(() => deliver(item, response));
        await delivery;
      }
    } catch (err) {
      failed ??= err;
    }
  }
  await Promise.all([lane(renders, false), lane(loads, true)]);
  if (failed) throw failed;
  for (const item of late) {
    item.began = performance.now();
    await deliver(item, await draw(item));
  }
  return true;
}
