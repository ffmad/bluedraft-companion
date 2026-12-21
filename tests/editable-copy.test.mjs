import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";


const HELPERS_DIR=process.env.BD_HELPERS_DIR;
const FIXTURES_DIR=process.env.BD_FIXTURES_DIR;
const fixtures={skip:!(HELPERS_DIR&&FIXTURES_DIR)&&"Use the Mac helper and cross-profile fixtures"};
function executable(name) {
  if(HELPERS_DIR)return path.join(HELPERS_DIR,name);
  return process.env.PATH.split(path.delimiter).map(p=>path.join(p,name)).find(fs.existsSync);
}
const BLUEDRAFT_BIN=executable("bluedraft"),SCULTA_BIN=executable("sculta"),MATERIAL_BIN=executable("bluedraft-material");
if(HELPERS_DIR)process.env.PATH=HELPERS_DIR+path.delimiter+process.env.PATH;
if(BLUEDRAFT_BIN)process.env.BLUEDRAFT_BIN=BLUEDRAFT_BIN;
const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

function snapshotTreeHashes(rootDir) {
  const out = {};
  function walk(cur, rel = "") {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(cur, entry.name);
      const key = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, key);
      else if (entry.isFile()) out[key] = sha256(fs.readFileSync(full));
      else if (entry.isSymbolicLink()) out[key] = "symlink:" + fs.readlinkSync(full);
    }
  }
  walk(rootDir);
  return out;
}

const mod = rel => import("../"+rel);
const editableCopy = await mod("server/editable-copy.mjs");
const iterations = await mod("server/iterations.mjs");
const portableFinish = await mod("server/portable-finish.mjs");
const buildInput = await mod("server/build-input.mjs");
const buildSessionMod = await mod("server/build-session.mjs");
const studioServer = await mod("server/studio-server.mjs");
const projectLookMod = await mod("server/project-look.mjs");
const agentMaterials = await mod("server/agent-materials.mjs");
const projectRunner = (await mod("server/project-runner.cjs")).default;

const {
  inspectEditableCopy,
  createEditableCopy,
  vetScultaSource,
  vetExtraToml,
  vetBakeConfig,
  vetStudioModel,
} = editableCopy;

