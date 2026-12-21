<script setup lang="ts">
import {ref, onBeforeUnmount, watch, computed} from "vue";
import {activeBuild,buildRequest,type BuildInfo,type ReferenceComparison,type CheckState,type CorrectionCoverage} from "../utils/buildSession";
import {defaultCalls} from "../../packages/project-runtime/studio-budget.mjs";
import {effortLabel} from "../utils/modelOptions";
import {tr} from "../i18n";
import {correctionLabel} from "../utils/correctionLabel";
import {hostMotion,readMotion} from "../brain/motionPreview";
import StudioIcon from "./StudioIcon.vue";

const props=defineProps<{id:string;runId?:string|null;reviewable:boolean;clayHash?:string;canCompare?:boolean;placing?:boolean;editingPin?:boolean}>();
const emit=defineEmits<{tryMovement:[version:string];compare:[];options:[];pin:[];latest:[];reload:[];review:[];saved:[value:boolean];activity:[];change:[value:BuildInfo|undefined]}>();
const info=ref<BuildInfo>();
const job=computed(()=>info.value?.run);
const movement=ref<{label:string;version:string}>();
watch(()=>job.value?.state==="done"&&info.value?.local&&hostMotion()?[props.id,job.value.runId].join("/"):null,(key,_,cleanup)=>{
  movement.value=undefined;
  if(!key)return;
  const abort=new AbortController();
  cleanup(()=>abort.abort());
  void readMotion(props.id,abort.signal).then(view=>{
    if(!abort.signal.aborted&&view&&!["standard","ignored"].includes(view.basis))
      movement.value={label:view.mechanism.domain==="swing"?"Try swing":"Try slide",version:view.version};
  }).catch(()=>{/* Review always works without a local movement example. */});
});
const reviews=computed(()=>[...(job.value?.corrections??[])].reverse());
const checkNames:Record<string,string>={
  geometry:"Geometry",mechanics:"Mass and stability",motion:"Movement",contact:"Support contact",
  silhouette:"Visible outline",textures:"Textures",materials:"Material response",wear:"Wear",
  prints:"Graphics",component_mapping:"Component matching",provenance:"Source and output binding",
  collision_clearance_ok:"Collision clearance",untouched_siblings_preserved:"Other parts"
};
const stateLabels:Record<CheckState,string>={
  pass:"Within check limits",fail:"Needs attention",unknown:"Unverified",not_applicable:"Does not apply"
};
function coverageLabel(c:CorrectionCoverage){
  const items=[tr("{visible} of {parts} parts visible",{visible:c.visible,parts:c.parts}),
    tr("{count} views",{count:c.views})];
  for(const [key,label] of [["poses","Poses"],["contacts","Contacts"],["prints","Prints"],
    ["observedMarks","Surface marks"],["wear","Wear regions"]] as const){
    if(c[key]>0)items.push(tr(label)+" "+c[key]);
  }
  return items.join(" · ");
}
const saved=computed(()=>!job.value&&info.value?.available===true&&!info.value.draft);
watch(saved,value=>emit("saved",value),{immediate:true});
watch(info,state=>emit("change",state));
const pins=computed(()=>info.value?.openPinCount??0);
const readyToAdjust=computed(()=>props.reviewable&&!props.placing&&!props.editingPin&&
  props.clayHash===job.value?.reviewHash&&(!!changes.value.trim()||pins.value>0));
