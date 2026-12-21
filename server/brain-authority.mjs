import {createHash,randomBytes,createHmac} from "node:crypto";
import fs from "node:fs";
import {
  normalizeScopeIdentity,
  planIdleResearchJob,
  runBoundedResearchSandbox,
  evaluateRecipeApplicability,
  normalizeSurfaceMaterialClass,
  buildParameterizedSurfaceRecipe,
  FREE_PLANAR_SUPPORT_MOTION_RECIPE,
  STUDIO_SURFACE_CALIBRATION_RECIPE,
  STUDIO_CONSTRUCTION_CLEARANCE_RECIPE,
  KNOWN_DECLARATIVE_RECIPES,
} from "@bluedraft/brain/correction-loop.mjs";
import {buildComponentRelationshipPlan} from "@bluedraft/brain/component-plan.mjs";
import {lookFile} from "@bluedraft/brain/shaders.mjs";
import {primaryBuildAsset} from "../src/utils/creation.ts";
import {localFile} from "./agent-source.mjs";

export const digest=data=>createHash("sha256").update(Buffer.isBuffer(data)?data:JSON.stringify(data)).digest("hex");
const requireState=(ok,msg)=>{if(!ok)throw Object.assign(Error(msg),{status:409})};
const readJson=(dir,rel)=>{
  try{
    const file=localFile(dir,rel);
    if(!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile())return null;
    return JSON.parse(fs.readFileSync(file,"utf8"));
  }catch{return null}
};
export const identityFor=(owner,revision)=>normalizeScopeIdentity({
  workspace:owner.scope,spaceProject:owner.spaceProject,assetId:owner.assetId,
  branch:owner.branch,edition:owner.edition,contentRevision:revision
},{requireRevision:true});
export function projectSnapshot(p){
  const asset=primaryBuildAsset(p);
  requireState(asset?.name&&!p.archived&&!p.pipeline?.active,"Finish the build before reviewing changes.");
  const model=localFile(p.dir,asset.name),bp=localFile(p.dir,"blueprint.json");
  requireState(fs.existsSync(model),"Primary 3D model file is missing from this project.");
  requireState(fs.existsSync(bp),"Blueprint data is not attached to this standalone 3D model.");
  requireState(fs.statSync(model).size<=256*1024*1024&&fs.statSync(bp).size<32*1024*1024,"This model exceeds the local review limit.");
  const bytes=fs.readFileSync(bp),glb=fs.readFileSync(model),hash=digest(glb),blueprintHash=digest(bytes);
  return {blueprint:JSON.parse(bytes),glb,hash,blueprintHash,revision:digest([p.id,asset.name,hash,blueprintHash])};
}

// Only verified host observations have an entry in this map. JSON from the
// browser, the model or an imported project cannot carry this capability.
const receipts=new WeakMap();
export function withEvidence(observation,checks,fn){
  receipts.set(observation,checks);
  try{return fn()}finally{receipts.delete(observation)}
}
const cleanChecks=p=>({
  checks:Object.fromEntries(["support_contact_preserved","untouched_siblings_preserved","collision_clearance_ok"]
    .map(k=>[k,p.checks[k]])),
  ...(Number.isFinite(p.checks.collision_clearance_mm)?{collision_clearance_mm:p.checks.collision_clearance_mm}:{}),
  objective_improvements:p.checks.objective_improvements
});

function blueprintPlan(snapshot,bakeConfig={}){
  const parts=Array.isArray(snapshot.blueprint?.parts)?snapshot.blueprint.parts:[];
  const coreParts=parts.map((part,i)=>{
    const id=String(part.id||`part_${i+1}`);
    const ref=bakeConfig.part_styles?.[id];
    const style=(typeof ref==="string"?bakeConfig.styles?.[ref]:ref)||{};
    return {
      id,
      part_id:id,
      role:part.role||"structure",
      size_mm:Array.isArray(part.size)?part.size:[100,100,100],
      pos_mm:Array.isArray(part.pos)?part.pos:[0,50,0],
      surfaces:{
        finish_class:style.material_class||part.material_class||"polymer",
        roughness:Number.isFinite(Number(style.roughness))?Number(style.roughness):0.5,
        metalness:Number.isFinite(Number(style.metallic))?Number(style.metallic):0,
        preserve_print:Boolean(part.preserve_print||style.base_color_map||bakeConfig.decals?.some(d=>d.target_part===id)),
        preserve_wear:Boolean(part.preserve_wear),
      },
    };
  });
  return buildComponentRelationshipPlan({
    modality:"studio",
    sourceDigest:snapshot.hash,
    coreParts,
    subjectBboxPx:[0,0,100,100],
  });
}

