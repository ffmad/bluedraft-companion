<template>
  <div class="studio-home">
    <div class="home-container">
      <!-- Live Build Hero Banner (shown automatically whenever an agent is actively building!) -->
      <section
        v-for="lp in liveBuildingProjects"
        :key="lp.id"
        class="home-live-banner"
        @click="$emit('open-project', lp.id)"
      >
        <div class="home-live-thumb">
          <img
            v-if="lp.heroCardUrl || lp.thumbnailUrl"
            :src="lp.heroCardUrl || lp.thumbnailUrl || ''"
            :alt="displayTitle(lp)"
          />
          <div v-else class="home-thumb-fallback">
            <StudioIcon name="cube" :size="28" />
          </div>
        </div>
        <div class="home-live-body">
          <div class="home-live-eyebrow">
            <span class="live-dot" />
            <span>
              {{ tr("Stage") }}
              {{
                Math.max(
                  1,
                  (lp.pipeline?.stages || []).findIndex((s) => s.id === lp.pipeline?.currentStage) + 1
                )
              }}/{{ lp.pipeline?.stages?.length || 5 }}
            </span>
          </div>
          <h2 class="home-live-title">{{ displayTitle(lp) }}</h2>
          <p class="home-live-msg">{{ lp.pipeline?.message || tr("In progress…") }}</p>
          <div v-if="lp.pipeline?.stages?.length" class="home-stage-strip">
            <span
              v-for="s in lp.pipeline.stages"
              :key="s.id"
              class="stage-seg"
              :class="s.state"
              :title="`${tr(s.label)} · ${stageDetail(s.detail)}`"
            />
          </div>
        </div>
        <button class="btn primary home-live-cta" @click.stop="$emit('open-project', lp.id)">
          <span>{{ tr("Watch Live 3D") }}</span>
          <StudioIcon name="arrow-right" :size="14" />
        </button>
      </section>

      <div class="library-title">
        <h1>
          {{ tr(activeStatus === "archived" ? "Archived" : "Projects") }}
          <small class="library-count">{{ entries.length }}</small>
        </h1>
        <div class="action-row">
          <button class="btn" @click="$emit('import')">
            <StudioIcon name="folder" :size="18" /> {{ tr("Open") }}
          </button>
          <button class="btn primary" @click="launcher?.showModal()">
            <StudioIcon name="plus" :size="18" /> {{ tr("New project") }}
          </button>
        </div>
      </div>
      <dialog ref="launcher" class="launcher" @click.self="launcher?.close()">
        <header>
          <strong>{{ tr("New project") }}</strong
          ><button class="icon-action" @click="launcher?.close()" :title="tr('Close')">
            <StudioIcon name="x" />
          </button>
        </header>
        <button
          @click="
            launcher?.close();
            $emit('open-new-asset');
          "
        >
          <StudioIcon name="sparkles" /> {{ tr("Start with an idea") }}
        </button>
        <button
          @click="
            launcher?.close();
            $emit('open-editor');
          "
        >
          <StudioIcon name="blueprint" /> {{ tr("Editable blueprint") }}
        </button>
        <button
          @click="
            launcher?.close();
            $emit('open-editor', undefined, true);
          "
        >
          <StudioIcon name="layers" /> {{ tr("Start with a room") }}
        </button>
        <button
          @click="
            launcher?.close();
            $emit('import');
          "
        >
          <StudioIcon name="folder" /> {{ tr("Open a .bdproject") }}
        </button>
        <button
          @click="
            launcher?.close();
            $emit('open-setup');
          "
        >
          <StudioIcon name="link" /> {{ tr("Link a folder") }}
        </button>
      </dialog>
      <div class="library-controls">
        <nav class="mode-switch">
          <button v-for="kind in kinds" :key="kind" :class="{ chosen: filter === kind }" @click="filter = kind">
            <StudioIcon :name="kind === 'All' ? 'grid' : kind === 'Scenes' ? 'layers' : 'cube'" :size="17" />
            {{ tr(kind) }}
          </button>
        </nav>
        <div class="action-row">
          <label class="find"
            ><StudioIcon name="search" :size="18" /><input
              type="search"
              v-model="searchQuery"
              :placeholder="tr('Search projects')"
              :aria-label="tr('Search projects')"
          /></label>
          <button
            class="icon-action"
            :aria-expanded="advanced"
            :title="tr('Filters')"
            :class="{ chosen: advanced || filtered }"
            @click="advanced = !advanced"
          >
            <StudioIcon name="sliders" :size="19" />
          </button>
          <ChoiceDropdown
            v-model="sortBy"
            class="sort-order"
            icon="sort"
            :label="tr('Sort')"
            :title="
              sortBy === 'complexity' ? tr('Triangle count, joints, parts') : tr('Sort') + ' · ' + tr(orders[sortBy])
            "
            :options="sortOptions"
            align-end
          />
          <button
            class="icon-action"
            :title="tr(viewMode === 'grid' ? 'List' : 'Grid')"
            @click="viewMode = viewMode === 'grid' ? 'list' : 'grid'"
          >
            <StudioIcon :name="viewMode === 'grid' ? 'list' : 'grid'" :size="20" />
          </button>
        </div>
      </div>
      <div v-if="advanced" class="filter-line">
        <ChoiceDropdown
          v-model="activeWorkspace"
          :label="tr('Workspace')"
          icon="layers"
          :options="[
            { value: 'all', label: tr('All workspaces') },
            ...workspaceOptions.map((ws) => ({ value: ws.slug, label: ws.label, count: ws.count })),
          ]"
          @update:model-value="activeFolder = 'all'"
        />
        <button
          v-if="workspaceOptions.find((w) => w.slug === activeWorkspace)?.removable"
          class="icon-action"
          :title="tr('Unlink workspace')"
          @click="$emit('unlink-workspace', activeWorkspace)"
        >
          <StudioIcon name="x" />
        </button>
        <ChoiceDropdown
          v-model="activeFolder"
          :label="tr('Folder')"
          icon="folder"
          :options="[
            { value: 'all', label: tr('All folders') },
            ...folderOptions.map((f) => ({ value: f.key, label: f.label, count: f.count })),
          ]"
        />
        <ChoiceDropdown
          v-model="activeStatus"
          :label="tr('Status')"
          icon="check-circle"
          :options="
            statusFilters.map((s) => ({ value: s.id, label: tr(s.label), count: s.count ?? activeProjects.length }))
          "
        />
        <button class="btn" @click="resetFilters">{{ tr("Reset") }}</button>
      </div>
      <div v-if="!entries.length" class="home-empty">
        <StudioIcon name="folder" :size="36" />
        <h3>{{ tr("No matching projects") }}</h3>
        <button class="btn" @click="resetFilters">{{ tr("Reset") }}</button>
      </div>
      <div v-else class="project-grid" :class="{ 'as-list': viewMode === 'list' }">
        <article
          v-for="{ p, id, title, scene, date, created } in entries"
          :key="id"
          class="gallery-item"
          @mouseenter="p && $emit('hover-project', id)"
        >
          <button class="project-link" @click="p ? $emit('open-project', id) : $emit('open-editor', id)">
            <div class="cover">
              <img
                v-if="p && (p.heroCardUrl || p.thumbnailUrl)"
                :src="p.heroCardUrl || p.thumbnailUrl || ''"
                alt=""
                @load="matchBackdrop"
                loading="lazy"
                decoding="async"
              />
              <ScenePreview v-else-if="scene && !p" :entry="id" />
              <StudioIcon v-else :name="scene ? 'layers' : 'blueprint'" :size="46" />
              <span v-if="p?.hasSim || scene" class="preview-badge"
                ><StudioIcon :name="scene ? 'layers' : 'activity'" :size="16" />{{
                  tr(scene ? "Scene" : "Interactive")
                }}</span
              >
            </div>
            <div class="project-caption">
              <strong :title="title">{{ title }}</strong>
              <span v-if="p?.series" class="iteration-summary">
                <StudioIcon name="layers" :size="14" />
                <b>V{{ p.series.iterations[0].number }}</b>
                <span v-if="p.iteration && p.iteration.layoutOnly">{{ tr(p.iteration.embeddedFinish ? "Embedded preview" : "Layout preview") }}</span>
                <span v-else-if="p.series.iterations[0].label">{{ p.series.iterations[0].label }}</span>
                <small>{{ tr("{count} iterations", { count: p.series.iterations.length }) }}</small>
              </span>
              <span class="card-trail">
                <span v-if="p" :title="[p.workspace, ...p.taxonomy].join(' / ')">{{
                  [p.workspace, ...p.taxonomy].map((v) => humanizeLabel(v)).join(" / ")
                }}</span>
                <time
                  :title="
                    (sortBy === 'created' ? created : date)
                      ? new Date((sortBy === 'created' ? created : date)!).toLocaleString(locale)
                      : ''
                  "
                  >{{ stamp(sortBy === "created" ? created : date) }}</time
                >
              </span>
              <span v-if="p?.description && viewMode === 'list'" class="card-description">{{ p.description }}</span>
              <span class="asset-specs">
                <template v-if="p?.summary.parts">
                  <span><StudioIcon name="cube" :size="15" /> {{ p.summary.parts }} {{ tr("parts") }}</span>
                  <span v-if="p.summary.joints"
                    ><StudioIcon name="joint" :size="16" /> {{ p.summary.joints }} {{ tr("joints") }}</span
                  >
                </template>
                <span v-if="p?.summary.massG" :title="tr('Total mass')">{{ numberLabel(p.summary.massG) }} g</span>
                <span v-if="p?.summary.tris != null" :title="tr('triangles')"
                  >△ {{ numberLabel(p.summary.tris, 0) }}</span
                >
                <template v-if="!p">{{ tr(scene ? "Linked scene" : "Local revision") }}</template>
                <span v-else-if="p.pipeline?.active" class="signal">{{ tr("Building") }}</span>
                <span v-else-if="checkStatus(p.summary) === 'failed'" class="signal">{{ tr("Check failed") }}</span>
                <span v-else-if="p.summary.belowTarget" class="signal"
                  >{{ tr("Review") }} ({{ p.summary.belowTarget }})</span
                >
                <span v-else-if="checkStatus(p.summary) === 'passed'" class="spec-check" :title="tr('Checks passed')"
                  ><StudioIcon name="check-circle" :size="16" /> {{ tr("Passed") }}</span
                >
                <span v-else>{{ tr(p.summary.geoPassed || p.summary.texPassed ? "Partial QA" : "Draft") }}</span>
              </span>
              <span v-if="p" class="capabilities">
                <span v-if="p.displayCount" :title="tr('Sim / Screens')"
                  ><StudioIcon name="monitor" :size="15" /> ×{{ p.displayCount }}</span
                >
                <span v-else-if="p.hasSim && viewMode === 'list'">{{ tr("Interactive") }}</span>
                <span v-if="p.summary.hasEcad" :class="{ signal: p.summary.ecadPassed === false }"
                  ><StudioIcon name="cpu" :size="15" />PCB · {{ p.summary.ecadDrcErrors ?? "—" }} DRC</span
                >
                <span v-if="p.published" class="spec-check"
                  ><StudioIcon name="folder" :size="14" />{{ tr("Local export") }}</span
                >
                <span v-for="tag in p.tags.slice(0, 2)" :key="tag">#{{ tag }}</span>
              </span>
            </div>
          </button>
          <Badge class="library-share" :access="board?accessFor(board.state,scopes.get(id)):undefined" :name="title" :editable="!!p && scopes.has(id)" @edit="emit('visibility',scopes.get(id)!)"/>
          <button
            v-if="p"
            class="icon-action card-pin"
            :class="{ starred: p.pinned }"
            :aria-pressed="!!p.pinned"
            :title="tr(p.pinned ? 'Unpin' : 'Pin')"
            @click="$emit('toggle-pin', p)"
          >
            <StudioIcon name="star" :size="18" />
          </button>
          <button
            v-if="p?.pipeline"
            class="card-build"
            :title="tr('Build history')"
            @click="$emit('open-creation', id)"
          >
            <StudioIcon name="clock" :size="16" />
            <span>{{ tr("Creation") }}</span>
            <span class="micro-stages" aria-hidden="true"
              ><i v-for="step in p.pipeline.stages" :key="step.id" :class="step.state"
            /></span>
            <span
              >{{ p.pipeline.stages.filter((s) => s.state === "done").length }}/{{ p.pipeline.stages.length }}</span
            >
            <b v-if="elapsed(p.pipeline, now) != null">{{
              clock(elapsed(p.pipeline, now), p.pipeline.estimated ?? !p.pipeline.events.length)
            }}</b>
            <StudioIcon name="chevron-right" :size="15" />
          </button>
          <DropdownMenu v-if="p" class="card-more" :label="tr('Project actions')">
            <button type="button" role="menuitem" tabindex="-1" @click="runMenuAction('organize', p)">
              <StudioIcon name="edit" /> {{ tr("Organize") }}<span v-if="p.series"> V{{ p.series.iterations[0].number }}</span>
            </button>
            <button type="button" role="menuitem" tabindex="-1" @click="runMenuAction('pin', p)">
              <StudioIcon name="star" />{{ tr(p.pinned ? "Unpin" : "Pin") }}
            </button>
            <button type="button" role="menuitem" tabindex="-1" @click="runMenuAction('copy', p)">
              <StudioIcon name="copy" /> {{ tr("Copy link") }}
            </button>
            <button type="button" role="menuitem" tabindex="-1" @click="runMenuAction('archive', p)">
              <StudioIcon name="archive" />{{ tr(p.archived ? "Restore" : "Archive") }}
            </button>
            <button
              type="button"
              role="menuitem"
              tabindex="-1"
              v-if="p.canDelete"
              class="danger"
              @click="runMenuAction('delete', p)"
            >
              <StudioIcon name="trash" /> {{ tr("Delete…") }}
            </button>
          </DropdownMenu>
        </article>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { tr, locale, numberLabel, stageDetail } from "../i18n";
