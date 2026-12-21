import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStudioServer } from "../server/studio-server.mjs";
import { i18nLocaleSplit, LOCALE_PREFIX, RESOLVED_LOCALE_PREFIX } from "../server/i18n-plugin.mjs";

test("i18nLocaleSplit emits isolated per-locale translation dictionaries", () => {
  const plugin = i18nLocaleSplit();
  const resolvedFr = plugin.resolveId(`${LOCALE_PREFIX}fr`);
  assert.equal(resolvedFr, `${RESOLVED_LOCALE_PREFIX}fr`);
  assert.equal(plugin.resolveId("vue"), null);

  const watched = [];
  const code = plugin.load.call({ addWatchFile: (f) => watched.push(f) }, resolvedFr);
  assert.ok(code && code.startsWith("export default {"));
  assert.equal(watched.length, 1);
  const dict = JSON.parse(code.slice("export default ".length, -1));
  assert.ok(Object.keys(dict).length > 100, "expected French translations");
  assert.equal(typeof Object.values(dict)[0], "string");

  // Unknown locale returns an empty object cleanly.
  const emptyCode = plugin.load.call({ addWatchFile: () => {} }, `${RESOLVED_LOCALE_PREFIX}xx`);
  assert.equal(emptyCode, "export default {};");
});

test("studio-server defers catalog on /?section=capture, preloads HubCapture, and compacts summary pipelines", async () => {
  const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), "bd-boot-dist-"));
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bd-boot-proj-"));
  const projDir = path.join(tmpRoot, "demo-box");
  fs.mkdirSync(path.join(tmpDist, "assets"), { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });

  // Fake built dist referencing HubCapture chunk (no vendor-three in index.html).
  fs.writeFileSync(
    path.join(tmpDist, "index.html"),
    `<!doctype html><html><head><script type="module" crossorigin src="/assets/index-TEST1.js"></script><link rel="stylesheet" crossorigin href="/assets/index-TEST1.css"></head><body><div id="app"></div></body></html>`,
  );
  fs.writeFileSync(
    path.join(tmpDist, "assets", "index-TEST1.js"),
    `const m=["assets/HubCapture-CAP1.js","assets/HubCapture-CAP1.css"];export default m;`,
  );
  fs.writeFileSync(path.join(tmpDist, "assets", "index-TEST1.css"), "body{}");

  // Minimal project with verbose pipeline events & checkpoints to verify summary compaction vs full manifest.
  fs.writeFileSync(path.join(projDir, "demo-box.glb"), "model");
  const events = Array.from({ length: 18 }, (_, i) => ({
    stage: 3,
    phase: "geometry",
    status: i === 17 ? "done" : "running",
    message: `Verbose build log entry #${i} `.repeat(8),
    timestamp: new Date(Date.now() - (18 - i) * 1000).toISOString(),
  }));
  fs.writeFileSync(
    path.join(projDir, "live_stage.json"),
    JSON.stringify({
      schemaVersion: "bluedraft.creation.v2",
      name: "demo-box",
      stage: 5,
      phase: "verify",
      status: "done",
      message: "Verified",
      events,
    }),
  );

  const { server } = createStudioServer({
    roots: [{ dir: tmpRoot, workspace: "testws" }],
    includeRegisteredWorkspaces: false,
    watch: false,
    allowSelfRestart: false,
    seedBrain: false,
    host: "127.0.0.1",
    distDir: tmpDist,
    captureDir: path.join(tmpRoot, "_captures"),
    brainDir: path.join(tmpRoot, "_brain"),
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. /?section=capture must defer catalog and preload HubCapture assets.
    const capRes = await fetch(`${base}/?section=capture`);
    assert.equal(capRes.status, 200);
    const capHtml = await capRes.text();
    assert.ok(capHtml.includes('href="/assets/HubCapture-CAP1.js"'), "expected HubCapture JS modulepreload");
    assert.ok(capHtml.includes('href="/assets/HubCapture-CAP1.css"'), "expected HubCapture CSS preload");
    const capBoot = JSON.parse(capHtml.match(/window\.__BD_BOOT__=(.*?);<\/script>/s)[1]);
    assert.equal(capBoot.deferredCatalog, true);
    assert.equal(capBoot.catalog, undefined);

    // 2. / (default Projects) inlines compacted catalog and does not include full verbose event history.
    const homeRes = await fetch(`${base}/`);
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    const homeBoot = JSON.parse(homeHtml.match(/window\.__BD_BOOT__=(.*?);<\/script>/s)[1]);
    assert.ok(homeBoot.catalog && Array.isArray(homeBoot.catalog.projects));
    const summaryProj = homeBoot.catalog.projects.find((p) => p.name === "demo-box");
    assert.ok(summaryProj?.pipeline, "expected compact pipeline summary");
    assert.equal(summaryProj.pipeline.events.length, 1, "catalog summary should keep only latest event");
    assert.deepEqual(summaryProj.pipeline.checkpoints, [], "catalog summary should omit verbose checkpoints");

    // The HTML cache must distinguish Model and Creation in either order.
    for (const view of ["model","creation","model","creation"]) {
      const response = await fetch(`${base}/project/${summaryProj.id}?view=${view}`);
      const html = await response.text();
      const boot = JSON.parse(html.match(/window\.__BD_BOOT__=(.*?);<\/script>/s)[1]);
      assert.equal(boot.initialProject.id, summaryProj.id);
      assert.equal(Boolean(boot.preloadGlbUrl),view === "model");
      assert.equal(html.includes('rel="preload" as="fetch"'),view === "model");
    }

    // 3. Full /api/project/:id retains complete event history untouched.
    const fullProj = await (await fetch(`${base}/api/project/${encodeURIComponent(summaryProj.id)}`)).json();
    assert.equal(fullProj.pipeline.events.length, 18, "full project manifest must preserve all pipeline events");
  } finally {
    server.close();
    fs.rmSync(tmpDist, { recursive: true, force: true });
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
