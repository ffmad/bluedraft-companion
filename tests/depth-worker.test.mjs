import assert from "node:assert/strict";
import test from "node:test";
import { DepthWorker } from "../server/depth-worker.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";

const fixture = async (t, options) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "capture-pipe-"));
  const file = path.join(dir, "count");
  const worker = new DepthWorker(options);
  t.after(async () => {
    worker.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const config = {
    command: process.execPath,
    args: [
      "-e",
      `
    const fs=require("node:fs");
    fs.appendFileSync(process.env.COUNTER,"+");
    require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
      const [q]=JSON.parse(line);
      if(q==="crash") process.exit(1);
      if(q==="hang") return;
      setTimeout(()=>console.log(q==="bad"?"failed":"ok"),q==="slow"?25:1);
    })`,
    ],
    env: { COUNTER: file },
    version: 1,
  };
  return { worker, config, count: async () => (await fs.readFile(file, "utf8")).length };
};

test("capture depth shares a bounded process, orders answers and invalidates changed weights", async (t) => {
  const { worker, config, count } = await fixture(t);
  assert.deepEqual(await Promise.all([["slow"], ["bad"], []].map((q) => worker.run(config, q))), [
    true,
    false,
    true,
  ]);
  assert.equal(await count(), 1);
  assert.equal(await worker.run({ ...config, version: 2 }, []), true);
  assert.equal(await count(), 2);
});

test("capture depth recovers from crashes and timeouts and releases the idle model", async (t) => {
  const { worker, config, count } = await fixture(t, { idleMs: 40, timeoutMs: 1500 });
  assert.equal(await worker.run(config, ["crash"]), false);
  assert.equal(await worker.run(config, []), true);
  await delay(90);
  assert.equal(await worker.run(config, []), true);
  assert.equal(await count(), 3);
  assert.equal(await worker.run(config, ["hang"]), false);
  assert.equal(await worker.run(config, []), true);
  assert.equal(await count(), 4);
  assert.equal(
    await worker.run({ ...config, version: 3, command: path.join(path.sep, "no-such-capture-binary") }, []),
    false,
  );
});