import { clock, elapsed } from "../utils/creation";
import {
  type Entry,
  type Order,
  orders,
  projectDates,
  readOrder,
  rememberOrder,
  sortedEntries,
} from "../utils/library";
import { checkStatus } from "../utils/review";
import ScenePreview from "./ScenePreview.vue";
import { computed, ref, watch, onUnmounted } from "vue";
import ChoiceDropdown from "./ChoiceDropdown.vue";
import DropdownMenu from "./DropdownMenu.vue";
import StudioIcon from "./StudioIcon.vue";
import { humanizeLabel, formatTimeAgo } from "../utils/format";
import Badge from "./VisibilityBadge.vue";
import {accessFor,assetScope,type Scope} from "../utils/visibility";
import type {Board} from "../utils/projectSpace";
import type { ProjectSummary, WorkspaceEntry } from "../types";

const props = defineProps<{
  board?:Board;
  projects: ProjectSummary[];
  reload: number;
  workspaces: WorkspaceEntry[];
}>();

const emit = defineEmits<{
  (e:"visibility",scope:Scope):void;
  (e: "open-editor", id?: string, room?: boolean): void;
  (e: "import"): void;
  (e: "open-project", id: string): void;
  (e: "open-creation", id: string): void;
  (e: "hover-project", id: string): void;
  (e: "open-setup"): void;
  (e: "open-new-asset"): void;
  (e: "organize-project", p: ProjectSummary): void;
  (e: "toggle-pin", p: ProjectSummary): void;
  (e: "toggle-archive", p: ProjectSummary): void;
  (e: "delete-project", p: ProjectSummary): void;
  (e: "copy-link", p: ProjectSummary): void;
  (e: "unlink-workspace", slug: string): void;
}>();

