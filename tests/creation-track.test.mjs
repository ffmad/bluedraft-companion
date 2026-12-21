import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Readable} from "node:stream";
import {createHash} from "node:crypto";
import {withBlueprintStudy,studyFrame,creationPlayback,followPlayback,creationTrack,pinned,checkedBytes,motionFrame,advanceCreation,creationCamera} from "../src/utils/creationTrack.ts";
import {creationRail} from "../src/utils/creationRail.ts";
import {recordedFinish,snapshotFinish} from "../server/project-look.mjs";
import {writeLiveStageFile} from "../server/studio-server.mjs";
import {recordBuildStream} from "../server/creation-evidence.mjs";

function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"creation-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const history=dir=>JSON.parse(fs.readFileSync(path.join(dir,"live_stage.json"),"utf8"));
const proj=pipeline=>({id:"local",refs:[],glbs:[],pipeline});
test("ordered burst retains non-mesh cues, partial root, solved and baked bytes, retries and real timing",async t=>{
  const dir=setup(t),tmp=setup(t);
  fs.mkdirSync(path.join(dir,"refs"));
  fs.writeFileSync(path.join(dir,"refs/hero.png"),"photo");
  fs.writeFileSync(path.join(dir,"photo_inventory.json"),'{"source_photo":"refs/hero.png"}');
  const emit=(stage,phase,status,checkpointFile)=>writeLiveStageFile(dir,{stage,phase,status,runId:"a",message:phase,checkpointFile});
  emit(1,"concept","running");
  emit(2,"blueprint","running");
  const stream=["solve","shell","assembly","materials","lighting"].map((phase,i)=>{
    const source=phase+(i?".glb":".json");
    fs.writeFileSync(path.join(tmp,source),phase);
    return JSON.stringify({phase,at:100+i,state:"rebuilt",source})+"\n";
  });
  await recordBuildStream(dir,"a",tmp,Readable.from(stream),writeLiveStageFile);
  emit(5,"verify","error");
  emit(5,"verify","done",path.join(tmp,"materials.glb"));
  const beats=creationTrack(proj(history(dir)));
  assert.deepEqual(beats.map(b=>b.chapter),[1,2,2,3,3,4,5,5,6]);
  assert.equal(beats[2].event.capturedAt,"1970-01-01T00:00:00.100Z");
  assert.equal(beats[3].mesh.role,"shell");
  assert.equal(beats[4].mesh.role,"assembly");
  assert.equal(beats[7].event.status,"error");
  assert.equal(beats[6].mesh.hash,beats[5].mesh.hash);
  assert.equal(beats[8].source.hash,createHash("sha256").update("photo").digest("hex"));
  assert.equal(beats[2].solution.role,"solve");
  assert.equal(beats[2].mesh.hash,beats[4].mesh.hash);
  assert.equal(beats[2].outline.hash,beats[3].mesh.hash);
  assert.equal(beats[4].priorRoot.hash,beats[3].mesh.hash);
  assert.equal(motionFrame(beats,1,1).t,motionFrame(beats,2,0).t);
  assert.equal(motionFrame(beats,4,.5).partial,true);
  assert.equal(motionFrame(beats,5,0,true).t,1);
  for(let i=0;i<32;i++){
    fs.writeFileSync(path.join(tmp,"shell.glb"),"new"+i);
    emit(3,"geometry","running",path.join(tmp,"shell.glb"));
  }
  const first=history(dir).events[3].artifact;
  assert.equal(fs.readFileSync(path.join(dir,first.relPath),"utf8"),"shell");
  assert.throws(()=>writeLiveStageFile(dir,{runId:"b",requireRun:true}),/Superseded/);
});
test("legacy five-stage history gets studies without inventing checks, submeshes cannot substitute for an assembly",()=>{
  const p=proj({events:[{stage:2,phase:"blueprint"},{stage:4,phase:"look_motion"},{stage:5,phase:"verify",status:"done"}]});
  p.refs=[{url:"source.jpg"}];p.glbs=[{name:"sub/part.glb",url:"wrong"},{name:"a_raw.glb",url:"raw"},{name:"a_baked.glb",url:"finish"}];
  const beats=creationTrack(p);
  assert.deepEqual(beats.map(b=>b.chapter),[1,2,3,4,5,6]);
  assert.equal(beats[1].mesh.url,"raw");assert.equal(beats[2].preview,true);
  assert.equal(beats[4].mesh.url,"finish");assert.equal(beats[4].preview,true);
  assert.equal(creationTrack({...p,glbs:p.glbs.slice(0,1)}).some(b=>b.mesh),false);
});
test("no new run borrows old bytes or claims a missing verification",()=>{
  const p=proj({runId:"b",active:true,events:[{runId:"a",stage:5,phase:"verify",status:"done"},{runId:"b",stage:2,phase:"solve",producer:"bluedraft-core"}]});
  p.glbs=[{name:"a_baked.glb",url:"wrong"}];
  assert.deepEqual(creationTrack(p).map(b=>[b.chapter,b.mesh]),[[2,undefined]]);
});
test("reject path escapes and mismatched revisions",async()=>{
  const hash="b".repeat(64);
  assert.equal(pinned("local",{hash,relPath:"../x.glb"}),undefined);
  await assert.rejects(checkedBytes({url:"data:text/plain,new",hash,role:"test"}),/Revision mismatch/);
});
test("active preparation archives files once and a direct build has independent inputs",async t=>{
  const {observePreparation}=await import("../server/studio-server.mjs");
  const dir=setup(t);
  fs.mkdirSync(path.join(dir,"plates","rough"),{recursive:true});
  fs.mkdirSync(path.join(dir,"refs"));
  writeLiveStageFile(dir,{stage:1,phase:"concept",runId:"one"});
  fs.writeFileSync(path.join(dir,"refs","ref.jpg"),"a");
  const file=path.join(dir,"plates","rough","albedo.png");
  fs.writeFileSync(file,"red");
  observePreparation(dir);observePreparation(dir);
  const one=history(dir);
  assert.equal(one.events.length,2);
  const plate=one.events.at(-1).evidence.swatches[0];
  fs.writeFileSync(file,"blue");
  observePreparation(dir);
  assert.notEqual(history(dir).events.at(-1).evidence.swatches[0].hash,plate.hash);
  assert.equal(fs.readFileSync(path.join(dir,plate.relPath),"utf8"),"red");
  fs.writeFileSync(path.join(dir,"refs","ref.jpg"),"b");
  writeLiveStageFile(dir,{stage:2,phase:"blueprint",runId:"two"});
  const direct=creationTrack(proj(history(dir)));
  assert.deepEqual(direct.map(b=>b.chapter),[1,2]);
  assert.equal(direct[0].source.hash,createHash("sha256").update("b").digest("hex"));
  assert.equal(history(dir).events.length,4);
  observePreparation(dir);
  assert.equal(history(dir).events.length,4);
});

