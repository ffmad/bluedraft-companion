<script setup lang="ts">
import {computed,ref,onMounted,shallowRef,nextTick, onBeforeUnmount, watch} from "vue";
import {activeBuild, buildRequest, type BuildInfo,type Method} from "../utils/buildSession";
import ProjectUsage from "./ProjectUsage.vue";
import DesktopPicker from "./DesktopPicker.vue";
import {useDesktopModels} from "../utils/desktopModels";
import DesignQuestions from "./DesignQuestions.vue";
import {allowsOutline,outlineScaleMatches,measuredDimension,validScope,detailChoices,photoTargets,purposes,movementChoices,finishes,type Intake,type DesignScope} from "../utils/designScope";
import {tr} from "../i18n";
import SpatialProposal from "./SpatialProposal.vue";
import StudioIcon from "./StudioIcon.vue";

const props=defineProps<{id:string; fromPins?:boolean;request?:{text:string;part?:{id:string;title:string}}; inWorkbench?:boolean}>();
const emit=defineEmits<{revision:[id:string,run:string];watch:[id:string,runId:string];revised:[line:string]}>();
import {recommendCalls, defaultCalls} from "../../packages/project-runtime/studio-budget.mjs";
import StudioAllowance from "./StudioAllowance.vue";
const callChoice=ref<number|null>(null);
const guidance=shallowRef<{key:string;text:string}>();
const includeGuidance=ref(false);
const info=shallowRef<BuildInfo>();
const suggestedCalls=computed(()=>recommendCalls(info.value?.scope, info.value?.refs?.length,info.value?.pins?.length));
const callLimit=computed(()=>callChoice.value??suggestedCalls.value);
const catalog=useDesktopModels(false);
const offerPicker=computed(()=>catalog.local && info.value?.local);
const pickerReady=computed(()=>catalog.model && !catalog.invalidEffort && !catalog.state.pending && !catalog.state.saving &&
  (!info.value?.refs.length || catalog.model.images));
