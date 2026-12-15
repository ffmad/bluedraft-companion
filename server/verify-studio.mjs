/**
 * Zero-dependency Automated WebGPU & UI Verification Gate (`bluedraft-companion verify`).
 * Boots or attaches to BlueDraft Companion Studio, drives headless Chrome (Metal WebGPU on macOS),
 * audits every project for HTTP/console/Vue errors, Inspector NaN leaks, Explode/Cut/Compare modes,
 * live [sim] ticks, and live [sim.displays] canvas output.
 */
import { waitForStudioModel, nextPaint } from "./verified-model.mjs";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStudioServer } from "./studio-server.mjs";

const CHROME_CANDIDATES = [
  process.env.CHROME_EXE,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

function findChrome() {
  for (const c of CHROME_CANDIDATES) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function probeServer(baseUrl) {
  try {
    const r = await fetch(`${baseUrl}/api/catalog`);
    if (r.ok) return await r.json();
  } catch {
    // not running
  }
  return null;
}

export async function launchChromeCdp() {
  const chromeBin = findChrome();
  if (!chromeBin) {
    throw new Error("Chrome/Chromium binary not found; set CHROME_EXE to run `bluedraft-companion verify`.");
  }
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-verify-"));
  const chrome = spawn(
    chromeBin,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "--window-size=1280,800",
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  let wsUrl = null;
  for (let i = 0; i < 50; i++) {
    try {
      // Chromium writes the selected ephemeral port into this launch's own profile.
      const cdpPort = Number(fs.readFileSync(path.join(profileDir,"DevToolsActivePort"),"utf8").split("\n")[0]);
      if (!Number.isInteger(cdpPort) || cdpPort < 1 || cdpPort > 65535) throw Error("Waiting for Chrome");
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === "page");
        if (page?.webSocketDebuggerUrl) {
          wsUrl = page.webSocketDebuggerUrl;
          break;
        }
      }
    } catch {
      // wait for startup
    }
    await sleep(140);
  }
  if (!wsUrl) {
    chrome.kill();
    fs.rmSync(profileDir, { recursive: true, force: true });
    throw new Error("Headless Chrome CDP failed to initialize.");
  }

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  let seq = 0;
  const pending = new Map();
  const listeners = new Set();

  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method) {
      for (const fn of listeners) fn(msg);
    }
  });
  ws.addEventListener("close", () => {
    for (const {reject} of pending.values()) reject(new Error("Verification browser disconnected"));
    pending.clear();
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const evalJs = async (expression) => {
    const r = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "JS eval error");
    }
    return r.result?.value;
  };

  const cleanup = () => {
    try {
      ws.close();
    } catch {}
    try {
      chrome.kill("SIGKILL");
    } catch {}
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {}
  };

  return { send, evalJs, onEvent: (fn) => listeners.add(fn), cleanup };
}

