// Produce a reproducible static location through the same local Companion UI.
// There is no new server endpoint, arbitrary file import, upload or film job.
import { parseArgs, isDeepStrictEqual } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { unzipSync } from "three/examples/jsm/libs/fflate.module.js";
import { parseDocument, weatherOnly } from "../src/environment/document.ts";
import { driveSpeeds, localAddress } from "../src/environment/landmarks.ts";
import { actorCheck } from "../src/environment/handoff.ts";
import { launchChromeCdp, probeServer } from "./verify-studio.mjs";

import { stableImageOrder } from "./environment-images.mjs";
import {
  environmentContext,
  pruneCaptures,
  readCapture,
  runtime,
  saveCapture,
  setKey,
  snapshot,
} from "./environment-set-cache.mjs";

const usage =
  "bluedraft-companion environment export <project-id> --out <new-folder> [--camera <name>] [--look <name>] [--seat chase|cab|side --at <metres> [--speed <m/s>] [--sync]] [--split] [--require-clear] [--cache <folder> [--cache-mb N]] [--port 4177]";
function check(ok, msg) {
  if (!ok) throw Error(msg);
}
export function environmentOptions(args) {
  const str = { type: "string" },
    flag = { type: "boolean" };
  const {
    values: v,
    positionals: [action, id, ...other],
  } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      out: str,
      cache: str,
      "cache-mb": str,
      port: str,
      look: str,
      camera: str,
      seat: str,
      at: str,
      speed: str,
      sync: flag,
      split: flag,
      "require-clear": flag,
    },
  });
  check(
    action === "export" && !other.length && id && /^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(id) && v.out?.trim(),
    usage,
  );
  const cacheMB = Number(v["cache-mb"] ?? 1024);
  check(v["cache-mb"] == null || v.cache, "--cache-mb requires --cache.");
  check(
    Number.isSafeInteger(cacheMB) && cacheMB > 0 && Number.isSafeInteger(cacheMB * 1024 ** 2),
    "Choose a positive whole number of MiB.",
  );
  if (v.cache != null) {
    check(v.cache.trim(), "Choose a cache directory.");
    const rel = path.relative(path.resolve(v.out), path.resolve(v.cache));
    check(
      rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel),
      "Keep the cache outside the export folder.",
    );
  }
  const port = Number(v.port ?? 4177);
  check(Number.isInteger(port) && port > 0 && port < 65536, "Choose a valid local port.");
  const landmark = {};
  for (const [key, value] of [
    ["camera", v.camera],
    ["look", v.look],
  ]) {
    if (value == null) continue;
    check(value.trim() && value.length <= 128 && !/[\x00-\x1f]/.test(value), "Expected a named " + key + ".");
    landmark[key] = value;
  }
  if (v.seat != null || v.at != null || v.sync || v.speed != null) {
    const speed = Number(v.speed ?? 8),
      at = Number(v.at);
    check(
      ["cab", "side", "chase"].includes(v.seat) && v.at?.trim() && Number.isFinite(at) && at >= 0,
      "Use --seat chase|cab|side and --at followed by a nonnegative route station.",
    );
    check(driveSpeeds.includes(speed), "Supported speeds are " + driveSpeeds.join(", ") + " m/s.");
    landmark.ride = { at, seat: v.seat, speed, sync: !!v.sync };
  }
  const base = "http://127.0.0.1:" + port;
  return {
    id,
    base,
    url: localAddress(base, id, null, landmark),
    landmark,
    out: path.resolve(v.out),
    ...(v.cache ? { cache: path.resolve(v.cache), cacheMB } : {}),
    split: !!v.split,
    requireClear: !!v["require-clear"],
  };
}
const outputs = [
  "site.glb",
  "environment.bdenv.json",
  "placement.json",
  "sky.hdr",
  "README.md",
  "LICENSE-hypbr.txt",
  "view.jolt",
  "preview.jolt",
];
const extra = ["actors.glb", "actors-mask.png", "check-actors.ndjson", "empty.jolt", "empty-preview.jolt"];
const text = (buf) => new TextDecoder().decode(buf);
const digest = (buf) => createHash("sha256").update(buf).digest("hex");
function checkGlb(file, data, placement) {
  const glb = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  check(
    glb.length > 24 &&
      glb.toString("ascii", 0, 4) === "glTF" &&
      glb.readUInt32LE(4) === 2 &&
      glb.readUInt32LE(8) === glb.length,
    "Incomplete " + file,
  );
  const tree = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
  check(
    tree.meshes?.length &&
      tree.buffers.every((b) => b.uri === undefined) &&
      (tree.images ?? []).every((i) => Number.isInteger(i.bufferView)),
    "Expected embedded geometry and textures in " + file,
  );
  const actual = tree.nodes
    .map((n) => n.extras?.blueDraftPlacementId)
    .filter(Boolean)
    .sort();
  const expected = placement.poses
    .filter((p) => p.file === file)
    .map((p) => p.id)
    .sort();
  check(isDeepStrictEqual(expected, actual), "Wrong model placement in " + file);
  if (file === "site.glb") check(tree.cameras?.length, "Missing view camera.");
  const movers = placement.poses.filter((p) => p.file === "actors.glb").map((p) => p.id);
  const byId = new Map(placement.lights.filter((l) => l.file === file).map((l) => [l.id, l]));
  for (const n of tree.nodes) {
    if (!n.extensions?.KHR_lights_punctual) continue;
    const source = byId.get(n.extras?.blueDraftLightId);
    check(
      source && source.mount === n.extras?.blueDraftMount && n.name === "Practical " + source.slot,
      "Wrong light identity in " + file,
    );
    byId.delete(source.id);
    check(
      (file === "actors.glb") === movers.includes(n.extras?.blueDraftMount),
      "A light was placed on the wrong layer.",
    );
  }
  check(byId.size === 0, "Missing light in " + file);
  return {
    meshes: tree.meshes.length,
    placements: actual,
    lights: tree.extensions?.KHR_lights_punctual?.lights.length ?? 0,
  };
}
export function inspectSet(opt, archive, still) {
  const names = opt.split ? [...outputs, ...extra] : outputs;
  // Names from an archive are never joined to a destination path. Only the
  // known, fixed outputs are read and only after bounding uncompressed size.
  let used = 0;
  const files = unzipSync(archive, {
    filter: (entry) => {
      check(
        names.includes(entry.name) && Number.isSafeInteger(entry.originalSize) && entry.originalSize > 0,
        "Unexpected or empty package entry.",
      );
      used += entry.originalSize;
      check(used <= 1024 ** 3, "Set exceeds the 1 GiB delivery limit.");
      return true;
    },
  });
  check(
    names.every((name) => files[name]?.length),
    "Incomplete set. Check layer selection and Bluedraft version.",
  );
  check(
    still.length > 24 &&
      still.toString("ascii", 1, 4) === "PNG" &&
      still.readUInt32BE(16) === 1920 &&
      still.readUInt32BE(20) === 1080,
    "Expected a 1920 × 1080 still.",
  );
  const doc = parseDocument(text(files["environment.bdenv.json"]));
  const scene = JSON.parse(text(files["placement.json"]));
  if (opt.split) {
    const mask = Buffer.from(files["actors-mask.png"]);
    check(
      mask.length > 24 &&
        mask.toString("ascii", 1, 4) === "PNG" &&
        mask.readUInt32BE(16) === 1920 &&
        mask.readUInt32BE(20) === 1080,
      "Expected a full-size isolated geometry mask.",
    );
    check(text(files["check-actors.ndjson"]) === actorCheck(scene.camera), "Wrong route model test camera.");
  }
  const { camera, look, ride } = opt.landmark;
  const chosen = doc.stage.views.find((v) => v.label === (camera ?? doc.stage.start));
  check(chosen, "Unknown camera " + camera);
  check(
    scene.version === 1 &&
      scene.poses.length === doc.stage.objects.length &&
      scene.units === "m" &&
      scene.up === "+Y",
    "Inconsistent set manifest.",
  );
  if (look) {
    const preset = doc.stage.looks?.find((l) => l.label === look);
    check(
      preset && isDeepStrictEqual(weatherOnly(doc.stage.climate), weatherOnly(preset.climate)),
      "Unknown or mismatched look " + look,
    );
  }
  if (ride) {
    check(
      scene.poses.some((p) => Math.abs(p.station - ride.at) < 1e-5),
      "Could not reach the requested station.",
    );
    if (ride.sync)
      check(
        scene.routeCheck &&
          Math.abs(scene.weatherSeconds - (ride.at - scene.routeCheck.from) / ride.speed) < 0.001,
        "Weather clock and journey are out of sync.",
      );
  } else {
    for (const key of ["eye", "target"])
      check(
        chosen[key].every((n, i) => Math.abs(n - scene.camera[key][i]) < 0.0001),
        "Mismatch at saved camera " + key,
      );
  }
  if (opt.requireClear) check(scene.routeCheck?.clear === true, "No clear vehicle route.");
  const ids = scene.lights.map((l) => l.id);
  check(
    new Set(ids).size === ids.length &&
      scene.lights.every((l) => Number.isSafeInteger(l.slot) && l.slot > 0 && l.id === "practical_" + l.slot),
    "Missing or duplicate light identity.",
  );
  for (const key of names.filter((n) => n.endsWith(".jolt"))) {
    const annotated = Array.from(text(files[key]).matchAll(/^# point_light\("([^"]+)"/gm), (m) => m[1]);
    const expected = scene.lights
      .filter((l) => !key.startsWith("empty") || l.file === "site.glb")
      .map((l) => l.id);
    check(isDeepStrictEqual(annotated, expected), "Mismatched light labels in " + key);
  }
  const layers = {};
  for (const file of names.filter((n) => n.endsWith(".glb"))) {
    files[file] = stableImageOrder(files[file]);
    layers[file] = checkGlb(file, files[file], scene);
  }
  check(
    Object.values(layers).reduce((n, l) => n + l.lights, 0) === scene.lights.length,
    "Incomplete light rig.",
  );
  for (const key of ["preview.jolt", "view.jolt"]) {
    check(text(files[key]).includes('import("actors.glb"') === opt.split, "Wrong layers in " + key);
  }
  if (opt.split)
    for (const key of ["empty.jolt", "empty-preview.jolt"])
      check(!text(files[key]).includes("actors.glb"), "Unexpected route layer in " + key);
  return {
    files: Object.fromEntries([...names.map((k) => [k, files[k]]), ["reference.png", still]]),
    summary: {
      title: doc.title,
      view: chosen.label,
      landmark: opt.landmark,
      layers,
      weatherSeconds: scene.weatherSeconds,
      routeClear: scene.routeCheck?.clear ?? null,
      surfaceBake: scene.surfaceBake,
    },
  };
}

async function assertNew(out) {
  try {
    await fs.lstat(out);
  } catch (e) {
    if (e.code === "ENOENT") return;
    throw e;
  }
  throw Error("Choose a new destination. Already exists: " + out);
}

async function captureEnvironment(opt, dir, tab) {
  const { send, evalJs: js } = tab;
  const errors = [];
  tab.onEvent(({ method, params: p }) => {
    if (method === "Runtime.exceptionThrown")
      errors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text);
    if (method === "Runtime.consoleAPICalled" && p.type === "error")
      errors.push(
        p.args
          .map((x) => x.value ?? x.description)
          .join(" ")
          .slice(0, 256),
      );
    if (method === "Network.responseReceived" && p.response.status >= 400)
      errors.push(p.response.status + " " + new URL(p.response.url).pathname);
  });
  for (const area of ["Page", "Runtime", "Network"]) await send(area + ".enable");
  if (opt.cache) await send("Network.setExtraHTTPHeaders", { headers: { "Accept-Encoding": "identity" } });
  await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dir });
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1920,
    height: 1080,
    mobile: false,
    deviceScaleFactor: 1,
  });
  // Stop weather at frame zero, except when it follows the route station.
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await send("Page.navigate", { url: opt.url });
  const until = async (label, fn, limit = 60000) => {
    const deadline = performance.now() + limit;
    do {
      if (errors.length) throw Error(errors[0]);
      const value = await fn();
      if (value) return value;
      const err = await js(
        'document.querySelector(".site-feedback .warning,.sites [role=alert]")?.innerText',
      );
      if (err) throw Error(err);
      await delay(95);
    } while (performance.now() < deadline);
    throw Error("Timed out waiting for " + label);
  };
  const click = async (selector) => {
    const query = "document.querySelector(" + JSON.stringify(selector) + ")";
    await until(selector, () => js("!!(" + query + "?.offsetWidth&&!" + query + ".disabled)"), 8000);
    await js(query + ".click()");
  };
  const download = async (suffix) => {
    const f = await until(
      "download " + suffix,
      async () => (await fs.readdir(dir)).find((n) => n.endsWith(suffix)),
      120000,
    );
    const file = path.join(dir, f);
    const info = await fs.lstat(file);
    check(info.isFile() && info.size < 1024 ** 3, "Invalid download size.");
    return fs.readFile(file);
  };
  await until("loaded environment", () =>
    js('document.querySelector(".site-editor")?.dataset.ready==="true"'),
  );
  const context = await js("(" + environmentContext + ")()");
  check(context?.backend === "WebGPU", "The environment has no configured WebGPU device.");
  const ride = opt.landmark.ride;
  const current = await js(`(()=>({
    camera:document.querySelector('[data-camera][aria-current="true"]')?.dataset.camera,
    station:document.querySelector(".trip")?.valueAsNumber,
    seat:document.querySelector('[data-seat].lit')?.dataset.seat,
    speed:document.querySelector('.site-editor select[aria-label^=Travel]')?.value,
    synced:document.querySelector('[data-trip-clock]')?.getAttribute('aria-pressed')==='true',
    mode:document.querySelector('.site-editor')?.dataset.mode
   }))()`);
  if (ride) {
    check(
      current.mode === "drive" &&
        current.seat === ride.seat &&
        Math.abs(current.station - ride.at) < 1e-5 &&
        Number(current.speed) === ride.speed &&
        current.synced === ride.sync,
      "The model cannot reach that route position and seat.",
    );
  } else if (opt.landmark.camera)
    check(current.camera === opt.landmark.camera, "Unknown camera " + opt.landmark.camera);
  if (opt.landmark.look && !ride) {
    await click("[data-tool=Weather]");
    await click("[data-light-tab=Looks]");
    const active = await js(
      'Array.from(document.querySelectorAll("[data-look][aria-pressed=true]"),e=>e.dataset.look)',
    );
    check(active.includes(opt.landmark.look), "Unknown look " + opt.landmark.look);
    await click('[aria-label="Close settings"]');
  }
  if (opt.split)
    check(await js('!!document.querySelector("[data-mode-button=drive]")'), "No route model to separate.");
  if (opt.requireClear) {
    check(await js('!!document.querySelector("[data-check-route]")'), "No vehicle route.");
    await click("[data-check-route]");
    check(
      await js('document.querySelector(".trip-report")?.dataset.clear==="true"'),
      "Blocked vehicle route.",
    );
    await click('.pop [aria-label="Dismiss"]');
  }
  const loaded = performance.now();
  await click('[aria-label="Save still"]');
  const still = await download(".png");
  await click(".export-site");
  await click(opt.split ? "[data-export=split]" : "[data-export=set]");
  const archive = await download(".zip");

  if (errors.length) throw Error(errors[0]);
  return { archive, still, loaded, context };
}

