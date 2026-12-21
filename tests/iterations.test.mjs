import test from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createStudioServer, discoverProjects, writeLiveStageFile } from "../server/studio-server.mjs";
import { projectSeries, libraryProjects, projectLink, inferIteration } from "../src/utils/iterations.ts";

const espresso = "espresso-machine-bd03";
async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), "bd-iterations-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const live = join(root, "live");
  const sample = join(root, "samples", espresso);
  await cp(new URL("../samples/espresso-machine-bd03/", import.meta.url), sample, { recursive: true });
  const options = {
    roots: [{ dir: live, workspace: "live" }, { dir: sample, workspace: "samples" }],
    brainDir: join(root, "brain"), liveDir: live, projectsDir: join(root, "projects"),
    seedBrain: false, includeRegisteredWorkspaces: false, watch: false,
  };
  async function start(watch = false) {
    const host = createStudioServer({ ...options, watch, allowAutoUpdate:false });
    const { server } = host;
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const close = () => new Promise(resolve => server.listening ? server.close(resolve) : resolve());
    t.after(close);
    const port = server.address().port;
    const request = async (route, data, status = 200) => {
      const response = await fetch("http://127.0.0.1:" + port + "/api/" + route, data && {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
      });
      const body = await response.json();
      assert.equal(response.status, status, body.error || route);
      return body;
    };
    return { ...host, request, close, port };
  }
  return { root, sample, live, start };
}

test("only corroborated live builds group, with numeric versions and permanent individual links", () => {
  const rows = [2, 10, 3].map(n => ({
    id: "orbit-v" + n, dir: "/live/orbit-v" + n, canDelete: true, displayName: "Orbit V" + n + " · Study",
  }));
  const groups = projectSeries(rows);
  assert.deepEqual(groups[0].iterations.map(i => i.number), [10, 3, 2]);
  const library = libraryProjects(rows, groups);
  assert.equal(library.length, 1);
  assert.equal(library[0].id, "orbit-v10");
  assert.equal(projectLink(library[0]), "/project/orbit/latest");
  assert.equal(projectLink(rows[0]), "/project/orbit-v2");
  assert.equal(inferIteration({ ...rows[0], canDelete: false }), undefined);
  assert.equal(inferIteration({ ...rows[0], displayName: "Orbit V4" }), undefined);
  assert.deepEqual(projectSeries([...rows, { ...rows[0], id: "another" }]), []);
  assert.deepEqual(projectSeries([...rows, { ...rows[0], dir: "/other/orbit-v2" }]), []);
});

