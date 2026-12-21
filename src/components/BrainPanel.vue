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
        <button v-if="!compact && isLearningHost" :class="{ chosen: subView === 'characters' }" @click="openCharactersView">
          <StudioIcon name="walk" :size="17"/> {{ tr("Characters") }}
          <span v-if="characterMemory.receipts.length + characterMemory.preferences.length" class="tab-pill">{{ characterMemory.receipts.length + characterMemory.preferences.length }}</span>
        </button>
      </nav>
      <button v-if="subView!=='photos' && subView!=='characters'" class="btn note-new" :aria-label="tr(showNewForm?'Cancel':'New note')" @click="showNewForm = !showNewForm">
        <StudioIcon :name="showNewForm ? 'x' : 'plus'" :size="17" /><span>{{ tr(showNewForm ? "Cancel" : "New note") }}</span>
      </button>
      <DropdownMenu v-if="subView!=='photos' && subView!=='characters'" class="brain-menu" :label="tr('More')">
        <button type="button" role="menuitem" tabindex="-1" @click="openLibrary">
          <StudioIcon name="list" :size="17" />{{ tr("Knowledge library") }} ↗
        </button>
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
          <PhysicalLearning v-if="compact && project && isLearningHost" :key="project.id" :project-id="project.id" />
          <div v-if="compact && project" class="note-context">
            <strong>{{contextual ? project.displayName || project.name : tr('All memory')}}</strong>
            <button class="text-action" @click="chooseContext">{{tr(contextual?'All memory':'This model')}}</button>
            <span v-if="contextual">{{project.workspace}}<template v-if="part"> · {{part}}</template></span><span v-else/>
            <button class="text-action" @click="$emit('all-memory')">{{tr("Design Brain")}} ↗</button>
          </div>
          <label class="find"
            ><StudioIcon name="search" :size="18" /><input
              v-model="searchQuery"
              type="search"
              :placeholder="tr('Find a decision or fix')"
              :aria-label="tr('Search')"
          /></label>
          <div class="note-filters">
            <ChoiceDropdown
              v-if="!contextual" v-model="scopeFilter"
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
          <div v-if="selected.type==='project'" class="note-provenance">
            {{tr("Saved note")}} · {{selected.scope}} · {{new Date(selected.updatedAt).toLocaleDateString()}}
          </div>
          <div class="note-kicker">
            <StudioIcon name="brain" :size="19" /> {{ tr(selected.type) }} / {{ confidence(selected.confidence) }}
          </div>
          <h1>{{ selected.title }}</h1>
          <p v-if="selected.compiledTruth" class="note-summary">{{ excerpt(selected.compiledTruth, 250) }}</p>
          <p v-else class="note-summary">{{tr("No written summary yet.")}}</p>
          <div class="action-row">
            <button class="btn" :class="{ primary: !selectedNote(selected) }" @click="toggleNote(selected)">
              {{ tr(selectedNote(selected) ? "Remove from brief" : "Add to brief") }}
            </button>
            <button class="text-action" @click="subView = 'graph'">
              <StudioIcon name="graph" :size="17" />{{ tr("Related") }} · {{ connected.length }}
            </button>
            <button v-if="linkedModel" class="text-action" @click="project?.id===linkedModel.id ? $emit('open-model') : $emit('go-model',linkedModel.id)">
              {{tr("Open model")}} · {{linkedModel.displayName || linkedModel.name}} ↗
            </button>
            <button v-else-if="project && selected.type!=='project'" class="text-action" @click="$emit('open-model')">
              {{ tr("Back to model") }} ↗
            </button>
          </div>
          <details class="note-source" open>
            <summary>{{ tr("Full note") }}</summary>
            <div class="md-prose" v-html="renderBrainMarkdown(selected.compiledTruth)" />
            <div v-if="selected.tags.length" class="note-tags-row">
              <span v-for="t in selected.tags" :key="t" class="note-tag-chip">{{ t }}</span>
            </div>
            <footer class="note-file-meta" :title="displaySourcePath(selected.filePath || selected.id)">
              <span>{{ tr("Source") }}</span>
              <code>{{ displaySourcePath(selected.filePath || selected.id) }}</code>
            </footer>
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
    <article class="note-reader wide-note char-mem-view" v-else-if="subView === 'characters'">
      <div class="action-row">
        <div>
          <h2>{{ tr("Character Memory") }}</h2>
          <p class="char-mem-sub">{{ tr("Strict two-bucket separation: verified anatomical receipts are digest-pinned and immutable; expressive style defaults require explicit consent and can be forgotten at any time.") }}</p>
        </div>
        <button class="btn" :disabled="charLoading" @click="fetchCharacterMemory">{{ tr("Refresh") }}</button>
      </div>

      <section class="char-bucket">
        <header class="char-bucket-head">
          <h3>{{ tr("Consented Expressive Style Defaults") }} · {{ characterMemory.preferences.length }}</h3>
          <span class="bucket-tag">{{ tr("Bucket 2 · Scoped & forgettable") }}</span>
        </header>
        <p v-if="!characterMemory.preferences.length" class="char-empty">
          {{ tr("No consented character style defaults saved yet. Save eye or posture defaults inside Human Studio with explicit consent.") }}
        </p>
        <div v-else class="char-grid">
          <div v-for="p in characterMemory.preferences" :key="p.pref_id" class="char-card">
            <div class="char-card-top">
              <strong>{{ p.asset_id || "Workspace default" }} · {{ p.domain.replaceAll("_", " ") }}</strong>
              <button type="button" class="text-action" @click="forgetCharacterPref(p)">{{ tr("Forget") }}</button>
            </div>
            <div class="char-meta"><span>{{ formatScopeKey(p.scope_key) }}</span></div>
            <div class="char-chips">
              <span v-for="(val, key) in p.params" :key="String(key)">{{ String(key).replaceAll("_", " ") }}: <b>{{ val }}</b></span>
            </div>
          </div>
        </div>
      </section>

      <section class="char-bucket">
        <header class="char-bucket-head">
          <h3>{{ tr("Verified Anatomical Receipts") }} · {{ characterMemory.receipts.length }}</h3>
          <span class="bucket-tag ok">{{ tr("Bucket 1 · Read-only") }}</span>
        </header>
        <p v-if="!characterMemory.receipts.length" class="char-empty">
          {{ tr("No verified character receipts yet. Rehearse a character in Human Studio to record host-verified body and eye/face receipts.") }}
        </p>
        <template v-else>
          <div class="char-grid">
            <div v-for="r in visibleCharacterReceipts" :key="r.receipt_id" class="char-card">
              <div class="char-card-top">
                <strong>{{ r.asset_id }} · {{ r.kind === "human_body" ? "Body rig" : "Eyes & face" }}</strong>
                <span class="bucket-tag" :class="r.state === 'verified' ? 'ok' : ''">{{ r.state.toUpperCase() }}</span>
              </div>
              <div class="char-meta">
                <span>{{ formatScopeKey(r.scope_key) }}</span>
                <span v-if="r.stature_m"> · {{ Number(r.stature_m).toFixed(2) }} m</span>
                <span v-if="r.interpupillary_m"> · IPD {{ Math.round(Number(r.interpupillary_m) * 1000) }} mm</span>
              </div>
              <div class="char-chips">
                <span v-if="r.checks?.max_stance_foot_slip_mm !== undefined">Slip {{ Number(r.checks.max_stance_foot_slip_mm).toFixed(2) }} mm</span>
                <span v-if="r.checks?.max_vor_slip_deg !== undefined">VOR {{ Number(r.checks.max_vor_slip_deg).toFixed(2) }}°</span>
                <span v-if="r.checks?.skin_fold_passed !== undefined">Skin fold {{ r.checks.skin_fold_passed ? "0 creases" : "check" }}</span>
                <span>Rig <code>{{ String(r.rig_digest || "").slice(0, 10) }}</code></span>
              </div>
            </div>
          </div>
          <button
            v-if="characterMemory.receipts.length > 6"
            type="button"
            class="text-action"
            @click="showAllReceipts = !showAllReceipts"
          >
            {{ showAllReceipts ? tr("Show recent 6") : `${tr("Show all")} ${characterMemory.receipts.length}` }}
          </button>
        </template>
      </section>
    </article>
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
      <PhysicalLearning v-if="project?.id && isLearningHost" :key="project.id" :project-id="project.id" />
      <SurfaceLearning v-if="project?.id && isLearningHost" :project-id="project.id" compact @learned="learningEpoch++"/>
      <RevisionLearning v-if="project?.id && isLearningHost" :project-id="project.id" @learned="learningEpoch++"/>
      <PartMemoryCard :key="learningEpoch"
        v-if="project || partMemoryScope"
        :project-id="project?.id"
        :scope="partMemoryScope"
        compact
        @notify="statusBanner = $event"
      />
    </article>
  </section>
