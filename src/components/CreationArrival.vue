<script setup lang="ts">
import {ref,onBeforeUnmount,watch} from "vue";
import {checkedBytes} from "../utils/creationTrack";
import type {ProjectManifest} from "../types";

const props=defineProps<{project:ProjectManifest;hash?:string;source?:string}>();
const image=ref("");
function release(){
  if(image.value)URL.revokeObjectURL(image.value);
  image.value="";
}
watch([()=>props.project.studioCover,()=>props.hash],async([cover,hash],_,onCleanup)=>{
  release();
  if(!cover||!hash||cover.model!==hash)return;
  const c=new AbortController();
  onCleanup(()=>c.abort());
  try{
    const bytes=await checkedBytes({url:cover.url,hash:cover.sha,role:"studio cover"},c.signal);
    if(!c.signal.aborted)image.value=URL.createObjectURL(new Blob([bytes],{type:"image/jpeg"}));
  }catch{/* Prefer the verified original to any stale studio render. */}
},{immediate:true});
onBeforeUnmount(release);
</script>
<template>
  <div class="arrival" :class="{hasShot:!!image,hasSource:source&&!image}" role="status">
    <div class="illustration" aria-hidden="true">
      <img v-if="image" :src="image" alt="" @error="release">
      <img v-else-if="source" :src="source" alt="">
      <img v-else class="mark" src="/icons/icon-192.png?switch" alt="">
    </div>
    <div class="script">
      <strong>{{project.displayName||project.name}}</strong>
      <span><i></i>Opening 3D view</span>
    </div>
  </div>
</template>
<style scoped>
.arrival{position:absolute;z-index:3;inset:0;pointer-events:none;overflow:hidden;color:#172441;isolation:isolate;background:radial-gradient(ellipse at 73% 73%,#d4e0ef,transparent 50%),linear-gradient(125deg,#f9fbff 26%,#e8eff9 86%,#dce6f3)}
.script{position:absolute;left:5.1%;width:33%;inset-block:0;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:18px}
.script strong{font:650 clamp(32px,4.1cqw,71px)/1.05 var(--font-sans,system-ui);letter-spacing:-.065em;overflow-wrap:anywhere;text-wrap:balance;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.script span{display:flex;align-items:center;gap:10px;font-size:14px;font-weight:540;color:#425675}
.script i{height:2px;width:36px;position:relative;overflow:hidden;background:#2854b627;border-radius:4px}
.script i:after{content:"";position:absolute;inset:0 35% 0 0;border-radius:inherit;background:#2d62f5}
.illustration{position:absolute;inset:6% 4% 6% 33%;display:grid;place-items:center}
.illustration img{position:absolute;width:100%;height:100%;object-fit:contain}
.hasShot .illustration{mix-blend-mode:multiply}
.hasShot .illustration img{width:auto;height:auto;max-width:100%;max-height:100%;mask-image:linear-gradient(to bottom,transparent,#000 5% 95%,transparent),linear-gradient(to right,transparent,#000 6% 94%,transparent);mask-composite:intersect}
.hasSource .illustration img{height:60%;max-width:60%;width:auto;object-fit:cover;border:5px solid white;border-radius:15px;transform:rotate(5deg);box-shadow:0 15px 35px #0a1b4b25}
.illustration .mark{border-radius:22%;width:min(18cqw,30cqh);height:auto;filter:drop-shadow(0 10px 34px #396ad335)}
@container (max-width:959px) or (max-height:420px){
 .illustration{inset:1% 0 26%}
 .script{inset:72% 6% 3%;width:auto;align-items:center;text-align:center;gap:7px}
 .script strong{font-size:clamp(18px,min(5.6cqw,8cqh),28px);-webkit-line-clamp:2}
 .script span{font-size:12px}
}
@container (max-height:230px){
 .illustration{inset:0 0 0 36%}
 .script{inset:5% auto 5% 6%;width:34%;align-items:flex-start;text-align:left}
}
@media(prefers-reduced-motion:no-preference){
 .script i:after{animation:slide 1.2s ease-in-out infinite alternate}
 .illustration img{animation:warm .34s both}
 @keyframes slide{from{translate:-95%}to{translate:148%}}
 @keyframes warm{from{opacity:.78;scale:.98}}
}
</style>
