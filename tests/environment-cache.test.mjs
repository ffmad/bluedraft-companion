import test from "node:test";
import { spawnSync } from "node:child_process";
import { movieArgs, openMovie } from "../server/environment-movie.mjs";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile, writeFile, rm, mkdtemp, mkdir } from "node:fs/promises";
import {
  processFrames,
  restoreAhead,
  openShotCache,
  sha,
  rawStamp,
  frameKey,
  finishKey,
} from "../server/environment-shot-cache.mjs";
import { connectFinisher, openBridge } from "../server/environment-bridge.mjs";

test("full worker build, assets and evaluated samples drive reuse", () => {
  const worker = { backend: "metal", binary_sha256: sha("render") };
  const name = rawStamp(["asset"], {}, worker, true);
  assert.throws(() => rawStamp([], {}, {}), /full renderer/);
  assert.notEqual(name, rawStamp(["asset"], {}, { ...worker, binary_sha256: sha("render2") }, true));
  assert.notEqual(name, rawStamp(["asset2"], {}, worker, true));
  assert.notEqual(name, rawStamp(["asset"], {}, worker, false));
  const f = { frame: 1, out: "new", eye: [1, 0, 0], size: [64, 64], clock_s: 1, strict: true };
  assert.equal(frameKey(name, f), frameKey(name, { ...f, out: "old" }));
  for (const change of [
    { eye: [1 + Number.EPSILON, 0, 0] },
    { strict: false },
    { clock_s: 2 },
    { actors: { a: 1 } },
    { seed: 1 },
    { mask_actors: ["a"] },
    { taa: 2 },
    { light_weights: { a: 0 } },
  ])
    assert.notEqual(frameKey(name, f), frameKey(name, { ...f, ...change }));
  const raw = { png_sha256: "a", depth_sha256: "b" };
  const finished = finishKey("rain", f, raw);
  assert.notEqual(finished, finishKey("sun", f, raw));
  assert.notEqual(finished, finishKey("rain", { ...f, clock_s: 4 }, raw));
  assert.notEqual(finished, finishKey("rain", f, { ...raw, depth_sha256: "c" }));
});

test("local atomic cache detects corruption, isolates projects and respects quota", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bd-shot-cache-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const source = join(root, "set"),
    other = join(root, "other");
  await mkdir(source);
  await mkdir(other);
  const a = await openShotCache(root, source, 1),
    b = await openShotCache(root, other, 1);
  const key = sha("k"),
    data = Buffer.alloc(550000, 91),
    file = join(root, "a.png");
  const info = { hashes: { png: sha(data) } };
  await writeFile(file, data);
  await Promise.all([a.put("finish", key, { png: file }, info), a.put("finish", key, { png: file }, info)]);
  await writeFile(file, "changed");
  const get = (cache) => cache.get("finish", key, { png: file }, () => true);
  assert.equal((await get(b)).reason, "absent");
  assert.deepEqual((await get(a)).hit, info);
  assert.deepEqual(await readFile(file), data);
  await a.put("finish", sha("k2"), { png: file }, info);
  await a.prune();
  assert.equal(a.stats.evicted, 1);
  assert.ok(a.stats.bytes <= 1048576);
  await a.put("finish", key, { png: file }, info);
  const { realpath } = await import("node:fs/promises");
  const dir = join(root, "companion-shot-v1", sha(await realpath(source)), "finish", key);
  await writeFile(join(dir, "png"), "bad");
  assert.equal((await get(a)).reason, "integrity");
  assert.equal((await get(a)).reason, "absent");
  await writeFile(file, "bad");
  await assert.rejects(a.put("finish", key, { png: file }, info), /Changed output/);
  assert.equal((await get(a)).reason, "absent");
  await writeFile(file, data);
  await a.put("finish", key, { png: file }, info);
  await writeFile(join(dir, "entry.json"), "{");
  assert.equal((await get(a)).reason, "integrity");
});

