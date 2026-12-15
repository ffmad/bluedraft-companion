import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DURATION,
  readCamera,
  automaticScore,
  exposure,
  shotCuts,
  liftAt,
  chapterAt,
} from "../src/creation/score.ts";
import { matchesDeck, twinDeck } from "../src/creation/twinDeck.ts";
import { footprint, spanAt } from "../src/creation/footprint.ts";
import { validateSource, verifyBuild, prepareFilm, filmRoute, runTool } from "../server/creation-film.mjs";
import { runDoctorAsync } from "../server/doctor.mjs";

test("the edit fits the time budget and shutter samples never span a camera cut", () => {
  assert.ok(DURATION < 40);
  for (const score of [twinDeck, automaticScore(11, 3), automaticScore(0.05, 0.03), automaticScore(1, 7, 1)]) {
    const cuts = shotCuts(score.shots);
    assert.deepEqual(readCamera(score.shots, DURATION), readCamera(score.shots, 0));
    for (let i = 0; i <= 30 * DURATION; i++) {
      const t = i / 30;
      const p = readCamera(score.shots, t);
      assert.ok(Object.values(p).every(Number.isFinite));
      assert.ok(p.width > 0 && p.height > 0 && p.fov > 0);
      for (const sec of exposure(t, cuts, 30)) {
        assert.ok(sec >= 0 && sec <= DURATION);
        assert.equal(
          cuts.findLast((c) => c <= sec),
          cuts.findLast((c) => c <= t),
        );
      }
      for (const name of [
        "bottom_abs_chassis",
        "mainboard_pcb__main_pcb",
        "jog_platter_left",
        "body",
        "knobs_stock_black",
      ]) {
        const cue = score.cue(name, 0.27);
        assert.ok(Number.isFinite(liftAt(t, cue)), name + " at " + t);
        if (t >= cue.land + 0.4) assert.equal(liftAt(t, cue), 0);
      }
    }
  }
  assert.equal(chapterAt(22), 4);
  assert.ok(!matchesDeck(new Set(["jog_platter_left", "jog_platter_right"])));
});

test("the machining blank follows a translated convex outline, ignoring interior points", () => {
  const rim = footprint([
    [2, 3],
    [8, 4],
    [7, 3],
    [3, 3],
    [6, 3.5],
    [8, 10],
    [7, 3],
    [2, 10],
    [2, 8],
  ]);
  assert.equal(rim.length, 5);
  assert.deepEqual(spanAt(rim, 3.5), [2, 7.5]);
  assert.deepEqual(spanAt(rim, 8), [2, 8]);
});

const revision = "b".repeat(64);
test("only a portable native source is accepted, never a prebuilt model or verification files", () => {
  const info = {
    format: "bluedraft.project",
    version: 1,
    root: "a.bp.toml",
    revision,
    files: [{ path: "a.bp.toml" }, { path: "sub/a.sculta" }],
  };
  validateSource(info);
  for (const name of [
    "sub/a.js",
    "model.glb",
    "build-report.json",
    "nested/verify_tex.json",
    "dfm_report.json",
    ".bluedraft_cache.json",
    "/test.png",
    "a/../b.sculta",
    "a\\b.sculta",
    "z\nfile.png",
    "a//b.png",
  ]) {
    assert.throws(() => validateSource({ ...info, files: info.files.concat({ path: name }) }), { status: 422 });
  }
  for (const changes of [
    { version: 3 },
    { files: [] },
    { revision: "x" },
    { root: "other.bp.toml" },
    { files: null },
  ]) {
    assert.throws(() => validateSource({ ...info, ...changes }), { status: 422 });
  }
});

test("rebuilds reject dry runs, stale models, partial results and cached stages", () => {
  const pass = {
    schema_version: "bluedraft.build.v1",
    passed: true,
    dry_run: false,
    final_glb: "parts.glb",
    cached_stages: 0,
    stages: [
      { stage: "sculta:root", status: "rebuilt", output: "raw.glb" },
      { stage: "animate", status: "rebuilt", output: "parts.glb" },
    ],
  };
  assert.equal(verifyBuild(pass, ["raw.glb", "parts.glb"]), "parts.glb");
  for (const bad of [
    { dry_run: true },
    { passed: false },
    { cached_stages: 1 },
    { final_glb: "../parts.glb" },
    { stages: pass.stages.slice(1) },
    { stages: pass.stages.slice(0, 1) },
    { stages: pass.stages.concat({ status: "cached" }) },
  ]) {
    assert.throws(() => verifyBuild({ ...pass, ...bad }, ["parts.glb", "../parts.glb"]), { status: 422 });
  }
  assert.throws(() => verifyBuild(pass, ["stale.glb"]), { status: 422 });
});

