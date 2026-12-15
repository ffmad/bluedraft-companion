import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { DesignBrain, parseBrainMarkdown } from "../server/brain.mjs";
import { createCatalogProvider, createStudioServer } from "../server/studio-server.mjs";
import { createReferencePlanner } from "../server/reference-brief.mjs";
import { loadEncoder } from "../packages/design-brain/embedding.mjs";
import { structuralComparison } from "../packages/design-brain/recognition.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-sql-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function open(t, dir, options) {
  const b = new DesignBrain(dir, options);
  t.after(() => b.close());
  return b;
}
const seed = { title: "Wraparound", id: "global/patterns/shell", compiledTruth: "Curved joint", type: "pattern" };

test("Markdown migrates once, preserves manual edits and rejects stale edits and deletions", (t) => {
  const dir = fixture(t);
  const archived = path.join(dir, ".index.sqlite");
  fs.writeFileSync(archived, "legacy");
  fs.mkdirSync(path.join(dir, "global/patterns"), { recursive: true });
  const file = path.join(dir, seed.id + ".md");
  fs.writeFileSync(file, "---\nscope: global\n---\nCurved joint\n\n---\n\n- First line\n");
  const b = open(t, dir);
  const page = b.getPage(seed.id);
  assert.equal(page.compiledTruth, "Curved joint");
  assert.equal(b.history(seed.id).length, 1);
  assert.equal(b.db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
  const other = open(t, dir);
  assert.equal(other.history(seed.id).length, 1);
  const next = b.upsertPage({ ...seed, expectedRevision: page.revision, appendTimeline: "New line" });
  assert.throws(() => other.upsertPage({ ...seed, expectedRevision: page.revision }), { code: "BRAIN_CONFLICT" });
  assert.throws(() => other.deletePage(seed.id, page.revision), { code: "BRAIN_CONFLICT" });
  const external = fs.readFileSync(file, "utf8").replace("Curved joint", "Straight joint");
  fs.writeFileSync(file, external);
  assert.throws(() => b.upsertPage(seed), { code: "BRAIN_CONFLICT" });
  assert.throws(() => b.deletePage(seed.id), { code: "BRAIN_CONFLICT" });
  assert.deepEqual(b.reindexFromDisk().conflicts, [seed.id]);
  assert.equal(fs.readFileSync(file, "utf8"), external);
  assert.equal(b.getPage(seed.id).revision, next.revision);
  assert.equal(b.reindexFromDisk(seed.id).imported, 1);
  assert.equal(other.search({ query: "straight" })[0].id, seed.id);
  assert.equal(other.search({ query: "curved", semantic: false }).length, 0);
  assert.equal(parseBrainMarkdown(other.mirrorText(seed.id)).timeline, next.timeline);
  assert.match(b.history(seed.id).at(-1).previous, /Curved joint/);
  assert.equal(b.deletePage(seed.id), true);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(other.search({ query: "straight" }), []);
  assert.equal(fs.readFileSync(archived, "utf8"), "legacy");
  assert.throws(() => b.upsertPage({ ...seed, id: "global/patterns/../../outside" }));
});

test("transactions roll back as a batch and committed exports survive interruption on either side of rename", (t) => {
  const dir = fixture(t);
  const b = open(t, dir);
  assert.throws(
    () =>
      b.write(() => {
        b.upsertPage(seed);
        throw Error("batch abort");
      }),
    /batch abort/
  );
  assert.equal(b.getPage(seed.id), null);
  assert.deepEqual(b.history(seed.id), []);
  for (const stage of ["before", "after"]) {
    const rename = fs.renameSync;
    fs.renameSync = (...args) => {
      if (stage === "after") rename(...args);
      throw Error("interruption");
    };
    try {
      assert.throws(() => b.upsertPage({ ...seed, appendTimeline: stage }), /interruption/);
    } finally {
      fs.renameSync = rename;
    }
    const opened = open(t, dir);
    const p = opened.getPage(seed.id);
    assert.deepEqual(opened.mirrorConflicts, []);
    assert.equal(opened.db.prepare("SELECT count(*) AS n FROM pending_export").get().n, 0);
    assert.equal(parseBrainMarkdown(fs.readFileSync(p.filePath, "utf8")).timeline, p.timeline);
  }
  assert.equal(b.history(seed.id).length, 2);
});

function child(dir, args, input = "") {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["--no-warnings", ...args], {
      cwd: root,
      env: { ...process.env, BLUEDRAFT_BRAIN_DIR: dir, BLUEDRAFT_BRAIN_MODEL: "off" },
    });
    let text = "",
      err = "";
    p.stdout.on("data", (data) => (text += data));
    p.stderr.on("data", (data) => (err += data));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(text) : reject(Error(err || "child failed"))));
    p.stdin.end(input);
  });
}
const call = (name, args, id = 1) =>
  JSON.stringify({ id, method: "tools/call", params: { name, arguments: args }, jsonrpc: "2.0" }) + "\n";