test("a failed surface check holds the lighting pose and a retry never borrows future contours",()=>{
  const shell={hash:"b".repeat(64),relPath:".bluedraft-checkpoints/"+"b".repeat(16)+".glb",role:"shell"};
  const beats=creationTrack(proj({events:[
    {seq:1,stage:2,phase:"blueprint",status:"running",producer:"bluedraft-core"},
    {seq:2,stage:2,phase:"solve",status:"error"},
    {seq:3,stage:2,phase:"blueprint",status:"running"},
    {seq:4,stage:3,phase:"shell",status:"done",artifact:shell},
    {seq:5,stage:4,phase:"lighting",status:"done"},
    {seq:6,stage:4,phase:"look_motion",status:"error"},
  ]}));
  assert.equal(beats[0].outline,undefined);
  assert.equal(beats[2].outline.hash,shell.hash);
  assert.deepEqual(motionFrame(beats,5,.2),{chapter:5,t:1,stationary:true,partial:false});
});

test("verification must finish before Reveal, including when a retry follows an error",()=>{
  const events=[
    {stage:4,phase:"materials",status:"done",producer:"bluedraft-core"},
    {stage:5,phase:"verify",status:"running"},
    {stage:5,phase:"verify",status:"error",message:"Stopped"}
  ];
  const beats=creationTrack(proj({events}));
  assert.deepEqual(beats.map(b=>b.chapter),[4,4,4]);
  assert.equal(beats.at(-1).event.message,"Stopped");
  const retry=creationTrack(proj({events:[...events,{stage:5,phase:"verify",status:"done"}]}));
  assert.deepEqual(retry.map(b=>b.chapter),[4,4,4,5,6]);
});

