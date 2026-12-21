import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDoctor } from "../server/doctor.mjs";
import { DesignBrain, parseBrainMarkdown } from "../server/brain.mjs";
import { buildCatalogTree, createStudioServer, discoverProjects, writeLiveStageFile } from "../server/studio-server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const SAMPLES_DIR = path.join(REPO_ROOT, "samples");

test("doctor audits all 13 ecosystem tools (incl. ECAD stack) and reports structured status", () => {
  const report = runDoctor();
  assert.equal(report.totalCount, 13);
  assert.equal(Array.isArray(report.tools), true);
  const ids = report.tools.map((t) => t.id);
  for (const requiredId of ["bluedraft", "bluedraft-mcp", "sculta", "pbr-baker", "tsci", "bun", "bluedraft-ecad", "kicad-cli"]) {
    assert.ok(ids.includes(requiredId), `missing tool entry ${requiredId}`);
  }
  assert.equal(typeof report.ready, "boolean");
});

test("discoverProjects & buildCatalogTree classify BD-01 sample hierarchically", () => {
  const projects = discoverProjects([SAMPLES_DIR]);
  assert.ok(projects.length >= 1, "expected at least one sample project");
  const bd01 = projects.find((p) => p.name === "bd01_earbuds_case_v2");
  assert.ok(bd01, "expected bd01_earbuds_case_v2 sample project");
  assert.equal(bd01.workspace, "samples");
  assert.deepEqual(bd01.taxonomy, ["products", "audio"]);
  assert.equal(bd01.summary.parts, 24);
  assert.ok(bd01.summary.joints >= 2);
  assert.equal(bd01.diffs.length, 4);

  const tree = buildCatalogTree(projects);
  assert.equal(tree[0].name, "samples");
  assert.equal(tree[0].folders[0].name, "products");
  const audioFolder = tree[0].folders[0].folders.find((f) => f.name === "audio");
  const appFolder = tree[0].folders[0].folders.find((f) => f.name === "appliances");
  assert.ok(audioFolder, "expected products/audio folder");
  assert.equal(audioFolder.projects[0].name, "bd01_earbuds_case_v2");
  assert.ok(appFolder, "expected products/appliances folder");
  assert.equal(appFolder.projects[0].name, "espresso_machine_bd03");
});

