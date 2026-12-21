import {compareReferences,applyReferenceFit} from "./reference-fit.mjs";
import {referenceIntent} from "./studio-references.mjs";
import {boundRecipeSource} from "./bound-recipe.mjs";
import {captureUsage,previousUsage,usageReceipt} from "./token-usage.mjs";
import {makeCover} from "./build-cover.mjs";
import {revisionFacts} from "./clay-changes.mjs";
import {validateFinalModel,finishedInputs} from "./finish-validation.mjs";
import {publicCorrections,authorizeChanges,resolveOutcomes} from "./studio-corrections.mjs";
import {
  planAndStageSurfaceTransfer,
  finalizeSurfaceTransfer,
  rollbackSurfaceTransfer,
} from "./studio-surface-transfer.mjs";
import {publicStudioProgress} from "./studio-progress.mjs";
import { allowsOutline, outlineScaleMatches, prepareIntake } from "../src/utils/designScope.ts";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { author, agentName, resolveAgent, formStudy, runTool, nativeBuildTimeoutMs } from "./build-input.mjs";
import {studioHistory} from "./studio-history.mjs";
import {clayCheckpoints} from "./clay-checkpoint.mjs";
import {agentPhase,compiledFinish,sendTurn} from "./agent-loop.mjs";
import {studioAllowance} from "../packages/project-runtime/studio-budget.mjs";
import {recordedFinish,snapshotFinish} from "./project-look.mjs";
import {lookFile,projectLook} from "@bluedraft/brain/shaders.mjs";
import {isArtFile} from "./agent-source.mjs";
import { compileDesign, separateFaces } from "./design-plan.mjs";
import { buildSpatialBrainUnderstanding } from "./spatial.mjs";
import { solveTemplate } from "./creation-evidence.mjs";
import { packSource, recordIterationSource } from "./iterations.mjs";

