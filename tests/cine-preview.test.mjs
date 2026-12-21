import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createCinePreviewHost } from "../server/cine-preview.mjs";
import { sampleScalarTrack, sampleVecTrack } from "../server/stage-shot.mjs";
import { sample, edit, shiftInFrame, unpackDepth } from "../src/scene/cineEdit.ts";

function model(images=[]) {
  const json = {
    asset:{version:"2.0"}, scene:0, scenes:[{nodes:[0]}],
    nodes:[{translation:[1,2,3],children:[1]}, {mesh:0,scale:[.01,.01,.01]}, {mesh:0,translation:[400,400,400]}],
    meshes:[{primitives:[{attributes:{POSITION:0}}]}],
    accessors:[{bufferView:0,componentType:5126,count:3,type:"VEC3",min:[-1,-1,0],max:[1,1,0]}],
    bufferViews:[{buffer:0,byteLength:36}], buffers:[{byteLength:36}],images,
  };
  const data=Buffer.from(JSON.stringify(json)), size=Math.ceil(data.length/4)*4;
  const bytes=Buffer.alloc(28+size+36,32);
  bytes.write("glTF"); bytes.writeUInt32LE(2,4); bytes.writeUInt32LE(bytes.length,8);
  bytes.writeUInt32LE(size,12); bytes.write("JSON",16); data.copy(bytes,20);
  bytes.writeUInt32LE(36,20+size); bytes.write("BIN\0",24+size);
  Buffer.from(new Float32Array([-1,-1,0,1,-1,0,0,1,0]).buffer).copy(bytes,28+size);
  return bytes;
}

async function fixture(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"cine-editor-test-"));
  const root=path.join(dir,"films"), file=path.join(dir,"triangle.glb");
  await fs.writeFile(file,model());
  const renders=[], closed=[], projects=()=>[
    {id:"triangle",dir,glbs:[{name:"triangle.glb"}]},
    {id:"gone",dir,archived:true,glbs:[{name:"triangle.glb"}]},
  ];
  const host=createCinePreviewHost({projects,editorialRoot:root,create:async options=>({
    async preview(request){
      renders.push(request);
      const depth=new Float32Array(request.width*request.height);
      depth[0]=1.25;
      return {image:Buffer.from("test"),depth,backend:"fixture"};
    },
    async close(){closed.push(options.signal.aborted)},
  })});
  t.after(async()=>{await host.close();await fs.rm(dir,{recursive:true,force:true})});
  const run=host.run;
  const make=async()=> {
    const target=await run({action:"create",projectId:"triangle"});
    const folder=path.join(root,target.workspaceId);
    const timeline=path.join(folder,"timeline.json");
    return {folder,target,timeline,read:async()=>JSON.parse(await fs.readFile(timeline,"utf8"))};
  };
  return {host,run,make,dir,file,renders,closed};
}

test("Live shot creates a self-contained portrait, samples world bounds and saves tracks without altering the library",async t=>{
  const {run,make,file,closed}=await fixture(t);
  const {target,folder,read}=await make();
  const before=(await read()).shots[0].plan;
  assert.deepEqual(before.camera.target,[1,-3,2]);
  assert.equal(before.frames/before.fps,3);
  assert.equal(before.cinema.intent.anchor[2],3);
  assert.notDeepEqual(before.cinema.intent.anchor,[1,2,3]);
  const s=await run({action:"open",...target});
  const changes={
    "camera.focus":edit(s.tracks["camera.focus"],"camera.focus",0,.41,false),
    "camera.shift":edit(s.tracks["camera.shift"],"camera.shift",0,[.01,.13],false),
    "sun.az":edit(s.tracks["sun.az"],"sun.az",1,95,true),
    "actors.0.rot":edit(s.tracks["actors.0.rot"],"actors.0.rot",1,[0,0,17],true),
  };
  await run({action:"save",token:s.token,changes});
  assert.deepEqual(closed,[true]);
  await assert.rejects(run({action:"save",token:s.token,changes}),{status:410});
  const opened=await run({action:"open",...target});
  assert.equal(sample(opened.tracks["camera.focus"],0),.41);
  assert.deepEqual(sample(opened.tracks["camera.shift"],0),[.01,.13]);
  assert.equal(sample(opened.tracks["sun.az"],0),35);
  assert.equal(sample(opened.tracks["sun.az"],1),95);
  assert.deepEqual(sample(opened.tracks["actors.0.rot"],1),[0,0,17]);
  assert.deepEqual((await read()).shots[0].plan.camera.pos,before.camera.pos);
  assert.deepEqual(await fs.readFile(file),model());
  assert.deepEqual(await fs.readFile(path.join(folder,"subject.glb")),model());
});

test("Superseded and disconnected previews stay out of the renderer, depth matches the delivered frame",async t=>{
  const {run,make,renders}=await fixture(t);
  const {token}=await run({action:"open",...(await make()).target});
  const request={token,action:"frame",engine:"realtime",spp:1,changes:{},frame:7};
  const dropped=assert.rejects(run({...request,seq:1}),{status:409});
  const frame=await run({...request,seq:2,frame:8});
  await dropped;
  assert.equal(renders.length,1);
  assert.equal(frame.frame,8);
  const depth=await unpackDepth(frame.depth);
  assert.equal(depth.length,frame.width*frame.height);
  assert.equal(depth[0],1.25);
  await assert.rejects(run({...request,seq:3},()=>true),{status:409});
  await assert.rejects(run({...request,seq:4,spp:999}),{status:400});
  await assert.rejects(run({...request,seq:4,frame:72}),{status:400});
  assert.equal(renders.length,1);
});

