<template>
  <section class="notebook" :class="{ compact, reading: mobileReading }">
    <div class="notebook-bar">
      <button
        v-if="mobileReading && subView === 'truths'"
        class="icon-action note-back"
        @click="mobileReading = false"
        :title="tr('Back')"
      >
        <StudioIcon name="arrow-left" />
      </button>
      <nav class="mode-switch">
        <button
          :class="{ chosen: subView === 'truths' }"
          @click="
            subView = 'truths';
            mobileReading = false;
          "
        >
          <StudioIcon name="list" :size="17" /> {{ tr("Notes") }}
        </button>
        <button :class="{ chosen: subView === 'brief' }" @click="openBriefView">
          <StudioIcon name="copy" :size="17" /> {{ tr("Brief") }} {{ briefNotes.length || "" }}
        </button>
        <button :class="{ chosen: subView === 'graph' }" @click="subView = 'graph'">
          <StudioIcon name="graph" :size="17" /> {{ tr("Graph") }}
        </button>
        <button v-if="!compact" :class="{ chosen: subView === 'photos' }" @click="subView='photos';showNewForm=false;mobileReading=false">
          <StudioIcon name="photo-match" :size="17"/> {{ tr("Photos") }}
        </button>
      </nav>
      <button v-if="subView!=='photos'" class="btn" @click="showNewForm = !showNewForm">
        <StudioIcon :name="showNewForm ? 'x' : 'plus'" :size="17" />{{ tr(showNewForm ? "Cancel" : "New note") }}
      </button>
      <DropdownMenu v-if="subView!=='photos'" class="brain-menu" :label="tr('More')">
        <button type="button" role="menuitem" tabindex="-1" :disabled="!project || busy" @click="ingestActive">
          <StudioIcon name="cube" :size="17" />{{ tr("Learn from project") }}
        </button>
        <button type="button" role="menuitem" tabindex="-1" :disabled="busy" @click="runDream">
          <StudioIcon name="layers" :size="17" />{{ tr("Consolidate notes") }}
        </button>
        <button
          type="button"
          role="menuitem"
          tabindex="-1"
          class="danger"
          v-if="selected"
          @click="deleteBrainPage(selected.id)"
        >
          <StudioIcon name="trash" :size="17" />{{ tr("Delete note…") }}
        </button>
      </DropdownMenu>
    </div>
    <div v-if="statusBanner" class="brain-feedback" role="status">
      {{ statusBanner }}
      <button class="icon-action" @click="statusBanner = ''" :title="tr('Close')"><StudioIcon name="x" /></button>
    </div>
    <PhotoDesk v-if="!compact && subView==='photos'" :scopes="availableScopes" :preferred="scopeFilter==='all'?'live':scopeFilter" can-create @create="$emit('photo-brief',$event)" />
    <div v-else-if="showNewForm" class="note-editor">
      <div class="action-row">
        <ChoiceDropdown
          v-model="newForm.type"
          icon="layers"
          :label="tr('Type')"
          :options="['preference', 'pattern', 'lesson', 'question'].map((value) => ({ value, label: tr(value) }))"
        />
        <input class="text-input" v-model="newForm.scope" :placeholder="tr('Scope')" :aria-label="tr('Scope')" />
      </div>
      <input class="text-input" v-model="newForm.title" :placeholder="tr('Title')" :aria-label="tr('Title')" />
      <textarea
        class="prompt-box"
        rows="6"
        v-model="newForm.compiledTruth"
        :placeholder="tr('What should we remember?')"
        :aria-label="tr('Note')"
      />
      <input class="text-input" v-model="newForm.tags" :placeholder="tr('Tags')" :aria-label="tr('Tags')" />
      <button
        class="btn primary"
        :disabled="!newForm.title.trim() || !newForm.compiledTruth.trim() || busy"
        @click="saveNewPage"
      >
        {{ tr("Save") }}
      </button>
    </div>
    <template v-else-if="subView === 'truths'">
      <div class="notebook-body">
        <aside class="note-index">
          <label class="find"
            ><StudioIcon name="search" :size="18" /><input
              v-model="searchQuery"
              type="search"
              :placeholder="tr('Find a decision or fix')"
              :aria-label="tr('Search')"
          /></label>
          <div class="note-filters">
            <ChoiceDropdown
              v-model="scopeFilter"
              :label="tr('Scope')"
              :options="[
                { value: 'all', label: tr('All scopes') },
                { value: 'global', label: tr('Global') },
                ...availableScopes.map((value) => ({ value, label: value })),
              ]"
            />
            <ChoiceDropdown
              v-model="typeFilter"
              :label="tr('Type')"
              :options="[
                { value: 'all', label: tr('All topics') },
                ...['preference', 'pattern', 'lesson', 'project', 'question', 'workspace'].map((value) => ({
                  value,
                  label: tr(value),
                })),
              ]"
            />
          </div>
          <div class="note-list">
            <button
              v-for="p in displayedPages"
              :key="p.id"
              :aria-pressed="selected?.id === p.id"
              @click="readNote(p.id)"
            >
              <strong
                ><StudioIcon
                  :name="
                    p.type === 'project'
                      ? 'cube'
                      : p.type === 'lesson'
                        ? 'check-circle'
                        : p.type === 'preference'
                          ? 'sliders'
                          : p.type === 'pattern'
                            ? 'layers'
                            : 'edit'
                  "
                  :size="16"
                />
                {{ p.title }}</strong
              ><span>{{ tr(p.type) }} · {{ p.scope === "global" ? tr("Global") : p.scope }}</span>
            </button>
            <p v-if="!displayedPages.length">{{ tr(loading ? "Loading…" : "No matching notes") }}</p>
          </div>
        </aside>
        <article v-if="selected" :key="selected.id" class="note-reader">
          <div class="note-kicker">
            <StudioIcon name="brain" :size="19" /> {{ tr(selected.type) }} / {{ confidence(selected.confidence) }}
          </div>
          <h1>{{ selected.title }}</h1>
          <p class="note-summary">{{ excerpt(selected.compiledTruth, 250) }}</p>
          <div class="action-row">
            <button class="btn" :class="{ primary: !selectedNote(selected) }" @click="toggleNote(selected)">
              {{ tr(selectedNote(selected) ? "Remove from brief" : "Add to brief") }}
            </button>
            <button class="text-action" @click="subView = 'graph'">
              <StudioIcon name="graph" :size="17" />{{ tr("Related") }} · {{ connected.length }}
            </button>
            <button v-if="project" class="text-action" @click="$emit('open-model')">
              {{ tr("Back to model") }} ↗
            </button>
          </div>
          <details class="note-source">
            <summary>{{ tr("Full note") }}</summary>
            <div class="md-prose" v-html="renderBrainMarkdown(selected.compiledTruth)" />
            <p>{{ selected.tags.join(" · ") }}</p>
            <code>{{ selected.filePath || selected.id }}</code>
          </details>
          <details class="note-source">
            <summary>{{ tr("Related notes & history") }}</summary>
            <button class="text-action" @click="subView = 'graph'">
              {{ tr("Related") }} ({{ connected.length }})
            </button>
            <p class="timeline-text">{{ selected.timeline || selected.updatedAt }}</p>
          </details>
        </article>
      </div>
    </template>
    <BrainGraph
      v-else-if="subView === 'graph'"
      :pages="pages"
      :initial="selected?.id"
      @read="readNote($event, true)"
    />
    <article class="note-reader wide-note" v-else>
      <div class="action-row">
        <h2>{{ tr("Brief") }} · {{ briefNotes.length }}</h2>
        <button class="btn primary" :disabled="!briefNotes.length" @click="copyNotes">{{ tr("Copy brief") }}</button>
      </div>
      <p v-if="!briefNotes.length">{{ tr("Select notes to include in your brief.") }}</p>
      <div v-for="note in briefNotes" :key="note.id" class="note-source">
        <strong>{{ note.title }}</strong>
        <p>{{ excerpt(note.compiledTruth) }}</p>
        <button class="text-action" @click="toggleNote(note)">{{ tr("Remove from brief") }}</button>
      </div>
      <template v-if="brief">
        <h3>{{ tr("Suggestions") }}</h3>
        <details v-for="group in groups" :key="group.key" class="note-source">
          <summary>{{ tr(group.label) }} · {{ brief[group.key].length }}</summary>
          <div v-for="note in brief[group.key]" :key="note.id" class="list-card">
            <strong>{{ note.title }}</strong>
            <p>{{ note.summary }}</p>
            <button class="text-action" v-if="pages.some((p) => p.id === note.id)" @click="readNote(note.id, true)">
              {{ tr("View source") }}
            </button>
          </div>
        </details>
      </template>
    </article>
  </section>
