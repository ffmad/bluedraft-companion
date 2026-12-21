import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {createHash} from "node:crypto";
import {confirmedCreationPoint,creationEvidence,creationIntake} from "../server/creation-evidence.mjs";
import {creationTrack,creationPlayback,checkedBytes} from "../src/utils/creationTrack.ts";
import {openingFor} from "../src/utils/creationBrief.ts";

const hash=s=>createHash("sha256").update(s).digest("hex");
function prepare(t,photos=true){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"bd-intake-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.mkdirSync(path.join(dir,"refs"));
  const add=(file,data)=>{
    fs.writeFileSync(path.join(dir,"refs",file),data);
    return {file,sha256:hash(data),subject:data};
  };
  const references=photos?[add("ref_hero.jpg","lamp"),add("arm detail.png","hinge")]:[];
  const brief={schema:"bluedraft.brief.v1",
    intake:{idea:"Make a desk lamp. Use the reference.",memory:["private"]},
    designScope:{detail:"hero",motion:"movable",ignored:"private"},references};
  const save=()=>fs.writeFileSync(path.join(dir,"reference-intent.json"),JSON.stringify(brief));
  save();
  return {dir,brief,save};
}
function mock(dir,events=[]){
  const creation=creationIntake(dir);
  return {id:"light",glbs:[],refs:creation.views.map(v=>({name:v.file,url:"/current/"+v.file})),creationIntake:creation,
    pipeline:{events:events.map((e,i)=>({stage:1,phase:"concept",status:"running",producer:"companion-build",seq:i,...e}))}};
}
test("all saved photos stay pinned to the original brief, never to current project paths or memory",t=>{
  const {dir,brief,save}=prepare(t);
  const evidence=creationEvidence(dir,1);
  assert.equal(evidence.intake.views.length,2);
  assert.doesNotMatch(JSON.stringify(evidence),/private|arm detail/);
  fs.writeFileSync(path.join(dir,"refs","arm detail.png"),"replacement");
  brief.intake.idea="Another project";
  save();
  const project=mock(dir,[{evidence},{stage:2,phase:"blueprint",evidence:{plates:[],decals:[]}}]);
  const [a,b]=creationTrack(project);
  for(const beat of [a,b]){
    const op=openingFor(project,beat,true);
    assert.equal(op.lead,"Make a desk lamp.");
    assert.equal(op.photos[1].asset.hash,hash("hinge"));
    assert.match(op.photos[1].asset.url,/\.bluedraft-checkpoints/);
    assert.deepEqual(op.settings,["Fine detail","Moving parts"]);
  }
  assert.equal(creationEvidence(dir,1).intake.views.length,1);
});
test("old runs require an exact matching hero, verify other bytes, and never borrow in History",async t=>{
  const {dir}=prepare(t);
  const evidence=creationEvidence(dir,1);
  delete evidence.intake;
  const project=mock(dir,[{evidence}]);
  const [beat]=creationPlayback(project);
  const op=openingFor(project,beat);
  assert.equal(op.recorded,false);
  assert.equal(op.photos.length,2);
  t.mock.method(globalThis,"fetch",async()=>new Response("wrong"));
  await assert.rejects(checkedBytes(op.photos[1].asset,new AbortController().signal));
  assert.equal(openingFor(project,beat,true).photos.length,1);
  project.creationIntake.views[0].hash=hash("changed");
  assert.equal(openingFor(project,beat).photos.length,1);
  assert.equal(openingFor(project,beat).lead,"");
});
test("only declared views with a verified single-file path and expected digest are pinned",t=>{
  const {dir,brief,save}=prepare(t);
  const detail=brief.references[1];
  brief.references.push({...detail,file:"../secret.png",sha256:hash("path")},{...detail,file:"alias.png",sha256:hash("link")},null);
  fs.writeFileSync(path.join(dir,"secret.png"),"link");
  fs.symlinkSync("../secret.png",path.join(dir,"refs","alias.png"));
  save();
  assert.equal(creationEvidence(dir,1).intake.views.length,2);
  const evidence=creationEvidence(dir,1);
  const project=mock(dir,[{evidence},{evidence:{...evidence,intake:undefined,source:{hash:hash("other"),relPath:".bluedraft-checkpoints/"+hash("other")+".png"}}}]);
  assert.equal(creationTrack(project)[1].evidence.intake,undefined);
});
test("a text-only project replays its recorded brief without inventing a photo",t=>{
  const {dir}=prepare(t,false);
  const p=mock(dir,[{evidence:creationEvidence(dir,1)}]);
  const o=openingFor(p,creationPlayback(p)[0],true);
  assert.equal(o.recorded,true);
  assert.equal(o.photos.length,0);
  assert.equal(o.rest,"Use the reference.");
});

