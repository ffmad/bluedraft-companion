<script setup lang="ts">
import { computed, ref, shallowRef, onMounted, onBeforeUnmount, watch } from "vue";
import { tr } from "../i18n";
import { sceneMatch } from "./search";
import { humanizeLabel } from "../utils/labels";
import { formatTimeAgo } from "../utils/format";
import type { Asset } from "../utils/projectSpace";
import type { ProjectSummary, ProjectManifest } from "../types";
import Icon from "../components/StudioIcon.vue";
import ScenePreview from "../components/ScenePreview.vue";
import { listTakes, loadTake, type Take } from "./storage";
import { download, basename } from "./output";
import { linkedSource, projectSource, type Source } from "./library";
import { sameRef } from "./schema";
import { FPS } from "./timeline";
const props = defineProps<{ assets: Asset[]; group?: string; sync: number }>();
const emit = defineEmits<{ open: [source: Source, requested?: string]; workspace: [id: string] }>();
const controller = new AbortController();
const rows = shallowRef<Take[]>([]),
  linked = shallowRef<string[]>([]);
const error = ref(""),
  busy = ref(""),
  search = ref(""),
  page = ref(18);
const shelf = ref<"all" | "takes" | "linked" | "models">("all");
const takePage = ref(6);
const match = computed(() => sceneMatch(search.value));
const text = (value: string) => match.value(value);
const prettySlug = (s: string) => humanizeLabel(s.replace(/(?<=[a-z])-(?=[a-z])/g, " "));
const label = (p: ProjectSummary) => p.displayName || prettySlug(p.name);
const sceneName = (id: string) => humanizeLabel(id.replace(/^scene:/, "").replaceAll("-", "_"));
const scoped = computed(() => props.assets.filter((a) => !props.group || a.project === props.group));
const candidates = computed(() =>
  scoped.value
    .filter(
      (a) =>
        !a.experiment &&
        !a.build.archived &&
        a.build.primaryGlbUrl &&
        text(label(a.build) + " " + a.category + " " + a.build.id),
    )
    .map((a) => ({ build: a.build, subtitle: prettySlug((a.category || a.build.category || a.build.workspace || "").split("/").at(-1) || "") })),
);
const index = computed(
  () => new Map(scoped.value.flatMap((a) => [a.build, ...a.versions].map((v) => [v.id, v]))),
);
const filtered = computed(() =>
  rows.value.filter(
    (t) =>
      (!props.group || index.value.has(t.source.project)) &&
      text([t.title, t.source.project, where(t), t.aspect].join(" ")),
  ),
);
const rooms = computed(() => linked.value.filter((i) => text(sceneName(i))));
const where = (r: Take) => {
  const p = index.value.get(r.source.project);
  return p ? label(p) : sceneName(r.source.project);
};
const image = (v: ProjectSummary) => v.heroCardUrl || v.thumbnailUrl || "";
const ready = ref(false);
const shelves = computed(
  () =>
    [
      { id: "all", label: "All" },
      { id: "takes", label: "Takes", count: filtered.value.length },
      ...(!props.group && linked.value.length
        ? [{ id: "linked" as const, label: "Linked scenes", count: rooms.value.length }]
        : []),
      { id: "models", label: "Available in scenes", count: candidates.value.length },
    ] as const,
);
const showTakes = computed(() => shelf.value === "all" || shelf.value === "takes");
const showRooms = computed(() => !props.group && (shelf.value === "all" || shelf.value === "linked"));
const showModels = computed(() => shelf.value === "all" || shelf.value === "models");
const empty = computed(
  () =>
    !(showTakes.value && filtered.value.length) &&
    !(showRooms.value && rooms.value.length) &&
    !(showModels.value && candidates.value.length),
);
function resetFilters() {
  search.value = "";
  shelf.value = "all";
}
watch(() => props.group, resetFilters);
watch(shelves, (items) => {
  if (!items.some((item) => item.id === shelf.value)) shelf.value = "all";
});
async function refresh() {
  const { signal } = controller;
  try {
    rows.value = (await listTakes()).filter(t=>!t.collection);
  } catch {
    error.value = "Local takes are unavailable in this browser.";
  }
  if (!props.group && !signal.aborted) {
    try {
      const res = await fetch("/api/portable", { signal });
      if (res.ok) linked.value = (await res.json()).scenes.map((s: { id: string }) => "scene:" + s.id);
    } catch {
      /* keep local takes available while the studio reconnects */
    }
  }
  ready.value = true;
}
async function open(project: string, take?: Take) {
  if (busy.value) return;
  busy.value = take?.id || project;
  error.value = "";
  const signal = controller.signal;
  try {
    let item: Source;
    if (linked.value.includes(project)) {
      const res = await fetch("/api/portable/" + encodeURIComponent(project) + "/preview", { signal });
      if (!res.ok) throw Error("Open the linked workspace to rebuild its preview.");
      const model = (await res.json()).model;
      if (!model) throw Error("This workspace has no linked preview.");
      item = linkedSource(project, sceneName(project), model);
    } else {
      const local = index.value.get(project);
      if (!local)
        throw Error("Open the original model revision to use this take. Its scene JSON is still available.");
      const res = await fetch("/api/project/" + encodeURIComponent(local.id), { signal });
      if (!res.ok) throw Error("This model is unavailable. Check the local project.");
      const p: ProjectManifest = await res.json();
      if (p.id !== local.id) throw Error("Project mismatch.");
      item = projectSource(p, take ? p.glbs.find((x) => x.name === take.source.asset) : undefined);
    }
    if (take && !sameRef(take.source, item.ref))
      throw Error("The model has changed. Open the original revision to use this take.");
    if (!signal.aborted) emit("open", item, take?.id);
  } catch (e) {
    if (!signal.aborted) error.value = (e as Error).message;
  } finally {
    busy.value = "";
  }
}
async function backup(t: Take) {
  try {
    const { body } = await loadTake(t.id);
    download(new Blob([body], { type: "application/json" }), basename(t.title) + ".bdscene.json");
  } catch (e) {
    error.value = (e as Error).message;
  }
}
watch(
  () => [props.sync, props.group],
  () => {
    void refresh();
  },
);
watch([search, shelf, () => props.group], () => {
  takePage.value = shelf.value === "takes" ? 18 : 6;
  page.value = 18;
});
onMounted(refresh);
onBeforeUnmount(() => controller.abort());
</script>
<template>
  <div class="hub-scenes">
    <div class="sc-query">
      <label
        ><Icon name="search" :size="17" /><input
          type="search"
          v-model="search"
          :placeholder="tr('Search scenes and models')"
          :aria-label="tr('Search scenes and models')"
      /></label>
      <span><Icon name="lock" :size="15" />{{ tr("Takes stay on this device") }}</span>
    </div>
    <div class="sc-shelves" role="group" :aria-label="tr('Scenes')">
      <button
        v-for="item in shelves"
        :key="item.id"
        type="button"
        :aria-pressed="shelf === item.id"
        :data-shelf="item.id"
        @click="shelf = item.id"
      >
        {{ tr(item.label) }}<span v-if="'count' in item">{{ item.count }}</span>
      </button>
    </div>
    <div v-if="error" class="alertBox" role="alert">
      {{ tr(error)
      }}<button class="glyphBtn" :aria-label="tr('Close')" @click="error = ''"><Icon name="x" /></button>
    </div>
    <p v-if="busy" class="sc-busy" role="status">{{ tr("Opening scene…") }}</p>
    <section v-if="showTakes && filtered.length">
      <div class="sHead">
        <h2>{{ tr("Continue editing") }}</h2>
      </div>
      <div class="sc-grid library-takes">
        <article v-for="take of filtered.slice(0, takePage)" :key="take.id">
          <button
            @click="open(take.source.project, take)"
            class="sc-card"
            :data-take="take.id"
            :title="take.title"
            :disabled="!!busy"
          >
            <div class="sc-thumb scene-poster">
              <img v-if="take.poster" :src="take.poster" alt="" loading="lazy" />
              <ScenePreview v-else-if="linked.includes(take.source.project)" :entry="take.source.project" />
              <img
                v-else-if="index.get(take.source.project)?.thumbnailUrl"
                :src="index.get(take.source.project)?.thumbnailUrl || ''"
                alt=""
              />
              <Icon v-else name="scene" :size="38" style="color: #86b9ff" />
              <span class="sc-clock"
                >{{ take.aspect ? take.aspect + " · " : "" }}{{ take.shots }} {{ tr("shots") }} ·
                {{ +(take.frames / FPS).toFixed(1) }} s</span
              >
            </div>
            <div class="sc-title">
              <b>{{ take.title }}</b
              ><small>{{ where(take) }} · {{ formatTimeAgo(new Date(take.saved).toISOString()) }}</small>
            </div>
          </button>
          <button
            class="sc-save glyphBtn"
            @click="backup(take)"
            :aria-label="tr('Download scene JSON')"
            :title="tr('Download scene JSON')"
          >
            <Icon name="download" :size="16" />
          </button>
        </article>
      </div>
      <button v-if="filtered.length > takePage" class="hub-btn sc-more" @click="takePage += 18">
        {{ tr("Show more") }}
      </button>
    </section>
    <section v-if="showRooms && rooms.length">
      <div class="sHead">
        <h2>{{ tr("Linked scenes") }}</h2>
      </div>
      <div class="sc-grid sc-rooms">
        <article v-for="id of rooms" :key="id">
          <button :data-linked="id" class="sc-card" @click="open(id)" :disabled="!!busy">
            <div class="sc-thumb">
              <ScenePreview :entry="id" /><span class="sc-clock"
                ><Icon name="scene" :size="15" />{{ tr("Animate") }}</span
              >
            </div>
            <div class="sc-title">
              <b>{{ sceneName(id) }}</b
              ><small>{{ tr("Linked scene") }}</small>
            </div>
          </button>
          <button
            class="sc-save glyphBtn"
            @click="$emit('workspace', id)"
            :aria-label="tr('Open workspace')"
            :title="tr('Open workspace')"
          >
            <Icon name="edit" :size="16" />
          </button>
        </article>
      </div>
    </section>
    <section v-if="showModels && candidates.length">
      <div class="sHead">
        <h2>{{ tr("Start with a model") }}</h2>
      </div>
      <div class="sc-grid">
        <article v-for="{ build: p, subtitle } of candidates.slice(0, page)" :key="p.id">
          <button :data-project="p.id" @click="open(p.id)" :disabled="!!busy" class="sc-card" :title="label(p)">
            <div class="sc-thumb">
              <img v-if="image(p)" :src="image(p)" alt="" loading="lazy" /><Icon
                v-else
                name="cube"
                :size="40"
              />
              <span class="sc-clock" v-if="p.summary?.joints"
                ><Icon name="joint" :size="14" />{{ p.summary.joints }}</span
              >
            </div>
            <div class="sc-title">
              <b>{{ label(p) }}</b
              ><small>{{ subtitle }}</small>
            </div>
            <Icon class="sc-afford" name="scene" :size="18" />
          </button>
        </article>
      </div>
      <button v-if="candidates.length > page" class="hub-btn sc-more" @click="page += 18">
        {{ tr("Show more") }}
      </button>
    </section>
    <div class="box empty" role="status" v-if="ready && empty">
      {{ tr("No matches") }}
      <button v-if="shelf !== 'all' || search" class="hub-btn" type="button" @click="resetFilters">
        {{ tr("Show all") }}
      </button>
    </div>
  </div>
