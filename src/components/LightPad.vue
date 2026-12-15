<script setup lang="ts">
import { computed, ref } from "vue";
import { type Lamp, wrap, normalElevation, clamp, toDirection } from "../../packages/viewer/relight.ts";
import { tr } from "../i18n";
const props = defineProps<{ value: Lamp; compact?: boolean }>();
const emit = defineEmits<{ adjust: [patch: Partial<Lamp>]; begin: []; end: [] }>();
const pad = ref<HTMLElement>();
let id = -1;
const angle = computed(() => Math.round(wrap(props.value.angle)));
const elevation = computed(() => Math.round(props.value.elevation ?? normalElevation));
const style = computed(() => {
  const [x, y, z] = toDirection(props.value);
  return {
    "--lamp-x": x * 25 + 50 + "%",
    "--lamp-y": 50 - y * 25 + "%",
    "--lamp-strength": (0.36 + 0.5 * (z + 1) * 0.5).toString(),
    "--lamp-cast": -9 * x + "px",
    "--lamp-spot": (100 * (angle.value + 180)) / 360 + "%",
    "--lamp-height": (100 * (86 - elevation.value)) / 70 + "%",
  };
});
function edit(x: number, y: number) {
  const b = pad.value!.getBoundingClientRect();
  const t = clamp((x - b.left - 12) / (b.width - 24), 0, 1),
    u = clamp((y - b.top - 12) / (b.height - 24), 0, 1);
  emit("adjust", { angle: Math.round(360 * t) - 180, elevation: 86 - Math.round(70 * u) });
}
function down(e: PointerEvent) {
  if (e.button !== 0 || id !== -1) return;
  id = e.pointerId;
  pad.value!.setPointerCapture(id);
  emit("begin");
  edit(e.clientX, e.clientY);
}
function move(e: PointerEvent) {
  if (e.pointerId === id) edit(e.clientX, e.clientY);
}
function up(e: PointerEvent) {
  if (e.pointerId === id) {
    id = -1;
    emit("end");
  }
}
function key(e: KeyboardEvent) {
  const step = e.shiftKey ? 10 : 2;
  switch (e.key) {
    case "ArrowLeft":
      emit("adjust", { angle: wrap(angle.value - step) });
      break;
    case "ArrowRight":
      emit("adjust", { angle: wrap(angle.value + step) });
      break;
    case "ArrowDown":
      emit("adjust", { elevation: Math.max(16, elevation.value - step) });
      break;
    case "ArrowUp":
      emit("adjust", { elevation: Math.min(86, elevation.value + step) });
      break;
    case "Home":
      emit("adjust", { angle: 0, elevation: normalElevation });
      break;
    default:
      return;
  }
  e.stopPropagation();
  e.preventDefault();
}
</script>
<template>
  <div class="light-control" :style="style" :class="{ compact }">
    <div
      class="light-pad"
      ref="pad"
      role="group"
      tabindex="0"
      :aria-label="tr('Drag the light or use the arrow keys')"
      @keydown="key"
      @pointerdown="down"
      @pointermove="move"
      @pointerup="up"
      @pointercancel="up"
      @lostpointercapture="up"
    >
      <div class="light-sphere"></div>
      <div class="light-track"><i /></div>
    </div>
    <div class="light-coordinates">
      <span
        >{{ tr("Direction") }} <b>{{ angle }}°</b></span
      >
      <span
        >{{ tr("Height") }} <b>{{ elevation }}°</b></span
      >
    </div>
  </div>
</template>
<style scoped>
.light-control {
  display: grid;
  gap: 7px;
  min-width: 0;
}
.light-pad {
  position: relative;
  display: grid;
  place-items: center;
  isolation: isolate;
  min-width: 0;
  cursor: crosshair;
  overflow: hidden;
  height: 112px;
  touch-action: none;
  background: radial-gradient(ellipse at 50% 105%, #475063 0%, #242a35 33%, #10131b 83%);
  outline: 1px solid #899ccc29;
  border-radius: 10px;
}
.light-pad:focus-visible {
  outline: 2px solid #5dafff;
  outline-offset: 2px;
}
.light-pad::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  background: radial-gradient(#adcaff25 0.8px, transparent 1px);
  background-size: 12px 12px;
  background-position: center;
}
.light-control.compact .light-pad {
  height: 88px;
}
.light-sphere {
  position: relative;
  box-shadow: var(--lamp-cast) 9px 13px -4px #040914de;
  height: 60%;
  aspect-ratio: 1;
  border-radius: 50%;
  background: radial-gradient(
    circle at var(--lamp-x) var(--lamp-y),
    #fff 0%,
    #ebddcc 3%,
    #b9b9bc 16%,
    #728097 34%,
    #242c37 59%,
    #101521 65%,
    #415472 72%
  );
  opacity: var(--lamp-strength);
}
.light-track {
  position: absolute;
  inset: 12px;
}
.light-track i {
  border: 1px solid #161311;
  border-radius: 50%;
  position: absolute;
  left: var(--lamp-spot);
  top: var(--lamp-height);
  transform: translate(-50%, -50%);
  background: #f6c270;
  box-shadow:
    0 0 0 2px #ffdc9f,
    0 0 18px 4px #f7af4166;
  width: 14px;
  height: 14px;
}
.light-coordinates {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-muted, #bcc4d3);
  font-variant-numeric: tabular-nums;
}
.light-coordinates b {
  color: var(--text-main, #e1e7f1);
  margin-left: 4px;
  font-weight: 590;
}
</style>
