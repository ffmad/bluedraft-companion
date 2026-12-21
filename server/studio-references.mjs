// Project-scoped evidence. Pixel labels never leave this process. Reference
// numbers are a presentation mapping, never a geometry or identity prior.
import {createHash} from "node:crypto";
import {shaderPlan} from "@bluedraft/brain/shaders.mjs";
import {readRefImage} from "./agent-inputs.mjs";
import {prepareStudioBrainPlan} from "./brain-studio-plan.mjs";
import {planReferenceSet,filterPermittedReferences} from "@bluedraft/brain/reference-manifest.mjs";
const sha=x=>createHash("sha256").update(x).digest("hex");
const roles=new Set(["structure","scene","pose","printed_artwork","style","finish","dimension","timing"]);
const safeId=x=>typeof x==="string"&&/^ref_[a-zA-Z0-9_-]{1,64}$/.test(x);
const unit=n=>Number.isFinite(n)&&n>=0&&n<=1;
function regionOK(r){
  return Array.isArray(r)&&r.length===4&&r.every(unit)&&r[2]>0&&r[3]>0&&r[0]+r[2]<=1.000001&&r[1]+r[3]<=1.000001;
}
export function admitUploads(refs){
  if(!Array.isArray(refs))return refs;
  if(refs.length>4)throw Error("Choose up to four reference images");
  return refs.filter(r=>r?.role!=="ignore"&&r?.revoked!==true&&(r?.consent===undefined||r.consent==="allowed"));
}
export function referenceIntent(r={}){
  const out={};
  if(safeId(r.refId))out.refId=r.refId;
  if(r.role){
    if(!roles.has(r.role))throw Error("Choose a supported reference role.");
    out.role=r.role;
  }
  if(typeof r.group==="string"&&r.group.trim())out.group=r.group.trim().normalize("NFC").slice(0,48);
  if(r.region){
    if(!regionOK(r.region))throw Error("Check the reference area.");
    out.region=r.region;
  }
  if(safeId(r.clipId)&&Number.isFinite(r.time)&&r.time>=0&&r.time<=86400){
    out.clipId=r.clipId;out.time=r.time;
  }
  if(Array.isArray(r.sourceSize)&&r.sourceSize.length===2&&r.sourceSize.every(x=>Number.isSafeInteger(x)&&x>0&&x<=100000))out.sourceSize=r.sourceSize;
  return out;
}
export function attachIntents(items,refs){
  const ids=new Set();
  return items.map((item,i)=>{
    const intent=referenceIntent(refs[i]);
    const base="ref_"+item.sha256.slice(0,24);
    const refId=intent.refId||(!ids.has(base)?base:base+"_"+i);
    if(ids.has(refId))throw Error("Choose distinct reference IDs.");
    ids.add(refId);
    return {...item,...intent,refId};
  });
}
const geometry=roles=>roles.some(role=>["structure","dimension","scene"].includes(role));
function defaultRoles(ref){
  if(ref.role)return [ref.role];
  if(ref.view==="context")return ["scene"];
  if(ref.view==="detail")return ["finish"];
  if(ref.clipId)return ["pose"];
  return ["structure","finish"];
}
function instance(ref){
  return ref.group?"inst_"+sha(ref.group.trim().toLowerCase()).slice(0,20):"inst_"+ref.refId;
}
function regionsFor(ref,labels,width,height){
  const base={obs_id:"obs_"+ref.refId,bbox_norm:ref.region||[0,0,1,1],roles:defaultRoles(ref),
    caption:ref.subject==="unknown"?"":ref.subject,visible_support:"unknown",
    candidate_instance_ids:[instance(ref)],confidence_basis:ref.group?"user_group":"independent_view",
    ...(ref.role==="printed_artwork"?{is_surface_mark:true,preserve_print:true}:{})};
  if(!labels?.ids||ref.region||!geometry(base.roles))return [base];
  const {ids,width:w,height:h}=labels;
  if(ids.length!==w*h||Math.abs(w/h-width/height)>0.01)return [base];
  const map=new Map();
  for(let i=0;i<ids.length;i++)if(ids[i]){
    const x=i%w,y=Math.floor(i/w),b=map.get(ids[i])||[w,h,0,0,0];
    b[0]=Math.min(b[0],x);b[1]=Math.min(b[1],y);
    b[2]=Math.max(b[2],x+1);b[3]=Math.max(b[3],y+1);b[4]++;
    map.set(ids[i],b);
  }
  const mask=sha(Buffer.from(ids.buffer,ids.byteOffset,ids.byteLength));
  return [base,...[...map].sort((a,b)=>b[1][4]-a[1][4]).slice(0,5).map(([label,b])=>({
    obs_id:base.obs_id+"_"+label,roles:["structure"],visible_support:"observed",confidence_basis:"candidate_pixel_cluster",
    bbox_norm:[b[0]/w,b[1]/h,(b[2]-b[0])/w,(b[3]-b[1])/h],
    mask_digest:sha(mask+"#"+label),candidate_instance_ids:[],alternatives:["surface_detail","component"]
  }))];
}