</template>
<style scoped>
.sc-shelves {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 15px;
}
.sc-shelves button {
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: var(--text-muted);
  font: 570 13px var(--font-sans);
  padding: 8px 11px;
  min-height: 35px;
  cursor: pointer;
}
.sc-shelves button:hover {
  background: var(--bg-card);
  color: var(--text-main);
}
.sc-shelves button[aria-pressed="true"] {
  background: var(--bg-panel);
  color: var(--text-main);
  border-color: var(--border-subtle);
  box-shadow: 0 1px 3px #12233b0d;
}
.sc-shelves button:focus-visible {
  outline: 2px solid var(--cyan);
}
.sc-shelves span {
  margin-left: 7px;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
  font-size: 12px;
}
@media (max-width: 610px) {
  .sc-shelves {
    gap: 2px;
    margin-top: 8px;
  }
  .sc-shelves button {
    padding: 6px 8px;
    font-size: 12px;
    min-height: 40px;
  }
  .sc-shelves span {
    display: none;
  }
}
.hub-scenes .sc-query,
.hub-scenes .sc-query label,
.hub-scenes .sc-query span {
  display: flex;
  align-items: center;
  gap: 9px;
}
.hub-scenes .sc-query {
  justify-content: space-between;
  flex-wrap: wrap;
}
.hub-scenes .sc-query span {
  font-size: 12px;
  color: var(--text-muted);
}
.hub-scenes .sc-query label {
  border: 1px solid var(--border-subtle);
  background: var(--bg-panel);
  border-radius: 11px;
  padding: 0 13px;
  width: min(380px, 100%);
}
.hub-scenes .sc-query label:focus-within {
  outline: 2px solid var(--cyan);
}
.hub-scenes .sc-query input[type="search"] {
  min-width: 0;
  width: 100%;
  height: 41px;
  font: inherit;
  padding: 0;
  background: none;
  outline: none;
  border: none;
}
.hub-scenes section {
  margin-top: 26px;
}
.hub-scenes .sc-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(228px, 100%), 1fr));
  gap: 18px;
}
.hub-scenes .sc-rooms,
.hub-scenes .library-takes {
  grid-template-columns: repeat(auto-fill, minmax(min(276px, 100%), 1fr));
}
.hub-scenes .sc-grid article {
  position: relative;
  min-width: 0;
  overflow: hidden;
  display: block;
  background: var(--bg-panel);
  border: 1px solid var(--border-subtle);
  border-radius: 16px;
  transition:
    border-color 0.18s,
    box-shadow 0.18s;
}
.hub-scenes .sc-grid article:hover,
.hub-scenes .sc-grid article:focus-within {
  border-color: var(--cyan);
  box-shadow: 0 4px 15px #17213a10;
}
.hub-scenes .sc-card {
  position: relative;
  text-align: left;
  display: block;
  border: none;
  background: transparent;
  color: var(--text-main);
  width: 100%;
  padding: 0;
  font: inherit;
  cursor: pointer;
}
.hub-scenes .sc-thumb {
  width: 100%;
  aspect-ratio: 16/9;
  display: grid;
  place-items: center;
  background: var(--bg-card);
  overflow: hidden;
  position: relative;
}
.hub-scenes .sc-thumb > img,
.hub-scenes .sc-thumb :deep(.scene-preview),
.hub-scenes .sc-thumb :deep(.scene-preview img) {
  width: 100%;
  height: 100%;
  position: absolute;
  inset: 0;
  object-fit: cover;
}
.hub-scenes .sc-thumb:deep(.scene-preview img) {
  object-fit: contain;
}
.hub-scenes .scene-poster {
  background: #11151b;
}
.hub-scenes .scene-poster > img {
  object-fit: contain;
}
.hub-scenes .sc-clock {
  position: absolute;
  bottom: 9px;
  left: 10px;
  display: flex;
  align-items: center;
  gap: 6px;
  border-radius: 7px;
  font: 580 11px/1 var(--font-sans);
  padding: 6px 8px;
  background: #0c1326ce;
  color: white;
}
.hub-scenes .sc-title {
  padding: 14px 52px 14px 15px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 68px;
}
.hub-scenes .sc-title b,
.hub-scenes .sc-title small {
  line-height: 1.3;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.hub-scenes .sc-title b {
  font: 620 14px var(--font-sans);
}
.hub-scenes .sc-title small {
  font-size: 12px;
  color: var(--text-muted);
}
.hub-scenes .sc-save {
  position: absolute;
  right: 10px;
  bottom: 14px;
}
.hub-scenes .sc-afford {
  position: absolute;
  right: 16px;
  bottom: 25px;
  color: var(--cyan);
}
.hub-scenes .sc-more {
  margin-top: 17px;
}
.hub-scenes .sc-busy,
.hub-scenes .alertBox {
  position: sticky;
  top: 12px;
  padding: 12px 18px;
  background: var(--bg-panel);
  color: var(--text-main);
  border-radius: 10px;
  z-index: 3;
}
@media (max-width: 610px) {
  .hub-scenes .sc-grid:not(.library-takes, .sc-rooms) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .hub-scenes .sc-afford {
    display: none;
  }
  .hub-scenes .sc-title {
    padding: 12px;
  }
}
</style>
