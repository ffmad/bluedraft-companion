import fs from "node:fs";
import path from "node:path";
import {takeRepair,repairWindow} from "./repair-scope.mjs";
import {reviewRevision} from "@bluedraft/brain/continuous-correction.mjs";
import {
  STUDIO_SURFACE_CALIBRATION_RECIPE,
  STUDIO_CONSTRUCTION_CLEARANCE_RECIPE,
  CALIBRATABLE_SURFACE_MATERIAL_CLASSES,
  normalizeSurfaceMaterialClass,
  buildParameterizedSurfaceRecipe,
} from "@bluedraft/brain/correction-loop.mjs";
import {agentTools} from "./agent-tools.mjs";
import {identityFor,digest,withEvidence} from "./brain-authority.mjs";
import {measurePreview,isCurrentPreview} from "./studio-vision.mjs";
export {measurePreview};

export function adoptTrial(active,work,saved,check,move=fs.renameSync){
  move(active,saved);
  try{check();move(work,active)}
  catch(error){
    try{move(saved,active)}
    catch(failure){throw Object.assign(Error("Recovery copy retained at "+saved,{cause:failure}),{stopSession:true})}
    throw error;
  }
}

export function authorizeChanges(options,requested){
  if(requested==null)return null;
  const result={};
  for(const key of ["allowRemoval","allowMovement","allowMarkRemoval"]){
    const list=requested[key]??[];
    if(!Array.isArray(list)||list.some(id=>!options?.some(o=>o.kind===key&&o.id===id)))
      throw Error("Review the affected parts on the latest clay first.");
    result[key]=[...new Set(list)];
  }
  return result;
}

export function recordReview(job,result,outcome){
  const evidence=result.assessment?.review;
  job.audit.push({tool:"brain.correction",turn:job.turn,phase:result.summary.phase,model:result.hash,
    coverage:evidence?.coverage,controls:result.assessment?.controls,automatic:evidence?.automatic,evidence:evidence?.evidence,missing:evidence?.missing??["preview evidence"],findings:evidence?.findings??[],
    diagnosis:evidence?.diagnosis,sourceProbe:evidence?.sourceProbe,remaining:evidence?.remaining||0,outcome});
}

export function publicCorrections(job){
  if(!job.audit)return job.corrections;
  return job.audit.filter(x=>x.tool==="brain.correction").slice(-8).map(x=>({
    diagnosis:x.diagnosis,sourceProbe:x.sourceProbe,coverage:x.coverage,controls:x.controls,automatic:x.automatic,turn:x.turn,phase:x.phase,missing:x.missing,count:x.findings.length+x.remaining,
    findings:x.findings.slice(0,3).map(({metric,value,limit,target,action})=>({metric,value,limit,target:String(target).slice(0,72),action})) ,
    ...(x.outcome?{outcome:x.outcome}:{}),
  }));
}

