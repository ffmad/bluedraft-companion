<template>
  <aside class="pane-left">
    <div class="tabs-bar" style="padding: 0 6px;">
      <button class="tab-btn" :class="{ active: leftMode === 'parts' }" @click="leftMode='parts';emit('mode',leftMode)">
        <StudioIcon name="layers" :size="13" />
        <span>{{ tr('Parts') }}</span>
        <span class="badge-count">{{ parts.length }}</span>
      </button>
      <button class="tab-btn" :class="{ active: leftMode === 'catalog' }" @click="leftMode='catalog';emit('mode',leftMode)">
        <StudioIcon name="folder" :size="13" />
        <span>{{ tr('Models') }}</span>
        <span class="badge-count">{{ totalProjectCount }}</span>
      </button>
    </div>

    <!-- MODE 1: HIERARCHICAL PROJECT CATALOG & CLASSIFICATION -->
    <div v-if="leftMode === 'catalog'" class="panel-scroll">
      <div class="panel-toolbar">
        <input
          v-model="catalogSearch"
          class="text-input ctrl-sm"
          style="flex: 1;"
          type="search" :aria-label="tr('Switch model')" :placeholder="tr('Find a model…')"
        />
        <button class="btn ctrl-sm" :title="tr('Open full Projects Gallery')" @click="$emit('open-home')">
          <StudioIcon name="grid" :size="13" /> {{ tr('All') }}
        </button>
      </div>

      <section class="shortcuts" v-if="!catalogSearch && shortcuts.length">
        <h3>{{tr("Recent")}}</h3>
        <button v-for="p in shortcuts" v-model-cover="p" :key="p.id" :aria-current="p.id===project?.id?'page':undefined" @click="p.id!==project?.id && emit('select-project',p.id)">
          <img v-if="galleryCover(p)" :src="galleryCover(p)" alt=""/><StudioIcon name="cube" v-else/>
          <span>{{galleryTitle(p)}}<small>{{version(p)}}<template v-if="p.id===project?.id"> · {{tr("Open")}}</template></small></span>
          <StudioIcon v-if="p.pinned" name="pin"/>
        </button>
        <h3>{{tr('Workspaces')}}</h3>
      </section>
      <!-- Inline Classify / Move Popover Card -->
      <div v-if="editingProject" class="list-card" style="border-color: var(--cyan); margin-bottom: 10px;">
        <div class="list-card-head" style="margin-bottom: 8px;">
          <span style="color: var(--cyan);">{{ tr('Organize') }} {{ humanizeLabel(editingProject.name) }}</span>
          <button class="tiny-btn" @click="editingProject = null">
            <StudioIcon name="x" :size="13" />
          </button>
        </div>
        <div style="display: flex; flex-direction: column; gap: 6px;">
          <input
            v-model="classifyForm.workspace"
            class="text-input"
            style="font-size: 11.5px; padding: 5px 8px;"
            :placeholder="tr('Workspace')"
          />
          <input
            v-model="classifyForm.taxonomy"
            class="text-input"
            style="font-size: 11.5px; padding: 5px 8px;"
            :placeholder="tr('Folder path')"
          />
          <div style="display: flex; gap: 6px; align-items: center;">
            <span class="stat-label" style="margin: 0;">{{ tr('Order') }}</span>
            <input
              v-model.number="classifyForm.order"
              type="number"
              class="text-input"
              style="width: 72px; font-size: 11.5px; padding: 5px 7px;"
            />
            <button class="btn primary" style="margin-left: auto;" @click="saveClassification">{{ tr('Save') }}</button>
          </div>
        </div>
      </div>

      <div v-if="filteredTree.length === 0" class="list-card">
        <div class="list-card-detail">{{ tr('No matching models') }}</div>
      </div>

      <CatalogNode
        v-for="wsNode in filteredTree"
        :key="wsNode.key"
        :node="wsNode" :models="modelIndex"
        :depth="0"
        :active-project-id="project?.id || ''"
        @select-project="$emit('select-project', $event)"
        @edit-classify="openClassify"
        @move-order="onMoveOrder"
      />
    </div>

    <!-- MODE 2: ACTIVE PROJECT ASSEMBLY HIERARCHY -->
    <template v-else>
      <div class="panel-header">
        <span>{{ tr('Assembly') }}</span>
        <button
          v-if="hiddenParts.size > 0"
          class="tiny-btn active"
          @click="$emit('show-all')"
        >
          <StudioIcon name="eye" :size="12" /> {{tr('Show All')}} ({{ hiddenParts.size }})
        </button>
      </div>

      <label v-if="parts.length" class="find-part">
        <StudioIcon name="search" :size="16"/>
        <input ref="partQuery" v-model="partSearch" type="search" :placeholder="tr('Find a part')" :aria-label="tr('Find a part')" @keydown.enter.prevent="focusFirst"/>
        <small v-if="partSearch">{{matching}}</small><kbd v-else>/</kbd>
      </label>
      <div class="panel-scroll">
        <details class="extra-sources" v-if="project"><summary>{{ tr('Files & subassemblies') }}</summary>
        <!-- Classification Breadcrumb -->
        <div v-if="project" class="list-card" style="padding: 7px 9px; margin-bottom: 10px;">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
            <span style="font-size: 11.5px; font-weight: 600; color: var(--cyan); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-flex; align-items: center; gap: 5px;">
              <StudioIcon name="folder" :size="12" />
              {{ humanizeLabel(project.workspace) }} / {{ project.taxonomy.map(humanizeLabel).join(" / ") }}
            </span>
            <button
              class="tiny-btn"
              :title="tr('Organize or rename this project')"
              @click="$emit('open-organize', project.id)"
            >
              <StudioIcon name="edit" :size="12" />
            </button>
          </div>
        </div>

        <!-- GLB Variant Switcher (Compact Primary + Collapsible Sub-Variants) -->
        <div v-if="project && primaryGlbs.length > 0" style="margin-bottom: 12px;">
          <div class="stat-label" style="margin-bottom: 6px;">{{ tr('3D Model Variant') }}</div>
          <div style="display: flex; flex-direction: column; gap: 4px;">
            <button
              v-for="g in primaryGlbs"
              :key="g.name"
              class="btn ctrl-sm"
              :class="{ active: activeGlbUrl?.split('?')[0] === g.url }"
              style="justify-content: space-between; width: 100%;"
              :title="g.name"
              @click="$emit('select-glb', g.url)"
            >
              <span style="display: inline-flex; align-items: center; gap: 6px; overflow: hidden; text-overflow: ellipsis;">
                <StudioIcon name="cube" :size="12" />
                {{ humanizeLabel(g.label) }}
              </span>
              <span style="font-family: var(--font-mono); font-size: 10px; color: var(--text-dim);">
                {{ g.sizeKb >= 1024 ? `${(g.sizeKb / 1024).toFixed(1)} MB` : `${g.sizeKb} KB` }}
              </span>
            </button>

            <template v-if="subGlbs.length > 0">
              <button
                type="button"
                class="tiny-btn"
                style="align-self: flex-start; margin-top: 3px; font-size: 11px;"
                @click="showSubGlbs = !showSubGlbs"
              >
                <StudioIcon :name="showSubGlbs ? 'chevron-down' : 'chevron-right'" :size="12" />
                Sub-Assembly GLBs ({{ subGlbs.length }})
              </button>
              <template v-if="showSubGlbs">
                <button
                  v-for="g in subGlbs"
                  :key="g.name"
                  class="btn ctrl-sm"
                  :class="{ active: activeGlbUrl?.split('?')[0] === g.url }"
                  style="justify-content: space-between; width: 100%;"
                  :title="g.name"
                  @click="$emit('select-glb', g.url)"
                >
                  <span style="display: inline-flex; align-items: center; gap: 6px; overflow: hidden; text-overflow: ellipsis;">
                    <StudioIcon name="cube" :size="12" />
                    {{ humanizeLabel(g.label.replace(/^sub\//, "")) }}
                  </span>
                  <span style="font-family: var(--font-mono); font-size: 10px; color: var(--text-dim);">
                    {{ g.sizeKb >= 1024 ? `${(g.sizeKb / 1024).toFixed(1)} MB` : `${g.sizeKb} KB` }}
                  </span>
                </button>
              </template>
            </template>
          </div>
        </div>

        <!-- Russian-Doll Sub-Parts (1-click textured PBR isolation + optional raw GLB peek) -->
        <div v-if="project && (project.subParts?.length || project.children.length)" style="margin-bottom: 12px;">
          <div class="stat-label" style="margin-bottom: 6px;">
            Subassemblies ({{ project.subParts?.length || project.children.length }})
          </div>
          <template v-if="project.subParts?.length">
            <div
              v-for="sp in project.subParts"
              :key="sp.id"
              class="list-card"
              style="padding: 7px 9px; cursor: pointer;"
              @click="$emit('isolate-module', sp.id)"
            >
              <div class="list-card-head">
                <span style="overflow: hidden; text-overflow: ellipsis; display: inline-flex; align-items: center; gap: 5px;">
                  <StudioIcon name="focus" :size="12" style="color: var(--cyan); flex-shrink: 0;" />
                  {{ humanizeLabel(sp.id) }}
                </span>
                <div style="display: inline-flex; align-items: center; gap: 4px;" @click.stop>
                  <button
                    v-if="sp.glbUrl"
                    class="tiny-btn"
                    :title="tr('Raw')"
                    style="font-size: 10px; padding: 1px 5px;"
                    @click="$emit('select-glb', sp.glbUrl)"
                  >
                    {{ tr('Raw') }}
                  </button>
                  <span
                    class="pill"
                    :class="sp.state === 'assembled' ? 'pass' : sp.state === 'sculpted' ? 'cyan' : sp.state === 'briefed' ? 'warn' : ''"
                  >
                    {{ sp.state }}
                  </span>
                </div>
              </div>
              <div class="list-card-detail" style="font-size: 10.5px;">
                {{ tr('Isolate') }}
              </div>
            </div>
          </template>
          <template v-else>
            <div
              v-for="ch in project.children"
              :key="ch.relPath"
              class="list-card"
              style="padding: 7px 9px; cursor: pointer;"
              @click="$emit('isolate-module', ch.name)"
            >
              <div class="list-card-head">
                <span>{{ humanizeLabel(ch.name) }}</span>
                <span class="pill cyan">{{ tr('Isolate') }}</span>
              </div>
              <div class="list-card-detail">{{ ch.relPath }}</div>
            </div>
          </template>
        </div>

        </details>
        <!-- Selected Part Quick Card with 1-click Isolate / Module / Hide -->
        <div v-if="selectedPart" class="list-card" style="border-color: var(--cyan); margin-bottom: 12px;">
          <div class="list-card-head">
            <span style="color: var(--cyan);">{{ humanizeLabel(selectedPart.id) }}</span>
            <span class="pill mono">{{ selectedPart.mass_g.toFixed(1) }}g</span>
          </div>
          <div class="list-card-detail" style="margin-top: 4px; color: var(--text-main);">
            {{ selectedPart.label }}
          </div>
          <div class="list-card-detail" style="font-family: var(--font-mono); font-size: 10.5px; margin-top: 5px;">
            {{ selectedPart.size.map((v) => v.toFixed(1)).join(" × ") }} {{ units }} · {{ humanizeLabel(selectedPart.material_class) }}
          </div>
          <div style="display: flex; gap: 5px; flex-wrap: wrap; margin-top: 8px;">
            <button class="btn ctrl-sm primary" @click="$emit('solo-part', selectedPart.id)">
              <StudioIcon name="focus" :size="12" /> {{ tr('Isolate') }}
            </button>
            <button
              v-if="selectedPartModule && selectedPartModule.id !== selectedPart.id"
              class="btn ctrl-sm"
              @click="$emit('isolate-module', selectedPartModule.id)"
            >
              <StudioIcon name="layers" :size="12" /> {{ selectedPartModule.label }} ({{ selectedPartModule.memberIds.length }})
            </button>
            <button class="btn ctrl-sm" @click="$emit('toggle-part', selectedPart.id)">
              <StudioIcon :name="hiddenParts.has(selectedPart.id) ? 'eye' : 'eye-off'" :size="12" />
              {{ hiddenParts.has(selectedPart.id) ? "Show" : "Hide" }}
            </button>
          </div>
        </div>

        <!-- Parts Grouped by Layer -->
        <div v-if="layerGroups.length === 0" class="list-card-detail">
          {{ partSearch.trim() ? "No matching parts." : "Waiting for blueprint parts…" }}
        </div>

        <div v-for="grp in layerGroups" :key="grp.layer" class="layer-group">
          <div class="layer-header">
            <span class="layer-name">
              <StudioIcon name="layers" :size="12" style="color: var(--cyan);" />
              {{ humanizeLabel(grp.layer) }}
              <span class="badge-count">{{ grp.parts.length }}</span>
            </span>
            <div style="display: inline-flex; align-items: center; gap: 2px;">
              <button
                class="tiny-btn"
                :title="tr('Isolate this layer')"
                @click="$emit('solo-layer', grp.parts.map((x) => x.id), humanizeLabel(grp.layer))"
              >
                <StudioIcon name="focus" :size="13" />
              </button>
              <button
                class="tiny-btn"
                :title="grp.allHidden ? 'Show layer' : 'Hide layer'"
                @click="toggleLayer(grp.parts, !grp.allHidden)"
              >
                <StudioIcon :name="grp.allHidden ? 'eye-off' : 'eye'" :size="13" />
              </button>
            </div>
          </div>

          <div
            v-for="p in grp.parts"
            :key="p.id"
            class="part-row"
            @pointerenter="hover($event,p.id)" @pointerleave="hover($event,null)"
            :class="{
              selected: selectedPartId === p.id,
              'hidden-part': hiddenParts.has(p.id),
            }"
            :title="p.id"
          >
            <button class="part-select" :aria-pressed="selectedPartId===p.id" @click="$emit('select-part',p.id)">
            <span class="part-swatch" :style="{ background: p.color || '#64748b' }" />
            <div class="part-meta">
              <div class="part-id">
                {{ humanizeLabel(p.id) }}
                <span v-if="p.detail_level === 'expanded'" class="pill cyan" style="font-size: 9px; padding: 0 4px; margin-left: 4px;">
                  {{ tr('Module') }}
                </span>
              </div>
              <div class="part-sub">{{ humanizeLabel(p.role) }} · {{ p.mass_g.toFixed(1) }}g</div>
              <div v-if="selectedPartId===p.id" class="part-sub">{{p.size.map(n=>Number(n.toFixed(2))).join(' × ')}} {{project?.units}} · {{humanizeLabel(p.material_class)}}</div>
            </div>
            </button>
            <div class="part-actions" @click.stop>
              <button
                class="tiny-btn"
                :title="p.detail_level === 'expanded' ? 'Isolate sub-assembly' : 'Isolate & frame this part'"
                @click="$emit('solo-part', p.id)"
              >
                <StudioIcon name="focus" :size="13" />
              </button>
              <button
                class="tiny-btn"
                :class="{ active: !hiddenParts.has(p.id) }"
                :title="hiddenParts.has(p.id) ? 'Show part' : 'Hide part'"
                @click="$emit('toggle-part', p.id)"
              >
                <StudioIcon :name="hiddenParts.has(p.id) ? 'eye-off' : 'eye'" :size="13" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </template>
  </aside>
</template>

<script setup lang="ts">
import { tr } from "../i18n";
import { computed, reactive, ref } from "vue";
import {galleryCover, galleryTitle, recentGallery, vModelCover} from "../utils/gallery";
import {version, type Asset} from "../utils/projectSpace";
import CatalogNode from "./CatalogNode.vue";
import StudioIcon from "./StudioIcon.vue";
import { humanizeLabel } from "../utils/format";
import { findParentModuleForPart } from "../utils/partGrouping";
import type { BlueprintPart, CatalogTreeNode, CatalogTreeProject, ProjectManifest } from "../types";

const props = defineProps<{
  project: ProjectManifest | null;
  catalogTree: CatalogTreeNode[];
  gallery?: Asset[];
  initialMode?:"parts"|"catalog";
  activeGlbUrl: string | null;
  selectedPartId: string | null;
  hiddenParts: Set<string>;
}>();

const emit = defineEmits<{
  (e:"mode",mode:"parts"|"catalog"):void;
  (e:"hover-part",partId:string|null):void;
  (e: "select-project", id: string): void;
  (e: "select-glb", url: string): void;
  (e: "select-part", partId: string | null): void;
  (e: "toggle-part", partId: string): void;
  (e: "toggle-layer", partIds: string[], hide: boolean): void;
  (e: "solo-part", partId: string): void;
  (e: "solo-layer", partIds: string[], label: string): void;
  (e: "isolate-module", moduleId: string): void;
  (e: "show-all"): void;
  (e: "open-setup"): void;
  (e: "open-home"): void;
  (e: "open-organize", id: string): void;
  (e: "classify-project", payload: { id: string; workspace: string; taxonomy: string[]; order: number }): void;
}>();

const leftMode = ref<"parts" | "catalog">(props.initialMode||"parts");
const catalogSearch = ref("");
const modelIndex=computed(()=>new Map(props.gallery?.map(({build})=>[build.id,build] as const)));
const shortcuts=computed(()=>{
  const active=props.project?.id;
  const entries=recentGallery(props.gallery||[]);
  const selected=entries.find(a=>a.versions.some(v=>v.id===active));
  const current=selected?.versions.find(v=>v.id===active);
  const peers=entries.filter(a=>a!==selected);
  return [current,...peers.slice(0,3).map(a=>a.build)].filter((b):b is NonNullable<typeof b>=>!!b);
});
const partSearch = ref("");
const showSubGlbs = ref(false);
const editingProject = ref<CatalogTreeProject | null>(null);
const classifyForm = reactive({ workspace: "", taxonomy: "", order: 100 });

const units = computed(() => props.project?.units || "mm");
const parts = computed<BlueprintPart[]>(() => props.project?.blueprint?.parts || []);
const primaryGlbs = computed(() => (props.project?.glbs || []).filter((g) => !g.name.startsWith("sub/")));
const subGlbs = computed(() => (props.project?.glbs || []).filter((g) => g.name.startsWith("sub/")));

const totalProjectCount = computed(() =>
  props.catalogTree.reduce((sum, n) => sum + n.totalCount, 0)
);

const filteredTree = computed<CatalogTreeNode[]>(() => {
  const q = catalogSearch.value.trim().toLowerCase();
  if (!q) return props.catalogTree;

  const filterNode = (node: CatalogTreeNode): CatalogTreeNode | null => {
    if(node.name.toLowerCase().includes(q))return node;
    const matchedFolders = node.folders
      .map(filterNode)
      .filter((x): x is CatalogTreeNode => x !== null);
    const matchedProjects = node.projects.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        humanizeLabel(p.name).toLowerCase().includes(q) ||
        p.workspace.toLowerCase().includes(q) ||
        p.taxonomy.join("/").toLowerCase().includes(q)
    );
    if (
      node.name.toLowerCase().includes(q) ||
      matchedFolders.length > 0 ||
      matchedProjects.length > 0
    ) {
      return {
        ...node,
        folders: matchedFolders,
        projects: matchedProjects,
        totalCount:
          matchedProjects.length + matchedFolders.reduce((s, f) => s + f.totalCount, 0),
      };
    }
    return null;
  };

  return props.catalogTree.map(filterNode).filter((x): x is CatalogTreeNode => x !== null);
});

const selectedPart = computed(
  () => parts.value.find((p) => p.id === props.selectedPartId) || null
);

const selectedPartModule = computed(() =>
  selectedPart.value ? findParentModuleForPart(parts.value, selectedPart.value.id) : null
);

const layerGroups = computed(() => {
  const q = partSearch.value.toLowerCase().split(/[\s_-]+/).filter(Boolean);
  const map = new Map<string, BlueprintPart[]>();
  for (const p of parts.value) {
    const names=[p.id,p.label,p.layer,p.role,p.material_class].join(" ").toLowerCase();
    if (!q.every(word=>names.includes(word))) continue;
    const key = p.layer || "base";
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(p);
  }
  return Array.from(map.entries()).map(([layer, list]) => ({
    layer,
    parts: list,
    allHidden: list.every((p) => props.hiddenParts.has(p.id)),
  }));
});

function toggleLayer(list: BlueprintPart[], hide: boolean) {
  emit(
    "toggle-layer",
    list.map((p) => p.id),
    hide
  );
}

function openClassify(p: CatalogTreeProject) {
  editingProject.value = p;
  classifyForm.workspace = p.workspace;
  classifyForm.taxonomy = p.taxonomy.join("/");
  classifyForm.order = p.order;
}

function openClassifyFromActive() {
  if (!props.project) return;
  leftMode.value = "catalog";
  openClassify({
    id: props.project.id,
    name: props.project.name,
    dir: props.project.dir,
    workspace: props.project.workspace,
    taxonomy: props.project.taxonomy,
    order: props.project.order,
    tags: props.project.tags,
    category: props.project.category,
    summary: props.project.summary,
  });
}

function saveClassification() {
  if (!editingProject.value) return;
  emit("classify-project", {
    id: editingProject.value.id,
    workspace: classifyForm.workspace.trim() || "samples",
    taxonomy: classifyForm.taxonomy
      .split("/")
      .map((s) => s.trim())
      .filter(Boolean),
    order: Number(classifyForm.order) || 100,
  });
  editingProject.value = null;
}

function onMoveOrder(payload: { project: CatalogTreeProject; delta: number }) {
  emit("classify-project", {
    id: payload.project.id,
    workspace: payload.project.workspace,
    taxonomy: payload.project.taxonomy,
    order: Math.max(0, (payload.project.order || 100) + payload.delta),
  });
}

const partQuery=ref<HTMLInputElement>();
const matching=computed(()=>layerGroups.value.reduce((n,g)=>n+g.parts.length,0));
function focusFirst() {
  const first=layerGroups.value[0]?.parts[0];
  if(first)emit('select-part',first.id);
}
function hover(e:PointerEvent,id:string|null){
  if(e.pointerType==='mouse')emit('hover-part',id)
}
defineExpose({
  findPart:()=>partQuery.value?.focus(),
  setMode: (mode: "parts" | "catalog") => {
    leftMode.value = mode;
  },
});
</script>

<style scoped>
.shortcuts h3{margin:14px 6px 8px;color:var(--text-muted);font-size:12px;font-weight:600}
.shortcuts button{display:flex;align-items:center;gap:12px;min-height:56px;text-align:left;width:100%;padding:6px 9px;border:0;border-radius:11px;color:var(--text-main);background:transparent;cursor:pointer;font:600 13px/1.25 var(--font-sans)}
.shortcuts button:hover,.shortcuts button[aria-current]{background:color-mix(in srgb,var(--cyan) 10%,transparent)}
.shortcuts img{width:52px;height:44px;border-radius:8px;object-fit:cover}
.shortcuts span{flex:1;overflow-wrap:anywhere}
.shortcuts small{display:block;color:var(--text-muted);font-size:12px;font-weight:450;margin-top:3px}
</style>
