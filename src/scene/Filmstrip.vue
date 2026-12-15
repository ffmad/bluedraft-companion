<script setup lang="ts">
import { ref, computed, onBeforeUnmount } from "vue";
import { workspace } from "./context";
import { FPS, timecode, limits } from "./timeline";
import { tr } from "../i18n";
const s = workspace();
const { duration, range, renderedLength, reel, playhead, thumbs, filmFrames } = s;
const root = ref<HTMLElement>();
const percent = (frame: number) => (100 * frame) / duration.value + "%";
const cells = computed(() =>
  filmFrames.value.map((k, i, items) => {
    let thumb = thumbs.value[k.id];
    for (let n = 1; !thumb && n < items.length; n++)
      thumb = thumbs.value[items[i - n]?.id] || thumbs.value[items[i + n]?.id];
    return { ...k, thumb: thumb || thumbs.value[reel.value?.shots[0].id || ""] };
  }),
);
const drag = ref<{ mode: "start" | "end" | "scan"; id: number }>();
function start(e: PointerEvent, mode: "start" | "end" | "scan") {
  if (drag.value || e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  (e.currentTarget as HTMLElement).focus({ preventScroll: true });
  root.value?.setPointerCapture(e.pointerId);
  drag.value = { mode, id: e.pointerId };
  if (mode === "scan") move(e);
  else {
    s.beginTrim();
    s.seek(mode === "start" ? range.value[0] : range.value[1]);
  }
}
function set(which: string, value: number) {
  const [a, b] = range.value;
  if (which === "scan") return s.seek(value);
  const t = which === "start" ? limits(value, 0, b - 1) : limits(value, a + 1, duration.value);
  if (which === "start") s.trim(t, b, t);
  else s.trim(a, t, t);
}
function move(e: PointerEvent) {
  if (!drag.value || drag.value.id !== e.pointerId || !root.value) return;
  const box = root.value.getBoundingClientRect();
  set(drag.value.mode, Math.round(duration.value * limits((e.clientX - box.left) / box.width, 0, 1)));
}
function stop() {
  if (drag.value && drag.value.mode !== "scan") s.endTrim();
  drag.value = undefined;
}
onBeforeUnmount(stop);
function key(e: KeyboardEvent, mode: string, value: number) {
  let v = value;
  switch (e.key) {
    case "ArrowLeft":
    case "ArrowDown":
      v -= e.shiftKey ? FPS : 1;
      break;
    case "ArrowRight":
    case "ArrowUp":
      v += e.shiftKey ? FPS : 1;
      break;
    case "Home":
      v = 0;
      break;
    case "End":
      v = duration.value;
      break;
    default:
      return;
  }
  e.preventDefault();
  e.stopPropagation();
  set(mode, v);
}
</script>
<template>
  <div class="film-roll">
    <div class="film-clock">
      <div>
        <span>{{ tr("Range") }}</span> <b>{{ +(renderedLength / FPS).toFixed(2) }} s</b>
      </div>
      <button v-if="reel?.trim" class="untrim" @click="s.trim(0, duration)">{{ tr("Reset trim") }}</button>
      <span v-else class="film-hint">{{ tr("Drag ends to trim") }}</span>
    </div>
    <div
      class="film-track"
      ref="root"
      @pointermove="move"
      @pointerup="stop"
      @lostpointercapture="stop"
      @pointercancel="stop"
    >
      <div
        class="film-cells"
        tabindex="0"
        role="slider"
        :aria-label="tr('Scrub recording')"
        aria-valuemin="0"
        :aria-valuemax="duration"
        :aria-valuenow="playhead"
        :aria-valuetext="timecode(playhead)"
        @keydown="key($event, 'scan', playhead)"
        @pointerdown="start($event, 'scan')"
      >
        <span v-for="k of cells" :key="k.id"><img v-if="k.thumb" :src="k.thumb" alt="" draggable="false" /></span>
      </div>
      <div class="bounds" :style="{ left: percent(range[0]), right: percent(duration - range[1]) }"></div>
      <div class="film-head" :style="{ left: percent(playhead) }"></div>
      <div
        v-for="(which, i) in ['start', 'end'] as const"
        :key="which"
        role="slider"
        tabindex="0"
        :data-trim="which"
        :aria-label="tr(i ? 'Trim end' : 'Trim start')"
        :aria-valuemin="i ? range[0] + 1 : 0"
        :aria-valuemax="i ? duration : range[1] - 1"
        :aria-valuenow="range[i]"
        :aria-valuetext="timecode(range[i])"
        :style="{ left: percent(range[i]) }"
        class="trim-handle"
        @keydown="key($event, which, range[i])"
        @pointerdown="start($event, which)"
      >
        <b v-if="drag?.mode === which">{{ timecode(range[i]) }}</b>
      </div>
    </div>
  </div>
</template>
<style scoped>
.film-roll {
  margin: 3px 0 7px;
  display: flex;
  align-items: center;
  gap: 36px;
  padding-right: 20px;
  height: clamp(63px, 9.5dvh, 106px);
}
.film-clock {
  display: grid;
  justify-items: start;
  align-content: center;
  gap: 6px;
  min-width: 105px;
  font-size: 12px;
  color: var(--text-muted);
}
.film-clock b {
  color: var(--text-main);
  font-variant-numeric: tabular-nums;
}
.film-clock button.untrim {
  color: var(--lit);
  border: 0;
  margin: -4px -6px;
  background: transparent;
  font-size: 12px;
  min-height: 26px;
}
.film-track {
  position: relative;
  flex: 1;
  height: 100%;
  user-select: none;
  touch-action: none;
  isolation: isolate;
}
.film-cells {
  display: flex;
  position: absolute;
  inset: 0;
  overflow: hidden;
  cursor: ew-resize;
  background: #0a101c;
  gap: 2px;
}
.film-cells span {
  flex: 1;
  overflow: hidden;
  background: linear-gradient(110deg, #131721, #292e38);
}
.film-cells img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.bounds {
  position: absolute;
  inset: 0;
  pointer-events: none;
  border-block: 3px solid #84b6ff;
}
.bounds::before,
.bounds::after {
  content: "";
  position: absolute;
  top: -3px;
  bottom: -3px;
  background: #07090eb8;
  width: 100vw;
}
.bounds::before {
  right: 100%;
}
.bounds::after {
  left: 100%;
}
.film-roll {
  overflow: hidden;
}
.film-track {
  clip-path: inset(-5px -20px);
}
.trim-handle {
  position: absolute;
  inset-block: 0;
  width: 18px;
  background: #84b6ff;
  display: grid;
  place-items: center;
  cursor: ew-resize;
  touch-action: none;
}
.trim-handle::after {
  content: "";
  position: absolute;
  inset: -3px -3px -3px -9px;
}
.trim-handle[data-trim="end"]::after {
  inset: -3px -9px -3px -3px;
}
.trim-handle:focus-visible,
.trim-handle:hover {
  background: #c9e4ff;
}
.trim-handle::before {
  content: "";
  width: 3px;
  height: 22px;
  border-radius: 3px;
  background: #1b3357;
}
.trim-handle[data-trim="start"] {
  transform: translateX(-100%);
  border-radius: 8px 0 0 8px;
}
.trim-handle[data-trim="end"] {
  border-radius: 0 8px 8px 0;
}
.trim-handle b {
  position: absolute;
  top: 5px;
  right: 23px;
  font: 500 11px var(--font-mono);
  color: white;
  background: #0a0e19bb;
  padding: 4px 7px;
  border-radius: 6px;
  pointer-events: none;
}
.trim-handle[data-trim="start"] b {
  right: auto;
  left: 23px;
}
.film-head {
  position: absolute;
  top: -4px;
  bottom: -4px;
  width: 2px;
  background: var(--head);
  pointer-events: none;
  box-shadow: 0 0 0 1px #10141f50;
}
@media (max-width: 740px), (max-height: 550px) {
  .film-clock {
    min-width: 0;
    font-size: 10px;
  }
  .film-hint,
  .film-clock span {
    display: none;
  }
  .film-clock button.untrim {
    font-size: 10px;
    max-width: 62px;
    white-space: normal;
  }
  .film-roll {
    margin: 2px 0 5px;
    gap: 28px;
    height: 50px;
  }
  .film-track {
    clip-path: inset(-3px -20px);
  }
  .film-cells span:nth-child(even) {
    display: none;
  }
}
@media (max-height: 450px) {
  .film-roll {
    height: 36px;
    margin: 0;
  }
  .film-clock {
    gap: 0;
  }
}
</style>
