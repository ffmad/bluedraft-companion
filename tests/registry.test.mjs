import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { compose, decodeAsset } from "../server/registry/geometry.mjs";
import { layout } from "../server/registry/layout.mjs";
import { registry } from "../server/registry/projects.mjs";
import { createClient } from "../server/registry/client.mjs";
import runner from "../server/project-runner.cjs";
import { paris, session, kitchen } from "../examples/paris-loft.mjs";
import { parisParts, parisModels, assembleParis } from "../examples/paris-explore.mjs";

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), "bluedraft-mcp-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const table = { id: "table", sizeMm: [1500, 42, 700], baseMm: 740 };
const camera = { id: "camera", asset: "camera", support: "table", positionMm: [160, 100], rotationDeg: 15 };
const assets = new Map([
  ["camera", { size: [148, 84.898, 74.501] }],
  ["coffee", { size: [240.02, 330.997, 336.703] }],
]);
test("a table carries its contents in local coordinates, including rotated edge clearance", () => {
  const { report } = layout([camera, { ...table, positionMm: [400, 50], rotationDeg: 90 }], assets);
  assert.equal(report.valid, true);
  assert.deepEqual(report.models[0].baseCenterMm, [500, 782, -110]);
  assert.equal(report.models[0].rotationDeg, 105);
  assert.equal(report.models[0].edgeMm, 194.866);
  assert.equal(layout([{ ...camera, marginMm: 200 }, table], assets).report.issues[0].kind, "overhang");
  assert.equal(
    layout([{ ...camera, positionMm: [0, 300], rotationDeg: 90 }, table], assets).report.valid,
    false,
  );
  assert.throws(() => layout([{ ...camera, support: "missing" }], assets), /Unknown support/);
  assert.throws(() => layout([{ ...table, support: "table", baseMm: undefined }], assets), /cycle/);
  assert.throws(() => layout([{ ...camera, baseMm: 125 }, table], assets), /real dimensions/);
  assert.throws(() => layout([{ ...table, rotationDeg: Infinity }], assets));
  assert.throws(() => layout([camera, { ...table, support: "camera", baseMm: undefined }], assets), /cycle/);
});

test("Paris fixtures fit, allow true edge contact, and reject overlaps", () => {
  const { report } = layout(kitchen(), assets);
  assert.equal(report.valid, true);
  assert.equal(report.gaps[0].axisGapMm, 247.236);
  const box = { id: "box", sizeMm: [200, 120, 200], support: "table" };
  assert.equal(
    layout([table, box, { ...box, id: "other", positionMm: [200, 0] }], assets).report.valid,
    true,
  );
  assert.equal(
    layout([table, box, { ...box, id: "other", positionMm: [201, 0], rotationDeg: 45 }], assets).report
      .issues[0].kind,
    "overlap",
  );
  assert.throws(() => layout([table, camera, { ...box, support: "camera" }], assets), /rectangular/);
});

