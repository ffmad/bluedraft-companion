<script setup lang="ts">
import { computed, ref, shallowRef, nextTick, watch, onMounted, onBeforeUnmount } from "vue";
import { pinned, motionFrame, withBlueprintStudy, studyFrame, advanceCreation, chapters, creationPlayback, creationTrack, followPlayback, checkedBytes, type Beat, type Asset } from "../utils/creationTrack";
import {takeFrame,takeLength,namedTakes,type TakeSummary} from "@bluedraft/viewer/creationTake.ts";
import CreationEdgeStudy from "./CreationEdgeStudy.vue";
import { createCreationScene, type CameraMatch } from "@bluedraft/viewer/creationScene";
import type { ProjectManifest, SolvedBlueprint } from "../types";
import CreationActivity from "./CreationActivity.vue";
import RepairHistory from "./RepairHistory.vue";
import CreationReference from "./CreationReference.vue";
import CreationLight from "./CreationLight.vue";
import type {LightAngles} from "@bluedraft/viewer/creationLights.ts";
import {eventDescription,diagnostics} from "../utils/creationCopy";
import CreationOpening from "./CreationOpening.vue";
import StudioIcon from "./StudioIcon.vue";
import type {BuildInfo} from "../utils/buildSession";
import {tr} from "../i18n";
import type {FinishGroup} from "@bluedraft/viewer/creationPalette.ts";
import {useCreationPhotos} from "../utils/creationPhotos";
import {openingFor} from "../utils/creationBrief";
import CreationArrival from "./CreationArrival.vue";
import CreationDraft from "./CreationDraft.vue";
import ChapterTile from "./ChapterTile.vue";
import {creationRail} from "../utils/creationRail";
import ClaySection from "./ClaySection.vue";
import ClayCompare from "./ClayCompare.vue";
import BuildProgress from "./BuildProgress.vue";

const props=defineProps<{project:ProjectManifest; presenting?:boolean; filmAvailable:boolean}>();
const emit=defineEmits<{tryMovement:[version:string];revisionReady:[id:string,run:string];presentation:[];requestChanges:[];focusPart:[id:string];history:[];film:[];exit:[];options:[];reload:[];review:[]}>();
const latest=computed(()=>creationPlayback(props.project));
const inspecting=ref(false), holding=ref(false);
const list=shallowRef(latest.value);
const runs=computed(()=>[...new Set((props.project.pipeline?.events||[]).map(e=>e.runId).filter((id):id is string=>!!id))].reverse());
const saved=ref(false);
const failedStart=computed(()=>!props.project.pipeline?.active && !props.project.glbs?.length &&
  !!(props.project.pipeline?.errorDetail || /^(failed|error|blocked)$/i.test(props.project.pipeline?.status||"")));
const drawer=ref(false), browsing=ref("");
function timeline(run:string){
  const pipeline=props.project.pipeline;
  if(!pipeline||!run||run===pipeline.runId||!runs.value.includes(run)) return creationTrack(props.project);
  return creationTrack({...props.project,pipeline:{...pipeline,runId:run,active:false}});
}
const history=computed(()=>timeline(browsing.value));
const agentLog=ref(false),showDiagnostics=ref(false);
const canTrace=computed(()=>!!(jobInfo.value?.run?.usage||jobInfo.value?.run?.activity||jobInfo.value?.run?.reviews?.length||jobInfo.value?.run?.studies?.length));
function activity(){
  if(drawer.value&&agentLog.value){drawer.value=false;return}
  drawer.value=agentLog.value=true;
  browsing.value=props.project.pipeline?.runId||"";
}
function toggleHistory(){
  drawer.value=!drawer.value||agentLog.value;
  agentLog.value=false;
  if(drawer.value)browsing.value=beat.value.event.runId||props.project.pipeline?.runId||"";
}
function inspect(i:number){
  mode.value="paused";inspecting.value=true;holding.value=false;
  list.value=history.value;to(i,1);drawer.value=false;
}
const opener=ref<InstanceType<typeof CreationOpening>>();
function closeOverlay(){
  if(revisionOpen.value){closeRevision();return true}
  if(placing.value){placing.value=false;return true}
  if(!drawer.value&&magnify.value&&compare.value){magnify.value=false;return true}
  if(!drawer.value&&zoomCompare.value&&compare.value){zoomCompare.value=false;return true}
  if(!drawer.value&&opener.value?.close())return true;
  if(!drawer.value&&picked.value){clearPick();return true}
  if(!drawer.value&&demoOpen.value){stopDemo();return true}
  if(!drawer.value&&lightTest.value){clearLight();return true}
  if(!drawer.value&&finishFocus.value>=0){clearFinish();return true}
  if(drawer.value)drawer.value=false;
  else if(compare.value)comparePhoto();
  else return false;
  return true;
}
const jobInfo=shallowRef<BuildInfo>();
watch(()=>jobInfo.value?.run?.state==="done" ? jobInfo.value.run.runId : "",run=>{
  if(run)emit("revisionReady",props.project.id,run);
});
// A stopped build without geometry has no animation to replay.
const singleBrief=computed(()=>failedStart.value && !rail.value.counts.slice(1).some(Boolean));
const hasRunProblem=computed(()=>failedStart.value && jobInfo.value?.run?.state==="failed");
// A crashed worker may leave the last pipeline event marked "running".
// Only a receipt from this same run can retire the live state.
const interrupted=computed(()=>jobInfo.value?.run?.state==="interrupted" &&
  jobInfo.value.run.runId===props.project.pipeline?.runId);
const active=computed(()=>!!props.project.pipeline?.active&&!interrupted.value);
// Reopening a live, unrecorded build should also see the first linework,
// even when a producer has already started writing the working GLB.
const liveOutline=active.value?list.value.findIndex(b=>b.chapter===2&&b.mesh?.role==="preview"):-1;
const head=ref(liveOutline>=0?liveOutline:Math.max(0,list.value.length-1));
const beat=computed(()=>list.value[head.value]||list.value[0]);
const chapter=computed(()=>beat.value.chapter);
const opening=computed(()=>openingFor(props.project,beat.value,inspecting.value));
const motionQuery=window.matchMedia("(prefers-reduced-motion: reduce)");
const still=ref(motionQuery.matches);
function motionChange(){still.value=motionQuery.matches}
motionQuery.addEventListener("change",motionChange);
onBeforeUnmount(()=>motionQuery.removeEventListener("change",motionChange));
const study=computed(()=>studyFrame(timed.value[head.value]??beat.value,at.value));
const pose=computed(()=>motionFrame(list.value,head.value,study.value?.ink??at.value,still.value));
// A solved drawing already starts part-way through its linework. Fade the
// photograph on the chapter clock so solved and legacy runs dissolve alike.
const axesShown=ref("");
const referenceLift=computed(()=>{
  if(chapter.value!==2||!beat.value.mesh||axesShown.value===beat.value.id||still.value||!sourceUrl.value||list.value[head.value-1]?.chapter!==1)return 1;
  const t=Math.min(1,study.value ? study.value.ms/380 : at.value/.17);
  return t*t*(3-2*t);
});
const sheet=computed(()=>{
  if(showDraft.value)return 1;
  const {chapter:ch,t,partial}=pose.value;
  if(ch===2)return 1;
  if(ch!==3||partial||still.value)return 0;
  const a=Math.min(1,Math.max(0,(t-.035)/(layered.value ? .445 : .80)));
  return 1-a*a*(3-2*a);
});
const development=computed(()=>{
  const {chapter:ch,t}=pose.value;
  const f=still.value||compare.value||ch<5?0:ch===6?1:Math.min(1,t*1.15);
  return f*f*(3-2*f);
});
const curtain=computed(()=>({
  '--develop':development.value,
  '--rake':(90-84*development.value)+'%',
  '--signature':chapter.value===6?Math.min(1,at.value*4):0,
  '--cover':(147*sheet.value-22)+'%',
  '--ink-strength':Math.min(1,sheet.value*4),
  '--lift':referenceLift.value
}));
const at=ref(active.value?0:1),speed=ref(1);
const mode=ref<"live"|"paused"|"replay"|"done">(active.value?"live":"done");
const takes=shallowRef<TakeSummary[]>([]);
const demoOpen=ref(false),demoRunning=ref(false);
const movesLabel=computed(()=>{
  const clips=takes.value.filter(t=>!t.sequence).length;
  const sequences=takes.value.length-clips;
  return [clips&&clips+(clips===1?" movement":" movements"),sequences&&sequences+(sequences===1?" sequence":" sequences")].filter(Boolean).join(" · ");
});
const takeIndex=ref(0),clipTime=ref(0);
const followDetail=ref(false),subject=ref("");
function followMotion(){
  followDetail.value=!followDetail.value;
  scene?.setFollowing();
}
const currentTake=computed(()=>takes.value[takeIndex.value]);
const timing=computed(()=>currentTake.value?.cues);
const cueTitle=computed(()=>{
  if(!timing.value)return "";
  const active=timing.value.filter(c=>c.start<=clipTime.value&&clipTime.value<c.end);
  return active.map(c=>c.title).join(" + ")||currentTake.value?.label;
});
const autoLength=ref(0);
const takeSource=ref("");
// Cache capability by the exact geometry shown. History and reduced motion
// keep the six underlying cues, including an untouched approval endpoint.
const layeredKey=ref("");
const layered=computed(()=>!!layeredKey.value&&layeredKey.value===tileKeys.value[2]&&
  !inspecting.value&&!still.value&&list.value.filter(b=>b.chapter===3).length===1);
// A manual pause or scrub retains the clock it started on. A live build
// already spent real time on paper, so it needs no additional pause.
const replayClock=ref(!active.value);
watch(mode,m=>{
  if(m!=="paused")replayClock.value=m==="replay" || (m==="done" && !active.value);
},{flush:"sync"});
const timed=computed(()=>inspecting.value||still.value?list.value:list.value.map(b=>{
  if(b.chapter===2 && replayClock.value)return withBlueprintStudy(b,!!props.project.blueprint?.envelope?.aabb);
  if(b.chapter===3&&layered.value)return {...b,ms:4770};
  if(b.chapter===6&&autoLength.value&&b.mesh?.url===takeSource.value)return {...b,ms:autoLength.value};
  return b;
}));
const take=computed(()=>{
  if(chapter.value!==6||compare.value||beat.value.event.status==="error")return;
  if(demoOpen.value&&currentTake.value)return {index:takeIndex.value,seconds:clipTime.value,mix:1,follow:followDetail.value};
  if(!still.value&&!inspecting.value)return takeFrame(takes.value[0],at.value);
});
function stopDemo(){
  followDetail.value=false;
  subject.value="";
  demoOpen.value=false;
  demoRunning.value=false;
  clipTime.value=0;
}
function launchDemo(){
  clearPick();mode.value="paused";
  if(!demoOpen.value){
    clipTime.value=take.value?.seconds??0;
    takeIndex.value=0;
    demoOpen.value=true;
    subject.value=scene?.motionSubject(takeIndex.value)||"";
  }
  if(clipTime.value>=(currentTake.value?.seconds??0))clipTime.value=0;
  demoRunning.value=!demoRunning.value;
}
function chooseDemo(){
  subject.value=scene?.motionSubject(takeIndex.value)||"";
  clipTime.value=0;demoRunning.value=true;
}
const pauseKey="bd:creation:pause:"+props.project.id;
try {
  const position=JSON.parse(sessionStorage.getItem(pauseKey)||"null");
  const restored=position?.history?timeline(position.run):list.value;
  const index=restored.findIndex(b=>b.id===position?.id&&b.mesh?.hash===position?.hash);
  if(index>=0 && Number.isFinite(position.at) && position.at>=0 && position.at<=1) {
    inspecting.value=!!position.history;list.value=restored;mode.value="paused";head.value=index;at.value=position.at;
  }
} catch { /* Storage is optional. */ }
watch([mode,at,head],()=>{
  try {
    if(mode.value==="paused" && (inspecting.value||backlog.value||at.value<1))sessionStorage.setItem(pauseKey,JSON.stringify({id:beat.value.id,history:inspecting.value,run:list.value.find(b=>b.event.runId)?.event.runId,at:at.value,hash:beat.value.mesh?.hash}));
    else sessionStorage.removeItem(pauseKey);
  }catch { /* Storage is optional. */ }
});
// A solved envelope may arrive seconds before the first contours. Keep the
// drawing time for the mesh. An error, a new event or a closed run releases it.
const awaitingMesh=computed(()=>mode.value==="live" && active.value && backlog.value===0 &&
  chapter.value===2 && !beat.value.mesh && beat.value.event.status!=="error");
