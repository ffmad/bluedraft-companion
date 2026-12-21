<script lang="ts">
// Module-scoped 5-second Undo registry (Finding 4): survives component unmount & navigation
// without prematurely committing destructive withdrawals, and binds each timer immutably to
// its original `{ ownerScope, ownerSpaceProject }`.
import { reactive } from "vue";

interface SharedDonor {
  origin: string;
  revision: string;
  solver: string;
  source: string;
  label: string | null;
  modality: string;
  consentBasis: string;
  savedAt: number | null;
  componentCount: number;
  semanticCount: number;
  structuralCount: number;
  relationCount: number;
  roles: string[];
}

interface SharedPendingRemoval {
  key: string;
  donor: SharedDonor;
  ownerScope: string;
  ownerSpaceProject: string;
  timer: ReturnType<typeof setTimeout>;
}

const pendingState = reactive<{ items: Record<string, SharedPendingRemoval>; version: number }>({
  items: {},
  version: 0,
});

function ownerKeyOf(scope: string, spaceProject: string): string {
  return `${scope}::${spaceProject}`;
}
</script>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import StudioIcon from "../components/StudioIcon.vue";
import { tr } from "../i18n";

type PartMemoryDonor = SharedDonor;

interface PartMemoryDisclosure {
  kept: string;
  sent: string;
  control: string;
}

const props = withDefaults(
  defineProps<{
    scope?: string;
    spaceProject?: string;
    projectId?: string;
    revision?: number;
    compact?: boolean;
  }>(),
  {
    scope: "",
    spaceProject: "",
    projectId: "",
    revision: 0,
    compact: false,
  },
);

const emit = defineEmits<{
  notify: [message: string];
}>();

const loading = ref(false);
const saving = ref(false);
const error = ref("");
const enabled = ref(true);
const maxDonors = ref(64);
const donors = ref<PartMemoryDonor[]>([]);
const resolvedOwner = ref<{ scope: string; spaceProject: string } | null>(null);
const disclosure = ref<PartMemoryDisclosure>({
  kept: "",
  sent: "",
  control: "",
});
// Bind Clear All confirmation strictly to the exact owner that initiated it (Finding 4)
const confirmClearOwner = ref<{ scope: string; spaceProject: string } | null>(null);
// Monotonic request epoch prevents stale async response from project A overwriting project B!
let loadEpoch = 0;

const displayScope = computed(() => resolvedOwner.value?.scope || props.scope || "");
const displaySpaceProject = computed(() => resolvedOwner.value?.spaceProject || props.spaceProject || "");

const confirmClear = computed(
  () =>
    Boolean(
      confirmClearOwner.value &&
        resolvedOwner.value &&
        confirmClearOwner.value.scope === resolvedOwner.value.scope &&
        confirmClearOwner.value.spaceProject === resolvedOwner.value.spaceProject,
    ),
);

const activePendingForOwner = computed(() => {
  void pendingState.version;
  if (!resolvedOwner.value) return [];
  const oKey = ownerKeyOf(resolvedOwner.value.scope, resolvedOwner.value.spaceProject);
  return Object.values(pendingState.items).filter(
    (item) => ownerKeyOf(item.ownerScope, item.ownerSpaceProject) === oKey,
  );
});

const visibleDonors = computed(() => {
  const hiddenOrigins = new Set(activePendingForOwner.value.map((p) => p.donor.origin));
  return hiddenOrigins.size ? donors.value.filter((d) => !hiddenOrigins.has(d.origin)) : donors.value;
});

function formatDate(ts: number | null): string {
  if (!ts) return "";
  try {
    return new Date(ts).toLocaleDateString();
  } catch {
    return "";
  }
}

function consentLabel(basis: string): string {
  if (basis === "auto_approved") return tr("Auto-approved");
  if (basis === "owner_explicit") return tr("Explicitly taught");
  return tr("Reviewed");
}