test("MCP over stdio searches, inspects, pins, composes, checks bounds and reopens offline", async (t) => {
  const dir = await temp(t);
  const project = "counter-test";
  const raw = await compose("fixture", layout([table], assets).placed, new Map());
  const model = await decodeAsset(raw);
  assert.equal(model.surface, true);
  const slug = "oak-table",
    revision = "5".repeat(64);
  const info = {
    slug,
    revision,
    creator: "author",
    model: "/projects/oak-table/model.glb",
    reusable: true,
    allowDownload: true,
    allowFork: true,
  };
  let hit = 0;
  const server = createServer((req, res) => {
    assert.equal(req.headers.authorization, undefined);
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/registry/v1/models") {
      assert.equal(url.searchParams.get("q"), "oak table");
      res.end(JSON.stringify({ models: [info] }));
    } else if (url.pathname === "/api/registry/v1/models/" + slug) res.end(JSON.stringify(info));
    else if (req.url === "/projects/oak-table/model.glb") {
      hit++;
      res.end(raw);
    } else res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const studio = "http://127.0.0.1:" + server.address().port;
  const env = { ...process.env, BLUEDRAFT_SCENES_DIR: dir, BLUEDRAFT_STUDIO_URL: studio };
  const revisionBefore = await session(async (call, tools) => {
    assert.deepEqual(
      tools.map((t) => t.name),
      [
        "studio_search",
        "studio_inspect",
        "studio_import",
        "project_place",
        "project_validate",
        "project_preview",
      ],
    );
    assert.equal((await call("studio_search", { query: "oak table" })).models[0].slug, slug);
    info.allowFork = false;
    await assert.rejects(call("studio_import", { project, slug }), /view-only/);
    info.allowFork = true;
    info.model = "https://elsewhere.invalid/x";
    await assert.rejects(call("studio_import", { project, slug }), /location/);
    info.model = "/projects/oak-table/model.glb";
    await assert.rejects(call("studio_import", { project, slug, revision: "2".repeat(64) }), /changed/);
    assert.equal(hit, 0);
    const inspected = await call("studio_inspect", { slug });
    assert.deepEqual(inspected.measuredMm, [1500, 42, 700]);
    assert.equal(inspected.rectangularTop, true);
    await assert.rejects(call("studio_import", { project, slug, sha256: "0".repeat(64) }), /Content changed/);
    const first = await call("studio_import", { project, slug, sha256: inspected.sha256, revision });
    const items = [
      { id: "table", asset: slug },
      { id: "dish", sizeMm: [80, 20, 80], support: "table" },
    ];
    const v = await call("project_place", { project, items, expectedRevision: first.revision });
    assert.equal(v.saved, true);
    await assert.rejects(
      call("project_place", { project, items, expectedRevision: first.revision }),
      /changed/,
    );
    const rejected = await call("project_place", { project, items: [{ ...items[1], id: "copy" }] });
    assert.equal(rejected.saved, false);
    assert.equal(rejected.issues[0].kind, "overlap");
    const dry = await call("project_place", { project, dryRun: true, remove: ["dish"] });
    assert.equal(dry.saved, false);
    assert.equal(dry.valid, true);
    assert.equal((await call("project_validate", { project })).revision, v.revision);
    const built = await call("project_preview", { project });
    const pkg = runner.validate(JSON.parse(await readFile(built.projectPath, "utf8")));
    assert.equal(pkg.revision, built.revision);
    const mesh = await readFile(built.modelPath);
    assert.equal(runner.hash(mesh), built.modelSha256);
    assert.equal(pkg.files.find((f) => f.path.startsWith("registry/preview-")).sha256, built.modelSha256);
    assert.deepEqual((await decodeAsset(mesh)).size, [1500, 62, 700]);
    assert.match(await readFile(built.viewerPath, "utf8"), /BlueDraft/);
    return built.revision;
  }, env);
  await new Promise((resolve) => server.close(resolve));
  await session(async (call) => {
    const result = await call("project_validate", { project });
    assert.equal(result.revision, revisionBefore);
    assert.equal(result.valid, true);
    assert.equal((await call("project_preview", { project })).revision, revisionBefore);
  }, env);
});

test("scene files reject tampering, path traversal and untrusted URI resources", async (t) => {
  const dir = await temp(t);
  const call = registry({ dir });
  await assert.rejects(call("project_validate", { project: "../danger" }), /identifier/);
  const result = await call("project_place", { project: "safe", items: [table] });
  const archive = JSON.parse(await readFile(result.projectPath));
  await symlink(result.projectPath, join(dir, "link.bdproject"));
  await assert.rejects(call("project_validate", { project: "link" }), /Invalid project/);
  archive.files[0].data = "aGVsbG8=";
  await writeFile(result.projectPath, JSON.stringify(archive));
  await assert.rejects(call("project_validate", { project: "safe" }), /checksum/);
  const modified = await compose("fixture", layout([table], assets).placed, new Map());
  const json = Buffer.from(JSON.stringify({ buffers: [{ uri: "file:///x" }], nodes: [], scenes: [{}] }));
  modified.writeUInt32LE(json.length, 12);
  json.copy(modified, 20);
  await assert.rejects(decodeAsset(modified), /URI/);
  assert.throws(() => createClient("http://example.org"), /HTTPS/);
  assert.throws(() => createClient("https://example.org/other"), /HTTPS/);
});

test(
  "end-to-end Paris loft against a running Studio with the seven Explore seeds",
  { skip: !process.env.BD_TEST_REGISTRY_URL },
  async (t) => {
    const dir = await temp(t);
    const result = await session((call) => paris(call), {
      ...process.env,
      BLUEDRAFT_SCENES_DIR: dir,
      BLUEDRAFT_STUDIO_URL: process.env.BD_TEST_REGISTRY_URL,
    });
    assert.equal(result.valid, true);
    assert.deepEqual(
      result.assets.map((a) => a.slug),
      ["espresso-bd03", "rangefinder-m35"],
    );
    assert.ok(result.models.every((m) => m.edgeMm > 100));
    const glb = await decodeAsset(await readFile(result.modelPath));
    assert.ok(glb.doc.getRoot().listTextures().length >= 8);
    assert.ok(
      glb.doc
        .getRoot()
        .listNodes()
        .some((n) => n.getName().startsWith("machine__")),
    );
    assert.ok(
      glb.doc
        .getRoot()
        .listNodes()
        .some((n) => n.getName().startsWith("rangefinder__")),
    );
  },
);

test("standalone kitchen and tabletop expose usable support areas and interior collisions", async () => {
  const { room, table } = parisParts();
  const part = async (items) =>
    decodeAsset(await compose("part", layout(items, new Map()).placed, new Map()));
  const imported = new Map([
    ["room", await part(room)],
    ["oak", await part(table)],
  ]);
  assert.deepEqual(imported.get("room").plane, {
    name: "floor",
    sizeMm: [4800, 3780],
    centerMm: [0, 32, 40],
  });
  assert.deepEqual(imported.get("oak").plane.sizeMm, [1489.92, 689.92]);
  const shell = { id: "room", asset: "room", positionMm: [0, -40] };
  const desk = { id: "table", asset: "oak", support: "room", positionMm: [0, 345] };
  const cup = { id: "cup", sizeMm: [80, 120, 80], support: "table" };
  const result = layout([shell, desk, cup], imported);
  assert.equal(result.report.valid, true);
  assert.equal(result.placed[2].base, 782);
  const rotated = layout([{ ...shell, rotationDeg: 90 }, desk, cup], imported);
  assert.equal(rotated.report.valid, true);
  assert.deepEqual(rotated.report.models[1].baseCenterMm, [385, 32, -40]);
  const intoCabinets = layout([shell, { ...desk, positionMm: [0, -1420] }], imported);
  assert.equal(intoCabinets.report.issues[0].kind, "overlap");
  const onBevel = layout([shell, desk, { ...cup, positionMm: [708, 0] }], imported);
  assert.equal(onBevel.report.issues[0].kind, "overhang");
});

test(
  "the published Paris scene can be rebuilt from its four Explore models",
  { skip: !process.env.BD_TEST_PARIS_URL },
  async (t) => {
    const dir = await temp(t);
    const output = await session(
      async (call) => {
        const query = { kind: "scene", query: "Paris loft", reusable: true };
        const { models } = await call("studio_search", query);
        const example = models.find((entry) => entry.slug === "paris-loft");
        assert.deepEqual(
          example.components,
          parisModels.map((row) => row[2]),
        );
        assert.ok(models.every((p) => p.kind === "scene"));
        return assembleParis(call, "rebuild-loft");
      },
      { ...process.env, BLUEDRAFT_SCENES_DIR: dir, BLUEDRAFT_STUDIO_URL: process.env.BD_TEST_PARIS_URL },
    );
    assert.deepEqual(
      output.assets.map((a) => a.slug),
      parisModels.map((row) => row[2]),
    );
    assert.deepEqual(
      output.models.map((p) => p.baseCenterMm[1]),
      [0, 32, 782, 782],
    );
    assert.ok(output.valid);
    assert.equal(output.issueCount, 0);
    assert.ok(
      output.gaps.some(
        (g) => g.ids.includes("machine") && g.ids.includes("rangefinder") && g.axisGapMm > 100,
      ),
    );
  },
);
