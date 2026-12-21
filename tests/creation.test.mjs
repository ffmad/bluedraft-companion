import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { createServer } from "vite";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { discoverProjects, writeLiveStageFile, createStudioServer } from "../server/studio-server.mjs";
import { createHash } from "node:crypto";
import { buildScopedChecks, computeIterationDiff } from "../server/creation-v2.mjs";
import {
  buildFixBrief,
  buildPartLineage,
  buildRecordedReplaySteps,
  checkMatchesPart,
  clock,
  distinctStageAsset,
  duration,
  elapsed,
  stageAsset,
  stageSummaryAndAction,
  projectAtCheckpoint,
  creationEntry,
  primaryBuildAsset,
  versions,
} from "../src/utils/creation.ts";
import { createCreationSession, evaluateCheckpointLoadState, poseForScrub, scrubToStage, stageToScrub } from "../src/utils/creationSession.ts";
import { graphLabel, noteGraph } from "../src/utils/noteGraph.ts";
import { projectDates, readOrder, rememberOrder, sortedEntries } from "../src/utils/library.ts";

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "companion-history-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function preferences(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const store = new Map([["bd_locale", "en"]]);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
  });
  t.after(() =>
    previous
      ? Object.defineProperty(globalThis, "localStorage", previous)
      : Reflect.deleteProperty(globalThis, "localStorage"),
  );
  return store;
}
test("library sorts models and scenes deterministically and keeps the explicit preference", (t) => {
  const store = preferences(t);
  const entries = [
    {
      title: "Camera 10",
      id: "a",
      date: 40,
      created: 20,
      p: { pinned: true, workspace: "studio", taxonomy: ["lab"], order: 1, summary: { tris: 9, parts: 50 } },
    },
    {
      title: "Camera 2",
      id: "b",
      date: 50,
      created: 10,
      p: { workspace: "alpha", taxonomy: ["kit"], order: 2, summary: { tris: 90, parts: 12 } },
    },
    { title: "Table", id: "c", date: 50, created: 30, scene: true },
  ];
  const sort = () =>
    sortedEntries(entries, readOrder(), "en")
      .map((e) => e.id)
      .join("");
  assert.equal(sort(), "bca");
  for (const [order, ids] of Object.entries({
    pinned: "abc",
    created: "cab",
    name: "bac",
    workspace: "bac",
    complexity: "bac",
    parts: "abc",
    activity: "bca",
  })) {
    rememberOrder(order);
    assert.equal(readOrder(), order);
    assert.equal(sort(), ids, order);
  }
  store.set("bd_projects_order", "constructor");
  assert.equal(readOrder(), "activity");
  assert.equal(entries[0].id, "a");
  assert.deepEqual(projectDates({ updatedAtMs: 1, pipeline: { startedAt: "2025-01-01", updatedAt: "2026-02-03" } }), {
    created: Date.parse("2025-01-01"),
    date: Date.parse("2026-02-03"),
  });
});

function sample(t, events, extra = {}) {
  const root = scratch(t),
    folder = join(root, "pocket");
  mkdirSync(folder);
  const last = events.at(-1);
  writeFileSync(
    join(folder, "live_stage.json"),
    JSON.stringify({
      name: "Pocket",
      stage: last.stage,
      phase: last.phase,
      status: last.status,
      updatedAt: last.time,
      events,
      ...extra,
    }),
  );
  return { folder, load: () => discoverProjects([{ dir: root, workspace: "live" }])[0] };
}
const at = (sec) => new Date(Date.UTC(2026, 0, 1) + sec * 1000).toISOString();
function event(sec, stage, phase, status = "done") {
  return { time: at(sec), stage, phase, status, message: phase + " " + status };
}
test("separate visits to a stage exclude idle breaks, attribute short authoring gaps and normalize legacy 7-stage logs into 5 milestones", (t) => {
  const { load } = sample(t, [
    event(0, 5, "diff_geo", "running"),
    event(15, 5, "diff_geo", "running"),
    event(23, 5, "diff_geo"),
    event(24, 6, "bake"),
    event(8100, 5, "diff_geo"),
    event(9000, 5, "diff_geo", "running"),
    event(9014, 5, "diff_geo"),
    event(9015, 7, "verify"),
  ]);
  const { pipeline: p } = load();
  // Settled build omits unused stages (concept, blueprint) -> 3 real milestones (geometry, look_motion, verify)
  assert.deepEqual(
    p.stages.map((s) => s.key),
    ["geometry", "look_motion", "verify"],
  );
  const geom = p.stages.find((s) => s.key === "geometry");
  const look = p.stages.find((s) => s.key === "look_motion");
  const verify = p.stages.find((s) => s.key === "verify");
  assert.equal(geom.durationSec, 37);
  assert.equal(geom.state, "done");
  assert.equal(p.events[0].stage, 3);
  assert.equal(look.durationSec, 1);
  assert.equal(verify.durationSec, 1);
  assert.equal(p.sessions, 3);
  assert.equal(p.totalDurationSec, 39); // active build time excludes idle breaks >= 15 min
  assert.equal(p.wallDurationSec, 9015); // wall span preserved separately
  assert.equal(clock(p.wallDurationSec), "2:30:15");
  assert.equal(clock(0, false), "< 1s");
  assert.equal(clock(0, true), "—");
  assert.equal(clock(null), "—");
  assert.equal(clock(193, true), "≈ 03:13");
});
test("a live rebuild can revisit an earlier stage and its clock tracks active build time without idle sleep", (t) => {
  const { load } = sample(t, [
    event(0, 3, "sculpt", "running"),
    event(20, 3, "sculpt"),
    event(30, 7, "verify"),
    event(2000, 3, "sculpt", "running"),
  ]);
  const { pipeline: p } = load();
  assert.equal(p.currentStage, 3);
  assert.equal(p.stages.length, 5); // live build keeps full 5-milestone roadmap
  const geom = p.stages.find((s) => s.id === 3);
  assert.equal(duration(geom, Date.parse(at(2003))), 23);
  // Active time: 20s (geom) + 10s (verify) + 3s (live revisit) = 33s (excludes 1970s idle break!)
  assert.equal(elapsed(p, Date.parse(at(2003))), 33);
});
test("stage writes retain events beyond 40 and record a finish without a message", (t) => {
  const { folder, load } = sample(
    t,
    Array.from({ length: 45 }, (_, i) => event(i, 3, "sculpt", "running")),
  );
  writeLiveStageFile(folder, { stage: 3, phase: "sculpt", status: "done" });
  const project = load();
  assert.equal(project.pipeline.events.length, 46);
  assert.equal(project.pipeline.events.at(-1).status, "done");
  assert.equal(project.createdAtMs, Date.parse(at(0)));
});
test("version picker maps 5-milestone snapshots, excludes sub-parts, and ignores debug PNG exports", () => {
  const models = [
    "watch_baked.glb",
    "watch_animated.glb",
    "watch_raw.glb",
    "watch_raw_v2.glb",
    "watch_baked_png.glb",
    "sub/dial_baked.glb",
  ].map((name, mtimeMs) => ({ name, mtimeMs }));
  assert.equal(versions(models).length, 5);
  // Debug PNG export is sorted last in versions() and never hijacks stageAsset()
  assert.equal(versions(models).at(-1).name, "watch_baked_png.glb");
  assert.equal(stageAsset(3, models), models[3]);
  // Stage 4 & 5 respect server glbTierRank: baked primary first (never downgrading baked->animated),
  // falling back to animated when no baked primary is present.
  assert.equal(stageAsset(4, models), models[0]);
  assert.equal(stageAsset(5, models), models[0]);
  assert.equal(stageAsset(4, [models[1], models[2]]), models[1]);
  assert.equal(stageAsset(0, models), models[0]);
  assert.equal(stageAsset(4, [models[0], models[4]]), models[0]);
  assert.equal(stageAsset(3, [{ name: "draw.glb" }]).name, "draw.glb");
});
test("Brain includes disconnected pages beyond 20, unresolved links and backlinks", () => {
  const pages = Array.from({ length: 45 }, (_, i) => ({ id: "p" + i, title: "Page " + i, edges: [] }));
  pages[0].edges = [{ target: "p43", rel: "uses" }];
  pages[43].edges = [{ target: "missing", rel: "references" }];
  assert.equal(noteGraph(pages).nodes.length, 46);
  const near = noteGraph(pages, "p43");
  assert.deepEqual(new Set(near.nodes.map((x) => x.id)), new Set(["p43", "p0", "missing"]));
  assert.equal(near.edges.length, 2);
  assert.equal(graphLabel("Material Pattern: copper gold"), "copper gold");
  assert.equal(graphLabel("Material Pattern: PCB"), "PCB");
});

