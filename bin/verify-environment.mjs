#!/usr/bin/env node
/**
 * Exercise the same browser entry points as a designer. Use the running
 * loopback Companion instance and a fresh Chrome profile. All environment drafts and
 * downloads made by this check live in temporary storage.
 */
import { parseArgs } from "node:util";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { unzipSync } from "three/examples/jsm/libs/fflate.module.js";
import { parseDocument, starter } from "../src/environment/document.ts";
import { environmentContext } from "../server/environment-set-cache.mjs";
import { launchChromeCdp, probeServer } from "../server/verify-studio.mjs";
const {
  values: { project, port, help, set, air, "require-clear": requireClear },
} = parseArgs({
  options: {
    project: { type: "string" },
    port: { type: "string", default: "4177" },
    help: { type: "boolean" },
    air: { type: "boolean" },
    set: { type: "boolean" },
    "require-clear": { type: "boolean" },
  },
});
if (help) {
  console.log(
    "Usage: pnpm verify:environment [--project <local environment ID>] [--port 4177] [--set] [--air] [--require-clear]",
  );
  process.exit(0);
}
assert(Number.isInteger(+port) && +port > 0 && +port < 65536, "Invalid port");
const base = "http://127.0.0.1:" + Number(port);
const catalog = await probeServer(base);
assert(catalog, "Start Companion before checking environments.");
if (project)
  assert(
    [...catalog.projects, ...(catalog.iterations ?? [])].some((p) => p.id === project),
    "Choose a registered environment.",
  );
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-environments-"));
const issues = new Set();
const stats = { project };
let tab;
try {
  tab = await launchChromeCdp();
  const { send, evalJs: js } = tab;
  tab.onEvent(({ method, params: p }) => {
    if (method === "Runtime.exceptionThrown")
      issues.add(p.exceptionDetails.exception?.description || p.exceptionDetails.text);
    if (method === "Runtime.consoleAPICalled" && ["warning", "error"].includes(p.type))
      issues.add(
        p.args
          .map((v) => v.value || v.description)
          .join(" ")
          .slice(0, 300),
      );
    if (method === "Network.responseReceived" && p.response.status >= 400)
      issues.add(p.response.status + " " + new URL(p.response.url).pathname);
  });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dir });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  const size = async (width, height) => {
    await send("Emulation.setDeviceMetricsOverride", { width, height, mobile: width < 890, deviceScaleFactor: 1 });
    await delay(135);
  };
  async function until(what, check, secs = 22) {
    const stop = Date.now() + secs * 1000;
    while (Date.now() < stop) {
      const v = await check();
      if (v) return v;
      const error = await js(
        'document.querySelector(".sites [role=alert], .site-feedback .warning")?.textContent',
      );
      if (error) throw Error(error);
      await delay(60);
    }
    throw Error("Timed out checking " + what);
  }
  const element = (s) => "document.querySelector(" + JSON.stringify(s) + ")";
  const visible = (s) => until(s, () => js(element(s) + "?.offsetWidth>0"));

  // Check hit testing. A hidden control or a button obscured by a floating
  // sheet should fail even if calling .click() from JS would have worked.
  const click = async (s) => {
    await visible(s);
    await js(element(s) + '.scrollIntoView({block:"nearest",behavior:"instant"})');
    const point = await until("hit target " + s, () =>
      js(`(()=>{
    const el=${element(s)};
    if(!el||el.disabled)return null;
    const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
    return el.contains(document.elementFromPoint(x,y))?{x,y}:null
  })()`),
    );
    for (const type of ["mousePressed", "mouseReleased"])
      await send("Input.dispatchMouseEvent", {
        type,
        ...point,
        button: "left",
        buttons: type === "mousePressed" ? 1 : 0,
        clickCount: 1,
      });
    await delay(95);
  };

  const open = async (search) => {
    await send("Page.navigate", { url: base + "/" + search });
    await delay(205);
  };
  const loaded = () => visible('.site-editor[data-ready="true"]');
  const saved = () =>
    until("saved draft", () => js("document.querySelector('.site-editor')?.dataset.draft?.startsWith('local-')"));
  const read = (s) => js(element(s) + "?.innerText");
  const setInput = async (s, v) => {
    await visible(s);
    await js(
      "(()=>{const e=" +
        element(s) +
        ";e.value=" +
        JSON.stringify(v) +
        ";for(const t of ['input','change'])e.dispatchEvent(new Event(t,{bubbles:true}))})()",
    );
  };
  const file = async (suffix) => {
    const name = await until("download " + suffix, () => fs.readdirSync(dir).find((s) => s.endsWith(suffix)), 60);
    return fs.readFileSync(path.join(dir, name));
  };
  const exit = async () => {
    await click('[aria-label="Back to environments"]');
    await until("closed", () => js("!document.querySelector('.site-editor')"));
  };
  async function fits(width, height) {
    await size(width, height);
    await visible(".site-editor");
    const viewport = await js(
      "[document.documentElement.scrollWidth,document.querySelector('.site-editor').scrollWidth,document.querySelector('.site-editor').scrollHeight]",
    );
    assert(
      viewport[0] <= width + 1 && viewport[1] <= width + 1 && viewport[2] <= height + 1,
      "Overflow at " + [width, height] + " / " + viewport,
    );
  }
  await size(1400, 900);
  await open("?section=environments");
  await visible('[data-start="blank"]');
  for (const id of ["range", "valley", "isles", "blank"]) {
    await click('[data-start="' + id + '"]');
    await loaded();
    if (id !== "blank") await exit();
  }
  stats.starters = 4;
  stats.context = await js("(" + environmentContext + ")()");
  assert.equal(stats.context?.backend, "WebGPU", "No configured WebGPU environment.");
  assert.match(stats.context.engine, /webgpu/i);

  await click('[data-tool="Terrain"]');
  await setInput('input[aria-label="Relief"]', 10);
  await loaded();
  await saved();
  const local = await js("location.search");
  assert.match(local, /world=local-/);
  await fits(390, 844);
  await click('[aria-label="Undo"]');
  await loaded();
  assert.equal(await js('document.querySelector("input[aria-label=Relief]").valueAsNumber'), 0);
  await click('[aria-label="Redo"]');
  await loaded();
  assert.equal(await js('document.querySelector("input[aria-label=Relief]").valueAsNumber'), 10);
  await fits(844, 390);
  await exit();
  await visible('[data-world^="local-"]');
  await size(1400, 900);
  await open(local);
  await loaded();
  await click('[data-tool="Terrain"]');
  assert.equal(await js('document.querySelector("input[aria-label=Relief]").valueAsNumber'), 10);
  await click('[data-tool="Terrain"]');
  stats.localDraft = true;
  if (project) {
    await exit();
    await open("?section=environments&world=" + encodeURIComponent(project));
    await loaded();
  }
  const context = await js("(" + environmentContext + ")()");
  assert.equal(context?.backend, "WebGPU", "The reopened site has no configured WebGPU device.");
  if (project) stats.projectContext = context;
  await click('[aria-label="Scene information"]');
  stats.snapshot = (await read(".pop")).split("\n");
  await click('.pop [aria-label="Dismiss"]');
  await click('[aria-label="Save still"]');
  const png = await file(".png");
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1920, 1080]);
  assert(png.length > 40000, "Suspiciously small image");
  stats.pngBytes = png.length;
  await click(".export-site");
  await click('[data-export="recipe"]');
  const recipe = parseDocument((await file(".bdenv.json")).toString());
  stats.models = recipe.stage.objects.length;
  assert.equal(
    await js("document.querySelector('[data-check-route]')!==null"),
    recipe.stage.objects.some((o) => o.ride),
  );
  if (set) {
    await click(".export-site");
    await click('[data-export="set"]');
    const files = unzipSync(await file(".zip"));
    const glb = Buffer.from(files["site.glb"].buffer, files["site.glb"].byteOffset, files["site.glb"].byteLength);
    assert.equal(glb.toString("ascii", 0, 4), "glTF");
    assert.equal(glb.length, glb.readUInt32LE(8));
    const tree = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
    assert(tree.nodes.length > 1 && tree.cameras.length > 0);
    assert(tree.images.length > 0 && tree.images.every((x) => Number.isInteger(x.bufferView)));
    stats.glbBytes = glb.length;
    const source = (n) => new TextDecoder().decode(files[n]);
    assert.match(source("view.jolt"), /site\.glb/);
    const placement = JSON.parse(source("placement.json"));
    assert.deepEqual(placement.layers, ["site.glb"]);
    for (const k of ["texels", "approximate", "surfaces"])
      assert(Number.isInteger(placement.surfaceBake[k]) && placement.surfaceBake[k] >= 0);
    for (const p of placement.poses) {
      assert.equal(p.file, "site.glb");
      assert.equal(p.sourceOffset.length, 3);
      assert(
        p.sourceOffset.every(Number.isFinite) &&
          p.pivots.every((a) => a.translation.length === 3 && a.rotation.length === 4),
      );
    }
    stats.surfaceBake = placement.surfaceBake;
    assert.equal(placement.poses.length, recipe.stage.objects.length);
    assert.equal(tree.nodes.filter((o) => o.extras?.blueDraftPlacementId).length, placement.poses.length);
    for (const p of placement.poses) assert(tree.nodes.some((o) => o.extras?.blueDraftPlacementId === p.id));
    const scripts = ["preview.jolt", "view.jolt"].map((n) => source(n));
    assert.equal(...scripts.map((s) => s.slice(0, s.indexOf("render(engine"))));
    assert.match(scripts[0], /engine="realtime"/);
    assert.match(scripts[1], /engine="pt"/);
    const punctual = tree.extensions?.KHR_lights_punctual?.lights || [];
    const emitters = tree.nodes.filter((o) => o.extras?.jolteon_light_power != null);
    assert.equal(emitters.length, placement.lights.length);
    const ids = placement.lights.map((l) => l.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const script of scripts)
      assert.deepEqual(
        Array.from(script.matchAll(/^# point_light\("([^"]+)"/gm), (m) => m[1]),
        ids,
      );
    assert.deepEqual(emitters.map((e) => e.extras.blueDraftLightId).sort(), ids.toSorted());
    for (const node of emitters) {
      const l = punctual[node.extensions.KHR_lights_punctual.light];
      assert.ok(l.intensity > 0 && node.extras.jolteon_light_radius > 0);
      assert.ok(Math.abs(node.extras.jolteon_light_power / (4 * Math.PI) - l.intensity) < 1e-6);
    }
    if (placement.lights.some((l) => l.aim))
      assert(punctual.some((l) => l.type === "spot" && l.spot.outerConeAngle > 0));
    assert.equal(placement.sky, "sky.hdr");
    assert.match(source("view.jolt"), /sky\.hdr/);
    assert(Buffer.from(files["sky.hdr"].subarray(0, 13)).toString("ascii").startsWith("#?RADIANCE"));
    assert(files["sky.hdr"].length >= 1024 * 512 * 4);
    assert(placement.weatherSeconds >= 0);
    assert.deepEqual(placement.camera.eye.length, 3);
    assert(recipe.stage.objects.every((item, i) => placement.poses[i].id === item.id));
    assert.equal(parseDocument(source("environment.bdenv.json")).title, recipe.title);
  }
  if (recipe.stage.objects.some((o) => o.ride)) {
    await click("[data-check-route]");
    await visible(".trip-report");
    stats.route = await read(".trip-report");
    const clear = await js("document.querySelector('.trip-report').dataset.clear==='true'");
    if (requireClear) assert(clear, "Blocked route");
    await click('.pop [aria-label="Dismiss"]');
    await click('[aria-label="Drive route"]');
    await visible(".trip");
    if (clear) {
      const start = await js("document.querySelector('.trip').valueAsNumber");
      await until("motion", () => js("document.querySelector('.trip').valueAsNumber>" + start));
    }
    if ((await read("[data-drive-play]")).includes("Pause")) await click("[data-drive-play]");
    await click('[data-seat="cab"]');
    if (clear) {
      const end = await js("Number(document.querySelector('.trip').max)");
      await setInput(".trip", end);
      await until("end of route", () => js("document.querySelector('.trip').valueAsNumber>" + (end - 0.03)));
    }
    await click(".step-out");
    await visible('.site-editor[data-mode="walk"]');
    await click('[data-mode-button="orbit"]');
  } else assert(!requireClear, "No vehicle route");
  if (project && recipe.stage.views.length > 1) {
    const other = recipe.stage.views.find((view) => view.label !== recipe.stage.start);
    await exit();
    const suffix = new URLSearchParams({ camera: other.label });
    await open("?section=environments&world=" + encodeURIComponent(project) + "#" + suffix.toString());
    await loaded();
    assert.equal(
      await js('document.querySelector("[data-camera][aria-current=true]")?.dataset.camera'),
      other.label,
    );
    assert.equal(await js('document.querySelector(".site-editor").dataset.draft'), "");
    stats.recalledView = other.label;
  }
  await fits(844, 390);
  await click('[data-tool="Models"]');
  await fits(390, 844);
  await click('[data-tool="Models"]');
  await exit();
  if (air) {
    await size(1440, 900);
    const d = starter("blank"),
      c = d.stage.climate;
    const t = (26 * Math.PI) / 180;
    const axis = (s) => [-Math.sin(t) * s, 1.6, -Math.cos(t) * s];
    d.terrain.span = 96;
    d.terrain.cells = 224;
    d.terrain.relief = 2;
    d.stage.climate = { ...c, wet: 0.83, mist: 0, wind: 0.36, fog: 0.36, clouds: 0.65 };
    d.stage.corridors = [
      { at: [0, 0, 0], yaw: 26, width: 7, height: 6, depth: 28, spacing: 4.5, grading: "covered" },
    ];
    d.stage.views = [
      { label: "Inside", eye: axis(9), target: axis(20), fov: 51 },
      { label: "Outside", eye: axis(8), target: axis(-22), fov: 51 },
    ];
    d.stage.start = "Inside";
    await visible('[data-start="blank"]');
    await js(`(()=>{
   const dt=new DataTransfer(),input=document.querySelector('.sites input[type=file]')
   dt.items.add(new File([${JSON.stringify(JSON.stringify(d))}],'gallery.bdenv.json',{type:'application/json'}))
   input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}))
 })()`);
    await loaded();
    await delay(550);
    const frame = async (label) => {
      await click('[data-camera="' + label + '"]');
      await delay(190);
      for (const f of fs.readdirSync(dir)) if (f.endsWith(".png")) fs.unlinkSync(path.join(dir, f));
      await click('[aria-label="Save still"]');
      const data = await file(".png");
      assert(data.length > 30000);
      return data;
    };
    const inside = await frame("Inside"),
      outside = await frame("Outside");
    await click('[data-tool="Weather"]');
    await setInput('input[aria-label="Low mist"]', 0.62);
    await click('[data-tool="Weather"]');
    await delay(500);
    const fogIn = await frame("Inside"),
      fogOut = await frame("Outside");
    assert(inside.equals(fogIn), "Outdoor mist leaked through the covered geometry or its reflection.");
    assert(!outside.equals(fogOut), "The visible exterior should change when mist is raised.");
    stats.air = { insideIdentical: true, outsideChanged: true };
    await exit();
  }
  assert.deepEqual([...issues], [], "Console or HTTP errors: " + [...issues].join(", "));
  console.log(JSON.stringify({ ...stats, passed: true }, null, 2));
} finally {
  tab?.cleanup();
  fs.rmSync(dir, { recursive: true, force: true });
}