test("DesignBrain supports gbrain two-layer markdown, FTS5 + graph search, briefForPlan, recordAnswer, setupProject, and dream", () => {
  const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), "bd-brain-test-"));
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "bd-repo-test-"));
  fs.writeFileSync(path.join(tmpRepo, "AGENTS.md"), "# Test Repo\nKeep 1999 silhouettes.\n");
  fs.mkdirSync(path.join(tmpRepo, "vehicles", "chassis"), { recursive: true });
  fs.writeFileSync(path.join(tmpRepo, "vehicles", "chassis", "viper.glb"), "stub");

  const brain = new DesignBrain(tmpBrain);
  try {
    // 1. Setup Project scans repo non-destructively & creates workspace overview + agentPrompt
    const setup = brain.setupProjectWorkspace({
      rootDir: tmpRepo,
      workspace: "wz2100",
      name: "Warzone 2100",
      taxonomyHints: ["vehicles/chassis", "vehicles/propulsions"],
    });
    assert.equal(setup.workspace.slug, "wz2100");
    assert.ok(setup.workspace.discoveredDocs.includes("AGENTS.md"));
    assert.match(setup.agentPrompt, /brain_upsert/);

    // 2. Two-layer Compiled Truth upsert preserves append-only timeline & auto-extracts [[wiki-links]]
    const p1 = brain.upsertPage({
      id: "wz2100/preferences/cockpit-oled",
      scope: "wz2100",
      type: "preference",
      title: "2100 Adaptive OLED Cockpit",
      tags: ["cockpit", "oled", "interior"],
      confidence: "confirmed_by_user",
      compiledTruth: "Use adaptive 2100 OLED screens instead of 1990s buttons. Link: [[wz2100/lessons/crew-ingress-scale]].",
      appendTimeline: "USER | Initial cockpit decision",
    });
    assert.ok(p1.edges.some((e) => e.rel === "references" && e.target === "wz2100/lessons/crew-ingress-scale"));

    // Update Compiled Truth above line — timeline must preserve previous line and append new line!
    const p2 = brain.upsertPage({
      id: "wz2100/preferences/cockpit-oled",
      scope: "wz2100",
      type: "preference",
      title: "2100 Adaptive OLED Cockpit",
      compiledTruth: "Use adaptive 2100 OLED displays sized for a 1.8m seated pilot.",
      appendTimeline: "USER | Added 1.8m pilot ergonomic constraint",
    });
    assert.match(p2.compiledTruth, /1\.8m seated pilot/);
    assert.match(p2.timeline, /Initial cockpit decision/);
    assert.match(p2.timeline, /1\.8m pilot ergonomic/);

    // Re-parsing raw Markdown on disk validates exact two-layer format
    const rawMd = fs.readFileSync(p2.filePath, "utf8");
    const reparsed = parseBrainMarkdown(rawMd);
    assert.equal(reparsed.id, "wz2100/preferences/cockpit-oled");

    // 3. Add a linked lesson and verify hybrid FTS5 + 1-hop graph search
    brain.upsertPage({
      id: "wz2100/lessons/crew-ingress-scale",
      scope: "wz2100",
      type: "lesson",
      title: "Crew Ingress Hatch Scale Check",
      tags: ["hatch", "ergonomics", "chassis"],
      confidence: "verified",
      compiledTruth: "Always verify top/side crew hatch opening fits a 1.8m pilot next to turret mount.",
      edges: [{ rel: "applies_to", target: "wz2100/preferences/cockpit-oled" }],
    });

    const hits = brain.search({ query: "cockpit oled", scope: "wz2100" });
    assert.ok(hits.some((h) => h.id === "wz2100/preferences/cockpit-oled"));

    // 4. Pair with bluedraft plan_missing via briefForPlan
    const brief = brain.briefForPlan({
      scope: "wz2100",
      query: "light tank chassis cockpit hatch",
      category: "vehicle",
      planMissing: {
        decision_directions: [
          {
            axis: "cockpit_oled",
            priority: "high",
            trigger_evidence: "interior cockpit cavity detected",
            direction_for_ai: "Ask user what cockpit interface to put inside",
            impact_on_blueprint: ["interior"],
          },
        ],
      },
    });
    assert.ok(brief.assumedDefaults.length >= 1, "should surface confirmed cockpit preference");
    assert.ok(brief.riskAlerts.length >= 1, "should surface crew ingress lesson");
    assert.equal(brief.upgradedDirections[0].recommended_action, "confirm_default");

    // 5. Record question answer + promote to preference
    const qa = brain.recordAnswer({
      scope: "wz2100",
      axis: "chassis_headlights",
      question: "Where should headlights be mounted?",
      answer: "Mount headlights on the chassis hull, never on the propulsion pods.",
      changedBlueprint: true,
      promoteToPreference: true,
    });
    assert.ok(qa.promotedPreference);
    assert.equal(qa.promotedPreference.confidence, "confirmed_by_user");

    // 6. Ingest real BD-01 sample & run Dream consolidation
    const bd01 = discoverProjects([SAMPLES_DIR]).find((p) => p.name === "bd01_earbuds_case_v2");
    const ing = brain.ingestProject(bd01, { scope: "samples" });
    assert.equal(ing.projectPage.id, "samples/projects/bd01-earbuds-case-v2");
    const dreamRep = brain.dream({ scope: "all" });
    assert.ok(dreamRep.promotedPatterns.length >= 1, "dream should synthesize material/joint patterns");
  } finally {
    brain.close();
    fs.rmSync(tmpBrain, { recursive: true, force: true });
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test("studio HTTP server handles catalog classify, workspace setup, brain APIs, path-jail 403, and reviews", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bd-companion-test-"));
  const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), "bd-companion-brain-"));
  const projCopy = path.join(tmpRoot, "bd01-copy");
  fs.cpSync(path.join(SAMPLES_DIR, "bd01-earbuds-case-v2"), projCopy, { recursive: true });

  const { server } = createStudioServer({
    roots: [tmpRoot],
    brainDir: tmpBrain,
    watch: false,
    includeRegisteredWorkspaces: false,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. /api/catalog
    const cRes = await fetch(`${base}/api/catalog`);
    assert.equal(cRes.status, 200);
    const catalog = await cRes.json();
    assert.equal(catalog.projects.length, 1);
    const pid = catalog.projects[0].id;

    // 2. Re-classify project into wz2100 -> vehicles -> chassis without mutating project dir
    const clsRes = await fetch(`${base}/api/projects/${encodeURIComponent(pid)}/classify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspace: "wz2100", taxonomy: ["vehicles", "chassis"], order: 5 }),
    });
    assert.equal(clsRes.status, 200);
    const clsData = await clsRes.json();
    assert.equal(clsData.tree[0].name, "wz2100");
    assert.equal(clsData.tree[0].folders[0].name, "vehicles");
    assert.equal(clsData.tree[0].folders[0].folders[0].name, "chassis");

    // 3. Brain pages, graph, dream APIs
    const bpRes = await fetch(`${base}/api/brain/pages`);
    assert.equal(bpRes.status, 200);
    const bpData = await bpRes.json();
    assert.ok(bpData.pages.length >= 2, "starter brain should be seeded");

    const gRes = await fetch(`${base}/api/brain/graph`);
    assert.equal(gRes.status, 200);
    const graph = await gRes.json();
    assert.ok(graph.nodes.length >= 2);

    const dreamRes = await fetch(`${base}/api/brain/dream`, { method: "POST" });
    assert.equal(dreamRes.status, 200);

    // 4. Path traversal rejection
    const escFile = await fetch(`${base}/api/file/${encodeURIComponent(pid)}/..%2F..%2Fetc%2Fpasswd`);
    assert.equal(escFile.status, 403);

    // 5. Review pin round-trip (also auto-ingests into Brain!)
    const createRes = await fetch(`${base}/api/reviews/${encodeURIComponent(pid)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        part: "lower_shell",
        point: [0, 3.4, 11.7],
        normal: [0, 0, 1],
        note: "Increase USB-C bezel chamfer by 0.2mm",
        severity: "P1",
      }),
    });
    assert.equal(createRes.status, 200);
    const afterCreate = await createRes.json();
    assert.equal(afterCreate.length, 1);

    const publicHits = await (await fetch(`${base}/api/brain/search?q=chamfer`)).json();
    assert.ok(publicHits.every(p=>p.id.startsWith("global/")), "workspace review pins stay private");
    const searchAfterPin = await (await fetch(`${base}/api/brain/search?q=chamfer&scope=wz2100`)).json();
    assert.ok(searchAfterPin.length >= 1, "review pin should auto-index into Design Brain");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(tmpBrain, { recursive: true, force: true });
  }
});

