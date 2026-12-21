import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import { DesignBrain } from "@bluedraft/brain/brain.mjs";
import { readLabels, allowsProfile } from "../server/components.mjs";
import { sharp } from "../server/structure.mjs";
import { regions } from "../server/component-groups.mjs";
import { candidates } from "../server/component-study.mjs";
import { componentCommand } from "../server/component-command.mjs";
import { openPartLab } from "../server/component-lab.mjs";
import { contourOf } from "../server/component-contour.mjs";
import { descriptors } from "../server/component-depth.mjs";

async function specimen(w = 192, h = 128) {
  const data = Buffer.alloc(3 * w * h, 240);
  for (let y = Math.round(h * 0.125); y < Math.round(h * 0.875); y++) {
    for (let x = Math.round(w * 0.25); x < Math.round(w * 0.75); x++) {
      const i = (x + y * w) * 3;
      data[i] = x < w / 2 ? 150 : 20;
      data[i + 1] = 30;
      data[i + 2] = 80;
    }
  }
  return sharp(data, { raw: { width: w, height: h, channels: 3 } })
    .png()
    .toBuffer();
}
async function sandbox(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bd-parts-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
test("a label template binds the exact source, solver, grid and unreviewed cells", () => {
  const p = { source: "a" },
    grid = { width: 2, height: 1 };
  const record = {
    format: "bluedraft.part-labels.v1",
    source: "a",
    solver: "b",
    width: 2,
    height: 1,
    labels: [255, 0],
  };
  assert.deepEqual([...readLabels(record, p, grid, "b").labels], [255, 0]);
  for (const overrides of [
    { format: "v2" },
    { source: "c" },
    { solver: "d" },
    { width: 1, height: 2 },
    { labels: [1, -1] },
    { labels: [1, 1.3] },
    { labels: [1] },
  ])
    assert.throws(() => readLabels({ ...record, ...overrides }, p, grid, "b"));
});
test("descriptor byte offsets are respected and partial or excessive grids refused", () => {
  const data = Buffer.alloc(45 + 4 * 384);
  const bytes = data.subarray(1);
  bytes.write("BDPZ");
  bytes.writeUInt32LE(1, 4);
  bytes.writeUInt32LE(1, 8);
  bytes.writeFloatLE(0.75, 44);
  assert.equal(descriptors(bytes).vectors[0], 0.75);
  assert.throws(() => descriptors(bytes.subarray(0, -1)));
  bytes.writeUInt32LE(64, 4);
  assert.throws(() => descriptors(bytes));
});
test("quiet-border extraction lifts a reduced contour into the original pixel coordinates", async () => {
  const width = 1633,
    height = 997;
  const img = sharp(await specimen(width, height));
  const shape = await contourOf({ img, width, height });
  assert.equal(shape.mask.length, width * height);
  assert.ok(Math.abs(shape.bounds.top - height / 8) < 8);
  assert.ok(Math.abs(shape.bounds.height - height * 0.75) < 8);
  assert.ok(Math.abs(shape.bounds.width - width * 0.5) < 8);
  assert.equal(shape.mask[820 + 500 * width], 255);
  assert.equal(shape.mask[1350 + 500 * width], 0);
  assert.equal(await contourOf({ img, width: 4097, height }), undefined);
});
test("touching roles keep separate region IDs; disconnected islands cannot create more support", () => {
  const labels = new Uint8Array(24 * 12);
  for (let y = 1; y < 11; y++) {
    labels.fill(1, y * 24 + 1, y * 24 + 5);
    labels.fill(2, y * 24 + 5, y * 24 + 14);
    labels.fill(1, y * 24 + 18, y * 24 + 22);
  }
  const r = regions(labels, 24, 12);
  assert.deepEqual(
    r.groups.map((g) => g.role),
    [2, 1, 1],
  );
  assert.equal(r.touch.length, 1);
  assert.equal(r.touch[0].pixels, 10);
  const receipt = {
    roles: ["background", "top", "leg"],
    support: [0, 2, 2],
    width: 24,
    height: 12,
    groups: r.groups.map((g) => ({ ...g, triangles: 20 })),
    roleEvidence: [{}, { status: "inferred" }, { status: "inferred" }],
  };
  const demo = {
    snapshot: {
      entries: [{ id: "abc", kind: "component", version: 1, fields: { signals: "top leg" } }],
      withdrawn: [],
    },
  };
  assert.deepEqual(
    candidates(receipt, demo).map((e) => e.role),
    [2, 1],
  );
  receipt.support[1] = 1;
  assert.deepEqual(candidates(receipt, demo), []);
  receipt.support[1] = 4;
  receipt.roleEvidence[1].status = "disputed";
  assert.deepEqual(candidates(receipt, demo), []);
  receipt.roleEvidence[1].status = "inferred";
  demo.snapshot.withdrawn.push("abc");
  assert.deepEqual(candidates(receipt, demo), []);
});
test("private CLI annotations require explicit correction, isolate projects and withdraw on demand", async (t) => {
  const dir = await sandbox(t),
    file = path.join(dir, "source.png"),
    out = path.join(dir, "annotation");
  const brain = new DesignBrain(path.join(dir, "private"), { modelDir: "off" });
  try {
    const call = (cmd, ...args) =>
      componentCommand(brain, [
        cmd,
        "--scope",
        "owner",
        "--project",
        "one",
        ...(cmd === "forget" ? [] : ["--encoder", "cpu"]),
        ...args,
      ]);
    await fs.writeFile(file, await specimen());
    await assert.rejects(call("annotate", "--front", file, "--out", out, "--point", "192,40"), /pixel/);
    await call("annotate", "--front", file, "--out", out, "--point", "60,50");
    await assert.rejects(call("annotate", "--front", file, "--out", out), { code: "EEXIST" });
    const html = await fs.readFile(path.join(out, "index.html"), "utf8");
    const { template } = JSON.parse(html.match(/id="info">(.+?)<\/script>/s)[1]);
    assert.equal((await call("status")).examples, 0);
    assert.deepEqual(template.point, [60, 50]);
    const labels = new Array(template.height * template.width).fill(255);
    labels.fill(0, 0, 10);
    labels.fill(1, labels.length >> 1, (labels.length >> 1) + 8);
    const marks = path.join(dir, "saved.bdparts");
    await fs.writeFile(marks, JSON.stringify({ ...template, roles: ["background", "segment"], labels }));
    const commit = () => call("correct", "--front", file, "--labels", marks);
    assert.equal((await commit()).stored, true);
    assert.deepEqual((await call("status")).roles, { segment: 1 });
    await assert.rejects(commit(), /Stale/);
    const next = path.join(dir, "more");
    await call("annotate", "--front", file, "--out", next);
    const revised = JSON.parse(
      (await fs.readFile(path.join(next, "index.html"), "utf8")).match(/id="info">(.+?)<\/script>/s)[1],
    );
    assert.deepEqual(revised.restored, labels);
    assert.equal(revised.template.namespace, template.namespace);
    assert.notEqual(revised.template.book, template.book);
    assert.equal(revised.template.revision, undefined);
    const more = labels.slice();
    more.fill(2, 22, 26);
    const record = { ...revised.template, roles: ["background", "segment", "rim"], labels: more };
    await fs.writeFile(marks, JSON.stringify({ ...record, namespace: "0".repeat(64) }));
    await assert.rejects(commit(), /wrong project/);
    await fs.writeFile(marks, JSON.stringify(record));
    assert.equal((await commit()).stored, true);
    assert.equal((await call("status")).examples, 1);
    assert.deepEqual((await call("status")).roles, { segment: 1, rim: 1 });
    const other = await componentCommand(brain, [
      "status",
      "--scope",
      "owner",
      "--project",
      "two",
      "--encoder",
      "cpu",
    ]);
    assert.equal(other.examples, 0);
    await assert.rejects(call("forget", "--include-structure", "--source", "example"));
    await call("forget", "--all");
    assert.equal((await call("status")).examples, 0);
    await assert.rejects(call("build", "--front", file, "--out", out, "--isolate"), /Isolation/);
  } finally {
    brain.close();
  }
});
test("local lab scopes each session and refuses unrelated inputs before any save", async (t) => {
  const dir = await sandbox(t),
    out = path.join(dir, "new");
  const mock = {
    status: () => ({ revision: "one", examples: 0, roles: {} }),
    reviews: () => [],
    feedback: () => [],
  };
  const config = { dir: out, project: { spaceProject: "owner", scope: "local" }, encoder: "cpu" };
  const lab = await openPartLab(mock, config);
  try {
    const { origin, hash } = new URL(lab.url);
    const post = (route, data, headers = {}) =>
      fetch(origin + route, {
        method: "POST",
        headers: { origin, "x-bd-session": hash.slice(1), ...headers },
        body: JSON.stringify(data),
      });
    assert.equal((await post("/state", {}, { origin: "null" })).status, 403);
    assert.equal((await post("/state", {}, { "x-bd-session": "expired" })).status, 403);
    assert.equal((await post("/state", {})).status, 200);
    assert.equal((await post("/save", { id: "absent" })).status, 400);
    assert.equal((await post("/photo", {})).status, 400);
    assert.equal((await fetch(origin + "/study")).status, 403);
    assert.ok(!(await (await fetch(origin)).text()).includes(hash.slice(1)));
    assert.deepEqual(await fs.readdir(out), []);
    await assert.rejects(openPartLab(mock, config), { code: "EEXIST" });
  } finally {
    await lab.close();
  }
});
test("white balance and a crop do not make an independent side observation", async () => {
  const w = 240,
    h = 200,
    seed = Buffer.alloc(w * h * 3);
  let k = 134;
  function rng() {
    return (k = (Math.imul(k, 1664525) + 1013904223) >>> 0) >>> 25;
  }
  const pattern = Uint8Array.from({ length: 60 * 50 }, rng);
  for (let i = 0; i < seed.length; i++) {
    const j = Math.floor(i / 3),
      x = j % w,
      y = Math.floor(j / w);
    seed[i] = Math.round(
      30 +
        pattern[Math.floor(y / 4) * 60 + Math.floor(x / 4)] +
        20 * Math.sin(x * 0.1) +
        20 * Math.sin(y * 0.19),
    );
  }
  const image = sharp(seed, { raw: { width: w, height: h, channels: 3 } });
  const rgb = await image.clone().resize(96, 96, { fit: "fill" }).raw().toBuffer();
  const { cropPrint, sameCrop } = await import("@bluedraft/brain/component-crop.mjs");
  const a = cropPrint(rgb);
  for (const gains of [
    [1.25, 1.25, 1.25],
    [1.16, 1, 0.85],
  ]) {
    const variant = await image
      .clone()
      .extract({ left: 12, top: 10, width: 216, height: 180 })
      .resize(96, 96, { fit: "fill" })
      .linear(gains, [4, 0, 0])
      .raw()
      .toBuffer();
    const b = cropPrint(variant);
    assert.ok(sameCrop(a, b));
    assert.ok(sameCrop(a, b, rgb, variant));
    assert.ok(sameCrop(b, a, variant, rgb));
  }
});
test("a solid profile cannot erase a hole, an open gap or a recorded veto", () => {
  assert.equal(allowsProfile({ operation: "retain" }), true);
  assert.equal(allowsProfile({ operation: "sections" }), true);
  for (const op of [
    { operation: "separate" },
    { operation: "revolve" },
    { operation: "unknown" },
    { operation: "retain", cut: true },
    { operation: "retain", reason: "review_veto" },
    { operation: "sections", withheld: [{}] },
    { operation: "sections", gap: {} },
  ])
    assert.equal(allowsProfile(op), false);
});

test("a cross-check preserves the learned shape, flags disagreement, and respects the point", async () => {
  const { compareOutlines, checkedGrid } = await import("../server/component-consensus.mjs");
  const make = (mask) => ({
    roles: ["background", "part"],
    width: 4,
    height: 1,
    scores: mask.flatMap((x) => [1 - x, x]),
    available: true,
    roleEvidence: [{ status: "background" }, { status: "inferred", cells: 2 }],
  });
  const a = make([1, 1, 0, 0]),
    b = make([0, 0, 1, 1]);
  const grid = { raster: { width: 4, height: 1 } };
  const uncertain = compareOutlines(a, b, grid);
  assert.equal(uncertain.mode, "project");
  assert.equal(checkedGrid(a, uncertain).roleEvidence[1].status, "check_subject");
  assert.equal(a.roleEvidence[1].status, "inferred");
  assert.equal(compareOutlines(a, b, grid, [3, 0]).mode, "photo");
  assert.equal(compareOutlines(a, a, grid).reason, "compatible");
  assert.equal(compareOutlines(a, undefined, grid).mode, "project");
});

test("a nested outer depth edge cannot replace an entire project outline", async () => {
  const { compareOutlines } = await import("../server/component-consensus.mjs");
  const w = 12,
    H = 14 * w;
  function grid(r) {
    const scores = [];
    for (let j = 0; j < w * w; j++) {
      const inside = Math.max(Math.abs((j % w) - 5.5), Math.abs(Math.floor(j / w) - 5.5)) < r;
      scores.push(inside ? 0 : 1, inside ? 1 : 0);
    }
    return { available: true, roles: ["background", "surface"], scores, width: w, height: w };
  }
  const file = Buffer.alloc(8 + 4 * H * H);
  file.writeUInt32LE(H, 0);
  file.writeUInt32LE(H, 4);
  const l = grid(2),
    p = grid(4),
    input = { raster: { width: w, height: w } };
  const compare = (point) => compareOutlines(l, p, input, point, file);
  const depth = (grid) => {
    for (let y = 0; y < H; y++)
      for (let x = 0; x < H; x++) {
        const i = Math.floor(y / 14) * w + Math.floor(x / 14);
        file.writeFloatLE(grid.scores[2 * i + 1] + 1, 8 + 4 * (x + y * H));
      }
  };
  assert.equal(compare().mode, "project");
  depth(l);
  assert.equal(compare().mode, "project");
  depth(p);
  assert.equal(compare().reason, "outline_disagreement");
  assert.equal(compare().mode, "project");
  assert.equal(compare([5, 5]).mode, "project");
  file.writeFloatLE(NaN, 8);
  assert.equal(compare().mode, "project");
});

test("public exercises offer labels without importing marks, retired entries or vote counts", async () => {
  const { teachingVocabulary, editor } = await import("../server/component-editor.mjs");
  const all = teachingVocabulary();
  assert.equal(all.length, 72);
  assert.ok(all.every((e) => e.roles.length > 0 && !e.roles.includes("background")));
  const lesson = all.find((e) => e.id === "shoulder-neck-lid");
  assert.ok(lesson.roles.includes("cap"));
  const entry = {
    kind: "component",
    id: "a",
    version: 1,
    fields: { signals: "core | core brace invalid+++ background" },
  };
  const one = (withdrawn) =>
    teachingVocabulary({
      snapshot: { entries: [entry, { ...entry, id: "b", kind: "material" }], withdrawn },
    });
  assert.deepEqual(one([])[0].roles, ["core", "brace"]);
  assert.deepEqual(one(["a"]), []);
  const template = { roles: ["background", "private-test"], labels: [255, 255] };
  const data = JSON.parse(editor({ template }).match(/id="info">(.+?)<\/script>/s)[1]);
  assert.deepEqual(data.template, template);
  assert.deepEqual(data.vocabulary, all);
  assert.ok(!JSON.stringify(data.vocabulary).includes("private-test"));
});
test("a photo-only cross-check cannot override protected refusals", async () => {
  const { compareOutlines } = await import("../server/component-consensus.mjs");
  for (const reason of ["select_subject", "self_evidence", "stale", "unsupported"]) {
    assert.deepEqual(compareOutlines({ available: false, reason }, {}), { mode: "project", reason });
  }
  for (const reason of ["unfamiliar", "insufficient_sources"]) {
    assert.deepEqual(compareOutlines({ available: false, reason }, {}), { mode: "photo", reason });
  }
});

test("a reserved test survives rebuilds and rejects concurrent or older lesson approvals", async (t) => {
  const dir = await sandbox(t),
    out = path.join(dir, "keep");
  const { createHash } = await import("node:crypto");
  let waits,
    writes = 0;
  const mock = {
    status: () => ({ revision: "one", examples: writes, roles: {} }),
    reviews: () => [],
    feedback: () => [],
    async capture(folder) {
      if (waits) {
        waits.began.resolve();
        await waits.pause.promise;
      }
      await fs.mkdir(folder);
      await fs.writeFile(path.join(folder, "review.html"), "<html></html>");
      return { study: true, components: { groups: [] } };
    },
    async learn({ test, preview }) {
      if (preview) return { preview, checked: Boolean(test) };
      writes++;
      return { stored: true, customSource: true };
    },
  };
  const lab = await openPartLab(mock, {
    dir: out,
    project: { spaceProject: "owner", scope: "atelier" },
    encoder: "cpu",
  });
  t.after(() => lab.close());
  const { origin, hash } = new URL(lab.url);
  const post = async (route, body = {}) => {
    const r = await fetch(origin + route, {
      method: "POST",
      headers: { origin, "x-bd-mode": "project", "x-bd-session": hash.slice(1) },
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
    return { status: r.status, ...(await r.json()) };
  };
  const photo = async (color) => {
    const bytes = await sharp({ create: { width: 50, height: 50, channels: 3, background: color } })
      .png()
      .toBuffer();
    const { id, status } = await post("/photo", bytes);
    assert.equal(status, 200);
    return { id, record: { source: createHash("sha256").update(bytes).digest("hex"), book: "one" } };
  };
  const token = async (record, test) => {
    const q = await post("/preview", { ...record, test });
    assert.equal(q.status, 200);
    assert.equal(q.check.checked, Boolean(test));
    return { id: record.id, confirm: q.confirm };
  };
  const a = await photo("red"),
    b = await photo("blue");
  const earlier = await token(a),
    second = await token(a),
    other = await token(b);
  const held = await post("/test", earlier);
  assert.equal(held.status, 200);
  assert.equal((await post("/held")).test.key, held.key);
  assert.ok(!(await post("/state")).state.test);
  for (const before of [earlier, second, other]) assert.equal((await post("/save", before)).status, 400);
  assert.equal((await post("/preview", b)).status, 400);
  const copy = await photo("red");
  assert.equal((await post("/preview", { ...copy, test: held })).status, 400);
  let next = b;
  for (let j = 0; j < 6; j++) {
    const rebuilt = await post("/build", { id: next.id, mode: "project" });
    assert.equal(rebuilt.status, 200);
    next = { ...b, id: rebuilt.id };
  }
  const checked = await token(next, held);
  assert.equal((await post("/release", { ...held, key: "wrong" })).status, 400);
  waits = { began: Promise.withResolvers(), pause: Promise.withResolvers() };
  const running = post("/build", { id: next.id, mode: "project" });
  await waits.began.promise;
  try {
    assert.equal((await post("/release", held)).released, true);
  } finally {
    waits.pause.resolve();
  }
  assert.equal((await running).status, 200);
  assert.equal((await post("/release", held)).released, true);
  assert.equal((await post("/held")).test, undefined);
  assert.equal((await post("/save", checked)).status, 400);
  assert.equal(writes, 0);
  const applied = await post("/save", await token(next));
  assert.equal(applied.status, 200);
  assert.equal(applied.receipt.customSource, true);
  assert.ok(!("source" in applied));
  assert.equal(writes, 1);
});

test("an interior point selects exactly one island across roles, preserving holes and the original edge convention", async () => {
  const { selectIsland } = await import("../server/component-boundary.mjs");
  const picture = ["1111000222", "1111000203", "1111000333", "1111004000", "1111000000"].join("");
  function select(point) {
    const ids = Uint8Array.from(picture, Number),
      mask = Buffer.from(ids.map((x) => (x ? 255 : 0)));
    const n = selectIsland(mask, ids, 10, point, ids.filter(Boolean).length);
    assert.deepEqual(
      [...mask],
      [...ids].map((x) => (x ? 255 : 0)),
    );
    return [n, ids.join("")];
  }
  assert.deepEqual(select([9, 1]), [8, picture.replace(/[14]/g, "0")]);
  assert.deepEqual(select([0, 0]), [20, picture.replace(/[234]/g, "0")]);
  assert.deepEqual(select([8, 1]), [0, "0".repeat(picture.length)]);
});
