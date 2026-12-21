<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  nextTick,
} from "vue";
import type { ProjectSummary as Build } from "../types";
import { title, version, type Asset, type SpaceProject } from "../utils/projectSpace";
import { galleryCover as cover, galleryTitle, vModelCover } from "../utils/gallery";
import Icon from "../components/StudioIcon.vue";
import { starter, starters, parseDocument, type Environment } from "../environment/document";
import { drafts, loadSite, type LocalDraft } from "../environment/archive";
import { affected, locations, usageIndex, type Base, type Scene, type Snapshot } from "./sceneIndex";
import ProjectIntelligence from "../components/ProjectIntelligence.vue";
import Relief from "./Relief.vue";
import { tr } from "../i18n";
import "./project-map.css";

const SiteEditor = defineAsyncComponent(() => import("../environment/SiteEditor.vue"));
const props = defineProps<{ group: SpaceProject; tab: string; sync?:number }>();
const emit = defineEmits<{
  count: [n: number];
  open: [id: string];
  navigate: [tab: string];
  review: [key: string, id: string];
  add: [];
}>();
const models = computed(() => props.group.assets.filter((a) => !a.build.tags?.includes("environment")));
// Some environments own nested GLBs, for example a barrier stored alongside terrain.
// Include them in file resolution without offering terrain as an ordinary asset card.
const builds = computed(() => props.group.assets.flatMap((a) => a.versions).filter(eligible));
const environmentCount = computed(() => props.group.assets.length - models.value.length);
function eligible(p: Build) {
  return !!p.primaryGlbUrl && !p.pipeline?.active && !p.archived;
}
const controller = new AbortController();
const { signal } = controller;
const scope = props.group.id;
const api = "/api/project-space/scenes?space=" + encodeURIComponent(scope);
type LedgerScene=Scene & {pinHash?:string|null};
type Budget="tris"|"draws"|"vram"|"lod1"|"lod2";
type Projection={
  id:string;n:number;count:number;blocked:boolean;reasons:string[];warnings:string[];
  before:Record<Budget,number|null>;after:Record<Budget,number|null>;limits:Partial<Record<Budget,number>>;
};
type UpdatePreview={key:string|null;blocked:boolean;revision:string;target:string;scenes:Projection[]};
type BindPreview={key:string;pins:{nodes:{key:string;id:string;asset:string;revision:string}[]}};
const preview=shallowRef<UpdatePreview>(),binding=shallowRef<BindPreview>();
const metrics:Budget[]=["tris","draws","vram","lod1","lod2"];
const rows = shallowRef<LedgerScene[]>([]);
const busy = ref(false),
  loaded = ref(false),
  message = ref(""),
  error = ref("");
