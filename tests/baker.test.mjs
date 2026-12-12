import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolveBaker, probeBaker } from "../server/baker.mjs";

test("baker resolution works with a standalone checkout and respects explicit overrides", async t => {
  const root = await mkdtemp(join(tmpdir(), "bd baker "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = join(root, "legacy.py");
  const checkout = join(root, "target", "release", process.platform === "win32" ? "bluedraft-baker.exe" : "bluedraft-baker");
  const installed = join(root, process.platform === "win32" ? "bluedraft-baker.exe" : "bluedraft-baker");
  await mkdir(join(root, "target", "release"), { recursive: true });
  for (const file of [checkout, installed, script]) {
    await writeFile(file, "# dummy");
    if (file !== script) await chmod(file, 0o755);
  }
  assert.equal(resolveBaker({}, [checkout, installed]).file, checkout);
  assert.equal(resolveBaker({}, [join(root, "missing"), checkout]).file, checkout);
  assert.equal(resolveBaker({ PATH: root }, checkout).file, installed);
  assert.equal(resolveBaker({ PATH: root, BLUEDRAFT_BAKER: checkout }, null).file, checkout);
  const legacy = resolveBaker({ BLUEDRAFT_BAKER_SCRIPT: script, BLUEDRAFT_BAKER: checkout }, null);
  assert.deepEqual(legacy, { command: "python3", prefix: [script], legacy: true, file: script });
  assert.equal(resolveBaker({ PATH: root, BLUEDRAFT_BAKER: join(root, "missing") }, checkout), null);
  assert.equal(resolveBaker({}, null), null);
});

test("Companion forwards bake arguments without invoking a shell", { skip: process.platform === "win32" }, async t => {
  const root = await mkdtemp(join(tmpdir(), "bd proxy "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tool = join(root, "fake-baker");
  await writeFile(tool, '#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv[2] === "doctor" ? {ready:true, version:"0.2.0"} : process.argv.slice(2)));\n', { mode: 0o755 });
  const args = ["--in", "one two.glb", "--config", "materials.json", "--out", "output.glb"];
  const cli = fileURLToPath(new URL("../bin/bluedraft-companion.mjs", import.meta.url));
  const env = { ...process.env, BLUEDRAFT_BAKER: tool, BLUEDRAFT_BAKER_SCRIPT: "" };
  const result = spawnSync(process.execPath, [cli, "bake", ...args], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ["bake", ...args]);
});

test("missing baker is a diagnostic, not a requirement for the workbench", t => {
  const original = process.env.BLUEDRAFT_BAKER_SCRIPT;
  t.after(() => {
    if (original === undefined) delete process.env.BLUEDRAFT_BAKER_SCRIPT;
    else process.env.BLUEDRAFT_BAKER_SCRIPT = original;
  });
  process.env.BLUEDRAFT_BAKER_SCRIPT = join(tmpdir(), "missing-baker-" + process.pid);
  const info = probeBaker();
  assert.equal(info.installed, false);
  assert.equal(info.tier, "recommended");
});

test("doctor reports the native codec without an interpreter version", { skip: process.platform === "win32" }, async t => {
  const root = await mkdtemp(join(tmpdir(), "bd native "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tool = join(root, process.platform === "win32" ? "bluedraft-baker.exe" : "bluedraft-baker");
  const previous = process.env.BLUEDRAFT_BAKER_SCRIPT;
  t.after(() => {
    if (previous === undefined) delete process.env.BLUEDRAFT_BAKER_SCRIPT;
    else process.env.BLUEDRAFT_BAKER_SCRIPT = previous;
  });
  process.env.BLUEDRAFT_BAKER_SCRIPT = tool;
  for (const quality of [true, false]) {
    const status = { version: "0.2.0", kernel: "rust", ready: true, webp: true, webp_quality: quality };
    await writeFile(tool, '#!/usr/bin/env node\nif(process.argv.slice(2).join(" ")!=="doctor --json") process.exit(1);\nconsole.log(' +
      JSON.stringify(JSON.stringify(status)) + ');\n', { mode: 0o755 });
    const info = probeBaker();
    assert.equal(info.installed, true);
    assert.equal(info.version, "0.2.0 · Rust · " + (quality ? "WebP" : "WebP lossless"));
  }
});