async function fixture(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bd-cinema-test-"));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const dir = path.join(tmp, "private");
  const file = path.join(tmp, "source.bdproject");
  const receipt = { revision, cached: 0, sha: createHash("sha256").update("generated").digest("hex") };
  const build = async () => ({ receipt, model: Buffer.from("generated") });
  await fs.writeFile(file, "source");
  return { dir, file, build, receipt };
}
const id = "audio-test";
const action = { "x-bluedraft-action": "rebuild", "if-match": revision, origin: "http://localhost" };
const request = (serve, method = "GET", headers = {}, local = true, res = new EventEmitter(), url = "/") => {
  const respond = (_, __, status, data) => ({ status, data });
  res.writeHead = (status, h) => Object.assign(res, { status, h });
  res.end = (data) => Object.assign(res, { data });
  return serve({ method, headers, url }, res, { id, local, json: respond }).then((r) => r ?? res);
};
test("source opt-in is CLI-only and pinned to bytes, preview mode and revision", async (t) => {
  const { dir, file, build, receipt } = await fixture(t);
  const serve = filmRoute({ dir, build });
  assert.deepEqual((await request(serve)).data, { available: false });
  await assert.rejects(
    prepareFilm(id, file, {
      dir,
      build: async () => {
        throw Error("bad input");
      },
    }),
  );
  assert.equal((await request(serve, "POST", action)).status, 404);
  await prepareFilm(id, file, { dir, build });
  await prepareFilm(id, file, { dir, build });
  assert.equal((await request(serve)).data.revision, revision);
  const savedUrl = "/?model=" + receipt.sha;
  assert.equal((await request(serve)).data.model, receipt.sha);
  assert.equal((await request(serve, "GET", {}, true, undefined, savedUrl)).data.toString(), "generated");
  assert.equal((await request(serve, "GET", {}, true, undefined, savedUrl + "x")).status, 409);
  assert.deepEqual((await request(serve, "GET", {}, false, undefined, savedUrl)).data, { available: false });
  assert.deepEqual((await request(serve, "GET", {}, false)).data, { available: false });
  assert.equal((await request(serve, "POST", action, false)).status, 403);
  assert.equal((await request(serve, "POST", {})).status, 403);
  assert.equal((await request(serve, "POST", { ...action, "content-length": 5 })).status, 403);
  assert.equal((await request(serve, "POST", { ...action, "if-match": "old" })).status, 409);
  await assert.rejects(prepareFilm(id, file, { dir, build, preview: true }), /already pinned/);
  await fs.writeFile(file, "changed");
  await assert.rejects(prepareFilm(id, file, { dir, build }), /already pinned/);
  const ok = await request(serve, "POST", action);
  assert.equal(ok.data.toString(), "generated");
  assert.equal(JSON.parse(ok.h["X-BlueDraft-Run"]).revision, revision);
  assert.equal(ok.h["Cache-Control"], "no-store");
  const store = (await fs.readdir(dir)).find((p) => p.endsWith(".bdproject"));
  await fs.writeFile(path.join(dir, store), "changed");
  assert.equal((await request(serve, "POST", action)).status, 409);
});

test("a live job publishes progress, excludes concurrent builds and releases the slot on cancellation", async (t) => {
  const { dir, file, build } = await fixture(t);
  await prepareFilm(id, file, { dir, build });
  const started = Promise.withResolvers();
  let canceled = false;
  const serve = filmRoute({
    dir,
    build: async ({ job, signal }) => {
      if (canceled) return build();
      job.stage = () => "bake";
      job.outlines = async () => [[1, 2, 3, 4, 5, 6, 0, 0]];
      job.study = async () => Buffer.from("in-progress");
      started.resolve();
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      canceled = true;
      throw signal.reason;
    },
  });
  const res = new EventEmitter();
  const pending = request(serve, "POST", action, true, res);
  await started.promise;
  const study = { ...action, "x-bluedraft-action": "study" };
  assert.deepEqual((await request(serve, "GET", study, false)).data, { available: false });
  assert.equal((await request(serve, "GET", { ...study, "if-match": "stale" })).status, 409);
  const current = await request(serve, "GET", study);
  assert.equal(current.h["Cache-Control"], "no-store");
  assert.equal(current.data.toString(), "in-progress");
  const live = await request(serve);
  assert.equal(live.data.stage, "bake");
  assert.equal(live.data.outlines.length, 1);
  assert.equal((await request(serve, "POST", action)).status, 409);
  Object.assign(res, { destroyed: true });
  res.emit("close");
  await pending;
  assert.ok(canceled);
  assert.equal((await request(serve, "GET", study)).status, 204);
  assert.equal((await request(serve)).data.stage, null);
  assert.equal((await request(serve, "POST", action)).status, 200);
});

