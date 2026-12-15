<script setup lang="ts">
import { ref, shallowRef, onBeforeUnmount, onMounted, computed, watch } from "vue";
import { workspace } from "./context";
import { directed, timing, type Cue } from "./actions";
import { simplifyTrail, trailArc, trailAt, MAX_KNOTS, type Trail } from "./trail";
import { sample, FPS } from "./timeline";
import { type Plane, type Section, project, pair, type XY } from "./pathMap";
import { makeDiagram } from "./diagram";
import { tr } from "../i18n";
import Icon from "../components/StudioIcon.vue";
import type { Point } from "../../packages/viewer/cameraPath";
const props = defineProps<{ cue: Cue }>();
const s = workspace();
const actor = s.selection.value!,
  id = props.cue.actor,
  d = s.reel.value!;
const editing = !!props.cue.trail;
const dialog = ref<HTMLDialogElement>();
const area = ref<HTMLElement>(),
  canvas = ref<HTMLCanvasElement>();
const mover = ref<HTMLCanvasElement>();
const diagram = makeDiagram(),
  mode = ref<Section>(props.cue.trail?.plane ?? "top");
const base = [0, 0, 0] as Point;
const [a, b] = timing(props.cue, s.duration.value);
const doc = { ...d, cues: d.cues?.filter((c) => c.id !== props.cue.id) };
const still = directed(doc, a, sample(d, a).objects);
const start = still[id].at;
const objSize = Math.max(...actor.size.toArray(), 1e-6) * still[id].size;
const zoom = ref(1),
  w = ref(520),
  h = ref(360),
  fraction = ref(0);
const shape = shallowRef<Point[]>(props.cue.trail?.knots.slice() ?? [base]);
const soften = ref(props.cue.trail?.smooth ?? true),
  back = ref(!!props.cue.trail?.back);
const reframe = ref(!editing && !d.track && !d.eyeLevel);
const draft = computed<Trail>(() => ({
  plane: mode.value,
  knots: shape.value,
  back: back.value,
  smooth: soften.value,
}));
const arc = computed(() => trailArc(draft.value));
const valid = computed(() => arc.value.total > Math.max(1e-9, objSize * 0.00001));
const distance = computed(() => arc.value.total * (back.value ? 2 : 1));
const sizeText = (m: number) => (m >= 1 ? +m.toFixed(2) + " m" : +(m * 1000).toFixed(1) + " mm");
const extents = Math.max(objSize * 1.85, ...shape.value.map((v) => Math.hypot(...v) * 1.17));
const viewport = computed<Plane>(() => {
  const [cx, cy] = pair(mode.value, start);
  return {
    width: w.value,
    height: h.value,
    cx,
    cy,
    section: mode.value,
    scale: (Math.min(w.value, h.value) * zoom.value) / (2 * extents),
  };
});
const world = (p: Point): Point => [start[0] + p[0], start[1] + p[1], start[2] + p[2]];
const xy = (p: Point) => project(viewport.value, world(p));
const offset = computed(() => (valid.value ? trailAt(draft.value, fraction.value) : base));
const marker = computed(() => xy(offset.value));
const line = computed(() => arc.value.points.map((p) => xy(p).join(",")).join(" "));
const anchor = computed(() => xy(base));
const unit = computed(() => {
  const ep = 10 ** Math.floor(Math.log10(88 / viewport.value.scale));
  return [5, 2, 1].map((n) => n * ep).find((n) => n * viewport.value.scale <= 89) ?? ep;
});
const playing = ref(false);
let draw = 0,
  raf = 0,
  resize: ResizeObserver | undefined,
  startTime = 0,
  pointer = -1,
  idx = -1;
let old: Point[] = [],
  raw: Point[] = [],
  dragStart: XY = [0, 0],
  changed = false;
