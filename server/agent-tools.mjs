import {fitGuide,fitSummary,fitProblem,runFitTechnique,checkPredictions,checkBuiltFits} from "./typed-mates.mjs";
import {probeRepair,repairIntent,assertRepairIntent,describeRepair} from "./repair-intent.mjs";
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {libraryQuery} from "@bluedraft/brain/library.mjs";
import {runTool} from "./build-input.mjs";
import {prepareReferenceEvidence} from "./studio-references.mjs";
import {localFile,readSources,checkSource,applyChanges,measureScene,renderArt,allocatePrint,checkSurfaceDensity} from "./agent-source.mjs";
import {bounds,samplePhoto,setLook,calibrate} from "./agent-survey.mjs";
import {surfaces,materialContext,materialRecipe} from "./agent-materials.mjs";
import {sequenceContext,sequenceGuide} from "./agent-sequence.mjs";
import {motionContext,motionGuide} from "./agent-motion.mjs";
import {guideFor,studyPlan} from "./studio-skills.mjs";
import {inspectPhoto} from "./agent-crop.mjs";
import {roomViews,renderRoom} from "./interior-review.mjs";
import {printPlan,checkPhotoBindings} from "./studio-prints.mjs";
import {inspectDetails} from "./agent-review.mjs";
import {beginVerification,endVerification} from "./studio-vision.mjs";
import {planPage,enforceStudioRules} from "./studio-constraints.mjs";
import {neutralize} from "./clay-review.mjs";
import {prepareStudioBrainPlan,reconcileStudioPlanReceipt} from "./brain-studio-plan.mjs";