const confirmStop=ref(false);
watch(()=>job.value?.state,()=>{confirmStop.value=false});
function suggestChange(target:string,action:string){
  const line=target+" — "+action;
  if(!changes.value.includes(line))changes.value=[changes.value.trim(),line].filter(Boolean).join("\n");
  adjust.value=true;
}
function usePin(){
  void refresh();
  if(job.value?.state==="clay"&&job.value.mode==="agent")adjust.value=true;
}
defineExpose({usePin});
// Use this run's receipt, even if the user later picks another model.
const credit=computed(()=>{
  const run=job.value;
  if(!run?.modelId)return "";
  return [run.provider,run.modelName||run.modelId,run.effort?tr(effortLabel(run.effort)):""].filter(Boolean).join(" · ");
});
const canTrace=computed(()=>!!(job.value?.usage||job.value?.activity||job.value?.reviews?.length||job.value?.studies?.length));
const callLabel=computed(()=>{
  const run=job.value;
  if(!run?.callLimit)return "";
  return run.state==="running"?tr("Call")+" "+(run.used??run.turn??0)+" / "+run.callLimit:
    (run.turn||0)+" "+tr(run.turn===1?"call":"calls");
});
const liveSummary=computed(()=>{
  const run=job.value;
  if(!run)return "";
  if(run.state==="cancelling")return tr("Stopping…");
  const now=run.activity?.current;
  if(now?.active){
    if(now.characters)return tr("Receiving the model’s response");
    if(now.review)return tr(now.vision?(now.phase==="finish"?"Checking materials in the render":"Checking the shape in the render"):"Reading the build checks");
    const previous=run.activity?.actions.at(-2);
    if(previous?.phase===now.phase&&previous.result==="correction")return tr(correctionLabel(previous.topic));
    if(now.phase==="finish")return tr("Preparing materials and lighting");
    return tr("Waiting for the design");
  }
  const message=run.message.replace(/ · [0-9]+\/[0-9]+$/,"");
  const tag=[run.provider,run.modelName].filter(Boolean).join(" · ");
  return tr(tag&&message.startsWith(tag+" · ")?message.slice(tag.length+3):message);
});
const technical=computed(()=>job.value?.message && (/\[P[0-2]\]|\.toml|\.sculta|\.glb|verify-(geo|tex)|[{}]/.test(job.value.message)||job.value.message.length>220));
const checkedAt=ref(Date.now());
const elapsed=computed(()=>{
  const since=Date.parse(job.value?.startedAt||"");
  if(!Number.isFinite(since))return "";
  const seconds=Math.max(0,Math.floor((checkedAt.value-since)/1000));
  return Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");
});
const busy=ref(false),error=ref(""),adjust=ref(false),changes=ref("");
let timer:ReturnType<typeof setTimeout>,dead=false,seq=0;
let poll:AbortController|undefined;
const unavailable=ref(false);
const restoring=ref("");
let restoreEpoch=0;
const earlierSources=computed(()=>{
  const state=info.value;
  return state?.local&&state.available&&state.token&&state.revision&&state.run?.state==="done"&&
    state.run.workflow==="studio"&&!state.run.elsewhere ? state.sourceHistory??[] : [];
});
async function restoreSource(sourceKey:string){
  const current=info.value;
  if(dead||unavailable.value||busy.value||restoring.value||!current?.run||
    !sourceKey||!earlierSources.value.some(v=>v.key===sourceKey))return;
  const project=props.id,run=current.run.runId,revision=current.revision,token=current.token;
  const page=window.location.href,ticket=++restoreEpoch;
  const selected=()=>!dead&&ticket===restoreEpoch&&props.id===project&&window.location.href===page&&
    info.value?.run?.runId===run&&info.value?.revision===revision&&info.value?.token===token&&
    earlierSources.value.some(v=>v.key===sourceKey);
  let opening=false;
  restoring.value=sourceKey;
  error.value="";
  try{
    // One host action creates a separate version. Never resubmit a failed
    // request automatically or redirect a different project on late reply.
    const {id}=await buildRequest(project,{action:"restoreSource",token,revision,sourceKey});
    if(!selected())return;
    if(typeof id!=="string"||!id.trim()||id==="."||id===".."||id===project)
      throw Error(tr("Could not identify the restored version. Check the project list."));
    window.location.assign("/project/"+encodeURIComponent(id));
    opening=true;
  }catch(e){
    if(selected())error.value=e instanceof Error?e.message:String(e);
  }finally{
    if(!opening&&ticket===restoreEpoch)restoring.value="";
  }
}
let misses=0;
async function refresh(){
  clearTimeout(timer);
  const ticket=++seq;
  poll?.abort();
  const controller=poll=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),12000);
  try{
    const state=await buildRequest(props.id,undefined,controller.signal);
    if(ticket!==seq||dead)return;
    const previous=job.value;
    misses=0;unavailable.value=false;
    checkedAt.value=Date.now();
    info.value=state;
    if(state.run && previous && (state.run.state!==previous.state||state.run.runId!==previous.runId))emit("reload");
    if(activeBuild(state.run))timer=setTimeout(refresh,state.run?.state==="clay"?2500:950);
  }catch{
    // Retry only read-only status requests. Never retry an approval or a
    // potentially billed generation command after losing its response.
    if(ticket===seq&&!dead){
      unavailable.value=true;
      timer=setTimeout(refresh,Math.min(15000,1200*2**Math.min(misses++,4)));
    }
  }finally{clearTimeout(timeout)}
}
watch(()=>[props.id,props.runId],()=>{
  restoreEpoch++;restoring.value="";
  misses=0;unavailable.value=false;info.value=undefined;adjust.value=false;changes.value=error.value="";
  void refresh();
},{immediate:true});
onBeforeUnmount(()=>{dead=true;seq++;poll?.abort();clearTimeout(timer)});
const exceptions=ref<string[]>([]);
watch([()=>props.id,()=>job.value?.reviewHash],()=>{exceptions.value=[]});
function selectedExceptions(){
  const choices=job.value?.protectionOptions??[];
  return Object.fromEntries(["allowRemoval","allowMovement","allowMarkRemoval"].map(kind=>[kind,
    choices.filter(v=>v.kind===kind&&exceptions.value.includes(kind+"|"+v.id)).map(v=>v.id)]));
}
const comparison=ref<ReferenceComparison>(),comparing=ref(false);
const fitDialog=ref<HTMLDialogElement>();
watch([()=>props.id,()=>job.value?.reviewHash],()=>{comparison.value=undefined;fitDialog.value?.close()});
async function compareFit(apply=false){
  const project=props.id,runId=job.value?.runId,reviewHash=props.clayHash;
  if(!runId||busy.value||!reviewHash||job.value?.reviewHash!==reviewHash)return;
  busy.value=true;comparing.value=!apply;error.value="";
  try{
    const response=await buildRequest(project,{action:apply?"applyReferenceFit":"compareReferences",
      proposal:apply?comparison.value?.token:undefined,token:info.value?.token,reviewHash,runId});
    if(dead||props.id!==project||job.value?.runId!==runId||job.value?.reviewHash!==reviewHash)return;
    if(apply){fitDialog.value?.close();comparison.value=undefined;emit("latest");emit("reload")}
    else{comparison.value=response.referenceFit;fitDialog.value?.showModal()}
  }catch(e){if(!dead&&project===props.id){fitDialog.value?.close();error.value=String(e)}}
  finally{busy.value=false;comparing.value=false;if(!dead)await refresh()}
}
async function stopFit(){
  try{await buildRequest(props.id,{action:"cancelFit",token:info.value?.token,runId:job.value?.runId,reviewHash:props.clayHash})}
  catch(e){error.value=String(e)}
}
async function act(action:"undoClay"|"recover"|"approve"|"cancel"|"adjust"|"retryFinish"){
  if(unavailable.value||!job.value||busy.value||(action==="adjust"&&!readyToAdjust.value))return;
  confirmStop.value=false;
  busy.value=true;error.value="";seq++;poll?.abort();clearTimeout(timer);
  try{
    const project=props.id,run=job.value.runId;
    await buildRequest(project,{reviewHash:props.clayHash,action,token:info.value?.token,runId:job.value.runId,
      ...(action==="adjust"?{changes:changes.value,exceptions:selectedExceptions(),pinRevision:info.value?.pinRevision,share:true,consent:true}:(action==="retryFinish"||action==="approve"&&(job.value.atLimit||job.value.restored))?{share:true,consent:true}:{})});
    if(dead||project!==props.id||run!==job.value?.runId)return;
    exceptions.value=[];
    adjust.value=false;changes.value="";
    // Submitting a change or approval is an intentional return to live.
    // Merely inspecting a pin or a historical revision must stay paused.
    if(action!=="cancel")emit("latest");
    emit("reload");
  }catch(e){error.value=String(e)}
  finally{busy.value=false;if(!dead)await refresh()}
}
</script>
<template>
  <div class="build-progress" :class="{inStudio:!!job,working:job?.state==='running',reviewing:job?.state==='clay',completed:job?.state==='done'&&!error&&!unavailable}" v-if="unavailable||job||error||(info?.available&&!saved)" aria-label="Build controls">
    <div class="build-row" v-if="error"><span role="alert">{{error}}</span><button @click="error='';refresh()">{{tr('Refresh')}}</button></div>
    <div v-if="unavailable" class="build-row"><span role="status">{{tr("Checking the build connection…")}}</span>
      <button @click="refresh">{{tr("Reconnect")}}</button></div>
    <div v-if="!unavailable&&!job && info?.draft" class="build-row">
      <span>{{tr('Brief saved')}}</span><button class="next" @click="emit('options')">{{tr("Review & build")}}</button>
    </div>
    <template v-if="job&&!unavailable">
      <div v-if="credit||canTrace" class="build-meta">
        <span v-if="credit" class="build-credit" :title="job.modelId">{{credit}}</span>
        <button v-if="canTrace" class="trace" @click="emit('activity')" title="Build activity and token usage" aria-label="Build activity">
          <StudioIcon name="activity" :size="15"/> {{callLabel||tr("Activity")}} <span aria-hidden="true">↗</span>
        </button>
      </div>
      <details v-if="job.corrections?.length" class="correction-review">
        <summary>{{tr("Shape and appearance checks")}} · {{reviews[0]?.count}} {{tr(reviews[0]?.count===1?"finding":"findings")}}
          <template v-if="reviews[0]?.missing.length"> · {{tr("Incomplete coverage")}}</template>
        </summary>
        <div v-for="(r,i) in reviews" :key="r.phase+'-'+r.turn+'-'+i">
          <strong>{{r.phase==='finish'?tr("Finish"):tr("Clay")}} · {{tr("Turn")}} {{r.turn}}</strong>
          <span v-if="r.outcome"> · {{r.outcome.accepted?(r.outcome.revision?tr("Updated preview"):tr("Improved preview")):tr("Previous preview kept")}} · {{r.outcome.reason}}
            <template v-if="r.outcome.metric">{{r.outcome.metric}} {{r.outcome.before}} → {{r.outcome.after}}</template>
          </span>
          <p class="coverage" v-if="r.coverage">{{coverageLabel(r.coverage)}}</p>
          <details class="check-results" v-if="r.controls">
            <summary>{{tr("Individual checks")}}
              <template v-if="r.automatic===false||r.outcome?.reviewRequired"> · {{tr("Manual review needed")}}</template>
            </summary>
            <dl>
              <template v-for="(control,name) in (r.outcome?.accepted&&r.outcome.controls)||r.controls" :key="name">
                <dt>{{tr(checkNames[name]||String(name).replaceAll('_',' '))}}</dt>
                <dd :data-state="control.state">
                  <strong>{{tr(stateLabels[control.state]||"Unverified")}}</strong>
                  <span v-if="control.reason">{{control.reason}}</span>
                </dd>
              </template>
            </dl>
          </details>
          <div v-for="(f,k) in r.findings" :key="k">{{f.target}} · {{f.metric}} · {{f.value}} ({{tr("target")}} ≤ {{f.limit}})
            <p>{{f.action}}</p>
            <button v-if="i===0&&info?.local&&job.state==='clay'&&r.phase==='clay'&&!job.keepShape&&!job.finishPaused"
              type="button" :disabled="busy||!reviewable||clayHash!==job.reviewHash||editingPin||placing"
              @click="suggestChange(f.target,f.action)">{{tr("Add to adjustment")}}</button>
          </div>
          <small v-if="r.missing.length">{{tr("Unavailable")}} · {{r.missing.join(", ")}}</small>
        </div>
        <small>{{tr("Image measurements are clues. Review the actual preview before approving.")}}</small>
      </details>
      <div v-if="job.elsewhere" class="build-row"><span role="status">{{tr("This build is open in another Bluedraft window. Continue there.")}}</span></div>
      <div v-else-if="job.recoverable && info?.local" class="build-row">
        <span>{{tr("Saved at clay review")}}</span>
        <button v-if="info.available" :disabled="busy" @click="emit('options')">{{tr("Start over")}}</button>
        <button :disabled="busy" class="next" @click="act('recover')">{{tr("Reopen clay")}}</button>
      </div>
      <div v-else-if="activeBuild(job) && job.state!=='clay'" class="build-row">
        <span role="status" class="live-line"><i/><span :key="liveSummary" class="report-line">{{liveSummary}}</span></span>
        <time v-if="elapsed" :title="tr('Elapsed since start')">{{elapsed}}</time>
        <button v-if="info?.local" :disabled="busy||job.state==='cancelling'" @click="act('cancel')">{{tr("Cancel")}}</button>
      </div>
      <template v-else-if="job.state==='clay'">
        <div class="ref-status" v-if="info?.local&&job.referenceLine&&!placing&&!editingPin&&!adjust">
          <span :title="job.referenceLine">{{job.referenceLine}}</span>
          <button v-if="comparing" @click="stopFit">{{tr("Stop comparison")}}</button>
          <button v-else-if="job.canFit&&reviewable&&clayHash===job.reviewHash" :disabled="busy" @click="compareFit()">{{tr("Compare references")}}</button>
        </div>
        <Teleport to="body">
          <dialog ref="fitDialog" class="fit-review" aria-labelledby="fit-title" @click.self="!busy&&fitDialog?.close()" @cancel="busy&&$event.preventDefault()">
            <article v-if="comparison">
              <small>{{tr("Clay review")}} <template v-if="comparison.view"> · {{tr("Photo")}} {{comparison.view}}</template></small>
              <h2 id="fit-title">{{comparison.token?tr("A closer fit"):tr("Reference check")}}</h2>
              <div class="fit-views" v-if="comparison.before">
                <figure v-for="v in [{name:'Original',src:comparison.before,err:comparison.original},{name:'Camera only',src:comparison.alignedImage,err:comparison.aligned},{name:'Proposed',src:comparison.after,err:comparison.proposed}].filter(i=>!!i.src)" :key="v.name">
                  <img :src="v.src" :alt="tr(v.name)"><figcaption>{{tr(v.name)}}<strong>{{v.err?.toFixed(2)}}</strong></figcaption>
                </figure>
              </div>
              <p v-if="comparison.before">{{tr("Blue traces the clay. Red marks exposed edges in the photo. A lower outline score means a closer fit.")}}</p>
              <p>{{tr(comparison.message)}}</p>
              <strong v-if="comparison.control">{{comparison.part?.replaceAll("_"," ")}} · {{+comparison.control.before_mm.toFixed(2)}} → {{+comparison.control.after_mm.toFixed(2)}} mm {{tr("in the model")}}</strong>
              <details v-for="check in comparison.confirmations" :key="check.view" class="fit-check">
                <summary>{{tr("Check photo")}} {{check.view}} · {{tr(check.angle)}} <b>{{check.original.toFixed(2)}} → {{check.proposed.toFixed(2)}}</b></summary>
                <div class="fit-views">
                  <figure><img :src="check.before" :alt="tr('Before')"><figcaption>{{tr("Original with adjusted camera")}}</figcaption></figure>
                  <figure><img :src="check.after" :alt="tr('After')"><figcaption>{{tr("Proposed")}}</figcaption></figure>
                </div>
              </details>
              <footer><button :disabled="busy" @click="fitDialog?.close()">{{tr(comparison.token?"Keep original":"Done")}}</button>
              <button v-if="comparison.token" class="use-fit" :disabled="busy" @click="compareFit(true)">{{tr(busy?"Verifying…":"Use change")}}</button></footer>
            </article>
          </dialog>
        </Teleport>
        <p v-if="job.keepShape&&!job.finishPaused&&!adjust" role="status">{{tr("Shape verified. Only the finish can change.")}}</p>
        <template v-else-if="!job.keepShape&&job.revisionFacts&&reviewable&&!adjust&&!placing&&!editingPin&&job.revisionFacts.after===clayHash">
          <button v-if="canCompare" class="revision" @click="emit('compare')" :disabled="busy">
            {{job.revisionFacts.count?job.revisionFacts.count+(job.revisionFacts.count===1?" part changed":" parts changed"):job.revisionFacts.partial?"Check revisions":"No changes detected"}} · Compare ↗
          </button>
          <p v-else-if="job.revisionFacts.identical" role="status">The shape is unchanged. Check your request before approving.</p>
        </template>
        <p v-if="job.warning" role="alert">{{tr(job.warning)}}</p>
        <p v-if="job.restored && job.modelId && info?.local">{{tr("Continuing shares the saved brief, references, source and renders with")}} {{credit}}.
          <template v-if="!job.atLimit&&!job.finishPaused&&!adjust">{{tr("Remaining calls")}} · {{Math.max(0,(job.callLimit??defaultCalls)-(job.used??0))}}</template>
        </p>
        <p role="status" v-if="job.keepShape&&job.finishPaused&&!adjust&&job.message?.includes('finish was unchanged')">{{tr('No finish change detected. Use Adjust to specify a different colour or material.')}}</p>
        <details v-if="job.finishPaused" class="diagnostic">
          <summary>{{tr("Finish paused · Your clay is saved")}}</summary><pre>{{job.message}}</pre>
        </details>
        <p v-if="info?.local && job.workflow==='studio' && (job.finishPaused||job.atLimit||adjust)">
          {{tr("Continuing can use up to")}} {{job.callLimit??defaultCalls}} {{tr("more calls with this provider. Charges may apply.")}}
        </p>
        <div v-if="info?.local&&confirmStop" class="build-row" @keydown.esc.stop="confirmStop=false">
          <span role="status">{{tr("Stop this build? The clay preview will stay saved.")}}</span>
          <button :disabled="busy" @click="confirmStop=false">{{tr("Keep reviewing")}}</button>
          <button class="danger" :disabled="busy" @click="act('cancel')">{{tr("Stop build")}}</button>
        </div>
        <div class="build-row" v-else-if="info?.local">
          <span v-if="!job.finishPaused&&!placing&&!job.revisionFacts" class="detail">{{tr("Check the shape")}}</span>
          <button :disabled="busy||editingPin" @click="confirmStop=true">{{tr("Stop")}}</button>
          <button :disabled="busy||!reviewable||clayHash!==job.reviewHash||editingPin" :aria-pressed="placing" @click="emit('pin')"><StudioIcon name="pin" :size="15"/>{{tr(placing?"Pinning":"Pin")}}</button>
          <button v-if="job.canUndo&&!adjust&&reviewable&&clayHash===job.reviewHash" :disabled="busy||editingPin||placing" @click="act('undoClay')">{{tr("Undo adjustment")}}</button>
          <button v-if="job.mode==='agent'" :disabled="busy||!reviewable||clayHash!==job.reviewHash||editingPin||placing" @click="adjust=!adjust">{{tr(adjust?"Back":"Adjust")}}</button>
          <button v-if="!adjust&&(!reviewable||clayHash!==job.reviewHash)" class="next" :disabled="busy" @click="emit('latest')">{{tr("Show clay")}}</button>
          <button v-if="!adjust&&reviewable&&clayHash===job.reviewHash" class="next" :disabled="busy||editingPin||placing" @click="act(job.finishPaused?'retryFinish':'approve')"><StudioIcon v-if="!job.finishPaused" name="check" :size="16"/>{{tr(job.finishPaused?"Retry finish":"Approve clay")}}</button>
        </div>
        <p v-else>{{tr("Waiting for clay approval on the host computer.")}}</p>
        <div v-if="adjust&&!confirmStop&&!placing&&!editingPin" class="adjust">
          <details v-if="job.protectionOptions?.length&&!job.keepShape" class="change-permissions">
            <summary>{{tr("Protected parts")}} · {{exceptions.length?exceptions.length+" "+tr("exceptions"):tr("Keep all")}}</summary>
            <small>{{tr("Allow these changes for this adjustment only. Safety checks still apply.")}}</small>
            <label v-for="o in job.protectionOptions" :key="o.kind+o.id">
              <input type="checkbox" v-model="exceptions" :value="o.kind+'|'+o.id"/> {{o.label}}
            </label>
          </details>
          <textarea v-model="changes" rows="2" maxlength="1800" :placeholder="tr(job.keepShape?'Describe the surface change or use your open pins':'Change the shape or use your open pins')" :aria-label="tr('Design changes')"/>
          <button class="next" :disabled="busy||!readyToAdjust" @click="act('adjust')">{{tr("Send changes")}}<template v-if="pins"> · {{pins}} {{tr(pins===1?"pin":"pins")}}</template></button>
        </div>
      </template>
      <div v-else-if="job.state==='done'" class="build-row">
        <span role="status">{{tr(job.warning||"Built · Visual review pending")}}</span>
        <button v-if="movement" class="next" :disabled="!!restoring" @click="emit('tryMovement',movement.version)"><StudioIcon name="play" :size="14"/> {{tr(movement.label)}}</button>
        <button v-if="info?.available" :disabled="!!restoring" @click="emit('options')">{{tr("Build again")}}</button>
        <button :disabled="!!restoring" @click="emit('review')">{{tr("Review")}}</button>
      </div>
      <div v-else class="build-row">
        <span class="problem" role="alert">{{technical?tr("The design didn’t pass the build checks. Your last saved work is safe."):job.message}}</span>
        <button v-if="info?.available" class="next retry-build" @click="emit('options')">{{tr("Try again")}}</button>
      </div>
      <details v-if="earlierSources.length" class="earlier-sources">
        <summary>{{tr("Earlier sources")}} · {{earlierSources.length}}</summary>
        <p>{{tr("Restore a copy as a new editable version. This version stays unchanged.")}}</p>
        <ul>
          <li v-for="entry in earlierSources" :key="entry.key">
            <span>{{entry.phase==='finish'?tr("Finish"):tr("Clay")}} · {{tr("Turn")}} {{entry.turn}}</span>
            <button type="button" :disabled="!!restoring||busy" @click="restoreSource(entry.key)"
              :aria-label="tr('Restore as new version')+' · '+tr(entry.phase==='finish'?'Finish':'Clay')+' · '+tr('Turn')+' '+entry.turn">
              {{tr(restoring===entry.key?"Restoring…":"Restore as new version")}}
            </button>
          </li>
        </ul>
      </details>
      <details v-if="job.state==='failed' && technical" class="diagnostic"><summary>{{tr("Technical details")}}</summary><pre>{{job.message}}</pre></details>
    </template>
  </div>
