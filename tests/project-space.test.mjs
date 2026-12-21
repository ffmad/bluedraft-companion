import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createStudioServer } from "../server/studio-server.mjs";
import { outputHint, projectSpace, spaceMetadata } from "../server/project-space.mjs";
import {
  buildSpace,
  emptySpace,
  elapsed,
  elapsedHuman,
  folders,
  progress,
  projectTree,
  resolveLink,
  status,
} from "../src/utils/projectSpace.ts";

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-space-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const make = (id, props = {}) => ({
  id,
  dir: "/live/" + id,
  name: id,
  assetKey: "key-" + id,
  buildRevision: "rev-" + id,
  workspace: "live",
  taxonomy: ["products", "cameras", "lenses"],
  summary: {},
  primaryGlbUrl: "/api/file/" + id + "/example.glb",
  ...props,
});
function context(t) {
  const dir = temp(t);
  const p = make("source"),
    q = make("other", { taxonomy: ["plants"] });
  const catalog = { projects: [p, q], iterations: [], workspaces: [] };
  const space = projectSpace(dir, () => catalog);
  return {
    p,
    q,
    catalog,
    space,
    dir,
    write: (cmd) => space.write({ revision: space.read().revision, ...cmd }),
    board: () => buildSpace(catalog.projects, catalog.iterations, [], space.read()),
  };
}

test("Generated work needs positive evidence. Authored folders and named studies stay visible", () => {
  const check = (files) => outputHint("/app/checks", files, false);
  assert.equal(check(["fan.glb"]), undefined);
  assert.equal(outputHint("/app/checks", ["gltf.json"], true), undefined);
  assert.equal(check(["browser.json", "bluedraft.meta.json"]), undefined);
  const hint = check(["browser.json", "gltf.json"]);
  const comparison = outputHint("/app/analysis", ["report.json", "plan.json"], false, null, () => ({
    trials: [{ drawn_triangles: 150 }],
    renderer: "test",
    selected: 0,
  }));
  assert.equal(comparison.benchmark.targetPassed, null);
  assert.equal(outputHint("/app/analysis/v0", ["model.glb"], false, comparison).outputReason, "Optimization trial");
  assert.equal(outputHint("/app/v0", ["model.glb"], false), undefined);
  const models = [
    {},
    { pinned: true },
    { published: true },
    { openPins: 1 },
    { notes: "review" },
    { pipeline: { active: true } },
    { study: true },
    { iteration: { number: 3 } },
    { archived: true },
  ].map((p, i) => make(String(i), { ...hint, ...p }));
  const board = buildSpace(models, models, [], emptySpace());
  assert.deepEqual(
    board.experiments.map((a) => a.build.id),
    ["0"],
  );
  assert.equal(board.main.length, 7);
  assert.equal(board.archive.length, 1);
  assert.equal(projectTree(board)[0].totalCount, 7);
  assert.equal(board.groups[0].running, 1);
});

test("Only generated IDs can change state. A failed bulk edit is atomic and restore survives a restart", (t) => {
  const { p, q, write, space, dir, catalog, board } = context(t);
  q.pinned = true;
  assert.throws(() => write({ action: "file", assets: [p.assetKey, q.assetKey], experiment: true }), /pinned/);
  assert.throws(() => write({ action: "file", assets: [p.assetKey, "/tmp/other"], experiment: true }), /available/);
  assert.throws(() => write({ action: "edit", project: "__proto__", name: "invalid" }), /available/);
  assert.deepEqual(space.read(), emptySpace());
  write({ action: "file", assets: [p.assetKey], experiment: true });
  assert.equal(board().main.length, 1);
  p.pipeline = { active: true };
  assert.equal(board().main.length, 2);
  p.pipeline.active = false;
  write({ action: "file", assets: [p.assetKey], experiment: false });
  assert.equal(projectSpace(dir, () => catalog).read().filing[p.assetKey].experiment, false);
  assert.throws(
    () => write({ revision: 0, action: "create", name: "stale" }),
    (e) => e.status === 409,
  );
  assert.equal(space.read().revision, 2);
});

