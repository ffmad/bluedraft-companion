<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { tr } from "../i18n";
import type { ProjectManifest, RefImageEntry } from "../types";
import { copyText } from "../utils/projectShare";
import Icon from "../components/StudioIcon.vue";
import ProjectionStudy from "./ProjectionStudy.vue";
import PhotoSubject from "./PhotoSubject.vue";
import BuildFromStudy from "./BuildFromStudy.vue";
import { proposedSurface } from "./projectionMatte";
import PhotoResults from "./PhotoResults.vue";
import ReferencePicker from "./ReferencePicker.vue";
import PatternTrial from "./PatternTrial.vue";
import PatternEditor from "./PatternEditor.vue";
import {
  api,
  loadPhoto,
  assignedPhoto,
  failure,
  photoTypes,
  comparisonModes,
  type Mode,
  type Angle,
  type Scope,
  type Summary,
  type Photo,
  type PhotoBrief,
  type Selection,
  type Pattern,
  type Role,
  type StudyScope,
  type Results,
} from "./photos";
import "./photos.css";

const props = defineProps<{
  scopes: string[];
  preferred?: string;
  spaceProject?: string;
  canCreate?: boolean;
  asset?: ProjectManifest;
  study?: StudyScope;
}>();
const emit = defineEmits<{
  create: [photos: PhotoBrief];
  busy: [value: boolean];
  changed: [hasEdits: boolean];
}>();
const refs = computed(() =>
  (props.asset?.refs || []).filter(
    (r) =>
      !r.name.startsWith(".") &&
      !/[\\/]/.test(r.name) &&
      /\.(?:png|jpe?g|webp|avif|heic|heif)$/i.test(r.name),
  ),
);
function fileURL(entry: RefImageEntry) {
  return (
    "/api/file/" +
    encodeURIComponent(props.asset!.id) +
    "/refs/" +
    encodeURIComponent(entry.name) +
    "?t=" +
    (entry.mtimeMs || 0)
  );
}
const scopes = computed(() => [...new Set(props.scopes.filter((s) => s !== "all" && s !== "global"))]);
const chosen = ref(props.preferred || "live");
const workspace = computed(() =>
  scopes.value.includes(chosen.value) ? chosen.value : scopes.value[0] || "live",
);
const context = computed<Scope>(() => ({
  scope: workspace.value,
  spaceProject: props.spaceProject,
  ...(props.asset && props.study
    ? { assetId: props.asset.id, objective: props.study.objective, discover: true, query: props.study.query }
    : {}),
}));
const assetOrigin = computed(
  () =>
    (props.asset?.iteration && props.asset.iteration.projectId) || props.asset?.projectId || props.asset?.id,
);
const editor = ref<{ pattern?: Pattern; role?: Role; trial?: Pattern; photo?: Photo }>();
const editing = ref(false),
  reviewing = ref(false);
const list = ref<Summary[]>([]);
const active = ref(0),
  reading = ref(false),
  comparing = ref(false),
  hover = ref(false);
const earlySubject = ref<import("./photos").StudySubject>();
const transfer = ref<import("./cutoutTransfer").Ticket>();
const photos = ref<{ original: Photo; current: Photo }[]>([]);
const subject = computed(() => photos.value[active.value]);
const ShapeCheck = defineAsyncComponent(() => import("./ShapeCheck.vue"));
const checking = ref(false);
const photoSubject = ref<InstanceType<typeof PhotoSubject>>();
async function reviewProjection(input?: Selection) {
  checking.value = false;
  await nextTick();
  photoSubject.value?.reviewProjection(input);
  await nextTick();
  editorHost.value
    ?.closest(".photo-desk")
    ?.querySelector(".pd-outline")
    ?.scrollIntoView({ block: "nearest" });
}
const fullObject = computed(
  () =>
    subject.value &&
    (!subject.value.current.parent || !!subject.value.current.libraryRef) &&
    !["detail", "context"].includes(subject.value.current.view) &&
    subject.value.current.dataUrl === subject.value.original.dataUrl,
);
watch(
  () => subject.value?.current,
  () => {
    checking.value = false;
  },
);
const info = ref(""),
  issue = ref(""),
  listError = ref("");
