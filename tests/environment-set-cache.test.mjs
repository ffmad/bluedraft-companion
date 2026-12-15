import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { stableImageOrder } from "../server/environment-images.mjs";
import { starter } from "../src/environment/document.ts";
import { environmentOptions } from "../server/environment-delivery.mjs";
import {
  pruneCaptures,
  readCapture,
  saveCapture,
  setKey,
  worldDigest,
} from "../server/environment-set-cache.mjs";

const options = (...args) => environmentOptions(["export", "sample", "--out", "set", ...args]);

test("set reuse is private and scoped to the build, renderer and complete travel pose", () => {
  assert.equal(options().cache, undefined);
  assert.throws(() => options("--cache", "set/cached"));
  assert.throws(() => options("--cache", ""));
  const keep = options("--cache", "data", "--seat", "side", "--at", "1", "--speed", "8", "--sync");
  const key = setKey(keep, "bundle1", "renderer");
  assert.equal(key, setKey({ ...keep, out: "other" }, "bundle1", "renderer"));
  for (const other of [
    setKey({ ...keep, split: true }, "bundle1", "renderer"),
    setKey({ ...keep, requireClear: true }, "bundle1", "renderer"),
    setKey(options("--seat", "side", "--at", "1", "--speed", "8"), "bundle1", "renderer"),
    setKey(keep, "bundle2", "renderer"),
    setKey(keep, "bundle1", "renderer2"),
  ])
    assert.notEqual(other, key);
});

test("the digest changes on a same-size in-place model edit even with identical revision metadata", async (t) => {
  const opt = options("--cache", "private");
  const doc = starter("blank");
  const object = {
    id: "a",
    project: "model",
    asset: "sub/fixture.glb",
    label: "Fixture",
    at: [0, 0, 0],
    scale: 1,
    yaw: 0,
  };
  doc.stage.objects = [object, { ...object, id: "b" }];
  const catalog = {
    projects: [
      { id: "sample", tags: ["environment"] },
      { id: "model", primaryGlbUrl: "/api/file/model/primary.glb" },
    ],
  };
  const g = { name: object.asset, url: "/api/file/model/sub/fixture.glb", mtimeMs: 9, sizeKb: 1 };
  let bytes = "AAAA",
    reads = 0;
  t.mock.method(globalThis, "fetch", async (raw, opts) => {
    const url = new URL(raw);
    assert.equal(url.origin, opt.base);
    assert.equal(opts.redirect, "error");
    assert.equal(opts.headers["accept-encoding"], "identity");
    if (url.pathname === "/api/file/sample/environment.bdenv.json") return Response.json(doc);
    if (url.pathname === "/api/project/model") return Response.json({ id: "model", glbs: [g] });
    if (url.pathname === "/api/file/model/sub/fixture.glb") {
      reads++;
      return new Response(bytes);
    }
    throw Error("Unexpected address.");
  });
  const original = await worldDigest(opt, catalog);
  assert.equal(reads, 1);
  bytes = "AAAB";
  assert.notEqual(await worldDigest(opt, catalog), original);
  bytes = "AAAA";
  g.mtimeMs++;
  assert.notEqual(await worldDigest(opt, catalog), original);
  g.mtimeMs--;
  doc.terrain.seed++;
  assert.notEqual(await worldDigest(opt, catalog), original);
  g.url = "https://example.org/fixture.glb";
  await assert.rejects(worldDigest(opt, catalog), /Unsupported/);
  await assert.rejects(worldDigest(opt, { projects: [] }), /Unavailable/);
});

test("cache corruption, mismatched keys and symlinked records never pass verification", async (t) => {
  const cache = await fs.mkdtemp(path.join(os.tmpdir(), "set-cache-test-"));
  t.after(() => fs.rm(cache, { recursive: true, force: true }));
  const opt = options("--cache", cache),
    key = setKey(opt, "source", "renderer");
  const data = { archive: Buffer.from("original archive"), still: Buffer.from("reference still") };
  await saveCapture(opt, key, data);
  assert.deepEqual(await readCapture(opt, key), data);
  const dir = path.join(cache, "environment-sets-v1", key);
  for (const file of ["set.zip", "reference.png"]) {
    await fs.writeFile(path.join(dir, file), "damaged");
    await assert.rejects(readCapture(opt, key), /Damaged/);
    await saveCapture(opt, key, data);
  }
  const proof = path.join(dir, "verified.json");
  await fs.writeFile(proof, JSON.stringify({ key: "other" }));
  await assert.rejects(readCapture(opt, key), /Wrong/);
  await saveCapture(opt, key, data);
  await fs.rename(proof, proof + ".aside");
  await fs.symlink(proof + ".aside", proof);
  await assert.rejects(readCapture(opt, key), /Invalid/);
  await saveCapture(opt, key, data);
  assert.deepEqual(await readCapture(opt, key), data);
});

