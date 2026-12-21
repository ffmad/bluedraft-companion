<script setup lang="ts">
import {computed,ref,onMounted,onBeforeUnmount} from "vue";
import type {PerspectiveCamera} from "three";
import type {PlacementStudy} from "../utils/placementStudy";
import {tr} from "../i18n";
import Icon from "./StudioIcon.vue";

const props=defineProps<{body:PlacementStudy;name:string;units:string;camera:PerspectiveCamera}>();
const emit=defineEmits<{close:[];redraw:[];pin:[(error?:string)=>void]}>();
const area=ref<HTMLElement>(),vertical=ref(false),held=ref(false);
type Point=[number,number,number];
const offset=ref<Point>([0,0,0]),prior=ref<Point[]>([]);
const moved=computed(()=>offset.value.some(v=>v!==0));
const start=ref<Point>([0,0,0]);
let id:number|undefined,drag:ReturnType<PlacementStudy["drag"]>|undefined;
const confirm=ref(false),saving=ref(false),issue=ref("");
function save(){
  if(saving.value||!moved.value)return;
  saving.value=true;
  issue.value="";
  emit("pin",error=>{saving.value=false;issue.value=error||""});
}
const names=["X","Y","Z"];
function set(p:Point){
  props.body.move(p);
  offset.value=props.body.delta.toArray();
  emit("redraw");
}
function checkpoint(from:Point){
  if(from.some((n,i)=>n!==offset.value[i]))prior.value=[...prior.value.slice(-19),from];
}
function undo(){
  const last=prior.value.pop();
  if(last)set(last);
}
function reset(){const old=offset.value;set([0,0,0]);checkpoint(old)}
function edit(i:number,event:Event){
  const input=event.target as HTMLInputElement;
  const p=offset.value.slice() as Point,old=offset.value;
  if(Number.isFinite(input.valueAsNumber)){
    p[i]=input.valueAsNumber;
    set(p);checkpoint(old);
  }
  input.value=String(Number(offset.value[i].toPrecision(6)));
}
function down(e:PointerEvent){
  if(confirm.value||held.value||e.button!==0||!e.isPrimary||!area.value)return;
  id=e.pointerId;held.value=true;area.value.setPointerCapture(id);
  area.value.focus({preventScroll:true});
  start.value=offset.value;
  drag=props.body.drag(props.camera,area.value.getBoundingClientRect(),e.clientX,e.clientY,vertical.value||e.shiftKey);
}
function move(e:PointerEvent){if(id===e.pointerId&&drag)set(drag(e.clientX,e.clientY))}
function end(e:PointerEvent,cancel=false){
  if(id!==e.pointerId)return;
  id=undefined;drag=undefined;held.value=false;
  if(cancel)set(start.value);
  else checkpoint(start.value);
}
function keys(e:KeyboardEvent){
  if(e.key==="Escape"){if(confirm.value)confirm.value=false;else emit("close");return}
  if(confirm.value)return;
  if(e.target instanceof HTMLInputElement)return;
  if(e.key==="z"&&(e.ctrlKey||e.metaKey)){e.preventDefault();undo();return}
  const horizontal=e.key==="ArrowLeft"||e.key==="ArrowRight";
  if(!horizontal&&e.key!=="ArrowUp"&&e.key!=="ArrowDown")return;
  e.preventDefault();
  const p=offset.value.slice() as Point,old=offset.value;
  p[horizontal?0:vertical.value?1:2]+=(e.shiftKey?10:1)*props.body.step*(["ArrowRight","ArrowUp"].includes(e.key)?1:-1);
  set(p);checkpoint(old);
}
onMounted(()=>area.value?.focus({preventScroll:true}));
onBeforeUnmount(()=>{if(id!==undefined&&area.value?.hasPointerCapture(id))area.value.releasePointerCapture(id)});
</script>
<template>
 <section class="arrange-overlay" @keydown.stop="keys" :aria-label="tr('Try placement')">
   <div ref="area" class="surface" :inert="confirm" tabindex="0" :class="{held,vertical}" :aria-label="tr('Drag to move. Arrow keys adjust the offset.')" @pointerdown="down" @pointermove="move" @pointerup="end($event)" @pointercancel="end($event,true)" @lostpointercapture="end($event,true)"></div>
   <div class="top">
     <div class="title"><strong>{{name}}</strong><span v-if="body.ids.length>1">{{body.ids.length}} {{tr('linked parts')}}</span></div>
     <button type="button" :aria-label="tr('Close preview')" @click="emit('close')"><Icon name="x"/></button>
   </div>
   <div v-if="confirm" class="bar confirmation" aria-live="polite">
     <strong>{{tr('Request this move?')}}</strong>
     <div class="delta"><span v-for="(axis,i) in names" :key="axis">{{axis}} {{Number(offset[i].toPrecision(6))}} {{units}}</span></div>
     <p>{{tr("Saves a review pin. The original stays in place.")}}</p>
     <p v-if="issue" role="alert">{{issue}}</p>
     <div class="tools">
       <button type="button" :disabled="saving" @click="confirm=false">{{tr("Back")}}</button>
       <button type="button" :disabled="saving" class="save" @click="save">{{tr(saving?"Saving…":"Save pin")}}</button>
     </div>
   </div>
   <div v-else class="bar">
    <div class="tools">
      <button type="button" :aria-pressed="!vertical" @click="vertical=false">{{tr("Slide")}}</button>
      <button type="button" :aria-pressed="vertical" @click="vertical=true">{{tr("Lift")}}</button>
      <button type="button" :disabled="!prior.length" @click="undo">{{tr("Undo")}}</button>
      <button type="button" :disabled="!moved" @click="reset">{{tr("Reset")}}</button>
      <button type="button" class="save" :disabled="!moved" @click="issue='';confirm=true"><Icon name="pin" :size="16"/>{{tr("Pin move")}}</button>
    </div>
    <div class="fields">
     <label v-for="(k,i) in names" :key="k">{{k}}
       <input type="number" :aria-label="k+' '+tr('offset')" :value="Number(offset[i].toPrecision(6))" :step="body.step" @change="edit(i,$event)" @keydown.enter="($event.target as HTMLInputElement).blur()"/>
     </label>
     <span>{{units}}</span>
    </div>
    <p>{{tr(moved?"Preview only. Pin to request a checked revision.":vertical?"Drag up or down to try a new height.":"Drag the model to try a new position.")}}</p>
   </div>
 </section>
