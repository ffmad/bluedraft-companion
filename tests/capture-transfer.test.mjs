import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { crc32, gzipSync, deflateSync } from "node:zlib";
import { Readable } from "node:stream";
import { spatialTransfer, checksum } from "../packages/project-runtime/spatial-transfer.mjs";
import { resizeDelta } from "../packages/project-runtime/cutout-delta.mjs";
import { cutoutTransfer } from "../src/brain/cutoutTransfer.ts";
import { studyTransfer } from "../server/study-transfer.mjs";
import { readPhotoBody, photoRoutes } from "@bluedraft/brain/photo-routes.mjs";

const sha = (data) => createHash("sha256").update(data).digest("hex");
function mesh(mutate = () => {}) {
  const attrs = [
    new Float32Array([1, 0, 0, 0, -1, 0, 0, 0, -1, 1, 0, 0]),
    new Float32Array([0, 0, 1, 0, 1, 0, 1, 0, 0, 0, -1, -0]),
    new Float32Array([0, 0, 1, 0, 0, 1, 0.5, 0.5]),
    new Uint32Array([0, 1, 2, 2, 1, 3]),
  ];
  const bytes = Buffer.concat(attrs.map((a) => Buffer.from(a.buffer)));
  let offset = 0;
  const doc = {
    asset: { version: "2.0", generator: "BlueDraft Spatial" },
    buffers: [{ byteLength: bytes.length }],
    bufferViews: attrs.map((a) => ({
      buffer: 0,
      byteOffset: (offset += a.byteLength) - a.byteLength,
      byteLength: a.byteLength,
    })),
    accessors: attrs.map((_, i) => ({
      type: ["VEC3", "VEC3", "VEC2", "SCALAR"][i],
      componentType: i === 3 ? 5125 : 5126,
      bufferView: i,
      count: i === 3 ? 6 : 4,
    })),
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3 }] }],
  };
  mutate(doc);
  const text = JSON.stringify(doc);
  const json = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4));
  const words = (values) => Buffer.from(new Uint32Array(values).buffer);
  return Buffer.concat([
    words([0x46546c67, 2, 28 + json.length + bytes.length, json.length, 0x4e4f534a]),
    json,
    words([bytes.length, 0x004e4942]),
    bytes,
  ]);
}

test("the viewer decodes exact spatial bytes including seams, signed zeros and nongeometric normals", () => {
  const orig = mesh(),
    sent = Buffer.from(orig);
  assert.equal(spatialTransfer(sent, false), true);
  assert.notDeepEqual(sent, orig);
  const corrupted = Buffer.from(sent);
  corrupted[corrupted.length - 48] ^= 1;
  assert.equal(spatialTransfer(corrupted, true), true);
  assert.notEqual(checksum(corrupted), checksum(orig));
  assert.equal(spatialTransfer(sent, true), true);
  assert.deepEqual(sent, orig);
  assert.equal(checksum(sent), crc32(orig).toString(16).padStart(8, "0"));
  for (const mutate of [
    (d) => (d.asset.generator = "other"),
    (d) => (d.bufferViews[1].byteOffset = 4),
    (d) => (d.accessors[2].count = 1e9),
    (d) => (d.accessors[3].componentType = 5123),
    (d) => (d.bufferViews[0].byteStride = 16),
  ]) {
    const b = mesh(mutate),
      copy = Buffer.from(b);
    assert.equal(spatialTransfer(b, false), false);
    assert.deepEqual(b, copy);
  }
});

