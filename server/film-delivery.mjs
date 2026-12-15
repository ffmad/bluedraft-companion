// Exercise the installed Companion, in a new Chrome profile, through the
// same buttons as the user. There is no privileged renderer or media route.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { launchChromeCdp } from "./verify-studio.mjs";

const frames = new Map([
  ["4:5", [1080, 1350]],
  ["16:9", [1920, 1080]],
  ["9:16", [1044, 1856]],
]);
const graphics = ["story", "logo", "clean"];
const elapsed = (since) => Math.round(performance.now() - since);
const fileHash = async (file) => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};

export function optionsForFilm(action, id, values) {
  const port = Number(values.port ?? 4177);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Expected a local port.");
  if (!/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(id)) throw Error("Expected a local project ID.");
  const write = action === "export";
  if (!write && action !== "verify") throw Error("Expected export or verify.");
  if (write && !values.out?.trim()) throw Error("Choose a new folder with --out.");
  if (!write && ["out", "highlights", "graphics", "silent", "replay", "model"].some((k) => Object.hasOwn(values, k)))
    throw Error("Use film export to select a cut or write files.");
  const ratio = values.ratio ?? (write ? "4:5" : "16:9");
  const size = frames.get(ratio);
  const style = values.graphics ?? "story";
  if (!size || !graphics.includes(style)) throw Error("Select 4:5, 16:9 or 9:16 and story, logo or clean graphics.");
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && (!Number.isFinite(limit) || limit <= 0)) throw Error("--limit takes seconds.");
  if (values.variant !== undefined && !values.variant.trim()) throw Error("Missing finish name.");
  return {
    ...values,
    id,
    write,
    ratio,
    style,
    width: size[0],
    height: size[1],
    limit,
    origin: "http://127.0.0.1:" + port,
  };
}

export async function inspectMovie(name, { width, height, silent }, duration) {
  const { Input, MP4, FilePathSource } = await import("mediabunny");
  const input = new Input({ formats: [MP4], source: new FilePathSource(name) });
  try {
    const track = await input.getPrimaryVideoTrack(),
      sound = await input.getPrimaryAudioTrack();
    if (!track || track.codec !== "avc" || track.displayWidth !== width || track.displayHeight !== height)
      throw Error("Unexpected video format or dimensions.");
    const stats = await track.computePacketStats();
    if (
      Math.abs((await track.computeDuration()) - duration) > 0.0001 ||
      stats.packetCount !== Math.round(duration * 30) ||
      Math.abs(stats.averagePacketRate - 30) > 0.01
    )
      throw Error("Incomplete film or unexpected frame rate.");
    if (
      silent
        ? sound
        : !sound ||
          sound.codec !== "aac" ||
          sound.sampleRate !== 48000 ||
          sound.numberOfChannels !== 2 ||
          Math.abs((await sound.computeDuration()) - duration) > 0.06
    )
      throw Error("Unexpected audio format or duration.");
    return {
      codec: "H.264",
      fps: 30,
      frames: stats.packetCount,
      bitrate: Math.round(stats.averageBitrate),
      audio: sound ? "AAC stereo 48 kHz" : null,
    };
  } finally {
    input.dispose();
  }
}

async function collect(dir, extension, check, timeout = 120000) {
  const begin = performance.now();
  // Chrome renames completed files atomically in this fresh profile.
  while (elapsed(begin) < timeout) {
    const file = (await fs.readdir(dir)).find((n) => n.endsWith(extension));
    if (file) return path.join(dir, file);
    await check();
    await wait(60);
  }
  throw Error("Browser download timed out for " + extension);
}

function clocks() {
  const button = document.querySelector(".ct-rebuild");
  button.addEventListener(
    "click",
    () => {
      const start = performance.now();
      const log = (window.__bdStudy = { first: null, done: null, samples: [] });
      const read = () => {
        const bar = document.querySelector(".creation-film .deck input");
        if (bar) {
          const at = performance.now() - start;
          log.first ??= at;
          const value = Number(bar.value);
          if (value !== log.samples.at(-1)?.[0]) log.samples.push([value, at]);
          if (value >= Number(bar.max)) {
            log.done = at;
            return;
          }
        }
        requestAnimationFrame(read);
      };
      requestAnimationFrame(read);
    },
    { capture: true, once: true },
  );
}

