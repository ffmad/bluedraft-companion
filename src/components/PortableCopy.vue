<script setup lang="ts">
import {onBeforeUnmount,onMounted,ref} from "vue";
import {tr} from "../i18n";
import StudioIcon from "./StudioIcon.vue";

const props=defineProps<{id:string}>();
const emit=defineEmits<{created:[id:string],cancel:[],edit:[]}>();
type Offer={eligible:false;code:string}|{
  eligible:true;revision:string;token:string;suggestedName:string;
  summary:{partsDeclared:number;jointsCount:number;stamps:number;refsCount:number};
};
const offer=ref<Offer>(),name=ref(""),busy=ref(false),problem=ref("");
const url="/api/projects/"+encodeURIComponent(props.id)+"/editable-copy";
const controller=new AbortController();
const headers={"X-BlueDraft-Build":"1"};
const elapsed=ref(0);
let timer:number|undefined;
onBeforeUnmount(()=>{window.clearInterval(timer);controller.abort()});
async function prepare(){
  offer.value=undefined;
  problem.value="";
  try{
    const response=await fetch(url,{headers,signal:controller.signal,cache:"no-store"});
    const data=await response.json();
    if(!response.ok)throw Error(data.error||tr("Couldn’t check the source files."));
    // Native blueprints already have an editor. Only measured recipes need a rebuild offer.
    if(!data.eligible && data.code==="non_studio_archive" && !controller.signal.aborted){
      emit("edit");
      return;
    }
    offer.value=data;
    if(data.eligible && !name.value)name.value=data.suggestedName.slice(0,79)+" "+tr("copy");
  }catch(err:any){problem.value=err.message}
}
async function make(){
  if(!offer.value?.eligible||!name.value.trim()||busy.value)return;
  problem.value="";
  busy.value=true;
  elapsed.value=0;
  const start=performance.now();
  timer=window.setInterval(()=>{elapsed.value=Math.floor((performance.now()-start)/1000)},1000);
  try{
    const {token,revision}=offer.value;
    const response=await fetch(url,{method:"POST",headers:{...headers,"Content-Type":"application/json"},
      body:JSON.stringify({name:name.value.trim(),token,revision,consent:true}),signal:controller.signal});
    const result=await response.json();
    if(!response.ok)throw Error(result.error||tr("Couldn’t create the copy."));
    emit("created",result.id);
  }catch(err:any){
    problem.value=err.message;
    busy.value=false;
    offer.value=undefined;
  }finally{
    window.clearInterval(timer);
  }
}
onMounted(prepare);
</script>
<template>
  <form class="copy-form" @submit.prevent="make">
    <template v-if="offer?.eligible">
      <p>{{tr("Rebuild a new model on this computer. The original stays in your library. No AI or uploads.")}}</p>
      <div class="contents">
        <div><b>{{offer.summary.partsDeclared}}</b>{{tr("Parts")}}</div>
        <div><b>{{offer.summary.jointsCount}}</b>{{tr("Joints")}}</div>
        <div><b>{{offer.summary.refsCount}}</b>{{tr("Photos")}}</div>
      </div>
      <p v-if="offer.summary.stamps" class="print-note">{{tr("The printed artwork stays on the model. Changing its crop requires the original photo.")}}</p>
      <label>{{tr("Name your copy")}}
        <input v-model="name" required maxlength="86" :disabled="busy" autocomplete="off" />
      </label>
      <p v-if="busy" role="status">{{tr("Building and checking your copy…")}} <span aria-hidden="true" style="font-variant-numeric:tabular-nums">{{Math.floor(elapsed/60)}}:{{String(elapsed%60).padStart(2,"0")}}</span></p>
      <p v-if="busy&&elapsed>=15">{{tr("Detailed models can take a few minutes. Your original stays in the library.")}}</p>
      <div class="actions">
        <button type="button" class="btn" @click="emit('cancel')">{{tr("Cancel")}}</button>
        <button class="btn primary" :disabled="busy||!name.trim()"><StudioIcon name="copy"/>{{tr(busy?"Building…":"Build my copy")}}</button>
      </div>
    </template>
    <template v-else-if="offer">
      <p>{{tr("You can edit the blueprint. A full model rebuild is unavailable for this file.")}}</p>
      <p v-if="offer.code==='missing_photo_refs'">{{tr("Ask the sender to export again with reference photos included.")}}</p>
      <div class="actions"><button type="button" class="btn" @click="emit('cancel')">{{tr("Close")}}</button>
        <button type="button" class="btn primary" @click="emit('edit')">{{tr("Open blueprint")}}</button></div>
    </template>
    <template v-else-if="problem">
      <p role="alert">{{problem}}</p>
      <div class="actions"><button class="btn" type="button" @click="prepare">{{tr("Check again")}}</button></div>
    </template>
    <p v-else role="status">{{tr("Checking the project files…")}}</p>
  </form>
</template>
<style scoped>
.copy-form{display:grid;gap:18px;line-height:1.5;font-size:14px;overflow-wrap:anywhere}
.copy-form p{margin:0}
.contents{display:grid;grid-template-columns:repeat(3,1fr);padding:14px 0;background:color-mix(in srgb,var(--cyan) 7%,transparent);border-radius:14px}
.contents div{text-align:center;font-size:13px}
.contents div+div{border-left:1px solid var(--border-subtle)}
.contents b{display:block;font-size:21px;line-height:1.35;font-variant-numeric:tabular-nums}
label{font-size:13px;font-weight:600}
input{display:block;width:100%;min-width:0;font:inherit;font-size:16px;font-weight:400;min-height:44px;margin-top:6px;box-sizing:border-box;color:inherit;background:var(--bg-root);border:1px solid var(--border-subtle);border-radius:9px;padding:8px 12px}
.actions{display:flex;align-items:center;justify-content:flex-end;gap:10px;flex-wrap:wrap}
.actions button{min-height:44px;display:flex;align-items:center;justify-content:center;gap:7px}
.print-note{font-size:13px}
[role=alert]{color:var(--red)}
[role=status]::before{display:inline-block;content:"";width:12px;height:12px;border-radius:50%;border:2px solid var(--border-subtle);border-top-color:var(--cyan);animation:spin 1s infinite linear;vertical-align:middle;margin-right:10px}
@keyframes spin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){[role=status]::before{animation:none}}
</style>