test("opening at solve has a complete dimension drawing before and after delayed geometry",()=>{
  const file=ext=>({hash:"b".repeat(64),relPath:".bluedraft-checkpoints/"+"b".repeat(16)+"."+ext});
  const solve={stage:2,phase:"solve",status:"running",producer:"bluedraft-core",artifact:file("json")};
  const before=creationTrack(proj({active:true,events:[solve]}));
  const after=creationTrack(proj({active:true,events:[solve,{stage:3,phase:"shell",artifact:file("glb")}]}));
  assert.equal(before[0].mesh,undefined);
  assert.equal(motionFrame(before,0,0).t,.145);
  assert.deepEqual(motionFrame(before,0,0),motionFrame(after,0,0));
  assert.equal(motionFrame(after,0,1).t,1);
});

test("a legacy drawing without a second solve finishes tracing the saved shape",()=>{
  const p=proj({events:[
    {stage:2,phase:"blueprint",status:"running"},
    {stage:3,phase:"geometry",status:"done"}
  ]});
  p.glbs=[{name:"thing_raw.glb",url:"raw"}];
  const beats=creationTrack(p);
  assert.equal(beats[0].mesh.url,"raw");
  assert.equal(motionFrame(beats,0,1).t,1);
  assert.equal(motionFrame(beats,0,.5).t,.5);
});

test("shallow pieces at the end of a sweep finish exactly, including reverse seeks",async()=>{
  const {sweep}=await import("../packages/viewer/creationMotion.ts");
  const {Box3,Vector3}=await import("three");
  const box=(a,b)=>new Box3(new Vector3(...a),new Vector3(...b));
  const world=box([0,0,0],[1,1,1]);
  for(const finish of [true,false]){
    const tip=box([.99,finish?0:.99,.99],[1,finish?.01:1,1]);
    const s=sweep(tip,world,finish);
    assert.equal(s.end,1);
    assert.equal(s.move(1),1);
    assert.equal(s.move(s.start),0);
    assert.ok(Math.abs(s.move((s.start+s.end)*.5)-.5)<1e-10);
    assert.equal(s.move(s.end),1);
  }
});