function normalizeMetricCode(metric,domain){
  const m=String(metric||"").toLowerCase();
  if(m.includes("roughness"))return "visible_roughness_error";
  if(m.includes("metalness"))return "visible_metalness_error";
  if(m.includes("tip margin"))return "pose_tip_margin_deficit";
  if(m.includes("contact"))return "support_contact_gap";
  if(m.includes("overlap"))return "face_overlap_clearance";
  return domain==="surfaces"?"pbr_calibration_error":"pose_tip_margin_deficit";
}

function rejectClientAssertions(body){
  const r=body?.repair;
  requireState(
    !body?.checks&&
    !body?.measuredEffects&&
    r?.measuredError===undefined&&
    r?.candidateError===undefined&&
    r?.candidateMarginMm===undefined&&
    r?.beforeMarginMm===undefined&&
    r?.printOrWearLost===undefined&&
    r?.unrelatedPartsChanged===undefined&&
    r?.lockedFinish===undefined&&
    r?.lockedShape===undefined,
    "Client-supplied measurements or check assertions are never accepted.",
  );
}

function deriveStudioRecallObservation({project,snapshot,record,domain,targetIds}){
  const evidence=domain==="surfaces"?record.finishEvidence:record.clayEvidence;
  requireState(evidence?.proof?.native===true&&evidence?.proof?.valid===true,
    "Complete verified native Studio evidence is required before recalling surface or construction rules.");
  const expectedDomain=domain==="surfaces"?"visual":"physical";
  const findings=(evidence.review?.findings||[]).filter(f=>f.domain===expectedDomain&&Number.isFinite(f.value)&&Number.isFinite(f.limit)&&f.value>f.limit);
  const selectedTarget=Array.isArray(targetIds)&&targetIds.length?String(targetIds[0]):null;
  const finding=selectedTarget
    ? findings.find(f=>f.target===selectedTarget||f.owner===selectedTarget)||null
    : findings[0]||null;
  if(!finding)return null;

  const targetId=selectedTarget||finding.target;
  const bakeConfig=readJson(project.dir,"bake_config.json")||{};
  const look=readJson(project.dir,lookFile);
  const intent=readJson(project.dir,"reference-intent.json");
  const plan=blueprintPlan(snapshot,bakeConfig);
  const entity=plan.entities.find(e=>e.id===targetId||e.part_id===targetId);
  requireState(entity,"Measured finding target could not be bound in the current blueprint.");
  const c=evidence.controls||{};
  const printsOk=c.prints?.state==="pass"||c.prints?.state==="not_applicable";
  const wearOk=c.wear?.state==="pass"||c.wear?.state==="not_applicable";
  const styleRef=bakeConfig.part_styles?.[targetId];
  const style=(typeof styleRef==="string"?bakeConfig.styles?.[styleRef]:styleRef)||{};
  const part=(snapshot.blueprint?.parts||[]).find(p=>p.id===targetId)||{};
  const matClass=String(style.material_class||part.material_class||"");
  const normMatClass=normalizeSurfaceMaterialClass(matClass);
  const opticalOrEmissive=/emissive|glass|optical|transparent/i.test(matClass)||Number(style.emissive_strength||0)>0;
  const metricCode=normalizeMetricCode(finding.metric,domain);
  const observation={
    phase:domain==="surfaces"?"finish":"clay",
    metric:finding.metric,
    metric_code:metricCode,
    value:finding.value,
    limit:finding.limit,
    measured_error_exceeds_limit:true,
    ...(domain==="surfaces"
      ? {
          ...(normMatClass?{material_class:normMatClass}:{}),
          visible_part_measured:Boolean(evidence.proof.valid&&evidence.proof.native&&c.materials?.state!=="unknown"),
          locked_finish:Boolean(look?.locked===true||bakeConfig.locked_finish===true),
          optical_or_emissive:opticalOrEmissive,
          print_or_wear_conflict:Boolean(c.prints?.state==="fail"||c.wear?.state==="fail"),
          unregistered_surface_evidence:Boolean(!evidence.proof.valid||c.materials?.state==="unknown"),
          current_state:{[entity.id]:entity.surfaces},
        }
      : {
          geometry_verified:Boolean(evidence.proof.valid&&evidence.proof.native),
          locked_shape:false,
          exact_replica_measured_face:Boolean(intent?.objective==="exact_replica"),
          enclosed_mating_interference:false,
          current_state:{[entity.id]:entity.construction},
        }),
    evidence:evidence.evidence,
  };
  const oracleChecks=domain==="surfaces"
    ? {
        checks:{
          geometry_preserved:c.geometry?.state==="pass"?{state:"pass"}:c.geometry?.state==="fail"?{state:"fail"}:{state:"unknown"},
          prints_and_wear_preserved:c.prints?.state==="fail"||c.wear?.state==="fail"
            ? {state:"fail",reason:"print_or_wear_lost"}
            : (printsOk&&wearOk?{state:"pass"}:{state:"unknown",reason:"unverified_prints_or_wear"}),
          untouched_siblings_preserved:{state:"unknown",reason:"recall_preview_before_candidate_build"},
        },
        objective_improvements:[],
      }
    : {
        checks:{
          support_contact_preserved:c.contact||{state:"unknown"},
          collision_clearance_ok:c.collision_clearance_ok||{state:"unknown"},
          untouched_siblings_preserved:{state:"unknown",reason:"recall_preview_before_candidate_build"},
        },
        objective_improvements:[],
      };
  return {plan,targetIds:[entity.id],observation,oracleChecks,evidence};
}