function paint() {
  const stage = s.stage.value,
    el = canvas.value;
  if (!stage || !el || !mover.value) return;
  const original = stage.items.map((a) => [a.node, a.node.visible] as const);
  // The shared stage is restored synchronously, even if the dialog is dismissed during a scrub.
  try {
    // Redraw each layer once per scale or view change. Pointer moves
    // translate the transparent actor plan in CSS.
    stage.pose(still, d.clips, a);
    for (const [node, visible] of original) node.visible = visible && node !== actor.node;
    diagram.draw(stage, el, viewport.value);
    for (const [node, visible] of original) node.visible = visible && node === actor.node;
    diagram.draw(stage, mover.value, viewport.value);
  } finally {
    for (const [node, visible] of original) node.visible = visible;
    const frame = s.playhead.value;
    stage.pose(directed(d, frame, sample(d, frame).objects), d.clips, frame);
  }
}
function invalidate() {
  if (!draw)
    draw = requestAnimationFrame(() => {
      draw = 0;
      paint();
    });
}
function stop() {
  cancelAnimationFrame(raf);
  playing.value = false;
}
function advance(now: number) {
  fraction.value = Math.min(1, (now - startTime) / Math.min(6500, Math.max(1400, ((b - a) * 1000) / FPS)));
  if (fraction.value >= 1) return stop();
  raf = requestAnimationFrame(advance);
}
function preview() {
  if (playing.value) return stop();
  startTime = performance.now();
  fraction.value = 0;
  playing.value = true;
  raf = requestAnimationFrame(advance);
}
function point(e: PointerEvent): XY {
  const r = area.value!.getBoundingClientRect();
  return [
    Math.max(6, Math.min(w.value - 6, e.clientX - r.left)),
    Math.max(6, Math.min(h.value - 6, e.clientY - r.top)),
  ];
}
function rel([x, y]: XY): Point {
  const p = viewport.value;
  return [
    (x - w.value / 2) / p.scale,
    mode.value === "front" ? (h.value / 2 - y) / p.scale : 0,
    mode.value === "top" ? (y - h.value / 2) / p.scale : 0,
  ];
}
function pin(p: Point) {
  const list = shape.value.slice();
  if (list.length >= MAX_KNOTS) list.splice(-1);
  list.push(p);
  shape.value = list;
}
function down(e: PointerEvent) {
  if (pointer !== -1 || e.button !== 0) return;
  stop();
  pointer = e.pointerId;
  dragStart = point(e);
  old = shape.value;
  changed = false;
  idx = -1;
  raw = [base];
  for (let i = old.length - 1; i > 0; i--) {
    const [x, y] = xy(old[i]);
    if (Math.hypot(x - dragStart[0], y - dragStart[1]) < 14) {
      idx = i;
      break;
    }
  }
  area.value!.setPointerCapture(pointer);
  area.value!.focus({ preventScroll: true });
}
function move(e: PointerEvent) {
  if (e.pointerId !== pointer) return;
  const pos = point(e);
  if (!changed && Math.hypot(pos[0] - dragStart[0], pos[1] - dragStart[1]) < 3) return;
  changed = true;
  if (idx !== -1) {
    const edit = old.slice();
    edit[idx] = rel(pos);
    shape.value = edit;
  } else {
    const v = rel(pos);
    const last = xy(raw.at(-1)!);
    if (Math.hypot(pos[0] - last[0], pos[1] - last[1]) < 2) return;
    if (raw.length >= 600) raw = simplifyTrail(raw, 1.1 / viewport.value.scale);
    raw.push(v);
    shape.value = simplifyTrail(raw, 2.4 / viewport.value.scale);
  }
  fraction.value = back.value ? 0.5 : 1;
}
function up(e: PointerEvent) {
  if (pointer !== e.pointerId) return;
  move(e);
  if (!changed && idx === -1) {
    pin(rel(point(e)));
    fraction.value = back.value ? 0.5 : 1;
  }
  pointer = -1;
}
function abortStroke(e: PointerEvent) {
  if (pointer !== e.pointerId) return;
  shape.value = old;
  pointer = -1;
}
function clear() {
  stop();
  shape.value = [base];
  fraction.value = 0;
}
function apply() {
  if (!valid.value || pointer >= 0) return;
  const c = { ...props.cue, trail: draft.value, muted: false };
  s.finishRoute(c, reframe.value);
  s.panel.value = "actions";
}
function key(e: KeyboardEvent) {
  const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, XY>)[
    e.key
  ];
  if (e.key === "Backspace" || e.key === "Delete") {
    e.preventDefault();
    stop();
    if (shape.value.length > 1) shape.value = shape.value.slice(0, -1);
    return;
  }
  if (!d) return;
  e.preventDefault();
  stop();
  const last = xy(shape.value.at(-1)!),
    r = e.shiftKey ? 36 : 9;
  pin(rel([last[0] + d[0] * r, last[1] + d[1] * r]));
  fraction.value = back.value ? 0.5 : 1;
}
function section(v: Section) {
  if (v === mode.value) return;
  stop();
  shape.value = shape.value.map(([x, y, z]) => [x, -z, -y] as Point);
  mode.value = v;
}
watch(viewport, invalidate);
onMounted(() => {
  dialog.value!.showModal();
  resize = new ResizeObserver(([e]) => {
    w.value = e.contentRect.width;
    h.value = e.contentRect.height;
  });
  resize.observe(area.value!);
  area.value!.focus();
  invalidate();
});
onBeforeUnmount(() => {
  stop();
  resize?.disconnect();
  cancelAnimationFrame(draw);
  diagram.dispose();
  dialog.value?.close();
});
</script>
<template>
  <dialog
    class="route-editor"
    ref="dialog"
    @cancel.prevent="s.finishRoute()"
    :aria-label="tr('Draw a path')"
    @keydown.stop
    @keydown.esc.prevent="s.finishRoute()"
  >
    <header>
      <h3>{{ tr("Draw a path") }}</h3>
      <span>{{ actor.label }}</span>
      <button class="only-icon route-exit" @click="s.finishRoute()" :aria-label="tr('Cancel')">
        <Icon name="x" />
      </button>
    </header>
    <div
      class="sketch"
      ref="area"
      tabindex="0"
      role="group"
      :aria-label="tr('Drag to draw. Tap to add a point.')"
      @keydown="key"
      @pointerdown="down"
      @pointermove="move"
      @pointerup="up"
      @pointercancel="abortStroke"
      @lostpointercapture="abortStroke"
    >
      <canvas ref="canvas"></canvas>
      <canvas
        ref="mover"
        :style="{ transform: 'translate(' + (marker[0] - anchor[0]) + 'px, ' + (marker[1] - anchor[1]) + 'px)' }"
      ></canvas>
      <svg v-if="w && h" :viewBox="'0 0 ' + w + ' ' + h" aria-hidden="true">
        <line :x1="anchor[0]" :x2="anchor[0]" y1="0" :y2="h" stroke="#b8d4ff24" stroke-dasharray="4 4" />
        <line x1="0" :x2="w" :y1="anchor[1]" :y2="anchor[1]" stroke="#b8d4ff24" stroke-dasharray="4 4" />
        <polyline
          v-if="valid"
          :points="line"
          fill="none"
          stroke="#001627ac"
          stroke-width="6"
          stroke-linecap="round"
        />
        <polyline
          v-if="valid"
          :points="line"
          fill="none"
          stroke="#47dfdf"
          stroke-width="3"
          stroke-linecap="round"
        />
        <circle
          v-for="(p, i) of shape"
          :key="i"
          :cx="xy(p)[0]"
          :cy="xy(p)[1]"
          :r="i === 0 ? 6 : 4"
          fill="#f4feff"
          stroke="#124455"
          stroke-width="2"
        />
        <circle :cx="marker[0]" :cy="marker[1]" r="9" stroke="#0a242d" stroke-width="3" fill="#50ffeb" />
        <path
          :d="'M 15 ' + (h - 21) + ' v6 h' + unit * viewport.scale + 'v-6'"
          fill="none"
          stroke="#d4e1ef"
          stroke-width="1.4"
        />
        <text x="15" :y="h - 28" fill="#c8d8e6" font-size="11">{{ sizeText(unit) }}</text>
      </svg>
      <div class="trace-tools">
        <button
          v-for="v of ['top', 'front'] as const"
          :key="v"
          :data-trace="v"
          :aria-pressed="mode === v"
          @click="section(v)"
          @pointerdown.stop
        >
          {{ tr(v === "top" ? "Top" : "Front") }}
        </button>
        <button
          class="only-icon"
          @pointerdown.stop
          :disabled="zoom >= 8"
          :aria-label="tr('Zoom in')"
          @click="zoom = Math.min(8, zoom * 1.4)"
        >
          <Icon name="zoom-in" :size="17" />
        </button>
        <button
          class="only-icon"
          @pointerdown.stop
          :disabled="zoom <= 0.125"
          :aria-label="tr('Zoom out')"
          @click="zoom = Math.max(0.125, zoom / 1.4)"
        >
          <Icon name="zoom-out" :size="17" />
        </button>
      </div>
      <p>{{ tr(valid ? "Drag a point to adjust the path." : "Drag to draw. Tap to add a point.") }}</p>
    </div>
    <section class="trace-bar">
      <button
        class="path-play only-icon"
        :title="tr('Preview')"
        :aria-label="tr('Preview')"
        :disabled="!valid"
        @click="preview"
      >
        <Icon :name="playing ? 'pause' : 'play'" :size="18" />
      </button>
      <input
        type="range"
        :aria-label="tr('Time')"
        min="0"
        max="1"
        step="0.001"
        v-model.number="fraction"
        :disabled="!valid"
        @pointerdown="stop"
      />
      <output>{{ sizeText(distance) }}</output>
      <button :disabled="!valid" @click="clear">{{ tr("Clear") }}</button>
    </section>
    <footer>
      <label><input type="checkbox" v-model="soften" />{{ tr("Smooth") }}</label>
      <label><input type="checkbox" v-model="back" />{{ tr("Return trip") }}</label>
      <label v-if="!d.track && !d.eyeLevel"
        ><input type="checkbox" v-model="reframe" />{{ tr("Fit full motion") }}</label
      >
      <button class="primary apply-path" @click="apply" :disabled="!valid">
        <Icon name="check" :size="15" />{{ tr("Apply") }}
      </button>
    </footer>
  </dialog>