const local = shallowRef<LocalDraft[]>([]);
let serial = 0;
async function call<T>(query = "", cmd?: object): Promise<T> {
  const result = await fetch(api + query, {
    signal,
    cache: "no-store",
    ...(cmd
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cmd) }
      : {}),
  });
  const data = await result.json();
  if (!result.ok) throw Error(data.error || "Project unavailable.");
  return data;
}
async function task(fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  message.value = "";
  try {
    await fn();
  } catch (e) {
    if (!signal.aborted) error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
async function refresh() {
  const request = ++serial;
  try {
    const result = await call<Scene[]>();
    if (request !== serial) return;
    rows.value = result;
    loaded.value = true;
  } catch (e) {
    if (request === serial && !signal.aborted) error.value = String(e);
  }
}
async function write(cmd: object) {
  ++serial;
  const r = await call<{ scenes: Scene[]; id?: string }>("", cmd);
  rows.value = r.scenes;
  return r;
}
function reload() {
  if (!busy.value && !dialog.value?.open && !editing.value) void refresh();
}
onMounted(() => {
  void refresh();
  window.addEventListener("focus", reload);
  drafts()
    .then((data) => {
      local.value = data.filter(
        (d) => d.scope === scope || (!d.scope && props.group.assets.some((a) => a.build.id === d.origin)),
      );
    })
    .catch(() => {});
});
onBeforeUnmount(() => {
  controller.abort();
  window.removeEventListener("focus", reload);
  observer?.disconnect();
});

const usage = computed(() => usageIndex(models.value, rows.value));
const pending = computed(() =>
  models.value.filter(
    (a) => eligible(a.build) && affected(usage.value.get(a.key) || [], a.build.id).length,
  ),
);
watch(pending, (a) => emit("count", a.length), { immediate: true });
const q = ref(""),
  family = ref(""),
  offset = ref(0),
  locationOffset = ref(0);
const chosen = ref(new URLSearchParams(location.search).get("model") || "");
const familyList = computed(() => [...new Set(models.value.map((a) => a.category))].sort());
const query = computed(() => q.value.toLowerCase().trim());
const matching = computed(() =>
  models.value.filter(
    (a) =>
      (!family.value || a.category === family.value) &&
      [title(a.build), a.category, a.build.id, ...(a.build.tags || [])]
        .join(" ")
        .toLowerCase()
        .includes(query.value),
  ),
);
const model = computed(
  () => matching.value.find((a) => a.versions.some((v) => v.id === chosen.value)) || matching.value[0],
);
const current = computed(
  () => model.value?.versions.find((p) => p.id === chosen.value) || model.value?.build,
);
const modelsInUse = computed(() => (model.value ? usage.value.get(model.value.key) || [] : []));
const changeSet = computed(() => (current.value ? affected(modelsInUse.value, current.value.id) : []));
const count = computed(() => modelsInUse.value.reduce((n, u) => n + u.count, 0));
function select(p: Build) {
  chosen.value = p.id;
  const url = new URL(location.href);
  url.searchParams.set("model", p.id);
  history.replaceState(history.state, "", url);
}
watch(
  [model, matching],
  ([a, items]) => {
    offset.value = Math.floor(Math.max(0, items.indexOf(a!)) / 6) * 6;
  },
  { immediate: true },
);
watch([model, rows], () => {
  locationOffset.value = 0;
});
function turn(step: number) {
  const item = matching.value[offset.value + step * 6];
  if (item) select(item.build);
}
const selectionIds = computed(() => model.value?.versions.map((p) => p.id) || []);
type Option = Base & { get: () => Promise<Environment> };
// Index only the source documents viewed on the map. These are templates,
// never writable scene heads or targets of a bulk update.
const baseAssets = shallowRef<Record<string, string[]>>({});
function rememberBase(id: string, doc: Environment) {
  const ids = doc.stage.objects.map((p) => p.project);
  if (JSON.stringify(ids) !== JSON.stringify(baseAssets.value[id]))
    baseAssets.value = { ...baseAssets.value, [id]: ids };
  return doc;
}
const inBase = (id: string) => baseAssets.value[id]?.some((build) => selectionIds.value.includes(build));

const choices = computed<Option[]>(() => [
  ...props.group.assets
    .filter((a) => a.build.tags?.includes("environment"))
    .flatMap((a) =>
      a.versions
        .filter((p) => !p.archived)
        .map((p) => ({
          id: "project-" + p.id,
          title: title(p) + (p.iteration ? " · " + version(p) : ""),
          get: async () => rememberBase("project-" + p.id, await loadSite(p, signal)),
        })),
    ),
  ...local.value.map((d) => ({
    id: d.id,
    title: d.title + " · Local draft",
    get: async () => rememberBase(d.id, parseDocument(d.json)),
  })),
  ...starters.map((s) => ({ id: s.id, title: s.label, get: async () => starter(s.id) })),
]);
const page = computed(() => props.tab);
const allSites = ref(false);
const filteredSites = computed(() =>
  locations(rows.value, !allSites.value && modelsInUse.value.length ? modelsInUse.value : undefined),
);
const docAt = (scene: Scene, n = scene.n) =>
  call<Environment>("&id=" + encodeURIComponent(scene.id) + "&version=" + n);
const compactProject = computed(() => rows.value.length > 0 && rows.value.length <= 3);
const sites = computed(() => {
  if (compactProject.value)
    return filteredSites.value.flatMap((s) =>
      s.rows.map((scene) => ({
        base: s.base,
        rows: [scene],
        count:
          !allSites.value && modelsInUse.value.length
            ? modelsInUse.value.find((u) => u.scene.id === scene.id)?.count || 0
            : scene.placements.reduce((n, p) => n + p.count, 0),
        get: () => docAt(scene),
      })),
    );
  const display = filteredSites.value.slice(locationOffset.value, locationOffset.value + 3);
  if (display.length) return display.map((s) => ({ ...s, get: () => docAt(s.rows[0]) }));
  return choices.value.slice(0, 3).map((o) => ({ base: o, get: o.get, rows: [] as Scene[], count: 0 }));
});
const single = (n: number, word: string) => n + " " + tr(word + (n === 1 ? "" : "s"));
const badge = (p: Build) => version(p);
const draftTitle = ref(""),
  baseId = ref(""),
  include = ref(false);
const dialog = ref<HTMLDialogElement>();
const sheet = ref<"new" | "history" | "update" | "site">("new");
const focusScene = ref<Scene>(),
  versions = ref<Snapshot[]>([]);
const chosenIds = ref<string[]>([]);
const area = ref("");
const scopeScenes = computed(() => filteredSites.value.find((s) => s.base.id === area.value)?.rows || []);
const where = ref("");
const sceneQuery = ref("");
const visible = computed(() =>
  rows.value.filter(
    (s) =>
      (!where.value || s.base.id === where.value) &&
      [s.name, s.base.title, ...s.placements.map((p) => buildNames.value.get(p.build) || p.build)]
        .join(" ")
        .toLowerCase()
        .includes(sceneQuery.value.trim().toLowerCase()),
  ),
);
const buildNames = computed(
  () =>
    new Map(
      models.value.flatMap((a) =>
        a.versions.map((p) => [p.id, galleryTitle(p) + " · " + badge(p)] as const),
      ),
    ),
);
const editing = shallowRef<{ scene: Scene; doc: Environment; focus?: string }>();
async function openEditor(s: Scene) {
  await task(async () => {
    const reviewed=await call<{doc:Environment;locked:boolean}>("",{action:"inspect",id:s.id,n:s.n});
    const doc=reviewed.doc;
    const { sourceFor } = await import("../environment/objects");
    const sources = new Map<string, Promise<string>>();
    for (const p of doc.stage.objects) {
      const key = JSON.stringify([p.project, p.asset]);
      if (!sources.has(key))
        sources.set(
          key,
          sourceFor(builds.value, p.project, signal, p.asset).then((r) => r.ref.revision),
        );
      if ((await sources.get(key)) !== p.revision)
        throw Error("The pinned model file changed on disk. Restore the original file to open this scene.");
    }
    const focus = doc.stage.objects.find((p) => selectionIds.value.includes(p.project))?.id;
    editing.value = { scene: {...s,locked:reviewed.locked}, doc, focus };
    dialog.value?.close();
  });
}
async function saveVersion(doc: Environment) {
  const s = editing.value!.scene;
  const result = await write({ action: "save", id: s.id, n: s.n, doc });
  editing.value!.scene = result.scenes.find((x) => x.id === s.id)!;
  focusScene.value = editing.value!.scene;
  message.value = "Saved " + doc.title + " · V" + (s.n + 1);
}
function show(kind: typeof sheet.value) {
  error.value = "";
  message.value = "";
  preview.value=undefined;binding.value=undefined;
  sheet.value = kind;
  if (!dialog.value?.open) dialog.value?.showModal();
  if (dialog.value) dialog.value.scrollTop = 0;
  nextTick(() => dialog.value?.querySelector<HTMLInputElement>("[data-focus]")?.focus());
}
watch(baseId, (id) => {
  const base = choices.value.find((c) => c.id === id);
  if (base && !baseAssets.value[id] && !starters.some((s) => s.id === id))
    void base.get().catch(() => {
      /* create reports source errors */
    });
});
function start(option?: Base) {
  const base = choices.value.find((o) => o.id === option?.id) || choices.value[0];
  baseId.value = base.id;
  include.value = !!current.value && eligible(current.value);
  draftTitle.value = "";
  show("new");
}
async function create() {
  await task(async () => {
    const base = choices.value.find((o) => o.id === baseId.value)!;
    const doc = await base.get();
    doc.title = draftTitle.value.trim() || base.title.split(" · ")[0] + " " + (rows.value.length + 1);
    const inherited = doc.stage.objects.some((p) => selectionIds.value.includes(p.project));
    if (include.value && current.value && !inherited) {
      const { sourceFor } = await import("../environment/objects");
      const { ref, name } = await sourceFor(builds.value, current.value.id, signal);
      doc.stage.objects.push({
        id: crypto.randomUUID(),
        label: name.slice(0, 100),
        at: [0, 0, 0],
        center: true,
        scale: 1,
        yaw: 0,
        asset: ref.asset,
        project: ref.project,
        revision: ref.revision,
      });
    }
    const { id } = await write({ action: "create", base: { id: base.id, title: base.title }, doc });
    allSites.value = !include.value && !inherited;
    where.value = "";
    sceneQuery.value = "";
    dialog.value?.close();
    message.value = "Created " + doc.title;
    if (id) focusScene.value = rows.value.find((s) => s.id === id);
  });
}
async function historyOf(s: Scene) {
  await task(async () => {
    versions.value = await call<Snapshot[]>("&id=" + encodeURIComponent(s.id));
    focusScene.value = s;
    show("history");
  });
}
async function reviewLegacy(s:Scene) {
  await task(async()=>{
    if(!binding.value){
      binding.value=await call<BindPreview>("",{action:"preview-bind",id:s.id,n:s.n});
      return;
    }
    await write({action:"bind",id:s.id,n:s.n,key:binding.value.key});
    binding.value=undefined;
    dialog.value?.close();
    message.value="Pinned the reviewed files as V"+(s.n+1)+". Earlier versions remain unverified.";
  });
}
async function restore(n: number) {
  await task(async () => {
    const s = focusScene.value!;
    await write({ action: "restore", id: s.id, n: s.n, from: n });
    dialog.value?.close();
    message.value = "Restored V" + n + " as V" + (s.n + 1);
  });
}
async function lock(s: Scene) {
  await task(async () => {
    await write({ action: "lock", id: s.id, n: s.n, locked: !s.locked });
    if (sheet.value === "history" && dialog.value?.open)
      focusScene.value = rows.value.find((r) => r.id === s.id);
  });
}
const versionChoices = computed(() => model.value?.versions.filter(eligible) || []);
const available = computed(() => changeSet.value.filter((u) => !u.scene.locked));
function review(a?: Asset) {
  if (a) {
    q.value = "";
    family.value = "";
    select(a.build);
  }
  chosenIds.value = [];
  show("update");
}
function traceVersion(id:string){
  const p=models.value.flatMap(a=>a.versions).find(v=>v.id===id);
  if(!p)return;
  q.value="";family.value="";chosenIds.value=[];select(p);
}
function chooseVersion(id: string) {
  const build = model.value?.versions.find((p) => p.id === id);
  if (build) select(build);
  chosenIds.value = [];
}
watch([chosenIds,current,rows,()=>props.sync],()=>{preview.value=undefined;binding.value=undefined});
async function apply() {
  await task(async () => {
    const p = current.value!;
    const selection = available.value
      .filter((u) => chosenIds.value.includes(u.scene.id))
      .map(({ scene }) => ({ id: scene.id, n: scene.n }));
    const key=JSON.stringify([scope,p.id,selection,props.sync]);
    if(!preview.value?.key){
      const report=await call<UpdatePreview>("",{action:"preview",to:p.id,selection});
      if(!signal.aborted && key===JSON.stringify([scope,current.value?.id,available.value
        .filter(u=>chosenIds.value.includes(u.scene.id)).map(({scene})=>({id:scene.id,n:scene.n})),props.sync]))
        preview.value=report;
      return;
    }
    const reviewed=preview.value;
    preview.value=undefined;
    await write({ action:"update",to:p.id,revision:reviewed.revision,key:reviewed.key,selection });
    focusScene.value = undefined;
    message.value = "Updated " + single(selection.length, "scene") + " · Previous versions saved";
    dialog.value?.close();
  });
}
const grid = ref<HTMLElement>(),
  lines = ref("");
let observer: ResizeObserver | undefined;
function connect() {
  const box = grid.value,
    from = box?.querySelector(".asset-pick.active")?.getBoundingClientRect();
  const ends = box?.querySelectorAll(".site-end");
  if (!box || !from || !ends?.length) {
    lines.value = "";
    return;
  }
  const rect = box.getBoundingClientRect(),
    x = from.x - rect.x + from.width / 2,
    y = from.y - rect.y;
  lines.value = Array.from(ends)
    .map((node) => {
      const r = node.getBoundingClientRect(),
        a = r.x - rect.x + r.width / 2,
        b = r.bottom - rect.y;
      const mid = (b + y) / 2,
        dir = Math.sign(a - x),
        radius = Math.min(9, Math.abs(a - x) / 2);
      return `M${x} ${y} V${mid + radius} Q${x} ${mid} ${x + dir * radius} ${mid} H${a - dir * radius} Q${a} ${mid} ${a} ${mid - radius} V${b}`;
    })
    .join(" ");
}
watch(
  [grid, sites, model, offset, allSites, baseAssets],
  async () => {
    await nextTick();
    observer?.disconnect();
    if (grid.value) {
      observer = new ResizeObserver(connect);
      observer.observe(grid.value);
    }
    connect();
  },
  { flush: "post" },
);
watch(page, () => {
  dialog.value?.close();
  message.value = "";
  error.value = "";
  where.value = "";
  sceneQuery.value = "";
});
</script>
<template>
  <section class="project-map" aria-label="Project map" :aria-busy="busy">
    <div v-if="error && !dialog?.open" class="notice problem" role="alert">
      {{ error }}
      <button
        @click="
          error = '';
          refresh();
        "
      >
        {{ tr("Refresh") }}
      </button>
    </div>
    <div v-if="message" class="notice" role="status">
      {{ message }}
      <button
        v-if="focusScene && rows.some((s) => s.id === focusScene?.id)"
        @click="openEditor(rows.find((s) => s.id === focusScene?.id)!)"
      >
        {{ tr("Open scene") }}
      </button>
      <button @click="message = ''" aria-label="Dismiss"><Icon name="x" /></button>
    </div>
    <div class="map-bar">
      <div class="map-heading">
        <strong>{{
          page === "Map"
            ? tr("Project map")
            : page === "Updates"
              ? tr("Available updates")
              : single(rows.length, "scene")
        }}</strong>
        <span v-if="page === 'Map'"
          >{{ single(models.length, environmentCount ? "model" : "asset")
          }}<template v-if="environmentCount"> · {{ single(environmentCount, "environment") }}</template
          ><template v-if="rows.length || !environmentCount">
            · {{ single(rows.length, "scene") }}</template
          ></span
        >
      </div>
      <template v-if="page === 'Map'">
        <label class="find"
          ><Icon name="search" /><input
            type="search"
            v-model="q"
            aria-label="Find an asset"
            :placeholder="tr('Find an asset')"
        /></label>
        <select v-if="familyList.length > 1" v-model="family" aria-label="Asset family">
          <option value="">{{ tr("All families") }}</option>
          <option v-for="s in familyList" :key="s">{{ s }}</option>
        </select>
      </template>
      <template v-if="page === 'Compositions'">
        <label class="find"
          ><Icon name="search" /><input
            type="search"
            v-model="sceneQuery"
            aria-label="Search scenes"
            :placeholder="tr('Scene or asset')"
        /></label>
        <select v-model="where" aria-label="Filter by environment">
          <option value="">{{ tr("All environments") }}</option>
          <option v-for="s in locations(rows)" :key="s.base.id" :value="s.base.id">
            {{ s.base.title }}
          </option>
        </select>
      </template>
      <button class="map-primary" :disabled="busy || !loaded" @click="start()">
        <Icon name="plus" />{{ tr("New scene") }}
      </button>
    </div>
    <div v-if="!loaded" class="map-empty">
      {{ error ? tr("Project unavailable") : tr("Opening project…") }}
    </div>
    <template v-else-if="page === 'Map'">
      <div class="drawing" ref="grid">
        <div class="map-caption">
          <span v-if="!rows.length">{{ tr("Choose a starting landscape") }}</span>
          <button
            v-else-if="modelsInUse.length"
            :title="tr(allSites ? 'Show only scenes with the selected asset' : 'Show all environments')"
            :aria-pressed="!allSites"
            @click="
              allSites = !allSites;
              locationOffset = 0;
            "
          >
            <Icon :name="allSites ? 'landscape' : 'graph'" />
            {{
              allSites
                ? tr("All environments")
                : single(count, "placement") + " · " + single(modelsInUse.length, "scene")
            }}<Icon name="refresh" />
          </button>
          <span v-else>{{ tr("All environments") }} · {{ tr("No placements for this asset") }}</span>
          <div v-if="filteredSites.length > 3" class="pages">
            <button
              aria-label="Previous environments"
              :disabled="!locationOffset"
              @click="locationOffset -= 3"
            >
              ‹
            </button>
            {{ Math.floor(locationOffset / 3) + 1 }} / {{ Math.ceil(filteredSites.length / 3) }}
            <button
              aria-label="Next environments"
              :disabled="locationOffset + 3 >= filteredSites.length"
              @click="locationOffset += 3"
            >
              ›
            </button>
          </div>
        </div>
        <div class="map-sites">
          <button
            v-for="site in sites"
            :key="compactProject ? site.rows[0].id : site.base.id"
            class="site-pick"
            @click="
              compactProject
                ? openEditor(site.rows[0])
                : site.rows.length
                  ? ((area = site.base.id), show('site'))
                  : start(site.base)
            "
          >
            <div class="relief">
              <Relief
                :get-doc="site.get"
                :builds="allSites || (!modelsInUse.length && rows.length > 0) ? [] : selectionIds"
              />
            </div>
            <strong
              >{{ compactProject ? site.rows[0].name : site.base.title }}
              <Icon :name="compactProject && site.rows[0].locked ? 'lock' : 'chevron-right'" :size="13"
            /></strong>
            <small v-if="compactProject">{{ site.base.title }} · V{{ site.rows[0].n }}</small>
            <small v-else-if="site.rows.length"
              >{{ single(site.rows.length, "scene") }} · {{ single(site.count, "placement") }}</small
            >
            <small v-else>{{ tr(inBase(site.base.id) ? "Includes model" : "Start here") }}</small>
            <i
              v-if="site.rows.length ? modelsInUse.length && !allSites : inBase(site.base.id)"
              class="site-end"
            ></i>
          </button>
        </div>
        <svg v-if="lines" class="connections" aria-hidden="true"><path :d="lines" /></svg>
        <div class="shelf-base">
          <div v-if="matching.length" class="asset-rack">
            <button
              v-for="a in matching.slice(offset, offset + 6)"
              :key="a.key"
              class="asset-pick"
              :class="{ active: model === a }"
              :aria-pressed="model === a"
              :title="title(a.build)"
              @click="select(a.build)"
            >
              <div class="asset-shot" v-model-cover="a.build">
                <img v-if="cover(a.build)" :src="cover(a.build)" alt="" /><Icon
                  v-else
                  name="cube"
                  :size="32"
                />
              </div>
              <span v-if="a.versions.length > 1" class="edition">{{
                badge(a === model && current ? current : a.build)
              }}</span>
              <b>{{ galleryTitle(a.build) }}</b>
            </button>
          </div>
          <div class="pages" v-if="matching.length > 6">
            <button aria-label="Previous assets" :disabled="!offset" @click="turn(-1)">‹</button>
            {{ offset + 1 }}–{{ Math.min(offset + 6, matching.length) }} / {{ matching.length }}
            <button aria-label="Next assets" :disabled="offset + 6 >= matching.length" @click="turn(1)">
              ›
            </button>
          </div>
          <div class="map-empty" v-if="!matching.length">
            <button
              v-if="models.length"
              @click="
                q = '';
                family = '';
              "
            >
              {{ tr("No matching assets · Clear filters") }}
            </button>
            <button v-else @click="emit('add')">
              <Icon name="plus" />{{ tr("Add assets to this project") }}
            </button>
          </div>
        </div>
      </div>
      <div v-if="current && model" class="map-foot">
        <div class="map-heading">
          <div class="asset-name">
            <strong>{{ galleryTitle(model.build) }}</strong>
            <select
              v-if="model.versions.length > 1"
              aria-label="Asset version"
              :value="current.id"
              @change="chooseVersion(($event.target as HTMLSelectElement).value)"
            >
              <option v-for="v in model.versions" :key="v.id" :value="v.id">{{ badge(v) }}</option>
            </select>
          </div>
          <span
            >{{
              modelsInUse.length
                ? single(count, "placement")
                : sites.some((s) => !s.rows.length && inBase(s.base.id))
                  ? tr("Included in starting landscape")
                  : tr("No saved scene placements")
            }}<template v-if="changeSet.length">
              · {{ available.length }} {{ tr("can update")
              }}<template v-if="changeSet.length > available.length">
                · {{ changeSet.length - available.length }} {{ tr("locked") }}</template
              ></template
            ></span
          >
        </div>
        <button v-if="model.versions.length > 1" @click="emit('review', model.key, current.id)">
          <Icon name="split" />{{ tr("Compare") }}
        </button>
        <button :class="{ 'map-primary': !changeSet.length }" @click="emit('open', current.id)">
          {{ tr("Open asset") }} <Icon name="arrow-right" />
        </button>
        <button v-if="changeSet.length && eligible(current)" class="map-primary" @click="review()">
          {{ current.id === model.build.id ? tr("Review update") : tr("Switch to") + " " + badge(current) }}
          <Icon name="arrow-right" />
        </button>
      </div>
      <ProjectIntelligence v-if="current" :model="current.id" :space="group.id" :scenes="rows" :sync="sync"
        @open="emit('open',$event)" @select="traceVersion" />
    </template>
    <template v-else-if="page === 'Compositions'">
      <div class="map-row" v-for="s in visible" :key="s.id">
        <Icon name="landscape" />
        <button class="row-details" @click="openEditor(s)">
          <b>{{ s.name }} · V{{ s.n }}</b
          ><small
            >{{ s.base.title }} ·
            {{
              single(
                s.placements.reduce((n, p) => n + p.count, 0),
                "placement",
              )
            }}</small
          >
        </button>
        <button
          :aria-label="(s.locked ? 'Unlock ' : 'Lock ') + s.name"
          @click="lock(s)"
          :aria-pressed="s.locked"
        >
          <Icon name="lock" />{{ tr(s.locked ? "Locked" : "Lock") }}
        </button>
        <button @click="historyOf(s)"><Icon name="clock" />{{ tr("History") }}</button>
      </div>
      <div v-if="!visible.length" class="map-empty">
        {{
          tr(
            rows.length
              ? "No matching scenes"
              : "Start a scene with an environment and a model from this project.",
          )
        }}
      </div>
      <button class="sub-link" @click="emit('navigate', 'Scenes')">
        <Icon name="film" />{{ tr("Open film takes and camera sequences") }}
      </button>
    </template>
    <template v-else>
      <div v-for="a in pending" :key="a.key" class="map-row">
        <div class="asset-shot" v-model-cover="a.build">
          <img v-if="cover(a.build)" :src="cover(a.build)" alt="" /><Icon v-else name="cube" />
        </div>
        <div class="row-details">
          <b>{{ galleryTitle(a.build) }} · {{ badge(a.build) }}</b>
          <small
            >{{ single(affected(usage.get(a.key) || [], a.build.id).length, "scene") }}
            {{ tr("using another version") }}</small
          >
        </div>
        <button @click="emit('review', a.key, a.build.id)">{{ tr("Compare") }}</button>
        <button class="map-primary" @click="review(a)">{{ tr("Review update") }}</button>
      </div>
      <div v-if="!pending.length" class="map-empty">
        {{ tr("No newer model versions to review in project scenes.") }}
      </div>
    </template>
    <dialog
      ref="dialog"
      class="map-sheet"
      :aria-label="
        sheet === 'new'
          ? 'New scene'
          : sheet === 'update'
            ? 'Review update'
            : sheet === 'history'
              ? 'Scene history'
              : 'Environment scenes'
      "
      @click.self="!busy && dialog?.close()"
      @cancel="busy && $event.preventDefault()"
    >
      <div class="sheet-body">
        <button class="dismiss" aria-label="Close" :disabled="busy" @click="dialog?.close()">
          <Icon name="x" />
        </button>
        <div v-if="error" class="problem" role="alert">{{ error }}</div>
        <form v-if="sheet === 'new'" @submit.prevent="create">
          <h2>{{ tr("New scene") }}</h2>
          <label
            >{{ tr("Name")
            }}<input data-focus v-model="draftTitle" maxlength="90" placeholder="Untitled scene"
          /></label>
          <label
            >{{ tr("Start from")
            }}<select v-model="baseId">
              <option v-for="c in choices" :key="c.id" :value="c.id">{{ c.title }}</option>
            </select></label
          >
          <p v-if="current && inBase(baseId)" class="inherited">
            {{ galleryTitle(current) }} ·
            {{ tr("Already in this environment. Its placement and version will be kept.") }}
          </p>
          <label v-else-if="current && eligible(current)" class="check"
            ><input type="checkbox" v-model="include" /> {{ tr("Place") }} {{ galleryTitle(current) }} ·
            {{ badge(current) }}</label
          >
          <p>
            {{
              tr(
                "A new scene keeps its own copy of the environment. You can move and add models in the scene editor.",
              )
            }}
          </p>
          <button class="map-primary" :disabled="busy">
            {{ tr("Create scene") }} <Icon name="arrow-right" />
          </button>
        </form>
        <template v-else-if="sheet === 'site'">
          <h2>{{ scopeScenes[0]?.base.title }}</h2>
          <p>{{ single(scopeScenes.length, "scene") }} · {{ tr("Based on this environment") }}</p>
          <div class="map-row" v-for="s in scopeScenes" :key="s.id">
            <button class="row-details" @click="openEditor(s)">
              <b>{{ s.name }} · V{{ s.n }}</b>
            <small v-if="s.pinHash===null">{{ tr("Unverified files · open History to review") }}</small>
              <small>{{
                s.placements
                  .map((p) => p.count + " × " + (buildNames.get(p.build) || p.build))
                  .join(" · ") || tr("No placements")
              }}</small>
            </button>
            <button @click="historyOf(s)">{{ tr("History") }}</button>
            <button @click="openEditor(s)">
              {{ tr(s.locked ? "View copy" : "Open") }}<Icon name="arrow-right" />
            </button>
          </div>
        </template>
        <template v-else-if="sheet === 'history' && focusScene">
          <h2>{{ focusScene.name }}</h2>
          <div class="map-row">
            <span class="row-details">{{ tr("Scene history") }}</span>
            <button @click="lock(focusScene)" :disabled="busy">
              <Icon name="lock" />{{ tr(focusScene.locked ? "Unlock scene" : "Lock scene") }}
            </button>
          </div>
          <section v-if="rows.find(s=>s.id===focusScene?.id)?.pinHash===null">
            <p>{{ tr("This scene predates file checksums. Its original files cannot be verified. Review the current files to start a new pinned version.") }}</p>
            <p v-for="node in binding?.pins.nodes" :key="node.key">
              {{ buildNames.get(node.id)||node.id }} · {{ node.asset }} · {{ node.revision.slice(0,12) }}
            </p>
            <button :disabled="busy||focusScene.locked" @click="reviewLegacy(focusScene)">
              {{ tr(binding?"Use these current files in a new version":"Review current files") }}
            </button>
          </section>
          <div class="map-row" v-for="v in versions" :key="v.n">
            <div class="row-details">
              <b>V{{ v.n }} · {{ v.note }}</b
              ><small>{{ new Date(v.updated).toLocaleString() }}</small>
            </div>
            <span v-if="v.n === focusScene.n">{{ tr("Current") }}</span>
            <button v-else @click="restore(v.n)" :disabled="busy || focusScene.locked">
              {{ tr("Restore as new") }}
            </button>
          </div>
        </template>
        <template v-else-if="sheet === 'update' && current && model">
          <h2>{{ tr("Update") }} {{ galleryTitle(model.build) }}</h2>
          <div class="map-row">
            <div class="asset-shot" v-model-cover="current">
              <img v-if="cover(current)" :src="cover(current)" alt="" />
            </div>
            <label class="row-details"
              >{{ tr("Target version") }}
              <select
                :disabled="busy"
                :value="current.id"
                @change="chooseVersion(($event.target as HTMLSelectElement).value)"
              >
                <option v-for="p in versionChoices" :key="p.id" :value="p.id">{{ badge(p) }}</option>
              </select>
            </label>
            <button
              @click="
                dialog?.close();
                emit('review', model.key, current.id);
              "
            >
              {{ tr("Compare") }}
            </button>
          </div>
          <p>
            {{ tr("Only selected scenes get a new version. Positions and previous versions stay intact.") }}
          </p>
          <button
            v-if="available.length"
            :disabled="busy"
            class="sub-link"
            @click="
              chosenIds = chosenIds.length === available.length ? [] : available.map((u) => u.scene.id)
            "
          >
            {{ tr(chosenIds.length === available.length ? "Clear selection" : "Select unlocked") }}
          </button>
          <label v-for="u in changeSet" :key="u.scene.id" class="map-row check">
            <input
              type="checkbox"
              v-model="chosenIds"
              :value="u.scene.id"
              :disabled="u.scene.locked || busy"
            />
            <span class="row-details"
              ><b>{{ u.scene.name }} · V{{ u.scene.n }}</b>
              <small
                >{{ u.scene.base.title }} · {{ single(u.count, "placement") }} ·
                {{
                  model.versions
                    .filter((v) => u.counts.has(v.id) && v.id !== current?.id)
                    .map(badge)
                    .join(", ")
                }}
                → {{ badge(current) }}</small
              ></span
            >
            <span v-if="u.scene.locked"><Icon name="lock" /> {{ tr("Locked") }}</span>
          </label>
          <section v-if="preview" aria-live="polite">
            <h3>{{ tr("Compatibility review") }} · {{ preview.target.slice(0,12) }}</h3>
            <p>{{ tr("Static footprints and model budgets are estimates. Check terrain, motion and mesh clearance in the editor.") }}</p>
            <article v-for="r in preview.scenes" :key="r.id">
              <b>{{ rows.find(s=>s.id===r.id)?.name }} · V{{ r.n }} · {{ single(r.count,"placement") }}</b>
              <p v-if="r.blocked" class="problem">{{ r.reasons.join(" · ") }}</p>
              <p v-if="r.warnings.length">{{ r.warnings.join(" · ") }}</p>
              <p v-if="!r.blocked">{{ tr("No blocking changes found") }}</p>
              <small v-for="metric in metrics" :key="metric" style="display:block">
                {{ metric==="vram"?"Texture MB":metric }} · {{ r.before[metric]??"—" }} → {{ r.after[metric]??"—" }}
                <template v-if="r.limits[metric]"> / {{ r.limits[metric] }}</template>
              </small>
            </article>
            <p v-if="preview.blocked">{{ tr("Deselect blocked scenes or review the affected placements individually.") }}</p>
          </section>
          <button class="map-primary apply" :disabled="busy || !chosenIds.length" @click="apply">
            {{ tr(preview?.key?"Apply reviewed update to":"Check compatibility for") }} {{ single(chosenIds.length, "scene") }}
          </button>
        </template>
      </div>
    </dialog>
    <SiteEditor
      v-if="editing"
      :key="editing.scene.id"
      :initial="editing.doc"
      :projects="builds"
      :scope="scope"
      draft=""
      origin=""
      :save-version="editing.scene.locked ? undefined : saveVersion"
      :protected-copy="editing.scene.locked"
      :focus-object="editing.focus"
      @exit="
        editing = undefined;
        refresh();
      "
    />
  </section>
</template>
