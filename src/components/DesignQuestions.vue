<script setup lang="ts">
import {exposure,nextObservation,type Exposure} from "../utils/nextObservation";
import { computed, shallowRef, ref, watch, nextTick } from "vue";
import { tr } from "../i18n";
import DetailGlyph from "./DetailGlyph.vue";
import StudioIcon from "./StudioIcon.vue";
import {detailChoices, finishes, movementChoices, photoTargets, purposes, scaleChoices, validScope, type DesignScope} from "../utils/designScope";

const scope=defineModel<DesignScope>({required:true});
const props=defineProps<{photos:{url:string;label:string}[];exact:boolean;illustrated?:boolean}>();
const emit=defineEmits<{references:[]}>();
const strip=ref<HTMLElement>();
const dimension=ref<HTMLInputElement>();
const readings=shallowRef<Exposure[]>([]);
const dismissed=ref(false);
function observe(){
  const images=strip.value?.querySelectorAll("img");
  readings.value=images?Array.from(images).map(exposure).filter((s):s is Exposure=>!!s):[];
}
watch(()=>props.photos.map(p=>p.url),(a,b)=>{
  if(a.length===b.length&&a.every((url,i)=>url===b[i]))return;
  dismissed.value=false;
  observe();
},{flush:"post"});
const tip=computed(()=>dismissed.value?undefined:nextObservation(scope.value,props.exact,props.photos.length,readings.value));
function followUp(){
  if(tip.value?.id!=="measure"){emit("references");return;}
  scope.value.scale="measured";
  dismissed.value=true;
  nextTick(()=>dimension.value?.focus());
}
const detailHelp=computed(()=>({
  blockout:"Main shapes and proportions for testing the layout.",
  standard:"Finished surfaces and the parts you can see.",
  hero:"Fine texture, seams and small features for close-ups.",
})[scope.value.detail]);
const targetHelp=computed(()=>({
  subject:props.photos.length>1?"Use different angles of one subject. Leave out the background.":"Leave out the background.",
  scene:"Keep the objects together and preserve their layout.",
  style:"Borrow the finish and colours. Design the shape from your idea.",
  unknown:"Leave the subject and background undecided.",
})[scope.value.photoTarget||"unknown"]);
</script>

<template>
  <div class="scope-questions">
    <fieldset class="question" v-if="photos.length">
      <legend>{{tr("What should we take from the photos?")}}</legend>
      <div ref="strip" class="photo-strip">
        <img @load="observe" v-for="(img,i) in photos" :key="i" :src="img.url" :alt="img.label" :title="img.label"/>
        <small>{{tr(targetHelp)}}</small>
      </div>
      <aside v-if="tip" class="view-tip">
        <span>{{tr(tip.text)}}</span>
        <button type="button" @click="followUp">{{tr(tip.id==='measure'?'Add a dimension':'Review photos')}}</button>
        <button type="button" @click="dismissed=true">{{tr("Skip")}}</button>
      </aside>
      <div class="segments photo-targets">
        <template v-for="(label,key) in photoTargets" :key="key">
          <button v-if="!exact || key!=='style'" :aria-pressed="scope.photoTarget===key" type="button" @click="scope.photoTarget=key">{{tr(label)}}</button>
        </template>
      </div>
      <details class="extra">
        <summary>{{tr("Details to keep or leave out")}}<StudioIcon v-if="scope.keep||scope.ignore" name="check" :size="15"/></summary>
        <label class="scope-select"><span>{{tr("Keep")}}</span>
          <input class="text-input" :aria-label="tr('Keep from photos')" v-model="scope.keep" :placeholder="tr('What should stay?')" maxlength="360"/>
        </label>
        <label class="scope-select"><span>{{tr("Ignore")}}</span>
          <input class="text-input" :aria-label="tr('Ignore in photos')" v-model="scope.ignore" :placeholder="tr('What should we leave out?')" maxlength="360"/>
        </label>
      </details>
    </fieldset>
    <fieldset class="question">
      <legend>{{tr("How detailed should it be?")}}</legend>
      <div class="segments detail-level">
        <button v-for="(label,key) in detailChoices" :key="key" type="button"
          :aria-pressed="scope.detail===key" @click="scope.detail=key">
          <DetailGlyph v-if="illustrated" :level="key"/><StudioIcon v-else :name="key==='hero'?'sparkles':key==='blockout'?'cube':'layers'" :size="16"/>{{tr(label)}}
        </button>
      </div>
      <small>{{tr(detailHelp)}}</small>
    </fieldset>
    <div class="choices">
      <label class="scope-select"><span>{{tr("Intended use")}}</span>
        <select class="text-input" v-model="scope.purpose">
          <option v-for="(label,key) in purposes" :key="key" :value="key">{{tr(label)}}</option>
        </select>
      </label>
      <label class="scope-select"><span>{{tr("Scale")}}</span>
        <select class="text-input" v-model="scope.scale">
          <option v-for="(label,key) in scaleChoices" :key="key" :value="key">{{tr(label)}}</option>
        </select>
      </label>
      <div class="scale-measure" v-if="scope.scale==='measured'">
        <input class="text-input" ref="dimension" v-model="scope.measurement" :aria-label="tr('Dimension')" :placeholder="tr('e.g. seat height')" maxlength="100"/>
        <input class="text-input" type="number" v-model.number="scope.length" min="0" step="any" inputmode="decimal"
          :aria-label="tr('Length')" :placeholder="tr('Length')"/>
        <select v-model="scope.unit" class="text-input" :aria-label="tr('Unit')">
          <option v-for="unit in ['mm','cm','m','in']" :key="unit">{{unit}}</option>
        </select>
        <small v-if="!validScope(scope)">{{tr("Name the dimension and enter a positive length.")}}</small>
      </div>
      <small v-else-if="scope.purpose==='fabrication'||exact" class="advice">{{tr("A photo alone can’t establish real size. You can save a draft and confirm measurements later.")}}</small>
      <label class="scope-select"><span>{{tr("Motion")}}</span>
        <select class="text-input" v-model="scope.motion">
          <option v-for="(label,key) in movementChoices" :key="key" :value="key">{{tr(label)}}</option>
        </select>
      </label>
      <textarea v-if="illustrated && scope.motion==='movable'" class="text-input motion-answer" rows="2" v-model="scope.movingParts"
        :aria-label="tr('Moving parts')" :placeholder="tr('What should move, and how?')" maxlength="360"/>
      <input v-else-if="scope.motion==='movable'" class="text-input" v-model="scope.movingParts"
        :aria-label="tr('Moving parts')" :placeholder="tr('What should move, and how?')" maxlength="360"/>
      <small v-else-if="scope.purpose==='film' && scope.motion==='unknown'">{{tr("Choose moving parts to describe what should animate.")}}</small>
      <label class="scope-select"><span>{{tr("Finish")}}</span>
        <select class="text-input" v-model="scope.finish">
          <option v-for="(label,key) in finishes" :key="key" :value="key">{{tr(label)}}</option>
        </select>
      </label>
      <label class="inside"><input type="checkbox" v-model="scope.cutaway"/>{{tr("Show the inside in a cutaway")}}</label>
    </div>
  </div>