test("private bounded binary bridge rejects unexpected origins, stale and mismatched plates", async (t) => {
  const bridge = await openBridge(1, 1);
  t.after(() => bridge.close());
  const origin = new URL(bridge.url).origin;
  const post = (path, body, from = origin) =>
    fetch(bridge.url + path + "out", {
      method: "POST",
      headers: { "content-type": "image/png", origin: from },
      body,
    });
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const z = Buffer.from([127, 128]);
  await assert.rejects(
    bridge.exchange(png, Buffer.from([0]), () => {}),
    /Mismatched/,
  );
  assert.equal((await fetch(origin + "/")).status, 404);
  let stale;
  const result = await bridge.exchange(png, z, async (path) => {
    stale = path;
    assert.equal(
      (await fetch(bridge.url + path + "rgb", { headers: { origin: "https://invalid.example" } })).status,
      404,
    );
    assert.equal((await post(path, png, "https://invalid.example")).status, 404);
    assert.equal((await post(path, Buffer.alloc(70000))).status, 413);
    await assert.rejects(
      bridge.exchange(png, z, () => {}),
      /pending/,
    );
    assert.deepEqual(Buffer.from(await (await fetch(bridge.url + path + "z")).arrayBuffer()), z);
    assert.equal((await post(path, png)).status, 204);
    assert.equal((await post(path, png)).status, 403);
  });
  assert.deepEqual(result, png);
  assert.equal((await post(stale, png)).status, 404);
  await assert.rejects(
    bridge.exchange(png, z, async (path) => {
      assert.equal((await post(path, Buffer.alloc(70))).status, 400);
    }),
    /Missing weather/,
  );
});

test("streamed scout order matches sequential FFmpeg and failed sequences stay private", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bd-shot-movie-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "frames"));
  function ffmpeg(args) {
    const result = spawnSync("ffmpeg", args, { cwd: root, encoding: "utf8" });
    if (result.error?.code === "ENOENT") return false;
    assert.equal(result.status, 0, result.stderr);
    return true;
  }
  const plan = { fps: 24, frames: 4 };
  if (
    !ffmpeg([
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=96x64:rate=4",
      "-frames:v",
      "4",
      "-start_number",
      "0",
      "frames/f%05d.png",
    ])
  )
    return t.skip("FFmpeg not installed");
  ffmpeg(movieArgs(plan));
  const video = join(root, "motion.mp4");
  const expected = await readFile(video);
  await rm(video);
  const sample = (frame) => ({ frame, out: "frames/f0000" + frame + ".png" });
  const failed = openMovie(root, plan);
  try {
    await failed.submit(sample(2));
    assert.throws(() => failed.submit(sample(2)), /Invalid movie frame/);
    assert.throws(() => failed.submit(sample(1.1)), /Invalid movie frame/);
    await failed.submit(sample(0));
    await assert.rejects(failed.finish(), /Incomplete/);
  } finally {
    await failed.abort();
  }
  for (const path of [video, join(root, ".encoding.mp4")])
    await assert.rejects(readFile(path), { code: "ENOENT" });
  const live = openMovie(root, plan);
  try {
    await Promise.all([3, 1, 0, 2].map((i) => live.submit(sample(i))));
    await assert.rejects(readFile(video), { code: "ENOENT" });
    await live.finish();
    assert.deepEqual(await readFile(video), expected);
  } finally {
    await live.abort();
  }
  await rm(video);
  const warm = openMovie(root, plan, true);
  try {
    await warm.submit(sample(0), true);
    await warm.submit(sample(3), true);
    assert.equal(warm.active, false);
    await assert.rejects(readFile(join(root, ".encoding.mp4")), { code: "ENOENT" });
    await warm.submit(sample(1), false);
    assert.equal(warm.active, true);
    await warm.submit(sample(2), true);
    await warm.finish();
    assert.deepEqual(await readFile(video), expected);
  } finally {
    await warm.abort();
  }
});

test("pruning ignores unowned and mixed-use directories even when names look like cache keys", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bd-shot-prune-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const a = await openShotCache(root, root, 1);
  const parent = join(root, "companion-shot-v1", a.stats.scope, "finish");
  const file = join(root, "source.png"),
    data = Buffer.alloc(530000);
  await writeFile(file, data);
  const key = sha("own");
  await a.put("finish", key, { png: file }, { hashes: { png: sha(data) } });
  const note = join(parent, key, "note.txt");
  await writeFile(note, "preserve this file");
  const loose = join(parent, sha("unmarked"));
  await mkdir(loose);
  await writeFile(join(loose, "png"), Buffer.alloc(1200000));
  await a.prune();
  assert.equal(a.stats.evicted, 0);
  assert.equal(await readFile(note, "utf8"), "preserve this file");
  assert.equal((await readFile(join(loose, "png"))).length, 1200000);
});

test("cache reads stay bounded, retain timeline order and drain when a scout fails", async () => {
  const done = [];
  const order = [];
  let active = 0,
    peak = 0;
  const load = async (frame) => {
    peak = Math.max(peak, ++active);
    await new Promise((r) => setTimeout(r, frame === 0 ? 10 : 1));
    done.push(frame);
    active--;
    if (frame === 2) throw Error("broken");
    return { hit: frame };
  };
  await assert.rejects(async () => {
    for await (const value of restoreAhead([0, 1, 2, 3, 4, 5], load, 3)) order.push(value.hit);
  }, /broken/);
  assert.deepEqual(order, [0, 1]);
  assert.equal(active, 0);
  assert.equal(peak, 3);
  assert.deepEqual(done.sort(), [0, 1, 2, 3, 4]);
  done.length = 0;
  for await (const value of restoreAhead([1, 2], load, 1)) {
    assert.equal(value.hit, 1);
    break;
  }
  assert.deepEqual(done, [1]);
});

