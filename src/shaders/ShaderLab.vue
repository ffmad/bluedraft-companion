<script setup lang="ts">
import { computed, ref } from "vue";
import { normalizeShaders, shaderGain, type Settings, type Recommendation, type ShaderId } from "../../packages/design-brain/shaders.mjs";
import { preset, recipes, remember, useRecipe } from "./recipes.ts";
import Icon from "../components/StudioIcon.vue";

const props = defineProps<{
  status?:string; canSave?:boolean; project?:string; asset?:string;
  plan:Recommendation[]; settings?: Settings; fps?: number; floating?:boolean; closable?:boolean;
}>();
const emit = defineEmits<{ change:[value:Settings]; commit:[]; close:[] }>();
const value = computed(()=>normalizeShaders(props.settings));
const saved = ref(recipes());
const available = computed(()=>saved.value.filter(r=>props.plan.some(s=>r.settings.gains[s.id]!=null)));
const name = ref(""), feedback = ref("");
const selected = computed(()=> {
  if(!value.value.enabled) return "";
  return ["subtle","natural","rich"].find(mode=>{
    const p = preset(props.plan,mode);
    return props.plan.every(({id})=>Math.abs(shaderGain(p,id)-shaderGain(value.value,id))<.001);
  });
});
function apply(v: Settings, commit=true) {
  feedback.value = "";
  emit("change",v);
  if (commit) emit("commit");
}
function slide(id:ShaderId, event: Event) {
  apply({enabled:true, gains:{...value.value.gains,[id]:(event.target as HTMLInputElement).valueAsNumber/100}},false);
}
function key(event: KeyboardEvent) {
  if (event.key === "Escape") { event.preventDefault(); emit("close"); }
}
const exporting=ref(false);
const result=ref("");
async function exportModel() {
  if(!props.project||!props.asset||exporting.value) return;
  exporting.value=true;
  result.value="";
  try {
    const res=await fetch("/api/project/"+encodeURIComponent(props.project)+"/look.glb",{
      method:"POST",headers:{"Content-Type":"application/json"},redirect:"error",
      body:JSON.stringify({look:{version:1,...value.value},asset:props.asset})
    });
    if (!res.ok) throw Error((await res.json()).error);
    const link=document.createElement("a");
    link.href=URL.createObjectURL(await res.blob());
    link.download="Jolteon-preview.glb";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),5000);
    result.value=(res.headers.get("X-Look-Applied")||"0")+" materials adjusted. Textures and motion preserved.";
  } catch(error) { result.value=error instanceof Error ? error.message : "Export failed."; }
  finally { exporting.value=false; }
}
function save() {
  if(!remember(name.value,value.value,props.plan)) {feedback.value="Could not save in this browser."; return;}
  saved.value = recipes();
  feedback.value="Saved on this device";
  name.value="";
}
</script>
<template>
  <section class="shader-lab" :class="{floating}" aria-label="Shader lab" @keydown.stop="key" @pointerdown.stop>
    <header><strong>Shader lab</strong><span class="sh-rate" title="Live frame rate including rendering and presentation">WebGPU · {{ fps ? fps+' fps' : 'Still' }}</span>
      <button v-if="floating || closable" aria-label="Close shader lab" @click="emit('close')"><Icon name="x" :size="16"/></button>
    </header>
    <p v-if="!plan.length">No supported effects detected. Try adding mist or snowfall in Sky.</p>
    <template v-else>
      <div v-if="status" class="sh-status" role="status">
        <span>{{status}}</span><button v-if="canSave" type="button" @click="emit('commit')">Save look</button>
      </div>
      <div class="sh-pair" aria-label="Compare shader settings">
        <button v-for="b in [false,true]" :key="String(b)" :aria-pressed="b===value.enabled" :data-shader-mode="b?'after':'before'" @click="apply({...value,enabled:b})">
          <b>{{ b?'B':'A' }}</b> {{ b?'Enhanced':'Original' }}
        </button>
      </div>
      <div class="sh-presets">
        <button v-for="mode in ['subtle','natural','rich']" :key="mode" :data-shader-preset="mode" :aria-pressed="selected===mode" @click="apply(preset(plan,mode,value))">{{mode}}</button>
      </div>
      <div class="sh-row" v-for="s in plan" :key="s.id" :style="{'--level':Math.round(shaderGain(value,s.id)*100)+'%'}">
        <label :title="s.description">
          <span>{{s.title}}</span><output>{{ Math.round(shaderGain(value,s.id)*100) }}%</output>
          <input type="range" :aria-label="s.title" :data-effect="s.id" min="0" max="100" step="1"
            :value="Math.round(shaderGain(value,s.id)*100)" @input="slide(s.id,$event)" @change="emit('commit')" />
        </label>
        <small :title="s.evidence.join(' · ')">{{s.evidence.join(' · ')}}</small>
      </div>
      <slot/>
      <details v-if="project && asset && !asset.includes('/')">
        <summary>Jolteon preview</summary>
        <small>Exports a copy with approximate colour and roughness. Procedural detail, lighting and weather stay in WebGPU.</small>
        <button type="button" class="sh-export" :disabled="exporting" @click="exportModel">{{ exporting ? 'Preparing…' : 'Download preview GLB' }}</button>
        <small role="status">{{ result }}</small>
      </details>
      <details>
        <summary>My presets <span>{{available.length}}</span></summary>
        <div class="sh-saved">
          <button v-for="r in available" :key="r.name" @click="apply(useRecipe(plan,value,r))">{{r.name}}</button>
        </div>
        <form @submit.prevent="save"><input aria-label="Preset name" maxlength="40" placeholder="Name this look" v-model="name"/><button :disabled="!name.trim() || !value.enabled">Save</button></form>
        <small role="status">{{feedback || 'Local to this browser. Matching layers transfer across projects.'}}</small>
      </details>
    </template>
  </section>