</template>

<script setup lang="ts">
import { tr } from "../i18n";
import { computed, defineAsyncComponent, onMounted, reactive, ref, watch } from "vue";
import type {PhotoBrief} from "../brain/photos";
const PhotoDesk = defineAsyncComponent(()=>import("../brain/PhotoDesk.vue"));
import ChoiceDropdown from "./ChoiceDropdown.vue";
import DropdownMenu from "./DropdownMenu.vue";
import StudioIcon from "./StudioIcon.vue";
import BrainGraph from "./BrainGraph.vue";
import { excerpt, relevantNotes } from "../utils/review";
import { briefNotes, toggleNote, selectedNote, noteSources } from "../utils/brief";
import type { BrainBrief, BrainPage, ProjectManifest, WorkspaceEntry } from "../types";

const props = defineProps<{
  compact?: boolean;
  noteId?: string;
  part?: string | null;
  project: ProjectManifest | null;
  workspaces: WorkspaceEntry[];
}>();

const subView = ref<"truths" | "graph" | "brief" | "photos">(
  !props.compact && new URLSearchParams(location.search).get("view")==="photos"?"photos":"truths"
);
watch(subView,(next,old)=>{
  if(props.compact || location.pathname!=="/brain" || (old!=="photos" && next!=="photos")) return;
  const url = new URL(location.href);
  if(next==="photos")url.searchParams.set("view","photos");
  else url.searchParams.delete("view");
  history.replaceState(history.state,"",url);
});
const scopeFilter = ref("all");
const typeFilter = ref("all");
const searchQuery = ref("");
const pages = ref<BrainPage[]>([]);
const searchResults = ref<BrainPage[] | null>(null);
defineEmits<{ "open-model": []; "photo-brief":[data:PhotoBrief] }>();
const mobileReading = ref(false);
const loading = ref(true);
const groups = [
  { key: "assumedDefaults", label: "Preferences" },
  { key: "riskAlerts", label: "Risks" },
  { key: "reusablePatterns", label: "Patterns" },
  { key: "relatedProjects", label: "Projects" },
  { key: "questionHistory", label: "Questions" },
] as const;
const brief = ref<BrainBrief | null>(null);
const selectedGraphNodeId = ref<string | null>(null);