// Keep the entire model visible. Extend the neutral studio backdrop through
// the side margins by sampling just the edge pixels of the same-origin preview.
function matchBackdrop(event: Event) {
  const img = event.target as HTMLImageElement;
  const tile = img.parentElement;
  if (!tile) return;
  const ratio = img.naturalWidth / img.naturalHeight;
  img.style.objectFit = ratio >= 1.48 ? "cover" : "contain";
  tile.style.removeProperty("background");
  if (ratio >= 1.48) return;
  const sample = document.createElement("canvas");
  sample.width = 2;
  sample.height = 12;
  const ctx = sample.getContext("2d");
  if (!ctx) return;
  try {
    ctx.drawImage(img, 0, 0, 1, img.naturalHeight, 0, 0, 1, 12);
    ctx.drawImage(img, img.naturalWidth - 1, 0, 1, img.naturalHeight, 1, 0, 1, 12);
    const pixels = ctx.getImageData(0, 0, 2, 12).data;
    if (pixels[3] < 220) return;
    const backdrop = (x: number) =>
      Array.from({ length: 12 }, (_, y) => {
        const offset = (y * 2 + x) * 4;
        return "rgb(" + pixels.slice(offset, offset + 3).join(",") + ")";
      }).join(",");
    tile.style.background =
      "linear-gradient(" +
      backdrop(0) +
      ") left/51% 100% no-repeat,linear-gradient(" +
      backdrop(1) +
      ") right/51% 100% no-repeat";
  } catch {
    /* External images can still display with the neutral background. */
  }
}
const launcher = ref<HTMLDialogElement>();
const kinds = ["All", "Models", "Scenes"] as const;
const filter = ref<(typeof kinds)[number]>("All");
const advanced = ref(false);

