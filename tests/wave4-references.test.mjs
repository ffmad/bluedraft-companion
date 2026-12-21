import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import {prepareReferences} from "@bluedraft/brain/reference-brief.mjs";
import {attachIntents,admitUploads,prepareReferenceEvidence} from "../server/studio-references.mjs";
import {referenceTarget,estimateStep,fitView} from "../server/reference-projection.mjs";
import {ownerAction} from "../server/owner-device.mjs";

const image=async(color,rotation=1)=>"data:image/png;base64,"+(await sharp({create:{width:112,height:96,channels:4,background:"#00000000"}})
  .composite([{input:Buffer.from('<svg width="112" height="96"><rect x="15" y="16" width="81" height="61" fill="'+color+'"/></svg>')}])
  .withMetadata({orientation:rotation}).png().toBuffer()).toString("base64");
test("Studio plans every allowed image once, keeps identity independent of registration, and binds corrections",async t=>{
  const work=fs.mkdtempSync(path.join(os.tmpdir(),"bd-roles-"));
  fs.mkdirSync(path.join(work,"refs"));
  t.after(()=>fs.rmSync(work,{recursive:true,force:true}));
  const uploads=[{refId:"ref_a",view:"front",dataUrl:await image("red"),group:"Lamp"},
    {refId:"ref_b",view:"side",dataUrl:await image("green",6),group:"Lamp"},
    {refId:"ref_c",role:"finish",dataUrl:await image("blue"),region:[0,0,.4,.5]},
    {revoked:true,subject:"private-canary-000",dataUrl:"bad"}];
  const old=process.env.BLUEDRAFT_DEPTH;
  process.env.BLUEDRAFT_DEPTH="off";
  t.after(()=>{if(old===undefined)delete process.env.BLUEDRAFT_DEPTH;else process.env.BLUEDRAFT_DEPTH=old});
  async function run(items){
    const approved=admitUploads(items);
    const refs=attachIntents(prepareReferences(approved),approved).map(({bytes,file,...meta})=>{
      file="refs/"+file;fs.writeFileSync(path.join(work,file),bytes);
      return {...meta,file};
    });
    const job={work,id:"isolated",request:{references:refs,photos:refs.map(r=>r.file)},audit:[]};
    const {guide,plan}=await prepareReferenceEvidence(job,{library:()=>[],invoke:async()=>{throw Error("helper unavailable")}});
    assert.equal(guide.views.length,3);
    assert.ok(!JSON.stringify({plan,guide,job}).includes("private-canary-000"));
    assert.equal(job.referenceEvidence.matcher,"unavailable");
    assert.ok(plan.relationships.some(x=>x.predicate==="same_individual"&&x.decision==="user_directed"));
    assert.ok(!plan.relationships.some(x=>x.predicate==="overlapping_cameras"&&x.decision==="accepted"));
    const rotated=job.referenceEvidence.rows.find(r=>r.refId==="ref_b");
    assert.deepEqual(rotated.dimensions,[96,112]);
    assert.equal((await referenceTarget(work,rotated)).method,"alpha");
    return {plan,job};
  }
  const a=await run(uploads),b=await run(uploads.slice().reverse());
  assert.equal(a.plan.evidence_digest,b.plan.evidence_digest);
  assert.equal(a.plan.component_plan.plan_digest,b.plan.component_plan.plan_digest);
  assert.notEqual(a.plan.presentation.primary_ref_id,b.plan.presentation.primary_ref_id);
  const c=await run(uploads.map(r=>r.refId==="ref_a"?{...r,view:"top"}:r));
  assert.notEqual(a.plan.evidence_digest,c.plan.evidence_digest);
  assert.throws(()=>attachIntents(prepareReferences(uploads.slice(0,2)),[uploads[0],uploads[0]]),/distinct/);
  assert.throws(()=>attachIntents(prepareReferences(uploads.slice(0,1)),[{region:[0,0,2,3]}]),/area/);
});
test("paired owner allows only predefined fit commands",()=>{
  for(const action of ["compareReferences","applyReferenceFit","cancelFit"])assert.equal(ownerAction({action}),true);
  assert.equal(ownerAction({action:"replaceSource"}),false);
});


test("style briefs and graphics never recruit geometry or an unrelated construction",async t=>{
  const work=fs.mkdtempSync(path.join(os.tmpdir(),"bd-style-"));
  t.after(()=>fs.rmSync(work,{recursive:true,force:true}));
  fs.mkdirSync(path.join(work,"refs"));
  const uploads=[{role:"structure",subject:"chair",dataUrl:await image("#344553")},
    {role:"printed_artwork",subject:"ceramic mark",dataUrl:await image("#abba99")}];
  const references=attachIntents(prepareReferences(uploads),uploads).map(({bytes,file,...meta})=>{
    file="refs/"+file;
    fs.writeFileSync(path.join(work,file),bytes);
    return {...meta,file};
  });
  let calls=0;
  const job={work,id:"style",request:{references,scope:{photoTarget:"style"},photos:references.map(r=>r.file)},audit:[]};
  const {guide}=await prepareReferenceEvidence(job,{library(){calls++;return []},invoke(){calls++}});
  assert.equal(calls,0);
  assert.deepEqual(guide.views.map(v=>v.roles),[["style"],["printed_artwork"]]);
  assert.equal(job.referenceEvidence.matcher,"not_needed");
  assert.ok(job.referenceEvidence.rows.every(r=>r.extraction.fallback_reason==="non_geometry_view"));
});

test("estimate a local response from two opposing probes, refuse a null or reversing control",async t=>{
  const work=fs.mkdtempSync(path.join(os.tmpdir(),"bd-gradient-"));
  t.after(()=>fs.rmSync(work,{recursive:true,force:true}));
  fs.mkdirSync(path.join(work,"refs"));
  const [ref]=prepareReferences([{dataUrl:await image("red")}]);
  fs.writeFileSync(path.join(work,"refs",ref.file),ref.bytes);
  const target=await referenceTarget(work,{file:"refs/"+ref.file,file_hash:ref.sha256,view:"front"});
  const shot=h=>fitView({meshes:[{xyz:[-40,0,0,40,0,0,40,h,0,-40,h,0],tri:[0,1,2,0,2,3]}]},target,false).best;
  const before=shot(55),minus=shot(48.4),plus=shot(61.6);
  const response=estimateStep(target,before,minus,plus,.12);
  assert.ok(response.delta>0&&response.delta<=.12&&response.agreement>0);
  assert.equal(estimateStep(target,before,before,before,.12),undefined);
  assert.equal(estimateStep(target,before,plus,plus,.12),undefined);
});
