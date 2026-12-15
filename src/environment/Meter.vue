<script setup lang="ts">
import { computed } from "vue";
import { clamp } from "./document.ts";
const props = withDefaults(
  defineProps<{
    label: string;
    value: number;
    min: number;
    max: number;
    step?: number;
    unit?: string;
    percent?: boolean;
    disabled?: boolean;
  }>(),
  { step: 1, unit: "", disabled: false },
);
const emit = defineEmits<{ slide: [v: number]; done: [] }>();
const m = computed(() => (props.percent ? 100 : 1));
const number = computed(() => +(props.value * m.value).toFixed(4));
function apply(ev: Event, multiplier: number, finish = false) {
  const el = ev.target as HTMLInputElement;
  if (el.value.trim() && Number.isFinite(el.valueAsNumber)) {
    const val = clamp(el.valueAsNumber / multiplier, props.min, props.max);
    emit("slide", +(props.step === 1 ? Math.round(val) : val).toFixed(5));
    if (finish) el.value = String(+(val * multiplier).toFixed(4));
  } else if (finish) el.value = String(number.value);
  if (finish) emit("done");
}
</script>
<template>
  <div class="meter">
    <div>
      <span>{{ label }}</span
      ><label
        ><input
          type="number"
          :aria-label="label + ' value'"
          :value="number"
          :min="min * m"
          :max="max * m"
          :step="step * m"
          :disabled="disabled"
          @change="apply($event, m, true)"
          @keydown.enter="($event.target as HTMLInputElement).blur()"
        /><span>{{ percent ? "%" : unit }}</span></label
      >
    </div>
    <input
      type="range"
      :aria-label="label"
      :value="value"
      :min="min"
      :max="max"
      :step="step"
      :style="{ '--meter': 100 * clamp((value - min) / (max - min || 1)) + '%' }"
      :disabled="disabled"
      @input="apply($event, 1)"
      @change="emit('done')"
    />
  </div>
</template>
