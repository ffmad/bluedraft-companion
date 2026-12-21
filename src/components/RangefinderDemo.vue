<script setup lang="ts">
import {ref,shallowRef,onMounted,onBeforeUnmount} from "vue";
import Icon from "./StudioIcon.vue";
import {tr} from "../i18n";
const emit=defineEmits<{close:[];use:[idea:string]}>();
const panel=ref<HTMLDialogElement>(),screen=ref<HTMLCanvasElement>();
const failed=ref(false),mode=ref("study"),cut=ref(.36);
const choices=[["study","Blueprint"],["solid","Model"],["parts","Explode"],["iris","Try aperture"]] as const;
const abort=new AbortController();
const rig=shallowRef<Awaited<ReturnType<typeof import("../atelier/rangefinder").rangefinder>>>();
onMounted(async()=>{
  panel.value?.showModal();
  try{
    const {rangefinder}=await import("../atelier/rangefinder");
    if(!abort.signal.aborted)rig.value=await rangefinder(screen.value!,abort.signal);
  }catch{if(!abort.signal.aborted)failed.value=true}
});
onBeforeUnmount(()=>{abort.abort();panel.value?.close()});
function drag(e:PointerEvent){
  if(!screen.value?.hasPointerCapture(e.pointerId))return;
  rig.value?.orbit(e.movementX*.012,e.movementY*.012);
}
function key(e:KeyboardEvent){
  const arrows:Record<string,number[]>={ArrowLeft:[-.12,0],ArrowRight:[.12,0],ArrowUp:[0,-.12],ArrowDown:[0,.12]};
  const step=arrows[e.key];
  if(step){e.preventDefault();rig.value?.orbit(step[0],step[1])}
}
</script>
<template>
 <dialog ref="panel" @keydown.stop @close="emit('close')" aria-label="M35 Rangefinder">
   <header><span>{{tr('3D example')}}</span><button @click="panel?.close()" :aria-label="tr('Close')"><Icon name="x"/></button></header>
   <h2>M35 Rangefinder</h2>
   <div class="space">
     <canvas ref="screen" tabindex="0" :aria-label="tr('Drag to rotate or use the arrow keys')" @keydown="key" @pointerdown="screen?.setPointerCapture($event.pointerId)" @pointermove="drag"/>
     <span v-if="!rig">{{tr(failed?"This example needs WebGPU. You can still start with a prompt.":"Opening the model…")}}</span>
     <div v-if="rig && mode==='study'" class="line" :style="{left:cut*100+'%'}"></div>
     <input v-if="rig && mode==='study'" type="range" min="0" max="1" step=".005" v-model.number="cut" :aria-label="tr('Blueprint overlay')" @input="rig?.slice(cut)">
   </div>
   <div class="select" v-if="rig"><button v-for="[id,label] of choices" :key="id" type="button" :aria-pressed="mode===id" @click="cut=.36;mode=id;rig?.choose(id)">{{tr(label)}}</button></div>
   <footer><span v-if="rig"><Icon name="orbit" :size="18"/>{{tr('Drag to rotate')}}</span><button @click="emit('use',tr('A silver and black rangefinder camera with a 35 mm lens, a working iris and a knurled focus ring.'))">{{tr('Use as prompt')}} ↗</button></footer>
 </dialog>
</template>
<style scoped>
dialog{border:1px solid #ffffff29;margin:auto;width:min(820px,96vw);border-radius:26px;color:#f3f6ff;max-height:95dvh;padding:18px 22px;background:radial-gradient(ellipse 70% 57% at 48% 42%,#4868a3,#132747 54%,#0c1422);box-shadow:0 36px 130px #05133488;overflow:auto;font:14px/1.4 var(--font-sans)}
dialog::backdrop{background:#030e2f77;backdrop-filter:blur(18px)}
header,footer,button,.select,footer span{display:flex;align-items:center;gap:8px}
header,footer{justify-content:space-between}
header span{font:11px ui-monospace,monospace;letter-spacing:.15em;text-transform:uppercase;color:#91d3ff}
h2{margin:0;letter-spacing:-.055em;font-size:clamp(23px,4vw,36px)}
button{border:1px solid #fff2;background:#ffffff0c;border-radius:40px;cursor:pointer;color:inherit;font:500 13px var(--font-sans);min-height:42px;padding:0 17px;justify-content:center}
header button{width:42px;padding:0}
button:hover{background:#fff2}
.space{position:relative;height:min(50vh,57vw)}
canvas{width:100%;height:100%;touch-action:none;cursor:grab;display:block}
canvas:active{cursor:grabbing}
.space span{position:absolute;top:45%;left:10%;right:10%;text-align:center}
.line{position:absolute;top:3%;bottom:5%;width:1px;background:linear-gradient(transparent,#9edaff 15%,#c6fdff 89%,transparent);pointer-events:none}
input{position:absolute;margin:0;bottom:-12px;left:0;appearance:none;width:100%;height:40px;cursor:ew-resize;background:none;touch-action:none}
input::-webkit-slider-thumb{appearance:none;width:25px;height:25px;background:#abeaff;border-radius:50%;box-shadow:0 0 18px #47aeffc4;border:5px solid #14376b}
.select{justify-content:center;margin:30px 0 22px;flex-wrap:wrap}
button[aria-pressed=true]{background:#a9e4ff;color:#122543}
footer{padding-top:16px;border-top:1px solid #fff2}
footer span{color:#b3c8e6;font-size:12px}
footer button{background:#fff;color:#15284c;font-weight:630}
footer button:hover{background:#dbefff}
@media(max-width:550px){dialog{padding:14px}.select{display:grid;grid-template-columns:1fr 1fr}.space{height:68vw}}
</style>
