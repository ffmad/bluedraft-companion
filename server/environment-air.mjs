// Offline WebGPU finishing. Only an empty tab, local code and the worker's
// own colour/depth pairs are involved. No asset URL or browser upload.
import { normalizeShaders } from "../packages/design-brain/shaders.mjs";
import { finishKey, sha, keyOf } from "./environment-shot-cache.mjs";
import { openBridge, finishInBrowser } from "./environment-bridge.mjs";
import { extractShotTrackTimelines, hasDynamicSurfaceWeather } from "../src/environment/surfaceWeather.ts";
import { generate } from "../src/environment/kernel.ts";
import { Field } from "../src/environment/field.ts";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import { launchChromeCdp } from "./verify-studio.mjs";

// Canvas image decoding quantizes a 16-bit depth PNG to eight bits.
// Decode the worker's non-interlaced grayscale16 PNG directly instead.
export function rayDepth(png, w, h) {
  if (
    png.readUInt32BE(0) !== 0x89504e47 ||
    png.readUInt32BE(16) !== w ||
    png.readUInt32BE(20) !== h ||
    png[24] !== 16 ||
    png[25] !== 0 ||
    png[28] !== 0
  )
    throw Error("Expected a matching grayscale16 depth PNG");
  const data = [];
  for (let p = 8; p + 12 <= png.length; ) {
    const n = png.readUInt32BE(p);
    if (p + n + 12 > png.length) throw Error("Truncated depth image");
    if (png.toString("ascii", p + 4, p + 8) === "IDAT") data.push(png.subarray(p + 8, p + 8 + n));
    p += n + 12;
  }
  const stride = 2 * w,
    maxOutputLength = (1 + stride) * h;
  const pixels = inflateSync(Buffer.concat(data), { maxOutputLength });
  if (pixels.length !== maxOutputLength) throw Error("Invalid depth buffer length");
  const out = Buffer.alloc(stride * h);
  for (let row = 0, p = 0; row < h; row++) {
    const filter = pixels[p++],
      base = stride * row;
    if (filter > 4) throw Error("Unknown depth filter");
    if (filter === 0) {
      pixels.copy(out, base, p, p + stride);
      p += stride;
      continue;
    }
    for (let i = 0; i < stride; i++) {
      const k = base + i,
        a = i < 2 ? 0 : out[k - 2],
        b = row ? out[k - stride] : 0,
        c = i < 2 || !row ? 0 : out[k - stride - 2];
      let ref;
      if (filter === 4) {
        const pa = Math.abs(b - c),
          pb = Math.abs(a - c),
          pc = Math.abs(a + b - 2 * c);
        ref = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else ref = filter === 1 ? a : filter === 2 ? b : (a + b) >> 1;
      out[k] = pixels[p++] + ref;
    }
  }
  return out.swap16();
}
export async function openAir({ env, manifest, frames: allFrames }, frames, out, lookup, plan, cache, movie) {
  const settings = plan.weather;
  const start = performance.now();
  const bundled = await build({
    entryPoints: [fileURLToPath(new URL("../src/environment/shotAir.ts", import.meta.url))],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "Finish",
    target: "chrome120",
    minify: true,
  });
  const tab = await launchChromeCdp();
  let bridge;
  try {
    const [w, h] = frames[0].size;
    const config = structuredClone(env);
    if (plan.shaders != null) config.stage.climate.shaders = normalizeShaders(plan.shaders);
    for (const [key, value] of Object.entries(settings ?? {})) {
      if (
        !["precipitation", "fog", "mist", "wind"].includes(key) ||
        !Number.isFinite(value) ||
        value < 0 ||
        value > 1
      )
        throw Error("Invalid atmospheric override " + key);
      config.stage.climate[key] = value;
    }
    const args = [
      config,
      manifest.poses.map(({ id, translation, rotation, scale }) => ({ id, translation, rotation, scale })),
      manifest.lights,
      w,
      h,
    ];
    if (hasDynamicSurfaceWeather(config, plan)) {
      const resources = {};
      for (const key of [
        "worn_gray_asphalt/albedo_delit",
        "worn_gray_asphalt/normal",
        "sandstone_canyon_strata/albedo_delit",
        "sandstone_canyon_strata/normal",
        "raw_pitted_concrete/albedo_delit",
      ]) {
        const url = "/environment/" + key + ".webp";
        resources[url] = await readFile(new URL("../public" + url, import.meta.url), "base64");
      }
      const wasmBytes = await readFile(new URL("../src/environment/kernel.wasm", import.meta.url));
      const { instance } = await WebAssembly.instantiate(wasmBytes, {});
      const field = new Field(generate(instance.exports, JSON.stringify(config)));
      const tracks = extractShotTrackTimelines(config, field, allFrames ?? frames);
      args.push({
        amount: plan.surface_detail ?? 0,
        resources,
        wasm: wasmBytes.toString("base64"),
        tracks,
      });
    }
    // Bound concurrent decodes/PNG snapshots even for a 4k or 8k replay.
    const capacity = Math.max(1, Math.min(4, Math.floor(6500000 / (w * h))));
    bridge = await openBridge(w, h, capacity);
    await bridge.navigate(tab);
    const backend = await tab.evalJs(
      bundled.outputFiles[0].text +
        "\n(async()=>{window.airFilm=await Finish.create(..." +
        JSON.stringify(args) +
        ");return window.airFilm.backend;})()",
    );
    const stamp =
      cache &&
      keyOf([
        await tab.send("Browser.getVersion"),
        backend,
        bundled.outputFiles[0].text,
        args,
        rayDepth.toString(),
        finishInBrowser.toString(),
        "blob-png-r16-webgpu-v2",
      ]);
    const setup_ms = Math.round(performance.now() - start);
    const pending = new Set();
    let activeAt = 0,
      work = 0,
      count = 0,
      error;
    const results = new Map();
    async function draw(frame, response) {
      const began = performance.now();
      const file = join(out, frame.out);
      const key = cache && finishKey(stamp, frame, response);
      const item = { frame: frame.frame, key };
      results.set(frame.frame, item);
      if (cache) {
        const { hit, reason } = await cache.get(
          "finish",
          key,
          { png: file },
          (info) => info.hashes.png?.length === 64,
        );
        if (hit) {
          item.png_sha256 = hit.hashes.png;
          item.hit = true;
          await movie?.submit(frame, true);
          item.wall_ms = Math.round(performance.now() - began);
          return;
        }
        item.miss = reason;
      }
      const { out: src, depth_out } = lookup(frame);
      const [png, depth] = await Promise.all([readFile(src), readFile(depth_out)]);
      const data = await bridge.exchange(png, rayDepth(depth, w, h), (path) =>
        tab.evalJs("(" + finishInBrowser + ")(..." + JSON.stringify([path, frame]) + ")"),
      );
      await writeFile(file, data);
      await movie?.submit(frame);
      item.png_sha256 = sha(data);
      if (cache) await cache.put("finish", key, { png: file }, { hashes: { png: item.png_sha256 } });
      item.wall_ms = Math.round(performance.now() - began);
      count++;
    }
    // Encoders may complete out of order. Account for the union of busy
    // intervals, not the sum of overlapping draw latencies.
    return {
      async submit(frame, response) {
        if (pending.size >= capacity) await Promise.race(pending);
        if (error) throw error;
        if (!pending.size) activeAt = performance.now();
        const task = draw(frame, response)
          .catch((e) => {
            error ??= e;
          })
          .finally(() => {
            pending.delete(task);
            if (!pending.size) work += performance.now() - activeAt;
          });
        pending.add(task);
      },
      async close() {
        try {
          await Promise.all(pending);
          if (error) throw error;
          return {
            backend,
            transport: "binary",
            capacity,
            frames: results.size,
            computed: count,
            stamp,
            results: [...results.values()].sort((a, b) => a.frame - b.frame),
            setup_ms,
            active_ms: Math.round(work),
            overlap: true,
          };
        } finally {
          bridge.close();
          tab.cleanup();
        }
      },
    };
  } catch (e) {
    bridge?.close();
    tab.cleanup();
    throw e;
  }
}