export const digest=data=>createHash("sha256").update(data).digest("hex");
export {defaultCalls as limit} from "../packages/project-runtime/studio-budget.mjs";
const read=file=>JSON.parse(fs.readFileSync(file,"utf8"));
const clean=s=>s.replace(/(?:\/Users\/|\/private\/|\/tmp\/|\/home\/)[^\s"'<>]+\//g,"…/").slice(0,2400);
const json=JSON.stringify;
export function library(query){
  try{
    const {entries}=libraryQuery(String(query).slice(0,1200),{limit:4});
    return entries.map(({id,title,summary,body,avoid,tags})=>({id,title,tags,summary,body:body?.slice(0,700),avoid:avoid?.slice(0,2)}));
  }catch{return []}
}
const docs=fs.readFileSync(new URL("../plugin/skills/bluedraft-studio/SKILL.md",import.meta.url),"utf8");
const guide=name=>fs.readFileSync(new URL("../plugin/skills/bluedraft/"+name+".md",import.meta.url),"utf8");
const fullSkill=[guide("SKILL"),docs].join("\n");
const views=["refs/agent-clay.png","refs/agent-finish.png"];

const skill=[
  "Use the native Studio tools in this contract. Inspect skill for the full CLI reference on demand.",
  "Build a grounded editable assembly, preserve occlusion and room enclosure unless a cutaway was requested. Change the camera to see inside. Keep real openings, overlaps, proportions and wear from the reference.",
  "Plan UVs, separate optical/emissive materials and preserve visible graphics from the beginning. Bind every cropped decal in the recipe. For a large flat print with dedicated UVs use styles.<id>.base_color_map, part_styles and exclude_from_atlas. For curved surfaces use projected decals. Inspect orientation in the baked view.",
  "Clay verifies geometry first. Strict texture checks run at finish. Resolve defects without removing requested details. Report uncertainties and approximations."
].join("\n");
// A rejected sheet is diagnostic only. Never approve it as a successful preview.
export async function renderSurvey(work,photo,render){
  if(!views.includes(photo))throw Error("Unexpected survey filename.");
  const dst=localFile(work,photo);
  if(fs.existsSync(dst))fs.unlinkSync(dst);
  try{return await render()}
  catch(error){
    if(/^Jolteon preview failed\. - VIS_OK: hero /.test(error.message??"")){
      try{
        const file=localFile(work,photo);
        const stat=fs.lstatSync(file);
        if(stat.isFile()&&stat.size<8*1024*1024){
          const bytes=fs.readFileSync(file);
          const {default:sharp}=await import("sharp");
          const image=sharp(bytes,{limitInputPixels:1120*1120,failOn:"warning"});
          const data=await image.metadata();
          if(data.format==="png"&&data.width===data.height&&[1024,1120].includes(data.width)){
            await image.resize(8,8).raw().toBuffer();
            error.survey={photo,image:digest(bytes)};
          }
        }
      }catch{/* No complete diagnostic. Preserve the original rendering error. */}
    }
    throw error;
  }
}
const verificationFiles=["verify_geo.json","verify_geo_final.json","verify_tex.json"];
function stamp(work,name){
  const s=fs.lstatSync(path.join(work,name),{bigint:true,throwIfNoEntry:false});
  return s?.isFile()&&s.nlink===1n?[s.dev,s.ino,s.ctimeNs,s.mtimeNs,s.size].join(":"):undefined;
}
// A rejected native build may still have produced a valid assembly. Only
// the new geometry report can bind it to this compile. Its
// contours belong in Drawing, never as reviewable clay or an accepted build.
export function observedDrawing(work,geo){
  try{
    if(!geo?.glb_path||!Number.isSafeInteger(geo.mesh_count)||geo.mesh_count<1)return;
    const rel=path.relative(work,path.resolve(work,geo.glb_path));
    if(!/^[a-zA-Z0-9_. ~-]+_raw\.glb$/.test(rel))return;
    const file=localFile(work,rel);
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.nlink!==1||stat.size<20||stat.size>16*1024*1024)return;
    const bytes=fs.readFileSync(file);
    if(bytes.toString("ascii",0,4)!=="glTF"||bytes.readUInt32LE(4)!==2||
       bytes.readUInt32LE(8)!==bytes.length||digest(bytes)!==geo.glb_sha256)return;
    return rel;
  }catch{ /* Keep the original build failure. */ }
}
function report(work,file){
  const f=path.join(work,file);
  if(!fs.existsSync(f))return;
  const native=read(f);
  const {passed,defects,mesh_count,watertight_meshes,total_tris,material_count,draw_calls}=native;
  const bpFile=path.join(work,"blueprint.json");
  const fits=file.startsWith("verify_geo") ?
    fitSummary(fs.existsSync(bpFile) ? read(localFile(work,"blueprint.json")) : {},native) : undefined;
  return {passed:fits?.attention ? false : passed,...(fits?{fits}:{}),mesh_count,watertight_meshes,total_tris,material_count,draw_calls,
    defects: Array.isArray(defects)?defects.filter(d=>d.severity!=="P2").slice(0,10):[]};
}

// One protocol on all clients, including clients which do not support native
// function calls. All argument construction stays here. No arbitrary commands,
// MCP connections, output paths or approvals come from a model.
export function agentTools(job,{bin,brain=null,signal,build,notify,checkpoint,toolRunner=runTool}){
  const {work,root,request}=job;
  const tools=job.audit;
  let lastFitModel;
  const invoke=(command,args,input="")=>toolRunner(command,args,work,signal,input);
  const cli=(...a)=>invoke(bin,a);
  const record=(tool,fields={})=>tools.push({tool,turn:job.turn||0,...fields});
  async function mcp(name,args){
    const messages=[{id:1,method:"initialize",params:{protocolVersion:"2024-11-05",capabilities:{},clientInfo:{name:"Companion",version:"1"}}},
      {method:"notifications/initialized"},{id:2,method:"tools/call",params:{name,arguments:args}}];
    const raw=await invoke("bluedraft-mcp",[],messages.map(m=>json({jsonrpc:"2.0",...m})).join("\n")+"\n");
    const reply=raw.trim().split("\n").map(r=>JSON.parse(r)).find(r=>r.id===2);
    const text=reply?.result?.content?.[0]?.text;
    if(!text||reply.result.isError)throw Error(clean(text||"No response from BlueDraft MCP."));
    record("mcp."+name);
    return text;
  }
  async function context(){
    const studies=studyPlan(request);
    const libraryNotes=library([request.idea||request.brief.split("Requested detail")[0],request.scope?.movingParts,request.changes].filter(Boolean).join(" "));
    record("skill.selection",{studies:studies.map(({id,title})=>({id,title})),digest:digest(json(studies))});
    record("brain.brief",{patterns:libraryNotes.map(n=>n.id),selected:job.selectedMemory?.length||0});
    const [schema,sculta,curves,deform]=await Promise.all([
      cli("schema","--compact"),invoke("sculta",["spec"]),invoke("sculta",["spec","--topic","curves"]),invoke("sculta",["spec","--topic","deform"])]);
    record("skill.bluedraft-studio",{digest:digest(skill)});
    const materials={...materialContext(request.brief),...bounds};
    const survey=[];
    for(let i=0;i<Math.min(request.photos.length,4);i++){
      signal.throwIfAborted();
      try{
        survey.push(await samplePhoto(job,{photo:i+1,grid:3},study=>record("sample_photo",{photo:i+1,grid:3,study})));
      }catch{survey.push({photo:i+1,unavailable:true})}
    }
    materials.photoMeasurements=survey;
    record("brain.surfaces",{families:materials.suggestions.map(s=>s.id),presets:materials.platePresets.length});
    const motion=motionContext(request);
    if(motion.requested)record("skill.motion",{kinds:motion.suggestedKinds});
    const sequences=sequenceContext(request);
    if(sequences.requested)record("skill.sequences");
    let brainPlan = null;
    try {
      const privScope = job.workspace || null;
      const privSpace = job.spaceProject || null;
      const brainScope =
        privScope && privSpace && !["global", "all"].includes(String(privScope).toLowerCase())
          ? { ...job.brainOwner, scope: privScope, spaceProject: privSpace }
          : null;
      const primaryRef=request.references?.[0];
      const nonGeometry=request.scope?.photoTarget==="style"||primaryRef&&(primaryRef.clipId||primaryRef.region||
        (primaryRef.role&&!["structure","dimension"].includes(primaryRef.role))||["detail","context"].includes(primaryRef.view));
      const prepared = await prepareStudioBrainPlan({ work, request:nonGeometry?{...request,photos:[]}:request, brain, brainScope });
      try{
        const evidence=await prepareReferenceEvidence(job,{invoke,bin,brain,brainScope,primary:prepared,library,signal});
        if(evidence){
          materials.references=evidence.guide;
          if(request.photos.length>1||nonGeometry){
            const plan=evidence.plan.component_plan;
            if(plan){
              job.brainVision=null;
              job.brainPlan=plan;
              job.brainPlanSummary=brainPlan=evidence.plan.plan_digest_compact;
              job.brainPlanOrigin="reference-manifest";
            }
          }
        }
      }catch(error){
        signal?.throwIfAborted();
        record("references.unavailable",{reason:String(error.message).slice(0,140)});
        job.referenceLine="Reference analysis unavailable. Check proportions in the preview.";
      }
      // Reject invalid or stale plans — never inject unverified/stale plans into Studio authoring!
      if (job.brainPlanOrigin==="reference-manifest"){ record("brain.component_plan",{origin:"reference-manifest",bounded:true,plan_digest:job.brainPlan.plan_digest}); }
      else if (prepared?.plan && prepared.binding?.valid === true && !prepared.stale) {
        job.brainVision = prepared.vision || null;
        job.brainPlan = prepared.plan;
        job.brainPlanSummary = prepared.summary;
        job.brainPlanOrigin = prepared.origin;
        brainPlan = prepared.summary;
        record("brain.component_plan", {
          plan_id: prepared.plan.plan_id,
          plan_digest: prepared.plan.plan_digest?.slice(0, 16) || null,
          origin: prepared.origin,
          entities: prepared.plan.entities?.length || 0,
          relations: prepared.plan.relations?.length || 0,
          stale: false,
          bounded: true,
        });
      } else if (prepared?.plan) {
        record("brain.component_plan_rejected", {
          plan_id: prepared.plan.plan_id,
          origin: prepared.origin,
          stale: Boolean(prepared.stale),
          reasons: prepared.binding?.reasons || ["invalid_or_stale_plan"],
        });
      }
    } catch { /* Never block Studio context if optional local perception fails */ }
    const fitSchema=schema.includes("peg_socket")&&schema.includes("seat_face") ? schema+"\n"+fitGuide : schema;
    return {skill,sculta,curves,deform,materials,schema:fitSchema,libraryNotes,studies,motion,sequences,brainPlan};
  }
  // A failed constraint is the input to the repair broker. Still require
  // native source validation before read-only diagnosis, and never let a
  // diagnostic result stand in for the strict preflight on the build path.
  async function preflight(inspectOnly=false){
    try{return await cli("build",root,"--native-only","--strict","--preflight","--json");}
    catch(failure){
      signal?.throwIfAborted();
      await cli("build",root,"--native-only","--preflight","--json");
      const current=JSON.parse(await mcp("load_solve",{spec:root}));
      if(current.passed!==false||!current.constraints?.some(c=>!c.passed))throw failure;
      const hint=protect(current);
      if(inspectOnly)return;
      const issue=fitProblem(current);
      if(issue||hint)throw Error([issue,hint&&"The assembly constraints did not pass. "+hint].filter(Boolean).join("\n"));
      throw failure;
    }
  }
  async function query(action){
    switch(action.tool){
      case "verify_fit":{
        // The selected artifact comes from a successful host build or the
        // approved checkpoint. Ignore any model-supplied path, pose or hash.
        const {file,hash}=lastFitModel||{file:job.preview,hash:job.reviewHash};
        if(!hash||!file?.endsWith(".glb"))throw Error("Build the assembly before checking the fit.");
        const current=()=>digest(fs.readFileSync(localFile(work,file)));
        if(current()!==hash)throw Error("The checked model changed. Build it again.");
        checkInputs();
        await preflight(true);
        const bp=JSON.parse(await mcp("load_solve",{spec:root}));
        if(!bp.mates?.length)throw Error("Declare a static fit in the blueprint first.");
        const {geo}=JSON.parse(await mcp("verify",{spec:root,glb:file,mode:"geo"}));
        if(current()!==hash||geo?.glb_sha256!==hash||geo.spec_hash!==bp.spec_hash)
          throw Error("The model or blueprint changed during verification.");
        const fits=fitSummary(bp,geo,hash);
        record("bluedraft.verify_fit",{hash,count:fits.total});
        return {passed:bp.passed===true&&geo.passed===true&&!fits.attention,fits};
      }
      case "mate_technique":{
        const sample=await runFitTechnique(action.kind,bin,signal);
        record("brain.mate_technique",{kind:sample.kind,digest:sample.digest});
        return sample;
      }
      case "brain_search":{
        record("brain.search");
        return {patterns:library(action.query),approved:job.selectedMemory||[],surfaces:materialContext(action.query).suggestions};
      }
      case "brain_plan":{
        record("brain.plan_inspect");
        if(action.cursor!==undefined&&job.brainPlan)return planPage(job.brainPlan,action.cursor);
        return {plan:job.brainPlanSummary??null,origin:job.brainPlanOrigin??null,
          receipt:job.brainReceipt?{applied:job.brainReceipt.applied_ids?.length,rejected:job.brainReceipt.rejected_ids?.length}:null,
          bounded:true};
      }
      case "photo_crop":{
        const item=await inspectPhoto(job,action,signal);
        const {rel,...info}=item;
        (job.nextCrops??=[]).push(rel);
        record("photo_crop",info);
        return {...info,attachment:job.nextCrops.length,derivedFrom:"approved photo"};
      }
      case "sequence_guide":record("sequence_guide");return sequenceGuide(action.query);
      case "motion_guide":record("motion_guide");return motionGuide(action.query);
      case "study":return guideFor(action.query);
      case "sample_photo":{
        const data=await samplePhoto(job,action);
        record("sample_photo",{photo:data.photo});
        return data;
      }
      case "material_catalog":return {...materialContext(request.brief),...bounds};
      case "material_recipe":record("material_recipe");return materialRecipe(action.preset,signal);
      case "skill":return action.query==="commands"?guide("commands"):fullSkill;
      case "reports":{
        const reports=["verify_geo.json","verify_tex.json","verify_mech.json"].map(file=>report(work,file));
        const final=report(work,"verify_geo_final.json");
        if(final?.fits)reports.push({export:final});
        return reports;
      }
      case "schema":return (await mcp("schema",{search:String(action.query||"").slice(0,80)})).slice(0,6500);
      case "kit":await cli("kit","--out","kit.sculta");record("bluedraft.kit");return (await cli("schema","--compact")).split("## Sculta Kit").at(-1).split("## Mandatory")[0];
      case "spec":{
        if(!["deform","uv","scene","curves","remesh"].includes(action.query))throw Error("Use deform, uv, scene, curves or remesh.");
        return invoke("sculta",["spec","--topic",action.query]);
      }
      case "read":{
        const sources=readSources(work);
        if(!Object.hasOwn(sources,action.path))throw Error("Unknown source file.");
        return sources[action.path].slice(Math.max(0,Number(action.start)||0),Math.max(0,Number(action.start)||0)+24000);
      }
      case "probe_repair":{
        await preflight(true);
        const current=JSON.parse(await mcp("load_solve",{spec:root}));
        if(!Object.hasOwn(current.vars||{},action.variable)||current.vars[action.variable]!==action.from)
          throw Error("The probe must start at the current value of a blueprint variable.");
        const response=await probeRepair(action,async overrides=>JSON.parse(await mcp("try_patch",{spec:root,overrides})));
        record("motion.probe",{variable:action.variable,...response});
        return response;
      }
      case "plan_missing":case "query":case "try_patch":case "load_solve":{
        await preflight(true);
        const args={spec:root};
        if(action.tool==="query")args.request=action.request;
        if(action.tool==="try_patch")args.overrides=action.overrides;
        const text=await mcp(action.tool,args);
        if(action.tool==="load_solve" && text.length>5200){
          const solved=JSON.parse(text);
          const fits=fitSummary(solved);
          if(fits)return json({passed:solved.passed,fail_count:solved.fail_count,fits});
        }
        return text.slice(0,5200);
      }
      default:throw Error("Unsupported tool. Choose design, inspect, or finish.");
    }
  }
  let recentIssues=[];
  function protect(bp,native){
    const repair=repairIntent(bp,native);
    if(!repair)return;
    const prior=job.motionIntent?.guards||[];
    repair.guards=[...prior,...repair.guards.filter(g=>!prior.some(p=>p.id===g.id))];
    job.motionIntent=repair;
    record("motion.repair",{joints:repair.guards.map(g=>g.id),facts:repair.facts});
    return describeRepair(repair);
  }
  async function compile(action,phase){
    recentIssues=[];
    const baked=phase==="finish";
    const locked=request.keepFinish===true;
    lastFitModel=undefined;
    const changes=applyChanges(work,action,locked);
    record("write",{files:changes});
    checkInputs();
    if(action.focus)job.focus=action.focus;
    if(action.look!==undefined)setLook(job,action.look);
    if(locked){
      job.generatedArt=[...job.assets].filter(rel=>/^(?:materials|decals)\//.test(rel));
    }else{
      job.generatedArt=await renderArt(work);
      job.generatedArt.push(...await surfaces(job,action.surfaces,signal));
    }
    const hasModel=fs.existsSync(path.join(work,"studio.model.json"));
    const measured=hasModel&&read(path.join(work,"studio.model.json")).manual!==true&&request.scope?.purpose!=="game";
    if(!locked&&measured&&!baked&&fs.existsSync(path.join(work,"bake_config.json"))){
      const profile=allocatePrint(work);
      if(profile)record("baker.printBudget",profile);
    }
    let measuredScale;
    if(hasModel&&(!baked||changes.some(n=>n.endsWith(".sculta")||n==="studio.model.json"))){
      const ids=await measureScene(work,request,invoke,({scale})=>{measuredScale=scale});
      if(ids)record("sculta.measure",{count:ids.length});
    }
    if(action.calibration!==undefined){
      if(!measured)throw Error("Use calibration only with a measured model.");
      calibrate(job,action.calibration);
    }
    checkInputs();
    const spec=fs.readFileSync(localFile(work,root),"utf8");
    if(job.exact && !/\bevidence\s*=\s*["']evidence\.json["']/.test(spec))throw Error("Preserve the exact evidence binding.");
    if(request.scope?.motion==="movable"&&!/\[\[joints\]\]|sub_blueprint\s*=/.test(spec))throw Error("Add the requested motion.");
    if(!baked)notify(2,"blueprint","Checking the blueprint and assembly");
    await preflight();
    const solved=JSON.parse(await mcp("load_solve",{spec:root,recursive:true}));
    if(solved.passed===false||solved.root_passed===false||solved.all_passed===false){
      const current=solved.constraints?solved:JSON.parse(await mcp("load_solve",{spec:root}));
      const repair=protect(current);
      const issue=fitProblem(current);
      if(issue)throw Error([issue,repair].filter(Boolean).join("\n"));
      const why=repair||JSON.stringify(current.constraints?.filter(c=>!c.passed)??solved.contract_errors??[]).slice(0,1400);
      throw Error("The assembly constraints did not pass. "+why);
    }
    const beforeSolve=beginVerification(work);
    await cli("solve",root,"--recursive","--strict","--out-json","blueprint.json");
    // Mate-free failures may only have a native diagnostic and no drawing.
    // Keep that original error. Fit and motion checks require a solved file.
    const solvedFile=path.join(work,"blueprint.json");
    const blueprint=solved.mates?.length || job.motionIntent || fs.existsSync(solvedFile) ? read(solvedFile) : {};
    checkPredictions(solved,blueprint);
    if(job.motionIntent)assertRepairIntent(blueprint,job.motionIntent);
    if (job.brainPlan) {
      try {
        const bpJson = read(path.join(work, "blueprint.json"));
        const receipt = reconcileStudioPlanReceipt({
          consumer: "full-studio",
          plan: job.brainPlan,
          blueprintJson: bpJson,
          actualChecks: [
            ...(hasModel ? ["sculta_measure"] : []),
            "bluedraft_preflight",
            "bluedraft_load_solve",
            "bluedraft_solve",
          ],
        });
        job.brainReceipt = receipt;
        record("brain.plan_receipt", {
          plan_id: receipt.plan_id,
          applied: receipt.applied_ids.length,
          rejected: receipt.rejected_ids.length,
          stale: receipt.stale_plan,
        });
      } catch { /* Keep native solve authoritative */ }
    }
    if(!baked){
      checkpoint("blueprint.json");
      // Share exact linework from the measured solids while the heavier fit
      // and atlas checks run. No clay approval or material preview is implied.
      if(measuredScale!==undefined){
        let outline=".studio.glb";
        if(measuredScale!==1){
          // The first evaluation precedes calibration. Only display geometry
          // from a new evaluation with the same scale as the solved drawing.
          outline=".studio-drawing.glb";
          fs.rmSync(path.join(work,outline),{force:true});
          try{
            await invoke("sculta",["eval","--strict","--no-fs","--scene","--out",outline,"root.sculta"]);
          }catch{
            signal.throwIfAborted();
            outline=undefined;
          }
        }
        if(outline&&fs.existsSync(path.join(work,outline)))
          notify(2,"drawing","Drawing the measured contours",outline);
      }
    }
    notify(baked?4:3,baked?"look_motion":"geometry",baked?"Baking and checking the surfaces":"Checking the shape and fit");
    // Keep the full material verification at finish. A print allocation issue
    // must never prevent inspection of the neutral geometry.
    const printAdvice=fs.existsSync(path.join(work,"bake_config.json"))?
      printPlan(read(path.join(work,"bake_config.json")),read(path.join(work,"blueprint.json"))):undefined;
    if(baked&&!locked&&fs.existsSync(path.join(work,"studio.surfaces.json")))
      checkPhotoBindings(Object.keys(read(path.join(work,"studio.surfaces.json"))),printAdvice||[]);
    if(printAdvice?.length)record("baker.plan",{prints:printAdvice});
    if(job.brainPlan?.hard_rules?.length)
      enforceStudioRules(job.brainPlan,read(path.join(work,"blueprint.json")),printAdvice);
    let result,verification;
    for(let attempt=0; ;attempt++){
      const tex=path.join(work,"verify_tex.json");
      const previous=fs.statSync(tex,{throwIfNoEntry:false})?.mtimeMs;
      const before=verificationFiles.map(name=>stamp(work,name));
      recentIssues=[];
      const beforeVerify=beginVerification(work);
      try{
        result=await build(job,!baked);
        verification=endVerification(work,beforeVerify,beforeSolve);
        break;
      }
      catch(e){
        signal.throwIfAborted();
        recentIssues=verificationFiles.filter((name,i)=>{
          const after=stamp(work,name);
          return after&&after!==before[i];
        });
        if(!baked&&measuredScale===undefined&&recentIssues.includes("verify_geo.json")){
          let rel;
          try{rel=observedDrawing(work,read(path.join(work,"verify_geo.json")))}catch{}
          if(rel)notify(2,"drawing","Draft contours · checks need attention",rel);
        }
        const now=fs.statSync(tex,{throwIfNoEntry:false})?.mtimeMs;
        if(locked||!baked||!measured||attempt>=2||now===undefined||previous===now)throw e;
        const allocation=allocatePrint(work,read(tex).defects||[]);
        if(!allocation)throw e;
        record("baker.printDensity",allocation);
        if(baked)notify(4,"materials","Sharpening printed details and rechecking the surfaces");
      }
    }
    if(baked&&measured&&/max_texel_density_ratio = 8\b/.test(spec)){
      checkSurfaceDensity(read(path.join(work,"bake_config.json")),read(path.join(work,"verify_tex.json")).mesh_metrics);
    }
    const rawFile=result.stages?.find(s=>s.stage==="assemble")?.output||result.final_glb;
    const file=baked?result.final_glb:rawFile;
    const rel=path.relative(work,path.resolve(work,file));
    if(!/^[a-zA-Z0-9_. ~-]+\.glb$/.test(rel))throw Error("Unexpected compiler output.");
    const model=fs.readFileSync(localFile(work,rel));
    const hash=digest(model);
    const fits=checkBuiltFits(work,blueprint,verification,rawFile,hash);
    if(fits){
      lastFitModel={file:rel,hash};
      record("bluedraft.static_fits",{hash,count:fits.total});
    }
    if(baked && digest(fs.readFileSync(localFile(work,job.preview)))!==job.reviewHash)throw Error("Reviewed geometry changed. Request a new clay review.");
    record(baked?"bluedraft.bake":"bluedraft.clay",{hash});
    notify(baked?4:3,baked?"materials":"geometry",baked?"Rendering the finished surfaces":"Rendering the clay for comparison",rel);
    const photo=views[Number(baked)];
    fs.mkdirSync(path.join(work,"refs"),{recursive:true});
    const image=localFile(work,photo);
    if(request.photos.includes(photo))throw Error("Reference name conflicts with the preview.");
    const room=request.scope?.photoTarget==="scene"?roomViews(read(path.join(work,"blueprint.json")),request.scope):[];
    if(!baked)await neutralize(model,path.join(work,".studio-clay.glb"),{preserveWorld:!!room.length});
    if(room.length)record("interior.cameras",{room});
    const stats=await renderSurvey(work,photo,()=>room.length?
      renderRoom(work,baked?rel:".studio-clay.glb",photo,room,invoke,signal):invoke("jolteon",["render",baked?rel:".studio-clay.glb","--backend","gpu","--mode","fast","--res","1120x1120","--sheet","4view","--out",photo]));
    const bytes=fs.readFileSync(image);
    record("jolteon."+phase,{model:hash,image:digest(bytes)});
    const details=await inspectDetails(job,phase,rel,hash,invoke,signal);
    return {result,rel,hash,photo,details,verification,summary:{phase,...(fits?{fits}:{}),printAdvice,detailViews:details.map(d=>d.id),geo:report(work,"verify_geo.json"),tex:baked?report(work,"verify_tex.json"):undefined,render:clean(stats).slice(0,700)}};
  }
  function checkInputs(){
    for(const [key,v] of Object.entries(readSources(work)))checkSource(key,v);
  }
  function issues(e){
    let issue=clean(e.message||"Compilation failed.");
    // An invalid follow-up patch must never be diagnosed from the last
    // attempt's verification files, even when the work directory is reused.
    const files=recentIssues;
    recentIssues=[];
    for(const file of files){
      let r;try{r=report(work,file)}catch{continue}
      if(r?.fits?.attention)issue="Check the static fit before changing unrelated parts. "+json(r.fits).slice(0,1800)+"\n"+issue;
      if(file==="verify_geo.json"&&r?.passed===false){
        // Preserve the actual compiler failure when no matching solve was produced.
        const solved=path.join(work,"blueprint.json");
        if(fs.existsSync(solved)){
          const directive=protect(read(solved),read(path.join(work,file)));
          if(directive)issue+="\n"+directive;
        }
      }
      if(r?.passed===false||r?.defects.length)issue+="\n"+json(r).slice(0,2000);
    }
    record("correction",{problem:issue.slice(0,260)});
    return issue;
  }
  return {query,context,compile,issues,checkInputs};
}
