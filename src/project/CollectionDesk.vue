<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import type { ProjectManifest, ProjectSummary } from "../types";
import { galleryCover, vModelCover } from "../utils/gallery";
import { version, nextBuildStep, type Asset, type SpaceProject } from "../utils/projectSpace";
import { primaryBuildAsset } from "../utils/creation";
import { itemName, sections, styleChoices, selectedFile, type Choice } from "./collection";
import { projectSource, assertSameSource, type Source } from "../scene/library";
import { uid, type Reel } from "../scene/timeline";
import { listTakes, loadTake, storeTake, forgetTake, type Take } from "../scene/storage";
import { readReel } from "../scene/schema";
import Icon from "../components/StudioIcon.vue";
import CollectionStage from "./CollectionStage.vue";

const props = defineProps<{ group: SpaceProject; saved: boolean; sync: number }>();
const emit = defineEmits<{
  open: [id: string, file?: string];
  activity: [id: string];
  manage: [key: string];
  create: [category: string];
  navigate: [tab: string];
  animate: [src: Source, take: string];
}>();
const params = () => new URLSearchParams(location.search);
const nameOf = (b: ProjectSummary) => itemName(b, props.group.name);
const groups = computed(() => sections(props.group));
const library = computed(() => props.group.assets.flatMap((a) => a.versions));
function find(id: string) {
  return props.group.assets.find((a) => a.build.id === id || a.versions.some((p) => p.id === id));
}
const selected = ref(params().get("model") || ""),
  path = ref(params().get("category") ?? find(selected.value)?.category ?? ""),
  query = ref("");
const asset = computed(() => find(selected.value) ?? groups.value[0]?.items[0]);
const current = computed(() => asset.value?.versions.find((p) => p.id === selected.value) ?? asset.value?.build);
const folder = computed(() => groups.value.find((s) => s.path === path.value));
const labelOf = (a: Asset) => groups.value.find((g) => g.path === a.category)?.label || a.category;
const visible = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return folder.value?.items ?? groups.value.flatMap((g) => g.items);
  return groups.value.flatMap((g) =>
    g.items.filter((a) =>
      [nameOf(a.build), a.category, g.label, ...a.versions.map((p) => p.name)].join(" ").toLowerCase().includes(q),
    ),
  );
});
const limit = ref(36);
watch([query, path], () => {
  limit.value = 36;
});
const gallery = ref<HTMLElement>(),
  inspector = ref<HTMLElement>();
function switchGroup(next: string) {
  query.value = "";
  path.value = next;
  if (!visible.value.includes(asset.value!)) choose(visible.value[0]?.build.id || "", false);
  else reflect();
}
function choose(id: string, scroll = true) {
  selected.value = id;
  if (query.value) path.value = find(id)?.category || "";
  if (scroll && matchMedia("(max-width: 850px)").matches)
    nextTick(() => inspector.value?.scrollIntoView({ block: "start" }));
}
const fileName = ref(params().get("style") || "");
const details = shallowRef<ProjectManifest>(),
  choices = shallowRef<Choice[]>([]),
  loading = ref(false),
  error = ref("");
const activeChoice = computed(() => choices.value.find((c) => c.file.name === fileName.value));
const source = computed(() => {
  const p = details.value;
  if (!p) return;
  const g = activeChoice.value?.file ?? primaryBuildAsset(p);
  return g ? projectSource(p, g) : undefined;
});
function reflect() {
  if (props.saved || !current.value) return;
  const url = new URL(location.href);
  if (url.searchParams.get("space") !== props.group.id) return;
  url.searchParams.set("model", current.value.id);
  if (!path.value) url.searchParams.set("category", "");
  else url.searchParams.delete("category");
  if (choices.value.length > 1 && fileName.value) url.searchParams.set("style", fileName.value);
  else url.searchParams.delete("style");
  history.replaceState(history.state, "", url);
}
function style(c: Choice) {
  fileName.value = c.file.name;
  reflect();
}
async function manifest(id: string, signal?: AbortSignal): Promise<ProjectManifest> {
  const r = await fetch("/api/project/" + encodeURIComponent(id), { signal, redirect: "error" });
  if (!r.ok) throw Error("Could not open this model. Refresh the project to try again.");
  const p: ProjectManifest = await r.json();
  if (p.id !== id) throw Error("The model changed during loading.");
  return p;
}