// Render the actual Vue templates so a completed build cannot silently lose its entry points.
test("finished builds expose Creation on the card, viewport and detail panel, and Brain renders note nodes", async (t) => {
  preferences(t);
  const root = fileURLToPath(new URL("../", import.meta.url));
  const vite = await createServer({
    root,
    configFile: false,
    plugins: [vue()],
    cacheDir: scratch(t),
    resolve: { alias: { "@bluedraft": join(root, "packages") } },
    server: { middlewareMode: true, watch: null, ws: false, hmr: false },
    optimizeDeps: { noDiscovery: true },
    logLevel: "error",
  });
  t.after(() => vite.close());
  const render = async (name, props) => {
    const comp = (await vite.ssrLoadModule("/src/components/" + name + ".vue")).default;
    return renderToString(createSSRApp(comp, props));
  };
  for (const open of [true, false]) {
    const dock = await render("InspectorDock", { open, current: "doctor" });
    for (const name of ["Details", "Memory", "Files", "Tools"]) assert.ok(dock.includes('aria-label="' + name + '"'));
    assert.ok(dock.includes('aria-label="' + (open ? "Collapse" : "Expand") + ' inspector"'));
    assert.ok(dock.includes('aria-expanded="' + open + '"'));
    assert.equal((dock.match(/aria-pressed="true"/g) || []).length, open ? 1 : 0);
  }
  const preferencesPanel = await render("Preferences", { theme: "dark" });
  assert.doesNotMatch(preferencesPanel, /<select/);
  assert.match(preferencesPanel, /aria-haspopup="listbox"/);
  assert.match(preferencesPanel, /aria-expanded="false"/);
  assert.equal(preferencesPanel.match(/role="option"/g)?.length, 10);
  assert.equal(preferencesPanel.match(/aria-selected="true"/g)?.length, 1);
  for (const text of ["Français", "简体中文", "繁體中文", "日本語", "Português (Brasil)", "한국어"])
    assert.ok(preferencesPanel.includes(text), text);
  const phases = ["concept", "blueprint", "sculpt", "diff_geo", "bake", "animate", "verify"];
  const { folder, load } = sample(
    t,
    phases.flatMap((phase, i) => [event(i * 60, i + 1, phase, "running"), event((i + 1) * 60, i + 1, phase)]),
  );
  writeFileSync(join(folder, "pocket_raw.glb"), "fixture");
  const project = load(),
    pipeline = project.pipeline;
  assert.equal(pipeline.active, false);
  const stage = await render("Stage3D", {
    project,
    projectId: project.id,
    pipeline,
    glbUrl: project.glbs[0].url,
    showModel: false,
    theme: "light",
    suspended: true,
    blueprint: null,
    geoReport: null,
    texReport: null,
    reviews: [],
    hiddenParts: new Set(),
    selectedPartId: null,
  });
  for (const key of ["creation-rail", "5/5", "07:00", "Replay", "Build history"]) assert.ok(stage.includes(key), key);
  const panelSession = createCreationSession();
  panelSession.drawerTab = "files";
  const panel = await render("CreationPanel", {
    project,
    pipeline,
    stage: 3,
    playing: false,
    activeUrl: project.glbs[0].url,
    session: panelSession,
  });
  for (const key of [
    "creation-dock",
    "scrub-input",
    "Model files",
    "Events",
    "02:00",
    "07:00",
    "pocket_raw.glb",
    "Next stage",
    "Previous stage",
  ])
    assert.ok(panel.includes(key), key);
  assert.equal(panel.match(/data-stage-id=/g)?.length, 5);
  const home = await render("StudioHome", {
    projects: [
      {
        ...project,
        summary: {
          ...project.summary,
          parts: 44,
          joints: 14,
          massG: 271.2,
          tris: 66190,
          hasEcad: true,
          ecadDrcErrors: 0,
        },
      },
    ],
    workspaces: [],
    reload: 0,
  });
  assert.doesNotMatch(home, /<select/);
  assert.match(home, /aria-haspopup="menu"/);
  assert.match(home, /aria-haspopup="listbox"/);
  for (const key of [
    "Last activity",
    "Creation date",
    "Workspace",
    "Complexity",
    "Most parts",
    "Pinned first",
    "card-build",
    "44 parts",
    "14 joints",
    "271.2 g",
    "PCB",
    "07:00",
    "New project",
  ])
    assert.ok(home.includes(key), key);
  const graph = await render("BrainGraph", {
    pages: [
      {
        id: "paint",
        title: "Material Pattern: copper gold",
        edges: [],
        tags: [],
        compiledTruth: "Wear limits",
        scope: "global",
        type: "pattern",
      },
    ],
  });
  for (const key of ["graph-dot", "Fit to view", "Full note", "Wear limits"]) assert.ok(graph.includes(key), key);
});