</template>
<style scoped>
.sh-status{display:flex;align-items:center;justify-content:space-between;gap:7px;font-size:11px;color:var(--tint)}
.sh-status button{flex:none}
.sh-export{margin-top:8px}
.shader-lab{--tint:#a5f0d7;--soft:#a8bac9;display:grid;gap:9px;min-width:0;line-height:1.35;color:#eef5ff;font:13px/1.35 system-ui,sans-serif;letter-spacing:0;font-variant-numeric:tabular-nums;text-align:left}
.shader-lab.floating{position:absolute;z-index:8;right:var(--safe,18px);top:calc(60px + var(--safe,18px) + env(safe-area-inset-top));width:min(302px,calc(100% - 32px));box-sizing:border-box;max-height:calc(100% - 222px - env(safe-area-inset-top));overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;background:#101b25f5;backdrop-filter:blur(19px);border:1px solid #c5dafa33;border-radius:18px;padding:15px;box-shadow:0 16px 55px #0005}
.shader-lab header,.sh-presets,.sh-pair,.shader-lab form,.sh-saved{display:flex;align-items:center;gap:6px}
.shader-lab header strong{font-size:15px;letter-spacing:-.3px;flex:1}.sh-rate{font-size:11px;color:var(--tint)}
.shader-lab button,.shader-lab form input{appearance:none;min-height:32px;min-width:0;border:0;display:inline-flex;align-items:center;justify-content:center;border-radius:8px;color:inherit;font:500 12px/1.25 system-ui,sans-serif;cursor:pointer;background:#deeeff0d;padding:6px 8px;gap:6px}
.shader-lab button:hover{background:#efffff24}.shader-lab button:focus-visible,.shader-lab input:focus-visible{outline:2px solid var(--tint);outline-offset:2px}
.sh-pair{background:#0005;padding:3px;border-radius:11px}.sh-pair button,.sh-presets button{flex:1;text-transform:capitalize;background:none}
.sh-pair button[aria-pressed=true]{color:#0e2923;background:var(--tint)}.sh-pair b{font:600 10px ui-monospace,monospace;opacity:.75}
.sh-presets button{border:1px solid #bbcde52b;color:#c5d1de}.sh-presets button[aria-pressed=true]{background:#9edcc719;border-color:#99e8ce80;color:var(--tint)}
.sh-row label{display:grid;grid-template-columns:1fr auto;align-items:center;font-weight:530;color:#f1f5fa;font-size:12px}.sh-row output{font-size:11px;color:var(--tint)}
.sh-row input[type=range]{grid-column:1/-1;cursor:pointer;appearance:none;margin:0;width:100%;height:24px;accent-color:var(--tint);background:linear-gradient(to right,var(--tint) var(--level),#5a7085 var(--level)) center / 100% 3px no-repeat}
.sh-row input[type=range]::-webkit-slider-thumb{appearance:none;width:12px;height:12px;background:#dafff3;border-radius:50%;box-shadow:0 1px 5px #0008}
.shader-lab small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--soft);font-size:11px}.sh-row{min-width:0}
.shader-lab details{min-width:0;border-top:1px solid #afcbe226;padding-top:10px}.shader-lab summary{cursor:pointer;font-weight:550}.shader-lab summary span{color:var(--soft);float:right}.sh-saved{flex-wrap:wrap;margin-top:8px}.sh-saved button{overflow-wrap:anywhere}
.shader-lab form{margin:8px 0}.shader-lab form input{flex:1;cursor:text}.shader-lab button:disabled{opacity:.55}.shader-lab details small{white-space:normal}
@media (max-height:920px) and (min-width:681px) {
  .shader-lab.floating {gap:6px}
  .floating .sh-row label {grid-template-columns:90px minmax(54px,1fr) 30px;column-gap:7px}
  .floating .sh-row label input[type=range] {grid-column:2;grid-row:1}
  .floating .sh-row label output {grid-column:3;grid-row:1;text-align:right}
  .floating .sh-row small {display:block;font-size:10px}
}
@media(max-width:680px){.shader-lab.floating{right:8px;left:8px;top:auto;bottom:calc(102px + env(safe-area-inset-bottom));max-height:39%;width:auto;padding:12px}.shader-lab button{min-height:38px}}
@media(max-height:500px){.shader-lab.floating{left:auto;top:60px;bottom:58px;right:9px;height:auto;width:265px;max-height:none}}
</style>
