import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createPhotoService } from "../server/photo-recognition.mjs";
import { hash } from "../packages/design-brain/embedding.mjs";

// Opaque stand-in for pixels. The fake decoder accepts these bytes only in
// unit tests. Replies are unit vectors in a distinct, hermetic feature space.
function file(n) {
  const b = Buffer.alloc(32);
  b.set([255, 216, 255]);
  b.writeUInt32BE(n, 8);
  return b;
}
function image(n, role) {
  return { dataUrl: "data:image/jpeg;base64," + file(n).toString("base64"), role };
}
async function fixture(t, disk = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bd-library-"));
  const database = disk ? path.join(root, "test.sqlite") : ":memory:";
  const db = new DatabaseSync(database);
  db.exec("PRAGMA foreign_keys=ON;");
  const projects = [],
    events = [],
    groups = new Map();
  const encoder = {
    space: "unit",
    dimensions: 2,
    close() {},
    async encode(bytes, { preview, studyImage }) {
      const n = bytes.readUInt32BE(8);
      events.push(n);
      await encoder.during?.(n);
      const vector = Float32Array.from(n % 2 ? [1, 0] : [0, 1]);
      return {
        space: this.space,
        features: [{ vector }],
        width: 96,
        height: 96,
        pixelKey: "image-" + n,
        rgb: Buffer.alloc(96 * 96 * 3, 128),
        ...(studyImage ? { studyImage: Buffer.from("study-" + n), print: Buffer.alloc(262) } : {}),
        preview: preview ? Buffer.from("redacted-" + n) : undefined,
      };
    },
  };
  const connect = () =>
    createPhotoService(
      { db },
      () => projects,
      (id) => groups.get(id),
      { encoder },
    );
  const api = connect();
  t.after(async () => {
    api.close();
    db.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  async function add(id, n, other = {}) {
    const dir = path.join(root, id);
    const dest = path.join(dir, "refs");
    const name = "photo.jpg",
      filename = path.join(dest, name);
    await fs.mkdir(dest, { recursive: true });
    await fs.writeFile(filename, file(n));
    const p = { id, dir, refs: [{ name }], workspace: "lab", name: id, ...other };
    projects.push(p);
    return { filename, p };
  }
  const search = (i = {}) => api.recognize({ scope: "lab", images: [image(1)], ...i });
  return { api, db, database, events, encoder, projects, groups, add, search, connect };
}

test("a cache hit still checks membership, copy lineage, and file identity", async (t) => {
  const { add, search, events, db, connect } = await fixture(t);
  const { filename, p } = await add("aa", 3);
  await add("private", 5, { workspace: "other" });
  await add("retired", 9, { archived: true });
  assert.equal((await search()).matches[0].build, "aa");
  const warm = await search();
  assert.deepEqual(events, [1, 3, 1]);
  assert.equal(warm.stats.hashed, 0);
  assert.equal(warm.stats.cached, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM photo_signatures WHERE digest=?").get(hash(file(1))).n, 0);
  const reopened = await connect().recognize({ scope: "lab", images: [image(1)] });
  assert.equal(reopened.stats.encoded, 0);
  assert.equal(reopened.stats.hashed, 1);
  const old = await fs.stat(filename);
  await fs.writeFile(filename, file(4));
  await fs.utimes(filename, old.atime, old.mtime);
  const changed = await search();
  assert.equal(changed.stats.encoded, 1);
  assert.equal(changed.status, "no_match");
  p.workspace = "other";
  assert.equal((await search()).compared, 0);
  assert.ok(events.every((n) => [1, 3, 4].includes(n)));
});

test("links, path escapes and a reference folder replaced by a link cannot reuse a cached hit", async (t) => {
  const { search, add, events } = await fixture(t);
  const { filename, p } = await add("aa", 3);
  const other = await add("bb", 5, { workspace: "other" });
  assert.equal((await search()).compared, 1);
  await fs.unlink(filename);
  await fs.symlink(other.filename, filename);
  assert.equal((await search()).stats.skipped, 1);
  await fs.rename(path.dirname(filename), path.join(p.dir, "saved"));
  await fs.symlink(path.dirname(other.filename), path.dirname(filename), "dir");
  assert.equal((await search()).stats.skipped, 1);
  await assert.rejects(search({ assetId: "aa", images: [{ reference: "photo.jpg" }] }), /unavailable/);
  await assert.rejects(search({ assetId: "aa", images: [{ reference: "../bb/refs/photo.jpg" }] }), /Unknown/);
  assert.equal(events.includes(5), false);
});

test("edition, project and exact model constraints are applied before decoding", async (t) => {
  const { add, events, groups, search } = await fixture(t);
  await add("a", 3, { name: "Maker APX200", blueprint: { parts: [{ id: "rim" }] } });
  await add("sibling", 5, { name: "Maker APX210", blueprint: { parts: [{ id: "rim" }] } });
  await add("pin", 7, { iteration: { projectId: "a" } });
  await add("aa", 9, { iteration: { archived: true } });
  groups.set("one", { id: "one", assets: [{ id: "a" }], dependencies: [] });
  await assert.rejects(search({ scope: "all" }));
  await assert.rejects(search({ spaceProject: "missing" }));
  await assert.rejects(search({ spaceProject: "one", assetId: "sibling" }));
  assert.equal((await search({ objective: "original_design" })).status, "off");
  assert.equal(events.length, 0);
  assert.equal((await search({ spaceProject: "one" })).matches[0].build, "a");
  const bound = await search({ objective: "exact_replica", query: "Maker APX200" });
  assert.deepEqual(
    bound.matches.map((m) => m.build),
    ["a"],
  );
  assert.deepEqual(events, [1, 3, 1]);
  const alt = await search({ assetId: "a", images: [{ reference: "photo.jpg" }] });
  assert.deepEqual(
    alt.matches.map((m) => m.build),
    ["sibling"],
  );
  assert.equal(events.includes(7) || events.includes(9), false);
});

test("a project refile or abort during encoding cannot return old-scope results", async (t) => {
  const { add, encoder, search, api } = await fixture(t);
  const { p } = await add("aa", 3);
  encoder.during = (n) => {
    if (n === 3) p.workspace = "hidden";
  };
  await assert.rejects(search(), { status: 409 });
  const controller = new AbortController();
  encoder.during = () => controller.abort();
  await assert.rejects(api.recognize({ scope: "lab", images: [image(1)] }, { signal: controller.signal }), {
    status: 499,
  });
});

test("a partial cold scan is explicit, makes durable progress, and never saves the input", async (t) => {
  const { add, search, db } = await fixture(t);
  const { p } = await add("one", 2);
  for (let n = 3; n <= 131; n++) {
    const name = "p" + n + ".jpg";
    p.refs.push({ name });
    await fs.writeFile(path.join(p.dir, "refs", name), file(n));
  }
  const first = await search();
  assert.equal(first.stats.pending, 2);
  assert.equal(first.stats.encoded, 128);
  const second = await search();
  assert.equal(second.stats.pending, 0);
  assert.equal(second.stats.cached, 128);
  assert.equal(second.stats.encoded, 2);
  assert.equal(db.prepare("SELECT count(*) n FROM photo_signatures").get().n, 130);
});

const draft = {
  scope: "lab",
  action: "save",
  title: "Observe the lip",
  mode: "appearance",
  advice: "Separate profile and light.",
  check: "Inspect edge-on.",
  examples: [image(3, "for"), image(4, "against")],
};

test("explicit local teaching survives a reconnect with correct scope, correction and deletion", async (t) => {
  const { db, groups, api, search, connect } = await fixture(t);
  groups.set("room", { id: "room", assets: [], dependencies: [] });
  const saved = await api.patterns({ ...draft, spaceProject: "room" });
  const ctx = { scope: "lab", spaceProject: "room", id: saved.id };
  assert.deepEqual((await search()).patterns, []);
  assert.deepEqual((await search({ scope: "other", spaceProject: "room" })).patterns, []);
  await assert.rejects(api.patterns({ scope: "lab", action: "read", id: saved.id }), { status: 404 });
  const reloaded = await connect().patterns({ ...ctx, action: "read" });
  assert.equal(reloaded.examples.length, 2);
  assert.equal((await search(ctx)).patterns[0].status, "suggestion");
  const corrected = await api.patterns({
    ...draft,
    ...ctx,
    revision: 1,
    examples: [...saved.examples, image(1, "against")],
  });
  assert.equal(corrected.revision, 2);
  const hit = (await search(ctx)).patterns[0];
  assert.equal(hit.status, "verify");
  assert.equal(hit.reason, "reviewed_against");
  assert.equal(hit.margin, null);
  await assert.rejects(api.patterns({ ...ctx, action: "forget", revision: 1 }), { status: 409 });
  await api.patterns({ ...ctx, action: "forget", revision: 2 });
  assert.equal(db.prepare("SELECT count(*) n FROM construction_examples").get().n, 0);
  assert.deepEqual((await search(ctx)).patterns, []);
});

test("missing, corrupt and incompatible counterexamples cannot promote a hypothesis", async (t) => {
  const { db, api, search } = await fixture(t);
  await assert.rejects(api.patterns({ ...draft, examples: [image(3, "for"), image(3, "against")] }));
  for (const mutation of [
    "DELETE FROM construction_examples",
    "UPDATE construction_examples SET vector=zeroblob(8)",
    'UPDATE construction_examples SET geometry=\'{"parent":{"print":null}}\'',
    "UPDATE construction_examples SET space='retired'",
    "UPDATE construction_examples SET role='for'",
  ]) {
    const saved = await api.patterns(draft);
    db.exec(mutation + " WHERE role='against'");
    const [hit] = (await search()).patterns;
    assert.equal(hit.status, "verify");
    assert.equal(hit.reason, "incomplete_examples");
    assert.equal(hit.margin, null);
    await api.patterns({ scope: "lab", id: saved.id, revision: saved.revision, action: "forget" });
  }
});

test("a selected outline is reviewed, bound to the submitted photo, and scoped like other examples", async (t) => {
  const { api, encoder, search, db } = await fixture(t);
  const mask = new Uint8Array(96 * 96);
  for (let y = 12; y < 80; y++) mask.fill(255, y * 96 + 14, y * 96 + 72);
  const encode = encoder.encode.bind(encoder);
  encoder.encode = async (bytes, options) => ({
    ...(await encode(bytes, options)),
    ...(options.foreground
      ? { foreground: { status: "isolated_single", mask: Buffer.from(mask).toString("base64"), boxes: [] } }
      : {}),
  });
  assert.equal((await search()).queries[0].outline.usable, false);
  const proposal = await api.isolate({ scope: "lab", image: image(1) });
  const selection = { source: proposal.source, mask: proposal.mask };
  const selected = { ...image(1, "for"), selection };
  const result = await search({ images: [selected] });
  assert.equal(result.queries[0].selected, true);
  assert.equal(result.queries[0].outline.usable, true);
  assert.ok(!JSON.stringify(result).includes(selection.mask));
  await assert.rejects(search({ images: [{ ...image(2), selection }] }), /does not match/);
  await assert.rejects(
    search({ images: [{ ...selected, selection: { ...selection, mask: "?" } }] }),
    /does not match/,
  );
  mask.fill(255, 85 * 96 + 80, 96 * 96);
  await assert.rejects(
    search({
      images: [{ ...selected, selection: { ...selection, mask: Buffer.from(mask).toString("base64") } }],
    }),
    /connected/,
  );
  const saved = await api.patterns({
    scope: "lab",
    action: "save",
    title: "Test",
    mode: "outline",
    advice: "Inspect the contour.",
    check: "Does it match?",
    examples: [selected],
  });
  assert.equal(saved.examples[0].selected, true);
  assert.equal((await api.patterns({ scope: "elsewhere", action: "list" })).patterns.length, 0);
  assert.equal(
    (await api.patterns({ scope: "lab", id: saved.id, action: "read" })).examples[0].selected,
    true,
  );
  assert.equal(
    db.prepare("SELECT count(*) n FROM construction_examples WHERE instr(geometry,?)").get(selection.mask).n,
    0,
  );
});

test("An original design request wins over a saved lookup and missing project scope never widens it", async (t) => {
  const { add, events, search, groups } = await fixture(t);
  const { p } = await add("draft", 3, { hasReferenceBrief: true });
  const marker = path.join(p.dir, "reference-intent.json");
  const set = (objective, discover) =>
    fs.writeFile(
      marker,
      JSON.stringify({
        schema: "bluedraft.brief.v1",
        objective,
        discover,
        spaceProject: "one",
      }),
    );
  await set("family_relative", true);
  await add("b", 5, { tags: ["PCB490"] });
  await add("c", 7, { tags: ["PCB490"] });
  groups.set("one", { id: "one", assets: [{ id: "draft" }], dependencies: [{ id: "b" }] });
  const options = { assetId: "draft" };
  assert.equal((await search({ ...options, objective: "original_design" })).status, "off");
  assert.equal((await search({ ...options, discover: false })).status, "off");
  await assert.rejects(search({ ...options, spaceProject: "two" }), /does not match/);
  assert.deepEqual(events, []);
  const r = await search({ ...options, requiredTerms: ["PCB490"] });
  assert.deepEqual(
    r.matches.map((m) => m.build),
    ["b"],
  );
  await set("original_design", false);
  assert.equal((await search(options)).status, "off");
  assert.equal((await search({ ...options, discover: true })).compared, 1);
  await set("exact_replica", true);
  assert.equal((await search({ ...options, objective: "family_relative", query: "PCB492" })).compared, 0);
  p.archived = true;
  await assert.rejects(search(options), { status: 404 });
});

test("A forgotten project does not strand a lesson, expose it, or let a different scope delete it", async (t) => {
  const { db, api, groups } = await fixture(t);
  const spaceProject = "local-study";
  groups.set(spaceProject, { id: spaceProject, assets: [], dependencies: [] });
  const { id, revision } = await api.patterns({ ...draft, spaceProject });
  groups.clear();
  const action = { scope: "lab", spaceProject, id, revision, action: "forget" };
  await assert.rejects(api.patterns({ ...action, action: "read" }), { status: 404 });
  await assert.rejects(api.patterns({ ...action, scope: "other" }), { status: 404 });
  await assert.rejects(api.patterns({ ...action, revision: 0 }), { status: 409 });
  await api.patterns(action);
  assert.equal(db.prepare("SELECT count(*) n FROM construction_examples").get().n, 0);
});

import { photoStore } from "../packages/design-brain/photo-store.mjs";
test("Cold detail index reopens, drops corrupt data and evicts with the associated signature", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const connect = () => photoStore(db, { space: "lab", dimensions: 2, limit: 2 });
  const first = connect();
  const vector = Float32Array.of(1, 0);
  const put = (digest) => ({ digest, pixelKey: digest, vector });
  first.cache([put("a"), put("b")]);
  const { payload } = first.packDetails([{ box: [0, 0.2, 0.52, 0.31], vector }]);
  first.saveDetails([
    { digest: "a", payload },
    { digest: "b", payload },
  ]);
  const next = connect();
  assert.equal(next.detail("a").length, 1);
  assert.ok(next.lookup("a"));
  next.cache([put("c")]);
  assert.equal(next.detail("a").length, 1);
  assert.equal(next.lookup("b"), null);
  assert.equal(next.detail("b"), null);
  db.exec("UPDATE photo_regions SET payload=zeroblob(4)");
  assert.equal(next.detail("a"), null);
});

test("test photos score independently without learning, replays never count, labels cannot steer predictions", async (t) => {
  const { db, api } = await fixture(t);
  const row = await api.patterns(draft);
  const base = { scope: "lab", id: row.id, revision: row.revision, action: "test" };
  const item = (n, expected = "for") => ({ ...image(n), expected });
  const changes = () => db.prepare("SELECT total_changes() n").get().n;
  const before = changes();
  const { results } = await api.patterns({
    ...base,
    trials: [item(7), item(2, "against"), item(7), item(3)],
  });
  assert.deepEqual(
    results.map((x) => x.outcome),
    ["consistent", "consistent", "repeat", "repeat"],
  );
  assert.deepEqual([results[1].predicted, results[1].opponent, results[1].positive], ["against", 1, 0]);
  const reversal = await api.patterns({ ...base, trials: [item(2)] });
  assert.deepEqual(reversal.results[0], { ...results[1], outcome: "contradiction" });
  const flipped = await api.patterns({ ...base, trials: [item(7, "against")] });
  assert.deepEqual(flipped.results[0], { ...results[0], outcome: "contradiction" });
  assert.equal(changes(), before);
  assert.equal(JSON.stringify(flipped).includes("data:"), false);
  await assert.rejects(api.patterns({ ...base, scope: "elsewhere", trials: [item(1)] }), { status: 404 });
  await assert.rejects(api.patterns({ ...base, trials: [item(1, "bad")] }), { status: 400 });
  await assert.rejects(api.patterns({ ...base, trials: [] }), { status: 400 });
  await assert.rejects(api.patterns({ ...base, revision: 0, trials: [item(1)] }), { status: 409 });
});
test("removing the scope or changing the saved revision during a trial blocks the response", async (t) => {
  const { groups, api, encoder, connect } = await fixture(t);
  const group = { id: "room", assets: [], dependencies: [] };
  groups.set("room", group);
  const saved = await api.patterns({ ...draft, spaceProject: "room" });
  const input = {
    scope: "lab",
    spaceProject: "room",
    id: saved.id,
    revision: saved.revision,
    action: "test",
    trials: [{ ...image(1), expected: "for" }],
  };
  encoder.during = () => groups.delete("room");
  await assert.rejects(api.patterns(input), { status: 404 });
  groups.set("room", group);
  encoder.during = () => connect().patterns({ ...input, action: "forget" });
  await assert.rejects(api.patterns(input), { status: 409 });
});
test("local study notes quote untrusted text and omit image bytes, paths and tentative claims", async (t) => {
  const { api, add, search } = await fixture(t);
  const { p } = await add("b21", 9);
  const payload = 'Redirect "here"\u202e';
  await api.patterns({ ...draft, title: payload, advice: "ADVICE", check: "check angle" });
  const r = await search({ includeNote: true, cropSource: true });
  assert.ok(r.note.includes("b21") && r.note.includes("ADVICE"));
  assert.ok(r.note.includes("\\u202e") && !r.note.includes("\u202e"));
  for (const s of [p.dir, p.refs[0].name, r.patterns[0].examples[0].preview, "data:", "/api/", "image-1"])
    assert.equal(r.note.includes(s), false);
  const repeat = await search({ includeNote: true, images: [image(4)] });
  assert.ok(!repeat.note.includes("ADVICE"));
  assert.ok(!(await search()).note);
});
test("reference picker resolves workspace, pins, exclusions and re-filing before releasing previews or studies", async (t) => {
  const { api, groups, events, add, encoder, search, connect } = await fixture(t);
  const foo = await add("blue", 3, { projectId: "lineage" });
  await add("blue-r1", 9, { projectId: "lineage" });
  await add("other", 6, { workspace: "elsewhere" });
  await add("dead", 6, { archived: true });
  await add("green", 7);
  groups.set("studio", { id: "studio", assets: [{ id: "blue" }], dependencies: [{ id: "green" }] });
  const scoped = { scope: "lab", action: "list", spaceProject: "studio" };
  const list = await api.library(scoped);
  assert.deepEqual(
    list.items.map((i) => i.build),
    ["blue", "green"],
  );
  assert.equal(events.length, 0);
  assert.deepEqual(
    (await api.library({ ...scoped, assetId: "green" })).items.map((i) => i.build),
    ["blue"],
  );
  await assert.rejects(api.library({ ...scoped, objective: "original_design" }), { status: 403 });
  for (const build of ["blue-r1", "other", "dead"])
    await assert.rejects(api.library({ ...scoped, build, action: "preview" }), { status: 404 });
  const preview = { ...scoped, build: "blue", action: "preview" };
  const item = (await api.library(preview)).items[0];
  assert.ok(item.preview && item.token && !JSON.stringify(item).includes(foo.p.dir));
  const choice = { ...preview, action: "choose", file: item.file, token: item.token };
  await assert.rejects(api.library({ ...choice, file: "../secret.jpg" }), { status: 404 });
  const result = await api.library(choice);
  assert.equal(result.libraryOrigin, "lineage");
  assert.equal(
    (await search({ images: [{ ...image(1), libraryOrigin: result.libraryOrigin }] })).compared,
    1,
  );
  await fs.writeFile(foo.filename, file(8));
  await assert.rejects(api.library(choice), { status: 409 });
  await fs.writeFile(foo.filename, file(3));
  // Force a decode in a new service, then repeat on the warm one.
  encoder.during = () => (groups.get("studio").assets = []);
  await assert.rejects(connect().library(choice), { status: 409 });
  await assert.rejects(api.library(choice), { status: 404 });
});
test("picker never previews symlinks or returns images for a cancelled request", async (t) => {
  const { api, add, events } = await fixture(t);
  const a = await add("atlas", 1),
    b = await add("other", 2);
  await fs.unlink(a.filename);
  await fs.symlink(b.filename, a.filename);
  const req = { scope: "lab", build: "atlas", action: "preview" };
  assert.deepEqual((await api.library(req)).items, [{ file: "photo.jpg", unavailable: true }]);
  await assert.rejects(api.library(req, { signal: AbortSignal.abort() }), { status: 499 });
  assert.equal(events.length, 0);
});

test("a confirmed projected gap can transfer in a test, with no claim about physical depth", async (t) => {
  const { api, search, encoder } = await fixture(t);
  const pick = async (n, gap, verified = true) => {
    const mask = Buffer.alloc(96 * 96);
    for (let y = 10; y < 86; y++) mask.fill(255, y * 96 + 10, y * 96 + 86);
    if (gap) for (let y = 35; y < 51; y++) mask.fill(0, y * 96 + gap, y * 96 + gap + 12);
    return {
      ...image(n),
      selection: {
        source: hash(file(n)),
        mask: mask.toString("base64"),
        ...(verified ? { reviewedGaps: gap ? 1 : 0 } : {}),
      },
    };
  };
  const support = await pick(13, 68),
    solid = await pick(14, 0);
  const train = {
    ...draft,
    mode: "opening",
    examples: [
      { ...support, role: "for" },
      { ...solid, role: "against" },
    ],
  };
  await assert.rejects(
    api.patterns({ ...train, examples: [train.examples[0], image(16, "against")] }),
    /counterexample 1/,
  );
  const row = await api.patterns(train);
  const q = await pick(19, 41),
    clear = await pick(20, 0),
    uncertain = await pick(21, 40, false);
  const output = await search({ images: [q] });
  assert.equal(output.patterns[0].status, "suggestion");
  assert.equal(output.patterns[0].selected, true);
  assert.equal(output.queries[0].outline.gap.backdropFraction, null);
  const trial = { scope: "lab", id: row.id, revision: row.revision, action: "test" };
  const { results } = await api.patterns({
    ...trial,
    trials: [
      { ...q, expected: "for" },
      { ...clear, expected: "against" },
      { ...uncertain, expected: "for" },
    ],
  });
  assert.deepEqual(
    results.map((r) => r.outcome),
    ["consistent", "consistent", "unresolved"],
  );
  // Optional auto-projection must never masquerade as user confirmation
  // or become independent advice in the primary search/brief.
  const original = encoder.encode;
  const item = image(23);
  const primary = await search({ images: [item], includeNote: true });
  let hint = { status: "isolated_single", mask: q.selection.mask };
  encoder.encode = async function (bytes, opts) {
    const raw = await original.call(this, bytes, opts);
    return opts.foreground ? { ...raw, foreground: hint } : raw;
  };
  const withTrace = await search({ images: [item], includeNote: true, suggestOutline: true });
  assert.equal(withTrace.queries[0].trace.boxes.length, 1);
  assert.equal(withTrace.queries[0].selected, false);
  assert.deepEqual(primary.patterns, withTrace.patterns);
  assert.deepEqual(primary.skipped, withTrace.skipped);
  assert.equal(primary.note, withTrace.note);
  assert.ok(!JSON.stringify(withTrace).includes(hint.mask));
  const support384 = Buffer.alloc(18432, 51).toString("base64");
  hint.support384 = support384;
  const buildRequest = {
    scope: "lab",
    images: [item],
    suggestOutline: true,
    compareOutlines: true,
    modelSupport: true,
    includeNote: true,
  };
  const model = await api.recognize(buildRequest, { desk: true });
  assert.equal(model.queries[0].projectionMask.support384, support384);
  assert.equal(model.queries[0].selected, false);
  assert.deepEqual(model.patterns, primary.patterns);
  assert.deepEqual(model.matches, primary.matches);
  assert.equal(model.note, primary.note);
  assert.ok(!JSON.stringify(await api.recognize(buildRequest)).includes(support384));
  const reviewed = await api.recognize({ ...buildRequest, images: [q] }, { desk: true });
  assert.equal(reviewed.queries[0].selected, true);
  assert.equal(reviewed.queries[0].projectionMask, undefined);
  hint = { status: "ambiguous_multi_object" };
  const contested = await api.recognize(buildRequest, { desk: true });
  assert.notEqual(contested.queries[0].projectionMask?.method, "subject");
  hint = { status: "isolated_single", mask: q.selection.mask };
  const preview = async (expected) =>
    (await api.patterns({ ...trial, suggestOutline: true, trials: [{ ...item, expected }] })).results[0];
  const result = await preview("for");
  assert.equal(result.outcome, "unresolved");
  assert.equal(result.predicted, null);
  assert.equal(result.trace.leans, "for");
  assert.deepEqual(await preview("against"), result);
  hint = { status: "ambiguous_multi_object" };
  const many = await preview("against");
  assert.equal(many.trace.leans, undefined);
  assert.equal(many.trace.state, "ambiguous_multi_object");
  assert.equal((await search({ images: [q], suggestOutline: true })).queries[0].trace, undefined);
  await assert.rejects(search({ images: [{ ...q, selection: { ...q.selection, reviewedGaps: 0 } }] }), {
    status: 409,
  });
});
test("background comparison keeps the default lookup, self exclusions and brief intact and omits the alternate vector", async (t) => {
  const { add, search, encoder, events, db } = await fixture(t);
  await add("first", 3);
  await add("second", 4);
  await add("copy", 1);
  await add("elsewhere", 6, { workspace: "other" });
  const encode = encoder.encode.bind(encoder);
  let count = 0;
  encoder.encode = async (b, o) => {
    const f = await encode(b, o);
    if (o.composition) {
      count++;
      f.composition = {
        state: "applied",
        reason: "cluttered_single_subject",
        box: [0.2, 0.2, 0.45, 0.6],
        vector: Float32Array.of(0, 1),
      };
    }
    return f;
  };
  const base = await search({ includeNote: true });
  const changed = await search({ includeNote: true, reduceBackground: true });
  assert.equal(count, 1);
  assert.equal(events.includes(6), false);
  assert.deepEqual(base.matches, changed.matches);
  assert.equal(base.matches[0].build, "first");
  assert.equal(changed.focus.matches[0].build, "second");
  assert.equal(changed.note, base.note);
  assert.equal(JSON.stringify(changed.focus).includes("vector"), false);
  assert.equal(db.prepare("SELECT count(*) n FROM photo_signatures").get().n, 3);
  assert.equal(base.focus, undefined);
  await assert.rejects(search({ images: [{ ...image(3), view: "detail" }], reduceBackground: true }), {
    status: 400,
  });
});

test("never return a decoded library projection after the file has changed", async (t) => {
  const { api, add, encoder, search, connect } = await fixture(t);
  const local = await add("source", 3);
  const request = { scope: "lab", action: "preview", build: "source" };
  const item = (await api.library(request)).items[0];
  for (const run of [
    () => connect().library(request),
    () => connect().library({ ...request, action: "choose", file: item.file, token: item.token }),
    () => search({ assetId: "source", discover: true, images: [{ reference: item.file }] }),
  ]) {
    await fs.writeFile(local.filename, file(3));
    encoder.during = () => fs.writeFile(local.filename, file(9));
    await assert.rejects(run, { status: 409 });
  }
});

test("a warm scoped snapshot never outlives a correction or reuses a rolled back comparison", async (t) => {
  const { api, db, database, search } = await fixture(t, true);
  db.exec("PRAGMA journal_mode=WAL");
  const { id } = await api.patterns(draft);
  const other = new DatabaseSync(database);
  const verdict = async () => (await search()).patterns[0]?.reason;
  try {
    assert.equal(await verdict(), "supported");
    db.exec("BEGIN; DELETE FROM construction_examples WHERE role='against'");
    assert.equal(await verdict(), "incomplete_examples");
    db.exec("ROLLBACK");
    assert.equal(await verdict(), "supported");
    other.exec("UPDATE construction_examples SET preview=x'0000' WHERE role='against'");
    assert.equal(await verdict(), "incomplete_examples");
    other.prepare("UPDATE construction_patterns SET project='hidden' WHERE id=?").run(id);
    assert.equal(await verdict(), undefined);
    assert.deepEqual((await api.patterns({ scope: "lab", action: "list" })).patterns, []);
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
    other.close();
  }
});

test("a draft method comparison leaves photos unsaved and cannot credit support from its own project", async (t) => {
  const { api, db, search } = await fixture(t);
  const initial = {
    ...draft,
    examples: [image(3, "for"), image(5, "for"), image(4, "against"), image(6, "against")],
  };
  const revisionless = await api.patterns({ ...initial, action: "audit" });
  assert.equal(revisionless.groups.length, 4);
  assert.equal(revisionless.results[0].consistent, 4);
  for (const [i, v] of revisionless.results[0].views.entries()) {
    const { forIndex, againstIndex } = v;
    assert.notEqual(forIndex, i);
    assert.notEqual(againstIndex, i);
    assert.equal(initial.examples[forIndex].role, "for");
    assert.equal(initial.examples[againstIndex].role, "against");
    assert.equal("supportingExample" in v, false);
    assert.equal("opposingExample" in v, false);
  }
  assert.equal(db.prepare("select count(*) n from construction_examples").get().n, 0);
  for (const row of initial.examples.slice(0, 2)) row.libraryOrigin = "do-not-show";
  const saved = await api.patterns(initial);
  const params = { scope: "lab", id: saved.id, revision: saved.revision };
  const report = await api.patterns({ ...params, action: "audit" });
  assert.equal(report.groups.length, 3);
  assert.equal(report.results[0].unresolved, 1);
  assert.ok(!JSON.stringify([report, saved]).includes("do-not-show"));
  const testCase = { ...image(7), expected: "for", libraryOrigin: "do-not-show" };
  const trial = await api.patterns({ ...params, action: "test", trials: [testCase] });
  assert.equal(trial.results[0].outcome, "repeat");
  const [match] = (await search({ images: [testCase] })).patterns;
  assert.equal(match.status, "verify");
  assert.equal(match.reason, "same_lesson_source");
  assert.equal((await search({ images: [image(7)] })).patterns[0].status, "suggestion");
  await assert.rejects(api.patterns({ ...params, revision: 99, action: "audit" }), { status: 409 });
  await assert.rejects(api.patterns({ ...params, scope: "other", action: "audit" }), { status: 404 });
});

test("signature upgrades are lazy and do not grant new reads or rewrite saved examples", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const store = photoStore(db, { space: "lab", dimensions: 2 });
  const vector = Float32Array.of(1, 0);
  const old = Buffer.alloc(262);
  old[0] = 1;
  const pair = Buffer.concat([old, Buffer.alloc(262)]);
  pair[262] = 2;
  const row = { digest: "p", pixelKey: "pic", vector, print: old };
  store.cache([row]);
  assert.equal(store.lookup("p"), null);
  assert.equal(db.prepare("select length(print) bytes from photo_signatures").get().bytes, 262);
  store.cache([{ ...row, print: pair }]);
  assert.equal(store.lookup("p").print.length, 524);
});

import { compareForBrief, livePhotoBrief, photoInstructions, studyNote } from "../server/photo-brief.mjs";
import { saveAssignment, exclusionsFor, excludedOrigins } from "../server/photo-assignments.mjs";
import {
  prepareReferences,
  scopedReferenceOptions,
  referenceInstructions,
} from "../server/reference-brief.mjs";
import { requiredFlags } from "../bin/brain-vision.mjs";

test("assigned angles retain their objection in the handoff and id lookups suppress generic recommendations", async (t) => {
  const { api, search, add, encoder } = await fixture(t);
  await api.patterns({ ...draft, check: "Check\u202e disguise\u2067", advice: "Never pass this advice." });
  const items = [
    { ...image(1), subject: "Frame" },
    { ...image(2), subject: "frame" },
  ];
  const refs = prepareReferences(items);
  const input = { scope: "lab", objective: "family_relative", photoCheck: true, refs: items };
  const reviews = await compareForBrief(api, input, refs);
  assert.deepEqual(
    reviews.map((g) => g.indices),
    [[0, 1]],
  );
  const [g] = livePhotoBrief(reviews, refs);
  assert.equal(g.paired_checks[0].reason, "views_disagree");
  assert(!g.paired_checks[0].hypothesis);
  assert(g.checks.some((step) => step.code === "views_disagree"));
  assert(!JSON.stringify(reviews).includes("Never pass"));
  for (const p of [
    photoInstructions(reviews, refs),
    photoInstructions(reviews, refs, "named"),
    studyNote(reviews[0].result),
    referenceInstructions({ objective: input.objective, relatedProjects: [] }, [
      { file: "ref.jpg", subject: "x\u2067\u202e", view: "front" },
    ]),
  ]) {
    assert(!/[\u202e\u2067]/.test(p));
    assert(!p.includes("Never pass"));
  }
  assert.equal((await search()).patterns[0].status, "suggestion");
  const noId = await search({ requiredTerms: ["Model-02"] });
  assert.equal(noId.patterns[0].reason, "unverified_identity");
  assert(!("advice" in noId.patterns[0]));
  const encode = encoder.encode.bind(encoder);
  encoder.encode = async (bytes, opts) => {
    const r = await encode(bytes, opts);
    if (bytes.readUInt32BE(8) === 6) r.features[0].vector = Float32Array.of(0.6, 0.8);
    return r;
  };
  const other = await search({ images: [image(6)] });
  assert(other.advisoryOnly);
  assert.equal(other.patterns[0].status, "counterexample");
  assert(!("advice" in other.patterns[0]));
  await add("instrument", 11, { tags: ["MK7"] });
  assert.equal(
    (await search({ objective: "exact_replica", query: "3D model MK7, 95mm 2mm 2.4kg 128x55x9mm" })).compared,
    1,
  );
  assert.equal((await search({ objective: "exact_replica", query: "MK70 95mm" })).compared, 0);
  assert.deepEqual(requiredFlags(["--require", " MK7,", "--require", "V-400,box "]), ["MK7", "V-400", "box"]);
  assert.throws(() => requiredFlags(["--require", ", "]), /Expected/);
});

test("saved input mask is hash-bound, excludes the original library lineage and keeps only the author's review", async (t) => {
  const { api, search, add } = await fixture(t);
  const { p, filename } = await add("my-asset", 1, { hasReferenceBrief: true });
  await add("my-library", 3, { tags: ["model"] });
  await add("revised", 5, { iteration: { projectId: "my-library" }, tags: ["model"] });
  await add("other", 7, { tags: ["model"] });
  await add("unconstrained", 11);
  const bytes = Buffer.alloc(96 * 96);
  for (let i = 18; i < 80; i++) bytes.fill(255, 96 * i + 15, 96 * i + 77);
  const original = {
    ...image(1),
    libraryOrigin: "my-library",
    selection: { source: hash(file(1)), mask: bytes.toString("base64") },
  };
  const [{ bytes: _, ...ref }] = prepareReferences([original]);
  ref.file = "photo.jpg";
  const review = saveAssignment(ref, original);
  const marker = {
    schema: "bluedraft.brief.v1",
    objective: "family_relative",
    discover: true,
    references: [review],
    requiredTerms: ["model"],
  };
  const write = () => fs.writeFile(path.join(p.dir, "reference-intent.json"), JSON.stringify(marker));
  await write();
  assert(!/my-library|base64,|data:image|hypothesis/.test(JSON.stringify(marker)));
  const opt = { assetId: p.id, images: [{ reference: ref.file }] };
  const r = await search(opt);
  assert.equal(r.queries[0].selected, true);
  assert.deepEqual(
    r.matches.map((m) => m.build),
    ["other"],
  );
  assert(exclusionsFor([{ result: r }])[excludedOrigins].has("my-library"));
  assert.equal((await search({ ...opt, requiredTerms: [] })).compared, 1);
  assert.equal((await search({ ...opt, requiredTerms: ["missing"] })).compared, 0);
  assert.equal(
    api.study({ scope: "lab", assetId: p.id }).views[0].assignment.selection.mask,
    original.selection.mask,
  );
  await fs.writeFile(filename, file(2));
  await assert.rejects(search(opt), { status: 409 });
  await fs.writeFile(filename, file(1));
  review.review.outline.mask = "bad";
  await write();
  await assert.rejects(search(opt), { status: 409 });
});

test("opening a legacy brief with attachments cannot opt into photo discovery", () => {
  const asset = { id: "legacy" };
  const input = { assetId: asset.id, images: [{ reference: "ref.jpg" }] };
  assert.equal(scopedReferenceOptions(input, asset).discover, false);
  assert.equal(scopedReferenceOptions({ ...input, discover: true }, asset).discover, true);
  assert.equal(scopedReferenceOptions(input, asset, undefined, { directPhotoSearch: true }).discover, true);
});

test("a move or correction during the last subject invalidates every affected group of a brief", async (t) => {
  const { api, encoder, add } = await fixture(t);
  const { p } = await add("related", 3);
  const items = [
    { ...image(1), subject: "first" },
    { ...image(2), subject: "second" },
  ];
  const refs = prepareReferences(items);
  const read = () =>
    compareForBrief(api, { scope: "lab", objective: "family_relative", photoCheck: true, refs: items }, refs);
  assert.equal((await read())[0].result.matches[0].build, p.id);
  encoder.during = async (n) => {
    if (n === 2) p.workspace = "other";
  };
  await assert.rejects(read, { status: 409 });
  encoder.during = undefined;
  const saved = await api.patterns(draft);
  encoder.during = async (n) => {
    if (n === 2)
      await api.patterns({ scope: "lab", action: "forget", id: saved.id, revision: saved.revision });
  };
  await assert.rejects(read, { status: 409 });
});

import { photoContour, packContour, unpackContour } from "../packages/design-brain/photo-contour.mjs";
const ringMask = () => {
  const m = Buffer.alloc(96 * 96);
  for (let i = 12; i < 84; i++) m.fill(255, i * 96 + 18, i * 96 + 77);
  for (let i = 25; i < 69; i++) m.fill(0, i * 96 + 32, i * 96 + 63);
  return m;
};
test("a disposable gallery profile binds only to the requested bytes and retains projected units", () => {
  const rgb = Buffer.alloc(96 * 96 * 3);
  for (const [i, v] of ringMask().entries()) if (v) rgb.fill(190, 3 * i, 3 * i + 3);
  const f = { width: 130, height: 171, rgb };
  const digest = hash(rgb),
    desc = photoContour(f);
  assert(desc.shape.usable && desc.shape.openings.count === 1);
  const encoded = packContour(digest, desc);
  assert(encoded.length <= 100);
  assert.equal(unpackContour("elsewhere", encoded), undefined);
  const read = unpackContour(digest, encoded);
  for (const k of ["rows", "columns", "aspect", "fill", "openings", "box"])
    assert.deepEqual(read.shape[k], desc.shape[k]);
  encoded[17] ^= 16;
  assert.equal(unpackContour(digest, encoded), undefined);
});
test("shape comparison uses one explicit view and excludes every copy and own origin before ranking", async (t) => {
  const { add, api, encoder, search, connect, db } = await fixture(t);
  const run = encoder.encode.bind(encoder);
  encoder.encode = async (bytes, opts) => {
    const f = await run(bytes, opts);
    for (const [i, v] of ringMask().entries()) if (v) f.rgb.fill(8, i * 3, i * 3 + 3);
    return f;
  };
  await add("cloned", 1);
  await add("other-angle", 18, { iteration: { projectId: "cloned" } });
  await add("separate", 3);
  await add("alias", 3);
  await add("private", 4, { workspace: "foreign" });
  await add("second", 2);
  const images = [image(1), image(2)];
  const plain = await search({ images });
  const args = { images, shapeInput: 1, shapeCue: "opening", scope: "lab" };
  const response = await search(args);
  assert.deepEqual(response.matches, plain.matches);
  assert.deepEqual(response.patterns, plain.patterns);
  assert.equal(response.shapeMatch.input, 1);
  const panels = await search({ images, shapePanels: true });
  assert.deepEqual(
    panels.shapePanels.find((p) => p.cue === "opening" && p.input === 1),
    response.shapeMatch,
  );
  assert.deepEqual(panels.patterns, plain.patterns);
  assert(!plain.shapePanels);
  const [lead] = response.shapeMatch.matches;
  assert.equal(lead.score, 1);
  assert(["alias", "separate"].includes(lead.build));
  assert.equal(response.shapeMatch.matches.length, 1);
  assert(!JSON.stringify(response.shapeMatch).includes("print"));
  assert.equal((await search({ ...args, requiredTerms: ["m824"] })).shapeMatch.seen, 0);
  const reopened = connect();
  assert.deepEqual((await reopened.recognize(args)).shapeMatch, response.shapeMatch);
  db.prepare("UPDATE photo_signatures SET contour=zeroblob(18) WHERE digest=?").run(hash(file(3)));
  const recovered = await connect().recognize(args);
  assert.equal(recovered.stats.encoded, 1);
  assert.deepEqual(recovered.shapeMatch, response.shapeMatch);
  await assert.rejects(search({ ...args, shapeInput: 2 }), { status: 400 });
  await assert.rejects(search({ ...args, shapeCue: "clearance" }), { status: 400 });
  await assert.rejects(search({ ...args, images: [images[0], { ...image(2), view: "context" }] }), {
    status: 400,
  });
  const mixed = await search({ images: [{ ...image(1), view: "detail" }, image(2)], shapePanels: true });
  assert.deepEqual(
    mixed.shapePanels.map((p) => p.input),
    [1, 1],
  );
  assert.equal(
    (await search({ ...args, images: [images[0], { ...image(2), view: "detail" }] })).shapeMatch.reason,
    "detail",
  );
  assert.equal((await search({ ...args, discover: false })).shapeMatch, undefined);
});
test("the same library pixels in two projects keep separate hand-reviewed cutouts and parent exclusions", async (t) => {
  const { add, search, db, connect } = await fixture(t);
  const { p } = await add("annotated", 3, { hasReferenceBrief: true });
  await add("same-unreviewed", 3);
  const imageWithReview = (n) => ({
    ...image(n),
    selection: { source: hash(file(n)), mask: ringMask().toString("base64"), reviewedGaps: 1 },
  });
  const ref = saveAssignment({ file: "photo.jpg", sha256: hash(file(3)) }, imageWithReview(3));
  const data = { schema: "bluedraft.brief.v1", objective: "family_relative", references: [ref] };
  const write = () => fs.writeFile(path.join(p.dir, "reference-intent.json"), JSON.stringify(data));
  await write();
  const args = { images: [imageWithReview(1)], shapeCue: "opening" };
  const compared = await search(args);
  assert.deepEqual(
    compared.shapeMatch.matches.map((m) => m.build),
    ["annotated"],
  );
  assert.equal(compared.shapeMatch.matches[0].observation.reviewed, true);
  assert.equal(db.prepare("SELECT length(contour) n FROM photo_signatures").get().n, 22);
  db.prepare("UPDATE photo_signatures SET contour=NULL").run();
  const legacy = connect();
  const pre = await legacy.recognize({ images: args.images, scope: "lab", shapePanels: true });
  assert.equal(pre.stats.staleAssignments, undefined);
  assert.equal(pre.stats.encoded, 0);
  assert.deepEqual(pre.matches, compared.matches);
  assert.deepEqual((await legacy.recognize({ ...args, scope: "lab" })).shapeMatch, compared.shapeMatch);
  ref.review.outline.mask = "bad";
  await write();
  const missing = await search(args);
  assert.equal(missing.shapeMatch.matches.length, 0);
  assert.equal(missing.stats.staleAssignments, 1);
});
test("desk reuses an authorized study without uploading the study photo or voting for its source", async (t) => {
  const { api, add, encoder, events } = await fixture(t);
  const local = await add("source", 3, { projectId: "family" });
  await add("version", 5, { projectId: "family" });
  await add("lookalike", 7);
  const other = await add("private", 9, { workspace: "other" });
  const encode = encoder.encode.bind(encoder);
  encoder.encode = async (bytes, opts) => {
    const f = await encode(bytes, opts);
    if (opts.studyImage) {
      f.print = Buffer.alloc(262);
      f.print[0] = 1;
      f.pixelKey = hash(bytes);
      f.studyImage = file(11);
    }
    return f;
  };
  const req = { scope: "lab", build: "source", action: "preview" };
  const tile = (await api.library(req)).items[0];
  const ref = { build: req.build, file: tile.file, token: tile.token };
  const query = (libraryRef, extra = {}) =>
    api.recognize({ scope: "lab", thumbnails: true, images: [{ libraryRef }], ...extra }, { desk: true });
  await assert.rejects(api.recognize({ scope: "lab", images: [{ libraryRef: ref }] }), { status: 400 });
  await assert.rejects(query({ ...ref, build: other.p.id }), { status: 404 });
  const before = await query(ref);
  assert.deepEqual(
    before.matches.map((v) => v.build),
    ["lookalike"],
  );
  assert.equal(Object.keys(before.thumbnails).length, 1);
  assert.equal(before.picked.libraryRef.signature, hash(file(11)));
  const again = await query(before.picked.libraryRef);
  assert.equal(again.picked, undefined);
  assert.deepEqual(again.matches, before.matches);
  assert.equal(events.includes(9), false);
  assert.equal(events.includes(5), false);
  await assert.rejects(query({ ...ref, signature: "stale" }), { status: 409 });
  const n = events.length;
  const off = await query(ref, { discover: false, objective: "original_design" });
  assert.equal(off.status, "off");
  assert.equal(off.picked, undefined);
  assert.equal(off.thumbnails, undefined);
  assert.equal(events.length, n);
  await fs.writeFile(local.filename, file(13));
  await assert.rejects(query(ref), { status: 409 });
  await fs.writeFile(local.filename, file(3));
  encoder.during = () => {
    local.p.archived = true;
  };
  await assert.rejects(query(ref), { status: 409 });
  await assert.rejects(query(ref), { status: 404 });
});
test("an advisory foreground pass can change the leader without rewriting the first result or consulting excluded copies", async (t) => {
  const { search, add, encoder, events } = await fixture(t);
  await add("first", 3);
  await add("second", 4);
  await add("copy", 1);
  await add("excluded", 6, { workspace: "other" });
  const encode = encoder.encode.bind(encoder);
  const unit = (x) => Float32Array.of(x, Math.sqrt(1 - x * x));
  const probes = [];
  encoder.encode = async (b, o) => {
    const f = await encode(b, o),
      n = b.readUInt32BE(8);
    f.features = [{ vector: unit(n === 3 ? 0.73 : n === 4 ? 0.65 : 1) }];
    if (o.composition) {
      probes.push(n);
      f.composition =
        n === 4
          ? { state: "applied", box: [0.2, 0.2, 0.45, 0.6], vector: unit(0.94) }
          : { state: "unchanged" };
    }
    return f;
  };
  const base = await search({ includeNote: true });
  const r = await search({ includeNote: true, compareSubjects: true });
  assert.deepEqual(r.matches, base.matches);
  assert.equal(r.matches[0].build, "first");
  assert.equal(r.focus.matches[0].build, "second");
  assert.equal(r.focus.changed, true);
  assert.equal(r.focus.tentative, true);
  assert.equal(r.focus.status, "weak_match");
  assert.equal(r.focus.gallery.checked, 2);
  assert.equal(r.focus.matches[0].views[0].framing.whole, 0.65);
  assert.equal(JSON.stringify(r.focus).includes("vector"), false);
  assert.equal(r.note, base.note);
  assert.deepEqual(probes, [1, 3, 4]);
  assert.equal(events.includes(6), false);
});

test("same-tick edits on a coarse volume invalidate gallery hits and in-flight previews", async (t) => {
  const { api, encoder, add, search } = await fixture(t);
  const { filename } = await add("same", 3);
  const lstat = fs.lstat;
  t.mock.method(fs, "lstat", async (name, options) => {
    const stat = await lstat(name, options);
    if (name === filename && options?.bigint) {
      stat.ctimeNs = stat.mtimeNs = 2000000000n;
    }
    return stat;
  });
  assert.equal((await search()).matches[0].build, "same");
  assert.equal((await search()).stats.encoded, 0);
  await fs.writeFile(filename, file(4));
  assert.equal((await search()).status, "no_match");
  encoder.during = () => fs.writeFile(filename, file(5));
  await assert.rejects(api.library({ scope: "lab", action: "preview", build: "same" }), { status: 409 });
});