</template>

<script setup lang="ts">
function openLibrary() {
  window.open("/library.html", "_blank", "noopener,noreferrer");
}
import { tr } from "../i18n";
import { computed, defineAsyncComponent, onMounted, reactive, ref, watch } from "vue";
import type {PhotoBrief} from "../brain/photos";
const PhotoDesk = defineAsyncComponent(()=>import("../brain/PhotoDesk.vue"));
const PhysicalLearning=defineAsyncComponent(()=>import("../brain/PhysicalLearning.vue"));
const SurfaceLearning=defineAsyncComponent(()=>import("../brain/SurfaceLearning.vue"));
const RevisionLearning=defineAsyncComponent(()=>import("../brain/RevisionLearning.vue"));
const isLearningHost=typeof location!=="undefined"&&["127.0.0.1","localhost","[::1]"].includes(location.hostname);
const learningEpoch=ref(0);
const PartMemoryCard = defineAsyncComponent(()=>import("../brain/PartMemoryCard.vue"));
import ChoiceDropdown from "./ChoiceDropdown.vue";
import DropdownMenu from "./DropdownMenu.vue";
import StudioIcon from "./StudioIcon.vue";
import BrainGraph from "./BrainGraph.vue";
import { excerpt, relevantNotes, contextualNotes, noteModel } from "../utils/review";
import { briefNotes, toggleNote, selectedNote, noteSources } from "../utils/brief";
import type { BrainBrief, BrainPage, ProjectManifest, ProjectSummary, WorkspaceEntry } from "../types";

