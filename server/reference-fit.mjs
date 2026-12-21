// One-variable, user-reviewed, orthographic clay corrections. No writes to the
// live project, no provider calls, no learning. Every probe compiles in a new
// private checkpoint copy. Applying a review recompiles the selected source.
import fs from "node:fs";
import {createHash,randomUUID} from "node:crypto";
import {assessReferenceFit} from "@bluedraft/brain/reference-manifest.mjs";
import {reviewRevision} from "@bluedraft/brain/continuous-correction.mjs";
import {agentTools} from "./agent-tools.mjs";
import {sourceHash,measurePreview,isCurrentPreview} from "./studio-vision.mjs";
import {referenceMeshes} from "./studio-vision-render.mjs";
import {referenceTarget,fitView,estimateStep,overlay} from "./reference-projection.mjs";
import {localFile,readSources} from "./agent-source.mjs";
import {measuredDimension} from "../src/utils/designScope.ts";

const hash=x=>createHash("sha256").update(x).digest("hex");
const bytes=(job,name)=>fs.readFileSync(localFile(job.work,name));
const parse=(job,name)=>JSON.parse(bytes(job,name));
const model=job=>referenceMeshes(bytes(job,job.preview),parse(job,"blueprint.json"));
const round=x=>+x.toFixed(3);
const abstain=message=>({decision:"abstain",message});
const reject=message=>{throw Object.assign(Error(message),{status:409})};
const exact=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const cleanup=t=>fs.rmSync(t.work,{recursive:true,force:true});
function edits(job,controls){
  const sources=readSources(job.work);
  if(sources["studio.model.json"]&&JSON.parse(sources["studio.model.json"]).manual!==true){
    const raw=sources["root.sculta"]?.split("\n# Companion measured scale\n")[0]||"";
    const named=[...raw.matchAll(/^([A-Za-z][a-zA-Z0-9_]*)[ \t]*=[ \t]*(\d+(?:\.\d+)?)[ \t]*#[ \t]*@fit[ \t]+([a-zA-Z0-9_-]+)[ \t]*$/gm)];
    return named.filter(([,name])=>raw.match(new RegExp("^"+name+"[ \\t]*=","gm"))?.length===1)
      .map(([line,name,v,id])=>({name,value:Number(v),part:id,mm:1,patch:async next=>({edits:[
        {path:"root.sculta",find:line,replace:line.replace(/(=[ \t]*)\d+(?:\.\d+)?/,(_,eq)=>eq+String(next))} ]})}));
  }
  return controls.controls.filter(c=>c.editable&&c.name!=="S"&&c.name!=="span"&&
    Object.entries(sources).some(([file,text])=>file.endsWith(".sculta")&&text.split("\n").some(l=>l.split("#")[1]?.trim()==="@bluedraft "+c.name)))
    .map(c=>({...c,mm:controls.mm_per_unit}));
}

function fits(job){
  if(!job.checkpoint||job.workflow!=="studio"||job.state!=="clay"||job.finishPaused||job.request.keepShape||!job.referenceEvidence||!job.clayEvidence?.proof)
    reject("Reopen the current clay before comparing.");
  if(!job.clayEvidence?.proof?.native||job.clayEvidence.hash!==job.reviewHash||
    hash(bytes(job,job.preview))!==job.reviewHash||sourceHash(job.work)!==job.clayEvidence.proof.source)
    reject("The saved clay or editable sources changed. Rebuild before comparing.");
}
function singleChange(job,before,after,next,expected){
  const a=job.clayEvidence,b=next;
  if(!b.proof?.native||!b.proof?.valid||!a.proof.valid||!exact(a.proof.refs,b.proof.refs)||a.hash===b.hash||
    !exact(a.contracts,b.contracts)||!exact(a.marks,b.marks)||before.parts.size!==after.parts.size)return;
  const changed=[];
  for(const [id,p] of before.parts){
    const q=after.parts.get(id);
    if(!q)return;
    if(!exact(p.hashes,q.hashes))changed.push(id);
  }
  if(changed.length!==1||(expected&&changed[0]!==expected))return;
  const id=changed[0],p=before.parts.get(id),q=after.parts.get(id);
  for(let k=0;k<3;k++){
    const extent=p.bounds.max[k]-p.bounds.min[k],newExtent=q.bounds.max[k]-q.bounds.min[k];
    if(Math.abs(newExtent-extent)>extent*.21+1e-6)return;
    // A change of size may move the centre by at most half its delta.
    if(Math.abs(q.bounds.max[k]+q.bounds.min[k]-p.bounds.min[k]-p.bounds.max[k])>Math.abs(extent-newExtent)+1e-6)return;
  }
  if(a.contracts.some(c=>c.id===id||c.parts?.includes(id))||job.request.pins?.some(pin=>!pin.part||pin.part===id))return;
  if(a.marks?.length||b.marks?.length)return;
  for(const c of a.vision?.contacts||[]){
    const n=b.vision.contacts.find(x=>x.id===c.id&&x.support===c.support);
    if(!n||!c.samples||!n.samples||n.touch/n.samples+.001<c.touch/c.samples*.95||
       n.overlap/n.samples+.001<c.overlap/c.samples*.95)return;
  }
  // No other part, constraint, attachment or artwork may change. The one
  // shape delta still requires explicit approval by hash in the review UI.
  if(!reviewRevision(a,b,{allowMovement:[id]}).accepted)return;
  return id;
}

async function trialFor(job,host,action,expectedPart,before,accept=false){
  host.ensure();
  const saved=host.restore();
  // Rendering a private probe needs only the ability to inspect images.
  // A recovered checkpoint deliberately has no authenticated provider.
  const trial={...job,...saved,model:{images:true},probeBin:host.bin,
    controller:{signal:host.signal},audit:[],brainPlan:job.brainPlan,brainVision:job.brainVision,
    correctionBaseline:job.clayEvidence,request:structuredClone(saved.request)};
  let retained=false;
  try{
    const tools=agentTools(trial,{...host,notify(){},checkpoint(){}});
    const result=await tools.compile(action,"clay");
    result.assessment=await measurePreview(trial,"clay",result,job.clayEvidence);
    host.ensure();
    if(!result.assessment||!isCurrentPreview(trial,result))return;
    trial.preview=result.rel;
    const scene=await model(trial);
    const part=singleChange(job,before,scene,result.assessment,expectedPart);
    if(!part)return;
    retained=accept;
    return {scene,part,hash:result.hash,source:result.assessment.proof.source,
      ...(accept?{trial,result}:{})};
  }finally{if(!retained)cleanup(trial)}
}
const axes={front:1,back:1,side:2,top:3,bottom:3};
function distinct(a,b){
  if(!a.group||!b.group||a.group.toLowerCase()!==b.group.toLowerCase())return false;
  if(a.pixel_hash===b.pixel_hash||!a.witness||!b.witness||a.witness===b.witness)return false;
  return axes[a.view]&&axes[b.view]&&axes[a.view]!==axes[b.view];
}
function measure(shot,target,digest){
  return {manifest_digest:digest,visible_pixels:target.mask.reduce((n,v)=>n+v,0),
    residual_px:shot.error,silhouette_iou:shot.iou,hard_checks_ok:true,marks_ok:true,angles:shot.angles};
}
export async function compareReferences(job,host){
  fits(job);
  const {rows,digest}=job.referenceEvidence;
  const candidates=rows.filter(r=>r.roles.includes("structure")&&!r.region&&!r.clipId);
  const views=[];
  for(const row of candidates.slice().sort((a,b)=>a.refId.localeCompare(b.refId))){
    const target=await referenceTarget(job.work,row);
    if(target)views.push(target);
  }
  if(!candidates.length)return abstain("No full shape view was selected. The model stays unchanged.");
  if(!views.length)return abstain("No complete outline on a plain background. The clay is unchanged. Use an isolated front and side view to compare proportions.");
  const initial=await model(job);
  const primary=views.find(t=>t.row.view==="front")||views[0];
  const current=fitView(initial,primary);
  const baseline=measure(current.baseline,primary,digest),cameraOnly=measure(current.best,primary,digest);
  const base={baseline,cameraOnly,manifestDigest:digest};
  const probes=[];
  // Different file bytes, colour, captions or camera labels cannot turn
  // the same projected silhouette into a second independent measurement.
  const anchored=views.filter(t=>{
    if(!distinct(primary.row,t.row))return false;
    let union=0,common=0;
    for(let i=0;i<t.mask.length;i++){
      union+=primary.mask[i]|t.mask[i];common+=primary.mask[i]&t.mask[i];
    }
    return union>0&&common/union<.965;
  });
  const confirmations=[];
  let joint=null,shapeOnly=null,winning,witnesses=[],note="";
  let controls;
  try{
    controls=JSON.parse(await host.cli(job,["reference-controls",job.root]));
    if(controls.schema!=="bluedraft.reference-controls.v1"||!Array.isArray(controls.controls))throw Error();
  }catch{host.ensure();controls=null}
  const locked=(controls?.controls??[]).filter(c=>!c.editable).map(c=>({kind:"variable",var:c.name,locked:true}));
  const vars=(controls?edits(job,controls):[]).filter(c=>Number.isFinite(c.value)&&c.value>0).slice(0,2);
  const lockedGeometry=job.exact||job.request.keepFinish||job.request.scope?.photoTarget==="style"||
    rows.some(r=>r.roles.includes("printed_artwork"))||job.request.pins?.length||job.request.scope?.scale==="measured"||measuredDimension(job.request.scope)?.dimension||
    job.newIteration||job.acceptedFit||job.clayEvidence?.marks?.length;
  if(current.best.iou<.63)return abstain("The reference and the model do not align reliably. Leave this version unchanged.");
  if(!anchored.length)note="In Reference settings, link a front and side view with the same object name to check shape.";
  else if(lockedGeometry)note="Measurements, protected details or an existing revision keep this shape fixed.";
  else if(!controls)note="Editable dimensions could not be verified. Check the installed Bluedraft tools.";
  else if(!vars.length)note="The source has no independent editable dimension.";
  else if(!job.clayEvidence.proof.valid)note="The original checks are incomplete.";
  // The 1-point benefit is measured against the original image. Camera
  // alignment has a separate 0.5-point margin. Using the original threshold
  // twice would discard a possible valid joint improvement before probing.
  else if(current.baseline.error>=1&&current.best.error>=.5){
    // Select on a single view. The second view is never involved in choosing
    // the variable, direction, magnitude, camera grid or acceptance thresholds.
    // Two directions plus at most one refined proposal per variable.
    // Compare the best result for each variable, never two nearby settings
    // of the same one. An unrelated tie is an ambiguous edit.
    const results=[];
    async function probe(c,delta){
      host.ensure();
      const value=+(c.value*(1+delta)).toPrecision(7);
      if(value===c.value||(c.min!=null&&value<c.min)||(c.max!=null&&value>c.max))return;
      try{
        let action;
        if(c.patch)action=await c.patch(value);
        else{
          const preview=JSON.parse(await host.cli(job,["reference-controls",job.root,"--expected-source",controls.source_sha256,
            "--values",JSON.stringify({[c.name]:value})]));
          action={files:[{path:job.root,text:preview.source}]};
        }
        const candidate=await trialFor(job,host,action,c.part,initial);
        if(!candidate)return;
        const shot=fitView(candidate.scene,primary);
        probes.push({control:c.name,part:candidate.part,value,score:round(shot.best.error),angles:shot.best.angles,hash:candidate.hash});
        return {...candidate,action,shot,c,value,delta};
      }catch(e){host.ensure();host.trace?.(e)}
    }
    for(const c of vars){
      const radius=Math.min(.12,c.min==null?1:1-c.min/c.value,c.max==null?1:c.max/c.value-1);
      if(!(radius>0))continue;
      const minus=await probe(c,-radius),plus=await probe(c,radius);
      if(!minus||!plus||minus.part!==plus.part)continue;
      const sensitivity=estimateStep(primary,current.best,minus.shot.best,plus.shot.best,radius);
      if(!sensitivity||Math.abs(sensitivity.delta)<.002)continue;
      let best=sensitivity.delta>0?plus:minus;
      const opposed=best===plus?minus:plus;
      if(opposed.shot.best.error<=current.best.error+.1)continue;
      if(Math.abs(sensitivity.delta-best.delta)>.002){
        const refined=await probe(c,sensitivity.delta);
        if(refined&&refined.part===best.part&&refined.shot.best.error<best.shot.best.error)best=refined;
      }
      if(best.shot.best.error+.1<current.best.error&&best.shot.best.iou>=current.best.iou)
        results.push({...best,sensitivity});
    }
    const ranked=results.sort((a,b)=>a.shot.best.error-b.shot.best.error);
    const best=ranked[0];
    if(best&&current.best.error-best.shot.best.error>=.5&&(!ranked[1]||ranked[1].shot.best.error>best.shot.best.error+.1)){
      const {c,part,shot}=best;
      joint={...measure(shot.best,primary,digest),changed_controls:[{var:c.name,before_mm:c.value*c.mm,after_mm:best.value*c.mm,part_id:part}],
        changed_parts:[part],jacobian_rank:1,jacobian_cond:1,sign_reversal:false};
      shapeOnly=measure(shot.baseline,primary,digest);
      for(const held of anchored){
        const ref=held.row,a=fitView(initial,held),b=fitView(best.scene,held);
        if(a.best.iou<.63||b.best.iou<.63||a.best.iou>b.best.iou+.01)return abstain("A second angle disagrees. The original is safer.");
        confirmations.push({view:ref.index,angle:ref.view,original:round(a.best.error),proposed:round(b.best.error),
          before:await overlay(held,a.best),after:await overlay(held,b.best)});
        witnesses.push({witness_id:ref.refId,ref_id:ref.refId,witness_group_id:ref.witness,pixel_hash:ref.pixel_hash,
          independent:true,used_in_fit:false,kind:"held_out_view",baseline_err_px:a.baseline.error,camera_only_err_px:a.best.error,joint_err_px:b.best.error});
      }
      winning=best;
    }else note="The checks could not isolate one reliable dimension to change.";
  }
  const assessment=assessReferenceFit({...base,joint,shapeOnly,witnesses,locks:locked});
  const proposed=winning&&assessment.decision==="propose_joint_preview"&&assessment.allows_preview;
  const receipt={digest,refId:primary.row.refId,method:"orthographic_outline_v1",resolution:144,scale:"relative",
    scopeHash:job.referenceScopeHash,baseHash:job.reviewHash,baseSource:job.clayEvidence.proof.source,assessment,
    baseline,cameraOnly,shapeOnly,joint,witnesses,probes,sensitivity:winning?.sensitivity};
  const reply={decision:assessment.decision,view:primary.row.index,original:round(baseline.residual_px),
    aligned:round(cameraOnly.residual_px),proposed:proposed?round(joint.residual_px):undefined,
    before:await overlay(primary,current.baseline),alignedImage:await overlay(primary,current.best),
    after:proposed?await overlay(primary,winning.shot.best):undefined,
    message:proposed?"A separate view confirms the change. Check it below before applying.":
      ((assessment.decision==="accept_camera_only"?"Viewpoint adjusted for comparison. ":"")+"The shape stays unchanged. "+note).trim()};
  if(proposed){
    const token=randomUUID(),{action,part,hash,source}=winning;
    receipt.proposedHash=hash;receipt.proposedSource=source;
    job.fitProposal={token,receipt,action,part,checkpoint:job.checkpoint};
    Object.assign(reply,{token,part,control:joint.changed_controls[0],confirmedBy:assessment.witness_audit.supporting_witnesses,confirmations});
  }
  return reply;
}
export async function applyReferenceFit(job,host,token){
  fits(job);
  const q=job.fitProposal;
  if(!q||q.token!==token||q.checkpoint!==job.checkpoint||q.receipt.baseHash!==job.reviewHash||
    q.receipt.digest!==job.referenceEvidence.digest||q.receipt.baseSource!==sourceHash(job.work))reject("Compare the current clay again.");
  const change=await trialFor(job,host,q.action,q.part,await model(job),true);
  if(!change)reject("Could not reproduce that change. The original is intact.");
  const {result,trial}=change;
  let success=false;
  try{
    host.ensure();
    if(change.hash!==q.receipt.proposedHash||change.source!==q.receipt.proposedSource||
        !isCurrentPreview(trial,result))reject("The verified preview changed. Compare again.");
    const next={...job,work:trial.work,assets:trial.assets,existing:trial.existing,generatedArt:trial.generatedArt,
      acceptedFit:q.receipt,clayEvidence:result.assessment,protectionOptions:result.assessment.options??[],brainReceipt:trial.brainReceipt,
      audit:[...job.audit,...trial.audit,{tool:"references.accept",part:q.part,hash:result.hash,digest:q.receipt.digest}]};
    delete next.fitProposal;delete next.fitBusy;delete next.correctionBaseline;
    await host.archive(next);
    host.ensure();
    host.adopt(next,result.rel);
    success=true;
  }finally{if(!success)cleanup(trial)}
}