function recorded(letter,role,ext="glb"){
  return {hash:letter.repeat(64),relPath:".bluedraft-checkpoints/"+letter.repeat(16)+"."+ext,role};
}
function recording(events,active=false){
  return proj({runId:"current",active,events:events.map(([stage,phase,artifact,status="running"],i)=>({
    seq:i+1,runId:"current",stage,phase,status,artifact,time:String(i),message:"step "+i,
  }))});
}
test("replay follows the final revision once while History retains both passes and checks",()=>{
  const a=recorded("a","motion"),b=recorded("b","motion");
  const pass=pin=>[[3,"geometry"],[4,"look_motion",pin],[5,"verify"]];
  const p=recording([[1,"concept"],[2,"blueprint"],...pass(a),...pass(b),[5,"verify",b,"done"]]);
  p.refs=[{url:"ref.jpg"}];p.glbs=[{name:"saved_raw.glb",url:"different"}];
  const snapshot=JSON.stringify(p), track=creationPlayback(p);
  assert.deepEqual(track.map(b=>b.chapter),[1,2,3,4,5,6]);
  assert.ok(track.slice(1).every(x=>x.mesh.hash===b.hash));
  assert.deepEqual(creationTrack(p).filter(x=>x.event.seq).map(x=>x.event.seq),[1,2,3,4,5,6,7,8,9]);
  assert.equal(creationTrack(p).find(x=>x.event.seq===4).mesh.hash,a.hash);
  assert.equal(JSON.stringify(p),snapshot);
  assert.ok(track.reduce((a,b)=>a+b.ms,0)<16000);
  const extra=recording([...pass(a),...pass(a),...pass(b),[5,"verify",b,"done"]]);
  assert.deepEqual(creationPlayback(extra).map(b=>b.ms),track.slice(1).map(b=>b.ms));
});
test("a verification heartbeat cannot repaint a surface or rewind a live pass",()=>{
  const a=recorded("a","motion"),b=recorded("b","motion");
  const shot=[[4,"look_motion",a]];
  const before=creationPlayback(recording(shot,true)).at(-1);
  for(const tail of [[[5,"verify"]],[[5,"verify"],[3,"geometry"]],[[5,"verify"],[3,"geometry"],[4,"look_motion",b]]]){
    const next=creationPlayback(recording([...shot,...tail],true));
    assert.equal(next.at(-1).chapter,4);
    for(const at of [0.4,1]){
      const cursor=followPlayback(next,before,at);
      assert.equal(cursor.at,at);
      assert.equal(next[cursor.index].mesh.hash,tail.length===3?b.hash:a.hash);
    }
  }
  assert.equal(followPlayback(creationPlayback(recording([[1,"concept"]],true)),before,1),null);
});
test("only an already visible partial root gets a continuation when new parts arrive",()=>{
  const shell=recorded("a","shell"),full=recorded("b","assembly"),surface=recorded("c","materials");
  const p=recording([[2,"solve",recorded("e","solve","json")],[3,"shell",shell],[3,"assembly",full],
    [4,"materials",surface],[4,"lighting"],[5,"verify",recorded("d","verify"),"done"]]);
  const final=creationPlayback(p);
  assert.deepEqual(final.map(x=>x.chapter),[2,3,4,5,6]);
  assert.deepEqual(final.map(x=>x.mesh.hash[0]),["b","b","c","c","d"]);
  const live=creationPlayback(p,shell.hash);
  assert.deepEqual(live.filter(x=>x.chapter===3).map(x=>x.mesh.hash[0]),["a","b"]);
  assert.equal(live[2].priorRoot.hash,shell.hash);
  const same=recording([[3,"shell",shell],[3,"assembly",{...shell,role:"assembly"}]],true);
  assert.equal(creationPlayback(same,shell.hash).filter(b=>b.chapter===3).length,1);
  assert.equal(creationPlayback(p,"f".repeat(64)).length,final.length);
});
test("late failed verification remains on the last pose and a subsequent success only reveals once",()=>{
  const p=recording([[4,"materials",recorded("c","materials")],[4,"lighting"],[5,"verify"],[5,"verify",null,"error"]]);
  const stack=creationPlayback(p);
  assert.equal(stack.at(-1).chapter,5);assert.equal(stack.at(-1).event.status,"error");
  assert.equal(motionFrame(stack,stack.length-1,.2).t,1);
  p.pipeline.events.push({...p.pipeline.events.at(-1),seq:5,status:"done",artifact:recorded("d","verify")});
  assert.deepEqual(creationPlayback(p).map(b=>b.chapter),[2,3,4,5,6]);
  assert.equal(creationTrack(p).filter(b=>b.event.status==="error").length,1);
});
test("reference preparation accumulates without adding playback time; a retry keeps its own pins",()=>{
  const p=recording([[1,"concept"],[1,"trace"],[1,"preparation"],[2,"solve",recorded("e","solve","json")],
    [3,"shell",recorded("a","shell")],[3,"assembly",recorded("b","assembly")],[4,"materials",recorded("c","materials")],
    [2,"solve",recorded("f","solve","json")],[3,"assembly",recorded("d","assembly")]],true);
  const source=recorded("d","source","jpg");
  for(let i=0;i<3;i++)p.pipeline.events[i].evidence={source,plates:[],decals:[],inventory:i?recorded("a","inventory","json"):undefined};
  p.pipeline.events[2].evidence.plates=["oak","linen"];
  const track=creationPlayback(p);
  assert.deepEqual(track.map(b=>b.chapter),[1,2,3]);
  assert.equal(track[0].inventory.hash[0],"a");assert.equal(track[0].evidence.plates.length,2);
  assert.equal(track[1].solution.hash[0],"f");assert.equal(track[2].mesh.hash[0],"d");
});
test("live and replay share one cursor per visual chapter, even if a run only supplies a final checkpoint",()=>{
  const shell=recorded("a","shell"),full=recorded("b","assembly"),result=recorded("c","verify");
  const rows=[[2,"solve",recorded("f","solve","json")],[3,"shell",shell],[3,"assembly",full],[4,"lighting"],[5,"verify",result,"done"]];
  const runs=rows.map((_,i)=>{
    const p=recording(rows.slice(0,i+1),i<4);
    p.pipeline.events.forEach(e=>e.producer="bluedraft-core");
    return creationPlayback(p);
  });
  assert.deepEqual(runs.at(-1).map(v=>v.chapter),[2,3,4,5,6]);
  assert.equal(runs.at(-1)[2].mesh.hash,result.hash);
  assert.equal(runs[0][0].mesh,undefined);
  assert.deepEqual(followPlayback(runs[1],runs[0][0],0),{index:0,at:0});
  assert.deepEqual(followPlayback(runs[2],runs[1][0],.35),{index:0,at:.35});
  assert.deepEqual(followPlayback(runs[4],runs[2][1],1),{index:1,at:1});
  const only=recording([[5,"verify",result,"done"]]);
  only.pipeline.events[0].producer="bluedraft-core";
  assert.ok(creationPlayback(only).every(b=>b.mesh.hash===result.hash));
});

