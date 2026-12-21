<template>
  <section class="quick-create welcome" :class="{reviewing:review,composing:!!idea.trim()||!!frames.length,dragging}" ref="surface" @pointermove="trackPointer" @drop.prevent="drop" @dragover.prevent="dragging=!busy && !review && !!$event.dataTransfer?.types.includes('Files')" @dragleave="leave">
    <AtelierField ref="sky" :cover="frames[0]?.dataUrl"/>
    <SwitchStudio v-if="switchOpen" @close="switchOpen=false" @open="switchOpen=false;emit('import',$event)"/>
    <RangefinderDemo v-if="example" @close="example=false" @use="idea=$event;example=false;nextTick(()=>field?.focus())"/>
    <nav>
      <button class="switch" type="button" :disabled="busy" :aria-label="tr('Meet Switch')" :title="tr('Meet Switch')" @click="switchOpen=true"><strong><img src="/icons/icon-192.png?switch" width="25" height="25" alt=""> Bluedraft</strong></button>
      <button class="guided" :title="tr('Guided setup')" :aria-label="tr('Guided setup')" type="button" v-if="!review" :disabled="busy" @click="emit('guided')"><Icon name="compass" :size="17"/><span>{{tr("Guided setup")}}</span></button>
      <button class="file-open" type="button" :disabled="busy" @click="catalog.hostBrowser?openLocal():emit('import')" :aria-label="tr('Open file')" :title="tr('Open file')"><Icon name="upload" :size="17"/><span>{{tr('Open file')}}</span></button>
      <button class="brain-open" type="button" :disabled="busy" @click="emit('brain')" :aria-label="tr('Design Brain')" :title="tr('Design Brain')"><Icon name="brain" :size="17"/><span>{{tr('Brain')}}</span></button>
      <button class="theme-open" type="button" :disabled="busy" @click="emit('toggle-theme')" :aria-label="tr(theme === 'dark' ? 'Light theme' : 'Dark theme')" :title="tr(theme === 'dark' ? 'Light theme' : 'Dark theme')"><Icon :name="theme === 'dark' ? 'sun' : 'moon'" :size="17"/></button>
      <button class="system-open" type="button" :disabled="busy" @click="emit('system')" :aria-label="tr('Settings')" :title="tr('Settings')"><Icon name="wrench" :size="17"/></button>
      <button class="project-open" type="button" :disabled="busy" @click="emit('library')"><Icon name="folder" :size="17"/> {{tr("Projects")}}<span v-if="gallery?.length" class="count">{{gallery.length}}</span></button>
    </nav>
    <div v-show="!review" class="composer">
     <div class="create-body">
      <h1 :class="{cinematic:film}">{{tr(film?"What’s the scene?":"What will you create?")}}</h1>
      <Teleport to="body">
        <OpenStudioFile v-if="filesOpen" :catalog :file="localFile" @close="closeLocal" @added="closeLocal();emit('added',$event)" @project="closeLocal();emit('import',$event)" @direct="closeLocal();directionFile=$event;direct=true"/>
        <PerformanceDirector v-if="direct && catalog.hostBrowser" :catalog :projects :initial-model="directionFile" :initial-prompt="idea" :initial-view="directView" @close="direct=false;directView='motion';directionFile=undefined" @edit="direct=false;directView='motion';directionFile=undefined;emit('editorial',$event)"/>
      </Teleport>
      <div v-if="catalog.hostBrowser" class="studio-kind">
        <button type="button" :aria-pressed="!film" @click="film=false"><Icon name="cube" :size="16"/>{{tr("Studio build")}}</button>
        <button type="button" :aria-pressed="film" @click="film=true"><Icon name="film" :size="16"/>{{tr("Scene & film")}}</button>
        <button type="button" @click="openDirect('motion')"><Icon name="activity" :size="16"/>{{tr("Direct motion")}}</button>
        <button type="button" @click="openDirect('human')"><Icon name="walk" :size="16"/>{{tr("Human studio")}}</button>
        <button type="button" @click="openDirect('structures')"><Icon name="structure" :size="16"/>{{tr("Structures")}}</button>
      </div>
      <PromptFilm v-if="film" v-model="idea" :catalog :frames :subjects :busy :projects :error-text="error"
        @edit="emit('editorial',$event)" @open="emit('open',$event)">
        <ReferenceTray @pending="editingFrame=$event" :frames :subjects :busy="starting||reading" :reading :progress="loadProgress" :origin @add="files?.click()" @move="movePhoto" @remove="removePhoto" @save="updateFrame"/>
        <input type="file" ref="files" multiple hidden accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,video/*" @change="picked">
        <button class="attach" type="button" :disabled="busy||frames.length>=4" @click="files?.click()">
          <Icon name="image" :size="17"/> {{tr("Photos or videos")}}
        </button>
      </PromptFilm>
      <template v-else>
      <form :aria-busy="busy" ref="work" :class="{dragging}" @submit.prevent="nextStep">
        <ReferenceTray @pending="editingFrame=$event" :frames :subjects :busy="starting||reading" :reading :progress="loadProgress" :origin @add="files?.click()" @move="movePhoto" @remove="removePhoto" @save="updateFrame"/>
        <Transition name="recover">
          <div class="recover" v-if="!review&&!starting&&(undo||resumed)" role="status" @focusin="holdNotice" @focusout="expireNotice">
            <span>{{tr(undo?'Reference removed':'Draft restored')}}</span>
            <button type="button" :disabled="busy" v-if="undo" @click="restoreRemoved">{{tr('Undo')}}</button>
            <button type="button" :disabled="busy" v-else @click="resetDraft">{{tr('Start fresh')}}</button>
            <button type="button" :disabled="busy" @click="dismissNotice" :aria-label="tr('Dismiss')"><Icon name="x" :size="15"/></button>
          </div>
        </Transition>
        <div class="drop-cue" v-if="dragging" role="status"><Icon name="image" :size="29"/>{{tr('Drop your references here')}}</div>
        <textarea v-model="idea" ref="field" rows="3" maxlength="2400" :disabled="starting"
          :aria-label="tr('Describe your idea')" :placeholder="tr('Describe an object or scene, or drop photos or a video here…')"
          @input="resumed=false" @focus="revealPrompt" @keydown.meta.enter.prevent="nextStep" />
        <input type="file" ref="files" multiple hidden accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,video/*" @change="picked">
        <div class="actions" :class="{'with-model':catalog.local&&(catalog.model||checkingSaved)}">
          <button type="button" :aria-label="tr('Photos or videos')" :disabled="busy || frames.length===4" @click="files?.click()">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M20 11 11 20A6 6 0 0 1 2.5 11.5L12 2a4.25 4.25 0 0 1 6 6l-9.5 9.5a2.3 2.3 0 0 1-3.2-3.2l9-9"/></svg>
            <span>{{tr(reading?'Reading…':'Photos or videos')}}</span>
          </button>
          <DesktopPicker v-if="catalog.local" :invite="!catalog.model&&!catalog.state.choice" ref="picker" :catalog="catalog" :photos="!!frames.length" :disabled="busy || catalog.state.initializing" @change="error='';opened=''" />
          <button v-if="!catalog.local" type="submit" class="primary" :disabled="!ready||!!opened">{{tr(starting?'Saving…':opened?'Saved':'Save brief')}}</button>
          <button v-else-if="checkingSaved" type="button" class="primary" disabled aria-busy="true">{{tr("Start")}} <span aria-hidden="true">→</span></button>
          <button v-else-if="!catalog.model&&catalog.state.choice" type="button" class="primary"
            :disabled="busy || catalog.state.initializing || !!catalog.state.signingIn" @click="connectOrChoose">
            {{tr(catalog.state.initializing?'Finding apps…':checking?'Choose a model':catalog.state.signingIn?'Waiting for sign-in…':canSignIn?'Sign in to':catalog.state.choice?'Choose a model':'Connect an AI app')}}
            {{!catalog.state.signingIn && canSignIn?catalog.provider:''}}
          </button>
          <button v-else-if="catalog.model&&(incompatible||catalog.invalidEffort)" type="button" class="primary" :disabled="busy" @click="picker?.open()">{{tr('Switch model')}}</button>
          <button v-else-if="catalog.model" type="submit" class="primary" :disabled="!ready">
            {{tr(starting?'Starting…':'Start')}} <span aria-hidden="true">→</span>
          </button>
        </div>
      </form>
      <p v-if="!catalog.local || !!idea.trim() || frames.length || catalog.invalidEffort || catalog.state.choice&&!catalog.model" class="notice" aria-live="polite">
        <template v-if="!catalog.local">{{tr(opened?'Saved in Projects. Open Bluedraft on the host computer to start your build.':'Save your idea and references to Projects. Choose a model and start on the host computer.')}}</template>
        <template v-else-if="checking">{{tr('Checking models in')}} {{catalog.provider}}…</template>
        <template v-else-if="catalog.invalidEffort">{{tr('The saved effort is unavailable. Select a different level.')}}</template>
        <template v-else-if="incompatible">{{tr('This model accepts text only. Choose a different model to keep your photos or video previews.')}}</template>
        <template v-else-if="catalog.model">
          {{catalog.provider}} {{tr('receives your prompt')}}{{frames.length?' '+tr('and')+' '+frames.length+' '+tr(frames.length===1?'preview':'previews'):''}}.
          <template v-if="blockout">{{tr("Quick study uses one model call.")}}</template>
          <template v-else>{{tr("Includes project source, checks and renders.")}} {{tr("Up to")}} {{callLimit}} {{tr("model calls.")}}</template> {{tr("Provider charges may apply.")}}
          <span v-if="!blockout && catalog.provider==='Codex'">{{tr("Codex saves a local session per review stage.")}}</span>
        </template>
        <template v-else-if="canSignIn">{{tr('Sign in to see your models or choose another app on this Mac.')}}</template>
        <template v-else-if="catalog.state.choice">{{tr('Your saved choice is unavailable. Choose an app and model to continue.')}}</template>
        <template v-else>{{tr('Choose your AI app and model. You can connect an existing account or set one up here.')}}</template>
      </p>
      <p v-if="error||catalog.state.error" class="error" role="alert">{{error||catalog.state.error}} <button v-if="!catalog.state.providers.length" type="button" @click="catalog.refresh()">{{tr('Retry')}}</button></p>
      <div class="options" v-if="catalog.model && (idea.trim()||frames.length) && !incompatible && !catalog.invalidEffort">
        <span v-if="catalog.model && (idea.trim()||frames.length) && ready" class="direct-summary">
          {{tr(blockout?"Quick study":"Full studio")}} · {{tr(scope.detail==="standard"?"Standard detail":scope.detail==="hero"?"Fine detail":"Simple shapes")}} · {{tr(scope.scale==="measured"?"Measured":scope.scale==="relative"?"Relative scale":"Estimate scale")}}
          <template v-if="frames.length&&scope.photoTarget!=='unknown'"> · {{tr(scope.photoTarget==="subject"?"One subject":scope.photoTarget==="scene"?"Whole scene":"Style only")}}</template>
          <template v-if="accepted.length"> · {{accepted.length}} {{tr("selected notes")}}</template>
        </span>
        <span v-else>{{tr('You’ll review the shape before materials are added.')}}</span>
        <button v-if="catalog.local && catalog.model && (idea.trim()||frames.length)" type="button" :disabled="!ready" @click="start">{{tr("Generate now")}} <Icon name="chevron-right" :size="14"/></button>
      </div>
      <div class="suggestions" :class="{intro:!projects?.length}" v-if="!idea.trim() && !frames.length">
        <button v-for="(sample,i) in samples" :key="sample.title" type="button" @click="idea=tr(sample.prompt);field?.focus()">
          <Icon :name="['cube','clock','forest'][i]" :size="16"/>{{tr(sample.title)}}
        </button>
        <button v-if="projects?.length" type="button" @click="example=true"><Icon name="orbit" :size="17"/>{{tr('Try 3D')}}</button>
      </div>
      </template>
     </div>
     <button v-if="!film&&!projects?.length&&!frames.length" class="first-look" type="button" @click="example=true">
       <span class="glass-lens" aria-hidden="true"><i/></span>
       <span><strong>{{tr('Try 3D')}}</strong><small>{{tr('Explore a working camera. No sign-in needed.')}}</small></span>
       <Icon name="arrow-right"/>
     </button>
     <div class="recent" v-if="!film && recent.length && !idea.trim() && !frames.length">
       <span>{{tr('Recent')}}</span>
       <button v-for="item in recent" type="button" :key="item.id" @click="emit('open',item.id)">
         <img v-if="galleryCover(item)" :src="galleryCover(item)" alt="" @error="($event.target as HTMLImageElement).style.display='none'"/>
         <Icon v-else name="cube" :size="20"/>
         <span :title="item.displayName||item.name">{{galleryTitle(item)}}</span><Icon name="chevron-right" :size="15"/>
       </button>
     </div>
    </div>
    <div v-if="review" class="review-layout brief-review">
      <div class="answers">
      <div class="questions">
      <div class="brief-toolbar">
        <button class="back" type="button" :disabled="busy" @click="back"><Icon name="arrow-left" :size="17"/>{{tr("Edit idea and photos")}}</button>
      </div>
      <div class="sheet" :inert="busy">
        <div class="brief-main">
        <h1 tabindex="-1" ref="heading">{{tr("Your design")}}</h1>
        <p class="idea" :class="{folded:!expanded && prompt.length>140}">{{prompt}}</p>
        <button v-if="prompt.length>140" class="disclose" @click="expanded=!expanded" :aria-expanded="expanded">{{tr(expanded?"Show less":"Read full brief")}}</button>
        <label class="project-name">
          <span>{{tr("Project name")}}</span>
          <input :value="title??suggestedTitle" :disabled="busy" maxlength="55" :placeholder="suggestedTitle"
            @input="title=($event.target as HTMLInputElement).value" @focus="($event.target as HTMLInputElement).select()"/>
        </label>
        </div>
        <div class="brief-choices">
        <label v-if="canFollow" class="follow-clip">
          <input type="checkbox" v-model="followClip" :disabled="!tracking&&!motionPath&&followClip">
          <span role="status">
            <strong>{{tr(!followClip?"Use movement from this video":tracking?"Reading movement on this device…":motionPath?clipSlides?"Follow the slide in the video":"Follow the swing in the video":"Using still frames")}}</strong>
            <small v-if="!followClip">{{tr("Only the selected stills will be used.")}}</small>
            <small v-else-if="tracking">{{tr("You can keep designing while we look for a clear swing or slide.")}}</small>
            <small v-else-if="motionPath">{{tr(blockout?"A matching joint can use this movement in preview.":"Save a motion estimate here and send a short movement cue with the stills. The full video stays on this device.")}}</small>
            <small v-else>{{tr("Try a steady shot of one swinging part or one sideways slide. You can also show the movement later.")}}</small>
          </span>
        </label>
        <DesignQuestions @references="back" illustrated v-model="scope" :exact="false" :photos="frames.map(f=>({url:f.dataUrl,label:f.name}))"/>
        <details v-if="frames.length>1" class="labels">
          <summary>{{tr("What does each photo show?")}}</summary>
          <label v-for="(f,i) in frames" :key="i"><img :src="f.dataUrl" :alt="f.name">
            <input v-model="subjects[i]" :aria-label="tr('Photo')+' '+(i+1)" maxlength="120" :placeholder="tr('Add a detail or leave blank')">
          </label>
        </details>
        <details class="notes" v-if="suggestions.length">
          <summary>{{tr("From your Design Brain")}} <span>{{accepted.length}} / {{suggestions.length}}</span></summary>
          <fieldset class="memory">
          <small>{{tr("Choose up to three notes to share with the model. Unselected notes stay on this computer.")}}</small>
          <label v-for="text in suggestions" :key="text"><input type="checkbox" :value="text" v-model="accepted"
            :disabled="busy || (accepted.length>=3 && !accepted.includes(text))"> {{text}}</label>
          </fieldset>
        </details>
        </div>
        <div class="brief-settings">
        <fieldset v-if="catalog.local" class="workflow">
          <legend>{{tr("Build method")}}</legend>
          <div>
            <button type="button" :aria-pressed="!blockout" :disabled="busy" @click="blockout=false">{{tr("Full studio")}}</button>
            <button type="button" :aria-pressed="blockout" :disabled="busy" @click="blockout=true">{{tr("Quick study")}}</button>
          </div>
          <small>{{tr(blockout?"One pass with simple shapes, up to 32 parts.":"Build, inspect and refine in 3D. You review the clay before materials.")}}</small>
        </fieldset>
        <StudioAllowance v-if="catalog.local&&!blockout" v-model="callChoice" :suggested="suggestedCalls" :disabled="busy"/>
        </div>
      </div>
      </div>
      </div>
      <div class="confirm">
        <p v-if="error" class="error" role="alert">{{error}}</p>
        <small v-if="!validScope(scope)">{{tr('Add the dimension and its length, or choose a different scale.')}}</small>
        <small v-else>{{catalog.provider}} · {{catalog.model?.name}}{{catalog.effort?' · '+tr(effortLabel(catalog.effort)):''}}
          <br>{{tr("Receives your brief")}}{{frames.length?' '+tr("and")+' '+frames.length+' '+tr(frames.length===1?"preview":"previews"):''}}. <template v-if="blockout">{{tr("One model call.")}}</template><template v-else>{{tr("Includes source, checks and rendered previews.")}} {{tr("Up to")}} {{callLimit}} {{tr("model calls.")}}</template> {{tr("Provider charges may apply.")}} <span v-if="!blockout && catalog.provider==='Codex'">{{tr("Codex saves a local session per review stage.")}}</span></small>
        <button type="button" class="primary" :disabled="!ready || !validScope(scope)" @click="start">{{tr(starting?'Starting…':'Generate 3D')}} <span aria-hidden="true">→</span></button>
      </div>
    </div>

  </section>
</template>

<script setup lang="ts">
import {galleryCover, galleryTitle, recentGallery} from "../utils/gallery";
import type { Asset } from "../utils/projectSpace";
import AtelierField from "./AtelierField.vue";
import ReferenceTray from "./ReferenceTray.vue";
import type {ProjectSummary} from "../types";
import {defineAsyncComponent,ref,computed,watch,nextTick,onMounted,onBeforeUnmount} from "vue";
import {tr} from "../i18n";
import DesktopPicker from "./DesktopPicker.vue";
import {useDesktopModels} from "../utils/desktopModels";
import Icon from "./StudioIcon.vue";
import {referenceFrames,type ReferenceFrame} from "../utils/generationMedia";
import {buildRequest,activeBuild} from "../utils/buildSession";
import {readVideoMotion} from "../utils/observeVideo";
import {observeSlide, type PathSample} from "../../packages/simulation/videoMotion";
import {referenceMotion} from "../utils/referenceMotion";
import DesignQuestions from "./DesignQuestions.vue";
import {effortLabel} from "../utils/modelOptions";
import {designTitle,initialScope,prepareIntake,validScope} from "../utils/designScope";

import {recommendCalls} from "../../packages/project-runtime/studio-budget.mjs";
import StudioAllowance from "./StudioAllowance.vue";
import type { HomeDraft } from "../utils/homeDraft";
const props=defineProps<{projects?:ProjectSummary[];gallery?:Asset[];resume?:HomeDraft;theme?:"light"|"dark"}>();
const callChoice=ref<number|null>(props.resume?.callChoice??null);
const suggestedCalls=computed(()=>recommendCalls(scope.value,frames.value.length));
const callLimit=computed(()=>callChoice.value??suggestedCalls.value);
const blockout=ref(props.resume?.blockout??false),expanded=ref(false);
const review=ref(false),scope=ref({...(props.resume?.scope??initialScope())}),subjects=ref<string[]>(props.resume?.subjects.slice()??[]);
const sky=ref<InstanceType<typeof AtelierField>>();
function trackPointer(event:PointerEvent){
  if(event.pointerType==="mouse"&&!review.value&&!idea.value.trim()&&!frames.value.length)
    sky.value?.follow(event.clientX,event.clientY);
}
const heading=ref<HTMLElement>(),surface=ref<HTMLElement>();
const accepted=ref<string[]>([]),suggestions=ref<string[]>([]);

const recent=computed(()=> props.gallery ? recentGallery(props.gallery).map(a=>a.build).filter(p=>!!p.primaryGlbUrl).slice(0,3) : (props.projects||[]).filter(p=>!p.archived&&!!p.primaryGlbUrl)
  .sort((a,b)=>(b.updatedAtMs||0)-(a.updatedAtMs||0)).slice(0,3));
const loadProgress=ref(0),origin=ref<{x:number;y:number}>(),example=ref(false);
const SwitchStudio=defineAsyncComponent(()=>import("./SwitchStudio.vue"));
const switchOpen=ref(false);
const RangefinderDemo=defineAsyncComponent(()=>import("./RangefinderDemo.vue"));
const OpenStudioFile=defineAsyncComponent(()=>import("./OpenStudioFile.vue"));
const filesOpen=ref(false),localFile=ref<File>(),directionFile=ref<File>();
function openLocal(file?:File){localFile.value=file;filesOpen.value=true}
function closeLocal(){filesOpen.value=false;localFile.value=undefined}
const PerformanceDirector=defineAsyncComponent(()=>import("./PerformanceDirector.vue"));
const _urlParams=new URLSearchParams(location.search);
const directView=ref<"motion"|"human"|"structures">(_urlParams.has('human')?'human':(_urlParams.has('structure')||_urlParams.has('structures'))?'structures':'motion');
const direct=ref(_urlParams.get('motion')==='1'||_urlParams.has('structure')||_urlParams.has('structures')||_urlParams.has('human'));
function openDirect(view:"motion"|"human"|"structures"){directView.value=view;direct.value=true}
const PromptFilm=defineAsyncComponent(()=>import("./PromptFilm.vue"));
const film=ref(["localhost","127.0.0.1","[::1]"].includes(location.hostname)&&!!sessionStorage.getItem("bluedraft.film.latest"));
const emit=defineEmits<{added:[id:string];editorial:[id:string];stash:[value:HomeDraft|undefined];open:[id:string];import:[file?:File];library:[];guided:[];brain:[];system:[];"toggle-theme":[];watch:[id:string,runId:string]}>();
const catalog=useDesktopModels();
const picker=ref<InstanceType<typeof DesktopPicker>>();
const checking=computed(()=>catalog.state.pending===catalog.provider && !!catalog.provider);
const checkingSaved=computed(()=>checking.value&&!catalog.model&&!!catalog.state.choice?.id);
const canSignIn=computed(()=>catalog.hostBrowser&&!!catalog.state.choice&&catalog.provider!=="Gemini" && catalog.state.listings[catalog.provider]?.state==="signedOut");
const opened=ref("");
const idea=ref(props.resume?.idea??""),frames=ref<ReferenceFrame[]>(props.resume?.frames.slice()??[]),error=ref("");

const field=ref<HTMLTextAreaElement>(),files=ref<HTMLInputElement>();
// Virtual keyboards can shrink just the visual viewport. Keep the draft
// and the actions below it together without scrolling while the user types.
let revealTick=0;
function revealPrompt(){
  const view=window.visualViewport;
  const input=field.value;
  if(!input||!view||view.scale!==1||view.height>560||document.activeElement!==input)return;
  cancelAnimationFrame(revealTick);
  revealTick=requestAnimationFrame(()=>{
    if(review.value||document.activeElement!==input)return;
    const top=input.getBoundingClientRect().top-view.offsetTop;
    const room=Math.min(input.offsetHeight+148,view.height-24);
    if(top<8||top+room>view.height)
      surface.value?.scrollBy({top:top-Math.max(12,(view.height-room)*.55),behavior:"instant"});
  });
}
let submitted=false;
const resumed=ref(!!props.resume);
const undo=ref<{at:number;frame:ReferenceFrame;note:string;target:typeof scope.value.photoTarget;keep:string;ignore:string}>();
let expire=0;
function holdNotice(){window.clearTimeout(expire)}
function dismissNotice(){holdNotice();undo.value=undefined;resumed.value=false}
function expireNotice(){holdNotice();expire=window.setTimeout(dismissNotice,8500)}
function restoreRemoved(){
  const saved=undo.value;
  if(!saved||busy.value||frames.value.length>=4)return;
  origin.value=undefined;
  if(!frames.value.length)Object.assign(scope.value,{photoTarget:saved.target,keep:saved.keep,ignore:saved.ignore});
  frames.value.splice(saved.at,0,saved.frame);
  subjects.value.splice(saved.at,0,saved.note);
  dismissNotice();
  nextTick(()=>work.value?.querySelector<HTMLButtonElement>('[data-slot="'+saved.at+'"] .image')?.focus({preventScroll:true}));
}
function resetDraft(){
  dismissNotice();idea.value="";title.value=undefined;scope.value=initialScope();
  blockout.value=false;callChoice.value=null;frames.value=[];subjects.value=[];error.value="";
  emit("stash",undefined);
  field.value?.focus();
}
onMounted(()=>{
  window.visualViewport?.addEventListener("resize",revealPrompt);
  document.addEventListener("paste",paste);
  if(resumed.value)expireNotice();
});
onBeforeUnmount(()=>{
  handoff.stop();
  document.removeEventListener("paste",paste);
  holdNotice();
  const keep=!submitted&&!opened.value&&(idea.value.trim()||frames.value.length);
  emit("stash",keep?{idea:idea.value,title:title.value,blockout:blockout.value,callChoice:callChoice.value,
    frames:frames.value.slice(),subjects:subjects.value.slice(),scope:{...scope.value}}:undefined);
  window.visualViewport?.removeEventListener("resize",revealPrompt);
  cancelAnimationFrame(revealTick);
});
const dragging=ref(false),reading=ref(false),starting=ref(false);
const editingFrame=ref(false);
const busy=computed(()=>starting.value||reading.value||editingFrame.value);
const incompatible=computed(()=>!!frames.value.length&&catalog.model?.images===false);
const ready=computed(()=>!busy.value&&!catalog.invalidEffort&&!incompatible.value&&(!catalog.local||!!catalog.model)&&!!(idea.value.trim()||frames.value.length));
function connectOrChoose(){
  if(canSignIn.value)catalog.connect(catalog.provider);
  else picker.value?.open();
}
// Keep the editing point visually continuous when the suggestions give
// way to usage and scope. Let the attachment tray animate its own height.
const work=ref<HTMLFormElement>();
let flow:Animation|undefined;
watch([()=>!!idea.value.trim(),()=>!!catalog.model,()=>!!frames.value.length,()=>!!error.value],async()=>{
  const panel=work.value;
  if(review.value||!panel||!panel.offsetHeight||matchMedia("(prefers-reduced-motion: reduce)").matches)return;
  const old=panel.getBoundingClientRect().y;
  await nextTick();
  if(review.value||work.value!==panel)return;
  flow?.cancel();
  const dy=old-panel.getBoundingClientRect().y;
  if(Math.abs(dy)>1)flow=panel.parentElement!.animate([{transform:"translateY("+dy+"px)"},{transform:"none"}],
    {duration:455,easing:"cubic-bezier(.29,.18,.18,1)"});
},{flush:"pre"});
const samples=[
  {title:"Café corner",prompt:"A café corner with a round marble pedestal table, a green tea latte in a ceramic cup and a navy upholstered chair."},
  {title:"Travel clock",prompt:"A compact travel clock with a blue enamel case, two brass hands and a round ivory dial."},
  {title:"Potted plant",prompt:"A houseplant with broad glossy green leaves and slender stems in a pink terracotta planter."}
];
const prompt=computed(()=>idea.value.trim()||"Create a 3D design based on these references.");
const title=ref<string|undefined>(props.resume?.title);
const suggestedTitle=computed(()=>designTitle(idea.value)||tr("Photo study"));
function updateFrame(i:number,f:ReferenceFrame,note:string,main:boolean){
  if(!frames.value[i]||busy.value)return;
  dismissNotice();
  const copies=frames.value.slice(),labels=copies.map((_,k)=>subjects.value[k]??"");
  copies.splice(i,1);labels.splice(i,1);
  copies.splice(main?0:i,0,f);labels.splice(main?0:i,0,note.trim());
  frames.value=copies;subjects.value=labels;
}
function movePhoto(from:number,to:number){
  if(busy.value||from===to||!frames.value[from]||!frames.value[to])return;
  dismissNotice();
  const copies=frames.value.slice(),labels=copies.map((_,i)=>subjects.value[i]??"");
  copies.splice(to,0,copies.splice(from,1)[0]);
  labels.splice(to,0,labels.splice(from,1)[0]);
  frames.value=copies;subjects.value=labels;
}
function removePhoto(i:number){
  if(busy.value||!frames.value[i])return;
  resumed.value=false;error.value="";
  const {photoTarget:target,keep,ignore}=scope.value;
  undo.value={at:i,frame:frames.value[i],note:subjects.value[i]??"",target,keep,ignore};
  expireNotice();
  frames.value.splice(i,1);
  subjects.value.splice(i,1);
  if(frames.value.length===0){
    scope.value.photoTarget="unknown";scope.value.keep=scope.value.ignore="";
  }
}
let draft="",lookup=0,observed=false;
// Local extraction runs while the creator reviews the selected stills.
// One clip only. Mixing takes can manufacture a false change of speed.
const clip=computed(()=>{
  if(!catalog.hostBrowser)return null;
  const videos=new Set(frames.value.flatMap(f=>f.video?[f.video.file]:[]));
  return videos.size===1?[...videos][0]:null;
});
const followClip=ref(true),tracking=ref(false),motionPath=ref<PathSample[]|null>(null);
const clipSlides=computed(()=>!!observeSlide(motionPath.value));
const canFollow=computed(()=>catalog.local&&!!clip.value&&scope.value.motion!=="fixed"&&scope.value.photoTarget!=="style");
let pendingMotion:Promise<void>|undefined;
watch([clip,followClip,canFollow],([file,follow,enabled],_,onCleanup)=>{
  const controller=new AbortController();
  onCleanup(()=>controller.abort());
  motionPath.value=null;tracking.value=false;
  pendingMotion=undefined;
  if(!file||!follow||!enabled)return;
  tracking.value=true;
  pendingMotion=readVideoMotion(file,controller.signal).then(result=>{
    if(controller.signal.aborted)return;
    motionPath.value=result;tracking.value=false;
  });
},{immediate:true});
watch(followClip,()=>{draft="";observed=false});
watch([idea,frames],()=>{draft="";opened.value="";accepted.value=[];suggestions.value=[];lookup++},{deep:true});
watch([scope,subjects,accepted,title],()=>{draft=""},{deep:true});
const handoff=referenceMotion();
function back(){
  const land=handoff.prepare(surface.value);
  review.value=false;
  lookup++;
  nextTick(()=>{surface.value?.scrollTo(0,0);land?.();field.value?.focus({preventScroll:true})});
}
async function nextStep(){
  if(!ready.value)return;
  if(!catalog.local)return start();
  const land=handoff.prepare(surface.value);
  flow?.cancel();dismissNotice();
  expanded.value=false;
  review.value=true;
  const n=++lookup;
  await nextTick();
  surface.value?.scrollTo(0,0);
  heading.value?.focus({preventScroll:true});
  land?.();
  try{
    const res=await fetch("/api/brain/brief",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({query:prompt.value,scope:"live",discover:false,photoCheck:false,taxonomy:["designs"],
        objective:frames.value.length?"family_relative":"original_design"})});
    if(!res.ok)return;
    const data=await res.json();
    if(n!==lookup||!review.value||starting.value)return;
    const notes:string[]=[];
    for(const [label,rows] of [["Preference",data.assumedDefaults],["Technique",data.reusablePatterns],["Watch for",data.riskAlerts]] as const){
      if(!Array.isArray(rows))continue;
      for(const p of rows.slice(0,3)){
        if(label==="Preference"&&!["confirmed_by_user","verified"].includes(p?.confidence))continue;
        if(typeof p?.summary!=="string" || !p.summary.trim() || p.summary.length>665)continue;
        notes.push(tr(label)+" — "+p.summary.trim());
      }
    }
    suggestions.value=[...new Set(notes)];
    if(accepted.value.some(text=>!suggestions.value.includes(text)))
      accepted.value=accepted.value.filter(text=>suggestions.value.includes(text));
  }catch{ /* Optional local suggestions must not block an offline brief. */ }
}
function leave(event:DragEvent){
  if(!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node|null))dragging.value=false;
}
function drop(ev:DragEvent){

  dragging.value=false;
  const files=ev.dataTransfer?.files;
  if(!files || busy.value)return;
  if(files.length===1 && /\.bdproject$/i.test(files[0].name))emit("import",files[0]);
  else if(files.length===1 && catalog.hostBrowser && /\.(fbx|glb|toml)$/i.test(files[0].name))openLocal(files[0]);
  else add(files,{x:ev.clientX,y:ev.clientY});
}
function paste(ev:ClipboardEvent){
  if(ev.defaultPrevented||!ev.clipboardData?.files.length||review.value||busy.value||example.value||
    document.querySelector("dialog[open]")||!surface.value?.offsetWidth)return;
  if(ev.target!==field.value&&ev.target!==document.body&&
    (!(ev.target instanceof Element)||!surface.value.contains(ev.target)||ev.target.closest('input,textarea,[contenteditable]')))return;
  ev.preventDefault();
  add(ev.clipboardData.files);
}
function picked(){if(files.value?.files){add(files.value.files);files.value.value=""}}
async function add(input:FileList,from?:{x:number;y:number}){
  if(review.value||busy.value||!input.length)return;
  origin.value=from;loadProgress.value=0;reading.value=true;
  error.value="";
  try{
    const more=await referenceFrames(Array.from(input),4-frames.value.length,(n,max)=>loadProgress.value=n/max);
    if([...frames.value,...more].reduce((n,f)=>n+f.dataUrl.length,0)>16*1024*1024)throw Error(tr("Use smaller reference images."));
    dismissNotice();frames.value.push(...more);
    await nextTick();
    if(!matchMedia("(pointer:coarse)").matches)field.value?.focus({preventScroll:true});
  }catch(e){error.value=String(e)}
  finally{reading.value=false}
}
async function start(){
  const chosen=catalog.model;
  if(!ready.value||(!catalog.local&&opened.value))return;
  if(!validScope(scope.value)){await nextStep();return}
  dismissNotice();starting.value=true;
  error.value="";
  try{
    if(!draft){
      const name=title.value?.trim()||suggestedTitle.value;
      const answers=prepareIntake({idea:prompt.value,memory:accepted.value.filter(text=>suggestions.value.includes(text))},scope.value,!!frames.value.length);
      if(canFollow.value&&followClip.value)await pendingMotion;
      const path=canFollow.value&&followClip.value?motionPath.value:null;
      const res=await fetch("/api/projects/create",{method:"POST",headers:{"Content-Type":"application/json",...(path?{"X-Bluedraft-Build":"1"}:{})},
        body:JSON.stringify({name,workspace:"live",taxonomy:["designs"],description:answers.brief,...(path?{motionPath:path}:{}),
          designScope:answers.designScope,intake:answers.intake,discover:false,photoCheck:false,
          objective:frames.value.length?"family_relative":"original_design",
          refs:frames.value.map(({dataUrl,refId,role,view,group,region,clipId,video,sourceSize},i)=>({
            name:"view-"+(i+1)+"."+(dataUrl.split(";")[0]?.split("/")[1]||"jpg"),dataUrl,refId,role,view:view||"unknown",group,region,
            clipId,time:video?.time,sourceSize,subject:subjects.value[i]?.trim()||""}))})});
      const data=await res.json();
      if(!res.ok)throw Error(data.error);
      draft=data.project.id;
      observed=!!data.motionObserved;
    }
    if(!catalog.local){opened.value=draft;starting.value=false;return}
    if(!chosen)throw Error(tr("Select a model."));
    const info=await buildRequest(draft);
    if(info.refs.length!==frames.value.length)throw Error(tr("Reference count changed. Check the project before generating."));
    const run=activeBuild(info.run)?info.run:(await buildRequest(draft,{action:"start",mode:"agent",agent:chosen.provider,token:info.token,
      ...(observed&&!blockout.value&&followClip.value?{useReferenceMotion:true}:{}),
      workflow:blockout.value?"blockout":"studio",callLimit:blockout.value?undefined:callLimit.value,revision:info.revision,share:true,consent:true,model:chosen.id,effort:catalog.effort||undefined})).run;
    if(!run)throw Error(tr("Could not open this build. Reopen it from Projects."));
    submitted=true;emit("stash",undefined);
    emit("watch",run.id,run.runId);
  }catch(e){error.value=String(e);starting.value=false}
}
</script>

