import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { withShape } from "../server/shape-local.mjs";

test("model-assisted capture is opt-in, bounded and cannot replace a failed build", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bd-shape-"));
  const keys = ["BLUEDRAFT_SHAPE_HELPER","BLUEDRAFT_SHAPE_WEIGHTS"];
  const before = keys.map(k => process.env[k]);
  t.after(async () => {
    keys.forEach((k,i) => before[i] === undefined ? delete process.env[k] : process.env[k] = before[i]);
    await fs.rm(dir, { recursive: true, force: true });
  });
  const report = {};
  const job = {dir, image:"source.png", depth:"depth.dpt", focus:[0.1,0.2], report};
  const skip = prior => assert.equal(prior, undefined);
  delete process.env[keys[0]];
  await withShape(job,skip);
  assert.equal(report.shape, undefined);
  const file = path.join(dir,"helper");
  process.env[keys[0]]=file;
  process.env[keys[1]]=file;
  await fs.writeFile(file, `#!${process.execPath}
    process.stdin.once("data",buffer => {
      const [[input,output]]=JSON.parse(buffer);
      const blob=Buffer.alloc(37+24**3);
      blob.write('BDV1');
      blob[4]=24;
      require('fs').writeFileSync(output,blob);
      console.log("ok");
    });`, { mode:0o700 });
  const seen=[];
  job.engine = async args => {
    seen.push(args);
    assert.ok(args.includes("--if-uncertain"));
    assert.equal(args.at(-1),"0.1,0.2");
    return false;
  };
  await withShape(job,skip);
  assert.equal(seen.length,1);
  assert.equal(report.shape.status,"retained");
  job.engine=async args => {
    await fs.writeFile(args[args.indexOf("--out")+1], "image");
    return true;
  };
  await withShape(job,skip);
  assert.equal(report.shape.status,"unavailable"); // foreign digest
  job.engine=async () => { throw Object.assign(Error("full"),{ code:"ENOSPC" }); };
  await assert.rejects(withShape(job,skip),/full/);
  let builds=0;
  job.engine=async () => false;
  await assert.rejects(withShape(job,() => { builds++; throw Error("geometry"); }),/geometry/);
  assert.equal(builds,1);
  assert.deepEqual(await fs.readdir(dir),["helper"]);
});
