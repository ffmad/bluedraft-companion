<script setup lang="ts">
import { onBeforeUnmount, ref, watch, nextTick } from "vue";
import { tr } from "../i18n";
import Icon from "../components/StudioIcon.vue";
import { api, failure, type Scope, type Photo, type Results } from "./photos";
type Group = { build: string; title: string; count: number };
type Tile = { file: string; token?: string; preview?: string; unavailable?: boolean };
const props = defineProps<{
  context: Scope;
  disabled?: boolean;
  label?: string;
  forTeaching?: boolean;
  study?: () => { images: unknown[]; [k: string]: unknown };
}>();
const emit = defineEmits<{ pick: [photo: Photo, result?: Results] }>();
const dialog = ref<HTMLDialogElement>(),
  search = ref<HTMLInputElement>();
const shown = ref(false),
  busy = ref(false),
  error = ref("");
const groups = ref<Group[]>([]),
  selected = ref<Group>();
const tiles = ref<Tile[]>([]),
  filter = ref("");
const assetPage = ref(0),
  filePage = ref(0);
const total = ref(0),
  totalFiles = ref(0);
let timer: ReturnType<typeof setTimeout>, pending: AbortController | undefined;
function reset() {
  clearTimeout(timer);
  pending?.abort();
  pending = undefined;
  error.value = "";
  busy.value = false;
}
function close() {
  reset();
  shown.value = false;
  dialog.value?.close();
  groups.value = [];
  tiles.value = [];
  selected.value = undefined;
  filter.value = "";
  assetPage.value = 0;
  filePage.value = 0;
  total.value = 0;
  totalFiles.value = 0;
}
watch(() => props.context, close);
onBeforeUnmount(reset);
async function read<T>(
  body: Record<string, unknown>,
  accept: (r: T) => void,
  endpoint: "recognize" | "photo-library" = "photo-library",
) {
  reset();
  const controller = new AbortController();
  pending = controller;
  busy.value = true;
  try {
    const result = await api<T>(endpoint, { ...props.context, ...body }, controller.signal);
    if (!controller.signal.aborted) accept(result);
  } catch (e) {
    if (!controller.signal.aborted) error.value = failure(e);
  } finally {
    if (!controller.signal.aborted) busy.value = false;
  }
}
let slowList = false;
function browse(page = 0) {
  const sent = performance.now();
  selected.value = undefined;
  tiles.value = [];
  groups.value = [];
  total.value = 0;
  assetPage.value = page;
  void read<{ items: Group[]; total: number }>(
    { action: "list", filter: filter.value, offset: page * 30 },
    (data) => {
      // A loopback tunnel can have the latency of a remote connection.
      slowList = performance.now() - sent > 45;
      groups.value = data.items;
      total.value = data.total;
    },
  );
}
function lookup() {
  reset();
  selected.value = undefined;
  tiles.value = [];
  groups.value = [];
  total.value = 0;
  busy.value = true;
  timer = setTimeout(() => browse(), 130);
}
function start() {
  if (props.disabled) return;
  shown.value = true;
  dialog.value?.showModal();
  nextTick(() => search.value?.focus());
  browse();
}
function preview(group: Group, page = 0) {
  selected.value = group;
  tiles.value = [];
  filePage.value = page;
  totalFiles.value = 0;
  void read<{ items: Tile[]; total: number }>(
    { action: "preview", build: group.build, offset: page * 8 },
    (data) => {
      tiles.value = data.items;
      totalFiles.value = data.total;
    },
  );
}
function back() {
  reset();
  selected.value = undefined;
  tiles.value = [];
  nextTick(() => search.value?.focus());
}
function choose(tile: Tile) {
  if (!selected.value || tile.unavailable || !tile.token || busy.value) return;
  if (props.study) {
    const request = props.study();
    if (slowList) request.thumbnails = true;
    request.images.push({ libraryRef: { build: selected.value.build, file: tile.file, token: tile.token } });
    void read<Results>(
      request,
      (r) => {
        if (!r.picked) throw Error("The library changed. Choose the photo again.");
        const { picked, ...study } = r;
        close();
        emit("pick", picked, study);
      },
      "recognize",
    );
    return;
  }
  void read<Photo>(
    { action: "choose", build: selected.value.build, file: tile.file, token: tile.token },
    (photo) => {
      close();
      emit("pick", photo);
    },
  );
}
</script>
<template>
  <button
    type="button"
    class="btn pd-reference-btn"
    :disabled="disabled"
    :aria-label="label || tr('Choose from library')"
    aria-haspopup="dialog"
    @click="start"
  >
    <Icon name="folder" :size="16" />{{ tr("Library") }}
  </button>
  <dialog
    ref="dialog"
    class="pd-choose"
    :aria-label="tr('Choose from library')"
    @cancel.prevent.stop="close"
    @keydown.esc.stop
    @click.self="close"
  >
    <div v-if="shown" class="pc-container" :class="{ browsing: !!selected }">
      <header>
        <div>
          <span class="pd-kicker"
            >{{ tr(context.spaceProject ? "Project and pins" : "Workspace") }} · {{ context.scope }}</span
          >
          <h3>{{ tr("Choose a reference") }}</h3>
        </div>
        <button type="button" :aria-label="tr('Close library')" class="icon-action" @click="close">
          <Icon name="x" />
        </button>
      </header>
      <div class="pc-main">
        <div class="pc-list">
          <input
            type="search"
            ref="search"
            class="text-input"
            :aria-label="tr('Search reference library')"
            :placeholder="tr('Search assets or photos')"
            v-model="filter"
            @input="lookup"
            @keydown.enter.prevent="browse()"
          />
          <div class="pc-rows">
            <button
              v-for="item in groups"
              :key="item.build"
              type="button"
              :aria-pressed="item.build === selected?.build"
              @click="preview(item)"
            >
              <Icon name="image" :size="17" /><span
                >{{ item.title }}<small v-if="item.build !== item.title">{{ item.build }}</small></span
              ><b>{{ item.count }}</b>
            </button>
            <p v-if="!busy && !groups.length && !error">
              {{ tr(filter ? "No matching assets." : "No other reference photos in this scope.") }}
            </p>
          </div>
          <div class="pc-nav" v-if="total > 30 || assetPage">
            <button type="button" class="btn" @click="browse(assetPage - 1)" :disabled="!assetPage">
              {{ tr("Previous") }}
            </button>
            <small>{{ assetPage + 1 }} / {{ Math.ceil(total / 30) }}</small>
            <button
              type="button"
              class="btn"
              @click="browse(assetPage + 1)"
              :disabled="(assetPage + 1) * 30 >= total"
            >
              {{ tr("Next") }}
            </button>
          </div>
        </div>
        <div class="pc-views">
          <div v-if="selected" class="pc-current">
            <button type="button" class="pd-link" @click="back">{{ tr("Assets") }}</button
            ><Icon name="chevron-right" :size="15" /><strong>{{ selected.title }}</strong>
          </div>
          <div v-if="tiles.length" class="pc-grid">
            <button
              v-for="tile in tiles"
              :key="tile.file"
              type="button"
              :disabled="busy || !!tile.unavailable"
              :title="tile.file"
              @click="choose(tile)"
            >
              <img v-if="tile.preview" :src="tile.preview" alt="" />
              <span v-else>{{ tr("Unavailable") }}</span>
              <small>{{ tile.file }}</small>
            </button>
          </div>
          <div class="pc-prompt" v-else-if="!busy && !error && !selected">
            <Icon name="image" :size="33" />
            <p>{{ tr("Select an asset to see its photos.") }}</p>
            <small>{{ tr("Only the selected photo is added to your study.") }}</small>
          </div>
          <div class="pc-nav" v-if="selected && (totalFiles > 8 || filePage)">
            <button
              type="button"
              class="btn"
              @click="preview(selected, filePage - 1)"
              :disabled="!filePage || busy"
            >
              {{ tr("Previous") }}
            </button>
            <small>{{ filePage + 1 }} / {{ Math.ceil(totalFiles / 8) }}</small>
            <button
              type="button"
              class="btn"
              @click="preview(selected, filePage + 1)"
              :disabled="(filePage + 1) * 8 >= totalFiles || busy"
            >
              {{ tr("Next") }}
            </button>
          </div>
        </div>
      </div>
      <footer>
        <p v-if="error" role="alert" class="pd-error">
          {{ error }}
          <button
            class="btn"
            type="button"
            @click="selected ? preview(selected, filePage) : browse(assetPage)"
          >
            {{ tr("Retry") }}
          </button>
        </p>
        <small v-else-if="busy" role="status">{{ tr("Loading references…") }}</small>
        <small v-else>{{
          tr(
            forTeaching
              ? "Saving a pattern keeps its examples in this scope even if the source later moves."
              : "Use photos of one subject. Check their angle after choosing.",
          )
        }}</small>
      </footer>
    </div>
  </dialog>