</template>
<style scoped>
.route-editor {
  background: #171a21;
  border: 1px solid #67759255;
  border-radius: 20px;
  color: #f2f7fe;
  width: min(840px, 96vw);
  max-height: 96dvh;
  margin: auto;
  box-shadow: 0 25px 90px #0007;
  padding: 0;
  overflow: auto;
}
.route-editor::backdrop {
  background: #040a16a3;
  backdrop-filter: blur(4px);
}
header,
section,
footer,
.trace-tools {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 8px 16px;
}
header h3 {
  font-size: 15px;
  font-weight: 630;
  letter-spacing: -0.025em;
  margin: 0;
  flex: none;
}
header span {
  color: #a7bace;
  font-size: 13px;
  white-space: nowrap;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-right: auto;
}
.sketch {
  position: relative;
  overflow: hidden;
  background-color: #0d1018;
  background-image: radial-gradient(#7188aa44 0.78px, transparent 1px);
  background-size: 17px 17px;
  touch-action: none;
  user-select: none;
  cursor: crosshair;
  height: clamp(168px, calc(94dvh - 196px), 500px);
  outline: 0;
  box-shadow: inset 0 1px #ffffff0d;
}
.sketch:focus-visible {
  outline: 1px solid #5ecfd7;
  outline-offset: -2px;
}
.sketch svg,
.sketch canvas {
  width: 100%;
  height: 100%;
  pointer-events: none;
  position: absolute;
  inset: 0;
}
.sketch button svg {
  position: static;
  height: 17px;
  width: 17px;
}
.trace-tools {
  position: absolute;
  left: 12px;
  top: 12px;
  background: #131920cf;
  border: 1px solid #b0c2e426;
  border-radius: 13px;
  gap: 3px;
  padding: 3px;
  cursor: default;
}
.trace-tools button {
  background: transparent;
  height: 36px;
  font-size: 12px;
}
.sketch p {
  color: #cfdbea;
  border-radius: 10px;
  padding: 5px 8px;
  background: #0009;
  font-size: 12px;
  position: absolute;
  bottom: 9px;
  left: 50%;
  transform: translateX(-50%);
  pointer-events: none;
  white-space: nowrap;
  margin: 0;
}
.trace-bar {
  gap: 8px;
  border-bottom: 1px solid #ffffff16;
  padding-block: 5px;
}
.trace-bar input {
  min-width: 0;
  flex: 1;
  accent-color: #4bc9ff;
}
output {
  font-size: 12px;
  min-width: 64px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
footer {
  padding-block: 14px;
  flex-wrap: wrap;
}
footer button {
  margin-left: auto;
}
footer label {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 13px;
}
footer input {
  width: 16px;
  height: 16px;
  accent-color: #519aff;
}
@media (max-height: 500px) {
  header,
  section,
  footer {
    padding: 4px 10px;
  }
  .sketch {
    height: calc(94dvh - 154px);
  }
}
@media (max-width: 600px) {
  header,
  section,
  footer {
    padding: 7px 10px;
    gap: 5px;
  }
  footer {
    gap: 10px;
  }
  footer label {
    font-size: 12px;
  }
  .sketch {
    height: clamp(205px, calc(94dvh - 232px), 480px);
  }
  .sketch p {
    max-width: 70%;
    right: 6px;
    left: auto;
    transform: none;
    white-space: normal;
    text-align: center;
  }
}
</style>