async function load() {
  const epoch = ++loadEpoch;
  loading.value = true;
  error.value = "";
  try {
    const qs = new URLSearchParams();
    if (props.projectId) qs.set("projectId", props.projectId);
    if (props.scope && !["global", "all"].includes(props.scope.trim().toLowerCase())) {
      qs.set("scope", props.scope.trim().toLowerCase());
    }
    if (props.spaceProject) qs.set("spaceProject", props.spaceProject.trim().toLowerCase());
    if (![...qs.keys()].length) {
      if (epoch !== loadEpoch) return;
      resolvedOwner.value = null;
      donors.value = [];
      loading.value = false;
      return;
    }
    const res = await fetch(`/api/brain/part-memory/view?${qs.toString()}`);
    if (epoch !== loadEpoch) return;
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      if (epoch !== loadEpoch) return;
      throw new Error(body.error || "Could not load learning memory");
    }
    const data = await res.json();
    if (epoch !== loadEpoch) return;
    resolvedOwner.value = data.scope ? { scope: data.scope.scope, spaceProject: data.scope.spaceProject } : null;
    enabled.value = data.enabled !== false;
    maxDonors.value = Number(data.maxDonors) || 64;
    donors.value = Array.isArray(data.donors) ? data.donors : [];
    if (data.disclosure) disclosure.value = data.disclosure;
  } catch (err) {
    if (epoch === loadEpoch) {
      error.value = String(err instanceof Error ? err.message : err);
    }
  } finally {
    if (epoch === loadEpoch) loading.value = false;
  }
}

async function toggleEnabled() {
  if (saving.value || !resolvedOwner.value) return;
  const targetOwner = { ...resolvedOwner.value };
  const epoch = loadEpoch;
  saving.value = true;
  error.value = "";
  try {
    const next = !enabled.value;
    const res = await fetch("/api/brain/part-memory/toggle", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scope: targetOwner.scope,
        spaceProject: targetOwner.spaceProject,
        enabled: next,
      }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || "Could not update learning setting");
    }
    const data = await res.json();
    if (epoch !== loadEpoch) return;
    enabled.value = data.enabled !== false;
    donors.value = Array.isArray(data.donors) ? data.donors : donors.value;
    emit(
      "notify",
      tr(enabled.value ? "Component-graph learning enabled" : "Component-graph learning paused"),
    );
  } catch (err) {
    if (epoch === loadEpoch) error.value = String(err instanceof Error ? err.message : err);
  } finally {
    if (epoch === loadEpoch) saving.value = false;
  }
}

async function commitRemoval(origin: string, ownerScope: string, ownerSpaceProject: string) {
  try {
    const res = await fetch("/api/brain/part-memory/withdraw", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scope: ownerScope,
        spaceProject: ownerSpaceProject,
        origin,
      }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || "Could not remove learned donor");
    }
    if (resolvedOwner.value?.scope === ownerScope && resolvedOwner.value?.spaceProject === ownerSpaceProject) {
      donors.value = donors.value.filter((d) => d.origin !== origin);
    }
    emit("notify", tr("Learned component graph removed"));
  } catch (err) {
    if (resolvedOwner.value?.scope === ownerScope && resolvedOwner.value?.spaceProject === ownerSpaceProject) {
      error.value = String(err instanceof Error ? err.message : err);
      await load();
    }
  }
}

function scheduleRemove(donor: PartMemoryDonor) {
  if (!resolvedOwner.value) return;
  confirmClearOwner.value = null;
  const ownerScope = resolvedOwner.value.scope;
  const ownerSpaceProject = resolvedOwner.value.spaceProject;
  const key = `${ownerKeyOf(ownerScope, ownerSpaceProject)}::${donor.origin}`;
  if (pendingState.items[key]) {
    clearTimeout(pendingState.items[key].timer);
    delete pendingState.items[key];
  }
  const timer = setTimeout(() => {
    const entry = pendingState.items[key];
    if (!entry) return;
    delete pendingState.items[key];
    pendingState.version += 1;
    void commitRemoval(entry.donor.origin, entry.ownerScope, entry.ownerSpaceProject);
  }, 5000);
  pendingState.items[key] = { key, donor, ownerScope, ownerSpaceProject, timer };
  pendingState.version += 1;
}

function undoRemove(key: string) {
  const entry = pendingState.items[key];
  if (!entry) return;
  clearTimeout(entry.timer);
  delete pendingState.items[key];
  pendingState.version += 1;
}

