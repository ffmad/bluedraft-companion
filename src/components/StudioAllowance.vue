<script setup lang="ts">
import {computed,ref} from "vue";
import {callCaps} from "../../packages/project-runtime/studio-budget.mjs";
import {tr} from "../i18n";
const props=defineProps<{suggested:number; disabled?:boolean}>();
const choice=defineModel<number|null>({required:true});
const expanded=ref(false);
const cap=computed(()=>choice.value??props.suggested);
</script>
<template>
  <div class="allowance">
    <button type="button" class="allowance-toggle" :disabled @click="expanded=!expanded" :aria-expanded="expanded">
      <span>{{tr('Model calls')}}</span>
      <strong>{{choice===null ? tr('Auto') : tr('Custom')}} · {{tr("up to")}} {{cap}}
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 6l5 5 5-5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
      </strong>
    </button>
    <div v-if="expanded" class="choices">
      <div role="group" :aria-label="tr('Model call limit')">
        <button v-for="n in [null,...callCaps]" :key="n??'auto'" :aria-pressed="choice===n" :disabled type="button" @click="choice=n">{{n??tr('Auto')}}</button>
      </div>
      <small>{{tr('One call is one request to your AI. Auto suggests a limit based on detail, photos and moving parts. The build can finish earlier.')}}</small>
    </div>
  </div>
</template>
<style scoped>
.allowance{padding-block:5px;font-size:14px;color:var(--text-primary,inherit);min-width:0}
.allowance button{font:inherit;background:none;color:inherit;cursor:pointer;border:none;min-height:42px;border-radius:9px}
.allowance-toggle{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0;width:100%;font-weight:520!important}
.allowance-toggle strong{display:flex;align-items:center;gap:4px;color:var(--accent,#1365c4);font-size:13px;font-weight:600}
.allowance-toggle[aria-expanded=true] svg{transform:rotate(180deg)}
.choices div{display:flex;gap:4px;margin-bottom:8px}
.choices button{flex:1;background:var(--bg-root);box-shadow:inset 0 0 0 1px var(--line);padding-inline:4px}
.choices button[aria-pressed=true]{background:#185fcc;color:white;box-shadow:none}
.choices small{display:block;line-height:1.5;font-size:13px;padding-bottom:8px}
</style>
