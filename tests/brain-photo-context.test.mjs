import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { DesignBrain } from "../server/brain.mjs";
import { createCatalogProvider } from "../server/studio-server.mjs";
import { scopedReferenceOptions } from "@bluedraft/brain/reference-brief.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-catalog-"));
  const dir = path.join(root, "lab");
  fs.mkdirSync(dir);
  for (const key of ["BLUEDRAFT_SAMPLES_DIR", "BLUEDRAFT_LIVE_DIR"]) {
    const before = process.env[key];
    process.env[key] = "";
    t.after(() => {
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    });
  }
  const brain = new DesignBrain(path.join(root, "brain"), { modelDir: "off" });
  brain.setupProjectWorkspace({ workspace: "lab", name: "Lab", rootDir: dir });
  const encoder = {
    space: "isolated",
    dimensions: 2,
    close() {},
    encode() {
      assert.fail("Opening the photo picker must not scan the collection");
    },
  };
  const provider = createCatalogProvider(brain, {
    projectsDir: path.join(root, "history"),
    photos: { encoder },
  });
  t.after(() => {
    provider.photos.close();
    brain.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const save = (file, v) => fs.writeFileSync(file, JSON.stringify(v));
  function add(name, intent) {
    const folder = path.join(dir, name);
    fs.mkdirSync(path.join(folder, "refs"), { recursive: true });
    save(path.join(folder, "blueprint.json"), {
      name,
      category: "models",
      units: "mm",
      parts: [],
      joints: [],
      envelope: { width: 80, height: 60, depth: 12 },
    });
    if (intent) save(path.join(folder, "reference-intent.json"), { schema: "bluedraft.brief.v1", ...intent });
    return {
      ref: () => fs.writeFileSync(path.join(folder, "refs", "detail.jpg"), "unopened"),
      set: (props) => save(path.join(folder, "bluedraft.meta.json"), { workspace: "lab", ...props }),
    };
  }
  return { brain, add, ...provider };
}

test("project picker honours isolated headless roots and refreshes catalog scope before each query", (t) => {
  const { getProjects, photos, add } = fixture(t);
  assert.deepEqual(getProjects(), []);
  const first = add("one", { objective: "original_design", discover: false });
  first.set({});
  first.ref();
  const context = () => photos.study({ scope: "lab", assetId: "one" });
  assert.equal(context().discover, false);
  assert.equal(context().workspaceAvailable, 0);
  const second = add("two");
  second.set({});
  assert.equal(getProjects().length, 2);
  assert.equal(context().workspaceAvailable, 0);
  second.ref();
  assert.equal(context().workspaceAvailable, 1);
  second.set({ workspace: "outside" });
  assert.equal(context().workspaceAvailable, 0);
  second.set({ archived: true });
  assert.equal(context().workspaceAvailable, 0);
  assert.throws(() => photos.study({ scope: "lab", assetId: "two" }), /out-of-scope/);
  first.set({ archived: true });
  assert.throws(context, /out-of-scope/);
});

test("saved intent cannot opt an explicit original design or managed import into lookup", (t) => {
  const { getProjects, add } = fixture(t);
  const asset = add("one", { objective: "family_relative", discover: true, spaceProject: "old" });
  asset.set({});
  const project = getProjects()[0];
  const scope = (input) => scopedReferenceOptions(input, project, () => "current");
  assert.equal(scope({}).spaceProject, "current");
  assert.equal(scope({ objective: "original_design" }).discover, false);
  assert.equal(scope({ discover: false }).discover, false);
  assert.equal(scope({ objective: "original_design", discover: true }).discover, true);
  assert.throws(() => scope({ spaceProject: "old" }), /does not match/);
  const imported = scopedReferenceOptions({ images: [] }, { ...project, managed: true }, () => undefined);
  assert.equal(imported.discover, false);
  assert.equal(imported.spaceProject, undefined);
  assert.equal(scopedReferenceOptions({}, null).discover, false);
});
