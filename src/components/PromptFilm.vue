<template>
  <div class="film-pane">
    <form v-if="!job" @submit.prevent="start">
      <div class="slate">
        <div class="length" aria-label="Output">
          <button type="button" :aria-pressed="!screenOnly&&output==='scene'" @click="screenOnly=false;output='scene'">{{tr('Scene')}}</button>
          <button type="button" :aria-pressed="!screenOnly&&output==='film'" @click="screenOnly=false;output='film'">{{tr('Scene + film')}}</button>
          <button type="button" :aria-pressed="screenOnly" @click="screenOnly=true">{{tr('Screen a cut')}}</button>
        </div>
        <div v-if="!screenOnly" class="length" aria-label="Duration">
          <button v-for="n in [3,10]" :key="n" type="button" :aria-pressed="seconds===n" @click="seconds=n">
            {{n===3?tr('3s study'):tr('10s')}}
          </button>
        </div>
      </div>
      <p v-if="parent&&!screenOnly">{{tr("Creating a new version. The selected model receives the editable source. The previous version stays intact.")}} <button type="button" @click="parent=undefined">{{tr("Start fresh")}}</button></p>
      <div v-if="screenOnly" class="reels">
        <label v-for="(title,i) in ['Your cut','Reference · optional']" :key="i">
          <input type="file" accept="video/mp4,.mp4" @change="selectFilm($event,i)"/>
          <b>{{tr(title)}}</b><span>{{movies[i]?.name||tr('Choose MP4')}}</span>
          <button v-if="movies[i]" type="button" @click.prevent="movies[i]=null">{{tr('Remove')}}</button>
        </label>
        <p>{{tr('Up to 30s, 900 frames and 128 MiB per clip. Match the starting point and length. Both clips stay in this local project.')}}</p>
      </div>
      <slot v-else/>
      <textarea v-model="prompt" rows="4" required maxlength="2400" :aria-label="tr('Describe your film')"
        :placeholder="screenOnly?tr('What matters most in this cut? Describe the intention or ask for a critique…'):tr('Describe a place, a subject, what happens and how it should feel…')"
        @keydown.meta.enter.prevent="start" />
      <div class="action">
        <DesktopPicker :catalog :invite="!catalog.model" :photos="true" :disabled="sending||catalog.state.initializing" @change="error=''"/>
        <button type="submit" :disabled="!ready" class="launch">{{tr(sending?'Connecting…':screenOnly?'Review cut':output==='scene'?'Create scene':'Create film')}} <Icon name="arrow-right"/></button>
      </div>
      <div class="monitor">
        <label v-if="output==='film'&&!screenOnly"><input type="checkbox" v-model="monitor"/>{{tr('Check motion and sound during production and screen the final cut')}}</label>
        <label><input type="checkbox" v-model="creative"/>{{tr('Use saved creative preferences for this brief')}}</label>
      </div>
      <details v-if="!screenOnly&&available.length&&!parent" class="notes">
        <summary>{{tr('Use existing models')}} · {{pins.length}}</summary>
        <p>{{tr('Choose an action or let the director decide. The model sees node and clip names, rest poses, dimensions and rendered views.')}}</p>
        <input class="search" v-model="filter" type="search" placeholder="Filter projects" aria-label="Filter projects" />
        <div class="pin-list">
          <label v-for="p in filtered" :key="p.id"><input type="checkbox" v-model="pins" :value="p.id" :disabled="pins.length>=8&&!pins.includes(p.id)"/>{{p.displayName||p.name}} · {{p.workspace}}</label>
        </div>
        <section class="pin-action" v-for="id in pins" :key="id">
          <b>{{available.find(p=>p.id===id)?.displayName||available.find(p=>p.id===id)?.name}}</b>
          <span v-if="!actions[id]">{{tr('Reading actions…')}}</span>
          <span v-else-if="actions[id].error" role="alert">{{actions[id].error}}</span>
          <template v-else-if="actions[id].clips.length">
            <label>{{tr('Action')}}<select v-model="actions[id].clip">
              <option value="">{{tr('Let the director choose')}}</option>
              <option v-for="clip in actions[id].clips" :key="clip" :value="clip">{{clip}}</option>
            </select></label>
            <template v-if="actions[id].clip">
              <label>{{tr('Start')}}<input v-model.number="actions[id].start_s" type="number" min="0" :max="seconds-.05" step=".05" required/> s</label>
              <label>{{tr('Speed')}}<select v-model.number="actions[id].speed"><option v-for="n in [.25,.5,.75,1,1.25,1.5,2,3,4]" :key="n" :value="n">{{n}}×</option></select></label>
              <label><input type="checkbox" v-model="actions[id].locked"/>{{tr('Keep this movement and its placement across takes')}}</label>
            </template>
          </template>
          <span v-else>{{tr('No named clips · direct movement in your brief')}}</span>
        </section>
      </details>
      <details v-if="!screenOnly" @toggle="getNotes" class="notes">
        <summary>{{tr("Use design notes")}} · {{selected.length}} {{tr('selected')}}</summary>
        <label><input type="checkbox" v-model="recall"/>{{tr("Apply verified personal finishes and swing damping locally when available")}}</label>
        <p v-if="!suggestions.length">{{notesMessage}}</p>
        <label v-for="s in suggestions" :key="s"><input type="checkbox" v-model="selected" :value="s" />{{s}}</label>
      </details>
    </form>
    <p v-if="!job" class="caption">
      <template v-if="!screenOnly">{{tr('Two visual studies and an art direction review before export.')}} {{output==='film'?((seconds===3?'768 × 432':'1280 × 720')+' · 24 fps'):'GLB'}}. </template>
      <template v-if="screenOnly||output==='film'&&monitor">{{tr('The director receives frame sheets and local audio analysis.')}}</template><br>
      {{catalog.provider || tr('Your model')}} {{tr('receives your brief and selected evidence.')}} {{creative?tr('Includes project and personal direction.'):''}} {{tr('Up to')}} {{screenOnly?2:monitor&&output==='film'?9:8}} {{tr('model calls. Charges may apply.')}}
    </p>
    <article v-else>
      <div class="slate"><strong>{{job.title||tr('New film')}}</strong><time>{{elapsed}}</time></div>
      <SceneExplore :key="job.id" :primary-take="job.actions?.filter(a=>a.options?.length>1).length===1?job.actions?.find(a=>a.options?.length>1)?.clip:undefined" @clip="chosenClip=$event" v-if="job.status==='ready'&&job.entry&&(job.output==='scene'||view==='scene')" :entry="job.entry" :src="media('scene')" :animated="job.animated"/>
      <div v-else-if="job.status==='ready'" class="preview" :class="{paired:together}">
        <figure v-if="together">
          <video ref="other" :src="media('reference')" aria-label="Reference cut" muted playsinline preload="auto" @loadedmetadata="follow(true)"/>
          <figcaption>{{tr('Reference')}} · {{tr('Muted')}}</figcaption>
        </figure>
        <figure>
          <video ref="player" :key="view" :src="media(view)" controls loop playsinline preload="auto"
            @timeupdate="follow(false)" @playing="follow(true)" @seeked="follow(true)" @pause="follow(true)" @waiting="other?.pause()"/>
          <figcaption v-if="job.screening?.referenceSha">{{tr(view==='reference'?'Reference':'Your cut')}} · {{time.toFixed(2)}}s</figcaption>
        </figure>
      </div>
      <img v-else-if="job.preview" :src="media('preview')+'&v='+job.preview" alt="Shot studies" />
      <div v-else-if="job.status==='running'" class="waiting"><Icon name="film" :size="40"/></div>
      <section class="shot-note" v-if="pickedNote&&job.screening&&view!=='scene'">
        <div>
          <button type="button" :aria-label="tr('Previous note')" :disabled="noteIndex===0" @click="selectNote(noteIndex-1)">‹</button>
          <span>{{noteIndex+1}} / {{job.screening.notes.length}} · {{pickedNote.at.toFixed(2)}}s · {{tr(pickedNote.priority)}}</span>
          <button type="button" :aria-label="tr('Next note')" :disabled="noteIndex===job.screening.notes.length-1" @click="selectNote(noteIndex+1)">›</button>
          <button type="button" :aria-label="tr('Hide note')" @click="noteIndex=-1">×</button>
        </div>
        <p aria-live="polite">{{pickedNote.change}}</p>
        <details :key="noteIndex"><summary>{{tr('Observation')}}</summary><p>{{pickedNote.seen}}</p></details>
      </section>
      <p v-if="job.treatment&&job.status==='running'&&!job.director&&!job.changes?.length" class="verdict">{{job.treatment.intent}}</p>
      <p v-if="job.status==='running'&&!job.director&&(job.redirect||job.changes?.length)" class="verdict">{{job.redirect||job.changes?.at(-1)?.critique}}</p>
      <div role="status" class="message" :class="{danger:job.status==='failed'}">
        {{tr(job.message)}} <span v-if="job.status==='running'&&job.frames"> · {{job.traced}} / {{job.frames}}</span>
      </div>
      <progress v-if="job.status==='running'" :value="job.frames?job.traced:undefined" :max="job.frames||1"/>
      <p>{{job.provider}} · {{job.model}} {{job.effort}} · {{job.seconds}}s
        <span v-if="job.calls"> · {{job.calls}} {{tr(job.calls===1?'model call':'model calls')}}</span><span v-if="job.frames"> · {{tr('Viewport')}} {{job.realtime}} / {{job.frames}}</span></p>
      <div class="recovery" v-if="job.canFinish && job.status!=='running'">
        <p>{{tr('The reviewed design is saved. Finish it locally without new model calls.')}}</p>
        <button class="launch" type="button" :disabled="sending" @click="post({action:'finish',id:job.id,consent:true})">{{tr('Finish saved take')}}</button>
        <a :href="media('scene')" :download="job.title+'.glb'">{{tr('Download 3D')}}</a>
      </div>
      <section class="motion-style" v-if="job.status==='ready'&&job.performanceHash&&(job.output==='scene'||view==='scene')&&job.actions?.length">
        <div v-for="a in job.actions" :key="a.actor">
          <span><b>{{a.actor}}</b> · {{currentTake(a).label}} · {{a.duration.toFixed(2)}} s</span>
          <button type="button" v-if="a.options?.length>1&&!savedStyle&&!stylePending" @click="motionChoice('saveMotion',a)">{{tr('Remember this movement style in this workspace')}}</button>
        </div>
        <small v-if="job.actions?.some(a=>a.options?.length>1)">{{tr('Previewing a take keeps your film unchanged. Remembering saves timing preferences only.')}}</small>
        <button type="button" v-if="savedStyle" :disabled="stylePending" @click="motionChoice('forgetMotion')">{{tr('Forget saved style')}} · {{savedStyle.take==='take_alert'?tr('Alert'):tr('Measured')}}</button>
        <p v-if="styleError" role="alert">{{styleError}}</p>
      </section>
      <p v-if="job.director?.uncertain?.length" class="verdict"><b>{{tr('Needs your judgement')}}</b> {{job.director.uncertain.join(' · ')}}</p>
      <p v-if="job.director?.missed?.length" class="verdict"><b>{{tr('Draft · revision recommended')}}</b> {{job.director.missed.join(' · ')}}</p>
      <div class="action">
        <template v-if="job.status==='ready'">
          <button v-if="job.entry&&job.output!=='scene'" type="button" @click="view=view==='scene'?'film':'scene'">{{tr(view==='scene'?'Play film':'Explore 3D')}}</button>
          <button v-if="job.screening?.referenceSha&&view==='film'" type="button" :aria-pressed="together" @click="together=!together">{{tr(together?'Single view':'Side by side')}}</button>
          <button v-if="job.screening?.referenceSha&&!together" type="button" @click="swap">{{tr(view==='film'?'Compare reference':'Back to cut')}}</button>
          <button v-if="job.output==='film'&&view!=='scene'" type="button" @click="view=view==='film'?'reveal':'film'">{{tr(view==='film'?'Compare viewport':'Clean film')}}</button>
          <a v-if="job.output!=='scene'&&view!=='scene'" :href="media(view)" :download="job.title+'.mp4'">{{tr('Download')}}</a>
          <button v-if="job.sourceHash" type="button" @click="revise">{{tr("Direct a revision")}}</button>
          <button v-if="job.project" type="button" @click="$emit('open',job.project)">{{tr('Open project')}}</button>
          <button v-if="job.output!=='screening'" type="button" class="launch" @click="$emit('edit',job.id)">{{tr(job.output==='scene'?'Edit shots':'Edit film')}} <Icon name="arrow-right"/></button>
        </template>
        <button v-if="job.status==='running'" :disabled="sending" type="button" @click="cancel">{{tr('Cancel')}}</button>
        <button v-else type="button" @click="clear">{{tr(job.status==='ready'?'New creation':'Back to prompt')}}</button>
      </div>
      <p v-if="job.screeningError" class="danger">{{tr("Screening incomplete")}} · {{job.screeningError}}</p>
      <DirectorReview v-if="job.status==='ready'&&job.screening?.verdict" :id="job.id" :review="job.screening" :time="time" @seek="jump" @listen="listen" @select="selectNote"/>
      <details class="direction" v-if="job.director">
        <summary>{{tr('Art direction')}} · {{tr('Take')}} {{job.director.choice}}</summary>
        <section v-if="job.director.treatment" class="brief-read">
          <small>{{job.director.treatment.practices.join(' · ')}}</small>
          <p>{{job.director.treatment.intent}}</p>
          <ul><li v-for="tip in job.director.treatment.techniques" :key="tip">{{tip}}</li></ul>
        </section>
        <p class="verdict">{{job.director.decision}}</p>
        <div v-for="(proof,i) in picked" :key="i" class="reading">
          <button v-if="job.status==='ready'&&job.output==='film'" type="button" @click="jump(proof.seconds)" :aria-label="tr('Show frame')+' '+proof.seconds+'s'">
            {{proof.seconds.toFixed(2)}}s
          </button>
          <p><b>{{proof.met?'':proof.met===null?tr('Unverified')+' · ':tr('Needs work')+' · '}}{{proof.goal}}</b> {{proof.observation}}</p>
        </div>
        <p v-if="job.redirect"><b>{{tr('Why the director asked for another take')}}</b> {{job.redirect}}</p>
        <p v-for="change in job.changes" :key="change.take"><b>{{tr('Direction for take')}} {{change.take}}</b> {{change.critique}}</p>
        <figure v-for="(n,i) in job.director.order" :key="n">
          <a :href="media('take'+n)" target="_blank" rel="noopener"><img loading="lazy" :src="media('take'+n)" :alt="'Take '+n"/></a>
          <figcaption><b>{{tr('Take')}} {{n}} {{job.director.choice===n?' · '+tr('Selected'):''}}</b> {{i?job.director.b:job.director.a}}</figcaption>
        </figure>
        <p>{{job.director.limitations}}</p>
      </details>
      <div class="action files" v-if="job.entry&&job.status==='ready'">
        <a :href="media('scene')" :download="job.title+'.glb'">{{job.actions?.some(a=>(a.options?.length||0)>1)?tr('All takes'):tr('3D file')}} · GLB</a>
        <a :href="media('source')" :download="job.title+'.json'">{{tr('Editable source')}}</a>
      </div>
    </article>
    <p role="alert" class="danger" v-if="!job&&(errorText||catalog.model?.images===false)">{{errorText||tr('Choose a vision model to review the scene.')}}</p>
    <p role="alert" class="danger" v-if="error||(!job&&catalog.state.error)">{{error||catalog.state.error}}</p>
    <button type="button" v-if="error&&saved" @click="poll">{{tr('Reconnect')}}</button>
  </div>
