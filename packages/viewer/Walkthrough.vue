<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, computed } from "vue";
import type { CameraPose } from "./cameraPath.ts";
import type { ViewTake } from "./performance.ts";
import { Walker, Footage, walkFov } from "./walker.ts";
import { type Field, type Tile } from "./walk.ts";
const props = defineProps<{
  map: Field;
  start: CameraPose;
  frame: () => HTMLCanvasElement | undefined;
  tr: (s: string) => string;
  save?: boolean;
  aspect?: number;
  format?: string;
}>();
const emit = defineEmits<{ change: [p: CameraPose]; cancel: []; use: [p: CameraPose]; film: [v: ViewTake] }>();
const framed = defineModel<boolean>("framed", { default: false });
const map = props.map;
const root = ref<HTMLElement>(),
  surface = ref<HTMLElement>(),
  top = ref<HTMLCanvasElement>();
const walk = new Walker(map, props.start),
  footage = new Footage();
const hidden = ref(false),
  clock = ref(0),
  height = ref(walk.height),
  joystick = ref<Tile>([0, 0]);
const status = ref("");
const moving = ref(false);
const keys = new Set<string>();
let look: { id: number; x: number; y: number; drag: boolean } | undefined,
  stick: number | undefined,
  base: HTMLCanvasElement;
let before = 0,
  request = 0,
  timer = 0,
  observer: ResizeObserver | undefined;
