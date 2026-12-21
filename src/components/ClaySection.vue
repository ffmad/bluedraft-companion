<script setup lang="ts">
import {ref,computed} from "vue";
import type {RevisionPart} from "../utils/buildSession";
const props=defineProps<{profile:NonNullable<RevisionPart["section"]>;prior:boolean}>();
const compact=ref(false);
const paths=computed(()=>{
  const scale=90/props.profile.extent;
  function path(lines:number[][]){
    return lines.map(([x,y,u,v])=>"M"+(100+x*scale)+" "+(60-y*scale)+"L"+(100+u*scale)+" "+(60-v*scale)).join("");
  }
  const n=props.profile.extent*.58;
  const pow=Math.pow(10,Math.floor(Math.log10(n)));
  const units=[5,2,1].find(k=>k*pow<=n)!;
  const length=Number((pow*units).toPrecision(3));
  return {before:path(props.profile.before),after:path(props.profile.after),length,width:length*scale};
});
</script>
<template>
  <button type="button" class="section-lens" :class="{compact}" :aria-expanded="!compact" aria-label="Edge section" @click="compact=!compact">
    <span class="heading">Section <span>{{compact?"+":"−"}}</span></span>
    <template v-if="!compact">
      <svg viewBox="0 0 200 120" fill="none" aria-hidden="true">
        <path d="M100 9V111 M10 60H190" stroke="#93b1cf" stroke-dasharray="2 4"/>
        <path :d="paths.before" stroke="#af5729" :stroke-width="prior?3:2" stroke-linecap="round"/>
        <path :d="paths.after" stroke="#145de1" :stroke-width="prior?2:3" stroke-linecap="round"/>
      </svg>
      <span class="legend"><span :class="{active:prior}">Before</span><span :class="{active:!prior}">After</span></span>
      <span class="scale"><i :style="{width:paths.width/2+'%'}"/>{{paths.length}} mm</span>
    </template>
  </button>
</template>
<style scoped>
button.section-lens{position:absolute;z-index:3;left:3.3cqw;bottom:3.3cqh;width:202px;background:#fcfdffed;box-shadow:0 6px 24px #10295012;border:1px solid #aec8df;border-radius:16px;padding:0;color:#193a5b;text-align:left;display:block;backdrop-filter:blur(12px);overflow:hidden;cursor:pointer}
.heading,.legend,.scale{font-size:12px;display:flex;align-items:center;justify-content:space-between;padding:0 14px}
.heading{font-weight:650;padding-top:10px}
.heading span{font-size:16px;line-height:17px}
svg{display:block;width:100%;background-image:radial-gradient(#7a98b848 .7px,transparent .8px);background-size:11px 11px}
.legend{color:#98441e}.legend span:last-child{color:#184eb9}
.legend .active{font-weight:700}
.legend span:before{content:"";display:inline-block;width:9px;margin-right:5px;border-top:2px solid currentColor;vertical-align:middle}
.scale{padding:8px 0 10px;justify-content:center;gap:6px;font-size:10px;color:#456688}
.scale i{border:solid currentColor;border-width:0 1px 1px;height:4px}
button.compact{width:auto;border-radius:9px}
.compact .heading{gap:16px;padding:12px}
@container creation (width < 690px) or (height < 600px){
  button.section-lens:not(.compact){width:149px}
  .legend,.heading{padding-inline:9px;font-size:11px}
  .scale{padding-block:5px}
}
@container creation (height < 430px){button.section-lens:not(.compact){width:127px}.heading{padding-top:4px}.legend{font-size:10px}.scale{padding-block:3px}}
</style>
