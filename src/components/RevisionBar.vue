<script setup lang="ts">
import {computed,ref,watch} from "vue";
import {motionChange,type MotionChange} from "../brain/motionPreview";
import Icon from "./StudioIcon.vue";
import {tr} from "../i18n";

const props=defineProps<{selection?:{id:string;title:string}|null; pins:number; version?:number; busy?:boolean;adjustMotion?:(c:MotionChange)=>void}>();
const emit=defineEmits<{request:[edit:{text:string;part?:{id:string;title:string}}]; deselect:[]; pin:[]}>();
const draft=ref(""), field=ref<HTMLTextAreaElement>();
// Once typing starts, subsequent clicks on the model must not silently retarget the edit.
const fixed=ref<{id:string;title:string}|null>();
watch(draft,(v,old)=>{if(!old && v)fixed.value=props.selection || null;if(!v)fixed.value=null},{flush:"sync"});
const target=computed(()=>draft.value?fixed.value:props.selection);
const preview=computed(()=>props.adjustMotion?motionChange(draft.value):null);
function tryLocal(){
  if(!preview.value||!props.adjustMotion)return;
  props.adjustMotion(preview.value);
  field.value?.blur();
}
function untarget(){
  fixed.value=null;
  emit('deselect');
  field.value?.focus();
}
function submit(){
  if(!props.busy&&draft.value.trim())emit("request",{text:draft.value.trim(),part:target.value||undefined});
}
function enter(e:KeyboardEvent){
  if (e.isComposing||e.shiftKey) return;
  e.preventDefault();
  submit();
}
</script>
<template>
  <form class="revision-bar" @submit.prevent="submit" @pointerdown.stop @click.stop @keydown.stop>
    <button v-if="target" type="button" class="target" :title="target.title+' · '+tr('Clear selection')" @click="untarget">
      <span>{{target.title}}</span><Icon name="x" :size="13"/>
    </button>
    <button v-else type="button" class="pin" :aria-label="tr('Pin a note on the model')" :title="tr('Pin a note on the model')" @click="emit('pin')"><Icon name="pin" :size="17"/><sup v-if="pins">{{pins}}</sup></button>
    <textarea ref="field" v-model="draft" rows="1" autocomplete="off" enterkeyhint="next"
      :maxlength="1800-(target?target.id.length+15:0)" :aria-label="tr('Describe a change')" :placeholder="tr('Describe a change…')"
      @keydown.enter="enter" @keydown.esc="field?.blur()"/>
    <span v-if="version&&!draft&&!target" class="from">V{{version}}</span>
    <button v-if="preview" type="button" class="try-motion" @click="tryLocal">{{tr("Try now")}}</button>
    <span v-else-if="draft.trim()" class="from next-step">{{ tr('Next · AI and permissions') }}</span>
    <button :disabled="busy||!draft.trim()" type="submit" class="advance" :title="tr('Review this change before building')" :aria-label="tr('Review changes')"><Icon name="arrow-right" :size="19"/></button>
  </form>
</template>
<style scoped>
.revision-bar .try-motion{color:var(--text-main);font-size:12px;min-height:38px;min-width:74px;background:var(--cyan-soft);border-radius:15px;padding:4px 9px;font-weight:600}
.revision-bar{pointer-events:auto;display:flex;align-items:center;gap:3px;min-height:54px;padding:4px 6px 4px 5px;border-radius:21px;max-width:100%;width:476px;box-sizing:border-box;background:color-mix(in srgb,var(--bg-panel) 92%,transparent);backdrop-filter:blur(24px);border:1px solid color-mix(in srgb,var(--text-main) 11%,transparent);box-shadow:0 2px 5px #08163809,0 10px 36px #18244919;transition:box-shadow .22s}
.revision-bar:focus-within{box-shadow:0 0 0 2px #718bff,0 10px 25px #12215320}
textarea{min-width:0;flex:1;background:none;outline:none;border:0;box-shadow:none;font:inherit;line-height:22px;font-size:15px;color:var(--text-main);field-sizing:content;min-height:42px;max-height:88px;resize:none;padding:10px 5px;overflow-y:auto;scrollbar-width:thin;box-sizing:border-box}
@media(max-width:820px){.next-step{display:none}}
textarea:focus-visible{outline:none!important}textarea::placeholder,.from{color:var(--text-muted);opacity:1}
.from{font-size:12px;margin-right:9px}
button{font:inherit;border:0;background:none;display:flex;align-items:center;justify-content:center;position:relative;flex-shrink:0;cursor:pointer;min-height:42px;min-width:42px;border-radius:15px;color:var(--text-main)}
.pin:hover{background:var(--bg-hover)}
sup{position:absolute;top:0;right:0;font-size:10px;border-radius:10px;background:#3154f4;color:white;padding:1px 4px}
.target{padding:0 10px;gap:5px;font-size:12px;max-width:32%;background:color-mix(in srgb,#5879ff 14%,transparent);font-weight:600}
.target span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.target :deep(svg){flex:none}
.advance{background:linear-gradient(135deg,#345ffc,#5540de);color:white;transition:background .2s}
.advance:disabled{background:color-mix(in srgb,var(--text-main) 8%,transparent);color:var(--text-muted);cursor:default}
@media(max-width:760px){textarea{font-size:16px}.from{display:none}.revision-bar{min-height:52px}.target{max-width:31%}}
</style>

