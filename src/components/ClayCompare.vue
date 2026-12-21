<script setup lang="ts">
import {computed,ref,onMounted,onBeforeUnmount} from "vue";
import type {BuildRun,RevisionPart} from "../utils/buildSession";

const props=defineProps<{facts:NonNullable<BuildRun["revisionFacts"]>;prior:boolean;busy:boolean}>();
const emit=defineEmits<{previous:[boolean];examine:[RevisionPart];close:[]}>();
const index=defineModel<number>("index",{required:true});
const beforeButton=ref<HTMLButtonElement>();
const part=computed(()=>props.facts.items[index.value]);
const label=computed(()=>part.value?.id.replace(/[_-]+/g," ").replace(/^\w/,s=>s.toUpperCase()));
const detail=computed(()=>{
  const p=part.value;
  if(!p)return props.facts.partial?"Some parts could not be compared":"No difference found in sampled shapes";
  if(p.kind==="added")return "Added in this revision";
  if(p.kind==="removed")return "Removed in this revision";
  const changes=[];
  if(p.kinds?.includes("shape"))changes.push(p.detailMm?"Edge or surface changed":"Shape changed");
  if(p.kinds?.includes("position")&&p.posDeltaMm)changes.push("Moved "+Number(Math.hypot(...p.posDeltaMm).toPrecision(3))+" mm");
  if(p.kinds?.includes("size")&&p.sizeDeltaMm)changes.push("Size changed by up to "+Math.max(...p.sizeDeltaMm.map(Math.abs))+" mm");
  return changes.join(" · ");
});
function advance(dir:number){
  const n=props.facts.items.length;
  const i=(index.value+dir+n)%n;
  index.value=i;
  emit("examine",props.facts.items[i]);
  emit("previous",props.facts.items[i].kind==="removed");
}
function shortcut(e:KeyboardEvent){
  if(e.defaultPrevented||e.altKey||e.metaKey||e.ctrlKey||(e.target as Element)?.closest?.("input,textarea,select,[contenteditable=true]"))return;
  if(e.key==="Escape")emit("close");
  else if(e.key==="ArrowLeft"||e.key==="ArrowRight"){
    if(!props.busy)emit("previous",e.key==="ArrowLeft");
  }else return;
  e.preventDefault();e.stopPropagation();
}
onMounted(()=>{
  beforeButton.value?.focus({preventScroll:true});
  if(part.value?.kind==="removed")emit("previous",true);
  window.addEventListener("keydown",shortcut,true);
});
onBeforeUnmount(()=>window.removeEventListener("keydown",shortcut,true));
</script>
<template>
  <section class="clay-review" aria-label="Compare shapes">
    <div class="changed">
      <div v-if="facts.items.length>1" class="arrows">
        <button :disabled="busy" aria-label="Previous difference" @click="advance(-1)">‹</button>
        <span>{{index+1}} / {{facts.items.length}}</span>
        <button :disabled="busy" aria-label="Next difference" @click="advance(1)">›</button>
      </div>
      <div class="description" aria-live="polite">
        <b>{{label||"Check both shapes"}}<small v-if="facts.partial">Partial comparison</small></b>
        <span>{{detail}}<template v-if="part?.detailMm"> · {{part.maxSurfaceDeltaMm}} mm at sample</template></span>
      </div>
    </div>
    <div class="switches">
      <div role="group" aria-label="Show revision">
        <button ref="beforeButton" :aria-pressed="prior" :aria-disabled="busy" @click="!busy&&emit('previous',true)">Before</button>
        <button :aria-pressed="!prior" :aria-disabled="busy" @click="!busy&&emit('previous',false)">After</button>
      </div>
      <button v-if="part" :disabled="busy" @click="emit('examine',part)">Detail</button>
      <button class="return" @click="emit('close')">Back to clay</button>
    </div>
  </section>
</template>
<style scoped>
.clay-review,.changed,.switches,.arrows,[role=group]{display:flex;align-items:center;gap:10px;min-width:0}
.clay-review{flex:none;justify-content:space-between;background:#f4f8fc;color:#193d5e;padding:13px clamp(10px,3.3cqw,48px);border-top:1px solid #cfdfef}
.description{display:grid;min-width:0;gap:4px;font-size:14px}
.description b,.description span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.description span,.arrows span,small{color:#475e74;font-size:12px;font-variant-numeric:tabular-nums}
.arrows,.switches{flex:none}
small{margin-left:8px}
.clay-review button{border:1px solid #c9daeb;background:white;padding:7px 13px;border-radius:9px;font-size:13px;font-weight:600;cursor:pointer;min-height:44px;color:#244b71;white-space:nowrap}
.arrows button{width:42px;font-size:19px}
[role=group]{border-radius:12px;background:#dfeaf6;padding:3px;gap:2px}
[role=group] button{background:none;border-color:transparent}
[role=group] [aria-pressed=true]{background:white;box-shadow:0 2px 5px #00234222;color:#0a58be}
button.return{color:white;border-color:transparent;background:#115cb7}
.clay-review button:focus-visible{outline:2px solid #3e85c2;outline-offset:1px}
@container creation (width < 780px){
  .clay-review{flex-direction:column;align-items:stretch;gap:9px;padding-block:10px}
  .switches{gap:5px}.clay-review button{padding-inline:clamp(4px,2.2cqw,13px)}.return{margin-left:auto}
  .description span{font-size:11px;white-space:normal}.arrows{gap:3px}
}
@container creation (height < 460px){.clay-review{flex-direction:row;gap:5px;padding-block:4px}.clay-review button{min-height:35px;padding:3px 7px}}
</style>
