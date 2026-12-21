import fs from "node:fs";
import {randomUUID} from "node:crypto";
import {localFile} from "./agent-source.mjs";
import {digest} from "./brain-authority.mjs";
import {trustedApproval} from "./project-approval.mjs";
import {evaluateCaptureLearningQuality,teachOwnerConfirmedCapture} from "./brain-studio-plan.mjs";
import {fingerprint,openBrainEncoder,readFrame} from "./brain-frame.mjs";

const check=condition=>{if(!condition)throw Object.assign(Error("Review this version and its current reference again before teaching."),{status:409})};
const color=id=>[48+(id*53)%185,60+(id*91)%180,72+(id*149)%169];

export function revisionLearning({brain,builds,space,models,ownerFor,approval=trustedApproval}){
  const reviews=new Map();
  function lookup(id){
    const owner=ownerFor(id);
    check(owner&&brain.partMemory.isEnabled(owner));
    const accepted=approval(space,models,id);
    check(accepted);
    const p=models().find(p=>p.id===id&&!p.archived);
    check(p);
    const data=builds.privateReview(p);
    check(data&&data.understanding.component_plan?.source_digest===data.rgb&&data.ref.startsWith("refs/"));
    for(const k of ["assetId","scope","spaceProject","edition","branch","platform","faction","generation"])
      check(owner[k]===data.owner[k]);
    const raw=fs.readFileSync(localFile(p.dir,data.ref));
    check(digest(raw)===data.raw);
    const key=digest([id,owner,accepted,data.key,data.model,data.raw]);
    return {p,data,owner,key,raw};
  }
  async function getFrame(input){
    const frame=await readFrame(input.raw);
    const d=input.data;
    check(frame.rgbHash===d.rgb&&frame.width*frame.height===d.ids.length&&
      evaluateCaptureLearningQuality({frame,mask:d.mask,understanding:d.understanding}).ok);
    return frame;
  }
  async function preview(id){
    const input=lookup(id),d=input.data;
    const frame=await getFrame(input);
    const {default:sharp}=await import("sharp");
    const {width,height}=frame, pixels=Buffer.from(frame.rgb);
    const entries=new Map(d.understanding.parts.map(p=>[Number(p.id),String(p.role||"Part").slice(0,60)]));
    const colors=new Map();
    for(let i=0;i<d.ids.length;i++){
      if(d.mask[i]<128)continue;
      const id=d.ids[i];
      if(!colors.has(id)){
        check(colors.size<128);
        colors.set(id,color(id));
      }
      const tint=colors.get(id);
      for(let k=0;k<3;k++)pixels[3*i+k]=Math.round(.45*pixels[3*i+k]+.55*tint[k]);
    }
    const image=await sharp(pixels,{raw:{width,height,channels:3}}).resize({width:1200,height:1200,fit:"inside",withoutEnlargement:true}).png().toBuffer();
    check(lookup(id).key===input.key);
    const token=randomUUID();
    if(reviews.size>=32)reviews.delete(reviews.keys().next().value);
    reviews.set(token,{id,key:input.key,expires:Date.now()+300000});
    return {token,reference:d.ref.slice(5),image:"data:image/png;base64,"+image.toString("base64"),
      model:d.model,parts:[...colors].map(([id,rgb])=>({id,color:rgb.join(","),role:entries.get(id)||"Unclassified"}))};
  }
  async function learn({projectId:id,token,consent}){
    const review=reviews.get(token);
    check(consent===true&&review?.id===id&&review.expires>Date.now());
    reviews.delete(token);
    const input=lookup(id),d=input.data;
    check(input.key===review.key);
    const frame=await getFrame(input);
    const enc=await openBrainEncoder("auto");
    try{
      // Finish all asynchronous work *before* the final ownership/approval read.
      const fp=await fingerprint(frame),field=await enc.describe(frame,true);
      check(review.expires>Date.now()&&lookup(id).key===review.key);
      const taught=await teachOwnerConfirmedCapture({brain,scope:{...input.owner,solver:enc.solver},
        reviewedFrameHash:d.rgb,reviewedMask:d.mask,reviewedPartIds:d.ids,
        understanding:d.understanding,expectedPlanRevision:d.understanding.component_plan.revision,
        expectedOutputHash:d.model,ownerConsent:true,origin:id+"/"+d.ref.slice(5),
        label:input.p.displayName||input.p.name||id,decodedFrame:frame,decodedField:field,decodedFingerprint:fp});
      check(taught.stored===true);
      return {stored:true,origin:taught.origin};
    }finally{enc.close?.()}
  }
  return {preview,learn};
}
