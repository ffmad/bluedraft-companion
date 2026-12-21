import {randomUUID} from "node:crypto";
import {projectSnapshot,digest} from "./brain-authority.mjs";
import {diagnoseFit} from "./diagnosis.mjs";
import {runFit} from "./physical-fit.mjs";
import {standards,predict,swingSeries} from "../packages/simulation/response.ts";

function check(ok,message){if(!ok)throw Object.assign(Error(message),{status:409})}
const listOf=o=>Array.isArray(o)?o:o.profiles;
const same=(a,b)=>digest(a)===digest(b);
const assertKeys=(o,keys)=>check(o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).every(k=>keys.includes(k)),"Only observations and choices can be submitted.");
const clean=s=>typeof s==="string"&&s.length>0&&s.length<200;
const allowed=["projectId","id","domain","features","training","holdout","noise","ticket","scope","consent","withMemory","bundle","trustedKey","input","x"];
function profileQuery(memory,identity,domain,features,withMemory=true){
  check(Object.hasOwn(standards,domain),"Unknown response.");
  const q=memory.recall({identity,domain,features,withMemory,limit:8,requireDiagnosis:true});
  return {domain,features,standard:standards[domain],...q};
}
function isCompatible(domain,a,b){
  const key={swing:"mount",strap:"construction",surface:"material",slide:"contact"}[domain];
  return a[key]===b[key]&&Object.keys(a).every(k=>k===key||Math.max(a[k]/b[k],b[k]/a[k])<=16);
}