test("Antigravity plugin manifest & MCP config adhere strictly to schema", () => {
  const allowed = new Set([
    "name",
    "displayName",
    "version",
    "description",
    "logo",
    "suggestedPrompts",
    "author",
    "homepage",
    "repository",
    "disabled",
  ]);
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "plugin", "plugin.json"), "utf8"));
  for (const key of Object.keys(manifest)) {
    assert.ok(allowed.has(key), `unexpected top-level field in plugin.json: ${key}`);
  }
  const mcp = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "plugin", "mcp_config.json"), "utf8"));
  assert.ok(mcp.mcpServers["bluedraft-companion-mcp"]);
  assert.ok(mcp.mcpServers["bluedraft-companion-brain"]);
  assert.deepEqual(mcp.mcpServers["bluedraft-registry"], { command: "bluedraft-companion", args: ["registry", "mcp"] });
});

test("Stage-0 live build discovery tracks live_stage.json, sub-parts progress, decals, and renders", () => {
  const tmpLive = fs.mkdtempSync(path.join(os.tmpdir(), "bd-live-test-"));
  const projDir = path.join(tmpLive, "watch-demo");
  fs.mkdirSync(path.join(projDir, "refs"), { recursive: true });
  fs.mkdirSync(path.join(projDir, "sub"), { recursive: true });
  fs.mkdirSync(path.join(projDir, "decals"), { recursive: true });
  fs.mkdirSync(path.join(projDir, "renders"), { recursive: true });
  fs.writeFileSync(path.join(projDir, "refs", "concept_hero.jpg"), "stub");
  fs.writeFileSync(path.join(projDir, "sub", "dial_hands.bp.toml"), "name='dial'");
  fs.writeFileSync(path.join(projDir, "sub", "dial_hands.brief.md"), "# brief");
  fs.writeFileSync(path.join(projDir, "sub", "case_bezel.glb"), "stub");
  fs.writeFileSync(path.join(projDir, "decals", "chronograph_dial.png"), "stub");
  fs.writeFileSync(path.join(projDir, "renders", "pt128_front.png"), "stub");
  writeLiveStageFile(projDir, {
    name: "Chronograph Watch",
    stage: 3,
    phase: "sculpt",
    status: "running",
    message: "Sculpting dial_hands and case_bezel in parallel",
  });

  try {
    const projs = discoverProjects([{ dir: tmpLive, workspace: "live" }]);
    assert.equal(projs.length, 1);
    const p = projs[0];
    assert.equal(p.pipeline.active, true);
    assert.equal(p.pipeline.currentStage, 3);
    assert.equal(p.pipeline.stages.length, 5);
    assert.equal(p.pipeline.stages[0].label, "Concept & Trace");
    assert.equal(p.pipeline.stages[3].key, "look_motion");
    assert.equal(p.pipeline.stages[4].key, "verify");
    assert.equal(p.refs.length, 1);
    assert.equal(p.decals.length, 1);
    assert.equal(p.renders.length, 1);
    const dial = p.subParts.find((s) => s.id === "dial_hands");
    const bezel = p.subParts.find((s) => s.id === "case_bezel");
    assert.equal(dial.state, "briefed");
    assert.equal(bezel.state, "sculpted");
  } finally {
    fs.rmSync(tmpLive, { recursive: true, force: true });
  }
});