<style scoped>
.follow-clip{display:flex;gap:10px;align-items:flex-start;border-radius:14px;padding:11px 13px;background:var(--cyan-soft);color:var(--text-main);font-size:13px;margin-block:4px}
.follow-clip input{margin:2px 0;accent-color:var(--cyan);width:16px;height:16px;flex:none}
.follow-clip small{font-size:12px;line-height:1.45;display:block;margin-top:3px;color:var(--text-muted)}

.welcome .composer .recover{display:flex;align-items:center;gap:2px;margin:1px 0 6px;overflow:hidden;min-height:0;max-height:50px;white-space:nowrap;color:var(--text-main);background:var(--cyan-soft);border-radius:14px;padding:0 3px 0 12px;font-size:13px}
.welcome .composer .recover span{margin-right:auto}
.welcome .composer .recover button{background:none;color:var(--cyan);border:none;min-height:44px;font-size:13px;font-weight:650;border-radius:14px;padding:0 8px;cursor:pointer}
.welcome .composer .recover button:last-child{color:var(--text-muted);min-width:42px;display:grid;place-items:center}
.welcome .composer .recover button:hover{background:var(--ring)}
@media(prefers-reduced-motion:no-preference){
  .welcome .composer .recover-enter-active,.welcome .composer .recover-leave-active{transition:opacity .18s,max-height .29s cubic-bezier(.18,.79,.2,1),margin .26s}
  .welcome .composer .recover-enter-from,.welcome .composer .recover-leave-to{opacity:0;max-height:0;margin:0}
}
.workflow{min-width:0;border:0;border-bottom:1px solid var(--line);padding:0 0 15px;margin:0 0 14px}
.workflow legend,.memory legend{font-size:14px;font-weight:650;padding:0;margin-bottom:8px}
.workflow div{display:flex;background:var(--bg-root);border:1px solid var(--line);border-radius:11px;padding:3px}
.workflow button{flex:1;min-height:40px;background:transparent;color:inherit;border:none;border-radius:8px;justify-content:center;cursor:pointer;font-weight:600}
.workflow button[aria-pressed=true]{background:var(--bg-panel);color:var(--cyan);box-shadow:0 1px 5px #16365b26}
.workflow small,.memory small{display:block;margin-top:8px;color:var(--text-muted);line-height:1.45}
.memory label{overflow-wrap:anywhere}
.quick-create:has(.review-layout){display:flex;flex-direction:column;overflow:hidden}
nav{flex:none}
nav strong{margin-right:auto}
nav .file-open{min-height:44px;justify-content:center}
@media(max-width:530px){nav .file-open span{display:none}nav .file-open{min-width:44px}}
.review-layout{display:flex;flex:1;min-height:0;overflow:hidden;flex-direction:column;padding-bottom:10px}
.answers{overflow:auto;min-height:0;overscroll-behavior:contain;scroll-padding:18px 0;flex:1}
.questions{max-width:656px;margin:2vh auto 20px;padding:0 18px}
.brief-review .back{color:var(--cyan);background:transparent;border:none;padding:0;min-height:36px}
.brief-review h1{text-align:left;outline:none;font-size:clamp(24px,3.5vw,31px);margin:12px 0}
.idea{font-size:14px;line-height:1.45;margin:0 0 18px;color:var(--text-muted);overflow-wrap:anywhere}
.sheet :deep(:is(input,select,summary,button)){scroll-margin-block:12px}
.project-name{display:flex;align-items:center;gap:14px;min-width:0;padding-bottom:14px;border-bottom:1px solid var(--line);font-size:13px;font-weight:600}
.project-name input{flex:1;min-width:0;min-height:41px;border:1px solid var(--line);background:var(--bg);color:inherit;border-radius:9px;padding:8px 12px;font:inherit;font-weight:400}
.sheet,.confirm{border:1px solid var(--line);background:var(--bg-panel);border-radius:16px;padding:18px;box-shadow:0 9px 28px -15px #101c3524}
.confirm{align-self:center;width:min(620px,100% - 24px);max-height:40%;overflow:auto;box-sizing:border-box;display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:10px;padding:12px 14px;z-index:1}
.confirm small{flex:1 1 240px;font-size:12px;line-height:1.45;color:var(--text-muted)}
.confirm .error{width:100%;margin:0}
.confirm .primary{flex-shrink:0}
.labels,.memory{border:0;border-top:1px solid var(--line);padding:10px 0 0;margin:8px 0 0;font-size:13px}
.labels summary{color:var(--cyan);cursor:pointer;line-height:32px}
.labels label,.memory label{display:flex;align-items:center;gap:10px;margin-top:8px}
.labels input{min-height:42px;min-width:0;flex:1;padding:6px 10px}
.labels img{width:48px;height:48px;border-radius:8px;object-fit:cover}
.memory input{width:16px;height:16px;margin:0;flex:none}
@media(max-width:550px){.questions{padding:0 12px;margin-top:0}.sheet{padding:12px}.confirm .primary{width:100%}.confirm{padding:9px 11px;margin-top:4px}.confirm small{line-height:1.32}}

.quick-create{flex:1;min-height:0;overflow:auto;--line:color-mix(in srgb,var(--text-muted) 28%,transparent);--grid:color-mix(in srgb,var(--text-muted) 10%,transparent);background:linear-gradient(transparent 30%,var(--bg-root) 96%),linear-gradient(var(--grid) 1px,transparent 1px) center/28px 28px,linear-gradient(90deg,var(--grid) 1px,transparent 1px) center/28px 28px,var(--bg-root);color:var(--text-main)}
nav,nav strong,.actions,.options,button,.frames,.cards strong{display:flex;align-items:center;gap:8px}
button{background:var(--bg-panel);color:inherit;min-height:44px;padding:0 14px;border:1px solid var(--line);border-radius:11px;justify-content:center;font:500 13px var(--font-sans);cursor:pointer}
button:disabled{opacity:.55;cursor:default}
button:not(:disabled):hover,form:focus-within,form.dragging{border-color:var(--cyan)}
nav{justify-content:space-between;padding:14px 24px;font-size:14px}
.composer{max-width:782px;margin:clamp(18px,7vh,85px) auto 36px;padding:0 24px}
h1{text-align:center;font-size:clamp(28px,4vw,38px);line-height:1.13;letter-spacing:-.052em;margin:0 0 28px;font-weight:680}
form{background:var(--bg-panel);border-radius:21px;border:1px solid var(--line);padding:16px;box-shadow:0 14px 44px -15px #101c3524,0 2px 6px #07173d0c;transition:border-color .2s}
textarea{display:block;resize:vertical;min-height:105px;width:100%;padding:6px;outline:0;border:0;box-shadow:none;background:transparent;color:inherit;font:400 17px/1.55 var(--font-sans);margin:0 0 8px}
textarea::placeholder{color:var(--text-muted)}
.actions{flex-wrap:wrap}
.actions>.primary{max-width:100%}
.primary{min-height:48px;background:#1854df;color:white;margin-left:auto;font-weight:600;padding:0 18px;border-color:transparent}
.primary:not(:disabled):hover{background:#1344c9}
.primary span{font-size:19px}
.frames{flex-wrap:wrap;padding:4px 0 8px;gap:14px}
figure{position:relative;margin:0}
figure img{display:block;object-fit:contain;background:var(--bg-root);width:72px;height:72px;border-radius:10px}
figure button{position:absolute;right:-7px;top:-7px;background:#152133;color:white;width:24px;min-height:24px;border-radius:50%;font-size:18px;padding:0}
.notice,.hint,.error{font:400 12.5px/1.5 var(--font-sans);color:var(--text-muted);text-align:center;margin:13px auto}
.error{color:var(--red)}
.options{color:var(--text-muted);justify-content:space-between;font-size:13px;flex-wrap:wrap}
.options button{background:transparent;border:0;padding:0;gap:2px}
.options button:hover{color:var(--text-main)}
h2{font-size:14px;font-weight:600;margin:27px 0 12px}
.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}
.cards button{overflow:hidden;display:block;padding:0;min-width:0;text-align:left;border-radius:14px}
.cards svg{display:block;width:100%;background:#edf2ff;color:#345282}
.cards button:nth-child(2) svg{background:#fbf2e4;color:#845823}
.cards button:nth-child(3) svg{background:#e1f1e9;color:#2c6758}
.cards strong{justify-content:space-between;padding:13px 14px;font-size:14px;font-weight:600}
.cards strong span{color:var(--text-muted)}
.hint{margin-top:25px}
@media(max-width:750px){
 nav{padding:10px 15px}.composer{padding:0 14px;margin-top:22px}form{padding:11px}.actions{display:grid;grid-template-columns:1fr 1fr}
 .actions>button{min-width:0;width:100%;min-height:44px;font-size:12px;padding-inline:6px}
 .actions :deep(.model-controls){grid-row:1}
 figure button::after{content:'';position:absolute;inset:-10px}
 .actions .primary{min-height:44px}.frames{gap:9px}figure img{width:56px;height:56px}
 .cards{gap:6px}.cards strong{font-size:12px;padding:10px 5px;justify-content:center}.cards strong span{display:none}
 .options{font-size:12px;gap:10px}.options button{flex-shrink:0;min-height:44px}textarea{font-size:16px}
}
.welcome{isolation:isolate;position:relative;display:flex;flex-direction:column;align-items:stretch;background:var(--bg-root);overscroll-behavior:contain;--panel:color-mix(in srgb,var(--bg-panel) 89%,transparent);--ring:color-mix(in srgb,var(--text-main) 11%,transparent)}
.welcome :deep(.field){position:fixed;z-index:-1;transition:filter .75s,opacity .75s,transform 1.1s cubic-bezier(.19,.73,.28,1)}
.welcome:focus-within :deep(.field){transform:scale(1.025)}
.welcome.composing :deep(.field){filter:saturate(.86);opacity:.75}
.welcome.dragging :deep(.field){transform:scale(1.1);filter:saturate(1.2)}
.welcome nav{padding:clamp(16px,2vw,34px) clamp(18px,3.5vw,64px);gap:10px}
.welcome nav .switch{margin-right:auto}
.welcome nav strong{font-size:20px;letter-spacing:-.052em;gap:10px}
.welcome nav strong img{width:35px;height:35px;box-shadow:0 4px 8px #132e5b25;border-radius:11px}
.welcome nav button{min-height:42px;color:var(--text-main);background:transparent;border:1px solid transparent;font-weight:550;border-radius:14px;transition:background .2s}
.welcome nav .project-open,.welcome nav button:enabled:hover{background:color-mix(in srgb,var(--bg-panel) 65%,transparent);border-color:var(--ring);box-shadow:0 2px 5px #0b2f7010}
.count{font-size:11px;line-height:1.85;background:var(--cyan-soft);color:var(--cyan);padding:0 7px;border-radius:30px}
.welcome .composer{width:min(100%,838px);max-width:none;padding:0 22px;margin:0 auto;flex:1;box-sizing:border-box;display:flex;flex-direction:column;justify-content:center;padding-block:clamp(25px,5vh,90px) clamp(105px,21vh,295px);transition:padding .48s cubic-bezier(.29,.18,.18,1)}
.welcome.composing .composer{padding-bottom:clamp(72px,14vh,240px)}
.composer h1{font-size:clamp(36px,4.38vw,71px);font-weight:610;letter-spacing:-.068em;line-height:1.09;margin:0 auto clamp(30px,4.7vh,59px);text-wrap:balance;color:var(--text-main)}
.composer form{position:relative;border-radius:29px;padding:18px;background:var(--panel);border:1px solid var(--ring);box-shadow:0 0 0 5px #ffffff3d,inset 0 1px 0 #fff4,0 21px 70px -18px #124dae33,0 2px 6px #1639630b;backdrop-filter:blur(22px);transition:box-shadow .3s,border-color .3s,transform .3s}
.composer form:focus-within,.composer form.dragging{border-color:#507bff80;box-shadow:0 0 0 5px #789cff26,0 25px 78px -20px #154ab43d,0 3px 8px #0f255e0a}
.composer form.dragging{transform:scale(1.013)}
.composer form textarea{resize:none;min-height:104px;padding:6px 9px;font-size:18px;background:transparent;color:var(--text-main);border:0;outline:none;box-shadow:none}
.composer textarea::placeholder{color:color-mix(in srgb,var(--text-muted) 85%,var(--bg-panel))}
.composer .actions{gap:10px}
.composer .actions :deep(.model-controls.first){margin-left:auto;flex:0 1 auto}
.composer .actions :deep(.model-controls.first .model-trigger){border-color:#174de1;background:linear-gradient(#416fff,#194ae2);color:white;padding:0 15px;box-shadow:inset 0 1px 1px #ffffff55,0 4px 12px -3px #1d49e36e}
.composer .actions :deep(.model-controls.first .model-trigger svg){color:white}
.composer .actions :deep(.model-controls.first .letter){font-size:18px;background:transparent;color:white;width:18px}
.composer .actions :deep(.model-controls.first .model-trigger:hover:enabled){background:linear-gradient(#416dff,#123cc9)}
.composer .actions :deep(.model-controls.first .model-trigger strong){font-weight:600}
:global(:root[data-theme="dark"] .quick-create.welcome .composer form){box-shadow:0 0 0 4px #b4d5ff0c,0 18px 48px -20px #041333aa,inset 0 1px 0 #ffffff12;border-color:#ffffff30}
:global(:root[data-theme="dark"] .quick-create.welcome .composer form:focus-within),
:global(:root[data-theme="dark"] .quick-create.welcome .composer form.dragging){box-shadow:0 0 0 4px #7bacff24,0 18px 50px -20px #0006;border-color:#6890f6}
.composer .actions button,.composer .actions :deep(.model-controls button){border:1px solid var(--ring);background:color-mix(in srgb,var(--bg-root) 74%,transparent);min-height:50px;border-radius:15px;transition:transform .23s,background .23s,border-color .23s,box-shadow .23s}
.composer .actions button{font-weight:550}
.composer .actions button:enabled:hover,.composer .actions :deep(.model-controls button:enabled:hover){border-color:#4567ef66;transform:translateY(-1px)}
.composer .actions button:enabled:active{transform:scale(.975)}
.composer .actions .primary{color:white;border:1px solid #0d45e3;background:linear-gradient(#426fff,#164ee4);box-shadow:inset 0 1px 1px #ffffff5e,0 4px 12px -3px #1d49e38c;padding-inline:21px}
.composer .actions .primary:enabled:hover{background:linear-gradient(#416dff,#123cc9);box-shadow:0 4px 18px -2px #1d49e388}
.suggestions{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:7px;margin-top:25px}
.suggestions button{background:transparent;min-height:40px;border-radius:25px;border-color:transparent;color:var(--text-muted);font-weight:510;transition:color .22s,background .22s}
.suggestions button:hover{color:var(--text-main);background:var(--panel);border-color:var(--ring)}
@keyframes next-action{from{opacity:0;transform:translateY(7px)}}
.composer .notice,.composer .options{animation:next-action .32s .095s backwards;font-size:12px;text-align:left;line-height:1.55;color:var(--text-muted);padding-inline:7px;max-width:100%}
.composer .options .direct-summary{max-width:calc(100% - 148px)}
.composer .options button{background:var(--panel);padding:0 17px;border-radius:14px;border:1px solid var(--ring);min-height:42px;color:var(--cyan);font-weight:640}
.welcome .first-look{display:flex;align-items:center;gap:14px;margin:23px auto 0;padding:10px 18px 10px 11px;max-width:100%;height:auto;border-radius:20px;border:1px solid var(--ring);background:var(--panel);box-shadow:0 8px 28px #12398210;text-align:left;backdrop-filter:blur(14px)}
.first-look span:nth-child(2){min-width:0;white-space:normal}
.first-look strong,.first-look small{display:block;line-height:1.4}
.first-look small{font-size:12px;color:var(--text-muted);font-weight:450;margin-top:2px}
.glass-lens{width:48px;height:48px;flex-shrink:0;border-radius:13px;display:grid;place-items:center;background:linear-gradient(145deg,#182743,#547aca);box-shadow:inset 0 2px 1px #ffffff50}
.glass-lens i{border-radius:50%;width:32px;height:32px;box-shadow:0 3px 6px #051a40aa,inset 0 0 0 2px #eff6ffb0,inset 0 0 0 5px #102142;background:radial-gradient(circle at 40% 31%,white,transparent 10%),radial-gradient(circle,#0a1330 16%,#6ab6e3 30%,#143078 44%,#030a1b 54%);transition:transform .3s}
@media(prefers-reduced-motion:no-preference){.first-look:hover i{transform:scale(1.15) rotate(25deg)}}
.recent{display:flex;gap:8px;justify-content:center;align-items:center;margin-top:21px}
.recent>span{font:500 12px var(--font-sans);color:var(--text-muted);margin:0 6px}
:global(:root[data-theme="dark"] .quick-create.welcome .recent > span){background:rgba(11,16,30,.82);color:#e2e8f0;border:1px solid rgba(148,163,184,.30);padding:4px 10px;border-radius:999px;backdrop-filter:blur(8px)}
.recent button{min-width:0;max-width:29%;border:1px solid var(--ring);background:var(--panel);padding:6px 9px;min-height:48px}
.recent button span{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.recent button img{height:35px;width:46px;object-fit:cover;border-radius:7px}
.drop-cue{position:absolute;inset:7px;z-index:1;border:2px dashed #578dfb;background:var(--panel);color:var(--cyan);border-radius:22px;font-size:18px;display:flex;gap:14px;align-items:center;justify-content:center;pointer-events:none;animation:cue .22s ease-out}
@keyframes cue{from{opacity:.2;transform:scale(.95)}}
@media(max-width:835px){
 .composer .actions{display:grid;grid-template-columns:auto 1fr}.composer .actions :deep(.model-controls){grid-column:1/-1;grid-row:1;width:100%;max-width:none}
 .composer .actions .primary{width:auto;padding-inline:12px}
 .composer .actions :deep(.model-controls.first){grid-column:2;grid-row:1;margin-left:0}
 .composer .actions :deep(.model-controls.first .model-trigger){padding:0 9px;justify-content:center}
 .composer .actions :deep(.model-controls.first .model-trigger svg){display:none}
 .composer .actions button{min-width:0}
 .welcome nav .guided span,.welcome nav .brain-open span{display:none}.welcome nav .guided,.welcome nav .brain-open,.welcome nav .theme-open,.welcome nav .system-open{padding:0;width:39px}
 .recent>span{display:none}
 .recent button{max-width:48%}.recent button:nth-of-type(n+3){display:none}
}
@media(max-width:560px){
 .welcome nav{gap:4px;padding:12px 10px}
 .welcome nav strong{font-size:16px;gap:6px}.welcome nav strong img{width:28px;height:28px}
 .welcome nav .guided,.welcome nav .brain-open,.welcome nav .theme-open,.welcome nav .system-open,.welcome nav .file-open{padding:0;min-width:0;width:34px;min-height:40px}.welcome nav .file-open span{display:none}
 .welcome nav .project-open{padding:0 10px;gap:5px;min-height:40px;font-size:13px}
 .welcome .composer{padding:30px 15px 21vh} .welcome nav button{min-height:40px}
 .composer form{border-radius:23px;padding:12px}
 .composer form textarea{font-size:16px;min-height:107px;padding:8px}
 .composer h1{font-size:clamp(28px,8.45vw,39px);margin-bottom:29px}
 .composer .actions button,.composer .actions :deep(.model-controls button){min-height:46px;border-radius:13px;gap:5px}
 .composer .actions .primary{width:100%;padding-inline:8px}
 .composer .actions{grid-template-columns:minmax(0,.9fr) minmax(0,1fr);gap:8px}
 .suggestions.intro{display:flex;gap:3px}
 .suggestions.intro button{font-size:12px;padding-inline:6px}
 .suggestions{margin-top:18px;display:grid;grid-template-columns:1fr 1fr;gap:0}
 .suggestions button{font-size:12.5px;min-height:41px;color:var(--text-main)}
 .composer .options .direct-summary{max-width:none}
 .composer .options{gap:10px;display:grid;grid-template-columns:1fr auto;align-items:center}
 .composer .options button{padding-inline:9px;min-height:44px;font-size:12px}
 .composer .options .direct-summary{font-size:12px;line-height:1.38;text-wrap:pretty}
 .welcome.composing .composer{padding-block:clamp(16px,3.5vh,35px) clamp(32px,9vh,80px)}
 .welcome.composing h1{font-size:clamp(24px,7vw,34px);margin-bottom:21px}
 .welcome.composing form textarea{min-height:87px}
 .welcome.composing .composer .notice{margin-block:12px 10px;font-size:12px;line-height:1.48}
 .welcome.composing:has(.tray figure) .composer .actions>button:first-child{background:transparent;border-color:transparent}
 .welcome.composing:has(.tray figure) .composer .actions>button:first-child:enabled:hover{background:var(--cyan-soft)}
 .recent{margin-top:14px}
 .recent button{padding:5px;gap:5px;font-size:12px}.recent button img{width:33px;height:32px}
 .recent button :deep(svg:last-child){display:none}
}
@media(max-height:620px){
 .welcome .composer{padding-block:14px 38px}
 .welcome nav{padding-block:5px}
 .composer h1{font-size:30px;margin-bottom:15px}
 .composer form textarea{min-height:60px;height:65px}
 .composer form:focus-within:has(.filmstrip) textarea{scroll-margin-block:95px}
 .welcome.composing .composer{padding-bottom:28px}
 .suggestions{margin-top:6px}
}
@media(max-width:560px){.welcome.composing .composer{padding-bottom:46px}}
.welcome.composing :deep(.field svg){mask-image:radial-gradient(ellipse 54% 62% at 50% 51%,transparent 44%,#0002 62%,#000 96%)}
.welcome.composing :deep(.field .mist){opacity:.8}
@media(max-aspect-ratio:1/1){
 .welcome.composing :deep(.field svg){mask-image:radial-gradient(ellipse 58% 68% at 50% 34%,transparent 43%,#0004 59%,#000 95%)}
}
.welcome.composing .composer :is(.options,.notice){color:color-mix(in srgb,var(--text-main) 42%,var(--text-muted))}
.welcome .composer .notice{font-size:12.5px}
@media(max-height:600px){.welcome.composing .composer{justify-content:flex-start}.composer form textarea{scroll-margin-block:82px}}
@media(max-width:440px){.welcome nav{padding-inline:8px;gap:3px}.welcome nav strong{font-size:15px;gap:5px}.welcome nav strong img{width:26px;height:26px}.welcome nav .guided,.welcome nav .brain-open,.welcome nav .theme-open,.welcome nav .system-open,.welcome nav .file-open{min-width:0;width:32px;min-height:38px}.welcome nav .project-open{padding-inline:9px;font-size:12.5px;min-height:38px}.welcome nav .project-open .count{display:none}}
@media(max-width:375px){.welcome nav{padding-inline:6px;gap:2px}.welcome nav strong{font-size:14px;gap:4px}.welcome nav strong img{width:24px;height:24px}.welcome nav .guided,.welcome nav .brain-open,.welcome nav .theme-open,.welcome nav .system-open,.welcome nav .file-open{min-width:0;width:30px;min-height:36px}.welcome nav .project-open{padding-inline:7px;font-size:12px;min-height:36px}
 .composer .actions :deep(.model-controls.first .letter){display:none}.composer .actions button{font-size:11px}.composer .actions :deep(.model-controls.first strong){font-size:12px}}
@media(prefers-reduced-motion:reduce){.welcome *,.welcome :deep(.field){transition:none;animation:none}}
/* Keep the paper and the reference images in view as the composer opens. */
.welcome.reviewing :deep(.field){opacity:.6;transform:scale(1.035)}
.reviewing nav{padding-block:clamp(10px,1.8vh,23px)}
.review-layout{--size:min(1040px,100% - 48px);padding-bottom:max(12px,env(safe-area-inset-bottom))}
.answers{display:flex;flex-direction:column}
.review-layout .questions{padding:0;max-width:none;width:var(--size);margin:auto}
.brief-toolbar{display:flex;margin-bottom:8px}
.brief-review .back,.brief-review .disclose{display:inline-flex;gap:8px;min-height:36px;font-size:13px;color:var(--cyan);background:none;border:none;padding:0}
.brief-review .back:hover,.brief-review .disclose:hover{text-decoration:underline}
.brief-review .sheet{padding:0;display:grid;grid-template-columns:38% minmax(0,1fr);border-radius:27px;border-color:var(--ring);
 box-shadow:0 32px 90px -40px #1c33623d,0 3px 15px #18325409,inset 0 1px #ffffff22;isolation:isolate;background:var(--panel)}
.brief-main,.brief-choices{min-width:0;padding:clamp(20px,2.25vw,36px)}
.brief-main{background:linear-gradient(145deg,color-mix(in srgb,var(--cyan-soft) 76%,transparent),transparent);border-radius:27px 0 0 27px;border-right:1px solid var(--ring)}
.brief-review h1{margin:0 0 14px;font-size:clamp(26px,2.7vw,40px);font-weight:640;letter-spacing:-.058em}
.brief-review .idea{font-size:15px;line-height:1.48;margin:0 0 20px;color:var(--text-muted)}
.brief-review .idea.folded{-webkit-line-clamp:4;-webkit-box-orient:vertical;display:-webkit-box;overflow:hidden}
.brief-review .idea:has(+.disclose){margin-bottom:1px}
.brief-review .disclose{display:flex;margin-bottom:14px}
.brief-review .project-name{display:grid;gap:8px;border:none;padding:0;margin:0 0 23px}
.brief-review .project-name input{font-weight:500;font-size:15px;background:var(--bg-panel);border-color:var(--ring)}
.brief-review .workflow{margin-bottom:6px}
.brief-review .workflow div{background:var(--cyan-soft);border-color:transparent}
.brief-review .workflow small{min-height:3em;color:var(--text-muted)}
.brief-review .workflow button,.brief-choices :deep(.segments button){transition:background-color .24s,color .22s,box-shadow .25s}
.brief-choices :deep(.photo-strip){margin-bottom:4px;gap:8px}
.brief-choices :deep(.photo-strip img){height:66px;width:54px;object-fit:cover;border-radius:9px;box-shadow:0 3px 6px #06152916}
.brief-choices :deep(.photo-strip small){margin-left:7px}
.brief-choices :deep(.question legend){font-weight:620;letter-spacing:-.025em;font-size:17px}
.brief-choices :deep(.segments){background:color-mix(in srgb,var(--text-main) 4%,var(--bg-panel));border:0;padding:4px}
.brief-choices :deep(.segments button){border-color:transparent;min-height:42px}
.brief-choices :deep(.segments button[aria-pressed=true]){box-shadow:0 2px 5px #12346a18,0 0 0 1px var(--ring);background:var(--bg-panel)}
.brief-choices :deep(.scope-questions){gap:16px}
.brief-choices :deep(.choices){display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 14px}
.brief-choices :deep(.choices .scope-select){display:grid;grid-template-columns:minmax(0,1fr);gap:6px}
.brief-choices :deep(.choices > :not(.scope-select)){grid-column:1/-1}
.brief-choices :deep(.choices .text-input){border-radius:10px;border-color:var(--ring);background-color:var(--bg-panel)}
.brief-choices :deep(.extra summary),.labels summary,.notes summary{display:list-item;font-size:13px;line-height:20px;color:var(--cyan);padding:9px 0;cursor:pointer}
.notes{border-top:1px solid var(--ring)}
.notes summary span{float:right;color:var(--text-muted);font-variant-numeric:tabular-nums}
.notes .memory{margin:0;padding:4px;border:0}
.notes label{line-height:1.5;align-items:start}
.notes input{margin-top:2px}
.review-layout .confirm{width:var(--size);margin:14px auto 0;padding:14px 18px 14px 23px;border:1px solid var(--ring);border-radius:20px;background:var(--bg-panel);gap:24px;flex-shrink:0}
.review-layout .confirm small{line-height:1.5;font-size:13px}
.review-layout .confirm small::first-line{color:var(--text-main);font-weight:630}
.review-layout .confirm button{min-height:52px;min-width:182px;justify-content:center;border-radius:14px;font-size:15px;
 background:linear-gradient(#416fff,#1749e5);border:1px solid #325ff1;box-shadow:inset 0 1px 0 #ffffff50,0 6px 16px -5px #1046ee85}
.review-layout .confirm button:hover:enabled{background:linear-gradient(#3765fe,#0b39d2)}
.review-layout .confirm button:active:enabled{transform:scale(.975)}
@media(min-width:881px) and (max-height:820px){
 .brief-main,.brief-choices{padding:20px 25px}
 .brief-review .brief-toolbar{margin-bottom:2px}
 .brief-choices :deep(.scope-questions){gap:10px}
 .brief-choices :deep(.choices){gap:8px 12px}
 .review-layout .confirm{margin-top:9px;padding-block:9px}
}
@media(max-width:880px){
 .brief-review .sheet{display:block;border-radius:21px}
 .brief-main{border-radius:21px 21px 0 0;border-right:none;border-bottom:1px solid var(--ring)}
 .review-layout{--size:min(646px,100% - 30px)}
 .brief-review .project-name{display:flex;margin:10px 0 16px}
 .brief-review .project-name input{min-width:0;font-size:16px}
 .brief-review .idea{font-size:14px;margin-bottom:10px}
 .brief-review .idea.folded{-webkit-line-clamp:2}
 .brief-review .disclose{margin-bottom:0}
 .brief-review .workflow{padding-bottom:9px;margin-bottom:0}
 .brief-review .workflow small{min-height:0}
 .brief-choices :deep(.choices .text-input){font-size:16px}
 .review-layout .confirm{gap:12px}
}
@media(max-width:580px){
 .review-layout{--size:calc(100% - 24px);padding-bottom:max(8px,env(safe-area-inset-bottom))}
 .brief-main,.brief-choices{padding:16px}
 .brief-review .brief-toolbar{margin-bottom:4px}
 .brief-review h1{margin-bottom:7px}
 .brief-choices :deep(.question legend){font-size:16px}
 .brief-choices :deep(.photo-strip img){height:56px;width:42px}
 .brief-choices :deep(.photo-strip){gap:6px}
 .brief-choices :deep(.photo-strip small){margin:0;flex-basis:110px}
 .brief-choices :deep(.segments button){min-height:44px;padding:4px;font-size:12px}
 .brief-choices :deep(.segments){padding:3px;gap:1px}
 .review-layout .confirm{gap:8px;padding:10px;margin-top:8px;border-radius:16px}
 .review-layout .confirm button{min-width:0;width:100%;min-height:45px}
 .review-layout .confirm small{font-size:12px;line-height:1.35}
}
@media(max-width:480px){
 .brief-choices :deep(.choices){grid-template-columns:minmax(0,1fr)}
 .brief-choices :deep(.choices .scope-select){display:flex}
}
@media(max-width:360px){
 .brief-choices :deep(.photo-targets){display:grid;grid-template-columns:1fr 1fr}
 .brief-choices :deep(.choices .scope-select){display:grid}
}
@media(prefers-reduced-motion:no-preference){
 .review-layout .confirm{animation:unfold-brief .42s cubic-bezier(.22,.68,.2,1) backwards}
 .review-layout .confirm{animation-delay:.09s}
 @keyframes unfold-brief{from{transform:translateY(12px);opacity:.1}}
}

.reviewing .brief-choices :deep(.detail-level){background:none;padding:0;gap:9px;position:relative}
.reviewing .brief-choices :deep(.detail-level button){min-height:76px;background:var(--bg-panel);border:1px solid var(--ring);border-radius:14px;display:flex;flex-direction:column;gap:3px;padding:6px;font-size:13px;line-height:1.15;color:var(--text-muted)}
.reviewing .brief-choices :deep(.detail-level button[aria-pressed=true]){border-color:var(--cyan);color:var(--cyan);background:color-mix(in srgb,var(--cyan-soft) 52%,var(--bg-panel));box-shadow:0 0 0 1px var(--cyan)}
.reviewing .brief-choices :deep(.detail-level button svg){display:block;max-width:100%;color:var(--cyan);height:40px;transition:transform .44s cubic-bezier(.2,.95,.24,1.41)}
.reviewing .brief-choices :deep(.detail-level button:hover svg){transform:translateY(-3px) scale(1.07)}
.reviewing .brief-choices :deep(.choices .scope-select){position:relative}
.reviewing .brief-choices :deep(.scope-select select){appearance:none;padding:8px 32px 8px 12px;text-overflow:ellipsis;cursor:pointer}
.reviewing .brief-choices :deep(.scope-select:has(select)::after){content:"";position:absolute;bottom:20px;right:15px;width:6px;height:6px;transform:rotate(45deg);border:solid var(--text-muted);border-width:0 1.5px 1.5px 0;pointer-events:none}
.reviewing .brief-choices :deep(.motion-answer){width:100%;min-height:60px;resize:vertical;field-sizing:content;padding:9px 12px;line-height:1.4;font-size:14px}
.reviewing .brief-choices :deep(.motion-answer),.reviewing .brief-choices :deep(.choices>small:last-of-type:not(.advice)){order:1}
.reviewing .brief-choices :deep(.inside){order:2}
.reviewing .brief-choices :deep(.segments button:not([aria-pressed=true]):hover){border-color:var(--cyan)}
.review-layout .confirm button:disabled{opacity:.58}
.brief-settings{padding:0 clamp(20px,2.25vw,36px) 22px;min-width:0;border-right:1px solid var(--ring)}
@media(min-width:881px){
 .brief-review .sheet{grid-template-rows:auto 1fr}
 .brief-main{padding-bottom:0}
 .brief-choices{grid-column:2;grid-row:1/3}
 .brief-review .project-name{margin-bottom:26px}
 .review-layout .questions{padding-bottom:3px}
 .review-layout .confirm{padding:11px 18px;gap:18px}
 .review-layout .confirm .primary{min-width:163px}
}
@media(min-width:881px) and (max-height:940px){
 .reviewing nav{padding-block:10px}
 .brief-main,.brief-choices{padding:22px 24px}
 .brief-main{padding-bottom:0}
 .brief-settings{padding:0 24px 18px}
 .brief-review .brief-toolbar{margin-bottom:2px}
 .brief-choices :deep(.scope-questions){gap:12px}
 .brief-choices :deep(.choices){gap:9px 12px}
 .brief-choices :deep(.photo-strip img){height:57px;width:48px}
 .review-layout .confirm{margin-top:7px;padding-block:10px}
}
@media(max-width:880px){
 .brief-main{padding-bottom:0}
 .brief-settings{padding:16px;border-right:0;border-top:1px solid var(--ring)}
 .brief-review .project-name{margin:6px 0 12px}
 .brief-review .workflow{margin-bottom:0}
}
@media(max-width:580px){
 .brief-review .idea{line-height:1.4}
 .brief-review .back{min-height:42px}
 .reviewing nav{padding:7px 16px}
 .brief-review .disclose{min-height:30px}
 .brief-review .brief-toolbar{margin-bottom:1px}
 .reviewing .brief-choices :deep(.detail-level){gap:6px}
 .reviewing .brief-choices :deep(.detail-level button){font-size:12px;padding:4px}
 .reviewing .brief-choices :deep(.motion-answer){font-size:16px}
 .reviewing .brief-choices :deep(.choices .scope-select){gap:3px}
 .reviewing .brief-choices :deep(.choices .scope-select span){flex-basis:25%}
 .reviewing .brief-choices :deep(.scope-questions){gap:12px}
 .reviewing .brief-choices :deep(.choices){gap:8px}
}
@media(max-width:480px){
 .reviewing .brief-choices :deep(.motion-answer),.reviewing .brief-choices :deep(.choices>small:last-of-type:not(.advice)){order:0}
}

@media(max-width:750px){
 .welcome .composer .actions.with-model{display:flex;flex-wrap:nowrap;gap:6px;align-items:center}
 .welcome .actions.with-model>button:first-child{flex:0 0 42px;width:42px;padding:0;justify-content:center}
 .actions.with-model>button:first-child span{display:none}
 
 .welcome .composer .actions.with-model>.primary{width:auto;flex:none;padding-inline:13px}
 .actions.with-model :deep(.model-controls){display:flex;flex:1;gap:5px;min-width:0;width:auto}
 .actions.with-model :deep(.model-trigger){min-width:0;flex:1;gap:5px;padding:4px 7px}
 .actions.with-model :deep(.model-trigger img){width:21px;height:21px}
 .actions.with-model :deep(.model-trigger strong),.actions.with-model :deep(.trigger-avail){white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
 .actions.with-model :deep(.model-trigger>svg){display:none}
 .actions.with-model :deep(.effort-trigger){flex:none;min-width:46px;padding:3px 6px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px}
 .actions.with-model :deep(.effort-trigger strong){font-size:10px;line-height:11px}
 .actions.with-model :deep(.trigger-avail){font-size:10px}
}
@media(max-width:360px){
 .welcome .composer .actions.with-model>.primary{padding-inline:10px}
 .welcome .actions.with-model>button:first-child{flex-basis:36px}
 .actions.with-model :deep(.model-trigger img){width:17px;height:17px}
}
.welcome nav .switch{margin-right:auto;min-height:44px;padding:0;letter-spacing:inherit}.welcome nav button.switch:enabled:hover{border-color:transparent;background:none;box-shadow:none}
@media(prefers-reduced-motion:no-preference){.switch img{transition:transform .26s cubic-bezier(.22,1.8,.36,1)}.switch:is(:hover,:focus-visible) img{transform:translateY(-3px) rotate(-9deg)}}
.attach{display:inline-flex;align-items:center;gap:6px;border:0;background:transparent;color:var(--text-muted);min-height:44px;cursor:pointer;font:inherit;font-size:14px}
.studio-kind{display:flex;flex-wrap:wrap;justify-content:center;gap:4px;margin:-9px auto 22px;padding:4px;background:var(--ring);width:fit-content;max-width:100%;border-radius:16px}
.studio-kind button{font:inherit;font-size:14px;font-weight:600;min-height:40px;padding:0 15px;display:flex;align-items:center;gap:6px;border:0;background:none;border-radius:13px;color:var(--text-muted);cursor:pointer;white-space:nowrap}
.studio-kind button[aria-pressed=true]{background:var(--panel);box-shadow:0 2px 5px #15367719;color:var(--text-main)}
.welcome .composer:has(.cinematic){padding-block:24px 54px}
.welcome .composer h1.cinematic{font-size:clamp(30px,4vw,54px);margin-bottom:25px}
@media(max-width:600px){.welcome nav .switch{padding-right:2px}.studio-kind{gap:3px;padding:4px}.studio-kind button{min-height:36px;padding:0 10px;font-size:12px}.studio-kind button svg,.studio-kind button :deep(svg){display:none !important}}
@media(max-width:380px){.studio-kind button{padding:0 7px;font-size:11.5px}}
</style>