test("one coffee machine, Rust-compatible source revisions, one curated dossier, per-build pins", async t => {
  const { root, sample, start } = await sandbox(t);
  const { request, brain, close, port } = await start();
  const page = "samples/projects/" + espresso;
  brain.upsertPage({ id: page, type: "project", scope: "samples", title: "Coffee machine",
    compiledTruth: "Preserve the seal.", confidence: "verified", appendTimeline: "Prototype accepted." });
  const first = await request("portable/" + espresso);
  const installed = execFileSync(process.env.BLUEDRAFT_BIN || "bluedraft", ["--version"], { encoding: "utf8" }).trim().split(" ")[1];
  assert.equal((await request("portable")).engine, installed);
  assert.equal(first.engine, installed);
  const original = await readFile(join(sample, first.root), "utf8");
  const body = { package: first, iterationOf: espresso, baseRevision: first.revision, save: true };
  const noChange = await request("portable", body);
  assert.equal(noChange.unchanged, true);
  const edits = { [first.root]: original.replace("W = 240.0", "W = 246.0"), "knowledge/proportions.md": "Wider case" };
  const preview = await request("portable", { package: first, edits });
  assert.equal((await request("catalog")).series.length, 0);
  await request("portable", { ...body, baseRevision: "0".repeat(64), edits }, 400);
  const { saved, result } = await request("portable", { ...body, package: preview.package, label: "Wider" });
  assert.equal(saved.warning, undefined);
  assert.equal(preview.package.engine, installed);
  assert.equal(result.report.engine, installed);
  assert.equal(saved.iteration.parentId, espresso);
  assert.equal(saved.iteration.number, 2);
  assert.equal(saved.iteration.parentRevision, first.revision);
  assert.equal(saved.iteration.sourceRevision, result.report.revision);
  assert.notEqual(first.revision, result.report.revision);
  const retry = await request("portable", { ...body, package: preview.package });
  assert.equal(retry.saved.id, saved.id);
  assert.equal(await readFile(join(sample, first.root), "utf8"), original);
  assert.equal((await request("portable/" + saved.id)).revision, result.report.revision);
  for (const digest of [first.revision, result.report.revision]) {
    const file = join(dirname(saved.dir), digest + ".bdproject");
    const metadata = JSON.parse(execFileSync(process.env.BLUEDRAFT_BIN || "bluedraft", ["project", "inspect", file]));
    assert.equal(metadata.revision, digest);
  }
  assert.deepEqual(await readdir(join(root, "projects")), ["history"]);
  const catalog = await request("catalog");
  assert.equal(catalog.projects.length, 1);
  assert.equal(catalog.projects[0].id, saved.id);
  assert.equal(catalog.projects[0].projectId, espresso);
  assert.deepEqual(catalog.series[0].iterations.map(i => i.number), [2, 1]);
  await request("reviews/" + saved.id, { part: "seal", note: "Check clearance" });
  const { stdout } = await promisify(execFile)(process.execPath, [
    "bin/bluedraft-companion.mjs", "iterate", espresso, "--port", String(port), "--label", "Finish",
  ]);
  const third = JSON.parse(stdout);
  assert.equal(third.iteration.parentId, saved.id);
  assert.equal(third.iteration.number, 3);
  assert.equal(third.iteration.sourceRevision, result.report.revision);
  assert.equal((await request("reviews/" + third.id)).length, 0);
  assert.equal((await request("reviews/" + saved.id)).length, 1);
  const standalone = discoverProjects([third.dir], brain)[0];
  assert.equal(brain.projectPageId(standalone), page);
  const dossier = brain.getPage(page);
  assert.equal(dossier.compiledTruth, "Preserve the seal.");
  assert.equal(dossier.confidence, "verified");
  assert.match(dossier.timeline, /Prototype accepted/);
  assert.match(dossier.timeline, /V2.*Wider/);
  assert.equal(dossier.timeline.match(/ITERATION \| V2\b/g)?.length, 1);
  assert.match(dossier.timeline, /V3.*Finish/);
  await close();
  const restarted = await start();
  assert.deepEqual((await restarted.request("catalog")).series[0].iterations.map(i => i.number), [3, 2, 1]);
  assert.deepEqual([...new Set(restarted.getProjects().map(p => p.brainPageId))], [page]);
});

test("live build updates reuse the tagged dossier, never the archived original or an unrelated workspace", async t => {
  const { live, start } = await sandbox(t);
  for (const n of [2, 3, 4]) {
    const dir = join(live, "orbiter-v" + n);
    writeLiveStageFile(dir, { name: "Study", iteration: { projectId: "orbiter", title: "Orbiter", number: n } });
    writeLiveStageFile(dir, { phase: "finish", status: "done", message: "Ready" });
    await writeFile(join(dir, "bluedraft.meta.json"), JSON.stringify({ taxonomy: ["film", "intro"] }));
  }
  writeLiveStageFile(join(live, "orbiter"), { name: "Original" });
  const { brain, request, refreshProjects, getProjects } = await start();
  brain.setClassification(join(live, "orbiter"), { archived: true });
  const page = "film/projects/orbiter-structure";
  for (const scope of ["film", "another"])
    brain.upsertPage({ id: scope + "/projects/orbiter-structure", type: "project", scope,
      title: "Orbiter", taxonomy: ["intro", "orbiter"], compiledTruth: "Keep the hull." });
  refreshProjects();
  const fourth = getProjects().find(p => p.id === "orbiter-v4");
  assert.equal(fourth.brainPageId, page);
  const saved = await request("projects/orbiter-v4/iterations", { label: "Surface finish" }, 201);
  assert.equal(saved.iteration.number, 5);
  assert.equal(saved.warning, undefined);
  const catalog = await request("catalog");
  assert.equal(catalog.projects.filter(p => p.projectId === "orbiter" && !p.archived).length, 1);
  assert.deepEqual(catalog.series[0].iterations.map(i => i.number), [5, 4, 3, 2]);
  assert.equal(catalog.projects.find(p => p.id === "orbiter").archived, true);
  assert.match(brain.getPage(page).timeline, /V5.*Surface finish/);
  assert.doesNotMatch(brain.getPage("another/projects/orbiter-structure").timeline, /V5/);
});