function syntheticFixturesForRule(rule){
  if(rule.recipe_id===FREE_PLANAR_SUPPORT_MOTION_RECIPE.recipe_id){
    const base={...rule.failure_examples[1].observation};
    const checks={support_contact_preserved:{state:"pass"},untouched_siblings_preserved:{state:"pass"},collision_clearance_ok:{state:"pass"}};
    const positives=[
      {observation:{...base,support_kind:"floor",has_carried_load:false,clearance_margin_band:"wide"},checks},
      {observation:{...base,support_kind:"elevated_surface",has_carried_load:true,clearance_margin_band:"tight"},checks},
    ];
    const unseen={
      observation:{...base,support_kind:"rotated_platform",has_carried_load:true,adjacent_obstacle_present:true,clearance_margin_band:"nominal"},
      checks,
    };
    return {
      syntheticFixtures:{
        positives,
        unseen,
        fail:{observation:{...base,support_kind:"obstructed_floor"},checks:{...checks,collision_clearance_ok:{state:"fail",reason:"clearance_-4.5mm"}}},
        exclusion:{observation:rule.failure_examples[0].observation},
      },
      unseenFixture:unseen,
    };
  }
  if(rule.recipe_id===STUDIO_SURFACE_CALIBRATION_RECIPE.recipe_id){
    const base={...rule.failure_examples[1].observation};
    const matClass=rule.parameters?.material_class||base.material_class||"matte_polymer";
    const checks={geometry_preserved:{state:"pass"},prints_and_wear_preserved:{state:"pass"},untouched_siblings_preserved:{state:"pass"}};
    const positives=[
      {observation:{...base,material_class:matClass,metric_code:"visible_roughness_error",surface_class:"matte_polymer",has_print_or_wear:false},checks},
      {observation:{...base,material_class:matClass,metric_code:"visible_metalness_error",surface_class:"brushed_metal",has_print_or_wear:true},checks},
    ];
    const unseen={
      observation:{...base,material_class:matClass,metric_code:"pbr_calibration_error",surface_class:"satin_ceramic",has_print_or_wear:true},
      checks,
    };
    return {
      syntheticFixtures:{
        positives,
        unseen,
        fail:{observation:{...base,material_class:matClass,surface_class:"printed_panel"},checks:{...checks,prints_and_wear_preserved:{state:"fail",reason:"print_or_wear_lost"}}},
        exclusion:{observation:{...rule.failure_examples[0].observation,material_class:matClass}},
      },
      unseenFixture:unseen,
    };
  }
  const base={...rule.failure_examples[1].observation};
  const checks={support_contact_preserved:{state:"pass"},collision_clearance_ok:{state:"pass"},untouched_siblings_preserved:{state:"pass"}};
  const positives=[
    {observation:{...base,metric_code:"pose_tip_margin_deficit",joint_kind:"hinge"},checks},
    {observation:{...base,metric_code:"support_contact_gap",joint_kind:"slide"},checks},
  ];
  const unseen={
    observation:{...base,metric_code:"face_overlap_clearance",joint_kind:"pivot"},
    checks,
  };
  return {
    syntheticFixtures:{
      positives,
      unseen,
      fail:{observation:{...base,joint_kind:"cantilever"},checks:{...checks,support_contact_preserved:{state:"fail",reason:"contact_footprint_lost"}}},
      exclusion:{observation:rule.failure_examples[0].observation},
    },
    unseenFixture:unseen,
  };
}

