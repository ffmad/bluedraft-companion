import {preservesProbe} from "./source-probe.mjs";
import {createHash,randomUUID} from "node:crypto";
import {decideRepair} from "@bluedraft/brain/continuous-correction.mjs";

export function fingerprint(value){
  const sorted=(_,x)=>x&&typeof x==="object"&&!Array.isArray(x)?
    Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x;
  return createHash("sha256").update(JSON.stringify(value,sorted)).digest("hex");
}

export function repairWindow(deadline=Date.now()+360000,now=Date.now){
  const limits={prepare:20000,verify:5000,swap:5000};
  return stage=>{
    const left=deadline-now()-limits[stage];
    if(!Number.isSafeInteger(left)||left<=0)throw Error("Insufficient time to verify and safely restore this repair.");
    return Math.min(left,2147483647);
  };
}

// Admission is separate from comparing two snapshots. The comparison
// deliberately rejects a no-op, even when all fields are fully measured.
export function completeScope(snapshot,ids){
  const sha=v=>typeof v==="string"&&/^[0-9a-f]{64}$/.test(v);
  const names=new Set(snapshot.parts.map(p=>p.id));
  return names.size===snapshot.parts.length&&ids.length===2&&ids[0]<ids[1]&&ids.every(id=>names.has(id))&&
    [snapshot.motion_hash,snapshot.camera_hash,snapshot.cue_hash,snapshot.measurement_hash].every(sha)&&
    snapshot.parts.every(p=>p.id&&p.existence&&[p.pose,p.shape,p.finish,p.mark,p.timing].every(sha));
}
const measured=new WeakMap();
function stamps(a,bp,recipe){
  const {parts}=a.facts;
  const motion_hash=fingerprint([bp.joints,bp.ports,bp.constraints?.map(({detail,passed,margin,...obligation})=>obligation),bp.sweep_requirements,bp.motion,bp.drivers]);
  const cue_hash=fingerprint([bp.sequences,bp.animations,bp.events]);
  const camera_hash=fingerprint([a.detailCameras.map(({id,eye,target})=>[id,eye,target]),
    a.vision.parts.map(p=>[p.id,p.cameras])]);
  const measurement_hash=fingerprint([a.phase,a.dimensions,a.assignment,a.proof.refs,a.proof.mask,a.proof.registered]);
  return {motion_hash,camera_hash,cue_hash,measurement_hash,parts:parts.map(p=>{
    const id=p.id,src=bp.parts.find(x=>(x.instance_path||x.id)===id);
    const mesh=a.vision.parts.find(x=>x.id===id);
    const style=recipe.part_styles?.[id];
    return {id,existence:!!src,
      pose:src&&p.pos?fingerprint([p.pos,p.orientation,src.parent,p.mount,src.transform]):null,
      shape:mesh?.geometry?fingerprint([p.size,p.shape,mesh.geometry,a.geometry.find(g=>g.id===id)]):null,
      finish:fingerprint([p.material,p.color,src?.material,style,recipe.styles?.[style],a.proof.look]),
      mark:fingerprint([a.marks.filter(m=>m.id===id||m.part===id),a.protections,recipe.decals,src?.decals]),
      timing:cue_hash};
  })};
}

function paired(a,s){
  if(!Array.isArray(s.dependency_ids))return null;
  if(!["sampled support separation (mm)","missing support footprint"].includes(s.metric))return [];
  const contacts=a.vision.contacts.filter(c=>c.id+" on "+c.support===s.target);
  if(a.phase!=="clay"||contacts.length!==1)return [];
  const c=contacts[0],ids=[c.id,c.support].sort();
  if(ids[0]===ids[1]||!c.samples||!c.overlap||!Number.isFinite(c.gap)||
     ids.some(id=>a.facts.parts.filter(p=>p.id===id).length!==1))return [];
  return fingerprint(ids)===fingerprint(s.dependency_ids)?ids:[];
}

// The provider only sees a random single-use handle. Never serialize pending
// authority into a checkpoint. Re-measure on a cold restart.
export function bindPreview(a,bp,recipe,job){
  const before=stamps(a,bp,recipe),tokens=new Map();
  const state={before,tokens,locked:false};
  measured.set(a,state);
  for(const f of a.review.findings){
    if(!f.repair)continue;
    const internal=f.repair;
    delete f.repair;
    const s=a.signals.find(x=>a.evidence+"."+x.id===internal);
    if(!s?.automatic||!a.proof.valid||!a.proof.native){f.advisory=true;continue}
    state.locked=true;
    const ids=paired(a,s);
    let context;
    if(ids){
      context={schema:"bluedraft.repair-scope.v1",defect_id:s.id,revision:a.proof.source,
        baseline_hash:a.hash,witness_hash:a.evidence,dependency_ids:ids,
        permissions:ids.map(id=>({id,keep_shape:false})),before};
      if(job.request.keepShape||!completeScope(before,ids)){
        f.advisory=true;continue;
      }
      f.receivers=ids;
    }
    f.repair=randomUUID();
    tokens.set(f.repair,{internal,context,id:s.id,phase:a.phase,revision:a.proof.source,hash:a.hash,evidence:a.evidence});
  }
  state.binding=binding(a,state);
}
const binding=(a,state)=>fingerprint([a.hash,a.phase,a.evidence,a.proof,a.signals,a.review,state.before]);
function valid(a,state){
  return measured.get(a)===state&&state.binding===binding(a,state);
}

export function takeRepair(a,action,phase,explicit){
  const state=measured.get(a);
  if(action.repair===undefined){
    if(!explicit&&(state?.locked||a.review.findings.some(x=>x.repair)))throw Error("Use a current repair token or request a separate revision.");
    return null;
  }
  const entry=state?.tokens.get(action.repair);
  if(!entry||entry.phase!==phase||!valid(a,state))throw Error("Stale or already used repair token.");
  state.tokens.delete(action.repair);
  let used=false;
  return {
    current:()=>valid(a,state),
    compare(next){
      if(used)return {accepted:false,reason:"The repair trial was already consumed."};
      used=true;
      const after=measured.get(next);
      if(!valid(a,state)||!after||!valid(next,after)||next.phase!==phase||!next.proof.valid||!next.proof.native)
        return {accepted:false,reason:"The measured repair context changed."};
      if(entry.context&&!completeScope(after.before,entry.context.dependency_ids))
        return {accepted:false,reason:"Incomplete receiver evidence."};
      if(!preservesProbe(a.vision.sourceProbe,next.vision.sourceProbe))
        return {accepted:false,reason:"The registered comparison lost coverage or regressed."};
      const prior={...a,review:{...a.review,findings:a.review.findings.map(f=>f.repair===action.repair?{...f,repair:entry.internal}:f)}};
      const {context}=entry;
      const outcome=decideRepair(prior,next,entry.internal,context?{...context,after:after.before}:{});
      if(!outcome.accepted)return outcome;
      const old=a.signals.find(s=>s.id===entry.id),fresh=next.signals.find(s=>s.id===entry.id);
      if(!old||!fresh||old.value-fresh.value<=old.tolerance||!outcome.closed)
        return {accepted:false,reason:"The change must exceed measurement noise and close the defect."};
      return outcome;
    }
  };
}
