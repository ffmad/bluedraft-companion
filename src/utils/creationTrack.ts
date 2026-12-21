import {bindConstruction,passes} from "@bluedraft/brain/construction-score.mjs";
import type { PipelineEvent, ProjectManifest } from "../types";
import { isDebugGlb, primaryBuildAsset, stageAsset, versions } from "./creation.ts";

// Public build stages stay 1..5. The sixth chapter is a presentation cue
// between baked surfaces and verification, never a check on the artwork.
export const chapters = ["Reference","Blueprint","Clay","Materials","Lighting","Reveal"] as const;
export type Pin = {relPath:string; hash:string}
export type Asset = {construction?:PipelineEvent["construction"];url:string; hash?:string; role:string; finish?:PipelineEvent["finish"]}
export type BriefView={file?:string;hash:string;relPath?:string;label:string;view:string};
export type Opening={idea:string;scope:Partial<import("./designScope").DesignScope>;views:BriefView[]};
export type Evidence = {intake?:Opening;source?:Pin; inventory?:Pin; camera?:Pin; swatches?:Array<Pin & {name:string}>; plates:string[]; decals:string[]}
export interface Beat {
  id:string; chapter:number; event:PipelineEvent; ms:number; draftMs?:number; mesh?:Asset; solution?:Asset; priorRoot?:Asset; outline?:Asset;
  recorded?:Asset; evidence?:Evidence; preview:boolean; legacy:boolean; source?:Asset; inventory?:Asset; camera?:Asset;
}
export function pinned(id:string, pin?:Pin|null, role="source"):Asset|undefined {
  if(!pin || typeof pin.relPath!=="string" || !/^[a-f0-9]{64}$/.test(pin.hash)) return;
  const match=/^\.bluedraft-checkpoints\/([a-f0-9]{16}|[a-f0-9]{64})\.(glb|json|png|jpe?g|webp)$/.exec(pin.relPath);
  if (!match || !pin.hash.startsWith(match[1])) return;
  return {url:"/api/file/"+encodeURIComponent(id)+"/"+pin.relPath,hash:pin.hash,role};
}
export function chapterOf(e:PipelineEvent, prior=1){
  if(e.phase==="lighting") return 5;
  // Verification can still be pending or fail after lighting. Preserve its
  // event and reason on the last available view until a result is recorded.
  if(e.stage===5 && (e.status==="error" || e.status==="running")) return Math.min(prior,5);
  if(e.stage===5) return 6;
  if(e.phase==="preparation") return 1;
  return Math.max(1,Math.min(4,e.stage||1));
}
const duration=[0,3200,3100,4300,4400,3500,2700];
const previewEvent=(stage:number,phase:string,message:string):PipelineEvent=>({stage,phase,message,time:"",status:"preview"});

