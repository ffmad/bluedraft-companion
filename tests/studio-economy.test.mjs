import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {roomViews} from "../server/interior-review.mjs";
import {changedSources,agentPhase} from "../server/agent-loop.mjs";
import {applyChanges,printTargets,checkSurfaceDensity} from "../server/agent-source.mjs";
import {printPlan,checkPhotoBindings} from "../server/studio-prints.mjs";

test("Whole-file replacements and sequential edits cannot silently collide",()=>{
  const path="root.sculta";
  assert.throws(()=>applyChanges(".",{files:[{path,text:"a"}],edits:[{path,find:"a",replace:"b"}]}),/not both/);
  assert.deepEqual(changedSources({a:"A",b:"B",c:"C"},{a:"A",b:"X",d:"D"}),{b:"X",c:null,d:"D"});
});
test("An exhibit's dedicated map must be bound and does not dilute the shared-surface budget",()=>{
  const map="decals/exhibit.png";
  const recipe={styles:{art:{base_color_map:map}},part_styles:{board:"art"}};
  assert.deepEqual([...printTargets(recipe)],["board"]);
  const custom={part_styles:{"board*":{base_color_map:map},board2:{base_color_map:"decals/logo.png"}}};
  const boards=printPlan(custom,{parts:[{id:"board1"},{id:"board2"}]});
  assert.deepEqual(boards.map(v=>v.map),[map,"decals/logo.png"]);
  assert.deepEqual([...printTargets({part_styles:{board:{base_color_map:map}}})],["board"]);
  checkPhotoBindings([map],printPlan(recipe,{parts:[{id:"board"}]}));
  assert.throws(()=>checkPhotoBindings([map],printPlan(recipe,{parts:[{id:"typo"}]})),/Unbound/);
  const metrics=[{blueprint_part:"board",texel_density_px_per_mm:10},{mesh_name:"foot",texel_density_px_per_mm:1}];
  checkSurfaceDensity(recipe,metrics);
  checkSurfaceDensity(recipe,[...metrics,{mesh_name:"sign",material_name:"other",texel_density_px_per_mm:12}]);
  const [label,panel]=printPlan({decals:[{map,size:[.025,.04]},{map,size:[.8,.45]}]},{parts:[]});
  assert.equal(label.exteriorEstimate.pxPerMm,14);
  assert.equal(panel.exteriorEstimate.pxPerMm,.64);
  assert.throws(()=>checkSurfaceDensity(recipe,[...metrics,{mesh_name:"leg",texel_density_px_per_mm:3}]),/2.5/);
});
test("Gallery cameras stay in the gallery and outside the exhibit. Cutaways and product photos use regular framing",()=>{
  const parts=[["east",[2,1.5,0],[.1,3,5]],["west",[-2,1.5,0],[.1,3,5]],["art",[0,1.5,0],[1,3,1]]].map(([id,pos,size])=>({id,pos,size}));
  const bp={units:"m",parts},scope={photoTarget:"scene"};
  const views=roomViews(bp,scope);
  assert.equal(views.length,4);
  for(const {eye:[x,y,z]} of views)assert.ok(Math.abs(x)<2&&Math.abs(y)<2.5&&z>0&&z<3&&Math.max(Math.abs(x),Math.abs(y))>.5);
  const merged={units:"m",parts:[{id:"shell",pos:[0,1.5,0],size:[4,3,5]},parts[2],{id:"graphic",pos:[1.86,1.5,.9],size:[.04,.6,.9]}]};
  assert.equal(roomViews(merged,scope).length,4);
  const close=roomViews(merged,scope,[{id:"graphic",eye:[9,1,1]}]);
  assert.equal(close.length,1);
  assert.ok(close[0].eye[0]<1.86);
  assert.deepEqual(roomViews(bp,{...scope,cutaway:true}),[]);
  assert.deepEqual(roomViews(bp,{photoTarget:"subject"}),[]);
});
test("Continuations reuse photos, restore full context on repeated failures and keep the same allowance",async t=>{
  const work=fs.mkdtempSync(path.join(os.tmpdir(),"bd-reuse-"));
  t.after(()=>fs.rmSync(work,{recursive:true,force:true}));
  fs.mkdirSync(path.join(work,"refs"));
  fs.writeFileSync(path.join(work,"root.sculta"),"// PRESERVE_SOURCE");
  const seen=[],signal=new AbortController().signal;
  const job={work,provider:"Claude Code",root:"root.bp.toml",audit:[],turn:0,stage:1,callLimit:8,
    request:{brief:"PRESERVE_BRIEF",photos:["refs/sky.jpg"]},
    model:{images:true,withSession:(_,use)=>use(async(prompt,photos,dir,s,progress)=>{
      seen.push({prompt,photos});
      progress.output.first();
      return "bad tool data";
    })}};
  await assert.rejects(agentPhase(job,"clay",{signal,ensure(){},notify(){},checkpoint(){},bin:"bluedraft",toolRunner:async()=>""}),/8-turn limit/);
  assert.equal(seen.length,8);
  for(let i=0;i<3;i++){
    assert.equal(seen[i].photos.length,i%2?0:1);
    for(const marker of ["PRESERVE_BRIEF","PRESERVE_SOURCE"])assert.equal(seen[i].prompt.includes(marker),i!==1);
  }
  assert.ok(job.audit.some(a=>a.tool==="context.refresh"));
});
