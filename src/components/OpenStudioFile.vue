<template>
  <dialog ref="modal" class="files" :class="{wide:model||draft!==undefined}" aria-labelledby="file-title"
    @keydown.esc.stop @cancel.prevent="leave" @click.self="leave" @dragover.prevent.stop @drop.prevent.stop="!projectSrc&&open($event.dataTransfer?.files[0])">
    <div class="card" v-show="!film">
      <header>
        <button v-if="!projectSrc&&!modelOnly&&!adding&&(model||draft!==undefined)" type="button" @click="clear" aria-label="Back to files">‹</button>
        <h2 id="file-title">{{draft!==undefined?'Sketch':model?.name||'Open a file'}}</h2>
        <button @click="leave" type="button" aria-label="Close files">×</button>
      </header>
      <input ref="picker" hidden type="file" :accept="modelOnly?'.glb,.fbx':'.bdproject,.fbx,.glb,.toml'" @change="selected">
      <main v-if="draft!==undefined">
        <SketchBench :source="draft" :name="original?.name||'Mount.bp.toml'" @save="keep" />
      </main>
      <main v-else-if="model&&url" class="asset" :inert="adding" v-show="!adding">
        <SceneExplore :key="url" ref="scene" :src="url" animated auto-frame :entry="{eye:[2,1,3],target:[0,0,0],fov:39}"
          @ready="ready=true" @error="error=$event" @clip-index="clip=$event"/>
        <aside>
          <template v-if="info&&counts">
            <label class="label">FBX {{info.report.fbx_version}} · {{info.report.source_up_axis}} · {{info.report.source_units}}</label>
            <h3>{{count(counts.triangles,'triangle')}}</h3>
            <p>{{count(counts.materials,'material')}} · {{count(counts.embedded_textures,'embedded texture')}}</p>
            <p>{{count(counts.skins,'skin')}} · {{count(counts.joints,'joint')}} · {{count(counts.animation_clips,'clip')}}</p>
            <p>1 source unit = {{Number((info.report.unit_scale_to_m*1000).toPrecision(7))}} mm</p>
            <p>GLB checked · {{count(info.validator.warnings,'warning')}}</p>
            <div v-if="info.report.losses.length" class="changes">
              <strong>Conversion notes ({{info.report.losses.length}})</strong>
              <p v-for="(l,i) in info.report.losses.slice(0,18)" :key="i">{{l.target}} {{l.detail}}</p>
              <small v-if="info.report.losses.length>18">Download the report for all notes.</small>
            </div>
            <label v-if="loss" class="accept"><input type="checkbox" v-model="ack"> Continue with these changes</label>
            <button type="button" @click="report">Download loss report</button>
            <button type="button" :disabled="blocked" @click="download(model,model.name)">Save GLB</button>
          </template>
          <template v-else-if="projectSrc">
            <label class="label">Imported model</label><h3>{{projectName}}</h3>
            <p>{{clipCount?count(clipCount,'clip')+' from the original file. Use the player to inspect the motion.':'Static model. Orbit to frame your shot.'}}</p>
            <button type="button" @click="download(model,model.name)">Save GLB</button>
          </template>
          <template v-else>
            <label class="label">Self-contained GLB</label>
            <h3>Ready to direct</h3>
            <p>Orbit to inspect the model. Use Film to frame a shot or play an existing clip.</p>
          </template>
          <button type="button" v-if="!modelOnly&&!projectSrc" @click="keep(original!)">Keep original in this browser</button>
          <button type="button" v-if="!modelOnly&&info&&!added" @click="adding=true" :disabled="blocked||!ready">Add to Projects</button>
          <button type="button" @click="openFilm" :disabled="blocked||!ready">Film this view</button>
          <button v-if="!projectSrc" type="button" class="primary" :disabled="blocked||!ready" @click="emit('direct',model)">Direct motion →</button>
          <small v-if="counts?.skins">Direct motion needs a compatible rig. Film keeps the selected clip.</small>
        </aside>
      </main>
      <main v-else-if="projectSrc">{{error?'':'Opening model…'}}</main>
      <main v-else class="start">
        <button class="drop" type="button" :disabled="busy" @click="picker?.click()">
          <Icon name="upload" :size="24"/>
          <strong>{{busy?'Checking the file…':'Choose a file or drop it here'}}</strong>
          <span>{{modelOnly?'GLB or binary FBX':'Bluedraft project, GLB, binary FBX or .bp.toml'}}</span>
        </button>
        <p>Models up to 20 MB. Conversion runs on this computer.</p>
        <button v-if="!modelOnly" class="new" type="button" :disabled="busy" @click="draft=''">＋ New dimensioned sketch</button>
        <template v-if="!modelOnly&&recent.length">
          <div class="label">Saved in this browser</div>
          <div class="row" v-for="s in recent" :key="s.key">
            <button type="button" :disabled="busy" @click="open(s.file)">{{s.file.name}}</button>
            <button type="button" @click="remove(s)" :aria-label="'Remove '+s.file.name">Remove</button>
          </div>
        </template>
      </main>
      <section v-if="adding" class="confirm">
        <label>Project name <input type="text" maxlength="80" aria-label="Project name" v-model="title" :disabled="saving"></label>
        <p>Save a new local project with the converted model and its checks. The original FBX stays separate.</p>
        <button :disabled="saving" type="button" @click="adding=false">Cancel</button>
        <button class="primary" :disabled="saving||blocked||!title.trim()" type="button" @click="addProject">{{saving?'Checking…':'Save and open project'}}</button>
      </section>
      <p v-if="error" role="alert">{{error}}</p>
      <p v-if="message" role="status">{{message}}</p>
    </div>
    <FilmStage v-if="film" :source="url" :catalog :clip :camera="camera" @close="film=false"/>
  </dialog>
