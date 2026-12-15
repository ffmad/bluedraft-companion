// Optional private, content-addressed cache for complete, validated local sets.
// Cache files are data. Neither URLs nor filesystem paths come from a cached record.
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openBridge } from "./environment-bridge.mjs";
import { parseDocument } from "../src/environment/document.ts";

const sha = (data) => createHash("sha256").update(data).digest("hex");
const hash = (value) => sha(JSON.stringify(value));
const dist = path.resolve(process.env.BD_COMPANION_DIST || fileURLToPath(new URL("../dist/", import.meta.url)));
const MB = 1024 ** 2;
const limit = 1024 * MB;

async function get(url, max, asText = false) {
  // A compressed response may be cached by mtime. Use original bytes even for
  // same-size texture replacements with a preserved modification timestamp.
  const res = await fetch(url, {
    headers: { "accept-encoding": "identity" },
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok || Number(res.headers.get("content-length")) > max) {
    await res.body?.cancel();
    throw Error("Missing or oversized set dependency.");
  }
  let n = 0;
  const parts = [],
    digest = createHash("sha256");
  for await (const bytes of res.body) {
    n += bytes.length;
    if (n > max) throw Error("Set dependency exceeds size limit.");
    if (asText) parts.push(bytes);
    else digest.update(bytes);
  }
  if (!n) throw Error("Empty set dependency.");
  return asText ? Buffer.concat(parts).toString() : digest.digest("hex");
}

async function parallel(items, n, fn) {
  const results = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]);
      }
    }),
  );
  return results;
}

async function application(base) {
  // Verify the *served* bundle, worker, kernel and all surface plates. Only
  // the per-request catalog in the bootstrap script is variable.
  const index = await get(base + "/", 32 * MB, true);
  const shell = index.replace(/<script>window\.__BD_BOOT__=.*?;<\/script>/, "");
  if (shell !== (await fs.readFile(path.join(dist, "index.html"), "utf8")))
    throw Error("Different app build.");
  const files = (await fs.readdir(dist, { recursive: true, withFileTypes: true }))
    .filter((f) => f.isFile())
    .map((f) => path.relative(dist, path.join(f.parentPath, f.name)).split(path.sep).join("/"))
    .sort()
    .filter((n) => n.startsWith("assets/") || n.startsWith("environment/"));
  if (!files.length) throw Error("Unbuilt app.");
  const staticFiles = await parallel(files, 8, async (name) => {
    const file = await get(base + "/" + name.split("/").map(encodeURIComponent).join("/"), 64 * MB);
    if (file !== sha(await fs.readFile(path.join(dist, name)))) throw Error("Different deployed asset.");
    return [name, file];
  });
  const modules = await Promise.all(
    [
      "./environment-delivery.mjs",
      "./environment-set-cache.mjs",
      "./environment-images.mjs",
      "./verify-studio.mjs",
      "../src/environment/document.ts",
      "../src/environment/landmarks.ts",
      "../src/environment/handoff.ts",
    ].map(async (p) => sha(await fs.readFile(new URL(p, import.meta.url)))),
  );
  return hash([shell, staticFiles, modules]);
}

export async function worldDigest(opt, catalog) {
  if (
    ![...(catalog?.projects ?? []), ...(catalog?.iterations ?? [])].some(
      (p) => p.id === opt.id && p.tags?.includes("environment") && !p.archived,
    )
  )
    throw Error("Unavailable local environment.");
  const url = (id) => opt.base + "/api/file/" + encodeURIComponent(id) + "/";
  const source = await get(url(opt.id) + "environment.bdenv.json", 8 * MB, true);
  const world = parseDocument(source);
  const pairs = new Map(world.stage.objects.map((o) => [JSON.stringify([o.project, o.asset]), o]));
  const refs = await parallel([...pairs.values()], 3, async ({ project, asset }) => {
    const id = encodeURIComponent(project);
    if (
      ![...catalog.projects, ...(catalog.iterations ?? [])].some(
        (p) => p.id === project && p.primaryGlbUrl && !p.archived,
      )
    )
      throw Error("Unavailable project.");
    const m = JSON.parse(await get(opt.base + "/api/project/" + id, 32 * MB, true));
    const g = m.glbs.find((g) => g.name === asset);
    if (
      m.id !== project ||
      !g ||
      !/^(sub\/)?[^/\\]+\.glb$/i.test(asset) ||
      g.url !== "/api/file/" + id + "/" + asset.split("/").map(encodeURIComponent).join("/")
    )
      throw Error("Unsupported local reference.");
    const revision = [g.mtimeMs || 0, g.sizeKb, m.blueprint?.spec_hash ?? ""].join(":");
    const endpoint = new URL(g.url, opt.base);
    endpoint.searchParams.set("v", revision);
    return [project, asset, revision, await get(endpoint, limit)];
  });
  return hash([sha(source), refs]);
}