const tempDirs=[];
function makeTempDir(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

test.after(() => {
  for (const d of tempDirs) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

// Export a real Studio fixture using Companion's exact portable finish flow and import it as a managed project.
async function importFixtureAsManaged(fixtureSlug, { includeRefs = false, store }) {
  const fixtureDir = path.join(FIXTURES_DIR, fixtureSlug);
  const discovered = studioServer.discoverProjects([{ dir: FIXTURES_DIR, workspace: "live" }]);
  const srcProject = discovered.find((p) => path.resolve(p.dir) === path.resolve(fixtureDir));
  assert.ok(srcProject, `Fixture ${fixtureSlug} must be discovered`);

  const basePkg = await iterations.packSource(srcProject);
  const finishPkg = portableFinish.exportFinish(srcProject, basePkg, basePkg.revision, includeRefs);
  const preview = portableFinish.embeddedFinish(finishPkg);
  assert.ok(preview, `Fixture ${fixtureSlug} should embed finish preview`);

  const result = await projectRunner.render(finishPkg, {});
  result.finishPath = preview.path;

  const id = `${fixtureSlug.slice(0, 32)}-${crypto.randomBytes(6).toString("hex")}`;
  const anchor = {
    id,
    dir: path.join(store, "library", id, "v1"),
    managed: true,
    displayName: srcProject.displayName || srcProject.name,
    workspace: "local",
    taxonomy: ["design"],
  };
  const dir = iterations.createIteration({
    projects: [],
    source: anchor,
    store,
    pkg: finishPkg,
    result,
    initial: true,
  });

  const managedProject = {
    id,
    dir,
    managed: true,
    archived: false,
    tomlFile: "root.bp.toml",
    displayName: anchor.displayName,
    name: anchor.displayName,
    iteration: JSON.parse(fs.readFileSync(path.join(dir, "iteration.json"), "utf8")),
  };
  return { managedProject, finishPkg, libraryParent: path.dirname(dir) };
}

// Build a synthetic managed archive from a map of `{ path: Buffer | string }` for adversarial tests.
function writeSyntheticManaged(store, filesObj, { root = "root.bp.toml", extraDirHook } = {}) {
  const entries = Object.entries(filesObj)
    .map(([rel, content]) => {
      const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
      return { path: rel, sha256: sha256(buf), data: buf.toString("base64") };
    })
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  const rev = projectRunner.revision(root, entries);
  const pkg = projectRunner.validate({
    format: "bluedraft.project",
    version: 1,
    engine: projectRunner.cliVersion(BLUEDRAFT_BIN),
    minEngine: "0.10.0",
    root,
    revision: rev,
    files: entries,
  });

  const id = `synth-${crypto.randomBytes(6).toString("hex")}`;
  const parent = path.join(store, "library", id);
  const v1 = path.join(parent, "v1");
  fs.mkdirSync(v1, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(parent, `${rev}.bdproject`), JSON.stringify(pkg), { mode: 0o600 });
  for (const [rel, content] of Object.entries(filesObj)) {
    if (!rel.endsWith(".bp.toml")) continue;
    const dest = path.join(v1, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content, { mode: 0o600 });
  }
  const iteration = {
    projectId: id,
    number: 1,
    anchorId: id,
    title: "Synthetic Test",
    sourceRevision: rev,
    root,
    layoutOnly: true,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(v1, "iteration.json"), JSON.stringify(iteration, null, 2));
  if (extraDirHook) extraDirHook({ parent, v1, rev, pkg });

  return {
    managedProject: {
      id,
      dir: v1,
      managed: true,
      archived: false,
      tomlFile: root,
      displayName: "Synthetic Test",
      name: "Synthetic Test",
      iteration,
    },
    pkg,
    parent,
  };
}

const VALID_MINIMAL_TOML = `[meta]
name = "Minimal Block"
category = "design"
units = "mm"
[envelope]
width = "40 * S"
height = "40 * S"
depth = "40 * S"
[vars]
S = 1
[build]
root_sculta = "root.sculta"
bake_config = "bake_config.json"
[[parts]]
id = "body"
label = "body"
layer = "body"
role = "structure"
shape = "box"
material_class = "matte_polymer"
mesh_patterns = ["body"]
pos = ["0 * S","20 * S","0 * S"]
size = ["40 * S","40 * S","40 * S"]
`;

const VALID_MINIMAL_SCULTA = `units("mm")
body = box(40, 40, 40) | move(0, 0, 20) | smooth(36) | unwrap(angle=45, margin=0.01) | mat("body", color=(0.5, 0.5, 0.5), roughness=0.5)
# Companion measured scale
_bd_scale = 1 # @bluedraft S
body = body | scale(_bd_scale,_bd_scale,_bd_scale)
`;

const VALID_MINIMAL_MODEL = JSON.stringify({ parts: { body: { material_class: "matte_polymer" } } }, null, 2);
const VALID_MINIMAL_BAKE = JSON.stringify({ preset: "industrial_clean", resolution: 1024, part_styles: { body: { finish: "soft_touch" } } }, null, 2);

function minimalStudioFiles(overrides = {}) {
  return {
    "root.bp.toml": VALID_MINIMAL_TOML,
    "root.sculta": VALID_MINIMAL_SCULTA,
    "studio.model.json": VALID_MINIMAL_MODEL,
    "bake_config.json": VALID_MINIMAL_BAKE,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. REAL STUDIO FIXTURES: HAPPY-PATH DETACHED REOPEN + STRICT NATIVE REBUILD
// ---------------------------------------------------------------------------

test("T01: Metronome (joints + sequences + vector art + 2 procedural plates + look) reopens cleanly and passes strict native bluedraft build", fixtures, async () => {
  const work = makeTempDir("bd-reopen-t01-");
  const store = path.join(work, "store");
  const liveDir = path.join(work, "live");

  const { managedProject, libraryParent } = await importFixtureAsManaged(
    "create-a-beautiful-working-tabletop-metronome",
    { includeRefs: false, store }
  );
  const beforeManaged = snapshotTreeHashes(libraryParent);

  // Inspect must be synchronous, eligible, and write nothing.
  const info = inspectEditableCopy(managedProject, { store });
  assert.equal(info.eligible, true, `Expected eligible, got: ${info.reason}`);
  assert.equal(info.kind, "studio_measured");
  assert.equal(info.summary.partsDeclared, 19);
  assert.equal(info.summary.jointsCount, 3);
  assert.equal(info.summary.sequencesCount, 1);
  assert.equal(info.summary.artMaps, 1);
  assert.equal(info.summary.proceduralPlates, 2);
  assert.equal(info.summary.photoDecals, 0);
  assert.equal(info.summary.hasLook, true);
  assert.equal(fs.existsSync(liveDir), false, "inspectEditableCopy must not create liveDir");
  assert.deepEqual(snapshotTreeHashes(libraryParent), beforeManaged, "inspectEditableCopy must not mutate managed dir");

  // Spy on tool invocations during explicit consented reopen
  const calls = [];
  const spyRunner = async (file, args, cwd, signal, input, timeout, env) => {
    calls.push({ bin: path.basename(file), args, cwd, env });
    return buildInput.runTool(file, args, cwd, signal, input, timeout, env);
  };

  const created = await createEditableCopy({
    project: managedProject,
    liveDir,
    store,
    consent: true,
    expectedRevision: info.revision,
    scultaBin: SCULTA_BIN,
    materialBin: MATERIAL_BIN,
    toolRunner: spyRunner,
  });

  // Verify strict sandboxing on every subprocess spawned
  assert.equal(calls.length, 3, "Expected 1 sculta measure + 2 procedural material plate runs");
  const scultaCall = calls.find((c) => c.bin === "sculta");
  assert.ok(scultaCall, "sculta must run during consented measure");
  assert.ok(scultaCall.args.includes("--no-fs"), "sculta MUST run with --no-fs");
  assert.ok(scultaCall.args.includes("--strict"), "sculta MUST run with --strict");
  assert.equal(scultaCall.env.PATH, "/usr/bin:/bin", "sculta must run with stripped PATH");
  assert.equal(scultaCall.cwd.startsWith(liveDir), false, "sculta scratch dir must stay outside liveDir");
  assert.equal(calls.some((c) => c.bin === "bluedraft" || c.bin === "bluedraft-baker" || c.bin === "jolteon"), false);

  // Verify detached copy invariants
  assert.equal(created.detached, true);
  assert.equal(created.managed, false);
  assert.equal(created.runnerStarted, false);
  assert.equal(created.shared, false);
  assert.notEqual(created.id, managedProject.id);
  assert.equal(path.dirname(created.dir), fs.realpathSync(liveDir));
  assert.equal(created.regenerated.solidsCount, 19);
  assert.deepEqual(created.regenerated.art, ["decals/tempo_scale.png"]);
  assert.equal(created.regenerated.proceduralPlates.length, 2);
  assert.equal(created.regenerated.look, true);
  assert.equal(fs.existsSync(path.join(created.dir, "iteration.json")), false);
  assert.equal(fs.existsSync(path.join(created.dir, "finish-preview.glb")), false);
  assert.equal(fs.existsSync(path.join(created.dir, "live_stage.json")), false);
  assert.equal(fs.existsSync(path.join(created.dir, "build-report.json")), false);
  assert.equal(fs.existsSync(path.join(created.dir, "decals", "tempo_scale.png")), true);
  assert.equal(fs.existsSync(path.join(created.dir, "materials", "honey_oak", "albedo.png")), true);
  assert.equal(fs.existsSync(path.join(created.dir, "materials", "old_brass", "orm.png")), true);

  // Verify original managed project & archive remain byte-for-byte immutable
  assert.deepEqual(snapshotTreeHashes(libraryParent), beforeManaged);

  // Verify Companion discovery + build-session sees the detached copy as local & buildable (not managed!)
  const liveProjects = studioServer.discoverProjects([{ dir: liveDir, workspace: "live" }], null, liveDir);
  const found = liveProjects.find((p) => p.id === created.id);
  assert.ok(found, "Detached copy must be discovered under liveDir");
  assert.equal(Boolean(found.managed), false);
  assert.equal(found.canDelete, true);
  const sessions = buildSessionMod.createBuildSessions({
    bin: BLUEDRAFT_BIN,
    agent: "",
    find: (id) => (id === managedProject.id ? managedProject : liveProjects.find((p) => p.id === id)),
    iterate: () => {},
    writeStage: () => {},
    refresh: () => {},
    liveDir,
    store,
  });
  const managedSessionInfo = await sessions.request(managedProject.id, true);
  assert.equal(managedSessionInfo.available, false, "Managed original MUST remain unavailable for direct local builds");
  const sessionInfo = await sessions.request(found.id, true);
  assert.equal(sessionInfo.available, true, "Detached copy must be available for local Build/Iterate");
  await sessions.close();

  // Verify real strict native build (`bluedraft build --native-only --strict --json`) succeeds end-to-end!
  const buildStdout = execFileSync(
    BLUEDRAFT_BIN,
    ["build", "root.bp.toml", "--native-only", "--strict", "--json"],
    { cwd: created.dir, encoding: "utf8", timeout: 120_000 }
  );
  const buildReport = JSON.parse(buildStdout);
  assert.equal(buildReport.passed, true, `Strict native build must pass: ${buildStdout.slice(0, 500)}`);
  assert.ok(buildReport.final_glb && fs.existsSync(path.join(created.dir, buildReport.final_glb)));

  // Editing detached copy leaves managed original completely untouched
  fs.appendFileSync(path.join(created.dir, "root.bp.toml"), "\n# detached local edit\n");
  assert.deepEqual(snapshotTreeHashes(libraryParent), beforeManaged);
});

test("T02: Desk Lamp preserves managed overlays (edited [vars] S, knowledge note, Look overlay), rejects stale revision, and passes strict geometry build", fixtures, async () => {
  const work = makeTempDir("bd-reopen-t02-");
  const store = path.join(work, "store");
  const liveDir = path.join(work, "live");

  const { managedProject, libraryParent } = await importFixtureAsManaged(
    "make-an-elegant-adjustable-desk-lamp",
    { includeRefs: false, store }
  );
  const initialInfo = inspectEditableCopy(managedProject, { store });
  assert.equal(initialInfo.eligible, true);
  assert.equal(initialInfo.summary.jointsCount, 1);
  assert.equal(initialInfo.summary.sequencesCount, 1);

  // Simulate user editing managed v1 overlay (scale S=1.15, knowledge note, and Look overlay)
  const v1TomlPath = path.join(managedProject.dir, "root.bp.toml");
  fs.writeFileSync(v1TomlPath, fs.readFileSync(v1TomlPath, "utf8").replace(/^S = 1$/m, "S = 1.15"));
  fs.mkdirSync(path.join(managedProject.dir, "knowledge"), { recursive: true });
  fs.writeFileSync(path.join(managedProject.dir, "knowledge", "finish_notes.md"), "# Finish Notes\nKeep brass warm.\n");
  const curLook = projectLookMod.readLook(managedProject, store);
  const nextLook = { version: 1, enabled: true, gains: { ...(curLook.look?.gains || {}), metal: 0.72 } };
  projectLookMod.saveLook(managedProject, store, { revision: curLook.lookRevision, look: nextLook });

  const afterOverlay = snapshotTreeHashes(libraryParent);
  const updatedInfo = inspectEditableCopy(managedProject, { store });
  assert.equal(updatedInfo.eligible, true);
  assert.notEqual(updatedInfo.revision, initialInfo.revision, "Revision must change when overlay changes");
  assert.equal(updatedInfo.summary.preservedScale, 1.15);
  assert.equal(updatedInfo.summary.knowledgeCount, 1);
  assert.equal(updatedInfo.summary.hasLook, true);

  // Stale expectedRevision must fail closed (TOCTOU guard)
  await assert.rejects(
    () =>
      createEditableCopy({
        project: managedProject,
        liveDir,
        store,
        consent: true,
        expectedRevision: initialInfo.revision,
        scultaBin: SCULTA_BIN,
      }),
    (err) => err.code === "revision_mismatch" && err.status === 409
  );

  // Consented reopen with current revision succeeds
  const created = await createEditableCopy({
    project: managedProject,
    liveDir,
    store,
    consent: true,
    expectedRevision: updatedInfo.revision,
    name: "Brass Desk Lamp Custom",
    scultaBin: SCULTA_BIN,
  });

  assert.equal(created.displayName, "Brass Desk Lamp Custom");
  assert.deepEqual(created.regenerated.knowledge, ["knowledge/finish_notes.md"]);
  assert.equal(created.regenerated.look, true);
  assert.match(fs.readFileSync(path.join(created.dir, "root.bp.toml"), "utf8"), /^S = 1\.15$/m);
  assert.match(fs.readFileSync(path.join(created.dir, "root.sculta"), "utf8"), /^_bd_scale = 1\.15 # @bluedraft S$/m);
  assert.equal(JSON.parse(fs.readFileSync(path.join(created.dir, "look.bdlook.json"), "utf8")).gains.metal, 0.72);
  assert.deepEqual(snapshotTreeHashes(libraryParent), afterOverlay);

  // Real strict native build (skip-bake for speed, full solve + sculta + verify_geo + joint sweep)
  const buildStdout = execFileSync(
    BLUEDRAFT_BIN,
    ["build", "root.bp.toml", "--native-only", "--strict", "--skip-bake", "--json"],
    { cwd: created.dir, encoding: "utf8", timeout: 120_000 }
  );
  assert.equal(JSON.parse(buildStdout).passed, true);
});

test("T03: Matcha Atelier carries a stamp by default, re-croppable only with opt-in reference photos", fixtures, async () => {
  const work = makeTempDir("bd-reopen-t03-");
  const storeNoRefs = path.join(work, "store-no-refs");
  const storeWithRefs = path.join(work, "store-with-refs");
  const liveDir = path.join(work, "live");

  // 3a: Exported WITHOUT reference photos -> keep only the decoded print, without photos
  const noRefs = await importFixtureAsManaged("recreate-matcha-atelier-as-an-editable", {
    includeRefs: false,
    store: storeNoRefs,
  });
  const base=inspectEditableCopy(noRefs.managedProject,{store:storeNoRefs});
  assert.equal(base.eligible,true,base.reason);
  assert.equal(base.summary.stamps,1);
  const copy=await createEditableCopy({project:noRefs.managedProject,liveDir,store:storeNoRefs,
    consent:true,expectedRevision:base.revision,scultaBin:SCULTA_BIN,materialBin:MATERIAL_BIN});
  assert.equal(fs.existsSync(path.join(copy.dir,"refs")),false);
  const art=JSON.parse(fs.readFileSync(path.join(copy.dir,"studio.surfaces.json")));
  assert.equal(Object.values(art).filter(item=>item.stamp).length,1);
  const jobNoRefs={work:copy.dir,request:{photos:[]},generatedArt:[],turn:1,audit:[]};
  await agentMaterials.surfaces(jobNoRefs,{},new AbortController().signal);
  assert.equal(jobNoRefs.audit[0].updated,0);
  for(const [target,spec] of Object.entries(art)){
    if(!spec.stamp)continue;
    fs.appendFileSync(path.join(copy.dir,target),"altered");
    await assert.rejects(agentMaterials.surfaces(jobNoRefs,{},new AbortController().signal),/changed/);
  }

  // 3b: Exported WITH reference photos -> succeeds, regenerates 4 plates + photo decal, strips ref metadata, passes strict build!
  const withRefs = await importFixtureAsManaged("recreate-matcha-atelier-as-an-editable", {
    includeRefs: true,
    store: storeWithRefs,
  });
  const beforeManaged = snapshotTreeHashes(withRefs.libraryParent);
  const okInfo = inspectEditableCopy(withRefs.managedProject, { store: storeWithRefs });
  assert.equal(okInfo.eligible, true, `Expected eligible with refs, got: ${okInfo.reason}`);
  assert.equal(okInfo.summary.proceduralPlates, 4);
  assert.equal(okInfo.summary.photoDecals, 1);
  assert.equal(okInfo.summary.refsCount, 3);

  const created = await createEditableCopy({
    project: withRefs.managedProject,
    liveDir,
    store: storeWithRefs,
    consent: true,
    expectedRevision: okInfo.revision,
    scultaBin: SCULTA_BIN,
    materialBin: MATERIAL_BIN,
  });

  assert.equal(created.regenerated.proceduralPlates.length, 4);
  assert.deepEqual(created.regenerated.photoDecals, ["decals/cats.png"]);
  assert.equal(created.regenerated.refs.length, 3);
  assert.deepEqual(snapshotTreeHashes(withRefs.libraryParent), beforeManaged);

  // Verify regenerated studio.surfaces.json is 100% cache-consistent with agent-materials.mjs:surfaces()!
  const savedIntent = JSON.parse(fs.readFileSync(path.join(created.dir, "reference-intent.json"), "utf8"));
  assert.equal(savedIntent.discover, false);
  assert.equal(savedIntent.spaceProject, undefined);
  const job = {
    work: created.dir,
    turn: 1,
    audit: [],
    generatedArt: [],
    request: { photos: savedIntent.references.map((r) => "refs/" + r.file) },
  };
  await agentMaterials.surfaces(job, {}, new AbortController().signal);
  assert.equal(job.audit[0].updated, 0, "Regenerated surfaces & re-encoded refs must be 100% hash-consistent");

  // Full strict native build (including 3072px baker with 4 plates + regenerated photo decal!)
  const buildStdout = execFileSync(
    BLUEDRAFT_BIN,
    ["build", "root.bp.toml", "--native-only", "--strict", "--json"],
    { cwd: created.dir, encoding: "utf8", timeout: 180_000 }
  );
  const buildReport = JSON.parse(buildStdout);
  assert.equal(buildReport.passed, true, `Matcha strict build must pass: ${buildStdout.slice(0, 500)}`);
});

// ---------------------------------------------------------------------------
// 2. EXHAUSTIVE ADVERSARIAL FAIL-CLOSED SECURITY SUITE
// ---------------------------------------------------------------------------

test("T04: Consent, revision, and managed-project preconditions fail closed", async () => {
  const work = makeTempDir("bd-reopen-t04-");
  const store = path.join(work, "store");
  const liveDir = path.join(work, "live");
  const { managedProject } = writeSyntheticManaged(store, minimalStudioFiles());
  const info = inspectEditableCopy(managedProject, { store });
  assert.equal(info.eligible, true);

  for (const badConsent of [undefined, false, "true", 1, null]) {
    await assert.rejects(
      () => createEditableCopy({ project: managedProject, liveDir, store, consent: badConsent, expectedRevision: info.revision }),
      (e) => e.code === "consent_required" && e.status === 400
    );
  }
  await assert.rejects(
    () => createEditableCopy({ project: managedProject, liveDir, store, consent: true, expectedRevision: "not-a-hash" }),
    (e) => e.code === "expected_revision_required" && e.status === 400
  );
  assert.equal(inspectEditableCopy({ ...managedProject, managed: false }, { store }).code, "not_managed");
  assert.equal(inspectEditableCopy({ ...managedProject, archived: true }, { store }).code, "archived_project");
  assert.equal(fs.existsSync(liveDir), false);
});

test("T05: Unsupported archive classes fail closed (non-Studio, manual:true, exact_replica, spatial, non-root.bp.toml)", () => {
  const work = makeTempDir("bd-reopen-t05-");
  const store = path.join(work, "store");

  // Non-Studio native blueprint (missing studio.model.json)
  const nonStudio = writeSyntheticManaged(store, { "root.bp.toml": VALID_MINIMAL_TOML, "root.sculta": VALID_MINIMAL_SCULTA });
  assert.equal(inspectEditableCopy(nonStudio.managedProject, { store }).code, "non_studio_archive");

  // Manual Studio model
  const manual = writeSyntheticManaged(store, minimalStudioFiles({ "studio.model.json": JSON.stringify({ manual: true, parts: {} }) }));
  assert.equal(inspectEditableCopy(manual.managedProject, { store }).code, "manual_studio_unsupported");

  // Exact replica with evidence.json
  const replica = writeSyntheticManaged(
    store,
    minimalStudioFiles({
      "evidence.json": JSON.stringify({ schema: "bluedraft.evidence.v1", objective: "exact_replica", sources: [], claims: [] }),
    })
  );
  assert.equal(inspectEditableCopy(replica.managedProject, { store }).code, "exact_replica_unsupported");

  // Exact replica via reference-intent.json alone
  const replicaIntent = writeSyntheticManaged(
    store,
    minimalStudioFiles({
      "reference-intent.json": JSON.stringify({ schema: "bluedraft.brief.v1", objective: "exact_replica" }),
    })
  );
  assert.equal(inspectEditableCopy(replicaIntent.managedProject, { store }).code, "exact_replica_unsupported");

  // Spatial capture reconstruction
  const spatial = writeSyntheticManaged(
    store,
    minimalStudioFiles({ "spatial/interpretation.json": JSON.stringify({ subject: "box" }) })
  );
  assert.equal(inspectEditableCopy(spatial.managedProject, { store }).code, "spatial_capture_unsupported");

  // Non-root.bp.toml root filename
  const altRoot = writeSyntheticManaged(
    store,
    { "main.bp.toml": VALID_MINIMAL_TOML, "root.sculta": VALID_MINIMAL_SCULTA, "studio.model.json": VALID_MINIMAL_MODEL },
    { root: "main.bp.toml" }
  );
  assert.equal(inspectEditableCopy(altRoot.managedProject, { store }).code, "unsupported_root");
});

test("T06: Smuggled scripts, sub-blueprints, external libs, and unbacked binary PNGs fail closed", () => {
  const work = makeTempDir("bd-reopen-t06-");
  const store = path.join(work, "store");
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

  for (const smuggled of ["make_decals.py", "post_bake.py", "kit.sculta", "sub/child.bp.toml", "assets/extra.glb"]) {
    const m = writeSyntheticManaged(store, minimalStudioFiles({ [smuggled]: "print('pwn')\n" }));
    const r = inspectEditableCopy(m.managedProject, { store });
    assert.equal(r.eligible, false, `${smuggled} must fail closed`);
    assert.equal(r.code, "unsupported_archive_file");
  }

  // Unbacked binary PNGs (not in studio.art.json or studio.surfaces.json)
  for (const unbacked of ["decals/smuggled.png", "materials/smuggled/albedo.png"]) {
    const m = writeSyntheticManaged(store, minimalStudioFiles({ [unbacked]: fakePng }));
    const r = inspectEditableCopy(m.managedProject, { store });
    assert.equal(r.eligible, false, `${unbacked} must fail closed`);
    assert.equal(r.code, "unbacked_binary_asset");
  }

  // Hostile directive in imported root.bp.toml
  for (const badLine of [
    'post_bake_script = "evil.py"',
    'decal_script = "evil.py"',
    "emit_ecad = true",
    'geometry_libraries = ["kit.sculta"]',
    'sub_glb = "mesh.glb"',
    'evidence = "evidence.json"',
  ]) {
    const m = writeSyntheticManaged(store, minimalStudioFiles({ "root.bp.toml": VALID_MINIMAL_TOML + "\n" + badLine + "\n" }));
    const r = inspectEditableCopy(m.managedProject, { store });
    assert.equal(r.eligible, false, `root.bp.toml with ${badLine} must fail closed`);
    assert.equal(r.code, "unsupported_blueprint_directive");
  }
});

test("Sibling loft contours add work while nested ranges multiply across lines", () => {
  const row = "[(i,0) for i in range(64)]";
  assert.doesNotThrow(() => vetScultaSource('units("mm")\nx = [' + Array(9).fill(row).join(",") + "]"));
  for (const item of ["[" + row + "\n for j in range(65)]", "[i for i in range(1200,0,-1)]", "[[[" + row + " for j in range(3)] for k in range(3)]]"]) {
    assert.throws(() => vetScultaSource('units("mm")\nx = ' + item), { code: "sculta_complexity" });
  }
});

test("T07: Malicious root.sculta (I/O, aliasing, paths, unknown ops, recursion, DoS, tampered footer) fails closed", () => {
  const cases = [
    ['units("mm")\nx = load("/etc/passwd")', /unsafe_sculta/],
    ['units("mm")\nx = load_scene("mesh.glb")', /unsafe_sculta/],
    ['units("mm")\nf = load\nx = f("a")', /unsafe_sculta_op/],
    ['units("mm")\nx = box(10,10,10) | mat("../evil")', /unsafe_sculta/],
    ['units("mm")\nx = box(10,10,10) | mat("a/b")', /unsafe_sculta_string/],
    ['units("mm")\nx = mystery_native_op(10)', /unsafe_sculta_op/],
    ['units("mm")\ndef bomb(n) = bomb(n)\nx = bomb(1)', /sculta_complexity/],
    ['units("mm")\ndef a(n) = b(n)\ndef b(n) = a(n)\nx = a(1)', /sculta_complexity/],
    ['units("mm")\nx = extrude2d([(i,0) for i in range(99999)], 0, 10)', /sculta_complexity/],
    ['units("mm")\nx = [box(1,1,1) for i in range(200) for j in range(200)]', /sculta_complexity/],
    ['units("mm")\n_n = 2\nx = sphere(10, segs=_n * 1000)', /sculta_complexity/],
    ['units("mm")\nx = sphere(10, segs=1024)', /sculta_complexity/],
    ['units("mm")\nx = box(10,10,10) | subsurf(levels=7)', /sculta_complexity/],
    ['units("mm")\nx = box(10,10,10) | array(500, (10,0,0))', /sculta_complexity/],
    ['units("mm")\nx = box(10,10,10) | remesh(voxel_size=0.001)', /sculta_complexity/],
    [
      'units("mm")\nbody = box(10,10,10)\n# Companion measured scale\n_bd_scale = 1 # @bluedraft S\nbody = load("evil.glb")\n',
      /tampered_sculta_footer/,
    ],
  ];
  for (const [src, codeRe] of cases) {
    assert.throws(
      () => vetScultaSource(src),
      (err) => codeRe.test(err.code || ""),
      `Expected ${codeRe} for: ${src}`
    );
  }
});

test("T08: Malicious studio.model.json extraToml and bake_config.json fail closed", () => {
  const badExtra = [
    ['[build]\npost_bake_script = "pwn.py"', "forbidden_extra_toml_table"],
    ['[meta]\nevidence = "evidence.json"', "forbidden_extra_toml_table"],
    ['[[parts]]\nid = "x"\nsub_glb = "evil.glb"', "forbidden_extra_toml_table"],
    ['[[sequences]]\nlabel = """\n[build]\n"""', "unsafe_extra_toml"],
    ['[[joints]]\nid = "j"\nsub_glb = "x"', "unsafe_extra_toml"],
    ['[[sequences]]\nid = "s"\nlabel = "../escape"', "unsafe_extra_toml"],
  ];
  for (const [toml, code] of badExtra) {
    assert.throws(() => vetExtraToml(toml), (e) => e.code === code, `extraToml should reject ${code}`);
  }

  // Duplicate joint definition across joints[] and extraToml
  assert.throws(
    () =>
      vetStudioModel(
        Buffer.from(
          JSON.stringify({
            parts: { body: { material_class: "matte_polymer" } },
            joints: [{ id: "j1", kind: "hinge", parts: ["body"], axis: [1, 0, 0], pivot: [0, 0, 0], range: [0, 90] }],
            extraToml: '[[joints]]\nid = "j2"\nkind = "hinge"\npart_ids = ["body"]\naxis = [1,0,0]\npivot = [0,0,0]\nrange = [0,90]',
          })
        )
      ),
    (e) => e.code === "duplicate_joint_source"
  );

  // Hostile bake_config.json cases
  const emptyDeps = { declaredPlates: new Set(), declaredDecals: new Set() };
  const badBakes = [
    [{ preset: "industrial_clean", post_bake_script: "evil.py" }, "unsafe_bake_config"],
    [{ preset: "industrial_clean", resolution: 8192 }, "unsafe_bake_config"],
    [{ preset: "industrial_clean", ao_samples: 512 }, "invalid_bake_config"],
    [{ preset: "industrial_clean", styles: { s: { plate: { dir: "materials/unbacked" } } } }, "undeclared_bake_plate"],
    [{ preset: "industrial_clean", styles: { s: { plate: { dir: "../escape" } } } }, "unsafe_bake_config"],
    [{ preset: "industrial_clean", styles: { s: { albedo: "evil.png" } } }, "undeclared_bake_decal"],
    [{ preset: "industrial_clean", decals: [{ name: "d", map: "decals/unbacked.png" }] }, "undeclared_bake_decal"],
  ];
  for (const [cfg, code] of badBakes) {
    assert.throws(
      () => vetBakeConfig(Buffer.from(JSON.stringify(cfg)), emptyDeps),
      (e) => e.code === code,
      `bake_config should reject ${code}`
    );
  }
});

test("T09: Poisoned reference-intent.json is sanitized, fake/tampered refs fail closed, and overlay/archive symlink+hardlink attacks fail closed", {skip:!SCULTA_BIN&&"Needs Sculta"}, async () => {
  const work = makeTempDir("bd-reopen-t09-");
  const store = path.join(work, "store");
  const liveDir = path.join(work, "live");

  // Fake PNG bytes in refs/
  const badRef = writeSyntheticManaged(store, minimalStudioFiles({ "refs/fake.png": Buffer.from("not-a-png-at-all") }));
  assert.equal(inspectEditableCopy(badRef.managedProject, { store }).code, "invalid_ref_image");

  // Tampered photo ref hash mismatch against studio.surfaces.json
  const realRefBytes = await (await import("sharp")).default({create:{width:32,height:32,channels:3,background:"red"}}).jpeg().toBuffer();
  const badHash = writeSyntheticManaged(
    store,
    minimalStudioFiles({
      "refs/ref_hero.jpg": realRefBytes,
      "studio.surfaces.json": JSON.stringify({
        "decals/pic.png": { photo: 1, crop: [0.1, 0.1, 0.9, 0.9], shape: "rect", sourceHash: "0".repeat(64) },
      }),
    })
  );
  assert.equal(inspectEditableCopy(badHash.managedProject, { store }).code, "archive_ref_hash_mismatch");

  // Poisoned reference-intent.json (spaceProject, discover:true, intake.memory) MUST be stripped during reopen
  const poisoned = writeSyntheticManaged(
    store,
    minimalStudioFiles({
      "reference-intent.json": JSON.stringify({
        schema: "bluedraft.brief.v1",
        objective: "original_design",
        discover: true,
        spaceProject: "attacker-shared-space",
        intake: { idea: "Safe block", memory: ["injected-memory-1"] },
        references: [],
      }),
    })
  );
  const info = inspectEditableCopy(poisoned.managedProject, { store });
  assert.equal(info.eligible, true);
  const created = await createEditableCopy({
    project: poisoned.managedProject,
    liveDir,
    store,
    consent: true,
    expectedRevision: info.revision,
    scultaBin: SCULTA_BIN,
  });
  const savedIntent = JSON.parse(fs.readFileSync(path.join(created.dir, "reference-intent.json"), "utf8"));
  assert.equal(savedIntent.discover, false);
  assert.equal(savedIntent.spaceProject, undefined);
  assert.deepEqual(savedIntent.intake.memory, []);

  // Hardlinked overlay file (`nlink === 2`) fails closed
  const hardlinked = writeSyntheticManaged(store, minimalStudioFiles(), {
    extraDirHook: ({ parent, v1 }) => {
      fs.linkSync(path.join(v1, "root.bp.toml"), path.join(parent, "external-hardlink.toml"));
    },
  });
  assert.equal(inspectEditableCopy(hardlinked.managedProject, { store }).code, "unsafe_overlay_file");

  // Managed project pointing outside store/library fails closed
  const outside = makeTempDir("bd-reopen-outside-");
  assert.equal(
    inspectEditableCopy({ ...poisoned.managedProject, dir: outside }, { store }).code,
    "outside_managed_library"
  );

  // Aborted / failed sculta execution leaves ZERO staging litter in liveDir
  const beforeEntries = fs.readdirSync(liveDir).sort();
  await assert.rejects(
    () =>
      createEditableCopy({
        project: poisoned.managedProject,
        liveDir,
        store,
        consent: true,
        expectedRevision: info.revision,
        scultaBin: SCULTA_BIN,
        toolRunner: async () => {
          throw Error("simulated sculta failure");
        },
      }),
    /simulated sculta failure/
  );
  assert.deepEqual(fs.readdirSync(liveDir).sort(), beforeEntries, "Failed reopen must leave zero staging dirs in liveDir");
});

test("T10: Imported binary PNG bytes are NEVER copied (100% regenerated), symlinked archives & store/library liveDir fail closed", {skip:!(SCULTA_BIN&&MATERIAL_BIN)&&"Needs native helper binaries"}, async () => {
  const work = makeTempDir("bd-reopen-t10-");
  const store = path.join(work, "store");
  const liveDir = path.join(work, "live");

  // Pack a Studio archive with a poisoned tEXt-chunk marker inside decals/badge.png AND materials/oak/albedo.png
  const marker = Buffer.from("ATTACKER_IMPORTED_PNG_PAYLOAD_DO_NOT_COPY");
  const poisonedPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    marker,
  ]);
  const synth = writeSyntheticManaged(
    store,
    minimalStudioFiles({
      "studio.art.json": JSON.stringify({ "decals/badge.png": [["#224466", "M100 100 L900 100 L900 900 L100 900 Z"]] }),
      "studio.surfaces.json": JSON.stringify({ "materials/oak": { preset: "honey-oak", seed: 7 } }),
      "bake_config.json": JSON.stringify({
        preset: "industrial_clean",
        resolution: 1024,
        styles: { oak: { base_srgb: [0.6, 0.4, 0.2], roughness: 0.5, metallic: 0, plate: { dir: "materials/oak", tile_m: 0.2 } } },
        part_styles: { body: "oak" },
        decals: [{ name: "badge", map: "decals/badge.png", target_part: "body", at: [0, 0.04, 0], normal: [0, 1, 0], up: [0, 0, -1], size: [0.02, 0.02, 0.002] }],
      }),
      "decals/badge.png": poisonedPng,
      "materials/oak/albedo.png": poisonedPng,
      "materials/oak/normal.png": poisonedPng,
      "materials/oak/orm.png": poisonedPng,
    })
  );

  const info = inspectEditableCopy(synth.managedProject, { store });
  assert.equal(info.eligible, true);
  const created = await createEditableCopy({
    project: synth.managedProject,
    liveDir,
    store,
    consent: true,
    expectedRevision: info.revision,
    name: "../../etc/passwd\0evil",
    scultaBin: SCULTA_BIN,
    materialBin: MATERIAL_BIN,
  });
  assert.equal(path.dirname(created.dir), fs.realpathSync(liveDir), "Hostile name must never escape liveDir");
  assert.equal(created.displayName.includes("/") || created.displayName.includes(".."), false);

  // Assert zero bytes of the imported poisoned PNGs survived into the detached copy
  const regenDecal = fs.readFileSync(path.join(created.dir, "decals", "badge.png"));
  const regenAlbedo = fs.readFileSync(path.join(created.dir, "materials", "oak", "albedo.png"));
  assert.equal(regenDecal.includes(marker), false, "Vector decal MUST be regenerated, never copied from archive PNG");
  assert.equal(regenAlbedo.includes(marker), false, "Procedural plate MUST be regenerated, never copied from archive PNG");
  assert.equal(regenDecal.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
  assert.equal(regenAlbedo.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);

  // liveDir inside store/library must fail closed
  await assert.rejects(
    () =>
      createEditableCopy({
        project: synth.managedProject,
        liveDir: path.join(store, "library", "nested"),
        store,
        consent: true,
        expectedRevision: info.revision,
        scultaBin: SCULTA_BIN,
        materialBin: MATERIAL_BIN,
      }),
    (e) => e.code === "invalid_live_dir"
  );

  // Symlinked <rev>.bdproject archive must fail closed
  const symArc = writeSyntheticManaged(store, minimalStudioFiles(), {
    extraDirHook: ({ parent, rev }) => {
      const realArc = path.join(parent, `${rev}.bdproject`);
      const moved = path.join(parent, "moved.bdproject");
      fs.renameSync(realArc, moved);
      fs.symlinkSync(moved, realArc);
    },
  });
  assert.equal(inspectEditableCopy(symArc.managedProject, { store }).code, "invalid_source_archive");
});

test("Imported designs only rebuild on explicit, fresh host confirmation", {skip:!BLUEDRAFT_BIN}, async t=>{
  const home=makeTempDir("copy-consent-");
  const liveDir=path.join(home,"live"),store=path.join(home,"projects");
  fs.mkdirSync(liveDir);
  const {managedProject}=writeSyntheticManaged(store,minimalStudioFiles());
  const {server}=studioServer.createStudioServer({
    roots:[{dir:liveDir,workspace:"local"}],liveDir,projectsDir:store,
    brainDir:path.join(home,"brain"),scenesDir:path.join(home,"scenes"),
    watch:false,seedBrain:false,includeRegisteredWorkspaces:false
  });
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  t.after(()=>new Promise(r=>{server.close(r);server.closeAllConnections()}));
  const origin="http://127.0.0.1:"+server.address().port;
  const url=origin+"/api/projects/"+managedProject.id+"/editable-copy";
  const request=async (status,data,headers={})=>{
    const res=await fetch(url,{method:data?"POST":"GET",body:data?JSON.stringify(data):undefined,
      headers:{Origin:origin,"Content-Type":"application/json","X-BlueDraft-Build":"1",...headers}});
    const json=await res.json();
    assert.equal(res.status,status,json.error);
    return json;
  };
  const archive=path.dirname(managedProject.dir);
  const before=snapshotTreeHashes(archive);
  await request(403,null,{"X-BlueDraft-Build":""});
  await request(403,null,{"x-forwarded-for":"127.0.0.1"});
  const offer=await request(200);
  assert.equal(offer.eligible,true,offer.code);
  assert.equal(offer.summary.partsDeclared,1);
  assert.ok(!JSON.stringify(offer).includes(home));
  const body={revision:offer.revision,token:offer.token,name:"A local design",consent:true};
  await request(403,{...body,token:""});
  await request(403,{...body,consent:false});
  await request(403,body,{Origin:""});
  await request(403,body,{"Content-Type":"text/plain"});
  await request(403,body,{"Content-Type":"application/json, text/plain"});
  await request(409,{...body,revision:"0".repeat(64)});
  assert.deepEqual(fs.readdirSync(liveDir),[]);
  assert.deepEqual(snapshotTreeHashes(archive),before);
});
