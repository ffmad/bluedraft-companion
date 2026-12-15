#!/usr/bin/env node
/**
 * Exercise the same browser entry points as a designer. Use the running
 * loopback Companion instance and a fresh Chrome profile. All takes and
 * downloads made by this check live in temporary storage.
 */
import { parseArgs } from "node:util";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Input, MP4, BufferSource } from "mediabunny";
import { launchChromeCdp, probeServer } from "../server/verify-studio.mjs";
const {
  values: { project, port, help },
} = parseArgs({
  options: {
    project: { type: "string" },
    port: { type: "string", default: "4177" },
    help: { type: "boolean" },
  },
});
if (help || !project) {
  console.log("Usage: pnpm verify:scenes --project <local model ID> [--port 4177]");
  process.exit(help ? 0 : 2);
}
assert(Number.isInteger(+port) && +port > 0 && +port < 65536, "Invalid port");
const base = "http://127.0.0.1:" + Number(port);
const catalog = await probeServer(base);
assert(catalog, "Start Companion before checking scenes.");
assert(
  [...catalog.projects, ...(catalog.iterations ?? [])].some((p) => p.id === project && p.primaryGlbUrl),
  "Choose a registered project with a 3D model.",
);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-scenes-"));
const issues = new Set();
const stats = { project };
let tab;
try {
  tab = await launchChromeCdp();
  const { send, evalJs: js } = tab;
  tab.onEvent(({ method, params: p }) => {
    if (method === "Log.entryAdded" && (p.entry.level === "error" || /WebGPU|WGSL|GPUDevice/.test(p.entry.text)))
      issues.add(p.entry.text.slice(0, 512));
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
  await send("Log.enable");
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
      const error = await js('document.querySelector(".dir-alert")?.textContent');
      if (error) throw Error(error);
      await delay(60);
    }
    throw Error("Timed out checking " + what);
  }
  const element = (s) => "document.querySelector(" + JSON.stringify(s) + ")";
  const visible = (s) => until(s, () => js(element(s) + "?.offsetWidth>0"));
  const key = async (key, code = key, modifiers = 0) => {
    for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key, code, modifiers });
    await delay(90);
  };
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
  const count = (n) => until(n + " shots", () => js('document.querySelectorAll(".dir-strip .shot").length===' + n));
  // Observe real submissions in this profile. A renderer name, intended
  // backend or nonempty download alone cannot prove the device drew a frame.
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(()=>{
 const counters=window.__bdProofCanvas={model:0,scene:0,map:0,legacy:0};
 const layers=new WeakSet();
 const context=HTMLCanvasElement.prototype.getContext;
 HTMLCanvasElement.prototype.getContext=function(kind,...args) {
   if(/^webgl/.test(kind)) counters.legacy++;
   return context.call(this,kind,...args);
 };
 const proto=window.GPUCanvasContext?.prototype;
 if(!proto)return;
 const current=proto.getCurrentTexture;
 proto.getCurrentTexture=function(){
   const output=current.call(this), c=this.canvas;
   if(c?.matches?.(".stage-canvas"))counters.model++;
   if(c?.matches?.("[data-scene]"))counters.scene++;
   if(c?.matches?.(".route-editor .sketch canvas")&&!layers.has(c)){layers.add(c);counters.map++;}
   return output;
 };
})()`,
  });

  await size(1440, 940);
  await send("Page.navigate", { url: base + "/project/" + encodeURIComponent(project) });
  await visible(".model-view .choose-view");
  await click(".model-view .choose-view");
  await visible(".from-product");
  await key("Escape");
  await click(".model-view .action-primary");
  await until("initial model render", () => js("window.__bdProofCanvas.model>0"));
  await click(".animate-scene");
  await count(3);
  await click(".dir-play");
  await js("window.__bdProofCanvas.model=window.__bdProofCanvas.scene=0");
  await until("scene rendering", () => js("window.__bdProofCanvas.scene>1"));
  stats.backend = await js('document.querySelector("[data-scene]")?.dataset.backend');
  assert.equal(stats.backend, "WebGPU");
  await delay(360);
  stats.coveredModelCalls = await js("window.__bdProofCanvas.model");
  assert.equal(stats.coveredModelCalls, 0, "Model still draws behind the running animation editor");
  await key("Home");
  await click(".dir-right .insert");
  await count(4);
  await click(".dir-history button:first-child");
  await count(3);
  await click(".dir-history button:last-child");
  await count(4);
  await click(".dir-history button:first-child");
  await count(3);
  await click('[data-pane="motion"]');
  await until("preview images", () => js('document.querySelectorAll(".motion-photo canvas[width]").length>=2'));
  await click(".edit-cues");
  await click('[data-cue="route"]');
  await visible(".route-editor[open] .sketch");
  await until("both route map layers", () => js("window.__bdProofCanvas.map>=2"));
  await key("Escape");
  await until("cancel path", () => js('!document.querySelector(".route-editor[open]")'));
  await size(390, 844);
  await key("e", "KeyE");
  await visible(".try-angle");
  await click(".angle-compare");
  await until("visible reference", () => js('document.querySelector(".try-angle .original")?.width>310'));
  await size(844, 390);
  assert(await js('document.querySelector(".director").scrollWidth<=innerWidth'), "Overflow in landscape");
  await click(".discard-angle");
  await size(1440, 940);
  await count(3);
  await click('[data-pane="motion"]');
  await visible('[data-recipe="product"]');
  await click('[data-recipe="product"]');
  await visible(".dir-play");
  // Exercise both the depth-of-field and contact gathers at preview and
  // full export sizes. This also switches the offscreen attachments several times.
  const adjust = async (selector, value) => {
    await visible(selector);
    await js(`(() => {
      const el=${element(selector)};
      el.value=${value};
      el.dispatchEvent(new Event("input",{bubbles:true}));
    })()`);
    await delay(175);
  };
  await click('[data-pane="camera"]');
  await adjust(".cam-dof", 36);
  await click('[data-pane="look"]');
  await adjust(".scene-ao", 60);
  await click('[data-pane="export"]');
  async function save(ext) {
    const t = performance.now();
    await click(".save-" + (ext === "json" ? "take" : ext));
    const file = await until(ext + " download", () => fs.readdirSync(dir).find((x) => x.endsWith("." + ext)), 120);
    const buf = fs.readFileSync(path.join(dir, file));
    assert(buf.byteLength > 250, "Incomplete " + ext);
    stats[ext] = { bytes: buf.byteLength, elapsedMs: Math.round(performance.now() - t) };
    return buf;
  }
  const doc = JSON.parse((await save("json")).toString("utf8"));
  assert.equal(doc.sources[0].project, project);
  assert.equal(doc.shots[0].frame, 0);
  assert.equal(doc.shots.at(-1).frame, 300);
  assert.equal(doc.aspect, "16:9");
  assert.equal(doc.blur, 0.36);
  assert.equal(doc.style.occlusion, 0.6);
  stats.shots = doc.shots.length;
  const png = await save("png");
  assert.equal(png.toString("ascii", 1, 4), "PNG");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1920, 1080]);
  const glb = await save("glb");
  assert.equal(glb.toString("ascii", 0, 4), "glTF");
  assert.equal(glb.readUInt32LE(8), glb.length);
  const model = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
  assert(
    model.animations?.length && model.meshes?.length && model.cameras?.length,
    "Missing motion, geometry or camera",
  );
  const beforeMovie = await js("window.__bdProofCanvas.scene");
  const movie = new Input({ formats: [MP4], source: new BufferSource(await save("mp4")) });
  try {
    const track = await movie.getPrimaryVideoTrack();
    assert(track, "No video stream");
    assert.equal(await track.getCodec(), "avc");
    assert.deepEqual([await track.getDisplayWidth(), await track.getDisplayHeight()], [1920, 1080]);
    assert(Math.abs((await track.computeDuration()) - 10) < 1 / 60, "Expected ten seconds");
  } finally {
    movie.dispose();
  }
  stats.movieDraws = await js("window.__bdProofCanvas.scene") - beforeMovie;
  assert(stats.movieDraws >= 300, "Missing WebGPU submissions during movie export");
  await js("window.__bdProofCanvas.model=0");
  await click(".dir-back");
  await visible(".model-view .choose-view");
  await until("model resumes after editing", () => js("window.__bdProofCanvas.model>0"));
  await click(".animate-scene");
  await count(stats.shots);
  await until("saved thumbnail", () => js('document.querySelector(".dir-strip img")?.naturalWidth>0'));
  stats.submissions = await js("window.__bdProofCanvas");
  assert.equal(stats.submissions.legacy, 0, "A legacy rendering context was requested");
  assert.deepEqual([...issues], [], "Console or HTTP errors: " + [...issues].join(", "));
  console.log(JSON.stringify({ ...stats, passed: true }, null, 2));
} finally {
  tab?.cleanup();
  fs.rmSync(dir, { recursive: true, force: true });
}
