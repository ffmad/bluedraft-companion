import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Document,NodeIO} from "@gltf-transform/core";
import {attachFinish,embeddedFinish,exportFinish,validateFinish} from "../server/portable-finish.mjs";
import runner from "../server/project-runner.cjs";
import {checkedEdit,createIteration,packSource} from "../server/iterations.mjs";
import {snapshot} from "../packages/project-runtime/blueprint.ts";
import {problems,reviewReason} from "../src/utils/projectSpace.ts";

const doc=new Document(),buf=doc.createBuffer();
const positions=doc.createAccessor().setBuffer(buf).setType("VEC3").setArray(new Float32Array([0,0,0,1,0,0,0,1,0]));
doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute("POSITION",positions))));
const glb=Buffer.from(await new NodeIO().writeBinary(doc));
const source=runner.applyChanges(null,{"main.bp.toml":"# portable test\n"},"0.10.2");
const complete=attachFinish(source,glb);

test("Finish travels in a checked v1 archive and becomes unavailable on any source change",async()=>{
  assert.equal(embeddedFinish(source),undefined);
  assert.equal(embeddedFinish(complete).sha256,runner.hash(glb));
  assert.equal(runner.applyChanges(complete,{}).revision,complete.revision);
  const changed={"main.bp.toml":"# different\n"};
  const draft=runner.applyChanges(complete,changed,"0.10.2");
  assert.equal(embeddedFinish(draft),undefined);
  assert.equal(checkedEdit(complete,complete.revision,draft,"0.10.2").revision,draft.revision);
  assert.equal(embeddedFinish(await snapshot(complete,changed,"0.10.2")),undefined);
  assert.equal(embeddedFinish(runner.applyChanges(complete,{"knowledge/note.md":"test"},"0.10.2")),undefined);
  const bad=structuredClone(complete);
  bad.files[0]=draft.files[0];
  bad.revision=runner.revision(bad.root,bad.files);
  assert.throws(()=>embeddedFinish(runner.validate(bad)),/another source/);
  bad.files[1].data="AAAA";
  assert.throws(()=>runner.validate(bad),/checksum/);
});

test("Reject truncated, remote and oversized attachments",()=>{
  assert.throws(()=>validateFinish(glb.subarray(0,-1)),/Invalid embedded/);
  const remote=Buffer.from(glb);
  const jsonEnd=20+remote.readUInt32LE(12);
  const obj=JSON.parse(remote.toString("utf8",20,jsonEnd));
  obj.buffers[0].uri="https://invalid.example/asset.bin";
  const json=Buffer.from(JSON.stringify(obj)),pad=Buffer.alloc((4-json.length%4)%4,32);
  const external=Buffer.concat([remote.subarray(0,20),json,pad,remote.subarray(jsonEnd)]);
  external.writeUInt32LE(external.length,8);external.writeUInt32LE(json.length+pad.length,12);
  assert.throws(()=>validateFinish(external),/Invalid embedded/);
  assert.throws(()=>attachFinish(source,Buffer.alloc(32*1024*1024)),/limit/);
});