test("new portable designs keep attachments and nested edits, even when two designs have the same name", async t => {
  const { start } = await sandbox(t);
  const { request, getProjects } = await start();
  const pkg = JSON.parse(await readFile(new URL("../packages/project-ui/loft.bdproject", import.meta.url)));
  const data = { package: pkg, name: "My room", save: true, newProject: true };
  const first = await request("portable", data, 201);
  const second = await request("portable", data, 201);
  assert.notEqual(first.saved.id, second.saved.id);
  assert.equal(first.saved.iteration.number, 1);
  assert.equal(first.saved.warning, undefined);
  const parent = await request("portable/" + first.saved.id);
  assert.equal(parent.revision, pkg.revision);
  const before = Buffer.from(pkg.files.find(f => f.path === "bolt.bp.toml").data, "base64").toString();
  const edited = await request("portable", {
    ...data, iterationOf: first.saved.id, baseRevision: pkg.revision,
    edits: { "bolt.bp.toml": before.replace("W=3.0", "W=4.0") },
  });
  assert.equal(edited.saved.iteration.number, 2);
  assert.equal(edited.saved.iteration.parentId, first.saved.id);
  assert.equal(edited.saved.iteration.projectId, first.saved.id);
  assert.equal((await request("portable/" + edited.saved.id)).revision, edited.package.revision);
  assert.equal((await request("portable/" + first.saved.id)).revision, first.package.revision);
  const cat = await request("catalog");
  assert.equal(cat.projects.filter(p=>p.workspace==="local").length, 2);
  assert.equal(cat.series[0].iterations.length, 2);
  const pages = getProjects().filter(p=>p.workspace==="local").map(p=>p.brainPageId);
  assert.equal(new Set(pages).size, 2);
});

test("a renamed blueprint continues the folder's legacy Brain page through the CLI and server", async t => {
  const { live, start } = await sandbox(t);
  const dir = join(live, "camera");
  writeLiveStageFile(dir, { name: "Field Camera M35" });
  const { brain, request, refreshProjects, getLibrary, getProjects } = await start();
  const page = "camera/projects/field-camera-m35";
  brain.upsertPage({ id: page, type: "project", scope: "camera", title: "M35",
    compiledTruth: "Keep the opening.", confidence: "verified" });
  refreshProjects();
  const saved = await request("projects/camera/iterations", { label: "Focus" }, 201);
  writeLiveStageFile(saved.dir, { name: "New focus ring" });
  refreshProjects();
  assert.equal(getLibrary().length, 2);
  const updated = getProjects().find(p => p.id === saved.id);
  assert.equal(updated.brainPageId, page);
  assert.equal(brain.projectPageId(discoverProjects([saved.dir], brain)[0]), page);
  assert.equal(brain.getPage(page).compiledTruth, "Keep the opening.");
  assert.match(brain.getPage(page).timeline, /V2.*Focus/);
});

test("a managed import reopens its evidence without adopting the sender's local discovery scope", async t => {
  const { sample, start } = await sandbox(t);
  const root = join(sample, "espresso_machine.bp.toml");
  const objective = "exact_replica";
  await writeFile(root, (await readFile(root, "utf8")).replace("[meta]", '[meta]\nevidence = "evidence.json"'));
  await writeFile(join(sample, "reference-intent.json"), JSON.stringify({
    schema:"bluedraft.brief.v1", objective, spaceProject:"not-on-this-device", discover:true,
    references:[{file:"ref_hero.jpg", subject:"Machine", view:"unknown"}],
  }));
  await writeFile(join(sample, "evidence.json"), JSON.stringify({
    schema:"bluedraft.evidence.v1", objective, sources:[], claims:[],
  }));
  const { request } = await start();
  const source = await request("portable/" + espresso);
  const { saved } = await request("portable", {package:source, newProject:true, save:true}, 201);
  const review = await request("brain/brief", {assetId:saved.id});
  assert.equal(review.objective, objective);
  assert.equal(review.discover, false);
  assert.equal(review.references[0].view, "unknown");
  assert.equal(review.evidenceError, "");
  assert.equal(review.evidence.sha256, source.files.find(f => f.path === "evidence.json").sha256);
  assert.equal((await request("portable/" + saved.id)).revision, source.revision);
});