async function clearAll() {
  if (!resolvedOwner.value) return;
  const targetOwner = { ...resolvedOwner.value };
  if (
    !confirmClearOwner.value ||
    confirmClearOwner.value.scope !== targetOwner.scope ||
    confirmClearOwner.value.spaceProject !== targetOwner.spaceProject
  ) {
    confirmClearOwner.value = targetOwner;
    return;
  }
  confirmClearOwner.value = null;
  // Cancel only pending individual timers belonging to THIS exact owner
  const oKey = ownerKeyOf(targetOwner.scope, targetOwner.spaceProject);
  for (const [k, item] of Object.entries(pendingState.items)) {
    if (ownerKeyOf(item.ownerScope, item.ownerSpaceProject) === oKey) {
      clearTimeout(item.timer);
      delete pendingState.items[k];
    }
  }
  pendingState.version += 1;

  const epoch = loadEpoch;
  saving.value = true;
  error.value = "";
  try {
    const res = await fetch("/api/brain/part-memory/withdraw", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scope: targetOwner.scope,
        spaceProject: targetOwner.spaceProject,
        clearAll: true,
      }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || "Could not clear learning memory");
    }
    if (epoch !== loadEpoch) return;
    donors.value = [];
    emit("notify", tr("Cleared learned component graphs for this project"));
  } catch (err) {
    if (epoch === loadEpoch) error.value = String(err instanceof Error ? err.message : err);
  } finally {
    if (epoch === loadEpoch) saving.value = false;
  }
}

watch([() => props.scope, () => props.spaceProject, () => props.projectId, () => props.revision], () => {
  // Never flush/commit pending 5s undo prematurely on scope switch or navigation; timers remain bound to their original owner!
  confirmClearOwner.value = null;
  void load();
});

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="pm-card" :class="{ compact }">
    <div class="pm-head">
      <div class="pm-title-group">
        <h3>
          <StudioIcon name="brain" :size="17" />
          {{ tr("Component-graph learning") }}
          <span class="pm-count">{{ visibleDonors.length }} / {{ maxDonors }}</span>
        </h3>
        <span v-if="displayScope" class="pm-scope">{{ displayScope }} · {{ displaySpaceProject }}</span>
        <span v-else class="pm-scope">{{ tr("Select a private project") }}</span>
      </div>
      <div class="pm-controls">
        <button
          type="button"
          class="pm-switch"
          role="switch"
          :aria-checked="enabled"
          :disabled="saving || loading || !resolvedOwner"
          @click="toggleEnabled"
        >
          <span class="pm-dot" :class="{ on: enabled }" />
          {{ tr(enabled ? "Learning on" : "Paused") }}
        </button>
        <button
          v-if="visibleDonors.length"
          type="button"
          class="pm-btn danger"
          :disabled="saving || loading || !resolvedOwner"
          @click="clearAll"
        >
          <StudioIcon name="trash" :size="14" />
          {{ tr(confirmClear ? "Confirm clear all" : "Clear all") }}
        </button>
      </div>
    </div>

    <p v-if="!enabled" class="pm-banner paused" role="status">
      {{
        tr(
          "Learning and donor recall are paused for this project. Saved graphs remain visible below until you remove them.",
        )
      }}
    </p>
    <p v-if="error" class="pm-banner err" role="alert">{{ error }}</p>

    <div v-for="item in activePendingForOwner" :key="item.key" class="pm-undo" role="status">
      <span>
        {{ tr("Removed") }}
        <strong>{{ item.donor.label || item.donor.origin.slice(0, 12) }}</strong>
      </span>
      <button type="button" class="pm-btn" @click="undoRemove(item.key)">
        <StudioIcon name="undo" :size="14" />{{ tr("Undo") }}
      </button>
    </div>

    <details class="pm-disclosure">
      <summary>{{ tr("What is kept and sent to models") }}</summary>
      <div class="pm-disclosure-body">
        <p v-if="disclosure.kept"><strong>{{ tr("Stored locally") }}:</strong> {{ disclosure.kept }}</p>
        <p v-if="disclosure.sent"><strong>{{ tr("Sent in prompts") }}:</strong> {{ disclosure.sent }}</p>
        <p v-if="disclosure.control"><strong>{{ tr("Controls") }}:</strong> {{ disclosure.control }}</p>
      </div>
    </details>

    <div v-if="loading && !visibleDonors.length" class="pm-empty">{{ tr("Loading learned graphs…") }}</div>
    <div v-else-if="!visibleDonors.length" class="pm-empty">
      {{
        tr(
          "No learned component graphs in this project yet. Explicitly reviewed and consented references appear here.",
        )
      }}
    </div>
    <ul v-else class="pm-list">
      <li v-for="d in visibleDonors" :key="d.origin" class="pm-row">
        <div class="pm-row-main">
          <div class="pm-row-title">
            <strong>{{ d.label || d.origin.slice(0, 12) }}</strong>
            <span class="pm-chip">{{ consentLabel(d.consentBasis) }}</span>
            <span class="pm-chip">{{ d.modality }}</span>
          </div>
          <div class="pm-row-meta">
            <span>{{ d.componentCount }} {{ tr(d.componentCount === 1 ? "part" : "parts") }}</span>
            <span>·</span>
            <span>{{ d.relationCount }} {{ tr(d.relationCount === 1 ? "relation" : "relations") }}</span>
            <template v-if="d.savedAt">
              <span>·</span>
              <span>{{ formatDate(d.savedAt) }}</span>
            </template>
            <span>·</span>
            <code>{{ d.origin.slice(0, 10) }}</code>
          </div>
          <div v-if="d.roles.length" class="pm-roles">
            <span v-for="r in d.roles.slice(0, 5)" :key="r" class="pm-role">{{ r }}</span>
          </div>
        </div>
        <button
          type="button"
          class="pm-remove"
          :disabled="saving"
          :aria-label="tr('Remove learned graph')"
          :title="tr('Remove learned graph')"
          @click="scheduleRemove(d)"
        >
          <StudioIcon name="x" :size="15" />
        </button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.pm-card {
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.12));
  border-radius: 12px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--surface-2, rgba(255, 255, 255, 0.03));
}
.pm-card.compact {
  padding: 10px 12px;
  margin-top: 12px;
}
.pm-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.pm-title-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.pm-title-group h3 {
  margin: 0;
  font-size: 14px;
  display: flex;
  align-items: center;
  gap: 6px;
}
.pm-count {
  font-size: 12px;
  font-weight: 500;
  opacity: 0.72;
}
.pm-scope {
  font-size: 11px;
  opacity: 0.65;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.pm-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}