const busy=ref(false), error=ref(""), changes=ref(props.request?.text || ""), share=ref(false), method=ref<Method|'desktop'>();
const editScope=ref<"both"|"shape"|"finish">("both");
const keepFinish=computed(()=>editScope.value==="shape");
const keepShape=computed(()=>editScope.value==="finish");
const editing=ref<{intake:Intake;scope:DesignScope}>();
const card=ref<HTMLElement>(),ideaField=ref<HTMLTextAreaElement>();
const plan=computed(()=>{
  const s=info.value?.scope;
  if(!s)return [];
  const length=s.scale==="measured"?s.measurement+" · "+s.length+" "+s.unit:s.scale==="relative"?tr("Relative size"):"";
  return [tr(detailChoices[s.detail]),s.purpose!=="undecided"&&tr(purposes[s.purpose]),
    s.photoTarget && s.photoTarget!=="unknown" && tr(photoTargets[s.photoTarget]),
    length,s.motion!=="unknown"&&tr(movementChoices[s.motion]),s.cutaway&&tr("Cutaway"),
    s.finish!=="unknown"&&tr(finishes[s.finish])].filter(Boolean);
});
function refUrl(file:string){
  return "/api/file/"+encodeURIComponent(props.id)+"/refs/"+encodeURIComponent(file);
}
async function edit(){
  const d=info.value;
  if(!d?.intake||!d.scope||busy.value||reviewBusy.value)return;
  share.value=false;
  editing.value=structuredClone({intake:d.intake,scope:d.scope});
  await nextTick();
  ideaField.value?.focus({preventScroll:true});
  card.value?.scrollIntoView({block:"start"});
}
async function exitEdit(){
  editing.value=undefined;
  await nextTick();
  card.value?.querySelector<HTMLButtonElement>(".edit-answers")?.focus({preventScroll:true});
  card.value?.scrollIntoView({block:"start"});
}
async function saveAnswers(){
  const d=info.value,v=editing.value;
  if(!d||!v||busy.value||!validScope(v.scope))return;
  busy.value=true;error.value="";
  try {
    const updated=await buildRequest(props.id,{action:"revise",token:d.token,revision:d.revision,scope:v.scope,intake:v.intake});
    if(closed)return;
    const scaleChanged=JSON.stringify(measuredDimension(d.scope))!==JSON.stringify(measuredDimension(updated.scope)) ||
      d.scope?.scale!==updated.scope?.scale;
    info.value=updated;
    if(updated.promptLine)emit("revised",updated.promptLine);
    if(scaleChanged || !allowsOutline(updated.scope) || !allowsOutline(d.scope)) changePhoto();
    if(scaleChanged){
      const m=known.value;
      form.value.width=100;form.value.height=80;form.value.depth=80;
      if(m?.dimension)form.value[m.dimension]=m.mm;
    }
    if(!choices.value.some(c=>c.id===method.value))method.value=choices.value[0]?.id;
    await exitEdit();
  }catch(e){error.value=e instanceof Error?e.message:String(e)}
  finally{busy.value=false}
}
const form=ref({shape:"",width:100,height:80,depth:80,color:"#739486"});
const known=computed(()=>measuredDimension(info.value?.scope));
const formFields=computed(()=>form.value.shape==="block"?["width","height","depth"] as const:["width","height"] as const);
const formValid=computed(()=>formFields.value.every(field=>{
  const v=form.value[field];
  return Number.isFinite(v)&&v>=5&&v<=20000;
}));
const usingMeasurement=computed(()=>{
  const m=known.value;
  return m?.dimension && formFields.value.some(field=>m.dimension===field && form.value[field]===m.mm);
});
const photoWidth=ref<number>(), useOutline=ref(true);
const scaleQuestion=ref<string>();
const photo=ref(""), reviewBusy=ref(false), photoError=ref(""), ready=ref(false);
type Offer=InstanceType<typeof SpatialProposal>["$props"]["proposal"];
const offer=shallowRef<Offer>(), size=ref<[number,number]>([1,1]);
let closed=false;
onBeforeUnmount(()=>{closed=true});
const imageUrl=computed(()=>refUrl(photo.value));
// Remember only the chosen view. The native inspector must re-validate it
// against the current photo and evidence before any builder can use it.
const viewKey=()=> "bd:chosen-outline:"+props.id;
function selectedView(d:BuildInfo) {
  if(d.refs.length===1)return d.refs[0];
  try {
    const saved=JSON.parse(sessionStorage.getItem(viewKey())||"null");
    if(saved?.revision===d.revision && d.refs.includes(saved.source))return saved.source as string;
  } catch { /* A new tab or disabled storage can choose a view again. */ }
  return "";
}
const choices=computed(()=>{
  const d=info.value;
  if(!d?.available)return [];
  const list:{id:Method|"desktop";title:string;help:string}[]=[];
  if(offerPicker.value)list.push({id:"desktop",title:d.draft?"Create with AI":"Edit with AI",help:props.request?"Create a separate version. Review it alongside your original.":props.fromPins?"Apply the open pins to a new version. Your original stays here.":"Use your brief and references to create an editable model."});
  if(d.agent&&!(offerPicker.value&&d.agent==="Codex"))list.push({id:"agent",title:d.agent,help:"Use the brief, your references and open pins to author editable source."});
  if(!d.draft && !props.request)list.push({id:"source",title:"Rebuild locally",help:"Use the saved blueprint unchanged in a new version. Pin requests need an agent."});
  if(d.draft&&!d.exact){
    if(ready.value&&allowsOutline(d.scope))list.push({id:"photo",title:"Photo study",help:"Build from the approved outline. Scale and hidden shapes are estimates unless confirmed in the photo review."});
    list.push({id:"form",title:"Shape study",help:"Build a simple editable form from your dimensions. This offline option uses only the controls below."});
  }
  return list;
});
const instructions=computed(()=> changes.value.trim()+(props.request?.part?"\nPart to edit: "+props.request.part.id:""));
const canStart=computed(()=>(!props.request || (!!changes.value.trim() || (props.fromPins&&!!info.value?.pins?.length)) && instructions.value.length<=1800 && (method.value==="desktop"||method.value==="agent"))&&!busy.value&&!reviewBusy.value&&!offer.value&&!scaleQuestion.value&&
  choices.value.some(c=>c.id===method.value) && (method.value!=="agent"||share.value) &&
  (method.value!=="desktop"||share.value&&pickerReady.value&&(!keepShape.value||!!info.value?.clayRevision)) &&
  (method.value!=="form"||(!!form.value.shape&&formValid.value)));
