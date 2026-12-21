<template>
  <section
    ref="panel"
    class="creation-cover"
    :aria-label="tr('Creation film')"
    :class="{ shown, dragging: !!pointer, presenting: focused }"
  >
    <div ref="poster" class="cover-stage" aria-hidden="true"></div>
    <header>
      <div v-if="focused" class="edition focus-brand">
        <StudioIcon name="cube" :size="23" />Bluedraft<i />00:{{ DURATION }}
      </div>
      <div v-else class="edition">
        <StudioIcon name="film" :size="18" />{{ tr("Creation film") }}<i></i><time>00:{{ DURATION }}</time>
      </div>
      <div class="corner">
        <button
          v-if="deck && liveAvailable"
          type="button"
          class="perform-live"
          :title="tr('Play live')"
          :aria-label="tr('Play live')"
          :aria-pressed="live"
          aria-describedby="live-note"
          @click="live = !live"
        >
          <i /><span>{{ tr("Play live") }}</span
          ><b>8 s</b>
        </button>
        <div v-if="deck && liveAvailable" id="live-note" :class="{ armed: live }" role="status">
          {{ tr("Play for 8 s at 0:22. Only deck audio and controls are recorded.") }}
        </div>
        <button
          v-if="!focused"
          class="archive-link"
          :title="tr('Build history')"
          :aria-label="tr('Build history')"
          type="button"
          @click="emit('history')"
        >
          <StudioIcon name="clock" :size="16" /><span>{{ tr("Build history") }}</span>
          <StudioIcon name="chevron-right" :size="15" />
        </button>
        <button
          type="button"
          v-if="!portable"
          class="present"
          :aria-label="tr(focused ? 'Exit presentation' : 'Present')"
          :aria-pressed="focused"
          :title="tr(focused ? 'Exit presentation' : 'Present')"
          @click="emit('focus')"
        >
          <StudioIcon :name="focused ? 'x' : 'maximize'" :size="16" />
        </button>
      </div>
    </header>
    <div class="tableau">
      <div class="copy">
        <h1 :class="{ long: title.length > 14 }">{{ title }}</h1>
        <p v-if="failure" role="alert">{{ failure }}</p>
        <template v-else>
          <p v-if="deck">{{ tr("From a saved blueprint to a playable DJ controller.") }}</p>
          <p v-else-if="info">
            {{ info.parts }} {{ tr(info.parts === 1 ? "part" : "parts")
            }}<template v-if="info.joints">
              · {{ info.joints }} {{ tr(info.joints === 1 ? "joint" : "joints") }}</template
            >
          </p>
          <p v-else role="status">{{ tr("Preparing the stage") }}</p>
        </template>
        <div class="variants" v-if="options.length" role="group" :aria-label="tr('Variant')" :aria-busy="pending">
          <div class="chips">
            <button
              type="button"
              class="swatch original"
              :aria-label="tr('Original')"
              :title="tr('Original')"
              :aria-pressed="!selection"
              @click="choose('')"
            >
              <i />
            </button>
            <button
              type="button"
              v-for="choice in options"
              :key="choice.variant"
              class="swatch"
              :aria-label="choice.variant"
              :title="choice.variant"
              :aria-pressed="choice.variant === selection"
              :style="{ '--stock': choice.swatch }"
              @click="choose(choice.variant)"
            >
              <i />
            </button>
          </div>
          <span aria-live="polite">{{ selection || tr("Original") }}</span>
        </div>
        <div class="actions">
          <button v-if="prepared" type="button" class="ct-rebuild start" @click="emit('rebuild', live && deck)">
            <StudioIcon name="play" :size="18" />{{ tr(preview ? "Build preview" : "Rebuild & play") }}
          </button>
          <button type="button" class="ct-film" :class="{ start: !prepared }" @click="emit('film', live && deck)">
            <StudioIcon :name="prepared ? 'film' : 'play'" :size="17" />{{
              tr(prepared ? "Watch saved" : "Watch creation")
            }}
          </button>
          <button v-if="portable" type="button" class="ct-try" @click="emit('explore')">
            <StudioIcon name="hand" :size="17" />{{ tr(deck ? "Play the deck" : "Explore in 3D") }}
          </button>
        </div>
      </div>
      <div
        class="turn"
        ref="turn"
        @pointerdown="grab"
        @pointermove="rotate"
        @pointerup="drop"
        @pointercancel="drop"
        @lostpointercapture="drop"
        @dblclick="home"
        @keydown="keys"
        role="group"
        :aria-label="tr('Orbit model with arrow keys')"
        tabindex="0"
      >
        <span class="drag-hint" v-if="shown">{{ tr("Drag to orbit") }}</span>
      </div>
    </div>
    <nav class="stills" :aria-label="tr('Preview a stage')">
      <button
        v-for="(ch, i) in chapters"
        type="button"
        :key="i"
        @click="select(i)"
        :aria-pressed="i === part"
        :disabled="!shown"
      >
        <canvas ref="stills" width="224" height="140" aria-hidden="true" />
        <span
          ><b>{{ tr(chapterName(i, info)) }}</b
          ><small>00:{{ String(ch.at).padStart(2, "0") }}</small></span
        >
      </button>
    </nav>
  </section>
