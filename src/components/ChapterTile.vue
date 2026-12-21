<script setup lang="ts">
import {ref,watch} from "vue";
const props=defineProps<{index:number;source?:string;stamp:string;empty:boolean}>();
const plate=ref<HTMLCanvasElement>();
const seen=ref(false);
watch(()=>props.stamp,()=>{seen.value=false},{flush:"sync"});
// Capture from the visible WebGPU pass while its swapchain texture is
// still current. No second renderer or thumbnail GLB loads are required.
function take(model:HTMLCanvasElement, ink:HTMLCanvasElement, stamp:string) {
  if(seen.value||props.empty||!stamp||props.stamp!==stamp||!plate.value||!model.width||!model.height)return;
  const thumb=plate.value.getContext("2d");
  if(!thumb)return;
  const width=196,height=132;
  const scale=Math.min(width*1.74/model.width,height*1.38/model.height);
  const w=model.width*scale,h=model.height*scale;
  try{
    thumb.clearRect(0,0,width,height);
    for(const layer of [model,ink])if(layer.width&&layer.height)thumb.drawImage(layer,(width-w)/2,(height-h)/2,w,h);
    seen.value=true;
  }catch{/* Keep the chapter illustration if the graphics context is unavailable. */}
}
defineExpose({take});
</script>
<template>
  <span class="plate" :class="'c'+index" :data-frame="seen" aria-hidden="true">
    <img v-if="index===1&&source" :src="source" alt=""/>
    <template v-else-if="!seen">
      <svg v-if="index===1" viewBox="0 0 88 62">
        <path d="M20 18h43v39H20z" fill="#88aadd" transform="rotate(-13 40 36)"/>
        <g transform="rotate(9 43 33)"><rect x="26" y="8" width="42" height="49" rx="3" fill="#fff"/>
        <path d="M31 13h32v27H31Z" fill="#638bf5"/><path d="M31 31l11-9 9 8 5-6 7 7v9H31Z" fill="#223a73"/><circle cx="55" cy="19" r="3" fill="#ffde98"/>
        <path d="M32 46h28M32 50h14" stroke="#748cb4" stroke-width="2"/></g>
      </svg>
      <svg v-else-if="index===2" viewBox="0 0 88 62" fill="none" stroke="#d7faff">
        <g opacity=".45" stroke-width=".6">
          <path v-for="i in 7" :key="i" :d="'M0 '+(i*8)+'h88'"/>
          <path v-for="i in 10" :key="'v'+i" :d="'M'+(i*8)+' 0v62'"/>
        </g>
        <path d="M14 22l31-15 30 15-31 15z M14 22v17l30 16 31-16V22M44 37v18M4 18l79 40M45 0v61"/>
        <ellipse cx="44.5" cy="22" rx="15" ry="7"/><path d="M29.5 22v10m30-10v10M7 28v15m-2-14h4M5 43h4"/>
      </svg>
      <svg v-else-if="index===3" viewBox="0 0 88 62">
        <ellipse cx="46" cy="51" rx="27" ry="5" opacity=".16"/>
        <path d="M26 22 Q29 16 44 16 T62 22V44Q60 51 44 51T26 44Z" fill="#d7dee5"/>
        <path d="M49 18H62V44Q60 50 49 50Z" fill="#a2aebb"/>
        <ellipse cx="44" cy="22" rx="18" ry="7" fill="#fafcff"/>
        <ellipse cx="44" cy="20" rx="11" ry="4" fill="#b7c4d7"/>
      </svg>
      <svg v-else-if="index===7" viewBox="0 0 88 62">
        <g v-for="i of [2,1,0]" :key="i" :transform="'translate(0 '+i*11+')'">
          <path d="M14 17 44 3 74 17 44 31Z" fill="#fdfefe"/><path d="M14 17v6l30 15v-7Z" fill="#c0c8d4"/>
          <path d="M74 17v6L44 38v-7Z" fill="#718299"/>
          <ellipse cx="44" cy="17" rx="11" ry="5" fill="#8396aa"/>
        </g>
      </svg>
      <span v-else class="samples"><i/><i/><i/></span>
    </template>
    <canvas v-if="index!==1" v-show="seen" ref="plate" width="196" height="132"/>
  </span>
</template>
<style scoped>
.plate{display:grid;position:relative;isolation:isolate;place-items:center;overflow:hidden;aspect-ratio:1.45;flex:none;height:100%;border-radius:8px;box-shadow:0 0 0 1px #ffffff0e}
.plate img,.plate svg,.plate canvas,.samples{position:absolute;inset:0;width:100%;height:100%;display:block;object-fit:cover}
.plate canvas{animation:expose .42s both}
@keyframes expose{from{opacity:0}to{opacity:1}}
.plate svg{object-fit:contain}
.c1{background:linear-gradient(135deg,#6f96ac,#d3edf3)}
.c2{background:radial-gradient(ellipse at 30% 70%,#296cbc,#0b3166)}
.c7,.c3{background:linear-gradient(155deg,#e5e9ef,#899ab2)}
.c4{background:linear-gradient(135deg,#9b8069,#f5eada)}
.c5{background:linear-gradient(120deg,#1c2838 3%,#4b6785 33%,#ffdca3 47%,#8d9bb1 73%,#455977)}
.c6{background:linear-gradient(135deg,#d7dfea,#fffdf5)}
.samples{transform:rotate(-28deg) scale(1.3)}
.samples i{display:block;width:34%;height:110%;position:absolute;left:32%;border-radius:20%;background:linear-gradient(90deg,#8b4f27,#f6e5aa,#a7773d);box-shadow:-2px 0 6px #0002}
.samples i:first-child{left:0;background:linear-gradient(100deg,#647c91,#112d4c)}
.samples i:last-child{left:64%;background:linear-gradient(90deg,#eee,#fff,#b0bebd)}
.c5 .samples,.c6 .samples{width:57%;height:81%;margin:auto;transform:none;border-radius:50%;background:radial-gradient(circle at 30% 22%,#fff7db,#d4a85c 12%,#35271e 65%,#897867 91%);box-shadow:3px 11px 12px #0006}
.c6 .samples{background:radial-gradient(circle at 30% 15%,#d5f1ff,#84addc 30%,#344c96 70%,#dce8ff)}
.c5 i,.c6 i{display:none}
@media (prefers-reduced-motion:reduce){.plate canvas{animation:none}}
</style>