let heightGoal = walk.height;
function message(text: string) {
  clearTimeout(timer);
  status.value = text;
  timer = window.setTimeout(() => (status.value = ""), 3200);
}
const ratio = () => {
  const el = props.frame();
  return el?.clientHeight ? el.clientWidth / el.clientHeight : 16 / 9;
};
const ratioMap = computed(() => map.w + "/" + map.h);
function prepare() {
  base = document.createElement("canvas");
  base.width = map.w;
  base.height = map.h;
  const ctx = base.getContext("2d")!;
  const data = ctx.createImageData(map.w, map.h);
  for (let i = 0; i < map.valid.length; i++) {
    data.data.set(
      map.valid[i]
        ? [76, 96, 119, 255]
        : map.solid[i]
          ? [174, 186, 199, 255]
          : map.ground[i]
            ? [56, 72, 88, 255]
            : [17, 23, 31, 255],
      4 * i,
    );
  }
  ctx.putImageData(data, 0, 0);
}
function diagram() {
  if (!top.value || !base) return;
  const c = top.value.getContext("2d")!;
  const w = top.value.width,
    h = top.value.height;
  const dx = w / map.w,
    dz = h / map.h;
  c.drawImage(base, 0, 0, w, h);
  const scaled = (p: Tile): Tile => [
    ((p[0] - map.origin[0]) / map.pitch) * dx,
    ((p[1] - map.origin[1]) / map.pitch) * dz,
  ];
  const [x, y] = scaled(walk.p);
  if (walk.path.length) {
    c.beginPath();
    c.moveTo(x, y);
    for (const t of walk.path) c.lineTo(...scaled(t));
    c.setLineDash([10, 6]);
    c.lineWidth = 4;
    c.strokeStyle = "#fcfdfd";
    c.stroke();
    c.setLineDash([]);
    c.beginPath();
    c.arc(...scaled(walk.path.at(-1)!), 8, 0, Math.PI * 2);
    c.fillStyle = "#fcdd81";
    c.fill();
  }
  const fov = Math.atan(Math.tan((walk.lens.fov * Math.PI) / 360) * walk.lens.aspect);
  const a = walk.yaw - Math.PI / 2;
  const fill = c.createRadialGradient(x, y, 0, x, y, 110);
  fill.addColorStop(0, "#43d5ffed");
  fill.addColorStop(1, "#32b2ff00");
  c.fillStyle = fill;
  c.beginPath();
  c.moveTo(x, y);
  c.arc(x, y, 110, a - fov, a + fov);
  c.fill();
  c.beginPath();
  c.arc(x, y, 11, 0, Math.PI * 2);
  c.fillStyle = "#0686fa";
  c.fill();
  c.strokeStyle = "#fff";
  c.lineWidth = 4;
  c.stroke();
}
function forMovie(p: CameraPose) {
  return props.aspect ? { ...p, fov: walkFov(props.aspect) } : p;
}
function paint(t = performance.now()) {
  const p = walk.pose(ratio());
  footage.sample(forMovie(p), t);
  clock.value = footage.length;
  height.value = walk.height;
  moving.value = !!walk.path.length;
  emit("change", p);
  diagram();
}
function target(q?: Tile) {
  if (!walk.aim(q)) message("Choose open floor or a clear spot on the map.");
  else {
    status.value = "";
    surface.value?.focus({ preventScroll: true });
  }
  paint();
  wake();
}
function point(e: MouseEvent) {
  const r = top.value!.getBoundingClientRect();
  target([
    map.origin[0] + ((e.clientX - r.left) / r.width) * map.w * map.pitch,
    map.origin[1] + ((e.clientY - r.top) / r.height) * map.h * map.pitch,
  ]);
}
function down(e: PointerEvent) {
  if (look || e.button !== 0) return;
  surface.value?.focus({ preventScroll: true });
  surface.value?.setPointerCapture(e.pointerId);
  look = { id: e.pointerId, x: e.clientX, y: e.clientY, drag: false };
}
function move(e: PointerEvent) {
  if (!look || look.id !== e.pointerId) return;
  const dx = e.clientX - look.x,
    dy = e.clientY - look.y;
  if (!look.drag && Math.hypot(dx, dy) < 4) return;
  const sensitivity = Math.min(0.008, 3 / Math.max(365, root.value!.clientWidth));
  walk.look(dx * sensitivity, -dy * sensitivity);
  look = { id: look.id, x: e.clientX, y: e.clientY, drag: true };
  paint();
}
function up(e: PointerEvent) {
  if (!look || look.id !== e.pointerId) return;
  const r = props.frame()?.getBoundingClientRect();
  if (
    !look.drag &&
    r &&
    e.type === "pointerup" &&
    e.clientX >= r.left &&
    e.clientX <= r.right &&
    e.clientY >= r.top &&
    e.clientY <= r.bottom
  ) {
    target(walk.floorAt((2 * (e.clientX - r.left)) / r.width - 1, 1 - (2 * (e.clientY - r.top)) / r.height));
  }
  look = undefined;
}
function steer(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement;
  if (stick === undefined && e.type === "pointerdown") {
    el.setPointerCapture(e.pointerId);
    stick = e.pointerId;
  }
  if (e.pointerId !== stick) return;
  const r = el.getBoundingClientRect(),
    x = (e.clientX - r.left) / r.width - 0.5,
    y = (e.clientY - r.top) / r.height - 0.5;
  const m = Math.max(0.29, Math.hypot(x, y));
  joystick.value = [x / m, y / m];
  wake();
}
function stop(e: PointerEvent) {
  if (stick !== e.pointerId) return;
  stick = undefined;
  joystick.value = [0, 0];
}
function key(e: KeyboardEvent) {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const k = e.key.toLowerCase();
  if (!["w", "a", "s", "d", "arrowleft", "arrowright", "arrowup", "arrowdown", "shift", "escape", " "].includes(k))
    return;
  if (k === " " && e.target instanceof HTMLButtonElement) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.type === "keyup") {
    keys.delete(k);
    return;
  }
  if (k === "escape") {
    if (walk.path.length) {
      walk.path = [];
      paint();
    } else emit("cancel");
    return;
  }
  if (k === " ") {
    walk.path = [];
    paint();
    return;
  }
  keys.add(k);
  wake();
}
function idle() {
  keys.clear();
  stick = undefined;
  joystick.value = [0, 0];
  look = undefined;
  walk.path = [];
  moving.value = false;
  diagram();
}
function wake() {
  if (!request) {
    before = performance.now();
    request = requestAnimationFrame(loop);
  }
}
function loop(t: number) {
  request = 0;
  const dt = Math.min(0.05, Math.max(0.002, (t - before) * 0.001));
  before = t;
  const held = (k: string) => Number(keys.has(k));
  const side = held("d") - held("a") + joystick.value[0],
    forward = held("w") + held("arrowup") - held("s") - held("arrowdown") - joystick.value[1],
    turn = held("arrowright") - held("arrowleft");
  if (turn) walk.look(turn * dt * 1.6, 0);
  if (walk.height !== heightGoal)
    walk.height += Math.sign(heightGoal - walk.height) * Math.min(Math.abs(heightGoal - walk.height), dt * 1.08);
  walk.move(dt, forward, side, keys.has("shift"));
  paint(t);
  if (walk.path.length || side || forward || turn || walk.height !== heightGoal)
    request = requestAnimationFrame(loop);
}
function changeHeight() {
  heightGoal = heightGoal > 1.35 ? 1.06 : 1.56;
  wake();
}
function film() {
  const take = footage.take(props.aspect ?? ratio());
  if (take.samples.length > 1) emit("film", take);
  else message("Move to create a walk.");
}
onMounted(() => {
  prepare();
  surface.value?.focus({ preventScroll: true });
  window.addEventListener("keydown", key, true);
  window.addEventListener("keyup", key, true);
  window.addEventListener("blur", idle);
  observer = new ResizeObserver(() => paint());
  observer.observe(root.value!);
  const view = props.frame();
  if (view) observer.observe(view);
  paint();
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", key, true);
  window.removeEventListener("keyup", key, true);
  window.removeEventListener("blur", idle);
  observer?.disconnect();
  window.clearTimeout(timer);
  cancelAnimationFrame(request);
});
</script>
<template>
  <div ref="root" class="walking" @keydown.stop @pointerdown.stop>
    <div
      ref="surface"
      class="walk-look"
      tabindex="0"
      :aria-label="tr('Drag to look. Tap the floor to walk.')"
      @pointerdown="down"
      @pointermove="move"
      @pointerup="up"
      @lostpointercapture="up"
      @pointercancel="up"
    />
    <div class="walk-head">
      <button
        type="button"
        class="walk-back"
        @click="emit('cancel')"
        :aria-label="tr('Exit walk')"
        :title="tr('Exit walk')"
      >
        <svg width="19" height="19" viewBox="0 0 24 24"><path d="M11 5 4 12l7 7M4 12h16" /></svg
        ><span>{{ tr("Exit walk") }}</span>
      </button>
      <button
        v-if="format"
        class="walk-format"
        :aria-pressed="framed"
        type="button"
        :title="tr('Show movie frame')"
        :aria-label="tr('Show movie frame')"
        @click="framed = !framed"
      >
        {{ format }}
      </button>
      <button
        type="button"
        class="height"
        @click="changeHeight"
        :aria-label="tr('Eye height')"
        :title="tr('Eye height')"
      >
        <svg width="17" height="17" viewBox="0 0 24 24">
          <path d="M1.5 12Q12 -2 22.5 12Q12 26 1.5 12Z" />
          <circle cx="12" cy="12" r="3" /></svg
        >{{ height.toFixed(2) }} m
      </button>
      <button
        type="button"
        class="walk-map-btn"
        :aria-expanded="!hidden"
        :aria-label="tr('Floor plan')"
        :title="tr('Floor plan')"
        @click="hidden = !hidden"
      >
        <svg width="18" height="18" viewBox="0 0 24 24">
          <path d="M3 5 9 2l6 3 6-3v17l-6 3-6-3-6 3zM9 2v17M15 5v17" />
        </svg>
      </button>
    </div>
    <div class="floor-map" v-show="!hidden">
      <canvas
        ref="top"
        width="440"
        :height="Math.round((440 * map.h) / map.w)"
        :style="{ aspectRatio: ratioMap }"
        :aria-label="tr('Choose a destination')"
        @click="point"
      />
    </div>
    <div
      class="walk-stick"
      @pointerdown="steer"
      @pointermove="steer"
      @lostpointercapture="stop"
      @pointerup="stop"
      @pointercancel="stop"
    >
      <svg width="100%" height="100%" viewBox="0 0 84 84">
        <path d="M37 14l5-5 5 5 M37 70l5 5 5-5 M14 37l-5 5 5 5M70 37l5 5-5 5" />
      </svg>
      <div :style="{ transform: 'translate(' + joystick[0] * 84 + '%,' + joystick[1] * 84 + '%)' }"></div>
    </div>
    <div v-if="status || clock < 5 || moving" class="walk-tip" role="status">
      {{ tr(status || (moving ? "Walking" : "Drag to look. Tap the floor to walk.")) }}
      <small v-if="!moving && !status">{{ tr("WASD or arrow keys") }}</small>
      <button v-if="moving" type="button" @click="idle">{{ tr("Stop") }}</button>
    </div>
    <div class="walk-actions">
      <button class="use-view" type="button" @click="emit('use', forMovie(walk.pose(ratio())))">
        {{ tr("Use view") }}
      </button>
      <button v-if="save" :disabled="clock < 2" type="button" class="walk-movie" @click="film">
        <svg width="15" height="15" viewBox="0 0 24 24"><path d="m6 4 13 8-13 8z" fill="currentColor" /></svg
        >{{ tr("Animate walk") }}<small v-if="clock >= 2">{{ (clock / 30).toFixed(1) }}s</small>
      </button>
    </div>
  </div>
