import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import {Document,NodeIO} from "@gltf-transform/core";
import {bindConstruction,constructionScore,passes} from "@bluedraft/brain/construction-score.mjs";
import {recordConstruction} from "@bluedraft/brain/construction-ledger.mjs";
import {writeLiveStageFile} from "../server/studio-server.mjs";
import {creationPlayback,followPlayback} from "../src/utils/creationTrack.ts";

// One new scene per export, like a compiler repacking its attribute buffers.
async function exportParts(rows){
  const doc=new Document(),scene=doc.createScene(),bin=doc.createBuffer();
  for(const [name,scale=1,red=0] of rows){
    const pos=doc.createAccessor().setType("VEC3").setBuffer(bin).setArray(new Float32Array([0,0,0,scale,0,0,0,1,0]));
    const mat=doc.createMaterial().setBaseColorFactor([red,.2,.3,1]);
    const prim=doc.createPrimitive().setAttribute("POSITION",pos).setMaterial(mat);
    scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
  }
  return Buffer.from(await new NodeIO().writeBinary(doc));
}

function writer(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"creation-recorded-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let i=0;
  return async (stage,phase,rows,extra={})=>{
    const file="view.glb";
    if(rows)fs.writeFileSync(path.join(dir,file),await exportParts(rows));
    const event={runId:"run",stage,phase,status:"running",message:"pass "+(++i),
      checkpointFile:rows?file:undefined,checkpointRole:phase,...extra};
    writeLiveStageFile(dir,event);
    const pipeline=JSON.parse(fs.readFileSync(path.join(dir,"live_stage.json")));
    const list=creationPlayback({id:"project",refs:[],glbs:[],pipeline:{...pipeline,active:event.status==="running"}});
    return {e:pipeline.events.at(-1),list};
  };
}

test("real checkpoint order survives repacking, size sorting, live updates and reopening",async t=>{
  const write=writer(t);
  const a=await write(2,"drawing",[["spindle"]]);
  const b=await write(2,"drawing",[["gear"],["spindle"],["washer"]]);
  const live=b.list.at(-1);
  assert.deepEqual(passes(live.mesh.construction,"form"),[1,2]);
  assert.deepEqual(followPlayback(b.list,a.list.at(-1),1),{index:0,at:.35});
  await write(3,"geometry",[["spindle"],["washer"],["gear"]]);
  await write(4,"materials",[["spindle"],["washer",1,.8],["gear"]]);
  const final=[["spindle",1,.7],["washer",1,.5],["gear"]];
  await write(4,"materials",final);
  const {list}=await write(5,"verify",final,{status:"done"});
  for(const ch of [2,3,4]){
    const record=list.find(b=>b.chapter===ch).mesh.construction;
    const score=constructionScore(record,["1/0","2/0","0/0"]);
    assert.deepEqual(score.form.pieces.map(p=>p.seq),[2,2,1]);
    if(ch===4){
      assert.deepEqual(score.coat.times,[4,5]);
      assert.equal(score.coat.pieces[0].base.end,.5);
      assert.equal(score.coat.pieces[0].start,.5);
      assert.equal(score.coat.pieces[1],undefined);
    }
  }
});

test("changed geometry starts a new pass, validation and heartbeats do not",async t=>{
  const write=writer(t);
  await write(3,"shell",[["hub"],["shaft"]]);
  await write(3,"geometry");
  const rows=[["hub",2],["shaft"]];
  const {e}=await write(3,"assembly",rows);
  assert.deepEqual(e.construction.parts.map(p=>p.form),[3,1]);
  const {e:done}=await write(5,"verify",rows,{status:"done"});
  assert.deepEqual(passes(done.construction,"form"),[1,3]);
});

test("recording never crosses retries, re-solves, errors or runs",async t=>{
  const write=writer(t);
  const a=[["beam"]],b=[...a,["arm"]];
  await write(2,"drawing",a);
  const retry=await write(2,"drawing",b,{attempt:2});
  assert.deepEqual(passes(retry.e.construction,"form"),[2]);
  await write(2,"solve");
  const redo=await write(2,"drawing",a);
  assert.deepEqual(passes(redo.e.construction,"form"),[4]);
  await write(2,"drawing",b,{status:"error"});
  const after=await write(2,"drawing",b);
  assert.deepEqual(passes(after.e.construction,"form"),[6]);
  const other=await write(2,"drawing",a,{runId:"other"});
  assert.deepEqual(passes(other.e.construction,"form"),[7]);
});

test("single snapshots, malformed receipts and partial bindings keep inferred choreography",async t=>{
  const write=writer(t);
  const {e}=await write(3,"geometry",[["blade"],["grip"]],{construction:{parts:[]}});
  const r=e.construction;
  assert.ok(bindConstruction(e,r.hash));
  assert.equal(constructionScore(r,["0/0","1/0"]).form,undefined);
  assert.equal(constructionScore(r,["0/0"]),undefined);
  assert.equal(constructionScore(r,["0/0","1/0","8/0"]),undefined);
  assert.equal(bindConstruction(e,"0".repeat(64)),undefined);
  assert.equal(bindConstruction({...e,runId:"old"},r.hash),undefined);
  for(const parts of [[r.parts[0],r.parts[0]],[{...r.parts[0],form:e.seq+1}],[{...r.parts[1],coat:-1}]]){
    assert.equal(bindConstruction({...e,construction:{...r,parts}},r.hash),undefined);
  }
  for(const bytes of [Buffer.from("bad"),await exportParts([["same"],["same"]])]){
    const hash=createHash("sha256").update(bytes).digest("hex");
    assert.equal(recordConstruction(bytes,{...e,artifact:{...e.artifact,hash}},[]),undefined);
  }
});