test("Creation v2 enforces honest explicit stage clocks, immutable checkpoints, scoped DFM vs TEX checks, part lineage and iteration diff", (t) => {
  // 1. Explicit running->done interval never absorbs preceding inter-stage idle gap (Fold SP V1 01:20 vs 05:43 bug)
  const { folder, load } = sample(t, [
    event(0, 4, "look_motion", "running"),
    event(10, 4, "look_motion", "done"),
    event(273, 5, "verify", "running"),
    event(353, 5, "verify", "done"),
  ]);
  const rawGlbPath = join(folder, "fold_raw.glb");
  const bakedGlbPath = join(folder, "fold_baked.glb");
  writeFileSync(rawGlbPath, "raw-glb-payload");
  writeFileSync(bakedGlbPath, "baked-glb-payload");
  writeFileSync(
    join(folder, "blueprint.json"),
    JSON.stringify({
      name: "fold_demo",
      category: "product",
      units: "mm",
      passed: true,
      fail_count: 0,
      vars: { bezel_mm: 2.4 },
      parts: [
        {
          id: "btn_a",
          label: "A Button",
          role: "porthardware",
          layer: "controls",
          shape: "cylinder",
          pos: [22.9, 11.8, -6.2],
          size: [10.4, 4.5, 10.4],
          material_class: "pbt_polymer",
          mass_g: 0.4,
          aabb: { min: [17.7, 9.5, -11.4], max: [28.1, 14.0, -1.0] },
        },
      ],
      joints: [{ id: "press_a", label: "A Button", kind: "slide", part_ids: ["btn_a"], min: 0, max: 1.4, range: [0, 1.4] }],
      constraints: [{ index: 0, kind: "clearance", summary: "A button pocket", passed: true, margin: 0.25, detail: "Clear" }],
    }),
  );
  writeFileSync(
    join(folder, "dfm_report.json"),
    JSON.stringify({
      process: "fdm",
      thresholds: { min_wall_mm: 1.2, max_overhang_deg: 45 },
      parts: [
        {
          mesh_name: "btn_a",
          blueprint_part: "btn_a",
          tris: 494,
          min_wall_mm: 0.55,
          median_wall_mm: 4.45,
          thin_wall_area_pct: 9.8,
          thinnest_point_mm: [22.9, 11.8, -6.2],
          standing_overhang_pct: 0,
        },
      ],
    }),
  );
  writeFileSync(
    join(folder, "verify_tex.json"),
    JSON.stringify({
      blueprint_name: "fold_demo",
      units: "mm",
      total_tris: 1200,
      draw_calls: 4,
      material_count: 2,
      texture_count: 3,
      estimated_vram_mb: 12.5,
      texel_density_min: 10,
      texel_density_max: 14,
      texel_density_ratio: 1.4,
      normal_map_checks_passed: true,
      mesh_metrics: [
        {
          mesh_name: "btn_a",
          material_name: "buttons",
          blueprint_part: "btn_a",
          tris: 494,
          has_uvs: true,
          texel_density_px_per_unit: 12.4,
          uv_stretch_p95: 1.02,
          oob_uv_ratio: 0,
          mean_albedo_luma: 0.5,
          mean_roughness: 0.42,
          mean_metallic: 0.02,
          peak_emissive: 0,
        },
      ],
      p0_count: 0,
      p1_count: 0,
      passed: true,
      defects: [],
    }),
  );

  // Record v2 heartbeat + deduplicated immutable checkpoint
  writeLiveStageFile(folder, {
    stage: 3,
    phase: "geometry",
    status: "done",
    runId: "run_test_1",
    task: "Sculpting controls",
    partPath: "controls/btn_a",
    parts: "btn_a",
    progress: "2/4",
    unit: "maps",
    producer: "sculta",
    checkpointFile: rawGlbPath,
    checkpointRole: "geometry",
    message: "Sculpted controls",
  });
  // Re-recording identical bytes deduplicates cleanly
  writeLiveStageFile(folder, {
    stage: 3,
    phase: "geometry",
    status: "done",
    runId: "run_test_1",
    checkpointFile: rawGlbPath,
    checkpointRole: "geometry",
    message: "Verified controls",
  });

  const proj = load();
  const verifyStage = proj.pipeline.stages.find((s) => s.id === 5);
  assert.equal(verifyStage.durationSec, 80); // exact 273->353 interval, NOT 343s!
  assert.equal(proj.pipeline.schemaVersion, "bluedraft.creation.v2");
  assert.equal(proj.pipeline.checkpoints.length, 1); // SHA-256 deduplicated
  assert.ok(proj.pipeline.checkpoints[0].url.includes(".bluedraft-checkpoints/"));

  // Scoped checks keep Texture PASS distinct from DFM P1 advisory
  assert.equal(proj.checkScopes.tex.status, "pass");
  assert.equal(proj.checkScopes.dfm.status, "advisory");
  assert.equal(proj.checkScopes.dfm.p1, 1);

  // Honest stage asset resolution distinguishes checkpoints vs clay fallback
  const cpRes = distinctStageAsset(3, proj.glbs, proj.pipeline.checkpoints);
  assert.equal(cpRes.source, "checkpoint");
  assert.equal(cpRes.isDistinctHistorical, true);
  const fallbackRes = distinctStageAsset(3, [{ name: "only_baked.glb", label: "only_baked", sizeKb: 10, url: "/a.glb" }], []);
  assert.equal(fallbackRes.source, "clay_fallback");
  assert.equal(fallbackRes.isDistinctHistorical, false);

  // Part-First Reverse Lineage dossier works across all 5 stages
  const lineage = buildPartLineage(proj, "btn_a");
  assert.ok(lineage);
  assert.equal(lineage.joint?.id, "press_a");
  assert.equal(lineage.dfm?.min_wall_mm, 0.55);
  assert.match(lineage.stageHeadline(3), /0\.55 mm/);
  assert.match(lineage.stageHeadline(4), /slide joint/);

  // Iteration diff accurately surfaces added/modified parts & parameter changes
  const nextProj = structuredClone(proj);
  nextProj.id = "pocket~v2";
  nextProj.iteration = { projectId: "pocket", number: 2, label: "Thickened A button" };
  nextProj.blueprint.vars.bezel_mm = 2.0;
  nextProj.blueprint.parts[0].size = [10.8, 4.8, 10.8];
  nextProj.blueprint.parts.push({
    ...nextProj.blueprint.parts[0],
    id: "cartridge",
    label: "Game Cartridge",
    pos: [0, 6, 30],
  });
  const diff = computeIterationDiff(nextProj, proj);
  assert.equal(diff.partsAdded.length, 1);
  assert.equal(diff.partsChanged.length, 1);
  assert.equal(diff.varsChanged.length, 1);
  assert.equal(diff.varsChanged[0].key, "bezel_mm");
});

