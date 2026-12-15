<script setup lang="ts">
import { computed, ref, shallowRef, watch, nextTick } from "vue";
import {
  createViewPreview,
  tourOf,
  maxBookmarks,
  type Bookmark,
  type ViewShelf,
} from "@bluedraft/viewer/bookmarks.ts";
import { viewsFor, persistView } from "../utils/viewStorage";
import { tr } from "../i18n";
import StudioIcon from "./StudioIcon.vue";
const props = defineProps<{ shelf: ViewShelf }>();
const emit = defineEmits<{ close: []; change: [n: number] }>();
const views = shallowRef<Bookmark[]>([]);
const loading = ref(false),
  temporary = ref(false);
const deleted = shallowRef<Bookmark>();
const skip = ref(new Set<string>());
const active = computed(() => views.value.filter((v) => !skip.value.has(v.id)));
const anchor = ref<HTMLElement>();
watch(
  () => props.shelf.revision,
  async (scope) => {
    views.value = [];
    loading.value = true;
    temporary.value = false;
    deleted.value = undefined;
    skip.value.clear();
    try {
      const list = await viewsFor(scope);
      if (props.shelf.revision === scope) views.value = list;
    } catch {
      if (props.shelf.revision === scope) temporary.value = true;
    } finally {
      if (props.shelf.revision === scope) loading.value = false;
    }
  },
  { immediate: true },
);
watch(views, (list) => emit("change", list.length));
function saveRecord(view: Bookmark, erase = false) {
  persistView(view, erase).catch(() => {
    if (props.shelf.revision === view.scope) temporary.value = true;
  });
}
function select(id: string) {
  if (skip.value.has(id)) skip.value.delete(id);
  else skip.value.add(id);
}
function save() {
  if (loading.value || views.value.length >= maxBookmarks) return;
  const view = props.shelf.read();
  if (!view?.samples[0]) return;
  const at = Date.now();
  const id = at.toString(36) + crypto.getRandomValues(new Uint32Array(2)).join("");
  let i = views.value.length + 1;
  const name = () => tr("View") + " " + String(i).padStart(2, "0");
  while (views.value.some((v) => v.name === name())) i++;
  const entry = {
    id,
    at,
    scope: props.shelf.revision,
    name: name(),
    view,
    preview: createViewPreview(props.shelf.preview()),
  };
  views.value = [...views.value, entry];
  saveRecord(entry);
  nextTick(() => anchor.value?.lastElementChild?.scrollIntoView({ block: "nearest" }));
}
function rename(v: Bookmark, e: Event) {
  const el = e.target as HTMLInputElement;
  const name = el.value.trim().slice(0, 48) || v.name;
  el.value = name;
  if (name === v.name) return;
  const entry = { ...v, name };
  views.value = views.value.map((item) => (v.id === item.id ? entry : item));
  saveRecord(entry);
}
function remove(v: Bookmark) {
  deleted.value = v;
  views.value = views.value.filter((x) => x !== v);
  saveRecord(v, true);
}
function undo() {
  const v = deleted.value;
  if (!v) return;
  views.value = [...views.value, v].sort((a, b) => a.at - b.at);
  deleted.value = undefined;
  saveRecord(v);
}
function recall(v: Bookmark) {
  emit("close");
  props.shelf.restore(v.view);
}
function tour() {
  if (active.value.length < 2) return;
  const take = tourOf(
    active.value.map((v) => v.view),
    tr("Tour"),
  );
  take.samples.forEach((s, i) => {
    s.caption = active.value[i].name;
  });
  emit("close");
  props.shelf.animate(take);
}
defineExpose({ save });
</script>
<template>
  <div class="saved-panel">
    <button type="button" class="save-view" :disabled="loading || views.length >= maxBookmarks" @click="save">
      <StudioIcon name="plus" :size="17" />{{ tr("Save current view")
      }}<small>{{ views.length }}/{{ maxBookmarks }}</small>
    </button>
    <button type="button" v-if="views.length >= 2" class="make-tour" :disabled="active.length < 2" @click="tour">
      <StudioIcon name="scene" :size="17" />{{ tr("Animate views") }}<small>{{ active.length }}</small>
    </button>
    <p class="note" aria-live="polite">
      {{
        tr(
          temporary
            ? "Available in this tab only."
            : views.length < 2
              ? "Save two angles to create a tour. Views stay in this browser."
              : "Choose views for a tour. Tap a preview to return to it.",
        )
      }}
    </p>
    <button type="button" class="undo-delete" v-if="deleted && views.length < maxBookmarks" @click="undo">
      <StudioIcon name="undo" :size="14" />{{ tr("Undo delete") }}
    </button>
    <div class="saved-grid" ref="anchor">
      <div v-for="v of views" :key="v.id" class="saved-cell">
        <button type="button" class="return-view" :aria-label="tr('Go to view') + ' ' + v.name" @click="recall(v)">
          <img v-if="v.preview" :src="v.preview" alt="" />
          <StudioIcon v-else name="camera" :size="22" />
        </button>
        <input
          type="text"
          :value="v.name"
          maxlength="48"
          :aria-label="tr('Rename view')"
          @keydown.enter="($event.target as HTMLInputElement).blur()"
          @change="rename(v, $event)"
        />
        <button
          type="button"
          class="drop-view"
          @click="remove(v)"
          :aria-label="tr('Delete view') + ' ' + v.name"
          :title="tr('Delete view')"
        >
          <StudioIcon name="trash" :size="15" />
        </button>
        <label v-if="views.length > 1" class="include-view"
          ><input
            type="checkbox"
            :checked="!skip.has(v.id)"
            @change="select(v.id)"
            :aria-label="tr('Include in tour') + ' ' + v.name"
        /></label>
      </div>
    </div>
  </div>
