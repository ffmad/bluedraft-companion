import fs from "node:fs";
import path from "node:path";
import { parseIteration, projectSeries } from "../src/utils/iterations.ts";
import { humanizeLabel } from "../src/utils/labels.ts";
import { lookFile } from "../packages/design-brain/shaders.mjs";
import runner from "./project-runner.cjs";

// Keep working artifacts inside the owning project's private history, outside
// discovery roots. Never write to samples, the checkout, or an older build.
function historyDir(store, p) {
  const anchor = path.dirname(p.historyRoot || p.dir);
  const key = p.iteration?.projectId || p.id;
  if (p.managed) return path.join(store, "library", key);
  return path.join(store, "history", key + "-" + runner.hash(anchor).slice(0, 16));
}

// Editor-created blueprints each have a persistent local ID, independent of
// display names and hashes. Imported files are never run or used as metadata.
function managedAnchors(store, brain, read) {
  const library = path.join(store, "library");
  if (!fs.lstatSync(library, { throwIfNoEntry: false })?.isDirectory()) return [];
  return fs.readdirSync(library, { withFileTypes: true }).flatMap(entry => {
    if (!entry.isDirectory() || !/^[a-z0-9-]+-[a-f0-9]{12}$/.test(entry.name)) return [];
    const dir = path.join(library, entry.name, "v1");
    const first = read(path.join(dir, "iteration.json"));
    if (first?.projectId !== entry.name || first.number !== 1) return [];
    const meta = brain.getClassification(dir);
    const taxonomy = meta?.taxonomy?.length ? meta.taxonomy : first.taxonomy || [];
    return [{
      id: entry.name, dir, managed: true, workspace: "local", order: 100, tags: [], ...meta, taxonomy,
    }];
  });
}

export function withHistory(projects, store, build, read, brain) {
  const result = [...projects];
  const added = new Set();
  for (const anchor of [...projects, ...managedAnchors(store, brain, read)]) {
    const parent = historyDir(store, anchor);
    if (!fs.lstatSync(parent, { throwIfNoEntry: false })?.isDirectory()) continue;
    const key = anchor.iteration?.projectId || anchor.id;
    const entries = fs.readdirSync(parent, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^v[1-9]\d*$/.test(entry.name)) continue;
      const dir = path.join(parent, entry.name);
      if (added.has(dir)) continue;
      const record = read(path.join(dir, "iteration.json"));
      const iteration = parseIteration(record);
      if (!iteration || iteration.projectId !== key || entry.name !== "v" + iteration.number) continue;
      // An unrelated, unversioned sibling with the same slug can be archived.
      // Only the recorded source can provide this history's classification.
      if (record.anchorId !== anchor.id) continue;
      const root = record.root;
      if (root && (typeof root !== "string" || !root.endsWith(".bp.toml") ||
          !root.split("/").every(part => /^[a-zA-Z0-9 _-][a-zA-Z0-9 _.-]*$/.test(part)))) continue;
      const bp = read(path.join(dir, "blueprint.json"));
      const stage = read(path.join(dir, "live_stage.json"));
      if (iteration.layoutOnly && fs.readdirSync(dir).some(name => name !== "layout.glb" && name.endsWith(".glb")))
        delete iteration.layoutOnly;
      const first = anchor.managed && iteration.number === 1;
      const displayName = first ? anchor.displayName || iteration.title :
        [iteration.title + " V" + iteration.number, iteration.label].filter(Boolean).join(" · ");
      const manifest = build(first ? key : key + "~" + entry.name, dir, bp, root, stage, {
        ...anchor, iteration, displayName, notes: first ? anchor.notes : "",
      });
      manifest.historyRoot = anchor.dir;
      manifest.managed = !!anchor.managed;
      manifest.canDelete = false;
      result.push(manifest);
      added.add(dir);
    }
  }
  return result;
}

export async function packSource(project) {
  const notes = [];
  const knowledge = path.join(project.dir, "knowledge");
  if (project.historyRoot && fs.lstatSync(knowledge, { throwIfNoEntry: false })?.isDirectory()) {
    for (const f of fs.readdirSync(knowledge, { withFileTypes: true }))
      if (f.isFile() && /^[a-zA-Z0-9_-]+\.md$/.test(f.name)) notes.push("knowledge/" + f.name);
  }
  const withLook = pkg => {
    if (!project.look) return pkg;
    const present = pkg.files.find(f => f.path === lookFile);
    if (present && JSON.stringify(JSON.parse(Buffer.from(present.data, "base64"))) === JSON.stringify(project.look)) return pkg;
    return runner.applyChanges(pkg, {[lookFile]: JSON.stringify(project.look,null,2)+"\n"});
  };
  if (project.managed) {
    // Keep the complete portable source (including unreferenced attachments).
    // Editable overlays are part of the next archive revision.
    const digest = project.iteration.sourceRevision;
    if (!/^[0-9a-f]{64}$/.test(digest)) throw Error("Missing project revision");
    const src = path.join(path.dirname(project.dir), digest + ".bdproject");
    const pkg = runner.validate(JSON.parse(fs.readFileSync(src, "utf8")));
    if (pkg.revision !== digest) throw Error("Revision mismatch");
    const edits = Object.create(null);
    const names = new Set([...pkg.files.map(f => f.path).filter(editable), ...notes]);
    for (const name of names) {
      const file = path.join(project.dir, name);
      if (!fs.realpathSync(file).startsWith(fs.realpathSync(project.dir) + path.sep))
        throw Error("Unexpected external file in iteration");
      edits[name] = fs.readFileSync(file, "utf8");
    }
    return withLook(runner.applyChanges(pkg, edits));
  }
  return withLook(await runner.pack(path.join(project.dir, project.tomlFile), notes));
}