// Build in an isolated sibling. Never run a rejected trial in the active
// workspace or stream provisional files into Creation. Preserve the path
// captured by the host compiler and all pending input and approval checks.
export async function attemptRepair(job,host,phase,previous,action){
  const a=previous?.assessment;
  // Never replace a source directory. Only build-session's ephemeral copies
  // are eligible, including drafts restored from a clay checkpoint.
  if(!/^bd-session-[a-zA-Z0-9]+$/.test(path.basename(job.work))||
      fs.realpathSync(job.work)===fs.realpathSync(job.dir))
    throw Error("A private build workspace is required.");
  const reject=reason=>({accepted:false,reason});
  if(!a||!isCurrentPreview(job,previous))return {outcome:reject("The evidence changed. Reopen this review.")};
  const target=a?.review.findings.find(x=>x.repair===action.repair&&x.repair);
  if(action.repair!==undefined&&!target)return {outcome:reject("Choose a current measured correction")};
  if(target&&action.focus!==undefined)return {outcome:reject("Preserve the comparison views")};
  const remaining=repairWindow(host.repairDeadlineMs);
  let lease,prepareMs;
  try{
    prepareMs=remaining("prepare");
    lease=takeRepair(a,action,phase,!!(job.approvedChanges||job.adjusting||job.newIteration&&job.request.changes));
  }catch(e){return {outcome:reject(e.message)}}
  const root=fs.mkdtempSync(path.join(path.dirname(job.work),".bd-repair-"));
  const work=path.join(root,"trial"),saved=path.join(root,"original");
  const trial={...job,work,correctionBaseline:a,audit:[],assets:new Set(job.assets),generatedArt:[...(job.generatedArt||[])]};
  const prepare=AbortSignal.any([host.signal,AbortSignal.timeout(prepareMs)]);
  const tools=agentTools(trial,{...host,signal:prepare,notify(){},checkpoint(){}});
  const ensure=()=>{host.signal.throwIfAborted();host.ensure()};
  let keepBackup=false;
  try{
    ensure();
    fs.cpSync(job.work,work,{recursive:true,mode:fs.constants.COPYFILE_FICLONE,filter:file=>{
      const stat=fs.lstatSync(file);
      if((stat.isFile()&&stat.nlink!==1)||(!stat.isFile()&&!stat.isDirectory()))throw Error("Non-regular candidate input");
      return true;
    }});
    prepare.throwIfAborted();
    const result=await tools.compile(action,phase);
    prepare.throwIfAborted();
    trial.controller={signal:AbortSignal.any([host.signal,AbortSignal.timeout(remaining("verify"))])};
    ensure();
    const explicit=target?null:job.approvedChanges;
    result.assessment=await measurePreview(trial,phase,result,a,explicit);
    if(!result.assessment)return {outcome:reject("No comparable evidence")};
    trial.controller.signal.throwIfAborted();
    const outcome=lease?lease.compare(result.assessment):reviewRevision(a,result.assessment,explicit);
    if(!target)outcome.revision=true;
    outcome.candidate=result.hash;
    outcome.previous=previous.hash;
    outcome.target=action.repair;
    if(!outcome.accepted)return {outcome,problem:result.assessment?.review};
    ensure();
    if(!isCurrentPreview(job,previous)||!isCurrentPreview(trial,result))
      return {outcome:reject("The trial or baseline changed during review.")};
    if(host.archive){
      outcome.backup=await host.archive(previous);
      ensure();
      if(!outcome.backup||!isCurrentPreview(job,previous))return {outcome:reject("The undo copy could not be verified.")};
    }
    remaining("swap");
    if((lease&&!lease.current())||!isCurrentPreview(job,previous)||!isCurrentPreview(trial,result))
      return {outcome:reject("The measured inputs changed before adoption.")};
    try{adoptTrial(job.work,work,saved,()=>{ensure();remaining("swap")})}
    catch(e){keepBackup=e.stopSession===true;throw e}
    job.motionIntent=trial.motionIntent;
    job.focus=trial.focus;
    job.assets=trial.assets;
    if(explicit)delete job.approvedChanges;
    job.generatedArt=trial.generatedArt;
    job.brainReceipt=trial.brainReceipt;
    job.audit.push(...trial.audit);
    return {outcome,result};
  }catch(e){
    if(keepBackup)throw Object.assign(Error("Could not restore private preview. Backup retained at "+saved),{stopSession:true});
    ensure();
    return {outcome:reject("Candidate could not be verified"),problem:tools.issues(e)};
  }finally{
    if(!keepBackup)try{fs.rmSync(root,{force:true,recursive:true,maxRetries:2})}
    catch{job.audit.push({tool:"cleanup.pending",turn:job.turn})}
  }
}

// Proposals describe a revision transition. Technical adoption is not owner
// acceptance and never promotes a learned rule. Keep the comparisons local.
function normalizeMetricCode(metric,domain){
  const m=String(metric||"").toLowerCase();
  if(m.includes("roughness"))return "visible_roughness_error";
  if(m.includes("metalness"))return "visible_metalness_error";
  if(m.includes("tip margin"))return "pose_tip_margin_deficit";
  if(m.includes("contact"))return "support_contact_gap";
  if(m.includes("overlap"))return "face_overlap_clearance";
  return domain==="surfaces"?"pbr_calibration_error":"pose_tip_margin_deficit";
}

function ledgerChecks(before,after,outcome,domain){
  const c=outcome.controls??after?.controls??{};
  const nativeOk=Boolean(before?.proof?.native&&after?.proof?.native&&before?.proof?.valid&&after?.proof?.valid);
  const geometryState=c.geometry?.state==="fail"
    ? {state:"fail",reason:c.geometry.reason||"geometry_failed"}
    : (c.geometry?.state==="pass"&&nativeOk)
      ? {state:"pass"}
      : {state:"unknown",reason:"unverified_geometry"};
  const printsOk=c.prints?.state==="pass"||c.prints?.state==="not_applicable";
  const wearOk=c.wear?.state==="pass"||c.wear?.state==="not_applicable";
  const printsState=c.prints?.state==="fail"||c.wear?.state==="fail"
    ? {state:"fail",reason:"print_or_wear_lost"}
    : (printsOk&&wearOk&&nativeOk)
      ? {state:"pass"}
      : {state:"unknown",reason:"unverified_prints_or_wear"};
  const siblingsState=c.untouched_siblings_preserved?.state
    ? c.untouched_siblings_preserved
    : {state:"unknown",reason:"unverified_siblings"};
  return {
    checks:{
      ...c,
      support_contact_preserved:c.contact||{state:"unknown",reason:"unverified_contact"},
      untouched_siblings_preserved:siblingsState,
      ...(domain==="surfaces"?{geometry_preserved:geometryState,prints_and_wear_preserved:printsState}:{}),
    },
    tradeoffs:outcome.reviewRequired?["Review placement, details and appearance"]:[],
    objective_improvements:outcome.accepted&&outcome.revision===false&&outcome.metric?[outcome.metric]:[],
    hard_regressions:outcome.accepted?[]:[outcome.reason]
  };
}