const local = ref<Entry[]>([]);
watch(
  () => props.reload,
  async (_, __, onCleanup) => {
    if (typeof window === "undefined") return;
    const ctrl = new AbortController();
    onCleanup(() => ctrl.abort());
    try {
      const response = await fetch("/api/portable", { signal: ctrl.signal });
      if (!response.ok) return;
      const { history = [], scenes = [] } = await response.json();
      local.value = [
        ...scenes.map((s: { id: string; date: number; created?: number }) => ({
          id: "scene:" + s.id,
          date: s.date,
          created: s.created || s.date,
          title: humanizeLabel(s.id.replaceAll("-", "_")),
          scene: true,
        })),
        ...history.map((s: { name?: string; revision: string; date: number; created?: number; scene?: boolean }) => ({
          id: "saved-" + s.revision,
          date: s.date,
          created: s.created || s.date,
          scene: Boolean(s.scene),
          title: (s.name || ".bdproject") + " · " + s.revision.slice(0, 7),
        })),
      ];
    } catch {
      /* The folder library also works with older offline servers. */
    }
  },
  { immediate: true },
);
const activeWorkspace = ref<string>("all");
const activeFolder = ref<string>("all");
const activeStatus = ref<"all" | "sim" | "pass" | "pinned" | "archived">("all");
const searchQuery = ref("");
const sortBy = ref<Order>(readOrder());
watch(sortBy, rememberOrder, { flush: "sync" });
const now = ref(Date.now());
let timer: ReturnType<typeof setInterval>;
function stamp(t?: number) {
  if (!t) return "—";
  if (sortBy.value === "created")
    return new Date(t).toLocaleDateString(locale.value, { day: "numeric", month: "short", year: "numeric" });
  return formatTimeAgo(new Date(t).toISOString(), now.value);
}
onUnmounted(() => clearInterval(timer));
const scopes=computed(()=>new Map(props.board?.main.map(a=>[a.build.id,assetScope(a)])));
const viewMode = ref<"grid" | "list">("grid");
const sortIcons: Record<Order, string> = {
  activity: "clock",
  created: "plus",
  name: "list",
  workspace: "folder",
  complexity: "graph",
  parts: "layers",
  pinned: "star",
};
const sortOptions = computed(() =>
  (Object.keys(orders) as Order[]).map((value) => ({ value, label: tr(orders[value]), icon: sortIcons[value] })),
);