test("scoped SSE isolates projects & same-project runs and replays missed events on Last-Event-ID reconnect", async (t) => {
  const root = scratch(t);
  const dirA = join(root, "alpha");
  const dirB = join(root, "beta");
  mkdirSync(dirA);
  mkdirSync(dirB);
  writeLiveStageFile(dirA, { name: "Alpha", runId: "run-1", stage: 2, phase: "blueprint", status: "running", message: "Alpha r1 s2" });
  writeLiveStageFile(dirB, { name: "Beta", runId: "beta-1", stage: 3, phase: "geometry", status: "running", message: "Beta sculpting" });

  const { server, refreshProjects } = createStudioServer({
    roots: [{ dir: root, workspace: "live" }],
    liveDir: root,
    brainDir: scratch(t),
    projectsDir: scratch(t),
    watch: false,
    seedBrain: false,
    includeRegisteredWorkspaces: false,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  const port = server.address().port;

  const openSse = async (query, headers = {}) => {
    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/api/events?${query}`, { signal: ac.signal, headers });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const readFrames = async (wantCount, timeoutMs = 2500) => {
      const out = [];
      const deadline = Date.now() + timeoutMs;
      while (out.length < wantCount && Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const dataLine = block.split("\n").find((l) => l.startsWith("data: "));
          if (dataLine) out.push(JSON.parse(dataLine.slice(6)));
        }
      }
      return out;
    };
    const close = async () => {
      ac.abort();
      await reader.cancel().catch(() => {});
    };
    return { readFrames, close };
  };

  // 1. Open SSE scoped strictly to project=alpha & run=run-1
  const s1 = await openSse("project=alpha&run=run-1");
  const first = await s1.readFrames(1);
  assert.equal(first[0].type, "connected");
  assert.equal(first[0].scopedProjectId, "alpha");
  assert.equal(first[0].scopedRunId, "run-1");

  // 2. Mutate beta only -> alpha/run-1 listener gets non-hijacking `other_runs`, NOT reload
  writeLiveStageFile(dirB, { name: "Beta", runId: "beta-1", stage: 3, phase: "geometry", status: "running", message: "Beta step 2" });
  refreshProjects("beta/live_stage.json");
  const betaNotice = await s1.readFrames(1);
  assert.equal(betaNotice[0].type, "other_runs");
  assert.equal(betaNotice[0].historyChanged, undefined);
  assert.equal(betaNotice[0].activeRuns.some((r) => r.projectId === "beta"), true);

  // 3. Same project (alpha), matching run-1 -> delivers reload
  writeLiveStageFile(dirA, { name: "Alpha", runId: "run-1", stage: 3, phase: "geometry", status: "running", message: "Alpha r1 s3" });
  refreshProjects("alpha/live_stage.json");
  const r1Reload = await s1.readFrames(1);
  assert.equal(r1Reload[0].type, "reload");
  assert.equal(r1Reload[0].projectRuns.alpha, "run-1");
  const lastSeenEventId = r1Reload[0].eventId;

  // 4. Same project (alpha), DIFFERENT run (run-2) -> run-1 client gets `other_runs`, NOT reload!
  writeLiveStageFile(dirA, { name: "Alpha", runId: "run-2", stage: 4, phase: "look_motion", status: "running", message: "Alpha r2 s4" });
  refreshProjects("alpha/live_stage.json");
  const r2Notice = await s1.readFrames(1);
  assert.equal(r2Notice[0].type, "other_runs");
  assert.equal(r2Notice[0].historyChanged, true);
  assert.equal(r2Notice[0].activeRuns.some((r) => r.projectId === "alpha" && r.runId === "run-2"), true);
  // A second run may finish within the watcher debounce window. A pinned
  // viewer still needs the new history without receiving its playback events.
  writeLiveStageFile(dirA, { name: "Alpha", runId: "run-2", stage: 5, phase: "verify", status: "done", message: "Complete" });
  refreshProjects("alpha/live_stage.json");
  const [finished] = await s1.readFrames(1);
  assert.equal(finished.type, "other_runs");
  assert.equal(finished.historyChanged, true);
  assert.ok(!finished.activeRuns.some(r => r.projectId === "alpha"));
  assert.equal(finished.projectRuns, undefined);
  await s1.close();

  // 5. While disconnected, emit one more run-1 update and one beta update, then reconnect with Last-Event-ID
  writeLiveStageFile(dirA, { name: "Alpha", runId: "run-1", stage: 4, phase: "look_motion", status: "done", message: "Alpha r1 s4 done" });
  refreshProjects("alpha/live_stage.json");
  writeLiveStageFile(dirB, { name: "Beta", runId: "beta-1", stage: 4, phase: "look_motion", status: "running", message: "Beta step 3" });
  refreshProjects("beta/live_stage.json");

  const s2 = await openSse("project=alpha&run=run-1", { "Last-Event-ID": String(lastSeenEventId) });
  // Expect: connected + ONLY the 1 missed alpha/run-1 reload (skipping run-2 and beta!)
  const replayed = await s2.readFrames(2);
  assert.equal(replayed[0].type, "connected");
  assert.equal(replayed[1].type, "reload");
  assert.equal(replayed[1].projectRuns.alpha, "run-1");
  assert.ok(replayed[1].eventId > lastSeenEventId);
  await s2.close();

  // Verify /api/project/alpha/diff returns cleanly even without a previous iteration
  const diffRes = await fetch(`http://127.0.0.1:${port}/api/project/alpha/diff`);
  assert.equal(diffRes.status, 200);
  assert.equal((await diffRes.json()).diff, null);
});

test("scrubToStage and poseForScrub are strictly monotonic and deterministic between chapter clicks and scrubs", () => {
  const seen = [];
  for (let p = 0; p <= 100; p++) {
    seen.push(scrubToStage(p));
  }
  for (let p = 1; p <= 100; p++) {
    const prev = seen[p - 1];
    const cur = seen[p];
    assert.ok(cur.stage >= prev.stage, `Stage jumped backward at ${p - 1}->${p}`);
    if (cur.stage === prev.stage) {
      assert.ok(cur.intra >= prev.intra, `Intra jumped backward at ${p - 1}->${p}: ${prev.intra} -> ${cur.intra}`);
    } else {
      // At a chapter boundary, new chapter starts cleanly at intra === 0
      assert.equal(cur.stage, prev.stage + 1, `Skipped chapter at ${p}`);
      assert.equal(cur.intra, 0, `Chapter ${cur.stage} did not start at intra=0 at ${p}`);
    }
  }
  // Backward traversal mirrors exact values
  for (let p = 99; p >= 0; p--) {
    assert.deepEqual(scrubToStage(p), seen[p]);
  }
  for (let s = 1; s <= 5; s++) {
    assert.equal(scrubToStage(stageToScrub(s)).stage, s);
  }
  // Deterministic Geometry click vs scrub: clicking Stage 3 lands at 59 (100% build-up),
  // 58 steps smoothly to 96%, 40 gives 25%, 41 gives 29% — ZERO discontinuities!
  const geomPct = stageToScrub(3);
  assert.equal(geomPct, 59);
  assert.equal(poseForScrub(geomPct).buildUpPct, 100);
  assert.equal(poseForScrub(58).buildUpPct, 96);
  assert.equal(poseForScrub(40).buildUpPct, 25);
  assert.equal(poseForScrub(41).buildUpPct, 29);
  // Blueprint click lands at 20 (0% unpack), 21 unpacks smoothly
  assert.equal(stageToScrub(2), 20);
  assert.equal(poseForScrub(20).blueprintUnpackPct, 0);
  assert.ok(poseForScrub(21).blueprintUnpackPct > 0);
});

test("checkpoints resolve exact A -> B -> A playback URLs, event retries survive, Proof/ECAD stay truthful, and fix briefs match error parts", (t) => {
  const root = scratch(t);
  const folder = join(root, "mold_unit");
  mkdirSync(folder);
  const glbA = join(folder, "a.glb");
  const glbB = join(folder, "b.glb");
  writeFileSync(glbA, "blob-version-A");
  writeFileSync(glbB, "blob-version-B");
  writeFileSync(
    join(folder, "blueprint.json"),
    JSON.stringify({
      name: "mold_unit",
      category: "product",
      units: "mm",
      passed: true,
      fail_count: 0,
      parts: [
        { id: "btn_a", label: "Button A", role: "porthardware", layer: "controls", shape: "cylinder", pos: [0, 0, 0], size: [9.9, 4, 9.9], material_class: "pbt", mass_g: 0.3, aabb: { min: [-5, -2, -5], max: [5, 2, 5] } },
        { id: "leaf_1", label: "Canopy Leaf", role: "foliage", layer: "canopy", shape: "box", pos: [0, 20, 0], size: [12, 1, 8], material_class: "leaf", mass_g: 0.1, aabb: { min: [-6, 19.5, -4], max: [6, 20.5, 4] } },
      ],
      joints: [{ id: "press_a", label: "A", kind: "slide", part_ids: ["btn_a"], range: [0, 0.75] }],
      constraints: [],
    }),
  );
  writeFileSync(
    join(folder, "dfm_report.json"),
    JSON.stringify({
      process: "mold",
      thresholds: { min_wall_mm: 1.2 },
      parts: [{ mesh_name: "btn_a", blueprint_part: "btn_a", tris: 494, min_wall_mm: 0.55, median_wall_mm: 4.4, standing_overhang_pct: 0 }],
    }),
  );
  writeFileSync(join(folder, "pcb_constraints.json"), JSON.stringify({ boards: [{ board_id: "main_pcb" }] }));

  // Record A -> B -> A chronological checkpoints
  writeLiveStageFile(folder, { stage: 3, phase: "geometry", status: "done", runId: "r1", checkpointFile: glbA, message: "Pass A" });
  writeLiveStageFile(folder, { stage: 3, phase: "geometry", status: "done", runId: "r1", checkpointFile: glbB, message: "Pass B" });
  writeLiveStageFile(folder, { stage: 3, phase: "geometry", status: "done", runId: "r1", checkpointFile: glbA, message: "Revert to A" });

  const proj = discoverProjects([{ dir: root, workspace: "live" }])[0];
  assert.equal(proj.pipeline.checkpoints.length, 3);
  assert.equal(proj.pipeline.checkpoints[0].hash, proj.pipeline.checkpoints[2].hash);
  assert.notEqual(proj.pipeline.checkpoints[0].hash, proj.pipeline.checkpoints[1].hash);

  // Playback resolver MUST yield exact A -> B -> A URLs, never collapsing to A -> A -> A!
  const steps = buildRecordedReplaySteps(proj.pipeline);
  assert.equal(steps.length, 3);
  const resolvedUrls = steps.map((st) =>
    distinctStageAsset(st.stage, proj.glbs, proj.pipeline.checkpoints, st.checkpointUrl).url,
  );
  assert.equal(resolvedUrls[0], proj.pipeline.checkpoints[0].url);
  assert.equal(resolvedUrls[1], proj.pipeline.checkpoints[1].url);
  assert.equal(resolvedUrls[2], proj.pipeline.checkpoints[2].url);
  assert.notEqual(resolvedUrls[0], resolvedUrls[1]);
  assert.equal(resolvedUrls[0], resolvedUrls[2]);

  // Event fallback preserves same-phase retries (error -> done), never dropping via `seen`!
  const retrySteps = buildRecordedReplaySteps({
    hasCheckpoints: false,
    hasRecordedHistory: true,
    checkpoints: [],
    stages: [{ id: 3, state: "done", startedAt: "2026-01-01T00:00:00Z" }],
    events: [
      { stage: 3, phase: "sculpt", status: "error", message: "Bake failed" },
      { stage: 3, phase: "sculpt", status: "done", message: "Bake succeeded on retry" },
    ],
  });
  assert.equal(retrySteps.length, 2);
  assert.equal(retrySteps[0].status, "error");
  assert.equal(retrySteps[1].status, "done");

  // DFM process is "mold", unchecked count surfaced, contract-only ECAD & 0-constraint BP are "info"
  const lineage = buildPartLineage(proj, "btn_a");
  assert.match(lineage.stageHeadline(3), /MOLD advisory/);
  assert.doesNotMatch(lineage.stageHeadline(3), /FDM/);
  assert.equal(proj.checkScopes.dfm.unchecked, 1);
  assert.equal(proj.checkScopes.ecad.status, "info");
  assert.equal(proj.checkScopes.blueprint.status, "info");

  // Part with 0 matched checks ("leaf_1") NEVER claims "Verified cleanly"
  const leafLineage = buildPartLineage(proj, "leaf_1");
  assert.match(leafLineage.stageHeadline(5), /No checks for this part/i);
  assert.doesNotMatch(leafLineage.stageHeadline(5), /Verified cleanly/i);

  // Subassembly Proof summary clearly labels root totals
  const subSummary = stageSummaryAndAction(5, proj, null, { id: "lid_display_stack", label: "Lid Display Stack", partIds: ["leaf_1"] });
  assert.match(subSummary.sentence, /Root totals:/);

  // Synthetic ECAD board with 1 short + 3 unconnected -> BOTH scope AND row fail!
  writeFileSync(
    join(folder, "ecad_report.json"),
    JSON.stringify({
      passed: true,
      boards: [{ board_id: "main_pcb", label: "Main PCB", passed: true, drc_errors: 0, shorts_count: 1, unconnected_items: 3, drc_warnings: 0 }],
    }),
  );
  const projEcadFail = discoverProjects([{ dir: root, workspace: "live" }])[0];
  assert.equal(projEcadFail.checkScopes.ecad.status, "fail");
  const ecadRow = projEcadFail.checks.find((c) => c.scope === "ecad");
  assert.equal(ecadRow?.severity, "fail");

  // Passed ECAD report with a failed board and zero counters STILL fails BOTH scope AND row!
  writeFileSync(
    join(folder, "ecad_report.json"),
    JSON.stringify({
      passed: true,
      boards: [{ board_id: "main_pcb", label: "Main PCB", passed: false, drc_errors: 0, shorts_count: 0, unconnected_items: 0, drc_warnings: 0 }],
    }),
  );
  const projEcadBoardFail = discoverProjects([{ dir: root, workspace: "live" }])[0];
  assert.equal(projEcadBoardFail.checkScopes.ecad.status, "fail");
  assert.equal(projEcadBoardFail.checks.find((c) => c.scope === "ecad")?.severity, "fail");

  // DFM per-defect expected / measured / location_mm + exact multi-part ID matching
  writeFileSync(
    join(folder, "dfm_report.json"),
    JSON.stringify({
      process: "mold",
      thresholds: { min_wall_mm: 0.8 },
      parts: [
        { mesh_name: "btn_a", blueprint_part: "btn_a", tris: 494, min_wall_mm: 0.55 },
        { mesh_name: "btn_b", blueprint_part: "btn_b", tris: 494, min_wall_mm: 0.55 },
        { mesh_name: "btn_brightness", blueprint_part: "btn_brightness", tris: 200, min_wall_mm: 0.5 },
      ],
      defects: [
        { severity: "P1", category: "dfm_thin_wall", part: "btn_a", message: "thin wall", measured: 0.55, expected: ">= 0.80 mm", location_mm: [22.8, 11.8, -6.2] },
        { severity: "P1", category: "dfm_thin_wall", part: "btn_b", message: "thin wall", measured: 0.55, expected: ">= 0.80 mm", location_mm: [10.4, 11.8, -1.1] },
        { severity: "P1", category: "dfm_thin_wall", part: "btn_brightness", message: "thin wall", measured: 0.5, expected: ">= 0.80 mm", location_mm: [-2.5, 11.7, -22.6] },
        { severity: "P1", category: "dfm_wide_bore_gap", part: "btn_a <-> deck_top_plate", message: "bore gap 0.50 mm", measured: 0.5, expected: "<= 0.50 mm", location_mm: [27.2, 13.362, -8] },
      ],
    }),
  );
  const projDfm = discoverProjects([{ dir: root, workspace: "live" }])[0];
  const boreCheck = projDfm.checks.find((c) => c.code === "dfm_wide_bore_gap");
  assert.ok(boreCheck);
  assert.equal(boreCheck.measured, "0.50 mm");
  assert.equal(boreCheck.threshold, "≤ 0.50 mm"); // NEVER reversed to >= 0.8 mm!
  assert.deepEqual(boreCheck.location, [27.2, 13.362, -8]);
  assert.deepEqual(boreCheck.partIds, ["btn_a", "deck_top_plate"]);

  // Exact multi-part matcher: btn_b matches ONLY btn_b (NOT btn_brightness); btn_a matches BOTH btn_a and pair!
  const linB = buildPartLineage(projDfm, "btn_b");
  assert.equal(linB.checks.length, 1);
  assert.equal(linB.checks[0].partId, "btn_b");
  const linA = buildPartLineage(projDfm, "btn_a");
  assert.equal(linA.checks.length, 2);
  assert.equal(checkMatchesPart({ partId: "btn_brightness" }, "btn_b"), false);
  assert.equal(checkMatchesPart({ partId: "btn_a <-> deck_top_plate" }, "btn_a"), true);
  assert.equal(checkMatchesPart({ partId: "btn_a <-> deck_top_plate" }, "deck_top_plate"), true);

  // Fix brief never pairs a "lid" error with "Invalid button cutout" ("invalid" contains "lid"!)
  const brief = buildFixBrief(
    { ...proj, pipeline: { ...proj.pipeline, lastGoodGlbUrl: "/api/file/mold_unit/a.glb" } },
    { part: "lid", message: "Lid bake failed", suggestion: "Re-bake lid UV atlas" },
    { id: "btn_col", scope: "geo", severity: "fail", code: "cutout", title: "Invalid button cutout", partId: "btn_a", detail: "Overlap" },
  );
  assert.match(brief, /Lid bake failed/);
  assert.doesNotMatch(brief, /Invalid button cutout/);
  assert.match(brief, /Last Saved Reference Asset/);
  assert.doesNotMatch(brief, /Last Good Reference Asset/);
});

test("checkpoint replay load gate fails immediately on HTTP 404 or bad-GLB parse error without advancing to the next beat, and accepts warm cache hits", () => {
  const simulateReplay = (beats, onRequest) => {
    const tracker = {
      loading: false,
      mountedUrlBase: "/cp/a.glb",
      mountedSeq: 1,
      failedUrlBase: null,
      failedSeq: 0,
      failedReason: null,
    };
    let seq = 1;
    const advanced = [];
    let stoppedError = null;
    for (const beat of beats) {
      const expectedBase = beat.url.split("?")[0];
      const needsNewMount = tracker.mountedUrlBase !== expectedBase;
      const minSeq = needsNewMount ? seq + 1 : tracker.mountedSeq;
      if (needsNewMount) {
        seq++;
        tracker.loading = true;
        onRequest(expectedBase, seq, tracker);
        tracker.loading = false;
      }
      const verdict = evaluateCheckpointLoadState(tracker, beat.url, minSeq);
      if (verdict.status !== "mounted") {
        stoppedError = { beat: beat.label, reason: verdict.reason || "timeout" };
        break;
      }
      advanced.push(beat.label);
    }
    return { advanced, stoppedError };
  };

  // 1. Fast HTTP 404 on beat B while A remains mounted -> fails immediately, ZERO next beat (C never runs!)
  const res404 = simulateReplay(
    [
      { label: "Beat A", url: "/cp/a.glb" },
      { label: "Beat B", url: "/cp/b.glb" },
      { label: "Beat C", url: "/cp/a.glb" },
    ],
    (url, seq, tr) => {
      if (url === "/cp/b.glb") {
        tr.failedUrlBase = url;
        tr.failedSeq = seq;
        tr.failedReason = "HTTP 404 Not Found";
      }
    },
  );
  assert.deepEqual(res404.advanced, ["Beat A"]);
  assert.equal(res404.stoppedError?.beat, "Beat B");
  assert.match(res404.stoppedError?.reason || "", /404/);

  // 2. Fetch 200 OK followed by bad-GLB parse rejection on B while A remains mounted -> fails immediately, ZERO next beat!
  const resBadGlb = simulateReplay(
    [
      { label: "Beat A", url: "/cp/a.glb" },
      { label: "Beat B", url: "/cp/b.glb" },
      { label: "Beat C", url: "/cp/a.glb" },
    ],
    (url, seq, tr) => {
      if (url === "/cp/b.glb") {
        tr.failedUrlBase = url;
        tr.failedSeq = seq;
        tr.failedReason = "Unsupported glTF binary header";
      }
    },
  );
  assert.deepEqual(resBadGlb.advanced, ["Beat A"]);
  assert.equal(resBadGlb.stoppedError?.beat, "Beat B");
  assert.match(resBadGlb.stoppedError?.reason || "", /glTF/i);

  // 3. Valid A -> B (fresh) -> A (warm LRU cache hit) advances cleanly through all 3 beats!
  const resWarm = simulateReplay(
    [
      { label: "Beat A", url: "/cp/a.glb" },
      { label: "Beat B", url: "/cp/b.glb" },
      { label: "Beat A2", url: "/cp/a.glb" },
    ],
    (url, seq, tr) => {
      tr.mountedUrlBase = url;
      tr.mountedSeq = seq;
      tr.failedUrlBase = null;
    },
  );
  assert.deepEqual(resWarm.advanced, ["Beat A", "Beat B", "Beat A2"]);
  assert.equal(resWarm.stoppedError, null);
});

test("Replayed proof follows bytes and entry ID, even on a same-path revert and a legacy recording", (t) => {
  const {folder, load} = sample(t, [event(0, 3, "geometry", "running")]);
  const record = (bytes, task) => {
    const checkpointFile = join(folder, "cafe_raw.glb");
    writeFileSync(checkpointFile, bytes);
    writeLiveStageFile(folder, {stage:3, phase:"geometry", runId:"cafe", status:"running", task, checkpointFile});
  };
  const report = (bytes, count) => writeFileSync(join(folder, "verify_geo.json"), JSON.stringify({
    glb_sha256: createHash("sha256").update(bytes).digest("hex"),
    passed:true, mesh_count:count, watertight_meshes:count,
  }));
  report("A",12);
  record("A","Furniture");
  record("B","First cup");
  report("B",16);
  record("A","Revert");
  const p = load();
  const [first,second,third] = p.pipeline.checkpoints;
  assert.equal(first.url,third.url);
  assert.equal(first.label,"Furniture");
  assert.equal(second.label,"First cup");
  const beats = buildRecordedReplaySteps(p.pipeline);
  const history = beats.map(b => projectAtCheckpoint(p,b.checkpointUrl,b.checkpointId));
  assert.equal(history[0].checkScopes.geo.headline,"12/12 watertight");
  assert.equal(history[0].checks[0].measured,"12/12");
  assert.equal(history[1].checkScopes,undefined);
  assert.equal(history[2].checks.length,0);
  assert.equal(history[2].geoReport,null);
  assert.match(stageSummaryAndAction(3,history[1],null,null).sentence,/First cup · No checks saved/);
  assert.equal(p.checkScopes.geo.headline,"16/16 watertight");
  first.proof.hash="stale";
  assert.equal(projectAtCheckpoint(p,first.url,first.id).checks.length,0);
  delete first.proof;
  assert.match(stageSummaryAndAction(3,projectAtCheckpoint(p,first.url,first.id),null,null).sentence,/No checks saved/);
});

test("Manufacturing counts unique eligible leaves and respects explicit zero-defect reports", () => {
  const blueprint={parts:[{id:"cup",detail_level:"expanded"},{id:"cup__foam",role:"non_manufactured"},{id:"cup__bowl"},{id:"handle"}]};
  const dfmReport={process:"mold",passed:true,defects:[],excluded_parts:["cup__foam"],
    thresholds:{min_wall_mm:0.8},parts:[{blueprint_part:"cup__bowl",min_wall_mm:0.67},{blueprint_part:"cup__bowl"}]};
  const {checkScopes,checks}=buildScopedChecks({blueprint,dfmReport});
  assert.equal(checkScopes.dfm.total,1);
  assert.equal(checkScopes.dfm.excluded,1);
  assert.equal(checkScopes.dfm.unchecked,1);
  assert.equal(checkScopes.dfm.p1,0);
  assert.equal(checks.some(c=>c.scope==="dfm"),false);
  assert.equal(checkScopes.dfm.status,"info");
  dfmReport.parts.push({blueprint_part:"handle"});
  assert.equal(buildScopedChecks({blueprint,dfmReport}).checkScopes.dfm.status,"pass");
});

test("An empty assembly opens on the last usable chapter and follows its first build", () => {
  const pipeline = {stages:[{id:1,state:"done"},{id:2,state:"pending"},{id:5,state:"pending"}]};
  assert.deepEqual(creationEntry({glbs:[],pipeline}), {stage:1,follow:true});
  pipeline.stages[1].state="done";
  assert.deepEqual(creationEntry({glbs:[],pipeline}), {stage:2,follow:true});
  pipeline.stages[2].state="done";
  assert.deepEqual(creationEntry({glbs:[{}],pipeline}), {stage:5,follow:false});
});

test("Live selection does not flash a child or an intermediate root over an assembly", () => {
  const p = {pipeline:{active:true}, blueprint:{parts:[{detail_level:"expanded"}]},tomlFile:"cafe.bp.toml",glbs:[{name:"sub/chair_baked.glb"}]};
  assert.equal(primaryBuildAsset(p),undefined);
  p.glbs.push({name:"cafe.glb"});
  assert.equal(primaryBuildAsset(p),undefined);
  p.glbs.push({name:"cafe_raw.glb"});
  assert.equal(primaryBuildAsset(p).name,"cafe_raw.glb");
  p.glbs.unshift({name:"cafe_baked.glb"});
  assert.equal(primaryBuildAsset(p).name,"cafe_baked.glb");
  p.glbs=[{name:"cafe.glb"}];
  p.pipeline.active=false;
  assert.equal(primaryBuildAsset(p).name,"cafe.glb");
});

test("Skip-bake Stage 3 completion never marks Stage 4 or 5 as done ahead of live_stage.json", (t) => {
  const { folder, load } = sample(t, [
    event(0, 1, "concept", "running"),
    event(5, 2, "blueprint", "running"),
    event(10, 3, "geometry", "running"),
    event(12, 3, "geometry", "done"),
  ]);
  writeFileSync(join(folder, "part_raw.glb"), "raw");
  writeFileSync(join(folder, "part_animated.glb"), "unbaked-anim");
  writeFileSync(
    join(folder, "verify_tex.json"),
    JSON.stringify({ passed: true, p0_count: 0, p1_count: 0, estimated_vram_mb: 0, texture_count: 0, draw_calls: 4 }),
  );
  const { pipeline } = load();
  assert.equal(pipeline.stages.length, 5);
  assert.equal(pipeline.stages.find((s) => s.id === 3)?.state, "done");
  assert.equal(pipeline.stages.find((s) => s.id === 4)?.state, "pending");
  assert.equal(pipeline.stages.find((s) => s.id === 5)?.state, "pending");
  assert.equal(pipeline.stages.find((s) => s.id === 4)?.provenance, "pending");
  assert.equal(pipeline.stages.find((s) => s.id === 5)?.provenance, "pending");
});