const playing=computed(()=>mode.value==="live"||mode.value==="replay");
const pending=computed(()=>{
  const a=latest.value.at(-1), b=list.value.at(-1);
  return inspecting.value||a?.id!==b?.id||a?.mesh?.url!==b?.mesh?.url||a?.event.seq!==b?.event.seq;
});
const update=computed(()=>{
  if(mode.value!=="live" || !active.value)return "";
  const p=props.project.pipeline;
  const latest=p?.events.at(-1);
  return latest?eventDescription(latest):"";
});
const backlog=computed(()=>list.value.length-head.value-1);
const status=computed(()=>{
  if(error.value && mode.value==="live")return "Preview pending";
  if(briefOnly.value)return "Saved brief";
  if(inspecting.value)return "History";
  if(interrupted.value&&mode.value!=="replay")return "Build interrupted";
  if(beat.value.event.status==="paused" && mode.value==="done")return "Review clay";
  if(demoOpen.value)return demoRunning.value?"Playing motion":"Motion paused";
  if(mode.value==="live"&&!active.value&&beat.value.event.status==="done"&&chapter.value===6)return "Build complete";
  if(mode.value==="live")return backlog.value>0?"Catching up · "+backlog.value:props.project.pipeline?.staleHeartbeat?"Awaiting update":"Following live";
  if(mode.value==="replay")return "Replaying";
  if(mode.value==="paused")return "Paused";
  return beat.value.event.status==="error"?"Build stopped":"Build history";
});
const firstIndex=(ch:number)=>list.value.findIndex(b=>b.chapter===ch);
const lastIndex=(ch:number)=>list.value.reduce((i,b,k)=>b.chapter===ch?k:i,-1);
const previousCount=ref(0);
const canvas=ref<HTMLCanvasElement>(),overlay=ref<HTMLCanvasElement>();
const stats=shallowRef({passSeq:0,recordedPasses:0,relief:false,lamp:{az:0,elevation:0},enabled:false,groups:[] as FinishGroup[],highlighted:-1,drawerLeft:false,shown:0,total:0,label:"",detail:"",hasBounds:false,joints:0});
const sourceUrl=ref(""),inventory=shallowRef(),match=shallowRef<CameraMatch>(),compare=ref(false),split=ref(50);
const error=ref(""),waiting=ref(true),backend=ref(""),frame=ref("");
const sourceRatio=ref(1);
const photoIndex=ref(0), overlayPhoto=ref(false),zoomCompare=ref(false),origin=ref("50% 50%");
const reference=computed(()=>comparePhotos.value[photoIndex.value]);
const ghost=ref(false),edgeAlpha=ref(77),peekOriginal=ref(false);
const magnify=ref(false), detailAt=ref("50% 50%");
function focusStudy(e:PointerEvent){
  if(e.type==="pointerdown")(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  else if(!e.buttons)return;
  const r=(e.currentTarget as HTMLElement).getBoundingClientRect();
  const pct=(f:number)=>Math.max(0,Math.min(100,f*100)).toFixed(2)+"%";
  detailAt.value=pct((e.clientX-r.x)/r.width)+" "+pct((e.clientY-r.y)/r.height);
}
function zoomStudy(){
  detailAt.value="50% 50%";
  magnify.value=!magnify.value;
}
function resetCompareCamera(){
  magnify.value=false;
  scene?.compare();
  if(!match.value||photoIndex.value!==0)scene?.fit();
  else scene?.compare(match.value,true);
}
function showOriginal(e:PointerEvent){
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  peekOriginal.value=true;
}
function viewPhoto(index:number,wipe=overlayPhoto.value,edges=ghost.value){
  // Restore any project camera before changing the free comparison.
  if(ghost.value)scene?.compare();
  magnify.value=false;
  ghost.value=edges;
  peekOriginal.value=false;
  photoIndex.value=index;
  overlayPhoto.value=wipe;
  zoomCompare.value=false;
  // Only the hero may have a project camera. Other views have no
  // registration even when they share an aspect ratio.
  scene?.compare(wipe&&index===0?match.value:undefined,edges);
}
function zoomAt(e:PointerEvent){
  const b=(e.currentTarget as HTMLElement).getBoundingClientRect();
  origin.value=(e.clientX-b.left)*100/b.width+"% "+(e.clientY-b.top)*100/b.height+"%";
}
const host=ref<HTMLDivElement>();
const inspectVersion=ref(0);
let scene:Awaited<ReturnType<typeof createCreationScene>>|undefined;
let ac:AbortController|undefined,dead=false,raf=0,ts=0;
let previousPhoto="";
const build=ref<InstanceType<typeof BuildProgress>>();

const briefOnly=computed(()=>jobInfo.value?.draft&&!jobInfo.value.run&&!active.value);
const awake=ref(true);
let idleTimer:number|undefined;
function wake(){
  if(!props.presenting)return;
  awake.value=true;
  window.clearTimeout(idleTimer);
  idleTimer=window.setTimeout(()=>{awake.value=false},1400);
}
onBeforeUnmount(()=>window.clearTimeout(idleTimer));
watch(()=>props.presenting,wake);
const theatre=computed(()=>props.presenting&&!active.value&&(!jobInfo.value?.run||jobInfo.value.run.state==="done"));
const ending=ref(false);
let endTimer:number|undefined;
watch(mode,(current,before)=>{
  window.clearTimeout(endTimer);
  ending.value=theatre.value&&before==="replay"&&current==="done"&&chapter.value===6;
  if(ending.value)endTimer=window.setTimeout(()=>{ending.value=false},1900);
});
onBeforeUnmount(()=>window.clearTimeout(endTimer));
const showing=computed(()=>mode.value==="replay"&&!inspecting.value&&!active.value&&!error.value);
const readyToWatch=computed(()=>mode.value==="done"&&!inspecting.value&&!demoOpen.value&&!active.value&&!compare.value&&!waiting.value&&chapter.value===6&&list.value.length>1);
const arriving=ref(true);
const introPending=computed(()=>arriving.value&&!!beat.value.mesh&&!error.value&&!theatre.value&&mode.value==="done"&&chapter.value===6&&!active.value&&!compare.value&&!inspecting.value);
const cover=computed(()=>readyToWatch.value&&!theatre.value&&!error.value&&!!stats.value.total&&!picked.value&&beat.value.event.status!=="error");
const tileKeys=computed(()=>chapters.map((_,i)=>{
  const last=list.value[lastIndex(i+1)];
  if(!last||last.event.status==="error")return "";
  return [last.id,last.mesh?.hash,last.solution?.hash,last.outline?.hash,last.source?.hash].join("|");
}));
const tiles=ref<InstanceType<typeof ChapterTile>[]>([]);
function remember(draw:boolean){
  const i=chapter.value-1;
  if(!draw||i<1||pose.value.chapter!==i+1||inspecting.value||compare.value||error.value||
    pose.value.t<[0,.79,layered.value ? .475 : .91,.83,.75,.94][i]||!canvas.value||!overlay.value||head.value!==lastIndex(i+1))return;
  const separated=i===2&&layered.value&&pose.value.t>.50;
  if(separated&&(pose.value.t<.616||pose.value.t>.748))return;
  tiles.value.find(tile=>tile.$props.index===(separated?7:i+1))?.take(canvas.value,overlay.value,tileKeys.value[i]);
}
const captionLength=computed(()=>(props.project.displayName||props.project.name).length);
const titleCard=computed(()=>showing.value?
    (props.project.displayName||props.project.name).trim():"");
const quiet=computed(()=>theatre.value&&!awake.value&&(playing.value||ending.value)&&!still.value&&!drawer.value&&
  !compare.value&&!error.value&&!picked.value);
const placing=ref(false);
const pinText=ref<HTMLTextAreaElement>();
function startClayPin(){
  if(placing.value){placing.value=false;return}
  if(!reviewableClay.value)return;
  mode.value="paused";
  if(picked.value&&currentResult.value){
    writing.value=true;void nextTick(()=>pinText.value?.focus());return;
  }
  placing.value=true;
}
const pointNote=ref(""),pointError=ref(""),pointBusy=ref(false),writing=ref(false);
const picked=shallowRef<ReturnType<NonNullable<typeof scene>["pick"]>>();
const {photos:comparePhotos}=useCreationPhotos(()=>compare.value||cover.value?opening.value.photos:[],()=>sourceUrl.value,()=>sourceRatio.value);
// A draft stays in this viewer only. Re-selecting its part restores the
// exact original hit. A different run, frame or mesh never inherits the pin.
type PartHit=NonNullable<typeof picked.value>;
const drafts=new Map<string,{point:PartHit;text:string}>();
function draftKey(point:PartHit){
  return JSON.stringify([props.project.id,beat.value.event.runId,beat.value.id,beat.value.mesh?.hash,point.part]);
}
function keepDraft(){
  if(!picked.value)return;
  const key=draftKey(picked.value);
  if(pointNote.value.trim())drafts.set(key,{point:picked.value,text:pointNote.value});
  else drafts.delete(key);
}
const hasPart=computed(()=>props.project.blueprint?.parts.some(p=>p.id===picked.value?.part));
const measured=computed(()=>picked.value?.size.map(n=>Number(n.toPrecision(4))).join(" × ")+" "+picked.value?.units);
const currentResult=computed(()=>{
  if(!picked.value||inspecting.value||waiting.value||frame.value!==beat.value.id||pending.value)return;
  if(chapter.value!==6 && !(chapter.value===3&&at.value>=1))return;
  const e=props.project.pipeline?.events.at(-1);
  if(!e?.runId||!e.artifact?.hash||e.runId!==props.project.pipeline?.runId||
    e.runId!==beat.value.event.runId||beat.value.mesh?.hash!==e.artifact.hash||!["paused","done"].includes(e.status))return;
  return {runId:e.runId,seq:e.seq,hash:e.artifact.hash,units:picked.value.units};
});
const changeHere=computed(()=>{
  if(!currentResult.value||!jobInfo.value?.local)return false;
  if(chapter.value===6)return !!jobInfo.value.available;
  const run=jobInfo.value.run;
  return run?.state==="clay"&&run.mode==="agent"&&!run.elsewhere&&run.reviewHash===currentResult.value.hash;
});
let press:{x:number;y:number;pointer:number;id:string}|undefined;
const revisionOpen=ref(false),priorClay=ref(false),revisionIndex=ref(0);
const revision=computed(()=>{
  const run=jobInfo.value?.run;
  const facts=run?.revisionFacts;
  if(!facts||run.state!=="clay"||chapter.value!==3||run.runId!==beat.value.event.runId||
     run.reviewHash!==facts.after||beat.value.mesh?.hash!==facts.after)return;
  return facts;
});
const priorBeat=computed(()=>{
  const changes=revision.value;
  if(!changes||changes.before===changes.after)return;
  const baseline=pinned(props.project.id,changes.parentClay,"geometry");
  if(baseline&&baseline.hash===changes.before&&baseline.url.endsWith(".glb")){
    return {...beat.value,id:"parent/"+baseline.hash,mesh:baseline,recorded:baseline};
  }
  return creationTrack(props.project).filter(b=>b.chapter===3&&b.event.status==="paused"&&
    b.event.runId===beat.value.event.runId&&b.mesh?.hash===changes.before).at(-1);
});
const displayBeat=computed(()=>revisionOpen.value&&priorClay.value&&priorBeat.value||beat.value);
// Keep the study mounted through decoding and the first presented contour.
// Neither a stage number nor an HTTP success guarantees a drawable frame.
const solved=shallowRef<{url:string;plan:SolvedBlueprint}>();
const draftPlan=computed(()=>{
  const b=displayBeat.value;
  if(b.solution)return solved.value?.url===b.solution.url?solved.value.plan:null;
  return b.legacy&&!inspecting.value?props.project.blueprint:null;
});
// Geometry-only archives can still trace their real meshes on the
// existing clock. They have no separate measured layout to replay.
const observed=computed(()=>displayBeat.value.mesh?.construction);
const replayTime=computed(()=>{
  if((!replayClock.value&&!observed.value)||inspecting.value||still.value||displayBeat.value.event.status==="error")return;
  const ch=pose.value.chapter;
  if(ch===3||ch===4||ch===2&&(study.value||observed.value||(!active.value&&displayBeat.value.mesh)))return at.value;
});
const onPaper=ref(true);
const relief=computed(()=>chapter.value===2 && replayTime.value!==undefined && stats.value.relief && frame.value===displayBeat.value.id);
const showDraft=computed(()=>{
  if(introPending.value)return false;
  if(error.value)return true;
  if(chapter.value===1)return !hasOpening.value && !(beat.value.source && sourceUrl.value);
  if(relief.value)return false;
  if(study.value && study.value.wipe<1)return true;
  if(referenceLift.value<1 && sourceUrl.value)return false;
  return onPaper.value || !(displayBeat.value.outline||displayBeat.value.mesh);
});
const reviewableClay=computed(()=>{
  if(revisionOpen.value)return false;
  if(chapter.value!==3||inspecting.value||compare.value||at.value<1||waiting.value||pending.value||error.value||
    !stats.value.total||frame.value!==beat.value.id||!beat.value.mesh?.hash)return false;
  const last=props.project.pipeline?.events.at(-1);
  return beat.value.mesh.hash===latest.value.at(-1)?.mesh?.hash&&last?.artifact?.hash===beat.value.mesh.hash&&
    last.runId===beat.value.event.runId&&last.status==="paused";
});
function openRevision(){
  if(!reviewableClay.value||!priorBeat.value||!revision.value||!scene||writing.value||placing.value)return;
  clearPick();drawer.value=false;mode.value="paused";
  scene.beginReview();
  revisionIndex.value=0;
  revisionOpen.value=true;
  priorClay.value=false;
  const target=revision.value.items[0];
  if(target)scene.examine(target);
}
function closeRevision(){
  if(!revisionOpen.value)return;
  revisionOpen.value=false;
  priorClay.value=false;
  scene?.endReview();
}
watch(()=>[revision.value?.after,priorBeat.value?.id],([after,previous])=>{
  if(!after||!previous)closeRevision();
});
watch(reviewableClay,enabled=>{if(!enabled)placing.value=false});
function pauseForOrbit(){
  if(playing.value)mode.value="paused";
  demoRunning.value=false;
  press=undefined;
}
function pickStart(e:PointerEvent){
  press=!revisionOpen.value&&e.button===0&&e.isPrimary&&!waiting.value&&!compare.value&&!writing.value?
    {x:e.clientX,y:e.clientY,pointer:e.pointerId,id:beat.value.id}:undefined;
}
function pickEnd(e:PointerEvent){
  const start=press;press=undefined;
  if(!scene||!start||start.pointer!==e.pointerId||start.id!==beat.value.id||waiting.value||error.value||
     Math.hypot(e.clientX-start.x,e.clientY-start.y)>5)return;
  const b=(e.currentTarget as HTMLElement).getBoundingClientRect();
  const part=scene.pick((e.clientX-b.x)/b.width,(e.clientY-b.y)/b.height);
  if(!part){clearPick();return}
  mode.value="paused";demoRunning.value=false;
  keepDraft();
  const draft=drafts.get(draftKey(part));
  pointNote.value=draft?.text||"";pointError.value="";
  picked.value=draft?.point||part;
  writing.value=!!draft||placing.value;
  placing.value=false;
  if(writing.value)void nextTick(()=>pinText.value?.focus());
}
function clearPick(){
  if(!picked.value)return;
  keepDraft();picked.value=undefined;writing.value=false;pointNote.value=pointError.value="";
  scene?.clearSelection();
}
async function savePoint(){
  const point=picked.value,guard=currentResult.value,id=props.project.id;
  const message=pointNote.value.trim();
  if(!point||!guard||!message||pointBusy.value)return;
  const adjust=changeHere.value,clay=chapter.value===3;
  pointError.value="";pointBusy.value=true;
  try{
    const res=await fetch("/api/reviews/"+encodeURIComponent(id),{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({creationPoint:guard,part:point.part,point:point.point,normal:point.normal,note:message,severity:"P1"})
    });
    const data=await res.json();
    if(!res.ok)throw Error(data.error||"Could not save your pin.");
    if(dead||picked.value!==point||props.project.id!==id)return;
    pointNote.value="";clearPick();emit("reload");
    if(adjust&&clay)build.value?.usePin();
    else if(adjust)emit("requestChanges");
  }catch(e){pointError.value=e instanceof Error?e.message:"Could not save your note."}
  finally{pointBusy.value=false}
}
const info=computed(()=>{
  const item=beat.value,e=item.event,n=stats.value;
  if(error.value){
    if(active.value&&item.mesh?.role==="preview")return "Waiting for a complete 3D file";
    return error.value;
  }
  if(compare.value)return (reference.value?.label||"Reference") + (magnify.value?" · Touch to inspect a detail":ghost.value?" · Drag the model to line up the photo edges":overlayPhoto.value?" · Drag the divider":" · Zoom the photo or turn the model");
  if(e.status==="error")return eventDescription(e);
  if(n.passSeq&&observed.value&&!waiting.value&&!inspecting.value&&frame.value===displayBeat.value.id){
    const entry=props.project.pipeline?.events.find(ev=>ev.runId===observed.value?.run&&ev.seq===n.passSeq);
    const text=entry?.message;
    if(entry?.construction?.hash===entry?.artifact?.hash&&text&&text.length<=104&&
        !/[{}\/=]|[_$]|\.glb|\.sculta|\.toml|\.json|verify-|\bERR\b/i.test(text))return text;
  }
  if(relief.value)return n.label;
  if(study.value && !waiting.value && study.value.wipe<1)
    return study.value.wipe>0?"Tracing the 3D contours":"Mapping the parts and their dimensions";
  if(showDraft.value && !waiting.value){
    if(inspecting.value)return eventDescription(e);
    if(interrupted.value)return "Build interrupted · open History for details";
    if(active.value)return update.value || "Preparing the first 3D preview";
    return "No 3D preview recorded for this step";
  }
  if(waiting.value)return item.mesh?.role==="preview"?"Preparing the 3D preview…":"Loading recorded assets…";
  if(holding.value&&jobInfo.value?.run?.state==="running")return "Previous preview · a new version is being checked";
  if(!jobInfo.value?.run&&(holding.value || (update.value && backlog.value===0 && (at.value===1 || (chapter.value===1 && !beat.value.source)))))return update.value||"Updating the model";
  if(chapter.value===1){
    if(inspecting.value)return eventDescription(e);
    const n=opening.value.photos.length;
    return n>1?"Inspect any photo to zoom in":n?"Inspect the photo to zoom in":"The blueprint appears when the layout is solved";
  }

  if(chapter.value===2&&item.mesh?.role==="drawing")return "Measured outlines · fit checks pending";
  if(chapter.value===2)return n.total?(pose.value.t<.9?"Tracing contours · "+(n.label||"Drawing dimensions"):"Assembly outlines · model dimensions"+(n.joints?" · "+n.joints+" joints":"")):n.hasBounds?"Inferred bounds · awaiting outlines":"Waiting for solved dimensions";
  if(!n.total)return eventDescription(e);
  if(chapter.value===6&&take.value)return (takes.value[take.value.index]?.label||"Motion")+" · "+take.value.seconds.toFixed(1)+"s";
  if(chapter.value===5&&lightTest.value)return "Preview only · the saved lighting is unchanged";
  if(chapter.value===5&&pose.value.t>=.90&&n.enabled)return "Drag the light to explore reflections";
  if(chapter.value===5) return pose.value.t<.28?"Soft studio light":pose.value.t<.64?"Key light · directional shadows":pose.value.t<.90?"Environment · reflections":"Studio preview · final exposure";
  if(chapter.value===3&&layered.value&&at.value>.5&&at.value<.97)return n.label;
  if(chapter.value===3||chapter.value===4) return n.shown+" / "+n.total+" pieces"+(n.label?" · "+n.label:"");
  if(chapter.value===6 && e.status==="done" && e.producer==="companion-build" && !inspecting.value)return "Ready for your visual review";
  return eventDescription(e);
});
const prep=computed(()=>{
  const ev=beat.value.evidence;
  if(!ev || (!ev.plates.length&&!ev.decals.length))return "";
  const units=(n:number,label:string)=>n?n+" "+label+(n===1?"":"s"):"";
  return [units(ev.plates.length,"material set"),units(ev.decals.length,"decal")].filter(Boolean).join(" · ")+" prepared";
});
const writtenBrief=computed(()=>{
  if(inspecting.value || beat.value.source || chapter.value!==1 || beat.value.evidence?.intake)return "";
  if(beat.value.event.producer!=="companion-build" && beat.value.event.status!=="queued")return "";
  return props.project.notes||props.project.description||"";
});
const hasOpening=computed(()=>!beat.value.inventory && (writtenBrief.value||opening.value.lead||opening.value.photos.length>1)
  && (!beat.value.source||sourceUrl.value));
const note=computed(()=>{
  const b=beat.value;
  if(b.event.status==="error")return "Failed · last available evidence";
  if(error.value)return active.value&&b.mesh?.role==="preview"?"Blueprint · checking file":"Preview unavailable";
  if(stats.value.recordedPasses>1&&frame.value===displayBeat.value.id&&!waiting.value&&!inspecting.value)
    return "Recorded build · "+stats.value.recordedPasses+" passes";
  if(relief.value)return "Blueprint · "+(props.project.displayName||props.project.name);
  if(showDraft.value&&chapter.value>1)return draftPlan.value?"Blueprint · layout study":"Preparing the design";
  if(holding.value)return "Updating · previous view";
  if(chapter.value===5)return "Presentation lighting";
  if(chapter.value===1&&!inspecting.value&&opening.value.lead)return opening.value.recorded?"Original brief":"Project brief";
  if(writtenBrief.value)return "Current brief";
  if(chapter.value===1)return b.source?.hash?"Recorded source":b.source?"Project reference":"Source pending";
  if(chapter.value===2)return b.mesh?"Geometry study":"Layout study";
  if(b.mesh?.role==="preview")return "Working preview · checks pending";
  if(b.preview||!b.mesh?.hash)return "Saved project preview";
  if(chapter.value===3)return b.mesh.role==="shell"?"Partial · root only":layered.value?(pose.value.t<.48?"Forming the clay":pose.value.t<=.5?"Clay study":pose.value.t<.64?"Separating the layers":pose.value.t<.97?"Fitting the pieces":"Assembled clay"):pose.value.t<.92?"Forming the assembly":"Clay study";
  if(chapter.value===4)return b.mesh.role==="assembly"||b.mesh.role==="shell"?"Awaiting baked maps":"Surface study";
  return /^Full check PASS/i.test(b.event.message)&&b.event.status==="done"&&b.event.phase==="verify"&&!!b.event.artifact?"Technical check passed · visual review open":"Recorded model";
});
const elapsed=computed(()=>timed.value.reduce((sum,b,i)=>sum+(i<head.value?b.ms:i===head.value?b.ms*at.value:0),0));
const rail=computed(()=>creationRail(timed.value,inspecting.value,layered.value));
const total=computed(()=>rail.value.total);
const progress=computed(()=>rail.value.position(head.value,at.value));
const briefing=computed(()=>!!list.value.find(b=>b.chapter===1&&!b.source&&(b.evidence?.intake?.idea||props.project.creationIntake?.idea)));
const titles=computed(()=>chapters.map((s,i)=>!i&&briefing.value?"Brief":s));
const entries=computed(()=>titles.value.flatMap((label,i)=>{
  const tile={label,slot:i+1,ch:i+1};
  return layered.value&&i===2?[tile,{label:"Assembly",slot:7,ch:3}]:[tile];
}));
const focusSlot=computed(()=>chapter.value+(layered.value&&(chapter.value>3||chapter.value===3&&at.value>.50)?1:0));
const visibleLabel=computed(()=>entries.value[focusSlot.value-1]?.label||"");
const lightTest=ref(false);
function adjustLight(angles:LightAngles){
  mode.value="paused";
  lightTest.value=true;
  scene?.relight(angles);
}
function clearLight(){
  if(!lightTest.value)return;
  lightTest.value=false;
  scene?.relight();
}
const finishFocus=ref(-1);
function clearFinish(){
  if(finishFocus.value===-1)return;
  finishFocus.value=-1;
  scene?.setFinish(-1);
}
function showFinish(i:number){
  mode.value="paused";clearPick();
  if(i===finishFocus.value){clearFinish();return}
  finishFocus.value=i;
  scene?.setFinish(i);
}
function time(v:number){return Math.floor(v/60000)+":"+String(Math.floor(v/1000)%60).padStart(2,"0")}
function to(i:number,t=0){
  closeRevision();
  clearPick();clearFinish();clearLight();stopDemo();opener.value?.close();
  head.value=Math.min(list.value.length-1,Math.max(0,i));at.value=t;ts=0;
}
function goToLatest(){
  if(compare.value)comparePhoto();
  drawer.value=false;
  holding.value=inspecting.value=false;
  scene?.resumeTrack();
  const draft=chapter.value===2&&!beat.value.mesh;
  list.value=latest.value;
  const last=list.value.at(-1);
  const plan=lastIndex(2);
  if(active.value && draft && plan>=0 && list.value[plan].mesh)to(plan,0);
  else to(list.value.length-1,active.value&&last?.chapter===2&&!last.mesh?0:1);
  mode.value=active.value?"live":"done";
}
function jump(ch:number){
  const i=lastIndex(ch);
  if(i<0)return;
  mode.value="paused";to(i,ch===3&&layered.value ? .5 : 1);
}
function chooseSlot(n:number){
  const entry=entries.value[n-1];
  if(!entry||!rail.value.counts[entry.ch-1])return;
  if(entry.slot===7){mode.value="paused";to(lastIndex(3),.64)}
  else jump(entry.ch);
}
function replay(){
  scene?.resumeTrack();
  if(theatre.value){window.clearTimeout(idleTimer);awake.value=false}
  axesShown.value="";
  drawer.value=inspecting.value=holding.value=false;
  list.value=latest.value;mode.value="replay";to(0);
}
function toggle(){
  clearPick();clearFinish();clearLight();stopDemo();opener.value?.close();
  if(inspecting.value){replay();return}
  if(playing.value)mode.value="paused";
  else if(backlog.value===0 && (at.value===1 || (chapter.value===2 && !beat.value.mesh))){
    if(active.value||pending.value)goToLatest();else replay();
  } else {scene?.resumeTrack(!still.value);mode.value="replay"}
}
function scrub(e:Event){
  mode.value="paused";
  const cursor=rail.value.seek(+(e.target as HTMLInputElement).value);
  to(cursor.index,cursor.at);
}
function keys(e:KeyboardEvent){
  if(revisionOpen.value)return;
  if(e.defaultPrevented||(e.target as HTMLElement)?.closest("input,textarea,select,summary,button,[role=slider],[contenteditable=true]"))return;
  if(e.key===" ")toggle();
  else if(e.key==="f"||e.key==="F")emit("presentation");
  else if(/^[1-7]$/.test(e.key))chooseSlot(+e.key);
  else if(e.key==="ArrowRight"||e.key==="ArrowLeft"){
    const d=e.key==="ArrowRight"?1:-1;
    if(!layered.value){mode.value="paused";to(head.value+d,1)}
    else for(let n=focusSlot.value+d;n>0&&n<=entries.value.length;n+=d){
      if(rail.value.counts[entries.value[n-1].ch-1]){chooseSlot(n);break}
    }
  }
  else return;
  e.preventDefault();
}
defineExpose({keys,closeOverlay,replay});
function compareAt(index:number){
  if(compare.value)return;
  comparePhoto();
  if(index>0)viewPhoto(index,false,false);
}
function comparePhoto(){
  stopDemo();
  clearPick();
  if(!compare.value){mode.value="paused";compare.value=true;split.value=50;viewPhoto(0,!!match.value)}
  else {compare.value=false;ghost.value=magnify.value=peekOriginal.value=zoomCompare.value=false;scene?.compare()}
}
watch(interrupted,stopped=>{
  if(stopped&&mode.value==="live"){holding.value=false;mode.value="done";at.value=1}
});
watch(latest,value=>{
  if(inspecting.value)return;
  if(mode.value==="done" && (active.value || (value.at(-1)?.event.producer==="companion-build" && value.at(-1)?.id!==list.value.at(-1)?.id)))mode.value="live";
  if(mode.value!=="live")return;
  const current=beat.value;
  if(current.chapter===3 && frame.value===current.id) {
    const root=current.priorRoot??(current.mesh?.role==="shell"?current.mesh:undefined);
    if(root?.hash)value=creationPlayback(props.project,root.hash);
  }
  const cursor=followPlayback(value,current,at.value);
  // A new pass is still behind the displayed frame. Keep that frame and
  // describe the work until new pixels are ready. Never replay its prefix.
  holding.value=!cursor && active.value;
  if(holding.value)return;
  list.value=value;
  if(cursor){head.value=cursor.index;at.value=cursor.at}
  else to(value.length-1,1);
});
let shift=0;
let wideStage=false;
const onStageSize=new ResizeObserver(([e])=>{
  wideStage=e.contentRect.width>=960&&e.contentRect.height>=600;
});
function titleOffset(dt:number){
  const destination=cover.value&&wideStage?1:0;
  if(shift===destination)return .5-.5*Math.cos(shift*Math.PI);
  if(still.value||chapter.value!==6||compare.value||inspecting.value)shift=destination;
  else shift=destination?Math.min(1,shift+dt/660):Math.max(0,shift-dt/480);
  return .5-.5*Math.cos(shift*Math.PI);
}
let surveyMs=0,surveyId="",surveyFrame=0;
function liveSurvey(dt:number){
  const b=beat.value;
  const job=jobInfo.value?.run;
  if(surveyId!==b.id||at.value!==1||mode.value==="replay"||still.value||inspecting.value){
    surveyId=b.id;surveyFrame=surveyMs=0;
  }
  if(mode.value==="paused"||document.hidden)return surveyFrame;
  if(mode.value!=="live"||!active.value||!job||job.state!=="running"||job.runId!==b.event.runId||
      backlog.value!==0||at.value!==1||pose.value.stationary||!b.mesh?.hash||
      (b.chapter!==3&&b.chapter!==4)||revisionOpen.value||compare.value||picked.value||placing.value||reviewableClay.value){
    return surveyFrame=0;
  }
  if(drawer.value)return surveyFrame;
  // Limit idle work to one finite 30 fps camera pass per checkpoint.
  surveyMs+=dt;
  const f=Math.floor((surveyMs-2000)*.03);
  return surveyFrame=f>0&&f<720?f/30:0;
}
function tick(now:number){
  if(dead)return;
  const dt=ts?Math.max(0,Math.min(100,now-ts)):0;ts=now;
  if(!waiting.value&&!error.value){
    if(playing.value && !document.hidden && !awaitingMesh.value){
      const next=holding.value?undefined:list.value[head.value+1];
      const cursor=advanceCreation(timed.value[head.value]??beat.value,next && timed.value[head.value+1],at.value,dt*speed.value);
      if(cursor.forward)head.value++;
      at.value=cursor.at;
      if(!next && cursor.at===1 && (mode.value==="replay"||!active.value))mode.value="done";
    }
    if(demoOpen.value&&demoRunning.value&&currentTake.value&&!document.hidden){
      clipTime.value=Math.min(clipTime.value+dt*.001*speed.value,currentTake.value.seconds);
      if(clipTime.value>=currentTake.value.seconds)demoRunning.value=false;
    }
    if(scene && frame.value===displayBeat.value.id && (chapter.value===1||displayBeat.value.mesh||displayBeat.value.outline)){
      try{
        if(playing.value && chapter.value===1){
          const plan=list.value[head.value+1];
          const asset=plan?.outline??plan?.mesh;
          if(plan?.chapter===2 && asset){
            scene.prepareForm();
            scene.prepareContours(asset);
          }
        }
        const next=scene.render(pose.value.chapter,pose.value.t,pose.value.stationary,take.value,titleOffset(dt),liveSurvey(dt),replayTime.value);
        if(next.drawn && next.total && ac)present(ac.signal);
        if(!introPending.value)remember(next.drawn);
        if(playing.value && !inspecting.value && !document.hidden && (chapter.value===3||chapter.value===4)){
          const upcoming=list.value[head.value+1];
          if(upcoming?.mesh?.hash && upcoming.chapter===chapter.value+1)
            scene.prepareFinish(upcoming.mesh,upcoming.chapter===5);
        }
        if((chapter.value===5&&(next.lamp.az!==stats.value.lamp.az||next.lamp.elevation!==stats.value.lamp.elevation||next.enabled!==stats.value.enabled))||
          next.passSeq!==stats.value.passSeq||next.recordedPasses!==stats.value.recordedPasses||next.relief!==stats.value.relief||next.highlighted!==stats.value.highlighted||next.groups!==stats.value.groups||next.shown!==stats.value.shown||next.total!==stats.value.total||next.label!==stats.value.label||
          next.detail!==stats.value.detail||next.hasBounds!==stats.value.hasBounds||next.joints!==stats.value.joints)stats.value=next;
      }catch(e){error.value=String(e);mode.value="paused"}
    }
  }
  raf=requestAnimationFrame(tick);
}
let init:ReturnType<typeof createCreationScene>|undefined;
// Share pinned reads across chapters in this viewer only. Concurrent seeks
// may abandon their own result without cancelling the next chapter's input.
const lifetime=new AbortController();
const documents=new Map<string,ReturnType<typeof jsonAsset>>();
function jsonAsset(a:Asset){
  return checkedBytes(a,lifetime.signal).then(data=>JSON.parse(new TextDecoder().decode(data)));
}
function read(a:Asset){
  const key=a.hash;
  if(!key)return jsonAsset(a);
  const cached=documents.get(key);
  if(cached)return cached;
  if(documents.size>=6)documents.delete(documents.keys().next().value!);
  const result=jsonAsset(a);
  documents.set(key,result);
  result.catch(()=>{if(documents.get(key)===result)documents.delete(key)});
  return result;
}
function preparePlayback(){
  if(dead||!playing.value||inspecting.value||error.value)return;
  const next=list.value.slice(head.value+1);
  const plan=next.find(b=>b.chapter===2),surface=next.find(b=>b.chapter===4);
  const form=plan?.outline??plan?.mesh??next.find(b=>b.chapter===3)?.mesh;
  if(!form?.hash&&!surface?.mesh?.hash)return;
  if(plan?.solution?.hash)void read(plan.solution).catch(()=>{});
  if(!canvas.value||!overlay.value)return;
  init??=createCreationScene(canvas.value,overlay.value,pauseForOrbit);
  const revision=list.value;
  init.then(instance=>{
    if(dead||!playing.value||revision!==list.value)return;
    scene=instance;
    if(form?.hash)instance.prepare(form);
    if(surface?.mesh?.hash)instance.prepare(surface.mesh);
  },()=>{ /* show reports renderer startup failures at the affected chapter. */ });
}
watch([list,playing],preparePlayback,{flush:"post"});
let presentingFrame:AbortSignal|undefined;
function present(signal:AbortSignal){
  if(!onPaper.value||presentingFrame===signal)return;
  presentingFrame=signal;
  requestAnimationFrame(()=>requestAnimationFrame(()=>{
    if(!signal.aborted&&!dead)onPaper.value=false;
  }));
}
async function show(b:Beat){
  if(!canvas.value||!overlay.value)return;
  ac?.abort();ac=new AbortController();
  const signal=ac.signal;
  if(b.chapter===1||(!b.outline&&!b.mesh))onPaper.value=true;
  else if(referenceLift.value<1 && sourceUrl.value)onPaper.value=false;
  clearFinish();clearLight();stopDemo();takes.value=[];waiting.value=true;error.value="";frame.value="";
  if(compare.value)comparePhoto();
  try{
    if(b.source && previousPhoto!==b.source.url){
      const file=await checkedBytes(b.source,signal);
      if(signal.aborted)return;
      const url=URL.createObjectURL(new Blob([file]));
      const im=new Image();im.src=url;
      try{await im.decode()}catch(e){URL.revokeObjectURL(url);throw e}
      if(signal.aborted){URL.revokeObjectURL(url);return}
      const old=sourceUrl.value;
      sourceUrl.value=url;
      if(old)nextTick(()=>URL.revokeObjectURL(old));
      previousPhoto=b.source.url;
      sourceRatio.value=im.naturalWidth/im.naturalHeight;
    }else if(!b.source&&previousPhoto){
      const old=sourceUrl.value;sourceUrl.value="";previousPhoto="";
      nextTick(()=>URL.revokeObjectURL(old));
    }
    if(b.chapter===1){
      if(canvas.value){delete canvas.value.dataset.detail;delete canvas.value.dataset.surfaceCount}
      const inv=b.inventory?await read(b.inventory):undefined;
      const prior=list.value[head.value-1]?.inventory;
      const before=prior?(prior.url===b.inventory?.url?inv:await read(prior)):null;
      if(signal.aborted)return;
      previousCount.value=before?.items?.filter((i:{region:string})=>i.region?.includes("..")).length||0;
      inventory.value=inv;
    }else{
      const bp:SolvedBlueprint|null=b.solution?await read(b.solution):b.legacy&&!inspecting.value?props.project.blueprint:null;
      if(signal.aborted)return;
      if(b.solution&&bp)solved.value={url:b.solution.url,plan:bp};
      if(!b.outline&&!b.mesh){
        // The SVG preview also works before the device has initialized.
        stats.value={...stats.value,enabled:false,groups:[],total:0,shown:0,hasBounds:!!bp?.envelope?.aabb};
        axesShown.value=b.id;
        frame.value=b.id;
        return;
      }
      if(!init)init=createCreationScene(canvas.value,overlay.value,pauseForOrbit);
      const instance=await init;
      if(dead||signal.aborted)return;
      scene=instance;backend.value=canvas.value.dataset.backend||"";
      if(b.chapter===2 && list.value[head.value-1]?.chapter===1 && b.inventory){
        const paired=await read(b.inventory);
        if(signal.aborted)return;
        inventory.value=paired;
      }
      await scene.load(b.outline??b.mesh,bp,signal,b.priorRoot);
      if(signal.aborted)return;
      if(b.chapter===6){
        if(!inspecting.value&&!still.value){
          const clay=list.value[lastIndex(3)], key=tileKeys.value[2];
          if(key&&clay?.mesh?.hash&&!clay.priorRoot&&clay.mesh.hash!==b.mesh?.hash&&layeredKey.value!==key){
            // Prepare only verified saved geometry. Never infer movement
            // from a thumbnail, a part count or a newer revision.
            const saved=clay.solution?read(clay.solution):Promise.resolve(clay.legacy?props.project.blueprint:null);
            const view=scene,asset=clay.mesh;
            void saved.then(data=>!signal.aborted&&view.supportsLayers(asset,data)).then(can=>{
              if(can&&!signal.aborted&&key===tileKeys.value[2])layeredKey.value=key;
            }).catch(()=>{/* Defer an actual load error to the selected chapter. */});
          }
        }
        takes.value=namedTakes(scene.takes(),b.solution?.hash?bp?.sequences:undefined);
        takeIndex.value=0;
        if(!inspecting.value){
          takeSource.value=b.mesh?.url||"";
          autoLength.value=takeLength(takes.value[0]);
        }
        const c=b.camera?(await read(b.camera))?.clay:undefined;
        if(signal.aborted)return;
        const valid=(a:unknown)=>Array.isArray(a)&&a.length===3&&a.every(Number.isFinite);
        match.value=valid(c?.eye)&&valid(c?.target)&&c.fov>5&&c.fov<150?c:undefined;
      }
      await nextTick();
      if(signal.aborted)return;
      const result=scene.render(pose.value.chapter,pose.value.t,pose.value.stationary,take.value,0,0,replayTime.value);
      if(!result.total)throw Error("This file contains no visible geometry.");
      if(result.drawn)present(signal);
      stats.value=result;
      const clay=list.value[lastIndex(3)];
      if(!inspecting.value&&b.mesh&&clay?.mesh&&(b.mesh.hash||b.mesh.url)===(clay.mesh.hash||clay.mesh.url)){
        layeredKey.value=result.layered&&!clay.priorRoot?tileKeys.value[2]:"";
      }
      if(!introPending.value)remember(result.drawn);
    }
    if(!signal.aborted){
      frame.value=b.id;
      if(arriving.value){
        // Leave the verified still in place through the first presentation.
        // An early seek or replay always takes ownership immediately.
        const visible=()=>!dead&&!signal.aborted;
        requestAnimationFrame(()=>{
          if(!visible())return;
          scene?.refreshPresentation();
          requestAnimationFrame(()=>{
            if(!visible())return;
            scene?.refreshPresentation();
            arriving.value=false;
          });
        });
      }
      // Fetch the small, pinned opening inventory while the finished model
      // is visible. A dozen plate previews mustn't block the first frame.
      if(!active.value && !inspecting.value && b.chapter===6){
        const first=list.value[0];
        if(first.chapter===1&&first.inventory?.hash)void read(first.inventory).catch(()=>{});
      }
    }
  }catch(e){
    if(!signal.aborted){
      onPaper.value=true;
      // A producer may still be replacing a working file. A later revision
      // must retry automatically without overriding a manual pause.
      if(mode.value!=="live"||!active.value)mode.value="paused";
      error.value=e instanceof Error?e.message:String(e);
      if(!scene)init=undefined;
    }
  }finally{if(!signal.aborted) waiting.value=false}
}
// Text, heartbeats and preparation counts can change without a GLB load.
watch(()=>{
  const b=displayBeat.value;
  return [b.id,(b.outline??b.mesh)?.url,b.mesh?.construction?.seq,b.priorRoot?.url,b.solution?.url,b.source?.url,
    b.inventory?.url,b.camera?.url,inspectVersion.value].join("|");
},()=>show(displayBeat.value),{flush:"post"});
onMounted(()=>{
  if(host.value?.parentElement)onStageSize.observe(host.value.parentElement);
  show(beat.value);preparePlayback();raf=requestAnimationFrame(tick)
});
onBeforeUnmount(()=>{
  onStageSize.disconnect();dead=true;ac?.abort();lifetime.abort();documents.clear();cancelAnimationFrame(raf);
  if(sourceUrl.value)URL.revokeObjectURL(sourceUrl.value);
  if(scene)scene.dispose();else init?.then(s=>s.dispose(),()=>{});
});
</script>
<template>
  <section class="creation-sequence" @pointermove="wake" @pointerdown="wake" @keydown="wake" @focusin="wake"
    :style="curtain" :class="{theatre,quiet,showing,readyToWatch,'director-intro':cover,insetShot:chapter===4&&at>.23&&at<.95,testing:demoOpen,blue:sheet>0,night:sheet>.24,lightFoot:sheet<.84,refsheet:chapter===1,immersive:chapter>1 && !compare}" :data-chapter="chapter" :data-mode="mode"
    :data-pass-seq="stats.passSeq" :data-recorded-passes="stats.recordedPasses" :data-relief="!!relief && at<.98" :data-drafting="showDraft" :data-event="displayBeat.event.seq||0" :data-mesh="(displayBeat.outline??displayBeat.mesh)?.hash" :data-ready="!!frame&&!waiting&&!error" :data-backend="backend"
    :data-take="take?take.index:undefined" :data-take-seconds="take?.seconds.toFixed(3)" :data-position="Math.floor(at*100)" :data-pieces="stats.shown" :data-available="stats.total" aria-label="Creation viewer">
    <div class="canvas-area" ref="host">
      <div v-if="chapter>=5" class="softbox" aria-hidden="true"/>
      <div class="drawing-paper" aria-hidden="true"/>
      <header>
        <div class="identity">
          <div v-if="cover" class="kicker"><span class="pulse"/>Creation</div>
          <div v-else-if="revisionOpen" class="kicker">{{priorClay?"Previous shape":"Revised shape"}}</div>
          <div v-else class="kicker"><span class="pulse" :class="{running:playing}"></span>{{ status }}</div>
          <h2>{{visibleLabel}} <span>0{{focusSlot}} / 0{{entries.length}}</span></h2>
        </div>
        <div class="actions">
          <button v-if="chapter>1&&!showDraft&&!(relief&&at<.98)" class="fit" @click="ghost?resetCompareCamera():(pauseForOrbit(),scene?.fit())" :disabled="compare&&!ghost"><StudioIcon name="maximize" :size="15"/>{{ghost?"Reset":"Fit"}}</button>
          <button v-if="chapter===6&&sourceUrl" @click="comparePhoto" :aria-pressed="compare">{{compare?"Return":"Compare"}}</button>
          <button v-if="chapter===1&&titleCard" @click="mode='paused'" class="brief-button">Read brief</button>
          <button v-if="filmAvailable&&!revisionOpen" class="film-tool" title="Make a film from this design" @click="$emit('film')"><StudioIcon name="film" :size="16"/>Film</button>
          <button v-if="!revisionOpen && !failedStart" :aria-expanded="drawer" @click="toggleHistory"><StudioIcon name="clock" :size="15"/>History</button>
          <button v-if="presenting" @click="emit('presentation')" aria-label="Exit presentation">Exit</button>
          <button v-else @click="$emit('exit')" aria-label="Exit creation" title="Return to model">✕</button>
        </div>
      </header>
      <div v-if="theatre&&chapter===6&&stats.total&&!error&&!waiting" class="signature" aria-hidden="true">
        <span>Bluedraft</span>
        <strong>{{project.displayName||project.name}}</strong>
        <small>{{stats.total}} {{stats.total===1?'piece':'pieces'}}<template v-if="movesLabel"> · {{movesLabel}}</template></small>
      </div>
      <div class="journal" v-if="drawer" role="dialog" aria-label="Build events">
        <div v-if="canTrace" class="trace-tabs">
          <button :aria-pressed="agentLog" @click="agentLog=true">Current build</button>
          <button :aria-pressed="!agentLog" @click="agentLog=false">History</button>
          <button aria-label="Close events" @click="drawer=false">✕</button>
        </div>
        <CreationActivity v-if="canTrace&&agentLog&&jobInfo?.run" :job="jobInfo.run"/>
        <template v-else>
        <div class="j-head">
          <select v-if="runs.length>1" aria-label="Build run" v-model="browsing">
            <option v-for="r of runs" :key="r" :value="r">{{r}}</option>
          </select>
          <strong v-else>Build events</strong>
          <button @click="$emit('history')">Inspector</button>
          <button v-if="!canTrace" aria-label="Close events" @click="drawer=false">✕</button>
        </div>
        <label class="diagnostics"><input type="checkbox" v-model="showDiagnostics"> Technical details</label>
        <div v-if="showDiagnostics&&beat.mesh?.hash" class="checksum"><b>Model · SHA-256</b><code>{{beat.mesh.hash}}</code></div>
        <div class="j-scroll">
          <RepairHistory :key="project.id" :project="project" />
          <button v-for="(b,i) of history" :key="b.id" @click="inspect(i)" :class="{failed:b.event.status==='error',current:b.id===beat.id || (b.event.seq!=null && b.event.runId===beat.event.runId && b.event.seq===beat.event.seq)}">
            <span>{{chapters[b.chapter-1]}} · {{b.event.status==='error'?'Failed':b.preview?'Preview':b.event.phase}}</span>
            <time>{{(b.event.capturedAt||b.event.time)?.slice(11,19)}}{{b.event.time?' UTC':''}}</time>
            <strong>{{eventDescription(b.event)}}</strong>
            <code v-if="showDiagnostics">{{diagnostics(b.event.errorDetail?.message||b.event.message||b.event.task||b.event.phase)}}</code>
          </button>
        </div>
        </template>
      </div>
      <div class="surface" :class="{placing,compare,ghost,paired:compare&&!overlayPhoto,zoomed:zoomCompare&&compare&&!overlayPhoto}" :style="{'--ratio':reference?.ratio||sourceRatio}">
        <Transition name="first-light">
          <CreationArrival v-if="introPending" :project :hash="(displayBeat.outline??displayBeat.mesh)?.hash" :source="sourceUrl"/>
        </Transition>
        <section v-if="cover" class="caption-panel">
          <h3 :class="{longer:captionLength>23,longest:captionLength>40}" :title="project.displayName||project.name">{{project.displayName || (project.name===project.id?project.name.replace(/[-_]+/g,' '):project.name)}}</h3>
          <div>{{stats.total}} {{stats.total===1?'piece':'pieces'}}<template v-if="movesLabel"> · {{movesLabel}}</template></div>
          <button type="button" class="start-film" @click="replay" aria-label="Replay the creation from the beginning">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 3 21 12 7 21Z"/></svg>Watch creation
          </button>
          <div class="originals" v-if="comparePhotos.length&&sourceUrl">
            <template v-for="(item,i) in comparePhotos.slice(0,4)" :key="item.asset.url">
              <button v-if="item.url" @click="compareAt(i)" :aria-label="'Check against '+item.label" :title="item.label"><img :src="item.url" alt=""/></button>
            </template>
          </div>
        </section>
        <button class="inspect-photo" v-if="compare&&!overlayPhoto" :aria-pressed="zoomCompare" :aria-label="zoomCompare?'Reset photo':'Zoom photo'" @pointermove="zoomAt" @pointerdown="zoomAt" @click="zoomCompare=!zoomCompare">
          <img class="ambient" :src="reference?.url||sourceUrl" alt="" aria-hidden="true"/>
          <img class="subject" :src="reference?.url||sourceUrl" :alt="reference?.label||'Original reference'" :style="{transformOrigin:origin,transform:zoomCompare?'scale(2.4)':'none'}"/>
          <span>{{zoomCompare?'−':'+'}}</span>
        </button>
        <div v-if="compare&&ghost" class="edge-control">
          <label>Edges<input type="range" v-model.number="edgeAlpha" min="0" max="100" aria-label="Photo edge opacity"/></label>
          <button class="magnify" @click="zoomStudy" :aria-pressed="magnify" aria-label="Magnify comparison">{{magnify?'1×':'2×'}}</button>
          <button @pointerdown="showOriginal" @pointerup="peekOriginal=false" @lostpointercapture="peekOriginal=false" @pointercancel="peekOriginal=false"
            @keydown.space.prevent="peekOriginal=true" @keydown.enter.prevent="peekOriginal=true" @keyup="peekOriginal=false" @blur="peekOriginal=false">Hold for photo</button>
        </div>
        <div v-if="compare" class="compare-picks" role="group" aria-label="Reference options">
          <template v-if="comparePhotos.length>1">
            <button v-for="(p,i) in comparePhotos" :key="p.asset.url" :disabled="!p.url" :title="p.label" :aria-label="'Compare with '+p.label" :aria-pressed="photoIndex===i" @click="viewPhoto(i)">
              <img v-if="p.url" :src="p.url" alt=""/><span v-else>…</span>
            </button>
          </template>
          <button class="compare-mode" @click="viewPhoto(photoIndex,!overlayPhoto,false)">{{overlayPhoto?'Side by side':'Overlay'}}</button>
          <button class="compare-mode edge-mode" :class="{on:ghost}" @click="viewPhoto(photoIndex,true,!ghost)">{{ghost?'Wipe':'Edges'}}</button>
        </div>
        <div class="viewport" :class="{magnify:ghost&&magnify}" :style="{'--detail-at':detailAt,visibility:chapter===1||error||(!displayBeat.mesh&&!displayBeat.outline)?'hidden':'visible'}">
          <canvas ref="canvas" class="mesh" aria-label="Drag to orbit or select a part to inspect" @pointerdown.capture="pickStart" @pointerup.capture="pickEnd" @pointercancel="press=undefined"/>
          <canvas ref="overlay" class="dimensions"/>
          <CreationEdgeStudy v-if="compare&&ghost" :opacity="edgeAlpha" :peek="peekOriginal" :source="reference?.url||sourceUrl"/>
          <template v-else-if="compare&&overlayPhoto">
            <img class="wipe" alt="Original reference" :src="reference?.url||sourceUrl" :style="{clipPath:'inset(0 '+(100-split)+'% 0 0)'}">
            <span class="divider" :style="{left:split+'%'}"><b>↔</b></span>
            <input class="sweep" type="range" v-model.number="split" aria-label="Reference comparison" min="0" max="100"/>
          </template>
          <div v-if="compare&&ghost&&magnify" class="photo-pan" @pointerdown="focusStudy" @pointermove="focusStudy"/>
        </div>
        <CreationLight class="sun-control" v-if="chapter===5&&stats.enabled&&stats.total&&!error&&!waiting&&!picked" :angles="stats.lamp"
          :changed="lightTest" :left="stats.drawerLeft" @adjust="adjustLight" @reset="clearLight"/>
        <aside v-if="chapter===4&&stats.groups.length&&!error&&!waiting&&!picked" class="finish-strip"
          :class="{left:stats.drawerLeft}" aria-label="Sampled colours">
          <strong>Colour study</strong>
          <button v-for="(sample,i) in stats.groups" :key="i" :aria-label="'Show similar colours · '+sample.name"
            :style="{'--chip':sample.hex}" :title="sample.name+' · '+sample.hex+' · '+sample.count+' pieces'"
            :aria-pressed="finishFocus===i" :class="{brushing:stats.highlighted===i}" @click="showFinish(i)">
            <i></i><span>{{sample.name}}</span>
          </button>
          <button class="all-finishes" v-if="finishFocus>=0" @click="clearFinish">All</button>
        </aside>
        <div v-if="placing" class="pin-invitation" role="status">
          Select a spot on the clay to leave a note.
          <button @click="placing=false" aria-label="Dismiss pin placement">✕</button>
        </div>
        <section v-if="picked" class="selection" :class="{writing}" aria-label="Inspected part">
          <div class="selected-title"><strong>{{picked.name}}</strong><button @click="clearPick" aria-label="Dismiss selection">✕</button></div>
          <div class="size" :title="tr('Mesh bounds in world coordinates')">{{measured}}</div>
          <div class="part-actions" v-if="!writing">
            <button v-if="currentResult && hasPart" @click="emit('focusPart',picked.part)">Inspect in model</button>
            <button v-if="currentResult" class="primary" @click="writing=true">{{changeHere?'Request a change':'Add note'}}</button>
            <button v-else-if="!currentResult" @click="goToLatest">Open latest result</button>
          </div>
          <form v-else @submit.prevent="savePoint">
            <label>{{tr("What should change?")}}
              <textarea ref="pinText" rows="3" maxlength="1800" v-model="pointNote" required :disabled="pointBusy"/>
            </label>
            <span v-if="pointError" role="alert">{{pointError}}</span>
            <span v-else-if="!currentResult" role="alert">A newer result arrived. Select the part again.</span>
            <span v-else>{{changeHere?"Save a local pin, then review before sending.":"Saved locally on this model."}}</span>
            <div class="part-actions">
              <button v-if="pointNote.trim()" type="button" @click="pointNote='';writing=false" :disabled="pointBusy">Discard</button>
              <button type="button" @click="writing=false" :disabled="pointBusy">Back</button>
              <button class="primary" :disabled="pointBusy||!currentResult||!pointNote.trim()">{{changeHere?'Save & continue':'Save pin'}}</button>
            </div>
          </form>
        </section>
        <div v-if="!picked&&chapter===6&&!compare&&!waiting&&!error&&takes.length&&beat.event.status!=='error'" class="demo" :class="{expanded:demoOpen}">
          <button v-if="!demoOpen" class="try" @click="launchDemo" aria-label="Try motion">
            <span aria-hidden="true">{{take?'≋':'▷'}}</span> {{take?takes[take.index].label:'Try motion'}}
          </button>
          <template v-else-if="currentTake">
            <button @click="launchDemo" :aria-label="demoRunning?'Pause motion':'Play motion'">{{demoRunning?'Ⅱ':'▷'}}</button>
            <select v-if="takes.length>1" aria-label="Animation" v-model="takeIndex" @change="chooseDemo">
              <option v-for="(clip,i) in takes" :key="i" :value="i">{{clip.label}}</option>
            </select>
            <span v-else>{{currentTake.label}}</span>
            <div v-if="timing" class="cue" :title="cueTitle">
              <b>{{cueTitle}}</b>
              <i v-for="(c,i) in timing" :key="i" :class="{on:c.start<=clipTime&&clipTime<c.end}"
                :style="{left:c.start/currentTake.seconds*100+'%',width:(c.end-c.start)/currentTake.seconds*100+'%'}"/>
            </div>
            <input type="range" min="0" :max="currentTake.seconds" step="any" v-model.number="clipTime" @input="demoRunning=false" aria-label="Motion time"/>
            <small>{{clipTime.toFixed(1)}}s</small>
            <button v-if="subject" class="follow-part" :title="'Track '+subject+' in detail'" :aria-pressed="followDetail" @click="followMotion">
              {{followDetail?"Following":"Follow"}}
            </button>
            <button @click="stopDemo" aria-label="Close motion">✕</button>
          </template>
        </div>
        <button class="reference-card" v-if="!showing&&!demoOpen&&!picked&&chapter===6&&sourceUrl&&beat.source&&!compare&&!waiting&&!error&&stats.total"
          :style="{'--expose':Math.min(1,at*3)}" @click="comparePhoto" aria-label="Check against original reference">
          <img :src="sourceUrl" alt=""/>
          <span>{{opening.photos.length>1?'Compare views':'Source photo'}} <b>↔</b></span>
        </button>
        <CreationOpening v-if="(chapter===1||referenceLift<1)&&!error&&hasOpening"
          ref="opener" :headline="titleCard" :job="beat.event.runId&&jobInfo?.run?.runId===beat.event.runId?jobInfo.run:null" :key="project.id" :class="{lift:chapter===2}" :opening :source="sourceUrl"
          :at="chapter===1&&!still?at:1" :live="mode==='live'&&active" :fallback="writtenBrief" @hold="mode='paused'"/>
        <CreationReference v-else-if="(chapter===1||referenceLift<1)&&beat.source&&sourceUrl&&!error" :class="{lift:chapter===2}" :project-id="project.id" :swatches="beat.evidence?.swatches" :source="sourceUrl" :inventory :at="chapter===1&&!still?at:1" :previous="previousCount"/>
        <Transition name="unfold" :css="!still&&!replayClock">
          <CreationDraft v-if="showDraft" :playhead="!error?study?.ms:undefined"
            :class="{'replay-paper':study&&!error,'replay-wipe':study&&study.wipe>0&&!error}"
            :style="study?{'--wipe-delay':(-820*study.wipe)+'ms'}:undefined" :title="project.displayName||project.name" :plan="draftPlan"
            :photo="sourceUrl" :playing="playing&&!still&&!inspecting&&beat.event.status!=='error'"
            :time="project.pipeline?.updatedAt" :live="active&&mode==='live'">
            <button v-if="error" class="retry" :title="error" @click="inspectVersion++">{{tr('Retry')}}</button>
          </CreationDraft>
        </Transition>
      </div>
      <ClaySection v-if="revisionOpen&&!error&&revision?.items[revisionIndex]?.section" :profile="revision.items[revisionIndex].section!" :prior="priorClay" :key="revisionIndex"/>
      <div v-if="!revisionOpen&&(!hasRunProblem||inspecting||error)&&(chapter!==1||!opener||waiting||error||inspecting||beat.event.status==='error')" class="facts" :class="{redundant:demoOpen&&!error}">
        <div><span class="note">{{compare?(ghost?"Photo edges · manual alignment":overlayPhoto?(match&&photoIndex===0?"Project camera · approximate match":"Overlay · views not aligned"):"Visual comparison"):note}}</span>
          <strong :title="info" :class="{failed:error||beat.event.status==='error'}">{{info}}</strong>
        </div>
        <span v-if="inspecting&&!waiting&&!error&&stats.detail&&(chapter===4||chapter===5)" class="prep">{{stats.detail}}</span>
        <span v-else-if="chapter===6&&!compare&&stats.total&&beat.mesh?.hash" class="prep">{{stats.total}} {{stats.total===1?'piece':'pieces'}}<template v-if="movesLabel"> · {{movesLabel}}</template></span>
        <span v-else-if="prep&&!compare" class="prep">{{prep}}</span>
      </div>
    </div>
    <div v-if="theatre" class="watch-line" aria-hidden="true"><i :style="{transform:'scaleX('+progress/rail.max+')'}"/></div>
    <ClayCompare v-model:index="revisionIndex" v-if="revisionOpen&&revision" :facts="revision" :prior="priorClay" :busy="waiting" @previous="priorClay=$event" @examine="scene?.examine($event)" @close="closeRevision"/>
    <BuildProgress @try-movement="emit('tryMovement',$event)" v-show="!revisionOpen && (mode==='done' || mode==='live' || !!jobInfo?.draft || !!jobInfo?.run && jobInfo.run.state!=='done')" ref="build" :can-compare="!!priorBeat&&!!revision" @compare="openRevision" @activity="activity" @change="jobInfo=$event" @saved="saved=$event" :key="project.id" :id="project.id" :clay-hash="beat.mesh?.hash" :run-id="project.pipeline?.runId" :reviewable="reviewableClay"
      @latest="goToLatest" @options="$emit('options')" @pin="startClayPin" :placing="placing" :editing-pin="writing||pointBusy" @reload="$emit('reload')" @review="$emit('review')"/>
    <footer v-if="!briefOnly&&!revisionOpen" :class="{following:active}">
      <div v-if="!singleBrief" class="track" :class="{layered}" :style="{'--slots':entries.length}" role="group" aria-label="Creation chapters">
        <button v-for="(entry,i) in entries" :key="entry.slot" :class="{here:focusSlot===i+1,visited:focusSlot>i+1&&rail.counts[entry.ch-1]}" :disabled="!rail.counts[entry.ch-1]"
          :title="rail.counts[entry.ch-1] ? entry.label+' · '+(i+1) : entry.label+' · unavailable'" :aria-current="focusSlot===i+1?'step':undefined" :aria-label="entry.label" @click="chooseSlot(i+1)">
          <ChapterTile ref="tiles" :index="entry.slot" :stamp="tileKeys[entry.ch-1]" :source="sourceUrl" :empty="!rail.counts[entry.ch-1]"/>
          <span class="tile-copy"><b aria-hidden="true">0{{i+1}}</b><span class="wide-name">{{entry.label}}</span><span class="short-name">{{['','Ref','Plan','Clay','Finish','Light','Reveal','Fit'][entry.slot]}}</span></span>
        </button>
      </div>
      <div v-if="!singleBrief" class="timeline" :style="{'--rail-start':rail.left+'%','--span':rail.width+'%','--pos':(rail.left+rail.width*(progress-rail.min)/(rail.max-rail.min))+'%'}">
        <div class="groove"><i v-if="!inspecting" v-for="n in entries.length-1" :key="n" :style="{left:n/entries.length*100+'%'}"/></div>
        <input class="seek" type="range" aria-label="Scrub creation" :min="rail.min" :max="rail.max" step="1" :value="progress"
          :aria-valuetext="visibleLabel+' · '+time(elapsed)" @pointerdown="mode='paused'" @input="scrub"/>
      </div>
      <div class="transport">
        <div v-if="failedStart" class="recover-build">
          <button class="history-action" :aria-expanded="drawer && !agentLog" @click="toggleHistory"><StudioIcon name="clock" :size="16"/>{{drawer && !agentLog ? "Hide history" : "View history"}}</button>
          <button v-if="!hasRunProblem||!jobInfo?.available" @click="emit('options')">Build options</button>
        </div>
        <button v-else class="play" @click="toggle" :aria-label="playing?'Pause':readyToWatch?'Watch creation':'Play'" :title="playing?'Pause':readyToWatch?'Watch creation':'Play'">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="playing?'M5 4h5v16H5zM14 4h5v16h-5z':'M6 3 21 12 6 21Z'"/></svg>
          <span v-if="readyToWatch">Watch creation</span><span v-else-if="playing">Pause</span>
        </button>
        <button v-if="!failedStart" class="again" @click="replay" aria-label="Replay" title="Replay from the start">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4v6h6M4 10A8 8 0 1 1 5 17" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="2" fill="none"/></svg>
          <span>Replay</span>
        </button>
        <button class="follow" v-if="active||pending" :disabled="mode==='live'" @click="goToLatest">{{mode==='live'?(active?'Live':'Latest'):active?"Follow live":"Latest"}}</button>
        <span class="clock" v-if="!failedStart&&(!active||mode!=='live')" title="Replay time">{{time(elapsed)}} <span>/ {{time(total)}}</span></span>
        <span class="spacer"></span>
        <button v-if="readyToWatch && !failedStart && !presenting && project.glbs?.length" class="continue-workspace" @click="emit('exit')">Open workspace <StudioIcon name="arrow-right" :size="15"/></button>
        <button v-if="saved&&!active&&!showing&&!failedStart" class="new" @click="$emit('options')">Build new version</button>
        <button class="show-wide" :aria-pressed="!!presenting" @click="emit('presentation')" :aria-label="presenting?'Return to workbench':'Presentation mode'" title="Presentation (F)">
          <StudioIcon v-if="!presenting" name="maximize"/><svg v-else viewBox="0 0 24 24"><path d="M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6" fill="none" stroke="currentColor" stroke-width="2"/></svg>
        </button>
        <button class="speed" v-if="!failedStart" @click="speed=speed===1?2:speed===2?.5:1" aria-label="Playback speed" :title="'Playing at '+speed+'×'">{{speed}}×</button>
      </div>
    </footer>
  </section>
</template>
<style scoped>
.creation-sequence{--txt:#1d3047;--quiet:#576c82;--line:#0a294e20;--glass:#ffffffab;--accent:#1467c6;color:var(--txt);position:absolute;inset:0;background:#eef1f4;display:flex;flex-direction:column;z-index:20;container:creation / size;font:14px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.canvas-area{flex:1;min-height:0;display:flex;flex-direction:column;background:radial-gradient(ellipse at 50% 32%,#fff 0%,#eff2f6 60%,#dbe3ea 100%)}
.night .canvas-area,.refsheet .canvas-area{--glass:#174269c9;--txt:#f6fbff;--quiet:#bed7eb;--line:#ffffff32;color:var(--txt);background:#10253c}

.canvas-area{position:relative;isolation:isolate;overflow:hidden}
.refsheet .canvas-area{background-color:#0b213d;background-image:radial-gradient(ellipse at 25% 30%,#224c7377,transparent 72%),
  radial-gradient(#84b8f72e .78px,transparent .98px);background-size:100% 100%,20px 20px}
.night .canvas-area{background:radial-gradient(ellipse at 50% 32%,#fff 0%,#eff2f6 60%,#dbe3ea 100%)}
.drawing-paper,.unfold-leave-active,.replay-paper{background-color:#0b3267;
  background-image:linear-gradient(#88c8ff12 1px,transparent 1px),linear-gradient(90deg,#88c8ff12 1px,transparent 1px),linear-gradient(#69bbec0b 1px,transparent 1px),linear-gradient(90deg,#69bbec0b 1px,transparent 1px),radial-gradient(ellipse at 48% 40%,#174d89,#0a2a52);
  background-size:100px 100px,100px 100px,20px 20px,20px 20px,100% 100%}
.drawing-paper{pointer-events:none;position:absolute;inset:0;z-index:-1;opacity:var(--ink-strength);
  mask-image:linear-gradient(187deg,#000 calc(var(--cover) - 20%),transparent calc(var(--cover) + 20%))}
.blue .facts{color:#163556;--quiet:#485b78}
.night .facts{color:#f7fcff;--quiet:#bcdef1}
.blue.lightFoot .facts{color:#112d49;--quiet:#314a67}
.blue.lightFoot.night .facts>div,.blue.lightFoot.night .prep{background:#f3f8fdb8;box-shadow:0 0 12px 6px #f3f8fdb8;border-radius:6px}
.blue.night .identity{text-shadow:0 1px 3px #0a254680}
.lift{pointer-events:none;opacity:calc(1 - var(--lift));transform:translateX(calc(-3% * var(--lift))) scale(calc(1 - var(--lift)*.045))}
.lift :deep(aside),.lift :deep(.copy),.lift :deep(.opening-tabs),.lift :deep(.desk section),.lift :deep(.desk.plan){opacity:max(0,calc(1 - 3 * var(--lift)))}
.blue .viewport{opacity:var(--lift)}

header,.facts,.transport,.actions,.kicker{display:flex;align-items:center;gap:8px}
header,.facts{justify-content:space-between;padding:18px clamp(16px,3cqw,42px) 6px}
.kicker,.note{color:var(--quiet);text-transform:uppercase;letter-spacing:.12em;font-size:10px;font-weight:650}
.pulse{background:currentColor;width:6px;height:6px;border-radius:50%}
.pulse.running{background:#0fc89f;box-shadow:0 0 0 4px #0fc89f21}
h2{letter-spacing:-.04em;font-size:clamp(21px,3.1cqw,34px);font-weight:600;margin:3px 0 0;color:inherit}
h2 span{font:500 11px monospace;color:var(--quiet);letter-spacing:.03em;margin-left:8px;vertical-align:middle}
button{border:1px solid var(--line);color:inherit;background:var(--glass);padding:8px 12px;border-radius:9px;cursor:pointer;font-size:13px;font-weight:520;line-height:1.2;white-space:nowrap}
.journal{position:absolute;right:12px;top:min(74px,14%);bottom:12px;width:min(430px,calc(100% - 24px));display:flex;flex-direction:column;background:#fff;color:#1d3047;box-shadow:0 12px 50px #071e3a35;z-index:6;border-radius:14px;border:1px solid #28376022;overflow:hidden}
.j-head{display:flex;gap:8px;padding:12px;align-items:center}
.j-head select,.j-head strong{flex:1;min-width:0;color:#274768;background:#f0f5fc;border:0;padding:9px;border-radius:8px}
.j-head button{background:#e7eef5;color:#1b3755}
.j-scroll{overflow:auto}
.diagnostics{display:flex;font-size:12px;align-items:center;gap:7px;padding:0 13px 10px;cursor:pointer}
.j-scroll code{grid-column:1/-1;font-size:11px;overflow-wrap:anywhere;white-space:pre-wrap;opacity:.82}
.j-scroll button{display:grid;grid-template-columns:1fr auto;background:none;border:0;border-top:1px solid #143d631a;text-align:left;width:100%;border-radius:0;gap:5px;padding:14px 18px;white-space:normal}
.j-scroll time,.j-scroll span{font-size:11px;opacity:.8}
.j-scroll strong{grid-column:1/-1;overflow-wrap:anywhere}
.j-scroll .current{background:#e7f2ff}
button:not(:disabled):hover,button[aria-pressed=true]{background:var(--accent);color:white}
button:disabled{opacity:.48;cursor:default}
@media(prefers-reduced-motion:no-preference){.first-light-leave-active{transition:clip-path .44s cubic-bezier(.44,0,.18,1);clip-path:polygon(-30% 0,100% 0,100% 100%,-50% 100%)}.first-light-leave-to{clip-path:polygon(125% 0,130% 0,130% 100%,100% 100%)}}
.surface{position:relative;min-height:0;flex:1;display:grid;place-items:center;container-type:size}
.viewport{position:absolute;inset:0}
[data-drafting=true] .viewport,[data-relief=true] .viewport{pointer-events:none}
.viewport>*{position:absolute;inset:0;display:block;width:100%;height:100%;margin:0}
.mesh{cursor:grab;touch-action:none}
.mesh:active{cursor:grabbing}
.dimensions{pointer-events:none}
.finish-strip{position:absolute;right:3%;top:48%;transform:translateY(-50%);display:grid;grid-template-columns:minmax(0,1fr);gap:4px;justify-items:stretch;width:clamp(130px,14cqw,190px);pointer-events:none}
.finish-strip.left{right:auto;left:3%}
.finish-strip strong{color:#47627a;text-transform:uppercase;font-size:10px;letter-spacing:.12em;margin:0 0 7px 8px}
.finish-strip button{min-width:0;pointer-events:auto;display:flex;gap:9px;align-items:center;color:#27415b;border:1px solid transparent;background:#f6f9fe75;box-shadow:none;text-align:left;padding:6px 9px;border-radius:22px;min-height:42px}
.finish-strip span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.finish-strip i{display:block;flex:none;border-radius:50%;background:var(--chip);width:25px;height:25px;box-shadow:0 0 0 2px white,0 0 0 3px #17406629,inset 0 0 0 1px #16395825;transition:box-shadow .18s}
.finish-strip .brushing{background:white;color:#112947}
.finish-strip .brushing i{box-shadow:0 0 0 2px white,0 0 0 4px #e08a1d,0 0 12px #dc8b3d77}
.finish-strip .all-finishes{justify-content:center;border-color:#12397027;background:#ffffffb0}
.finish-strip button[aria-pressed=true],.finish-strip button:hover{background:#193d61;color:white}
@container (max-width:1060px) or (max-height:505px){
 .finish-strip,.finish-strip.left{top:auto;bottom:0;right:auto;left:50%;transform:translateX(-50%);display:flex;align-items:center;justify-content:center;gap:1px;width:auto;max-width:100%;background:#f4f8fec9;border-radius:99px;padding:1px 4px}
 .finish-strip button{padding:0;min-width:38px;height:40px;min-height:36px;justify-content:center;background:transparent}
 .finish-strip i{width:22px;height:22px}
 .finish-strip strong,.finish-strip span{display:none}
}
@container (max-height:270px){
 .finish-strip,.finish-strip.left{left:auto;right:1%;transform:none;max-width:47%;overflow:auto;justify-content:start}
 .finish-strip button{min-width:31px;height:32px;min-height:32px}
 .finish-strip i{width:19px;height:19px}
}
.selection{position:absolute;right:3%;bottom:15%;width:min(320px,94%);z-index:3;background:#fbfdfffa;color:#152b44;box-shadow:0 7px 34px #152b4428;border:1px solid #a2b5c757;border-radius:15px;padding:12px 15px;max-height:72%;overflow:auto;overscroll-behavior:contain;font-size:13px}
.selection button{color:#173c64;background:#edf3fa;border-color:#c8d9ec}
.selection button.primary{color:white;background:#155fb4;border-color:#1456a0}
.selected-title,.part-actions{display:flex;align-items:center;justify-content:space-between;gap:6px}
.selected-title strong{font-size:16px;overflow-wrap:anywhere}
.selected-title button{margin-right:-4px;background:none;border:none}
.selection .size{color:#506581;font-size:12px;font-variant-numeric:tabular-nums}
.part-actions{flex-wrap:wrap;justify-content:flex-end;margin-top:12px}
.selection label{display:block;margin-top:14px;font-weight:600}
.selection textarea{width:100%;resize:vertical;display:block;padding:9px;color:#122942;background:white;border:1px solid #a3b8d1;border-radius:8px;font-size:15px;margin:6px 0}
.selection span{font-size:12px;color:#506581}.selection [role=alert]{color:#ab3b0a}
@container(max-width:740px) or (max-height:400px){.selection{bottom:4%;max-height:90%;padding:9px 11px}.selection button{min-height:38px}.selection textarea{font-size:16px}}

.compare .viewport{inset:auto;width:min(100cqw,100cqh * var(--ratio));aspect-ratio:var(--ratio);overflow:hidden;border-radius:5px;box-shadow:0 0 0 1px var(--line)}
.demo{display:flex;gap:6px;align-items:center;position:absolute;bottom:3%;left:3%;max-width:94%;z-index:1}
.demo .try,.demo.expanded{background:#193657;color:white;border-radius:24px;box-shadow:0 4px 10px #193c5c22}
.demo .try{display:flex;gap:9px;align-items:center;max-width:100%;overflow:hidden;padding:10px 16px}
.demo .try span{font-size:17px}
.cue{display:flex;position:absolute;bottom:100%;left:5%;width:90%;pointer-events:none;padding-bottom:11px;justify-content:center}
.cue b{padding:4px 12px;background:#fffffff0;max-width:88%;text-overflow:ellipsis;overflow:hidden;white-space:nowrap;border-radius:22px;font-size:12px;font-weight:600;color:#183452}
.cue i{position:absolute;height:3px;bottom:3px;background:#476b92aa;border-radius:9px}
.cue .on{background:#1671e0;z-index:1}
@container(max-height:385px){.cue{display:none}}
.demo.expanded{padding:4px;left:50%;transform:translateX(-50%);max-width:min(510px,94%);width:90%}
.demo.expanded button{color:white;background:transparent;border:0;min-width:36px;min-height:36px;font-size:16px;padding:5px}
.demo.expanded .follow-part{font-size:12px;min-width:57px;background:#345577;border-radius:20px;padding:5px 8px}
.demo.expanded .follow-part[aria-pressed=true]{background:#a8f2e5;color:#153251}
@container(max-height:314px){.demo .follow-part{display:none}}
@container(max-width:490px){.demo.expanded:has(.follow-part) small{display:none}.demo.expanded:has(.follow-part) select{max-width:27%}.demo.expanded{gap:3px}}
.demo button:hover{background:#28537e}
.demo input{min-width:50px;flex:1;width:80px;accent-color:#83ccff}
.demo select,.demo.expanded span{min-width:60px;max-width:36%;text-overflow:ellipsis;font:inherit;font-size:12px;padding:6px;border:none;border-radius:12px;background:#ffffff16;color:white}
.demo option{color:#10273e}
.demo small{font-size:11px;font-variant-numeric:tabular-nums}
.facts.redundant{visibility:hidden}
@container(max-height:300px){.demo.expanded{bottom:1px;padding:2px}.demo.expanded button{min-height:32px}.demo select{padding:3px}}
@container (max-height:278px){.demo{bottom:0}.demo .try{padding:6px 9px;font-size:11px}}
.reference-card{opacity:var(--expose);display:flex;flex-direction:column;position:absolute;bottom:3%;right:3%;width:min(12cqw,26cqh);border-radius:12px;padding:6px;background:#ffffffc9;box-shadow:0 4px 24px #193c5c12}
.reference-card img{width:100%;height:auto;max-height:41cqh;object-fit:contain;border-radius:7px}
.reference-card span{display:flex;width:100%;align-items:center;justify-content:space-between;padding:8px 6px 3px;font-weight:600;font-size:12px}
.reference-card b{font-size:16px}
@container (max-width:1000px) or (max-height:456px){.reference-card{display:none}}
.divider{width:2px;background:white;box-shadow:0 0 6px #0009}
.sweep{cursor:ew-resize;opacity:0}
.retry{pointer-events:auto;justify-self:start}
@media(prefers-reduced-motion:no-preference){
 .replay-paper{opacity:var(--lift)}
 .unfold-leave-active,.replay-wipe{animation:unfold .82s cubic-bezier(.44,0,.14,1) both;pointer-events:none}
 .unfold-leave-active::after,.replay-wipe::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,#eaffff,#78f7ffbd 3%,#44eafc25 15%,transparent 50%);animation:shine .82s cubic-bezier(.44,0,.14,1) both}
 .replay-wipe,.replay-wipe::after{animation-play-state:paused;animation-delay:var(--wipe-delay)}
 @keyframes unfold{from{clip-path:polygon(0 0,100% 0,100% 100%,-16% 100%)}to{clip-path:polygon(116% 0,116% 0,100% 100%,100% 100%)}}
 @keyframes shine{from{transform:translateX(-9%) skewX(-12deg)}to{transform:translateX(107%) skewX(-12deg)}}
}
.facts{padding-top:9px;padding-bottom:15px}
.facts>div{min-width:0;line-height:1.55}
.facts strong,.prep,.record{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
.failed{color:#da7347}
.prep,.record{color:var(--quiet);font-size:12px;min-width:0}
.prep{flex-shrink:0}
footer{flex:none;background:#fcfdff;border-top:1px solid var(--line);padding:7px clamp(12px,2.5cqw,42px) 10px}
.track{display:grid;grid-template-columns:repeat(var(--slots,6),minmax(0,1fr))}
.track button{display:flex;justify-content:center;align-items:center;gap:7px;background:none;border:0;min-width:0;padding:9px 0;font-size:clamp(11px,1.25cqw,14px);font-weight:550;color:#49617a}
.track svg{flex:none;width:20px;height:20px}
.track .here{color:#075dbc;background:#e6f1ff;font-weight:650}
.track button:disabled{opacity:1;color:#758398}
.track button:not(:disabled):hover{background:#eff5fd;color:#18518c}
.timeline{height:22px;position:relative;display:flex;align-items:center}
.groove{position:absolute;inset:calc(50% - 2px) 0;height:4px;border-radius:4px;background:linear-gradient(to right,#e1e7ef var(--rail-start),var(--accent) var(--rail-start) var(--pos),#dae6f2 var(--pos) calc(var(--rail-start) + var(--span)),#edf1f5 calc(var(--rail-start) + var(--span)))}
.groove i{position:absolute;height:100%;width:4px;margin-left:-2px;background:#fcfdff}
.seek{position:absolute;left:calc(var(--rail-start) - 7px);appearance:none;height:100%;display:block;width:calc(var(--span) + 14px);margin:0;cursor:pointer;border:0;background:none;padding:0;touch-action:pan-y}
.seek::-webkit-slider-thumb{appearance:none;width:14px;height:14px;border:2px solid white;border-radius:50%;background:var(--accent);box-shadow:0 1px 5px #16304755}
.transport{gap:6px}
.transport .recover-build{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13px;line-height:1.35;white-space:normal}
.transport .recover-build button{background:#3154e8;color:white;flex:none;padding:0 13px;border-radius:12px;min-height:44px}
.transport .recover-build .history-action{background:var(--glass);border:1px solid var(--line);color:var(--txt)}
.transport button{border:none;background:transparent;padding:0 10px;min-height:34px;display:flex;align-items:center;justify-content:center;gap:6px}
.transport svg{width:17px;height:17px;fill:currentColor}
.transport .play{background:#152f50;color:white;width:34px;height:34px;padding:0;border-radius:50%;font-size:12px}
.transport .speed{background:#eff3f8;min-width:44px;font-variant-numeric:tabular-nums}
.transport .new{color:#075bbb;font-weight:600}
.transport .follow{background:#156c63;color:white}
.transport .follow:disabled{background:#d7f4ee;color:#11655d;opacity:1}
.follow:disabled:before{content:'';height:7px;width:7px;border-radius:100%;background:currentColor}
.transport .new:hover{color:white}
.spacer{flex:1}
.clock{white-space:nowrap;color:#173354;font:12px ui-monospace,monospace;padding-inline:6px}
.clock span{color:var(--quiet)}
@container creation (max-width:740px){
  .wide{display:none}
  .transport,.actions{gap:4px}
  button{padding:8px;font-size:12px}.facts{display:block;padding:7px 12px}.facts strong,.prep{font-size:12px}.prep{font-size:10px}
  header{padding:10px 12px}.note,.kicker{font-size:9px}.clock{font-size:11px}
  h2 span{display:none}
  footer{padding:5px 10px 7px}.track button{font-size:clamp(9px,2.65cqw,12px);letter-spacing:-.02em;padding:7px 0 4px;gap:4px;flex-direction:column}
  .track svg{width:18px;height:18px}.transport .again span{display:none}.transport button{min-height:38px;padding-inline:6px}
  .transport .play{width:38px;height:38px}.transport .again{min-width:36px}
}
@container creation (max-width:360px){.clock span{display:none}.transport .new{font-size:11px}}
@container creation (max-height:490px){.facts .note,.kicker,.prep{display:none}header,.facts{padding:3px 10px}.actions button,.track button{padding-block:5px}h2{font-size:19px}footer{padding-block:2px}.timeline{height:16px}.transport button{min-height:28px}.transport .play{width:28px;height:28px}.track svg{width:16px;height:16px}.track button{flex-direction:row}}
@container creation (max-height:490px) and (max-width:740px){.track svg{display:none}}
@container creation (min-width: 810px) and (min-height: 540px){
  .immersive .surface{position:absolute;inset:0}
  .immersive .surface :deep(.sources){inset:12% 0}
  .immersive .surface :deep(.opening){inset:76px 0 0}
  .immersive .reference-card,.immersive .demo{bottom:14%}
  .immersive .demo.expanded{bottom:4%}
  .immersive header,.immersive .facts{position:relative;z-index:1;pointer-events:none}
  .immersive header .actions{pointer-events:auto}
  .immersive .facts{margin-top:auto}
  .immersive .facts>div{max-width:31cqw}
  .immersive .prep{max-width:28cqw}
}
.transport .show-wide svg{fill:none}
.trace-tabs{display:flex;align-items:center;gap:4px;border-bottom:1px solid #e1e9f2;padding:9px}
.trace-tabs button{background:#f3f7fb;color:#284664;padding:9px;border-color:transparent}
.trace-tabs button:last-child{margin-left:auto}
.trace-tabs button[aria-pressed=true]{background:#175fb8;color:#fff}
.checksum{display:grid;gap:4px;color:#33546e;font-size:11px;padding:5px 12px 13px}
.checksum code{overflow-wrap:anywhere;user-select:text}
.watch-line{position:absolute;bottom:0;left:0;right:0;height:3px;pointer-events:none;background:#abc5de47;z-index:3;opacity:0}
.watch-line i{display:block;transform-origin:left;background:#168dff;height:100%}
.quiet .watch-line{opacity:1}
.theatre .actions,.theatre .facts,.theatre footer,.theatre .reference-card,.theatre .demo,.theatre .kicker{transition:opacity .32s,translate .32s}
.theatre footer{position:absolute;z-index:4;bottom:12px;left:50%;transform:translateX(-50%);width:min(880px,95%);border-radius:18px;box-shadow:0 10px 36px #152b4420;background:#fcfdfff2;padding:6px 16px;backdrop-filter:blur(15px);border:1px solid #b3ccde4d}
.theatre :deep(.build-progress){display:none}
.theatre .facts{padding-bottom:143px}
.theatre.refsheet .canvas-area{padding-bottom:110px}
.theatre.quiet .kicker,.theatre.quiet .actions,.theatre.quiet footer,.theatre.quiet .reference-card,.theatre.quiet .demo,.theatre.quiet .facts{opacity:0;pointer-events:none}
.theatre.quiet footer{translate:0 9px}
.theatre.quiet header{pointer-events:none}
.theatre.quiet .actions{translate:0 -20%}
.theatre.quiet .identity{opacity:.86}
.theatre.quiet .finish-strip:not(:hover) button:not(.brushing){background:transparent}
.theatre.quiet .finish-strip:not(:hover) span{opacity:.65}
@container creation (min-width:810px) and (min-height:540px){
 .theatre.immersive .surface{bottom:96px}
 .theatre.immersive .demo.expanded{bottom:10%}
 .theatre.immersive .selection{bottom:12%}
}
@container creation (max-width:809px) or (max-height:539px){
 .theatre footer{bottom:0;width:100%;border-radius:0;padding:4px 8px}
 .theatre .facts{padding-bottom:110px}
}
@container creation (max-height:490px){
 .theatre .facts{padding-bottom:86px}
 .theatre.refsheet .canvas-area{padding-bottom:78px}
}
@container creation (max-width:440px){.clock{display:none}.transport button{padding-inline:8px}.transport{gap:3px}}
@media(prefers-reduced-motion:reduce){.theatre *{transition:none!important}}
.compare .viewport{width:min(100cqw,calc((100cqh - 56px) * var(--ratio)));margin-bottom:56px}
.compare-picks{position:absolute;bottom:3px;left:50%;transform:translateX(-50%);max-width:100%;display:flex;gap:4px;align-items:center;padding:3px;border-radius:13px;background:#f8fbffcb;border:1px solid #acbdd044;z-index:1}
.compare-picks button{padding:2px;border:1px solid #bbcedd;height:40px;min-width:38px;background:#f9fbff;color:#244366}
.compare-picks button[aria-pressed=true]{background:#117dff;border-color:#117dff}
.compare-picks img{display:block;width:34px;height:34px;border-radius:6px;object-fit:cover}
.compare-picks button.compare-mode{padding:6px 12px;border:none;background:#173453;color:white}
.compare .divider{width:2px;right:auto}
.divider b{display:grid;position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);place-items:center;width:36px;height:36px;border-radius:50%;background:white;color:#164265;font-size:19px;box-shadow:0 3px 16px #0a213451}
.paired .viewport,.paired .inspect-photo{position:absolute;inset:0 2% 56px 49%;width:auto;aspect-ratio:auto;margin:0;border-radius:15px;box-shadow:none}
.paired .inspect-photo{inset:0 52% 56px 2%;padding:0;display:flex;align-items:center;justify-content:center;overflow:hidden;cursor:zoom-in;background:#dae2e9;color:#1c344c;border:none}
.paired .inspect-photo[aria-pressed=true]{cursor:zoom-out;touch-action:none}
.inspect-photo img{display:block;height:100%;width:100%;object-fit:contain;user-select:none;pointer-events:none}
.inspect-photo span{position:absolute;right:10px;top:10px;display:grid;place-items:center;font-size:21px;width:34px;height:34px;border-radius:50%;background:#ffffffe2;pointer-events:none}
@container (aspect-ratio < 4/5){
 .paired .inspect-photo{inset:0 3% 58%}
 .paired .viewport{inset:43% 3% 56px}
}
@container (max-height:310px){
 .compare-picks{right:1%;left:auto;transform:none;flex-direction:column;max-height:96%;overflow-y:auto}
 .compare-picks img{width:28px;height:28px}
 .compare-picks button{min-width:34px;height:34px}
 .compare-picks button.compare-mode{font-size:10px;max-width:60px;padding:3px 6px;white-space:normal;height:auto}
 .compare .viewport{margin-bottom:0;width:min(76cqw,calc(100cqh * var(--ratio)))}
 .paired .inspect-photo{inset:1% 59% 1% 2%}
 .paired .viewport{inset:1% 12% 1% 42%;width:auto}
}
/* Keep the subject in view on a landscape phone. During inspection the
   clip ruler takes over timing. The chapter buttons remain available. */
@container creation (max-height:490px) and (min-width:600px){
  .testing .facts,.testing footer .transport,.testing footer .timeline{display:none}
  .testing .surface{position:absolute;inset:0}
  .testing header{position:relative;z-index:1;pointer-events:none}
  .testing header .actions{pointer-events:auto}
  .testing footer button{min-height:39px}
  .testing .track svg{display:none}
  .testing.theatre .surface{bottom:45px}
  .testing.theatre.quiet .actions,.testing.theatre.quiet .demo,.testing.theatre.quiet footer{opacity:1;pointer-events:auto;translate:none}
}
@container (min-width:600px) and (min-height:150px) and (max-height:404px){
  .demo.expanded{
    transform:translateY(50%);left:auto;right:1.8%;bottom:calc(50% - 14px);
    display:grid;grid-template-columns:38px minmax(0,1fr) 40px;
    gap:4px;padding:6px;border-radius:17px;width:min(215px,30cqw)
  }
  .demo.expanded .follow-part{display:block;grid-area:3/2/4/4}
  .demo.expanded select,.demo.expanded span{grid-area:1/1/2/3;max-width:100%;font-size:13px;padding:6px}
  .demo.expanded input{grid-area:2/2/3/4;width:96%;margin:0;min-height:32px}
  .demo.expanded button:first-child{grid-area:2/1}
  .demo.expanded button:last-child{grid-area:1/3}
  .demo.expanded small{grid-area:3/1;text-align:center}
}
@container (max-width:490px) {
  .demo.expanded:has(.follow-part) select{max-width:37%}
  .demo.expanded input{min-width:44px}
}
.paired.zoomed .inspect-photo{inset:0 2% 56px;z-index:1;box-shadow:0 0 0 8px #edf2f8}
.paired.zoomed .inspect-photo img{object-fit:cover}
.compare-picks{max-width:97%;overflow-x:auto;scrollbar-width:thin}
.compare-picks button{flex:0 0 auto}
.compare-picks .edge-mode{background:#fbebe6;color:#a62b01}
.compare-picks button.compare-mode:hover{background:#215484;color:white}
.edge-control{position:absolute;bottom:57px;left:50%;transform:translateX(-50%);z-index:1;display:flex;align-items:center;
  padding:3px 5px 3px 12px;gap:10px;border-radius:13px;background:#112941ef;color:white;max-width:96%;box-shadow:0 3px 14px #0b325325}
.edge-control label{display:flex;gap:9px;align-items:center;font-size:12px;font-weight:600}
.edge-control input{min-height:35px;width:clamp(70px,26cqw,154px);accent-color:#ff8a5b}
.edge-control button{touch-action:none;user-select:none;-webkit-touch-callout:none;padding:5px 10px;min-height:36px;font-size:12px;background:#345577;color:white;border:0}
.ghost .viewport{width:min(99cqw,calc((100cqh - 104px) * var(--ratio)));margin-bottom:104px}
@container(max-height:310px){
 .paired.zoomed .inspect-photo{inset:0 14% 1% 1%}
 .ghost .viewport{margin-bottom:0;width:min(54cqw,calc(99cqh * var(--ratio)))}
 .edge-control{left:1%;bottom:5px;transform:none;flex-direction:column;gap:4px;padding:8px 5px 5px}
 .edge-control label{flex-direction:column;gap:0}
 .edge-control input{width:74px}
 .edge-control button{max-width:90px;white-space:normal}
}
@container(max-width:540px){
 .compare-picks .compare-mode{padding:6px 9px;font-size:12px}
 .paired:not(.zoomed) .inspect-photo img{object-fit:contain}
}
@container(max-height:310px) and (max-width:500px){
 .edge-control{max-width:22%}.edge-control button{max-width:100%;padding:2px}
 .edge-control input{max-width:17cqw}
}
.viewport.magnify canvas,.viewport.magnify .photo-edges{transform:scale(2);transform-origin:var(--detail-at,50% 50%)}
.photo-pan{touch-action:none;cursor:crosshair}
.edge-control button.magnify{font-size:14px;font-variant-numeric:tabular-nums;min-width:36px;padding:6px}
.edge-control button[aria-pressed=true]{background:#aff2e9;color:#203958}
@container(min-width:810px) and (min-height:311px){
 .ghost .viewport{margin:0;width:min(calc(100cqw - 430px),calc((100cqh - 2px)*var(--ratio)))}
 .ghost .edge-control{top:50%;bottom:auto;left:4%;transform:translateY(-50%);display:grid;
   grid-template-columns:42px 1fr;gap:7px;padding:9px;width:168px}
 .ghost .edge-control label{grid-column:1/-1;justify-content:space-between}
 .ghost .edge-control label input{width:99px}
 .ghost .edge-control button{padding-inline:4px}
 .ghost .compare-picks{left:auto;right:4%;top:50%;bottom:auto;transform:translateY(-50%);max-height:100%;max-width:162px;
   flex-wrap:wrap;justify-content:center;gap:9px;padding:10px;border-radius:17px;background:white;box-shadow:0 4px 22px #1c477411}
 .ghost .compare-picks button.compare-mode{width:100%;background:#e9eff7;color:#214571}
 .ghost .compare-picks .edge-mode.on{background:#16375a;color:white}
}
@container(max-height:210px){
 .edge-control{bottom:auto;top:50%;transform:translateY(-50%);padding:0 5px;gap:2px;max-height:100%;overflow:auto}
 .edge-control label{gap:2px}
 .edge-control button{min-height:32px}
}
@container(max-width:374px) and (min-height:311px){
 .edge-control{gap:5px;padding-inline:5px}
 .edge-control label{gap:3px}.edge-control label input{width:59px}
}


/* The seamless studio cove develops from cool daylight into warm
   bounce during Lighting. Kept behind the transparent WebGPU canvas. */
.softbox{position:absolute;inset:0;z-index:-1;pointer-events:none;opacity:var(--develop);
  background:linear-gradient(123deg,#fffbf48c 14%,transparent 18%,#62708b22 22%,transparent 34%,#fff6e38c 47%,transparent 62%) var(--rake) center / 155% 100% no-repeat,
    radial-gradient(ellipse at 42% 50%,#fffefa 9%,#edece9 56%,#c2cbd6 100%)}
.signature{pointer-events:none;position:absolute;z-index:2;bottom:7%;left:4%;max-width:35%;display:grid;
  justify-items:start;gap:5px;color:#152a41;opacity:0;transition:opacity .22s}
.signature span{font-size:10px;font-weight:650;letter-spacing:.165em;text-transform:uppercase;display:flex;align-items:center;gap:10px}
.signature span:before{content:"";height:2px;width:35px;background:#1874cf;transform-origin:left;transform:scaleX(var(--signature))}
.signature strong{max-width:100%;font-size:clamp(23px,2.45cqw,42px);font-weight:520;letter-spacing:-.048em;line-height:1.12;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;text-wrap:balance;transform:translateY(calc((1 - var(--signature))*12px))}
.signature small{color:#485c72;font-size:13px;font-weight:480}
.quiet .signature{opacity:var(--signature)}
.quiet[data-chapter="6"] .identity{opacity:calc(1 - var(--signature))}
.theatre .sun-control{transition:opacity .2s}
.quiet .sun-control{opacity:.02;pointer-events:none}
@container(max-height:590px) or (max-width:760px){
 .signature{max-width:90%;left:5%;bottom:5%}
 .signature strong{font-size:22px}
 .signature small{display:none}
}
@container(max-height:420px){
 .signature span{display:none}
 .signature strong{font-size:18px}
}

.placing .mesh{cursor:crosshair}
.pin-invitation{position:absolute;bottom:4%;left:50%;translate:-50% 0;z-index:3;display:flex;align-items:center;gap:12px;width:max-content;max-width:92%;box-sizing:border-box;padding:6px 7px 6px 16px;border-radius:13px;background:#123454;box-shadow:0 6px 22px #12345432;color:white;font-size:14px}
.pin-invitation button{background:#fff;color:#123454;min-height:38px}
@container(max-height:500px){.pin-invitation{bottom:2%;font-size:12px}}

.creation-sequence{user-select:none;-webkit-user-select:none}
.creation-sequence :is(.journal,.selection,.copy-form,input,textarea,[contenteditable],.diagnostic){user-select:text;-webkit-user-select:text}
.transport .play:has(span){display:flex;align-items:center;justify-content:center;width:auto;min-width:88px;gap:6px;padding:0 13px;border-radius:11px;white-space:nowrap;font-size:13px;font-weight:600}
.readyToWatch .transport .play{background:#174fd2}
.transport .continue-workspace{background:#f2f7ff;color:#0a3875;font-weight:620;padding:0 14px;gap:6px}
@container (max-width:620px){.transport .continue-workspace{display:none}}
.readyToWatch .again{display:none}
.transport .again:not(:hover){background:transparent;color:#435873}
.showing .transport .again span{display:none}
.showing .demo:not(.expanded){pointer-events:auto}
.showing .canvas-area header .actions button:not(.brief-button){opacity:.87}
.showing .canvas-area header .actions button:hover{opacity:1}
.creation-sequence[data-chapter="4"] :is(.actions button,.finish-strip button:not(.brushing)){background-color:#fafcffeb}
.creation-sequence[data-chapter="4"] .finish-strip strong{background:#f8fbffdf;border-radius:6px;padding:4px}
.creation-sequence :is(.identity,.facts>div,.prep){transition:background-color .24s,box-shadow .24s;border-radius:7px}
.creation-sequence[data-chapter="2"] :is(.identity,.facts>div,.prep){transition:none}
.creation-sequence.insetShot :is(.identity,.facts>div,.prep){background:#f7faffed;box-shadow:0 0 12px 8px #f7faffed}
@container creation (max-width:740px){
 .actions button{padding:7px;font-size:12px;min-height:38px}
 .transport .play:has(span){min-width:74px;font-size:12px;padding:0 9px}
 .transport .new{font-size:11px}
 .transport .new,.readyToWatch .clock span{display:none}
 .transport .again{min-width:36px}
 .transport button{min-height:40px}
 .creation-sequence[data-chapter="4"] .identity{box-shadow:none;background:none}
}
@container creation (max-width:460px){
 .actions .fit{display:none}
 .actions .film-tool{display:inline-flex;align-items:center}
 .actions .brief-button+.film-tool{display:none}
}
@container creation (max-width:359px){
 .actions .film-tool{display:none}
 .actions button{padding:5px;font-size:11px}
 .transport .clock span{display:none}
}
</style>

<style scoped src="./creationDirector.css"></style>