test("concurrent HTTP tool checks share a nonblocking report", async () => {
  const job = runDoctorAsync(true);
  assert.equal(job, runDoctorAsync());
  const report = await job;
  assert.ok(report.tools.some((t) => t.id === "bluedraft"));
  assert.equal(report, await runDoctorAsync());
});

test("a finish preview is local, content-pinned, and never supplies geometry to a rebuild", async (t) => {
  const { dir, file, build } = await fixture(t);
  const hash = (b) => createHash("sha256").update(b).digest("hex");
  const model = Buffer.from("validated poster");
  const fresh = Buffer.from("variant source");
  const name = "Rust Red",
    other = hash(fresh);
  const opts = {
    dir,
    variant: name,
    swatch: "#ee4a31",
    build: async () => ({ receipt: { sha: hash(model), revision: other }, model }),
  };
  await assert.rejects(prepareFilm(id, file, opts));
  await prepareFilm(id, file, { dir, build });
  await fs.writeFile(file, fresh);
  for (const variant of ["../leak", "file:name", "%20", "*", "\n"])
    await assert.rejects(prepareFilm(id, file, { ...opts, variant }));
  await assert.rejects(prepareFilm(id, file, { ...opts, swatch: "red;background:url(foo)" }));
  await prepareFilm(id, file, opts);
  const serve = filmRoute({
    dir,
    build: async ({ bytes }) => {
      assert.deepEqual(bytes, fresh);
      return { receipt: { revision: other }, model: Buffer.from("new geometry") };
    },
  });
  const list = async () => (await request(serve)).data.variants;
  assert.deepEqual(await list(), [
    { variant: name, swatch: opts.swatch, revision: other, preview: false, model: hash(model) },
  ]);
  const route = "/?variant=Rust+Red",
    url = route + "&model=" + hash(model);
  assert.deepEqual((await request(serve, "GET", {}, false, undefined, url)).data, { available: false });
  assert.equal((await request(serve, "GET", {}, true, undefined, url + "1")).status, 409);
  assert.equal((await request(serve, "GET", {}, true, undefined, "/?variant=..")).status, 400);
  const saved = await request(serve, "GET", {}, true, undefined, url);
  assert.deepEqual(saved.data, model);
  assert.equal(saved.h["Cache-Control"], "no-store");
  await fs.writeFile(path.join(dir, hash(model) + ".glb"), "wrong");
  assert.equal((await request(serve, "GET", {}, true, undefined, url)).status, 409);
  assert.equal((await request(serve, "POST", action, true, undefined, route)).status, 409);
  const generated = await request(serve, "POST", { ...action, "if-match": other }, true, undefined, route);
  assert.equal(generated.data.toString(), "new geometry");
  await prepareFilm(id, file, { dir, replace: true, build: opts.build });
  assert.deepEqual(await list(), []);
  assert.equal((await request(serve, "GET", {}, true, undefined, url)).status, 409);
});
test("native film subprocess reports missing tools, malformed results and aborts", async (t) => {
  const { file } = await fixture(t);
  const run = (binary, args, signal) => runTool(binary, args, path.dirname(file), signal, process.env);
  await assert.rejects(run("./missing-compiler", []), { status: 503 });
  await assert.rejects(run(process.execPath, ["-e", "console.log('bad')"]), { status: 422 });
  const json = await run(process.execPath, ["-e", "console.log('{}')"]);
  assert.deepEqual(json, {});
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(run(process.execPath, [], stopped.signal), { status: 499 });
});
test(
  "cancel closes the worker group before freeing the workspace",
  { skip: process.platform === "win32" },
  async (t) => {
    const { file } = await fixture(t);
    const ctl = new AbortController();
    const code = `
    require('node:child_process').spawn(process.execPath,['-e',String.raw\`
      require("node:fs").writeFileSync("ready","1")
      setTimeout(()=>require("node:fs").writeFileSync("late","1"),900)
    \`],{stdio:'inherit'})
  `;
    const dir = path.dirname(file);
    const result = assert.rejects(runTool(process.execPath, ["-e", code], dir, ctl.signal, process.env), {
      status: 499,
    });
    for (let i = 0; i < 100; i++) {
      if ((await fs.readdir(dir)).includes("ready")) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    ctl.abort();
    await result;
    const files = await fs.readdir(dir);
    assert.ok(files.includes("ready"));
    assert.ok(!files.includes("late"));
  },
);