test("edits render while verified hits restore, including stale hints and serial delivery", async () => {
  const frames = [0, 1, 2, 3, 4, 5];
  const actual = [],
    drawn = [];
  let inFlight = 0,
    sending = 0;
  const barrier = Promise.withResolvers();
  const lookup = async (frame) => ([1, 2, 4].includes(frame) ? {} : { hit: { response: frame } });
  const draw = async ({ frame }) => {
    assert.equal(++inFlight, 1);
    drawn.push(frame);
    if (frame === 1) await barrier.promise;
    --inFlight;
    return frame;
  };
  const send = async ({ frame }, res) => {
    assert.equal(++sending, 1);
    assert.equal(res, frame);
    if (frame === 0) barrier.resolve();
    await new Promise((r) => setImmediate(r));
    actual.push(frame);
    --sending;
  };
  // 2 was evicted between the initial listing and lookup, 3 arrived meanwhile.
  assert.equal(await processFrames(frames, lookup, 3, (f) => [0, 2, 5].includes(f), draw, send), true);
  assert.deepEqual(drawn, [1, 4, 2]);
  assert.deepEqual(actual.sort(), frames);
});
test("a rejected restore stops both lanes and prevents later frame delivery", async () => {
  let draws = 0;
  const ready = Promise.withResolvers();
  const load = async (f) => {
    if (f === 0) {
      await ready.promise;
      throw Error("disk error");
    }
    return {};
  };
  const draw = async () => {
    draws++;
    ready.resolve();
    await new Promise((r) => setImmediate(r));
    return 1;
  };
  await assert.rejects(
    processFrames(
      [0, 1, 2, 3],
      load,
      2,
      (f) => !f,
      draw,
      () => assert.fail("delivered after failure"),
    ),
    /disk error/,
  );
  assert.equal(draws, 1);
});
test("scouting preserves order and stops before the next lookup", async () => {
  const seen = [];
  const load = async (f) => {
    seen.push(f);
    return {};
  };
  await assert.rejects(
    processFrames(
      [4, 1, 0],
      load,
      1,
      null,
      async () => {
        throw Error("rejected");
      },
      () => {},
    ),
    /rejected/,
  );
  assert.deepEqual(seen, [4]);
});

test("finisher startup overlaps bounded frame metadata, keeps submit order and closes on error", async () => {
  const setup = Promise.withResolvers(),
    received = [];
  let closed = false,
    released = false;
  const queue = connectFinisher(setup.promise, 2);
  await queue.submit("A", 1);
  const full = queue.submit("B", 2).then(() => (released = true));
  await new Promise((r) => setImmediate(r));
  assert.equal(released, false);
  setup.resolve({
    submit: async (...args) => received.push(args),
    close: async () => {
      closed = true;
      return "ok";
    },
  });
  await full;
  await queue.submit("C", 3);
  assert.equal(await queue.close(), "ok");
  assert.equal(closed, true);
  assert.deepEqual(received, [
    ["A", 1],
    ["B", 2],
    ["C", 3],
  ]);
  const fail = connectFinisher(Promise.reject(Error("unavailable")));
  await assert.rejects(fail.close(), /unavailable/);
  let stopped = 0;
  const abandoned = connectFinisher(Promise.resolve({ close: async () => stopped++ }));
  await abandoned.close();
  assert.equal(stopped, 1);
});

test("large plate copies stay independent from the cache even with spaces in their paths", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bd cache proof "));
  t.after(() => rm(root, { force: true, recursive: true }));
  const orig = join(root, "source.png"),
    dest = join(root, "output ; one.png");
  const store = await openShotCache(join(root, "store"), root, 8);
  const body = Buffer.alloc(1300000, 0xa7);
  const key = sha("large frame");
  await writeFile(orig, body);
  await store.put("finish", key, { png: orig }, { hashes: { png: sha(body) } });
  await writeFile(orig, "changed");
  const read = () => store.get("finish", key, { png: dest }, () => true);
  assert.ok((await read()).hit);
  assert.deepEqual(await readFile(dest), body);
  await writeFile(dest, "changed");
  await rm(dest);
  assert.ok((await read()).hit);
  assert.deepEqual(await readFile(dest), body);
});