export async function snapshot(opt, catalog) {
  return Promise.all([application(opt.base), worldDigest(opt, catalog)]).then(hash);
}

// Executed in Chrome on the actual environment canvas. Never manufacture a
// context on an unused canvas to report successful renderer initialization.
export function environmentContext() {
  const canvas = document.querySelector('.site-editor canvas[data-backend="WebGPU"]');
  const config = canvas?.getContext("webgpu")?.getConfiguration();
  if (!config?.device || !canvas.width || !canvas.height) return null;
  const info = config.device.adapterInfo;
  return {
    backend: "WebGPU",
    engine: canvas.dataset.engine,
    renderer: [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(" "),
    format: config.format,
    width: canvas.width,
    height: canvas.height,
  };
}

export async function runtime(tab) {
  const version = await tab.send("Browser.getVersion");
  // about:blank has no trustworthy origin. Probe the adapter from the
  // private loopback page before spending time on a potential cache hit.
  const bridge = await openBridge(1, 1);
  try {
    await bridge.navigate(tab);
    const adapter = await tab.evalJs(`(async () => {
      const a = await navigator.gpu?.requestAdapter({powerPreference:"high-performance"});
      if (!a) return null;
      const i = a.info;
      return ["WebGPU", i.vendor, i.architecture, i.device, i.description,
        a.limits.maxTextureDimension2D, Array.from(a.features).sort()];
    })()`);
    if (!adapter?.[1] || !version.revision) throw Error("Unknown WebGPU adapter.");
    return hash([version, adapter, os.release(), process.platform, process.arch, process.version]);
  } finally {
    bridge.close();
  }
}

export function setKey(opt, dependencies, backend) {
  return hash([1, opt.url, opt.split, opt.requireClear, dependencies, backend]);
}

const keyPattern = /^[a-f0-9]{64}$/;
const namespace = (opt) => path.join(opt.cache, "environment-sets-v1");
export const quota = (opt) => (opt.cacheMB ?? 1024) * MB;
async function entry(opt, key, create) {
  if (!keyPattern.test(key)) throw Error("Invalid set cache key.");
  const root = namespace(opt);
  const dir = path.join(root, key);
  if (create) await fs.mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await fs.lstat(root)).isDirectory()) throw Error("Unsafe cache location.");
  if (create) await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await fs.lstat(dir)).isDirectory()) throw Error("Unsafe cache entry.");
  return dir;
}

export async function readCapture(opt, key) {
  const dir = await entry(opt, key, false);
  async function file(name, max) {
    const p = path.join(dir, name);
    const st = await fs.lstat(p);
    if (!st.isFile() || st.size <= 0 || st.size > max) throw Error("Invalid cache file.");
    return fs.readFile(p);
  }
  const record = JSON.parse(await file("verified.json", 4096));
  if (record.key !== key) throw Error("Wrong set cache entry.");
  const [archive, still] = await Promise.all([file("set.zip", limit), file("reference.png", 32 * MB)]);
  if (record.archive !== sha(archive) || record.still !== sha(still)) throw Error("Damaged set cache.");
  return { archive, still };
}

