<template>
  <div class="direction" role="dialog" aria-label="Direct motion" aria-modal="true" ref="panel" tabindex="-1" @keydown.esc.stop="humanStudio?exitHuman():structure?exitStructure():filmOpen?filmOpen=false:!busy&&leaveMotion()" @keydown.space.self.prevent="play" @drop.prevent.stop="dropped" @dragover.prevent.stop>
    <OpenStudioFile v-if="intakeFile" :catalog :file="intakeFile" model-only @close="intakeFile=undefined" @direct="intakeFile=undefined;useFile($event)" />
    <CharacterStudio v-if="humanStudio" :catalog :back-label="initialView==='human'?'← Bluedraft':'← Direction'" @close="exitHuman" />
    <StructureStudio v-else-if="structure" :catalog :projects @close="exitStructure"/>
    <template v-else>
    <header>
      <button class="back" aria-label="Back to Bluedraft" :disabled="busy" @click="leaveMotion()"><Icon name="arrow-left" :size="18"/></button>
      <strong>Direct motion</strong>
      <button v-if="!item" @click="structure=true" :disabled="busy">Structures</button>
      <button v-if="!item" @click="humanStudio=true" :disabled="busy">Human studio</button>
      <button v-if="!item" @click="openFilm" :disabled="busy">Film stage</button>
      <span class="rule"/><span class="filename">{{title}}</span>
      <button class="add" @click="clear" :disabled="busy" v-if="item||src">New model</button>
      <select v-if="history.length" aria-label="Saved performances" :value="item?.id||''" :disabled="busy" @change="open(($event.target as HTMLSelectElement).value)">
        <option value="" disabled>Recent takes</option>
        <option v-for="v in history" :key="v.id" :value="v.id">{{v.title}} · v{{v.version}} · {{new Date(v.started).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'})}}</option>
      </select>
      <template v-if="item">
        <button v-if="!rigOnly" class="film" :disabled="busy" @click="organic?openFilm():leaveMotion(item.id)">Edit shots</button>
        <button class="primary export" :disabled="!ready" @click="save"><Icon name="download" :size="16"/> {{rigOnly?"Save rig":"Save take"}}</button>
      </template>
    </header>
    <FilmStage v-if="filmOpen" :catalog :intent="direction?.prompt" :source="src||undefined" :clip="item?takeIndex:0" :camera="item?.entry||localCamera" @close="filmOpen=false"/>
    <section v-else class="desk">
      <section class="screen">
        <div class="studio" :class="{empty:!src}">
          <SceneExplore v-if="src" :key="src" ref="view" :src :director="true" :primary-take="direction?.take" :bones="bones" :floor="organic?.box[0][1]" :animated="!!item"
            :entry="item?.entry??{eye:[1,1,1],target:[0,0,0],fov:36}" @position="position" @ready="loaded"/>
          <div v-else class="drop">
            <svg viewBox="0 0 380 185" aria-hidden="true">
              <defs><linearGradient id="shade-d" x1="0" y1="0" x2=".8" y2="1">
                <stop stop-color="#91f8e1"/><stop offset=".46" stop-color="#4283ff"/><stop offset="1" stop-color="#133cb1"/>
              </linearGradient></defs>
              <path d="M15 154H365M22 149 Q160 -125 315 129" stroke="#6483da" stroke-dasharray="4 5" fill="none"/>
              <g v-for="(p,i) in [[44,108,-48],[108,45,-22],[189,31,12],[261,70,36],[316,123,57]]" :key="i" :transform="'translate('+p[0]+' '+p[1]+') rotate('+p[2]+')'">
                <rect x="-28" y="-15" width="56" height="30" rx="15" :fill="i===4?'url(#shade-d)':'none'" stroke="#3463ff" :opacity=".29+.17*i"/>
                <circle cx="13" cy="0" r="5" :fill="i===4?'#fff':'#3463ff'" :opacity=".24+.19*i"/>
              </g>
            </svg>
            <h1>{{character?'Give it a skeleton.':'Put a model in motion.'}}</h1>
            <p>{{character?'Choose an unrigged character in its resting pose.':'Use separate wheels or jointed legs for direction. Choose Character to build a skeleton from a neutral GLB.'}}</p>
            <button class="primary" :disabled="busy" @click="upload?.click()"><Icon name="upload" :size="16"/> Choose GLB or FBX</button>
            <select v-if="assets.length" aria-label="Choose a project model" :disabled="busy" value="" @change="choose(($event.target as HTMLSelectElement).value)">
              <option value="" disabled>From projects…</option>
              <option v-for="p in assets" :key="p.id" :value="p.id">{{p.displayName||p.name}} · {{p.workspace}}</option>
            </select>
            <small>or drop a file up to 20 MB</small>
          </div>
          <input hidden type="file" accept=".glb,.fbx" ref="upload" @change="uploadModel">
          <template v-if="src">
            <div class="badge"><i/>{{item ? (playing?'Playing':'Rehearsal')+'   /   v'+version : 'Rest pose'}}</div>
            <button class="reset" @click="view?.resetView()">Reset view</button>
          </template>
          <div v-if="busy" class="progress" role="status">{{status}}</div>
        </div>
        <div v-if="item&&direction&&!rigOnly" class="cut">
          <div class="player">
            <button class="play" :disabled="!ready" :aria-label="playing?'Pause':'Play'" @click="play"><Icon :name="playing?'pause':'play'" :size="17"/></button>
            <time>{{time.toFixed(2)}} <span>/ {{Number(item.seconds.toFixed(2))}}s</span></time>
            <input type="range" :max="item.seconds" step="any" min="0" aria-label="Seek performance" :value="time" @input="jump(+($event.target as HTMLInputElement).value)">
            <button v-for="(take,i) in direction.choices.length>1?direction.choices:[]" :key="take" class="style" :disabled="!ready||busy" :aria-pressed="takeIndex===i" @click="switchTake(i)">{{label(take)}}</button>
          </div>
          <div class="track" :style="{'--progress':(time/item.seconds*100)+'%'}">
            <button v-for="(action,i) in direction.actions" :key="i" :style="{flex:direction.frames[i]}" :aria-pressed="selected===i"
              :class="{fixed:i<keep}" :title="action+' · '+sec(direction.frames[i])" @click="selectBeat(i)">
              <strong>{{action}}</strong><span>{{sec(direction.frames[i])}}</span>
            </button>
          </div>
          <div class="timing">
            <button :disabled="!canShift(-step)" @click="shift(-step)" aria-label="Shorten beat">−</button>
            <b>{{direction.actions[selected]}} · {{sec(draft[selected])}}</b>
            <button :disabled="!canShift(step)" @click="shift(step)" aria-label="Lengthen beat">+</button>
            <template v-if="manual"><button @click="resetTiming">Reset</button><button class="primary" :disabled="busy" @click="submit">Apply timing</button></template>
            <small v-else>{{replace?'Direct a new ending':selected<keep?'Protected':neighbour()>selected?'Borrows time from the next beat':'Borrows time from the previous beat'}}</small>
          </div>
        </div>
      </section>
      <aside>
        <div v-if="!item" class="row mode source-mode">
          <button type="button" :aria-pressed="!character" :disabled="busy||reading" @click="setKind(false)">Direction</button>
          <button type="button" :aria-pressed="character" :disabled="busy||reading" @click="setKind(true)">Character</button>
        </div>
        <div class="version" v-if="item&&direction">
          <div class="row"><span class="eyebrow">Version {{version}}</span>
            <button type="button" v-if="direction.parent" :disabled="busy" @click="open(direction.parent)">← Previous</button></div>
          <h2>{{item.title}}</h2>
          <template v-if="organic">
            <div v-if="item&&!rigOnly" class="proof">
              <button :disabled="busy||!ready||skinBusy" @click="inspectSurface">{{skinBusy?'Checking…':'Check skin at '+time.toFixed(2)+' s'}}</button>
              <p v-if="skinResult&&skinResult.id===item.id&&skinResult.clip===takeIndex" role="status">{{skinResult.text}}</p>
            </div>
            <p class="spec">{{organic.authored?'Saved pivots':'Fitted skeleton'}} · {{organic.joints}} bones</p>
            <small v-if="!rigOnly&&organic.uncertain?.length">{{organic.uncertain.length}} uncertain branches. Review the skeleton before using this take.</small>
            <small v-if="organic.face">{{organic.face.controls.length
              ? (organic.acting==='still'?'Face held still':organic.face.mouth?'Eyes and smile rigged':'Eyes rigged · Mouth left alone')
              : organic.checks?.[0]?.diagnostics?.painted_face?.has_eye_pair
                ? 'Painted eyes follow the head. Blinking is off.'
                : 'No separate eye controls. Facial animation is off.'}}</small>
            <button type="button" class="bones" :aria-pressed="bones" @click="bones=!bones">{{bones?'Hide skeleton':'Show skeleton'}}</button>
            <div v-if="organic.views" class="fit">
              <b>{{((organic.mean??0)*100).toFixed(1)}}% silhouette overlap</b>
              <small v-if="organic.translated!==undefined">{{(organic.translated*100).toFixed(1)}}% with translation alone</small>
              <small>{{organic.active}} moving joints · {{organic.samples}} samples</small>
              <button type="button" :disabled="!ready" @click="weakest">Inspect lowest fit · {{((organic.worst??0)*100).toFixed(1)}}%</button>
              <small>{{organic.views===1?'One camera measures motion in the image plane. Depth stays at rest.':'Depth estimated from two views. Check hidden limbs from the side.'}}</small>
            </div>
            <small v-else-if="rigOnly">Inspect the skeleton or direct a performance below.</small>
            <small v-if="organic.depthWarnings">{{organic.depthWarnings}} intervals have limited depth cues.</small>
            <small v-if="organic.checks?.[takeIndex]?.worst_stretched_area! > .005">Check skin stretch on this take before export.</small>
            <small v-if="organic.rigidity?.selected">Motion fit · {{organic.rigidity.selected}}</small>
            <details v-if="evidence" class="proof">
              <summary>{{evidence.verified?'Verified rehearsal':'Review this reading'}}{{organic.usesPacing?' · Saved pacing':''}}</summary>
              <p v-if="groundCheck?.ground_fit?.passed!==undefined">Foot speed {{((groundCheck.diagnostics?.max_stance_slip_mps??0)*1000).toFixed(1)}} mm/s · Drift {{((groundCheck.diagnostics?.max_stance_drift_m??0)*1000).toFixed(2)}} mm</p>
              <small v-if="groundCheck?.diagnostics?.max_displayed_gaze_error_deg!=null">Widest miss from the visible target · {{groundCheck.diagnostics.max_displayed_gaze_error_deg.toFixed(1)}}°</small>
              <small v-if="!evidence.verified">{{evidence.reasons.map(r=>r.replaceAll('_',' ')).join(' · ') || 'Unverified motion'}}</small>
              <template v-if="organic.memory">
                <small>Only rhythm and spring settings carry over. Each character rehearses again.</small>
                <button type="button" v-if="evidence.verified" :disabled="busy" @click="rememberTiming(true)">Remember pacing</button>
                <button type="button" :disabled="busy" @click="rememberTiming(false)">Forget workspace pacing</button>
                <small role="status" v-if="choice">{{choice}}</small>
              </template>
            </details>
            <details v-if="rigOnly" :open="!!organic.uncertain?.length">
              <summary>{{organic.uncertain?.length?'Confirm uncertain anatomy':'Adjust anatomy'}}</summary>
              <div v-for="part in organic.branches" :key="part.id" class="row">
                <label :for="'bone-'+part.id">{{part.id.replaceAll('_',' ')}}</label>
                <select :id="'bone-'+part.id" v-model="roles[part.id]" :disabled="busy">
                  <option :value="undefined">{{part.role.replaceAll('_',' ')}} {{organic.uncertain?.some(u=>u.joint_id===part.id)?'?':''}}</option>
                  <option v-for="role in ['head','tail','ear','wing','fin','forelimb','hindlimb','branch','spine']" :key="role">{{role}}</option>
                </select>
              </div>
              <label v-if="organic.memory"><input type="checkbox" v-model="rememberRig"> Remember these roles for this model</label>
              <button type="button" :disabled="busy||!hasRoles" @click="submit()">Confirm anatomy</button>
              <button type="button" v-if="organic.memory&&Object.keys(organic.roles??{}).length" :disabled="busy" @click="forgetRoles">Forget roles</button>
            </details>
          </template>
          <p v-else class="spec">{{direction.count}} {{direction.kind==='wheels'?'rolling contacts':'articulated legs'}}{{direction.gaze?' · Gaze control':''}}</p>
          <p class="line">{{direction.prompt}}</p>
          <small v-if="!organic">{{item.provider==='local'?'Local cues':item.provider==='manual'?'Timing edit':[item.provider,item.model,item.effort].filter(Boolean).join(' · ')}}</small>
          <small v-if="!floor&&!organic">Ground contact hasn’t been measured on this surface.</small>
          <small v-else-if="floor&&Math.max(floor.maxGapM,floor.maxPenetrationM)>.002">Check floor contact · {{(Math.max(floor.maxGapM,floor.maxPenetrationM)*1000).toFixed(1)}} mm deviation</small>
          <small v-if="direction.stride<1">Travel shortened to keep the feet planted.</small>
          <small v-if="direction.rhythm">Reference period {{direction.rhythm.period.toFixed(2)}}s</small>
          <div v-if="direction.verification?.until" class="verified"><Icon name="lock" :size="14"/> Unchanged through {{direction.verification.until.toFixed(2)}}s</div>
        </div>
        <form @submit.prevent="submit">
          <OrganicCapture v-if="character&&(!item||rigOnly)" :key="referenceSession" :disabled="busy" :bound="rigOnly" @use="movie=$event" @pending="reading=$event"/>
          <p v-if="organic&&!rigOnly&&!replace" class="hint">Select a section and use − or + to adjust timing. Keep an opening you like with Protect through.</p>
          <template v-if="!hasVideo">
          <label class="eyebrow" for="bd-brief">{{item&&!rigOnly?'Revise this take':'Direction'}}</label>
          <div v-if="item&&!rigOnly" class="row mode">
            <button type="button" :aria-pressed="!replace" :disabled="busy||manual" @click="revise(false)">Timing</button>
            <button type="button" :aria-pressed="replace" :disabled="busy||manual" @click="revise(true)">New action</button>
          </div>
          <textarea v-if="!organic||rigOnly||replace" id="bd-brief" maxlength="700" rows="4" :disabled="busy||manual" v-model="brief" @keydown.meta.enter.prevent="submit" @keydown.ctrl.enter.prevent="submit"
            :placeholder="item&&!replace?'Which action should last longer or move faster?':'Describe how it should move…'"/>
          <div class="cues" v-if="!item||rigOnly||replace">
            <button type="button" v-for="word in character?organicCues:cues" :key="word" :disabled="busy" @click="brief+=(brief.trim()?', ':'')+word">{{word}}</button>
          </div>
          <div class="expression" v-if="character&&(!item||rigOnly||replace)">
            <label>Face
              <select v-model="acting" :disabled="busy" aria-label="Facial expression">
                <option value="expressive">Expressive</option>
                <option value="subtle">Subtle</option>
                <option value="still">Hold still</option>
              </select>
            </label>
            <div v-if="acting!=='still'" class="cues">
              <button type="button" v-for="word in ['Blink','Wink','Smile','Gasp']" :key="word" :disabled="busy"
                @click="brief+=(brief.trim()?' and ':'')+word.toLowerCase()">{{word}}</button>
            </div>
          </div>
          <div class="set" v-if="character&&(!item||rigOnly||replace)">
            <label><input type="checkbox" v-model="place" :disabled="busy||!!keep"> Place a prop</label>
            <template v-if="place">
              <label class="sign">Closing title <input v-model="stage.signature" maxlength="32" type="text" placeholder="Optional" :disabled="busy||!!keep"></label>
              <small>Tap the map to set the reach. The marker sits in front of your character.</small>
              <button type="button" class="map" aria-label="Place target" :disabled="busy||!!keep" @click="placeAt">
                <span>Far</span><i :style="{left:(50+50*stage.side)+'%',top:(100-100*stage.depth)+'%'}"/><span>Near</span>
              </button>
              <label class="row">Side <input type="range" aria-label="Target side" v-model.number="stage.side" min="-1" max="1" step=".01" :disabled="!!keep"></label>
              <label class="row">Reach <input type="range" aria-label="Target depth" v-model.number="stage.depth" min="0" max="1" step=".01" :disabled="!!keep"></label>
              <label v-if="!keep" class="prop">{{prop?.name||'Use a prop GLB instead of the drop'}} <input hidden type="file" accept=".glb" @change="prop=($event.target as HTMLInputElement).files?.[0]"></label>
              <label><input type="checkbox" v-model="stage.deck" :disabled="!!keep"> Landing platform</label>
              <template v-if="stage.deck">
                <label class="row">Height · {{Math.round(stage.height*100)}} cm <input type="range" v-model.number="stage.height" min=".02" max=".65" step=".01" :disabled="!!keep"></label>
                <label class="row">Speed · {{Math.round(stage.speed*100)}} cm/s <input type="range" v-model.number="stage.speed" min="-.2" max=".2" step=".005" :disabled="!!keep"></label>
                <label class="row">Landing side <input type="range" v-model.number="stage.offset" min="-1" max="1" step=".01" :disabled="!!keep"></label>
              </template>
            </template>
            <label v-if="!keep"><input type="checkbox" v-model="usePacing"> Use saved pacing if available</label>
          </div>
          <p v-if="item&&!rigOnly&&(!organic||replace)" class="hint">{{replace?'Describe only what happens after the protected part. Choose None to direct the whole take again.':'Change timing with a note. The poses and total duration stay the same.'}}</p>
          </template>
          <label class="row" v-if="item&&direction&&!rigOnly"><span>Protect through</span>
            <select v-model.number="keep" @change="selected=keep" :disabled="busy||manual" aria-label="Protect through">
              <option :value="0">None</option>
              <option v-for="(name,i) in direction.actions.slice(0,replace?-1:-2)" :value="i+1" :key="i">{{i+1}} · {{name}}</option>
            </select>
          </label>
          <label v-else-if="!hasVideo" class="row"><span>Duration</span><select v-model.number="seconds" :disabled="busy"><option v-for="s in character?[3,4,6,8,10]:[3,4,6,8]" :key="s" :value="s">{{s}} seconds</option></select></label>
          <template v-if="!character||!!brief.trim()">
          <ReferenceRhythm v-if="!item&&!character" :key="referenceSession" :disabled="busy" @use="reference=$event" @pending="reading=$event"/>
          <div class="row"><span>Director</span>
            <select v-model="mode" :disabled="busy" aria-label="Director"><option value="local">Local cues</option><option value="ai">AI model</option></select>
          </div>
          <DesktopPicker v-if="mode==='ai'" :catalog :invite="!catalog.model" :photos="false" :disabled="busy||catalog.state.initializing" @change="error=''"/>
          <small v-if="manual">This timing edit runs locally.</small><small v-else>{{mode==='local'?'Works offline with the listed actions and tempo words.':'Sends the note and beat list to your chosen model. The GLB stays local.'}}</small>
          </template>
          <p v-if="error" role="alert">{{error}}</p>
          <button v-if="busy" type="button" class="wide" @click="cancel" :disabled="!pending">Cancel</button>
          <button v-else-if="!organic||rigOnly||replace" class="primary wide" :disabled="!canSubmit">{{character&&!manual?(hasVideo?"Recover motion":brief.trim()?"Direct performance":rigOnly?"Apply roles":"Build rig"):manual?'Apply timing':item?'Create revision':'Direct performance'}} <span>↗</span></button>
        </form>
      </aside>
    </section>
    </template>
  </div>
</template>
<script setup lang="ts">
import {computed,ref,onBeforeUnmount,onMounted,watch} from 'vue'
import type {useDesktopModels} from '../utils/desktopModels'
import type {ProjectSummary} from '../types'
import StructureStudio from './StructureStudio.vue'
import CharacterStudio from './CharacterStudio.vue'
import OpenStudioFile from './OpenStudioFile.vue'
import FilmStage from './FilmStage.vue'
import OrganicCapture from './OrganicCapture.vue'
import ReferenceRhythm from './ReferenceRhythm.vue'
import DesktopPicker from './DesktopPicker.vue'
import SceneExplore from './SceneExplore.vue'
import Icon from './StudioIcon.vue'
const intakeFile=ref<File>()
const {catalog,projects,initialPrompt,initialModel,initialView}=defineProps<{initialModel?:File;catalog:ReturnType<typeof useDesktopModels>;projects?:ProjectSummary[];initialPrompt?:string;initialView?:"motion"|"human"|"structures"}>()
const emit=defineEmits<{close:[];edit:[id:string]}>()
const _dirParams=new URLSearchParams(location.search)
const structure=ref(initialView==='structures'||_dirParams.has('structure')||_dirParams.has('structures'))
const humanStudio=ref(initialView==='human'||_dirParams.has('human'))
function exitStructure(){
  structure.value=false
  const u=new URL(location.href);u.searchParams.delete('structure');u.searchParams.delete('structures')
  if(initialView==='structures')u.searchParams.delete('motion')
  window.history.replaceState(window.history.state,'',u)
  if(initialView==='structures')emit('close')
}
function exitHuman(){
  humanStudio.value=false
  const u=new URL(location.href);u.searchParams.delete('human')
  if(initialView==='human')u.searchParams.delete('motion')
  window.history.replaceState(window.history.state,'',u)
  if(initialView==='human')emit('close')
}
type Settings={signature?:string;enabled:boolean;deck:boolean;side:number;depth:number;height:number;speed:number;distance:number;offset:number}
type Reading={verified:boolean;reasons:string[]}
type Direction={organic?:{face?:{mouth?:boolean;source:string;controls:number[]};acting?:string;settings?:Settings;readings?:Reading[];usesPacing?:boolean;rigidity?:{selected?:string};authored?:boolean;depthWarnings?:number;checks?:{diagnostics?:{painted_face?:{has_eye_pair?:boolean};max_stance_slip_mps?:number;max_stance_drift_m?:number;max_displayed_gaze_error_deg?:number;max_support_height_err_m?:number};ground_fit?:{passed:boolean};worst_stretched_area:number}[];roles?:Record<string,string>;memory?:boolean;branches?:{id:string;role:string;at:number[]}[];uncertain?:{joint_id:string}[];joints:number;vertices:number;views:number;active?:number;mean?:number;translated?:number;worst?:number;weakest?:number;samples:number;box:number[][]};floors?:({maxGapM:number;maxPenetrationM:number}|null)[];stride:number;frames:number[];actions:string[];take:string;choices:string[];keep:number;kind:string;count:number;gaze:boolean;prompt:string;parent?:string;verification?:{until:number};rhythm?:{period:number}}
type Item={id:string;status:string;title:string;message:string;direction:Direction;entry:{eye:number[];target:number[];fov:number};started:number;model?:string;provider:string;effort?:string;performanceHash:string;seconds:number}
type Saved=Pick<Item,'id'|'title'|'started'>&{version:number}
const filmOpen=ref(false),roles=ref<Record<string,string>>({}),rememberRig=ref(false),forgetRig=ref(false)
const hasRoles=computed(()=>Object.keys(roles.value).some(k=>!!roles.value[k]))
const acting=ref('expressive')
const organicCues=['Look','Crouch','Tap','Jump','Glide','Hesitate','Wave','Turn','Settle']
const localCamera=ref<{eye:number[];target:number[];fov:number}>()
function openFilm(){
  if(playing.value)play()
  localCamera.value=!item.value&&src.value?view.value?.camera():undefined
  filmOpen.value=true
}
async function forgetRoles(){forgetRig.value=true;try{await submit()}finally{forgetRig.value=false}}
const cues=['Approach','Look down','Pause','Recoil','Retreat']
const storageKey='bluedraft.direction.library.1',path='/api/prompt-film'
const panel=ref<HTMLElement>(),upload=ref<HTMLInputElement>(),view=ref<InstanceType<typeof SceneExplore>>()
const referenceSession=ref(0)
const replace=ref(false),reading=ref(false),busy=ref(false),ready=ref(false),pending=ref(''),error=ref(''),status=ref('')
watch([filmOpen,structure,humanStudio,intakeFile],()=>{if(!filmOpen.value&&!structure.value&&!humanStudio.value&&!intakeFile.value)panel.value?.focus({preventScroll:true})},{flush:'post'})
const mode=ref(catalog.model?'ai':'local'),brief=ref(initialPrompt??''),seconds=ref(4),keep=ref(0),selected=ref(0),draft=ref<number[]>([])
const playing=ref(false),time=ref(0),takeIndex=ref(0)
const item=ref<Item>(),history=ref<Saved[]>([]),reference=ref<Record<string,unknown>>()
const local=ref<{url:string;name:string;file:File}>(),pin=ref<ProjectSummary>()
const assets=computed(()=>projects?.filter(p=>p.primaryGlbUrl&&p.primaryGlbMtimeMs&&!p.archived)??[])
const title=computed(()=>item.value?.title||local.value?.name||pin.value?.displayName||pin.value?.name||'')
const direction=computed(()=>item.value?.direction)
const organic=computed(()=>direction.value?.organic)
const defaultStage=():Settings=>({enabled:true,deck:true,side:.5,depth:.42,height:.22,speed:.085,distance:.46,offset:.52})
const stage=ref(defaultStage()),place=ref(false),usePacing=ref(false),prop=ref<File>(),choice=ref('')
const evidence=computed(()=>organic.value?.readings?.[takeIndex.value])
const groundCheck=computed(()=>organic.value?.checks?.[takeIndex.value])
function placeAt(e:MouseEvent){
  const b=(e.currentTarget as HTMLElement).getBoundingClientRect()
  stage.value.side=Math.max(-1,Math.min(1,2*(e.clientX-b.left)/b.width-1))
  stage.value.depth=Math.max(0,Math.min(1,1-(e.clientY-b.top)/b.height))
}
async function rememberTiming(save:boolean){
  if(busy.value||!item.value)return
  const parent=item.value
  busy.value=true;error.value='';choice.value=''
  try{
    await request({action:save?'rememberPacing':'forgetPacing',consent:true,parent:parent.id,hash:parent.performanceHash,
       take:parent.direction.choices[takeIndex.value],seconds:parent.seconds})
    choice.value=save?'Pacing saved in this workspace.':'Saved pacing cleared for this workspace.'
  }catch(e){error.value=(e as Error).message}
  finally{busy.value=false}
}
const rigOnly=computed(()=>!!organic.value&&!direction.value?.frames.length)
const character=ref(false),bones=ref(false)
const movie=ref<{front?:string[];side?:string[];frontVideo?:string;sideVideo?:string;seconds?:number}>({})
const hasVideo=computed(()=>!!(movie.value.frontVideo||movie.value.front))
function setKind(value:boolean){
  if(character.value===value)return
  if(value)mode.value="local";character.value=value;error.value='';movie.value={};reference.value=undefined;reading.value=false
}
const floor=computed(()=>direction.value?.floors?.[takeIndex.value])
const version=computed(()=>history.value.find(i=>i.id===item.value?.id)?.version??1)
const manual=computed(()=>!!direction.value&&draft.value.some((n,i)=>n!==direction.value?.frames[i]))
const canSubmit=computed(()=>!!src.value&&!reading.value&&!busy.value&&(character.value?(!item.value||rigOnly.value&&(hasVideo.value||hasRoles.value||forgetRig.value)||manual.value||!!brief.value.trim()&&(rigOnly.value||replace.value)):((manual.value||!!brief.value.trim()&&(mode.value==='local'||(!!catalog.model&&!catalog.invalidEffort)))&&(!item.value||replace.value||!!direction.value&&direction.value.frames.length>1))))
const src=computed(()=>item.value?path+'?id='+item.value.id+'&media=scene':pin.value?.primaryGlbUrl||local.value?.url)
const sec=(v?:number)=>((v??0)/48).toFixed(2)+'s'
const label=(s:string)=>s==='take_measured'?'Measured':s==='take_playful'?'Playful':'Alert'
function position(t:number,active:boolean){time.value=t;playing.value=active}
function loaded(){ready.value=true;if(item.value&&!rigOnly.value&&!matchMedia('(prefers-reduced-motion: reduce)').matches)view.value?.togglePlay()}
function play(){if(!rigOnly.value)view.value?.togglePlay()}
function weakest(){
  const o=organic.value,d=direction.value
  if(!d||!o||o.weakest===undefined||o.weakest<0||o.samples<2)return
  const position=o.weakest*4/(o.samples-1)
  const section=Math.min(3,Math.floor(position))
  const time=d.frames.slice(0,section).reduce((a,b)=>a+b,0)+(position-section)*d.frames[section]
  selected.value=section
  jump(time/48)
}
function jump(t:number){view.value?.jump(t)}
const skinBusy=ref(false),skinResult=ref<{id:string;clip:number;text:string}>()
async function inspectSurface(){
  if(!item.value||skinBusy.value)return
  const id=item.value.id,clip=takeIndex.value,at=time.value
  if(playing.value)jump(at)
  skinBusy.value=true
  try{
    const res=await fetch('/api/structure',{method:'POST',headers:{'Content-Type':'application/json','X-Bluedraft-Build':'1'},
      body:JSON.stringify({action:'surface',id,clip,time:at})})
    const d=await res.json()
    if(!res.ok)throw Error(d.error||'Skin inspection unavailable.')
    skinResult.value={id,clip,text:at.toFixed(2)+' s · '+d.foldovers+' folds · '+d.pinches+' pinches · '+d.contacts+' self-contacts. Individual surfaces, this frame only.'+(d.status==='unknown'?' Incomplete coverage.':'')}
  }catch(e){skinResult.value={id,clip,text:(e as Error).message}}
  finally{skinBusy.value=false}
}
function switchTake(i:number){if(!busy.value){view.value?.switchTo(i);takeIndex.value=i}}
function selectBeat(i:number){
  selected.value=i
  jump((direction.value?.frames.slice(0,i).reduce((a,b)=>a+b,0)??0)/48)
}
function resetTiming(){draft.value=direction.value?.frames.slice()??[]}
const step=computed(()=>organic.value&&seconds.value<1?1:4)
const neighbour=()=>selected.value+1<draft.value.length?selected.value+1:selected.value-1
function canShift(delta:number){
  const i=selected.value,j=neighbour()
  const min=organic.value?4:8
  return !busy.value&&!replace.value&&i>=keep.value&&j>=keep.value&&draft.value[i]+delta>=min&&draft.value[j]-delta>=min
}
function shift(delta:number){
  if(canShift(delta)){draft.value[selected.value]+=delta;draft.value[neighbour()]-=delta}
}
function save(){
  if(!item.value||!direction.value||!src.value)return
  if(direction.value.choices.length>1){view.value?.download();return}
  const a=document.createElement('a');a.href=src.value;a.download=item.value.title+'.glb';a.click()
}
function release(){
  if(local.value)URL.revokeObjectURL(local.value.url)
  local.value=undefined;pin.value=undefined;ready.value=false;time.value=0;playing.value=false
}
function revise(value:boolean){
  replace.value=value
  if(!value)keep.value=Math.min(keep.value,Math.max(0,(direction.value?.frames.length??0)-2))
  brief.value='';error.value=''
}
// Keep reloads, links and saved history on the visible take. Only the
// composer owns these query items. Preserve other routes and history state.
function motionLocation(take?:string,leaving=false){
  if(typeof window==='undefined'||window.location.pathname!=='/')return
  const url=new URL(window.location.href)
  if(leaving){
    url.searchParams.delete('motion')
  }else{
    url.searchParams.set('create','1')
    url.searchParams.set('motion','1')
  }
  if(take)url.searchParams.set('take',take)
  else url.searchParams.delete('take')
  if(url.href!==window.location.href)window.history.replaceState(window.history.state,'',url)
}
function leaveMotion(edit?:string){
  motionLocation(undefined,true)
  if(edit)emit('edit',edit)
  else emit('close')
}
function clear(){
  acting.value='expressive'
  stage.value=defaultStage();place.value=false;prop.value=undefined;usePacing.value=false;choice.value=''
  referenceSession.value++
  movie.value={};bones.value=false;roles.value={};rememberRig.value=false
  if(![3,4,6,8].includes(seconds.value))seconds.value=4
  replace.value=false
  release();reading.value=false
  item.value=reference.value=undefined
  motionLocation()
  selected.value=keep.value=takeIndex.value=0
  brief.value=error.value=''
  resetTiming()
}
function prepareModel(){
  if(item.value){clear();return}
  // A reference or direction can arrive before the model. Keep both.
  release();error.value=''
}
function choose(id:string){
  const p=assets.value.find(p=>p.id===id)
  if(p&&!busy.value){prepareModel();pin.value=p}
}
async function useFile(f?:File){
  if(!f||busy.value)return
  if(/\.fbx$/i.test(f.name)){intakeFile.value=f;return}
  try{
    if(f.size>20*1024*1024||!f.name.toLowerCase().endsWith('.glb'))throw Error()
    const header=new DataView(await f.slice(0,20).arrayBuffer())
    if(header.getUint32(0,true)!==0x46546c67||header.getUint32(8,true)!==f.size)throw Error()
    const doc=JSON.parse(await f.slice(20,20+header.getUint32(12,true)).text())
    if([...(doc.images??[]),...(doc.buffers??[])].some(r=>r.uri!=null&&!/^data:/i.test(r.uri)))throw Error()
    if(!alive||busy.value)return
    prepareModel()
    local.value={url:URL.createObjectURL(f),file:f,name:f.name}
  }catch{error.value='Choose a self-contained GLB up to 20 MB.'}
}
function uploadModel(e:Event){const el=e.target as HTMLInputElement;void useFile(el.files?.[0]);el.value=''}
function dropped(e:DragEvent){void useFile(e.dataTransfer?.files[0])}
const read=(file:File)=>new Promise<string>((resolve,reject)=>{
  const r=new FileReader()
  r.onload=()=>resolve(String(r.result).split(',')[1])
  r.onerror=()=>reject(Error('Could not read this model.'))
  r.readAsDataURL(file)
})
let alive=true
const headers={'Content-Type':'application/json','X-BlueDraft-Build':'1'}
async function request(input:string|object):Promise<Item>{
  const res=typeof input==='string'?await fetch(path+'?id='+encodeURIComponent(input),{headers}):
    await fetch(path,{method:'POST',headers,body:JSON.stringify(input)})
  const data=await res.json()
  if(!res.ok)throw Error(data.error||'Could not open this performance.')
  return data
}
function remember(saved:Item){
  const number=history.value.find(v=>v.id===saved.direction.parent)?.version??0
  const entry={id:saved.id,title:saved.title,started:saved.started,version:number+1}
  if(!history.value.some(v=>v.id===saved.id))history.value=[entry,...history.value].slice(0,48)
}
function show(saved:Item){
  if(!saved.direction||saved.status!=='ready')throw Error(saved.message||'This version is unavailable.')
  remember(saved)
  try{localStorage.setItem(storageKey,JSON.stringify(history.value))}catch{/* session-only */}
  if(item.value?.id===saved.id){motionLocation(saved.id);return}
  clear();item.value=saved;motionLocation(saved.id);character.value=!!saved.direction.organic;seconds.value=saved.seconds
  acting.value=saved.direction.organic?.acting??'expressive'
  if(saved.direction.organic?.settings){stage.value={...saved.direction.organic.settings};place.value=true}
  keep.value=Math.min(saved.direction.keep,Math.max(0,saved.direction.frames.length-2));replace.value=!saved.direction.organic&&saved.direction.frames.length<2;selected.value=keep.value
  resetTiming()
}
async function open(id:string){
  if(!id||busy.value)return
  busy.value=true;error.value='';status.value='Opening version'
  try{
    const saved=await request(id)
    // A shared local link can be opened before this browser has seen its parents.
    const ancestors:Item[]=[]
    const seen=new Set([id,...history.value.map(v=>v.id)])
    let parent=saved.direction?.parent
    while(alive&&parent&&/^film-[0-9a-f-]{36}$/.test(parent)&&!seen.has(parent)&&ancestors.length<47){
      const previous:Item|null=await request(parent).catch(()=>null)
      if(!previous?.direction||previous.status!=='ready'||previous.id!==parent)break
      ancestors.push(previous);seen.add(parent);parent=previous.direction.parent
    }
    if(!alive)return
    ancestors.reverse().forEach(remember)
    show(saved)
  }catch(e){error.value=(e as Error).message}finally{busy.value=false}
}
async function submit(){
  if(!canSubmit.value)return
  busy.value=true;error.value='';status.value='Preparing performance'
  const parent=item.value,d=parent?.direction
  if(playing.value)play()
  try{
    const asset=d&&parent?{parent:parent.id,take:d.choices[takeIndex.value],hash:parent.performanceHash,keepThrough:keep.value,replace:replace.value}:
      pin.value?{pin:{id:pin.value.id,mtime:pin.value.primaryGlbMtimeMs}}:{title:title.value,data:await read(local.value!.file)}
    const note=manual.value?{frames:draft.value}:character.value?{organic:{front:movie.value.front,side:movie.value.side,frontVideo:movie.value.frontVideo,sideVideo:movie.value.sideVideo,roles:hasRoles.value?roles.value:undefined},
      prompt:hasVideo.value?undefined:brief.value.trim()||undefined,provider:mode.value==='ai'&&brief.value&&!hasVideo.value?catalog.provider:'local',
      ...(mode.value==='ai'&&brief.value&&!hasVideo.value?{model:catalog.model?.id,effort:catalog.effort||undefined}:{}),
      ...(brief.value.trim()&&!hasVideo.value?{acting:acting.value,stage:place.value?stage.value:undefined,prop:place.value&&prop.value?await read(prop.value):undefined,usePacing:usePacing.value}:{}),
      rigMemory:forgetRig.value?'forget':rememberRig.value&&hasRoles.value?'remember':undefined}:{prompt:brief.value.trim(),provider:mode.value==='local'?'local':catalog.provider,
      ...(mode.value==='ai'?{model:catalog.model?.id,effort:catalog.effort||undefined}:{})}
    let job=await request({action:'directMotion',consent:true,...asset,...note,seconds:character.value?movie.value.seconds??seconds.value:seconds.value,reference:character.value?undefined:reference.value})
    pending.value=job.id
    while(alive&&job.status==='running'){
      status.value=job.message
      await new Promise(r=>setTimeout(r,350));job=await request(job.id)
    }
    if(alive)show(job)
  }catch(e){error.value=(e as Error).message}
  finally{busy.value=false;pending.value=''}
}
async function cancel(){try{await request({action:'cancel',id:pending.value})}catch(e){error.value=(e as Error).message}}
onMounted(()=>{
  panel.value?.focus()
  try{
    const saved=JSON.parse(localStorage.getItem(storageKey)||'[]')
    if(Array.isArray(saved))history.value=saved.filter(s=>/^film-[0-9a-f-]{36}$/.test(s?.id))
  }catch{/* blank library */}
  if(initialModel){motionLocation();void useFile(initialModel);return}
  const take=new URLSearchParams(window.location.search).get('take')
  if(take&&/^film-[0-9a-f-]{36}$/.test(take))void open(take)
  else if(!humanStudio.value&&!structure.value)motionLocation()
})
onBeforeUnmount(()=>{alive=false;release()})
</script>
<style scoped>
.set,.proof[open]{display:grid;gap:10px;padding:12px 2px;font-size:13px}
.set .map{display:flex;position:relative;height:100px;background:linear-gradient(90deg,#4583f21c 1px,transparent 1px),linear-gradient(#4583f21c 1px,transparent 1px),#4583f20f;background-size:10% 25%;flex-direction:column;align-items:center;justify-content:space-between;touch-action:manipulation;cursor:crosshair;border:1px solid #4583f22e;color:inherit}
.map span{font-size:10px;opacity:.62}.map i{position:absolute;transform:translate(-50%,-50%);width:14px;height:14px;border:2px solid white;border-radius:50%;background:#1751ff;box-shadow:0 0 0 6px #1751ff22}
.set input{accent-color:#2864f8;min-width:0;max-width:44%}.set .prop{color:var(--accent,#2965ff);cursor:pointer}

.direction{--ink:#131e37;--quiet:#53617a;--blue:#204cdb;--edge:#dce1eb;--ring:#e4ecfa;--text-main:var(--ink);--text-muted:var(--quiet);--panel:#fff;--accent:var(--blue);font:14px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;letter-spacing:-.015em;color:var(--ink);position:fixed;inset:0;background:#f3f5fa;z-index:212;overflow:auto;display:flex;flex-direction:column;color-scheme:light;outline:none}
.direction *{box-sizing:border-box}
button,select,textarea{font:inherit;color:inherit;letter-spacing:inherit}
button,select{cursor:pointer;border-radius:10px;border:1px solid var(--edge);min-height:36px;padding:7px 11px;line-height:1.35;background:#fff;font-weight:550}
button{display:inline-flex;align-items:center;gap:7px;justify-content:center;white-space:nowrap;transition:background .16s,color .16s}
select{text-overflow:ellipsis;white-space:nowrap;overflow:hidden;max-width:200px;height:38px;line-height:36px;display:inline-block;appearance:none !important;-webkit-appearance:none !important;-moz-appearance:none !important;background-color:#fff;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%234b5a72' d='M2.4 4.2a.75.75 0 0 1 1.06.04L6 6.96l2.54-2.72a.75.75 0 1 1 1.1 1.02l-3.1 3.32a.75.75 0 0 1-1.08 0L2.36 5.26a.75.75 0 0 1 .04-1.06z'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 10px center;background-size:12px;padding:0 32px 0 11px}
select::picker-icon,select::-ms-expand{display:none}
button:hover:not(:disabled){background:#edf1fb;color:#1238ae}
button:disabled,select:disabled{opacity:.48;cursor:default}
button:focus-visible,select:focus-visible,textarea:focus{outline:2px solid #235af6;outline-offset:2px}
button.primary,.style[aria-pressed=true],button.play{background:var(--blue);border-color:transparent;color:white}
button.primary:hover:not(:disabled),button.play:hover:not(:disabled){background:#163ec5;color:white}
header,aside,.screen{background:white}
header,.row,.player,.timing,.verified{display:flex;align-items:center;gap:10px}
header{flex-shrink:0;border-bottom:1px solid var(--edge);padding:12px 20px;min-height:64px}
header strong{font-size:17px;white-space:nowrap;letter-spacing:-.04em}
.rule{height:20px;width:1px;background:var(--edge);margin:0 8px}
.filename{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;color:var(--quiet)}
.desk{flex:1;display:grid;grid-template-columns:minmax(0,1fr) clamp(304px,25vw,390px);gap:14px;padding:14px;min-height:600px}
.screen,aside{border:1px solid var(--edge);border-radius:20px;overflow:hidden;display:flex;flex-direction:column}
aside{padding:clamp(16px,1.6vw,26px);gap:19px;overflow:auto}
.studio{position:relative;isolation:isolate;flex:1;min-height:280px;background:#e9ebef}
.studio:not(.empty):after{pointer-events:none;content:'';position:absolute;inset:0;background:radial-gradient(ellipse at 50% 48%,transparent 37%,#31487812 110%)}
.studio :deep(.explore),.studio :deep(.viewport){height:100%;width:100%;position:absolute;inset:0;aspect-ratio:auto;border-radius:0}
.studio :deep(.viewport span){color:var(--quiet)}
.studio :deep(.viewport){background:#e9ebef}
.studio.empty{display:grid;place-items:center;background:radial-gradient(ellipse at center,#f7fcff 20%,transparent 73%),radial-gradient(#5679ad26 1px,transparent 1px) 0 0/21px 21px,linear-gradient(165deg,#eff3fc,#dfe6f3)}
.drop{text-align:center;padding:25px;max-width:455px}
.drop > svg{width:75%}
h1,h2{letter-spacing:-.05em;line-height:1.05;margin:4px 0 12px;font-weight:650}
h1{font-size:clamp(28px,2.65vw,45px)}
h2{font-size:27px;overflow-wrap:anywhere}
p{color:var(--quiet);margin:0 0 13px}
.drop p{max-width:315px;margin:0 auto 26px}
.drop button,.drop select{vertical-align:middle;min-height:44px;margin:4px}
.drop button{height:44px;padding:0 16px}
.drop select{height:44px;padding:0 32px 0 14px;line-height:42px}
small,.hint{font-size:12px;color:var(--quiet);line-height:1.45}
.drop small{display:block;margin-top:12px}
.badge,.reset,.progress{position:absolute;top:14px;z-index:1;backdrop-filter:blur(12px);border-radius:30px;background:#ffffffcf;color:#233752;border:1px solid #ffffff89;padding:8px 13px;font-size:12px}
.badge{left:16px;display:flex;gap:7px;align-items:center;white-space:pre}
.badge i{width:7px;height:7px;border-radius:50%;background:#376cf3}
.reset{right:16px}
.progress{background:#15274ae8;top:auto;bottom:16px;left:50%;transform:translateX(-50%);white-space:nowrap;color:#fff;max-width:92%;overflow:hidden;text-overflow:ellipsis}
.cut{padding:14px 20px 16px}
.play{border-radius:50%;width:38px;height:38px;padding:0;flex:none}
.player input{flex:1;min-width:36px;accent-color:var(--blue);cursor:ew-resize}
time,.track span,.timing{font-size:12px;font-variant-numeric:tabular-nums}
time span{color:var(--quiet)}
.track{position:relative;display:flex;gap:3px;margin:15px 0}
.track button{position:relative;flex-direction:column;align-items:flex-start;background:#e2ebff;border:none;gap:2px;color:#2b4d96;text-transform:capitalize;overflow:hidden;min-width:0;min-height:62px;padding:8px}
.track button:nth-child(even){background:#d9f0ed;color:#125e5c}
.track button[aria-pressed=true]{box-shadow:inset 0 0 0 2px var(--blue)}
.track button.fixed{background:repeating-linear-gradient(-45deg,#223358,#223358 4px,#2c3d60 4px,#2c3d60 7px);color:white}
.track:after{content:'';position:absolute;left:var(--progress);top:-5px;bottom:-5px;width:2px;background:#fc592b;pointer-events:none;box-shadow:0 0 0 1px white}
.timing button{min-width:36px}
.timing b{text-transform:capitalize}
.timing small{margin-left:5px}
.eyebrow{color:var(--blue);font-size:11px;text-transform:uppercase;font-weight:700;letter-spacing:.14em}
.version{padding-bottom:18px;border-bottom:1px solid var(--edge)}
.version .row button{font-size:12px;border:0;background:#f5f7ff}
.spec{font-size:13px}
.verified{font-size:12px;color:#086753;margin-top:11px;gap:5px}
.line{color:var(--ink);font-size:15px;max-height:86px;overflow:auto;margin-bottom:6px;overflow-wrap:anywhere}
.version small{display:block}
form{display:grid;gap:14px}
textarea{border-radius:14px;background:#f6f8fc;resize:vertical;width:100%;padding:14px;border:1px solid var(--edge);min-height:96px;font-size:16px}
.expression{display:grid;gap:7px}.expression label,.sign{display:flex;align-items:center;justify-content:space-between;gap:10px}.sign input{min-width:0;flex:1;width:8em;padding:7px 9px;border-radius:9px;font:inherit;background:transparent;color:inherit;border:1px solid #8b97ac75}
.cues{display:flex;flex-wrap:wrap;gap:5px}
.cues button,.style{font-size:12px;min-height:31px;border-radius:24px}
.row{justify-content:space-between;font-size:13px;font-weight:600}
.mode button{flex:1}.mode [aria-pressed=true]{background:#e5eeff;color:#1238ad;border-color:#9ab8ff}
.row select{font-weight:500;max-width:58%}
.hint{margin:0}
.rhythm{font-size:13px;color:var(--quiet)}
.source-mode{margin-bottom:18px}
.bones{margin:0 0 14px;color:var(--blue)}
.bones[aria-pressed=true]{background:#e9f1ff;border-color:#90affe}
.fit{display:grid;gap:6px;margin-bottom:10px;padding:14px;border-radius:12px;background:#edf6ff;color:#19408e}
.rhythm summary{cursor:pointer}
.rhythm input{max-width:100%}
.wide{width:100%;min-height:46px;border-radius:14px;font-size:15px}
[role=alert]{color:#982e23;font-size:13px;overflow-wrap:anywhere;margin:0}
@media(min-width:821px) and (max-height:800px){
  .desk{min-height:480px;grid-template-rows:minmax(0,1fr);padding:9px}
  .cut{padding:10px 14px}
  .track{margin:9px 0}
  .track button{min-height:46px}
  aside{padding:16px;gap:13px}
  .version{padding-bottom:10px}
}
@media(max-width:820px){
  header{padding:9px 12px;flex-wrap:wrap;gap:6px}
  header strong{font-size:15px}
  .filename,.rule{display:none}
  .back{padding:6px}
  header select{flex:1;max-width:none;min-width:90px;font-size:12px;width:100px}
  .desk{display:block;padding:8px;min-height:auto}
  .studio{height:clamp(250px,41dvh,430px);min-height:0;flex:auto}
  .drop{padding:12px}
  .drop > svg{width:150px}
  .drop p{margin-bottom:10px}
  .drop small{display:none}
  .drop select{max-width:145px}
  .cut{padding:9px}
  .player{gap:5px}
  .style{padding:0 8px;min-height:36px}
  .track{margin:9px 0}
  .track button{padding:5px;min-height:52px;font-size:12px}
  .track strong{max-width:100%;text-overflow:ellipsis;overflow:hidden}
  .timing small,time span{display:none}
  .timing{flex-wrap:wrap;gap:6px}
  .timing button{min-height:38px}
  aside{margin-top:8px;overflow:visible}
  .version{padding:0 0 10px}
  h2{font-size:21px}
}
</style>

<style>
/* Native Dark Mode support for Direct Motion Studio (scoped strictly to direct Motion children so FilmStage/CharacterStudio/StructureStudio keep their own styles) */
html[data-theme="dark"] .direction.direction{--ink:#eef2fb;--quiet:#94a3b8;--blue:#3b82f6;--edge:#243044;--ring:#1d3257;--panel:#121926;background:#0b101b;color:var(--ink);color-scheme:dark}
html[data-theme="dark"] .direction.direction > header,
html[data-theme="dark"] .direction.direction > .desk > aside,
html[data-theme="dark"] .direction.direction > .desk > .screen{background:#121926}
html[data-theme="dark"] .direction.direction > header button,
html[data-theme="dark"] .direction.direction > .desk button,
html[data-theme="dark"] .direction.direction > .desk textarea{background:#192233;color:#eef2fb;border-color:#2b384f}
html[data-theme="dark"] .direction.direction > header select,
html[data-theme="dark"] .direction.direction > .desk select{background-color:#192233;color:#eef2fb;border-color:#2b384f;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%2394a3b8' d='M2.4 4.2a.75.75 0 0 1 1.06.04L6 6.96l2.54-2.72a.75.75 0 1 1 1.1 1.02l-3.1 3.32a.75.75 0 0 1-1.08 0L2.36 5.26a.75.75 0 0 1 .04-1.06z'/%3E%3C/svg%3E")}
html[data-theme="dark"] .direction.direction > header button:hover:not(:disabled),
html[data-theme="dark"] .direction.direction > .desk button:hover:not(:disabled){background:#1d3257;color:#93c5fd;border-color:#3b66b8}
html[data-theme="dark"] .direction.direction > header button.primary,
html[data-theme="dark"] .direction.direction > .desk button.primary,
html[data-theme="dark"] .direction.direction > .desk .style[aria-pressed=true],
html[data-theme="dark"] .direction.direction > .desk button.play{background:#2563eb;border-color:transparent;color:#ffffff}
html[data-theme="dark"] .direction.direction > header button.primary:hover:not(:disabled),
html[data-theme="dark"] .direction.direction > .desk button.primary:hover:not(:disabled),
html[data-theme="dark"] .direction.direction > .desk button.play:hover:not(:disabled){background:#1d4ed8;color:#ffffff}
html[data-theme="dark"] .direction.direction > .desk .studio{background:#151d2e}
html[data-theme="dark"] .direction.direction > .desk .studio.empty{background:radial-gradient(ellipse at center,#182640 20%,transparent 73%),radial-gradient(#60a5fa26 1px,transparent 1px) 0 0/21px 21px,linear-gradient(165deg,#0f172a,#0b101b)}
html[data-theme="dark"] .direction.direction > .desk .badge,
html[data-theme="dark"] .direction.direction > .desk .reset{background:rgba(15,23,42,.86);color:#e2e8f0;border-color:rgba(148,163,184,.22)}
html[data-theme="dark"] .direction.direction > .desk .mode [aria-pressed=true],
html[data-theme="dark"] .direction.direction > .desk .bones[aria-pressed=true]{background:#1d3257;color:#93c5fd;border-color:#3b66b8}
html[data-theme="dark"] .direction.direction > .desk .version .row button{background:#192233;color:#cbd5e1}
html[data-theme="dark"] .direction.direction > .desk .track button{background:#1b2c4e;color:#93c5fd}
html[data-theme="dark"] .direction.direction > .desk .track button:nth-child(even){background:#133538;color:#5eead4}
html[data-theme="dark"] .direction.direction > .desk .fit{background:rgba(59,130,246,.16);color:#93c5fd}
html[data-theme="dark"] .direction.direction > .desk .verified{color:#6ee7b7}
html[data-theme="dark"] .direction.direction > .desk [role=alert]{color:#fda4af}
</style>
