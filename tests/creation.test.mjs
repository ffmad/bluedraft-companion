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
import { discoverProjects, writeLiveStageFile } from "../server/studio-server.mjs";
import { clock, duration, elapsed, stageAsset, versions } from "../src/utils/creation.ts";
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
test("separate visits to a stage exclude idle time, duplicate progress and unpaired finishes", (t) => {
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
  assert.equal(p.stages[3].durationSec, 37);
  assert.equal(p.stages[3].state, "done");
  assert.equal(p.events[0].stage, 4);
  assert.equal(p.stages[4].durationSec, null);
  assert.equal(p.totalDurationSec, 9015); // wall time is distinct from work per stage
  assert.equal(clock(p.totalDurationSec), "2:30:15");
  assert.equal(clock(0, true), "—");
  assert.equal(clock(null), "—");
  assert.equal(clock(193, true), "≈ 03:13");
});
test("a live rebuild can revisit an earlier stage and its clock only adds measured runs", (t) => {
  const { load } = sample(t, [
    event(0, 3, "sculpt", "running"),
    event(20, 3, "sculpt"),
    event(30, 7, "verify"),
    event(600, 3, "sculpt", "running"),
  ]);
  const { pipeline: p } = load();
  assert.equal(p.currentStage, 3);
  assert.equal(duration(p.stages[2], Date.parse(at(603))), 23);
  assert.equal(elapsed(p, Date.parse(at(603))), 603);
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
test("version picker keeps saved file times separate from assembly roles and excludes sub-parts", () => {
  const models = [
    "watch_baked.glb",
    "watch_animated.glb",
    "watch_raw.glb",
    "watch_raw_v2.glb",
    "sub/dial_baked.glb",
  ].map((name, mtimeMs) => ({ name, mtimeMs }));
  assert.equal(versions(models).length, 4);
  assert.equal(stageAsset(3, models), models[3]);
  assert.equal(stageAsset(5, models), models[0]);
  assert.equal(stageAsset(6, models), models[1]);
  assert.equal(stageAsset(7, models), models[1]);
  assert.equal(stageAsset(0, models), models[0]);
  assert.equal(stageAsset(5, [models.at(-1)]), undefined);
  assert.equal(stageAsset(3, [{ name: "draw.glb" }]), undefined);
  assert.equal(stageAsset(6, [models[0]]), undefined);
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
    for (const name of ["Details", "Brain", "Tools"]) assert.ok(dock.includes('aria-label="' + name + '"'));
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
  for (const key of ["creation-rail", "7/7", "07:00", "Replay", "Build history"]) assert.ok(stage.includes(key), key);
  const panel = await render("CreationPanel", {
    project,
    pipeline,
    stage: 3,
    playing: false,
    activeUrl: project.glbs[0].url,
  });
  for (const key of [
    "Timeline",
    "Model files",
    "Events",
    "01:00",
    "07:00",
    "pocket_raw.glb",
    "Next stage",
    "Previous stage",
  ])
    assert.ok(panel.includes(key), key);
  assert.equal(panel.match(/data-stage-id=/g)?.length, 7);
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