export async function saveCapture(opt, key, { archive, still }) {
  const proof = JSON.stringify({ key, archive: sha(archive), still: sha(still) });
  if (archive.length + still.length + Buffer.byteLength(proof) > quota(opt)) return false;
  const dir = await entry(opt, key, true);
  async function publish(name, data) {
    const temp = path.join(dir, randomUUID() + ".part");
    try {
      await fs.writeFile(temp, data, { flag: "wx", mode: 0o600 });
      await fs.rename(temp, path.join(dir, name));
    } finally {
      await fs.unlink(temp).catch(() => {});
    }
  }
  await Promise.all([publish("set.zip", archive), publish("reference.png", still)]);
  // Commit proof last. Readers during a write must verify both digests.
  await publish("verified.json", proof);
  return true;
}

// Only complete archives created by the exporter participate in eviction.
// A scope shared with frame caches, ongoing writes and foreign files is safe.
export async function pruneCaptures(opt, current) {
  const root = namespace(opt);
  const stats = { limit_bytes: quota(opt), managed_bytes: 0, evicted: 0 };
  const state = await fs.lstat(root).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (!state) return stats;
  if (!state.isDirectory() || state.mode & 0o077) throw Error("Set cache must be private.");
  const names = ["verified.json", "set.zip", "reference.png"];
  const entries = [];
  for (const d of await fs.readdir(root, { withFileTypes: true })) {
    if (!d.isDirectory() || !keyPattern.test(d.name)) continue;
    const dir = path.join(root, d.name);
    try {
      const owner = await fs.lstat(dir);
      if (!owner.isDirectory() || owner.mode & 0o077) continue;
      const files = await fs.readdir(dir);
      if (files.length !== 3 || names.some((n) => !files.includes(n))) continue;
      const sizes = await Promise.all(names.map((n) => fs.lstat(path.join(dir, n))));
      if (sizes.some((s) => !s.isFile() || s.nlink !== 1 || s.mode & 0o077) || sizes[0].size > 4096) continue;
      const proof = JSON.parse(await fs.readFile(path.join(dir, names[0]), "utf8"));
      if (proof.key !== d.name || !keyPattern.test(proof.archive) || !keyPattern.test(proof.still)) continue;
      const bytes = sizes.reduce((sum, item) => sum + item.size, 0);
      stats.managed_bytes += bytes;
      entries.push({ dir, key: d.name, bytes, time: sizes[0].mtimeMs, owner, sizes });
    } catch {
      /* Incomplete or unknown entry. */
    }
  }
  // Oldest first, retaining this run's archive when it fits.
  entries.sort((a, b) => Number(a.key === current) - Number(b.key === current) || a.time - b.time);
  for (const entry of entries) {
    if (stats.managed_bytes <= stats.limit_bytes) break;
    // Even a perfectly named directory must have matching payload digests.
    try {
      await readCapture(opt, entry.key);
    } catch {
      stats.managed_bytes -= entry.bytes;
      continue;
    }
    const old = path.join(root, ".evict-" + randomUUID());
    try {
      await fs.rename(entry.dir, old);
    } catch (e) {
      if (e.code === "ENOENT") continue;
      throw e;
    }
    // A writer might have replaced the directory or a file after the scan.
    // If anything changed, leave this isolated entry for manual recovery.
    const same = (a, b) => a.ino === b.ino && a.dev === b.dev && a.size === b.size && a.mtimeMs === b.mtimeMs;
    const detached = await fs.lstat(old);
    if (!detached.isDirectory() || !same(entry.owner, detached))
      throw Error("Set directory changed during eviction.");
    const files = await Promise.all(names.map((name) => fs.lstat(path.join(old, name))));
    if (files.some((f, i) => !f.isFile() || !same(entry.sizes[i], f)))
      throw Error("Set contents changed during eviction.");
    // Never recursively delete: only the three checked cache files.
    for (const name of names) await fs.unlink(path.join(old, name));
    await fs.rmdir(old);
    stats.evicted++;
    stats.managed_bytes -= entry.bytes;
  }
  return stats;
}