function measuredSurfaceResponse(after,workDir,targetId){
  let materialClass="";
  try{
    const bpPath=path.join(workDir,"blueprint.json");
    if(fs.lstatSync(bpPath,{throwIfNoEntry:false})?.isFile()){
      const bp=JSON.parse(fs.readFileSync(bpPath,"utf8"));
      const part=(bp.parts||[]).find(p=>p.id===targetId);
      if(part?.material_class)materialClass=normalizeSurfaceMaterialClass(part.material_class);
    }
    if(!materialClass){
      const bakePath=path.join(workDir,"bake_config.json");
      if(fs.lstatSync(bakePath,{throwIfNoEntry:false})?.isFile()){
        const cfg=JSON.parse(fs.readFileSync(bakePath,"utf8"));
        const ref=cfg.part_styles?.[targetId];
        const st=(typeof ref==="string"?cfg.styles?.[ref]:ref)||{};
        if(st.material_class)materialClass=normalizeSurfaceMaterialClass(st.material_class);
      }
    }
  }catch{/* Blueprint/bake_config missing or unreadable */}
  const vp=(after?.vision?.parts||[]).find(p=>p.id===targetId);
  let rSum=0,mSum=0,rCount=0,mCount=0;
  for(const v of vp?.views||[]){
    const c=Number(v?.count||0);
    if(c<=0)continue;
    const r=v?.material?.rough?.[1],m=v?.material?.metal?.[1];
    if(Number.isFinite(r)){rSum+=r*c;rCount+=c}
    if(Number.isFinite(m)){mSum+=m*c;mCount+=c}
  }
  const targetRoughness=rCount>0?Math.round((rSum/rCount)*1000)/1000:null;
  const measuredMetalness=mCount>0?Math.round((mSum/mCount)*1000)/1000:null;
  return {
    materialClass:CALIBRATABLE_SURFACE_MATERIAL_CLASSES.includes(materialClass)?materialClass:"",
    targetRoughness:targetRoughness!==null&&targetRoughness>=0.04&&targetRoughness<=0.95?targetRoughness:null,
    measuredMetalness,
  };
}

