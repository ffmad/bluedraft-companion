/**
 * Zero-dependency CLI helper for Path-Traced Screen Emissive Parity (`bluedraft-companion render-screens`).
 * Captures pixel-exact live `[sim.displays]` PNGs from Companion Studio via headless Chrome CDP
 * so offline Metal 3 PT256 (`jolteon`) showcase renders emit real colored light from live OLED/LCD screens!
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CHROME_CANDIDATES = [
  process.env.CHROME_EXE,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean);

function findChrome() {
  for (const c of CHROME_CANDIDATES) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function renderProjectScreens({ projectDir, port = 4177, outDir = null, jointStates = null }) {
  const absDir = path.resolve(projectDir);
  const projectSlug = path.basename(absDir);
  const targetDir = outDir ? path.resolve(outDir) : path.join(absDir, "renders", "screens");
  fs.mkdirSync(targetDir, { recursive: true });

  const chromeBin = findChrome();
  if (!chromeBin) {
    throw new Error("Chrome/Chromium binary not found; set CHROME_EXE to use render-screens.");
  }

  const cdpPort = 9310 + Math.floor(Math.random() * 80);
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-screens-"));
  const chrome = spawn(
    chromeBin,
    [
      "--headless=new",
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      "--window-size=1024,768",
      "--use-gl=angle",
      "--use-angle=metal",
      "--enable-webgl",
      "--ignore-gpu-blocklist",
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  try {
    let wsUrl = null;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
        if (res.ok) {
          const page = (await res.json()).find((t) => t.type === "page");
          if (page?.webSocketDebuggerUrl) {
            wsUrl = page.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {}
      await sleep(150);
    }
    if (!wsUrl) throw new Error("Headless Chrome CDP failed to start");

    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      ws.addEventListener("open", res, { once: true });
      ws.addEventListener("error", rej, { once: true });
    });

    let seq = 0;
    const pending = new Map();
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data.toString());
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    const evalJs = async (expression) => {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || "eval error");
      return r.result?.value;
    };

    await send("Page.enable");
    await send("Runtime.enable");
    await send("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    await sleep(1800);
    await evalJs(`window.__BLUEDRAFT_STUDIO__.selectProject(${JSON.stringify(projectSlug)})`);
    await sleep(1400);

    if (jointStates && typeof jointStates === "object") {
      for (const [jid, val] of Object.entries(jointStates)) {
        await evalJs(`window.__BLUEDRAFT_STUDIO__.setJoint(${JSON.stringify(jid)}, ${Number(val)})`);
      }
      await sleep(300);
    }

    const snapshots = await evalJs(`window.__BLUEDRAFT_STUDIO__.exportDisplaySnapshots()`);
    const written = [];
    for (const s of snapshots || []) {
      const b64 = String(s.dataUrl || "").replace(/^data:image\/png;base64,/, "");
      if (!b64) continue;
      const outPath = path.join(targetDir, `${s.id}.png`);
      fs.writeFileSync(outPath, Buffer.from(b64, "base64"));
      written.push({
        id: s.id,
        targetPart: s.targetPart,
        file: outPath,
        sizeMm: s.sizeMm,
        pos: s.pos,
        normal: s.normal,
        up: s.up,
        offsetMm: s.offsetMm,
        emissiveIntensity: s.emissiveIntensity,
        theme: s.theme,
      });
    }

    const manifestPath = path.join(targetDir, "screens_manifest.json");
    fs.writeFileSync(manifestPath, JSON.stringify({ project: projectSlug, screens: written }, null, 2));
    ws.close();
    return { outDir: targetDir, manifestPath, screens: written };
  } finally {
    chrome.kill("SIGTERM");
    try {
      fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
    } catch {
      // ignore lingering Chrome lock file on exit
    }
  }
}