test("the clock crosses chapter boundaries without discarded frames at arbitrary refresh rates",()=>{
  const ms=[1900,2500,3200,3100,2200,1800],beats=ms.map(ms=>({ms}));
  for(const rate of [24,60,120,144]){
    let i=0,at=0;
    for(let frame=1;frame<14.7*rate;frame++){
      const next=advanceCreation(beats[i],beats[i+1],at,1000/rate);
      if(next.forward)i++;
      at=next.at;
      const elapsed=ms.slice(0,i).reduce((a,b)=>a+b,0)+ms[i]*at;
      assert.ok(Math.abs(elapsed-frame*1000/rate)<1e-6);
    }
    assert.equal(i,5);
  }
  // Held live runs cannot accumulate elapsed time behind the last asset.
  assert.deepEqual(advanceCreation(beats[0],undefined,1,15000),{forward:false,at:1});
  assert.deepEqual(advanceCreation(beats[0],beats[1],1,25),{forward:true,at:.01});
});
test("the camera follows one continuous move across clay, child arrivals, finishes and lighting",()=>{
  for(const stage of [2,3,4,5]){
    assert.deepEqual(creationCamera(stage,1),creationCamera(stage+1,0));
  }
  for(const t of [0,.1,.7,1]){
    assert.deepEqual(creationCamera(3,t,true),creationCamera(3,1));
  }
  assert.ok(creationCamera(3,1).close>0);
  assert.ok(creationCamera(5,0).drift>0);
  assert.deepEqual(creationCamera(6,1),{blueprint:0,close:0,drift:0});
});

test("An early measured drawing survives fit retries without announcing clay or mixing revisions",t=>{
  const dir=setup(t),work=setup(t);
  const emit=(stage,phase,artifact)=>{
    if(artifact)fs.writeFileSync(path.join(work,artifact),phase);
    writeLiveStageFile(dir,{stage,phase,status:"running",producer:"companion-build",runId:"live",message:phase,checkpointFile:artifact&&path.join(work,artifact)});
  };
  const track=()=>creationPlayback(proj({...history(dir),active:true}));
  emit(2,"blueprint");
  emit(2,"solve","blueprint.json");
  emit(2,"drawing",".studio.glb");
  emit(3,"geometry");
  const drawing=track().at(-1);
  assert.equal(drawing.chapter,2);
  assert.equal(drawing.mesh.role,"drawing");
  assert.ok(drawing.solution);
  emit(2,"revision");
  emit(2,"revision");
  assert.equal(track().at(-1).mesh?.hash,drawing.mesh.hash);
  assert.equal(track().at(-1).solution?.hash,drawing.solution.hash);
  assert.ok(!creationTrack(proj(history(dir))).filter(b=>b.chapter===3).some(b=>b.mesh));
  emit(2,"blueprint");
  emit(2,"solve","blueprint.json");
  assert.equal(track().at(-1).mesh,undefined);
  emit(2,"drawing",".studio.glb");
  emit(3,"geometry","raw.glb");
  const ready=track();
  assert.deepEqual(ready.map(b=>b.chapter),[2,3]);
  assert.equal(ready.at(-1).mesh.role,"geometry");
  assert.equal(ready[0].mesh.hash,ready[1].mesh.hash);
  assert.notEqual(ready[0].mesh.hash,drawing.mesh.hash);
});