const result = ref<Results>();
const feature = ref<Mode>();
const proposed = computed(() =>
  subject.value ? proposedSurface(subject.value.current, result.value?.queries[active.value] ?? earlySubject.value) : undefined,
);
const currentOutline = computed(() => result.value?.queries[active.value]?.outline);
const editorHost = ref<HTMLElement>();
const comparisonHost = ref<HTMLElement>();
const copied = ref("");
async function copyStudy() {
  const note = result.value?.note;
  if (!note) return;
  try {
    await copyText(note);
    if (result.value?.note === note) copied.value = tr("Brief copied.");
  } catch {
    if (result.value?.note === note) copied.value = tr("Select the text below to copy it.");
  }
}
const sourceLimit = 4;
let epoch = 0,
  listId = 0,
  readId = 0;
let controller: AbortController | undefined;

async function refresh() {
  const id = ++listId;
  listError.value = "";
  try {
    const r = await api<{ patterns: Summary[] }>("patterns", { ...context.value, action: "list" });
    if (id === listId) list.value = r.patterns;
  } catch (e) {
    if (id === listId) listError.value = failure(e);
  }
}
function reset() {
  earlySubject.value = undefined;
  transfer.value = undefined;
  copied.value = "";
  ++epoch;
  compareAgain.value = false;
  controller?.abort();
  controller = undefined;
  result.value = undefined;
  feature.value = undefined;
  comparing.value = false;
  issue.value = "";
}
function clear() {
  reset();
  ++readId;
  reading.value = false;
  photos.value = [];
  reviewing.value = false;
  active.value = 0;
  editor.value = undefined;
  info.value = "";
}
watch(editing, (v) => emit("busy", v));
watch([editor, reviewing], ([p, r]) => emit("changed", Boolean(p) || r));
const compareAgain = ref(false);
watch(
  [context, () => props.asset?.id],
  ([next, asset], [before, prevAsset]) => {
    // Within a study the same photo may be compared with two libraries.
    // Discard every retrieved result before offering a new, explicit search.
    const keep =
      asset &&
      asset === prevAsset &&
      before?.scope === next.scope &&
      photos.value.length > 0 &&
      !photos.value.some((p) => p.original.libraryOrigin && p.original.libraryOrigin !== assetOrigin.value) &&
      !editor.value &&
      !reviewing.value;
    if (keep) {
      reset();
      ++readId;
      reading.value = false;
      info.value = "";
      compareAgain.value = true;
    } else clear();
    list.value = [];
    refresh();
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  clear();
  ++listId;
});

