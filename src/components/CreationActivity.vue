<script setup lang="ts">
import ProjectUsage from "./ProjectUsage.vue";
import {correctionLabel} from "../utils/correctionLabel";
import {computed} from "vue";
import {effortLabel} from "../utils/modelOptions";
import type {BuildRun} from "../utils/buildSession";
import {tr} from "../i18n";
const props=defineProps<{job:BuildRun}>();
const receipt=computed(()=>props.job.activity);
const items=computed(()=>receipt.value?.actions.slice().reverse()||[]);
const credit=computed(()=>[props.job.provider,props.job.modelName||props.job.modelId,
  props.job.effort&&tr(effortLabel(props.job.effort))].filter(Boolean).join(" · "));
const facts=computed(()=>{
  const data=receipt.value?.counts;
  if(!data)return [];
  return [
    [data.photos,"Photos sampled"],[data.details,"Detail crops"],
    [data.measured,"Parts measured"],[data.corrections,"Correction requests"],
    [data.clay,"Clay previews"],[data.finish,"Finish previews"]
  ].filter(([n])=>n);
});
const outcomes:Record<string,string>={
  waiting:"Waiting for a response",received:"Response received",interrupted:"Interrupted",
  clay:"Clay preview rendered",finish:"Surfaces rendered",correction:"Correction requested",review:"Agent review received"
};
</script>
<template>
  <div class="activity">
    <strong>{{credit||tr("Local tools")}}</strong>
    <ProjectUsage :job="job"/>
    <p v-if="receipt?.current?.active&&job.state==='running'">
      {{receipt.current.characters?tr("Receiving the design")+' · '+receipt.current.characters.toLocaleString()+' '+tr("characters"):tr("Waiting for the provider to respond")}}
    </p>
    <ul v-if="facts.length"><li v-for="[n,title] in facts" :key="title"><b>{{n}}</b> {{tr(String(title))}}</li></ul>
    <template v-if="job.reviews?.length">
      <h4>{{tr("Agent observations")}}</h4>
      <section v-for="(item,i) in job.reviews" :key="i">
        <b>{{tr(item.phase==='clay'?'Shape':'Finish')}} · {{tr(item.vision?'Render supplied':'Text only')}}</b>
        <p>{{item.review}}</p>
      </section>
    </template>
    <details v-if="job.studies?.length" open>
      <summary>{{tr("Design guides")}} · {{job.studies.length}}</summary>
      <small>{{tr("Shared with the agent for this build")}}</small>
      <div class="guides"><span v-for="s in job.studies" :key="s.id">{{s.title}}</span></div>
    </details>
    <details v-if="items.length" open>
      <summary>{{tr("Provider calls")}} · {{job.turn}}</summary>
      <small v-if="Number(job.turn)>items.length">{{tr("Recent calls, newest first")}}</small>
      <div class="call" v-for="(item,i) in items" :key="items.length-i">
        <span>{{tr(item.phase==='clay'?'Shape':'Finish')}} {{item.call}}</span>
        <strong>{{tr(item.result==='waiting'&&job.state!=='running'?'Interrupted':item.result==="correction"&&item.topic?correctionLabel(item.topic):outcomes[item.result]??'Unknown')}}</strong>
        <time v-if="item.elapsedMs!==undefined">{{(item.elapsedMs/1000).toFixed(1)}}s</time>
      </div>
    </details>
  </div>
</template>
<style scoped>
.activity{padding:14px 16px 28px;color:#1f354f;font-size:13px;min-height:0;overflow:auto;overscroll-behavior:contain;user-select:text;line-height:1.42;overflow-wrap:anywhere}
.counts,small{color:#4b667e;font-size:12px}
h4,summary{margin:0;font-size:14px;font-weight:660}
h4,details{border-top:1px solid #dfe8f1;padding-top:12px;margin:14px 0 8px}
summary{cursor:pointer;padding:4px 0 7px}
p{margin:3px 0 9px;white-space:pre-wrap}
ul{display:grid;grid-template-columns:1fr 1fr;padding:0;list-style:none;gap:6px;margin:12px 0}
li{display:flex;align-items:center;gap:8px;font-size:12px;background:#eef4fa;padding:8px;border-radius:9px}
li b{font-size:17px;color:#1764b0;font-variant-numeric:tabular-nums}
section{background:#f6f8fb;border-radius:10px;padding:12px 12px 4px;margin-top:6px}
section b{font-size:11px;color:#3a5f7b}
.guides{display:flex;gap:5px;flex-wrap:wrap;padding:8px 0}
.guides span{font-size:12px;background:#e2f4ef;padding:6px 8px;color:#11574b;border-radius:8px}
.call{display:grid;align-items:center;grid-template-columns:63px 1fr auto;gap:8px;padding:10px 0;border-top:1px solid #e7edf3;font-size:12px}
.call span,time{font-variant-numeric:tabular-nums;color:#537089}
</style>