</template>
<style scoped>
.saved-panel {
  display: grid;
  gap: 7px;
  min-width: 0;
}
.saved-panel button {
  border: 0;
  color: inherit;
  font: inherit;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 6px;
  justify-content: center;
  min-height: 36px;
  border-radius: 9px;
  background: var(--bg-elev);
  min-width: 0;
}
.saved-panel > button {
  padding: 4px 12px;
  min-height: 40px;
}
.saved-panel button:hover {
  filter: brightness(1.08);
  box-shadow: inset 0 0 0 1px #5189ed80;
}
.saved-panel .save-view {
  color: var(--cyan);
  background: var(--cyan-soft);
}
.saved-panel .make-tour {
  background: #235dfa;
  color: white;
}
.saved-panel small {
  margin-left: auto;
  font: 550 11px var(--font-mono);
}
.saved-panel button:disabled {
  opacity: 0.5;
  cursor: default;
}
.saved-panel .undo-delete {
  font-size: 12px;
}
.saved-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.saved-cell {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 30px;
  gap: 3px;
  min-width: 0;
  align-items: center;
  position: relative;
  background: var(--bg-elev);
  border-radius: 10px;
  padding: 3px;
}
.saved-panel .return-view {
  grid-column: 1/-1;
  overflow: hidden;
  padding: 0;
  width: 100%;
  aspect-ratio: 1.72;
  background: #29313e;
  color: white;
}
.return-view img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  pointer-events: none;
}
.saved-cell > input {
  background: none;
  outline-offset: 0;
  color: inherit;
  border: 0;
  border-radius: 6px;
  font: inherit;
  font-size: 12px;
  min-width: 0;
  height: 32px;
  padding: 4px 6px;
}
.saved-cell > input:hover {
  background: var(--edge);
}
.saved-cell .drop-view {
  min-height: 32px;
  background: transparent;
  color: var(--text-muted);
}
.saved-cell .drop-view:hover {
  color: #f5665a;
}
.include-view {
  position: absolute;
  display: grid;
  place-items: center;
  left: 3px;
  top: 3px;
  padding: 7px;
  cursor: pointer;
}
.include-view input {
  margin: 0;
  height: 16px;
  width: 16px;
  cursor: pointer;
  accent-color: #2360fc;
}
.note {
  font-size: 12px;
  line-height: 1.5;
  font-weight: 450;
  color: var(--text-muted);
  margin: 2px 0 4px;
}
</style>