const statusBanner = ref("");
const busy = ref(false);
const showNewForm = ref(false);

const newForm = reactive({
  type: "preference",
  scope: "global",
  title: "",
  compiledTruth: "",
  tags: "",
});

const availableScopes = computed(() => {
  const s = new Set<string>();
  for (const w of props.workspaces) s.add(w.slug);
  if (props.project?.workspace) s.add(props.project.workspace);
  for (const p of pages.value) if (p.scope !== "global") s.add(p.scope);
  return Array.from(s).sort();
});

const displayedPages = computed(() => {
  const base = searchResults.value !== null ? searchResults.value : pages.value;
  return base.filter((p) => {
    if (typeFilter.value !== "all" && p.type !== typeFilter.value) return false;
    return true;
  });
});

const selected = computed(() => {
  const entries = displayedPages.value;
  return (
    entries.find((p) => p.id === selectedGraphNodeId.value) ||
    (props.compact ? relevantNotes(entries, props.project, props.part || null)[0] : null) ||
    entries[0]
  );
});
const connected = computed(() => {
  const p = selected.value;
  if (!p) return [];
  const adjacency = [
    ...p.edges.map((e) => ({ id: e.target, rel: "→ " + e.rel })),
    ...(p.backlinks || []).map((e) => ({ id: e.src, rel: "← " + e.rel })),
  ];
  return adjacency.map((edge) => ({ ...edge, page: pages.value.find((n) => n.id === edge.id) }));
});
function confidence(value: string) {
  return value === "inferred" ? tr("Suggested") : value === "confirmed_by_user" ? tr("Confirmed") : value;
}
function readNote(id: string, reset = false) {
  if (reset) {
    searchQuery.value = "";
    searchResults.value = null;
    typeFilter.value = "all";
  }
  selectedGraphNodeId.value = id;
  mobileReading.value = true;
  subView.value = "truths";
}
async function copyNotes() {
  try {
    await navigator.clipboard.writeText(
      noteSources()
        .map((p) => "# " + p.title + " · " + p.confidence + "\n" + p.text + "\n" + p.id)
        .join("\n\n"),
    );
    statusBanner.value = tr("Copied");
  } catch {
    statusBanner.value = tr("Clipboard unavailable");
  }
}
function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatInlineMd(line: string): string {
  let out = escapeHtml(line);
  // Inline code spans first (protect contents from bold matching)
  const codeTokens: string[] = [];
  out = out.replace(/`([^`]+)`/g, (_, inner) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code>${inner}</code>`);
    return `@@CODE${idx}@@`;
  });
  // Wiki links [[scope/dir/slug]] -> styled chip
  out = out.replace(/\[\[([^\]]+)\]\]/g, (_, target) => {
    const label = String(target).split("/").pop() || target;
    return `<span class="md-wiki-chip">${label}</span>`;
  });
  // Bold **text** and italic *text*
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1<em>$2</em>");
  // Restore code tokens
  out = out.replace(/@@CODE(\d+)@@/g, (_, i) => codeTokens[Number(i)] || "");
  return out;
}