test("two Companions share new history immediately, even without an open event stream", async t => {
  const { start } = await sandbox(t);
  const writer = await start(), reader = await start();
  assert.equal((await reader.request("catalog")).series.length, 0);
  const fork = (host, id, label, clean = false) =>
    host.request("projects/" + id + "/iterations", { label, clean }, 201);
  const second = await fork(writer, espresso, "Second");
  const library = await reader.request("catalog");
  assert.equal(library.projects.find(p => p.projectId === espresso)?.id, second.id);
  assert.equal((await reader.request("project/" + second.id)).id, second.id);
  const third = await fork(reader, second.id, "Third");
  assert.equal((await writer.request("project/" + third.id)).id, third.id);
  assert.deepEqual((await writer.request("catalog")).series[0].iterations.map(p => p.number), [3, 2, 1]);
  assert.equal((await writer.request("project/" + second.id)).id, second.id);
  const fourth = await fork(writer, third.id, "Fourth", true);
  assert.equal((await reader.request("projects")).find(p => p.projectId === espresso)?.id, fourth.id);
});

test("an open version picker learns of a sibling without reloading the pinned build", async t => {
  const { start } = await sandbox(t);
  const writer = await start(), reader = await start(true);
  const abort = new AbortController();
  try {
    const events = await fetch("http://127.0.0.1:" + reader.port + "/api/events?project=" + espresso,
      { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(6500)]) });
    const stream = events.body.pipeThrough(new TextDecoderStream()).getReader();
    const greeting = await stream.read();
    assert.match(greeting.value, /"type":"connected"/);
    const second = await writer.request("projects/" + espresso + "/iterations", { label: "Sibling" }, 201);
    let messages = "";
    while (!messages.includes('"type":"iterations_changed"')) {
      const next = await stream.read();
      assert.equal(next.done, false);
      messages += next.value;
    }
    assert.doesNotMatch(messages, /"type":"reload"/);
    assert.equal((await reader.request("catalog")).series[0].iterations[0].id, second.id);
  } finally { abort.abort(); }
});

test("an inferred sibling cannot take an archived version number or hide later iterations", async t => {
  const { live, start } = await sandbox(t);
  const base = join(live, "lamp");
  const name = "Work lamp";
  writeLiveStageFile(base, { name, iteration: { projectId: "lamp", title: name, number: 1 } });
  const server = await start();
  const fork = id => server.request("projects/" + id + "/iterations", { clean: true }, 201);
  const second = await fork("lamp");
  const third = await fork(second.id);
  const copy = join(live, "lamp-v2");
  writeLiveStageFile(copy, { name: name + " V2" });
  await writeFile(join(copy, "blueprint.json"), JSON.stringify({ name: name + " V2", parts: [] }));
  server.refreshProjects();
  for (const label of [null, name + " V2"]) {
    await writeFile(join(copy, "bluedraft.meta.json"), JSON.stringify({displayName:label}));
    const catalog = await server.request("catalog?refresh=1");
    const group = catalog.series.find(g => g.projectId === "lamp");
    assert.deepEqual(group?.iterations.map(it=>it.id), [third.id, second.id, "lamp"]);
    assert.equal(catalog.projects.find(p=>p.id==="lamp-v2")?.projectId, "lamp-v2");
    assert.equal((await server.request("project/lamp-v2")).dir, copy);
  }
  // An explicit conflict still requires a decision. Never resolve it by name.
  await writeFile(join(copy, "iteration.json"), JSON.stringify({projectId:"lamp", number:2, title:name}));
  assert.equal((await server.request("catalog?refresh=1")).series.some(g=>g.projectId==="lamp"),false);
});