</template>

<script setup lang="ts">
import { ref, shallowRef, computed, onBeforeUnmount, onMounted, watch } from "vue";
import { normalizeShaders } from "@bluedraft/brain/shaders.mjs";
import { tr } from "../i18n";
import StudioIcon from "./StudioIcon.vue";
import { chapterName, chapters, DURATION, clamp } from "../creation/score";
import { openFilm, type CreationScene, type FrameInfo } from "../creation/scene";
import type { FilmVariant } from "../creation/live";
import type { OrbitPose } from "../creation/motion";

const props = defineProps<{
  source: string | ArrayBuffer;
  surfaceHints?: Record<string,string>;
  look?:import("@bluedraft/brain/shaders.mjs").Settings;
  label: string;
  prepared: boolean;
  portable?: boolean;
  preview: boolean;
  focused: boolean;
  options: FilmVariant[];
  selection: string;
}>();
const emit = defineEmits<{
  history: [];
  explore: [];
  film: [live: boolean];
  rebuild: [live: boolean];
  focus: [];
  choose: [variant: string];
}>();
const panel = ref<HTMLElement>(),
  turn = ref<HTMLElement>(),
  poster = ref<HTMLDivElement>(),
  stills = ref<HTMLCanvasElement[]>([]);
const live = ref(false);
const liveAvailable = window.isSecureContext && !!window.AudioWorkletNode && !!window.AudioContext;
const shown = ref(false),
  failure = ref(""),
  info = shallowRef<FrameInfo>(),
  deck = ref(false);
const title = computed(() => info.value?.title || props.label.replace(/[_]+/g, " "));
let request: AbortController | undefined;
const pending = ref(false);
function choose(name: string) {
  if (name === props.selection) {
    if (failure.value) void switchScene(props.source);
    return;
  }
  emit("choose", name);
}
let film: CreationScene | undefined,
  ro: ResizeObserver | undefined,
  frame = 0;