const preview = ref<InstanceType<typeof CollectionStage>>();
const posterCache = ref<Record<string, string>>({});
function thumbnail(p: ProjectSummary) {
  const url = galleryCover(p);
  return /\.svg($|\?)/i.test(url) ? posterCache.value[p.id] || "" : url;
}
function capture() {
  const p = current.value;
  if (!p || thumbnail(p)) return;
  try {
    posterCache.value[p.id] = preview.value!.save(nameOf(p)).poster;
  } catch {
    /* optional thumbnail */
  }
}
watch(
  () => [current.value?.id, current.value?.primaryGlbMtimeMs, current.value?.primaryGlbUrl, props.saved].join("|"),
  async (_, prev, onCleanup) => {
    if (props.saved) return;
    const p = current.value;
    const requested = prev && params().get("model") !== p?.id ? "" : params().get("style") || "";
    details.value = undefined;
    choices.value = [];
    fileName.value = "";
    loading.value = false;
    error.value = "";
    if (!p) return;
    reflect();
    if (!p.primaryGlbUrl) return;
    const abort = new AbortController();
    onCleanup(() => abort.abort());
    const signal = abort.signal;
    loading.value = true;
    try {
      const m = await manifest(p.id, signal);
      if (signal.aborted) return;
      const files = styleChoices(m.glbs);
      const g = selectedFile(m.glbs, new URLSearchParams({ style: requested }).toString());
      fileName.value = files.find((c) => c.file === g)?.file.name ?? files[0]?.file.name ?? "";
      choices.value = files;
      details.value = m;
      loading.value = false;
      reflect();
      if (files.length > 1) {
        // Optional palette data only. A style must always have a matching build.
        const colors = await fetch("/api/file/" + encodeURIComponent(p.id) + "/looks.json", {
          signal,
          redirect: "error",
        })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null);
        if (signal.aborted) return;
        choices.value = styleChoices(m.glbs, colors);
      }
    } catch (e) {
      if (!signal.aborted) error.value = String(e);
    } finally {
      if (!signal.aborted) loading.value = false;
    }
  },
  { immediate: true },
);
const savedScenes = shallowRef<Take[]>([]),
  saveError = ref(""),
  removing = ref("");
const related = computed(() =>
  savedScenes.value.filter((t) => (t.members || [t.source]).some((m) => m.project === current.value?.id)),
);
const filteredScenes = computed(() => {
  const term = query.value.trim().toLowerCase();
  return savedScenes.value.filter(
    (t) =>
      !term ||
      [
        t.title,
        ...(t.members || [t.source]).map((m) => {
          const a = find(m.project);
          return a ? nameOf(a.build) : "";
        }),
      ]
        .join(" ")
        .toLowerCase()
        .includes(term),
  );
});
async function deleteScene(t: Take) {
  if (removing.value !== t.id) {
    removing.value = t.id;
    return;
  }
  try {
    await forgetTake(t);
    removing.value = "";
    await refresh();
  } catch (e) {
    saveError.value = String(e);
  }
}
watch(
  () => props.saved,
  () => {
    query.value = "";
    removing.value = "";
  },
);
async function refresh() {
  try {
    savedScenes.value = (await listTakes()).filter((t) => t.collection === props.group.id);
  } catch {
    saveError.value = "Scene storage is unavailable in this browser.";
  }
}
watch(() => [props.saved, props.sync], refresh, { immediate: true });
function back() {
  if (props.saved) return;
  selected.value = params().get("model") || "";
  path.value = params().get("category") ?? find(selected.value)?.category ?? "";
  fileName.value = params().get("style") || "";
}
onMounted(() => window.addEventListener("popstate", back));
onBeforeUnmount(() => window.removeEventListener("popstate", back));
const dialog = ref<HTMLDialogElement>(),
  studio = ref<InstanceType<typeof CollectionStage>>();
