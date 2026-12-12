import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, symlinkSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import manifest from "../package.json" with { type: "json" };
import runner from "../server/project-runner.cjs";
import { requireProject, requireTool } from "../packages/project-runtime/compatibility.mjs";
import { snapshot, starter } from "../packages/project-runtime/blueprint.ts";

const here = fileURLToPath(new URL("..", import.meta.url));
function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), "bd-compat-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}
function invoke(home, args, env = {}, input) {
  return spawnSync(process.execPath, args, {
    cwd: here, encoding: "utf8", timeout: 15000, input,
    env: { ...process.env, HOME: home, BLUEDRAFT_BRAIN_DIR: join(home, "brain"), ...env },
  });
}

test("stable Core and Baker ranges exclude old, breaking and ambiguous versions", () => {
  for (const [tool, accepted, rejected] of [
    ["bluedraft", ["0.10.0", "0.10.123"], ["0.9.42","0.11.0","1.0.0"]],
    ["bluedraft-baker", ["0.2.0","0.2.12"], ["0.1.99","0.3.0"]],
  ]) {
    for (const v of accepted) assert.equal(requireTool(tool, v), v);
    for (const v of [...rejected, "0.10.0-rc.1", "0.2", "0.10.4294967296", "0.02.0", null])
      assert.throws(() => requireTool(tool, v));
  }
});

test("version metadata preserves source identity and obeys the declared floor in both editors", async () => {
  const base = runner.applyChanges(null, starter(), "0.10.1");
  assert.equal(base.engine, "0.10.1");
  assert.equal("minEngine" in base, false);
  assert.equal(requireProject(base, "0.10.0"), "0.10.0");
  const newer = { ...base, engine: "0.11.0" };
  assert.throws(() => runner.validate(newer), /requires BlueDraft >= 0.11.0/);
  assert.throws(() => runner.validate({ ...base, minEngine: "0.10.2" }), /exceeds producer/);
  assert.throws(() => runner.validate({ ...base, minEngine: null }), /minEngine/);
  const shared = { ...newer, minEngine: "0.10.1" };
  assert.deepEqual(runner.applyChanges(shared, {}, "0.10.1"), shared);
  assert.deepEqual(await snapshot(shared, {}, "0.10.1"), shared);
  assert.throws(() => runner.applyChanges(shared, {}, "0.10.0"), /installed 0.10.0/);
  const change = { "knowledge/change.md": "Increase the footprint" };
  const edited = runner.applyChanges(shared, change, "0.10.2");
  assert.equal(edited.engine, "0.10.2");
  assert.equal(edited.minEngine, "0.10.1");
  assert.notEqual(edited.revision, base.revision);
  assert.deepEqual(await snapshot(shared, change, "0.10.2"), edited);
});

test("Doctor and real entry points refuse incompatible tools before building", { skip: process.platform === "win32" }, async t => {
  const home = sandbox(t);
  const marker = join(home, "executed");
  const bin = join(home, "probe");
  writeFileSync(bin, '#!/usr/bin/env node\n' +
    'if (process.argv[2] === "--version") console.log("bluedraft 0.9.0");\n' +
    'else if (process.argv[2] === "doctor") console.log(JSON.stringify({ready:true,version:"0.1.0"}));\n' +
    'else require("node:fs").writeFileSync(' + JSON.stringify(marker) + ', "bad");\n', { mode: 0o755 });
  const env = { BLUEDRAFT_BIN: bin, BLUEDRAFT_BAKER: bin, BLUEDRAFT_BAKER_SCRIPT: "" };
  const cli = "bin/bluedraft-companion.mjs";
  const result = invoke(home, [cli, "doctor", "--json"], env);
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ready, false);
  for (const id of ["bluedraft", "pbr-baker"]) {
    const item = report.tools.find(tool => tool.id === id);
    assert.equal(item.compatible, false);
    assert.match(item.version, /incompatible/);
  }
  for (const args of [["bake", "--in", "a.glb"], ["project", "pack", "x.bp.toml"]]) {
    const res = invoke(home, [cli, ...args], env);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /incompatible/);
  }
  const previous = process.env.BLUEDRAFT_BIN;
  process.env.BLUEDRAFT_BIN = bin;
  t.after(() => { if (previous) process.env.BLUEDRAFT_BIN = previous; else delete process.env.BLUEDRAFT_BIN; });
  await assert.rejects(runner.pack("x.bp.toml"), /incompatible/);
  await assert.rejects(runner.render(runner.applyChanges(null, starter())), /incompatible/);
  assert.equal(existsSync(marker), false);
});

test("Brain and registry MCP handshakes report the installed Companion version", t => {
  const home = sandbox(t);
  for (const command of [["server/brain-mcp.mjs"], ["bin/bluedraft-companion.mjs", "registry", "mcp"]]) {
    const res = invoke(home, command, {}, '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(JSON.parse(res.stdout).result.serverInfo.version, manifest.version);
  }
});

test("the checkout exposes the CLI used by the quickstart and plugin", { skip: process.platform === "win32" }, t => {
  // Keep global installs out of the search path, including launchers next to node.
  const home = sandbox(t);
  symlinkSync(process.execPath, join(home, "node"));
  const result = spawnSync("bluedraft-companion", ["--help"], {
    cwd: home, encoding: "utf8", timeout: 15000,
    env: { HOME: home, PATH: [join(here, "bin"), home].join(delimiter) },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /bluedraft-companion serve/);
});
