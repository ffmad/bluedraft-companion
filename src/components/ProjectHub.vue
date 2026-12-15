<script setup lang="ts">
import { defineAsyncComponent, computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import Icon from "./StudioIcon.vue";
import Badge from "./VisibilityBadge.vue";
import { accessFor, assetScope, groupAccess, type Scope } from "../utils/visibility";
import HubActivity from "./HubActivity.vue";
const HubReview = defineAsyncComponent(() => import("./HubReview.vue"));
const HubSharing = defineAsyncComponent(() => import("./HubSharing.vue"));
const HubMemory = defineAsyncComponent(() => import("./HubMemory.vue"));
import { tr } from "../i18n";
import {
  buildSpace,
  emptySpace,
  title,
  cover,
  folders,
  version,
  rev,
  type SpaceState,
  type Asset,
  type SpaceProject,
} from "../utils/projectSpace";
import type { ProjectSummary as Build, WorkspaceEntry } from "../types";

import type { Source } from "../scene/library";
const HubEnvironments=defineAsyncComponent(()=>import("../environment/HubEnvironments.vue"));
const HubCapture=defineAsyncComponent(()=>import("../capture/HubCapture.vue"));
const HubScenes=defineAsyncComponent(()=>import("../scene/HubScenes.vue"));
const props = defineProps<{
  library: Build[];
  builds: Build[];
  workspaces: WorkspaceEntry[];
  connected: boolean;
  sync: number;
  sceneRevision?: number;
}>();
const emit = defineEmits<{
  state: [data: SpaceState];
  visibility: [scope: Scope];
  open: [id: string];
  activity: [id: string];
  archive: [p: Build];
  pin: [p: Build];
  setup: [];
  create: [target?: { id: string; name: string; category: string }];
  import: [];
  editor: [];
  animate:[source:Source,take?:string];
  workspace:[id:string];
  refresh: [];
}>();
const state = ref<SpaceState>(emptySpace());
const ready = ref(false),
  busy = ref(false),
  error = ref(""),
  toast = ref("");
const board = computed(() => buildSpace(props.library, props.builds, props.workspaces, state.value));
const tabs = ["Assets", "Scenes", "Environments", "Activity", "Review", "Experiments", "Sharing", "Memory"];
const pages = ["overview", "activity", "inbox", "capture", "scenes", "environments", "all", "tidy", "experiments", "archive", "library"];
const page = ref("overview"),
  projectId = ref(""),
  tab = ref("Assets"),
  folder = ref("");
const group = computed(() => board.value.projects.get(projectId.value));
const expanded = ref(new Set<string>());
const canvas = ref<HTMLElement>(),
  sidebar = ref(false);
const dialog = ref<HTMLDialogElement>(),
  modal = ref(""),
  pick = ref(""),
  name = ref("");
const asset = computed(() => board.value.assets.find((a) => a.key === pick.value && !a.build.archived));
const query = ref(""),
  filter = ref(""),
  searchInput = ref<HTMLInputElement>();
const to = ref(""),
  destination = ref(""),
  chosen = ref<string[]>([]);
const search = (str: string, q: string) =>
  q
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((term) => str.toLowerCase().includes(term));
function matches(a: Asset, q: string) {
  return search(
    [title(a.build), a.build.id, a.category, a.build.workspace, groupName(a), a.reason, ...(a.build.tags || [])].join(
      " ",
    ),
    q,
  );
}
const hits = computed(() => board.value.assets.filter((a) => matches(a, query.value)));
const sourceChoices = computed(() =>
  board.value.main.filter((a) => !a.build.pipeline?.active && matches(a, query.value)),
);
const groupName = (a: Asset) => board.value.projects.get(a.project)?.name || a.build.workspace;
const coverOf = (p: SpaceProject) =>
  p.assets
    .filter((a) => a.key === p.coverKey)
    .map((a) => cover(a.build))
    .find(Boolean) ||
  p.assets.map((a) => cover(a.build)).find((url) => url && !url.endsWith(".svg")) ||
  p.assets.map((a) => cover(a.build)).find(Boolean);
const sidebarThumb = (p: SpaceProject) =>
  page.value === "overview"
    ? coverOf(p)
    : p.assets
        .filter((a) => a.key === p.coverKey)
        .map((a) => a.build.thumbnailUrl || cover(a.build))
        .find(Boolean) ||
      p.assets.map((a) => a.build.thumbnailUrl || cover(a.build)).find((url) => url && !url.endsWith(".svg")) ||
      coverOf(p) ||
      "";
const active = computed(() => board.value.runs.filter((r) => r.build.pipeline?.active).length);
const suggested = computed(() =>
  board.value.main.filter(
    (a) =>
      a.build.study &&
      state.value.filing[a.key]?.experiment == null &&
      !a.build.pinned &&
      !a.build.published &&
      !a.build.notes &&
      !a.build.openPins &&
      !a.decisions.length &&
      !a.build.pipeline?.active &&
      !state.value.links.some((l) => l.source === a.key),
  ),
);
const inbox = computed(() => board.value.inbox.filter((a) => !group.value || a.project === projectId.value));
const experiments = computed(() => group.value?.experiments || board.value.experiments);
const categories = computed(() => folders(group.value?.assets || []));
const visible = computed(() =>
  (group.value?.assets || board.value.main).filter(
    (a) =>
      (!folder.value || a.category === folder.value || a.category.startsWith(folder.value + "/")) &&
      matches(a, filter.value),
  ),
);
const list = ref(false);
try {
  list.value = localStorage.getItem("bd:project-view") === "list";
} catch {
  /* Storage may be unavailable. */
}
watch(list, (value) => {
  try {
    localStorage.setItem("bd:project-view", value ? "list" : "grid");
  } catch {
    /* Keep the in-session view. */
  }
});
const rows = computed(() =>
  list.value
    ? [...visible.value].sort(
        (a, b) =>
          groupName(a).localeCompare(groupName(b)) ||
          a.project.localeCompare(b.project) ||
          a.category.localeCompare(b.category),
      )
    : visible.value,
);
const folderOf = (a: Asset) => ({ project: a.project, folder: a.category });
const navigation = computed(() => [
  { id: "overview", label: "Overview", icon: "grid", count: 0 },
  { id: "activity", label: "Activity", icon: "activity", count: active.value },
  { id: "inbox", label: "Review inbox", icon: "check-circle", count: board.value.inbox.length },
  { id: "capture", label: "Capture", icon: "camera", count: 0 },
  { id: "scenes", label: "Scenes", icon: "scene", count: 0 },
  { id: "environments", label: "Environments", icon: "landscape", count: 0 },
  { id: "all", label: "All assets", icon: "layers", count: board.value.main.length },
  { id: "tidy", label: "Tidy up", icon: "sparkles", count: suggested.value.length },
  { id: "experiments", label: "Experiments", icon: "graph", count: board.value.experiments.length },
  { id: "archive", label: "Archive", icon: "archive", count: board.value.archive.length },
  { id: "library", label: "Library tools", icon: "folder", count: 0 },
]);
const heading = computed(
  () => group.value?.name || tr(navigation.value.find((n) => n.id === page.value)?.label || "Projects"),
);
const browse = computed(() => page.value === "all" || (group.value && tab.value === "Assets"));
const isReview = computed(() => page.value === "inbox" || (group.value && tab.value === "Review"));
const isExperiments = computed(() => page.value === "experiments" || (group.value && tab.value === "Experiments"));
const isActivity = computed(() => page.value === "activity" || (group.value && tab.value === "Activity"));
const libraryVisible = computed(() => board.value.assets.filter((a) => !a.experiment).map((a) => a.build));
const trialGroups = computed(() => {
  const sets = new Map<string, Asset[]>();
  for (const a of experiments.value) {
    const dir = a.build.dir.split(/[/\\]/);
    const label = dir.slice(0, -1).slice(-2).join(" / ");
    if (!sets.has(label)) sets.set(label, []);
    sets.get(label)!.push(a);
  }
  return Array.from(sets);
});
let timer: number;
function notify(value: string) {
  toast.value = value;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => (toast.value = ""), 4500);
}
async function load() {
  try {
    const result = await fetch("/api/project-space", { cache: "no-store" });
    if (!result.ok) throw Error(tr("Project settings unavailable. Retry or open Library tools."));
    const incoming: SpaceState = await result.json();
    if (incoming.revision >= state.value.revision) state.value = incoming;
    ready.value = true;
    error.value = "";
  } catch (e) {
    error.value = String(e);
  }
}
watch(state, (v) => emit("state", v), { flush: "sync" });
watch(() => props.sync, load);
async function action(cmd: Record<string, unknown>) {
  if (busy.value) return;
  if (!ready.value) {
    await load();
    if (!ready.value) return;
  }
  busy.value = true;
  error.value = "";
  try {
    const result = await fetch("/api/project-space", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...cmd, revision: state.value.revision }),
    });
    const payload = await result.json();
    if (!result.ok) {
      if (result.status === 409) {
        await load();
        emit("refresh");
      }
      throw Error(payload.error || tr("Unable to save project"));
    }
    if (payload.state.revision >= state.value.revision) state.value = payload.state;
    if (dialog.value?.open) close();
    if (payload.created) project(payload.created);
    if (cmd.action === "file") chosen.value = [];
    notify(
      tr(
        (
          {
            file: "Filing updated",
            review: "Review saved",
            edit: "Project saved",
            link: "Version linked",
            unlink: "Link removed",
            create: "Project created",
          } as Record<string, string>
        )[String(cmd.action)],
      ),
    );
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
  }
}
function readLocation() {
  const qs = new URLSearchParams(location.search);
  projectId.value = qs.get("space") || "";
  const next = qs.get("section") || "overview";
  page.value = projectId.value ? "project" : pages.includes(next) ? next : "overview";
  tab.value = tabs.find((t) => t.toLowerCase() === qs.get("tab")) || "Assets";
  folder.value = projectId.value ? qs.get("folder") || "" : "";
  if (projectId.value) expanded.value.add(projectId.value);
  sidebar.value = false;
  filter.value = "";
  chosen.value = [];
  close();
  nextTick(() => canvas.value?.scrollTo(0, 0));
}
function go(section: string, id = "", tabName = "", path = "") {
  const url = new URL("/", location.origin);
  if (id) url.searchParams.set("space", id);
  else if (section !== "overview") url.searchParams.set("section", section);
  if (tabName && tabName !== "Assets") url.searchParams.set("tab", tabName.toLowerCase());
  if (path) url.searchParams.set("folder", path);
  if (url.href !== location.href) history.pushState(null, "", url);
  readLocation();
}
function project(id: string, tabName = "Assets", path = "") {
  go("project", id, tabName, path);
}
function close() {
  dialog.value?.close();
  modal.value = "";
  pick.value = "";
  query.value = "";
  chosen.value = [];
  if (ready.value) error.value = "";
}
function show(view: string, key = "") {
  sidebar.value = false;
  modal.value = view;
  pick.value = key;
  query.value = "";
  chosen.value = [];
  name.value = view === "rename" ? group.value?.name || "" : "";
  to.value = asset.value?.project || projectId.value;
  destination.value = asset.value?.category || folder.value || "General";
  if (!dialog.value?.open) dialog.value?.showModal();
  dialog.value?.scrollTo(0, 0);
  nextTick(() => {
    if (view === "search") searchInput.value?.focus();
    else dialog.value?.querySelector<HTMLInputElement>("input:not([type=checkbox])")?.focus();
  });
}
function inspect(id: string) {
  close();
  const entry = props.builds.find((build) => build.id === id);
  if (entry?.tags?.includes("environment") && !entry.archived) {
    const url = new URL("/", location.origin);
    if (group.value?.assets.some((a) => a.build.id === id)) {
      url.searchParams.set("space", group.value.id);
      url.searchParams.set("tab", "environments");
    } else url.searchParams.set("section", "environments");
    url.searchParams.set("world", id);
    history.pushState(null, "", url);
    readLocation();
    return;
  }
  emit("open", id);
}
function review(key: string) {
  show("review", key);
}
function file(keys: string[], experiment: boolean) {
  action({ action: "file", assets: keys, experiment });
}
function submitFile() {
  action({
    action: "file",
    assets: asset.value ? [asset.value.key] : chosen.value,
    project: to.value,
    category: destination.value,
    experiment: false,
  });
}
function keys(e: KeyboardEvent) {
  if (e.key === "Escape") sidebar.value = false;
  if (
    (e.metaKey || e.ctrlKey) &&
    e.key.toLowerCase() === "k" &&
    !document.querySelector("dialog[open], [role=dialog], .modal-overlay, [inert].studio-shell")
  ) {
    e.preventDefault();
    show("search");
  }
}
defineExpose({ readLocation });
readLocation();
onMounted(() => {
  if (page.value === "capture") {
    timer = window.setTimeout(() => void load(), 160);
  } else {
    void load();
  }
  window.addEventListener("popstate", readLocation);
  window.addEventListener("keydown", keys);
});
onUnmounted(() => {
  window.removeEventListener("popstate", readLocation);
  window.removeEventListener("keydown", keys);
  window.clearTimeout(timer);
});
</script>
<template>
  <div class="project-hub" :class="{ show: sidebar }">
    <button id="shade" :aria-label="tr('Close')" @click="sidebar = false" />
    <aside>
      <nav :aria-label="tr('Projects')">
        <button class="search" @click="show('search')">
          <Icon name="search" />{{ tr("Search everything") }}<span class="key end">⌘ K</span>
        </button>
        <button
          v-for="n in navigation.slice(0, 5)"
          :key="n.id"
          class="nav"
          :class="{ sel: page === n.id }"
          @click="go(n.id)"
        >
          <Icon :name="n.icon" />{{ tr(n.label) }}
          <span class="end" v-if="n.count" :class="{ mint: n.id === 'activity' }">{{ n.count }}</span>
        </button>
        <div class="group between">
          {{ tr("Projects") }}
          <button class="mini" :aria-label="tr('New project')" @click="show('new')"><Icon name="plus" /></button>
        </div>
        <div v-for="g in board.groups" :key="g.id">
          <div class="treeRoot">
            <button class="nav" :class="{ sel: g.id === projectId }" @click="project(g.id)">
              <img v-if="sidebarThumb(g)" class="thumb" :src="sidebarThumb(g)" loading="lazy" decoding="async" alt="" /><Icon v-else name="folder" />
              <b class="trim" :title="g.name">{{ g.name }}</b
              ><i v-if="g.running" class="live end" /><Icon v-else-if="g.pinned" name="pin" class="end" />
            </button>
            <Badge
              editable
              :access="groupAccess(board, { project: g.id })"
              :name="g.name"
              @edit="emit('visibility', { project: g.id })"
            />
            <button
              v-if="g.assets.length"
              class="exp"
              :aria-label="tr('Categories') + ' · ' + g.name"
              :aria-expanded="expanded.has(g.id)"
              @click="expanded.has(g.id) ? expanded.delete(g.id) : expanded.add(g.id)"
            >
              <Icon :name="expanded.has(g.id) ? 'chevron-down' : 'chevron-right'" />
            </button>
          </div>
          <div v-if="expanded.has(g.id) && g.assets.length" class="kids">
            <div class="folder-line" v-for="f in folders(g.assets)" :key="f.key">
              <button
                class="nav"
                :style="{ paddingLeft: 7 + Math.min(4, f.key.split('/').length - 1) * 10 + 'px' }"
                :class="{ sel: g.id === projectId && f.key === folder }"
                @click="project(g.id, 'Assets', f.key)"
              >
                <b class="trim" :title="f.key">{{ f.key.split("/").at(-1) }}</b
                ><span class="end">{{ f.count }}</span>
              </button>
              <Badge
                editable
                :access="groupAccess(board, { project: g.id, folder: f.key })"
                :name="f.key"
                @edit="emit('visibility', { project: g.id, folder: f.key })"
              />
            </div>
          </div>
        </div>
        <div class="rule" />
        <button
          v-for="n in navigation.slice(5)"
          :key="n.id"
          class="nav"
          :class="{ sel: page === n.id }"
          @click="go(n.id)"
        >
          <Icon :name="n.icon" />{{ tr(n.label) }} <span v-if="n.count" class="end">{{ n.count }}</span>
        </button>
      </nav>
      <div class="bottom flex">
        <Icon name="monitor" />
        <div class="grow">
          <b>{{ tr("Local workspace") }}</b>
          <p class="tiny">{{ tr(connected ? "Connected" : "Offline") }}</p>
        </div>
        <button
          class="link"
          :aria-label="tr('Register workspace')"
          :title="tr('Register workspace')"
          @click="$emit('setup')"
        >
          <Icon name="plus" />
        </button>
      </div>
    </aside>
    <div id="content" ref="canvas">
      <div class="mobileTop">
        <button class="glyphBtn" :aria-label="tr('Menu')" @click="sidebar = true"><Icon name="menu" /></button>
        <button class="link" @click="go('overview')">{{ tr("Workspace") }}</button><Icon name="chevron-right" /><span
          class="trim grow"
          >{{ heading }}</span
        >
        <button class="glyphBtn" :aria-label="tr('Search')" @click="show('search')"><Icon name="search" /></button>
      </div>
      <div v-if="error && !modal" class="alertBox row" role="alert">
        {{ error }} <button class="hub-btn" @click="load">{{ tr("Refresh") }}</button>
      </div>
      <div v-if="page === 'library'" class="libraryTools"><slot :projects="libraryVisible" /></div>
      <div v-else class="canvas">
        <div class="head">
          <div class="grow">
            <h1>{{ heading }}</h1>
            <p v-if="page === 'overview'">
              {{ board.groups.length }} {{ tr(board.groups.length === 1 ? "Project" : "projects") }} ·
              {{ board.main.length }} {{ tr(board.main.length === 1 ? "asset" : "assets") }} · {{ active }}
              {{ tr("running") }}
            </p>
            <p v-else-if="group">
              <Badge
                editable
                label
                :access="groupAccess(board, { project: group.id })"
                :name="group.name"
                @edit="emit('visibility', { project: group.id })"
              />
              · {{ group.assets.length }} {{ tr(group.assets.length === 1 ? "asset" : "assets") }} ·
              {{ categories.length }} {{ tr(categories.length === 1 ? "category" : "categories")
              }}<template v-if="group.owner"> · {{ group.owner }}</template>
            </p>
            <p v-else-if="page === 'inbox'">{{ tr("Decisions, unresolved pins and failed checks") }}</p>
            <p v-else-if="page === 'activity'">{{ tr("Recorded runs across all projects") }}</p>
            <p v-else-if="page === 'all'">{{ tr("Across all projects") }} · {{ board.main.length }}</p>
            <p v-else-if="page === 'archive'">{{ tr("Restore an archived asset to its project.") }}</p>
          </div>
          <div v-if="group" class="tool">
            <button
              class="glyphBtn"
              :aria-label="tr(group.pinned ? 'Unpin' : 'Pin')"
              :class="{ orange: group.pinned }"
              @click="action({ action: 'edit', project: group.id, pinned: !group.pinned })"
            >
              <Icon name="pin" />
            </button>
            <button class="glyphBtn" :aria-label="tr('Rename project')" @click="show('rename')">
              <Icon name="edit" />
            </button>
            <button class="hub-btn" @click="project(group.id, 'Sharing')">
              <Icon name="share" />{{ tr("Share") }}
            </button>
            <button class="hub-btn primary" @click="show('add')"><Icon name="plus" />{{ tr("Add assets") }}</button>
          </div>
          <div v-else-if="page === 'overview' || page === 'all'" class="tool">
            <button class="hub-btn" @click="show('asset')"><Icon name="cube" />{{ tr("New asset") }}</button>
            <button class="hub-btn primary" @click="show('new')"><Icon name="plus" />{{ tr("New project") }}</button>
          </div>
        </div>
        <template v-if="page === 'overview'">
          <HubActivity :board="board" overview @all="go('activity')" @inspect="$emit('activity', $event)" />
          <section v-if="board.inbox.length">
            <div class="sHead">
              <h2>
                {{ tr("Needs review") }} <span class="n">{{ board.inbox.length }}</span>
              </h2>
              <button class="link" @click="go('inbox')">{{ tr("Review inbox") }}<Icon name="chevron-right" /></button>
            </div>
            <div class="review">
              <span class="badge"><Icon :name="board.inbox[0].build.series ? 'compare' : 'alert'" /></span>
              <div class="grow">
                <h3 class="trim">{{ title(board.inbox[0].build) }}</h3>
                <p>{{ groupName(board.inbox[0]) }} · {{ tr(board.inbox[0].issue) }}</p>
              </div>
              <button class="hub-btn" @click="review(board.inbox[0].key)">
                {{ tr(board.inbox[0].build.series ? "Compare versions" : "Review") }} <Icon name="arrow-right" />
              </button>
            </div>
          </section>
          <section>
            <div class="sHead">
              <h2>{{ tr("Your projects") }}</h2>
              <button class="link" @click="go('all')">
                {{ tr("Browse all assets") }} <Icon name="chevron-right" />
              </button>
            </div>
            <div v-if="board.groups.length" class="cards">
              <button v-for="(g, idx) in board.groups" :key="g.id" class="card" @click="project(g.id)">
                <div class="cover">
                  <img v-if="coverOf(g)" :src="coverOf(g)" :loading="idx < 4 ? 'eager' : 'lazy'" decoding="async" alt="" /><Icon v-else name="folder" />
                  <span v-if="g.running" class="flag"><i class="live" />{{ g.running }} {{ tr("running") }}</span>
                  <span v-else-if="g.pinned" class="flag"><Icon name="pin" />{{ tr("Pinned") }}</span>
                </div>
                <div class="cap between">
                  <div class="grow">
                    <h3 class="trim">{{ g.name }}</h3>
                    <p>
                      {{ g.assets.length }} {{ tr(g.assets.length === 1 ? "asset" : "assets") }} ·
                      {{ folders(g.assets).length }}
                      {{ tr(folders(g.assets).length === 1 ? "category" : "categories") }}
                    </p>
                  </div>
                  <Badge :access="groupAccess(board, { project: g.id })" :name="g.name" />
                  <Icon name="chevron-right" />
                </div>
              </button>
            </div>
            <div v-else-if="ready" class="box empty">
              <Icon name="folder" />
              <h2>{{ tr("Start your first project") }}</h2>
              <button class="hub-btn sub" @click="$emit('setup')">{{ tr("Register workspace") }}</button>
            </div>
          </section>
          <section class="info">
            <Icon name="sparkles" />
            <div class="grow">
              {{ board.experiments.length }} {{ tr("items filed under Experiments") }} · {{ suggested.length }}
              {{ tr("cleanup suggestions") }}
            </div>
            <button class="link" @click="go('tidy')">{{ tr("Tidy up") }} <Icon name="chevron-right" /></button>
          </section>
        </template>
        <div v-if="page === 'project' && !group && ready" class="box empty">
          {{ tr("This project is unavailable.") }}
          <button class="hub-btn" @click="go('overview')">{{ tr("Overview") }}</button>
        </div>
        <div v-if="group" class="tabs">
          <button v-for="t in tabs" :key="t" :class="{ on: t === tab }" @click="project(group.id, t)">
            {{ tr(t) }} <span v-if="t === 'Review' && inbox.length" class="n">{{ inbox.length }}</span
            ><span v-if="t === 'Activity' && group.running" class="live" />
          </button>
        </div>
        <HubCapture v-if="page === 'capture'" />
        <HubEnvironments
          v-if="page === 'environments' || (group && tab === 'Environments')"
          :key="group?.id || ''"
          :projects="builds"
          :scope="group?.id"
          :members="group?.assets.map((a) => a.build.id)"
        />
        <HubScenes v-if="page==='scenes'||(group&&tab==='Scenes')" :assets="board.assets" :group="group?.id"
          :sync="sceneRevision||0" @open="(src,take)=>emit('animate',src,take)" @workspace="id=>emit('workspace',id)" />
        <template v-if="browse">
          <div class="row between sub asset-filters">
            <select
              v-if="group"
              class="grow"
              v-model="folder"
              :aria-label="tr('Category')"
              @change="project(group.id, 'Assets', folder)"
            >
              <option value="">{{ tr("All categories") }}</option>
              <option v-for="f in categories" :value="f.key" :key="f.key">
                {{ f.key.split("/").join(" / ") }} · {{ f.count }}
              </option>
            </select>
            <Badge
              v-if="group && folder"
              editable
              :access="groupAccess(board, { project: group.id, folder })"
              :name="folder"
              @edit="emit('visibility', { project: group.id, folder })"
            />
            <input
              type="search"
              class="grow"
              v-model="filter"
              :placeholder="tr('Filter assets')"
              :aria-label="tr('Filter assets')"
            />
            <button
              class="glyphBtn view-toggle"
              :title="tr(list ? 'Grid' : 'List')"
              :aria-label="tr(list ? 'Grid' : 'List')"
              @click="list = !list"
            >
              <Icon :name="list ? 'grid' : 'list'" />
            </button>
          </div>
          <div class="cards sub" :class="{ 'asset-list': list }">
            <template v-for="(a, index) in rows" :key="a.key">
              <div
                class="folder-heading"
                v-if="
                  list && (!index || rows[index - 1].category !== a.category || rows[index - 1].project !== a.project)
                "
              >
                <button class="link" @click="project(a.project, 'Assets', a.category)">
                  <Icon name="folder" /><span class="trim"
                    >{{ group ? "" : groupName(a) + " / " }}{{ a.category.split("/").join(" / ") }}</span
                  >
                </button>
                <Badge
                  editable
                  :access="groupAccess(board, folderOf(a))"
                  :name="a.category"
                  @edit="emit('visibility', folderOf(a))"
                />
              </div>
              <article class="card">
                <button class="cover" :aria-label="title(a.build)" @click="inspect(a.build.id)">
                  <img :src="cover(a.build)" v-if="cover(a.build)" loading="lazy" alt="" /><Icon v-else name="cube" />
                  <span v-if="a.build.pipeline?.active" class="flag"><i class="live" />{{ tr("Running") }}</span>
                  <span v-else-if="a.build.pipeline?.status === 'queued'" class="flag">{{
                    tr("Awaiting agent")
                  }}</span>
                  <span v-else-if="a.review || a.versions.length > 1" class="flag"
                    >{{ version(a.build) }} {{ a.review ? "· " + tr(a.review.verdict) : "" }}</span
                  >
                </button>
                <Badge
                  editable
                  :label="list"
                  :access="accessFor(state, assetScope(a))"
                  :name="title(a.build)"
                  @edit="emit('visibility', assetScope(a))"
                />
                <div class="cap grow">
                  <button class="titleBtn" @click="inspect(a.build.id)">
                    <h3 :title="title(a.build)">{{ title(a.build) }}</h3>
                  </button>
                  <p class="trim" :title="a.category">
                    <template v-if="list"
                      >{{ a.build.pipeline?.active ? tr("Running") : version(a.build)
                      }}{{ a.review ? " · " + tr(a.review.verdict) : "" }}</template
                    >
                    <template v-else>{{ group ? a.category.split("/").join(" › ") : groupName(a) }}</template>
                    <template v-if="a.build.summary.tris">
                      · {{ a.build.summary.tris.toLocaleString() }} {{ tr("tris") }}</template
                    >
                  </p>
                </div>
                <p v-if="a.assignment" class="assignment trim" :title="a.assignment.task">
                  {{ a.assignment.done ? "✓ " : "" }}{{ a.assignment.owner }} · {{ a.assignment.task }}
                </p>
                <div class="cardTools between">
                  <button
                    v-if="a.build.tags?.includes('environment')"
                    class="glyphBtn"
                    :aria-label="tr('Inspect terrain mesh') + ' ' + title(a.build)"
                    :title="tr('Inspect terrain mesh')"
                    @click="emit('open', a.build.id)"
                  ><Icon name="cube" /></button>
                  <button class="link" :class="{ orange: a.issue }" @click="review(a.key)">
                    <Icon :name="a.versions.length > 1 ? 'compare' : 'check-circle'" />{{
                      tr(a.versions.length > 1 ? "Compare" : "Review")
                    }}
                  </button>
                  <button
                    class="glyphBtn"
                    :aria-label="tr('Manage') + ' ' + title(a.build)"
                    @click="show('manage', a.key)"
                  >
                    <Icon name="more" />
                  </button>
                </div>
              </article>
            </template>
          </div>
          <div v-if="!visible.length" class="empty box">
            <Icon name="folder" />{{
              tr(filter || folder ? "No matching assets" : "This project has no assets yet.")
            }}
            <button v-if="filter || folder" class="link" @click="group ? project(group.id) : (filter = '')">
              {{ tr("Clear filters") }}
            </button>
          </div>
        </template>
        <HubActivity v-if="isActivity" :board="board" :scope="group?.id" @inspect="$emit('activity', $event)" />
        <HubSharing
          v-if="group && tab === 'Sharing'"
          @visibility="emit('visibility', $event)"
          :project="group"
          :key="group.id"
          :board="board"
          :busy="busy"
          @action="action"
          @go="project"
          @inspect="inspect"
          @notify="notify"
        />
        <HubMemory
          v-if="group && tab === 'Memory'"
          :project="group"
          :key="group.id"
          :board="board"
          :busy="busy"
          :revision="state.revision"
          @action="action"
          @notify="notify"
          @review="review"
          @inspect="$emit('activity', $event)"
        />
        <template v-if="isReview">
          <div class="box">
            <p v-if="!inbox.length" class="empty"><Icon name="check-circle" />{{ tr("No pending reviews") }}</p>
            <button v-for="a in inbox" :key="a.key" class="item" @click="review(a.key)">
              <img v-if="cover(a.build)" :src="cover(a.build)" loading="lazy" alt="" />
              <div class="grow">
                <h3>{{ title(a.build) }}</h3>
                <p>{{ groupName(a) }} · {{ tr(a.issue) }}</p>
                <p v-if="a.review?.note">{{ a.review.note }}</p>
              </div>
              <Badge :access="accessFor(state, assetScope(a))" :name="title(a.build)" />
              <span class="pill orange">{{ tr(a.versions.length > 1 ? "Compare" : "Review") }}</span
              ><Icon name="chevron-right" />
            </button>
          </div>
        </template>
        <template v-if="page === 'archive'">
          <div class="box">
            <p v-if="!board.archive.length" class="empty">{{ tr("Archive is empty") }}</p>
            <div v-for="a in board.archive" :key="a.build.id" class="item">
              <img v-if="cover(a.build)" :src="cover(a.build)" loading="lazy" decoding="async" alt="" />
              <button class="grow file" @click="inspect(a.build.id)">{{ title(a.build) }}</button>
              <button class="hub-btn" @click="$emit('archive', a.build)">{{ tr("Restore") }}</button>
            </div>
          </div>
        </template>
        <template v-if="page === 'tidy'">
          <div class="info">
            <Icon name="sparkles" />
            <div class="grow">
              {{
                tr(
                  "Verified output folders are grouped under Experiments. Named studies stay visible until you move them. No files are moved or deleted.",
                )
              }}
            </div>
          </div>
          <section>
            <div class="sHead section">
              <h2>
                {{ tr("Suggested studies") }} <span class="n">{{ suggested.length }}</span>
              </h2>
              <button
                v-if="suggested.length"
                class="link"
                @click="chosen = chosen.length ? [] : suggested.map((a) => a.key)"
              >
                {{ tr(chosen.length ? "Clear" : "Select all") }}
              </button>
            </div>
            <div class="box">
              <p v-if="!suggested.length" class="empty">
                <Icon name="check-circle" />{{ tr("No remaining suggestions") }}
              </p>
              <label v-for="a in suggested" :key="a.key" class="item file">
                <input type="checkbox" :value="a.key" v-model="chosen" />
                <div class="grow">
                  <h3>{{ title(a.build) }}</h3>
                  <p>{{ groupName(a) }} · {{ tr(a.reason) }}</p>
                </div>
                <button class="link" type="button" @click.prevent="inspect(a.build.id)">
                  {{ tr("Inspect") }}<Icon name="external-link" />
                </button>
              </label>
            </div>
            <div v-if="suggested.length" class="action">
              <button class="hub-btn" :disabled="busy || !chosen.length" @click="file(chosen, false)">
                {{ tr("Keep visible") }}
              </button>
              <button class="hub-btn primary" :disabled="busy || !chosen.length" @click="file(chosen, true)">
                {{ tr("Move to Experiments") }} · {{ chosen.length }}
              </button>
            </div>
          </section>
          <section class="box">
            <button class="item" @click="go('experiments')">
              <Icon name="graph" />
              <div class="grow">
                <h3>{{ tr("Experiments") }} · {{ board.experiments.length }}</h3>
                <p>{{ tr("Inspect generated outputs or restore them individually.") }}</p>
              </div>
              <Icon name="chevron-right" />
            </button>
          </section>
        </template>
        <template v-if="isExperiments">
          <div class="sHead">
            <h2>
              {{ tr("Filed outputs") }} <span class="n">{{ experiments.length }}</span>
            </h2>
            <button v-if="chosen.length" class="hub-btn primary" :disabled="busy" @click="file(chosen, false)">
              {{ tr("Restore") }} · {{ chosen.length }}
            </button>
          </div>
          <p class="small">
            {{ tr("Each item stays in its original folder. Restore it to include it in the main library.") }}
          </p>
          <details
            v-for="[label, items] in trialGroups"
            :key="label"
            class="box sub"
            :open="items.some((a) => a.build.benchmark) || trialGroups.length === 1"
          >
            <summary class="details">{{ label }} · {{ items.length }}</summary>
            <div class="item" v-for="a in items" :key="a.key">
              <input type="checkbox" :aria-label="title(a.build)" v-model="chosen" :value="a.key" />
              <button class="grow file" @click="inspect(a.build.id)">
                <div class="grow">
                  <h3>{{ title(a.build) }}</h3>
                  <p>{{ groupName(a) }} · {{ tr(a.reason) }}</p>
                  <p v-if="a.build.benchmark" :class="{ orange: a.build.benchmark.targetPassed === false }">
                    {{ a.build.benchmark.trials }} {{ tr("trials") }} ·
                    {{
                      tr(
                        a.build.benchmark.targetPassed == null
                          ? "Comparison"
                          : a.build.benchmark.targetPassed
                            ? "Target passed"
                            : "Target missed",
                      )
                    }}
                    <template v-if="a.build.benchmark.ms">
                      · {{ (a.build.benchmark.ms / 1000).toFixed(1) }} s</template
                    >
                  </p>
                </div>
              </button>
              <button class="hub-btn" :disabled="busy" @click="file([a.key], false)">{{ tr("Restore") }}</button>
            </div>
          </details>
        </template>
      </div>
    </div>

    <dialog
      ref="dialog"
      :class="{ big: modal === 'review' || modal === 'add' }"
      @click.self="close"
      @cancel="close"
      aria-labelledby="hubDialogTitle"
    >
      <div class="inner">
        <button class="glyphBtn close" :aria-label="tr('Close')" @click="close"><Icon name="x" /></button>
        <div v-if="modal === 'search'">
          <h2 id="hubDialogTitle">{{ tr("Search everything") }}</h2>
          <input
            ref="searchInput"
            class="wide sub"
            type="search"
            v-model="query"
            :placeholder="tr('Search projects, assets, categories…')"
            @keydown.enter="hits.length === 1 && inspect(hits[0].build.id)"
          />
          <div id="hits">
            <button
              v-for="g in board.groups.filter((g) => search(g.name, query))"
              :key="g.id"
              class="item"
              @click="project(g.id)"
            >
              <Icon name="folder" /><strong class="grow">{{ g.name }}</strong
              ><span class="tiny">{{ tr("Project") }}</span>
            </button>
            <button v-for="a in hits" :key="a.build.id" class="item" @click="inspect(a.build.id)">
              <img v-if="cover(a.build)" :src="cover(a.build)" alt="" loading="lazy" />
              <div class="grow">
                <strong>{{ title(a.build) }}</strong>
                <p>
                  {{ groupName(a) }} ·
                  {{ a.build.archived ? tr("Archive") : a.experiment ? tr("Experiments") : a.category }}
                </p>
              </div>
            </button>
            <p v-if="!hits.length && !board.groups.some((g) => search(g.name, query))" class="empty">
              {{ tr("No results") }}
            </p>
          </div>
        </div>
        <form
          v-else-if="modal === 'new' || modal === 'rename'"
          @submit.prevent="action({ action: modal === 'new' ? 'create' : 'edit', project: group?.id, name })"
        >
          <h2 id="hubDialogTitle">{{ tr(modal === "new" ? "New project" : "Rename project") }}</h2>
          <label class="lab">{{ tr("Project name") }}<input maxlength="90" v-model="name" required /></label>
          <p class="note">{{ tr("Group assets from multiple folders without moving their files.") }}</p>
          <div class="action">
            <button
              v-if="modal === 'new'"
              type="button"
              class="link"
              @click="
                close();
                $emit('setup');
              "
            >
              {{ tr("Register workspace") }}
            </button>
            <button class="hub-btn primary" :disabled="!ready || busy || !name.trim()">
              {{ tr(modal === "new" ? "Create project" : "Save") }}
            </button>
          </div>
        </form>
        <template v-else-if="modal === 'asset'">
          <h2 id="hubDialogTitle">{{ tr("New asset") }}</h2>
          <div class="box sub">
            <button
              class="item"
              @click="
                close();
                $emit('create');
              "
            >
              <Icon name="sparkles" />{{ tr("New asset brief") }}
            </button>
            <button
              class="item"
              @click="
                close();
                $emit('editor');
              "
            >
              <Icon name="blueprint" />{{ tr("Open editor") }}
            </button>
            <button
              class="item"
              @click="
                close();
                $emit('import');
              "
            >
              <Icon name="upload" />{{ tr("Open .bdproject") }}
            </button>
            <button class="item" @click="go('library')"><Icon name="folder" />{{ tr("Library tools") }}</button>
          </div>
        </template>
        <template v-else-if="modal === 'review' && asset">
          <HubReview
            :access="accessFor(state, assetScope(asset))"
            :asset="asset"
            :busy="busy"
            @inspect="inspect"
            @review="action"
          />
        </template>
        <template v-else-if="modal === 'manage' && asset">
          <h2 id="hubDialogTitle">{{ title(asset.build) }}</h2>
          <p class="small sub">
            {{ groupName(asset) }} · {{ asset.category }} · {{ asset.versions.length }} {{ tr("versions") }}
          </p>
          <div class="box sub">
            <button
              v-if="cover(asset.build)"
              class="item"
              @click="action({ action: 'edit', project: asset.project, coverKey: asset.key })"
            >
              <Icon name="image" />{{ tr("Use as project cover") }}
            </button>
            <button class="item" @click="review(asset.key)">
              <Icon name="compare" />{{ tr("Review and compare") }}
            </button>
            <button class="item" @click="show('move', asset.key)">
              <Icon name="folder" />{{ tr("Change project or category") }}
            </button>
            <button
              class="item"
              @click="
                show('link', asset.key);
                to = '';
              "
            >
              <Icon name="link" />{{ tr("Link to another project") }}
            </button>
            <button
              class="item"
              @click="
                $emit('pin', asset.build);
                close();
              "
            >
              <Icon name="pin" />{{ tr(asset.build.pinned ? "Unpin" : "Pin") }}
            </button>
            <button
              v-if="!asset.build.pinned && !asset.build.published"
              class="item"
              :disabled="busy"
              @click="file([asset.key], true)"
            >
              <Icon name="graph" />{{ tr("Move to Experiments") }}
            </button>
            <button
              v-if="
                !asset.versions.some((p) => p.pipeline?.active) &&
                !state.links.some((l) => l.source === asset?.key) &&
                (!asset.assignment || asset.assignment.done)
              "
              class="item"
              @click="
                $emit('archive', asset.build);
                close();
              "
            >
              <Icon name="archive" />{{ tr("Archive") }}
            </button>
          </div>
          <button
            v-if="state.filing[asset.key]"
            class="link sub"
            @click="action({ action: 'file', assets: [asset.key], reset: true })"
          >
            {{ tr("Reset automatic filing") }}
          </button>
        </template>
        <form
          v-else-if="modal === 'add' || modal === 'move' || modal === 'link'"
          @submit.prevent="
            modal === 'link' && asset
              ? action({ action: 'link', asset: asset.key, project: to, revisionId: rev(asset.build) })
              : submitFile()
          "
        >
          <h2 id="hubDialogTitle">
            {{
              tr(modal === "add" ? "Add assets" : modal === "link" ? "Link version" : "Change project or category")
            }}
          </h2>
          <p v-if="asset" class="small sub">{{ title(asset.build) }} · {{ version(asset.build) }}</p>
          <label v-if="modal !== 'add'" class="lab"
            >{{ tr("Destination project") }}
            <select v-model="to" required>
              <option value="" disabled>{{ tr("Choose a project") }}</option>
              <option
                v-for="g in board.groups.filter((g) => modal !== 'link' || g.id !== asset?.project)"
                :key="g.id"
                :value="g.id"
              >
                {{ g.name }}
              </option>
            </select>
          </label>
          <label v-if="modal !== 'link'" class="lab"
            >{{ tr("Category path") }}
            <input
              v-model="destination"
              list="folders"
              required
              maxlength="180"
              placeholder="Category / Subcategory"
            />
            <datalist id="folders">
              <option v-for="f in folders(board.projects.get(to)?.assets || [])" :key="f.key" :value="f.key" />
            </datalist>
          </label>
          <template v-if="modal === 'add'">
            <button
              v-if="group"
              type="button"
              class="hub-btn sub"
              @click="
                $emit('create', { id: group.id, name: group.name, category: destination });
                close();
              "
            >
              <Icon name="plus" />{{ tr("Start a new asset here") }}
            </button>
            <h3>{{ tr("Move existing assets") }}</h3>
            <input type="search" v-model="query" class="wide sub" :placeholder="tr('Filter assets')" />
            <div class="pickList box sub">
              <label v-for="a in sourceChoices" :key="a.key" class="item file"
                ><input type="checkbox" :value="a.key" v-model="chosen" />
                <img v-if="cover(a.build)" :src="cover(a.build)" loading="lazy" alt="" />
                <div class="grow">
                  <strong>{{ title(a.build) }}</strong>
                  <p>{{ groupName(a) }} · {{ a.category }}</p>
                </div>
              </label>
              <p v-if="!sourceChoices.length" class="empty">{{ tr("No matching assets") }}</p>
            </div>
          </template>
          <p class="note">
            {{
              tr(
                modal === "link"
                  ? "Pin this version as a dependency. Future updates need acceptance."
                  : "This changes the project assignment in Companion. Files stay where they are. Use Sharing for linked copies.",
              )
            }}
          </p>
          <div class="action">
            <button class="hub-btn primary" :disabled="busy || !to || (modal === 'add' && !chosen.length)">
              {{ tr(modal === "link" ? "Link version" : "Move") }} · {{ asset ? 1 : chosen.length }}
            </button>
          </div>
        </form>
        <p v-else>{{ tr("This asset is no longer available.") }}</p>
        <p v-if="error" role="alert" class="alertBox">{{ error }}</p>
      </div>
    </dialog>
    <div v-if="toast" class="toast" role="status">{{ toast }}</div>
  </div>
</template>
<style src="../project-hub.css"></style>