export function playbackStats({ samples, done, first }) {
  const delta = samples
    .slice(1)
    .map(([, t], i) => t - samples[i][1])
    .sort((a, b) => a - b);
  if (done == null || first == null || delta.length < 2 || samples.at(-1)[0] !== 32)
    throw Error("The creation film did not finish.");
  const round = (value) => Math.round(value * 100) / 100;
  const span = done - first;
  if (
    span <= 0 ||
    samples[0][0] > 0.25 ||
    samples.some(([v, t], i) => i && (v <= samples[i - 1][0] || t < samples[i - 1][1]))
  )
    throw Error("Playback jumped or restarted.");
  return {
    click_to_first_ms: Math.round(first),
    click_to_end_ms: Math.round(done),
    playback_ms: Math.round(span),
    updates: samples.length,
    updates_per_second: round(((samples.length - 1) * 1000) / span),
    median_ms: round(delta[Math.floor(delta.length * 0.5)]),
    p95_ms: round(delta[Math.floor(delta.length * 0.95)]),
    longest_gap_ms: round(delta.at(-1)),
    gaps_over_50_ms: delta.filter((dt) => dt > 50).length,
  };
}

async function produce(cdp, dir, opts, report) {
  const { send, evalJs: js } = cdp;
  const q = (s) => "document.querySelector(" + JSON.stringify(s) + ")";
  const click = (s) => js(q(s) + ".click()");
  const errorState =
    q(".creation-film .pending button") +
    "?" +
    q(".pending span") +
    "?.innerText:" +
    q(".delivery-error, .creation-cover [role=alert]") +
    "?.innerText";
  let exception;
  cdp.onEvent(({ method, params }) => {
    if (method === "Runtime.exceptionThrown") exception = params.exceptionDetails.text;
  });
  const check = async () => {
    const issue = exception || (await js(errorState));
    if (issue) throw Error(issue);
  };
  const until = async (predicate, timeout = 15000) => {
    const begin = performance.now();
    while (elapsed(begin) < timeout) {
      if (await js("Boolean(" + predicate + ")")) return;
      await check();
      await wait(60);
    }
    throw Error("Companion did not reach the requested state.");
  };
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dir });
  await send("Emulation.setDeviceMetricsOverride", {
    width: opts.width,
    height: opts.height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
  });
  await send("Page.navigate", { url: opts.origin + "/project/" + encodeURIComponent(opts.id) + "?view=creation" });
  await until(q(".creation-cover.shown .ct-rebuild"));
  if (opts.variant) {
    const choice = await js(
      'Array.from(document.querySelectorAll(".variants button")).findIndex(b=>b.getAttribute("aria-label")===' +
        JSON.stringify(opts.variant) +
        ")",
    );
    if (choice < 1) throw Error("Finish unavailable.");
    await click(".variants button:nth-child(" + (choice + 1) + ")");
    await until(
      q(".variants span") +
        "?.innerText===" +
        JSON.stringify(opts.variant) +
        "&&" +
        q(".variants") +
        '?.ariaBusy==="false"',
    );
  }
  await js("(" + clocks.toString() + ")()");
  const { x, y } = await js(
    "(()=>{const b=" +
      q(".ct-rebuild") +
      ';b.scrollIntoView({block:"center"});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()',
  );
  const started = performance.now();
  for (const type of ["mousePressed", "mouseReleased"])
    await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  await until(q(".creation-film .film-run"), 120000);
  const settings = await js(q(".creation-film") + ".dataset.look");
  if (settings) {
    report.look=projectLook(JSON.parse(settings));
    if (!report.look) throw Error("Malformed film look.");
  }
  if (!opts.write) {
    await until("window.__bdStudy?.done", 65000);
    report.playback = playbackStats(await js("window.__bdStudy"));
  }
  await click(".film-run");
  await until(q(".run-report"));
  await click(".run-report");
  const proof = await collect(dir, "-run.json", check, 10000);
  const build = JSON.parse(await fs.readFile(proof, "utf8"));
  if (
    build.source.revision !== opts.revision ||
    build.cached_stages !== 0 ||
    build.mode !== "strict" ||
    build.gltf.errors ||
    Object.values(build.checks).some((g) => g.p0)
  )
    throw Error("Fresh build failed verification.");
  Object.assign(report, {
    model_sha256: build.model_sha256,
    source: build.source,
    local_build_ms: build.local_build_ms,
    build_to_ready_ms: build.build_to_ready_ms,
    cached_stages: build.cached_stages,
    gltf: build.gltf,
    checks: build.checks,
  });
  if (!opts.write) return;
  let model;
  if (opts.model) {
    await click(".run-model");
    model = await collect(dir, ".glb", check, 20000);
    if ((await fileHash(model)) !== build.model_sha256) throw Error("GLB differs from the verified model.");
    report.model_file = "model.glb";
  }
  await click(".film-run");
  await click(".open-delivery");
  await until(q(".save-film"));
  await click(".delivery-frames button:nth-child(" + ([...frames.keys()].indexOf(opts.ratio) + 1) + ")");
  await click(".delivery-titles button:nth-child(" + (graphics.indexOf(opts.style) + 1) + ")");
  if (opts.highlights) await click(".delivery-length button:nth-child(2)");
  if (opts.silent) await click(".delivery-audio:not(.replay-switch) input");
  if (opts.replay) await click(".replay-switch input");
  const length = Number(await js(q(".preview-transport input") + ".max"));
  const extra = length - (opts.highlights ? 16 : 32);
  if (
    !Number.isFinite(length) ||
    (opts.replay ? Math.abs(extra - build.build_to_ready_ms / 1000) > 0.034 : extra !== 0)
  )
    throw Error("The installed Companion did not select this edit.");
  await click(".save-film");
  const video = await collect(dir, ".mp4", check);
  report.click_to_video_ms = elapsed(started);
  await until(q(".save-film"));
  await click(".delivery-mode button:nth-child(2)");
  await until(q(".orbit"));
  await click(".save-film");
  const cover = await collect(dir, ".png", check, 20000);
  const header = (await fs.readFile(cover)).subarray(0, 24);
  if (
    header.toString("ascii", 1, 4) !== "PNG" ||
    header.readUInt32BE(16) !== opts.width ||
    header.readUInt32BE(20) !== opts.height
  )
    throw Error("Unexpected cover format or dimensions.");
  const metrics = await inspectMovie(video, opts, length);
  Object.assign(report, {
    graphics: opts.style,
    edit: opts.highlights ? "highlights" : "full",
    build_replay: !!opts.replay,
    video: { ...metrics, sha256: await fileHash(video) },
    cover_sha256: await fileHash(cover),
  });
  await check();
  return { video, cover, proof, model };
}