const base = shallowRef<Source>(),
  initial = shallowRef<Reel>(),
  savedEntry = shallowRef<Take>();
const studioTitle = ref(""),
  ready = ref(false),
  busy = ref(false),
  message = ref(""),
  changed = ref(false),
  confirmClose = ref(false);
const adding = shallowRef<{ p: ProjectManifest; asset: Asset; choices: Choice[] }>(),
  addVersion = ref("");
const category = ref(""),
  partQuery = ref(""),
  availableParts = computed(() => groups.value.find((s) => s.path === category.value)?.items || []),
  pickList = computed(() => {
    const q = partQuery.value.trim().toLowerCase();
    return q ? availableParts.value.filter((a) => nameOf(a.build).toLowerCase().includes(q)) : availableParts.value;
  });
const openedPreview = ref(false);
const typeOfPiece = (path: string) =>
  /\b(keychains?|keyrings?|charms?|pendants?)\b/i.test(path)
    ? "hang"
    : /\b(pins?|patch(es)?|badges?|stickers?)\b/i.test(path)
      ? "place"
      : "beside";
const arrangementTip = computed(() => {
  if (studio.value?.isBag()) {
    const action = typeOfPiece(category.value);
    if (action === "hang") return "Tap to hang a charm. Choose Put inside or drag it to the open bag.";
    if (action === "place") return "Tap the fabric to pin it, or choose Put inside to carry it loose.";
  }
  return "Saved scenes stay in this browser. Your original models stay unchanged.";
});
const startingSurfaces = shallowRef<Take["surfaces"]>();
async function begin(src: Source, doc?: Reel, take?: Take) {
  startingSurfaces.value = take?.surfaces ?? (!doc ? preview.value?.placements() : undefined);
  partQuery.value = "";
  openedPreview.value = !doc && !!preview.value?.opening();
  base.value = src;
  initial.value = doc;
  savedEntry.value = take;
  const b = find(src.ref.project)!;
  studioTitle.value =
    doc?.title ?? [nameOf(current.value ?? b.build), activeChoice.value?.name].filter(Boolean).join(" · ");
  category.value = (
    (!doc &&
      preview.value?.isBag() &&
      groups.value.find((s) => typeOfPiece(s.path) === "hang" && s.items.some((a) => a.build.primaryGlbUrl))) ||
    groups.value.find((s) => s.path !== b.category && s.items.some((a) => a.build.primaryGlbUrl)) ||
    groups.value[0]
  ).path;
  ready.value = false;
  changed.value = false;
  message.value = "";
  adding.value = undefined;
  confirmClose.value = false;
  await nextTick();
  dialog.value?.showModal();
}
function dismiss(force = false) {
  if (busy.value) return;
  if (!force && changed.value) {
    confirmClose.value = true;
    return;
  }
  dialog.value?.close();
  base.value = undefined;
}
async function resume(t: Take) {
  saveError.value = "";
  try {
    const { body, take } = await loadTake(t.id);
    const doc = readReel(body);
    const ref = doc.sources[0];
    if (!library.value.some((p) => p.id === ref.project)) throw Error("The main model is no longer in this project.");
    const p = await manifest(ref.project);
    const src = projectSource(
      p,
      p.glbs.find((g) => g.name === ref.asset),
    );
    assertSameSource(ref, src.ref);
    await begin(src, doc, take);
  } catch (e) {
    saveError.value = String(e);
  }
}
watch(category, () => {
  partQuery.value = "";
  adding.value = undefined;
});
async function add(a: Asset, choice?: Choice, versionId?: string) {
  if (!studio.value || busy.value) return;
  busy.value = true;
  message.value = "";
  try {
    const p = choice ? adding.value!.p : await manifest(versionId || a.build.id);
    if (category.value !== (a.category || "Unfiled")) return;
    const options = styleChoices(p.glbs);
    if (!choice && (options.length > 1 || a.versions.length > 1)) {
      const primary = primaryBuildAsset(p);
      if (!options.length && primary) options.push({ file: primary, name: "Add this version" });
      adding.value = { p, asset: a, choices: options };
      addVersion.value = p.id;
      return;
    }
    const src = projectSource(p, choice?.file, uid());
    src.name = nameOf(a.build) + (choice && options.length > 1 ? " · " + choice.name : "");
    adding.value = undefined;
    await studio.value.add(src, typeOfPiece(a.category));
  } catch (e) {
    message.value = String(e);
  } finally {
    busy.value = false;
  }
}
function mark() {
  changed.value = true;
  message.value = "";
}
async function save(film = false, copy = false) {
  if (!studio.value || busy.value || !base.value) return;
  busy.value = true;
  message.value = "";
  try {
    const name = studioTitle.value.trim();
    if (!name) throw Error("Name the scene before saving.");
    const previous = copy ? undefined : savedEntry.value;
    const state = studio.value.save(name);
    const result = await storeTake({
      id: previous?.id || uid(),
      version: previous?.version,
      collection: props.group.id,
      ...state,
      frame: 0,
    });
    savedEntry.value = result.take;
    changed.value = false;
    confirmClose.value = false;
    message.value = result.fork ? "Saved a separate copy." : "Saved in Scenes on this browser.";
    await refresh();
    if (film) {
      const take = await storeTake({ id: uid(), ...studio.value.save(name, true), frame: 0 });
      const src = base.value;
      busy.value = false;
      dismiss(true);
      emit("animate", src, take.take.id);
    }
  } catch (e) {
    message.value = String(e);
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <div class="collection-desk">
    <div class="set-shelf" v-if="saved">
      <div class="collection-line">
        <h2>Studio scenes</h2>
        <button class="accent" @click="emit('navigate', 'Collection')"><Icon name="plus" />New scene</button>
      </div>
      <p>Arrange models, set the light and take a scene into Film. Saved in this browser.</p>
      <div v-if="!savedScenes.length" class="set-empty">
        <div class="empty-samples">
          <img
            v-for="a in group.assets.filter((a) => thumbnail(a.build)).slice(0, 3)"
            :key="a.key"
            :src="thumbnail(a.build)"
            alt=""
          />
        </div>
        <h3>Start with a model from your collection</h3>
        <button class="accent" @click="emit('navigate', 'Collection')">
          Choose a model <Icon name="arrow-right" />
        </button>
      </div>
      <label v-if="savedScenes.length > 1" class="collection-find"
        ><Icon name="search" /><input
          v-model="query"
          type="search"
          placeholder="Scene or model"
          aria-label="Find scenes by name or model"
      /></label>
      <div class="set-grid">
        <div v-for="t in filteredScenes" :key="t.id" class="saved-design">
          <button class="design-card" @click="resume(t)">
            <img v-if="t.poster" :src="t.poster" alt="" /><strong>{{ t.title }}</strong>
            <small
              >{{ t.members?.length || 1 }} {{ t.members?.length === 1 ? "model" : "models" }} ·
              {{ new Date(t.saved).toLocaleDateString() }}</small
            >
          </button>
          <div class="remove-local" v-if="removing === t.id">
            Delete this scene? <button @click="removing = ''">Cancel</button
            ><button @click="deleteScene(t)">Delete</button>
          </div>
          <button v-else class="remove-local-btn" :aria-label="'Delete scene ' + t.title" @click="deleteScene(t)">
            <Icon name="x" :size="14" />
          </button>
        </div>
        <p v-if="query && !filteredScenes.length">No scenes match this search.</p>
      </div>
      <p v-if="saveError" role="alert">{{ saveError }}</p>
    </div>
    <template v-else>
      <div class="collection-line">
        <div class="collection-filters" aria-label="Categories">
          <button :aria-pressed="!folder && !query" @click="switchGroup('')">
            All <span>{{ group.assets.length }}</span>
          </button>
          <button
            v-for="s in groups"
            :key="s.path"
            :aria-pressed="s.path === folder?.path && !query"
            @click="switchGroup(s.path)"
          >
            {{ s.label }} <span>{{ s.items.length }}</span>
          </button>
        </div>
        <label class="collection-find"
          ><Icon name="search" :size="16" /><input
            v-model="query"
            type="search"
            placeholder="Search collection"
            aria-label="Search collection"
        /></label>
      </div>
      <div class="collection-split">
        <section class="design-shelf" ref="gallery">
          <div class="collection-line">
            <h2>
              {{ query ? "Results" : folder?.label || "All designs" }} <small>{{ visible.length }}</small>
            </h2>
            <button class="new-design" @click="emit('create', folder?.path || '')">
              <Icon name="plus" :size="15" />New design
            </button>
          </div>
          <div class="set-grid">
            <button
              v-for="a in visible.slice(0, limit)"
              :key="a.key"
              class="design-card"
              v-model-cover:built="a.build"
              :aria-pressed="a.key === asset?.key"
              @click="choose(a.build.id)"
            >
              <div class="design-photo">
                <img v-if="thumbnail(a.build)" :src="thumbnail(a.build)" loading="lazy" alt="" />
                <template v-else
                  ><Icon :name="a.build.primaryGlbUrl ? 'cube' : 'clock'" :size="24" /><span>{{
                    a.build.primaryGlbUrl ? "View in 3D" : "In progress"
                  }}</span></template
                >
              </div>
              <div class="design-caption">
                <strong>{{ nameOf(a.build) }}</strong
                ><Icon name="chevron-right" :size="15" />
              </div>
              <small v-if="!folder || query || a.versions.length > 1">
                {{
                  [!folder || query ? labelOf(a) : "", a.versions.length > 1 ? a.versions.length + " versions" : ""]
                    .filter(Boolean)
                    .join(" · ")
                }}
              </small>
            </button>
          </div>
          <button v-if="limit < visible.length" class="new-design" @click="limit += 36">Show more</button>
          <p v-if="!visible.length">No designs found. <button @click="switchGroup('')">Show all</button></p>
        </section>
        <section v-if="current && asset" ref="inspector" class="design-detail" aria-label="Selected design">
          <div class="collection-line">
            <button class="return-designs" @click="gallery?.scrollIntoView({ block: 'start' })">
              <Icon name="arrow-left" :size="15" />Designs
            </button>
            <div class="selection-name">
              <small>{{ labelOf(asset) }}</small>
              <h2>{{ nameOf(current) }}</h2>
            </div>
            <select
              v-if="asset.versions.length > 1"
              aria-label="Model version"
              :value="current.id"
              @change="choose(($event.target as HTMLSelectElement).value, false)"
            >
              <option v-for="v in asset.versions" :key="v.id" :value="v.id">{{ version(v) }}</option>
            </select>
            <button class="manage-design" @click="emit('manage', asset.key)" aria-label="Manage design">
              <Icon name="more" />
            </button>
          </div>
          <div class="design-preview">
            <CollectionStage
              v-if="source && !base"
              ref="preview"
              :source
              :library
              :poster="thumbnail(current)"
              :editing="false"
              @ready="capture"
            />
            <div v-else class="design-photo">
              <img v-if="thumbnail(current)" :src="thumbnail(current)" alt="" />
              <span v-else>{{ loading ? "Loading…" : "No finished model yet" }}</span>
            </div>
          </div>
          <p role="alert" v-if="error">{{ error }}</p>
          <div v-if="choices.length > 1" class="choice-strip">
            <div class="collection-line">
              <strong
                >{{ activeChoice?.name }} <small>{{ activeChoice?.material }}</small></strong
              ><small>{{ choices.length }} styles</small>
            </div>
            <div class="choice-list">
              <button
                v-for="c in choices"
                :key="c.file.name"
                :title="c.name"
                :aria-label="c.name"
                :aria-pressed="c.file.name === fileName"
                @click="style(c)"
              >
                <i v-if="c.color" :style="{ background: c.color }" /><span v-else>{{ c.name }}</span>
              </button>
            </div>
          </div>
          <div class="design-actions">
            <button v-if="current.primaryGlbUrl" @click="emit('open', current.id, activeChoice?.file.name)">
              Open model
            </button>
            <button v-if="source" class="accent" @click="begin(source)">
              <Icon name="layers" :size="16" />{{ preview?.isBag() ? "Add accessories" : "Create scene" }}
            </button>
            <button
              v-if="nextBuildStep(current) && (!source || current.pipeline?.active)"
              @click="emit('activity', current.id)"
            >
              {{ nextBuildStep(current) }}
            </button>
          </div>
          <div class="related-scenes" v-if="related.length">
            <small>Used in</small>
            <button v-for="t in related" :key="t.id" @click="resume(t)">
              {{ t.title }} <Icon name="arrow-right" :size="14" />
            </button>
          </div>
        </section>
      </div>
    </template>

    <dialog ref="dialog" class="scene-arrange" @cancel.prevent="dismiss()" @keydown.stop>
      <div v-if="base" class="arrange-layout">
        <div class="arrange-header">
          <button @click="dismiss()" aria-label="Close scene"><Icon name="arrow-left" /></button>
          <input v-model="studioTitle" maxlength="80" @input="mark" aria-label="Scene name" />
          <button v-if="savedEntry" :disabled="!ready || busy" @click="save(false, true)">Save copy</button>
          <button :disabled="!ready || busy" @click="save()">Save scene</button>
          <button class="accent" :disabled="!ready || busy" @click="save(true)"><Icon name="film" />Make film</button>
        </div>
        <CollectionStage
          ref="studio"
          :source="base"
          :initial
          :initial-mounts="savedEntry?.mounts"
          :initial-fabric="savedEntry?.fabric ?? (openedPreview ? { opening: true } : undefined)"
          :initial-surfaces="startingSurfaces"
          :library
          :poster="''"
          editing
          @ready="ready = true"
          @changed="mark"
          @failed="message = $event"
        />
        <section class="add-parts">
          <input
            v-if="!adding && availableParts.length > 8"
            type="search"
            v-model="partQuery"
            aria-label="Filter pieces"
            placeholder="Find a piece"
          />
          <h3 v-else>Add to scene</h3>
          <select aria-label="Add from category" v-model="category">
            <option v-for="s in groups" :key="s.path" :value="s.path">{{ s.label }}</option>
          </select>
          <div class="arrange-list" v-if="adding">
            <button @click="adding = undefined"><Icon name="arrow-left" /> {{ nameOf(adding.asset.build) }}</button>
            <select
              v-if="adding.asset.versions.length > 1"
              aria-label="Version to add"
              v-model="addVersion"
              :disabled="busy"
              @change="add(adding.asset, undefined, addVersion)"
            >
              <option v-for="v in adding.asset.versions" :key="v.id" :value="v.id">{{ version(v) }}</option>
            </select>
            <button v-for="c in adding.choices" :key="c.file.name" :disabled="busy" @click="add(adding.asset, c)">
              {{ c.name }} <Icon name="plus" :size="16" />
            </button>
            <p v-if="!adding.choices.length">No model in this version.</p>
          </div>
          <div class="arrange-list" v-else :key="category + ':' + partQuery">
            <span v-if="!pickList.length" role="status">No matching pieces</span>
            <button
              v-for="a in pickList"
              v-model-cover:built="a.build"
              :key="a.key"
              :disabled="!a.build.primaryGlbUrl || busy || !ready"
              @click="add(a)"
            >
              <img v-if="thumbnail(a.build)" :src="thumbnail(a.build)" alt="" /><Icon v-else name="cube" />
              <strong>{{ nameOf(a.build) }}</strong
              ><Icon :name="a.build.primaryGlbUrl ? 'plus' : 'clock'" :size="16" />
            </button>
          </div>
        </section>
        <div class="arrange-footer" v-if="confirmClose">
          Discard unsaved changes? <button @click="confirmClose = false">Keep editing</button
          ><button @click="dismiss(true)">Discard</button>
        </div>
        <div class="arrange-footer" v-else role="status">
          {{ message || arrangementTip }}
        </div>
      </div>
    </dialog>
  </div>
</template>
<style scoped src="./collection.css"></style>