</template>
<script setup lang="ts">
import {ref,shallowRef,computed,onMounted,onBeforeUnmount,defineAsyncComponent} from 'vue'
import SceneExplore from './SceneExplore.vue'
import Icon from './StudioIcon.vue'
import type {useDesktopModels} from '../utils/desktopModels'
import {convert,problem,download,glb,encode,sources,type Intake,type StoredSource} from '../structure/exchange'
const FilmStage=defineAsyncComponent(()=>import('./FilmStage.vue'))
const SketchBench=defineAsyncComponent(()=>import('./SketchBench.vue'))
const props=defineProps<{projectSrc?:string;projectName?:string;file?:File;catalog?:ReturnType<typeof useDesktopModels>;modelOnly?:boolean}>()
const emit=defineEmits<{added:[id:string];close:[];project:[file:File];direct:[file:File]}>()
const modal=ref<HTMLDialogElement>(),picker=ref<HTMLInputElement>(),scene=ref<InstanceType<typeof SceneExplore>>()
const clipCount=ref(0)
const original=shallowRef<File>(),model=shallowRef<File>(),draft=ref<string>(),info=shallowRef<Intake>()
const ready=ref(false),ack=ref(false),error=ref(''),busy=ref(false),message=ref(''),url=ref(''),film=ref(false),clip=ref(0)
const camera=ref<{eye:number[];target:number[];fov:number}>()
const count=(n:number,unit:string)=>n.toLocaleString()+' '+unit+(n===1?'':'s')
const counts=computed(()=>info.value?.report.counts),loss=computed(()=>info.value&&(!info.value.report.lossless||info.value.report.losses.some(l=>l.severity==='warning')))
const blocked=computed(()=>!!loss.value&&!ack.value)
const recent=shallowRef<StoredSource[]>([])
let task:AbortController|undefined
async function keep(file:File){
  try{
    const hash=await crypto.subtle.digest('SHA-256',await file.arrayBuffer())
    const key=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')
    recent.value=await sources({key,file:new File([await file.arrayBuffer()],file.name,{type:file.type}),at:Date.now()})
    message.value='Saved in this browser. Reopen it from Open file.'
  }catch{error.value='Could not save in this browser. Download a copy instead.'}
}
async function remove(s:StoredSource){
  try{recent.value=await sources(s.key)}catch{error.value='Could not remove the local copy.'}
}
const title=ref(''),adding=ref(false),saving=ref(false),added=ref(false)
async function addProject(){
  if(!info.value||!original.value||saving.value||blocked.value||!task)return
  saving.value=true;message.value=error.value=''
  const current=task,{report,solver_sha256}=info.value
  try{
    const {id,warning}=await convert<{id?:string;warning?:string}>({
      action:'add',fbx:await encode(original.value),title:title.value,consent:true,acceptLoss:ack.value,
      source:report.source_sha256,preview:report.output_glb_sha256,solver:solver_sha256
    },current.signal)
    if(current.signal.aborted)return
    added.value=true;adding.value=false
    if(id)emit('added',id)
    else message.value=warning||'Saved in Projects.'
  }catch(e){if(!current.signal.aborted)error.value=problem(e)}
  finally{saving.value=false}
}
function report(){
  download(new Blob([JSON.stringify(info.value,null,2)],{type:'application/json'}),model.value!.name.replace(/\.glb$/i,'.loss.json'))
}
function openFilm(){
  if(!scene.value)return
  camera.value=scene.value.camera()
  film.value=true
}
function selected(e:Event){
  const el=e.target as HTMLInputElement
  void open(el.files?.[0]);el.value=''
}
function leave(){if(saving.value)return;if(adding.value)adding.value=false;else if(film.value)film.value=false;else emit('close')}
function clear(){
  adding.value=added.value=false
  task?.abort();task=undefined
  if(url.value)URL.revokeObjectURL(url.value)
  error.value=message.value=url.value='';model.value=original.value=info.value=draft.value=undefined
  ack.value=ready.value=busy.value=film.value=false;clip.value=0
}
async function open(file?:File){
  if(!file||busy.value||film.value||adding.value)return
  if(!props.modelOnly&&/\.bdproject$/i.test(file.name)){emit('project',file);return}
  clear()
  const op=task=new AbortController()
  busy.value=true
  try{
    original.value=file;title.value=file.name.replace(/\.fbx$/i,'')
    if(!props.modelOnly&&/\.toml$/i.test(file.name)){
      if(file.size>1048576)throw Error('Choose a blueprint under 1 MB.')
      const text=await file.text()
      if(!text.trim())throw Error('The blueprint is empty.')
      if(!op.signal.aborted)draft.value=text
      return
    }
    if(file.size>20*1048576)throw Error('Choose a model up to 20 MB.')
    let output=file
    if(/\.fbx$/i.test(file.name)){
      const fbx=await encode(file)
      const {glb:data,...result}=await convert<Intake&{glb:string}>({action:'intake',fbx},op.signal)
      if(op.signal.aborted)return
      info.value=result;output=glb(data,file.name)
    }else if(!/\.glb$/i.test(file.name))throw Error('Choose a supported file type.')
    const header=new DataView(await output.slice(0,20).arrayBuffer())
    if(header.byteLength<20||header.getUint32(0,true)!==0x46546c67||header.getUint32(8,true)!==output.size)throw Error('This is not a complete GLB.')
    const doc=JSON.parse(await output.slice(20,20+header.getUint32(12,true)).text())
    if([...(doc.images??[]),...(doc.buffers??[])].some(r=>r.uri!=null&&!/^data:/i.test(r.uri)))throw Error('Embed all images and buffers before opening this file.')
    if(!op.signal.aborted){clipCount.value=doc.animations?.length||0;model.value=output;url.value=URL.createObjectURL(output)}
  }catch(e){if(!op.signal.aborted)error.value=problem(e)}
  finally{if(!op.signal.aborted)busy.value=false}
}
onMounted(async()=>{
  modal.value?.showModal()
  if(props.projectSrc){
    const op=task=new AbortController()
    try{
      const assetUrl=new URL(props.projectSrc,location.href)
      if(assetUrl.origin!==location.origin)throw Error('Open a local project first.')
      const response=await fetch(assetUrl,{signal:op.signal,redirect:'error'})
      if(!response.ok)throw Error('The imported model is unavailable.')
      const file=await response.blob()
      if(!op.signal.aborted)await open(new File([file],(props.projectName||'Model')+'.glb',{type:'model/gltf-binary'}))
    }catch(e){if(!op.signal.aborted)error.value=problem(e)}
    return
  }
  if(!props.modelOnly)sources().then(rows=>recent.value=rows).catch(()=>{})
  void open(props.file)
})
onBeforeUnmount(()=>{clear();modal.value?.close()})
</script>
<style scoped>
.files{--ink:#172638;--accent:#1255db;border:0;box-shadow:0 24px 90px #02081044;color:var(--ink);background:white;width:min(446px,94vw);max-width:96vw;max-height:94dvh;border-radius:21px;padding:0;margin:auto;overscroll-behavior:contain;font:14px/1.45 system-ui}
.files::backdrop{background:#0a122282;backdrop-filter:blur(12px)}
.files.wide{width:min(1050px,95vw)}
.files:has(> .stage){max-width:none;width:100vw;height:100dvh;max-height:none;border-radius:0}
.confirm{max-width:520px;margin:28px auto}.confirm input{display:block;border:1px solid #b2becc;border-radius:10px;width:100%;box-sizing:border-box;padding:10px;margin:6px 0 12px;font-size:16px;color:#162334;background:white}.confirm button+button{margin-left:8px}
.card{padding:20px}.card header,.row{display:flex;align-items:center;gap:12px}
.card h2,.row button:first-child{flex:1;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;text-align:left}
h2{font-size:18px;letter-spacing:-.04em}h3{font-size:22px;margin:5px 0 14px}
.card button{border:0;padding:10px 14px;background:#edf1f7;color:var(--ink);border-radius:12px;font-weight:550;cursor:pointer;min-height:42px}
.card button:hover{background:#dfe8f7}.card button:disabled{opacity:.45;cursor:default}
.card header{position:sticky;top:-1px;background:white;z-index:2}.card header button{font-size:21px;padding:4px;width:40px}
.card .primary{background:var(--accent);color:white}.card .primary:hover{background:#1844a1}
.card main{margin-top:18px}
.card .drop{border:1px dashed #91b0df;display:grid;gap:6px;justify-items:center;background:#f1f6ff;color:#164fb4;width:100%;padding:36px 5px}
.drop strong{font-size:16px;margin-top:7px}.drop span,small{font-size:12px}
.start p{text-align:center;color:#506078;font-size:12px}
.label{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#465f83;margin:10px 0}
.card .new{width:100%;background:#172638;color:#fff;margin:5px 0 16px}.row+.row{margin-top:6px}
.asset{display:grid;grid-template-columns:minmax(0,1fr) 292px;gap:20px}
.asset :deep(.explore){display:flex;flex-direction:column;align-self:start;min-height:0;border-radius:15px}
.asset :deep(.viewport){width:100%;height:clamp(275px,48dvh,535px);aspect-ratio:auto}
.asset :deep(.explore small){padding-top:5px;color:#4c5e78}
.asset aside{display:flex;flex-direction:column;gap:9px;overflow-wrap:anywhere}
.asset aside p{margin:0}.asset .label{margin:0}.asset h3{margin:0}
.asset aside button{min-height:40px}
.asset button:not(.primary){font-size:13px;font-weight:550}.changes,.accept{border-radius:10px;padding:10px;background:#fff2de;color:#713917;font-size:13px}.changes{max-height:135px;overflow:auto}
.changes p+p{padding-top:6px}
[role=alert]{color:#922323;white-space:pre-wrap;overflow-wrap:anywhere}
[role=status]{color:#05584a}
@media(max-width:730px){.card{padding:13px}.asset{grid-template-columns:1fr;gap:12px}.asset :deep(.viewport){height:clamp(182px,30dvh,325px)}
.asset :deep(.explore small){font-size:11px}
.asset aside{display:grid;gap:7px;grid-template-columns:1fr 1fr;font-size:13px}
.asset aside>*{grid-column:1/-1}.asset aside button{grid-column:auto;padding:6px;font-size:12px}
.asset aside h3{font-size:18px}.asset aside .primary{grid-column:1/-1}
.asset .changes{padding:8px;max-height:100px}.asset .accept{padding:7px}
.asset .label{font-size:11px}}
</style>
