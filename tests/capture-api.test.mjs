import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { captureRoute } from "../server/capture.mjs";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const still = () => new File([png], "personal-name.png", { type: "image/png" });
const ffmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

function upload(options = { kind: "object" }, primary = still()) {
  const form = new FormData();
  if (primary) form.set("primary", primary);
  form.set("options", JSON.stringify(options));
  return form;
}
async function fixture(t, runner) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bd-capture-"));
  const store = path.join(root, "private");
  const calls = [];
  const run = async input => {
    calls.push(input);
    if (runner) return runner(input);
    await fs.writeFile(path.join(input.dir, "scene.glb"), "glTF");
    await fs.writeFile(path.join(input.dir, "scene.bp.toml"), "[scene]");
    await fs.writeFile(path.join(input.dir, "scene.json"), "{}");
    return { model: "scene.glb", options: input.options };
  };
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://localhost").pathname;
    if (!await captureRoute(req, res, { pathname, store, run })) res.writeHead(404).end();
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + server.address().port + "/api/capture";
  const request = (suffix = "", init) => fetch(base + suffix, init);
  const post = form => request("", { method: "POST", body: form });
  const rebuild = (id, patch) => request("/" + id + "/rebuild", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(patch)
  });
  return { root, store, request, calls, post, rebuild };
}

test("remote captures negotiate lossless streaming without caching or changing local downloads", async t => {
  const data = Buffer.from("0123456789abcdef".repeat(24000));
  const { request, post } = await fixture(t, async ({ dir }) => {
    for (const file of ["scene.glb", "video.json", "reference.png"]) {
      await fs.writeFile(path.join(dir, file), data);
    }
    await fs.writeFile(path.join(dir, "photo.json"), "{}");
    return { model: "scene.glb" };
  });
  const { id } = await (await post(upload())).json();
  async function get(file, accept, remote = true) {
    const headers = { "accept-encoding": accept };
    if (remote) headers["x-forwarded-host"] = "desktop.test.ts.net";
    const res = await request("/" + id + "/" + file, { headers });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("cache-control"), /private, no-store/);
    assert.equal(res.headers.get("vary"), file.endsWith(".glb") ? "Accept-Encoding, Accept" : "Accept-Encoding");
    return res;
  }
  for (const [file, accept, encoding] of [
    ["scene.glb", "gzip, br", "br"],
    ["video.json", "br;q=0, gzip", "gzip"],
    ["scene.glb", "gzip;q=1, br;q=0.3", "gzip"],
    ["scene.glb", "br;q=0, gzip;q=0, *;q=1", null],
    ["scene.glb", "identity", null],
    ["reference.png", "gzip, br", null],
  ]) {
    const res = await get(file, accept);
    assert.equal(res.headers.get("content-encoding"), encoding);
    assert.equal(res.headers.get("content-length"), encoding ? null : String(data.length));
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), data);
  }
  const local = await get("scene.glb", "br", false);
  assert.equal(local.headers.get("content-encoding"), null);
  assert.deepEqual(Buffer.from(await local.arrayBuffer()), data);
  const small = await get("photo.json", "br");
  assert.equal(small.headers.get("content-encoding"), null);
  assert.deepEqual(await small.json(), {});
});

test("private room upload, manifest, generated outputs and immutable rebuild", async t => {
  const { store, calls, post, request, rebuild } = await fixture(t);
  const options = { kind: "room", widthMm: 42, placement: [0, 1], detailSeed: [0.2, 0.5] };
  const form = upload(options);
  form.set("detail", still());
  form.set("side", still());
  const res = await post(form);
  const manifest = await res.json();
  assert.equal(res.status, 200, JSON.stringify(manifest));
  const { id } = manifest;
  assert.match(id, /^[a-f0-9]{32}$/);
  assert.deepEqual(manifest, { id, model: "scene.glb", options });
  assert.match(res.headers.get("cache-control"), /no-store/);
  assert.match(res.headers.get("x-robots-tag"), /noindex/);
  assert.equal(calls[0].dir, path.join(store, id));
  for (const slot of ["primary", "side", "detail"]) {
    assert.equal(calls[0][slot], path.join(store, id, slot + ".png"));
    assert.deepEqual(await fs.readFile(calls[0][slot]), png);
  }
  for (const [file, expected] of [["scene.glb", "glTF"], ["scene.bp.toml", "[scene]"], ["scene.json", "{}"]]) {
    const output = await request("/" + id + "/" + file);
    assert.equal(await output.text(), expected);
    assert.match(output.headers.get("cache-control"), /no-store/);
  }
  const patch = { widthMm: 300, placement: [0.8, 0.2], thickness: 0.2 };
  const updated = await (await rebuild(id, patch)).json();
  assert.match(updated.id, /^[a-f0-9]{32}$/);
  assert.notEqual(updated.id, id);
  assert.deepEqual(updated.options, { ...options, ...patch });
  assert.deepEqual(await fs.readFile(calls[1].detail), png);
  assert.deepEqual(await (await request("/" + id)).json(), manifest);
  assert.deepEqual(await (await request("/" + updated.id)).json(), updated);
});

