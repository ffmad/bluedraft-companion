<script setup lang="ts">
import {computed,ref,watch,onMounted,onBeforeUnmount} from "vue";
import {tr} from "../i18n";
import type {ReferenceFrame} from "../utils/generationMedia";
import {chooseMoment} from "../utils/generationMedia";
import ReferenceRibbon from "./ReferenceRibbon.vue";

const props=defineProps<{frames:ReferenceFrame[];file:File;busy:boolean}>();
const emit=defineEmits<{change:[i:number,frame:ReferenceFrame];pending:[state:boolean]}>();
const pins=computed(()=>props.frames.flatMap((frame,i)=>frame.video?.file===props.file?[{i,frame,time:frame.video.time}]:[]));
const duration=computed(()=>pins.value[0]?.frame.video?.duration||1);
const box=ref<HTMLElement>(),decoder=ref<HTMLVideoElement>(),url=ref("");
const selected=ref(-1),seeking=ref(false),time=ref(0),error=ref("");
let base:ReferenceFrame|undefined,timeout=0,dragId:number|undefined,release=false;
function reset(){
  clearTimeout(timeout);
  if(dragId!==undefined && box.value?.hasPointerCapture(dragId))box.value.releasePointerCapture(dragId);
  dragId=undefined;base=undefined;selected.value=-1;release=false;
  if(seeking.value)emit("pending",false);
  seeking.value=false;
}
function dispose(){
  reset();
  const v=decoder.value;
  if(v){v.pause();v.removeAttribute("src");v.load()}
  if(url.value)URL.revokeObjectURL(url.value);
}
watch(()=>props.file,file=>{dispose();url.value=URL.createObjectURL(file);error.value=""},{immediate:true});
onBeforeUnmount(dispose);
function fail(){reset();error.value=tr("Could not read that frame. Your selection is unchanged.")}
function ready(){
  const v=decoder.value;
  if(!base||!v||v.seeking||v.readyState<2)return;
  if(Math.abs(v.currentTime-time.value)>.001){seek();return}
  if(!release)return;
  const i=selected.value;
  if(props.frames[i]!==base||props.busy)return reset();
  try{
    const frame=chooseMoment(v,base);
    if(props.frames.reduce((n,f,k)=>n+(k===i?frame:f).dataUrl.length,0)>16*1024*1024){
      error.value=tr("Use smaller reference images.");reset();return;
    }
    reset();
    emit("change",i,frame);
  }catch{fail()}
}
function seek(){
  const v=decoder.value;
  if(!v||!base||v.readyState<1)return;
  try{
    if(Math.abs(v.currentTime-time.value)<=.001){if(!v.seeking&&v.readyState>=2)ready()}
    else v.currentTime=time.value;
  }catch{fail()}
}
function choose(i:number,t:number){
  error.value="";
  selected.value=i;base=props.frames[i];
  time.value=Math.max(0,Math.min(duration.value-.001,t));
  seek();
}
function commit(){
  if(!base)return;
  dragId=undefined;release=true;
  seeking.value=true;emit("pending",true);
  timeout=window.setTimeout(fail,4500);
  ready();
}
function at(e:PointerEvent){
  const b=box.value!.getBoundingClientRect();
  return duration.value*Math.min(1,Math.max(0,(e.clientX-b.left)/b.width));
}
// Only separate the grab handles. Keep the playhead at the exact timestamp.
const width=ref(0);
let resize:ResizeObserver|undefined;
onMounted(()=>{
  if(!box.value)return;
  resize=new ResizeObserver(([r])=>{width.value=r.contentRect.width});
  resize.observe(box.value);
});
onBeforeUnmount(()=>resize?.disconnect());
const shifts=computed(()=>{
  const w=width.value;
  const sorted=pins.value.map(p=>({id:p.i,x:(p.i===selected.value?time.value:p.time)/duration.value*w}))
    .sort((a,b)=>a.x-b.x||a.id-b.id);
  const left=sorted.map(p=>Math.max(4,p.x)),spaces:Record<number,number>={};
  const gap=Math.min(35,Math.max(0,(w-8)/Math.max(1,left.length-1)));
  for(let k=1;k<left.length;k++)left[k]=Math.max(left[k],left[k-1]+gap);
  for(let k=left.length-1;k>=0;k--){
    left[k]=Math.min(left[k],k+1===left.length?w-4:left[k+1]-gap);
    spaces[sorted[k].id]=w?left[k]-sorted[k].x:0;
  }
  return spaces;
});
function down(e:PointerEvent){
  if(e.button!==0||props.busy||dragId!==undefined||!pins.value.length||seeking.value)return;
  e.preventDefault();
  dragId=e.pointerId;box.value!.setPointerCapture(dragId);
  const t=at(e);
  const direct=(e.target as Element).closest<HTMLElement>("[data-pin]");
  const marker=pins.value.find(pin=>String(pin.i)===direct?.dataset.pin);
  const pin=marker??pins.value.reduce((a,b)=>Math.abs(a.time-t)<=Math.abs(b.time-t)?a:b);
  choose(pin.i,marker?pin.time:t);
  box.value!.querySelector<HTMLElement>('[data-pin="'+pin.i+'"]')?.focus({preventScroll:true});
}
function move(e:PointerEvent){if(dragId===e.pointerId)choose(selected.value,at(e))}
function key(e:KeyboardEvent,i:number,t:number){
  if(e.key==="Escape"){reset();return}
  if(props.busy||seeking.value||dragId!==undefined)return;
  const dir=({ArrowRight:1,ArrowUp:1,ArrowDown:-1,ArrowLeft:-1} as Record<string,number>)[e.key];
  if(!dir&&e.key!=="Home"&&e.key!=="End")return;
  e.preventDefault();e.stopPropagation();
  choose(i,dir?t+dir*(e.shiftKey?1:.1):e.key==="Home"?0:duration.value);
  commit();
}
function pct(i:number,t:number){return (selected.value===i?time.value:t)*100/duration.value+"%"}
</script>
<template>
  <section class="filmstrip">
    <div class="line" ref="box" @pointerdown="down" @pointermove="move" @pointerup="dragId===$event.pointerId && commit()" @lostpointercapture="dragId===$event.pointerId && reset()" @pointercancel="dragId===$event.pointerId && reset()" @keydown.esc.stop="reset">
      <ReferenceRibbon v-if="url" :key="url" static :url :duration :markers="[]" :model-value="0"/>
      <span v-for="pin in pins" :key="pin.i" role="slider" :tabindex="busy?-1:0" :aria-disabled="busy" :aria-label="tr('Frame time')+' '+(pin.i+1)" :aria-valuemin="0" :aria-valuemax="duration" :aria-valuenow="selected===pin.i?time:pin.time" :aria-valuetext="(selected===pin.i?time:pin.time).toFixed(2)+' '+tr('seconds')" :data-pin="pin.i" :class="{chosen:selected===pin.i}" :style="{left:pct(pin.i,pin.time)}" @keydown="key($event,pin.i,pin.time)">
        <i v-if="Math.abs(shifts[pin.i])>11" :style="{width:Math.abs(shifts[pin.i])+'px',left:Math.min(0,shifts[pin.i])+'px'}"/>
        <b :style="{transform:'translateX('+shifts[pin.i]+'px)'}">{{pin.i+1}}</b>
      </span>
    </div>
    <div class="detail" :class="{shown:selected>=0}" :style="{left:'clamp(68px,'+time*100/duration+'%,100% - 68px)'}">
      <video ref="decoder" :src="url" playsinline muted preload="auto" @loadedmetadata="seek" @seeked="ready" @loadeddata="ready" @error="base && fail()"></video>
      <output>{{selected+1}} · {{time.toFixed(2)}} s</output>
    </div>
    <small v-if="error" role="alert">{{error}}</small>
    <small v-else>{{tr('Drag to change a frame. The video stays on this device.')}}</small>
  </section>
