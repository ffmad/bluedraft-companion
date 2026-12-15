<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from "vue";
import { workspace } from "./context";
import { tr } from "../i18n";
import { allowed } from "./surface";
import Icon from "../components/StudioIcon.vue";
const s = workspace(),
  { landing, selection, all } = s;
const overlay = ref<HTMLElement>();
const info = computed(() => {
  const v = landing.value;
  if (!v) return tr("Tap a flat surface");
  return tr(
    {
      surface: "On surface",
      floor: "On floor",
      edge: "Move away from the edge",
      wall: "Choose a flat surface",
      blocked: "Another object is in the way",
    }[v.status],
  );
});
let pointer = -1,
  raf = 0;
function update(e: PointerEvent) {
  cancelAnimationFrame(raf);
  s.aim(e.clientX, e.clientY);
}
function follow(e: PointerEvent) {
  if (pointer !== -1 && pointer !== e.pointerId) return;
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => update(e));
}
function start(e: PointerEvent) {
  if (pointer !== -1 || e.button !== 0) return;
  pointer = e.pointerId;
  (e.currentTarget as HTMLElement).setPointerCapture(pointer);
  update(e);
}
function end(e: PointerEvent) {
  if (pointer !== e.pointerId) return;
  pointer = -1;
  update(e);
  if (allowed(landing.value)) s.land();
}
function nudge(e: KeyboardEvent) {
  const b = s.stage.value?.canvas.getBoundingClientRect();
  if (!b) return;
  const dir = (
    { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>
  )[e.key];
  if (!dir) return;
  e.preventDefault();
  const k = e.shiftKey ? 2 : 16;
  const pt = s.lastAim.value ?? [b.left + b.width / 2, b.top + b.height / 2];
  s.aim(pt[0] + dir[0] * k, pt[1] + dir[1] * k);
}
onMounted(() => overlay.value?.focus());
onBeforeUnmount(() => cancelAnimationFrame(raf));
</script>
<template>
  <div
    class="surface-editor"
    ref="overlay"
    role="group"
    tabindex="-1"
    :aria-label="tr('Place on surface')"
    @keydown="nudge"
  >
    <div
      class="aim"
      @pointerdown="start"
      @pointermove="follow"
      @pointerup="end"
      @pointercancel="pointer = -1"
    ></div>
    <div class="place-label" role="status" :class="{ invalid: landing && !allowed(landing) }">
      <span>{{ selection?.label }}</span
      ><b>{{ info }}</b>
      <span v-if="landing && allowed(landing)" class="height">{{ +landing.height.toFixed(3) }} m</span>
    </div>
    <div class="place-tools">
      <label><input type="checkbox" v-model="all" />{{ tr("All shots") }}</label>
      <button type="button" class="cancel-place" @click="s.endPlacement()">{{ tr("Cancel") }}</button>
      <button type="button" class="primary" @click="s.land()" :disabled="!allowed(landing)">
        <Icon name="check" :size="15" />{{ tr("Place") }}
      </button>
    </div>
  </div>
</template>
<style scoped>
.surface-editor,
.aim {
  position: absolute;
  inset: 0;
  outline: 0;
  z-index: 12;
  user-select: none;
}
.aim {
  z-index: 0;
  touch-action: none;
  cursor: crosshair;
}
.place-label,
.place-tools {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 11px;
  padding: 6px;
  border: 1px solid #ffffff20;
  background: #161b26f2;
  border-radius: 14px;
  position: absolute;
  left: 50%;
  max-width: calc(100% - 22px);
  width: max-content;
  transform: translateX(-50%);
  font-size: 13px;
  box-shadow: 0 6px 24px #06071138;
}
.place-label {
  top: 16px;
  pointer-events: none;
  padding: 12px 15px;
}
.place-label span {
  font-weight: 500;
  font-size: 12px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 180px;
}
.place-label b {
  color: #63eab4;
  font-weight: 560;
}
.place-label.invalid b {
  color: #ffb37d;
}
.place-tools {
  bottom: 16px;
}
.place-tools button {
  min-height: 38px;
}
.place-tools label {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 12px;
  margin-inline: 7px;
}
.place-tools input {
  accent-color: var(--fill);
}
@media (max-width: 580px), (max-height: 540px) {
  .place-label,
  .place-tools {
    font-size: 12px;
    gap: 4px;
  }
  .place-label {
    top: 7px;
    padding: 7px 13px;
  }
  .place-label span {
    display: none;
  }
  .place-tools {
    bottom: 7px;
  }
  .place-tools button {
    font-size: 12px;
    min-height: 34px;
  }
}
</style>