import { projectLook } from "../packages/design-brain/shaders.mjs";
export async function deliverFilm(opts) {
  const begin = performance.now();
  const report = { schema: "bluedraft.creation.delivery.v1", width: opts.width, height: opts.height };
  const destination = opts.write ? path.resolve(opts.out) : null;
  if (
    destination &&
    (await fs.stat(destination).then(
      () => true,
      (e) => {
        if (e.code !== "ENOENT") throw e;
        return false;
      },
    ))
  )
    throw Error("Choose a new folder. Destination exists.");
  const meta = await fetch(opts.origin + "/api/creation/" + encodeURIComponent(opts.id) + "/rebuild", {
    redirect: "error",
    signal: AbortSignal.timeout(4500),
  }).then((r) => r.json());
  const pin = opts.variant ? meta.variants?.find((v) => v.variant === opts.variant) : meta;
  if (!meta.available || !pin?.revision || pin.preview)
    throw Error("Prepare this project and finish in strict mode first.");
  if (meta.stage) throw Error("A local build is in progress.");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bd-film-delivery-"));
  try {
    const chrome = await launchChromeCdp();
    let files;
    try {
      files = await produce(chrome, dir, { ...opts, revision: pin.revision }, report);
    } finally {
      chrome.cleanup();
    }
    if (destination && files) {
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.mkdir(destination, { mode: 0o700 });
      const contents = [
        ["film.mp4", files.video],
        ["cover.png", files.cover],
        ["build.json", files.proof],
      ];
      if (files.model) contents.push([report.model_file, files.model]);
      for (const [name, src] of contents)
        await fs.copyFile(src, path.join(destination, name), fs.constants.COPYFILE_EXCL);
    }
    report.total_ms = elapsed(begin);
    if (opts.limit) report.within_limit = (report.playback?.click_to_end_ms ?? report.total_ms) < opts.limit * 1000;
    if (destination)
      await fs.writeFile(path.join(destination, "delivery.json"), JSON.stringify(report, null, 2) + "\n", {
        flag: "wx",
      });
    return report;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
