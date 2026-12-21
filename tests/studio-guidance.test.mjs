import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import sharp from "sharp";
import {guideFor,studyPlan} from "../server/studio-skills.mjs";
import {inspectPhoto} from "../server/agent-crop.mjs";
import {studioAllowance,phaseBudget,recommendCalls} from "../packages/project-runtime/studio-budget.mjs";
import {agentPhase} from "../server/agent-loop.mjs";

function sandbox(t) {
  const work=fs.mkdtempSync(path.join(os.tmpdir(),"bd-calls-"));
  t.after(()=>fs.rmSync(work,{recursive:true,force:true}));
  fs.mkdirSync(path.join(work,"refs"));
  const signal=new AbortController().signal;
  const job={work,root:"root.bp.toml",model:{images:true},audit:[],turn:0,stage:1,request:{brief:"lamp",photos:["refs/a.PNG"]}};
  const host={signal,ensure(){},notify(){},checkpoint(){},bin:"bluedraft",toolRunner:async()=>""};
  return {work,signal,job,host};
}

test("Adaptive allowances only follow explicit settings and preserve old client limits",()=>{
  assert.equal(studioAllowance(),12);
  assert.equal(recommendCalls({detail:"hero",motion:"movable"},3),18);
  assert.equal(recommendCalls({detail:"hero",motion:"movable",photoTarget:"scene"},4),24);
  assert.equal(recommendCalls({detail:"blockout"}),8);
  for(const value of [true,"12",0,1,2,6,34,null,[],{},Infinity])assert.throws(()=>studioAllowance(value));
  for(const n of [8,12,18,24,32]) {
    const {limit,aim,reserve}=phaseBudget(n);
    assert.equal(limit,n);
    assert(aim<=n-reserve && reserve>=3);
  }
});

test("The studio broker routes by scope, changes and construction, not hidden instructions",()=>{
  const desk=studyPlan({brief:"Lamp\nRequested detail — Standard\nMemory — chair",scope:{motion:"fixed",purpose:"game"}});
  assert.deepEqual(desk.map(x=>x.id),["realtime","finishes"]);
  const set=studyPlan({brief:"Cutaway of a folding travel clock with a printed dial",scope:{cutaway:true},photos:["photo"],pins:[{}]});
  assert.deepEqual(set.map(x=>x.id),["revise","reference","movement","fabrication","print","finishes"]);
  for(const id of ["toString","constructor","/tmp/guide","__proto__"])assert.throws(()=>guideFor(id));
});

test("A detail comes from the approved pixels only and cannot read arbitrary files",async t=>{
  const {work,signal,job}=sandbox(t);
  const file=path.join(work,"refs/a.PNG");
  const png=await sharp({create:{width:120,height:80,channels:3,background:"#92a8c5"}}).png().toBuffer();
  fs.writeFileSync(file,png);
  const q={photo:1,crop:[.25,.5,.75,1]};
  const a=await inspectPhoto(job,q,signal),b=await inspectPhoto(job,q,signal);
  assert.deepEqual(a,b);
  assert.deepEqual([a.width,a.height],[60,40]);
  assert.deepEqual(fs.readFileSync(file),png);
  for(const bad of [{photo:0},{photo:2},{photo:"1"},{crop:[0,1,0,1]},{crop:[0,0,NaN,1]},{crop:[-.5,-.5,1,1]}])
    await assert.rejects(inspectPhoto(job,{...q,...bad},signal));
  job.request.photos[0]="../private.png";
  await assert.rejects(inspectPhoto(job,q,signal),/Invalid reference/);
});

test("A failed item in a batch preserves other evidence. Crops expire after one turn and the pinned ceiling holds",async t=>{
  const {work,job,host}=sandbox(t);
  const input=job.request.photos[0];
  await sharp({create:{width:240,height:150,channels:3,background:"#777"}}).png().toFile(path.join(work,input));
  job.callLimit=8;
  const seen=[];
  job.model.send=async(prompt,photos)=>{
    seen.push({prompt,photos});
    return seen.length===1?JSON.stringify({tool:"inspect",calls:[{tool:"photo_crop",photo:1,crop:[0,0,.6,.6]},{tool:"read",path:"../bad"}]}):'{"tool":"finish","review":"attempt without preview"}';
  };
  await assert.rejects(agentPhase(job,"clay",host),/8-turn limit/);
  assert.equal(seen.length,8);
  assert.equal(seen[1].photos.length,2);
  assert.match(seen[1].photos[1],/^refs\/agent-crop-/);
  assert.match(seen[1].prompt,/Unknown source file/);
  assert.deepEqual(seen[2].photos,[input]);
  assert.match(seen[0].prompt,/Photo study/);
  assert(job.audit.some(a=>a.tool==="photo_crop"&&a.sourceHash));
});
test("Only requested travel and branch studies are selected, with mixed joint support",()=>{
  const ids=(brief,movingParts,motion="movable")=>studyPlan({brief,scope:{movingParts,motion}}).map(s=>s.id);
  const traveler=ids("Potted fern","Lift the planted pot. Leave the saucer.");
  assert.ok(traveler.includes("travel")&&traveler.includes("foliage")&&!traveler.includes("movement"));
  const desk=ids("File drawer","Slide it out then pivot the front downward");
  assert.ok(desk.includes("travel")&&desk.includes("movement"));
  const still=ids("Power plant layout with a drawer","","fixed");
  assert.ok(!still.some(n=>["travel","movement","foliage"].includes(n)));
});
