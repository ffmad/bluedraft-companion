<template>
  <section class="stage" @drop.prevent.stop="loadFile($event.dataTransfer?.files[0])" @dragover.prevent.stop>
    <header><button @click="emit('close')">← Direction</button><strong>Film stage</strong>
      <label class="load">Open GLB<input hidden type="file" accept=".glb" @change="loadFile(($event.target as HTMLInputElement).files?.[0])"></label>
      <button v-if="scene&&!exporting" @click="movie(false)">Export MP4 ↓</button>
      <button v-if="scene&&catalog?.model&&!exporting" @click="offer=!offer">Director’s review</button>
      <button v-if="exporting" @click="controller?.abort()">Cancel · {{exporting}}</button>
      <button v-if="scene" class="primary" @click="save">Save film GLB ↓</button>
    </header>
    <div class="screen"><canvas ref="surface" width="1280" height="720"/><p v-if="error||!scene">{{error||'Open a performance or drop a Bluedraft scene'}}</p></div>
    <audio hidden v-if="scene?.soundtrack" ref="music" :src="scene.soundtrack" :muted="muted" loop preload="auto"/>
    <aside v-if="offer&&catalog" class="review">
      <button @click="offer=false">Close</button>
      <p>Share rendered frames and sound analysis with {{catalog.model?.id}} for feedback on this cut.</p>
      <button v-if="!exporting" @click="movie(true)">Screen this version</button>
      <DirectorReview v-if="review" :review="review" :time :id="reviewId" @seek="inspect" @listen="t=>{inspect(t);toggle()}" @select="i=>inspect(review!.notes[i].at)"/>
    </aside>
    <footer v-if="scene" :inert="!!exporting">
      <div><button :aria-label="playing?'Pause shot':'Play shot'" @click="toggle">{{playing?'Pause':'Play'}}</button>
       <button v-if="scene.soundtrack" @click="muted=!muted">{{muted?'Sound on':'Mute'}}</button>
       <time>{{time.toFixed(2)}} s</time>
       <input type="range" aria-label="Shot time" min="0" :max="scene.duration" step=".001" v-model.number="time" @input="seek">
       <time>{{scene.duration.toFixed(2)}} s</time>
      </div>
      <div class="edit">
        <label v-if="!scene.scripted">Orbit <input type="range" min="-180" max="180" v-model.number="yaw" @input="preview"></label>
        <label v-if="!scene.scripted">Height <input type="range" min="-75" max="75" v-model.number="pitch" @input="preview"></label>
        <label>Zoom <input type="range" min=".6" max="3" step=".01" v-model.number="zoom" @input="preview"></label>
        <button @click="key">Set framing</button><button :disabled="!count" @click="reset">Clear {{count||''}}</button>
      </div>
    </footer>
  </section>