export function traceRepair(job,host,previous,action,outcome,current){
  // A failed trial is local diagnostic information. It is not negative
  // owner feedback and must not demote or teach a persistent recipe.
  if(!current||!outcome.accepted||outcome.closed!==true||!outcome.learnable||
     current.assessment?.review?.diagnosis?.learning_allowed!==true)return;
  const before=previous.assessment,after=current?.assessment;
  const measure=before?.review.findings.find(x=>x.repair===action.repair&&x.repair);
  const phase=previous.summary.phase;
  try{
    const owner=host.correctionOwner?.(),ledger=host.brain?.corrections;
    if(!owner||!ledger||!host.brain.partMemory?.isEnabled(owner))return;
    const identity=identityFor(owner,before.evidence);
    const domain=phase==="finish"||measure?.domain==="visual"?"surfaces":"construction";
    const targetIds=outcome.targetIds?.length?outcome.targetIds:[measure?.target||"assembly"];
    const metricCode=normalizeMetricCode(measure?.metric||outcome.metric,domain);
    const recipe=domain==="surfaces"?STUDIO_SURFACE_CALIBRATION_RECIPE:STUDIO_CONSTRUCTION_CLEARANCE_RECIPE;
    const surfaceResp=domain==="surfaces"&&after?measuredSurfaceResponse(after,job.work,targetIds[0]):{materialClass:"",targetRoughness:null,measuredMetalness:null};
    const learnedParameters=domain==="surfaces"&&surfaceResp.materialClass&&surfaceResp.targetRoughness!==null
      ? {materialClass:surfaceResp.materialClass,targetRoughness:surfaceResp.targetRoughness,measuredMetalness:surfaceResp.measuredMetalness}
      : null;
    const materialsMeasured=Boolean(before?.proof?.valid&&after?.proof?.valid&&before?.proof?.native&&after?.proof?.native&&
      after?.controls?.materials?.state==="pass");
    const printOrWearConflict=Boolean(before?.controls?.prints?.state==="fail"||before?.controls?.wear?.state==="fail"||
      after?.controls?.prints?.state==="fail"||after?.controls?.wear?.state==="fail");
    const observation={
      phase,
      metric:measure?.metric,
      metric_code:metricCode,
      value:measure?.value,
      limit:measure?.limit,
      measured_error_exceeds_limit:Boolean(measure&&Number.isFinite(measure.value)&&Number.isFinite(measure.limit)&&measure.value>measure.limit),
      ...(domain==="surfaces"
        ? {
            ...(surfaceResp.materialClass?{material_class:surfaceResp.materialClass}:{}),
            visible_part_measured:materialsMeasured,
            locked_finish:Boolean(job.request?.keepFinish),
            optical_or_emissive:false,
            print_or_wear_conflict:printOrWearConflict,
            unregistered_surface_evidence:!materialsMeasured,
          }
        : {
            geometry_verified:Boolean(before?.proof?.native&&after?.proof?.native&&before?.proof?.valid&&after?.proof?.valid),
            locked_shape:Boolean(job.request?.keepShape),
            exact_replica_measured_face:Boolean(job.exact),
            enclosed_mating_interference:false,
          }),
      before:before.evidence,
      after:after?.evidence??null,
    };
    const from={source:before.proof.source,model:before.hash},to=after?{source:after.proof.source,model:after.hash}:null;
    const reversible=!!(to&&outcome.backup);
    const patchAfter={
      ...recipe.patch_template.after,
      ...(learnedParameters?{material_class:learnedParameters.materialClass,target_roughness:learnedParameters.targetRoughness}:{}),
    };
    const transition={
      kind:measure?recipe.recipe_id:"studio_revision",
      reversible,
      before:from,
      after:to,
      operations:targetIds.map(tid=>({
        target_id:tid,
        section:recipe.patch_template.section,
        before:from,
        after:patchAfter,
        epistemic_class:recipe.patch_template.epistemic_class,
      })),
      ...(reversible?{reverse:{operations:[{kind:"restore_editable_sources",snapshot:outcome.backup,from:to,to:from}]}}:{})
    };
    const checks=ledgerChecks(before,after,outcome,domain);
    const {proposal}=withEvidence(observation,checks,()=>ledger.propose({
      identity,sourceDigest:before.proof.source,baseHash:before.hash,domain,targetIds,
      observation,patch:transition,authority:"advisory",trustedProducer:true,
      ruleId:measure?recipe.recipe_id:null,ruleVersion:measure?recipe.version:null,
      withMemory:false,userPolicy:{autoApplyObjective:false},
      evidenceLineage:[before.evidence,...(after?[after.evidence]:[])],
      explanation:measure?.action||outcome.reason
    }));
    if(!proposal)return;
    const serverVerified=Boolean(
      measure&&
      outcome.closed===true&&outcome.learnable===true&&
      after?.review?.diagnosis?.learning_allowed===true&&
      outcome.accepted===true&&
      outcome.revision===false&&
      outcome.metric&&
      before?.proof?.valid===true&&
      before?.proof?.native===true&&
      after?.proof?.valid===true&&
      after?.proof?.native===true&&
      before.hash&&after.hash&&before.hash!==after.hash&&
      before.proof.source&&after.proof.source&&before.proof.source!==after.proof.source&&
      proposal.checks?.protected_constraints_ok===true&&
      proposal.checks?.oracle_used===true&&
      checks.checks?.untouched_siblings_preserved?.state==="pass"
    );
    const item={
      proposalId:proposal.proposal_id,
      phase,
      domain,
      ruleId:measure?recipe.recipe_id:null,
      targetIds,
      expectedScope:identity.workspace,
      expectedOwnerKey:identity.ownerKey,
      expectedRevision:before.evidence,
      expectedBaseHash:before.hash,
      beforeSource:before.proof.source,
      afterSource:after?.proof?.source||null,
      outputHash:after?.hash||before.hash,
      assetId:identity.assetId,
      serverVerified,
      learnedParameters,
      observation,
      serverChecks:checks,
      measuredEffects:{
        metric:outcome.metric,
        metricCode,
        before:outcome.before,
        after:outcome.after,
        ...(learnedParameters?{material_class:learnedParameters.materialClass,target_roughness:learnedParameters.targetRoughness}:{}),
        improved:Boolean(serverVerified&&outcome.metric&&outcome.accepted),
        reason:outcome.reason,
      },
    };
    const decision=outcome.accepted?"applied":"rejected";
    // Technical adoption is NEVER owner consent; keep it strictly this_time_only!
    const verified=!outcome.accepted||proposal.checks?.protected_constraints_ok;
    if(verified){
      ledger.decide({...item,decision,consent:false,memoryScope:"this_time_only",idempotencyKey:digest([item.proposalId,decision])});
    }
    if(verified&&outcome.accepted)(job.pendingOutcomes??=[]).push(item);
    job.audit.push({tool:"brain.outcome",proposalId:item.proposalId,turn:job.turn,phase,decision:verified?decision:'pending_review',serverVerified});
  }catch{job.audit.push({tool:"brain.outcome.unavailable",turn:job.turn,phase})}
}