function displayTitle(p: ProjectSummary): string {
  return p.displayName?.trim() || humanizeLabel(p.name);
}

const activeProjects = computed(() => props.projects.filter((p) => !p.archived));
const archivedProjects = computed(() => props.projects.filter((p) => Boolean(p.archived)));
const liveBuildingProjects = computed(() => activeProjects.value.filter((p) => Boolean(p.pipeline?.active)));

watch(
  () => liveBuildingProjects.value.length > 0,
  (active) => {
    clearInterval(timer);
    if (typeof window === "undefined") return;
    timer = setInterval(
      () => {
        now.value = Date.now();
      },
      active ? 1000 : 60000,
    );
  },
  { immediate: true },
);
const strictPassCount = computed(
  () => activeProjects.value.filter((p) => checkStatus(p.summary) === "passed").length,
);

const interactiveSimCount = computed(() => activeProjects.value.filter((p) => Boolean(p.hasSim)).length);

const workspaceOptions = computed(() => {
  const counts = new Map<string, number>();
  for (const p of activeProjects.value) {
    counts.set(p.workspace, (counts.get(p.workspace) || 0) + 1);
  }
  const bySlug = new Map<string, { slug: string; label: string; count: number; removable: boolean }>();
  for (const w of props.workspaces) {
    bySlug.set(w.slug, {
      slug: w.slug,
      label: w.name || humanizeLabel(w.slug),
      count: counts.get(w.slug) || 0,
      removable: w.slug !== "live" && w.slug !== "samples",
    });
  }
  for (const [slug, count] of counts.entries()) {
    if (!bySlug.has(slug)) {
      bySlug.set(slug, {
        slug,
        label: humanizeLabel(slug),
        count,
        removable: false,
      });
    }
  }
  return Array.from(bySlug.values()).sort((a, b) =>
    a.slug === "live" ? -1 : b.slug === "live" ? 1 : a.label.localeCompare(b.label),
  );
});