function renderBrainMarkdown(raw: string | null | undefined): string {
  if (!raw) return "";
  const lines = String(raw).replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let listTag: "ul" | "ol" | null = null;
  const closeList = () => {
    if (listTag) {
      blocks.push(`</${listTag}>`);
      listTag = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }
    const hMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (hMatch) {
      closeList();
      blocks.push(`<h4>${formatInlineMd(hMatch[1])}</h4>`);
      continue;
    }
    const ulMatch = line.match(/^[-*]\s+(.+)$/);
    if (ulMatch) {
      if (listTag !== "ul") {
        closeList();
        listTag = "ul";
        blocks.push("<ul>");
      }
      blocks.push(`<li>${formatInlineMd(ulMatch[1])}</li>`);
      continue;
    }
    const olMatch = line.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      if (listTag !== "ol") {
        closeList();
        listTag = "ol";
        blocks.push("<ol>");
      }
      blocks.push(`<li>${formatInlineMd(olMatch[1])}</li>`);
      continue;
    }
    closeList();
    blocks.push(`<p>${formatInlineMd(line)}</p>`);
  }
  closeList();
  return blocks.join("");
}

let requestId = 0,
  searchId = 0;
async function fetchBrain() {
  const id = ++requestId;
  loading.value = true;
  try {
    const res = await fetch("/api/brain/pages?scope=" + encodeURIComponent(scopeFilter.value));
    if (!res.ok) throw Error();
    const data = await res.json();
    if (id === requestId) pages.value = data.pages || [];
  } catch {
    statusBanner.value = tr("Could not load notes");
  } finally {
    if (id === requestId) loading.value = false;
  }
}
watch([searchQuery, scopeFilter, loading], ([value, scope], _, onCleanup) => {
  const id = ++searchId;
  const q = value.trim();
  searchResults.value = null;
  if (!q || loading.value) return;
  const timer = setTimeout(async () => {
    try {
      const res = await fetch(
        "/api/brain/search?q=" +
          encodeURIComponent(q) +
          (scope === "all" ? "" : "&scope=" + encodeURIComponent(scope)),
      );
      if (!res.ok) throw Error();
      const results = await res.json();
      if (searchId === id) searchResults.value = results;
    } catch {
      if (searchId === id) statusBanner.value = tr("Could not load notes");
    }
  }, 180);
  onCleanup(() => clearTimeout(timer));
});
async function ingestActive() {
  if (!props.project) return;
  busy.value = true;
  try {
    const res = await fetch(`/api/brain/ingest/${encodeURIComponent(props.project.id)}`, { method: "POST" });
    if (res.ok) {
      const out = await res.json();
      statusBanner.value = tr("Notes added") + " · " + out.createdLessons.length;
      await fetchBrain();
    }
  } finally {
    busy.value = false;
  }
}

