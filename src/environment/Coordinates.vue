<script setup lang="ts">
import { clamp, type V3, type V2 } from "./document.ts";
const props = withDefaults(
  defineProps<{ names?: string[]; values: V3 | V2; limit?: number; min?: number; step?: number }>(),
  { limit: 1e4, step: 0.1 },
);
const emit = defineEmits<{ done: [] }>();
function update(i: number, e: Event) {
  const el = e.target as HTMLInputElement;
  const max = !props.names && props.values.length === 3 && i === 1 ? 1e4 : props.limit;
  const v = Number.isFinite(el.valueAsNumber) ? clamp(el.valueAsNumber, props.min ?? -max, max) : props.values[i];
  props.values[i] = v;
  el.value = String(+v.toFixed(3));
  emit("done");
}
const name = (i: number) => props.names?.[i] ?? (props.values.length === 2 ? ["X", "Z"] : ["X", "Y", "Z"])[i];
</script>
<template>
  <div class="coords">
    <label v-for="(n, i) of values" :key="i"
      >{{ name(i)
      }}<input
        type="number"
        :aria-label="name(i)"
        :value="+n.toFixed(3)"
        :step="step"
        @change="update(i, $event)"
        @keydown.enter="($event.target as HTMLInputElement).blur()"
    /></label>
  </div>
</template>