</template>
<style scoped>
.filmstrip{margin:2px 12px 13px;position:relative;color:var(--text-muted)}
.line{position:relative;touch-action:none;cursor:ew-resize;user-select:none}
.line :deep(canvas){opacity:.94}
.line span{position:absolute;top:-3px;width:4px;background:white;height:50px;box-shadow:0 0 0 1px #141b3333,0 2px 7px #11163640;border-radius:4px;translate:-50%;display:grid;justify-content:center;align-items:center;transition:transform .2s}
.line span:focus-visible,.line .chosen{transform:scaleY(1.09);z-index:1;outline:2px solid #2968ff;outline-offset:1px}
.line span i{pointer-events:none;position:absolute;top:50%;height:2px;background:white}
.line b{position:relative;cursor:grab;user-select:none;font-size:11px;line-height:19px;text-align:center;color:#fff;background:#234ff2;width:19px;border-radius:50%;box-shadow:0 0 0 1.5px white,0 2px 6px #1217287a}
.line b::before{content:"";position:absolute;inset:-12px -7px}
.line .chosen b,.line span:focus-visible b{outline:2px solid white;box-shadow:0 0 0 4px #3157ff;cursor:grabbing}
.detail{position:absolute;width:136px;height:91px;bottom:calc(100% + 9px);border-radius:13px;pointer-events:none;opacity:0;transform:translate(-50%,12px) scale(.88);overflow:hidden;box-shadow:0 6px 20px #10193152,0 0 0 2px white;background:#131926;transition:opacity .14s,transform .19s;z-index:2}
.detail.shown{opacity:1;transform:translate(-50%,0)}
video{width:100%;height:100%;object-fit:contain}
output{position:absolute;bottom:4px;left:5px;color:white;background:#060a16d6;padding:2px 5px;border-radius:5px;font-size:11px;font-variant-numeric:tabular-nums}
small{display:block;font-size:12px;padding-top:10px;line-height:1.3}
@media(prefers-reduced-motion:no-preference){
 .line{animation:unroll .6s .22s cubic-bezier(.2,.7,.2,1) backwards}
 @keyframes unroll{from{opacity:0;clip-path:inset(-12px 100% -12px -12px round 10px)}to{clip-path:inset(-12px -12px -12px -12px round 10px)}}
}
@media(prefers-reduced-motion:reduce){.detail,.line span{transition:none}}
</style>
