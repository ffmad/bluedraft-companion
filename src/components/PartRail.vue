<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";
import { type Rail, at, fromPoint, spinValue } from "@bluedraft/viewer/rail.ts";
import { tr } from "../i18n";
const p = defineProps<{
  name: string;
  min: number;
  max: number;
  step?: number | null;
  angular: boolean;
  cyclic: boolean;
  value: number;
  text: string;
  rest: number;
}>();
const emit = defineEmits<{ set: [n: number]; begin: []; end: [accepted:boolean] }>();
const screen = shallowRef<Rail | null>(null);
const dragging = ref(false);
const root = ref<SVGSVGElement>();
let session: { id: number; last: number; v: number; bias: number; left: number; top: number } | undefined;
function sync(next: Rail | null) {
  if (session) return;
  const r = screen.value;
  if (
    r &&
    next &&
    Math.abs(r.x - next.x) < 0.1 &&
    Math.abs(r.y - next.y) < 0.1 &&
    Math.abs(r.rx - next.rx) < 0.1 &&
    Math.abs(r.ry - next.ry) < 0.1 &&
    r.direction === next.direction
  )
    return;
  screen.value = next;
}
defineExpose({ sync });
const span = computed(() => p.max - p.min);
const t = computed(() => Math.max(0, Math.min(1, (p.value - p.min) / span.value)));
const dot = computed(() => screen.value && at(screen.value, t.value));
const arc = computed(() => {
  const r = screen.value!;
  if (!r) return "";
  if (!r.ry) return "M" + (r.x - r.rx) + " " + r.y + "h" + r.rx * 2;
  const a = "a" + r.rx + " " + r.ry + " 0 1 " + (r.direction < 0 ? 1 : 0) + " 0 ";
  return "M" + r.x + " " + (r.y + r.ry) + a + -r.ry * 2 + a + r.ry * 2;
});
const ticks = computed(() => {
  const r = screen.value!;
  const count = r.ry ? 24 : 10;
  return Array.from({ length: count + (r.ry ? 0 : 1) }, (_, i) => {
    const anchor = at(r, i / count);
    const a = r.ry ? (Math.PI * 2 * i) / count : 0,
      span = i % (r.ry ? 3 : 5) === 0 ? 8 : 4;
    return "M" + anchor.x + " " + anchor.y + "l" + r.direction * Math.sin(a) * span + " " + Math.cos(a) * span;
  }).join(" ");
});
const methods = (v: number) => emit("set", p.cyclic ? spinValue(v, p.min) : Math.min(p.max, Math.max(p.min, v)));
function pointer(e: PointerEvent) {
  if (!screen.value || !root.value || session || e.button !== 0) return;
  const box = root.value.getBoundingClientRect();
  const last = fromPoint(screen.value, e.clientX - box.left, e.clientY - box.top, t.value);
  const direct = !!(e.target as Element).closest(".part-grip");
  root.value.setPointerCapture(e.pointerId);
  root.value.focus({ preventScroll: true });
  session = { id: e.pointerId, last, v: p.value, bias: direct ? t.value - last : 0, left: box.left, top: box.top };
  dragging.value = true;
  emit("begin");
  emit("set", direct ? p.value : p.min + span.value * (screen.value.ry ? (last + 1) % 1 : last));
}
function slide(e: PointerEvent) {
  if (!screen.value || session?.id !== e.pointerId) return;
  const a = fromPoint(screen.value, e.clientX - session.left, e.clientY - session.top, session.last);
  session.last = a;
  methods(p.min + (a + session.bias) * span.value);
}
function end(e?: PointerEvent) {
  if (!session || (e && session.id !== e.pointerId)) return;
  const { id, v } = session;
  session = undefined;
  dragging.value = false;
  if (!e || e.type === "pointercancel") emit("set", v);
  root.value?.releasePointerCapture(id);
  emit("end",e?.type==="pointerup");
}
function adjust(e: KeyboardEvent) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const inc = p.step || (p.angular ? Math.min(1, span.value * 0.02) : span.value / 100);
  const step = inc * (e.shiftKey ? 10 : 1);
  switch (e.key) {
    case "ArrowLeft":
    case "ArrowDown":
      methods(p.value - step);
      break;
    case "ArrowRight":
    case "ArrowUp":
      methods(p.value + step);
      break;
    case "PageUp":
      methods(p.value + inc * 10);
      break;
    case "PageDown":
      methods(p.value - inc * 10);
      break;
    case "Home":
      emit("set", p.min);
      break;
    case "End":
      emit("set", p.max);
      break;
    case "Enter":
    case "0":
      emit("set", p.rest);
      break;
    case "Escape":
      if (!session) return;
      end();
      break;
    default:
      return;
  }
  e.preventDefault();
  e.stopPropagation();
}
</script>
<template>
  <svg
    ref="root"
    v-if="screen && dot"
    role="slider"
    class="part-rail"
    :data-mode="screen.ry ? 'spin' : 'slide'"
    tabindex="0"
    :aria-label="name + ' · ' + tr('Drag to move')"
    :aria-valuemin="min"
    :aria-valuemax="max"
    :aria-valuenow="+value.toFixed(5)"
    :aria-valuetext="text"
    :class="{ dragging }"
    @keydown="adjust"
    @pointerdown.prevent.stop="pointer"
    @pointermove="slide"
    @pointerup="end"
    @lostpointercapture="end"
    @pointercancel="end"
    @dblclick.prevent.stop="emit('set', rest)"
  >
    <title>{{ tr("Drag to move") }} · {{ tr("Double-click to reset") }}</title>
    <g
      :class="{ spin: !!screen.ry }"
      stroke-linecap="round"
      stroke-linejoin="round"
      fill="none"
      class="rail-strokes"
    >
      <path :d="ticks" stroke="#ffffffdb" stroke-width="1.25" />
      <path :d="arc" stroke="#00113491" stroke-width="6" />
      <path :d="arc" stroke="white" stroke-opacity=".88" stroke-width="4.3" />
      <path
        :d="arc"
        stroke="#1d62ff"
        :stroke-width="screen.ry ? 2 : 2.8"
        pathLength="1"
        :stroke-dasharray="[t, 2].join(' ')"
      />
      <path :d="arc" class="rail-hit" stroke="transparent" stroke-width="25" />
      <g class="part-grip" :transform="'translate(' + dot.x + ',' + dot.y + ')'">
        <circle class="grip-target" r="22" fill="transparent" />
        <g class="grip-body">
          <circle r="14" stroke="white" stroke-width="2" fill="#1b59fc" />
          <path
            d="M-4 -3l-3.2 3 3.2 3M4 -3l3.2 3 -3.2 3"
            :transform="'rotate(' + (screen.ry ? -t * 360 * screen.direction : 0) + ')'"
            stroke="white"
            stroke-width="1.8"
          />
        </g>
      </g>
    </g>
    <g
      :transform="'translate(' + screen.x + ',' + (screen.ry ? screen.y : screen.y - 33) + ')'"
      class="part-quantity"
    >
      <rect
        :x="-Math.max(25, 8 + text.length * 4)"
        :width="Math.max(50, 16 + text.length * 8)"
        y="-12"
        height="24"
        rx="8"
        fill="#0b122be0"
        stroke="#ffffff70"
      />
      <text text-anchor="middle" y="4.3" fill="#fff">{{ text }}</text>
    </g>
  </svg>
</template>
<style scoped>
.part-rail {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 7;
  pointer-events: none;
  touch-action: none;
  outline: none;
  user-select: none;
}
.rail-hit,
.part-grip {
  pointer-events: all;
  cursor: grab;
  touch-action: none;
}
.dragging .rail-hit,
.dragging .part-grip {
  cursor: grabbing;
}
.rail-strokes,
.part-quantity {
  filter: drop-shadow(0 1px 4px #0c133647);
}
.part-quantity {
  font: 600 12px var(--font, system-ui);
  font-variant-numeric: tabular-nums;
}
.grip-body {
  filter: drop-shadow(0 3px 6px #101e5677);
  transition: transform 0.15s;
}
.part-grip:hover .grip-body,
.part-rail:focus-visible .grip-body,
.dragging .grip-body {
  transform: scale(1.17);
}
.part-rail:focus-visible .grip-body circle {
  stroke: #8fffff;
  stroke-width: 3;
}
</style>