const props = defineProps<{
  compact?: boolean;
  models?: ProjectSummary[];
  noteId?: string;
  part?: string | null;
  project: ProjectManifest | null;
  workspaces: WorkspaceEntry[];
}>();

const subView = ref<"truths" | "graph" | "brief" | "photos" | "characters">(
  !props.compact && new URLSearchParams(location.search).get("view")==="photos"?"photos":"truths"
);
type CharacterReceipt = {
  receipt_id: string;
  scope_key: string;
  asset_id: string;
  kind: string;
  rig_digest: string;
  state: string;
  stature_m?: number | null;
  interpupillary_m?: number | null;
  checks?: Record<string, unknown>;
  created_at: string;
};
type CharacterPref = {
  pref_id: string;
  scope_key: string;
  asset_id?: string | null;
  domain: string;
  params: Record<string, unknown>;
  consented: boolean;
  updated_at: string;
};
const charLoading = ref(false);
const showAllReceipts = ref(false);
const characterMemory = ref<{ receipts: CharacterReceipt[]; preferences: CharacterPref[] }>({
  receipts: [],
  preferences: [],
});
const visibleCharacterReceipts = computed(() =>
  showAllReceipts.value ? characterMemory.value.receipts : characterMemory.value.receipts.slice(0, 6),
);
function formatScopeKey(raw: string): string {
  if (!raw) return "live";
  if (raw.startsWith("[")) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length >= 2) {
        const [ws, proj, ed, br] = arr.map((x) => String(x || "").trim()).filter(Boolean);
        return [ws && proj ? `${ws} / ${proj}` : ws || proj, ed && br ? `${ed} (${br})` : ed || br]
          .filter(Boolean)
          .join(" · ");
      }
    } catch {
      /* fallback below */
    }
  }
  return raw.replaceAll("::", " · ");
}
async function fetchCharacterMemory() {
  if (!isLearningHost) return;
  charLoading.value = true;
  try {
    const res = await fetch("/api/brain/characters?limit=80");
    if (res.ok) {
      const data = await res.json();
      characterMemory.value = {
        receipts: Array.isArray(data.receipts) ? data.receipts : [],
        preferences: Array.isArray(data.preferences) ? data.preferences : [],
      };
    }
  } catch {
    /* Optional host-local character memory */
  } finally {
    charLoading.value = false;
  }
}
function openCharactersView() {
  subView.value = "characters";
  showNewForm.value = false;
  mobileReading.value = false;
  void fetchCharacterMemory();
}
async function forgetCharacterPref(p: CharacterPref) {
  try {
    const res = await fetch("/api/brain/characters/forget", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-BlueDraft-Build": "1" },
      body: JSON.stringify({
        scopeKey: p.scope_key,
        assetId: p.asset_id || "aria_live",
        domain: p.domain,
        bucket: "expressive",
      }),
    });
    if (res.ok) {
      statusBanner.value = tr("Character style default forgotten");
      await fetchCharacterMemory();
    } else {
      const err = await res.json().catch(() => ({}));
      statusBanner.value = err?.error || tr("Could not forget character style default");
    }
  } catch {
    statusBanner.value = tr("Could not forget character style default");
  }
}
watch(subView,(next,old)=>{
  if(props.compact || location.pathname!=="/brain" || (old!=="photos" && next!=="photos")) return;
  const url = new URL(location.href);
  if(next==="photos")url.searchParams.set("view","photos");
  else url.searchParams.delete("view");
  history.replaceState(history.state,"",url);
});
const scopeFilter = ref("all");
const contextual = ref(!!props.compact);
function chooseContext() {
  contextual.value = !contextual.value;
  scopeFilter.value="all";
  searchQuery.value="";
  selectedGraphNodeId.value=null;
  mobileReading.value=false;
}
const typeFilter = ref("all");
const searchQuery = ref("");
const pages = ref<BrainPage[]>([]);
const searchResults = ref<BrainPage[] | null>(null);
defineEmits<{ "open-model": []; "go-model":[id:string]; "all-memory":[]; "photo-brief":[data:PhotoBrief] }>();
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
function displaySourcePath(raw: string): string {
  const s = String(raw || "");
  const marker = "/.bluedraft/brain/";
  const idx = s.indexOf(marker);
  if (idx >= 0) return s.slice(idx + marker.length);
  if (/^\/(?:Users|home|private|tmp|var|Volumes)\//.test(s)) {
    const parts = s.split("/").filter(Boolean);
    return parts.slice(-3).join("/");
  }
  return s;
}