test("Export reads the local receipt, opts into photos, and never promotes an imported model to verified geometry",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"bd-portable-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const name="asset_baked.glb";
  fs.writeFileSync(path.join(dir,name),glb);
  fs.mkdirSync(path.join(dir,"refs"));fs.writeFileSync(path.join(dir,"refs","one.png"),"photo");
  const pr={dir,glbs:[{name}],refs:[{name:"one.png"}]};
  fs.writeFileSync(path.join(dir,"build-report.json"),JSON.stringify({schema_version:"bluedraft.build.v1",
    passed:true,dry_run:false,final_glb:name,portable:{model:runner.hash(glb),inputs:{[source.root]:source.files[0].sha256}}}));
  assert.equal(exportFinish(pr,source).revision,complete.revision);
  const pkg=exportFinish(pr,source,source.revision,true);
  assert(pkg.files.some(f=>f.path==="refs/one.png"));
  assert(!pkg.files.some(f=>f.path==="build-report.json"));
  assert.throws(()=>exportFinish(pr,runner.applyChanges(source,{[source.root]:"changed"},"0.10.2")),/changed/);
  fs.writeFileSync(path.join(dir,name),Buffer.concat([glb,Buffer.alloc(1)]));
  assert.throws(()=>exportFinish(pr,source),/changed/);
  const anchor={id:"trial",dir:path.join(dir,"library/trial/v1"),displayName:"Trial",managed:true};
  const target=createIteration({projects:[],store:dir,source:anchor,pkg,initial:true,
    result:{model:glb.toString("base64"),finishPath:embeddedFinish(pkg).path,blueprint:{},svg:"<svg/>"}});
  const saved={dir:target,iteration:JSON.parse(fs.readFileSync(path.join(target,"iteration.json")))};
  assert.equal(saved.iteration.layoutOnly,true);
  assert.equal(saved.iteration.embeddedFinish,true);
  assert.equal(fs.existsSync(path.join(saved.dir,"verify_geo.json")),false);
  assert.deepEqual(fs.readFileSync(path.join(saved.dir,"finish-preview.glb")),glb);
  assert.equal((await packSource({...anchor,...saved})).revision,pkg.revision);
  const look={version:1,enabled:true,gains:{metal:0.9}};
  const adjusted=await packSource({...anchor,...saved,look});
  assert.notEqual(adjusted.revision,pkg.revision);
  assert.equal(embeddedFinish(adjusted).sha256,runner.hash(glb));
  assert.ok(adjusted.files.find(f=>f.path==="refs/one.png"));
  fs.writeFileSync(path.join(target,"studio.surfaces.json"),"{}");
  assert.equal((await packSource({...anchor,...saved,look})).revision,adjusted.revision);
  fs.writeFileSync(path.join(target,pkg.root),"# changed\n");
  assert.equal(embeddedFinish(await packSource({...anchor,...saved,look})),undefined);
  fs.unlinkSync(path.join(target,pkg.root));
  await assert.rejects(packSource({...anchor,...saved,look}),/blueprint is missing/);

});

test("A manufacturing advisory is visible without counting as a failed check",()=>{
  const p={summary:{dfmPassed:null,dfmAdvisories:1}};
  assert.deepEqual(problems(p),[]);
  assert.equal(reviewReason(p),"Manufacturing advisory");
  assert.deepEqual(problems({summary:{dfmPassed:false}}),["Manufacturing"]);
});

test("Native compiler residue stays out of source while old receipts can still travel",async t=>{
  const {finishedInputs}=await import("../server/finish-validation.mjs");
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"bd-recipe-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const pr={dir,glbs:[{name:"main_baked.glb"}]}, copy="main.74760.0.bound.sculta";
  function recipe(text){
    const data=Buffer.from(text);
    const files=[...source.files,{path:"main.sculta",sha256:runner.hash(data),data:data.toString("base64")}];
    return runner.validate({...source,files,revision:runner.revision(source.root,files)});
  }
  const pkg=recipe("part()");
  for(const f of pkg.files)fs.writeFileSync(path.join(dir,f.path),Buffer.from(f.data,"base64"));
  fs.writeFileSync(path.join(dir,copy),"generated");
  fs.writeFileSync(path.join(dir,"main_baked.glb"),glb);
  const receipt=finishedInputs(dir,runner.hash(glb));
  assert(!Object.hasOwn(receipt.inputs,copy));
  assert(Object.hasOwn(receipt.inputs,"main.sculta"));
  const write=()=>fs.writeFileSync(path.join(dir,"build-report.json"),JSON.stringify({
    schema_version:"bluedraft.build.v1",passed:true,dry_run:false,final_glb:"main_baked.glb",portable:receipt}));
  write();
  assert(embeddedFinish(exportFinish(pr,pkg)));
  receipt.inputs[copy]=runner.hash(Buffer.from("generated"));
  write();
  assert(embeddedFinish(exportFinish(pr,pkg)));
  assert.throws(()=>exportFinish(pr,recipe("edit()")),/changed/);
  receipt.inputs["other.74760.0.bound.sculta"]=receipt.inputs[copy];write();
  assert.throws(()=>exportFinish(pr,pkg),/changed/);
});