</template>
<script setup lang="ts">
import {nextTick} from "vue"
import {ref,computed,onMounted,onBeforeUnmount,watch,defineAsyncComponent} from 'vue'
import {tr} from '../i18n'
import type {useDesktopModels} from '../utils/desktopModels'
import DirectorReview,{type Screening} from './DirectorReview.vue'
import Icon from './StudioIcon.vue'
import DesktopPicker from './DesktopPicker.vue'

import type {ReferenceFrame} from '../utils/generationMedia'
import type {ProjectSummary} from '../types'
const SceneExplore=defineAsyncComponent(()=>import('./SceneExplore.vue'))
const {catalog,frames,subjects,busy,projects,errorText}=defineProps<{catalog:ReturnType<typeof useDesktopModels>;frames:ReferenceFrame[];subjects:string[];busy:boolean;projects?:ProjectSummary[];errorText?:string}>()
const screenOnly=ref(false),monitor=ref(true),creative=ref(false),time=ref(0)
const movies=ref<(File|null)[]>([null,null])
function selectFilm(e:Event,i:number){
  const input=e.target as HTMLInputElement
  const f=input.files?.[0]
  if(f&&f.size<=128*1024**2){movies.value[i]=f;error.value=''}
  else if(f)error.value=tr('Choose a film under 128 MiB.')
  input.value=''
}
const output=ref<'scene'|'film'>('film'),filter=ref(''),pins=ref<string[]>([])
type Actions={clips:string[];digest:string;clip:string;speed:number;start_s:number;locked:boolean;error?:string}
const actions=ref<Record<string,Actions>>(Object.create(null))
watch(pins,ids=>{
  for(const id of Object.keys(actions.value))if(!ids.includes(id))delete actions.value[id]
  for(const id of ids)if(!actions.value[id])void loadActions(id)
})
async function loadActions(id:string){
  const mtime=available.value.find(p=>p.id===id)?.primaryGlbMtimeMs
  const init={clip:'',speed:1,start_s:0,locked:false}
  try{
    const res=await fetch('/api/prompt-film',{method:'POST',headers:{'Content-Type':'application/json','X-Bluedraft-Build':'1'},
      body:JSON.stringify({action:'pinActions',pin:{id,mtime}})})
    const data=await res.json()
    if(!res.ok)throw Error(data.error||tr('Cannot read this model'))
    if(pins.value.includes(id))actions.value[id]={...data,...init}
  }catch(e){
    if(pins.value.includes(id))actions.value[id]={...init,clips:[],digest:'',error:(e as Error).message}
  }
}
function linkedAction(id:string){
  const a=actions.value[id]
  if(!a?.clip)return {}
  return {digest:a.digest,performance:{clip:a.clip,start_s:a.start_s,speed:a.speed,locked:a.locked}}
}
const available=computed(()=>(projects||[]).filter(p=>p.primaryGlbUrl&&p.primaryGlbMtimeMs&&!p.archived))
const filtered=computed(()=>available.value.filter(p=>[p.name,p.workspace,p.displayName].join(' ').toLowerCase().includes(filter.value.toLowerCase())))
defineEmits<{edit:[id:string];open:[id:string]}>()
const prompt=defineModel<string>({required:true})
const parent=ref<string>()
type Treatment={practices:string[];intent:string;techniques:string[]}
type Evidence={seconds:number;met:boolean|null;observation:string}
type ActorMove={actor:string;clip:string;duration:number;options:{id:string;label:string}[]}
type Film={performanceHash?:string;actions?:ActorMove[];screening?:Screening;screeningError?:string;treatment?:Treatment;canFinish?:boolean;sourceHash?:string;id:string;title:string;started:number;finished?:number;seconds:number;status:string;message:string;
  provider:string;model:string;effort?:string;traced:number;frames?:number;realtime:number;preview?:string;calls?:number;project?:string;output?:string;animated?:boolean;
  redirect?:string;changes?:{take:number;critique:string}[]
  entry?:{eye:number[];target:number[];fov:number};director?:{treatment?:Treatment;uncertain?:string[];missed?:string[];checks?:{a:Evidence;b:Evidence;goal:string}[];order:number[];choice:number;a:string;b:string;decision:string;limitations:string}}