test("only re-encoded photo previews can be requested; source videos stay private", async t => {
  const { post, request, calls } = await fixture(t);
  const clip = new File([Buffer.from("000000186674797069736f6d0000000069736f6d6d703432", "hex")], "movie.mp4");
  const form = upload({ kind: "video" }, clip);
  form.set("detail", still());
  const { id } = await (await post(form)).json();
  assert.match(calls[0].primary, /primary\.mp4$/);
  for (const file of ["source/primary", "source/side", "primary.mp4", "detail.png", ".inputs.json"]) {
    assert.equal((await request("/" + id + "/" + file)).status, 404);
  }
  if (ffmpeg) {
    const preview = await request("/" + id + "/source/detail");
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get("content-type"), "image/jpeg");
    const data = Buffer.from(await preview.arrayBuffer());
    assert.equal(data.readUInt16BE(0), 0xffd8);
    assert.equal(data.includes("Exif"), false);
  }
});

test("unknown fields, wrong media, invalid points and oversized requests never reach reconstruction", async t => {
  const { post, request, calls, store } = await fixture(t);
  const repeated = upload();
  repeated.append("primary", still());
  const extra = upload();
  extra.set("url", "file:///etc/passwd");
  const bad = [
    upload({ kind: "photo" }), upload({ kind: "room" }, null), repeated, extra,
    upload({ kind: "room", widthMm: 0 }), upload({ kind: "room", widthMm: 100001 }),
    upload({ kind: "room", widthMm: "12" }), upload({ kind: "object", seed: [0.5] }),
    upload({ kind: "video", detailSeed: [1.01, 1] }), upload({ kind: "room", placement: [0, null] }),
    upload({ kind: "object", thickness: 3.01 }), upload({ kind: "room", source: "../anything" }),
    upload({ kind: "room" }, new File([png], "../sneaky.png")),
  ];
  for (const form of bad) assert.equal((await post(form)).status, 400);
  assert.equal((await post(upload({ kind: "video" }))).status, 415);
  const fake = new File(["this file is not a jpeg"], "fake.jpg", { type: "image/jpeg" });
  assert.equal((await post(upload({ kind: "object" }, fake))).status, 415);
  const oversize = new File([Buffer.alloc(24 * 1024 * 1024 + 1)], "large.png");
  assert.equal((await post(upload({ kind: "room" }, oversize))).status, 413);
  assert.equal((await request("", { method: "POST", body: "{}" })).status, 415);
  assert.equal(calls.length, 0);
  assert.deepEqual(await fs.readdir(store), []);
});

test("capabilities cannot list, name private files, follow links or patch the input paths", async t => {
  const { root, store, post, request, calls, rebuild } = await fixture(t);
  const { id } = await (await post(upload({ kind: "room" }))).json();
  const dir = path.join(store, id);
  const secret = path.join(root, "private.txt");
  await fs.writeFile(secret, "private");
  await fs.symlink(secret, path.join(dir, "object.glb"));
  await fs.link(secret, path.join(dir, "room.glb"));
  const alias = "b".repeat(32);
  await fs.symlink(dir, path.join(store, alias));
  for (const suffix of ["", "/abc", "/" + alias, "/" + alias + "/scene.glb",
    ...[".manifest.json", "primary.png", "source/video", "source/primary.png", "object.glb",
         "room.glb", "%2e%2e%2fprivate.txt", "..%5Cprivate.txt"].map(name => "/" + id + "/" + name)]) {
    const res = await request(suffix);
    assert.equal(res.status, 404, suffix);
    assert.match(res.headers.get("cache-control"), /no-store/);
  }
  for (const patch of [{ kind: "object" }, { primary: secret }, { seed: [-1, 0] }, { thickness: 0 }, null]) {
    assert.equal((await rebuild(id, patch)).status, 400);
  }
  assert.equal((await rebuild(id, { junk: "a".repeat(8192) })).status, 413);
  await fs.unlink(calls[0].primary);
  await fs.symlink(secret, calls[0].primary);
  assert.equal((await request("/" + id + "/source/primary")).status, 404);
  assert.equal((await rebuild(id, { widthMm: 300 })).status, 404);
  assert.equal(calls.length, 1);
});

