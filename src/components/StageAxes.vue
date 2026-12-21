<template>
  <div class="stage-axes">
    <button
      v-show="faces.length > 0"
      type="button"
      class="view-cube"
      :aria-label="tr('View cube')"
      :title="tr('Click a face or drag to orbit')"
      @pointerdown.stop="start"
      @pointermove.stop="move"
      @pointerup.stop="end"
      @lostpointercapture="drag = undefined"
      @pointercancel="drag = undefined"
      @keydown.stop="shortcut"
      @click="
        (event) => {
          if (event.detail === 0) $emit('face', 'hero');
        }
      "
    >
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle cx="60" cy="60" r="56" fill="none" stroke="currentColor" opacity=".45" stroke-dasharray="1 5.283" />
        <path d="M60 0v7m0 106v7M0 60h7m106 0h7" stroke="currentColor" opacity=".5" />
        <g v-for="p of faces" :key="p.id" :data-orient="p.next" :class="['face', p.id]">
          <title>{{ tr(p.nextLabel) }}</title>
          <polygon :points="p.polygon" stroke-linejoin="round" />
          <text
            v-if="p.depth > 0.22"
            :transform="p.transform"
            :font-size="Math.min(14, 79 / tr(p.label).length)"
            text-anchor="middle"
            y="4"
          >
            {{ tr(p.label) }}
          </text>
        </g>
      </svg>
    </button>
    <button
      class="scale-mark"
      type="button"
      v-if="distance"
      @click="$emit('fit')"
      :title="tr('Fit to view')"
      :aria-label="tr('Fit to view')"
    >
      <span :style="{ width: scalePx + 'px' }"></span>{{ numberLabel(distance, 5) }} {{ units }}
    </button>
  </div>
</template>
<script setup lang="ts">
import { ref, shallowRef } from "vue";
import type { PerspectiveCamera, Vector3 } from "three";
import { surfaces } from "@bluedraft/viewer/orientation.ts";
import type { ViewFace } from "@bluedraft/viewer/cameraPath.ts";
import { tr, numberLabel } from "../i18n";
defineProps<{ units: string }>();
const emit = defineEmits<{ fit: []; face: [v: ViewFace]; turn: [x: number, y: number] }>();
const faces = shallowRef<ReturnType<typeof surfaces>>([]);
const distance = ref(0),
  scalePx = ref(0);
let lastScale = 0;
const previous = [NaN, NaN, NaN, NaN];
let drag: { id: number; x: number; y: number; face: ViewFace; moved: boolean } | undefined;
function start(e: PointerEvent) {
  if (e.button !== 0 || drag) return;
  const face = (e.target as Element)?.closest<SVGGElement>("[data-orient]")?.dataset.orient as ViewFace | undefined;
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, face: face || "hero", moved: false };
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}
function move(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return;
  const dx = e.clientX - drag.x,
    dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  emit("turn", -dx * 0.021, -dy * 0.021);
  drag.x = e.clientX;
  drag.y = e.clientY;
}
function end(e: PointerEvent) {
  if (drag?.id !== e.pointerId) return;
  if (!drag.moved) emit("face", drag.face);
  drag = undefined;
}
function shortcut(e: KeyboardEvent) {
  const opt: Record<string, ViewFace> = {
    ArrowLeft: "left",
    ArrowUp: "top",
    ArrowDown: "bottom",
    ArrowRight: "side",
    Home: "hero",
    f: "front",
    b: "back",
  };
  if (opt[e.key]) {
    e.preventDefault();
    emit("face", opt[e.key]);
  }
}
function sync(camera: PerspectiveCamera, target: Vector3, viewHeight: number, unit: number) {
  const q = camera.quaternion;
  if (previous[0] !== q.x || previous[1] !== q.y || previous[2] !== q.z || previous[3] !== q.w) {
    q.toArray(previous);
    camera.updateMatrixWorld();
    faces.value = surfaces(camera.matrixWorldInverse.elements);
  }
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
  position: absolute;
  bottom: 21px;
  left: 18px;
  z-index: 4;
  display: grid;
  gap: 2px;
  justify-items: center;
  user-select: none;
  color: var(--cube-axis, #425473);
}
.stage-axes button {
  color: inherit;
  padding: 0;
  border: 0;
  background: transparent;
  border-radius: 12px;
  cursor: pointer;
}
.stage-axes button:focus-visible,
.scale-mark:hover {
  background: #8295b422;
}
.stage-axes button.view-cube {
  width: 104px;
  height: 104px;
  cursor: grab;
  touch-action: none;
}
.view-cube:active {
  cursor: grabbing;
}
svg {
  width: 100%;
  height: 100%;
  display: block;
  overflow: visible;
  filter: drop-shadow(0 4px 7px #12214018);
}
polygon {
  stroke: var(--cube-stroke, #697a90);
  fill: var(--cube-face, #eff4fa);
  stroke-width: 1.35;
  transition: fill 0.13s;
}
.top polygon,
.bottom polygon {
  fill: var(--cube-top, #fff);
}
.side polygon,
.left polygon {
  fill: var(--cube-side, #ccdaed);
}
text {
  fill: var(--cube-text, #2e3d5a);
  font-family: var(--font-sans);
  font-weight: 720;
  pointer-events: none;
}
.face {
  cursor: pointer;
}
.face:hover polygon {
  fill: #2961eb;
  stroke: #2961eb;
}
.face:hover text {
  fill: white;
}
.stage-axes .scale-mark {
  padding: 4px 5px;
  font: 610 11px var(--font-mono);
  font-variant-numeric: tabular-nums;
}
.scale-mark span {
  display: block;
  margin: 0 auto 5px;
  border: solid currentColor;
  border-width: 0 1px 1px;
  height: 7px;
  background: linear-gradient(90deg, transparent calc(50% - 0.5px), currentColor 0 calc(50% + 0.5px), transparent 0)
    bottom/100% 4px no-repeat;
}
@container orbit (max-width:1040px) {
  .stage-axes {
    bottom: 94px;
    left: 13px;
  }
  .stage-axes button.view-cube {
    width: 84px;
    height: 84px;
  }
}
@container orbit (max-width:650px) {
  .stage-axes {
    bottom: 82px;
    left: 7px;
  }
  .scale-mark {
    display: none;
  }
}
@media (max-height: 560px) {
  .stage-axes {
    display: none;
  }
}
</style>