// Full event history for inspection. Playback is a separate view over this log.
export function creationTrack(p:ProjectManifest):Beat[] {
  const pipeline=p.pipeline;
  const run=pipeline?.runId;
  const all=pipeline?.events||[];
  const recordedRun=all.some(v=>v.runId===run);
  const events=all.filter(e=>!run || (recordedRun ? e.runId===run : !e.runId));
  const checkpoints=(pipeline?.checkpoints||[]).filter(c=>!run || !c.runId || c.runId===run);
  const legacy=!events.some(e=>e.producer==="bluedraft-core"||e.evidence||e.evidenceUnavailable);
  const out:Beat[]=[];
  let mesh:Asset|undefined, solution:Asset|undefined, evidence:Evidence|undefined;
  const saved=(stage:number)=>{
    const g=stageAsset(stage,versions(p.glbs||[]));
    return g?{url:g.url,role:"saved"}:undefined;
  };
  const ref=p.refs.find(r=>r.kind==="hero")||p.refs[0];
  function add(e:PipelineEvent,i:number,preview=false) {
    const chapter=chapterOf(e,out.at(-1)?.chapter);
    const cp=checkpoints.find(c=>c.seq===e.seq&&c.seq!=null&&c.runId===e.runId);
    const art=e.artifact||cp;
    const a=pinned(p.id,art,art?.role);
    if(a?.hash&&a.url.endsWith(".glb")){
      const record=bindConstruction(e,a.hash);
      if(record)a.construction=record;
    }
    if(a?.hash&&chapter>=4&&e.finish?.model===a.hash&&a.url.endsWith(".glb"))a.finish=e.finish;
    if(e.evidence) evidence={...e.evidence,
      intake:e.evidence.intake??(!e.evidence.source||e.evidence.source.hash===evidence?.source?.hash?evidence?.intake:undefined),
      source:e.evidence.source||evidence?.source,
      inventory:e.evidence.source?e.evidence.inventory:evidence?.inventory,
      camera:e.evidence.source?e.evidence.camera:evidence?.camera};
    if(chapter===2 && e.phase==="blueprint" && e.status==="running") {mesh=undefined;solution=undefined}
    if(a?.url.endsWith(".json") && chapter===2) solution=a;
    // A measured study can inform the drawing before a successful build.
    // Do not offer it as a clay preview, final asset or approval target.
    const drawing=chapter===2&&e.phase==="drawing"&&a?.role==="drawing"?a:undefined;
    if(a?.url.endsWith(".glb")&&!drawing) mesh=a;
    const currentMesh=mesh||(legacy && !pipeline?.active && chapter>=2 ? saved(Math.max(3,Math.min(chapter,5))):undefined);
    const source=pinned(p.id,evidence?.source)||(legacy && !evidence?.source && ref?{url:ref.url,role:"current reference"}:undefined);
    const item:Beat={
      id:[run||"archive",i,e.seq||0,e.phase,preview].join("/"),chapter,event:e,
      ms:duration[chapter],recorded:a,mesh:drawing||currentMesh,solution,evidence,preview,legacy,source,
      inventory:pinned(p.id,evidence?.inventory,"inventory"),camera:pinned(p.id,evidence?.camera,"camera")
    };
    const prev=out.at(-1);
    if (prev?.chapter===chapter && !art && e.status!=="error") item.ms=chapter===1?600:950;
    if(chapter===2 && !solution && !legacy) item.ms=750;
    if(e.status==="error") item.ms=3000;
    if(e.phase==="assembly" && prev?.mesh?.role==="shell"){
      item.priorRoot=prev.mesh;
      item.ms=2300;
    }
    if(chapter===1){
      if(!source)item.ms=560;
      else if(item.inventory?.url!==prev?.inventory?.url)item.ms=2000;
      else if(!prev?.source)item.ms=1800;
    }
    out.push(item);
  }
  function derived(stage:number,phase:string,msg:string,i:number){add(previewEvent(stage,phase,msg),i,true)}
  if(!events.length && !pipeline?.active) {
    if(ref)derived(1,"reference","Project reference",0);
    if(p.blueprint||saved(3))derived(2,"drawing","Drawing from saved project",1);
    if(saved(3)){
      derived(3,"geometry","Assembly study",2);
      derived(4,"materials","Saved appearance",3);
      derived(4,"lighting","Studio preview",4);
      derived(5,"result","Saved model · no recorded verification",5);
    }
  }
  events.forEach((e,i)=>{
    const ch=chapterOf(e,out.at(-1)?.chapter);
    if(i===0 && ch>1 && (e.evidence?.source || e.evidence?.intake?.idea || (legacy&&ref))){
      evidence=e.evidence;
      derived(1,"reference",(evidence?.source||evidence?.intake?.idea)?"Recorded inputs at build start":"Current project reference",-1);
    }
    if(ch>=3 && !out.some(b=>b.chapter===2) && legacy && (p.blueprint||saved(3))) derived(2,"drawing","Drawing from saved project",i);
    if(ch>=4 && legacy && !pipeline?.active && !out.some(b=>b.chapter===3) && saved(3))derived(3,"geometry","Clay study from saved geometry",i);
    if(ch===6 && e.status==="done" && out.at(-1)?.chapter!==6 && out.at(-1)?.chapter!==5) {
      if(out.at(-1)?.chapter!==4 && (mesh||legacy))derived(4,"materials","Appearance study",i);
      derived(4,"lighting","Studio preview",i);
    }
    add(e,i);
  });
  if(!out.length) derived(1,"reference","Waiting for source evidence",0);
  // When a solve predates its mesh, show dimension lines first. As soon as
  // actual linework is available, associate it only with this solve interval.
  for(let i=0;i<out.length;i++){
    const b=out[i];
    if(b.chapter!==2 || b.event.status==="error") continue;
    for(let j=i+1;j<out.length;j++){
      const next=out[j];
      if(next.event.status==="error" || next.chapter>3 || next.chapter===1 ||
        (next.chapter===2 && next.event.phase==="blueprint" && next.event.status==="running")) break;
      if(!b.mesh && next.chapter===2 && next.recorded?.role==="drawing") b.mesh=next.recorded;
      if(next.solution && !b.solution) b.solution=next.solution;
      // Keep the assembly as the evidence pin. The drawing should lead
      // into the first available shell, before its child meshes arrive.
      if(next.chapter===3 && next.mesh) {
        b.outline ??= next.mesh;
        b.mesh=next.mesh;
      }
    }
  }
  if(legacy){
    // A legacy look event often carried no mesh. Use its following finished
    // revision for an explicitly labelled study, never mistake raw for baked.
    for(const [i,b] of out.entries()){
      if(b.chapter!==4&&b.chapter!==5 || b.event.artifact || b.event.status==="error") continue;
      for(const next of out.slice(i+1)){
        if(next.chapter<4||next.event.status==="error") break;
        if(next.chapter===6&&next.mesh&&next.event.status==="done"){
          b.mesh=next.mesh;b.preview=true;break;
        }
      }
    }
  }
  return out;
}
export async function checkedBytes(asset:Asset,signal?:AbortSignal) {
  const res=await fetch(asset.url,{signal});
  if(!res.ok) throw Error("Missing "+asset.role+" · "+res.status);
  const bytes=await res.arrayBuffer();
  if(asset.hash) {
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("");
    if(hash!==asset.hash) throw Error("Revision mismatch · "+asset.role);
  }
  return bytes;
}