export function resolveOutcomes(job,brain,ownerFor,decision,phase,reason,opts={}){
  const allowMemory=decision==="accepted"&&opts?.consent===true&&["project","personal"].includes(opts?.memoryScope);
  const summary={settled:[],promoted:[],skipped:[],errors:[]};
  for(const item of job.pendingOutcomes??[]){
    if(item.phase!==phase)continue;
    if(opts?.proposalId&&item.proposalId!==opts.proposalId)continue;
    if(item.settled&&!(allowMemory&&item.settled==="accepted"&&!item.promotedMemory)){
      summary.skipped.push({proposalId:item.proposalId,reason:"already_settled"});
      continue;
    }
    try{
      const owner=ownerFor?.(job.parent||job.id);
      if(!owner){
        summary.skipped.push({proposalId:item.proposalId,reason:"missing_owner"});
        continue;
      }
      if(!brain?.corrections){
        summary.skipped.push({proposalId:item.proposalId,reason:"missing_brain_ledger"});
        continue;
      }
      if(!brain?.partMemory?.isEnabled(owner)){
        summary.skipped.push({proposalId:item.proposalId,reason:"learning_paused"});
        continue;
      }
      const id=identityFor(owner,item.expectedRevision);
      if(id.ownerKey!==item.expectedOwnerKey||id.assetId!==item.assetId){
        summary.skipped.push({proposalId:item.proposalId,reason:"owner_identity_mismatch"});
        continue;
      }
      const finalHash=phase==="clay"?job.reviewHash:job.finishEvidence?.hash;
      if(item.outputHash!==finalHash){
        summary.skipped.push({proposalId:item.proposalId,reason:"output_hash_mismatch"});
        continue; // no transitive approval
      }
      // Only server-verified before/after pairs with measured improvement can promote!
      const promote=Boolean(allowMemory&&item.serverVerified===true&&item.measuredEffects?.improved===true);
      if(allowMemory&&!promote){
        summary.skipped.push({proposalId:item.proposalId,reason:"unverified_or_non_improving"});
        continue;
      }
      const memoryScope=promote?opts.memoryScope:"this_time_only";
      let learnedRecipeSpec=opts.learnedRecipeSpec||null;
      if(promote&&!learnedRecipeSpec&&item.domain==="surfaces"&&item.learnedParameters?.materialClass&&
         Number.isFinite(Number(item.learnedParameters?.targetRoughness))){
        learnedRecipeSpec=buildParameterizedSurfaceRecipe({
          materialClass:item.learnedParameters.materialClass,
          targetRoughness:Number(item.learnedParameters.targetRoughness),
          tier:memoryScope,
        });
      }
      const committed=brain.corrections.decide({...item,decision,consent:promote,memoryScope,
        ...(promote&&learnedRecipeSpec?{learnedRecipeSpec}:{}),
        idempotencyKey:digest([item.proposalId,decision,memoryScope]),
        measuredEffects:{...item.measuredEffects,reason}});
      item.settled=decision;
      summary.settled.push({proposalId:item.proposalId,decision,outcomeId:committed?.outcome_id||null});
      if(promote){
        item.promotedMemory=memoryScope;
        summary.promoted.push({
          proposalId:item.proposalId,
          memoryScope,
          outcomeId:committed?.outcome_id||null,
          learnedRecipe:committed?.learnedRecipe||null,
        });
      }
    }catch(err){
      summary.errors.push({proposalId:item.proposalId,message:String(err?.message||err),code:err?.code||null});
      job.audit.push({tool:"brain.outcome.unavailable",turn:job.turn,phase});
    }
  }
  return summary;
}

