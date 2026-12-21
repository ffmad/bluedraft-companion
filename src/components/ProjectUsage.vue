<script setup lang="ts">
import {computed} from "vue";
import {tr} from "../i18n";
import type {BuildRun} from "../utils/buildSession";

const props=defineProps<{job:BuildRun}>();
const report=computed(()=>props.job.usage);
const total=computed(()=>report.value?.lineage??report.value?.run);
const used=computed(()=>props.job.used??props.job.turn??0);
const percent=computed(()=>Math.round(used.value*100/(props.job.callLimit||1)));
const n=(value:number)=>value.toLocaleString();
</script>
<template>
  <div v-if="total || job.callLimit" class="project-usage">
    <div v-if="total" class="number">
      <span>{{tr(report?.lineage?"Project history":"This build")}}</span>
      <strong v-if="total.reported">{{n(total.tokens)}} {{tr("tokens")}}</strong>
      <span v-else>{{tr(job.state==='running'?'Awaiting usage':'Tokens unavailable')}}</span>
    </div>
    <div v-if="report?.lineage" class="subtotal">
      <span>{{tr("This build")}}</span>
      <b>{{report.run.reported?n(report.run.tokens)+' '+tr("tokens"):tr("Unreported")}}</b>
    </div>
    <div v-if="report?.run.tokens && report.shape+report.finish===report.run.tokens" class="phases">
      <div aria-hidden="true"><i :style="{width:(report.shape*100/report.run.tokens)+'%'}"/></div>
      <span>{{tr("Shape")}} {{n(report.shape)}}</span><span>{{tr("Finish")}} {{n(report.finish)}}</span>
    </div>
    <details v-if="report?.breakdown">
      <summary>{{tr("How this build used tokens")}}</summary>
      <div v-for="(label,key) in {input:'New input',cacheCreate:'Written to cache',cacheRead:'Read from cache',output:'Output'}" :key="key" class="subtotal">
        <span>{{tr(label)}}</span><b>{{n(report.breakdown[key])}}</b>
      </div>
      <p>{{tr("Includes repeated context. These counts do not measure cost or account quota.")}}</p>
    </details>
    <p v-if="total && total.reported<total.calls">{{tr("Token counts reported for")}} {{total.reported}} / {{total.calls}} {{tr("calls")}}.</p>
    <p v-if="report?.lineage">{{tr("Includes earlier builds in this version’s local history.")}}</p>
    <div v-if="job.callLimit" class="budget">
      <span>{{tr("Current call allowance")}}</span>
      <strong>{{used}} / {{job.callLimit}} · {{percent}}%</strong>
    </div>
    <p>{{tr("The call limit is set in Bluedraft. Account limits are separate.")}}</p>
  </div>
</template>

<style scoped>
.project-usage{font-variant-numeric:tabular-nums;line-height:1.4;font-size:13px;color:#1b3659;background:linear-gradient(122deg,#edf4ff,#eff9fc);border:1px solid #d5e4f5;border-radius:15px;padding:13px 14px;margin-block:10px;user-select:text}
.number,.subtotal,.budget{display:flex;align-items:baseline;justify-content:space-between;gap:4px 10px;flex-wrap:wrap}
.number strong{font-size:17px;letter-spacing:-.4px;font-weight:650}
.subtotal{margin-top:7px}
.phases{display:grid;grid-template-columns:1fr auto;gap:6px 10px;font-size:12px;margin:10px 0 6px}
.phases div{grid-column:1/-1;height:6px;border-radius:5px;background:#079285;overflow:hidden}
.phases i{display:block;height:100%;background:#315cde}
.phases span:before{content:"";display:inline-block;width:7px;height:7px;background:#315cde;border-radius:50%;margin-right:5px}
.phases span:last-child:before{background:#079285}
.budget:not(:first-child){border-top:1px solid #cfdeef;padding-top:10px;margin-top:10px}
.project-usage p{font-size:12px;margin:4px 0 0;color:#536b87;line-height:1.35}
</style>