export async function prepareReferenceEvidence(job,{invoke,bin,brain,brainScope,primary,library,signal}){
  const {work,request}=job;
  if(!request.photos?.length)return;
  const {default:sharp}=await import("sharp");
  const scope={workspace:job.workspace||"local",spaceProject:job.spaceProject||job.id,assetId:job.id,
    edition:job.brainOwner?.edition||"default",branch:job.brainOwner?.branch||"main"};
  const intake=[],seen=new Set(),byPixel=new Map();
  for(const [i,file] of request.photos.slice(0,4).entries()){
    signal?.throwIfAborted();
    const ref=request.references?.find(r=>r.file===file)||{file};
    const {data}=readRefImage(work,file);
    const fileHash=sha(data);
    let id=ref.refId||"ref_"+fileHash.slice(0,24);
    if(seen.has(id))id+="_"+i;
    seen.add(id);
    const row={...ref,refId:id,index:i+1};
    // A style-only brief is an upper bound on what any picture can justify,
    // even if its role was assigned earlier in the photo editor.
    if(request.scope?.photoTarget==="style"&&(!ref.role||geometry([ref.role])))row.role="style";
    try{
      const image=sharp(data,{limitInputPixels:24000000,failOn:"warning"});
      const meta=await image.metadata();
      const {data:rgba,info:{width,height}}=await image.rotate().toColourspace("srgb").ensureAlpha().raw().toBuffer({resolveWithObject:true});
      const pixelHash=createHash("sha256").update(width+"x"+height+":rgba:").update(rgba).digest("hex");
      const obs={ref_id:id,pixel_hash:pixelHash,file_hash:fileHash,media_kind:ref.clipId?"video":"still",
        ...(ref.clipId?{clip_id:ref.clipId,timestamp_ms:Math.round(ref.time*1000),timebase:"ms"}:{}),
        dimensions:[width,height],orientation_applied:meta.orientation||1,has_alpha:!!meta.hasAlpha,
        crop_chain:[...(ref.sourceSize?[{kind:"upright_resize",from:ref.sourceSize,to:[width,height]}]:[]),
          ...(ref.region?[{kind:"focus_xywh",box:ref.region}]:[])],consent:"allowed",roles:defaultRoles(row),
        view:ref.view||"unknown",regions:regionsFor(row,null,width,height)};
      intake.push({row,obs});
    }catch{intake.push({row,failure:"image_unavailable"})}
  }
  const admitted=filterPermittedReferences({observations:intake.flatMap(x=>x.obs?[x.obs]:[]),links:[],directives:[],scope});
  const rows=intake.filter(x=>admitted.observations.some(o=>o.ref_id===x.obs?.ref_id));
  const budget=rows.slice().sort((a,b)=>a.row.refId.localeCompare(b.row.refId));
  for(const {obs,row} of budget){
    signal?.throwIfAborted();
    let view=byPixel.get(obs.pixel_hash);
    if(!view&&geometry(obs.roles)){
      if(primary?.origin===row.file&&primary?.binding?.valid&&!primary.stale)view=primary;
      else try{
        const candidate=await prepareStudioBrainPlan({work,request:{...request,photos:[row.file],references:[row]},brain,brainScope,viewOnly:true});
        if(candidate?.binding?.valid&&!candidate.stale&&candidate.origin===row.file)view=candidate;
      }catch{signal?.throwIfAborted()}
      if(view?.vision)byPixel.set(obs.pixel_hash,view);
    }
    const labels=view?.vision;
    obs.regions=regionsFor(row,labels,...obs.dimensions);
    obs.extraction={backend:labels?.backend||"sharp",version:labels?"depth-parts-v1":"oriented-rgba-v1",
      fallback_reason:labels?null:geometry(obs.roles)?"no_verified_pixel_labels":"non_geometry_view"};
    const subject=row.subject&&row.subject!=="unknown"?row.subject:row.group;
    if(subject){
      // Keep lexical matches from the body of an unrelated construction
      // recipe out of the evidence, especially for graphics and materials.
      const useful=t=>t.length>=3&&!["and","the","for","its","use","with","this","that","from","open","room","object","part","view","photo"].includes(t);
      const keywords=text=>String(text).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(useful);
      const terms=new Set(keywords(subject));
      row.techniques=geometry(obs.roles)?library(subject).filter(x=>
        keywords([x.title,x.id,...(x.tags||[])].join(" ")).some(t=>terms.has(t))
      ).slice(0,2).map(x=>x.title):[];
      row.surfaces=shaderPlan({query:subject}).filter(x=>x.domain==="surface").slice(0,3).map(x=>x.id);
    }
  }
  const distinct=budget.filter(({obs},i)=>geometry(obs.roles)&&budget.findIndex(x=>x.obs.pixel_hash===obs.pixel_hash&&geometry(x.obs.roles))===i);
  const views=distinct.map(({row,obs})=>({ref_id:row.refId,image_path:row.file,pixel_hash:obs.pixel_hash,
    region_boxes:obs.regions.map(r=>{const [x,y,w,h]=r.bbox_norm;return {obs_id:r.obs_id,bbox_norm:[x,y,Math.min(1,x+w),Math.min(1,y+h)]}})}));
  let matcher="not_needed",links=[];
  if(views.length>1)try{
    const report=JSON.parse(await invoke(bin,["reference-links"],JSON.stringify({views})));
    if(report.schema!=="bluedraft.spatial-view-links.v1"||report.links.length!==views.length*(views.length-1)/2)throw Error();
    matcher=report.matcher;
    links=report.links.map(({src_ref,dst_ref,elapsed_ms,...link})=>({src_ref,dst_ref,predicate:"overlapping_cameras",spatial_link:link}));
  }catch{signal?.throwIfAborted();matcher="unavailable"}
  for(const [i,{row:a}] of budget.entries())for(const {row:b} of budget.slice(i+1)){
    if(a.group&&b.group&&instance(a)===instance(b))links.push({src_ref:a.refId,dst_ref:b.refId,
      src_obs:"obs_"+a.refId,dst_obs:"obs_"+b.refId,predicate:"same_individual",author_override:true});
  }
  const directives=budget.map(({row:r})=>({id:"dir_"+sha(JSON.stringify([r.refId,r.view,r.subject,r.group,r.region,r.role])).slice(0,24),
    kind:"view_intent",target_ref_id:r.refId,epistemic_class:"user_preference"}));
  const plan=planReferenceSet({observations:budget.map(x=>x.obs),scope,links,directives,
    displayOrder:rows.map(x=>x.row.refId),primaryRefId:rows[0]?.row.refId});
  const byId=id=>rows.find(x=>x.row.refId===id)?.row.index;
  const guide={views:rows.map(({row,obs})=>({photo:row.index,subject:row.subject,roles:obs.roles,angle:obs.view,
    instance:row.group||"unconfirmed",regions:obs.regions.slice(1).map(x=>x.bbox_norm.map(n=>+n.toFixed(3))),
    focusXYWH:row.region,techniques:row.techniques,surfaceSuggestions:row.surfaces,analysis:obs.extraction.backend,
    repeatedPixels:plan.references.find(r=>r.ref_id===row.refId)?.duplicate_of?true:undefined})),
    cameraPairs:plan.relationships.filter(x=>x.predicate==="overlapping_cameras").map(x=>[byId(x.src_ref),byId(x.dst_ref),x.decision]),
    unmatched:intake.filter(x=>x.failure).map(x=>x.row.index),scale:"relative unless explicitly measured"};
  const roleNames={structure:"Shape",finish:"Material",scene:"Scene",printed_artwork:"Print",style:"Style",pose:"Pose"};
  const line=guide.views.map(v=>{
    const name=v.subject&&v.subject!=="unknown"?v.subject.slice(0,32):v.instance!=="unconfirmed"?v.instance:"";
    const angle=v.angle==="unknown"?"":v.angle;
    return v.photo+" · "+[name,roleNames[v.roles[0]]||v.roles[0],angle].filter(Boolean).join(" · ");
  }).join("   /   ");
  job.referenceEvidence={schema:plan.schema,digest:plan.evidence_digest,planDigest:plan.component_plan?.plan_digest,matcher,
    presentation:plan.presentation,rows:rows.map(({row,obs})=>({...row,...obs,witness:plan.references.find(r=>r.ref_id===row.refId)?.witness_group_id})),
    relationships:plan.relationships,frames:plan.coordinate_frames,unavailable:guide.unmatched};
  job.referenceLine=line;
  job.audit.push({tool:"references.plan",count:rows.length,matcher,pairs:links.length,digest:plan.evidence_digest,
    backends:rows.map(x=>x.obs.extraction.backend),unavailable:guide.unmatched});
  return {guide,plan};
}
