<script setup lang="ts">
import { onBeforeUnmount, ref, watch, onMounted } from "vue";
import { workspace } from "./context";
import { recipes, marks, type Recipe } from "./recipes";
import { preferStill } from "../../packages/viewer/cameraPath";
import { tr } from "../i18n";
import Icon from "../components/StudioIcon.vue";
import type { Reel } from "./timeline";
const s = workspace(),
  { templates, playing, reel } = s;
const canvases = new Map<Recipe, HTMLCanvasElement>();
const plans = new Map<Recipe, Reel>();
const painted = ref<Partial<Record<Recipe, number>>>({});
const unavailable = new Set<Recipe>();
function mount(id: Recipe, el: unknown) {
  if (el instanceof HTMLCanvasElement) canvases.set(id, el);
  else canvases.delete(id);
}
let timer = 0,
  disposed = false;
const scrub = ref<{ id: Recipe; at: number }>();
const fractions = {
  product: 0.124,
  interior: 0.26,
  showcase: 0.62,
  move: 0.49,
  assembly: 0.205,
  tour: 0.41,
  orbit: 0.29,
  still: 0,
};
// Each contact sheet is drawn at most once between edits. A pointer can
// sample one of these moves without ever adding keys to the local take.
function schedule(ms = 38) {
  clearTimeout(timer);
  if (!disposed && !playing.value && !s.preview.value) timer = window.setTimeout(next, ms);
}
function next() {
  if (disposed || playing.value || s.preview.value || !reel.value || document.hidden) return;
  const id = scrub.value?.id ?? templates.value.find((k) => !painted.value[k] && !unavailable.has(k));
  if (!id || unavailable.has(id)) return;
  const dst = canvases.get(id);
  if (!dst) return;
  try {
    const plan = s.previewRecipe(id, dst, scrub.value?.at ?? fractions[id], plans.get(id));
    if (!plan) {
      schedule(160);
      return;
    }
    plans.set(id, plan);
    painted.value[id] = plan.shots.at(-1)!.frame / 30;
  } catch {
    unavailable.add(id);
  }
  if (!scrub.value) schedule();
}
function move(id: Recipe, e: PointerEvent) {
  if (e.pointerType === "touch" || preferStill() || playing.value) return;
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const at = Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * 36) / 36;
  if (scrub.value?.id === id && scrub.value.at === at) return;
  scrub.value = { id, at };
  schedule(17);
}
function out(id: Recipe) {
  if (scrub.value?.id !== id) return;
  scrub.value = undefined;
  if (painted.value[id]) delete painted.value[id];
  schedule();
}
function clear() {
  scrub.value = undefined;
  plans.clear();
  painted.value = {};
  unavailable.clear();
  schedule(112);
}
watch([reel, s.busy], clear);
watch([playing, s.preview], () => {
  if (!playing.value && !s.preview.value) schedule(100);
});
function visible() {
  if (!document.hidden) schedule();
}
onMounted(() => {
  schedule(100);
  document.addEventListener("visibilitychange", visible);
});
onBeforeUnmount(() => {
  disposed = true;
  clearTimeout(timer);
  plans.clear();
  canvases.clear();
  document.removeEventListener("visibilitychange", visible);
});
</script>
<template>
  <div class="dir-recipes motion-choices">
    <button
      v-for="id of templates"
      :key="id"
      :class="{ wide: id === 'product' || id === 'interior' }"
      :data-recipe="id"
      @pointermove="move(id, $event)"
      @pointerleave="out(id)"
      @click="s.useTemplate(id)"
    >
      <span class="motion-photo">
        <canvas :ref="(el) => mount(id, el)" aria-hidden="true"></canvas>
        <Icon v-if="!painted[id]" :name="marks[id]" :size="18" />
        <small v-if="painted[id]">{{ +painted[id]!.toFixed(1) }}s</small>
        <i v-if="scrub?.id === id" :style="{ width: scrub.at * 100 + '%' }"></i>
      </span>
      <span>{{ tr(recipes[id]) }}</span>
    </button>
  </div>
</template>
<style scoped>
.director .dir-recipes.motion-choices button {
  position: relative;
  display: flex;
  align-items: center;
  overflow: hidden;
  isolation: isolate;
  gap: 4px;
  padding: 0 0 6px;
  flex-direction: column;
  background: #272a32;
  border-radius: 11px;
  min-height: 87px;
  font-size: 12px;
  font-weight: 540;
  line-height: 1.3;
  border: 1px solid #ffffff14;
}
.director .dir-recipes.motion-choices .wide {
  grid-column: 1/-1;
  min-height: 120px;
  align-items: flex-start;
  gap: 0;
  justify-content: flex-end;
  border-color: #7093cc91;
  background: #223755;
  font-size: 14px;
  font-weight: 625;
  padding: 0 12px 9px;
}
.director .dir-recipes.motion-choices button:hover,
.director .dir-recipes.motion-choices button:focus-visible {
  background: #304c78;
  border-color: #83b8ff;
}
.motion-photo {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  margin-bottom: auto;
  isolation: isolate;
  background: #11151d;
  min-height: 58px;
  flex: 1;
}
.motion-photo canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  z-index: -1;
}
.motion-photo i {
  position: absolute;
  left: 0;
  bottom: 0;
  height: 3px;
  background: #7ec0ff;
}
.wide .motion-photo {
  position: absolute;
  inset: 0;
  z-index: -1;
}
.wide .motion-photo:after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(to top, #040911e6, transparent 62%);
}
.motion-photo small {
  color: white;
  position: absolute;
  top: 4px;
  right: 4px;
  background: #05090db8;
  border-radius: 5px;
  font: 540 10px/1.4 var(--font-sans, system-ui);
  padding: 2px 5px;
}
.director .dir-recipes.motion-choices .wide small {
  font-size: 11px;
  color: white;
  top: 7px;
  right: 7px;
}
@media (max-width: 670px), (max-height: 580px) {
  .director .dir-recipes.motion-choices .wide {
    flex-direction: row;
    align-items: center;
    justify-content: flex-start;
    gap: 10px;
    padding: 0 10px 0 0;
    min-height: 56px;
    font-size: 13px;
  }
  .wide .motion-photo {
    position: relative;
    min-height: 56px;
    align-self: stretch;
    flex: 0 0 40%;
  }
  .wide .motion-photo:after {
    display: none;
  }
  .director .dir-recipes.motion-choices .wide small {
    font-size: 10px;
    top: auto;
    right: 3px;
    bottom: 3px;
  }
}
</style>