async function refresh(){
  const d=await buildRequest(props.id);
  if(closed)return;
  if(info.value && info.value.revision!==d.revision)share.value=false;
  if(info.value?.clayRevision!==d.clayRevision&&keepShape.value){share.value=false;editScope.value="both"}
  info.value=d;
  if(!method.value)method.value=props.fromPins||props.request?(offerPicker.value?"desktop":d.agent?"agent":undefined):
    offerPicker.value?"desktop":d.draft?choices.value[0]?.id:"source";
}
onMounted(async()=>{
  try{
    await refresh();
    const d=info.value;
    if(!d?.available)return;
    if(offerPicker.value){
      if(props.fromPins && !method.value)method.value="desktop";
      if(d.run?.provider && d.run.modelId)
        catalog.state.choice={provider:d.run.provider,id:d.run.modelId,effort:d.run.effort};
      void catalog.refresh();
    }
    const m=known.value;
    if(m?.dimension)form.value[m.dimension]=m.mm;
    if(d.draft && d.refs?.length){
      photo.value=selectedView(d);
      if(!allowsOutline(d.scope)||!photo.value)return;
      if(d.spatial)await inspect("restore");
      else if(d.refs.length===1)await inspect("analyze");
    }
  }catch(e){error.value=String(e)}
});
async function spatial(body?:object){
  const r=await fetch("/api/spatial/"+encodeURIComponent(props.id)+(body?"?intake=1":"?source="+encodeURIComponent(photo.value)),
    body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{cache:"no-store"});
  const data=await r.json();
  if(!r.ok)throw Error(data.error||r.statusText);
  return data.report;
}
async function inspect(action:"restore"|"analyze"|"choose"|"anchor"|"relative",answers?:Record<string,string>){
  if(reviewBusy.value)return;
  reviewBusy.value=true;
  photoError.value=""; ready.value=false;
  try{
    const source=photo.value;
    const report=await spatial(action==="restore"?undefined:
      action==="anchor"||action==="relative"?{action:"decide",revision:scaleQuestion.value,claim:"scale",
        choice:action==="anchor"?"set_width":"relative_only",width_mm:action==="anchor"?known.value?.mm:undefined}:action==="choose"?
      {action,source,proposal:offer.value?.proposal_id,answers}:{action,source});
    if(closed)return;
    scaleQuestion.value=undefined;offer.value=undefined;
    if(!report?.image_size)throw Error(tr("No outline available for this view."));
    size.value=report.image_size;
    if(!outlineScaleMatches(info.value?.scope,report.width_mm)){
      photoError.value=tr("The saved outline uses a different scale. Check this view again or keep the photo as a reference.");
      return;
    }
    photoWidth.value=report.width_mm;
    if(known.value?.dimension==="width" && report.claims?.some((c:{id:string;decision?:string})=>c.id==="scale"&&!c.decision)) {
      scaleQuestion.value=report.revision;
      return;
    }
    if(report.ready){
      ready.value=true;
      if(!info.value?.agent&&!info.value?.exact)method.value="photo";
    }else if(action!=="choose" && !report.marks?.length){
      const proposal=await spatial({action:"propose",source});
      if(proposal?.unresolved)throw Error("No outline");
      if(proposal?.revision!==report.revision)throw Error(tr("Photo changed. Check it again."));
      offer.value=proposal;
    }else photoError.value=tr("The outline needs more information. You can refine it in Blueprint.");
  }catch{
    photoError.value=tr("We couldn’t confirm an outline. Keep the photo as a reference or try a view with a plain background.");
  }
  finally{
    if(!closed)await refresh().catch(e=>error.value=String(e));
    if(!closed && info.value?.spatial && !photoError.value && !error.value) {
      try { sessionStorage.setItem(viewKey(),JSON.stringify({source:photo.value,revision:info.value.revision})); }
      catch { /* Optional convenience, never evidence. */ }
    }
    reviewBusy.value=false;
  }
}
function changePhoto(){
  try {sessionStorage.removeItem(viewKey())}catch { /* Optional. */ }
  offer.value=undefined;scaleQuestion.value=undefined;ready.value=false;photoError.value="";photoWidth.value=undefined;share.value=false;
  if(method.value==="photo")method.value=undefined;
}
async function start(){
  const d=info.value;
  if(!d||!canStart.value)return;
  busy.value=true;error.value="";
  try{
    const desktop=method.value==="desktop";
    const result=await buildRequest(props.id,{action:"start",token:d.token,revision:d.revision,mode:desktop?"agent":method.value,consent:true,
      ...(desktop?{workflow:"studio",...(includeGuidance.value&&guidance.value?{projectGuidanceKey:guidance.value.key}:{}),...(!d.draft&&keepFinish.value?{keepFinish:true}:{}),...(!d.draft&&keepShape.value?{keepShape:d.clayRevision}:{}),callLimit:callLimit.value,useOutline:ready.value&&useOutline.value,source:photo.value,share:share.value,agent:catalog.provider,model:catalog.model!.id,effort:catalog.effort||undefined,changes:instructions.value}:{}),
      ...(method.value==="agent"?{share:share.value,agent:d.agent,changes:instructions.value}:{}),
      ...(method.value==="form"?{form:{...form.value,depth:form.value.shape==="block"?form.value.depth:form.value.width}}:{}),
      ...(method.value==="photo"||(method.value==="agent"&&ready.value&&useOutline.value)?{source:photo.value,useOutline:true}:{})});
    if(!closed&&result.run){
      if(props.request)emit("revision",result.run.id,result.run.runId);
      else emit("watch",result.run.id,result.run.runId);
    }
  }catch(e){share.value=false;error.value=e instanceof Error?e.message:String(e);await refresh().catch(()=>{});}
  finally{busy.value=false}
}