const part = ref(4);
const pointer = ref<{ id: number; x: number; y: number }>();
const angles = [
  [0, 81],
  [21, 35],
  [27, 16],
  [-28, 38],
  [28, 43],
];
let pose: OrbitPose;
let start = -1;
function home() {
  start = -1;
  const [pan, elevation] = angles[part.value];
  pose = { pan, elevation, step: "final", seconds: 0, controls: {}, zoom: 1 };
  redraw();
}
function select(n: number) {
  part.value = n;
  home();
}
function grab(e: PointerEvent) {
  if (e.button || pointer.value || !film) return;
  turn.value!.setPointerCapture(e.pointerId);
  start = -1;
  pointer.value = { id: e.pointerId, x: e.clientX, y: e.clientY };
}
function rotate(e: PointerEvent) {
  const p = pointer.value;
  if (!p || p.id !== e.pointerId) return;
  pose.pan -= (e.clientX - p.x) * 0.31;
  pose.elevation = Math.min(89.9, Math.max(6, pose.elevation + (e.clientY - p.y) * 0.29));
  p.x = e.clientX;
  p.y = e.clientY;
  redraw();
}
function drop(e: PointerEvent) {
  if (e.pointerId === pointer.value?.id) pointer.value = undefined;
}
function keys(e: KeyboardEvent) {
  if (!film) return;
  if (e.key === "ArrowRight" || e.key === "ArrowLeft") pose.pan += e.key === "ArrowRight" ? 6 : -6;
  else if (e.key === "ArrowUp" || e.key === "ArrowDown")
    pose.elevation = Math.min(89.9, Math.max(6, pose.elevation + (e.key === "ArrowUp" ? 5 : -5)));
  else if (e.key === "Home") home();
  else return;
  e.preventDefault();
  redraw();
}
function redraw() {
  if (!frame && film) frame = requestAnimationFrame(draw);
}
function draw(now: number) {
  frame = 0;
  if (!panel.value || !turn.value || !film) return;
  const { width: w, height: h, x, y } = panel.value.getBoundingClientRect();
  if (!w || !h) return;
  const box = turn.value.getBoundingClientRect();
  const ratio = Math.min(devicePixelRatio || 1, Math.sqrt(2180000 / (w * h)), 2);
  film.resize(Math.round(w * ratio), Math.round(h * ratio));
  const k = start < 0 ? 0 : (1 - clamp((now - start) / 1100)) ** 3;
  film.cover(k ? { ...pose, pan: pose.pan + 6 * k, elevation: pose.elevation + 3 * k } : pose, part.value, {
    x: (x + w * 0.5 - box.x - box.width * 0.5) / w,
    y: (y + h * 0.5 - box.y - box.height * 0.5 + 12) / h,
    width: box.width / w,
    height: Math.max(90, box.height - 24) / h,
  });
  shown.value = true;
  if (k && !document.hidden) redraw();
}
let transition: Animation | undefined;
let retire: (() => void) | undefined;
// Keep one composited poster across the modal hand-off. Draw and copy
// synchronously, before WebGPU presents and releases its current texture.
// The cover renderer can be disposed immediately. Nothing is serialized.
function snapshot(){
  if(!shown.value||pending.value||failure.value||!film)return;
  const canvas=poster.value?.lastElementChild;
  if(!(canvas instanceof HTMLCanvasElement))return;
  const buffer=document.createElement("canvas");
  buffer.width=canvas.width;buffer.height=canvas.height;
  const ctx=buffer.getContext("2d");
  if(!ctx||!canvas.width||!canvas.height)return;
  cancelAnimationFrame(frame);
  draw(performance.now());
  ctx.drawImage(canvas,0,0);
  return buffer;
}
defineExpose({snapshot});
function finishChange() {
  transition?.cancel();
  transition = undefined;
  retire?.();
  retire = undefined;
}
async function switchScene(source: string | ArrayBuffer) {
  request?.abort();
  finishChange();
  const abort = (request = new AbortController());
  pending.value = true;
  failure.value = "";
  try {
    const canvas = document.createElement("canvas");
    const model = await openFilm(canvas, source, abort.signal, matchMedia("(pointer:coarse)").matches,undefined,props.surfaceHints);
    if (abort.signal.aborted) {
      model.dispose(true);
      return;
    }
    const previous = film;
    const old = poster.value?.lastElementChild;
    film = model;
    if(props.look) model.shaders.apply(props.look);
    info.value = model.info;
    deck.value = model.hasDeck;
    if (model.info.parts === 1) part.value = 4;
    if (!previous || (part.value === 4 && model.info.parts === 1)) home();
    model.resize(448, 280);
    const samples = deck.value ? [2.56, 4.7, 9.23, 18, 28.4] : [2.58, 4.9, 9.8, 17.8, 25];
    for (const [i, c] of stills.value.entries()) {
      model.render(samples[i]);
      c.getContext("2d")!.drawImage(canvas, 0, 0, c.width, c.height);
    }
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    start = still || previous ? -1 : performance.now();
    if (previous)
      retire = () => {
        old?.remove();
        previous.dispose(true);
      };
    poster.value!.append(canvas);
    cancelAnimationFrame(frame);
    draw(performance.now());
    if (!previous || still || typeof canvas.animate !== "function") finishChange();
    else {
      const wipe = (transition = canvas.animate([{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }], {
        duration: 360,
        easing: "cubic-bezier(.18,.67,.32,1)",
      }));
      wipe.onfinish = () => {
        if (transition === wipe) finishChange();
      };
    }
  } catch (e) {
    finishChange();
    if (!abort.signal.aborted) failure.value = e instanceof Error ? tr(e.message) : tr("Preview unavailable");
  } finally {
    if (!abort.signal.aborted) pending.value = false;
  }
}
watch(
  // A shared atlas can gain or lose a finish without changing the GLB URL.
  // Compare bindings by value so a heartbeat or reordered recipe keeps the camera.
  [() => props.source, () => JSON.stringify(Object.entries(props.surfaceHints ?? {}).sort(([a], [b]) => a.localeCompare(b)))],
  ([source]) => {
    if (poster.value) void switchScene(source);
  },
);
watch(
  () => props.look,
  (value) => {
    if (!film) return;
    film.shaders.apply(normalizeShaders(value));
    redraw();
  },
  { deep: true },
);
onMounted(() => {
  ro = new ResizeObserver(redraw);
  ro.observe(panel.value!);
  ro.observe(turn.value!);
  void switchScene(props.source);
});
onBeforeUnmount(() => {
  request?.abort();
  finishChange();
  ro?.disconnect();
  cancelAnimationFrame(frame);
  film?.dispose(true);
});
</script>
<style scoped>
.creation-cover {
  position: absolute;
  inset: 0;
  overflow: hidden;
  isolation: isolate;
  --accent: #92efff;
  --inset: clamp(24px, 5vw, 104px);
  padding: clamp(20px, 4vmin, 58px) var(--inset);
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  background: radial-gradient(ellipse at 70% 30%, #123652, #040912 90%);
  color: #f1f8ff;
  box-sizing: border-box;
  user-select: none;
  font-family: Inter, system-ui, sans-serif;
}
.cover-stage,
.creation-cover:before {
  position: absolute;
  inset: 0;
  z-index: -2;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.cover-stage :deep(canvas) {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}
.cover-stage {
  opacity: 0;
  transition: opacity 0.55s;
}
.shown .cover-stage {
  opacity: 1;
}
.creation-cover:before {
  content: "";
  z-index: -1;
  background:
    linear-gradient(to top, #000612bd 1%, transparent 26%, transparent 77%, #00061299),
    linear-gradient(90deg, #030917f7, #0309189e 24%, transparent 56%);
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
button {
  cursor: pointer;
  display: inline-flex;
  justify-content: center;
  gap: 10px;
  align-items: center;
  border-radius: 48px;
  padding: 0 20px;
  min-height: 46px;
  background: #08152587;
  border: 1px solid #d1ebff43;
  color: #f1f8ff;
  font:
    570 14px/1.18 system-ui,
    sans-serif;
  letter-spacing: -0.01em;
  white-space: nowrap;
  transition:
    background 0.18s,
    border-color 0.18s;
}
button:focus-visible,
.turn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 4px;
}
button:hover {
  background: #96e9ff17;
  border-color: #d1ebff81;
}
.actions button:active {
  transform: scale(0.955);
  background: #c5f8ff;
  color: #001423;
}
.edition {
  display: flex;
  align-items: center;
  gap: 10px;
  font:
    550 13px/1 system-ui,
    sans-serif;
  color: #d4e7f9;
  letter-spacing: 0.015em;
}
.corner {
  display: flex;
  align-items: center;
  gap: 10px;
}
.present {
  width: 38px;
  min-height: 38px;
  padding: 0;
  background: #040d16a8;
}
.edition.focus-brand {
  color: #f1fbff;
  font-size: 18px;
  letter-spacing: -0.035em;
  font-weight: 620;
}
.edition svg {
  color: var(--accent);
}
.edition i {
  display: block;
  width: 4px;
  height: 4px;
  border-radius: 100%;
  background: #648096;
}
.archive-link {
  min-height: 37px;
  padding: 0 13px;
  gap: 8px;
  font-size: 13px;
  background: #040d16a8;
  backdrop-filter: blur(10px);
}
.tableau {
  display: grid;
  grid-template-columns: 39% 61%;
  align-items: center;
  position: relative;
  min-height: 0;
  min-width: 0;
}
.turn {
  cursor: grab;
  place-self: stretch;
  position: relative;
  touch-action: none;
  margin-right: -3vw;
  outline-offset: -10px;
}
.dragging .turn {
  cursor: grabbing;
}
.turn .drag-hint {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  position: absolute;
  bottom: 4%;
  left: 50%;
  transform: translateX(-50%);
  white-space: nowrap;
  color: #cde4f3;
  font:
    500 12px/1 system-ui,
    sans-serif;
  letter-spacing: 0.01em;
  opacity: 0;
  transition: opacity 0.18s;
}
.turn:hover .drag-hint,
.turn:focus-visible .drag-hint {
  opacity: 0.88;
}
.dragging .turn .drag-hint {
  opacity: 0;
}
.copy {
  min-width: 0;
  z-index: 1;
}
h1 {
  margin: 0 0 15px;
  font:
    640 clamp(40px, 5.25vw, 104px) / 1.02 system-ui,
    sans-serif;
  letter-spacing: -0.066em;
  text-wrap: balance;
  overflow-wrap: anywhere;
}
h1.long {
  font-size: clamp(29px, 3.6vw, 72px);
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
}
p {
  margin: 0;
  max-width: 27ch;
  font:
    400 clamp(15px, 1.38vw, 25px) / 1.38 system-ui,
    sans-serif;
  color: #c6d4e3;
  letter-spacing: -0.018em;
  text-wrap: pretty;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: clamp(21px, 3.8vh, 44px);
}
.actions .start {
  background: var(--accent);
  color: #001629;
  border-color: transparent;
  font-weight: 670;
  box-shadow: 0 6px 30px #42d4fa16;
}
.actions .start:hover {
  background: #e8fcff;
}
.start :deep(svg) {
  fill: currentColor;
}
.stills {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: clamp(8px, 1.2vw, 20px);
  width: 100%;
  align-self: end;
}
.stills button {
  display: flex;
  justify-content: start;
  align-items: center;
  text-align: left;
  gap: clamp(8px, 1.2vw, 18px);
  padding: 0 6px 0 0;
  border: 0;
  border-top: 2px solid #b8d5ee44;
  min-width: 0;
  min-height: 0;
  padding-top: 16px;
  border-radius: 0;
  background: none;
  color: #daebf8;
}
.stills button[aria-pressed="true"] {
  border-color: var(--accent);
  color: var(--accent);
}
.stills button:hover {
  border-color: #e3faff;
  color: white;
}
.stills canvas {
  display: block;
  width: clamp(56px, 7vw, 132px);
  height: auto;
  opacity: 0.78;
  border-radius: 7px;
  box-shadow: 0 0 0 1px #dcf7ff24;
}
.stills button:hover canvas,
.stills button[aria-pressed="true"] canvas {
  opacity: 1;
}
.stills span {
  display: grid;
  gap: 5px;
}
.stills b {
  font-weight: 580;
  font-size: clamp(13px, 1.05vw, 19px);
}
.stills small {
  color: #99aebf;
  font:
    500 12px/1 ui-monospace,
    monospace;
}
@container workspace (max-width:1090px) {
  .creation-cover {
    --inset: 3.7vw;
  }
  .actions {
    gap: 8px;
  }
  .actions button {
    font-size: 13px;
    padding: 0 14px;
    min-height: 42px;
    gap: 7px;
  }
}
@container workspace (max-width:840px) {
  .stills button {
    display: grid;
    justify-items: start;
    padding-top: 10px;
    gap: 9px;
  }
  .stills span {
    display: flex;
    gap: 8px;
  }
  .stills canvas {
    width: 100%;
    max-width: 110px;
  }
  .stills small {
    display: none;
  }
}
@media (max-aspect-ratio: 1/1) and (min-height: 530px) {
  .creation-cover {
    --inset: clamp(14px, 4vw, 44px);
  }
  .creation-cover:before {
    background: linear-gradient(#000715a8, transparent 29%, transparent 49%, #000714e0 78%);
  }
  .tableau {
    grid-template-columns: 1fr;
    grid-template-rows: minmax(0, 1fr) auto;
  }
  .turn {
    grid-row: 1;
    margin: 0;
  }
  .copy {
    text-align: center;
    padding-bottom: clamp(14px, 3.8vh, 46px);
  }
  .copy h1 {
    font-size: clamp(34px, 6vh, 65px);
    margin-bottom: 10px;
  }
  .copy h1.long {
    font-size: clamp(24px, 4vh, 37px);
    -webkit-line-clamp: 2;
  }
  .copy p {
    font-size: clamp(14px, 1.8vh, 21px);
    max-width: 100%;
    margin: 0 auto;
    text-wrap: balance;
  }
  .actions {
    margin-top: clamp(14px, 2.4vh, 28px);
    justify-content: center;
  }
  .stills button {
    justify-items: center;
    display: grid;
    padding: 10px 0 0;
    gap: 8px;
  }
  .stills canvas {
    width: 98%;
    max-width: 110px;
  }
  .stills b {
    font-size: clamp(10px, 2.8vw, 14px);
  }
  .stills small {
    display: none;
  }
  .turn .drag-hint {
    display: none;
  }
}
@media (max-width: 520px) {
  .edition,
  .archive-link {
    font-size: 12px;
    gap: 6px;
  }
  .archive-link {
    padding: 0 9px;
  }
  .actions button {
    font-size: 12px;
    padding: 0 12px;
  }
}
@media (max-height: 530px) {
  .creation-cover {
    padding: 12px 4vw;
  }
  h1 {
    font-size: 4.8vw;
    margin-bottom: 9px;
  }
  p {
    font-size: 14px;
  }
  .actions {
    margin-top: 14px;
  }
  .actions button {
    min-height: 36px;
    font-size: 12px;
    padding: 0 10px;
  }
  .stills button {
    display: flex;
    gap: 7px;
    padding-top: 7px;
  }
  .stills canvas {
    max-width: 48px;
  }
  .stills small {
    display: none;
  }
}
@media (max-height: 400px) {
  .copy p {
    display: none;
  }
}
@media (max-width: 690px) and (max-height: 530px) {
  .stills canvas {
    display: none;
  }
  .tableau {
    grid-template-columns: 47% 53%;
  }
  .actions {
    flex-direction: column;
    align-items: start;
  }
}
@media (max-width: 483px) {
  header {
    gap: 8px;
  }
  .corner {
    gap: 5px;
  }
  .present {
    width: 34px;
    min-height: 34px;
  }
  .archive-link {
    min-height: 34px;
  }
  .archive-link svg:last-child {
    display: none;
  }
  .edition {
    gap: 5px;
  }
}
@media (max-width: 395px) {
  .edition:not(.focus-brand) svg {
    display: none;
  }
  .archive-link svg {
    display: none;
  }
}
@media (max-width: 364px) {
  .edition svg {
    display: none;
  }
  .edition {
    white-space: nowrap;
    gap: 4px;
    font-size: 11px;
  }
  .archive-link {
    font-size: 11px;
    gap: 5px;
  }
  .archive-link svg:last-child {
    display: none;
  }
}
@media (max-width: 610px) and (max-height: 710px) and (min-height: 531px) {
  .creation-cover {
    padding-top: 10px;
    padding-bottom: 14px;
  }
  .copy {
    padding-bottom: 14px;
  }
  .copy p {
    display: none;
  }
  .copy h1 {
    font-size: 30px;
  }
  .actions {
    margin-top: 9px;
  }
  .actions button {
    min-height: 40px;
  }
}
@media (max-width: 395px) {
  .stills {
    gap: 5px;
  }
  .stills b {
    font-size: clamp(9px, 2.8vw, 12px);
  }
  .stills span {
    min-width: 0;
    max-width: 100%;
  }
  .stills button {
    grid-template-columns: 100%;
  }
  .stills canvas {
    justify-self: center;
  }
  .actions button {
    padding: 0 10px;
    font-size: 12px;
    gap: 5px;
  }
  .edition:not(.focus-brand) :is(time, i) {
    display: none;
  }
  .archive-link svg:last-child {
    display: none;
  }
  .edition:not(.focus-brand) {
    min-width: 0;
    white-space: normal;
    text-wrap: balance;
  }
  .archive-link {
    white-space: normal;
    font-size: 11px;
    line-height: 1.08;
  }
  .corner {
    max-width: 60%;
    flex-shrink: 0;
  }
}
.presenting .focus-brand {
  font-size: clamp(18px, 2.45vmin, 33px);
}
.presenting .focus-brand svg {
  width: 1.35em;
  height: auto;
}
@media (min-width: 841px) and (min-height: 630px) {
  .presenting .actions button {
    padding: 0 1.43em;
    font-size: clamp(15px, 1.78vmin, 25px);
    min-height: 2.93em;
  }
  .presenting .stills b {
    font-size: clamp(15px, 1.74vmin, 21px);
  }
  .presenting .stills small {
    font-size: clamp(11px, 1.34vmin, 18px);
  }
}
@media (max-aspect-ratio: 1/1) and (min-height: 800px) {
  .presenting .copy h1:not(.long) {
    font-size: clamp(43px, 7.8vw, 88px);
  }
  .presenting .copy p {
    font-size: clamp(16px, 2.6vw, 29px);
    max-width: 30ch;
  }
  .presenting .copy {
    padding-bottom: 4.4vh;
  }
  .presenting .actions button {
    padding: 0 1.28em;
    font-size: clamp(13px, 2.23vw, 25px);
    min-height: 2.94em;
  }
  .presenting .actions button svg {
    width: 1.13em;
    height: auto;
  }
  .presenting .stills b {
    font-size: clamp(11px, 2vw, 23px);
  }
  .presenting .stills canvas {
    width: 96%;
    max-width: 150px;
  }
}
.variants {
  display: flex;
  align-items: center;
  gap: 11px;
  margin-top: clamp(10px, 2.5vh, 29px);
  max-width: 100%;
  text-align: left;
}
.variants .chips {
  display: flex;
  align-items: center;
  overflow: auto;
  scrollbar-width: none;
}
.variants .swatch {
  --stock: #384152;
  display: grid;
  place-items: center;
  background: none;
  min-width: 44px;
  min-height: 44px;
  border: 0;
  padding: 0;
  outline-offset: -3px;
}
.variants .swatch i {
  position: relative;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  box-shadow:
    inset 0 0 0 1px #ffffff47,
    0 1px 4px #000a;
  background: linear-gradient(146deg, #ffffff6b, #ffffff00 45%, #0004 85%), var(--stock);
}
.variants .swatch:hover i {
  box-shadow: inset 0 0 0 1px #e6fdffed;
}
.variants .swatch[aria-pressed="true"] i {
  outline: 1.75px solid var(--accent);
  outline-offset: 3px;
}
.variants[aria-busy="true"] .swatch[aria-pressed="true"] i:after {
  content: "";
  position: absolute;
  inset: -5px;
  border-radius: 50%;
  border-top: 3px solid white;
  animation: whirl 0.8s linear infinite;
}
.variants span {
  color: #d2e4f1;
  font-size: 14px;
  font-weight: 510;
  line-height: 1.15;
  overflow-wrap: anywhere;
  max-width: 42%;
}
.variants + .actions {
  margin-top: clamp(12px, 2.1vh, 24px);
}
@keyframes whirl {
  to {
    transform: rotate(360deg);
  }
}
@media (max-aspect-ratio: 1/1) and (min-height: 530px) {
  .variants {
    justify-content: center;
    margin-top: 1.3vh;
  }
  .variants + .actions {
    margin-top: 1.3vh;
  }
}
@media (max-height: 710px) {
  .variants {
    margin-top: 6px;
    gap: 6px;
  }
  .variants + .actions {
    margin-top: 6px;
  }
  .variants .swatch {
    min-width: 36px;
    min-height: 36px;
  }
  .variants .swatch i {
    width: 21px;
    height: 21px;
  }
  .variants span {
    font-size: 12px;
  }
}
@media (max-height: 610px) and (max-aspect-ratio: 1/1) {
  .copy:has(.variants) h1 {
    font-size: 23px;
    margin-bottom: 0;
  }
  .copy:has(.variants) {
    padding-bottom: 6px;
  }
  .copy:has(.variants) .actions {
    flex-wrap: nowrap;
    gap: 6px;
  }
  .copy:has(.variants) .actions button {
    font-size: 11.5px;
    white-space: normal;
    min-height: 37px;
  }
  .copy:has(.variants) .actions button:deep(svg) {
    display: none;
  }
}
@media (max-aspect-ratio: 1/1) and (min-width: 840px) {
  .presenting .variants .swatch {
    min-width: 56px;
    min-height: 56px;
  }
  .presenting .variants .swatch i {
    width: 35px;
    height: 35px;
  }
  .presenting .variants span {
    font-size: 21px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .variants .swatch i:after {
    animation: none;
  }
  .creation-cover * {
    transition: none;
  }
  .actions button:active {
    transform: none;
  }
}
.corner {
  position: relative;
}
.perform-live {
  min-height: 38px;
  padding: 0 14px;
  gap: 8px;
  background: #030e1aa8;
  font-size: 13px;
}
.perform-live i {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 2px solid #ff8772;
  box-sizing: border-box;
}
.perform-live[aria-pressed="true"] {
  color: #ffe8e2;
  border-color: #ff866dba;
  background: #2b1319c9;
}
.perform-live[aria-pressed="true"] i {
  background: #ff684b;
  box-shadow: 0 0 10px #ff6745b3;
}
.perform-live b {
  display: none;
  font-weight: 560;
  white-space: nowrap;
}
#live-note {
  position: absolute;
  right: 0;
  top: calc(100% + 10px);
  pointer-events: none;
  z-index: 3;
  opacity: 0;
  padding: 12px 16px;
  color: #fff;
  max-width: 80vw;
  width: max-content;
  border: 1px solid #fff2;
  border-radius: 14px;
  line-height: 1.46;
  font-size: 13px;
  text-align: left;
  background: #06121ff2;
  text-wrap: balance;
}
.perform-live:focus-visible + #live-note,
#live-note.armed {
  opacity: 1;
}
@media (max-width: 720px), (max-height: 530px) {
  #live-note.armed {
    animation: dismiss-note 3.3s forwards;
  }
}
@keyframes dismiss-note {
  0%,
  85% {
    opacity: 1;
  }
  100% {
    opacity: 0;
  }
}
@media (hover: hover) {
  .perform-live:hover + #live-note {
    opacity: 1;
  }
}
@media (max-width: 720px) {
  .corner:has(.perform-live) .archive-link {
    width: 36px;
    min-width: 36px;
    padding: 0;
  }
  .corner:has(.perform-live) .archive-link span,
  .corner:has(.perform-live) .archive-link svg:last-child {
    display: none;
  }
  .corner:has(.perform-live) .archive-link svg:first-child {
    display: block;
  }
  .perform-live {
    min-height: 36px;
    font-size: 12px;
    gap: 6px;
    padding: 0 10px;
  }
}
@media (max-width: 470px) {
  .perform-live span {
    display: none;
  }
  .perform-live b {
    display: block;
  }
  #live-note {
    padding: 8px 12px;
    font-size: 12px;
  }
}
</style>