// The study is presentation time inside Blueprint. Keep the full original
// contour stroke and never add a synthetic checkpoint to the project log.
export function withBlueprintStudy(b:Beat,hasSavedLayout:boolean):Beat {
  if(b.chapter!==2 || !b.mesh || b.draftMs || b.event.status==="error" ||
      !(b.solution || (b.legacy && hasSavedLayout)))return b;
  const draftMs=3400;
  return {...b,draftMs,ms:b.ms+draftMs};
}

export function studyFrame(b:Beat,at:number){
  if(!b.draftMs)return;
  const ms=at*b.ms;
  const stroke=Math.max(0,ms-b.draftMs);
  return {ms,ink:stroke/(b.ms-b.draftMs),wipe:Math.min(1,stroke/820)};
}

// The pre-solve beat starts the datum marks. A following solution finishes
// that same drawing. Replay, live arrival and direct seeking share this clock.
export function motionFrame(list:Beat[], i:number, at:number, still=false){
  const beat=list[i], prev=list[i-1];
  const chapter=beat.chapter, partial=!!beat.priorRoot;
  if(beat.event.status==="error"){
    const hold=prev?.mesh && prev.chapter===5 && chapter===4?5:chapter;
    return {chapter:hold,t:1,partial,stationary:true};
  }
  let t=at;
  // Older builds often recorded one drawing with no separate solve.
  // Give it the whole stroke instead of ending at the datum marks.
  const next=list[i+1];
  if(chapter===2 && beat.event.phase==="blueprint" && beat.event.status==="running" &&
    (!beat.mesh || (next?.chapter===2 && next.event.phase==="solve")))
    t=at*.145;
  // A viewer can join at solve without a preceding pre-solve beat. At
  // position zero it must already show the axes while the first mesh loads.
  else if(chapter===2 && (beat.solution || (prev?.chapter===2 && prev.event.phase==="blueprint")))
    t=.145+at*.855;
  return {chapter,t:still?1:t,partial,stationary:still};
}

// Presentation time belongs to visual changes, never to build messages.
// The only split chapter is a genuine partial shell followed by its children.
const chapterMs=[0,2660,2260,3200,3950,2230,1600];

// A boundary is a point on the same clock. Preserve the sub-frame remainder
// without skipping a short beat or advancing beyond an unfinished live view.
export function advanceCreation(beat:Beat,next:Beat|undefined,at:number,ms:number){
  const elapsed=at*beat.ms+ms;
  if(next && elapsed>=beat.ms) return {forward:true,at:Math.min(1,(elapsed-beat.ms)/next.ms)};
  return {forward:false,at:Math.min(1,elapsed/beat.ms)};
}