const png = (pixels, width = 128, height = 128) => {
  const word = (i) => {
    const buf = Buffer.alloc(4);
    buf.writeUInt32BE(i);
    return buf;
  };
  const chunk = (id, data) => {
    const b = Buffer.concat([Buffer.from(id), data]);
    return Buffer.concat([word(data.length), b, word(crc32(b))]);
  };
  const rows = [];
  for (let y = 0; y < height; y++)
    rows.push(Buffer.from([0]), pixels.subarray(y * width * 4, (y + 1) * width * 4));
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.concat([word(width), word(height), Buffer.from([8, 6, 0, 0, 0])])),
    chunk("IDAT", deflateSync(Buffer.concat(rows), { level: 0 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};
const rgba = Buffer.alloc(128 * 128 * 4, 255);
const source = png(rgba);
const input = {
  modelSupport: true,
  images: [{ dataUrl: "data:image/png;base64," + source.toString("base64") }],
};
const form = (ticket, hash = sha(source), patch = Buffer.alloc(0)) => {
  const f = new FormData();
  f.set("primary", new Blob([patch]), "projection");
  f.set("options", '{"kind":"object"}');
  f.set("study", ticket);
  f.set("pixels", hash);
  return f;
};

test("a direct upload is scoped to this server, expires, cannot be replayed and must match its digest", async () => {
  let t = 0;
  const x = studyTransfer({ now: () => t }),
    y = studyTransfer();
  for (const extra of [
    { selection: {} },
    { parent: {} },
    { libraryRef: {} },
    { reference: "file" },
    { libraryOrigin: "other" },
  ])
    assert.equal(x.offer({ ...input, images: [{ ...input.images[0], ...extra }] }), undefined);
  assert.equal(x.offer({ ...input, images: [...input.images, ...input.images] }), undefined);
  const key = x.offer(input);
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(await y.redeem(form(key)), false);
  const f = form(key);
  assert.equal(await x.redeem(f), true);
  assert.deepEqual([...f.keys()].sort(), ["options", "primary"]);
  assert.deepEqual(Buffer.from(await f.get("primary").arrayBuffer()), source);
  assert.equal(await x.redeem(form(key)), false);
  assert.equal(await x.redeem(form(x.offer(input), "a".repeat(64))), false);
  const stale = x.offer(input);
  t += 20_001;
  assert.equal(await x.redeem(form(stale)), false);
  const evicted = x.offer(input);
  for (let i = 0; i < 4; i++) x.offer(input);
  assert.equal(await x.redeem(form(evicted)), false);
});

test("cutouts reproduce foreground and fractional edges and erase background before saving", async () => {
  const x = studyTransfer(),
    patch = Buffer.alloc(8 + rgba.length),
    want = Buffer.from(rgba);
  patch.writeUInt32LE(128);
  patch.writeUInt32LE(128, 4);
  want.fill(0, 0, 128 * 64 * 4);
  for (let p = 128 * 64 * 4; p < rgba.length; p += 4) patch[p + 11] = 255;
  patch.writeUInt32LE(0x80ee0088, 8);
  want.writeUInt32LE(0x80ee0088, 0);
  const packet = gzipSync(patch);
  assert.equal(await x.redeem(form(x.offer(input), sha(rgba), packet)), false);
  const f = form(x.offer(input), sha(want), packet);
  assert.equal(await x.redeem(f), true);
  const { createRequire } = await import("node:module");
  const req = createRequire(import.meta.url);
  const sharp = createRequire(req.resolve("sharp", { paths: [req.resolve("@gltf-transform/functions")] }))(
    "sharp",
  );
  const saved = Buffer.from(await f.get("primary").arrayBuffer());
  assert.deepEqual(await sharp(saved).raw().toBuffer(), want);
});

test("the upload stream is bounded and supports existing plain clients", async () => {
  const req = (data, encoding = "gzip") =>
    Object.assign(Readable.from([data]), { headers: { "content-encoding": encoding } });
  assert.equal(await readPhotoBody(req(gzipSync("hello"))), "hello");
  assert.equal(await readPhotoBody(req("", "identity"), () => "plain"), "plain");
  await assert.rejects(readPhotoBody(req(Buffer.from("bad"))), { status: 400 });
  await assert.rejects(readPhotoBody(req(Buffer.alloc(0), "zip")), { status: 415 });
  const huge = req(Buffer.alloc(0));
  huge.headers["content-length"] = 34 * 1024 * 1024;
  await assert.rejects(readPhotoBody(huge), { status: 413 });
});

test("only the input outline can arrive ahead of the scoped search, including a late refusal", async () => {
  const { EventEmitter } = await import("node:events");
  for (const refuse of [false, true]) {
    const frames = [],
      res = Object.assign(new EventEmitter(), {
        setHeader(k, v) {
          assert.equal(k, "X-Study-Transfer");
          assert.equal(v.length, 64);
        },
        writeHead(status, h) {
          assert.equal(status, 200);
          assert.equal(h["Cache-Control"], "private, no-store");
          this.headersSent = true;
        },
        write(b) {
          frames.push(JSON.parse(b));
        },
        end(b) {
          frames.push(JSON.parse(b));
        },
      });
    const handler = photoRoutes(
      {
        async recognize(_, opts) {
          opts.onSubject({ selected: false });
          assert.deepEqual(frames, [{ subject: { selected: false } }]);
          if (refuse) throw Error("private project details");
          return { matches: [] };
        },
      },
      () => JSON.stringify(input),
      studyTransfer(),
    );
    await handler(
      {
        method: "POST",
        headers: {
          accept: "application/x-ndjson",
          "content-type": "application/json",
          "x-study-transfer": "cutout-v1",
        },
      },
      res,
      "/api/brain/recognize",
    );
    assert.equal(frames[1].status, refuse ? 400 : 200);
    assert.equal(JSON.stringify(frames).includes("private project details"), false);
  }
});

test("a resized cutout keeps fractional edges and all four channels, rejecting hidden RGB or a different source", async () => {
  const x = studyTransfer();
  const sw = 1600,
    sh = 161,
    w = 1280,
    h = 129;
  const pixels = Buffer.alloc(sw * sh * 4, 255);
  for (let p = 0; p < pixels.length; p += 4) {
    pixels[p] = (p / 4) % 256;
    pixels[p + 1] = (p / 4 / sw) | 0;
  }
  const original = { width: sw, height: sh, data: pixels };
  const dataUrl = "data:image/png;base64," + png(pixels, sw, sh).toString("base64");
  const study = { modelSupport: true, images: [{ dataUrl }] };
  assert.equal(x.offer({ ...study, assetId: "library" }), undefined);
  const cut = Buffer.alloc(w * h * 4, 255);
  for (let p = 0; p < cut.length; p += 4) {
    cut[p] = ((p / 4) * 13) % 256;
    cut[p + 1] = 0;
    cut[p + 2] = 101;
  }
  cut.fill(0, 0, 4);
  cut.writeUInt32LE(0x0103e8fc, 4);
  const resized = () => new File([png(cut, w, h)], "cutout.png", { type: "image/png" });
  const ticket = () => ({ key: x.offer(study), until: Date.now() + 15000 });
  const packet = await cutoutTransfer(ticket(), resized(), true, original);
  assert.equal(packet.get("pixels"), sha(cut));
  assert.equal(await x.redeem(packet), true);
  const req = (await import("node:module")).createRequire(import.meta.url);
  const sharp = req(req.resolve("sharp", { paths: [req.resolve("@gltf-transform/functions")] }));
  const saved = Buffer.from(await packet.get("primary").arrayBuffer());
  assert.deepEqual(await sharp(saved).raw().toBuffer(), cut);
  const bad = Buffer.from(pixels);
  bad.fill(77);
  const mismatch = await cutoutTransfer(ticket(), resized(), true, { ...original, data: bad });
  assert.equal(await x.redeem(mismatch), false);
  assert.equal(await cutoutTransfer({ ...ticket(), until: 0 }, resized(), true, original), undefined);
  assert.equal(resizeDelta(pixels, sw, sh, Buffer.alloc(w * (h + 1) * 4), w, h + 1, false), false);
  cut[0] = 42;
  assert.equal(await cutoutTransfer(ticket(), resized(), true, original), undefined);
  assert.equal(resizeDelta(pixels, sw, sh, cut, w, h, true), false);
});
