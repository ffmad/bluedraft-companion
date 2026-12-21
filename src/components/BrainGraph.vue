<template>
  <div class="graph-body">
    <div class="graph-main">
      <div class="graph-tools">
        <label class="find"
          ><StudioIcon name="search" :size="17" />
          <input
            type="search"
            v-model="query"
            :placeholder="tr('Search')"
            :aria-label="tr('Search')"
            @keydown.enter="firstMatch"
        /></label>
        <button
          class="icon-action"
          :class="{ chosen: near }"
          :aria-pressed="near"
          :title="tr('Related')"
          :disabled="!focus"
          @click="near = !near"
        >
          <StudioIcon name="graph" />
        </button>
        <button class="icon-action" :title="tr('Zoom out')" @click="changeZoom(-0.2)">
          <StudioIcon name="zoom-out" />
        </button>
        <button
          class="icon-action"
          :title="tr('Fit to view')"
          @click="
            zoom = 0;
            nextTick(center);
          "
        >
          <StudioIcon name="focus" />
        </button>
        <button class="icon-action" :title="tr('Zoom in')" @click="changeZoom(0.2)">
          <StudioIcon name="zoom-in" />
        </button>
      </div>
      <div
        ref="box"
        class="graph-map"
        @pointerdown="grab"
        @pointermove="move"
        @pointerup="release"
        @pointercancel="release"
        :class="{ dragging: drag }"
      >
        <div
          v-if="graph.nodes.length"
          class="graph-paper"
          :style="{ width: graph.width * scale + 'px', height: graph.height * scale + 'px' }"
        >
          <svg width="100%" height="100%" :viewBox="'0 0 ' + graph.width + ' ' + graph.height" aria-hidden="true">
            <path
              v-for="(e, i) in graph.edges"
              :key="i"
              :class="{ lit: focus?.id === e.from.id || focus?.id === e.to.id }"
              :d="path(e.from, e.to)"
            >
              <title>{{ e.rel }}</title>
            </path>
          </svg>
          <button
            v-for="node in graph.nodes"
            :key="node.id"
            :class="[
              'graph-dot',
              node.page?.type || 'unresolved',
              { selected: node.id === focus?.id, faded: !match(node), linked: focus?.links.has(node.id) },
            ]"
            :aria-pressed="node.id === focus?.id"
            :aria-label="node.title"
            :title="node.title"
            :style="{
              left: (100 * node.x) / graph.width + '%',
              top: (100 * node.y) / graph.height + '%',
              width: Math.min(136, 152 * scale) + 'px',
            }"
            @click="select(node.id)"
            @dblclick="node.page && emit('read', node.id)"
          >
            <span><StudioIcon :name="symbol(node)" :size="16" /></span>
            <b v-if="scale >= 0.48 || node.id === focus?.id">{{ graphLabel(node.title) }}</b>
          </button>
        </div>
        <p v-else>{{ tr("No matching notes") }}</p>
      </div>
      <div class="graph-key">
        <span>{{ graph.nodes.length }} {{ tr("Nodes") }}</span
        >·<span>{{ graph.edges.length }} {{ tr("Links") }}</span
        ><span v-if="query && !graph.nodes.some(match)">{{ tr("No matching notes") }}</span
        ><span>{{ Math.round(scale * 100) }}%</span>
      </div>
    </div>
    <aside v-if="focus" class="graph-reader">
      <small>{{ focus.page ? tr(focus.page.type) + " · " + focus.page.scope : tr("Unresolved link") }}</small>
      <h2>{{ focus.title }}</h2>
      <template v-if="focus.page">
        <p>{{ excerpt(focus.page.compiledTruth, 210).replaceAll("->", "→") }}</p>
        <button class="btn primary" @click="emit('read', focus.id)">
          <StudioIcon name="arrow-right" :size="16" />{{ tr("Full note") }}
        </button>
      </template>
      <h3>{{ tr("Related") }} · {{ links.length }}</h3>
      <p v-if="!links.length">{{ tr("No linked notes") }}</p>
      <div v-for="{ node, relation } in links" :key="node.id + relation" class="edge-row">
        <button @click="select(node.id)">
          <small>{{ relation }}</small
          >{{ node.title }}
        </button>
        <button v-if="node.page" class="icon-action" :title="tr('Open')" @click="emit('read', node.id)">
          <StudioIcon name="arrow-right" :size="17" />
        </button>
      </div>
    </aside>
  </div>