watch([()=>props.id,()=>info.value?.revision,method],async([id,revision,kind],_,cleanup)=>{
  includeGuidance.value=false;guidance.value=undefined;
  if(!revision||kind!=="desktop")return;
  const c=new AbortController();cleanup(()=>c.abort());
  try{
    const r=await fetch("/api/project-space/intelligence?build="+encodeURIComponent(String(id)),
      {signal:c.signal,cache:"no-store",headers:{"X-Bluedraft-Build":"1"}});
    if(!r.ok)return;
    const data=await r.json();
    if(!c.signal.aborted&&data.guidance)guidance.value=data.guidance;
  }catch{/* Optional local context. Offline creation remains available. */}
});
</script>

<template>
  <section class="build-options" ref="card" :aria-label="tr('Build options')">
    <label v-if="request" class="requested-change">
      <span>{{tr("Instructions for this version")}}</span>
      <small v-if="request.part" :title="request.part.id">{{tr("Selected part")}} · {{request.part.title}}</small>
      <textarea v-model="changes" :placeholder="tr('Describe what to change…')" :disabled="busy" rows="3" maxlength="1800" @input="share=false"/>
      <small v-if="instructions.length>1800" role="alert">{{tr('Shorten the instructions to 1800 characters.')}}</small>
    </label>
    <details v-if="info?.run?.usage" class="usage-fold">
      <summary>{{tr("Project usage")}} · {{(info.run.usage.lineage??info.run.usage.run).calls}} {{tr("calls")}}</summary>
      <ProjectUsage :job="info.run"/>
    </details>
    <p v-if="!info&&!error" role="status">{{tr("Checking local tools…")}}</p>
    <button v-else-if="info?.related" class="btn primary" @click="emit('watch',info.related.id,info.related.runId)">{{tr("Watch new version")}}</button>
    <button v-else-if="info?.run&&activeBuild(info.run)" class="btn primary" @click="emit('watch',id,info.run.runId)">{{tr("Watch build")}}</button>
    <p v-else-if="info&&!info.local">{{tr("Start or approve a build in Bluedraft on the host computer. You can follow it here.")}}</p>
    <p v-else-if="info&&!info.available">{{tr("Open a saved brief or an editable local blueprint to build. Active or archived versions cannot be changed.")}}</p>
    <div class="edit-scope" v-else-if="info?.available && editing">
      <label><b>{{tr("Describe your idea")}}</b>
        <textarea ref="ideaField" v-model="editing.intake.idea" maxlength="2400" rows="2"/>
      </label>
      <DesignQuestions v-model="editing.scope" :exact="info.exact" :photos="info.refs.map(r=>({url:refUrl(r),label:r}))"/>
      <label v-for="text in info.intake?.memory" :key="text" class="share-confirm">
        <input type="checkbox" v-model="editing.intake.memory" :value="text"/>{{text}}
      </label>
      <div class="approve">
        <button class="btn" :disabled="busy" @click="error='';exitEdit()">{{tr("Cancel")}}</button>
        <button class="btn primary" :disabled="busy||!validScope(editing.scope)" @click="saveAnswers">{{tr("Save answers")}}</button>
      </div>
    </div>
    <template v-else-if="info?.available">
      <section v-if="info.intake" class="brief-plan">
        <div class="plan-heading">
          <strong>{{inWorkbench?tr("Your brief"):info.name}}</strong>
          <button class="edit-answers" :disabled="busy||reviewBusy" @click="edit">
            <StudioIcon name="edit" :size="14"/>{{tr("Edit answers")}}
          </button>
        </div>
        <p v-if="info.intake.idea">{{info.intake.idea}}</p>
        <div class="plan-tags"><span v-for="label in plan" :key="String(label)">{{label}}</span></div>
        <details><summary>{{tr("Full brief")}} · {{info.refs.length}} {{tr(info.refs.length===1?"photo":"photos")}}</summary>
          <div class="intent">{{info.brief}}</div>
        </details>
      </section>
      <details v-else-if="info.brief&&!info.draft"><summary>{{tr('Original brief')}}</summary><div class="intent">{{info.brief}}</div></details>
      <div v-else-if="info.brief" class="intent">{{info.brief}}</div>
      <section v-if="info.draft && info.refs.length && allowsOutline(info.scope)" class="photo-check">
        <strong>{{tr("Check the outline")}}</strong>
        <p v-if="info.refs.length>1">{{tr("Choose one clear view for the local outline. All photos stay in your brief.")}}</p>
        <div class="options-row">
          <div v-if="info.refs.length>1" class="angle-picker" role="group" :aria-label="tr('Photo for outline')">
            <button v-for="(r,index) in info.refs" :key="r" :aria-pressed="photo===r" :title="r"
              :disabled="reviewBusy||!!offer||!!scaleQuestion||busy" @click="photo=r;changePhoto()">
              <img :src="refUrl(r)" :alt="tr('Photo')+' '+(index+1)"/>
            </button>
          </div>
          <span v-if="reviewBusy" role="status">{{tr("Checking on this computer…")}}</span>
          <span v-else-if="ready">{{tr("Outline ready")}} · {{photoWidth?photoWidth+" mm":tr("Relative proportions")}}</span>
          <button v-else-if="!offer&&!scaleQuestion" class="btn" :disabled="busy||!photo" @click="inspect('analyze')">{{tr("Check this view")}}</button>
        </div>
        <div v-if="scaleQuestion" class="scale-question">
          <img :src="imageUrl" :alt="tr('Source image')"/>
          <b>{{tr("Is the whole subject")}} {{known?.mm}} {{tr("mm wide in this view?")}}</b>
          <div class="options-row">
            <button type="button" class="btn" :disabled="reviewBusy" @click="inspect('anchor')">{{tr("Use that width")}}</button>
            <button type="button" class="btn" :disabled="reviewBusy" @click="inspect('relative')">{{tr("Keep relative")}}</button>
            <button type="button" class="btn" :disabled="reviewBusy" @click="scaleQuestion=undefined">{{tr("Reference only")}}</button>
          </div>
        </div>
        <SpatialProposal v-if="offer" :key="offer.proposal_id" :proposal="offer" :size="size" :url="imageUrl" :busy="reviewBusy"
          :dismiss-label="tr('Use as reference only')" @cancel="offer=undefined" @apply="inspect('choose',$event)"/>
        <small v-if="photoError">{{photoError}}</small>
      </section>
      <details v-if="info.pins.length" :open="fromPins"><summary>{{tr("Open pins")}} · {{info.pins.length}}</summary>
        <p v-for="p in info.pins" :key="p.id">{{p.part}} · {{p.note}}</p>
      </details>
      <p v-if="request&&!choices.length">{{tr('Connect a model on this computer to request edits. Your original is unchanged.')}}</p>
      <div v-if="!offer&&!scaleQuestion&&!reviewBusy" class="build-choices">
        <b>{{tr(info.draft?"How would you like to build?":"Build a new version")}}</b>
        <button v-for="c in choices" :key="c.id" :aria-pressed="method===c.id" :disabled="busy" class="method"
          @click="method=c.id;share=false">
          <StudioIcon :name="(c.id==='agent'||c.id==='desktop')?'sparkles':c.id==='photo'?'image':c.id==='source'?'blueprint':'cube'" :size="19"/>
          <span><strong>{{tr(c.title)}}</strong><small>{{tr(c.help)}}</small></span>
          <StudioIcon v-if="method===c.id" name="check-circle" :size="17"/>
        </button>
        <div v-if="method==='form'" class="form-params">
          <label>{{tr('Form')}}<select v-model="form.shape">
            <option disabled value="">{{tr("Choose a shape")}}</option><option value="vessel">{{tr("Open vessel")}}</option><option value="block">{{tr("Block")}}</option>
            <option value="cylinder">{{tr("Cylinder")}}</option>
          </select></label>
          <label>{{tr('Colour')}}<input type="color" v-model="form.color"/></label>
          <template v-if="form.shape">
          <label>{{tr(form.shape==='block'?'Width':'Diameter')}} (mm)<input type="number" min="5" max="20000" step="any" v-model.number="form.width"/></label>
          <label>{{tr("Height")}} (mm)<input type="number" min="5" max="20000" step="any" v-model.number="form.height"/></label>
          <label v-if="form.shape==='block'">{{tr("Depth")}} (mm)<input type="number" min="5" max="20000" step="any" v-model.number="form.depth"/></label>
          <small v-if="!formValid">{{tr("Use 5 to 20,000 mm for each dimension.")}}</small>
          <small v-if="known&&!usingMeasurement" class="measure">{{info.scope?.measurement}} · {{known.mm}} mm
            <button type="button" v-for="field in formFields" :key="field" @click="form[field]=known.mm">{{tr("Use for")}} {{tr(field==="width"&&form.shape!=="block"?"diameter":field)}}</button>
          </small>
          </template>
        </div>
        <small v-if="method==='form' && (info.refs.length||info.scope?.motion==='movable'||info.scope?.cutaway)" class="limited">
          {{tr("This study only uses the shape, dimensions and colour you set. Choose an agent for photo detail, assembly or motion.")}}
        </small>
        <template v-if="method==='agent'||method==='desktop'">
          <template v-if="method==='desktop'">
            <DesktopPicker :catalog="catalog" :photos="!!info.refs.length" :disabled="busy||catalog.state.initializing" @change="share=false"/>
            <small v-if="catalog.state.error" role="alert">{{catalog.state.error}}</small>
            <small v-else-if="catalog.model && info.refs.length && !catalog.model.images">{{tr("Choose a model that accepts photos and video previews.")}}</small>
            <small v-else-if="!pickerReady">{{tr("Choose an available model and effort to continue.")}}</small>
          </template>
          <label v-if="ready&&(method==='agent'||method==='desktop')" class="share-confirm"><input type="checkbox" v-model="useOutline" @change="share=false"/>{{tr("Include the confirmed outline")}}</label>
          <textarea v-if="!request" v-model="changes" @input="share=false" :aria-label="tr('Instructions for this version')" :placeholder="tr('Anything else to change?')" rows="2" maxlength="1800"/>
          <fieldset v-if="method==='desktop'&&!info.draft" class="edit-mode" :disabled="busy" @change="share=false">
            <legend>{{tr("What can change?")}}</legend>
            <div>
              <label><input type="radio" name="editScope" value="both" v-model="editScope"/><span>{{tr('Both')}}</span></label>
              <label class="keep-finish"><input type="radio" name="editScope" value="shape" v-model="editScope"/><span>{{tr('Shape only')}}</span></label>
              <label v-if="info.clayRevision" class="keep-shape"><input type="radio" name="editScope" value="finish" v-model="editScope"/><span>{{tr('Finish only')}}</span></label>
            </div>
            <small aria-live="polite">{{tr(keepFinish?"Keep the material recipes, textures and artwork. Their fit may change.":keepShape?"Lock the shape and motion. Change colours, materials or artwork.":"Allow changes to shape, motion and finishes.")}}</small>
          </fieldset>
          <label v-if="method==='desktop'&&guidance" class="share-confirm">
            <input type="checkbox" v-model="includeGuidance" :disabled="busy" @change="share=false"/>
            <span>{{tr("Send these project conventions to the selected model")}}<br/><small>{{guidance.text}}</small></span>
          </label>
          <StudioAllowance v-if="method==='desktop'" v-model="callChoice" :suggested="suggestedCalls" :disabled="busy" @update:model-value="share=false"/>
          <label class="share-confirm"><input type="checkbox" v-model="share" :disabled="method==='desktop'&&!pickerReady"/>
            <span>{{tr("Allow")}} {{method==='desktop'?(catalog.model ? catalog.provider : tr("the selected provider")):info.agent}} {{tr("to use this brief, source files, photos, pins, check results and previews.")}} <template v-if="method==='desktop'">{{tr("Up to")}} {{callLimit}} {{tr("model calls.")}}</template> {{tr("Provider charges may apply.")}} <span v-if="method==='desktop' && catalog.model && catalog.provider==='Codex'">{{tr("Codex saves a local session per review stage.")}}</span></span>
          </label>
        </template>
        <details v-if="!info.agent&&!offerPicker" :open="fromPins||info.exact"><summary>{{tr("No design agent connected")}}</summary>
          <p>{{tr("Local builds use the inputs you choose. To turn ideas or pins into designs, start Bluedraft with BLUEDRAFT_BUILD_AGENT=codex or a trusted adapter. You can also copy the brief.")}}</p>
        </details>
        <div v-if="choices.length" class="approve">
          <small>{{tr(method==="desktop"&&keepShape?"Check the shape before the first AI call.":"Review the clay before materials.")}}</small>
          <button class="btn primary" :disabled="!canStart" @click="start">
            <StudioIcon name="play" :size="16"/>{{tr(busy?"Starting…":(method==="agent"||method==="desktop")&&(request||fromPins)?"Request changes":"Start build")}}
          </button>
        </div>
      </div>
    </template>
    <p v-if="error" role="alert">{{error}}</p>
  </section>
