import { build } from "esbuild";
import { fileURLToPath } from "node:url";

let bundle;
export async function offlineViewer(project, model, lighting = null) {
  // Only ship our bundled reader and the GLB. No CDN, remote tracking, or
  // executable content interpolated from the catalog. Project IDs are slugs.
  bundle ??= build({
    entryPoints: [fileURLToPath(new URL("viewer.mjs", import.meta.url))],
    bundle: true,
    format: "iife",
    target: "es2022",
    platform: "browser",
    minify: true,
    write: false,
    logLevel: "silent",
  });
  const js = (await bundle).outputFiles[0].text;
  const title = project.replace(/[_-]/g, " ").replace(/^./, (c) => c.toUpperCase());
  const lightingTag = lighting
    ? `<script id="lighting" type="application/json">${JSON.stringify(lighting).replace(/<\/script/gi, "<\\/script")}</script>`
    : "";
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob: data:; connect-src blob:;">
<title>${title} · BlueDraft</title>
<style>
*{box-sizing:border-box}
body{margin:0;overflow:hidden;color:#142e36;font:14px -apple-system,BlinkMacSystemFont,system-ui,sans-serif;background:radial-gradient(ellipse at 50% 40%,#f8f7f1,#ebece7 85%);height:100dvh}
body[data-detail=true]::after{content:"";position:fixed;inset:0 0 auto;height:185px;pointer-events:none;background:linear-gradient(#fcfaf2e6 0%,#fcfaf2ae 57%,transparent 100%)}
header,aside{z-index:1;position:fixed;top:28px;pointer-events:none}
header{left:3vw}aside{right:3vw;top:34px;color:#56696a;font-size:12px}
h1{font:400 clamp(26px,3.2vw,46px)/1.05 Georgia,serif;letter-spacing:-.04em;margin:10px 0}
.brand{display:flex;align-items:center;gap:9px;font-weight:650;letter-spacing:-.02em}
.brand svg{color:#067e73}small{font:11px ui-monospace,monospace;color:#587573;margin-left:6px;letter-spacing:.12em;text-transform:uppercase}
canvas{display:block;cursor:grab}canvas:active{cursor:grabbing}
nav{position:fixed;bottom:27px;left:50%;transform:translateX(-50%);display:flex;gap:4px;padding:5px;background:#fffe;width:max-content;max-width:96vw;overflow:auto;border:1px solid #233b421c;border-radius:28px;box-shadow:0 4px 20px #16232616}
button{border:none;cursor:pointer;background:transparent;border-radius:24px;color:#405153;padding:10px 18px;font:inherit;font-weight:500;white-space:nowrap}
button:first-letter{text-transform:uppercase}button:hover{background:#e5eeeb}button[aria-pressed=true]{color:white;background:#173d40}button:focus-visible{outline:2px solid #37af9a}
#source{color:#4c6265;max-width:80vw;font-size:12px}
@media(max-width:680px){header{left:17px;top:18px}aside{display:none}button{font-size:12px;padding:10px}nav{bottom:15px}}
</style><body><header><div class="brand"><svg width="22" height="24" viewBox="0 0 22 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M11 1 21 6.5V17L11 23 1 17V6.5ZM1 6.5 11 12 21 6.5M11 12V23M6 4 16 9V14"/></svg>BlueDraft <small>Registry</small></div>
<h1>${title}</h1><div id="source">Opening local scene…</div></header><aside>Drag to orbit · Scroll to zoom · Shift + drag to pan</aside>
<nav aria-label="Camera views"></nav><script id="model" type="application/octet-stream">${model.toString("base64")}</script>${lightingTag}<script>${js.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;
}