test("failure removes the partial capture without exposing a filesystem path", async t => {
  const { post, store } = await fixture(t, async ({ primary }) => { throw Error("Can't read " + primary); });
  const res = await post(upload());
  assert.equal(res.status, 500);
  assert.ok(!(await res.text()).includes(store));
  assert.deepEqual(await fs.readdir(store), []);
});

test("macOS converts a HEIC upload for local reconstruction", { skip: process.platform !== "darwin" }, async t => {
  const { root, post, calls } = await fixture(t);
  const source = path.join(root, "test.png");
  const heic = path.join(root, "test.heic");
  await fs.writeFile(source, png);
  const encode = spawnSync("/usr/bin/sips", ["-z", "64", "64", "-s", "format", "heic", source, "--out", heic]);
  if (encode.status !== 0) return t.skip("HEIC encoder unavailable");
  const res = await post(upload({ kind: "object" }, new File([await fs.readFile(heic)], "photo.heic")));
  assert.equal(res.status, 200);
  assert.match(calls[0].primary, /primary\.jpg$/);
  assert.equal((await fs.readFile(calls[0].primary)).readUInt16BE(0), 0xffd8);
});

test("a storage failure leaves no partial capture or local paths and suggests the correct recovery", async t => {
  let fault;
  const { post, store } = await fixture(t, ({primary}) => {
    throw Object.assign(new Error("Cannot write " + primary), fault);
  });
  for (fault of [{code: "ENOSPC"}, {code: "EDQUOT"}, {captureProblem: "storage"}]) {
    const response = await post(upload());
    assert.equal(response.status, 507);
    const {error} = await response.json();
    assert.match(error, /disk space/i);
    assert.ok(!error.includes(store));
    assert.deepEqual(await fs.readdir(store), []);
  }
});

test("runner errors expose only approved recovery hints", async t => {
  let problem;
  const { post, store } = await fixture(t, ({ primary }) => {
    throw Object.assign(new Error("Private decoder error " + primary), { captureProblem: problem });
  });
  for (const [code, hint] of [["subject", /tap the subject/i], ["video", /parallax/i], ["engine", /BlueDraft executable/i], ["constructor", null]]) {
    problem = code;
    const response = await post(upload());
    assert.equal(response.status, hint ? 422 : 500);
    const { error } = await response.json();
    if (hint) assert.match(error, hint);
    assert.ok(!error.includes(store) && !error.includes("Private decoder"));
  }
  assert.deepEqual(await fs.readdir(store), []);
});

test("a new side profile creates a private copy, leaving the original untouched",async t=>{
  const {post,request,calls}=await fixture(t);
  const first=await (await post(upload({kind:"object",widthMm:88}))).json();
  const patch=new FormData();
  patch.set("options",JSON.stringify({thickness:1.12}));
  patch.set("side",still());
  const edit=()=>request("/"+first.id+"/rebuild",{method:"POST",body:patch});
  const next=await (await edit()).json();
  assert.notEqual(next.id,first.id);
  assert.equal(next.options.widthMm,88);
  assert.equal(calls[0].side,undefined);
  assert.deepEqual(await fs.readFile(calls[1].side),png);
  assert.equal(calls[1].options.thickness,1.12);
  assert.deepEqual(await fs.readFile(calls[0].primary),await fs.readFile(calls[1].primary));
  patch.set("primary",still());
  assert.equal((await edit()).status,400);
  patch.delete("primary");patch.delete("side");
  assert.equal((await edit()).status,400);
  assert.equal(calls.length,2);
});