export async function exportEnvironment(opt) {
  const begin = performance.now();
  await assertNew(opt.out);
  const catalog = await probeServer(opt.base);
  check(catalog, "Start the local Bluedraft server first.");
  const project = [...catalog.projects, ...(catalog.iterations ?? [])].find(
    (p) => p.id === opt.id && p.tags?.includes("environment") && !p.archived,
  );
  check(project, "Choose a registered local environment.");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bluedraft-set-"));
  let tab;
  try {
    tab = await launchChromeCdp();
    let capture, checked, key, backend, packed;
    const cache = opt.cache
      ? { status: "miss", scope: digest(JSON.stringify([opt.base, opt.id, project.dir])) }
      : undefined;
    if (cache) {
      try {
        const [inputs, platform] = await Promise.all([snapshot(opt, catalog), runtime(tab)]);
        backend = platform;
        key = cache.key = setKey(opt, inputs, backend);
        capture = await readCapture(opt, key);
        packed = performance.now();
        checked = inspectSet(opt, capture.archive, capture.still);
        cache.status = "hit";
      } catch (e) {
        if (!key) cache.status = "bypass";
        cache.reason = e.code === "ENOENT" ? "empty" : e.message;
      }
    }
    if (!checked) {
      capture = await captureEnvironment(opt, dir, tab);
      packed = performance.now();
      checked = inspectSet(opt, capture.archive, capture.still);
    }
    const loaded = capture.loaded ?? packed;
    if (key) {
      // A build or source changed while the page was loading or during cache IO.
      // Never publish a mixed snapshot.
      const again = await snapshot(opt, await probeServer(opt.base));
      check(
        key === setKey(opt, again, backend),
        "Environment inputs changed during export. Retry with stable inputs.",
      );
      if (cache.status === "miss") {
        try {
          cache.stored = await saveCapture(opt, key, capture);
          if (!cache.stored) cache.reason = "above cache quota";
        } catch (e) {
          cache.stored = false;
          cache.reason = e.message;
        }
      }
      try {
        Object.assign(cache, await pruneCaptures(opt, key));
      } catch (e) {
        cache.quotaWarning = e.message;
      }
    }
    const verified = performance.now();
    const { files, summary } = checked;
    // Nothing in the destination is written until we have checked the set.
    // mkdir is exclusive, including if two workers race for this path.
    await fs.mkdir(path.dirname(opt.out), { recursive: true });
    await fs.mkdir(opt.out, { mode: 0o700 });
    const written = [];
    try {
      const assets = {};
      for (const [name, data] of Object.entries(files)) {
        const file = path.join(opt.out, name);
        await fs.writeFile(file, data, { flag: "wx" });
        written.push(file);
        assets[name] = { bytes: data.byteLength, sha256: digest(data) };
      }
      const report = {
        format: 1,
        project: opt.id,
        ...summary,
        context: capture.context,
        assets,
        cache,
        localUrl: opt.url,
        ms: {
          open: Math.round(loaded - begin),
          captureAndPack: Math.round(packed - loaded),
          verifyAndCache: Math.round(verified - packed),
          total: Math.round(performance.now() - begin),
        },
      };
      await fs.writeFile(path.join(opt.out, "delivery.json"), JSON.stringify(report, null, 2) + "\n", {
        flag: "wx",
      });
      return { ...summary, folder: opt.out, context: capture.context, cache, ms: report.ms };
    } catch (e) {
      for (const file of written) await fs.unlink(file).catch(() => {});
      await fs.rmdir(opt.out).catch(() => {});
      throw e;
    }
  } finally {
    tab?.cleanup();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
export async function runEnvironmentExport(args) {
  if (args.length === 0 || args.includes("--help")) {
    console.log(usage);
    return;
  }
  console.log(JSON.stringify(await exportEnvironment(environmentOptions(args)), null, 2));
}