</template>
<script setup lang="ts">
import { computed, ref, watch, nextTick, onMounted, onBeforeUnmount } from "vue";
import { tr } from "../i18n";
import { noteGraph, graphLabel, type Vertex } from "../utils/noteGraph";
import { excerpt } from "../utils/review";
import type { BrainPage } from "../types";
import StudioIcon from "./StudioIcon.vue";
const props = defineProps<{ pages: BrainPage[]; initial?: string }>();
const emit = defineEmits<{ read: [id: string] }>();
const selected = ref(props.initial),
  near = ref(false),
  query = ref(""),
  zoom = ref(0),
  box = ref<HTMLElement>();
const width = ref(0),
  height = ref(0);
const all = computed(() => noteGraph(props.pages));
const focus = computed(() => all.value.nodes.find((n) => n.id === selected.value) || all.value.nodes[0]);
const graph = computed(() => (near.value ? noteGraph(props.pages, focus.value?.id) : all.value));
const links = computed(() =>
  all.value.edges.flatMap((e) =>
    e.from.id === focus.value?.id
      ? [{ node: e.to, relation: "→ " + e.rel }]
      : e.to.id === focus.value?.id
        ? [{ node: e.from, relation: "← " + e.rel }]
        : [],
  ),
);
const scale = computed(
  () =>
    zoom.value ||
    Math.max(0.46, Math.min(1.2, (width.value - 28) / graph.value.width, (height.value - 24) / graph.value.height)),
);
function path(a: Vertex, b: Vertex) {
  const mid = (a.x + b.x) / 2;
  return (
    "M" +
    a.x +
    " " +
    a.y +
    " Q" +
    (mid + (Math.abs(a.y - b.y) > 120 ? 54 : 0)) +
    " " +
    ((a.y + b.y) / 2 - 30) +
    " " +
    b.x +
    " " +
    b.y
  );
}
function match(n: Vertex) {
  return [n.title, n.id, ...(n.page?.tags || [])]
    .join(" ")
    .toLocaleLowerCase()
    .includes(query.value.trim().toLocaleLowerCase());
}
function symbol(n: Vertex) {
  return (
    (
      {
        project: "cube",
        workspace: "folder",
        lesson: "check-circle",
        pattern: "layers",
        question: "search",
        preference: "star",
      } as Record<string, string>
    )[n.page?.type || ""] || "link"
  );
}
function center() {
  const node = graph.value.nodes.find((n) => n.id === focus.value?.id),
    el = box.value;
  if (el && node) {
    el.scrollLeft = node.x * scale.value - el.clientWidth / 2;
    el.scrollTop = node.y * scale.value - el.clientHeight / 2;
  }
}
function select(id: string) {
  selected.value = id;
  if (!near.value && scale.value < 0.59) zoom.value = 1;
  nextTick(center);
}
function firstMatch() {
  const n = all.value.nodes.find(match);
  if (n) {
    near.value = false;
    select(n.id);
  }
}
function changeZoom(by: number) {
  zoom.value = Math.min(2.5, Math.max(0.44, scale.value + by));
  nextTick(center);
}
watch(near, () => {
  zoom.value = 0;
  nextTick(center);
});
const drag = ref<{ x: number; y: number } | null>(null);
function grab(e: PointerEvent) {
  const el = box.value;
  if (!el || e.pointerType === "touch" || e.button !== 0 || (e.target as Element).closest("button")) return;
  el.setPointerCapture(e.pointerId);
  drag.value = { x: el.scrollLeft + e.clientX, y: el.scrollTop + e.clientY };
}
function move(e: PointerEvent) {
  if (drag.value && box.value) {
    box.value.scrollLeft = drag.value.x - e.clientX;
    box.value.scrollTop = drag.value.y - e.clientY;
  }
}
function release() {
  drag.value = null;
}
let observer: ResizeObserver | undefined;
onMounted(() => {
  if (!box.value) return;
  observer = new ResizeObserver(([entry]) => {
    width.value = entry.contentRect.width;
    height.value = entry.contentRect.height;
  });
  observer.observe(box.value);
});
onBeforeUnmount(() => observer?.disconnect());
</script>
<style scoped>
.graph-body,
.graph-main,
.graph-tools,
.edge-row,
.graph-key {
  display: flex;
  min-width: 0;
  min-height: 0;
}
.graph-body,
.graph-main {
  flex: 1;
}
.graph-main {
  flex-direction: column;
}
.graph-tools,
.graph-key {
  align-items: center;
  padding: 12px 16px;
  gap: 6px;
  flex-shrink: 0;
}
.graph-tools .find {
  flex: 1;
  min-width: 0;
}
.graph-tools .icon-action {
  flex: none;
}
.graph-key {
  color: var(--text-muted);
  font: 12px var(--font-mono);
}
.graph-key span:last-child {
  margin-left: auto;
}
.graph-map {
  position: relative;
  flex: 1;
  overflow: auto;
  display: grid;
  place-items: safe center;
  cursor: grab;
  overscroll-behavior: contain;
  background-color: var(--bg-root);
  background-image: radial-gradient(var(--border-strong) 0.8px, transparent 0.9px);
  background-size: 19px 19px;
  user-select: none;
}
.graph-map.dragging {
  cursor: grabbing;
}
.graph-paper {
  position: relative;
}
.graph-paper > svg {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
path {
  stroke: var(--text-dim);
  fill: none;
  stroke-opacity: 0.14;
  stroke-width: 1.1;
}
path.lit {
  stroke: var(--cyan);
  stroke-opacity: 0.92;
  stroke-width: 2.4;
}
.graph-dot {
  --tone: var(--cyan);
  position: absolute;
  z-index: 2;
  display: flex;
  align-items: center;
  flex-direction: column;
  gap: 4px;
  transform: translate(-50%, -50%);
  border: 0;
  background: none;
  min-height: 38px;
  padding: 0;
  justify-content: center;
  color: var(--text-main);
}
.lesson {
  --tone: var(--green);
}
.preference {
  --tone: var(--amber);
}
.pattern {
  --tone: var(--violet);
}
.unresolved {
  --tone: var(--text-dim);
}
.graph-dot span {
  display: grid;
  place-items: center;
  height: 29px;
  width: 29px;
  border-radius: 50%;
  box-shadow: 0 1px 5px #0002;
  color: var(--tone);
  border: 1px solid var(--tone);
  background: var(--bg-panel);
}
.graph-dot b {
  font-weight: 530;
  font-size: 12px;
  background: color-mix(in srgb, var(--bg-root) 94%, transparent);
  border-radius: 5px;
  box-shadow: 0 0 0 2px var(--bg-root);
  max-width: 100%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  padding: 1px 6px;
}
.graph-dot.selected,
.graph-dot:hover,
.graph-dot:focus-visible {
  z-index: 3;
  color: var(--cyan);
}
.selected span,
.graph-dot:hover span {
  background: var(--tone);
  color: var(--bg-root);
  box-shadow: 0 0 0 6px color-mix(in srgb, var(--tone) 19%, transparent);
}
.linked span {
  border-width: 2px;
}
.faded {
  opacity: 0.32;
}
.graph-reader {
  padding: 22px;
  overflow: auto;
  flex: 0 0 clamp(282px, 26%, 420px);
  border-left: 1px solid var(--border-subtle);
  overflow-wrap: anywhere;
}
.graph-reader h2 {
  font-size: 21px;
  margin: 8px 0;
  letter-spacing: -0.03em;
}
.graph-reader h3 {
  font-size: 15px;
  margin: 22px 0 6px;
}
.graph-reader p {
  font-size: 15px;
  line-height: 1.5;
  color: var(--text-muted);
}
.graph-reader small {
  display: block;
  color: var(--cyan);
  font: 12px var(--font-mono);
  margin-bottom: 5px;
}
.edge-row {
  border-top: 1px solid var(--border-subtle);
  gap: 8px;
  align-items: center;
}
.edge-row button:first-child {
  padding: 13px 0;
  background: transparent;
  border: 0;
  color: var(--text-main);
  font-size: 14px;
  flex: 1;
  text-align: left;
  overflow-wrap: anywhere;
}
@container brain (max-width:800px) {
  .graph-body {
    flex-direction: column;
  }
  .graph-reader {
    border-left: none;
    border-top: 1px solid var(--border-subtle);
    flex-basis: 38%;
    padding: 13px 16px;
  }
  .graph-tools,
  .graph-key {
    gap: 3px;
    padding: 6px;
  }
  .graph-tools .icon-action {
    min-width: 35px;
  }
  .graph-reader h2 {
    font-size: 17px;
  }
}
</style>