function studyPayload() {
  return {
    ...context.value,
    cropSource: true,
    suggestOutline: true,
    modelSupport: true,
    compareOutlines: true,
    shapePanels: true,
    // On loopback, a direct image request is cheaper than decoding and
    // re-encoding four images on the server. Remote peers need small cards.
    thumbnails: !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname),
    includeNote: true,
    images: photos.value.map(({ current, original }) => {
      const { view, selection, parent, libraryOrigin, dataUrl } = current;
      if (current.dataUrl === original.dataUrl) {
        if (current.libraryRef) return { libraryRef: current.libraryRef, view, selection };
        if (current.sourceHash && props.asset && libraryOrigin === assetOrigin.value)
          return { reference: current.name, sourceHash: current.sourceHash, view, selection, parent };
      }
      return { dataUrl, view, selection, parent, libraryOrigin };
    }),
  };
}
async function compare(reduceBackground = false, shapeCue?: import("./photos").ShapeCue) {
  reset();
  if (!photos.value.length) return;
  const id = epoch;
  controller = new AbortController();
  comparing.value = true;
  try {
    const r = await api<Results>(
      "recognize",
      {
        ...studyPayload(),
        ...(shapeCue ? { shapeCue, shapeInput: active.value, shapePanels: false } : {}),
        ...(reduceBackground ? { compareSubjects: true } : {}),
      },
      controller.signal,
      photos.value.length === 1 && !subject.value?.current.libraryRef && !props.asset
        ? (input, key) => {
            if(id !== epoch) return;
            earlySubject.value = input;
            if(key) transfer.value = { key, until:Date.now()+15_000 };
          }
        : undefined,
    );
    if (id === epoch) result.value = r;
  } catch (e) {
    if (id === epoch) issue.value = failure(e);
  } finally {
    if (id === epoch) comparing.value = false;
  }
}
async function append(files: FileList | null, angle: Angle = "unknown") {
  hover.value = false;
  if (!files?.length || reading.value || editing.value || editor.value || reviewing.value) return;
  info.value = "";
  const chosen = Array.from(files);
  if (chosen.length + photos.value.length > sourceLimit) {
    info.value = tr("Choose up to four views of the same subject.");
    return;
  }
  const id = ++readId;
  reading.value = true;
  try {
    const items: Photo[] = [];
    for (const f of chosen) items.push({ ...(await loadPhoto(f)), view: angle });
    if (id !== readId) return;
    active.value = photos.value.length;
    photos.value.push(...items.map((original) => ({ original, current: { ...original } })));
    compare();
  } catch (e) {
    if (id === readId) info.value = failure(e);
  } finally {
    if (id === readId) reading.value = false;
  }
}
function chooseLibrary(original: Photo, study?: Results) {
  if (photos.value.length >= sourceLimit || reading.value || editor.value || reviewing.value) return;
  const same = photos.value.findIndex((p) => p.original.dataUrl === original.dataUrl);
  if (same >= 0) {
    active.value = same;
    info.value = tr("This photo is already in the study.");
    return;
  }
  info.value = "";
  active.value = photos.value.length;
  photos.value.push({ original, current: { ...original } });
  if (study && study.queries.length === photos.value.length) {
    reset();
    result.value = study;
  } else compare();
}
// Preserve authored group order. Parallel reads always commit together,
// never momentarily promote a single view while its objection is loading.
const assignedGroups = computed(() => {
  const groups = new Map<string, { subject: string; entries: RefImageEntry[] }>();
  for (const { file, subject } of props.study?.views || []) {
    const entry = refs.value.find((r) => r.name === file);
    if (!subject || !entry) continue;
    const k = subject.toLowerCase();
    if (!groups.has(k)) groups.set(k, { subject, entries: [] });
    groups.get(k)!.entries.push(entry);
  }
  return [...groups.values()].filter((g) => g.entries.length > 1);
});
async function readReference(entry: RefImageEntry) {
  const assigned = props.study?.views.find((v) => v.file === entry.name);
  const response = await fetch(fileURL(entry), { redirect: "error", mode: "same-origin", cache: "no-store" });
  if (!response.ok) throw Error("Could not open this reference. Refresh the project.");
  const blob = await response.blob();
  const original = assigned?.sha256
    ? await assignedPhoto(blob, entry.name, assigned)
    : await loadPhoto(new File([blob], entry.name, { type: blob.type }));
  if (assigned?.sha256) original.sourceHash = assigned.sha256;
  original.libraryOrigin = assetOrigin.value;
  original.view = assigned?.view || "unknown";
  return original;
}
async function addReferences(entries: RefImageEntry[]) {
  if (!props.asset || reading.value || editor.value || reviewing.value) return;
  const indexOf = (entry: RefImageEntry) =>
    photos.value.findIndex(
      (p) => p.original.name === entry.name && p.original.libraryOrigin === assetOrigin.value,
    );
  const missing = entries.filter((entry) => indexOf(entry) < 0);
  if (!missing.length) {
    active.value = indexOf(entries[0]);
    return;
  }
  if (photos.value.length + missing.length > sourceLimit) return;
  const id = ++readId;
  reading.value = true;
  info.value = "";
  try {
    const added = await Promise.all(missing.map(readReference));
    if (id !== readId) return;
    if (added.some((p) => p.selection))
      info.value = tr("Restored your reviewed outline. Any changes here stay in this study.");
    active.value = photos.value.length;
    photos.value.push(...added.map((original) => ({ original, current: { ...original } })));
    compare();
  } catch (e) {
    if (id === readId) info.value = failure(e);
  } finally {
    if (id === readId) reading.value = false;
  }
}
function onFiles(e: Event) {
  const el = e.target as HTMLInputElement;
  append(el.files);
  el.value = "";
}
function change(photo: Photo) {
  subject.value.current = photo;
  compare();
}
function remove() {
  photos.value.splice(active.value, 1);
  active.value = Math.max(0, active.value - 1);
  compare();
}
function correct(photo: Photo, role: Role) {
  if (!editor.value?.trial) return;
  edit(editor.value.trial, role, photo);
}
function edit(pattern?: Pattern, role?: Role, photo?: Photo) {
  info.value = "";
  editor.value = { pattern, role, photo };
  nextTick(() => editorHost.value?.scrollIntoView({ block: "start" }));
}
async function saved(note: string) {
  info.value = tr(note);
  editor.value = undefined;
  await Promise.all([refresh(), compare()]);
}
function create() {
  emit("create", {
    ...context.value,
    images: photos.value.map(({ current: { libraryRef, sourceHash, opaqueSource, ...item } }) => item),
  });
}
</script>
<template>
  <section class="photo-desk" :class="{ embedded: spaceProject && !asset, 'in-project': !!asset }">
    <div class="pd-wrap">
      <header class="pd-top">
        <div>
          <h2>{{ tr(asset ? "Study a reference" : "Photo search") }}</h2>
          <p class="pd-hint">
            <Icon name="lock" :size="14" />{{
              tr("Photos are compared on this Bluedraft host. Searches aren’t saved.")
            }}
          </p>
        </div>
        <div class="pd-actions">
          <label v-if="!asset" class="pd-scope"
            >{{ tr("Workspace") }}
            <select
              class="text-input"
              :value="workspace"
              :disabled="!!editor || editing || scopes.length < 2"
              @change="chosen = ($event.target as HTMLSelectElement).value"
            >
              <option v-for="s in scopes.length ? scopes : [workspace]" :key="s">{{ s }}</option>
            </select>
          </label>
          <ReferencePicker
            v-if="!editor && photos.length < sourceLimit"
            :context="context"
            :disabled="reviewing || reading"
            :study="studyPayload"
            @pick="chooseLibrary"
          />
          <button
            type="button"
            v-if="!editor"
            class="btn"
            :disabled="reviewing"
            @click="edit(undefined, subject ? 'for' : undefined)"
          >
            <Icon name="plus" :size="17" />{{ tr("Teach a pattern") }}
          </button>
        </div>
      </header>
      <section v-if="refs.length && !editor && !reviewing" class="pd-refs" :aria-label="tr('Project photos')">
        <div class="pd-header-row">
          <b>{{ tr("Project photos") }} · {{ refs.length }}</b>
          <small>{{ tr("Pick views of one subject. Other versions of this asset are excluded.") }}</small>
        </div>
        <div v-if="assignedGroups.length && !photos.length" class="pd-assigned-groups">
          <button
            v-for="g in assignedGroups"
            :key="g.subject"
            type="button"
            class="pd-link"
            :disabled="reading"
            @click="addReferences(g.entries)"
          >
            <Icon name="layers" :size="15" /><bdi>{{ g.subject }}</bdi> · {{ tr("Study together") }} ({{
              g.entries.length
            }})
          </button>
        </div>
        <div class="pd-ref-list">
          <button
            v-for="entry in refs"
            :key="entry.name"
            type="button"
            :aria-pressed="
              subject?.original.name === entry.name && subject?.original.libraryOrigin === assetOrigin
            "
            :disabled="
              reading || (photos.length >= sourceLimit && !photos.some((p) => p.original.name === entry.name))
            "
            @click="addReferences([entry])"
          >
            <img :src="fileURL(entry)" alt="" decoding="async" loading="lazy" />
            <span>{{ entry.name }}</span>
          </button>
        </div>
      </section>
      <p role="status" v-if="info" class="pd-info">{{ info }}</p>
      <PatternTrial
        v-if="editor?.trial"
        :pattern="editor.trial"
        :context="context"
        :photo="subject?.current"
        @close="
          editor = undefined;
          refresh();
        "
        @teach="correct"
      />
      <div v-else class="pd-layout">
        <section
          class="pd-source"
          :aria-label="tr('Input photos')"
          @dragover.prevent="hover = true"
          @dragleave.self="hover = false"
          @drop.prevent="append($event.dataTransfer?.files || null)"
          :class="{ hover: hover && !editor }"
        >
          <div ref="comparisonHost" class="pd-comparison-host"></div>
          <div v-if="editor?.photo" class="pd-image-field">
            <img class="pd-static" :alt="editor.photo.name" :src="editor.photo.dataUrl" />
          </div>
          <template v-else-if="!subject">
            <label class="pd-drop pd-pick" v-if="!editor">
              <svg width="152" height="104" viewBox="0 0 152 104" fill="none" aria-hidden="true">
                <g stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                  <rect
                    x="26"
                    y="15"
                    width="78"
                    height="72"
                    rx="10"
                    transform="rotate(-12 65 51)"
                    opacity=".35"
                  />
                  <rect
                    x="48"
                    y="14"
                    width="79"
                    height="76"
                    rx="11"
                    fill="var(--bg-elev)"
                    transform="rotate(7 87 52)"
                    opacity=".6"
                  />
                  <rect x="36" y="16" width="80" height="74" rx="9" fill="var(--bg-panel)" />
                  <path d="M46 35v-9h9M97 26h9v9m0 36v9h-9M55 80h-9v-9" />
                  <path d="m57 43 19-10 19 10v21L76 74 57 64ZM57 43l19 10 19-10M76 53v21" />
                  <path d="M36 51h80" stroke-dasharray="2 5" opacity=".45" />
                </g>
              </svg>
              <b>{{ tr("Drop a reference photo") }}</b>
              <span>{{ tr("Compare up to four angles of one subject.") }}</span>
              <span class="btn primary"
                ><Icon name="image" :size="18" />{{ tr(reading ? "Reading…" : "Choose photos") }}</span
              >
              <input
                :aria-label="tr('Choose photos')"
                type="file"
                :accept="photoTypes"
                multiple
                :disabled="reading"
                @change="onFiles"
              />
            </label>
            <div class="pd-empty" v-else>
              <Icon name="compare" :size="38" />
              <h3>{{ tr("Teach by contrast") }}</h3>
              <p>
                {{
                  tr(
                    "Pair a clear example with a look-alike that lacks the feature. Give the next designer a way to test the difference.",
                  )
                }}
              </p>
              <p>
                {{ tr("Use different objects and similar camera angles to avoid learning the background.") }}
              </p>
            </div>
          </template>
          <template v-else>
            <div class="pd-header-row">
              <span class="pd-kicker">{{ tr("View") }} {{ active + 1 }} / {{ photos.length }}</span>
              <button type="button" class="pd-link" v-if="!editor" @click="clear">
                {{ tr("Clear all") }}
              </button>
            </div>
            <div v-if="fullObject && !editor && !reviewing" class="pd-make">
              <BuildFromStudy
                v-if="fullObject"
                :photo="subject.current"
                :key="epoch"
                :proposal="proposed"
                :transfer="transfer"
                :pending="comparing && !earlySubject"
                :disabled="reading"
              />
              <button
                v-if="fullObject"
                type="button"
                class="btn"
                :disabled="reading"
                @click="checking = true"
              >
                <Icon name="compare" :size="17" /> {{ tr("Check in 3D") }}
              </button>
              <ShapeCheck
                v-if="checking && fullObject"
                :active="active"
                :photos="photos"
                :query="result?.queries[active]"
                :pending="comparing"
                @review="reviewProjection"
                @close="checking = false"
              />
              <small v-if="fullObject" class="pd-hint">{{
                tr(
                  comparing
                    ? "You can start now. The build waits for this photo’s outline."
                    : proposed
                      ? "Automatic subject outline. Check in 3D to compare edges before saving to local Capture."
                      : "Build saves to local Capture. Check in 3D to inspect the outline or add a side view.",
                )
              }}</small>
            </div>
            <div v-if="editor" class="pd-image-field">
              <img class="pd-static" :alt="subject.current.name" :src="subject.current.dataUrl" />
            </div>
            <PhotoSubject
              ref="photoSubject"
              v-else
              :context="context"
              :index="active"
              :photo="subject.current"
              :original="subject.original"
              :busy="comparing"
              :query="result?.queries[active]"
              :feature="feature"
              @change="change"
              @remove="remove"
              @review="reviewing = $event"
            />
            <div
              v-if="currentOutline?.usable && feature === 'span' && currentOutline.support?.box && !editor"
              class="pd-gap-hint pd-base-hint"
            >
              <span />{{ tr("Visible clearance · verify the contact points") }}
            </div>
            <div
              v-else-if="currentOutline?.usable && currentOutline.gap?.box && feature !== 'span' && !editor"
              class="pd-gap-hint"
            >
              <span />{{
                tr(
                  subject.current.selection
                    ? "Selected gap · verify against a plain background"
                    : (currentOutline.gap.backdropFraction ?? 0) < 0.5
                      ? "Possible surface marking · try a contrasting backdrop"
                      : "Possible gap · check from another angle",
                )
              }}
            </div>
            <div class="pd-strip" v-if="!reviewing">
              <button
                type="button"
                v-for="(item, i) in photos"
                :key="i"
                :aria-pressed="active === i"
                :aria-label="tr('View') + ' ' + (i + 1)"
                @click="active = i"
              >
                <img :src="item.current.dataUrl" :alt="item.current.name" />
              </button>
              <label class="pd-pick" v-if="photos.length < 4 && !editor">
                <Icon name="plus" /><span>{{ tr("Add angle") }}</span>
                <input
                  type="file"
                  multiple
                  :accept="photoTypes"
                  :disabled="reading"
                  @change="onFiles"
                  :aria-label="tr('Add angle')"
                />
              </label>
            </div>
            <div v-if="canCreate && !editor && !reviewing" class="pd-asset">
              <button type="button" class="btn" :disabled="reading" @click="create">
                {{ tr("Start asset with photos") }}<Icon name="arrow-right" :size="17" />
              </button>
            </div>
          </template>
        </section>
        <div class="pd-inspection" ref="editorHost">
          <PatternEditor
            v-if="editor"
            :comparisonHost="comparisonHost"
            :context="context"
            :pattern="editor.pattern"
            :role="editor.role"
            :photo="editor.photo ?? subject?.current"
            @close="editor = undefined"
            @working="editing = $event"
            @saved="saved"
          />
          <template v-else>
            <div class="pd-progress" v-if="comparing" role="status">
              <div>
                <b>{{ tr("Comparing views…") }}</b>
                <p>{{ tr("The first search also indexes eligible library photos.") }}</p>
              </div>
              <button
                type="button"
                class="btn"
                @click="
                  reset();
                  issue = tr('Comparison stopped.');
                "
              >
                {{ tr("Cancel") }}
              </button>
            </div>
            <div v-else-if="compareAgain" class="pd-progress" role="status">
              <p>{{ tr("Your photos are ready in the new scope.") }}</p>
              <button class="btn primary" type="button" @click="compare()">{{ tr("Compare here") }}</button>
            </div>
            <div v-else-if="issue" class="pd-error" role="alert">
              <p>{{ issue }}</p>
              <button type="button" class="btn" @click="compare()">{{ tr("Retry") }}</button>
            </div>
            <PhotoResults
              v-else-if="result"
              :readonly="reviewing"
              :photos="photos"
              :result="result"
              :active="active"
              :can-focus="!reviewing"
              @focus-search="compare(true)"
              @shape-search="compare(false, $event)"
              @more="
                compare(false, result?.shapeMatch?.input === active ? result?.shapeMatch?.cue : undefined)
              "
              @supply="append"
              @feature="feature = $event"
              @view="active = $event"
              @edit="edit"
            />
            <ProjectionStudy v-if="result && !reviewing" :active="active" :photos="photos" :result="result" />
            <details class="pd-study-note" v-if="result?.note && !reviewing">
              <summary><Icon name="copy" :size="16" />{{ tr("Modelling brief") }}</summary>
              <small>{{
                tr(
                  "Review the local asset IDs and pattern notes before copying. Photos and file paths stay out of the brief.",
                )
              }}</small>
              <pre tabindex="0">{{ result.note }}</pre>
              <div class="pd-actions">
                <button type="button" class="btn" @click="copyStudy">
                  <Icon name="copy" :size="15" />{{ tr("Copy agent brief") }}
                </button>
                <small role="status">{{ copied }}</small>
              </div>
            </details>
            <section class="pd-library" v-if="!reviewing">
              <div class="pd-header-row">
                <h3>
                  {{ tr("Saved patterns") }} <small>{{ list.length }}</small>
                </h3>
                <button
                  type="button"
                  class="icon-action"
                  @click="
                    refresh();
                    compare();
                  "
                  :title="tr('Refresh')"
                  :aria-label="tr('Refresh')"
                >
                  <Icon name="refresh" :size="16" />
                </button>
              </div>
              <p v-if="listError" role="alert" class="pd-error">{{ listError }}</p>
              <div v-for="p in list" :key="p.id" class="pd-lesson">
                <button type="button" class="pd-pattern" @click="edit(p)">
                  <Icon
                    :name="p.mode === 'appearance' ? 'image' : p.mode === 'outline' ? 'cube' : 'focus'"
                    :size="20"
                  />
                  <span
                    ><strong>{{ p.title }}</strong>
                    <small
                      >{{ tr(comparisonModes[p.mode]) }} · {{ p.support }} {{ tr("for") }} /
                      {{ p.count - p.support }} {{ tr("against") }}
                      {{
                        p.incomplete
                          ? " · " + tr("Review required")
                          : p.count === p.support
                            ? " · " + tr("Draft")
                            : ""
                      }}</small
                    ></span
                  >
                  <Icon name="chevron-right" :size="16" />
                </button>
                <button
                  type="button"
                  class="btn pd-check"
                  @click="
                    info = '';
                    editor = { trial: p };
                  "
                  :aria-label="tr('Test') + ' ' + p.title"
                >
                  <Icon name="compare" :size="16" />{{ tr("Test") }}
                </button>
              </div>
              <div v-if="!list.length && !listError" class="pd-intro">
                <p>
                  {{
                    tr(
                      "Teach the Brain how two similar forms differ. Save a pattern here to use it on future references.",
                    )
                  }}
                </p>
                <ol v-if="!subject">
                  <li>
                    <Icon name="compare" /><span
                      ><strong>{{ tr("Compare with your library") }}</strong
                      >{{ tr("Find related forms without naming the object.") }}</span
                    >
                  </li>
                  <li>
                    <Icon name="layers" /><span
                      ><strong>{{ tr("Add a look-alike") }}</strong
                      >{{ tr("Show the feature and a convincing counterexample.") }}</span
                    >
                  </li>
                  <li>
                    <Icon name="eye" /><span
                      ><strong>{{ tr("Test another angle") }}</strong
                      >{{ tr("Check the distinction before you model it.") }}</span
                    >
                  </li>
                </ol>
              </div>
            </section>
          </template>
        </div>
      </div>
    </div>
  </section>
</template>
