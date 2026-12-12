import { offlineViewer } from "./preview.mjs";
import { lstat, mkdir, mkdtemp, readFile, writeFile, open, rename, unlink, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir, homedir } from "node:os";
import { randomUUID } from "node:crypto";
import runner from "../project-runner.cjs";
import { createClient } from "./client.mjs";
import { layout, blueprint, fields, id } from "./layout.mjs";
import { check, compose, decodeAsset } from "./geometry.mjs";

const root = "scene.bp.toml";
const lock = "registry/scene.lock.json";
const location = (sha) => "registry/" + sha + ".glb";
const json = (x) => JSON.stringify(x, null, 2) + "\n";
const stat = async (f) =>
  lstat(f).catch((e) => {
    if (e.code !== "ENOENT") throw e;
    return null;
  });

// The .bdproject is the source of truth, also between MCP sessions. Never
// trust file paths from a downloaded model or execute anything in a package.
async function load(path, project) {
  const s = await stat(path);
  if (!s) return { project, items: [], assets: new Map() };
  check(s.isFile() && s.size <= 48 * 1024 * 1024, "Invalid project file");
  const pkg = runner.validate(JSON.parse(await readFile(path, "utf8")));
  const files = new Map(pkg.files.map((f) => [f.path, f]));
  check(pkg.root === root && files.has(lock), "Not a registry scene. Use a different project ID");
  const data = JSON.parse(Buffer.from(files.get(lock).data, "base64"));
  check(
    data.version === 1 && data.project === project && Array.isArray(data.assets) && data.assets.length <= 48,
    "Invalid scene lock or project ID",
  );
  const assets = new Map(),
    decoded = new Map();
  const retained = new Set([root, lock]);
  let decodedSize = 0;
  for (const info of data.assets) {
    const file = files.get(location(info.sha256));
    check(
      file &&
        info.sha256 === file.sha256 &&
        !assets.has(id(info.alias)) &&
        info.allowDownload === true &&
        info.allowFork === true &&
        info.reusable === true,
      "Missing or restricted asset",
    );
    retained.add(file.path);
    if (!decoded.has(file.sha256)) {
      const bytes = Buffer.from(file.data, "base64");
      const asset = await decodeAsset(bytes);
      decodedSize += asset.doc
        .getRoot()
        .listAccessors()
        .reduce((n, a) => n + a.getArray().byteLength, 0);
      check(decodedSize <= 128 * 1024 * 1024, "Too much decoded geometry");
      decoded.set(file.sha256, { bytes, ...asset });
    }
    assets.set(info.alias, { info, ...decoded.get(file.sha256) });
  }
  const { placed } = layout(data.items, assets);
  check(
    files.get(root).sha256 === runner.hash(blueprint(project, placed)),
    "Blueprint changed outside the registry. Keep this edit and choose a new scene ID",
  );
  const notes = {};
  for (const file of files.values()) {
    if (retained.has(file.path) || file.path === "registry/preview-" + files.get(root).sha256 + ".glb")
      continue;
    check(
      /^knowledge\/[a-zA-Z0-9_-]+\.md$/.test(file.path),
      "Unexpected file in scene. Preserving the original archive",
    );
    notes[file.path] = new TextDecoder("utf8", { fatal: true }).decode(Buffer.from(file.data, "base64"));
  }
  return { project, items: data.items, assets, revision: pkg.revision, pkg, notes };
}