</template>

<style scoped>
.usage-fold{margin-bottom:12px}.usage-fold summary{cursor:pointer;padding:8px 0;font-size:13px;font-weight:600}
.build-options{display:grid;gap:14px;font-size:13px;line-height:1.45;overflow-wrap:anywhere;min-width:0}
.build-options>*{min-width:0}
.build-options p{margin:4px 0}
.brief-plan,.edit-scope{display:grid;gap:9px;grid-template-columns:minmax(0,1fr)}
.brief-plan{border-bottom:1px solid var(--border-subtle);padding-bottom:8px}
.brief-plan p{margin:0;white-space:pre-line;max-height:5.7em;overflow:auto}
.plan-heading,.plan-tags,.angle-picker,.edit-answers{display:flex;align-items:center;gap:6px}
.plan-heading{justify-content:space-between;font-size:16px}
.edit-answers{min-height:44px;border:none;color:var(--cyan);font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap;background:none;flex:none}
.plan-tags{flex-wrap:wrap}
.plan-tags span{font-size:12px;border:1px solid var(--border-subtle);padding:4px 8px;border-radius:8px;background:var(--bg-root)}
.brief-plan summary{min-height:36px;line-height:36px;color:var(--text-muted);font-size:12px}
.angle-picker{flex-wrap:wrap}
.angle-picker button{border:1px solid var(--border-subtle);border-radius:9px;cursor:pointer;background:var(--bg-root);padding:3px}
.angle-picker button[aria-pressed=true]{border-color:var(--cyan);box-shadow:0 0 0 1px var(--cyan)}
.angle-picker img{width:48px;height:48px;display:block;object-fit:contain}
.method span{flex:1}
.limited{border-left:2px solid var(--cyan);padding-inline:10px}
.intent{white-space:pre-line;max-height:145px;overflow:auto;border-left:3px solid var(--cyan);padding:3px 12px}
.scale-question img{width:100%;height:clamp(80px,22dvh,180px);object-fit:contain;margin-bottom:8px}
.options-row,.approve,.share-confirm{display:flex;align-items:center;gap:10px}
.options-row{margin:5px 0;flex-wrap:wrap}
.options-row select{flex:1;min-width:0}
.build-options small{font-size:12px;color:var(--text-muted);display:block}
.build-options summary{cursor:pointer;font-weight:600}
.build-options button{min-height:44px}
.build-choices{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;min-width:0}
.method{padding:12px;text-align:left;display:flex;align-items:center;gap:12px;color:inherit;font:inherit;background:transparent;border-radius:12px;border:1px solid var(--border-subtle);cursor:pointer;white-space:normal}
.method[aria-pressed=true]{border-color:var(--cyan);background:color-mix(in srgb,var(--cyan) 7%,transparent)}
.method svg{color:var(--cyan);flex:none}
.form-params{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.measure{grid-column:1/-1}.measure button{background:none;border:0;color:var(--cyan);font:inherit;cursor:pointer}
.form-params label{font-size:12px;font-weight:550}
.build-options :is(input:not([type=checkbox],[type=radio]),select,textarea){display:block;width:100%;min-width:0;font:inherit;font-size:14px;min-height:42px;margin-top:4px;box-sizing:border-box;color:inherit;background:var(--bg-root);border:1px solid var(--border-subtle);border-radius:8px;padding:7px}
.edit-mode{border:0;padding:0;margin:0;min-width:0}
.edit-mode legend{font-weight:600;margin-bottom:6px;padding:0}
.edit-mode>div{display:flex;background:var(--bg-root);border-radius:14px;padding:3px;box-shadow:inset 0 0 0 1px var(--border-subtle)}
.edit-mode label{position:relative;flex:1;display:grid;min-width:0}
.edit-mode input{appearance:none;position:absolute;inset:0;margin:0;opacity:0;width:100%;height:100%;cursor:pointer}
.edit-mode span{display:grid;place-items:center;text-align:center;min-height:44px;border-radius:11px;font-weight:600;padding:0 3px;transition:color .16s,background .16s}
.edit-mode input:checked+span{background:var(--cyan);color:white;box-shadow:0 2px 6px #00245120}
.edit-mode input:focus-visible+span{outline:2px solid currentColor;outline-offset:2px}
.edit-mode small{display:block;margin-top:5px;color:var(--text-muted);font-size:12px}
.share-confirm{display:flex;align-items:center;gap:10px}
.options-row{margin:5px 0;flex-wrap:wrap}
.options-row select{flex:1;min-width:0}
.build-options small{font-size:12px;color:var(--text-muted);display:block}
.build-options summary{cursor:pointer;font-weight:600}
.build-options button{min-height:44px}
.build-choices{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;min-width:0}
.method{padding:12px;text-align:left;display:flex;align-items:center;gap:12px;color:inherit;font:inherit;background:transparent;border-radius:12px;border:1px solid var(--border-subtle);cursor:pointer;white-space:normal}
.method[aria-pressed=true]{border-color:var(--cyan);background:color-mix(in srgb,var(--cyan) 7%,transparent)}
.method svg{color:var(--cyan);flex:none}
.form-params{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.measure{grid-column:1/-1}.measure button{background:none;border:0;color:var(--cyan);font:inherit;cursor:pointer}
.form-params label{font-size:12px;font-weight:550}
.build-options :is(input:not([type=checkbox],[type=radio]),select,textarea){display:block;width:100%;min-width:0;font:inherit;font-size:14px;min-height:42px;margin-top:4px;box-sizing:border-box;color:inherit;background:var(--bg-root);border:1px solid var(--border-subtle);border-radius:8px;padding:7px}
:is(.keep-finish,.keep-shape) span{display:grid;gap:4px}:is(.keep-finish,.keep-shape) small{line-height:1.45;color:var(--text-muted)}
.share-confirm{align-items:flex-start;cursor:pointer}.share-confirm input{accent-color:var(--cyan);width:18px;height:18px;flex:none}
.approve{flex-wrap:wrap;justify-content:space-between;background:var(--bg-panel,var(--bg-root));padding-top:10px;border-top:1px solid var(--border-subtle)}
.approve button{flex:none}.build-options [role=alert]{color:var(--red)}
.requested-change{display:grid;gap:8px;font-weight:600}.requested-change textarea{font-size:16px;line-height:1.45;resize:vertical;min-height:88px;padding:11px;background:var(--bg-root);color:inherit;border:1px solid var(--border);border-radius:12px}
</style>
