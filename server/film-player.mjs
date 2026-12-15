import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { playerPrefix } from "../src/shaders/playerLook.ts";
import { projectLook } from "../packages/design-brain/shaders.mjs";
import { i18nLocaleSplit } from "./i18n-plugin.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const digest = (bytes, encoding = "hex") => createHash("sha256").update(bytes).digest(encoding);

async function readFile(dir, name, limit) {
  const file = path.join(dir, name);
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > limit) throw Error("Invalid or oversized " + name);
  return fs.readFile(file);
}

// Refuse snapshots that did not include a fresh strict model. Never interpret
// paths, labels or markup from a delivery as templates or import locations.
export async function playerModel(dir) {
  const meta = JSON.parse(await readFile(dir, "delivery.json", 1024 * 1024));
  const proof = JSON.parse(await readFile(dir, "build.json", 1024 * 1024));
  if (
    meta.schema !== "bluedraft.creation.delivery.v1" ||
    proof.schema !== "bluedraft.creation.run.v1" ||
    meta.model_file !== "model.glb" ||
    proof.mode !== "strict" ||
    proof.cached_stages !== 0 ||
    meta.cached_stages !== 0 ||
    meta.gltf?.errors !== 0 ||
    meta.source?.archive_sha256 !== proof.source?.archive_sha256 ||
    !/^[a-f0-9]{64}$/.test(proof.source?.archive_sha256) ||
    meta.source?.revision !== proof.source?.revision ||
    !/^[a-f0-9]{64}$/.test(proof.source?.revision) ||
    proof.gltf?.errors !== 0 ||
    !proof.checks?.verify_geo ||
    !proof.checks?.dfm ||
    Object.values(proof.checks).some((g) => g.p0 !== 0 || g.p1 !== 0)
  ) {
    throw Error("Use a strict Companion film export made with --model.");
  }
  const bytes = await readFile(dir, "model.glb", 128 * 1024 * 1024);
  if (meta.model_sha256 !== proof.model_sha256 || meta.model_sha256 !== digest(bytes))
    throw Error("The model differs from the verified delivery.");
  if (
    bytes.length < 20 ||
    bytes.toString("ascii", 0, 4) !== "glTF" ||
    bytes.readUInt32LE(4) !== 2 ||
    bytes.readUInt32LE(8) !== bytes.length ||
    bytes.toString("ascii", 16, 20) !== "JSON" ||
    bytes.readUInt32LE(12) + 20 > bytes.length
  )
    throw Error("Expected a binary glTF model.");
  const doc = JSON.parse(bytes.toString("utf8", 20, 20 + bytes.readUInt32LE(12)));
  if (
    doc.asset?.version !== "2.0" ||
    [...(doc.buffers || []), ...(doc.images || [])].some((item) => item.uri != null)
  )
    throw Error("The player requires a self-contained binary GLB.");
  return bytes;
}

async function libraries() {
  const notices = [];
  for (const pkg of ["vue", "three", "mediabunny"]) {
    const location = path.join(root, "node_modules", pkg);
    const { version } = JSON.parse(await fs.readFile(path.join(location, "package.json"), "utf8"));
    notices.push(
      pkg +
        " " +
        version +
        "\nhttps://www.npmjs.com/package/" +
        pkg +
        "/v/" +
        version +
        "\n" +
        (await fs.readFile(path.join(location, "LICENSE"), "utf8")),
    );
  }
  notices.push(
    "Meshoptimizer decoder 0.22, Copyright (C) 2016-2024 Arseny Kapoulkine. Same MIT license terms as Three.js.",
  );
  return notices.join("\n\n").replaceAll("&", "&amp;").replaceAll("<", "&lt;");
}

async function playerRuntime() {
  const [{ build }, { default: vue }] = await Promise.all([import("vite"), import("@vitejs/plugin-vue")]);
  const result = await build({
    root,
    envFile: false,
    configFile: false,
    publicDir: false,
    logLevel: "error",
    plugins: [vue({ isProduction: true, template: { compilerOptions: { comments: false } } }), i18nLocaleSplit()],
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      target: "es2022",
      write: false,
      cssCodeSplit: false,
      reportCompressedSize: false,
      lib: { entry: path.join(root, "src/creation/player.ts"), formats: ["iife"], name: "BlueDraftPlayer" },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  });
  const files = (Array.isArray(result) ? result : [result]).flatMap((item) => item.output);
  const js = files.find((f) => f.type === "chunk" && f.isEntry);
  const css = files.find((f) => f.fileName.endsWith(".css"));
  if (!js || !css || files.length !== 2)
    throw Error("Player bundle has unexpected external resources: " + files.map((f) => f.fileName).join(", "));
  return { code: js.code.replace(/<\/script/gi, "<\\/script"), css: String(css.source) };
}

async function playerTemplate() {
  const [{ code, css }, notices] = await Promise.all([playerRuntime(), libraries()]);
  const policy =
    "default-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; script-src 'sha256-" +
    digest(code, "base64") +
    "' 'wasm-unsafe-eval' blob: data:; worker-src blob: data:; img-src blob: data:; connect-src blob: data:; style-src 'unsafe-inline'";
  const prefix = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<title>BlueDraft · Creation</title><style>${css}</style></head>
<body><main id="player"><p>BlueDraft · Opening 3D model…</p></main>
<template id="notices"><pre>${notices}</pre></template>
<script type="application/octet-stream" id="bd-model">`;
  const suffix = `</script>
<script>${code}</script></body></html>`;
  return { prefix, suffix };
}

// The template contains the player runtime only. Model bytes never enter
// the Vite build, a server cache or an HTTP request for this file.
export function creationPlayer() {
  const name = "creation-player.json";
  return {
    name: "bluedraft-creation-player",
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: name, source: JSON.stringify(await playerTemplate()) });
    },
    configureServer(server) {
      server.middlewares.use("/" + name, async (_req, res, next) => {
        try {
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(await playerTemplate()));
        } catch (e) {
          next(e);
        }
      });
    },
  };
}

export async function writePlayer(dir, out) {
  const start = performance.now();
  if (!dir || !out || !out.toLowerCase().endsWith(".html"))
    throw Error("Choose a delivery folder and a new .html file.");
  const bytes = await playerModel(path.resolve(dir));
  const { prefix, suffix } = await playerTemplate();
  const report=JSON.parse(await readFile(path.resolve(dir),"delivery.json",1024*1024));
  const look=projectLook(report.look);
  if (report.look !== undefined && !look) throw Error("Invalid delivery look.");
  const html = playerPrefix(prefix,look) + bytes.toString("base64") + suffix;
  await fs.writeFile(out, html, { flag: "wx", mode: 0o600 });
  return {
    file: path.resolve(out),
    bytes: Buffer.byteLength(html),
    model_sha256: digest(bytes),
    sha256: digest(html),
    total_ms: Math.round(performance.now() - start),
  };
}