import {creationRail} from "../src/utils/creationRail.ts";
test("the live timeline reserves space for future chapters, including split assembly work",()=>{
  const photo={chapter:1,ms:2000}, blueprint={chapter:2,ms:2700},shell={chapter:3,ms:900},parts={chapter:3,ms:2100};
  const live=creationRail([photo],false);
  assert.equal(live.width,1000/60);
  assert.equal(live.position(0,1),1000);
  const full=creationRail([photo,blueprint,shell,parts],false);
  assert.equal(full.width,50);
  assert.equal(full.position(2,1),2300);
  assert.equal(full.position(3,0),2300);
  for(const index of [0,1,2,3])for(let n=1;n<=100;n++){
    const x=full.position(index,n/100), cursor=full.seek(x);
    assert.equal(cursor.index,index);
    assert.ok(Math.abs(cursor.at-n/100)<1e-6);
  }
  const missing=creationRail([blueprint,shell,parts],false);
  assert.equal(missing.left,1000/60);
  assert.equal(missing.min,1000);
  const retry=creationRail([photo,blueprint,shell,blueprint],true);
  assert.equal(retry.max,8300);
  assert.equal(retry.position(3,0),5600);
});

test("A Creation pin needs the displayed run, event, units and actual checkpoint bytes",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"bd-point-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const point={seq:74,runId:"trial-a",hash:hash("surface"),units:"cm"};
  const relPath=".bluedraft-checkpoints/"+point.hash.slice(0,16)+".glb";
  const target=path.join(root,relPath);
  fs.mkdirSync(path.dirname(target));fs.writeFileSync(target,"surface");
  const latest={runId:point.runId,seq:point.seq,status:"paused",artifact:{hash:point.hash,relPath}};
  const live={runId:point.runId,events:[latest]};
  const valid=(delta={})=>confirmedCreationPoint(root,live,{...point,...delta},"cm");
  assert.equal(valid(),true);
  for(const edit of [{seq:12},{runId:"prior"},{units:"mm"},{hash:hash("new")}]){
    assert.equal(valid(edit),false);
  }
  latest.status="running";assert.equal(valid(),false);
  latest.status="done";assert.equal(valid(),true);
  fs.writeFileSync(target,"changed");assert.equal(valid(),false);
  fs.unlinkSync(target);assert.equal(valid(),false);
});

test("editable design titles preserve names and version numbers while stripping prompt lead-ins",async()=>{
  const {designTitle}=await import("../src/utils/designScope.ts");
  assert.equal(designTitle("Recreate this café corner with an armchair."),"Café corner");
  assert.equal(designTitle("A miniature exhibition pavilion, viewed as an architectural cutaway."),"Miniature exhibition pavilion");
  assert.equal(designTitle("Please make me an amber flask. Make the neck taller."),"Amber flask");
  assert.equal(designTitle("Astra 6.3 docking station, seen from above"),"Astra 6.3 docking station");
  assert.equal(designTitle(""),"");
  assert.equal(designTitle("Matcha Atelier. A photo study"),"Matcha Atelier");
});

test("Assembly subdivides only the clay view and leaves event times intact",()=>{
  const beats=[1,2,3,4,5,6].map(chapter=>({chapter,ms:chapter===3?4770:1700}));
  const r=creationRail(beats,false,true);
  assert.equal(r.max,7000);
  assert.equal(r.position(2,.5),3000);
  assert.equal(r.position(3,0),4000);
  for(let cursor=0;cursor<=r.max;cursor+=5){
    const {index,at}=r.seek(cursor);
    assert.ok(Math.abs(r.position(index,at)-cursor)<1e-6);
  }
  const history=creationRail(beats,true,true);
  assert.equal(history.max,13270);
  assert.equal(history.position(3,0),8170);
  assert.equal(creationRail(beats.slice(1,3),false,true).max,4000);
});

