<script setup lang="ts">
import { ref, onMounted } from "vue";
import { workspace } from "./context";
import Icon from "../components/StudioIcon.vue";
import { tr } from "../i18n";
const s = workspace(),
  { focusPick } = s,
  pad = ref<HTMLElement>();
const entire = ref(true),
  miss = ref(false);
const x = ref(0),
  y = ref(0),
  visible = ref(false);
let pointer = -1;
function move(e: PointerEvent) {
  if (pointer !== -1 && e.pointerId !== pointer) return;
  const rect = pad.value!.getBoundingClientRect();
  x.value = e.clientX - rect.left;
  y.value = e.clientY - rect.top;
  visible.value = true;
}
function choose() {
  const r = pad.value!.getBoundingClientRect();
  miss.value = !s.aimFeature(x.value + r.left, y.value + r.top, entire.value);
}
function begin(e: PointerEvent) {
  if (pointer !== -1 || e.button !== 0) return;
  pointer = e.pointerId;
  pad.value!.setPointerCapture(pointer);
  move(e);
}
function end(e: PointerEvent) {
  if (pointer !== e.pointerId) return;
  move(e);
  pointer = -1;
  choose();
}
function keyboard(e: KeyboardEvent) {
  const shifts: Record<string, [number, number]> = {
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
  };
  if (!pad.value) return;
  if (!visible.value) {
    x.value = pad.value.clientWidth * 0.5;
    y.value = pad.value.clientHeight * 0.5;
    visible.value = true;
  }
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    choose();
    return;
  }
  if (!shifts[e.key]) return;
  e.preventDefault();
  const [a, b] = shifts[e.key],
    step = e.shiftKey ? 12 : 2;
  x.value = Math.max(1, Math.min(pad.value.clientWidth - 1, x.value + a * step));
  y.value = Math.max(1, Math.min(pad.value.clientHeight - 1, y.value + b * step));
}
onMounted(() => pad.value?.focus({ preventScroll: true }));
</script>
<template>
  <div class="aim-editor">
    <div
      class="target-pad"
      ref="pad"
      role="application"
      tabindex="0"
      :aria-label="tr('Choose a surface point')"
      @pointerdown="begin"
      @pointermove="move"
      @pointerup="end"
      @pointercancel="pointer = -1"
      @keydown="keyboard"
      @pointerleave="visible = false"
    ></div>
    <div v-if="visible" class="target-cursor" :style="{ left: x + 'px', top: y + 'px' }"><i /></div>
    <div class="target-note" :class="{ invalid: miss }" role="status">
      <Icon name="focus" :size="16" />{{
        tr(
          miss
            ? "Choose a point on the model"
            : focusPick
              ? "Tap the surface to bring into focus"
              : entire
                ? "Tap a detail to track through every shot"
                : "Tap a detail to center in this shot",
        )
      }}
    </div>
    <div class="target-tools">
      <button v-if="!focusPick" type="button" class="target-once" :aria-pressed="!entire" @click="entire = false">
        {{ tr("This shot") }}
      </button>
      <button v-if="!focusPick" type="button" class="target-track" :aria-pressed="entire" @click="entire = true">
        {{ tr("Track") }}
      </button>
      <button type="button" class="target-cancel" @click="s.aimMode(false)">{{ tr("Cancel") }}</button>
    </div>
  </div>
</template>
<style scoped>
.aim-editor,
.target-pad {
  position: absolute;
  inset: 0;
  z-index: 9;
}
.target-pad {
  touch-action: none;
  cursor: crosshair;
  outline: none;
}
.target-tools,
.target-note {
  z-index: 10;
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  width: max-content;
  max-width: calc(100% - 12px);
  background: #131a28ee;
  border: 1px solid #ffffff20;
  backdrop-filter: blur(18px);
  gap: 5px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 5px;
  border-radius: 14px;
  box-shadow: 0 8px 24px #0003;
  bottom: 12px;
}
.target-note {
  pointer-events: none;
  top: 12px;
  bottom: auto;
  color: #fcfcff;
  font-size: 13px;
  padding: 10px 14px;
}
.target-note.invalid {
  color: #ffb690;
}
.target-tools button {
  font-size: 13px;
  min-width: 0;
}
.target-tools button[aria-pressed="true"] {
  color: #1c1510;
  background: #ffb75b;
}
.target-cursor {
  position: absolute;
  pointer-events: none;
  z-index: 11;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border: 2px solid #ffbd62;
  box-shadow: 0 0 0 1px #000b;
  transform: translate(-50%, -50%);
  border-radius: 50%;
}
.target-cursor i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #ffbd62;
  box-shadow: 0 0 0 1px #000b;
}
</style>
