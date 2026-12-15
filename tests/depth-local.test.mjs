import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { LocalDepth, metalConfig } from "../server/depth-local.mjs";

test("device selection respects the operator's offline model and device choices", async () => {
  for (const overrides of [
    { BLUEDRAFT_DEPTH: "off" },
    { BLUEDRAFT_DEPTH_PYTHON: "py" },
    { BLUEDRAFT_DEPTH_DEVICE: "cpu" },
    { BLUEDRAFT_DEPTH_DIRECT: "0" },
    { BLUEDRAFT_DEPTH: "python" },
    { BLUEDRAFT_DEPTH_HELPER: "relative/path" },
  ]) {
    assert.equal(
      await metalConfig("/model", "1", { BLUEDRAFT_DEPTH_HELPER: process.execPath, ...overrides }),
      undefined,
    );
  }
});

test("depth batch failure does not mix backends, publish partial fields or overwrite another output", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bd-field-"));
  const depth = new LocalDepth();
  t.after(async () => {
    depth.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const config = (version) => ({
    command: process.execPath,
    version,
    env: { BACKEND: version },
    args: [
      "-e",
      `
    const fs = require("node:fs");
    let full=process.env.BACKEND==="storage";
    const field=Buffer.alloc(8+4*14*14,process.env.BACKEND==="python"?1:2);
    field.writeUInt32LE(14,0);field.writeUInt32LE(14,4);
    require("readline").createInterface({input:process.stdin}).on("line",line=>{
      try {
        for(const [i,[_,dst]] of JSON.parse(line).entries()){
          if(full&&i===1) { full=false; console.log("storage");return; }
          if(process.env.BACKEND==="crash"&&i===1)process.exit(1);
          fs.writeFileSync(dst,process.env.BACKEND==="short"?field.subarray(0,32):field,{flag:"wx"});
        }
        console.log("ok");
      } catch {console.log("failed");}
    });
  `,
    ],
  });
  const run = (name, mode = false) =>
    depth.run(
      { metal: config(name), python: config("python"), requireMetal: mode },
      ["a", "b"].map((k) => ["in", path.join(dir, k)]),
    );
  const remove = async () => Promise.all(["a", "b"].map((k) => fs.unlink(path.join(dir, k))));
  const check = async (c) => {
    assert.deepEqual((await fs.readdir(dir)).sort(), ["a", "b"]);
    for (const k of ["a", "b"]) assert.equal((await fs.readFile(path.join(dir, k)))[8], c);
  };
  await assert.rejects(run("storage"), { code: "ENOSPC" });
  assert.deepEqual(await fs.readdir(dir), []);
  assert.equal(await run("storage"), "metal");
  await check(2);
  await remove();
  assert.equal(await run("crash"), "python");
  await check(1);
  await remove();
  assert.equal(await run("short", true), null);
  assert.deepEqual(await fs.readdir(dir), []);
  assert.equal(await run("fixed"), "metal");
  await check(2);
  await fs.unlink(path.join(dir, "a"));
  assert.equal(await run("fixed", true), null);
  assert.deepEqual(await fs.readdir(dir), ["b"]);
  assert.equal((await fs.readFile(path.join(dir, "b")))[8], 2);
});