test("Project-specific memory, categories, assignments and decisions stay scoped to a project", (t) => {
  const { p, space, write, board } = context(t);
  const { created: id } = write({ action: "create", name: "Test studio" });
  write({ action: "file", project: id, assets: [p.assetKey], category: "Hero / Interior" });
  write({ action: "edit", project: id, owner: "Agent", budget: "90 s", instructions: "Keep edges crisp." });
  write({ action: "assign", project: id, asset: p.assetKey, task: "Finish", owner: "Agent" });
  assert.throws(() => write({ action: "file", assets: [p.assetKey], experiment: true }), /assignment/);
  write({
    action: "review",
    asset: p.assetKey,
    revisionId: p.buildRevision,
    verdict: "changes",
    actor: "A",
    note: "Check the edges",
  });
  const brief = space.brief(id);
  assert.equal(brief.assets[0].assignment.task, "Finish");
  assert.equal(brief.assets[0].review.note, "Check the edges");
  assert.equal(brief.assets[0].category, "Hero/Interior");
  assert.equal(brief.instructions, "Keep edges crisp.");
  assert(!JSON.stringify(space.brief("local-plants")).includes("edges"));
  const view = board();
  assert.equal(view.inbox[0].issue, "Changes requested");
  assert.deepEqual(
    folders(view.projects.get(id).assets).map((c) => c.key),
    ["Hero", "Hero/Interior"],
  );
  assert.equal(projectTree(view).find((g) => g.key === id).folders[0].folders[0].projects[0].workspace, "live");
  assert.equal(p.dir, "/live/source");
  assert.deepEqual(p.taxonomy, ["products", "cameras", "lenses"]);
});

test("Votes and dependency pins bind to a revision and never follow an overwrite silently", (t) => {
  const { p, catalog, board, space, write } = context(t);
  const ref = { asset: p.assetKey, revisionId: p.buildRevision };
  const vote = { action: "review", ...ref, actor: "Reviewer", verdict: "approved", note: "Accepted" };
  p.openPins = 2;
  assert.throws(() => write(vote), /open pins/);
  p.openPins = 0;
  write(vote);
  write({ action: "link", project: "local-plants", ...ref });
  const link = space.read().links[0];
  assert.equal(resolveLink(board(), link).status, "Up to date");
  assert.throws(() => write({ action: "file", assets: [p.assetKey], experiment: true }), /shared/);
  const newer = make("new", { assetKey: p.assetKey, series: { iterations: [{ id: "new" }, { id: "source" }] } });
  catalog.projects[0] = newer;
  catalog.iterations = [newer, p];
  assert.equal(resolveLink(board(), link).status, "Update available");
  assert.equal(resolveLink(board(), link).pinned.id, p.id);
  assert.equal(board().inbox[0].issue, "Compare versions");
  p.buildRevision = "replaced";
  assert.equal(resolveLink(board(), link).status, "Version unavailable");
  assert.throws(
    () => write(vote),
    (e) => e.status === 409,
  );
  newer.archived = true;
  assert.equal(resolveLink(board(), link).status, "Source unavailable");
});

test("No inferred progress percentage or fabricated completion. Activity considers older running versions too", () => {
  const p = make("old", {
    pipeline: { active: true, updatedAt: "2026-01-04T08:00:00Z", startedAt: "2026-01-04T07:59:57Z" },
  });
  const current = make("new", { series: { iterations: [{ id: "new" }, { id: "old" }] } });
  const b = buildSpace([current], [current, p], [], emptySpace());
  assert.equal(b.runs[0].build.id, p.id);
  assert.equal(b.groups[0].running, 1);
  assert.equal(progress(p).fraction, null);
  const now = Date.parse("2026-01-04T08:04:00Z");
  assert.equal(status(p, now), "No heartbeat");
  assert.equal(elapsed(p, now), "00:03");
  assert.equal(elapsedHuman(p, now), "3s");
  assert.equal(elapsedHuman(make("d1", { pipeline: { totalDurationSec: 555 } }), now), "9m 15s");
  assert.equal(elapsedHuman(make("d2", { pipeline: { totalDurationSec: 180 } }), now), "3m");
  assert.equal(elapsedHuman(make("d3", { pipeline: { totalDurationSec: 3900 } }), now), "1h 5m");
  p.pipeline.progress = { done: 3, total: 4, unit: "frames" };
  assert.equal(progress(p).fraction, 0.75);
  assert.equal(progress(p).label, "3 / 4 frames");
  assert.equal(b.runs.length, 1);

  const staged = make("live-staged", {
    pipeline: {
      active: true,
      currentStage: 1,
      stages: [
        { id: 1, key: "concept", label: "Concept & Trace", state: "running" },
        { id: 2, key: "blueprint", label: "Blueprint", state: "pending" },
        { id: 3, key: "geometry", label: "Geometry", state: "pending" },
        { id: 4, key: "look_motion", label: "Look & Motion", state: "pending" },
        { id: 5, key: "verify", label: "Verify & Renders", state: "pending" },
      ],
    },
  });
  assert.equal(progress(staged).label, "Stage 1 / 5");
  assert.equal(progress(staged).fraction, 0);
});