const statusBanner = ref("");
const busy = ref(false);
const showNewForm = ref(false);

const newForm = reactive({
  type: "preference",
  scope: props.compact && props.project ? props.project.workspace : "global",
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

const partMemoryScope = computed(() => {
  const raw =
    (props.project?.workspace && props.project.workspace !== "global" ? props.project.workspace : "") ||
    (scopeFilter.value !== "all" && scopeFilter.value !== "global" ? scopeFilter.value : "");
  return raw;
});

const displayedPages = computed(() => {
  const base = searchResults.value !== null ? searchResults.value : pages.value;
  const current=props.project;
  const visible=base.filter((p) => {
    if (typeFilter.value !== "all" && p.type !== typeFilter.value) return false;
    return true;
  });
  if(!current || !contextual.value) return visible;
  return contextualNotes(visible,current,props.part || null,selectedGraphNodeId.value);
});

const selected = computed(() => {
  const entries = displayedPages.value;
  return (
    entries.find((p) => p.id === selectedGraphNodeId.value) ||
    (props.compact ? relevantNotes(entries, props.project, props.part || null)[0] : null) ||
    entries[0]
  );
});
const linkedModel = computed(() => noteModel(selected.value,props.project,props.models || []));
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
          "&scope=" + encodeURIComponent(scope),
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
  const target = pages.value.find((p) => p.id === id) || selected.value;
  const isPattern = target?.id === id && target?.type === "pattern";
  const prompt = isPattern
    ? tr("Dismiss this pattern? It will be removed and will not regenerate from existing projects.")
    : tr("Delete this note?");
  if (!window.confirm(prompt)) return;
  const res = isPattern
    ? await fetch("/api/brain/patterns/dismiss", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          scope: target?.scope || null,
          expectedRevision: target?.revision,
        }),
      })
    : await fetch(`/api/brain/page?id=${encodeURIComponent(id)}`, { method: "DELETE" });
  if (res.ok) {
    briefNotes.value = briefNotes.value.filter((p) => p.id !== id);
    mobileReading.value = false;
    statusBanner.value = tr(isPattern ? "Pattern dismissed" : "Note deleted");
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
    if(props.compact) {
      contextual.value=true;
      scopeFilter.value="all";
      selectedGraphNodeId.value=null;
      mobileReading.value=false;
      if(!showNewForm.value)newForm.scope=props.project?.workspace || "global";
    }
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
  if (!props.compact && isLearningHost) void fetchCharacterMemory();
});