test("Mechanical Reference Pack seeds verified engineering dossiers and surfaces in briefForPlan", () => {
  const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), "bd-mech-pack-"));
  const brain = new DesignBrain(tmpBrain);
  try {
    const res = brain.seedMechanicalKnowledgePack();
    assert.equal(res.totalPackPages, 10);
    assert.equal(res.added, 10);

    // Idempotent second run skips existing pages unless force=true
    const second = brain.seedMechanicalKnowledgePack();
    assert.equal(second.added, 0);
    assert.equal(second.skipped, 10);

    const brief = brain.briefForPlan({
      scope: "global",
      query: "chronograph watch screw caseback rotor balance wheel",
      category: "product",
    });
    assert.ok(
      brief.reusablePatterns.some((p) => p.id === "global/patterns/arch-mechanical-chronograph"),
      "briefForPlan should surface chronograph architecture dossier"
    );
    assert.ok(
      brief.reusablePatterns.some((p) => p.id === "global/patterns/mech-threads-fasteners-seals"),
      "briefForPlan should surface threaded fasteners & helical seals standard"
    );
  } finally {
    brain.close();
    fs.rmSync(tmpBrain, { recursive: true, force: true });
  }
});

test("Studio CRUD APIs support project creation, PATCH metadata, safe live/ delete, workspace unlink, and route-aware SSR", async () => {
  const tmpSamples = fs.mkdtempSync(path.join(os.tmpdir(), "bd-crud-samples-"));
  const tmpLive = fs.mkdtempSync(path.join(os.tmpdir(), "bd-crud-live-"));
  const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), "bd-crud-brain-"));
  const tmpExtRepo = fs.mkdtempSync(path.join(os.tmpdir(), "bd-crud-extrepo-"));
  fs.cpSync(path.join(SAMPLES_DIR, "bd01-earbuds-case-v2"), path.join(tmpSamples, "bd01-copy"), { recursive: true });
  fs.writeFileSync(path.join(tmpExtRepo, "README.md"), "# Ext Repo\n");

  const { server } = createStudioServer({
    roots: [
      { dir: tmpLive, workspace: "live" },
      { dir: tmpSamples, workspace: "samples" },
    ],
    liveDir: tmpLive,
    brainDir: tmpBrain,
    watch: false,
    includeRegisteredWorkspaces: true,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Initial catalog returns sample with enriched Homepage metadata & canDelete=false
    const c1 = await (await fetch(`${base}/api/catalog`)).json();
    assert.equal(c1.projects.length, 1);
    const sampleId = c1.projects[0].id;
    assert.equal(c1.projects[0].canDelete, false);
    assert.ok(c1.projects[0].heroCardUrl, "sample should expose heroCardUrl");

    // 2. PATCH /api/projects/:id updates displayName, pinned, tags, and taxonomy
    const patchRes = await fetch(`${base}/api/projects/${encodeURIComponent(sampleId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        displayName: "AeroPods Pro Case",
        pinned: true,
        tags: ["hero", "audio"],
        taxonomy: ["products", "wearables"],
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchBody = await patchRes.json();
    assert.equal(patchBody.project.displayName, "AeroPods Pro Case");
    assert.equal(patchBody.project.pinned, true);
    assert.deepEqual(patchBody.project.taxonomy, ["products", "wearables"]);
    assert.ok(patchBody.project.tags.includes("hero"));

    // 3. Hard-deleting a non-live sample project must fail with 403
    const forbidDel = await fetch(`${base}/api/projects/${encodeURIComponent(sampleId)}?hard=1`, {
      method: "DELETE",
    });
    assert.equal(forbidDel.status, 403);

    // 4. Soft-deleting archives the project cleanly
    const softDel = await fetch(`${base}/api/projects/${encodeURIComponent(sampleId)}`, { method: "DELETE" });
    assert.equal(softDel.status, 200);
    const softJson = await softDel.json();
    assert.equal(softJson.catalog.projects.find((p) => p.id === sampleId).archived, true);

    // 5. POST /api/projects/create creates a Stage-0 live brief + reference PNG & canDelete=true
    const tinyPng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const createRes = await fetch(`${base}/api/projects/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Pocket Synth OP-Z",
        workspace: "live",
        taxonomy: "products/audio",
        description: "Ultra-thin aluminum synth with 4 rotary encoders",
        refs: [{ name: "hero.png", dataUrl: tinyPng }],
      }),
    });
    assert.equal(createRes.status, 200);
    const created = await createRes.json();
    assert.ok(created.project, "created live project should appear immediately in catalog");
    assert.equal(created.project.canDelete, true);
    assert.equal(created.project.displayName, "Pocket Synth OP-Z");
    assert.match(created.agentPrompt, /Pocket Synth OP-Z/);
    assert.ok(created.agentPrompt.includes(created.dir));
    assert.match(created.agentPrompt, /Reuse supplied geometry/);
    assert.match(created.agentPrompt, /bluedraft build root\.bp\.toml --preflight --native-only --strict --json/);
    assert.match(created.agentPrompt, /bluedraft layout/);
    assert.match(created.agentPrompt, /geometry_libraries/);
    assert.match(created.agentPrompt, /Keep --native-only/);
    assert.match(created.agentPrompt, /Do not write custom scripts/);
    assert.match(created.agentPrompt, /opens in this Bluedraft project/);
    assert.ok(fs.existsSync(path.join(created.dir, "refs", "ref_hero.png")));

    // 6. Hard-deleting the live project removes its directory safely
    const hardDel = await fetch(`${base}/api/projects/${encodeURIComponent(created.project.id)}?hard=1`, {
      method: "DELETE",
    });
    assert.equal(hardDel.status, 200);
    assert.equal(fs.existsSync(created.dir), false);

    // 7. Register and unlink an external workspace cleanly
    const setupRes = await fetch(`${base}/api/workspaces/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rootDir: tmpExtRepo, workspace: "ext-demo", name: "Ext Demo" }),
    });
    assert.equal(setupRes.status, 200);
    const delWsRes = await fetch(`${base}/api/workspaces/ext-demo`, { method: "DELETE" });
    assert.equal(delWsRes.status, 200);
    const delWsJson = await delWsRes.json();
    assert.equal(delWsJson.ok, true);
    assert.equal(delWsJson.catalog.workspaces.some((w) => w.slug === "ext-demo"), false);

    // 8. Cross-site top-level GET document navigations succeed while API/iframe/fetch stay 403
    const rawGet = (reqPath, headers) =>
      new Promise((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, path: reqPath, method: "GET", headers }, (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on("error", reject);
        req.end();
      });
    assert.equal(
      await rawGet("/", { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" }),
      200,
    );
    assert.equal(
      await rawGet("/", { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "iframe" }),
      403,
    );
    assert.equal(
      await rawGet("/api/catalog", {
        "Sec-Fetch-Site": "cross-site",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Dest": "document",
      }),
      403,
    );
    assert.equal(
      await rawGet("/", { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty" }),
      403,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpSamples, { recursive: true, force: true });
    fs.rmSync(tmpLive, { recursive: true, force: true });
    fs.rmSync(tmpBrain, { recursive: true, force: true });
    fs.rmSync(tmpExtRepo, { recursive: true, force: true });
  }
});