export function correctionAuthority({brain,find,ownerFor,studioRecordFor=null}){
  const active=new Map(),salt=randomBytes(32);
  const ledger=brain?.corrections;
  for(const domain of ["behavior","construction","surfaces","scene"]){
    ledger?.registerOracle?.(domain,({observation,patch})=>{
      const receipt=receipts.get(observation);
      if(!receipt)return null;
      if(domain==="behavior"&&patch.operations?.some(op=>op.section!=="permitted_movement"||
         op.after?.mode!=="free_planar"||op.after?.preserve_contacts!==true||op.after?.avoid_collisions!==true))
        return {hard_regressions:["Different motion from the verified preview"]};
      if(domain==="surfaces"&&patch.operations?.some(op=>op.section!=="surfaces"||
         op.after?.preserve_print!==true||op.after?.preserve_wear!==true))
        return {hard_regressions:["Surface patch does not preserve prints and wear"]};
      if(domain==="construction"&&patch.operations?.some(op=>op.section!=="construction"||
         op.after?.preserve_contacts!==true))
        return {hard_regressions:["Construction patch does not preserve contacts"]};
      return receipt;
    });
  }
  function context(id,requireEnabled=true){
    const owner=ownerFor(id),p=find(id);
    requireState(ledger&&owner&&p,"Select a model in a private project.");
    requireState(!requireEnabled||brain.partMemory?.isEnabled(owner),"Learning is paused for this project.");
    const snapshot=projectSnapshot(p);
    return {project:p,...snapshot,epoch:digest(owner),identity:identityFor(owner,snapshot.revision)};
  }
  function currentStudioRecord(ctx){
    let record=null;
    try{record=studioRecordFor?.(ctx.project.id)||null}catch{record=null}
    requireState(record&&record.model===ctx.hash&&record.blueprintHash===ctx.blueprintHash,
      "Verified server-created Studio build evidence is required for this model.");
    return record;
  }
  function findVerifiedOutcome(record,ctx,domain,proposalId=null){
    const list=Array.isArray(record.pendingOutcomes)?record.pendingOutcomes:[];
    const matches=list.filter(item=>{
      if(domain&&item.domain!==domain)return false;
      if(proposalId&&item.proposalId!==proposalId)return false;
      const finalHash=item.phase==="clay"?record.clayEvidence?.hash:record.finishEvidence?.hash;
      return item.outputHash===finalHash&&item.expectedOwnerKey===ctx.identity.ownerKey&&item.assetId===ctx.identity.assetId;
    });
    return proposalId?(matches[0]||null):matches;
  }
  async function measure(body){
    const {projectId,targetIds,movement}=body;
    const ctx=context(projectId);
    const {verifyMovement}=await import("./movement-verify.mjs");
    const proof=await verifyMovement({...ctx,movement,targetIds});
    const current=context(projectId);
    requireState(ctx.epoch===current.epoch&&digest(ctx.identity)===digest(current.identity)&&proof.sourceDigest===ctx.hash,
      "The design changed during verification.");
    return {proof,identity:ctx.identity,epoch:ctx.epoch};
  }
  async function propose(body){
    rejectClientAssertions(body);
    const domain=body.domain||"behavior";
    if(domain==="surfaces"||domain==="construction"){
      const ctx=context(body.projectId);
      const record=currentStudioRecord(ctx);
      if(body.recallOnly===true){
        const derived=deriveStudioRecallObservation({project:ctx.project,snapshot:ctx,record,domain,targetIds:body.targetIds});
        if(!derived){
          return {withoutMemory:{proposed:false},withMemory:{proposed:false,reason:"no_verified_finding"},memoryChangedOutcome:false,memoryAttributed:false};
        }
        const payload={
          identity:ctx.identity,
          observation:derived.observation,
          plan:derived.plan,
          unchangedPlan:derived.plan,
          domain,
          targetIds:derived.targetIds,
          sourceDigest:ctx.hash,
          baseHash:derived.evidence.evidence,
          authority:"advisory",
          includeCore:false,
          trustedProducer:true,
          userPolicy:{autoApplyObjective:false},
        };
        return withEvidence(derived.observation,derived.oracleChecks,()=>ledger.compareWithAndWithoutMemory(payload));
      }
      // Non-motion proposals cannot be invented from HTTP calls; return only actual server-created
      // Studio before/after improvements bound to this current immutable history record.
      const pending=findVerifiedOutcome(record,ctx,domain,body.proposalId||null);
      const items=Array.isArray(pending)?pending:pending?[pending]:[];
      const verifiedItems=items.filter(item=>item.serverVerified===true&&item.measuredEffects?.improved===true);
      requireState(verifiedItems.length>0,"No verified server-measured Studio improvement is available on this revision.");
      const storedList=ledger.history({identity:ctx.identity,limit:200}).proposals;
      const matched=verifiedItems.map(item=>({
        item,
        proposal:storedList.find(p=>p.proposal_id===item.proposalId&&p.domain===domain&&p.base_hash===item.expectedBaseHash)||null,
      })).filter(x=>x.proposal&&x.proposal.checks?.protected_constraints_ok===true&&x.proposal.checks?.oracle_used===true);
      requireState(matched.length>0,"No verified Studio proposal passed all protected checks.");
      const best=matched.at(-1);
      return {
        withoutMemory:{proposed:false},
        withMemory:{proposed:true,proposal:best.proposal,serverVerified:true,measuredEffects:best.item.measuredEffects},
        memoryChangedOutcome:false,
        memoryAttributed:false,
        candidates:matched.map(m=>({proposalId:m.proposal.proposal_id,metric:m.item.measuredEffects.metric,before:m.item.measuredEffects.before,after:m.item.measuredEffects.after})),
      };
    }
    const {proof,identity,epoch}=await measure(body);
    const targetIds=body.targetIds,plan=proof.plan;
    const payload={identity,observation:proof.observation,plan,unchangedPlan:plan,domain:"behavior",targetIds,
      sourceDigest:proof.sourceDigest,baseHash:proof.baseHash,authority:"physical_truth",includeCore:true,
      trustedProducer:true,userPolicy:{autoApplyObjective:false}};
    const result=withEvidence(proof.observation,cleanChecks(proof),()=>ledger.compareWithAndWithoutMemory(payload));
    const prop=result.withMemory?.proposal;
    if(prop){
      requireState(prop.checks?.protected_constraints_ok&&prop.patch?.operations?.length===1&&
        prop.patch.operations[0].target_id===targetIds[0]&&prop.patch.operations[0].after?.mode==="free_planar",
        "This motion could not be verified. Keep the current guide.");
      if(active.size>=128)active.delete(active.keys().next().value);
      active.set(prop.proposal_id,{domain:"behavior",identity,epoch,projectId:body.projectId,targets:digest(targetIds),base:proof.baseHash,expires:Date.now()+30*60*1000});
    }
    return result;
  }
  async function decide(body){
    rejectClientAssertions(body);
    const {projectId,proposalId,decision}=body;
    const accepting=decision==="accepted";
    requireState(["accepted","undone","rejected","forgotten","dismissed"].includes(decision),"Unsupported correction decision.");
    const ctx=context(projectId,accepting);
    const {identity,epoch}=ctx;
    const entry=active.get(proposalId);
    const stored=ledger.history({identity,limit:200}).proposals.find(p=>p.proposal_id===proposalId);
    requireState(stored&&["behavior","surfaces","construction"].includes(stored.domain)&&stored.owner_key===identity.ownerKey&&stored.asset_id===identity.assetId,
      "Reopen this model’s correction proposal.");
    const memoryScope=accepting?(body.memoryScope??"this_time_only"):"this_time_only";
    requireState(["project","personal","this_time_only"].includes(memoryScope)&&
      (memoryScope==="this_time_only"||body.consent===true),"Choose where to remember this change.");
    let measured;
    if(accepting){
      if(stored.domain==="behavior"){
        requireState(entry?.projectId===projectId&&entry.epoch===epoch&&entry.expires>Date.now()&&entry.targets===digest(body.targetIds)&&
          digest(entry.identity)===digest(identity)&&stored.parent_revision===identity.contentRevision,
          "Review the current preview before accepting it.");
        const result=await measure(body);
        measured=result.proof;
        requireState(active.get(proposalId)===entry&&entry.epoch===result.epoch&&digest(identity)===digest(result.identity)&&entry.base===measured.baseHash&&
          measured.baseHash===stored.base_hash&&measured.measuredEffects.improved===true,"The movement changed. Try the preview again.");
      }else{
        // Strictly bind non-motion durable learning to immutable server-created Studio build evidence!
        const record=currentStudioRecord(ctx);
        const item=findVerifiedOutcome(record,ctx,stored.domain,proposalId);
        requireState(item&&stored.parent_revision===item.expectedRevision&&stored.base_hash===item.expectedBaseHash,
          "This Studio improvement no longer matches the current verified build.");
        const phaseEvidence=item.phase==="clay"?record.clayEvidence:record.finishEvidence;
        if(memoryScope!=="this_time_only"){
          requireState(
            item.serverVerified===true&&
            item.measuredEffects?.improved===true&&
            stored.checks?.protected_constraints_ok===true&&
            stored.checks?.oracle_used===true&&
            phaseEvidence?.proof?.valid===true&&
            phaseEvidence?.proof?.native===true&&
            item.beforeSource&&item.afterSource&&item.beforeSource!==item.afterSource&&
            item.expectedBaseHash&&item.outputHash&&item.expectedBaseHash!==item.outputHash,
            "Durable learning requires complete server-verified before/after Studio evidence.",
          );
        }
        measured={outputHash:item.outputHash,measuredEffects:item.measuredEffects};
      }
    }
    const answer=ledger.decide({proposalId,decision,memoryScope,consent:memoryScope!=="this_time_only",
      expectedIdentity:{...identity,contentRevision:stored.parent_revision},expectedScope:identity.workspace,expectedOwnerKey:identity.ownerKey,expectedRevision:stored.parent_revision,
      expectedBaseHash:stored.base_hash,outputHash:measured?.outputHash,
      measuredEffects:measured?.measuredEffects||{},idempotencyKey:digest([proposalId,decision,memoryScope])});
    active.delete(proposalId);
    return answer;
  }
  async function verifyShadow(body){
    rejectClientAssertions(body);
    const {projectId,recipeKey}=body;
    const domain=body.domain||"behavior";
    if(domain==="surfaces"||domain==="construction"){
      const ctx=context(projectId);
      const record=currentStudioRecord(ctx);
      const item=findVerifiedOutcome(record,ctx,domain,body.proposalId||null);
      const chosen=Array.isArray(item)?item.find(x=>x.serverVerified===true&&x.measuredEffects?.improved===true):item;
      const phaseEvidence=chosen?.phase==="clay"?record.clayEvidence:record.finishEvidence;
      requireState(
        chosen&&chosen.serverVerified===true&&chosen.measuredEffects?.improved===true&&
        phaseEvidence?.proof?.valid===true&&phaseEvidence?.proof?.native===true&&
        chosen.beforeSource&&chosen.afterSource&&chosen.beforeSource!==chosen.afterSource&&
        chosen.expectedBaseHash&&chosen.outputHash&&chosen.expectedBaseHash!==chosen.outputHash,
        "Independent shadow verification requires server-verified before/after Studio build evidence.",
      );
      const stored=ledger.history({identity:ctx.identity,limit:200}).proposals.find(p=>p.proposal_id===chosen.proposalId);
      requireState(stored&&stored.checks?.protected_constraints_ok===true&&stored.checks?.oracle_used===true,
        "Recorded Studio proposal did not pass all protected oracle checks.");
      const bakeConfig=readJson(ctx.project.dir,"bake_config.json")||{};
      const plan=blueprintPlan(ctx,bakeConfig);
      const targetIds=(chosen.targetIds||[])
        .map(tid=>plan.entities.find(e=>e.id===tid||e.part_id===tid)?.id||null)
        .filter(Boolean);
      requireState(targetIds.length>0,"Could not bind verified Studio target into the Component-Relationship Plan.");
      return withEvidence(chosen.observation,chosen.serverChecks,()=>ledger.verifyShadowRecipeLocally({
        recipeKey,
        identity:ctx.identity,
        sourceDigest:chosen.beforeSource,
        baseHash:chosen.expectedBaseHash,
        targetIds,
        observation:chosen.observation,
        plan,
        unchangedPlan:plan,
      }));
    }
    const {proof,identity}=await measure(body);
    requireState(proof.measuredEffects?.improved===true&&proof.sourceDigest&&proof.baseHash&&proof.sourceDigest!==proof.baseHash,
      "Shadow verification requires a verified physics-replayed improvement.");
    return withEvidence(proof.observation,cleanChecks(proof),()=>ledger.verifyShadowRecipeLocally({
      recipeKey,identity,sourceDigest:proof.sourceDigest,baseHash:proof.baseHash,
      targetIds:body.targetIds,observation:proof.observation,plan:proof.plan,unchangedPlan:proof.plan,
    }));
  }
  function history(id,limit){return ledger.history({identity:context(id,false).identity,limit:Math.max(1,Math.min(100,Number(limit)||30))})}
  function studioStatus(id){
    const owner=ownerFor(id),p=find(id);
    requireState(ledger&&owner&&p,"Select a model in a private project.");
    const enabled=Boolean(brain.partMemory?.isEnabled(owner));
    const report=readJson(p.dir,"build-report.json");
    const transferProvenance=report?.brainSurfaceTransfer||null;
    let snap=null;
    try{snap=projectSnapshot(p)}catch(err){
      return {
        projectId:p.id,
        enabled,
        state:"incomplete",
        error:String(err?.message||"Finish the build before reviewing verified improvements."),
        candidates:[],
        activeRecipes:[],
        transferProvenance,
      };
    }
    const identity=identityFor(owner,snap.revision);
    const ledgerState=ledger.history({identity,limit:200});
    const activeRecipes=(ledgerState.recipes||[])
      .filter(r=>r.status==="active"&&["surfaces","construction"].includes(r.domain))
      .map(r=>({
        recipeKey:r.recipe_key,
        recipeId:r.recipe_id,
        tier:r.tier,
        domain:r.domain,
        status:r.status,
        parameters:r.spec?.parameters||{},
        metrics:r.metrics,
      }));

    let record=null,staleError=null;
    try{
      record=studioRecordFor?.(p.id)||null;
    }catch(err){
      staleError=String(err?.message||"The current Studio build evidence no longer matches disk.");
    }
    if(staleError){
      return {
        projectId:p.id,
        enabled,
        state:"stale",
        error:"The model or material files changed on disk after verification. Rebuild before remembering.",
        candidates:[],
        activeRecipes,
        transferProvenance,
      };
    }
    if(!record){
      return {
        projectId:p.id,
        enabled,
        state:"none",
        error:null,
        candidates:[],
        activeRecipes,
        transferProvenance,
      };
    }
    if(record.model!==snap.hash||record.blueprintHash!==snap.blueprintHash){
      return {
        projectId:p.id,
        enabled,
        state:"stale",
        error:"The model or material files changed on disk after verification. Rebuild before remembering.",
        candidates:[],
        activeRecipes,
        transferProvenance,
      };
    }
    const propMap=new Map((ledgerState.proposals||[]).map(pr=>[pr.proposal_id,pr]));
    const candidates=(Array.isArray(record.pendingOutcomes)?record.pendingOutcomes:[])
      .filter(item=>["surfaces","construction"].includes(item.domain))
      .map(item=>{
        const prop=propMap.get(item.proposalId)||null;
        const finalHash=item.phase==="clay"?record.clayEvidence?.hash:record.finishEvidence?.hash;
        const hashBound=item.outputHash===finalHash&&item.expectedOwnerKey===identity.ownerKey&&item.assetId===identity.assetId;
        const verified=Boolean(
          hashBound&&
          item.serverVerified===true&&
          item.measuredEffects?.improved===true&&
          prop&&
          prop.checks?.protected_constraints_ok===true&&
          prop.checks?.oracle_used===true
        );
        const status=prop?.status||"applied";
        const consentScope=prop?.consent_scope||"this_time_only";
        const matchingRecipes=activeRecipes.filter(r=>
          r.domain===item.domain&&(r.recipeId===item.ruleId||r.recipeId===prop?.rule_id)
        );
        return {
          proposalId:item.proposalId,
          domain:item.domain,
          phase:item.phase,
          ruleId:item.ruleId||prop?.rule_id||null,
          targetIds:item.targetIds||[],
          serverVerified:verified,
          improved:Boolean(item.measuredEffects?.improved),
          metric:item.measuredEffects?.metric||item.observation?.metric||"surface calibration",
          before:item.measuredEffects?.before??null,
          after:item.measuredEffects?.after??null,
          materialClass:item.learnedParameters?.materialClass||item.measuredEffects?.material_class||null,
          targetRoughness:item.learnedParameters?.targetRoughness??item.measuredEffects?.target_roughness??null,
          status,
          consentScope,
          remembered:status==="accepted"&&["project","personal"].includes(consentScope)&&matchingRecipes.length>0,
          forgotten:status==="forgotten",
          canRemember:verified&&status!=="forgotten"&&enabled,
          reason:!verified?"Only server-verified before/after improvements passing all protected checks can be remembered.":null,
        };
      });
    return {
      projectId:p.id,
      enabled,
      state:"ready",
      error:null,
      candidates,
      activeRecipes,
      transferProvenance,
    };
  }
  function plan(body){
    return planIdleResearchJob({identity:context(body.projectId).identity,optIn:body.optIn===true,
      targetDomain:body.targetDomain,maxCandidates:body.maxCandidates,maxMillis:body.maxMillis});
  }
  // The wire payload is reconstructed here. No project names, source digests,
  // private vectors, client-supplied counts or model-authored strings leave it.
  function contribution({projectId,recipeKey}){
    const {identity}=context(projectId);
    const rows=ledger.history({identity,limit:1}).recipes;
    const match=rows.find(r=>r.recipe_key===recipeKey&&r.status==="active"&&["project","personal"].includes(r.tier));
    const baseRule=match&&KNOWN_DECLARATIVE_RECIPES.find(r=>r.recipe_id===match.recipe_id&&r.version===match.version);
    requireState(match&&baseRule,"Select an active learned rule in this project.");
    const rule=match.domain==="surfaces"&&match.spec?.parameters?.material_class&&
      Number.isFinite(Number(match.spec?.parameters?.target_roughness))
      ? buildParameterizedSurfaceRecipe({
          materialClass:match.spec.parameters.material_class,
          targetRoughness:Number(match.spec.parameters.target_roughness),
          tier:match.tier,
        })
      : baseRule;
    const seenAssets=new Set(),seenSources=new Set(),seenBases=new Set(),attestationDigests=[];
    for(const line of match.lineages||[]){
      const {asset_id,source_digest,base_hash}=line;
      if(!asset_id||!source_digest||!base_hash||source_digest===base_hash)continue;
      if(seenAssets.has(asset_id)||seenSources.has(source_digest)||seenBases.has(base_hash))continue;
      seenAssets.add(asset_id);seenSources.add(source_digest);seenBases.add(base_hash);
      attestationDigests.push(createHmac("sha256",salt).update(JSON.stringify([asset_id,source_digest,base_hash])).digest("hex"));
      if(attestationDigests.length===2)break;
    }
    requireState(seenAssets.size>=2&&attestationDigests.length>=2,
      "At least two distinct verified assets are required before exporting a rule.");
    const {syntheticFixtures,unseenFixture}=syntheticFixturesForRule(rule);
    return {recipe:rule,syntheticFixtures,unseenFixture,attestationDigests};
  }
  const researching=new Set();
  async function research(body){
    const id=body.projectId;
    requireState(body.optIn===true&&researching.size<2&&!researching.has(id),"Choose a local comparison when the previous one is finished.");
    researching.add(id);
    try{
      const {proof}=await measure(body);
      const rule=FREE_PLANAR_SUPPORT_MOTION_RECIPE;
      const target=body.targetIds[0],obs=proof.observation;
      const eligible=evaluateRecipeApplicability(rule,obs).matched;
      const exclusions=[{...obs,enclosed_channel:true,linear_slide_housing:true,support_is_enclosed_slot:true},
        {...obs,grounded_on_support:false,open_support_plane:false}];
      const excluded=exclusions.filter(o=>!evaluateRecipeApplicability(rule,o).matched).length;
      const patch={kind:rule.recipe_id,reversible:true,operations:[{target_id:target,...rule.patch_template,before:obs.current_state[target]}]};
      const candidate={id:"measured",patch,domain:"behavior",observation:obs,verifier:rule.verifier};
      const blocked={...obs};
      const run=runBoundedResearchSandbox({optIn:true,plan:proof.plan,unchangedPlan:proof.plan,
        budget:{max_millis:250,max_candidates:2},candidates:[candidate,{...candidate,id:"collision",observation:blocked}],
        oracle:({observation})=>{
          const checks=cleanChecks(proof);
          if(observation===blocked){
            delete checks.collision_clearance_mm;
            checks.checks.collision_clearance_ok={state:"fail",reason:"synthetic_obstruction"};
          }
          return checks;
        }});
      return {verified:!!(eligible&&run.parentUntouched&&!run.mutatedBrain&&run.best?.candidate_id==="measured"&&
        run.results[1]?.classification==="blocked_hard_regression"&&excluded===2),
        tested:run.results.length+exclusions.length,excluded,
        measured:1,synthetic:3,applied:false};
    }finally{researching.delete(id)}
  }
  return {propose,decide,verifyShadow,history,studioStatus,plan,context,research,contribution};
}
