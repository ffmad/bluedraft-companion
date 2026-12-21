<script setup lang="ts">
import { computed } from "vue";
import type { ProjectManifest } from "../types";
import { tr } from "../i18n";
const props=defineProps<{project:ProjectManifest}>();
const parts=computed(()=>props.project.blueprint?.parts || []);
const groups=computed(()=>parts.value.filter(p=>p.sub_blueprint || p.child_blueprint).length);
const grams=computed(()=>props.project.blueprint?.mass_balance?.total_mass_g);
const mass=(g:number)=>g>=1000?(g/1000).toFixed(2)+"\u00a0kg":Number(g.toFixed(2))+"\u00a0g";
</script>
<template>
  <div class="model-facts" v-if="parts.length">
    <span>{{tr("Blueprint")}} · {{parts.length}} {{tr("entries")}}<template v-if="groups"> ({{parts.length-groups}} {{tr("parts")}} + {{groups}} {{tr("groups")}})</template><template v-if="grams!=null"> · {{tr("estimated")}} {{mass(grams)}}</template></span>
    <span v-if="project.geoReport || project.mechReport">{{tr("Built model")}}<template v-if="project.geoReport"> · {{project.geoReport.mesh_count}} {{tr("meshes")}}</template><template v-if="project.mechReport"> · {{mass(project.mechReport.total_mass_g)}}</template></span>
    <small v-if="grams!=null && project.mechReport">{{tr("Mass estimates use planned dimensions and built geometry respectively.")}}</small>
  </div>
</template>
