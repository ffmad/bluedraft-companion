import {
  openShotCache,
  processFrames,
  frameKey,
  rawGeometryKey,
  rawStamp,
  cloneOrCopyFile,
  keyOf,
  sha as hash,
  fileHash,
  encoderStamp,
} from "./environment-shot-cache.mjs";
import { analyzeEnvironmentFramesMotion } from "./motion-qa.mjs";
import { extractEnvironmentLocalMarkers } from "./editorial-audio-markers.mjs";
import { mkdir, readFile, writeFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { parseDocument } from "../src/environment/document.ts";
import { generate } from "../src/environment/kernel.ts";
import { Field } from "../src/environment/field.ts";
import { connectFinisher } from "./environment-bridge.mjs";
import { movieArgs, openMovie } from "./environment-movie.mjs";
import { renderExposure } from "./cine-plan.mjs";
import { timeline } from "./environment-timeline.mjs";

const usage =
  "bluedraft-companion environment shot <exported-set> --plan <json> --out <new-folder> [--frames 0,12,24] [--render] [--video] [--reuse <rendered-shot>] [--cache <private-folder>] [--cache-mb N] [--scout 0,12,24] [--no-geometry-reuse]";
const json = (path, data) => writeFile(path, JSON.stringify(data, null, 2) + "\n");
const ms = (start) => Math.round((performance.now() - start) * 10) / 10;
function paths(out, f, air) {
  const files = air
    ? { out: join(out, "raw", f.out), depth_out: join(out, "depth", f.out) }
    : { out: join(out, f.out) };
  if (f.mask_actors) files.mask_out = join(out, "mask", f.out);
  return files;
}
async function render(input, out, mount, frames, air, save, post, cache, assets, scouting, onMiss, geometryReuse = true) {
  const worker = spawn(process.env.JOLTEON_BIN || "jolteon", ["batch-worker", "--backend", "gpu"], {
    cwd: input,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exited = once(worker, "exit").catch(() => null);
  const lines = createInterface({ input: worker.stdout })[Symbol.asyncIterator]();
  const read = async () => {
    const { value, done } = await lines.next();
    if (done) throw Error("Jolteon stopped before responding");
    const res = JSON.parse(value);
    if (!res.ok && !res.ready)
      throw Error(
        [res.error ?? "Jolteon rejected request", res.frame != null ? "frame " + res.frame : "", res.summary]
          .filter(Boolean)
          .join(" / "),
      );
    return res;
  };
  const request = async (data) => {
    worker.stdin.write(JSON.stringify(data) + "\n");
    return read();
  };
  const geoStats = {
    enabled: Boolean(geometryReuse),
    executed: 0,
    raw_cache_hits: 0,
    reused_within_shot: 0,
    reused_from_cache: 0,
    total_reused: 0,
  };
  const stats = { frames: [], geometry_reuse: geoStats };
  const seenGeometry = new Map();
  let complete = false;
  let write, writeError;
  try {
    await once(worker, "spawn");
    stats.worker = await read();
    if (!stats.worker.ready || !["metal", "vulkan", "gpu"].includes(stats.worker.backend))
      throw Error("GPU worker required for mounted shots");
    if (frames.some(f=>f.cinematic_lens_v1) && !stats.worker.cinematic_lens_v1)
      throw Error("Outdoor cinema requires a Jolteon worker with cinematic_lens_v1");
    if (frames.some((f) => f.paired_shadows) && !stats.worker.paired_shadows_v1)
      throw Error("Paired shadows require a supported Jolteon Metal worker");
    if (frames.some((f) => f.near_shadow_samples) && !stats.worker.near_shadow_samples_v1)
      throw Error("Near-light sampling requires a supported Jolteon Metal worker");
    if (cache || geometryReuse) stats.stamp = rawStamp(assets, mount, stats.worker, air);
    const cloneVerifiedPlate = async (srcEntry, outputs, targetFrame) => {
      for (const [name, destPath] of Object.entries(outputs)) {
        const srcPath = srcEntry.outputs[name];
        if (!srcPath) throw Error(`Missing source plate ${name} for geometry reuse`);
        await cloneOrCopyFile(srcPath, destPath);
        if ((await fileHash(destPath)) !== srcEntry.hashes[name]) {
          throw Error(`Geometry reuse SHA-256 verification failed for ${name} on frame ${targetFrame}`);
        }
      }
      return { ...srcEntry.response, frame: targetFrame };
    };
    const lookup = async (f) => {
      const outputs = paths(out, f, air);
      const key = cache && frameKey(stats.stamp, f);
      const geoKey = geometryReuse ? rawGeometryKey(stats.stamp, f) : null;
      if (cache) {
        const { hit, reason } = await cache.get(
          "raw",
          key,
          outputs,
          ({ response, hashes }) =>
            response?.ok &&
            response.strict_pass === true &&
            response.frame === f.frame &&
            response.png_sha256 === hashes.out &&
            response.depth_sha256 === hashes.depth_out &&
            response.mask_sha256 === hashes.mask_out,
        );
        if (hit) {
          geoStats.raw_cache_hits++;
          if (geoKey && !seenGeometry.has(geoKey)) {
            seenGeometry.set(geoKey, {
              outputs,
              hashes: hit.hashes,
              response: hit.response,
              sourceFrame: f.frame,
            });
          }
          return { outputs, key, geoKey, hit, reason: undefined, reuseSource: "raw_cache", reusedFromFrame: f.frame };
        }
        if (geoKey) {
          const geoRes = await cache.get(
            "raw-geo",
            geoKey,
            outputs,
            ({ response, hashes }) =>
              response?.ok &&
              response.strict_pass === true &&
              response.png_sha256 === hashes.out &&
              response.depth_sha256 === hashes.depth_out &&
              response.mask_sha256 === hashes.mask_out,
          );
          if (geoRes.hit) {
            geoStats.reused_from_cache++;
            geoStats.total_reused++;
            const adapted = { ...geoRes.hit.response, frame: f.frame };
            if (!seenGeometry.has(geoKey)) {
              seenGeometry.set(geoKey, {
                outputs,
                hashes: geoRes.hit.hashes,
                response: adapted,
                sourceFrame: geoRes.hit.response.frame,
              });
            }
            return {
              outputs,
              key,
              geoKey,
              hit: { ...geoRes.hit, response: adapted },
              reason: undefined,
              reuseSource: "raw_geo_cache",
              reusedFromFrame: geoRes.hit.response.frame,
            };
          }
        }
        return { outputs, key, geoKey, hit: undefined, reason };
      }
      return { outputs, key, geoKey, hit: undefined, reason: undefined };
    };
    const remaining = new Set(frames.map((f) => f.frame));
    stats.restore_overlap = await processFrames(
      frames,
      lookup,
      cache && !scouting ? 3 : 1,
      cache && !scouting
        ? (f) =>
            cache.likelyRaw(frameKey(stats.stamp, f)) ||
            (geometryReuse && Boolean(cache.likelyRawGeo?.(rawGeometryKey(stats.stamp, f))))
        : null,
      async (item) => {
        const { frame: f, outputs, key, geoKey } = item;
        if (writeError) throw writeError;
        // Safe within-shot exact repeated-geometry reuse (zero extra GPU work on held/identical plates!).
        if (geoKey && seenGeometry.has(geoKey)) {
          const srcEntry = seenGeometry.get(geoKey);
          const reusedResp = await cloneVerifiedPlate(srcEntry, outputs, f.frame);
          geoStats.reused_within_shot++;
          geoStats.total_reused++;
          item.hit = { response: reusedResp, hashes: srcEntry.hashes };
          item.reuseSource = "within_shot";
          item.reusedFromFrame = srcEntry.sourceFrame;
          return reusedResp;
        }
        onMiss?.();
        // A full hit needs a current worker fingerprint, but no geometry upload.
        if (!stats.mount) {
          const start = performance.now();
          stats.mount = await request(mount);
          stats.mount_wall_ms = ms(start);
        }
        const {shutterPoses,...base}=f;
        const response = shutterPoses
          ? await renderExposure(request, shutterPoses.map(p=>({...base,...p})),outputs)
          : await request({ ...f, ...outputs });
        if (!response.ok || response.frame !== f.frame || (f.strict && response.strict_pass !== true))
          throw Error("Missing strict acceptance or wrong response for frame " + f.frame);
        const hashes = {};
        await Promise.all(
          Object.entries(outputs).map(async ([name, path]) => {
            hashes[name] = await fileHash(path);
          }),
        );
        if (hashes.out !== response.png_sha256 || !(await stat(outputs.out)).size)
          throw Error("Invalid image written for frame " + f.frame);
        if (air) response.depth_sha256 = hashes.depth_out;
        if (outputs.mask_out) response.mask_sha256 = hashes.mask_out;
        geoStats.executed++;
        if (geoKey && !seenGeometry.has(geoKey)) {
          seenGeometry.set(geoKey, { outputs, hashes, response, sourceFrame: f.frame });
        }
        // A validated frame may go to the compositor while its private copy
        // is checked. Keep at most one raw cache write in flight.
        if (cache) {
          await write;
          if (writeError) throw writeError;
          write = (async () => {
            await cache.put("raw", key, outputs, { hashes, response });
            if (geoKey) await cache.put("raw-geo", geoKey, outputs, { hashes, response });
          })().catch((err) => {
            writeError = err;
          });
        }
        return response;
      },
      async ({ frame: f, began: at, hit, key, geoKey, reason, reuseSource, reusedFromFrame }, response) => {
        if (writeError) throw writeError;
        stats.frames.push({
          frame: f.frame,
          key,
          geo_key: geoKey ?? undefined,
          hit: Boolean(hit),
          reuse_source: reuseSource ?? undefined,
          reused_from_frame: reusedFromFrame ?? undefined,
          miss: reason,
          wall_ms: ms(at),
          response,
        });
        await post?.(f, response, Boolean(hit && reuseSource !== "within_shot"));
        remaining.delete(f.frame);
        stats.next_frame = remaining.values().next().value ?? null;
        if (stats.frames.length === 1 || stats.frames.length % 12 === 0) await save(stats);
      },
    );
    await write;
    if (writeError) throw writeError;
    complete = true;
  } finally {
    worker.stdin.end();
    if (!complete) worker.kill();
    const ended = await exited;
    await write;
    await save(stats);
    if (complete && ended?.[0] !== 0) throw Error("Jolteon exited abnormally");
  }
  return stats;
}
export async function planShot(input, plan) {
  const [p, doc, wasm] = await Promise.all([
    readFile(join(input, "placement.json"), "utf8"),
    readFile(join(input, "environment.bdenv.json"), "utf8"),
    readFile(new URL("../src/environment/kernel.wasm", import.meta.url)),
  ]);
  const manifest = JSON.parse(p),
    env = parseDocument(doc);
  const { instance } = await WebAssembly.instantiate(wasm, {});
  const field = new Field(generate(instance.exports, JSON.stringify(env)));
  const sampled = timeline(env, field, manifest, plan);
  for (const layer of sampled.mount.layers) await stat(join(input, layer.model));
  if (manifest.sky) await stat(join(input, "sky.hdr"));
  return { ...sampled, climate: env.stage.climate, env, manifest };
}
export function subset(frames, spec) {
  if (spec === undefined) return frames;
  if (!/^\d+(,\d+)*$/.test(spec)) throw Error("Expected frame numbers, separated by commas");
  return [...new Set(spec.split(",").map(Number))].map((i) => {
    if (!frames[i]) throw Error("Out-of-range frame " + i);
    return frames[i];
  });
}
export async function runShot(args) {
  const { values: o, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      plan: { type: "string" },
      out: { type: "string" },
      render: { type: "boolean" },
      reuse: { type: "string" },
      video: { type: "boolean" },
      frames: { type: "string" },
      cache: { type: "string" },
      "cache-mb": { type: "string" },
      scout: { type: "string" },
      "no-geometry-reuse": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (o.help) return console.log(usage);
  if (!o.plan || !o.out || positionals.length !== 1) throw Error(usage);
  if (o.video && o.frames !== undefined) throw Error("Encode only a complete shot");
  const start = performance.now();
  const input = resolve(positionals[0]),
    out = resolve(o.out);
  const plan = JSON.parse(await readFile(o.plan, "utf8"));
  const scene = await planShot(input, plan);
  const { mount, frames, checks, climate } = scene;
  const selected = subset(frames, o.frames);
  if (o.scout !== undefined && (o.frames !== undefined || o.reuse || !(o.render || o.video)))
    throw Error("Scout order requires a full render");
  const first = o.scout === undefined ? [] : subset(frames, o.scout);
  const order = first.length ? [...first, ...selected.filter((f) => !first.includes(f))] : selected;
  if (o.cache === "") throw Error("Expected cache directory");
  if (o["cache-mb"] !== undefined && !o.cache) throw Error("--cache-mb requires --cache");
  if (o.cache && (plan.strict === false || !(o.render || o.video || o.reuse)))
    throw Error("Frame reuse requires strict rendering");
  const cache =
    o.cache &&
    (await openShotCache(
      resolve(o.cache),
      input,
      o["cache-mb"] === undefined ? undefined : Number(o["cache-mb"]),
    ));
  const geometryReuse = !o["no-geometry-reuse"] && plan.geometry_reuse !== false && plan.strict !== false;
  let hashes, archive;
  if (o.reuse && !plan.air) throw Error("Reusing colour and depth requires an air pass");
  const source = o.reuse ? resolve(o.reuse) : out;
  const report = {
    version: 1,
    cache: cache?.stats,
    scout: first.map((f) => f.frame),
    plan,
    climate,
    sampled_frames: frames.length,
    sweep_samples: checks,
    selected: selected.map((f) => f.frame),
    geometry_reuse: { enabled: geometryReuse, executed: 0, raw_cache_hits: 0, reused_within_shot: 0, reused_from_cache: 0, total_reused: 0 },
    action_markers: extractEnvironmentLocalMarkers(plan, frames),
    motion_qa: analyzeEnvironmentFramesMotion(frames, { fps: plan.fps, plan, holds: plan.holds ?? [] }),
    plan_ms: ms(start),
    status: "planned",
  };
  if (plan.air || cache || geometryReuse) {
    // The same shot and actual set bytes are required for a weather-only
    // replay. Never infer correspondence from a matching path or title.
    const assets = [...mount.layers.map((l) => l.model), ...(scene.manifest.sky ? ["sky.hdr"] : [])];
    hashes = await Promise.all(assets.map((name) => fileHash(join(input, name))));
    report.asset_hashes = Object.fromEntries(assets.map((name, i) => [name, hashes[i]]));
    if (plan.air) report.plate_key = hash(JSON.stringify({ hashes, mount, selected }));
    if (o.reuse) {
      const old = JSON.parse(await readFile(join(source, "shot.json"), "utf8"));
      if (old.plate_key !== report.plate_key || !["rendered", "encoded"].includes(old.status))
        throw Error("Mismatched set, motion or render settings");
      const log = JSON.parse(await readFile(join(source, "render.json"), "utf8"));
      report.archive_worker = log.worker;
      archive = log.frames.map((item) => item.response);
      for (const [i, f] of selected.entries()) {
        const p = paths(source, f, true),
          a = log.frames[i]?.response;
        if (
          a?.frame !== f.frame ||
          !a.ok ||
          (f.strict && a.strict_pass !== true) ||
          a.png_sha256 !== (await fileHash(p.out)) ||
          (p.mask_out && a.mask_sha256 !== (await fileHash(p.mask_out))) ||
          a.depth_sha256 !== (await fileHash(p.depth_out))
        )
          throw Error("Invalid plate for frame " + f.frame);
      }
      report.reused = selected.length;
    }
  }
  await mkdir(out);
  if (plan.air && !o.reuse) {
    await mkdir(join(out, "raw", "frames"), { recursive: true });
    await mkdir(join(out, "depth", "frames"), { recursive: true });
  }
  if (plan.mask_actors && !o.reuse) await mkdir(join(out, "mask", "frames"), { recursive: true });
  await mkdir(join(out, "frames"));
  // Relative to the original export for input. Frame outputs are absolute to
  // avoid accidental writes into that set when replayed by a worker.
  await writeFile(
    join(out, "frames.ndjson"),
    [mount, ...selected.map((f) => ({ ...f, ...paths(out, f, plan.air) }))]
      .map((f) => JSON.stringify(f))
      .join("\n") + "\n",
  );
  const record = () => json(join(out, "shot.json"), report);
  await record();
  if (o.render || o.video || o.reuse) {
    // Queue filenames until the first actual render or finish miss.
    // If every image hits, check the movie before starting FFmpeg.
    const movie = o.video ? openMovie(out, plan, Boolean(cache?.stats.movie.entries)) : undefined;
    try {
      report.status = "rendering";
      await record();
      let post, stats;
      if (plan.air) {
        post = connectFinisher(
          import("./environment-air.mjs").then(({ openAir }) =>
            openAir(scene, selected, out, (f) => paths(source, f, true), plan, cache, movie),
          ),
        );
      }
      try {
        if (!o.reuse)
          stats = await render(
            input,
            out,
            mount,
            order,
            plan.air,
            (s) =>
              json(
                join(out, "render.json"),
                first.length || cache ? { ...s, frames: [...s.frames].sort((a, b) => a.frame - b.frame) } : s,
              ),
            post ? post.submit : movie ? (f, _response, hit) => movie.submit(f, hit) : undefined,
            cache,
            hashes,
            first.length > 0,
            movie?.start,
            geometryReuse,
          );
        else for (const [i, f] of selected.entries()) await post.submit(f, archive[i]);
      } finally {
        if (post) report.air = { ...(await post.close()), overlap: !o.reuse };
      }
      if (stats?.geometry_reuse) report.geometry_reuse = stats.geometry_reuse;
      report.motion_qa = analyzeEnvironmentFramesMotion(frames, {
        fps: plan.fps,
        plan,
        holds: plan.holds ?? [],
        rawRenderFrames: stats?.frames ?? (archive ? archive.map((r) => ({ frame: r.frame, response: r })) : null),
        compositedFrames: report.air?.results ?? null,
      });
      report.frames_ms = ms(start);
      report.status = "rendered";
      if (o.video) {
        const encodeStart = performance.now();
        const encoderArgs = movieArgs(plan);
        const files = { video: join(out, "motion.mp4") };
        const ordered = (report.air?.results ?? stats.frames).slice().sort((a, b) => a.frame - b.frame);
        const framesHash = keyOf(ordered.map((f) => f.png_sha256 ?? f.response.png_sha256));
        const encoder = cache && (await encoderStamp());
        const key = cache && keyOf([encoder, framesHash, encoderArgs, movieArgs(plan, true)]);
        const { hit, reason } =
          cache && !movie.active
            ? await cache.get("movie", key, files, (info) => info.framesHash === framesHash)
            : { reason: cache ? (cache.stats.movie.entries ? "recomputed" : "empty") : undefined };
        if (movie.active && cache) cache.stats.movie.misses++;
        if (movie.active) await movie.finish();
        else if (!hit) {
          const proc = spawn("ffmpeg", encoderArgs, { cwd: out, stdio: "inherit" });
          const [code] = await once(proc, "exit");
          if (code !== 0) throw Error("ffmpeg encode failed");
        }
        const video = hit?.hashes.video ?? (await fileHash(files.video));
        if (cache && !hit) await cache.put("movie", key, files, { framesHash, hashes: { video } });
        report.movie = {
          key,
          encoder,
          hit: Boolean(hit),
          miss: reason,
          framesHash,
          sha256: video,
          overlap: movie.active,
          tail_ms: ms(encodeStart),
        };
        report.status = "encoded";
      }
    } catch (e) {
      await movie?.abort();
      report.status = "failed";
      report.total_ms = ms(start);
      await cache?.prune().catch(() => {});
      report.error = e.message;
      await record();
      throw e;
    }
  }
  await cache?.prune();
  report.total_ms = ms(start);
  await record();
  console.log(
    JSON.stringify({
      out,
      status: report.status,
      frames: selected.length,
      checks,
      plan_ms: report.plan_ms,
      total_ms: report.total_ms,
      cache: report.cache,
    }),
  );
}