// Accept only the same declarative edits as project-runner, even if the client
// submits a completely different archive. Preserve all other source bytes.
export function checkedEdit(base, expected, draft, engine) {
  if (base.revision !== expected) throw Error("The source changed. Reopen it before saving a revision.");
  const old = new Map(base.files.map(f => [f.path, f.sha256]));
  const edits = Object.fromEntries(draft.files.filter(f => old.get(f.path) !== f.sha256)
    .map(f => [f.path, Buffer.from(f.data, "base64").toString("utf8")]));
  const edited = runner.applyChanges(base, edits, engine);
  if (edited.revision !== draft.revision) throw Error("The new revision must extend the same blueprint.");
  return edited;
}

// For an agent's working iteration, carry only the design and its previews.
// Do not carry over pins, QA results, publication state, secrets or symlinks.
const assetDirs = new Set(["sub", "children", "parts", "rooms", "refs", "renders", "textures", "decals", "materials", "assets"]);
function copyAssets(source, dest, nested = false) {
  for (const item of fs.readdirSync(source, { withFileTypes: true })) {
    if (item.name.startsWith(".") || item.name === "node_modules" ||
        (!nested && /^(?:diff|verify|qa)[_-]/i.test(item.name))) continue;
    const input = path.join(source, item.name);
    const output = path.join(dest, item.name);
    if (item.isDirectory() && (nested || assetDirs.has(item.name))) {
      fs.mkdirSync(output, { recursive: true });
      copyAssets(input, output, true);
    } else if (item.isFile() && /(?:\.(?:glb|svg|png|jpe?g|webp|ktx2|wav|ogg)|^blueprint\.json)$/i.test(item.name)) {
      if (!fs.existsSync(output)) fs.copyFileSync(input, output, fs.constants.COPYFILE_FICLONE);
    }
  }
}

function editable(name) {
  return name === lookFile || name.endsWith(".bp.toml") || /^knowledge\/[a-zA-Z0-9_-]+\.md$/.test(name);
}

function saveSource(dir, pkg, managed) {
  if (!pkg) return;
  runner.validate(pkg);
  for (const file of pkg.files) {
    // Reopen the two review inputs beside the blueprint so Rust plan can
    // revalidate them. Edits must still use the archive, never an overlay.
    const reviewInput = file.path === "reference-intent.json" || file.path === "evidence.json";
    if (managed && !editable(file.path) && !reviewInput) continue;
    const target = path.resolve(dir, file.path);
    if (!target.startsWith(dir + path.sep)) throw Error("Invalid project path");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.from(file.data, "base64"), { flag: "wx" });
  }
}

// The Rust revision identifies source bytes. An iteration identifies a design
// milestone, which may also change only the geometry or surface finish.
export function createIteration({ projects, source, store, label, base, pkg = base, result, initial = false }) {
  if (!source || source.archived) throw Error("Choose an active project.");
  const group = projectSeries(projects).find(g => g.iterations.some(i => i.id === source.id));
  const meta = source.iteration;
  const projectId = group?.projectId || meta?.projectId || source.id;
  const siblings = projects.filter(p => p.iteration?.projectId === projectId);
  if (!group && siblings.some(p => p.id !== source.id && !p.archived && p.iteration.originalId !== source.id))
    throw Error("Resolve conflicting iteration identities first.");
  const number = initial ? 1 : Math.max(1, ...siblings.map(p => p.iteration.number)) + 1;
  const parent = historyDir(store, source);
  const target = path.join(parent, "v" + number);
  const anchor = siblings.find(p => p.historyRoot)?.historyRoot || source.historyRoot || source.dir;
  const record = {
    workspace: source.workspace, taxonomy: source.taxonomy,
    projectId, number, originalId: meta?.originalId || (!meta && !initial ? source.id : undefined),
    originalName: meta?.originalName || (!meta && !initial ? source.name : undefined),
    anchorId: initial ? projectId : projects.find(p => p.dir === anchor).id,
    title: group?.title || meta?.title || source.displayName || humanizeLabel(source.name),
    label: String(label || "").trim().slice(0, 100), parentId: initial ? undefined : source.id,
    parentRevision: base?.revision, sourceRevision: pkg?.revision, root: pkg?.root,
    layoutOnly: result ? !result.geo : !!meta?.layoutOnly, createdAt: new Date().toISOString(),
  };
  if (!Number.isSafeInteger(number) || fs.lstatSync(target, { throwIfNoEntry: false }))
    throw Error("History changed. Refresh before saving.");
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const tmp = fs.mkdtempSync(path.join(parent, ".pending-"));
  try {
    // Keep both sides of the first edit available as portable, byte-verified
    // archives even if an external editor later changes the source directory.
    for (const archive of new Set([base, pkg])) {
      if (!archive) continue;
      const file = path.join(parent, archive.revision + ".bdproject");
      if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(archive), { flag: "wx", mode: 0o600 });
    }
    saveSource(tmp, pkg, source.managed);
    if (result) {
      fs.writeFileSync(path.join(tmp, "blueprint.json"), JSON.stringify(result.blueprint));
      fs.writeFileSync(path.join(tmp, "blueprint_2d.svg"), result.svg);
      fs.writeFileSync(path.join(tmp, result.geo ? "model.glb" : "layout.glb"), Buffer.from(result.model, "base64"));
      if (result.geo) fs.writeFileSync(path.join(tmp, "verify_geo.json"), JSON.stringify(result.geo));
    } else copyAssets(source.dir, tmp);
    fs.writeFileSync(path.join(tmp, "iteration.json"), JSON.stringify(record, null, 2), { flag: "wx" });
    fs.renameSync(tmp, target);
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
  return target;
}
