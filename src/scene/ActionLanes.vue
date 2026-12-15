<script setup lang="ts">
import { ref, watch, nextTick, onBeforeUnmount } from "vue";
import { workspace } from "./context";
import { tr } from "../i18n";
import { colour, label, timing, slideCue, type Cue } from "./actions";
import { timecode } from "./timeline";

const s = workspace();
const { reel, activeCue, duration, playhead, actors } = s;
const board = ref<HTMLElement>();
type Edge = "start" | "end" | "span";
let drag: { at: number; extent: number; pointer: number; edge: Edge; base: Cue } | undefined;
function focus(c: Cue) {
  activeCue.value = c.id;
  s.select(c.actor);
}
function start(e: PointerEvent, c: Cue, edge: Edge) {
  const el = e.currentTarget as HTMLElement,
    lane = el.closest(".cue-track") as HTMLElement;
  if (drag || e.button !== 0) return;
  e.preventDefault();
  focus(c);
  el.setPointerCapture(e.pointerId);
  el.focus({ preventScroll: true });
  s.beginCamera();
  drag = { base: c, at: e.clientX, edge, extent: lane.clientWidth, pointer: e.pointerId };
}
function refocus(c: Cue, edge: Edge) {
  const [a, b] = timing(c, duration.value);
  s.seek(edge === "start" ? a : edge === "end" ? b : Math.round((a + b) * 0.5));
}
function move(e: PointerEvent) {
  if (!drag || drag.pointer !== e.pointerId) return;
  const delta = Math.round(((e.clientX - drag.at) * duration.value) / drag.extent);
  const updated = slideCue(drag.base, drag.edge, delta, duration.value);
  s.cue(updated);
  refocus(updated, drag.edge);
}
function end() {
  if (!drag) return;
  drag = undefined;
  s.endCamera();
}
function key(e: KeyboardEvent, c: Cue, edge: Edge) {
  if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
  e.preventDefault();
  focus(c);
  const next = slideCue(c, edge, (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1), duration.value);
  s.cue(next, false, "cue-" + edge + c.id);
  refocus(next, edge);
}
function tint(c: Cue) {
  const [a, b] = timing(c, duration.value);
  return {
    "--c": colour[c.kind],
    "--x": (100 * a) / duration.value + "%",
    "--w": (100 * (b - a)) / duration.value + "%",
  };
}
function description(c: Cue, edge: Edge) {
  const [a, b] = timing(c, duration.value);
  return [
    actors.value.find((a) => a.id === c.actor)?.label,
    tr(label[c.kind]),
    tr(edge === "start" ? "Start" : edge === "end" ? "End" : "Move"),
    timecode(a),
    timecode(b),
  ].join(" · ");
}
function scroll() {
  nextTick(() => {
    const el = board.value?.querySelector(".chosen");
    if (el) el.scrollIntoView({ block: "nearest" });
  });
}
watch(activeCue, scroll, { immediate: true });
onBeforeUnmount(end);
</script>
<template>
  <div
    ref="board"
    class="cue-lanes"
    :style="{ '--cursor': (100 * playhead) / duration + '%' }"
    @pointerup="end"
    @pointercancel="end"
    @lostpointercapture="end"
    @keydown.stop
  >
    <div
      v-for="c of reel?.cues"
      :key="c.id"
      class="cue-row"
      :class="{ chosen: c.id === activeCue, muted: c.muted }"
    >
      <button
        class="cue-name"
        type="button"
        :title="description(c, 'span')"
        @click="
          focus(c);
          refocus(c, 'span');
        "
      >
        <i :style="{ background: colour[c.kind] }"></i
        ><span>{{ actors.find((a) => a.id === c.actor)?.label }}</span>
      </button>
      <div class="cue-track" :style="tint(c)">
        <div class="cue-bar">
          <button
            v-for="edge in ['start', 'span', 'end'] as const"
            :key="edge"
            type="button"
            :data-edge="edge"
            :aria-label="description(c, edge)"
            :title="description(c, edge)"
            @pointerdown="start($event, c, edge)"
            @pointermove="move"
            @keydown="key($event, c, edge)"
            @click="focus(c)"
          >
            <span v-if="edge === 'span'">{{ tr(label[c.kind]) }}</span>
            <i v-else></i>
          </button>
        </div>
        <i class="cue-playhead"></i>
      </div>
    </div>
  </div>
</template>
<style scoped>
.cue-lanes {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 42px;
  max-height: min(143px, 23dvh);
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-width: thin;
  padding: 3px;
  color: #f3f7ff;
}
.cue-row {
  display: grid;
  grid-template-columns: min(160px, 22%) 1fr;
  align-items: center;
  gap: 9px;
  min-height: 39px;
}
.cue-track {
  position: relative;
  height: 34px;
  background: #ffffff0a;
  box-shadow: 0 0 0 1px #00000033 inset;
  border-radius: 6px;
  background-image: linear-gradient(to right, #d3dfff15 1px, transparent 1px);
  background-size: 10%;
}
.cue-bar {
  position: absolute;
  top: 0;
  bottom: 0;
  left: min(var(--x), calc(100% - 57px));
  width: max(57px, var(--w));
  border-radius: 7px;
  background: color-mix(in srgb, var(--c) 75%, #000);
  display: flex;
  align-items: stretch;
}
.cue-track .cue-bar button {
  margin: 0;
  border-radius: 6px;
  min-width: 18px;
  height: 100%;
  touch-action: none;
  cursor: ew-resize;
  color: #fff;
  padding: 0;
}
.cue-track button:hover,
.cue-lanes .cue-name:hover {
  background: #ffffff1a;
}
.cue-track [data-edge] i {
  height: 14px;
  width: 3px;
  background: #ffffffab;
  border-radius: 3px;
}
.cue-track .cue-bar [data-edge="span"] {
  flex: 1;
  cursor: grab;
}
.cue-track .cue-bar [data-edge="span"]:active {
  cursor: grabbing;
}
.cue-lanes button span {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
}
.cue-track button span {
  text-align: center;
}
.cue-name span {
  text-align: left;
}
.cue-lanes .cue-name {
  justify-content: start;
  min-width: 0;
  overflow: hidden;
  font-size: 12px;
  color: #b7bfcd;
  padding: 0 6px;
}
.cue-name i {
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 50%;
  margin-right: 4px;
}
.cue-lanes .chosen .cue-name {
  color: white;
}
.cue-lanes .chosen .cue-bar {
  box-shadow: 0 0 0 1.5px #cceaff;
  background: color-mix(in srgb, var(--c) 90%, #000);
}
.cue-playhead {
  position: absolute;
  top: -4px;
  bottom: -4px;
  left: var(--cursor);
  width: 2px;
  background: #ffad66;
  box-shadow: 1px 0 2px #0a0a0a40;
  pointer-events: none;
}
.muted .cue-bar {
  opacity: 0.52;
}
@media (pointer: coarse) {
  .cue-row {
    min-height: 45px;
  }
  .cue-track {
    height: 40px;
  }
  .cue-track .cue-bar button {
    min-width: 19px;
  }
}
@media (max-height: 480px) {
  .cue-lanes {
    max-height: 60px;
  }
}
</style>
