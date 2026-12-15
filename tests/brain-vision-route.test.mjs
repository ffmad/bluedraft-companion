import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { visionRoute, rememberSetup } from "../server/vision-route.mjs";

test("a successful recovery survives idle restarts without persisting photo state or extending its lease", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "vision-route-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const binary = path.join(dir, "tool");
  await fs.writeFile(binary, "one");
  let now = 100_000;
  const route = () => visionRoute(binary, { dir, clock: () => now });
  const reply = {
    featureBackend: "metal_fallback",
    foreground: { backend: "metal_gpu_fallback" },
    private: "sample.jpg",
  };
  assert.deepEqual(route().env, {});
  route().observe(reply);
  const hint = (await fs.readdir(dir)).find((name) => name.startsWith("bd-device-"));
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, hint))), {
    metal_fallback: 700_000,
    mask: 700_000,
  });
  now += 120_000;
  const warm = route();
  assert.deepEqual(warm.env, { BD_FEATURE_BACKEND: "metal_fallback", BD_MASK_METAL: "1" });
  warm.observe(reply);
  now = 700_001;
  assert.deepEqual(route().env, {});
  route().observe(reply);
  route().observe({ featureBackend: "cpu_fallback", foreground: { backend: "ane_default" } });
  assert.deepEqual(route().env, { BD_FEATURE_BACKEND: "cpu_fallback" });
  await fs.writeFile(binary, "a new version");
  assert.deepEqual(route().env, {});
  const absent = visionRoute(binary, { dir: path.join(dir, "missing") });
  assert.doesNotThrow(() => absent.observe(reply));
  assert.deepEqual(absent.env, {});
});

test("explicit setup carries a bounded device preference across restarts, independent from query hints", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "vision-probe-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const binary = path.join(dir, "vision");
  await fs.writeFile(binary, "v1");
  let now = 150000;
  const data = { dir, clock: () => now };
  const other = { ...data, dir: path.join(dir, "other") };
  await fs.mkdir(other.dir);
  assert.equal(rememberSetup(binary, data), false);
  visionRoute(binary, data).observe({
    featureBackend: "metal_fallback",
    foreground: { backend: "metal_gpu_fallback" },
  });
  assert.deepEqual(visionRoute(binary, other).env, {});
  assert.equal(rememberSetup(binary, data), true);
  const preferences = { BD_FEATURE_BACKEND: "metal_fallback", BD_MASK_METAL: "1" };
  now += 3600000;
  assert.deepEqual(visionRoute(binary, other).env, preferences);
  visionRoute(binary, other).observe({ featureBackend: "system", foreground: { backend: "ane_default" } });
  assert.deepEqual(visionRoute(binary, other).env, {});
  now += 3600000;
  assert.deepEqual(visionRoute(binary, other).env, preferences);
  assert.deepEqual(visionRoute(binary, { ...other, clock: () => now + 7 * 86400000 }).env, {});
  await fs.writeFile(binary, "version2");
  assert.deepEqual(visionRoute(binary, other).env, {});
});