test("Time travel uses only a recorded surface recipe on its own model; a later edit or forged public payload cannot replace it", t=>{
  const dir=setup(t);
  const put=(file,doc)=>fs.writeFileSync(path.join(dir,file),JSON.stringify(doc));
  const glb=path.join(dir,"baked.glb");
  fs.writeFileSync(glb,"model");
  const look={version:1,enabled:true,gains:{nap:.625}};
  put("look.bdlook.json",look);
  put("bake_config.json",{part_styles:{seat:"velvet",indicator:"metal"},styles:{velvet:{},metal:{emissive_strength:.5}}});
  const style=snapshotFinish(dir);
  assert.deepEqual(style,{look,hints:{seat:"nap"}});
  function emit(stage,phase,trusted=true){
    writeLiveStageFile(dir,{stage,phase,runId:"style-run",producer:"companion-build",
      status:stage===5?"done":"running",message:phase,finish:{look},checkpointFile:glb,
      [recordedFinish]:trusted?style:undefined});
  }
  emit(3,"geometry",false);
  emit(4,"materials");emit(5,"verify");
  put("look.bdlook.json",{...look,enabled:false});
  const pipeline=history(dir);
  assert.equal(pipeline.events[0].finish,undefined);
  for(const beat of creationPlayback(proj(pipeline)).filter(b=>b.chapter>=4)){
    assert.equal(beat.mesh.finish.model,beat.mesh.hash);
    assert.deepEqual(beat.mesh.finish.look,look);
  }
  for(const e of pipeline.events)if(e.finish)e.finish.model="0".repeat(64);
  assert.ok(creationTrack(proj(pipeline)).every(b=>!b.mesh?.finish));
});

function liveProject() {
  const p=recording([[1,"concept"],[2,"blueprint"],[3,"geometry"]],true);
  p.pipeline.events.forEach((event,i)=>event.time=new Date(Date.UTC(2026,0,1,0,0,i)).toISOString());
  p.pipeline.currentStage=3;
  return p;
}
function workingFile(name,seconds=3) {
  return {name,sizeKb:340,url:"/api/file/local/"+name,mtimeMs:Date.UTC(2026,0,1,0,0,seconds)};
}

test("a geometry message holds Blueprint until drawable evidence arrives, including runs without a solve",()=>{
  const p=liveProject();
  const draft=creationPlayback(p);
  assert.deepEqual(draft.map(b=>b.chapter),[2]);
  assert.equal(draft[0].mesh,undefined);
  assert.equal(creationTrack(p).at(-1).chapter,3);
  const file=workingFile("01-summer-sonic_baked.glb");
  p.glbs=[file];
  const clay=creationPlayback(p);
  assert.deepEqual(clay.map(b=>b.chapter),[2,3]);
  assert.ok(clay.every(b=>b.preview && b.mesh.role==="preview" && !b.recorded && !b.mesh.hash));
  assert.equal(clay[1].mesh.url,file.url+"?t="+file.mtimeMs);
  assert.deepEqual(followPlayback(clay,draft[0],1),{index:0,at:0});
  assert.equal(creationTrack(p).at(-1).mesh,undefined);
  file.mtimeMs+=2000;
  const updated=creationPlayback(p);
  assert.notEqual(updated[1].mesh.url,clay[1].mesh.url);
  assert.deepEqual(followPlayback(updated,clay[1],.7),{index:1,at:.7});
});