test("private capture appearance survives immutable rebuild without copying settings back",async t=>{
  const {request,post,rebuild}=await fixture(t);
  const {id}=await (await post(upload())).json();
  const get = async key => (await request("/"+key+"/look")).json();
  const save = (key,revision,enabled) => request("/"+key+"/look",{
    method:"PUT",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({revision,look:{version:1,enabled,gains:{response:.46}}}),
  });
  assert.deepEqual(await get(id),{lookRevision:"new"});
  assert.equal((await save(id,"new",true)).status,200);
  const before=await get(id);
  assert.equal(before.look.gains.response,.46);
  assert.equal((await save(id,"new",false)).status,409);
  const next=await (await rebuild(id,{widthMm:300})).json();
  assert.notEqual(next.id,id);
  assert.deepEqual(await get(next.id),before);
  assert.equal((await save(next.id,before.lookRevision,false)).status,200);
  assert.equal((await get(next.id)).look.enabled,false);
  assert.deepEqual(await get(id),before);
  assert.equal((await request("/"+id+"/look.bdlook.json")).status,404);
});

test("a partial survey is downloadable while a rotation refusal returns safe recapture advice", async t => {
  let rotation = false;
  const { post, request, store } = await fixture(t, async ({ dir }) => {
    if (rotation) throw Object.assign(new Error(dir), { captureProblem: "pan" });
    await fs.writeFile(path.join(dir, "survey.glb"), "glTF");
    return { kind: "video" };
  });
  const clip = new File([Buffer.from("000000186674797069736f6d0000000069736f6d6d703432", "hex")], "movie.mp4");
  const body = () => upload({ kind: "video" }, clip);
  const { id } = await (await post(body())).json();
  const glb = await request("/" + id + "/survey.glb");
  assert.equal(glb.status, 200);
  assert.equal(await glb.text(), "glTF");
  rotation = true;
  const result = await post(body());
  assert.equal(result.status, 422);
  const advice = (await result.json()).error;
  assert.match(advice, /sideways/);
  assert.ok(!advice.includes(store));
  assert.deepEqual(await fs.readdir(store), [id]);
});

const objectClip = () => new File([Buffer.from("000000186674797069736f6d0000000069736f6d6d703432", "hex")], "orbit.mp4");

test("object videos accept a single clip, with only an optional normalized first-frame point", async t => {
  const { post, request, calls, rebuild } = await fixture(t);
  const kind = "object-video";
  assert.equal((await post(upload({ kind }))).status, 415);
  for (const field of ["side", "detail"]) {
    const body = upload({ kind }, objectClip());
    body.set(field, still());
    assert.equal((await post(body)).status, 400);
  }
  for (const bad of [{ seed: [0, 1.1] }, { placement: [0, 0] }, { widthMm: 55 }, { thickness: 1 }])
    assert.equal((await post(upload({ kind, ...bad }, objectClip()))).status, 400);
  assert.equal(calls.length, 0);
  const { id } = await (await post(upload({ kind }, objectClip()))).json();
  assert.equal((await request("/" + id + "/source/primary")).status, 404);
  assert.equal((await request("/" + id + "/primary.mp4")).status, 404);
  assert.equal((await rebuild(id, { widthMm: 55 })).status, 400);
  const copy = await (await rebuild(id, { seed: [0, 1] })).json();
  assert.notEqual(copy.id, id);
  assert.deepEqual(calls[0].options, { kind });
  assert.deepEqual(calls[1].options, { kind, seed: [0, 1] });
});

