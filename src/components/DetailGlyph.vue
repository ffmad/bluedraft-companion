<script setup lang="ts">
import { useId } from "vue";
defineProps<{level:"blockout"|"standard"|"hero"}>();
const id="relief"+useId().replace(/[^a-zA-Z0-9]/g,"");
</script>

<template>
  <svg viewBox="0 0 72 54" width="63" height="47" fill="none" aria-hidden="true">
    <defs>
      <linearGradient :id="id+'r'" x1="0" y1="0" x2="1" y2=".18" gradientUnits="objectBoundingBox">
        <stop stop-color="#4271dc"/><stop offset=".14" stop-color="#83bbff"/><stop offset=".52" stop-color="#387aff"/><stop offset=".86" stop-color="#1e40c0"/><stop offset="1" stop-color="#162b84"/>
      </linearGradient>
      <linearGradient :id="id+'s'" x1=".1" y1="0" x2=".8" y2="1">
        <stop stop-color="#effaff"/><stop offset=".45" stop-color="#accfff"/><stop offset="1" stop-color="#628dff"/>
      </linearGradient>
    </defs>
    <ellipse cx="37" cy="44" rx="23" ry="7.3" fill="#3c67cb" opacity=".13"/>
    <g v-if="level==='blockout'" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">
      <path d="M13 17v19a23 10 0 0 0 46 0V17" fill="currentColor" fill-opacity=".055"/>
      <path d="M13 36a23 10 0 0 1 46 0" stroke-dasharray="3 3" opacity=".6"/>
      <ellipse cx="36" cy="17" rx="23" ry="10"/>
      <path d="M25 26v19M47 26v19" opacity=".4"/>
    </g>
    <g v-else>
      <path d="M13 18v18a23 10 0 0 0 46 0V18" :fill="'url(#'+id+'r)'"/>
      <ellipse cx="36" cy="18" rx="23" ry="10" :fill="'url(#'+id+'s)'" stroke="#bbdcff" stroke-width=".7"/>
      <g v-if="level==='hero'">
        <path d="M13 32a23 10 0 0 0 46 0" stroke="#04165f" stroke-width="1.3"/>
        <path d="M13 33.7a23 10 0 0 0 46 0" stroke="#8ecbff" stroke-width=".7"/>
        <g v-for="i in 23" :key="i" :transform="'translate('+(36+22.85*Math.cos(i*Math.PI/24))+' '+(19.3+10*Math.sin(i*Math.PI/24))+')'">
          <path d="M0 0v11" stroke="#12329c" stroke-width=".83"/><path d="M.62 0v11" stroke="#c9eaff" opacity=".78" stroke-width=".62"/>
        </g>
        <path d="M20 11v6a16 7 0 0 0 32 0v-6" :fill="'url(#'+id+'r)'"/>
        <ellipse cx="36" cy="11" rx="16" ry="7" :fill="'url(#'+id+'s)'" stroke="#cdebff"/>
        <ellipse cx="36" cy="11" rx="8.9" ry="3.6" fill="#214cbd" stroke="#d4efff"/>
        <path d="M33 17h6" stroke="white" stroke-linecap="round"/>
      </g>
    </g>
  </svg>
</template>