</template>

<style scoped>
.scope-questions,.choices,.question{display:grid;min-width:0;grid-template-columns:minmax(0,1fr);gap:10px;font-size:13px}
.question{padding:0;margin:0;border:0;gap:7px}
.question legend{padding:0;margin:0 0 8px;font-size:14px;font-weight:650}
.segments{display:flex;align-items:stretch;padding:3px;gap:3px;background:var(--bg-root);border:1px solid var(--border-subtle);border-radius:12px}
.segments button{flex:1;min-width:0;display:flex;align-items:center;justify-content:center;gap:6px;border:1px solid transparent;border-radius:9px;background:transparent;color:inherit;font:inherit;font-weight:550;min-height:44px;cursor:pointer;padding:5px;line-height:1.23}
.segments button:hover{background:var(--bg-panel)}
.segments button[aria-pressed=true]{background:var(--bg-panel);border-color:var(--cyan);color:var(--cyan);box-shadow:0 1px 4px #0a336313}
small{font-size:12px;line-height:1.45;color:var(--text-muted)}
.advice{background:color-mix(in srgb,var(--cyan) 6%,transparent);padding:8px 10px;border-radius:8px}
.photo-strip,.scope-select,.inside{display:flex;align-items:center;gap:9px}
.photo-strip{flex-wrap:wrap}.photo-strip small{flex:1 0 140px}
.photo-strip img{height:52px;width:52px;object-fit:contain;background:var(--bg-root);border-radius:8px}
.extra{border-bottom:1px solid var(--border-subtle);margin-bottom:3px}
.extra summary{color:var(--cyan);cursor:pointer;padding:12px 0;line-height:20px}
.extra summary svg{margin-left:6px;vertical-align:middle}
.extra .scope-select{margin-bottom:8px}
.scope-select span{flex:0 0 29%;font-weight:550}
.scope-select :is(select,input){flex:1;min-width:0}
.text-input{min-height:44px;width:100%;font:inherit;font-size:14px;min-width:0}
.view-tip{display:flex;align-items:center;flex-wrap:wrap;gap:3px 12px;padding:8px 12px;background:color-mix(in srgb,currentColor 6%,transparent);border-radius:12px;font-size:13px;line-height:1.4}
.view-tip span{flex:1 1 220px}
.view-tip button{color:inherit;background:none;border:0;font:inherit;cursor:pointer;font-weight:650;padding:0 4px;min-height:40px}
.view-tip button:last-child{font-weight:400}
.scale-measure{display:grid;grid-template-columns:minmax(0,1fr) 26% 23%;gap:6px}
.scale-measure small{grid-column:1/-1}
.inside{min-height:36px;cursor:pointer}.inside input{accent-color:var(--cyan);margin:0;width:17px;height:17px}
@media(max-width:480px){
  .choices{gap:6px}.segments button{font-size:12px;gap:4px}.segments svg{display:none}
  .scope-select span{flex-basis:27%}.inside{min-height:44px}.photo-strip small{flex-basis:125px}
}
</style>
