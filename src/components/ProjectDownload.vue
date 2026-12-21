<script setup lang="ts">
import {computed,ref} from "vue";
import {saveFile} from "@bluedraft/project-runtime/blueprint.ts";
import type {ProjectManifest} from "../types";
import {tr} from "../i18n";

const props=defineProps<{project:ProjectManifest}>();
const embedded=computed(()=>!!(props.project.iteration && props.project.iteration.embeddedFinish));
const available=computed(()=>embedded.value || props.project.glbs.some(g=>g.name!=="layout.glb" && !g.name.endsWith("_raw.glb")));
const emit=defineEmits<{busy:[value:boolean]}>();
const includeRefs=ref(false), saving=ref(false), failure=ref("");
async function downloadProject(){
  const key=props.project.id;
  saving.value=true; failure.value="";
  emit('busy',true);
  try{
    const response=await fetch("/api/portable/"+encodeURIComponent(key)+"?finish=1"+(includeRefs.value?"&refs=1":""));
    if(!response.ok)throw Error((await response.json()).error||"Could not package model.");
    saveFile(await response.blob(),key+".bdproject");
  }catch(err:any){failure.value=err.message}
  finally{saving.value=false;emit('busy',false)}
}
</script>
<template>
  <section class="portable-download">
    <slot/>
    <strong>{{tr("Bluedraft project")}}</strong>
    <span v-if="available">{{tr("Open the finished 3D model and edit its blueprint on another computer.")}}</span>
    <span v-else>{{tr("Source only. Open this file to see the blueprint layout.")}}</span>
    <span class="shared-scope">{{tr("Project notes travel with the file. Personal memory stays here.")}}</span>
    <label v-if="available && project.refs?.length && !embedded">
      <input type="checkbox" v-model="includeRefs" :disabled="saving" /> {{tr("Include reference photos")}}
    </label>
    <span v-if="available && project.refs?.length && !embedded">{{tr("Photo prints stay on the model. Include photos to change their crop later.")}}</span>
    <span v-if="embedded && project.refs?.length">{{tr("This archive contains its original reference photos.")}}</span>
    <button v-if="available" class="btn primary" :disabled="saving" @click="downloadProject">
      {{tr(saving?"Packaging…":"Editable project + model")}} · .bdproject ↓
    </button>
    <p v-if="failure" role="alert">{{failure}}</p>
    <a v-if="!embedded || failure" :href="'/api/portable/'+encodeURIComponent(project.id)" :download="project.id+'.bdproject'">
      {{tr("Download editable source")}} ↓
    </a>
  </section>
</template>
<style scoped>
.portable-download{display:grid;gap:9px;font-size:13px;line-height:1.4;padding:14px 0;min-width:0}
.portable-download label{display:flex;align-items:center;gap:6px;min-height:36px;cursor:pointer}
.portable-download a{color:var(--cyan);min-height:32px;display:flex;align-items:center}
.portable-download button{min-height:42px;white-space:normal;overflow-wrap:anywhere;height:auto;padding:9px}
.portable-download p{margin:0;color:var(--orange)}
</style>