async function pack(scene, placed, model) {
  const spec = blueprint(scene.project, placed);
  const files = new Map([
    [root, spec],
    [
      lock,
      json({
        version: 1,
        project: scene.project,
        assets: [...scene.assets.values()].map((a) => a.info),
        items: scene.items,
      }),
    ],
  ]);
  for (const a of scene.assets.values()) files.set(location(a.info.sha256), a.bytes);
  if (model) files.set("registry/preview-" + runner.hash(spec) + ".glb", model);
  const tmp = await mkdtemp(join(tmpdir(), "bd-scene-"));
  try {
    await mkdir(join(tmp, "registry"));
    for (const [file, data] of files) await writeFile(join(tmp, file), data, { flag: "wx", mode: 0o600 });
    const packed = await runner.pack(join(tmp, root), [...files.keys()].slice(1));
    if (scene.pkg?.minEngine !== undefined) {
      packed.minEngine = scene.pkg.minEngine;
      runner.validate(packed);
    }
    return scene.notes && Object.keys(scene.notes).length ? runner.applyChanges(packed, scene.notes) : packed;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

async function atomic(file, bytes) {
  const tmp = file + "-" + randomUUID();
  try {
    await writeFile(tmp, bytes, { flag: "wx", mode: 0o600 });
    await rename(tmp, file);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

const assetsInfo = (scene) =>
  [...scene.assets.values()].map(({ info, size, plane }) => ({
    alias: info.alias,
    slug: info.slug,
    creator: info.creator,
    license: info.license,
    sha256: info.sha256,
    measuredMm: size,
    supportSurface: plane ?? null,
  }));

export function registry(options = {}) {
  const client =
    options.client ??
    createClient(options.studio ?? process.env.BLUEDRAFT_STUDIO_URL ?? "http://127.0.0.1:4180");
  const dir = resolve(
    options.dir ?? process.env.BLUEDRAFT_SCENES_DIR ?? join(homedir(), ".bluedraft", "scenes"),
  );
  return async function call(name, args = {}) {
    if (name === "studio_search") return client.search(args);
    if (name === "studio_inspect") {
      fields(args, ["slug", "revision"]);
      return (await client.resolve(args)).info;
    }
    const allowed = {
      studio_import: ["slug", "alias", "sha256", "revision"],
      project_place: ["items", "remove", "dryRun"],
      project_validate: [],
      project_preview: [],
    };
    check(Object.hasOwn(allowed, name), "Unknown registry tool");
    fields(args, ["project", "expectedRevision", ...allowed[name]]);
    const project = id(args.project),
      path = join(dir, project + ".bdproject");
    const write = name !== "project_validate" && args.dryRun !== true;
    let guard;
    if (write) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      guard = await open(path + ".lock", "wx", 0o600).catch((e) => {
        if (e.code === "EEXIST") throw Error("Another writer is editing this scene");
        throw e;
      });
    }
    try {
      const scene = await load(path, project);
      check(
        args.expectedRevision === undefined || args.expectedRevision === scene.revision,
        "Scene changed. Validate again before editing",
      );
      const result = () => ({
        project,
        projectPath: path,
        revision: scene.revision,
        assets: assetsInfo(scene),
      });
      if (name === "studio_import") {
        const alias = id(args.alias ?? args.slug);
        const prior = scene.assets.get(alias);
        const asset = await client.resolve(args, true);
        if (prior) {
          check(
            prior.info.sha256 === asset.info.sha256 &&
              prior.info.slug === args.slug &&
              prior.info.revision === asset.info.revision &&
              prior.info.studio === asset.info.studio,
            "Alias already pinned. Use a new alias to upgrade explicitly",
          );
          return result();
        }
        check(scene.assets.size < 48, "At most 48 model dependencies");
        asset.info = { ...asset.info, alias };
        scene.assets.set(alias, asset);
        scene.pkg = await pack(scene, layout(scene.items, scene.assets).placed);
      } else if (name === "project_place") {
        const changes = args.items ?? [],
          remove = args.remove ?? [];
        check(
          Array.isArray(changes) &&
            Array.isArray(remove) &&
            (changes.length || remove.length) &&
            (args.dryRun === undefined || typeof args.dryRun === "boolean"),
          "Pass placements or removals",
        );
        const items = new Map(scene.items.map((i) => [i.id, i]));
        const edited = new Set();
        for (const key of remove) check(items.delete(id(key)), "Unknown instance " + key);
        for (const item of changes) {
          check(!edited.has(item.id), "Duplicate edit " + item.id);
          edited.add(item.id);
          items.set(id(item.id), item);
        }
        scene.items = [...items.values()];
        const { placed, report } = layout(scene.items, scene.assets);
        if (!report.valid || args.dryRun === true) return { ...result(), saved: false, ...report };
        scene.pkg = await pack(scene, placed);
        const solved = await runner.render(scene.pkg);
        check(solved.report.constraints, "BlueDraft rejected the layout");
        await atomic(path, JSON.stringify(scene.pkg));
        scene.revision = scene.pkg.revision;
        return { ...result(), saved: true, ...report };
      } else {
        check(scene.pkg, "No such scene. Import a model or place structural parts first");
        const { placed, report } = layout(scene.items, scene.assets);
        const solved = placed.length ? await runner.render(scene.pkg) : null;
        report.constraints = solved?.report.constraints ?? false;
        report.valid = report.valid && report.constraints;
        if (name === "project_validate") return { ...result(), ...report, items: scene.items };
        check(report.valid, "Resolve placement errors or add at least one instance first");
        const model = await compose(project, placed, scene.assets);
        scene.pkg = await pack(scene, placed, model);
        const prefix = project + "-" + scene.pkg.revision.slice(0, 16);
        const modelPath = join(dir, prefix + ".glb"),
          planPath = join(dir, prefix + ".svg");
        const viewerPath = join(dir, prefix + ".html");
        await atomic(viewerPath, await offlineViewer(project, model));
        await atomic(modelPath, model);
        await atomic(planPath, solved.svg);
        await atomic(path, JSON.stringify(scene.pkg));
        scene.revision = scene.pkg.revision;
        return { ...result(), ...report, viewerPath, modelPath, planPath, modelSha256: runner.hash(model) };
      }
      await atomic(path, JSON.stringify(scene.pkg));
      scene.revision = scene.pkg.revision;
      return result();
    } finally {
      if (guard) {
        await guard.close();
        await unlink(path + ".lock");
      }
    }
  };
}