async function runDream() {
  busy.value = true;
  try {
    const res = await fetch("/api/brain/dream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope: scopeFilter.value }),
    });
    if (res.ok) {
      const rep = await res.json();
      statusBanner.value = tr("Patterns") + " · " + rep.promotedPatterns.length;
      await fetchBrain();
    }
  } finally {
    busy.value = false;
  }
}

async function openBriefView() {
  subView.value = "brief";
  const res = await fetch("/api/brain/brief", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      assetId: props.project?.hasReferenceBrief ? props.project.id : undefined,
      scope: props.project?.brainPageId?.split("/")[0] || props.project?.workspace || "global",
      query: `${props.project?.projectId || ""} ${props.project?.name || ""} ${props.project?.description || ""}`,
      category: props.project?.category || "",
      taxonomy: props.project?.taxonomy || [],
    }),
  });
  if (res.ok) {
    brief.value = await res.json();
  }
}

async function saveNewPage() {
  const res = await fetch("/api/brain/page", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      scope: newForm.scope.trim() || "global",
      type: newForm.type,
      title: newForm.title.trim(),
      compiledTruth: newForm.compiledTruth.trim(),
      tags: newForm.tags
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      confidence: "confirmed_by_user",
    }),
  });
  if (res.ok) {
    newForm.title = "";
    newForm.compiledTruth = "";
    newForm.tags = "";
    showNewForm.value = false;
    statusBanner.value = tr("Saved");
    await fetchBrain();
  }
}

async function deleteBrainPage(id: string) {
  if (!window.confirm(tr("Delete this note?"))) return;
  const res = await fetch(`/api/brain/page?id=${encodeURIComponent(id)}`, { method: "DELETE" });
  if (res.ok) {
    briefNotes.value = briefNotes.value.filter((p) => p.id !== id);
    mobileReading.value = false;
    await fetchBrain();
  }
}

watch(scopeFilter, () => {
  fetchBrain();
  selectedGraphNodeId.value = null;
  pages.value = [];
});

watch(
  () => props.project?.id,
  () => {
    if (subView.value === "brief") openBriefView();
  },
);

watch(
  () => props.noteId,
  (id) => {
    if (id) readNote(id, true);
  },
  { immediate: true },
);
onMounted(() => {
  fetchBrain();
});

defineExpose({
  refresh: fetchBrain,
  readNote,
  setSubView: (v: "truths" | "graph" | "brief") => {
    if (v === "brief") openBriefView();
    else subView.value = v;
  },
});
</script>