</template>
<style scoped>
.arrange-overlay{position:absolute;inset:0;z-index:160;pointer-events:auto;container-type:size;color:var(--text-main)}
.surface{position:absolute;inset:0;touch-action:none;cursor:grab;outline-offset:-4px;user-select:none}
.surface.vertical{cursor:ns-resize}.surface.held{cursor:grabbing}
.title,.bar,.top button{background:color-mix(in srgb,var(--bg-panel) 93%,transparent);border:1px solid var(--border-subtle);box-shadow:0 5px 18px #0a18451f;backdrop-filter:blur(14px);border-radius:18px}
.top,.bar{position:absolute;left:50%;transform:translateX(-50%);font-size:13px}
.top,.title,.tools,.fields,button,label{display:flex;align-items:center;gap:8px}
.top{top:12px;max-width:95%}.top button{width:44px;flex-shrink:0}
.title{min-width:0;padding:9px 17px;min-height:44px;white-space:nowrap}
.title strong{overflow:hidden;text-overflow:ellipsis}
.title span,.fields span,p{font-size:12px;color:var(--text-muted)}
.bar{width:min(445px,calc(100% - 18px));bottom:12px;padding:7px}
.tools{gap:2px}
button{justify-content:center;font:inherit;font-weight:550;padding:0 12px;min-height:44px;cursor:pointer;color:inherit;background:transparent;border:0;border-radius:12px}
button:disabled{opacity:.48;cursor:default}
button[aria-pressed=true],button:hover:enabled{color:var(--cyan);background:var(--cyan-soft)}
button.save{background:#2156e9;color:#fff;margin-left:auto}button.save:hover:enabled{background:#1246bd;color:#fff}
.fields{padding:6px;gap:12px}
label{min-width:0;flex:1;font-size:12px;color:var(--text-muted)}
input{min-width:0;width:100%;height:35px;border-radius:9px;border:1px solid var(--border-subtle);background:var(--bg-root);font-size:14px;color:var(--text-main);padding:0 6px;font-variant-numeric:tabular-nums}
p{margin:2px 4px 4px;text-align:center}
@container(max-width:480px){button{padding:0 6px;gap:3px;font-size:12px}.fields,label{gap:5px}input{font-size:16px}.save svg{display:none}}
@container(max-height:420px){.bar{bottom:4px}.top{top:4px}.bar:not(:focus-within) .fields,.bar:not(.confirmation) p{display:none}.bar{padding:4px;max-width:393px}}
.confirmation{padding:12px;text-align:center}.delta{display:flex;justify-content:space-evenly;gap:5px;flex-wrap:wrap;margin:10px 0;font-variant-numeric:tabular-nums}
.confirmation .tools{margin-top:10px}.confirmation button{padding:0 16px}
</style>