</template>
<style scoped>
.walking {
  position: absolute;
  inset: 0;
  z-index: 44;
  container: walking / size;
  color: #fcfcff;
  font: 550 13px/1.24 var(--font-sans, system-ui);
  touch-action: none;
  --fill: #0c1421e6;
  --gap: 18px;
}
.walking .walk-look {
  position: absolute;
  inset: 0;
  cursor: crosshair;
  outline: none;
  touch-action: none;
}
.walking .walk-look:active {
  cursor: grabbing;
}
.walking button,
.walk-stick,
.floor-map,
.walk-tip {
  color: #fff;
  background: var(--fill);
  border: 1px solid #ffffff24;
  border-radius: 13px;
  display: flex;
  gap: 7px;
  align-items: center;
  justify-content: center;
  backdrop-filter: blur(14px);
  box-shadow: 0 5px 16px #0002;
}
.walking button {
  font: inherit;
  padding: 0 13px;
  min-height: 42px;
  min-width: 42px;
  cursor: pointer;
}
.walking button:hover {
  background: #323b4a;
}
.walking .walk-movie {
  background: #155ce7;
  border-color: #4889ff;
}
.walking .walk-movie:hover {
  background: #096fff;
}
.walking .walk-movie:disabled {
  cursor: default;
  background: var(--fill);
  border-color: #ffffff24;
  color: #adb5c5;
}
.walking button:focus-visible {
  outline: 2px solid #64aaff;
}
.walking svg {
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  fill: none;
  flex-shrink: 0;
}
.walking .walk-actions small,
.walking .walk-tip small {
  color: inherit;
}
.walking small {
  color: inherit;
  opacity: 0.82;
  font-size: 11px;
}
.walk-head,
.walking .walk-actions {
  position: absolute;
  display: flex;
  gap: 7px;
}
.walk-head {
  top: var(--gap);
  left: var(--gap);
  right: var(--gap);
  pointer-events: none;
}
.walk-head button {
  pointer-events: auto;
}
.walking .walk-actions {
  bottom: var(--gap);
  right: var(--gap);
}
.walk-head .walk-format {
  font-variant-numeric: tabular-nums;
  padding-inline: 8px;
}
.walk-head .walk-format[aria-pressed="true"] {
  background: #2158db;
  color: white;
}
.walk-head .height {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
}
.walk-head .walk-map-btn {
  padding: 0;
}
.walk-head .walk-map-btn[aria-expanded="true"] {
  color: #92d3ff;
}
.floor-map {
  position: absolute;
  right: var(--gap);
  top: calc(var(--gap) + 51px);
  padding: 7px;
  background: #111823de;
}
.walking .floor-map canvas {
  position: relative;
  display: block;
  max-height: min(42cqh, 246px);
  max-width: min(24cqw, 215px);
  width: auto;
  height: auto;
  cursor: crosshair;
  touch-action: none;
  border-radius: 6px;
}
.walk-stick {
  position: absolute;
  bottom: var(--gap);
  left: var(--gap);
  width: 92px;
  aspect-ratio: 1;
  border-radius: 50%;
  background: #111927b3;
  user-select: none;
  touch-action: none;
  cursor: move;
}
.walk-stick div {
  position: absolute;
  width: 33%;
  aspect-ratio: 1;
  border-radius: 50%;
  background: #e8f5ff;
  box-shadow: 0 3px 10px #02091961;
}
.walk-stick:active div {
  background: #70c7ff;
}
.walk-tip {
  position: absolute;
  top: calc(var(--gap) + 4px);
  left: 50%;
  transform: translate(-50%, 0);
  font-size: 12px;
  min-height: 33px;
  text-align: center;
  padding: 6px 13px;
  font-weight: 500;
}
.walk-tip small {
  opacity: 0.66;
}
.walk-tip button {
  background: #3e4755;
  min-height: 26px;
  font-size: 11px;
}
@container walking (max-width:850px) {
  .walk-tip small {
    display: none;
  }
  .walk-head .walk-back span {
    display: none;
  }
  .walking .floor-map canvas {
    max-width: 163px;
  }
  .walking .walk-stick {
    width: 82px;
  }
  .walking .walk-tip {
    max-width: 46cqw;
  }
}
@container walking (max-width:610px) {
  .walking .walk-tip {
    top: auto;
    bottom: calc(var(--gap) + 98px);
    max-width: 80%;
    white-space: normal;
    width: max-content;
  }
  .walking .floor-map canvas {
    max-width: 132px;
  }
  .walking .walk-head {
    top: 10px;
    left: 10px;
    right: 10px;
  }
  .walking .walk-actions {
    right: 10px;
    bottom: 10px;
    gap: 4px;
  }
  .walking .walk-actions button {
    padding: 0 10px;
    font-size: 12px;
  }
  .walking .walk-stick {
    left: 10px;
    bottom: 10px;
    width: 74px;
  }
}
@container walking (max-width:395px) {
  .walking .walk-actions {
    align-items: end;
    flex-direction: column;
  }
  .walking .floor-map {
    right: 10px;
  }
  .walking .walk-tip {
    bottom: 110px;
  }
  .walking .walk-actions button {
    min-height: 41px;
  }
}
@container walking (max-height:414px) and (max-width:650px) {
  .walking .walk-tip {
    display: none;
  }
}
@container walking (max-height:414px) {
  .walking .walk-head {
    top: 9px;
  }
  .walking .floor-map {
    top: 56px;
  }
  .walking .floor-map canvas {
    max-height: max(48px, min(36cqh, calc(100cqh - 150px)));
  }
  .walking .walk-actions {
    bottom: 10px;
  }
  .walking .walk-tip {
    top: 9px;
    bottom: auto;
    max-width: 38cqw;
  }
  .walking .walk-stick {
    width: 78px;
    bottom: 10px;
  }
}
</style>
