import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { playerModel } from "../server/film-player.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
function glb(external = false) {
  const json = JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{}],
    images: external ? [{ uri: "other.png" }] : [],
  });
  const bytes = Buffer.alloc(20 + Math.ceil(json.length / 4) * 4, 32);
  bytes.write("glTF");
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(bytes.length - 20, 12);
  bytes.write("JSON", 16);
  bytes.write(json, 20);
  return bytes;
}

async function delivery(t, external = false) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bd-player-test-"));
  t.after(() => fs.rm(dir, { force: true, recursive: true }));
  const bytes = glb(external);
  const common = {
    model_sha256: digest(bytes),
    source: { revision: digest("source"), archive_sha256: digest("archive") },
    cached_stages: 0,
    gltf: { errors: 0, warnings: 0 },
    checks: { verify_geo: { p0: 0, p1: 0 }, dfm: { p0: 0, p1: 0 } },
  };
  const proof = { ...common, schema: "bluedraft.creation.run.v1", mode: "strict" };
  const meta = { ...common, schema: "bluedraft.creation.delivery.v1", model_file: "model.glb" };
  const write = async (name, data) =>
    fs.writeFile(path.join(dir, name), Buffer.isBuffer(data) ? data : JSON.stringify(data));
  await write("model.glb", bytes);
  await write("delivery.json", meta);
  await write("build.json", proof);
  return { dir, bytes, meta, proof, write };
}
test("player packs only the original, hash-matched strict delivery", async (t) => {
  const { dir, bytes, proof, write } = await delivery(t);
  assert.deepEqual(await playerModel(dir), bytes);
  for (const changed of [
    { mode: "preview" },
    { cached_stages: 1 },
    { gltf: { errors: 1 } },
    { checks: { ...proof.checks, verify_tex: { p1: 1, p0: 0 } } },
    { source: { revision: digest("different source") } },
  ]) {
    await write("build.json", { ...proof, ...changed });
    await assert.rejects(playerModel(dir), /strict/);
  }
  await write("build.json", proof);
  await write("model.glb", Buffer.from("mismatch"));
  await assert.rejects(playerModel(dir), /differs/);
});
test("player rejects linked resources and arbitrary paths even with a matching hash", async (t) => {
  const { dir, meta, write } = await delivery(t, true);
  await assert.rejects(playerModel(dir), /self-contained/);
  await write("delivery.json", { ...meta, model_file: "../model.glb" });
  await assert.rejects(playerModel(dir), /strict/);
});