</template>
<style scoped>
.build-row .danger{color:#922128;border-color:#d49494}
.build-row [aria-pressed=true]{color:#fff;background:#1661ba}
.build-progress{flex:none;padding:5px clamp(10px,2cqw,28px);background:#f0f6fc;border-block:1px solid #cfdeef;color:#18334f;font-size:13px}
.build-credit{font-size:12px;line-height:1.3;font-weight:600;color:#285781;overflow-wrap:anywhere;margin:3px 0}
@container creation (width >= 920px) or ((width >= 690px) and (height <= 490px)){.build-meta{float:left;max-width:45%;margin:1px 14px 1px 0;border-right:1px solid #bdd1e8;padding-right:14px}.build-progress{display:flow-root}}
.build-row,.adjust{display:flex;align-items:center;gap:8px}
.build-row span{min-width:0;flex:1;overflow-wrap:anywhere}
.build-row time{color:#496786;font-variant-numeric:tabular-nums;margin-inline:4px}
@media(prefers-reduced-motion:no-preference){.build-row i{animation:waiting 1.6s ease-in-out infinite alternate}}
@keyframes waiting{to{box-shadow:0 0 0 4px #16806824}}
.build-progress{max-height:42cqh;overflow:auto;overscroll-behavior:contain}
@container creation (height < 420px){.build-progress{max-height:38cqh}}
.diagnostic{clear:both;margin-block:5px}.diagnostic summary{cursor:pointer}.diagnostic pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:105px;overflow:auto;font-size:12px}
.build-row .problem{max-height:70px;overflow:auto}
.build-row i{display:inline-block;width:8px;height:8px;margin-right:7px;border-radius:50%;background:#168068}
.build-progress button{flex:none;border:1px solid #c7d6e4;color:#1c446c;background:#fff;border-radius:9px;min-height:40px;padding:6px 12px;font-weight:600;cursor:pointer;font-size:13px}
.build-progress button.next{background:#155ab9;color:white;border-color:transparent}
.build-progress button:disabled{opacity:.5;cursor:default}
.adjust{margin-block:6px;flex-wrap:wrap}.adjust textarea{flex:1;min-width:150px;color:inherit;background:#fff;border:1px solid #ccd9ea;border-radius:7px;padding:8px}
@container creation (width < 540px){.build-progress button{min-height:44px;padding-inline:9px}.build-row{gap:5px}.detail{font-size:0}}
@container creation (height < 430px){.build-progress{padding-block:2px;font-size:12px}.build-progress button{min-height:34px}}
.build-meta{display:flex;align-items:center;gap:8px}
.build-progress button.trace{margin-left:auto;min-height:34px;font-size:12px;font-weight:550;color:#0c5aac;background:#dfedfd;border:0;padding:5px 9px}
.build-progress button.trace:hover{background:#0d65c0;color:#fff}
@container creation (max-width:540px){.build-credit{font-size:11px}.build-progress button.trace{font-size:11px}.build-row{font-size:12px}}
.build-progress button.revision{float:left;margin-right:8px;background:#ddf2ed;color:#006455;border:1px solid #abdcd0}
@container creation (max-width:940px){.build-progress button.revision{display:block;float:none;clear:both;margin:0 0 4px;width:100%;min-height:38px}}

/* Place the studio's build receipt on the same surface as its transport. */
.build-progress.inStudio{background:#161e2b;color:#e5efff;border-block:1px solid #ffffff17;box-shadow:inset 0 1px 0 #ffffff05;color-scheme:dark;padding-block:7px;letter-spacing:0}
.build-progress.working{background:linear-gradient(100deg,#111d30 4%,#14263a 46%,#141c28 83%)}
.build-progress.reviewing{background:linear-gradient(100deg,#142238,#172434 55%,#161e2b);border-top-color:#50647e8f}
.inStudio :is(.build-credit,.detail){color:#e4efff}
.inStudio .build-row time{color:#bed1e7;font-size:12px}
.inStudio .build-meta{border-color:#ffffff28}
.inStudio .build-row .live-line{display:flex;align-items:center;gap:9px;color:#e5edfc;font-weight:510}
.inStudio .build-row .live-line i{background:#52edc8;margin:0;flex:none;width:7px;height:7px}
.inStudio p{color:#c9dbf3}
.inStudio p[role=alert],.inStudio .problem,.inStudio .build-row [role=alert]{color:#ffcbad}
.inStudio .diagnostic{color:#deebff}
.build-progress.inStudio button{display:inline-flex;justify-content:center;align-items:center;gap:6px;color:#e8f1ff;background:#ffffff0b;border:1px solid #ffffff19;border-radius:10px;transition:background-color .22s,box-shadow .22s,transform .2s}
.build-progress.inStudio button.trace{color:#b7d8ff;font-variant-numeric:tabular-nums}
.build-progress.inStudio button:enabled:hover,.inStudio button[aria-pressed=true]{background:#234779;box-shadow:inset 0 0 0 1px #5c98da60}
.build-progress.inStudio button:enabled:active{transform:scale(.96)}
.build-progress.inStudio button.next{background:#d3e8ff;color:#081d38;border-color:#e0efff;box-shadow:0 3px 16px #060e2645}
.build-progress.inStudio button.next:enabled:hover{background:#fff;color:#132139}
.build-progress.inStudio button.danger{color:#ffc8c3;border-color:#ea8e8666}
.build-progress.inStudio button.revision{color:#94f4d5;background:#4cdfb013;border-color:#87f2d838}
.build-progress.inStudio button.revision:hover{background:#11564e}
.inStudio .adjust textarea{background:#08111e;color:#f3f6ff;border-color:#ffffff47;font:inherit}
.inStudio .adjust textarea::placeholder{color:#aec1de}
@container creation (width >= 920px){
 .inStudio .build-meta{padding-right:16px;border-right:1px solid #ffffff21}
 .inStudio .build-credit{font-size:13px}
 .inStudio .build-meta .trace{min-height:38px}
 .inStudio .build-row{min-height:40px}
 .inStudio button.revision{margin-top:0}
}
@container creation (width < 920px){
 .build-progress.inStudio{padding:4px 12px 6px}
 .inStudio .build-credit{font-size:12px}
 .inStudio .build-meta .trace{color:#adcfff;background:transparent;border:none;gap:4px;padding:2px}
 .inStudio .build-meta{gap:4px}
 .inStudio .build-row{flex-wrap:wrap;row-gap:6px}
 .inStudio .build-row [role=status]{flex-basis:42%}
 .inStudio .adjust textarea{font-size:16px}
}
@container creation (width < 540px){
 .inStudio .build-row{gap:4px}
 .inStudio .build-row button{font-size:12px;font-weight:550;padding-inline:10px}
 .inStudio .build-row .next{margin-left:auto}
 .inStudio .build-row .detail{display:none}
 .inStudio .build-row .live-line{font-size:12px;gap:6px}
 .inStudio .build-meta .trace svg{display:none}
 .inStudio.completed .build-row span{flex:1 1 76px}
 .inStudio .build-meta .trace{min-height:34px}
 .inStudio.reviewing .build-row:has(button.next){justify-content:flex-end}
 .inStudio .build-row time{margin-inline:3px}
}
@container creation (width <= 370px){
 .inStudio .build-row button{padding-inline:7px}
 .inStudio .build-row button svg{display:none}
}
@container creation (height < 455px) and (width >=690px) {
 .build-progress.inStudio{padding:2px 10px}
 .inStudio .build-row{gap:5px}
 .inStudio .build-row button{padding:5px 8px;font-size:12px}
 .inStudio .build-meta{max-width:39%;margin-right:8px;padding-right:6px}
 .inStudio .build-meta .trace{min-height:32px}
 .build-progress.inStudio button.revision{float:left;margin-right:6px;width:auto}
 .inStudio .build-row span.detail{font-size:0}
}
@media(prefers-reduced-motion:no-preference){
 .inStudio .report-line{animation:announce .25s ease-out backwards}
 @keyframes announce{from{transform:translateY(2px);opacity:.36}}
}
.build-row button.retry-build{min-height:44px;padding-inline:15px;flex-shrink:0;border-radius:12px}

.change-permissions{width:100%;max-height:170px;overflow:auto;font-size:13px}
.change-permissions label{display:flex;gap:7px;align-items:center;min-height:38px}
.change-permissions summary{cursor:pointer;padding-block:8px}
.correction-review{width:100%;max-height:190px;overflow:auto;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.correction-review summary{cursor:pointer;font-weight:560;padding-block:6px}
.correction-review>div{padding-block:6px;border-block-start:1px solid #ffffff1f}
.correction-review .coverage,.earlier-sources p{margin:3px 0;color:#bed5ef;font-variant-numeric:tabular-nums}
.check-results dl{display:grid;grid-template-columns:minmax(80px,30%) minmax(0,1fr);gap:7px 12px;margin:4px 0 8px}
.check-results dd{margin:0}
.check-results dd span{display:block;color:#bdd0e8}
.check-results dd[data-state=fail] strong{color:#ffbda1}
.check-results dd[data-state=unknown] strong{color:#ffdd96}
.check-results dd[data-state=not_applicable] strong{color:#bdd0e8;font-weight:400}
.earlier-sources{clear:both;font-size:12px;line-height:1.5}
.earlier-sources summary{padding-block:7px;cursor:pointer;font-weight:560}
.earlier-sources ul{list-style:none;margin:6px 0;padding:0}
.earlier-sources li{display:flex;justify-content:space-between;gap:6px;align-items:center;flex-wrap:wrap;border-block-start:1px solid #ffffff1f;padding-block:5px}
.earlier-sources button{max-width:100%;overflow-wrap:anywhere}
.ref-status{display:flex;align-items:center;gap:10px;max-width:100%;min-width:0;font-size:12px}
.ref-status span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;flex:1}.ref-status button{flex:none}
.fit-review{padding:0;width:min(625px,94vw);max-height:90dvh;overflow:auto;background:var(--bg-panel);color:var(--text-main);border:1px solid var(--border-subtle);border-radius:24px;box-shadow:0 25px 80px #00133144}
.fit-review::backdrop{background:#020b20aa;backdrop-filter:blur(8px)}
.fit-review article{padding:clamp(16px,4vw,28px);font:14px/1.5 var(--font-sans)}
.fit-review h2{font-size:24px;letter-spacing:-.04em;margin:4px 0 16px}.fit-review p{margin:12px 0}
.fit-views{display:flex;gap:10px}.fit-views figure{min-width:0;margin:0;flex:1}.fit-views img{width:100%;border-radius:12px;display:block}
.fit-views figcaption{display:flex;flex-wrap:wrap;justify-content:space-between;font-size:12px;gap:2px;margin:6px 0}
.fit-review footer{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}.fit-review button{border-radius:12px;padding:12px 17px;border:1px solid var(--border-subtle);color:inherit;background:transparent;font-weight:600}
.fit-check{margin-top:12px;border-top:1px solid var(--border-subtle)}.fit-check summary{cursor:pointer;padding:12px 0;font-weight:550}.fit-check b{float:right;font-variant-numeric:tabular-nums}
@media(max-width:540px){.fit-views figcaption{flex-direction:column}.fit-review :is(button,summary){min-height:44px}}
.fit-review .use-fit{background:#2855f5;color:white}.fit-review button:disabled{opacity:.6}
</style>
