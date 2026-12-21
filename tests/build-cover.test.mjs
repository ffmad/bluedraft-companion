import test from "node:test";
import assert from "node:assert/strict";
import {makeCover,verifiedCover} from "../server/build-cover.mjs";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {createHash} from "node:crypto";
import sharp from "sharp";

const sha=b=>createHash("sha256").update(b).digest("hex");
const scene=(t,extra={})=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"cover-test-"));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const file=path.join(dir,"test.glb");
  const json=Buffer.from(JSON.stringify({buffers:[{}],...extra}));
  const bytes=Buffer.alloc(20+json.length);
  [0x46546c67,2,bytes.length,json.length,0x4e4f534a].forEach((a,i)=>bytes.writeUInt32LE(a,i*4));
  json.copy(bytes,20);
  fs.writeFileSync(file,bytes);
  const model=sha(bytes);
  return {dir,file,report:{final_glb:"test.glb",portable:{model},gltf:{model,status:"checked",errors:0}}};
};
test("studio poster requires the exact checked embedded GLB. No tools on mismatches",async t=>{
  let calls=0;
  const never=async()=>{calls++},s=new AbortController();
  for(const opts of [{images:[{uri:"missing.png"}]},{extensionsUsed:["KHR_draco_mesh_compression"]},{buffers:[{uri:"test.bin"}]}]){
    const {file,report}=scene(t,opts);
    assert.equal(await makeCover(file,report.gltf,s.signal,never),undefined);
  }
  const {file,report}=scene(t);
  for(const change of [{status:"unavailable"},{model:"bad"},{errors:1}]){
    assert.equal(await makeCover(file,{...report.gltf,...change},s.signal,never),undefined);
  }
  s.abort();
  await assert.rejects(()=>makeCover(file,report.gltf,s.signal,never),{name:"AbortError"});
  assert.equal(calls,0);
});
test("isolated studio poster survives reopen and invalidates on either side of the receipt",async t=>{
  const {dir,file,report}=scene(t);
  let scratch;
  const draw=async (name,args,cwd,signal,stdin,timeout,env)=>{
    assert.equal(name,"jolteon");
    scratch=cwd;
    assert.notEqual(cwd,dir);
    assert.equal(env.HOME,cwd);
    assert.deepEqual(fs.readdirSync(cwd),["model.glb"]);
    const svg=Buffer.from('<svg width="960" height="960"><circle r="220" cx="480" cy="480" fill="red"/></svg>');
    await sharp(svg).png().toFile(path.join(cwd,"poster.png"));
  };
  const c=await makeCover(file,report.gltf,new AbortController().signal,draw);
  assert.ok(c?.bytes.length);
  assert.equal(fs.existsSync(scratch),false);
  report.cover=c.receipt;
  const still=path.join(dir,c.name);
  fs.writeFileSync(still,c.bytes);
  const show=()=>verifiedCover(dir,report,"test.glb","my scene")?.url;
  assert.equal(show(),"/api/file/my%20scene/"+c.name);
  for(const bad of [{gltf:{...report.gltf,errors:1}},{cover:{...report.cover,sha:[report.cover.sha]}}])
    assert.equal(verifiedCover(dir,{...report,...bad},"test.glb","my scene"),undefined);
  fs.writeFileSync(still,Buffer.alloc(c.bytes.length));
  assert.equal(show(),undefined);
  fs.writeFileSync(still,c.bytes);
  assert.ok(show());
  fs.appendFileSync(file,"-");
  assert.equal(show(),undefined);
});
test("discard clipped, empty or failed renders without changing the source",async t=>{
  const {file,report,dir}=scene(t);
  for(const alpha of [0,1,null]){
    const result=await makeCover(file,report.gltf,new AbortController().signal,async(_,__,cwd)=>{
      if(alpha===null)throw Error("GPU unavailable");
      await sharp({create:{width:960,height:960,channels:4,background:{r:120,g:150,b:12,alpha}}}).png().toFile(path.join(cwd,"poster.png"));
    });
    assert.equal(result,undefined);
    assert.deepEqual(fs.readdirSync(dir),["test.glb"]);
  }
});