test("live working files never replace a producer checkpoint, stale build, subassembly or a failed attempt",()=>{
  const p=liveProject();
  p.glbs=["sub/strap_raw.glb",".studio.glb","strap.glb","study_qa.glb"].map(n=>workingFile(n));
  p.glbs.push(workingFile("root_baked.glb",0),{...workingFile("root_raw.glb"),sizeKb:0});
  const paper=()=>assert.deepEqual(creationPlayback(p).map(b=>[b.chapter,!!b.mesh]),[[2,false]]);
  paper();
  p.glbs=[workingFile("root_baked.glb")];
  for(const producer of ["bluedraft-core","companion-build"]){
    p.pipeline.producer=producer;
    paper();
    p.pipeline.producer=null;
    p.pipeline.events[1].producer=producer;
    paper();
    delete p.pipeline.events[1].producer;
  }
  const event=p.pipeline.events.at(-1);
  event.status="error";
  paper();
  event.status="running";
  event.attempt=2;
  event.time=new Date(Date.UTC(2026,0,1,0,0,4)).toISOString();
  paper();
  event.artifact=recorded("d","assembly");
  assert.equal(creationPlayback(p).at(-1).mesh.hash,event.artifact.hash);
});

test("the working bag model stays on clay until the look stage, and never becomes a verification result",()=>{
  const p=liveProject();
  p.glbs=[workingFile("01-Pine_baked.glb"),workingFile("02-Red_baked.glb"),workingFile("root_raw.glb")];
  assert.deepEqual(creationPlayback(p).map(b=>b.chapter),[2,3]);
  p.pipeline.events.push({...p.pipeline.events.at(-1),stage:4,phase:"look_motion",seq:4});
  const track=creationPlayback(p);
  assert.deepEqual(track.map(b=>b.chapter),[2,3,4]);
  assert.match(track[1].mesh.url,/root_raw/);
  assert.match(track[2].mesh.url,/01-Pine/);
  assert.equal(track[2].event.status,"preview");
  p.pipeline.events.push({...p.pipeline.events.at(-1),stage:5,phase:"verify",seq:5});
  assert.equal(creationPlayback(p).at(-1).chapter,4);
});

test("saved replay draws the layout before the full contour stroke and seeks within one Blueprint slot",()=>{
  const p=recording([[2,"blueprint"],[3,"geometry"],[5,"verify",undefined,"done"]]);
  p.glbs=[workingFile("01-summer-sonic_baked.glb")];
  const snapshot=JSON.stringify(p),original=creationPlayback(p);
  const timed=original.map(b=>withBlueprintStudy(b,true));
  const b=timed[0],rail=creationRail(timed,false);
  assert.equal(b.chapter,2);
  assert.equal(b.ms,original[0].ms+3400);
  assert.equal(b.mesh,original[0].mesh);
  assert.equal(withBlueprintStudy(b,true),b);
  assert.deepEqual(timed.slice(1),original.slice(1));
  assert.equal(studyFrame(b,1).ink,1);
  assert.equal(studyFrame(b,1).wipe,1);
  const pos=rail.position(0,3810/b.ms),cursor=rail.seek(pos);
  assert.equal(cursor.index,0);
  const mid=studyFrame(b,cursor.at);
  assert.ok(Math.abs(mid.wipe-.5)<1e-6);
  assert.ok(Math.abs(mid.ink-410/original[0].ms)<1e-6);
  assert.equal(studyFrame(b,rail.seek(rail.position(0,.1)).at).ink,0);
  assert.equal(studyFrame(b,.1).wipe,0);
  assert.equal(advanceCreation({ms:100},b,.9,50).at,40/b.ms);
  assert.equal(JSON.stringify(p),snapshot);
});

test("the extra drawing requires a mesh and the matching layout, and skips failed checkpoints",()=>{
  const p=recording([[2,"solve",recorded("e","solve","json")],[3,"assembly",recorded("b","assembly")]]);
  const b={...creationPlayback(p)[0],legacy:false};
  assert.ok(b.solution && b.mesh);
  assert.equal(withBlueprintStudy(b,false).draftMs,3400);
  for(const skip of [{...b,solution:undefined},{...b,mesh:undefined},{...b,event:{...b.event,status:"error"}}]){
    assert.equal(withBlueprintStudy(skip,true),skip);
    assert.equal(studyFrame(skip,.5),undefined);
  }
  const missing={...b,legacy:true,solution:undefined};
  assert.equal(withBlueprintStudy(missing,false),missing);
});
