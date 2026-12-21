<script setup lang="ts">
import { defineAsyncComponent, computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import {galleryCover as cover, galleryTitle, recentGallery, vModelCover} from "../utils/gallery";
import Icon from "./StudioIcon.vue";
import Badge from "./VisibilityBadge.vue";
import { accessFor, assetScope, groupAccess, type Scope } from "../utils/visibility";
import ModelChecks from "./ModelChecks.vue";
import HubActivity from "./HubActivity.vue";
const ModelPreview=defineAsyncComponent(()=>import("./ModelPreview.vue"));
const HubReview = defineAsyncComponent(() => import("./HubReview.vue"));
const HubSharing = defineAsyncComponent(() => import("./HubSharing.vue"));
const HubMemory = defineAsyncComponent(() => import("./HubMemory.vue"));
import { tr } from "../i18n";
import {
  buildSpace,
  emptySpace,
  title,

  folders,
  version,
  timeOf,
  nextBuildStep,
  rev,
  type SpaceState,
  type Asset,
  type SpaceProject,
} from "../utils/projectSpace";
import type { ProjectSummary as Build, WorkspaceEntry, RefImageEntry } from "../types";

import type { Source } from "../scene/library";
const HubEnvironments=defineAsyncComponent(()=>import("../environment/HubEnvironments.vue"));
const HubCapture=defineAsyncComponent(()=>import("../capture/HubCapture.vue"));
import { prefersCollection, projectTitle } from "../project/collection";
const CollectionDesk=defineAsyncComponent(()=>import("../project/CollectionDesk.vue"));
const ProjectMap=defineAsyncComponent(()=>import("../project/ProjectMap.vue"));
const HubScenes=defineAsyncComponent(()=>import("../scene/HubScenes.vue"));
const props = defineProps<{
  draft?:import("../utils/homeDraft").HomeDraft;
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
  open: [id: string, style?: string];
  activity: [id: string];
  compose: [];
  archive: [p: Build];
  pin: [p: Build];
  organize: [id: string];
  setup: [];
  brain: [photos?: boolean];
  system: [];
  editorial: [];
  human: [];
  structures: [];
  create: [target?: { id: string; name: string; category: string }];
  import: [];
  editor: [];
  animate:[source:Source,take?:string];
  workspace:[id:string];
  refresh: [];
}>();
const state = ref<SpaceState>(emptySpace());
const workspacesOpen = ref(true);
function workspaceLabel(g: SpaceProject) {
  return board.value.groups.some(other => other.id !== g.id && other.name === g.name)
    ? g.name + " · " + g.id : projectTitle(g);
}
const ready = ref(false),
  busy = ref(false),
  error = ref(""),
  toast = ref("");
const board = computed(() => buildSpace(props.library, props.builds, props.workspaces, state.value));
const tabs = ["Map", "Collection", "Sets", "Assets", "Environments", "Compositions", "Updates", "Scenes", "Review", "Activity", "Experiments", "Sharing", "Memory"];
const mapIcons:Record<string,string>={Collection:'cube', Sets:'layers', Map:'graph', Assets:'cube', Environments:'landscape', Compositions:'layers', Updates:'refresh', Scenes:'film', Review:'shield', Activity:'clock', Experiments:'sparkles', Sharing:'share', Memory:'brain'};
const tabTitle = (tab:string) => ({"Sets":"Studio scenes", "Map":"Project map", "Compositions":"Scenes","Scenes":"Film takes"} as Record<string,string>)[tab] || tab;
const pages = ["overview", "activity", "inbox", "checks", "capture", "scenes", "environments", "all", "tidy", "experiments", "archive", "library"];
const page = ref("overview"),
  projectId = ref(""),
  routeTab = ref(""),
  folder = ref("");
const recent=computed(()=>recentGallery(board.value.main));
const featuredId=ref("");
const shelf=ref("Recent");
const shelves=computed(()=>["Recent","Pinned","Review","Workspaces"].map(label=>({
  label, count:label==="Pinned"?board.value.main.filter(a=>a.build.pinned).length:
    label==="Review"?board.value.inbox.length:label==="Workspaces"?board.value.groups.length:0
})));
const resume=computed(()=>recent.value.find(a=>a.build.id===featuredId.value) || recent.value[0]);
const shelfItems=computed(()=>shelf.value==="Pinned"?board.value.main.filter(a=>a.build.pinned):
  shelf.value==="Review"?board.value.inbox:recent.value.filter(a=>a.key!==resume.value?.key).slice(0,8));
const preview=ref<Build>();
function previewModel(model:Build){
  preview.value=model;
  show("preview");
}
const selecting=ref(false);
function selectMode(on:boolean){
  selecting.value=on;
  chosen.value=[];
}
function moveSelection(){
  const keys=chosen.value.slice();
  show("move");
  chosen.value=keys;
}
function stepHero(direction:number){
  const items=recent.value;
  featuredId.value=items[(items.findIndex(a=>a.build.id===resume.value?.build.id)+items.length+direction)%items.length]?.build.id || "";
}
function previewable(b:Build) {
  return b.primaryGlbUrl && !b.tags?.includes("environment") && !b.pipeline?.active;
}
const sortBy=ref("Workspace");
const facet=ref("All");
function restorePreferences(){
  try {
    const sort=localStorage.getItem("bd:library-sort");
    if(sort && ["Workspace","Latest","Name"].includes(sort)) sortBy.value=sort;
  } catch {}
}
restorePreferences();
watch(sortBy,v=>{try{localStorage.setItem("bd:library-sort",v)}catch{}});

const showAllPending = ref(false);
const pending = computed(() => board.value.runs
  .filter(({build})=>!build.archived && !build.pipeline?.active && nextBuildStep(build))
  .sort((a,b)=>Number(b.build.pipeline?.status==="paused")-Number(a.build.pipeline?.status==="paused")));

// Thumbnails can be reference photos. Prefer a saved render from this revision.
function sourceLabel(url:string){
  if(/\/refs\//i.test(url))return tr("Reference");
  if(/\.svg(?:\?|$)/i.test(url))return tr("Blueprint");
  return "";
}
const heroRender = ref("");
const featureArt = computed(()=>{
  const image=resume.value && cover(resume.value.build);
  return image?.startsWith("data:")?image:heroRender.value || image;
});
watch(() => page.value === "overview" && resume.value ? rev(resume.value.build) : null, async (revision,_,cleanup)=>{
  heroRender.value="";
  if(!revision || !resume.value)return;
  const build=resume.value.build;
  if(cover(build).startsWith("data:")||cover(build).includes("/studio-cover_"))return;
  const ctrl=new AbortController();
  cleanup(()=>ctrl.abort());
  try {
    const res=await fetch("/api/project/"+encodeURIComponent(build.id),{signal:ctrl.signal});
    if(!res.ok)return;
    const {renders=[]}=await res.json() as {renders?:RefImageEntry[]};
    const stills=renders.filter(r=>r.kind!=="sheet" && r.kind!=="debug" && !/section|explod|contact|macro|wireframe/i.test(r.name));
    const hero=stills.find(r=>r.kind==="hero" || /hero|beauty/i.test(r.name)) || stills[0];
    if(!ctrl.signal.aborted && hero)heroRender.value=hero.url+(hero.mtimeMs?"?t="+hero.mtimeMs:"");
  } catch { /* Catalog artwork remains available if no render can be read. */ }
},{immediate:true});
const group = computed(() => board.value.projects.get(projectId.value));
// The catalog suggests a starting view. A creator can override it per workspace.
const preferredHome=ref("");
const homeKey=(id:string)=>"bd:project-home:"+id;
watch(projectId,id=>{
  try{preferredHome.value=localStorage.getItem(homeKey(id))||""}catch{preferredHome.value=""}
},{immediate:true});
const isCollection = computed(()=>preferredHome.value?preferredHome.value==="Collection":prefersCollection(group.value));
function setHome(){
  if(!group.value)return;
  const mode=tab.value;
  if(mode!=="Collection"&&mode!=="Map")return;
  try{localStorage.setItem(homeKey(group.value.id),mode)}
  catch{notify("This browser could not save the preference.");return}
  preferredHome.value=mode;
  notify(navLabel(mode)+" will open first here.");
}
const tab = computed(()=>routeTab.value || (isCollection.value?"Collection":"Map"));
const projectTabs = computed(()=>isCollection.value
  ? ["Collection","Sets","Scenes","Review","Activity","Sharing","Memory"] : tabs);
const extraTabs = ["Assets","Map","Environments","Compositions","Updates","Experiments"];
const navLabel=(t:string)=>isCollection.value ? ({"Sets":"Scenes","Assets":"Manage assets","Compositions":"World scenes"} as Record<string,string>)[t] || tabTitle(t) : tabTitle(t);
const updateCount=ref<number>();
watch(projectId,()=>{updateCount.value=undefined});
const projectFamilies=computed(()=>{
  const counts=new Map<string,number>();
  for(const a of group.value?.assets||[])counts.set(a.category,(counts.get(a.category)||0)+1);
  return [...counts].sort(([a],[b])=>a.localeCompare(b));
});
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
        .map((a) => cover(a.build))
        .find(Boolean) ||
      p.assets.map((a) => cover(a.build)).find((url) => url && !url.endsWith(".svg")) ||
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
const triage=ref("All");
function queueGroup(a:Asset){
  if(a.issue==="Build failed"||a.issue.includes("check failed"))return "Failed";
  if(a.issue==="Ready for review"||a.issue==="Review requested")return "Ready";
  if(a.issue==="Compare versions")return "Versions";
  if(a.issue==="Manufacturing advisory")return "Advisories";
  return "Changes";
}
function reviewAction(a:Asset){
  if(a.issue==="Build failed")emit("activity",a.build.id);
  else review(a.key,a.build.id);
}
const inbox = computed(() => board.value.inbox.filter((a) => !group.value || a.project === projectId.value));
const queueTabs=computed(()=>["All","Failed","Ready","Changes","Versions","Advisories"].map(label=>({
  label,count:label==="All"?inbox.value.length:inbox.value.filter(a=>queueGroup(a)===label).length
})).filter(t=>t.count||t.label==="All"));
const queue=computed(()=>inbox.value.filter(a=>triage.value==="All" || queueGroup(a)===triage.value));
watch(queueTabs,tabs=>{if(!tabs.some(t=>t.label===triage.value))triage.value="All"});
const experiments = computed(() => group.value?.experiments || board.value.experiments);
const categories = computed(() => folders(group.value?.assets || []));
const visible = computed(() =>
  (group.value?.assets || board.value.main).filter(
    (a) =>
      (!folder.value || a.category === folder.value || a.category.startsWith(folder.value + "/")) &&
      matches(a, filter.value) && (facet.value==="All" || (facet.value==="Pinned"?a.build.pinned:a.issue)),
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
  sortBy.value==="Latest"?[...visible.value].sort((a,b)=>timeOf(b.build)-timeOf(a.build)):
  sortBy.value==="Name"?[...visible.value].sort((a,b)=>title(a.build).localeCompare(title(b.build),undefined,{numeric:true})):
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
  { id: "overview", label: "Projects", icon: "grid", count: 0 },
  { id: "activity", label: "Activity", icon: "activity", count: active.value },
  { id: "inbox", label: "Review", icon: "check-circle", count: board.value.inbox.length },
  { id: "capture", label: "Capture", icon: "camera", count: 0 },
  { id: "scenes", label: "Scenes", icon: "scene", count: 0 },
  { id: "environments", label: "Environments", icon: "landscape", count: 0 },
  { id: "all", label: "Models", icon: "layers", count: board.value.main.length },
  { id: "tidy", label: "Tidy up", icon: "sparkles", count: suggested.value.length },
  { id: "experiments", label: "Experiments", icon: "graph", count: board.value.experiments.length },
  { id: "archive", label: "Archive", icon: "archive", count: board.value.archive.length },
  { id: "library", label: "Library tools", icon: "folder", count: 0 },
]);
const heading = computed(
  () => group.value ? workspaceLabel(group.value) : page.value==="checks" ? tr("Review") : tr(navigation.value.find((n) => n.id === page.value)?.label || "Projects"),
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
    if (cmd.action === "file") selectMode(false);
    notify(
      tr(
        (
          {
            file: "Filing updated",
            review: "Review saved",
            edit: "Workspace saved",
            link: "Version linked",
            unlink: "Link removed",
            create: "Workspace created",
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
  routeTab.value = tabs.find((t) => t.toLowerCase() === qs.get("tab")) || (qs.has("folder")?"Assets":"");
  folder.value = projectId.value ? qs.get("folder") || "" : "";
  if (projectId.value) expanded.value.add(projectId.value);
  sidebar.value = false;
  filter.value = "";
  selecting.value=false;
  facet.value="All";
  shelf.value="Recent";
  triage.value="All";
  featuredId.value="";
  chosen.value = [];
  close();
  nextTick(() => canvas.value?.scrollTo(0, 0));
}
function go(section: string, id = "", tabName = "", path = "") {
  const url = new URL("/", location.origin);
  if (id) {
    url.searchParams.set("space", id);
    if(id===projectId.value && ["Collection","Sets"].includes(tabName) && ["Collection","Sets"].includes(tab.value)){
      const before=new URLSearchParams(location.search);
      for(const key of ["model","style","category"])if(before.has(key))url.searchParams.set(key,before.get(key)!);
    }
  }
  else if (section==="overview") url.searchParams.set("create","0");
  else if (section !== "overview") url.searchParams.set("section", section);
  if (tabName) url.searchParams.set("tab", tabName.toLowerCase());
  if (path) url.searchParams.set("folder", path);
  if (url.href !== location.href) history.pushState(null, "", url);
  readLocation();
}
function project(id: string, tabName = "", path = "") {
  go("project", id, tabName, path);
}
function close() {
  dialog.value?.close();
  modal.value = "";
  preview.value=undefined;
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
    else if(view==="asset")dialog.value?.querySelector<HTMLButtonElement>(".create-list button")?.focus();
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
  if (entry && nextBuildStep(entry)) {
    emit("activity", id);
    return;
  }
  emit("open", id);
}
const reviewId=ref<string>();
function review(key: string, id?: string) {
  reviewId.value=id;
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
  if(e.key==="Escape" && dialog.value?.open && !busy.value){e.preventDefault();close();return}
  if (e.key === "Escape") {sidebar.value = false;if(!modal.value) selectMode(false)}
  if(document.querySelector("dialog[open],.modal-backdrop")) return;
  if (
    (e.metaKey || e.ctrlKey) &&
    e.key.toLowerCase() === "k" &&
    !document.querySelector("dialog[open], [role=dialog], .modal-overlay, [inert].studio-shell")
  ) {
    e.preventDefault();
    show("search");
  }
}
function snapshot() {
  return { triage:triage.value,shelf:shelf.value, facet:facet.value, featuredId:featuredId.value, url: location.pathname + location.search, top: canvas.value?.scrollTop || 0, filter: filter.value, label: heading.value };
}
function restore(top: number, query: string, origin?:Partial<ReturnType<typeof snapshot>>) {
  triage.value=origin?.triage||"All";
  shelf.value=origin?.shelf || "Recent";
  facet.value=origin?.facet || "All";
  featuredId.value=origin?.featuredId || "";
  filter.value = query;
  const scroll = () => nextTick(() => canvas.value?.scrollTo(0, top));
  if (ready.value) void scroll();
  else watch(ready, scroll, { once: true });
}
defineExpose({ openScenes:()=>go("scenes"), readLocation, snapshot, restore, search: () => show("search") });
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
  <div class="project-hub atelier" :class="{ show: sidebar, overview:page==='overview', 'inside-project':!!group, mapping:group && ['Map','Compositions','Updates'].includes(tab) }">
    <button id="shade" :aria-label="tr('Close')" @click="sidebar = false" />
    <aside>
      <nav v-if="group" class="inside-nav" :aria-label="tr('Project navigation')">
        <button class="nav back-projects" @click="go('overview')"><Icon name="arrow-left"/>{{tr("Projects")}}</button>
        <div class="rule"/>
        <template v-for="t in projectTabs" :key="t">
          <div class="rule" v-if="t===(isCollection?'Review':'Scenes')"/>
          <button class="nav" :class="{sel:tab===t&&!folder}" :aria-current="tab===t&&!folder?'page':undefined" @click="project(group.id,t)">
            <Icon :name="mapIcons[t]"/>{{tr(navLabel(t))}}
            <span v-if="t==='Review'&&inbox.length" class="end">{{inbox.length}}</span>
            <span v-if="t==='Assets'" class="end">{{group.assets.length}}</span>
            <span v-if="t==='Updates' && updateCount" class="end">{{updateCount}}</span>
          </button>
        </template>
        <details v-if="isCollection" class="project-extras" :open="extraTabs.includes(tab)">
          <summary>{{tr("More tools")}}</summary>
          <button v-for="t in extraTabs" :key="t" class="nav" :class="{sel:tab===t}" @click="project(group.id,t)"><Icon :name="mapIcons[t]"/>{{tr(navLabel(t))}}</button>
        </details>
        <template v-else>
        <div class="group">{{tr("Asset families")}}</div>
        <button v-for="[cat,total] in projectFamilies" :key="cat" class="nav"
          :title="cat" :class="{sel:tab==='Assets'&&folder===cat}" @click="project(group.id,'Assets',cat)">
          <Icon name="folder"/><span class="trim">{{cat.split('/').at(-1)}}</span><span class="end">{{total}}</span>
        </button>
        </template>
      </nav>
      <nav v-else :aria-label="tr('Projects')">
        <button
          v-for="n in navigation.slice(0, 3)"
          :key="n.id"
          class="nav"
          :class="{ sel: page === n.id || (n.id==='inbox' && page==='checks') }"
          @click="go(n.id)"
        >
          <Icon :name="n.icon" />{{ tr(n.label) }}
          <span class="end" v-if="n.count" :class="{ mint: n.id === 'activity' }">{{ n.count }}</span>
        </button>
        <div class="group">{{ tr("Library") }}</div>
        <button v-for="n in [navigation[6], navigation[4], navigation[5]]" :key="n.id"
          class="nav" :class="{ sel: page === n.id || (n.id==='all' && (isExperiments || page==='archive')) }" @click="go(n.id)">
          <Icon :name="n.icon" />{{ tr(n.label) }}<span v-if="n.count" class="end">{{ n.count }}</span>
        </button>
        <button class="nav" @click="sidebar=false;emit('editorial')"><Icon name="film"/>{{tr('Editorial Studio')}}</button>
        <button class="nav" @click="sidebar=false;emit('human')"><Icon name="walk"/>{{tr('Human Studio')}}</button>
        <button class="nav" @click="sidebar=false;emit('structures')"><Icon name="structure"/>{{tr('Structures')}}</button>
        <button class="nav" @click="emit('brain')"><Icon name="brain" />{{ tr("Design Brain") }}</button>
        <button class="group between workspace-toggle" :aria-expanded="workspacesOpen" @click="workspacesOpen=!workspacesOpen">
          {{ tr("Workspaces") }} · {{ board.groups.length }}<Icon :name="workspacesOpen?'chevron-down':'chevron-right'" />
        </button>
        <template v-if="workspacesOpen">
        <div v-for="g in board.groups" :key="g.id">
          <div class="treeRoot">
            <button class="nav" :class="{ sel: g.id === projectId }" @click="project(g.id)">
              <img v-if="sidebarThumb(g)" class="thumb" :src="sidebarThumb(g)" loading="lazy" decoding="async" alt="" /><Icon v-else name="folder" />
              <b class="trim" :title="workspaceLabel(g)">{{ workspaceLabel(g) }}</b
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
        </template>
        <div class="rule" />
        <button class="nav" :class="{sel:page==='capture'}" @click="go('capture')"><Icon name="camera" />{{ tr("Capture") }}</button>
        <button v-for="n in navigation.filter(n=>['tidy','library'].includes(n.id))" :key="n.id" class="nav" :class="{sel:page===n.id}" @click="go(n.id)">
          <Icon :name="n.icon" />{{ tr(n.label) }}<span v-if="n.count" class="end">{{n.count}}</span>
        </button>
      </nav>
      <div class="bottom flex">
        <button class="nav" @click="emit('system')"><Icon name="wrench" />{{tr("Settings")}}</button>
        <button class="glyphBtn" :aria-label="tr('Link Workspace')" :title="tr('Link Workspace')" @click="emit('setup')"><Icon name="link"/></button>
      </div>
    </aside>
    <div id="content" ref="canvas">
      <div class="mobileTop">
        <button class="glyphBtn" :aria-label="tr('Menu')" @click="sidebar = true"><Icon name="menu" /></button>
        <template v-if="page!=='overview'"><button class="link" @click="go('overview')">{{ tr("Projects") }}</button><Icon name="chevron-right" /></template><span
          class="trim grow"
          >{{ page==="overview"?tr("Projects"):heading }}</span
        >

      </div>
      <div v-if="error && !modal" class="alertBox row" role="alert">
        {{ error }} <button class="hub-btn" @click="load">{{ tr("Refresh") }}</button>
      </div>
      <div v-if="page === 'library'" class="libraryTools"><slot :projects="libraryVisible" /></div>
      <div v-else class="canvas">
        <div class="head" :class="{'home-head':page==='overview'||page==='all'}">
          <div class="grow">
            <button v-if="group" class="link trail" @click="go('overview')"><Icon name="arrow-left"/>{{tr('Projects')}}</button>
            <h1>{{ heading }}</h1>
            <p v-if="page === 'overview' && board.groups.length">
              {{ board.groups.length }} {{ tr(board.groups.length === 1 ? "workspace" : "workspaces") }} ·
              {{ board.main.length }} {{ tr(board.main.length === 1 ? "model" : "models") }}
              <button v-if="board.experiments.length" class="link" @click="go('experiments')">· {{board.experiments.length}} {{tr('experiments')}}</button><template v-if="active"> · {{ active }} {{ tr("running") }}</template>
            </p>
            <p v-else-if="group">
              <Badge
                editable
                label
                :access="groupAccess(board, { project: group.id })"
                :name="group.name"
                @edit="emit('visibility', { project: group.id })"
              />
              · {{ group.assets.length }} {{ tr(group.assets.length === 1 ? "asset" : "assets") }}<template v-if="group.owner"> · {{ group.owner }}</template>
            </p>
            <p v-else-if="page === 'inbox'">{{ tr("Decisions, unresolved pins and failed checks") }}</p>
            <p v-else-if="page === 'activity'">{{ tr("Builds across all workspaces") }}</p>
            <p v-else-if="page === 'all'">{{ tr("Across all workspaces") }} · {{ board.main.length }}</p>
            <p v-else-if="page === 'archive'">{{ tr("Restore an archived asset to its project.") }}</p>
          </div>
          <div v-if="group" class="tool project-tools">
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
            <button class="hub-btn primary" @click="show('add')"><Icon name="plus" />{{ tr("Add models") }}</button>
          </div>
          <div v-else-if="page === 'overview' || page === 'all'" class="tool">
            <div class="hub-create">
              <button class="hub-btn primary create-action" @click="emit('compose')"><Icon name="plus" />{{tr("Create")}}</button>
              <button class="hub-btn primary create-more" :aria-label="tr('More ways to create')" :title="tr('More ways to create')" @click="show('asset')"><Icon name="chevron-down" /></button>
            </div>
          </div>
        </div>
        <slot name="recovery" v-if="page==='overview'"/>
        <div class="tabs" v-if="!group && ['all','experiments','archive'].includes(page)">
          <button v-for="n in navigation.filter(n=>['all','experiments','archive'].includes(n.id))" :key="n.id"
            :class="{on:page===n.id}" @click="go(n.id)">{{tr(n.label)}} · {{n.count}}</button>
        </div>
        <template v-if="page === 'overview'">
          <button class="resume-draft" v-if="draft && board.main.length" @click="emit('compose')">
            <Icon name="edit"/><span class="grow trim">{{draft.title||draft.idea||tr('Photo brief')}}</span><strong>{{tr("Resume draft")}}</strong><Icon name="arrow-right"/>
          </button>
          <HubActivity v-if="active" :board="board" overview @all="go('activity')" @inspect="$emit('activity', $event)" />
          <section class="in-progress" v-if="pending.length">
            <div class="sHead">
              <h2>{{tr("Waiting for you")}} <span class="n">{{pending.length}}</span></h2>
              <button v-if="pending.length>2" class="link" :aria-expanded="showAllPending" @click="showAllPending=!showAllPending">{{tr(showAllPending?"Show less":"Show all")}}</button>
            </div>
            <div class="box">
              <button v-for="{a,build} in (showAllPending ? pending : pending.slice(0,2))" :key="build.id" class="item" @click="inspect(build.id)">
                <img v-if="cover(build)" :src="cover(build)" alt=""/>
                <span v-else class="noimage"><Icon :name="build.pipeline?.status==='paused'?'cube':'blueprint'"/></span>
                <div class="grow">
                  <h3>{{title(build)}}</h3>
                  <p class="trim">{{groupName(a)}} · {{build.pipeline?.status==='paused'?version(build):tr("Brief saved")}}</p>
                </div>
                <span class="next-build">{{tr(nextBuildStep(build))}} <Icon name="arrow-right" :size="15"/></span>
              </button>
            </div>
          </section>
          <div v-if="resume" class="resume-model">
            <div class="stage-steps" v-if="recent.length>1">
              <button :aria-label="tr('Previous model')" @click="stepHero(-1)"><Icon name="chevron-left"/></button>
              <button :aria-label="tr('Next model')" @click="stepHero(1)"><Icon name="chevron-right"/></button>
            </div>
            <div class="wash" aria-hidden="true"><img v-if="featureArt" :src="featureArt" alt=""/></div>
            <button v-model-cover="resume.build" class="resume-picture" :key="resume.build.id" @click="inspect(resume.build.id)" :aria-label="title(resume.build)">
              <img v-if="featureArt" :src="featureArt" :class="{rendered:heroRender && !featureArt?.startsWith('data:')}" alt="" @error="heroRender=''" /><Icon v-else name="cube" />
              <span class="image-kind" v-if="!heroRender && sourceLabel(cover(resume.build))">{{sourceLabel(cover(resume.build))}}</span>
            </button>
            <button v-if="previewable(resume.build)" class="stage-preview" :aria-label="tr('Preview 3D')" @click="previewModel(resume.build)"><Icon name="cube"/><span>{{tr("Preview 3D")}}</span></button>
            <div class="resume-copy">
              <button class="context-name" @click="project(resume.project)"><Icon name="folder"/>{{groupName(resume)}}<Icon name="chevron-right"/></button>
              <span class="resume-tag">{{tr(resume.issue==='Ready for review'?'Ready for review':'Continue')}} <span v-if="resume.build.iteration || resume.build.series">· {{version(resume.build)}}</span></span>
              <h2 aria-live="polite" :title="title(resume.build)">{{galleryTitle(resume.build)}}</h2>

              <div class="resume-stats">
                <span v-if="resume.build.summary.parts"><Icon name="layers"/>{{resume.build.summary.parts}} {{tr(resume.build.summary.parts===1?"part":"parts")}}</span>
                <span v-if="resume.build.summary.joints"><Icon name="joint"/>{{resume.build.summary.joints}} {{tr(resume.build.summary.joints===1?"moving joint":"moving joints")}}</span>
                <span v-if="resume.versions.length>1"><Icon name="clock"/>{{resume.versions.length}} {{tr("versions")}}</span>
              </div>
              <div class="flex">
                <button class="hub-btn primary" @click="inspect(resume.build.id)">{{tr("Open model")}}<Icon name="arrow-right"/></button>
                <button v-if="resume.build.primaryGlbUrl && !resume.build.tags?.includes('environment')" class="hub-btn see-creation" @click="emit('activity',resume.build.id)"><Icon name="film"/>{{tr("Creation")}}</button>
                <button class="hub-btn" v-if="resume.versions.length>1 || resume.issue" @click="review(resume.key,resume.build.id)">{{ tr(resume.versions.length>1?"Compare versions":"Review") }}</button>
                <button class="hub-btn more-model" :aria-label="tr('Manage')+' '+title(resume.build)" @click="show('manage',resume.key)"><Icon name="more"/></button>
              </div>
            </div>
          </div>
          <section v-else-if="ready && !board.main.length" class="first-project">
            <div class="starter-art" aria-hidden="true">
              <svg viewBox="0 0 320 300" fill="none" stroke-width="1.4">
                <defs>
                  <linearGradient id="plate" x2=".9" y2="1"><stop stop-color="#d2fdff"/><stop offset=".58" stop-color="#66a1ff"/><stop offset="1" stop-color="#4952ff"/></linearGradient>
                  <g id="tile" stroke="#bde7ff">
                    <path d="M42 67 160 8 278 67 160 126Z" fill="url(#plate)" fill-opacity=".84"/>
                    <path d="M42 67V81L160 140V126Z" fill="#5e96ff"/><path d="M160 126V140L278 81V67Z" fill="#565fff"/>
                  </g>
                </defs>
                <path stroke="#a4d3ff" stroke-dasharray="4 6" d="M42 40V244M160 2V294M278 40V244M14 200L306 54M14 54L306 200"/>
                <use href="#tile" y="134" opacity=".4"/><use href="#tile" y="75" opacity=".7"/><use href="#tile" y="16"/>
                <path d="M85 83 160 46 235 83 160 120Z M85 83H235" stroke="#fff" stroke-width="1.5"/>
              </svg>
            </div>
            <div><h2>{{tr("Your first model starts here")}}</h2>
            <p>{{tr("Start with words, photos or video. Your models and their versions will appear here.")}}</p>
            <div class="flex">
              <button class="hub-btn primary" @click="emit('compose')"><Icon name="sparkles"/>{{tr(draft?'Resume draft':'Create 3D')}}</button>
              <button class="hub-btn" @click="emit('import')"><Icon name="upload"/>{{tr('Open .bdproject')}}</button>
            </div></div>
          </section>
          <section class="shelf" v-if="board.groups.length || board.main.length">
            <div class="shelf-top">
              <div class="shelf-tabs" role="group" :aria-label="tr('Projects')">
                <button v-for="t in shelves" :key="t.label" :aria-pressed="shelf===t.label" @click="shelf=t.label">
                  {{tr(t.label)}}<small v-if="t.count">{{t.count}}</small>
                </button>
              </div>
              <button v-if="shelf==='Workspaces'" class="link" @click="show('new')"><Icon name="plus"/>{{tr('New workspace')}}</button>
              <button v-else class="link" @click="go(shelf==='Review'?'inbox':'all')">{{tr(shelf==='Review'?'Review inbox':'All models')}} <Icon name="arrow-right"/></button>
            </div>
            <div v-if="shelf==='Workspaces'" class="workspace-grid">
              <button v-for="g in board.groups" :key="g.id" @click="project(g.id)">
                <Icon name="folder"/><span class="grow trim">{{workspaceLabel(g)}}</span>{{g.assets.length}}<Icon name="chevron-right"/>
              </button>
            </div>
            <div v-else-if="shelfItems.length" class="shelf-grid">
              <article v-for="a in shelfItems" :key="a.key">
                <button v-model-cover="a.build" class="album-art" :aria-label="title(a.build)" @click="inspect(a.build.id)">
                  <img v-if="cover(a.build)" :src="cover(a.build)" alt="" loading="lazy" decoding="async"/><Icon v-else name="cube"/>
                  <span v-if="sourceLabel(cover(a.build))" class="image-kind">{{sourceLabel(cover(a.build))}}</span>
                </button>
                <button class="save-pin" :aria-pressed="!!a.build.pinned" :aria-label="tr(a.build.pinned?'Unpin':'Pin')+' '+title(a.build)" @click="emit('pin',a.build)"><Icon name="pin"/></button>
                <button v-if="previewable(a.build)" class="spin-open" :aria-label="tr('Preview 3D')+' '+title(a.build)" @click="previewModel(a.build)"><Icon name="cube"/></button>
                <div class="album-label">
                  <button class="album-title" :title="title(a.build)" @click="inspect(a.build.id)">{{galleryTitle(a.build)}}</button>
                  <button class="glyphBtn" :aria-label="tr('Manage')+' '+title(a.build)" @click="show('manage',a.key)"><Icon name="more"/></button>
                  <button v-if="shelf==='Review'" class="link" @click="reviewAction(a)">{{tr(a.issue)}}<Icon name="arrow-right"/></button>
                  <button v-else class="album-workspace" @click="project(a.project)"><span class="trim">{{groupName(a)}}</span><span v-if="a.versions.length>1"> · {{version(a.build)}}</span></button>
                </div>
              </article>
            </div>
            <div v-else-if="shelf!=='Recent' || !resume" class="shelf-empty">
              {{tr(shelf==='Pinned'?'Pin a model to keep it here.':shelf==='Review'?'All reviews are up to date.':'New models will appear here.')}}
              <button v-if="shelf==='Recent'" class="link" @click="emit('import')">{{tr("Open .bdproject")}}</button>
            </div>
          </section>
        </template>
        <div v-if="page === 'project' && !group && ready" class="box empty">
          {{ tr("This project is unavailable.") }}
          <button class="hub-btn" @click="go('overview')">{{ tr("Overview") }}</button>
        </div>
        <div v-if="group" class="tabs compact-map-tabs">
          <button v-for="t in (isCollection ? [...projectTabs,...extraTabs] : projectTabs)" :key="t" :class="{ on: t === tab }" @click="project(group.id, t)">
            {{ tr(navLabel(t)) }} <span v-if="t === 'Review' && inbox.length" class="n">{{ inbox.length }}</span
            ><span v-if="t === 'Activity' && group.running" class="live" />
          </button>
        </div>
        <button v-if="group && (tab==='Map'&&isCollection||tab==='Collection'&&!isCollection)" class="link project-home-choice" @click="setHome">Open {{navLabel(tab)}} first in this project</button>
        <CollectionDesk v-if="group && (tab==='Collection'||tab==='Sets')" :key="group.id" :group :saved="tab==='Sets'"
          :sync="sceneRevision || 0" @manage="key=>show('manage',key)" @create="category=>group && emit('create',{id:group.id,name:group.name,category})"
          @open="(id,file)=>emit('open',id,file)" @activity="id=>emit('activity',id)" @animate="(src,take)=>emit('animate',src,take)"
          @navigate="t=>group && project(group.id,t)"/>
        <ProjectMap v-if="group && ['Map','Compositions','Updates'].includes(tab)" :key="group.id" :sync="sync + state.revision + (sceneRevision || 0)"
          :group :tab @count="updateCount=$event" @open="inspect" @navigate="project(group.id,$event)" @review="review" @add="show('add')" />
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
              :placeholder="tr('Filter models')"
              :aria-label="tr('Filter models')"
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
          <div class="library-filter">
            <button class="select-models" :aria-pressed="selecting" @click="selectMode(!selecting)">{{tr(selecting?'Cancel':'Select')}}</button>
            <button v-for="f in ['All','Pinned','Review']" :key="f" :aria-pressed="facet===f" @click="facet=f">{{tr(f)}}</button>
            <select v-model="sortBy" :aria-label="tr('Sort models')">
              <option value="Workspace">{{tr("By workspace")}}</option><option value="Latest">{{tr("Latest first")}}</option><option value="Name">{{tr("Name")}} A–Z</option>
            </select>
          </div>
          <div v-if="selecting" class="batch-bar">
            <span class="grow">{{chosen.length}} {{tr("selected")}}</span>
            <button @click="chosen=rows.map(a=>a.key)">{{tr("Select all")}}</button>
            <button class="hub-btn primary" :disabled="!chosen.length" @click="moveSelection">{{tr('Move')}}</button>
          </div>
          <div class="cards sub" :class="{ 'asset-list': list }">
            <template v-for="(a, index) in rows" :key="a.key">
              <div
                class="folder-heading"
                v-if="
                  list && sortBy==='Workspace' && (!index || rows[index - 1].category !== a.category || rows[index - 1].project !== a.project)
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
              <article class="card" :class="{marked:selecting&&chosen.includes(a.key)}">
                <label class="mark-model" v-if="selecting">
                  <input type="checkbox" v-model="chosen" :value="a.key" :aria-label="tr('Select')+' '+title(a.build)"/>
                </label>
                <button v-model-cover="a.build" class="cover" :aria-label="title(a.build)" @click="inspect(a.build.id)">
                  <img :src="cover(a.build)" v-if="cover(a.build)" loading="lazy" alt="" /><Icon v-else name="cube" />
                  <span v-if="a.build.pipeline?.active" class="flag"><i class="live" />{{ tr("Running") }}</span>
                  <span v-else-if="nextBuildStep(a.build)" class="flag">{{tr(nextBuildStep(a.build))}}</span>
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
                    <h3 :title="title(a.build)">{{ galleryTitle(a.build) }}</h3>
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
                  <button v-if="previewable(a.build)" class="glyphBtn spin-model" :aria-label="tr('Preview 3D')+' '+title(a.build)" :title="tr('Preview 3D')" @click="previewModel(a.build)"><Icon name="cube"/></button>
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
              tr(filter || folder || facet!=="All" ? "No matching models" : "No models here yet.")
            }}
            <button v-if="filter || folder || facet!=='All'" class="link" @click="group ? project(group.id) : go('all')">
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
        <div v-if="!group && ['inbox','checks'].includes(page)" class="tabs">
          <button :class="{on:isReview}" @click="go('inbox')">{{tr("Inbox")}} · {{inbox.length}}</button>
          <button :class="{on:page==='checks'}" @click="go('checks')">{{tr("All checks")}} · {{library.length}}</button>
        </div>
        <ModelChecks v-if="page==='checks'" :projects="library" @open-project="inspect" />
        <template v-if="isReview">
          <div v-if="inbox.length" class="library-filter queue-filter">
            <button v-for="t in queueTabs" :key="t.label" :aria-pressed="triage===t.label" @click="triage=t.label">{{tr(t.label)}} · {{t.count}}</button>
          </div>
          <div class="box">
            <p v-if="!inbox.length" class="empty"><Icon name="check-circle" />{{ tr("No pending reviews") }}</p>
            <button v-for="a in queue" :key="a.key" class="item" @click="reviewAction(a)">
              <img v-model-cover="a.build" v-if="cover(a.build)" :src="cover(a.build)" loading="lazy" alt="" />
              <div class="grow">
                <h3>{{ title(a.build) }}</h3>
                <p>{{ groupName(a) }} · {{ tr(a.issue) }}</p>
                <p v-if="a.review?.note">{{ a.review.note }}</p>
              </div>
              <Badge :access="accessFor(state, assetScope(a))" :name="title(a.build)" />
              <span class="pill" :class="{orange:queueGroup(a)==='Failed'}">{{ tr(a.issue==="Build failed"?"Recover":a.versions.length > 1 ? "Compare" : "Review") }}</span
              ><Icon name="chevron-right" />
            </button>
          </div>
        </template>
        <template v-if="page === 'archive'">
          <div class="box">
            <p v-if="!board.archive.length" class="empty">{{ tr("Archive is empty") }}</p>
            <div v-for="a in board.archive" :key="a.build.id" class="item">
              <img v-model-cover="a.build" v-if="cover(a.build)" :src="cover(a.build)" loading="lazy" decoding="async" alt="" />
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
      :class="{ big: modal==='preview' || modal === 'review' || modal === 'add' }"
      @click.self="close"
      @cancel="close"
      aria-labelledby="hubDialogTitle"
    >
      <div class="inner">
        <button class="glyphBtn close" :aria-label="tr('Close')" @click="close"><Icon name="x" /></button>
        <ModelPreview v-if="modal==='preview' && preview" :model="preview">
          <button class="hub-btn primary" @click="inspect(preview.id)">{{tr('Open model')}}<Icon name="arrow-right"/></button>
        </ModelPreview>
        <div v-else-if="modal === 'search'">
          <h2 id="hubDialogTitle">{{ tr("Search everything") }}</h2>
          <input
            ref="searchInput"
            class="wide sub"
            type="search"
            v-model="query"
            :placeholder="tr('Search models, workspaces and tools…')"
            @keydown.enter="hits.length === 1 && inspect(hits[0].build.id)"
          />
          <div id="hits">
            <button v-if="search('Human studio character face eyes dialogue rig', query)" class="item" @click="close();emit('human')"><Icon name="walk"/>{{tr('Human Studio')}}</button>
            <button v-if="search('Structures studio load break physics rehearsal', query)" class="item" @click="close();emit('structures')"><Icon name="structure"/>{{tr('Structures')}}</button>
            <button v-if="search('Design Brain memory notes', query)" class="item" @click="close();emit('brain')"><Icon name="brain"/>{{tr('Design Brain')}}</button>
            <button v-if="search('Photos reference images', query)" class="item" @click="close();emit('brain',true)"><Icon name="photo-match"/>{{tr('From photos')}}</button>
            <button v-if="search('System tools updates settings', query)" class="item" @click="close();emit('system')"><Icon name="wrench"/>{{tr('System & tools')}}</button>
            <button v-for="n in navigation.filter(n=>!!query && search(n.label,query))" :key="n.id" class="item" @click="go(n.id)"><Icon :name="n.icon"/>{{tr(n.label)}}</button>
            <button
              v-for="g in board.groups.filter((g) => search(g.name, query))"
              :key="g.id"
              class="item"
              @click="project(g.id)"
            >
              <Icon name="folder" /><strong class="grow">{{ g.name }}</strong
              ><span class="tiny">{{ tr("Workspace") }}</span>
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
            <p class="empty search-empty">
              {{ tr("No results") }}
            </p>
          </div>
        </div>
        <form
          v-else-if="modal === 'new' || modal === 'rename'"
          @submit.prevent="action({ action: modal === 'new' ? 'create' : 'edit', project: group?.id, name })"
        >
          <h2 id="hubDialogTitle">{{ tr(modal === "new" ? "New workspace" : "Rename workspace") }}</h2>
          <label class="lab">{{ tr("Workspace name") }}<input maxlength="90" v-model="name" required /></label>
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
              {{ tr(modal === "new" ? "Create workspace" : "Save") }}
            </button>
          </div>
        </form>
        <template v-else-if="modal === 'asset'">
          <h2 id="hubDialogTitle">{{ tr("Create") }}</h2>
          <div class="box sub create-list">
            <button class="item" @click="close(); emit('compose')"><Icon name="sparkles"/>{{tr('Create 3D')}}</button>
            <button class="item" @click="close();emit('human')"><Icon name="walk"/>{{tr('Human Studio')}}</button>
            <button class="item" @click="close();emit('structures')"><Icon name="structure"/>{{tr('Structures')}}</button>
            <button class="item" @click="close();emit('create')"><Icon name="compass"/>{{tr('Guided setup')}}</button>
            <button class="item" @click="go('scenes')"><Icon name="scene"/>{{tr('Build a scene')}}</button>
            <button class="item" @click="close();emit('import')"><Icon name="upload"/>{{tr("Open .bdproject")}}</button>
            <button class="item" @click="show('new')"><Icon name="folder"/>{{tr('New workspace')}}</button>
            <details>
              <summary>{{tr('More tools')}}</summary>
              <button class="item" @click="close();emit('brain',true)"><Icon name="photo-match"/>{{tr('From photos')}}</button>
              <button class="item" @click="go('capture')"><Icon name="camera"/>{{tr('Capture from video')}}</button>
              <button class="item" @click="close();emit('editor')"><Icon name="blueprint"/>{{tr("Open editor")}}</button>
              <button class="item" @click="go('library')"><Icon name="folder"/>{{tr("Library tools")}}</button>
            </details>
          </div>
        </template>
        <template v-else-if="modal === 'review' && asset">
          <HubReview :current-id="reviewId"
            :access="accessFor(state, assetScope(asset))"
            :asset="asset"
            :busy="busy"
            @inspect="inspect"
            @review="action"
          />
        </template>
        <template v-else-if="modal === 'manage' && asset">
          <img v-if="cover(asset.build)" class="manager-pic" :src="cover(asset.build)" alt=""/>
          <h2 id="hubDialogTitle">{{ title(asset.build) }}</h2>
          <p class="small sub">
            {{ groupName(asset) }} · {{ asset.category }} · {{ asset.versions.length }} {{ tr("versions") }}
          </p>
          <div class="box sub">
            <button class="item" @click="emit('organize',asset.build.id);close()"><Icon name="edit"/>{{tr("Rename and edit details")}}</button>
            <button class="item" v-if="previewable(asset.build)" @click="previewModel(asset.build)"><Icon name="cube"/>{{tr("Preview 3D")}}</button>
            <button class="item" v-if="previewable(asset.build)" @click="emit('activity',asset.build.id);close()"><Icon name="film"/>{{tr("Watch creation")}}</button>
            <button
              v-if="cover(asset.build)"
              class="item"
              @click="action({ action: 'edit', project: asset.project, coverKey: asset.key })"
            >
              <Icon name="image" />{{ tr("Use as workspace cover") }}
            </button>
            <button class="item" @click="review(asset.key)">
              <Icon name="compare" />{{ tr("Review and compare") }}
            </button>
            <button class="item" @click="show('move', asset.key)">
              <Icon name="folder" />{{ tr("Move to workspace or category") }}
            </button>
            <button
              class="item"
              @click="
                show('link', asset.key);
                to = '';
              "
            >
              <Icon name="link" />{{ tr("Link to another workspace") }}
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
              tr(modal === "add" ? "Add assets" : modal === "link" ? "Link version" : "Move to workspace or category")
            }}
          </h2>
          <p v-if="asset" class="small sub">{{ title(asset.build) }} · {{ version(asset.build) }}</p>
          <div v-else-if="modal==='move'" class="move-summary"><p>{{tr('Moving')}} {{chosen.length}} {{tr('models')}}</p>
            <small>{{board.main.filter(a=>chosen.includes(a.key)).map(a=>title(a.build)).join(" · ")}}</small>
          </div>
          <label v-if="modal !== 'add'" class="lab"
            >{{ tr("Destination workspace") }}
            <select v-model="to" required>
              <option value="" disabled>{{ tr("Choose a workspace") }}</option>
              <option
                v-for="g in board.groups.filter((g) => modal !== 'link' || g.id !== asset?.project)"
                :key="g.id"
                :value="g.id"
              >
                {{ workspaceLabel(g) }}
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
            <input type="search" v-model="query" class="wide sub" :placeholder="tr('Filter models')" />
            <div class="pickList box sub">
              <label v-for="a in sourceChoices" :key="a.key" class="item file"
                ><input type="checkbox" :value="a.key" v-model="chosen" />
                <img v-model-cover="a.build" v-if="cover(a.build)" :src="cover(a.build)" loading="lazy" alt="" />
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
                  : "This changes the project assignment in Bluedraft. Files stay where they are. Use Sharing for linked copies.",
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
<style src="../project-gallery.css"></style>

<style scoped>
.project-home-choice{margin-bottom:10px}\n.project-extras summary{cursor:pointer;color:var(--muted);padding:12px;font-size:13px;font-weight:600}
</style>
