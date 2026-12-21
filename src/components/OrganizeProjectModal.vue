<template>
  <dialog ref="dialog" :aria-label="tr('Organize')" @cancel.prevent="$emit('close')" v-if="project" class="modal-backdrop" @click.self="$emit('close')">
    <div class="modal-card" style="max-width: 520px;">
      <div class="modal-head">
        <div>
          <div style="font-weight: 700; font-size: 14px; color: var(--text-main);">
            {{ tr('Organize') }}
          </div>
          <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;">
            {{ tr('Workspace') }} · {{ tr('Folder') }} · {{ tr('Tags') }}
          </div>
        </div>
        <button class="btn icon-only" :aria-label="tr('Close')" @click="$emit('close')">
          <StudioIcon name="x" :size="14" />
        </button>
      </div>

      <div class="modal-body">
        <div class="form-grid">
          <label class="form-field">
            <span class="stat-label">{{ tr('Display Name') }}</span>
            <input
              v-model="form.displayName"
              class="text-input"
              :placeholder="humanizeLabel(project.name)"
            />
          </label>

          <div class="form-field">
            <span class="stat-label">{{ tr('Workspace') }}</span>
            <div class="chip-picker-row">
              <button
                v-for="ws in workspaceChoices"
                :key="ws"
                type="button"
                class="cat-chip"
                :class="{ active: form.workspace === ws }"
                @click="form.workspace = ws"
              >
                {{ humanizeLabel(ws) }}
              </button>
            </div>
            <input
              v-model="form.workspace"
              class="text-input"
              style="margin-top: 6px; font-size: 12px;"
              :placeholder="tr('New workspace name')"
            />
          </div>

          <div class="form-field">
            <span class="stat-label">{{ tr('Folder path') }}</span>
            <div v-if="folderChoices.length > 0" class="chip-picker-row">
              <button
                v-for="fp in folderChoices"
                :key="fp"
                type="button"
                class="cat-chip"
                :class="{ active: form.taxonomy === fp }"
                @click="form.taxonomy = fp"
              >
                {{ fp.split("/").map(humanizeLabel).join(" / ") }}
              </button>
            </div>
            <input
              v-model="form.taxonomy"
              class="text-input"
              style="margin-top: 6px; font-size: 12px;"
              placeholder="e.g. products/cameras or vehicles/chassis"
            />
          </div>

          <div class="form-field">
            <span class="stat-label">{{ tr('Tags') }}</span>
            <div v-if="tagList.length > 0" class="chip-picker-row" style="margin-bottom: 6px;">
              <span v-for="t in tagList" :key="t" class="cap-chip tag" style="gap: 5px; padding: 3px 8px;">
                #{{ t }}
                <button
                  type="button"
                  class="tiny-btn"
                  style="padding: 0; width: 14px; height: 14px;"
                  @click="removeTag(t)"
                >
                  <StudioIcon name="x" :size="10" />
                </button>
              </span>
            </div>
            <div style="display: flex; gap: 6px;">
              <input
                v-model="tagDraft"
                class="text-input"
                style="flex: 1; font-size: 12px;"
                :placeholder="tr('Add tags with Enter')"
                @keydown.enter.prevent="addTag"
              />
              <button type="button" class="btn" @click="addTag">{{ tr('Add') }}</button>
            </div>
          </div>

          <div style="display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-top: 2px;">
            <button
              type="button"
              class="btn"
              :class="{ active: form.pinned }"
              @click="form.pinned = !form.pinned"
            >
              <StudioIcon name="star" :size="13" />
              {{ tr(form.pinned ? "Pinned" : "Pin") }}
            </button>
            <button
              type="button"
              class="btn"
              :class="{ active: form.archived }"
              @click="form.archived = !form.archived"
            >
              <StudioIcon name="archive" :size="13" />
              {{ tr(form.archived ? "Archived" : "Archive") }}
            </button>
          </div>
        </div>

        <div v-if="errorMsg" class="list-card fail" style="margin-top: 10px;">
          <div class="list-card-detail" style="color: var(--red);">{{ errorMsg }}</div>
        </div>

        <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px;">
          <button class="btn" @click="$emit('close')">{{ tr('Cancel') }}</button>
          <button class="btn primary" :disabled="saving" @click="save">
            {{ tr(saving ? "Saving…" : "Save") }}
          </button>
        </div>
      </div>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { onBeforeUnmount as beforeDialogClose, onMounted as onDialogOpen, useTemplateRef } from "vue";
const dialogRef=useTemplateRef<HTMLDialogElement>("dialog");
onDialogOpen(()=>dialogRef.value?.showModal());
beforeDialogClose(()=>dialogRef.value?.close());
import { tr } from "../i18n";
import { computed, reactive, ref, watch } from "vue";
import StudioIcon from "./StudioIcon.vue";
import { humanizeLabel } from "../utils/format";
import type { CatalogResponse, ProjectSummary, WorkspaceEntry } from "../types";

const props = defineProps<{
  project: ProjectSummary | null;
  projects: ProjectSummary[];
  workspaces: WorkspaceEntry[];
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "saved", catalog: CatalogResponse): void;
}>();

const form = reactive({
  displayName: "",
  workspace: "live",
  taxonomy: "",
  pinned: false,
  archived: false,
});
const tagList = ref<string[]>([]);
const tagDraft = ref("");
const saving = ref(false);
const errorMsg = ref("");

watch(
  () => props.project,
  (p) => {
    if (!p) return;
    form.displayName = p.displayName || humanizeLabel(p.name);
    form.workspace = p.workspace || "live";
    form.taxonomy = (p.taxonomy || []).join("/");
    form.pinned = Boolean(p.pinned);
    form.archived = Boolean(p.archived);
    tagList.value = [...(p.tags || [])];
    tagDraft.value = "";
    errorMsg.value = "";
  },
  { immediate: true }
);

const workspaceChoices = computed(() => {
  const set = new Set<string>(["live", "samples"]);
  for (const w of props.workspaces) set.add(w.slug);
  for (const p of props.projects) if (p.workspace) set.add(p.workspace);
  return Array.from(set);
});

const folderChoices = computed(() => {
  const set = new Set<string>();
  for (const p of props.projects) {
    if (p.taxonomy && p.taxonomy.length > 0) set.add(p.taxonomy.join("/"));
  }
  return Array.from(set).sort().slice(0, 12);
});

function addTag() {
  const clean = tagDraft.value
    .split(",")
    .map((s) => s.trim().replace(/^#/, ""))
    .filter(Boolean);
  for (const t of clean) {
    if (!tagList.value.includes(t)) tagList.value.push(t);
  }
  tagDraft.value = "";
}

function removeTag(t: string) {
  tagList.value = tagList.value.filter((x) => x !== t);
}

async function save() {
  if (!props.project) return;
  if (tagDraft.value.trim()) addTag();
  saving.value = true;
  errorMsg.value = "";
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(props.project.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        displayName: form.displayName.trim() || null,
        workspace: form.workspace.trim() || "live",
        taxonomy: form.taxonomy
          .split("/")
          .map((s) => s.trim())
          .filter(Boolean),
        tags: tagList.value,
        pinned: form.pinned,
        archived: form.archived,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      errorMsg.value = data.error || "Failed to save changes";
      return;
    }
    if (data.catalog) emit("saved", data.catalog);
    emit("close");
  } catch (err) {
    errorMsg.value = String(err);
  } finally {
    saving.value = false;
  }
}
</script>