test("concurrent MCP writers, real CLI ingest and HTTP requests preserve every independent event", async (t) => {
  const dir = fixture(t);
  const { brain, server } = createStudioServer({
    brainDir: dir,
    roots: [path.join(root, "samples")],
    projectsDir: path.join(dir, ".builds"),
    allowAutoUpdate: false,
    seedBrain: false,
    watch: false,
    includeRegisteredWorkspaces: false,
  });
  await new Promise((resolve, reject) => server.on("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port + "/api/brain/";
  const original = brain.upsertPage(seed);
  const post = (route, body) =>
    fetch(base + route, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const writer = async (key) => {
    let requests = "";
    for (let i = 0; i < 10; i++)
      requests += call(
        "brain_upsert",
        { ...seed, compiled_truth: seed.compiledTruth, append_timeline: key + i },
        i
      );
    const output = await child(dir, ["server/brain-mcp.mjs"], requests);
    const rows = output
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(rows.length, 10);
    for (const r of rows) assert.ok(r.result && !r.result.isError, JSON.stringify(r));
  };
  await Promise.all([
    writer("mcpA"),
    writer("mcpB"),
    child(dir, [
      "bin/bluedraft-companion.mjs",
      "brain",
      "ingest",
      "samples/bd01-earbuds-case-v2",
      "--scope",
      "samples",
    ]),
    ...Array.from({ length: 10 }, async (_, i) => {
      const res = await post("page", { ...seed, confidence: "inferred", appendTimeline: "web" + i });
      assert.equal(res.status, 200);
    }),
  ]);
  const p = brain.getPage(seed.id);
  const lines = p.timeline.split("\n");
  assert.equal(lines.length, 30);
  assert.equal(new Set(lines).size, 30);
  assert.equal(brain.history(p.id).length, 31);
  assert.equal(parseBrainMarkdown(fs.readFileSync(p.filePath, "utf8")).timeline, p.timeline);
  assert.ok(brain.getPage("samples/projects/bd01-earbuds-case-v2"));
  assert.equal((await post("page", { ...seed, expectedRevision: original.revision })).status, 409);
  const input = { query: "earbuds", objective: "family_relative", scope: "samples" };
  const http = await (await post("brief", input)).json();
  const rpc = JSON.parse(await child(dir, ["server/brain-mcp.mjs"], call("brain_brief", input)));
  assert.equal(JSON.parse(rpc.result.content[0].text).relatedProjects[0].build, http.relatedProjects[0].build);
  assert.equal(brain.db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
});

test("discovery filters indirect project data before references, defaults, risks and graph expansion", (t) => {
  const brain = open(t, fixture(t));
  const secret = "privateword";
  const target = "studio/projects/other";
  brain.upsertPage({ scope: "studio", id: target, type: "project", title: "Loop", compiledTruth: secret });
  for (const type of ["preference", "lesson", "question", "pattern"])
    brain.upsertPage({
      type,
      title: "Loop " + type,
      compiledTruth: secret,
      confidence: "confirmed_by_user",
      edges: [{ rel: "review_of", target }],
    });
  brain.upsertPage({ title: "Loop mention", compiledTruth: "[[" + target + "]] " + secret, type: "lesson" });
  const plan = createReferencePlanner(
    brain,
    () => [],
    () => ({ assets: [], dependencies: [] })
  );
  const request = { query: "Loop", scope: "studio", planMissing: { decision_directions: [{ axis: "loop" }] } };
  assert.match(JSON.stringify(brain.briefForPlan(request)), /privateword/);
  for (const args of [
    { objective: "original_design" },
    { objective: "family_relative", spaceProject: "empty" },
    { scope: "foreign", objective: "family_relative" },
  ]) {
    const brief = plan({ ...request, ...args });
    assert.doesNotMatch(JSON.stringify(brief), /privateword|studio\/projects\/other/);
    assert.equal(brief.upgradedDirections[0].recommended_action, "ask_fresh");
  }
});

test("component comparison binds name and proportions to the same solved part, with or without the model", (t) => {
  for (const modelDir of ["off", undefined]) {
    const brain = open(t, fixture(t), { modelDir });
    const part = { id: "frame", label: "Canvas frame", size: [100, 50, 10], shape: "box" };
    const build = (id, parts, extra = {}) => ({
      id,
      name: id,
      workspace: "studio",
      blueprint: { parts },
      ...extra,
    });
    const projects = [
      build("drawing", [part]),
      build("drawing-alt", [part], { iteration: { projectId: "drawing" } }),
      build("hidden", [part], { workspace: "elsewhere" }),
      build("proxy", [{ ...part, detail_level: "proxy" }]),
      build("lamp", [{ ...part, size: [5, 25, 50] }]),
      build("mixed", [
        { ...part, size: [1, 1, 1] },
        { id: "stand", label: "stand", size: part.size },
      ]),
    ];
    const plan = createReferencePlanner(brain, () => projects);
    const arg = { assetId: "drawing", partId: "frame", scope: "studio", objective: "family_relative" };
    const out = plan(arg);
    assert.deepEqual(
      out.relatedProjects.map((x) => x.build),
      ["lamp"]
    );
    assert.equal(out.relatedProjects[0].match.proportions.worstRatio, 1);
    assert.deepEqual(plan({ ...arg, requiredTerms: ["glass"] }).relatedProjects, []);
    assert.throws(() => plan({ ...arg, assetId: "hidden" }));
    assert.equal(structuralComparison(part, { ...part, size: [1, 0, 0] }), null);
    assert.equal(brain.listPages().length, 0);
    assert.deepEqual(plan({ ...arg, partId: null, query: "frame", discover: false }).relatedProjects, []);
  }
});

test("offline model validation and lexical fallback", (t) => {
  const bad = fixture(t);
  fs.writeFileSync(path.join(bad, "model.safetensors"), "invalid");
  assert.throws(() => loadEncoder(bad), /checksum/);
  const brain = open(t, fixture(t), { modelDir: bad });
  brain.upsertPage(seed);
  assert.equal(brain.search({ query: "Curved" })[0].id, seed.id);
  assert.match(brain.vectors.warning, /checksum/);
  const provider = createCatalogProvider(brain, {
    roots: [{ dir: path.join(root, "samples"), workspace: "samples" }],
    projectsDir: bad,
  });
  assert.equal(provider.getProjects(), provider.getProjects());
});

test("consolidation keeps derived labels scoped and an archived build cannot re-enter through notes", (t) => {
  const brain = open(t, fixture(t));
  const page = brain.upsertPage({
    id: "lab/projects/draft",
    scope: "lab",
    type: "project",
    title: "Monofilament",
    compiledTruth: "Confidential",
    edges: [{ rel: "uses_material", target: "global/patterns/material-monofilament" }],
  });
  assert.deepEqual(brain.dream().promotedPatterns, ["lab/patterns/material-monofilament"]);
  assert.deepEqual(brain.dream().promotedPatterns, []);
  assert.equal(brain.getPage("global/patterns/material-monofilament"), null);
  assert.deepEqual(brain.search({ query: "monofilament", scope: "other" }), []);
  const plan = createReferencePlanner(brain, () => [
    { name: "Monofilament", id: "draft", brainPageId: page.id, workspace: "lab", archived: true },
  ]);
  const r = plan({ scope: "lab", query: "monofilament", objective: "family_relative" });
  assert.deepEqual(r.relatedProjects, []);
  assert.deepEqual(r.reusablePatterns, []);
});

test("a semantic bridge survives reordered projects, never overrides literal requirements or stores queries", (t) => {
  const brain = open(t, fixture(t));
  if (!brain.vectors.id) return t.skip("offline encoder not installed");
  let projects = [
    {
      name: "Timepiece",
      id: "timepiece",
      workspace: "lab",
      blueprint: { parts: [{ id: "dial", label: "watch dial" }] },
      taxonomy: ["watches"],
    },
  ];
  const plan = createReferencePlanner(brain, () => projects);
  const input = { query: "wristwatch", scope: "lab", objective: "family_relative" };
  const before = plan(input);
  assert.equal(before.relatedProjects[0].match.kind, "semantic");
  const size = () => brain.db.prepare("SELECT count(*) n FROM signatures").get().n;
  const n = size();
  assert.ok(n > 0);
  assert.deepEqual(plan({ ...input, requiredTerms: ["calendar"] }).relatedProjects, []);
  plan({ ...input, query: "unrelated example" });
  assert.equal(n, size());
  projects = [{ ...projects[0], workspace: "elsewhere" }];
  assert.deepEqual(plan(input).relatedProjects, []);
});
