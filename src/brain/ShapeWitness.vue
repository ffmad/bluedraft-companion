<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { tr } from "../i18n";
import { loadPhoto, photoTypes, type Photo } from "./photos";
import { compareProjection, checkGaps, type WitnessScan, type Volume } from "./shapeProjection";
import ShapeComparison from "./ShapeComparison.vue";

const props = defineProps<{
  photos: Photo[];
  front: Volume;
  pair: Volume;
  fit: boolean;
  busy: boolean;
  scan?: WitnessScan;
  error: string;
  trial: boolean;
}>();
const emit = defineEmits<{ inspect: [photo?: Photo]; orient: [angle: number]; toggle: [fit: boolean] }>();
const photo = shallowRef<Photo>();
const imageError = ref("");
const reading = ref(false);
const angle = ref(-45);
const changed = ref(false);
const scores = computed(() => {
  if (!props.scan) return;
  const input = props.scan;
  return [props.front, props.pair].map((model) => compareProjection(model, input, angle.value));
});
const gaps = computed(() =>
  props.scan && scores.value ? checkGaps(props.scan.hints, props.scan, scores.value[+props.fit]) : [],
);
const verdict = computed(() => {
  if (!scores.value) return "";
  if (gaps.value.some((g) => g.blocked >= 0.6))
    return tr("Clay covers a possible gap. Check that area even if total overlap is high.");
  const gain = scores.value[1].agreement - scores.value[0].agreement;
  if (Math.abs(gain) < 0.01)
    return tr("Overlap is within one percentage point. Inspect the individual differences.");
  return tr(
    gain > 0 ? "The side fit matches this outline better." : "The first shape matches this outline better.",
  );
});
function pick(p?: Photo) {
  if (reading.value || props.busy) return;
  photo.value = p;
  imageError.value = "";
  changed.value = false;
  emit("inspect", p);
}
async function load(e: Event) {
  const el = e.target as HTMLInputElement;
  const file = el.files?.[0];
  el.value = "";
  if (!file) return;
  reading.value = true;
  try {
    const p = await loadPhoto(file);
    reading.value = false;
    pick(p);
  } catch {
    imageError.value = tr("Could not read this photo. Try another file.");
  } finally {
    reading.value = false;
  }
}
watch(
  () => props.scan,
  (s) => {
    if (s) emit("orient", angle.value);
  },
);
watch(angle, () => {
  if (props.scan) changed.value = true;
  emit("orient", angle.value);
});
</script>
<template>
  <div class="sw">
    <h3>{{ tr("Test on a third photo") }}</h3>
    <p>
      {{
        tr("Use another view of the same object at the same height. This photo never changes either shape.")
      }}
    </p>
    <label
      >{{ tr("Camera angle relative to front") }}
      <select v-model.number="angle" :disabled="busy || reading">
        <option :value="-45">{{ tr("Front left") }} · −45°</option>
        <option :value="45">{{ tr("Front right") }} · +45°</option>
        <option :value="-90">{{ tr("Left") }} · −90°</option>
        <option :value="-135">{{ tr("Back left") }} · −135°</option>
        <option :value="135">{{ tr("Back right") }} · +135°</option>
        <option :value="180">{{ tr("Back") }} · 180°</option>
      </select>
    </label>
    <template v-if="photo && scan && scores">
      <ShapeComparison
        :source="photo.dataUrl"
        :scan="scan"
        :check="scores[+fit]"
        :label="tr('Test only')"
        :gaps="gaps"
      />
      <div class="sw-results">
        <button
          type="button"
          v-for="(s, i) in scores"
          :key="i"
          :aria-pressed="+fit === i"
          @click="
            emit('toggle', !!i);
            emit('orient', angle);
          "
        >
          <span>{{ tr(i ? "With side" : "Front only") }}</span
          ><b>{{ (s.agreement * 100).toFixed(1) }}%</b>
          <i :style="{ width: Math.max(1, s.agreement * 100) + '%' }" />
        </button>
      </div>
      <p class="sw-readout" role="status">{{ verdict }}</p>
      <p>
        {{
          tr(
            "Orange shows what the model missed. Blue shows extra material. Check the outline, selected angle and perspective.",
          )
        }}
      </p>
      <p v-if="trial" class="sw-uncertain">{{ tr("Testing a cutout hypothesis.") }}</p>
      <p v-if="changed" class="sw-uncertain">
        {{ tr("Angle changed after inspection. Use a fresh photo for independent validation.") }}
      </p>
      <button class="sw-back" @click="pick()">{{ tr("Choose another photo") }}</button>
    </template>
    <template v-else>
      <div class="sw-picker">
        <button
          v-for="(p, i) of photos"
          :key="i"
          class="sw-thumb"
          :disabled="busy || reading"
          :title="p.name"
          @click="pick(p)"
        >
          <img :src="p.dataUrl" :alt="p.name" />
        </button>
        <label
          ><input type="file" :disabled="busy || reading" :accept="photoTypes" @change="load" />{{
            tr("Add test photo")
          }}</label
        >
      </div>
      <p role="status" v-if="reading || busy">{{ tr("Checking this angle…") }}</p>
      <p role="alert" class="sw-uncertain" v-if="error || imageError">{{ error || imageError }}</p>
      <p>
        {{
          tr(
            "Pick the angle before checking. Use the overall shape and visible gaps, especially when the scores are close.",
          )
        }}
      </p>
    </template>
  </div>
</template>
<style scoped>
.sw {
  display: grid;
  gap: 14px;
}
h3,
p {
  margin: 0;
}
p {
  color: #c2d1d9;
  font-size: 13px;
  line-height: 1.45;
  text-wrap: pretty;
}
label {
  display: grid;
  gap: 6px;
  font-size: 13px;
}
button,
select,
.sw-picker label {
  display: flex;
  gap: 6px;
  align-items: center;
  justify-content: center;
  padding: 8px 10px;
  font-size: 13px;
  min-height: 38px;
  border: 1px solid #ffffff2a;
  border-radius: 10px;
  background: #11212c;
  color: #edf7ff;
  cursor: pointer;
}
button:hover,
select:hover,
.sw-picker label:hover {
  border-color: var(--mint);
}
button:disabled {
  opacity: 0.5;
  cursor: wait;
}
button:focus-visible,
select:focus-visible,
.sw-picker label:focus-within {
  outline: 2px solid var(--mint);
}
.sw-picker {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.sw-picker label {
  position: relative;
  flex: 1;
  border-style: dashed;
  color: var(--mint);
}
input {
  position: absolute;
  inset: 0;
  opacity: 0;
  width: 100%;
  cursor: pointer;
}
.sw-thumb {
  padding: 3px;
}
img {
  width: 50px;
  height: 50px;
  object-fit: contain;
}
.sw-results {
  display: grid;
  gap: 6px;
}
.sw-results button {
  display: grid;
  grid-template-columns: 1fr auto;
  text-align: left;
  font-variant-numeric: tabular-nums;
}
.sw-results button[aria-pressed="true"] {
  border-color: var(--mint);
  color: var(--mint);
}
.sw-results i {
  height: 4px;
  grid-column: 1/-1;
  background: currentColor;
  border-radius: 4px;
  opacity: 0.75;
}
.sw-readout {
  font-weight: 600;
  color: #fff;
}
.sw-uncertain {
  color: #ffdaab;
}
</style>
