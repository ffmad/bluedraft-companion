import test from "node:test";
import assert from "node:assert/strict";
import { nativeOutput, stageMatches } from "../server/verified-model.mjs";
import { comparePose, validatePlan } from "../server/produce.mjs";

test("use the final model from a successful real native build only", () => {
  const files = ["part_baked.glb", "part_animated.glb"];
  const report = { schema_version: "bluedraft.build.v1", passed: true, dry_run: false, final_glb: files[1] };
  assert.equal(nativeOutput(report, files), files[1]);
  for (const change of [{passed:false}, {dry_run:true}, {final_glb:"missing.glb"}, {final_glb:"../part.glb"}]) {
    assert.equal(nativeOutput({...report,...change}, files), null);
  }
  assert.equal(nativeOutput(null, files), null);
});

test("capture waits for the right model even after the canvas has loaded", () => {
  const state = { id:"part", bridge:true, title:"Part", width:640, height:480 };
  const url = "/api/file/part/part_animated.glb";
  const model = { url, meshes:4 };
  assert.equal(stageMatches(state, "part", null), true);
  assert.equal(stageMatches(state, "part", url), false);
  for (const change of [{blockout:true}, {loading:true}, {url:"old.glb"}, {meshes:0}, {error:"load failed"}]) {
    assert.equal(stageMatches({...state,model:{...model,...change}}, "part", url), false);
  }
  assert.equal(stageMatches({...state,model}, "part", url+"?v=2"), true);
});

test("only explicitly named declarative production tasks and safe outputs", () => {
  const pose = {name:"half",clip:"open",time:0.3};
  const sample = {views:["hero.jolt"], poses:[pose], include:["refs/front.png"]};
  assert.deepEqual(validatePlan(sample), sample);
  for (const bad of [{exec:["script"]}, {views:["../scene.jolt"]}, {views:["four.jolt"]},
    {include:["../file"]}, {poses:[pose,pose]}, {poses:[{...pose,name:"../bad"}]}, {poses:[{...pose,time:-1}]}]) {
    assert.throws(() => validatePlan(bad));
  }
});

import { dependencies, renderCache } from "../server/render-cache.mjs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

test("an expected visual pose change fails on the rest frame or a missing image", () => {
  const same = {hero:{png:"a"}, "pose-end":{png:"a"}};
  const pose = {name:"end",expectChange:true};
  assert.throws(() => comparePose(pose,same), /identical/);
  assert.throws(() => comparePose(pose,{}), /Could not compare/);
  assert.match(comparePose({name:"end"},same), /identical/);
  assert.equal(comparePose(pose,{...same, "pose-end":{png:"b"}}),null);
});

test("edits must be finite variable changes", () => {
  assert.deepEqual(validatePlan({edit:{height:2}}).edit, {height:2});
  for (const edit of [{height:"100"}, {height:Infinity}, {"--bad":3}, {}]) {
    assert.throws(() => validatePlan({edit}));
  }
});

test("reuse only self-contained scenes, invalidate changed imports and damaged captures", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"bd-render-key-"));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const src = 'p = import("pose.glb", as="asset")\nenv("arch_overcast",ev=-1.45)\n';
  assert.deepEqual(dependencies(src),["pose.glb"]);
  assert.equal(dependencies(src+'env("studio.hdr")'),null);
  assert.equal(dependencies(src+'include("model")'),null);
  const write = (file,value) => fs.writeFile(path.join(dir,file),value);
  await fs.mkdir(path.join(dir,"checks"));
  await write("tool","executable");
  const exe = path.join(dir,"tool");
  await fs.chmod(exe,0o700);
  const png = path.join(dir,"hero.png");
  const log = path.join(dir,"hero.log");
  const model = Buffer.alloc(28);
  model.write("glTF");
  model.writeUInt32LE(8,12);
  model.write("{}      ",20);
  await write("pose.glb",model);
  await write("proof.jolt",src);
  let draws = 0;
  const check = async () => {
    const cache = await renderCache(dir,exe,true);
    const reused = await cache.check("hero",["eval","proof.jolt"],png,log, async () => {
      draws++;
      await write("hero.png","png");
      await write("hero.log","strict=PASS");
    });
    await write("checks/produce.json",JSON.stringify({renderProof:cache.entries}));
    return reused;
  };
  assert.equal(await check(),false);
  assert.equal(await check(),true);
  await write("hero.png","damage");
  assert.equal(await check(),false);
  await write("pose.glb",Buffer.concat([model,Buffer.from([9])]));
  assert.equal(await check(),false);
  assert.equal(draws,3);
});

import { JolteonBatchWorker } from "../server/jolteon-worker.mjs";

test("JolteonBatchWorker falls back cleanly when binary lacks batch-worker", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bd-worker-fallback-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const stub = path.join(dir, "fake-jolteon");
  await fs.writeFile(stub, "#!/bin/sh\nexit 2\n");
  await fs.chmod(stub, 0o700);
  const worker = new JolteonBatchWorker(stub, dir);
  const res = await worker.render("missing.glb", { size: [64, 64], out: path.join(dir, "o.png") });
  assert.equal(res, null);
  await worker.close();
});
