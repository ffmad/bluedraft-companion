<script setup lang="ts">
defineProps<{chapter:number}>();
</script>
<template>
  <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round">
    <g v-if="chapter===1"><path d="M3 16V5h14M6.5 8h14v12h-14zM7 18l4-4 3 3 2-2 4 4"/><circle cx="16.5" cy="11.8" r="1"/></g>
    <g v-else-if="chapter===2"><path d="M3 7h18M3 18h18M7 3v18M18 3v18M7 18l11-11"/><path d="M7 12c4 0 5 3 5 6"/></g>
    <g v-else-if="chapter===3"><path d="M12 2.5 3.5 7v10l8.5 4.5 8.5-4.5V7zM3.5 7 12 12l8.5-5M12 12v9.5"/><path fill="currentColor" opacity=".2" d="m13 12 7-4v8l-7 4z"/></g>
    <g v-else-if="chapter===4"><path d="M12 2.5 2.5 8l9.5 5L21.5 8zM3 12l9 5 9-5M3 16l9 5 9-5"/><path stroke-width="1.2" d="M9 5l8 5M6 6.5l8 5"/></g>
    <g v-else-if="chapter===5"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M5 5l1.7 1.7M17.3 17.3 19 19M5 19l1.7-1.7M17.3 6.7 19 5"/></g>
    <g v-else><path d="M3 8V4h4M17 4h4v4M3 16v4h4M17 20h4v-4M7 12l3.5 3.5L17 9"/></g>
  </svg>
</template>