</template>
<script setup lang="ts">
import {ref,shallowRef,onMounted,onBeforeUnmount,nextTick} from 'vue'
import {filmStage,saveFilm} from '../../packages/viewer/filmStage'
import type {useDesktopModels} from '../utils/desktopModels'
import DirectorReview,{type Screening} from './DirectorReview.vue'
const props=defineProps<{intent?:string;catalog?:ReturnType<typeof useDesktopModels>;source?:string,clip:number,camera?:{eye:number[],target:number[],fov:number}}>()
const emit=defineEmits<{close:[]}>()
const surface=ref<HTMLCanvasElement>(),error=ref(''),time=ref(0),playing=ref(false),count=ref(0)
const yaw=ref(0),pitch=ref(0),zoom=ref(1),scene=shallowRef<Awaited<ReturnType<typeof filmStage>>>()
const music=ref<HTMLAudioElement>(),muted=ref(false)
let bytes:ArrayBuffer,index=0,frame=0,epoch=0,serial=0
const pose=()=>({t:time.value,yaw:yaw.value,pitch:pitch.value,zoom:zoom.value})
function draw(edit=false){
 if(scene.value)surface.value?.getContext('2d')?.drawImage(scene.value.draw(time.value,edit?pose():undefined),0,0)
}
function tick(now:number){
 if(!playing.value||!scene.value)return
 time.value=music.value&&!music.value.paused?music.value.currentTime%scene.value.duration:(now-epoch)/1000%scene.value.duration
 draw();frame=requestAnimationFrame(tick)
}
function stop(){playing.value=false;music.value?.pause();cancelAnimationFrame(frame)}
function toggle(){
 if(playing.value){stop();return}
 playing.value=true;epoch=performance.now()-time.value*1000
 if(music.value){
    music.value.currentTime=time.value
    music.value.play().catch(()=>{if(playing.value)muted.value=true})
 }
 frame=requestAnimationFrame(tick)
}
function seek(){stop();nextTick(()=>draw())}
function preview(){stop();nextTick(()=>draw(true))}
function key(){
 const f=scene.value!.framing
 const i=f.findIndex(x=>Math.abs(time.value-x.t)<.02)
 if(i>=0)f.splice(i,1)
 f.push(pose());f.sort((a,b)=>a.t-b.t);count.value=f.length;draw()
}
function reset(){scene.value!.framing.splice(0);count.value=yaw.value=pitch.value=0;zoom.value=1;draw()}
async function load(file?:File){
 const n=++serial
 try{
   stop();error.value='';scene.value?.close();scene.value=undefined
   if(file&&file.size>64*1024*1024)throw Error('Open a GLB smaller than 64 MB.')
   const data=file?await file.arrayBuffer():await (await fetch(props.source!)).arrayBuffer()
   if(n!==serial)return
   const clip=file?0:props.clip
   const model=await filmStage(document.createElement('canvas'),data,1280,720,clip,file?undefined:props.camera)
   if(n!==serial){model.close();return}
   bytes=data;index=clip;scene.value=model;count.value=model.framing.length;time.value=yaw.value=pitch.value=0;zoom.value=1;draw()
 }catch(e){if(n===serial)error.value=(e as Error).message}
}
const exporting=ref(''),offer=ref(false),review=ref<Screening>(),reviewId=ref('')
let controller:AbortController|undefined
function inspect(t:number){time.value=t;seek()}
function loadFile(file?:File){if(!exporting.value&&file){offer.value=false;review.value=undefined;void load(file)}}
async function movie(screen:boolean){
 if(exporting.value||!scene.value)return
 const s=scene.value
 stop();error.value='';controller=new AbortController()
 const signal=controller.signal
 exporting.value='Preparing'
 try{
   const {encodeFilm}=await import('../creation/encode')
   let audio=null
   if(s.soundtrack&&!muted.value){
     const ctx=new OfflineAudioContext(2,1,48000)
     audio=await ctx.decodeAudioData(await (await fetch(s.soundtrack)).arrayBuffer())
   }
   const frame=s.draw(0)
   const blob=await encodeFilm({frame,signal,audio,edit:{duration:s.duration,keys:s.framing.map(f=>f.t)},
      progress:p=>{exporting.value=Math.round(p*100)+'%'},render:t=>{s.draw(t)}})
   if(!screen){
     const a=document.createElement('a')
     a.href=URL.createObjectURL(blob);a.download='Bluedraft film.mp4';a.click()
     setTimeout(()=>URL.revokeObjectURL(a.href),60000)
     return
   }
   const c=props.catalog!
   const headers={'X-BlueDraft-Build':'1','Content-Type':'application/octet-stream'}
   const head=new Uint8Array(65536).fill(32)
   head.set(new TextEncoder().encode(JSON.stringify({action:'screen',consent:true,provider:c.provider,model:c.model?.id,
     effort:c.effort||undefined,prompt:'Judge the acting, weight, contact, camera and sound. '+(props.intent||''),creative:true,sizes:[blob.size]})))
   const url='/api/prompt-film'
   let res=await fetch(url,{method:'POST',headers,signal,body:new Blob([head,blob])})
   let status=await res.json()
   while(status.status==='running'){
     reviewId.value=status.id;exporting.value=status.message
     await new Promise(resolve=>setTimeout(resolve,800))
     res=await fetch(url+'?id='+status.id,{headers,signal});status=await res.json()
   }
   if(!status.screening)throw Error(status.error||status.message||'Screening unavailable.')
   reviewId.value=status.id;review.value=status.screening
 }catch(e){
   if(!signal.aborted)error.value=(e as Error).message
   else if(screen&&reviewId.value)void fetch('/api/prompt-film',{method:'POST',headers:{'X-BlueDraft-Build':'1','Content-Type':'application/json'},body:JSON.stringify({action:'cancel',id:reviewId.value})})
 }finally{exporting.value='';if(scene.value===s&&!signal.aborted)draw()}
}
function save(){
 const s=scene.value!
 const link=document.createElement('a')
 link.href=URL.createObjectURL(new Blob([saveFilm(bytes,index,s.name,s.framing,s.entry)],{type:'model/gltf-binary'}))
 link.download='Bluedraft film.glb';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),60000)
}
onMounted(()=>{if(props.source)void load()})
onBeforeUnmount(()=>{controller?.abort();serial++;stop();scene.value?.close()})
</script>
<style scoped>
.review{position:absolute;z-index:2;right:18px;top:82px;bottom:112px;width:min(430px,90%);padding:18px;overflow:auto;background:#151927f7;border:1px solid #c8dfff33;border-radius:18px;box-shadow:0 18px 64px #0004}

.stage{position:absolute;inset:0;z-index:20;display:grid;grid-template-rows:auto minmax(0,1fr) auto;color:#fafbff;background:#10121a;gap:14px;padding:18px;overflow:auto}
header,footer>div,label{display:flex;align-items:center;gap:12px}header,.edit{flex-wrap:wrap}header strong{margin-right:auto}
.stage button,.load{font:inherit;background:#262b39;color:white;border:0;min-height:38px;border-radius:12px;padding:9px 14px;cursor:pointer}.stage .primary{background:#225bff}
.screen{display:grid;place-items:center;position:relative;min-height:140px}.screen p{position:absolute;text-align:center;max-width:70%}canvas{position:absolute;width:100%;height:100%;object-fit:contain}
footer{display:grid;gap:12px;max-width:1100px;width:100%;margin:auto}input{accent-color:#739bff;min-width:40px;flex:1}.edit{justify-content:center;gap:20px}time{font-variant-numeric:tabular-nums}
@media(max-width:680px){.stage{padding:10px;gap:8px}.edit{gap:8px}label input{width:86px}.stage button,.load{padding:8px}header{gap:5px}}
</style>
