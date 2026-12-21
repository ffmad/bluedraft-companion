<script setup lang="ts">
import {onMounted, onBeforeUnmount, ref} from "vue";
import {tr} from "../i18n";
const props=defineProps<{url:string; duration:number; markers:number[];static?:boolean}>();
const time=defineModel<number>({required:true});
const emit=defineEmits<{scrub:[]}>();
const strip=ref<HTMLCanvasElement>();
// A disposable second decoder keeps the chosen frame independent of
// thumbnail seeks. This component only sees the local object URL.
let decoder:HTMLVideoElement|undefined,expiry:number|undefined;
function stop(){
  window.clearTimeout(expiry);
  if(!decoder)return;
  decoder.onloadeddata=decoder.onseeked=decoder.onerror=null;
  decoder.removeAttribute("src");
  decoder.load();
  decoder=undefined;
}
onBeforeUnmount(stop);
onMounted(()=>{
  const canvas=strip.value, ctx=canvas?.getContext("2d");
  if(!canvas||!ctx||!props.url.startsWith("blob:"))return;
  const clip=document.createElement("video");
  decoder=clip;
  clip.playsInline=true;clip.muted=true;clip.preload="auto";
  const n=Math.max(5,Math.min(12,Math.round(canvas.getBoundingClientRect().width/48)));
  canvas.width=96*n;canvas.height=80;
  let i=0;
  function seek(){
    if(!decoder||i===n){stop();return}
    try{clip.currentTime=props.duration*(i+.5)/n}catch{stop()}
  }
  clip.onloadeddata=seek;
  clip.onseeked=()=>{
    if(!decoder||!clip.videoWidth||!clip.videoHeight)return;
    const w=Math.min(clip.videoWidth,1.2*clip.videoHeight),h=w/1.2;
    try{ctx.drawImage(clip,(clip.videoWidth-w)/2,(clip.videoHeight-h)/2,w,h,96*i,0,96,80)}
    catch{stop();return}
    canvas.dataset.frames=String(++i);
    seek();
  };
  clip.onerror=stop;
  expiry=window.setTimeout(stop,4500);
  clip.src=props.url;
});
function adjust(event:Event){
  time.value=(event.target as HTMLInputElement).valueAsNumber;
  emit("scrub");
}
</script>
<template>
  <div class="ribbon">
    <canvas ref="strip" aria-hidden="true"/>
    <i aria-hidden="true" v-for="(mark,k) in markers" :key="k" :style="{left:mark/duration*100+'%'}"/>
    <input v-if="!props.static" type="range" min="0" :max="Math.max(.001,duration-.001)" step=".001" :value="time" @input="adjust" :aria-label="tr('Frame time')" :aria-valuetext="time.toFixed(2)+' '+tr('seconds')">
  </div>
</template>
<style scoped>
.ribbon{height:44px;position:relative;background:linear-gradient(90deg,#303747,#525966);box-shadow:0 0 0 1px #ffffff30;border-radius:9px;flex:1;min-width:0}
canvas{width:100%;height:100%;border-radius:inherit;display:block;opacity:.85}
i{position:absolute;bottom:3px;width:6px;height:6px;border-radius:50%;background:white;box-shadow:0 0 0 1px #0009;translate:-50%}
input{appearance:none;-webkit-appearance:none;outline-offset:4px;position:absolute;top:-4px;left:-4px;height:52px;cursor:ew-resize;padding:0;margin:0;border:none;width:calc(100% + 8px);background:transparent;touch-action:none}
input::-webkit-slider-thumb{appearance:none;width:8px;height:52px;border:2px solid white;border-radius:8px;background:#1c62fc;box-shadow:0 0 0 1px #0004,0 2px 8px #0008}
input::-moz-range-thumb{width:6px;height:50px;border:2px solid white;border-radius:8px;background:#1c62fc}
</style>