</template>
<style scoped>
.pd-choose {
  width: min(880px, calc(100vw - 32px));
  max-height: min(730px, calc(100dvh - 40px));
  margin: auto;
  padding: 0;
  background: var(--bg-root);
  color: var(--text-main);
  border: 1px solid var(--border-subtle);
  border-radius: 18px;
  box-shadow: 0 24px 80px #0003;
  overflow: auto;
  container-type: inline-size;
}
.pd-choose:not([open]) {
  display: none;
}
.pd-choose::backdrop {
  background: #06101a9e;
}
.pc-container {
  display: grid;
  grid-template-rows: auto minmax(180px, 1fr) auto;
  max-height: min(720px, calc(100dvh - 50px));
  grid-template-columns: minmax(0, 1fr);
}
.pc-container header,
.pc-current,
.pc-nav,
.pc-rows button {
  display: flex;
  gap: 8px;
  align-items: center;
}
.pc-container header,
.pc-nav {
  justify-content: space-between;
}
.pc-container header,
.pc-container footer {
  padding: 16px 20px;
}
.pc-container header {
  border-bottom: 1px solid var(--border-subtle);
}
.pc-container footer {
  border-top: 1px solid var(--border-subtle);
}
.pc-container h3 {
  margin-top: 3px;
}
.pc-main {
  display: grid;
  grid-template-columns: minmax(240px, 36%) 1fr;
  min-height: 0;
  height: min(60vh, 520px);
}
.pc-list,
.pc-views {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  min-height: 0;
  padding: 16px;
}
.pc-list {
  border-right: 1px solid var(--border-subtle);
}
.pc-list .text-input {
  width: 100%;
  min-height: 38px;
  font: inherit;
  font-size: 14px;
}
.pc-rows,
.pc-grid {
  flex: 1;
  overflow: auto;
  min-height: 0;
  overscroll-behavior: contain;
}
.pc-rows button,
.pc-grid button {
  font: inherit;
  color: inherit;
  font-size: 14px;
  text-align: left;
  margin: 0;
  background: none;
  cursor: pointer;
  border-radius: 10px;
  border: 1px solid transparent;
  padding: 10px;
  min-width: 0;
  width: 100%;
}
.pc-rows button span {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.pc-rows button small,
.pc-grid button small {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pc-rows button b {
  color: var(--text-muted);
  font-size: 12px;
}
.pc-rows button:hover,
.pc-grid button:hover {
  background: var(--bg-elev);
  border-color: var(--border-subtle);
}
.pc-rows button[aria-pressed="true"] {
  border-color: var(--cyan);
  color: var(--cyan);
}
.pc-current strong {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 14px;
}
.pc-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 139px), 1fr));
  align-content: start;
  gap: 10px;
}
.pc-grid button {
  background: var(--bg-elev);
  border-color: var(--border-subtle);
  padding: 7px;
}
.pc-grid img {
  display: block;
  aspect-ratio: 1.2;
  object-fit: contain;
  width: 100%;
  border-radius: 7px;
  margin: 0 0 5px;
  background: var(--bg-root);
}
.pc-prompt {
  align-self: center;
  text-align: center;
  margin: auto 0;
  max-width: 270px;
}
.pc-prompt svg {
  color: var(--cyan);
}
.pc-prompt p {
  margin: 10px 0;
}
@container (max-width:640px) {
  .pc-main {
    display: block;
    height: min(60dvh, 515px);
  }
  .pc-views,
  .pc-list {
    box-sizing: border-box;
    height: 100%;
    border: 0;
    padding: 12px;
  }
  .browsing .pc-list,
  .pc-container:not(.browsing) .pc-views {
    display: none;
  }
  .pc-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .pc-container header,
  .pc-container footer {
    padding: 12px;
  }
}
</style>