// One camera move across the material and light changes. The starting and
// ending viewpoints remain exact and are independent of traversal direction.
export function creationCamera(ch:number,t:number,partial=false){
  const ease=(a:number,b:number,x:number)=>{
    const u=Math.max(0,Math.min(1,(x-a)/(b-a)));
    return u*u*(3-2*u);
  };
  const clay=chapterMs[3], lighting=clay+chapterMs[4], reveal=lighting+chapterMs[5];
  const time=ch<=2?0:ch===3?clay*(partial?1:t):ch===4?clay+chapterMs[4]*t:
    ch===5?lighting+chapterMs[5]*t:reveal+chapterMs[6]*t;
  const end=reveal+chapterMs[6];
  const blueprint=partial?0:1-ease(0,clay,time);
  const close=ease(clay*.55,lighting-.35*chapterMs[4],time)*(1-ease(lighting-.35*chapterMs[4],end,time));
  const drift=ease(clay*.85,lighting+.12*chapterMs[5],time)*(1-ease(lighting+.12*chapterMs[5],end,time));
  return {blueprint,close,drift};
}
const glb=(a?:Asset)=>a?.url.endsWith(".glb")?a:undefined;

// Some local producers write ordinary GLBs and progress messages instead of
// checkpoints. Offer fresh, top-level outputs in playback only. Never attach
// them to History, a signed checkpoint or a verification result.
function liveStudy(p:ProjectManifest, log:Beat[]) {
  const pipe=p.pipeline, last=log.at(-1)!;
  const reserved=(producer?:string|null)=>producer==="companion-build"||producer==="bluedraft-core";
  if(!pipe?.active || !last.legacy || last.event.status==="error" || last.event.stage<3 ||
     reserved(pipe.producer) || pipe.hasCheckpoints || pipe.checkpoints?.length ||
     log.some(b=>b.recorded || b.event.artifact || reserved(b.event.producer)))return;

  const attempt=last.event.attempt??pipe.attempt??1;
  const start=log.find(b=>!b.preview && (b.event.attempt??1)===attempt)?.event.time;
  if(attempt>1&&!start)return;
  const blueprint=log.slice().reverse().find(b=>b.chapter===2 && b.event.phase==="blueprint");
  const since=Math.max(Date.parse(start||pipe.startedAt||""),blueprint?Date.parse(blueprint.event.time):0);
  if(!Number.isFinite(since))return;
  const glbs=(p.glbs||[]).filter(g=>!g.name.includes("/")&&!isDebugGlb(g.name)
    && !g.name.startsWith(".") && g.sizeKb>0 && (g.mtimeMs??0)>=since);
  function preview(files:typeof glbs):Asset|undefined{
    const g=primaryBuildAsset({...p,glbs:files});
    if(g)return {role:"preview",url:g.url+(g.url.includes("?")?"&":"?")+"t="+g.mtimeMs};
  }
  const raw=preview(glbs.filter(g=>/(?:^|[._-])(?:raw|assembled)(?=[._-])/i.test(g.name)));
  const baked=preview(glbs.filter(g=>/(?:^|[._-])(?:baked?|animated)(?=[._-])/i.test(g.name)));
  const stem=p.tomlFile?.replace(/\.bp\.toml$/i,"");
  const root=glbs.filter(g=>g.name==="root.glb" || (stem && g.name===stem+".glb"));
  return {clay:raw??baked??preview(root),finish:last.event.stage>=4?baked:undefined};
}