// Only user-observed traces enter this endpoint. Scores, scope, asset identity,
// model parameters and learning evidence are constructed here. Never retain media.
export function physicalLab({brain,ownerFor,find}){
  const pending=new Map();
  let busy=0;
  function context(projectId){
    check(clean(projectId),"Choose a saved model.");
    const owner=ownerFor(projectId);
    check(owner?.assetId&&owner.spaceProject,"A local project is required.");
    const identity={workspace:owner.scope,projectId:owner.spaceProject,assetId:owner.assetId,
      edition:owner.edition||"default",branch:owner.branch||"main"};
    const generation=owner.generation;
    return {identity,generation,enabled:brain.partMemory.isEnabled(owner)};
  }
  function snapshot(projectId){
    const ctx=context(projectId);
    check(ctx.enabled,"Learning is paused.");
    const snap=projectSnapshot(find(projectId));
    check(snap.glb.toString("ascii",0,4)==="glTF"&&snap.glb.length>=20&&snap.glb.readUInt32LE(4)===2&&snap.glb.readUInt32LE(8)===snap.glb.length,"A current GLB is required.");
    return {...ctx,revision:snap.revision,baseHash:snap.hash};
  }
  function fresh(p){
    const now=snapshot(p.projectId);
    check(same(now,p.stamp),"This model or its learning permissions changed. Measure again.");
    return now;
  }
  function ticket(data){
    const token=randomUUID();
    for(const [id,s] of pending)if(s.until<=Date.now())pending.delete(id);
    while(pending.size>=48)pending.delete(pending.keys().next().value);
    pending.set(token,{...data,until:Date.now()+600000});
    return token;
  }
  return async function act(action,b){
    assertKeys(b,allowed);
    const {projectId,domain,features,id}=b;
    const {identity,enabled}=context(projectId);
    const memory=brain.physical;
    const profiles=()=>listOf(memory.list({identity,includeInactive:true}));
    const locate=id=>profiles().find(p=>p.id===id);
    const confirm=()=>check(b.consent===true,"Explicit approval is required.");
    if(action==="list")return {enabled,profiles:profiles(),publicDistributionEnabled:false};
    if(action==="forget"||action==="revoke"){
      confirm();
      const record=locate(id);
      check(record&&((action==="revoke")===(record.tier==="community")),"Choose a visible profile and its removal action.");
      return memory[action]({identity,id});
    }
    check(enabled,"Learning is paused.");
    if(action==="consolidate"){
      confirm();
      // One bounded, consented job. Check both owner and pause state again after yielding.
      await new Promise(resolve=>setImmediate(resolve));
      const c=context(projectId);
      check(c.enabled&&same(c.identity,identity),"Access changed.");
      return memory.consolidate({identity,optIn:true,budget:8,requireDiagnosis:true});
    }
    if(action==="public-key")return memory.publicKey();
    if(action==="export"){
      confirm();
      return memory.exportBundle({identity,id,consent:true,expiresAt:Date.now()+30*86400000,minOrigins:2});
    }
    if(action==="import"){
      confirm();
      return memory.importBundle({identity,bundle:b.bundle,trustedKey:b.trustedKey,consent:true,minOrigins:2});
    }
    if(action==="promote"||action==="dismiss"||action==="undo-dismissal"){
      confirm();
      check(locate(id),"Profile unavailable.");
      return action==="undo-dismissal"?memory.undo({identity,id,target:"dismissal"}):memory[action]({identity,id,requireDiagnosis:true});
    }
    if(["teach","feedback","verify-shadow"].includes(action)){
      confirm();
      const p=pending.get(b.ticket);
      check(p&&p.projectId===projectId&&p.action===action&&p.until>Date.now(),"Measure again to refresh this comparison.");
      pending.delete(b.ticket);
      fresh(p);
      const {domain,features,proof,params}=p;
      const binding={diagnosis:p.diagnosis,requireDiagnosis:true};
      check(p.diagnosis.revision===p.stamp.revision&&p.diagnosis.subject_id===identity.assetId,
        "Measure the current model again.");
      if(action==="teach"){
        check(p.ok&&["project","personal"].includes(b.scope),"Check did not establish a reusable improvement.");
        return memory.teach({identity,domain,features,params,proof,...binding,scope:b.scope,consent:true});
      }
      const match=action==="verify-shadow"?locate(p.id):profileQuery(memory,identity,domain,features).matched.find(m=>m.id===p.id);
      check(match&&same(match.params,p.recordParams)&&
        (action==="feedback"||match.status==="shadow"&&p.ok),"Profile changed or check inconclusive.");
      return memory[action==="feedback"?"feedback":"verifyShadow"]({identity,id:p.id,proof,...binding});
    }
    const query=profileQuery(memory,identity,domain,features,b.withMemory!==false);
    const match=id?query.matched.find(p=>p.id===id):query.matched[0];
    if(action==="forecast"){
      check(!id||match,"This profile cannot be used on this model.");
      const params={...query.standard,...match?.params};
      const input=b.input,x=b.x;
      if(x!==undefined){
        check(domain!=="strap"&&Number.isFinite(input)&&input>0&&input<10000&&Array.isArray(x)&&x.length<=4000&&x.every(t=>Number.isFinite(t)&&t>=0&&t<=120),"Invalid forecast grid.");
        query.values=predict(domain,params,input,x);
        if(domain==="swing")query.angles=swingSeries(input,x,params,features.lengthMm);
      }
      return {...query,params,profileId:match?.id??null};
    }
    check(action==="study","Unknown observation action.");
    const stamp=snapshot(projectId);
    const record=id?(match||locate(id)):null;
    if(id)check(record&&record.domain===domain&&(match||record.status==="shadow"&&isCompatible(domain,features,record.features)),"Select a matching active or shadow profile.");
    check(busy<2,"A measurement is running. Try again shortly.");
    busy++;
    let result;
    try{
      result=await runFit({domain,features,training:b.training,holdout:b.holdout,noise:b.noise,
        params:record?{...query.standard,...record.params}:undefined});
    } finally {busy--}
    const {fingerprints,sourceHash,holdoutHash,...summary}=result;
    const {baseline,candidate,noise,ok}=summary;
    const {baseHash}=fresh({projectId,stamp});
    // Record harmful timing even when damping alone improved the envelope.
    const phase=summary.timing?.errors[2];
    const worse=phase && phase.candidate>phase.baseline+noise;
    const proof={recordings:fingerprints,sourceHash,holdoutHash,baseHash,baseline:worse?phase.baseline:baseline,
      candidate:worse?phase.candidate:candidate,noise,verified:true};
    const measured=diagnoseFit(domain,stamp,result);
    const saveAction=!record?"teach":match?"feedback":"verify-shadow";
    return {...summary,diagnosis:measured.summary,domain,features,saveAction,standard:query.standard,
      evidence:"Local observations · independent check recording",
      ticket:((ok&&measured.summary.learning_allowed)||saveAction==="feedback"&&(worse||candidate+noise>=baseline))?ticket({stamp,projectId,id,recordParams:record?.params,
        action:saveAction,diagnosis:measured.diagnosis,domain,features,proof,params:summary.params,ok}):null};
  };
}