watch(workspaceOptions, (options) => {
  if (activeWorkspace.value !== "all" && !options.some((w) => w.slug === activeWorkspace.value)) {
    activeWorkspace.value = "all";
    activeFolder.value = "all";
  }
});
const folderOptions = computed(() => {
  const projects = activeStatus.value === "archived" ? archivedProjects.value : activeProjects.value;
  const base =
    activeWorkspace.value === "all" ? projects : projects.filter((p) => p.workspace === activeWorkspace.value);
  const map = new Map<string, { key: string; label: string; count: number }>();
  for (const p of base) {
    const tax = p.taxonomy && p.taxonomy.length > 0 ? p.taxonomy : [p.category || "general"];
    const key = tax.join("/");
    const leaf = tax.map((t) => humanizeLabel(t)).join(" / ");
    const existing = map.get(key);
    if (existing) existing.count++;
    else map.set(key, { key, label: leaf, count: 1 });
  }
  return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label));
});

const statusFilters = computed(() => [
  { id: "all" as const, label: "All" },
  { id: "sim" as const, label: "Interactive", count: interactiveSimCount.value },
  { id: "pass" as const, label: "Checks passed", count: strictPassCount.value },
  {
    id: "pinned" as const,
    label: "Pinned",
    count: activeProjects.value.filter((p) => p.pinned).length,
  },
  { id: "archived" as const, label: "Archived", count: archivedProjects.value.length },
]);

const visibleProjects = computed(() => {
  let list = activeStatus.value === "archived" ? [...archivedProjects.value] : [...activeProjects.value];

  if (activeWorkspace.value !== "all") {
    list = list.filter((p) => p.workspace === activeWorkspace.value);
  }
  if (activeFolder.value !== "all") {
    list = list.filter((p) => {
      const tax = p.taxonomy && p.taxonomy.length > 0 ? p.taxonomy : [p.category || "general"];
      return tax.join("/") === activeFolder.value;
    });
  }
  if (activeStatus.value === "sim") {
    list = list.filter((p) => Boolean(p.hasSim));
  } else if (activeStatus.value === "pass") {
    list = list.filter((p) => checkStatus(p.summary) === "passed");
  } else if (activeStatus.value === "pinned") {
    list = list.filter((p) => Boolean(p.pinned));
  }

  const q = searchQuery.value.trim().toLowerCase();
  if (q) {
    list = list.filter((p) => {
      const hay = [
        p.id,
        p.name,
        p.displayName || "",
        ...(p.series?.iterations.flatMap(i => [i.id, `V${i.number}`, i.label]) || []),
        p.workspace,
        ...(p.taxonomy || []),
        ...(p.tags || []),
        p.description || "",
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }

  return list;
});
const filtered = computed(
  () => activeWorkspace.value !== "all" || activeFolder.value !== "all" || activeStatus.value !== "all",
);
const entries = computed(() => {
  const items: Entry[] = visibleProjects.value.map((p) => ({
    p,
    id: p.id,
    title: displayTitle(p),
    ...projectDates(p),
    scene: [p.category, ...p.taxonomy, ...p.tags].some((x) => /^scenes?$/i.test(x)),
  }));
  if (!filtered.value)
    items.push(...local.value.filter((p) => p.title.toLowerCase().includes(searchQuery.value.trim().toLowerCase())));
  return sortedEntries(
    items.filter((p) => filter.value === "All" || p.scene === (filter.value === "Scenes")),
    sortBy.value,
    locale.value,
  );
});

function resetFilters() {
  filter.value = "All";
  activeWorkspace.value = "all";
  activeFolder.value = "all";
  activeStatus.value = "all";
  searchQuery.value = "";
}

function runMenuAction(action: string, p: ProjectSummary) {
  if (action === "open") emit("open-project", p.id);
  else if (action === "organize") emit("organize-project", p);
  else if (action === "pin") emit("toggle-pin", p);
  else if (action === "copy") emit("copy-link", p);
  else if (action === "archive") emit("toggle-archive", p);
  else if (action === "delete") {
    if (window.confirm(tr("Permanently delete the folder for {name}?", { name: displayTitle(p) }))) {
      emit("delete-project", p);
    }
  }
}
</script>