const fail = (message,status=409) => { throw Object.assign(Error(message),{status}); };
const hash = data => createHash("sha256").update(data).digest("hex");
const read = file => {
  if (!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile()) return null;
  return JSON.parse(fs.readFileSync(file,"utf8"));
};
const pinState=pins=>({openPinCount:pins.length,pinRevision:createHash("sha256").update(JSON.stringify(pins)).digest("hex")});
const openPins = dir => (read(path.join(dir,"review_notes.json"))||[]).filter(p=>!p.resolved);
const image = /\.(png|jpe?g|webp)$/i;
const draftFile = "reference-intent.json";
const sourceFile = /(?:\.bp\.toml|\.sculta|^bake_config\.json|^evidence\.json|^reference-intent\.json)$/;
const outputFile = /^(?:[a-zA-Z0-9 _.~-]+\.glb|blueprint\.json|blueprint_2d\.svg|verify_(?:geo(?:_final)?|tex|mech)(?:_[dL][0-9]+)?\.json|dfm_report\.json|build-report\.json)$/;
const live = dir => read(path.join(dir,"live_stage.json"));
function regular(root,rel) {
  if (!rel || path.isAbsolute(rel) || rel.split(/[\\/]/).some(c=>!c||c==="."||c==="..")) fail("Unexpected build path.");
  const file=path.join(root,rel);
  if (!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile() || fs.realpathSync(file)!==path.join(fs.realpathSync(root),rel))
    fail("Expected a regular project file: "+rel);
  return file;
}
// Freeze only the parent's last recorded clay review. A mutable *_raw.glb
// could have changed after approval. Never invent a run event for this copy.
function parentReceipt(parent,withBytes=false) {
  try {
    const s=live(parent);
    const e=s?.events?.findLast(e=>e.runId===s.runId && e.stage===3 && e.status==="paused" &&
      e.phase==="geometry" && e.producer==="companion-build");
    const {hash:expected,relPath}=e?.artifact||{};
    if(typeof expected!=="string"||!/^[a-f0-9]{64}$/.test(expected)||
       ![16,64].some(n=>relPath===".bluedraft-checkpoints/"+expected.slice(0,n)+".glb"))return;
    const src=regular(parent,relPath),stat=fs.statSync(src);
    if(stat.nlink!==1||stat.size>16*1024*1024)return;
    if(!withBytes)return {hash:expected};
    const bytes=fs.readFileSync(src);
    if(bytes.toString("ascii",0,4)!=="glTF"||hash(bytes)!==expected)return;
    return {hash:expected,bytes};
  }catch{ /* The previous build may not have a saved clay checkpoint. */ }
}
function writeParentClay(child,receipt){
  if(!receipt)return;
  try {
    const {hash:expected,bytes}=receipt;
    const folder=path.join(child,".bluedraft-checkpoints");
    fs.mkdirSync(folder,{recursive:true});
    if(fs.realpathSync(folder)!==path.join(fs.realpathSync(child),".bluedraft-checkpoints"))return;
    const rel=".bluedraft-checkpoints/"+expected+".glb";
    fs.writeFileSync(path.join(child,rel),bytes,{flag:"wx",mode:0o600});
    return {relPath:rel,hash:expected};
  }catch{ /* Imported or older projects may have no saved clay. */ }
}
export function pinParentClay(parent,child){
  if(child)return writeParentClay(child,parentReceipt(parent,true));
}
// File identity only. Changed UVs or lighting can still alter appearance.
function finishLock(dir){
  const files=fs.readdirSync(dir,{recursive:true}).filter(rel=>
    /(?:^|\/)bake_config\.json$/.test(rel) || rel===lookFile ||
    /^studio\.(?:art|surfaces)\.json$/.test(rel) ||
    /^(?:textures|assets|materials|decals)\/.+\.(png|webp|jpe?g)$/i.test(rel)).sort();
  return hash(JSON.stringify(files.map(rel=>[rel,hash(fs.readFileSync(regular(dir,rel)))])));
}
const evidenceFiles=["spatial/interpretation.json","spatial/observations.json","spatial/decisions.json"];
function inputsDigest(dir) {
  const files=[];
  function visit(rel=""){
    for(const e of fs.readdirSync(path.join(dir,rel),{withFileTypes:true})){
      if(e.name.startsWith(".") || e.name==="node_modules")continue;
      const item=rel+e.name;
      if(e.isDirectory()&&(rel || ["refs","sub","parts","children","rooms","source","spatial","decals","materials","textures","assets"].includes(e.name)))visit(item+"/");
      else if(e.isFile() && !item.endsWith("solved_params.sculta") &&
        (item===lookFile||sourceFile.test(e.name)||isArtFile(item)||evidenceFiles.includes(item)||/^(refs|decals|materials|textures|assets)\//.test(item)))
        files.push(item);
    }
  }
  visit();
  const h=createHash("sha256");
  for(const file of files.sort()) h.update(JSON.stringify(file)).update(hash(fs.readFileSync(regular(dir,file))));
  return h.digest("hex");
}
function snapshot(project) {
  const {dir}=project;
  const s=live(dir);
  const refs=(project.refs||[]).map(r=>r.name).filter(f=>image.test(f));
  const pins=openPins(dir);
  const revision=hash(JSON.stringify([project.id,project.notes,s?.runId,s?.events?.at(-1)?.seq,
    pins,refs,project.lookRevision,inputsDigest(dir)]));
  return {pins,refs,revision};
}
function published(job) {
  const {id,runId,state,message,mode,stage,startedAt,output,warning}=job;
  const usage=usageReceipt(job);
  return {id,runId,state,message,mode,stage,startedAt,output,warning,...(usage?{usage}:{}),
    ...((job.request?.keepShape||job.keepShape)?{keepShape:true}:{}),...(job.checkpoint?{savedClay:true}:{}),...(job.restored?{restored:true}:{}),
    ...(job.workflow==="studio"?{corrections:publicCorrections(job),activity:publicStudioProgress(job),studies:job.guidance?.studies?.map(({id,title})=>({id,title}))??job.studies,callLimit:job.callLimit,used:job.audit?job.turn:job.used}:{}),
    ...(job.workflow?{workflow:job.workflow,turn:job.audit?.filter(item=>item.tool==="provider").length??job.turn,finishPaused:!!job.finishPaused,atLimit:!!job.atLimit}:{}),
    ...(job.workflow==="studio"?{reviews:job.audit?.filter(item=>item.tool==="review").slice(-2).map(({phase,review,vision})=>({phase,review,vision}))??job.reviews}:{}),
    ...(job.modelId?{modelId:job.modelId,modelName:job.modelName,provider:job.provider,effort:job.effort}:{}),
    ...(job.referenceLine?{referenceLine:job.referenceLine}:{}),
    ...(state==="clay"?{canFit:!!job.referenceEvidence?.rows?.length&&!!job.checkpoint&&!job.finishPaused&&!job.request?.keepShape,reviewHash:job.reviewHash,revisionFacts:job.revisionFacts,
      canUndo:job.canUndo??!!(job.checkpoint&&job.undoKeys?.length),protectionOptions:job.protectionOptions}:{})};
}

// A build is always a new local draft or a new iteration. Work in a private
// directory, never in the previously approved design. Only trusted CLI output
// and declarative source files can become part of the visible project.
export function createBuildSessions({projectGuidance,correctionOwner,motionHint,bin,agent,brain=null,find,iterate,writeStage,refresh,liveDir,store,onComplete,onBriefChange,models}) {
  agent=resolveAgent(agent);
  const jobs=new Map(), starts=new Map();
  let closing=false;
  const session=randomUUID();
  const receipts=path.join(store,"build-sessions");
  const checkpoints=clayCheckpoints(receipts);
  const history=studioHistory(receipts);
  const receipt=id=>path.join(receipts,hash(id)+".json");
  const busy=job=>job && ["running","cancelling","clay"].includes(job.state);
  function save(job) {
    fs.mkdirSync(receipts,{recursive:true,mode:0o700});
    const file=receipt(job.id);
    const tmp=file+"."+randomUUID();
    fs.writeFileSync(tmp,JSON.stringify({...published(job),checkpoint:job.checkpoint,owner:job.detached?undefined:process.pid}),{mode:0o600,flag:"wx"});
    fs.renameSync(tmp,file);
  }
  function ownedElsewhere(run){
    if(!Number.isSafeInteger(run.owner)||run.owner<=0)return false;
    try{process.kill(run.owner,0);return true}
    catch(e){return e.code!=="ESRCH"}
  }
  function status(p) {
    const job=jobs.get(p.id)||read(receipt(p.id));
    if (!job || live(p.dir)?.runId!==job.runId) return null;
    if (!jobs.has(p.id)&&busy(job)) {
      if(ownedElsewhere(job))return {...published(job),elsewhere:true};
      return {...published(job),state:"interrupted",recoverable:!!job.checkpoint,
        message:job.checkpoint?"Your clay is saved. Reopen the review to continue.":"Build interrupted. Review your saved work before restarting."};
    }
    return published(job);
  }
  function info(p,local) {
    const run=status(p);
    if(run&&(!local||run.elsewhere)){
      delete run.referenceLine;
      delete run.canFit;
    }
    if(run?.elsewhere)return {local:false,run,available:false};
    const child=[...jobs.values()].find(j=>j.parent===p.id && busy(j));
    if(child){
      const related=published(child);
      if(!local){delete related.referenceLine;delete related.canFit}
      return {local,run,available:false,related};
    }
    if(!local) return {local:false,run};
    const draft=!p.tomlFile && path.dirname(p.dir)===liveDir && read(path.join(p.dir,draftFile))?.schema==="bluedraft.brief.v1";
    const editable=!!p.tomlFile && !p.managed && fs.existsSync(path.join(p.dir,p.tomlFile));
    const ready=(draft||editable) && !p.archived && !busy(run) && (!p.pipeline?.active || run?.state==="interrupted" || live(p.dir)?.status==="queued");
    if(!ready) return {local,run,available:false,token:session,
      ...(run?.state==="clay"&&!run.elsewhere?pinState(openPins(p.dir)):{})};
    const {revision,pins,refs}=snapshot(p);
    const intent=read(path.join(p.dir,draftFile));
    // The catalog may sort by filename. Keep the order used to label photos.
    const order=new Map((Array.isArray(intent?.references)?intent.references:[]).map((r,i)=>[r.file,i]));
    for(let i=refs.length-1;i>=0;i--){
      const r=intent?.references?.find(v=>v.file===refs[i]);
      if(r?.role==="ignore"||r?.revoked===true||(r?.consent&&r.consent!=="allowed"))refs.splice(i,1);
    }
    refs.sort((a,b)=>(order.get(a)??Infinity)-(order.get(b)??Infinity));
    let complete=run?.state==="done";
    if(!run&&!draft&&live(p.dir)?.status==="done"){
      try{complete=read(path.join(p.dir,"build-report.json"))?.passed===true}catch{ /* Older or incomplete receipt. */ }
    }
    const clayRevision=!draft&&complete?parentReceipt(p.dir)?.hash:undefined;
    return {local,run,available:true,token:session,draft,revision,pins,refs,agent:agentName(agent),clayRevision,
      exact:intent?.objective==="exact_replica",brief:p.notes||live(p.dir)?.description||p.description||"",
      name:p.displayName||p.name,
      intake:draft && live(p.dir)?.status==="queued" ? intent?.intake : undefined,
      scope:intent?.designScope, spatial:!!p.spatial?.available};
  }
  // A saved brief has one identity. Editing the answers must not fork it,
  // overwrite a started model or grant consent for a new set of inputs.
  function revise(p,body) {
    const d=info(p,true);
    if(!d.available || !d.intake || !d.scope || starts.has(p.id) || d.revision!==body.revision)
      fail("This brief changed. Reopen it before editing.");
    const project=p.dir;
    const intentFile=regular(project,draftFile);
    const metaFile=regular(project,"bluedraft.meta.json");
    const intent=read(intentFile),meta=read(metaFile),stage=live(project);
    const hasPhotos=d.refs.length>0;
    const saved=prepareIntake(d.intake,d.scope,hasPhotos);
    if(saved.brief!==d.brief || saved.brief!==meta.notes || stage?.status!=="queued")
      fail("The draft has been edited outside this form. Reopen it to review those changes.");
    const {brief,designScope,intake}=prepareIntake(body.intake,body.scope,hasPhotos);
    if(d.exact && designScope.photoTarget==="style")fail("A replica needs more than a style reference.",400);
    if(intake.memory.some(m=>!saved.intake.memory.includes(m)))fail("Review the selected memory first.",400);
    const replace=(file,obj)=>{
      const tmp=file+"."+randomUUID();
      fs.writeFileSync(tmp,JSON.stringify(obj,null,2)+"\n",{mode:0o600,flag:"wx"});
      fs.renameSync(tmp,file);
    };
    let promptLine;
    try {
      replace(intentFile,{...intent,intake,designScope});
      replace(metaFile,{...meta,notes:brief});
      promptLine=onBriefChange(project,brief);
      writeStage(project,{runId:stage.runId,requireRun:true,status:"queued",stage:1,
        phase:"concept",description:brief,message:"Brief updated. Ready to choose a build method."});
    } catch(e) {
      replace(intentFile,intent);
      replace(metaFile,meta);
      onBriefChange(project,saved.brief);
      throw e;
    }
    refresh("live_stage.json");
    return {...info(find(p.id),true),promptLine};
  }
  function event(job,stage,phase,message,status="running",file) {
    if(live(job.dir)?.runId!==job.runId && job.stage) fail("This run was superseded.");
    writeStage(job.dir,{runId:job.runId,requireRun:!!job.stage,producer:"companion-build",stage,phase,message,status,
      templateHash:phase==="solve" ? job.templateHash : undefined,
      [recordedFinish]:file && (phase==="materials"||phase==="verify")?snapshotFinish(job.work):undefined,
      checkpointFile:file,checkpointRole:phase,description:job.brief});
    job.stage=stage;
    job.message=message;
    save(job);
    refresh("live_stage.json");
  }
  function end(job,state,message) {
    const previous=job.checkpoint;
    job.checkpoint=undefined;
    job.state=state;
    job.message=message;
    try {
      if(state!=="done" && fs.existsSync(job.dir) && live(job.dir)?.runId===job.runId)
        event(job,job.stage||1,"build",message,state==="cancelled"?"cancelled":"error");
      else save(job);
    } finally {
      // Only the fresh, server-created temporary directory is disposable.
      if(job.work) fs.rmSync(job.work,{force:true,recursive:true});
      jobs.delete(job.id);
      if(previous)checkpoints.remove(job.id,previous);
      for(const key of job.undoKeys||[])checkpoints.remove(job.id,key);
    }
  }
  function run(job,fn) {
    job.state="running";
    job.controller=new AbortController();
    const signal=job.controller.signal;
    job.finished=fn(signal).catch(error=>{
      if(job.detached && job.checkpoint){
        // Preserve only the last reviewed snapshot, never unfinished edits.
        try { save(job) }
        finally {
          jobs.delete(job.id);
          fs.rmSync(job.work,{recursive:true,force:true});
        }
        return;
      }
      if(job.adjusting&&job.checkpoint&&!signal.aborted){
        try{
          restoreClay(job,job.checkpoint,"Adjustment withheld. Your previous clay is still here. "+String(error.message).slice(0,320));
          return;
        }catch{/* The visible revision changed. Never overwrite it. */}
      }
      const cancelled=signal.aborted;
      end(job,cancelled?"cancelled":"failed",cancelled?"Build cancelled. Saved checkpoints are available.":String(error.message).slice(0,900));
    }).catch(error=>console.warn("Could not record build state:",error.message));
  }
  function ensure(job) {
    job.controller.signal.throwIfAborted();
    if(live(job.dir)?.runId!==job.runId || !fs.lstatSync(job.dir,{throwIfNoEntry:false})?.isDirectory()) fail("The model changed during the build.");
  }
  function ensureInputs(job) {
    ensure(job);
    if(inputsDigest(job.dir)!==job.inputs)fail("The design changed outside this build. Reopen Build to keep your edits.");
  }
  function deliver(job,rel) {
    ensure(job);
    const source=regular(job.work,rel);
    const dest=path.join(job.dir,rel);
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    if(fs.realpathSync(path.dirname(dest))!==path.dirname(path.join(fs.realpathSync(job.dir),rel))) fail("Unexpected target folder.");
    if(fs.lstatSync(dest,{throwIfNoEntry:false})?.isFile() && fs.readFileSync(dest).equals(fs.readFileSync(source)))return;
    const tmp=dest+"."+randomUUID();
    if(/^(?:verify_(geo(?:_final)?|tex|mech)(?:_[dL][0-9]+)?|dfm_report)\.json$/.test(rel)){
      const report=read(source);
      if(typeof report?.glb_path==="string" && report.glb_path.startsWith(fs.realpathSync(job.work)+path.sep))
        report.glb_path=path.relative(fs.realpathSync(job.work),report.glb_path);
      fs.writeFileSync(tmp,JSON.stringify(report,null,2),{flag:"wx",mode:0o600});
    } else fs.copyFileSync(source,tmp,fs.constants.COPYFILE_EXCL);
    fs.renameSync(tmp,dest);
  }
  const cli=(job,args)=>{
    const studio=args[0]==="build"&&job.workflow==="studio";
    const env=studio ? {...process.env,BLUEDRAFT_REUSE_SESSION_GEOMETRY:"1",
      BLUEDRAFT_GEOMETRY_CACHE:path.join(job.work,".studio-geometry")} : process.env;
    return runTool(bin,args,job.work,job.controller.signal,"",args[0]==="build"?nativeBuildTimeoutMs:undefined,env);
  };
  async function nativeBuild(job,clay) {
    const args=["build",job.root,"--native-only","--strict","--json"];
    if(job.workflow==="studio")args.push("--force");
    const result=JSON.parse(await cli(job,clay?[...args,"--skip-bake"]:args));
    if (result.passed!==true || !result.final_glb) fail("The native compiler did not verify a model.");
    const file=path.relative(job.work,path.resolve(job.work,result.final_glb));
    regular(job.work,file);
    if(!outputFile.test(file)||!file.endsWith(".glb")) fail("Unexpected compiler output.");
    return {...result,final_glb:file};
  }
  // Both workflows first compile the user's unmodified finish. Only a new
  // finish may use a learned default. Never overwrite edits or trial repairs.
  async function build(job,clay) {
    const baseline=await nativeBuild(job,clay);
    if(clay || !job.reviewHash || job.request.keepFinish || job.request.keepShape || job.correctionBaseline ||
        job.finishEvidence || job.newIteration || !brain?.corrections || !job.preview) return baseline;
    const owner=correctionOwner?.(job.parent||job.id);
    if(!owner || !brain.partMemory?.isEnabled(owner)) return baseline;
    const work=job.work;
    const verifyOwner=()=>{
      job.controller.signal.throwIfAborted();
      ensureInputs(job);
      const active=correctionOwner?.(job.parent||job.id);
      if(JSON.stringify(active)!==JSON.stringify(owner)||!brain.partMemory.isEnabled(active))
        fail("Learning permission changed during the build.");
    };
    const rawOut=regular(work,job.preview);
    if(hash(fs.readFileSync(rawOut))!==job.reviewHash)fail("The reviewed shape changed.");
    if(job.pendingSurface)return baseline;
    const staged=await planAndStageSurfaceTransfer({work,job,brain,owner,baselinePath:regular(work,baseline.final_glb)});
    if(!staged.applied)return baseline;
    try{
      verifyOwner();
      const baselineBytes=staged.baselineBytes;
      const report=await nativeBuild(job,false);
      verifyOwner();
      const preview=regular(work,report.final_glb);
      const validity=await validateFinalModel(preview,job.controller.signal,hash(fs.readFileSync(preview)));
      if(validity.status!=="checked")throw Error("No validator for the learned finish.");
      const proposal=await finalizeSurfaceTransfer({
        work,job,brain,transfer:staged,finalGlbPath:regular(work,report.final_glb),
        rawGlbPath:rawOut,baselineBytes,verifyOwner,defer:true
      });
      job.pendingSurface=proposal;
      job.audit.push({tool:"brain.surface_preview",targets:staged.appliedParts.map(p=>p.partId)});
      return report;
    }catch(err){
      if(!rollbackSurfaceTransfer({work,transfer:staged}))fail("Could not restore the original finish.");
      job.controller.signal.throwIfAborted();
      ensureInputs(job);
      job.audit.push({tool:"brain.surface_transfer.rollback",reason:String(err?.message||err).slice(0,240)});
      return nativeBuild(job,false);
    }
  }
  function currentMemoryOwner(job) {
    // Local context only. The request and the saved checkpoint must never
    // transport workspace identifiers or confer permission to recall donors.
    let owner=null;
    try{
      const resolved=correctionOwner?.(job.parent||job.id);
      if(resolved?.scope&&resolved.spaceProject&&brain?.partMemory?.isEnabled(resolved))owner=resolved;
    }catch{/* Private recall is optional. Fail closed on an unavailable owner. */}
    return owner;
  }
  function studio(job,phase) {
    const owner=currentMemoryOwner(job);
    const workspace=owner?.scope,spaceProject=owner?.spaceProject;
    const identity=JSON.stringify(owner);
    job.referenceScopeHash=hash(identity);
    if(job.brainScopeKey!==identity||!job.guidance){
      delete job.brainVision;
      delete job.guidance;
      delete job.brainPlan;
      delete job.brainPlanSummary;
      delete job.brainPlanOrigin;
      delete job.brainReceipt;
    }
    job.brainScopeKey=identity;
    job.brainOwner=owner;
    function assertPermissions(){
      const liveOwner=correctionOwner?.(job.parent||job.id);
      const enabled=liveOwner&&brain?.partMemory?.isEnabled(liveOwner);
      if(owner&&(!enabled||JSON.stringify(liveOwner)!==identity))
        fail("Design memory changed. Reopen your build to review the new scope.");
      if(job.request.referenceMotion&&job.request.referenceMotion!==motionHint?.(job.id))
        fail("The video reference or its permission changed. Review this build again.");
      if(job.guidanceKey||job.request.projectConventions){
        const guidance=projectGuidance?.(job.parent||job.id);
        if(!guidance||!job.guidanceKey||guidance.key!==job.guidanceKey||
          guidance.text!==job.request.projectConventions)
          fail("Project conventions were changed or withdrawn. Reopen Build to select current guidance.");
      }
    }
    assertPermissions();
    job.workspace=workspace;
    job.spaceProject=spaceProject;
    return agentPhase(job,phase,{
      archive:previous=>history.archive(job,previous),
      assertPermissions,correctionOwner:()=>correctionOwner?.(job.parent||job.id),
      bin,brain,signal:job.controller.signal,build,ensure:()=>ensureInputs(job),
      notify:(stage,key,message,rel)=>{ensureInputs(job);event(job,stage,key,message,"running",rel?regular(job.work,rel):undefined)},
      checkpoint(file){
        ensureInputs(job);
        job.templateHash=solveTemplate(fs.readFileSync(regular(job.work,job.root),"utf8"));
        event(job,2,"solve","Dimensions and constraints solved","running",regular(job.work,file));
      }
    });
  }
  function restoreClay(job,key,message){
    ensureInputs(job);
    const restored=checkpoints.load({checkpoint:key,runId:job.runId},job,job);
    const undo=job.checkpoint!==key;
    try{
      ensureInputs(restored);
      // An undo never grants new calls or automatically restarts a provider.
      Object.assign(restored,{audit:job.audit,turn:job.turn,atLimit:job.atLimit,
        priorUsage:job.priorUsage,model:job.model,restored:job.restored,key:job.key,
        undoKeys:undo?job.undoKeys.slice(0,-1):job.undoKeys,finishPaused:false});
      if(undo){
        deliver(restored,restored.preview);
        deliver(restored,"blueprint.json");
      }
      restored.audit.push({tool:undo?"clay.undo":"clay.retained",turn:job.turn,model:restored.reviewHash});
      event(restored,3,"geometry",message,"paused",regular(restored.work,restored.preview));
    }catch(error){
      fs.rmSync(restored.work,{recursive:true,force:true});
      throw error;
    }
    jobs.set(job.id,restored);
    if(undo)checkpoints.remove(job.id,job.checkpoint);
    fs.rmSync(job.work,{force:true,recursive:true});
    return restored;
  }
  function presentClay(job,rel) {
    ensureInputs(job);
    delete job.revisionFacts;
    const baseline=job.preview&&job.reviewHash?{relPath:job.preview,hash:job.reviewHash}:job.parentClay;
    if(baseline){
      try {
        const prev=regular(job.dir,baseline.relPath), next=regular(job.work,rel);
        if([prev,next].every(f=>fs.statSync(f).size<=16*1024*1024)){
          const a=fs.readFileSync(prev), b=fs.readFileSync(next);
          if(hash(a)===baseline.hash){
            job.revisionFacts=revisionFacts(a,b,baseline.hash,hash(b));
            if(baseline===job.parentClay)job.revisionFacts.parentClay=baseline;
          }
        }
      }catch{ /* A comparison is optional. Only the newly delivered clay can be approved. */ }
    }
    job.preview=rel;
    job.reviewHash=hash(fs.readFileSync(regular(job.work,rel)));
    if(job.revisionFacts?.after!==job.reviewHash)delete job.revisionFacts;
    job.state="clay";
    job.atLimit=job.workflow==="studio"&&job.turn>=job.callLimit;
    const previous=job.checkpoint;
    const stack=job.undoKeys||[];
    if(job.workflow==="studio"&&previous)job.undoKeys=[...stack,previous].slice(-5);
    if(job.mode!=="agent"||job.workflow==="studio"){
      try{job.checkpoint=checkpoints.save(job)}
      catch(error){
        job.undoKeys=stack;
        if(previous)throw error;
        job.checkpoint=undefined;
        job.warning="Keep Bluedraft open. Could not save a restart checkpoint.";
      }
    }
    deliver(job,rel);
    deliver(job,"blueprint.json");
    delete job.approvedChanges;
    delete job.adjusting;
    event(job,3,"geometry","Review the clay model before applying materials","paused",regular(job.work,rel));
    for(const key of [...stack,previous])if(key&&key!==job.checkpoint&&!job.undoKeys?.includes(key))checkpoints.remove(job.id,key);
  }
  async function preview(job,signal,correction) {
    const {work,mode,root}=job;
    ensureInputs(job);
    if(job.request.outline) {
      const report=JSON.parse(await cli(job,["spatial","inspect","spatial/interpretation.json","--image",job.request.outline]));
      if(!report.ready || !report.image_size)fail("Confirm the original photo outline first.");
      if(!outlineScaleMatches(job.request.scope,report.width_mm))fail("Check the photo width against the edited brief.");
    }
    if(job.workflow==="studio"){
      const clay=await studio(job,"clay");
      if(job.request.keepShape && clay.hash!==job.request.keepShape)
        fail("This source no longer matches the recorded shape. No edits were sent. Review the original or unlock the shape.");
      delete job.fitProposal;
      if(job.acceptedFit?.proposedHash!==clay.hash)delete job.acceptedFit;
      job.clayEvidence=clay.assessment;
      job.protectionOptions=clay.assessment?.options??[];
      return presentClay(job,clay.rel);
    }
    if(correction) {
      event(job,2,"blueprint","Separating overlapping faces and checking the fit again");
      const sources=compileDesign(correction,{...job.request,brain,onBrainReceipt(r){job.audit.push({tool:"brain.plan_receipt",phase:"clay",consumer:r.consumer,plan_digest:r.plan_digest,applied:r.applied_ids.length,rejected:r.rejected_ids.length,stale:r.stale_plan})}});
      for(const [file,text] of Object.entries(sources))fs.writeFileSync(regular(work,file),text);
      job.request.previousPlan=correction;
    } else if(mode==="agent") {
      const progress=message=>{
        ensure(job);
        event(job,1,"concept",message);
      };
      if(job.model){
        const attempt={tool:"provider",phase:"clay"};
        job.audit.push(attempt);
        progress.usage=captureUsage(attempt);
      }
      const design=await author(agent,job.request,work,signal,job.model,progress,{
        brain,
        onBrainReceipt(r){job.audit.push({tool:"brain.plan_receipt",phase:"clay",consumer:r.consumer,plan_digest:r.plan_digest,applied:r.applied_ids.length,rejected:r.rejected_ids.length,stale:r.stale_plan})},
      });
      if(design)job.request.previousPlan=design;
    } else if(mode==="photo") {
      const spDir = path.join(work, "spatial");
      const bu = buildSpatialBrainUnderstanding(spDir, { brain, writeArtifact: true });
      const bpPlan = path.join(spDir, "brain_understanding.json");
      let emitStdout = "";
      if (bu?.emit_eligible===true && fs.existsSync(bpPlan)) {
        try {
          emitStdout = await cli(job,["spatial","emit-layout","spatial/interpretation.json","--out",root,"--brain-plan","spatial/brain_understanding.json"]);
        } catch (err) {
          if (/unexpected argument.*--brain-plan|unknown.*brain-plan/i.test(err?.stderr || err?.message || "")) {
            emitStdout = await cli(job,["spatial","emit-layout","spatial/interpretation.json","--out",root]);
          } else {
            throw err;
          }
        }
      } else {
        emitStdout = await cli(job,["spatial","emit-layout","spatial/interpretation.json","--out",root]);
      }
      try {
        const rep = JSON.parse(emitStdout);
        if (rep?.brain_receipt) {
          job.audit.push({
            tool: "brain.plan_receipt",
            phase: "clay",
            consumer: rep.brain_receipt.consumer,
            plan_digest: rep.brain_receipt.plan_digest,
            applied: rep.brain_receipt.applied_ids?.length || 0,
            rejected: rep.brain_receipt.rejected_ids?.length || 0,
            stale: Boolean(rep.brain_receipt.stale_plan),
          });
        }
      } catch {}
    }
    ensureInputs(job);
    regular(work,root);
    if (job.exact && !/\bevidence\s*=\s*["']evidence\.json["']/.test(fs.readFileSync(path.join(work,root),"utf8")))
      fail("Keep the evidence ledger bound for an exact replica.");
    job.templateHash=solveTemplate(fs.readFileSync(regular(work,root),"utf8"));
    event(job,2,"blueprint","Checking the editable blueprint");
    try {
      await cli(job,["build",root,"--native-only","--strict","--preflight","--json"]);
    } catch (failure) {
      // Recover only the rejected solver evidence from this private work
      // directory. Do not deliver an invalid blueprint as the current model.
      if (!signal.aborted) {
        try {
          const file = "rejected-solve.json";
          await cli(job,["solve",root,"--recursive","--out-json",file]);
          const rejected = regular(work,file);
          if (read(rejected)?.passed === false)
            event(job,2,"solve","Constraint check failed","running",rejected);
        } catch { /* The original preflight failure remains authoritative. */ }
      }
      throw failure;
    }
    await cli(job,["solve",root,"--recursive","--strict","--out-json","blueprint.json"]);
    event(job,2,"solve","Dimensions and constraints solved","running",regular(work,"blueprint.json"));
    event(job,3,"geometry","Building the shapes and checking their fit");
    let report;
    try {
      report=await build(job,true);
    } catch (error) {
      signal.throwIfAborted();
      // At most one strictly local correction on a new isolated plan. A
      // rejected check never approves a model or triggers another paid call.
      if(!correction && job.request.previousPlan && !job.newIteration && !job.exact){
        const repair=separateFaces(job.request.previousPlan,read(path.join(work,"verify_geo.json")),job.request.scope);
        if(repair)return preview(job,signal,repair);
      }
      throw error;
    }
    ensureInputs(job);
    const clay=report.stages?.find(s=>s.stage==="assemble")?.output || report.final_glb;
    const rel=path.relative(work,path.resolve(work,clay));
    if(!outputFile.test(rel) || !rel.endsWith(".glb")) fail("Missing clay assembly.");
    // Expose just the preview to Model so pins can be placed before finishing.
    presentClay(job,rel);
  }
  async function finish(job) {
    const {work}=job;
    ensureInputs(job);
    if(hash(fs.readFileSync(regular(job.dir,job.preview)))!==job.reviewHash) fail("The reviewed clay changed. Please restart.");
    resolveOutcomes(job,brain,correctionOwner,"accepted","clay","Owner approved the reviewed shape");
    event(job,4,"look_motion","Applying materials and checking motion");
    let report;
    if(job.workflow==="studio"){
      try{
        if(job.request.keepShape&&job.reviewHash!==job.request.keepShape)fail("The saved shape has changed.");
        const built=await studio(job,"finish");
        report=built.result;
        job.finishEvidence=built.assessment;
        if(job.request.keepShape&&(!job.finishLock||job.finishLock===finishLock(work)||
            !job.originalFinish||job.originalFinish===compiledFinish(work,built.hash)))
          fail("The finish was unchanged. Try a different surface instruction.");
      }
      catch(error){
        // Keep the private workspace only while this approval is active.
        // Never grant additional calls on a stale/replayed approval.
        ensureInputs(job);
        if(hash(fs.readFileSync(regular(work,job.preview)))!==job.reviewHash)throw error;
        job.state="clay";
        delete job.pendingSurface;
        job.finishPaused=true;
        job.audit.push({tool:"pause",turn:job.turn,phase:"finish"});
        // The clay file and blueprint in the visible project remain the
        // approved pair. Finish retries start from the same accepted clay.
        if(job.checkpoint){
          const stable=checkpoints.load(job,job);
          const old=job.work;
          Object.assign(job,{work:stable.work,focus:stable.focus,generatedArt:stable.generatedArt,
            assets:stable.assets,finishEvidence:undefined,originalFinish:undefined});
          fs.rmSync(old,{force:true,recursive:true});
        }
        event(job,3,"geometry",String(error.message).slice(0,600),"paused",regular(job.work,job.preview));
        return;
      }
    }else {
      report=await build(job,false);
    }
    ensureInputs(job);
    if(hash(fs.readFileSync(regular(work,job.preview)))!==job.reviewHash) fail("Geometry changed after the clay review. Please check the new shape.");
    const final=regular(work,report.final_glb);
    const look=report.stages?.find(s=>s.stage==="bake")?.output;
    event(job,4,"materials",look?"Baked surfaces ready":"Using the model’s original surfaces","running",look?regular(work,path.relative(work,path.resolve(work,look))):final);
    event(job,4,"lighting","Preview under studio lighting");
    const modelHash=hash(fs.readFileSync(final));
    report.gltf=await validateFinalModel(final,job.controller.signal,modelHash);
    // A poster is optional. Never let it replace a user's file or act as an approval.
    delete report.cover;
    const poster=await makeCover(final,report.gltf,job.controller.signal);
    ensureInputs(job);
    if(hash(fs.readFileSync(final))!==modelHash)fail("The export changed while it was being checked.");
    if(job.modelId)report.createdWith={provider:job.provider,modelId:job.modelId,modelName:job.modelName,effort:job.effort};
    if(job.workflow==="studio")report.agent={workflow:"studio",callLimit:job.callLimit,turns:job.audit.filter(item=>item.tool==="provider").length,activities:job.audit};
    if(job.request.keepFinish){
      if(!job.finishLock||finishLock(work)!==job.finishLock)fail("A locked material or image changed. The new version was not saved.");
      report.agent.keptFinishes=true;
    }
    if(job.request.keepShape){
      if(job.request.keepShape!==job.reviewHash)fail("The original shape changed.");
      report.agent.keptShape=job.reviewHash;
    }
    if(job.referenceEvidence){
      const fit=job.acceptedFit;
      // A later adjustment may have superseded a comparison. Never attribute
      // the old improvement to an unrelated export.
      const current=fit&&fit.proposedHash===job.reviewHash&&fit.digest===job.referenceEvidence.digest&&
        fit.proposedSource===job.clayEvidence?.proof?.source&&job.finishEvidence?.proof?.raw===job.reviewHash;
      report.referenceEvidence={...job.referenceEvidence,acceptedFit:current?{...fit,exportHash:modelHash}:null};
    }
    report.portable=finishedInputs(work,modelHash,job.generatedArt);
    const transfer=job.pendingSurface;
    delete job.pendingSurface;
    if(transfer?.finalSha256===modelHash&&report.gltf.status==="checked"){
      report.brainSurfaceTransfer=transfer.publish();
      job.audit.push({tool:"brain.surface_transfer",targets:report.brainSurfaceTransfer.appliedParts.map(p=>p.partId)});
    }
    fs.writeFileSync(path.join(work,"build-report.json"),JSON.stringify(report,null,2));
    // Freeze the edited files, not the parent's revision. Packing validates
    // source dependencies before we publish anything beyond the clay preview.
    const pkg=job.newIteration && job.mode==="agent" ?
      await packSource({dir:work,tomlFile:job.root,historyRoot:job.dir,look:projectLook(read(path.join(work,lookFile)))}):null;
    ensureInputs(job);
    // Keep the optional library preview outside the portable source. Exclusive
    // creation also protects files added while the renderer was working.
    if(poster){
      const file=path.join(job.dir,poster.name);
      try{
        const info=fs.lstatSync(file,{throwIfNoEntry:false});
        if(!info&&!job.existing.has(poster.name)){
          fs.writeFileSync(file,poster.bytes,{flag:"wx",mode:0o600});
          report.cover=poster.receipt;
        }else if(info?.isFile()&&info.size===poster.bytes.length&&fs.readFileSync(file).equals(poster.bytes)){
          report.cover=poster.receipt;
        }
      }catch{ensure(job)}
      if(report.cover)fs.writeFileSync(path.join(work,"build-report.json"),JSON.stringify(report,null,2));
    }
    for(const rel of fs.readdirSync(work,{recursive:true})) {
      const sibling=boundRecipeSource(rel);
      if(sibling && fs.lstatSync(path.join(work,sibling),{throwIfNoEntry:false})?.isFile())continue;
      const art=job.workflow==="studio"&&(job.generatedArt?.includes(rel)||rel===lookFile||["studio.art.json","studio.model.json","studio.surfaces.json"].includes(rel));
      if ((!rel.startsWith(".") && outputFile.test(rel)) || sourceFile.test(rel) || job.assets.has(rel) || art) {
        if (job.existing.has(rel) && !sourceFile.test(rel) && !art) continue;
        deliver(job,rel);
      }
    }
    if(pkg) recordIterationSource(job.dir,pkg);
    job.output=report.final_glb;
    job.warning=report.gltf.status!=="checked"?"Built without glTF validation. Visual review pending.":
      report.stages?.some(s=>/inconclusive/i.test(s.detail))?"One or more external checks were inconclusive. See Verify.":"";
    if(job.workflow==="studio"&&job.finishEvidence?.hash===modelHash){
      try{history.saveFinal(job,report.gltf.status==='checked')}catch{job.warning+=" Local correction history could not be saved."}
    }
    job.state="done";
    event(job,5,"verify","Native build complete. Visual review is still open.","done",final);
    end(job,"done",job.message);
    try { onComplete?.(job.id); }
    catch(e){ console.warn("Saved build, Memory indexing failed:",e.message); }
  }
  async function start(p,body) {
    // A second tab may have confirmed the very same inputs during packing.
    // Join that request only if it is identical, never silently apply other edits.
    const key=hash(JSON.stringify(body));
    const pending=starts.get(p.id);
    if(pending){
      if(key!==pending.key)fail("Another version is starting. Check its progress before starting another.");
      return pending.promise;
    }
    const child=[...jobs.values()].find(j=>j.parent===p.id && busy(j));
    if(child && key===child.key)return published(child);
    const promise=startOwned(p,body,key);
    starts.set(p.id,{key,promise});
    try {return await promise;} finally {starts.delete(p.id);}
  }
  async function startOwned(p,body,key) {
    let work, handed=false;
    try {
      const options=info(p,true);
      if (!options.available || !options.revision || options.revision!==body.revision) fail("The project changed. Reopen Build to review it.");
      const {mode}=body;
      if (!["form","agent","source","photo"].includes(mode) || body.consent!==true) fail("Confirm the build method.",400);
      const workflow=body.workflow;
      if(body.keepShape!==undefined && (workflow!=="studio"||options.draft||body.keepFinish||
        !options.clayRevision||body.keepShape!==options.clayRevision))
        fail("Choose a completed studio shape and only one lock. Reopen Build to refresh the selection.",400);
      if(body.keepFinish!==undefined && (typeof body.keepFinish!=="boolean"||workflow!=="studio"||options.draft))
        fail("Keep finishes is available for studio revisions only.",400);
      if(workflow!==undefined && (!["studio","blockout"].includes(workflow)||mode!=="agent"||!body.model))
        fail("Review your chosen workflow.",400);
      if(workflow!=="studio" && body.callLimit!==undefined) fail("Only studio builds have a call limit.",400);
      let callLimit;
      if(workflow==="studio") {
        try { callLimit=studioAllowance(body.callLimit); }
        catch { fail("Review your model call limit.",400); }
      }
      let model;
      if(body.model!==undefined){
        if(!models || mode!=="agent" || (workflow!=="studio"&&(!options.draft||options.exact)) || body.share!==true)
          fail("Choose a provider in Bluedraft for a new draft.",403);
        model=await models.prepare(body.model,body.agent,body.effort);
        if(workflow==="blockout" && !model.send && model.provider==="Codex"){
          const client=model;
          model={...client,send:(prompt,photos,dir,signal,progress)=>sendTurn({work:dir,provider:"Codex",model:client},prompt,photos,signal,progress)};
        }
        if(options.refs.length && !model.images)fail("Choose a model that accepts photos and video previews.",400);
      }
      const provider=model?.provider||options.agent;
      if (mode==="agent" && (!provider || body.agent!==provider || body.share!==true)) fail("Confirm the configured agent and its access.",403);
      if(mode==="source" && options.draft) fail("A saved blueprint is required.");
      if(["photo","form"].includes(mode) && (!options.draft||options.exact)) fail("Use an editable draft for a preliminary study.");
      const changes=String(body.changes||"").trim().slice(0,1800);
      const base=options.draft?null:await packSource(p);
      if (closing || options.revision!==snapshot(p).revision || busy(jobs.get(p.id))) fail("Refresh the project before starting.");
      work=fs.mkdtempSync(path.join(os.tmpdir(),"bd-session-"));
      const assets=new Set();
      function input(rel,data){
        if (path.isAbsolute(rel) || rel.split(/[\\/]/).some(s=>!s||s.startsWith("."))) fail("Invalid source filename.");
        const file=path.join(work,rel);
        fs.mkdirSync(path.dirname(file),{recursive:true});
        fs.writeFileSync(file,data,{mode:0o600});
        assets.add(rel);
      }
      for(const f of base?.files||[]) input(f.path,Buffer.from(f.data,"base64"));
      for(const rel of [draftFile,"evidence.json","refs/source-probe.json","refs/source.glb",...options.refs.map(n=>"refs/"+n)]) {
        if(!assets.has(rel)&&fs.existsSync(path.join(p.dir,rel))) input(rel,fs.readFileSync(regular(p.dir,rel)));
      }
      if(mode==="form") {
        for(const [file,text] of Object.entries(formStudy(body.form))) input(file,text);
      }
      const outline=mode==="photo" || (mode==="agent" && body.useOutline===true);
      if(outline){
        if(!options.draft || !options.spatial || !options.refs.includes(body.source) || !allowsOutline(options.scope))
          fail("Check a single subject outline before building.");
        const scale=read(regular(p.dir,"spatial/decisions.json"))?.answers?.scale;
        if(scale?.choice==="set_width" && !outlineScaleMatches(options.scope,scale.width_mm))
          fail("Check the photo width against the edited brief.");
        for(const file of evidenceFiles) input(file,fs.readFileSync(regular(p.dir,file)));
      }
      const intent=read(path.join(work,draftFile));
      const root=base?.root||"root.bp.toml";
      if(path.basename(root)!==root || !root.endsWith(".bp.toml")) fail("Use a top-level blueprint.");
      // Check the source before reserving an iteration. Copy the exact bytes we checked.
      const prior=base&&mode==="agent"?parentReceipt(p.dir,true):undefined;
      if(body.keepShape&&prior?.hash!==body.keepShape)fail("The saved shape changed. Reopen Build to review the source.");
      let guidance;
      if(body.projectGuidanceKey!==undefined){
        if(workflow!=="studio"||mode!=="agent"||typeof body.projectGuidanceKey!=="string"||body.share!==true)
          fail("Review the selected project context before sending it.");
        guidance=projectGuidance?.(p.id);
        if(!guidance||guidance.key!==body.projectGuidanceKey)fail("Project conventions changed. Reopen Build to review them.");
      }
      let referenceMotion;
      if(body.useReferenceMotion===true&&options.draft&&mode==="agent"&&workflow==="studio"&&
         options.scope?.motion!=="fixed"&&options.scope?.photoTarget!=="style"){
        referenceMotion=motionHint?.(p.id);
      }
      const target=base ? iterate(p,{base,sourceOnly:true,label:changes.slice(0,80)||(mode==="agent"?"Review changes":"Local rebuild")}) : p;
      const job={workflow,callLimit,probeBin:bin,guidanceKey:guidance?.key,priorUsage:previousUsage(options.run?.usage),audit:[],turn:0,selectedMemory:Array.isArray(intent?.intake?.memory)?intent.intake.memory.filter(note=>typeof note==="string"&&note.length<=700&&options.brief.includes(note)).slice(0,3):[],
        id:target.id,parent:base?p.id:null,key,dir:target.dir,mode,root,work,assets,newIteration:!!base,source:body.source,exact:options.exact,startedAt:new Date().toISOString(),runId:randomUUID(),
        model,modelId:model?.id,modelName:model?.name,provider:model?.provider,effort:model?.effort,
        brief:options.brief,stage:0,existing:new Set(fs.readdirSync(target.dir)),
        request:{schema:"bluedraft.build-request.v1",...(guidance?{projectConventions:guidance.text}:{}),...(body.keepFinish?{keepFinish:true}:{}),...(body.keepShape?{keepShape:body.keepShape}:{}),name:p.displayName||p.name,root,brief:options.brief,
          ...(referenceMotion?{referenceMotion}:{}),
          photos:options.refs.map(f=>"refs/"+f),pins:options.pins,changes,scope:options.scope,
          objective:intent?.objective,outline:outline?"refs/"+body.source:null,
          references:options.refs.map(file=>{
            const r=intent?.references?.find(ref=>ref.file===file);
            return {file:"refs/"+file,subject:r?.subject||"unknown",view:r?.view||"unknown",...referenceIntent(r)};
          })}};
      if(base) {
        for(const rel of assets) {
          if(!rel.startsWith("refs/") && rel!==draftFile && rel!=="evidence.json") continue;
          const dest=path.join(job.dir,rel);
          fs.mkdirSync(path.dirname(dest),{recursive:true});
          if(!fs.existsSync(dest))fs.copyFileSync(regular(work,rel),dest,fs.constants.COPYFILE_EXCL);
        }
      }
      if(prior)job.parentClay=writeParentClay(job.dir,prior);
      if(prior&&workflow==="studio"&&job.newIteration){
        try{
          const saved=history.current(p);
          if(saved?.clayEvidence?.hash===prior.hash){
            job.parentEvidence=saved.clayEvidence;
            if(saved.finishEvidence){
              job.parentFinish={
                source:saved.finishEvidence.proof?.source||saved.source||null,
                marks:saved.finishEvidence.marks,
                bindings:saved.finishEvidence.bindings,
              };
            }
          }
        }catch{/* A changed parent must be compiled from the current source. */}
      }
      if(job.request.keepShape && job.parentClay?.hash!==job.request.keepShape)
        fail("The saved shape changed. Reopen Build to review the source.");
      if(job.request.keepFinish||job.request.keepShape)job.finishLock=finishLock(work);
      job.inputs=inputsDigest(job.dir);
      const old=read(receipt(job.id));
      jobs.set(job.id,job);
      job.state="running";
      model?.remember();
      event(job,1,"concept",model?model.label+" · Preparing the editable design":mode==="agent"?"Agent preparing the editable design":"Preparing the approved inputs");
      if(!base&&options.run?.recoverable&&old?.checkpoint)checkpoints.remove(p.id,old.checkpoint);
      handed=true;
      run(job,signal=>preview(job,signal));
      return published(job);
    } finally {
      if(work&&!handed) {
        for(const [id,job] of jobs)if(job.work===work)jobs.delete(id);
        fs.rmSync(work,{force:true,recursive:true});
      }
    }
  }
  // Restore a private draft locally. Refreshing, reopening and even this
  // explicit recovery action must not wake a provider or send a photo.
  function recover(p,body){
    const saved=read(receipt(p.id));
    if(!saved?.checkpoint||p.archived||saved.runId!==body.runId||!status(p)?.recoverable||
       starts.has(p.id)||jobs.has(p.id))fail("This checkpoint is no longer available.");
    let job;
    try{
      job=checkpoints.load(saved,p);
      ensureInputs(job);
      if(job.workflow==="studio"){
        job.audit.push({tool:"restored",turn:job.turn});
        if(saved.state!=="clay"||saved.finishPaused){
          delete job.pendingSurface;
        job.finishPaused=true;
          job.atLimit=false;
        }
      }
      job.studies=saved.studies;
      job.message=job.finishPaused?"Finishing stopped. Review the saved shape before trying again.":"Clay restored. Review the shape before continuing.";
      save(job);
      jobs.set(p.id,job);
      return {run:published(job)};
    }catch{
      if(job)fs.rmSync(job.work,{recursive:true,force:true});
      fail("The saved shape or its sources changed. Review this project before starting again.");
    }
  }
  async function request(id,local,body) {
    if(closing)fail("Bluedraft is closing.",503);
    const p=find(id);
    if(!p) fail("Unknown project.",404);
    if(!body){
      const value=info(p,local);
      if(local&&value.available&&value.run?.state==="done"){
        try{value.sourceHistory=history.list(p)}catch{/* A changed model cannot restore an old source list. */}
      }
      return value;
    }
    if(!local || body.token!==session) fail("Open Bluedraft on the host computer to control builds.",403);
    if(body.action==="recover")return recover(p,body);
    if(body.action==="restoreSource"){
      if(!info(p,true).available||busy(jobs.get(id))||starts.has(id)||p.archived||!p.tomlFile||body.revision!==snapshot(p).revision)
        fail("Refresh this version before restoring an earlier source.");
      starts.set(id,{key:"restoreSource"});
      try{return await history.restore(p,body.sourceKey,iterate,find,refresh)}
      finally{starts.delete(id)}
    }
    if(body.action==="start") return {run:await start(p,body)};
    if(body.action==="revise") return revise(p,body);
    const job=jobs.get(id);
    if(!job||job.runId!==body.runId||!busy(job)) fail("This build is no longer active.");
    if(job.state==="clay" && body.action!=="cancel" && body.reviewHash!==job.reviewHash)
      fail("The clay changed. Check the current shape before continuing.");
    if(job.fitBusy){
      if(body.action==="cancelFit"){job.fitBusy.abort();return {run:published(job)}}
      fail("A comparison is running. Stop the comparison first.");
    }
    if(body.action==="compareReferences"||body.action==="applyReferenceFit"){
      const controller=new AbortController();
      job.fitBusy=controller;
      const signal=AbortSignal.any([controller.signal,job.controller.signal,AbortSignal.timeout(150000)]);
      const ensureFit=()=>{
        signal.throwIfAborted();
        ensureInputs(job);
        if(job.referenceScopeHash!==hash(JSON.stringify(currentMemoryOwner(job)))||
           (job.request.referenceMotion&&job.request.referenceMotion!==motionHint?.(job.id))||
           (job.guidanceKey&&job.guidanceKey!==projectGuidance?.(job.parent||job.id)?.key))
          fail("Reference permissions changed. Reopen the build.");
        if(openPins(job.dir).length)fail("Review the open pins before comparing.");
        if(closing||jobs.get(id)!==job||job.reviewHash!==body.reviewHash||job.state!=="clay")
          fail("The comparison expired. Reopen the current clay.");
      };
      const host={bin,brain,build,signal,ensure:ensureFit,
        trace:()=>job.audit.push({tool:"references.probe.rejected",reason:"native_check_failed"}),
        cli:(j,args)=>runTool(bin,args,j.work,signal),
        restore:()=>checkpoints.load(job,job,job),
        archive:async next=>{
          const original={...job,sourceHistory:[...(job.sourceHistory||[])]};
          await history.archive(original,{assessment:job.clayEvidence,hash:job.reviewHash});
          next.sourceHistory=original.sourceHistory;
        },
        adopt(next,rel){
          ensureFit();
          next.templateHash=solveTemplate(fs.readFileSync(regular(next.work,next.root),"utf8"));
          presentClay(next,rel);
          jobs.set(id,next);
          fs.rmSync(job.work,{recursive:true,force:true});
        }};
      try{
        ensureFit();
        if(body.action==="compareReferences"){
          delete job.fitProposal;
          const referenceFit=await compareReferences(job,host);
          ensureFit();
          return {run:published(job),referenceFit};
        }
        await applyReferenceFit(job,host,body.proposal);
        return {run:published(jobs.get(id))};
      }catch(error){
        delete job.fitProposal;
        if(signal.aborted)fail("Comparison stopped. The original clay is unchanged.");
        if(error.status===409)throw error;
        fail("Could not verify a reference comparison. The original clay is unchanged.");
      }finally{delete job.fitBusy}
    }
    if(body.action==="undoClay"&&job.state==="clay"&&job.workflow==="studio"){
      const previous=job.undoKeys?.at(-1);
      if(!previous||!job.checkpoint)fail("No previous clay is available.");
      const restored=restoreClay(job,previous,"Previous clay restored. Review the shape before continuing.");
      resolveOutcomes(job,brain,correctionOwner,"rejected","clay","User undid this adjustment");
      return {run:published(restored)};
    }
    if(job.restored&&job.modelId&&!job.model&&body.action!=="cancel"){
      if(!["approve","retryFinish","adjust"].includes(body.action)||body.share!==true||body.consent!==true)
        fail("Confirm the provider and its access to the saved brief before continuing.",403);
      ensureInputs(job);
      const model=await models.prepare(job.modelId,job.provider,job.effort);
      if(closing||jobs.get(id)!==job||job.state!=="clay"||job.reviewHash!==body.reviewHash)fail("Check the latest review.");
      ensureInputs(job);
      if(model.id!==job.modelId||model.provider!==job.provider||model.effort!==job.effort||(!model.images&&job.request.photos.length))
        fail("The saved model or effort is unavailable. Review your provider before restarting.");
      job.model=model;
    }
    if(body.action==="cancel"){
      if(job.state==="clay") end(job,"cancelled","Build stopped at clay. Your preview is saved.");
      else { job.state="cancelling";job.controller.abort(); }
    } else if(body.action==="approve" && job.state==="clay" && !job.finishPaused) {
      if(job.atLimit){
        if(body.share!==true||body.consent!==true)fail("Confirm the additional model calls before finishing.",403);
        job.atLimit=false;
        job.turn=0;
        job.audit.push({tool:"continue",phase:"finish"});
      }
      run(job,()=>finish(job));
    } else if(body.action==="retryFinish" && job.state==="clay" && job.finishPaused && body.share===true && body.consent===true) {
      ensureInputs(job);
      job.finishPaused=false;
      job.turn=0;
      job.audit.push({tool:"resume",phase:"finish"});
      run(job,()=>finish(job));
    } else if(body.action==="adjust" && job.state==="clay" && job.mode==="agent" && body.share===true) {
      const pins=openPins(job.dir);
      if(body.pinRevision!==undefined&&body.pinRevision!==pinState(pins).pinRevision)
        fail("The notes changed. Check the new pin count before sending your changes.",409);
      const changes=String(body.changes||"").trim().slice(0,1800);
      if(!changes&&!pins.length) fail("Add a change request or a pin.",400);
      if(job.workflow==="studio"){
        ensureInputs(job);
        if(!job.checkpoint)fail("The clay could not be saved. Make a fresh version before adjusting.");
        if(hash(fs.readFileSync(regular(job.dir,job.preview)))!==job.reviewHash)fail("Review the latest clay first.");
        job.approvedChanges=authorizeChanges(job.protectionOptions,body.exceptions);
        job.adjusting=true;
        delete job.finishEvidence;
      }
      job.request={...job.request,changes,pins};
      if(job.workflow==="studio"){job.turn=0;job.finishPaused=false;job.atLimit=false;delete job.guidance;delete job.nextCrops}
      job.state="running";
      event(job,1,"concept","Updating the design from your feedback");
      run(job,signal=>preview(job,signal));
    } else fail("Review the current checkpoint first.");
    return {run:published(job)};
  }
  return {
    request,
    privateReview(p){return history.review(p)},
    currentHistory(p){return p?history.current(p):null},
    localHistory(p){try{return history.list(p)}catch{return []}},
    reviewOutcome(id,verdict){
      try{
        const record=history.current(find(id));
        if(!record||!["approved","changes"].includes(verdict))return;
        resolveOutcomes({...record,audit:[]},brain,correctionOwner,verdict==="approved"?"accepted":"rejected",
          "finish",verdict==="approved"?"Owner approved the finished version":"Owner requested changes");
      }catch{/* A stale history can never authorize learning. */}
    },
    rememberOutcome(id,{proposalId,memoryScope,consent}={}){
      if(consent!==true||!["project","personal"].includes(memoryScope)||!proposalId)
        fail("Explicit consent and memory scope are required to remember a verified Studio improvement.");
      const p=find(id);
      const record=p?history.current(p):null;
      if(!record)fail("The current Studio build evidence no longer matches disk.");
      const owner=correctionOwner?.(record.parent||p.id);
      if(!owner||!brain?.partMemory?.isEnabled(owner))
        fail("Learning is paused for this project.");
      const item=(record.pendingOutcomes||[]).find(x=>x.proposalId===proposalId);
      if(!item||item.serverVerified!==true||item.measuredEffects?.improved!==true)
        fail("Only server-verified improving before/after Studio evidence can be remembered.");
      const result=resolveOutcomes({...record,reviewHash:record.clayEvidence?.hash,audit:[]},brain,correctionOwner,"accepted",
        item.phase,"Owner explicitly opted in to remember verified Studio improvement",
        {consent:true,memoryScope,proposalId});
      if(result.errors.length){
        fail(result.errors[0].message||"Could not record this verified improvement.");
      }
      const promoted=result.promoted.find(x=>x.proposalId===proposalId);
      if(!promoted||!promoted.learnedRecipe){
        const skipReason=result.skipped.find(x=>x.proposalId===proposalId)?.reason||"not_promoted";
        fail(`Could not remember this verified improvement (${skipReason}).`);
      }
      return {
        remembered:true,
        proposalId,
        memoryScope,
        outcomeId:promoted.outcomeId,
        learnedRecipe:promoted.learnedRecipe,
      };
    },
    close(){
      closing=true;
      const pending=[];
      for(const job of jobs.values()) {
        if(job.state==="clay"&&job.checkpoint) {
          job.detached=true;
          save(job);
          jobs.delete(job.id);
          fs.rmSync(job.work,{force:true,recursive:true});
        }else if(job.state==="clay")end(job,"cancelled","Server closed at clay review.");
        else {
          if(job.checkpoint&&job.state!=="cancelling")job.detached=true;
          job.controller.abort();
          pending.push(job.finished);
        }
      }
      return Promise.allSettled(pending);
    },
  };
}