defineExpose({
  refresh: () => {
    fetchBrain();
    if (!props.compact && isLearningHost) void fetchCharacterMemory();
  },
  readNote,
  setSubView: (v: "truths" | "graph" | "brief") => {
    if (v === "brief") openBriefView();
    else subView.value = v;
  },
});
</script>

<style scoped>
.tab-pill {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--cyan, #2254e6) 14%, transparent);
  color: var(--cyan, #2254e6);
}
@container brain (max-width: 560px) {
  .notebook:not(.compact) .notebook-bar .mode-switch {
    height: auto;
    flex-wrap: wrap;
    row-gap: 2px;
    column-gap: 10px;
    justify-content: center;
    padding-bottom: 4px;
  }
  .notebook:not(.compact) .notebook-bar .mode-switch button:not(.btn) {
    font-size: 13px;
    min-height: 36px;
    padding: 4px 2px;
  }
}
.char-mem-view {
  display: grid;
  gap: 20px;
  align-content: start;
}
.char-mem-sub {
  margin: 4px 0 0;
  color: var(--text-muted);
  font-size: 13px;
  max-width: 68ch;
}
.char-bucket {
  display: grid;
  gap: 10px;
}
.char-bucket-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.char-bucket-head h3 {
  margin: 0;
  font-size: 15px;
}
.bucket-tag {
  font-size: 11px;
  font-weight: 600;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--border, #dce2ec);
  color: var(--text-muted);
}
.bucket-tag.ok {
  background: var(--green-soft, #e2f6ef);
  color: var(--green, #105e4e);
  border-color: color-mix(in srgb, var(--green, #105e4e) 35%, transparent);
}
.char-empty {
  margin: 0;
  padding: 14px 16px;
  border-radius: 12px;
  border: 1px dashed var(--border, #dce2ec);
  color: var(--text-muted);
  font-size: 13px;
}
.char-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 12px;
}
.char-card {
  display: grid;
  gap: 7px;
  padding: 13px 15px;
  border-radius: 14px;
  border: 1px solid var(--border, #dce2ec);
  background: var(--bg-panel, #fff);
}
.char-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.char-meta {
  font-size: 12px;
  color: var(--text-muted);
  word-break: break-word;
}
.char-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
}
.char-chips > span {
  padding: 2px 8px;
  border-radius: 8px;
  background: var(--bg-root, #f4f6fa);
  border: 1px solid var(--border, #e5eaf2);
}
</style>