.pm-switch,
.pm-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.15));
  background: transparent;
  color: inherit;
  font-size: 12px;
  padding: 5px 10px;
  cursor: pointer;
}
.pm-switch:hover,
.pm-btn:hover {
  background: rgba(255, 255, 255, 0.06);
}
.pm-btn.danger {
  border-color: rgba(248, 113, 113, 0.35);
  color: #f87171;
}
.pm-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.6);
}
.pm-dot.on {
  background: #34d399;
}
.pm-banner {
  margin: 0;
  font-size: 12px;
  padding: 7px 10px;
  border-radius: 8px;
}
.pm-banner.paused {
  background: rgba(251, 191, 36, 0.12);
  border: 1px solid rgba(251, 191, 36, 0.3);
}
.pm-banner.err {
  background: rgba(248, 113, 113, 0.12);
  border: 1px solid rgba(248, 113, 113, 0.35);
  color: #fca5a5;
}
.pm-undo {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  padding: 7px 10px;
  border-radius: 8px;
  background: rgba(56, 189, 248, 0.12);
  border: 1px solid rgba(56, 189, 248, 0.3);
}
.pm-disclosure {
  font-size: 12px;
  opacity: 0.85;
}
.pm-disclosure summary {
  cursor: pointer;
  user-select: none;
}
.pm-disclosure-body {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  line-height: 1.45;
}
.pm-disclosure-body p {
  margin: 0;
}
.pm-empty {
  font-size: 12px;
  opacity: 0.72;
  padding: 6px 2px;
}
.pm-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.pm-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.08));
}
.pm-row-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.pm-row-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 13px;
}
.pm-chip {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.14));
  opacity: 0.8;
}
.pm-row-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
  opacity: 0.72;
}
.pm-roles {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.pm-role {
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 5px;
  background: rgba(255, 255, 255, 0.06);
}
.pm-remove {
  background: transparent;
  border: 1px solid transparent;
  border-radius: 7px;
  color: inherit;
  opacity: 0.65;
  padding: 4px;
  cursor: pointer;
}
.pm-remove:hover {
  opacity: 1;
  border-color: rgba(248, 113, 113, 0.35);
  color: #f87171;
}
</style>
