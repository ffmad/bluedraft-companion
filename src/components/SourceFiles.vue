<script setup lang="ts">
import type { ProjectManifest } from "../types";
import StudioIcon from "./StudioIcon.vue";
import {tr} from "../i18n";
import ProjectDownload from "./ProjectDownload.vue";
import {computed} from "vue";
const props=defineProps<{project:ProjectManifest}>();
defineEmits<{edit:[];load:[url:string]}>();
const id=computed(()=>encodeURIComponent(props.project.id));
const sources=computed(()=>[props.project.tomlFile,props.project.scultaFile,...(props.project.children||[]).map(c=>c.relPath)]
  .filter((p): p is string=>!!p && /\.(?:toml|sculta)$/i.test(p) && p.split('/').every(k=>k && k!==".." && k!=="."))
  .map(name=>({name,url:"/api/file/"+id.value+"/"+name.split("/").map(encodeURIComponent).join("/")})));
</script>
<template>
  <div class="source-files">
    <h3>{{tr("Source & files")}}</h3>
    <button class="btn primary" v-if="project.tomlFile" @click="$emit('edit')"><StudioIcon name="edit"/>{{tr("Edit blueprint")}}</button>
    <a v-for="file in sources" :key="file.name" :href="file.url" target="_blank" rel="noopener">{{file.name}} ↗</a>
    <a v-if="project.svgUrl" :href="project.svgUrl" download>{{tr("Blueprint")}} · SVG ↓</a>
    <ProjectDownload v-if="project.tomlFile" :key="project.id" :project="project"/>
    <p v-if="!sources.length">{{tr("No editable source attached to this build.")}}</p>
    <h4>{{tr("3D models")}}</h4>
    <div v-for="g in project.glbs" :key="g.url"><button class="text-action" @click="$emit('load',g.url)">{{g.name}}</button>
      <a :href="g.url" download :aria-label="tr('Download')+' '+g.name"><StudioIcon name="download" /></a></div>
    <h4 v-if="project.refs?.length">{{tr("Reference images")}}</h4>
    <a v-for="file in project.refs" :key="file.url" :href="file.url" target="_blank" rel="noopener">{{file.name}} ↗</a>
  </div>
</template>
