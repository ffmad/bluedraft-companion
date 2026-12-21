import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import {DesignBrain,buildComponentRelationshipPlan} from "@bluedraft/brain";
import {studioHistory} from "../server/studio-history.mjs";
import {revisionLearning} from "../server/revision-learning.mjs";
import {digest} from "../server/brain-authority.mjs";
import {readFrame} from "../server/brain-frame.mjs";
import {planPage} from "../server/studio-constraints.mjs";

test("owner confirms the same visible mask, label IDs, approval and bytes after a server restart",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"bd-learning-"));
  const brain=new DesignBrain(path.join(dir,"brain"),{modelDir:"off"});
  t.after(()=>{brain.close();fs.rmSync(dir,{recursive:true,force:true})});
  const id="study",ref="refs/camera.png",model=Buffer.from("verified-model-fixture"),hash=digest(model);
  fs.mkdirSync(path.join(dir,"refs"));
  const rgb=new Uint8Array(96*96*3);
  for(let y=0;y<96;y++)for(let x=0;x<96;x++){
    const p=(y*96+x)*3,mid=x>=24&&x<72&&y>=16&&y<80,top=y<48;
    rgb[p]=mid?(top?225:165):(x<48?45:90);
    rgb[p+1]=mid?(x<48?190:130):(top?70:115);
    rgb[p+2]=mid?65:175;
  }
  const raw=await sharp(rgb,{raw:{width:96,height:96,channels:3}}).png().toBuffer();
  fs.writeFileSync(path.join(dir,ref),raw);
  fs.writeFileSync(path.join(dir,"m.glb"),model);
  fs.writeFileSync(path.join(dir,"blueprint.json"),"{}");
  const frame=await readFrame(raw),n=frame.width*frame.height;
  const mask=new Uint8Array(n),ids=new Uint16Array(n);
  for(let i=0;i<n;i++)if(i%96>=24&&i%96<72){mask[i]=255;ids[i]=1}
  const parts=[{id:1,role:"body",bbox_px:[24,0,48,96]}];
  const plan=buildComponentRelationshipPlan({sourceDigest:frame.rgbHash,coreParts:parts,subjectBboxPx:[24,0,48,96]});
  const understanding={component_plan:plan,parts};
  const owner={scope:"personal",spaceProject:"studio",assetId:"family",branch:"main",edition:"default",generation:0};
  const proj={id,dir,glbs:[{name:"m.glb"}]};
  const store=path.join(dir,"store");
  studioHistory(store).saveFinal({id,dir,runId:"run",brainOwner:owner,brainPlanOrigin:ref,request:{photos:[ref]},
    brainVision:{rgbHash:frame.rgbHash,mask,ids,width:frame.width,height:frame.height,understanding},
    finishEvidence:{hash,proof:{native:true,refs:[digest(raw)],plan:plan.plan_digest}}},true);
  const opened=studioHistory(store);
  let accepted=null;
  const api=revisionLearning({brain,models:()=>[proj],ownerFor:()=>owner,approval:()=>accepted,builds:{privateReview:opened.review}});
  await assert.rejects(api.preview(id));
  accepted={proof:"first"};
  const request=async()=>({projectId:id,consent:true,token:(await api.preview(id)).token});
  const original=await request();
  accepted={proof:"changed"};
  await assert.rejects(api.learn(original));
  const disabled=await request();
  await assert.rejects(api.learn({...disabled,consent:false}));
  assert.equal(brain.partMemory.listDonors(owner).donors.length,0);
  const final=await request();
  assert.equal((await api.learn(final)).stored,true);
  await assert.rejects(api.learn(final));
  assert.equal(brain.partMemory.listDonors(owner).donors.length,1);
  // Stale blueprint.json with unchanged GLB MUST invalidate studioHistory.current()!
  const bpFile=path.join(dir,"blueprint.json");
  fs.writeFileSync(bpFile,JSON.stringify({tampered:true}));
  assert.throws(()=>opened.current(proj));
  await assert.rejects(api.preview(id));
  fs.writeFileSync(bpFile,"{}");
  assert.ok(opened.current(proj));
  // Stale editable source file with unchanged GLB MUST invalidate studioHistory.current()!
  const srcFile=path.join(dir,"bake_config.json");
  fs.writeFileSync(srcFile,JSON.stringify({preset:"tampered"}));
  assert.throws(()=>opened.current(proj));
  await assert.rejects(api.preview(id));
  fs.unlinkSync(srcFile);
  assert.ok(opened.current(proj));
  // Changed GLB bytes MUST invalidate studioHistory.current()!
  fs.writeFileSync(path.join(dir,"m.glb"),"new");
  await assert.rejects(api.preview(id));
});

test("agent pages stay bounded and reach every prerequisite without disclosing private fields",()=>{
  const cases=Array.from({length:115},(_,i)=>({id:"id"+i,kind:"proof",private_note:"not_for_model"}));
  const plan={plan_digest:"digest",dependencies:cases};
  const ids=[];let cursor=0;
  do{
    const page=planPage(plan,cursor);
    assert.ok(JSON.stringify(page).length<=3200);
    assert.doesNotMatch(JSON.stringify(page),/not_for_model/);
    ids.push(...page.items.map(x=>x.id));cursor=page.next;
  }while(cursor!==null);
  assert.deepEqual(ids,cases.map(x=>x.id));
});