// Different PNG completion order should not invalidate every frame. Byte
// offsets differ by a digit and the original geometry view is shared.
function exported(order, sparse = false) {
  const data = [Buffer.from("AAAAAAAAAAAA"), Buffer.from("BBBB")];
  const g = Buffer.from("geom");
  const bin = Buffer.concat([g, ...order.map((i) => data[i])]);
  let offset = g.length;
  const json = Buffer.from(
    JSON.stringify({
      asset: { version: "2.0", generator: "THREE.GLTFExporter r180" },
      buffers: [{ byteLength: bin.length }],
      nodes: [{ name: "près du château" }],
      materials: [{ normalTexture: { index: 1 } }],
      textures: [{ source: 0 }, { source: 1 }],
      accessors: [{ bufferView: sparse ? 1 : 0 }],
      images: data.map((_, i) => ({ bufferView: 1 + order.indexOf(i) })),
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: g.length },
        ...order.map((i) => {
          const byteOffset = offset;
          offset += data[i].length;
          return { buffer: 0, byteOffset, byteLength: data[i].length };
        }),
      ],
    }),
  );
  const size = Math.ceil(json.length / 4) * 4;
  const result = Buffer.alloc(28 + size + bin.length, 32);
  [0x46546c67, 2, result.length, size, 0x4e4f534a].forEach((v, i) => result.writeUInt32LE(v, i * 4));
  json.copy(result, 20);
  result.writeUInt32LE(bin.length, size + 20);
  result.writeUInt32LE(0x004e4942, size + 24);
  bin.copy(result, size + 28);
  return result;
}

test("independent async encodes normalize identically and never reorder shared geometry", () => {
  const ordered = exported([0, 1]),
    other = exported([1, 0]),
    shared = exported([1, 0], true);
  assert.notDeepEqual(ordered, other);
  assert.deepEqual(stableImageOrder(other), ordered);
  assert.equal(stableImageOrder(ordered), ordered);
  assert.equal(stableImageOrder(shared), shared);
});

test("archive budget evicts verified old data only, leaving inputs, invalid entries and other caches intact", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "set-prune-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const opt = options("--cache", root, "--cache-mb", "1");
  for (const n of ["0", "-1", "1.5", "Infinity"])
    assert.throws(() => options("--cache", root, "--cache-mb", n));
  assert.throws(() => options("--cache-mb", "1"));
  assert.equal(options("--cache", root).cacheMB, 1024);
  const dir = path.join(root, "environment-sets-v1"),
    input = path.join(root, "input.glb");
  await fs.writeFile(input, "source");
  const keys = ["current", "old", "bad-hash", "mixed", "links", "large"].map((k) => setKey(opt, k, "gpu"));
  const [current, old, bad, mixed, links, large] = keys;
  const valid = { archive: Buffer.alloc(550 * 1024), still: Buffer.from("png") };
  const tiny = { archive: Buffer.from("zip"), still: valid.still };
  assert.equal(await saveCapture(opt, large, { ...valid, archive: Buffer.alloc(1024 * 1024) }), false);
  assert.equal((await pruneCaptures(opt, large)).managed_bytes, 0);
  await saveCapture(opt, current, valid);
  await saveCapture(opt, old, valid);
  for (const key of [bad, mixed, links]) await saveCapture(opt, key, tiny);
  const badFile = path.join(dir, bad, "set.zip"),
    other = path.join(dir, mixed, "unrelated.txt"),
    link = path.join(dir, links, "set.zip");
  await fs.writeFile(badFile, "archive with no valid proof");
  await fs.writeFile(other, "notes");
  await fs.unlink(link);
  await fs.symlink(input, link);
  await fs.mkdir(path.join(root, "companion-shot-v1"));
  await fs.writeFile(path.join(root, "companion-shot-v1", "clip"), "separate");
  const result = await pruneCaptures(opt, current);
  assert.equal(result.evicted, 1);
  assert(result.managed_bytes <= result.limit_bytes);
  assert.deepEqual(await readCapture(opt, current), valid);
  await assert.rejects(fs.stat(path.join(dir, old)), { code: "ENOENT" });
  assert.equal(await fs.readFile(other, "utf8"), "notes");
  assert.equal(await fs.readFile(badFile, "utf8"), "archive with no valid proof");
  assert.equal(await fs.readFile(link, "utf8"), "source");
  assert.equal(await fs.readFile(path.join(root, "companion-shot-v1", "clip"), "utf8"), "separate");
  await assert.rejects(readCapture(opt, "../input.glb"), /Invalid/);
});
