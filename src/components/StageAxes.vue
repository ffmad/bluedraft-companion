<template>
  <button
    type="button"
    class="stage-axes"
    @click="$emit('fit')"
    :title="tr('Fit to view')"
    :aria-label="tr('Fit to view')"
  >
    <svg viewBox="0 0 92 90" aria-hidden="true">
      <circle cx="46" cy="45" r="40" fill="none" stroke="currentColor" opacity=".25" stroke-dasharray="1 5.283" />
      <path d="M46 3v5m0 74v5M4 45h5m74 0h5" stroke="currentColor" opacity=".65" />
      <g v-for="axis in axes" :key="axis.label" :class="'dir-' + axis.label">
        <line x1="46" y1="45" :x2="axis.x" :y2="axis.y" stroke="currentColor" stroke-width="2" />
        <circle :cx="axis.x" :cy="axis.y" r="9" fill="currentColor" />
        <text :x="axis.x" :y="axis.y + 4" fill="white" text-anchor="middle">{{ axis.label }}</text>
      </g>
      <circle v-if="!axes.some((a) => a.z > 0.88)" cx="46" cy="45" r="3" fill="currentColor" />
    </svg>
    <div class="scale-mark" v-if="distance">
      <span :style="{ width: scalePx + 'px' }"></span>{{ numberLabel(distance, 5) }} {{ units }}
    </div>
  </button>
</template>
<script setup lang="ts">
import { ref, shallowRef } from "vue";
import type { PerspectiveCamera, Vector3 } from "three";
import { tr, numberLabel } from "../i18n";
defineProps<{ units: string }>();
defineEmits<{ fit: [] }>();
const axes = shallowRef<{ label: string; x: number; y: number; z: number }[]>([]);
const distance = ref(0),
  scalePx = ref(0);
let lastScale = 0;
const previous = [NaN, NaN, NaN, NaN];
function sync(camera: PerspectiveCamera, target: Vector3, viewHeight: number, unit: number) {
  const q = camera.quaternion;
  if (previous[0] !== q.x || previous[1] !== q.y || previous[2] !== q.z || previous[3] !== q.w) {
    q.toArray(previous);
    const view = camera.matrixWorldInverse.elements;
    axes.value = ["X", "Y", "Z"]
      .map((label, i) => ({ label, x: 46 + 28 * view[i * 4], y: 45 - 28 * view[i * 4 + 1], z: view[i * 4 + 2] }))
      .sort((a, b) => a.z - b.z);
  }
  // Scale in the orbit target plane, measured in blueprint units per CSS pixel.
  const step = (2 * camera.position.distanceTo(target)) / (camera.projectionMatrix.elements[5] * viewHeight * unit);
  if (step <= 0 || !Number.isFinite(step) || Math.abs(lastScale - step) < step * 0.001) return;
  lastScale = step;
  const base = 10 ** Math.floor(Math.log10(80 * step));
  distance.value = base * ((80 * step) / base >= 5 ? 5 : (80 * step) / base >= 2 ? 2 : 1);
  scalePx.value = distance.value / step;
}
defineExpose({ sync });
</script>
<style scoped>
.stage-axes {
  display: grid;
  justify-items: center;
  gap: 6px;
  position: absolute;
  bottom: 24px;
  left: 20px;
  z-index: 4;
  width: 92px;
  cursor: pointer;
  background: none;
  border: none;
  color: #333f52;
  font: 600 12px var(--font-mono);
  padding: 0;
  border-radius: 12px;
  font-variant-numeric: tabular-nums;
}
.stage-axes:hover {
  background: #8495bb22;
}
.backdrop-midnight .stage-axes,
.backdrop-blueprint .stage-axes {
  color: #cfddf0;
}
svg {
  width: 92px;
}
.dir-X {
  color: #cf4051;
}
.dir-Y {
  color: #008160;
}
.dir-Z {
  color: #2763df;
}
.scale-mark span {
  display: block;
  margin: 0 auto 5px;
  border: solid currentColor;
  border-width: 0 1px 1px;
  height: 7px;
  background: linear-gradient(90deg, transparent calc(50% - 0.5px), currentColor 0 calc(50% + 0.5px), transparent 0)
    bottom / 100% 4px no-repeat;
}
@media (max-width: 1120px) {
  .stage-axes {
    bottom: 99px;
    left: 10px;
  }
  .stage-axes svg {
    width: 70px;
  }
}
@media (max-height: 560px) {
  .stage-axes {
    display: none;
  }
}
@media (max-width: 650px) {
  .stage-axes {
    bottom: 88px;
    left: 4px;
    width: 76px;
  }
  .stage-axes svg {
    width: 66px;
  }
  .scale-mark {
    display: none;
  }
}
</style>