export function creationPlayback(p:ProjectManifest, shownRoot?:string):Beat[] {
  const log=creationTrack(p);
  const last=log.at(-1)!;
  const failed=last.event.status==="error";
  const finished=!p.pipeline?.active && last.chapter===6 &&
    (last.event.status==="done" || last.event.status==="preview");
  let ref:Beat|undefined, plan:Beat|undefined, root:Beat|undefined, body:Beat|undefined;
  let finish:Beat|undefined, light:Beat|undefined;
  // Keep only the last construction pass. A status may carry the previous
  // mesh for display in History, but it is not a new geometry checkpoint.
  for(const b of log) {
    if(b.event.status==="error" || b.event.stage===5)continue;
    if(b.chapter===1)ref=b;
    if(b.chapter===2){
      // The provider may take a while to respond to a failed check. An
      // activity update carries no new revision of the drawing or its solve.
      if(b.event.phase==="revision" && !b.recorded)continue;
      if(b.event.phase==="blueprint" || b.recorded)root=body=finish=light=undefined;
      plan=b;
    }
    const geometry=glb(b.recorded)||(b.legacy && !p.pipeline?.active && b.mesh);
    if(b.chapter===3 && geometry) {
      if(b.recorded?.role==="shell"){
        root=b;body=undefined;
      }else{
        if(finish||light)root=undefined;
        body=b;
      }
      finish=light=undefined;
    }
    if(b.chapter===4 && geometry){
      finish=b;light=undefined;
    }
    if(b.chapter===5)light=b;
  }

  // Older runs may have recorded only a finished GLB, even after many
  // revisions. Derive the drawing, clay and look from that same result.
  const result=finished ? glb(last.recorded)??last.mesh : undefined;
  const shell=glb(root?.recorded);
  const recordedBody=glb(body?.recorded);
  const recordedLook=glb(finish?.recorded);
  const legacyResult=last.legacy && !recordedBody && !shell ? result??recordedLook : undefined;
  const live=liveStudy(p,log);
  const coat=legacyResult??recordedLook??result??(finish?.legacy?finish.mesh:undefined)??live?.finish;
  const assembly=recordedBody??legacyResult??(body?.legacy?body.mesh:undefined)??live?.clay;
  // A shell can be a tiny isolated piece of the layout. Show an assembly
  // as a whole unless the user has actually watched its shell take shape.
  const split=!!(shell && assembly && shownRoot===shell.hash && shell.hash!==assembly.hash);
  const form=assembly??shell??coat;
  const solution=plan?.solution;
  const out:Beat[]=[];
  function add(chapter:number, sample:Beat, mesh?:Asset, priorRoot?:Asset) {
    const study=sample.chapter!==chapter || (mesh && sample.mesh?.url!==mesh.url && sample.outline?.url!==mesh.url);
    const preview=sample.preview || !!study;
    const event=study ? previewEvent(chapter,chapters[chapter-1].toLowerCase(),chapters[chapter-1]+" from available geometry") : sample.event;
    const duration=priorRoot?1350:chapter===1&&!sample.source?2150:chapterMs[chapter];
    // Let distinct changes read on screen even when a fast local build
    // produced them milliseconds apart. Preserve legacy durations.
    const count=mesh?.construction&&chapter===2?passes(mesh.construction,"form").length:0;
    const ms=count>1?Math.max(duration,Math.min(7500,count*1020)):duration;
    out.push({...sample,chapter,event,preview,mesh,priorRoot,solution,outline:undefined,ms,
      id:[p.pipeline?.runId||"archive","view",chapter,priorRoot?"children":"main"].join("/")});
  }
  if(ref && (ref.source||ref.evidence?.intake?.idea||
    (ref.event.producer==="companion-build" && p.creationIntake?.idea)))add(1,ref);
  const measured=plan?.recorded?.role==="drawing"?glb(plan.recorded):undefined;
  // Stage messages can arrive minutes before there is anything to render.
  const drafting=last.event.stage>=2 || (p.pipeline?.active && p.pipeline.currentStage>=2);
  if(solution || form || measured || drafting)add(2,plan??body??root??finish??last,form??measured);
  if(root && (split||!assembly))add(3,root,shell);
  if(form && (!root||assembly))add(3,body??finish??last,form,split?shell:undefined);
  if(coat)add(4,finish??last,coat);
  if((light||finished) && coat)add(5,light??last,coat);
  if(finished && result)add(6,last,result);
  if(!out.length)add(last.chapter,last,last.mesh);
  if(failed){
    const hold=out.at(-1)!;
    hold.event=last.event;
    hold.preview=false;
  }
  return out;
}

// New reports can supersede an earlier pass while the viewer is following.
// Do not rewind the clock for a new hash, re-run a sweep for verification,
// or use an earlier revision as evidence for a different run.
export function followPlayback(next:Beat[], current:Beat, at:number) {
  const same=next.findIndex(b=>b.id===current.id);
  if(same>=0){
    // Waiting on paper must never consume the first contour stroke.
    if(current.chapter===2&&!current.mesh&&next[same].mesh)return {index:same,at:0};
    // At the live edge animate just the newly observed pass. Do not
    // restart a completed sweep for a validation event or a new run.
    const before=current.mesh?.construction,after=next[same].mesh?.construction;
    if(before&&after&&before.run===after.run&&before.hash!==after.hash&&
        after.stage===current.chapter&&after.previous===before.seq&&[2,3,4].includes(current.chapter)){
      const times=passes(after,current.chapter===4?"coat":"form");
      if(times.length>1&&times.at(-1)===after.seq){
        const span=current.chapter===2?.7:current.chapter===3?.43:.91;
        return {index:same,at:Math.min(at,span*(times.length-1)/times.length)};
      }
    }
    return {index:same,at};
  }
  // A new run may catch up to a previous result. Swap its endpoint in
  // place without using the previous run's progress or assets as proof.
  if(next.at(-1)?.chapter===current.chapter)return {index:next.length-1,at:1};
  const later=next.findIndex(b=>b.chapter>current.chapter);
  if(later>=0)return {index:later,at:0};
  return null;
}