const job=ref<Film>(),seconds=ref(10),error=ref(""),sending=ref(false),view=ref('film'),now=ref(Date.now())
const player=ref<HTMLVideoElement>(),other=ref<HTMLVideoElement>(),together=ref(false)
const noteIndex=ref(-1)
const chosenClip=ref('Performance'),savedStyle=ref<{id:string;take:string}>(),styleError=ref(''),stylePending=ref(false)
function currentTake(a:ActorMove){
  const id=chosenClip.value.startsWith(a.actor+' / ')?chosenClip.value.split(' / ')[1]:a.clip
  return a.options?.find(o=>o.id===id)??{id:a.clip,label:a.clip}
}
let styleSeq=0
async function motionChoice(action:string,a?:ActorMove){
  const state=job.value
  if(!state?.performanceHash)return
  const seq=++styleSeq
  styleError.value='';stylePending.value=true
  try{
    const res=await fetch('/api/prompt-film',{method:'POST',headers,body:JSON.stringify({
      action,id:state.id,hash:state.performanceHash,actor:a?.actor,take:a&&currentTake(a).id,
      consent:action!=='listMotion',choice:savedStyle.value?.id})})
    const data=await res.json()
    if(!res.ok)throw Error(data.error||'Could not save style')
    if(seq===styleSeq)savedStyle.value=data.choices[0]
  }catch(e){if(seq===styleSeq)styleError.value=String(e)}
  finally{if(seq===styleSeq)stylePending.value=false}
}
watch(()=>job.value?.status==='ready'?job.value.id:undefined,()=>{
  styleSeq++;savedStyle.value=undefined;styleError.value='';stylePending.value=false;chosenClip.value='Performance'
  if(job.value?.status==='ready'&&job.value.actions?.some(a=>a.options?.length>1))void motionChoice('listMotion')
})
const pickedNote=computed(()=>job.value?.screening?.notes[noteIndex.value])
async function selectNote(index:number){
  const n=job.value?.screening?.notes[index]
  if(n){
    noteIndex.value=index
    await jump(n.at)
    player.value?.closest('.preview')?.scrollIntoView({block:'start'})
  }
}
function follow(force:boolean){
  const v=player.value,w=other.value
  if(!v)return
  time.value=v.currentTime
  if(!w||!w.readyState)return
  if(force||Math.abs(v.currentTime-w.currentTime)>.04)w.currentTime=Math.min(w.duration,v.currentTime)
  w.playbackRate=v.playbackRate
  if(v.paused||v.ended)w.pause()
  else if(w.paused)void w.play().catch(()=>{if(!v.paused)v.pause()})
}
const picked=computed(()=>{
  const d=job.value?.director
  if(!d)return []
  const key=d.choice===d.order[0]?'a':'b'
  return (d.checks||[]).map(c=>({goal:c.goal,...c[key]}))
})
async function listen(seconds:number){
  view.value='film'
  await jump(seconds)
  try{await player.value?.play()}catch{error.value=tr('Use Play to audition this cue.')}
}
async function swap(){
  const seconds=player.value?.currentTime||0
  player.value?.pause()
  view.value=view.value==='film'?'reference':'film'
  await jump(seconds)
}
async function jump(seconds:number){
  if(view.value==='scene')view.value='film' 
  await nextTick()
  const v=player.value
  if(!v)return
  v.pause()
  v.currentTime=seconds
  v.scrollIntoView({block:'center'})
}
const recall=ref(false)
const suggestions=ref<string[]>([]),selected=ref<string[]>([]),notesMessage=ref("")
const ready=computed(()=>!job.value&&!sending.value&&!!catalog.model&&catalog.model.images!==false&&(screenOnly.value?!!movies.value[0]:!busy)&&!catalog.invalidEffort&&!!prompt.value.trim())
const key='bluedraft.film.latest'
const saved=ref(sessionStorage.getItem(key))
const url='/api/prompt-film'
const headers={'Content-Type':'application/json','X-BlueDraft-Build':'1'}
const elapsed=computed(()=>{
  const n=job.value?Math.max(0,Math.round(((job.value.finished||now.value)-job.value.started)/1000)):0
  return Math.floor(n/60)+'m '+String(n%60).padStart(2,'0')+'s'
})
const media=(type:string)=>url+'?id='+encodeURIComponent(saved.value||'')+'&media='+type
let timer:number|undefined,alive=true
watch(prompt,()=>{suggestions.value=[];selected.value=[];notesMessage.value=tr('Reopen to search for this prompt.')})
async function getNotes(ev:Event){
  if(!(ev.target as HTMLDetailsElement).open)return
  const query=prompt.value.trim()
  if(!query){notesMessage.value=tr('Write your prompt first.');return}
  notesMessage.value=tr('Looking for local notes…')
  try{
    const r=await fetch('/api/brain/brief',{method:'POST',headers,body:JSON.stringify({query,scope:'live',discover:false,photoCheck:false,taxonomy:['designs'],objective:'original_design'})})
    if(!r.ok)throw Error()
    const data=await r.json()
    if(query!==prompt.value.trim())return
    const rows=[...(data.assumedDefaults||[]),...(data.reusablePatterns||[]),...(data.riskAlerts||[])]
    suggestions.value=[...new Set<string>(rows.filter(p=>['confirmed_by_user','verified'].includes(p?.confidence)&&typeof p.summary==='string'&&p.summary.length<=665).map(p=>p.summary))].slice(0,6)
    selected.value=selected.value.filter(s=>suggestions.value.includes(s))
    notesMessage.value=tr('No verified notes for this brief.')
  }catch{notesMessage.value=tr('Local notes unavailable. You can still create a film.')}
}
function revise(){
  const base=job.value
  if(!base)return
  clear()
  parent.value=base.id;seconds.value=base.seconds;output.value=base.output==='scene'?'scene':'film'
  pins.value=[]
  const screen=base.screening
  prompt.value=screen?.verdict==='revise'?[screen.protect,...screen.notes.filter(n=>n.priority!=='keep').map(n=>n.at+'s · '+n.change)].join('\n').slice(0,2400):''
}
function clear(){
  noteIndex.value=-1
  together.value=false
  if(job.value?.status==='ready'){movies.value=[null,null];time.value=0}
  window.clearTimeout(timer);job.value=undefined;saved.value=null;sessionStorage.removeItem(key);error.value='';view.value='film'
}
async function poll(){
  if(!saved.value||!alive)return
  window.clearTimeout(timer)
  try{
    const res=await fetch(url+'?id='+encodeURIComponent(saved.value),{headers})
    const data=await res.json()
    if(!res.ok){if(res.status===404||res.status===400)clear();throw Error(data.error)}
    if(!alive)return
    job.value=data;now.value=Date.now();error.value=''
    if(data.status==='running')timer=window.setTimeout(poll,1050)
  }catch(e){error.value=(e as Error).message}
}
async function post(body:object){
  sending.value=true
  try{
    const r=await fetch(url,body instanceof Blob?{method:'POST',headers:{...headers,'Content-Type':'application/octet-stream'},body}:{method:'POST',headers,body:JSON.stringify(body)})
    const data=await r.json()
    if(!r.ok)throw Error(data.error)
    parent.value=undefined;job.value=data;saved.value=data.id;sessionStorage.setItem(key,data.id)
    await poll()
  }catch(e){error.value=(e as Error).message}finally{sending.value=false}
}
function start(){
  if(!ready.value)return
  if(screenOnly.value){
    const clips=movies.value.filter((f):f is File=>!!f)
    const head=new Uint8Array(65536).fill(32)
    head.set(new TextEncoder().encode(JSON.stringify({action:'screen',prompt:prompt.value,consent:true,
      creative:creative.value,provider:catalog.provider,model:catalog.model?.id,effort:catalog.effort||undefined,sizes:clips.map(f=>f.size)})))
    return post(new Blob([head,...clips],{type:'application/octet-stream'}))
  }
  return post({action:'start',screen:monitor.value&&output.value==='film',creative:creative.value,parent:parent.value,output:output.value,
    references:frames.map((r,i)=>({dataUrl:r.dataUrl,note:subjects[i]||''})),
    pins:pins.value.map(id=>({id,...linkedAction(id),mtime:available.value.find(p=>p.id===id)?.primaryGlbMtimeMs})),prompt:prompt.value,seconds:seconds.value,notes:selected.value,recall:recall.value,
    provider:catalog.provider,model:catalog.model?.id,effort:catalog.effort||undefined,consent:true})
}
function cancel(){return post({action:'cancel',id:saved.value})}
onMounted(poll)
onBeforeUnmount(()=>{alive=false;window.clearTimeout(timer)})
</script>
<style scoped>
.motion-style{display:grid;gap:6px;padding:8px 0;font-size:13px}.motion-style>div{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}.motion-style button{font-size:12px;padding:7px 10px;white-space:normal}.motion-style small{color:var(--text-muted)}
.monitor{font-size:13px;margin-top:16px}.monitor input{accent-color:#305ffc}
.reels{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;font-size:13px;margin-bottom:12px}
.reels p{grid-column:1/-1;margin:0}.reels label{position:relative;border-radius:14px;background:var(--ring);display:grid;grid-template-columns:minmax(0,1fr);padding:14px;align-content:center;margin:0}
.reels span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--text-muted)}
.reels input{position:absolute;opacity:0;height:1px;width:1px}.reels label:focus-within{outline:2px solid #527cff}.reels button{justify-self:start;min-height:32px;font-size:12px}
.pin-action{display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;padding:12px 0;border-top:1px solid color-mix(in srgb,currentColor 14%,transparent)}
.pin-action b,.pin-action span{width:100%;overflow-wrap:anywhere}
.pin-action label{max-width:100%;display:flex;gap:8px;align-items:center}
.pin-action select,.pin-action input[type=number]{min-width:0;border:1px solid color-mix(in srgb,currentColor 24%,transparent);background:transparent;color:inherit;border-radius:10px;padding:7px}
.pin-action input[type=number]{width:72px}
.pin-list{max-height:180px;overflow:auto}
.search{width:100%;box-sizing:border-box;min-height:40px;border:1px solid var(--ring);background:transparent;color:inherit;border-radius:12px;padding:8px}
.recovery{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.recovery p{width:100%}
.direction{margin-top:18px;border-top:1px solid var(--ring);padding-top:12px}
.brief-read,.reading{margin-top:12px;padding:12px;border-radius:16px;background:var(--surface-2);border:1px solid var(--ring);overflow-wrap:anywhere}
.brief-read small{text-transform:uppercase;letter-spacing:.1em}
.brief-read ul{margin:6px 0 0;padding-left:1.25em;font-size:13px;line-height:1.5}
.reading{display:flex;gap:12px;align-items:start}
.reading p{margin:0;line-height:1.5}
.reading b{display:block;color:var(--text-main)}
.reading button{font-variant-numeric:tabular-nums;flex-shrink:0;min-height:44px}
.direction figure{margin:16px 0}
.direction a{display:block;height:auto;padding:0;background:none}
.direction img{height:auto;display:block;aspect-ratio:auto;max-height:none}
.direction figcaption,.direction .verdict{font-size:14px;line-height:1.5;color:var(--text-main);margin-top:8px}
.files{margin-top:12px}
.files a{font-size:12px;background:transparent;padding:0}

.film-pane{width:100%;text-align:left;color:var(--text-main)}
form,article{background:var(--panel);border:1px solid var(--ring);box-shadow:0 0 0 5px #8fb1fa19,0 19px 70px #10376221;border-radius:27px;padding:19px;backdrop-filter:blur(24px)}
.slate,.action,.length,.slate span,.launch{display:flex;gap:9px;align-items:center}
.slate,.action{justify-content:space-between;flex-wrap:wrap}
.slate{font-size:14px;margin-bottom:16px}
time{font-variant-numeric:tabular-nums;color:var(--text-muted)}
textarea{resize:vertical;display:block;box-sizing:border-box;width:100%;font:inherit;font-size:18px;line-height:1.42;padding:6px 4px;border:0;background:transparent;color:inherit;outline-offset:3px;margin-bottom:16px}
button,a{background:var(--ring);color:inherit;padding:0 15px;min-height:42px;display:inline-flex;align-items:center;text-decoration:none;font:inherit;font-size:14px;font-weight:580;border:0;border-radius:14px;cursor:pointer}
button:disabled{opacity:.55;cursor:default}
.length{background:var(--ring);border-radius:13px;gap:2px;padding:3px}
.length button{padding:0 12px;min-height:35px;background:transparent;border-radius:11px;font-size:13px}
.length button[aria-pressed=true]{background:var(--panel);box-shadow:0 2px 6px #15275717}
.launch{color:#fff;background:linear-gradient(160deg,#4879ff,#1241ec);font-weight:650;padding:0 22px;min-height:48px}
p,.notes{font-size:13px;line-height:1.45;color:var(--text-muted)}
.caption{text-align:center;margin:15px auto}.notes{margin-top:12px;border-top:1px solid var(--ring);padding:12px 4px 0}
summary,label{cursor:pointer}label{display:flex;align-items:start;gap:9px;margin-top:10px;color:var(--text-main)}
.shot-note{background:var(--surface-2);border:1px solid var(--ring);border-radius:14px;padding:6px 11px 12px;margin-top:10px;overflow-wrap:anywhere}
.shot-note div{display:flex;align-items:center;gap:4px}
.shot-note span{flex:1;text-align:center;font-size:13px;font-variant-numeric:tabular-nums}
.shot-note button{font-size:20px;width:44px;min-height:44px;justify-content:center;background:transparent}
.shot-note button:hover{background:var(--ring)}
.shot-note p{margin:5px 0 8px;color:inherit;font-size:14px;line-height:1.5}
.shot-note summary{color:var(--text-muted);font-size:13px}
.preview{scroll-margin-top:12px}
.preview figure{margin:0;min-width:0}
.preview figcaption{font-size:12px;color:var(--text-muted);margin-top:6px;text-align:center;font-variant-numeric:tabular-nums}
.paired{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.action [aria-pressed=true]{color:#fff;background:#184fe9}
@media(max-width:540px){.paired{grid-template-columns:1fr}.paired video{max-height:26vh}}
article video,article img,.waiting{display:block;width:100%;max-height:48vh;object-fit:contain;background:#121621;border-radius:15px;aspect-ratio:16/9}
.waiting{display:grid;place-items:center;color:#89bcff;background:radial-gradient(ellipse at 63% 56%,#315980,#121d39 45%,#101520 90%);aspect-ratio:3}
progress{width:100%;height:7px;accent-color:#477aff}
.message{font-size:16px;font-weight:600;margin-top:18px}.danger{color:var(--text-main);overflow-wrap:anywhere}
@media(max-width:540px){form,article{padding:13px}.action{justify-content:flex-start}.launch{flex:1;justify-content:center;padding:0 12px}.slate{gap:6px}.slate span{font-size:13px}.length button{min-height:42px;padding:0 5px}.length{width:100%}.length button{flex:1;justify-content:center}textarea{font-size:16px}}
</style>