test("object scans use only the native solver and refuse walkthroughs, missing geometry and weak views",
  { skip: process.platform === "win32" }, async t => {
    const { runCapture } = await import("../server/reconstruct.mjs");
    const { root, store, post, request, calls } = await fixture(t, runCapture);
    const before = { PATH: process.env.PATH, BLUEDRAFT_BIN: process.env.BLUEDRAFT_BIN };
    t.after(() => {
      for (const [key, value] of Object.entries(before))
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
    });
    process.env.PATH = root + path.delimiter + before.PATH;
    process.env.BLUEDRAFT_BIN = path.join(root, "solver.cjs");
    const setProbe = (seconds) => fs.writeFile(path.join(root, "ffprobe"), "#!/bin/sh\necho " + seconds, { mode: 0o700 });
    await setProbe(8);
    await fs.writeFile(process.env.BLUEDRAFT_BIN, `#!/usr/bin/env node
      const fs = require("node:fs"), path = require("node:path");
      const args = process.argv.slice(2), dir = args[args.indexOf("--out") + 1];
      fs.appendFileSync(path.join(__dirname, "calls"), JSON.stringify(args) + "\\n");
      const {object, missing, older, metrics} = JSON.parse(fs.readFileSync(path.join(__dirname, "result")));
      if (older) { console.error("unexpected argument '--object' found"); process.exit(2); }
      fs.writeFileSync(path.join(dir, "video.json"), JSON.stringify({object, metrics, frames:[0,1]}));
      if (!missing) fs.writeFileSync(path.join(dir, "object.glb"), Buffer.from("676c54460200000018000000040000004a534f4e7b7d2020", "hex"));
    `, { mode: 0o700 });
    async function run(result, options = {}) {
      await fs.writeFile(path.join(root, "result"), JSON.stringify(result));
      return post(upload({ kind: "object-video", ...options }, objectClip()));
    }
    const object = {
      status: "ok", mode: "orbit", scale: "relative", frames: [0, 6, 10], triangles: 23, vertices: 19,
      coverage: 0.72, recovered_frames: 1, elapsed_ms: 13,
    };
    const response = await run({ metrics: { frames_decoded: 3 }, object: {
      ...object, diagnostics: root, next_view: root, span_deg: 999, check_iou: -1, preview_direction: [0, 0, 0],
      suggested_direction: [1e308, 1e308, 1e308, 42], radial_exterior: root, inferred_recess: true, focal_refined: "true",
    } }, { seed: [0.125, 0.89] });
    const result = await response.json();
    assert.equal(response.status, 200, result.error);
    assert.deepEqual(result.objectVideo, object);
    assert.ok(!result.depth && !result.photo && !result.video && !JSON.stringify(result).includes(root));
    assert.deepEqual((await (await request("/" + result.id + "/scene.json")).json()).objectVideo, object);
    assert.equal((await request("/" + result.id + "/video.json")).status, 404);
    assert.equal((await request("/" + result.id + "/source/primary")).status, 404);
    const local = JSON.parse(await fs.readFile(path.join(calls[0].dir, "video.json"), "utf8"));
    assert.equal(local.object.diagnostics, root);
    const mesh = await request("/" + result.id + "/object.glb");
    assert.equal(mesh.status, 200);
    assert.match(mesh.headers.get("cache-control"), /no-store/);
    await setProbe(60);
    const more = { ...object, mode: "turntable", depth_coverage: 0.28, next_view: "higher_angle", span_deg: 132.6, check_iou: 0.72,
      radial_exterior: true, inferred_recess: true, focal_refined: true };
    const second = await run({ object: { ...more, preview_direction: [-3, 0, 4], suggested_direction: [4, 3, 0] }, metrics: { frames_decoded: 24 } });
    assert.equal(second.status, 200);
    assert.deepEqual((await second.json()).objectVideo, { ...more, preview_direction: [-0.6, 0, 0.8], suggested_direction: [0.8, 0.6, 0], frames_decoded: 24 });
    const invocations = async () => (await fs.readFile(path.join(root, "calls"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    const cmd = ({ primary, dir }, fps) => ["spatial", "reconstruct-video", primary, "--out", dir, "--fps", fps, "--object"];
    assert.deepEqual(await invocations(), [
      [...cmd(calls[0], "12"), "--object-seed", "0.125,0.89"], cmd(calls[1], "5.933"),
    ]);
    const conflict = await run({ object, metrics: {
      frames_decoded: 12, recovery: { merged: 0, rejected: ["rotation_disagreement", root] },
    } });
    assert.deepEqual((await conflict.json()).objectVideo, {...object, frames_decoded:12, alignment_warning:true});
    const repaired = await run({ object, metrics: {
      frames_decoded: 12, recovery: { merged: 1, rejected: ["rotation_disagreement"] },
    } });
    assert.deepEqual((await repaired.json()).objectVideo, {...object, frames_decoded:12});
    // A recovered pose is part of the solved set. Interpolation only
    // supports playback and must never inflate the measured count.
    const counted = await run({object, metrics: {
      frames_decoded: 12, frames_registered: 12, frames_pnp: 9, frames_interpolated: 3,
    }});
    assert.deepEqual((await counted.json()).objectVideo, {
      ...object, frames_decoded: 12, solved_frames: 9,
    });
    const impossible = await run({object, metrics: { frames_decoded: 12, frames_pnp: 13 }});
    assert.deepEqual((await impossible.json()).objectVideo, {...object, frames_decoded: 12});
    const kept = await fs.readdir(store);
    for (const [output, hint] of [
      [{}, /BlueDraft executable/], [{ older: true }, /BlueDraft executable/],
      [{ object, missing: true }, /BlueDraft executable/], [{ object: { ...object, coverage: 72 } }, /BlueDraft executable/],
      ...[["unclear_subject", /tap inside/i], ["insufficient_motion", /walk around/i], ["unstable_tracking", /in focus/i],
        ["inconsistent_views", /continuous/i], ["no_surface", /wider arc/i], [root, /one object/i]]
        .map(([reason, hint]) => [{ object: { status: "rejected", reason } }, hint]),
    ]) {
      const refused = await run(output);
      assert.equal(refused.status, 422);
      const { error } = await refused.json();
      assert.match(error, hint);
      assert.ok(!error.includes(root));
    }
    assert.deepEqual(await fs.readdir(store), kept);
    assert.equal((await invocations()).length, calls.length, "no fallback or depth invocation");
  });

test("photo coverage exposes only packed flags for the exact current object mesh", async t => {
  const sha = bytes => createHash("sha256").update(bytes).digest("hex");
  const mesh = Buffer.from("current mesh bytes");
  const frames = [3, 7, 11];
  const sources = [0, 1, 255, 1, 255, 0, 255, 255, 2];
  const faces = Buffer.alloc(sources.length * 7, 0xaa);
  sources.forEach((source, i) => faces[i * 7 + 6] = source);
  const { store, request, post } = await fixture(t, async ({ dir }) => {
    await fs.writeFile(path.join(dir, "object.glb"), mesh);
    return { kind: "object-video", objectVideo: { status: "ok", frames, triangles: sources.length } };
  });
  const { id } = await (await post(upload({ kind: "object-video" }, objectClip()))).json();
  const dir = path.join(store, id);
  const observations = path.join(dir, "observations");
  const flags = (extra = {}) => request("/" + id + "/coverage", { headers: {
    "x-capture-sha256": sha(mesh), "x-capture-triangles": String(sources.length), ...extra,
  } });
  assert.equal((await flags()).status, 204, "a missing sidecar leaves the scan usable");
  await fs.mkdir(observations);
  const index = {
    schema: "bluedraft.observations.v1", glb_sha256: sha(mesh),
    frames: frames.map(frame_index => ({ frame_index, rgb_file: "private.png" })),
    faces: { path: "faces.bin", order: "GLB triangles", stride: 7, fields: ["source_index_u8"],
      no_source: 255, count: sources.length, sha256: sha(faces) },
  };
  const writeIndex = () => fs.writeFile(path.join(observations, "index.json"), JSON.stringify(index));
  await writeIndex();
  await fs.writeFile(path.join(observations, "faces.bin"), faces);
  const response = await flags();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.equal(response.headers.get("content-type"), "application/octet-stream");
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [0b00101011, 1]);
  for (const file of ["observations/index.json", "observations/faces.bin", "index.json", "faces.bin"])
    assert.equal((await request("/" + id + "/" + file)).status, 404);
  assert.equal((await flags({ "x-capture-triangles": "8" })).status, 204);
  assert.equal((await flags({ "x-capture-sha256": sha("stale browser") })).status, 204);
  await fs.writeFile(path.join(dir, "object.glb"), "changed on disk");
  assert.equal((await flags()).status, 204);
  await fs.writeFile(path.join(dir, "object.glb"), mesh);
  index.faces.count -= 1;
  await writeIndex();
  assert.equal((await flags()).status, 204);
  index.faces.count += 1;
  await writeIndex();
  faces[6] = frames.length;
  await fs.writeFile(path.join(observations, "faces.bin"), faces);
  assert.equal((await flags()).status, 204, "stale records");
  index.faces.sha256 = sha(faces);
  await writeIndex();
  assert.equal((await flags()).status, 204, "unrecognized source index");
});