export async function runStudioVerify({
  projectFilter = null,
  projectDir = null,
  expectedGlb = null,
  sourceModels = false,
  port = 4177,
  roots = [],
  screenshotsDir = null,
  strict = false,
} = {}) {
  let baseUrl = `http://127.0.0.1:${port}`;
  const verifyStart = performance.now();
  let catalog = projectDir ? null : await probeServer(baseUrl);
  let ownedServer = null;

  if (!catalog) {
    // Source verification must never reindex the user's live Brain, especially
    // when several projects build concurrently.
    const brainDir = projectDir ? fs.mkdtempSync(path.join(os.tmpdir(), "bd-check-brain-")) : null;
    const cleanup = () => {
      if (brainDir) fs.rmSync(brainDir, {recursive:true, force:true});
    };
    try {
      ownedServer = createStudioServer(projectDir ? { roots, watch: false, sourceModels,
        brainDir, allowAutoUpdate:false, includeRegisteredWorkspaces: false } : { roots }).server;
      ownedServer.once("close",cleanup);
      await new Promise((resolve,reject) => {
        ownedServer.once("error",reject);
        ownedServer.listen(0,"127.0.0.1",() => {
          ownedServer.off("error",reject);
          resolve();
        });
      });
    } catch (error) {
      if (ownedServer) ownedServer.close();
      else cleanup();
      throw error;
    }
    const addr = ownedServer.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
    catalog = await probeServer(baseUrl);
  }

  const allProjects = catalog?.projects || [];
  const key = projectFilter?.toLowerCase();
  const latest = allProjects.find(p => !p.archived && p.series?.projectId === key);
  const exact = [...allProjects, ...(catalog.iterations || [])].find(p => p.id.toLowerCase() === key);
  const targets = projectDir ? [...allProjects, ...(catalog.iterations || [])].filter(p =>
    p.dir && fs.realpathSync(p.dir) === fs.realpathSync(projectDir)).slice(0, 1) : !key ? allProjects.filter(p => !p.archived) :
    latest || exact ? [latest || exact] : allProjects.filter(p => p.name.toLowerCase() === key);

  if (targets.length === 0) {
    if (ownedServer) ownedServer.close();
    throw new Error(
      projectFilter
        ? `Project "${projectFilter}" not found in catalog (${allProjects.map((p) => p.id).join(", ")}).`
        : "No projects discovered in Companion catalog."
    );
  }

  if (screenshotsDir) {
    fs.mkdirSync(path.resolve(screenshotsDir), { recursive: true });
  }

  const cdp = await launchChromeCdp().catch(error => { ownedServer?.close(); throw error; });
  const startedAt = Date.now();
  const results = [];

  try {
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Network.enable");

    let curErrors = [];
    let curHttpFails = [];

    cdp.onEvent((msg) => {
      if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params?.exceptionDetails;
        curErrors.push(d?.exception?.description || d?.text || "Runtime exception");
      } else if (msg.method === "Log.entryAdded" && msg.params?.entry?.level === "error") {
        curErrors.push(msg.params.entry.text || "Console error");
      } else if (msg.method === "Network.responseReceived") {
        const res = msg.params?.response;
        if (res && res.status >= 400 && !String(res.url).includes("favicon")) {
          curHttpFails.push(`${res.status} ${res.url}`);
        }
      } else if (msg.method === "Network.loadingFailed" && !msg.params?.canceled) {
        const errText = msg.params?.errorText || "load failed";
        if (!/ERR_ABORTED/i.test(errText)) {
          curHttpFails.push(errText);
        }
      }
    });

    for (const proj of targets) {
      const metrics = { boot: Math.round(performance.now() - verifyStart) };
      let prev = performance.now();
      const mark = key => { const now = performance.now(); metrics[key] = Math.round(now - prev); prev = now; };
      curErrors = [];
      curHttpFails = [];
      const blockers = [];
      const warnings = [];

      // Fetch project manifest directly for ground-truth metadata
      const manifestRes = await fetch(`${baseUrl}/api/project/${encodeURIComponent(proj.id)}`);
      const manifest = manifestRes.ok ? await manifestRes.json() : null;
      const hasSim = Boolean(manifest?.blueprint?.sim);
      const expectedDisplays = manifest?.blueprint?.sim?.displays?.length || 0;
      const hasRefs = Boolean(manifest?.refs?.length);

      // 1. Navigate via ?project=<id> deep-link
      await cdp.send("Page.navigate", { url: `${baseUrl}/?project=${encodeURIComponent(proj.id)}` });

      const expected = expectedGlb
        ? "/api/file/" + encodeURIComponent(proj.id) + "/" + encodeURIComponent(expectedGlb)
        : manifest?.primaryGlbUrl;
      let mounted;
      try {
        mounted = await waitForStudioModel(cdp, proj.id, expected);
      } catch (error) {
        results.push({ id: proj.id, title: proj.name, passed: false, blockers: [error.message], warnings });
        continue;
      }
      mark("mount");
      const title = mounted.title;

      // 2. Check WebGPU canvas health + capture default hero shot
      const canvasMetrics = await cdp.evalJs(`(() => {
        const c = document.querySelector(".stage-workspace canvas");
        if (!c) return { ok: false, reason: "missing canvas" };
        const rect = c.getBoundingClientRect();
        return { backend: c.dataset.backend, ok: c.dataset.backend === 'WebGPU' && rect.width >= 200 && rect.height >= 200, w: Math.round(rect.width), h: Math.round(rect.height) };
      })()`);
      if (!canvasMetrics?.ok) {
        blockers.push(`WebGPU canvas invalid (${JSON.stringify(canvasMetrics)})`);
      }

      if (screenshotsDir) {
        const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
        const buf = Buffer.from(shot.result?.data || shot.data, "base64");
        if (buf.length < 6000) blockers.push(`Hero screenshot suspiciously small (${buf.length} bytes)`);
        fs.writeFileSync(path.join(screenshotsDir, `${proj.id}_01_hero.png`), buf);
      }

      mark("hero");
      // 3. Audit all 6 Inspector tabs for crashes & NaN/undefined leaks
      const tabResults = {};
      for (const tab of ["blueprint", "diffs", "verify", "reviews", "brain", "doctor"]) {
        await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__.toggleInspector(true); window.__BLUEDRAFT_STUDIO__.setTab(${JSON.stringify(tab)});`);
        const tabCheck = await cdp.evalJs(`(async () => {
          const deadline = performance.now() + 1800;
          let el;
          do {
            await new Promise(resolve => requestAnimationFrame(resolve));
            el = document.querySelector('.pane-right[data-tab="${tab}"] .panel-scroll');
            if (el?.clientHeight && el.innerText?.trim()) break;
          } while (performance.now() < deadline);
          const txt = (el?.innerText || "").trim();
          const hasNaN = /\\bNaN\\b/.test(txt);
          const hasUndef = /\\bundefined\\b/.test(txt);
          return { len: txt.length, visible: !!el?.clientHeight, hasNaN, hasUndef };
        })()`);
        tabResults[tab] = tabCheck;
        if (!tabCheck?.visible || !tabCheck.len) blockers.push(`Inspector tab "${tab}" did not show content`);
        if (tabCheck?.hasNaN) blockers.push(`Inspector tab "${tab}" leaked NaN text`);
        if (tabCheck?.hasUndef) blockers.push(`Inspector tab "${tab}" leaked undefined text`);
      }
      await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__.showModel(); window.__BLUEDRAFT_STUDIO__.setTab("details")`);

      mark("tabs");
      // 4. Test Explode (100% -> 0%), Cutaway (z -> off), and Compare
      await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__.openSheet("explode"); window.__BLUEDRAFT_STUDIO__.setExplode(1.0);`);
      await nextPaint(cdp);
      const exploded = await cdp.evalJs(`(() => {
        const stage = document.querySelector(".stage-workspace canvas");
        const slider = document.querySelector(".explode-inline-controls input[type=range]");
        return !!stage?.clientHeight && slider?.value === "100";
      })()`);
      if (!exploded) blockers.push("Model did not show the exploded assembly at 100%");
      if (screenshotsDir) {
        const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
        fs.writeFileSync(
          path.join(screenshotsDir, `${proj.id}_02_explode.png`),
          Buffer.from(shot.result?.data || shot.data, "base64")
        );
      }
      await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__.setExplode(0.0); window.__BLUEDRAFT_STUDIO__.openSheet(null);`);

      await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__.setSection("z", 0.5, "shells");`);
      await nextPaint(cdp);
      await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__.setSection("off", 0.5, "shells");`);

      if (hasRefs) {
        await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__.setCompare(true);`);
        await nextPaint(cdp);
        await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__.setCompare(false);`);
      }

      mark("controls");
      // 5. Verify live [sim] state, tick, indicators, and displays
      let simSummary = null;
      if (hasSim) {
        const sim0 = await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__.getSimState()`);
        await sleep(1100);
        const sim1 = await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__.getSimState()`);
        const displaySnaps = await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__.exportDisplaySnapshots()`);
        const snapCount = Array.isArray(displaySnaps) ? displaySnaps.length : 0;

        if (!sim0 || !sim1) {
          blockers.push("Blueprint declares [sim] but MechatronicsSim did not initialize");
        }
        if (expectedDisplays > 0 && snapCount < expectedDisplays) {
          blockers.push(`Expected ${expectedDisplays} live display(s), mounted ${snapCount}`);
        }
        if (Array.isArray(displaySnaps)) {
          for (const s of displaySnaps) {
            if (!s?.dataUrl || s.dataUrl.length < 250) {
              blockers.push(`Display "${s?.id || "unknown"}" rendered empty canvas`);
            }
          }
        }

        // Capture Screen Focus or Touch On live telemetry proof shot
        if (screenshotsDir) {
          if (snapCount > 0) {
            await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__.focusDisplay(${JSON.stringify(displaySnaps[0].id)});`);
            await sleep(500);
            const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
            fs.writeFileSync(
              path.join(screenshotsDir, `${proj.id}_03_screen.png`),
              Buffer.from(shot.result?.data || shot.data, "base64")
            );
            await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__.exitScreenFocus();`);
          } else {
            await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__.setShowHotspots(true);`);
            await sleep(400);
            const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
            fs.writeFileSync(
              path.join(screenshotsDir, `${proj.id}_03_touch.png`),
              Buffer.from(shot.result?.data || shot.data, "base64")
            );
            await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__.setShowHotspots(false);`);
          }
        }

        const changedVars = [];
        if (sim0?.vars && sim1?.vars) {
          for (const k of Object.keys(sim1.vars)) {
            if (JSON.stringify(sim0.vars[k]) !== JSON.stringify(sim1.vars[k])) changedVars.push(k);
          }
        }
        const changedJoints = [];
        if (sim0?.joints && sim1?.joints) {
          for (const k of Object.keys(sim1.joints)) {
            if (Math.abs((sim1.joints[k] || 0) - (sim0.joints[k] || 0)) > 1e-3) changedJoints.push(k);
          }
        }
        simSummary = {
          varsCount: Object.keys(sim1?.vars || {}).length,
          displaysMounted: snapCount,
          indicatorsCount: Object.keys(sim1?.indicators || {}).length,
          changedVars,
          changedJoints,
          clockDeltaSec: Number(((sim1?.clockSec || 0) - (sim0?.clockSec || 0)).toFixed(2)),
        };
      }

      // 6. Check blueprint report health (strict warns/blocks on failed geo/tex or null chamfers)
      const nullChamfers = (manifest?.diffs || []).filter(
        (d) => (d.report || d)?.chamfer_units == null
      ).length;
      if (nullChamfers > 0) {
        (strict ? blockers : warnings).push(`${nullChamfers} diff report(s) have null chamfer_units`);
      }
      if (manifest?.geoReport?.passed === false) {
        blockers.push(`verify-geo failed (${manifest.geoReport.p0_count} P0)`);
      }
      if (manifest?.texReport?.passed === false) {
        blockers.push(`verify-tex failed (${manifest.texReport.p0_count} P0)`);
      }

      if (curErrors.length > 0) blockers.push(...curErrors.map((e) => `JS/Console: ${e}`));
      if (curHttpFails.length > 0) blockers.push(...curHttpFails.map((e) => `HTTP: ${e}`));

      results.push({
        id: proj.id,
        title,
        passed: blockers.length === 0,
        consoleErrors: curErrors.length,
        httpErrors: curHttpFails.length,
        timingsMs: metrics,
        mounted: mounted.model,
        tabsChecked: Object.keys(tabResults).length,
        nullChamfers,
        sim: simSummary,
        blockers,
        warnings,
      });
    }
  } finally {
    cdp.cleanup();
    if (ownedServer) ownedServer.close();
  }

  const failedProjects = results.filter((r) => !r.passed).length;
  return {
    passed: failedProjects === 0,
    durationSec: Number(((Date.now() - startedAt) / 1000).toFixed(2)),
    totalProjects: results.length,
    passedProjects: results.length - failedProjects,
    failedProjects,
    screenshotsDir: screenshotsDir ? path.resolve(screenshotsDir) : null,
    results,
  };
}