test("Automatic model discovery ignores archived models, rejects external buffers and prevents track or asset substitution",async t=>{
  const {host,run,make,file}=await fixture(t);
  let denied;
  await host.handle({
    req:{headers:{origin:"http://127.0.0.1","x-bluedraft-build":"1"}},res:{setHeader(){}},
    onHost:false,sendJson:(_req,_res,status)=>{denied=status},
  });
  assert.equal(denied,403);
  assert.deepEqual((await run({action:"models"})).models.map(m=>m.id),["triangle"]);
  await assert.rejects(run({action:"create",projectId:"../triangle"}),{status:404});
  const {folder,target}=await make();
  const {token}=await run({action:"open",...target});
  for(const changes of [{"actors.0.model":"not-an-asset.glb"},{"camera.focus":[{v:NaN,t:0,ease:"linear"}]},
    {"actors.0.scale":[{v:[0,1,1],t:0,ease:"linear"}]}]){
    await assert.rejects(run({token,action:"save",changes}),{status:400});
  }
  await fs.writeFile(path.join(folder,"subject.glb"),model([{uri:"../other.png"}]));
  await assert.rejects(run({token,action:"save",changes:{}}),{status:409});
  await fs.writeFile(file,model([{uri:"../other.png"}]));
  await assert.rejects(make(),/Embed textures/);
});

test("An embedded edit of a nested plan preserves relative model resolution, original files, and concurrent changes",async t=>{
  const {run,make}=await fixture(t);
  const {folder,target,timeline,read}=await make();
  const data=await read(), shot=data.shots[0];
  const sub=path.join(folder,"set"), plan=path.join(sub,"plan.json");
  await fs.mkdir(sub);
  await fs.rename(path.join(folder,"subject.glb"),path.join(sub,"subject.glb"));
  const original=JSON.stringify(shot.plan);
  await fs.writeFile(plan,original);
  shot.plan="set/plan.json";
  await fs.writeFile(timeline,JSON.stringify(data));
  const a=await run({action:"open",...target});
  const b=await run({action:"open",...target});
  await fs.writeFile(plan,original+"\n");
  await assert.rejects(run({token:a.token,action:"save",changes:{}}),{status:409});
  await fs.writeFile(plan,original);
  await run({token:a.token,action:"save",changes:{ev:[{t:0,v:1,ease:"linear"}]}});
  assert.equal((await read()).shots[0].plan.actors[0].model,"set/subject.glb");
  assert.equal(await fs.readFile(plan,"utf8"),original);
  await assert.rejects(run({token:b.token,action:"save",changes:{}}),{status:409});
});

test("Screen edits sample Stage interpolation and preserve animated motion",()=>{
  const keys=["catmull","linear","smooth","step","smooth"].map((ease,t)=>({t,v:t*t,ease}));
  const vec=keys.map(k=>({...k,v:[k.v,-k.v,3]}));
  for(const time of [0,.4,1.1,2.4,3.5,4]){
    assert.equal(sample(keys,time),sampleScalarTrack(keys,time));
    assert.deepEqual(sample(vec,time),sampleVecTrack(vec,time));
  }
  const moved=edit(vec,"camera.pos",1,[1,1,3],false);
  assert.deepEqual(sample(moved,2),[4,-2,3]);
  assert.deepEqual(sample(vec,2),[4,-4,3]);
  const [x,y,z]=shiftInFrame([0,-2,0],[0,0,0],0,90,2,2,.25,.25);
  assert.ok(Math.abs(x-2)<1e-6 && Math.abs(y)<1e-6 && Math.abs(z+1)<1e-6);
});

test("Directed shots keep tracking on lighting changes, then preserve the resolved camera when manually reframed",async t=>{
  const {run,make}=await fixture(t);
  const {target,timeline,read}=await make();
  const draft=await read();
  const plan=draft.shots[0].plan;
  plan.cinema.direct={mode:"follow_offset",subject:"subject",offset:[0,1,3],fov:40};
  plan.cinema.lockFocus=true;
  plan.actors[0].pos=[[0,[0,0,0],"linear"],[1,[2,0,0]]];
  await fs.writeFile(timeline,JSON.stringify(draft));
  const first=await run({action:"open",...target});
  assert.ok(first.direct);
  assert.equal(first.tracks["camera.pos"].length,plan.frames);
  await run({token:first.token,action:"save",changes:{ev:[{t:0,v:1,ease:"linear"}]}});
  const next=await run({action:"open",...target});
  assert.equal(next.lockFocus,true);
  assert.equal(next.direct,true);
  const changes={"camera.fov":edit(next.tracks["camera.fov"],"camera.fov",1,35,false)};
  await run({token:next.token,action:"save",changes});
  const restored=await run({action:"open",...target});
  assert.equal(restored.direct,false);
  assert.equal(restored.lockFocus,true);
  // Compare the JSON wire format. Persisting Stage keys normalizes −0 to 0.
  for(const k of ["camera.pos","camera.target"])
    assert.equal(JSON.stringify(restored.tracks[k]),JSON.stringify(first.tracks[k]));
  assert.equal(sample(restored.tracks["camera.fov"],1),35);
});