test("Identity survives slug collisions but the build changes with the model", () => {
  const a = make("v0");
  assert.equal(spaceMetadata(a).assetKey, spaceMetadata({ ...a, id: "v0-3" }).assetKey);
  assert.notEqual(spaceMetadata(a).buildRevision, spaceMetadata({ ...a, primaryGlbMtimeMs: 123456 }).buildRevision);
  assert.notEqual(spaceMetadata(a).assetKey, spaceMetadata({ ...a, dir: "/else/v0" }).assetKey);
});

test("Local HTTP project actions, stale edits, persistence and access to source files", async (t) => {
  const tmp = temp(t),
    root = path.join(tmp, "root"),
    checks = path.join(root, "checks");
  fs.mkdirSync(checks, { recursive: true });
  fs.writeFileSync(path.join(checks, "browser.json"), "{}");
  fs.writeFileSync(path.join(checks, "trial.glb"), "test-data");
  const { server } = createStudioServer({
    roots: [{ dir: root, workspace: "test" }],
    brainDir: path.join(tmp, "brain"),
    liveDir: root,
    projectsDir: path.join(tmp, "projects"),
    watch: false,
    seedBrain: false,
    includeRegisteredWorkspaces: false,
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const api = "http://127.0.0.1:" + server.address().port + "/api/";
  const req = async (route, body, code = 200) => {
    const response = await fetch(
      api + route,
      body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
    assert.equal(response.status, code);
    return response.json();
  };
  const original = (await req("catalog")).projects[0];
  assert.equal(original.outputReason, "Verification output");
  const endpoint = "project-space";
  const state = await req(endpoint);
  const cmd = { action: "file", revision: state.revision, assets: [original.assetKey], experiment: false };
  await req(endpoint, cmd);
  await req(endpoint, cmd, 409);
  assert.equal((await req(endpoint + "?brief=ws-test")).assets[0].id, original.id);
  assert.equal(fs.readFileSync(path.join(checks, "trial.glb"), "utf8"), "test-data");
  assert.deepEqual(fs.readdirSync(root), ["checks"]);
  const opts = { spaceProject: "ws-test", name: "New asset", taxonomy: ["Outdoor", "Research"] };
  await req("projects/create", { ...opts, spaceProject: "unknown" }, 400);
  assert.deepEqual(fs.readdirSync(root), ["checks"]);
  const { project, agentPrompt } = await req("projects/create", opts);
  assert.equal(project.pipeline.active, false);
  assert.equal(project.pipeline.status, "queued");
  assert(agentPrompt.includes("brain_project_brief"));
  const fresh = await req(endpoint + "?brief=ws-test");
  assert.equal(fresh.assets.find((a) => a.id === project.id).category, "Outdoor/Research");
});

test("Brain members, active revisions and dependencies stay within workspace even on a mixed project",t=>{
  const {p,q,catalog,space,write}=context(t);
  write({action:"link",project:"local-plants",asset:p.assetKey,revisionId:p.buildRevision});
  assert.deepEqual(space.brief("local-plants","live").dependencies.map(p=>p.id),["source"]);
  p.workspace="foreign";
  assert.throws(()=>space.brief("local-plants","foreign"),{status:404});
  assert.deepEqual(space.brief("local-plants","live").dependencies,[]);
  assert.deepEqual(space.brief("local-plants","live").assets[0].versions,[q.id]);
  write({action:"file",project:"local-plants",assets:[p.assetKey]});
  assert.deepEqual(space.brief("local-plants","foreign").assets.map(a=>a.id),["source"]);
  assert.deepEqual(space.brief("local-plants","live").assets.map(a=>a.id),["other"]);
  catalog.workspaces=[{slug:"internal",name:"Team"}];
  assert.throws(()=>space.brief("ws-internal","live"),{status:404});
});


test("Home distinguishes saved briefs, live work and native clay approval from unrelated pauses",async()=>{
  const {nextBuildStep}=await import("../src/utils/projectSpace.ts");
  const p={pipeline:{currentStage:1,status:"queued"}};
  assert.equal(status(p,0),"Brief saved");
  assert.equal(nextBuildStep(p),"Review & build");
  p.pipeline={currentStage:3,status:"paused"};
  assert.equal(nextBuildStep(p),"");
  p.pipeline.producer="companion-build";
  assert.equal(nextBuildStep(p),"Review clay");
  p.pipeline.active=true;
  assert.equal(nextBuildStep(p),"Watch build");
});
