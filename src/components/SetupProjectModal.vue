<template>
  <dialog ref="dialog" :aria-label="tr('Link Workspace')" @cancel.prevent="$emit('close')" v-if="open" class="modal-backdrop" @click.self="$emit('close')">
    <div class="modal-card">
      <div class="modal-head">
        <div>
          <div style="font-weight: 700; font-size: 14px; color: var(--text-main);">
            {{ tr('Link Workspace') }}
          </div>
          <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;">
            {{tr('Create a workspace to index local project files.')}}
          </div>
        </div>
        <button class="btn icon-only" :aria-label="tr('Close')" @click="$emit('close')">
          <StudioIcon name="x" :size="14" />
        </button>
      </div>

      <div class="modal-body">
        <div class="form-grid">
          <label class="form-field">
            <span class="stat-label">{{ tr('Folder path') }}</span>
            <input
              v-model="rootDir"
              class="text-input"
              placeholder="/…/Projects/design"
            />
          </label>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
            <label class="form-field">
              <span class="stat-label">{{ tr('Workspace ID') }}</span>
              <input v-model="workspace" class="text-input" placeholder="studio" />
            </label>
            <label class="form-field">
              <span class="stat-label">{{ tr('Display Name') }}</span>
              <input v-model="name" class="text-input" placeholder="Studio" />
            </label>
          </div>

          <label class="form-field">
            <span class="stat-label">{{ tr('Folders separated by commas') }}</span>
            <input
              v-model="taxonomyText"
              class="text-input"
              placeholder="furniture, devices, interiors"
            />
          </label>

          <label class="form-field">
            <span class="stat-label">{{ tr('Short Description') }}</span>
            <input
              v-model="description"
              class="text-input"
              :placeholder="tr('Short Description')"
            />
          </label>
        </div>

        <div v-if="errorMsg" class="list-card fail" style="margin-top: 10px;">
          <div class="list-card-detail" style="color: var(--red);">{{ errorMsg }}</div>
        </div>

        <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px;">
          <button class="btn" @click="$emit('close')">{{ tr('Close') }}</button>
          <button
            class="btn primary"
            :disabled="submitting || !rootDir.trim()"
            @click="runSetup"
          >
            {{ tr(submitting ? "Scanning…" : "Link Workspace") }}
          </button>
        </div>

        <!-- Result + One-Click Copy Agent Brain Setup Prompt -->
        <div v-if="result" style="margin-top: 14px; border-top: 1px solid var(--border-subtle); padding-top: 12px;">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
            <span class="pill pass">
              {{ tr('Workspace') }} · {{ result.workspace.slug }}
            </span>
            <button class="btn primary" @click="copyPrompt">
              {{ tr(copied ? "Copied" : "Copy instructions") }}
            </button>
          </div>

          <div class="stat-grid" style="margin-bottom: 8px;">
            <div class="stat-card">
              <div class="stat-label">{{ tr('Discovered Docs') }}</div>
              <div class="stat-value">{{ result.workspace.discoveredDocs?.length || 0 }}</div>
              <div class="stat-sub">
                {{ result.workspace.discoveredDocs?.slice(0, 3).join(", ") || "none" }}
              </div>
            </div>
            <div class="stat-card">
              <div class="stat-label">{{ tr('Files') }}</div>
              <div class="stat-value">
                {{ result.workspace.discoveredBlueprints?.length || 0 }} BP ·
                {{ result.workspace.discoveredGlbDirCount || 0 }} GLB dirs
              </div>
              <div class="stat-sub">
                {{ tr('Category') }} {{ result.workspace.taxonomyHints.slice(0, 3).join(", ") || "custom" }}
              </div>
            </div>
          </div>

          <div class="stat-label" style="margin-bottom: 4px;">
            {{ tr('Hand these instructions to your AI agent.') }}
          </div>
          <textarea
            readonly
            class="prompt-box"
            :value="result.agentPrompt"
          />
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
import { ref } from "vue";
import StudioIcon from "./StudioIcon.vue";
import type { SetupWorkspaceResponse } from "../types";

defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "registered", res: SetupWorkspaceResponse): void;
}>();

const rootDir = ref("");
const workspace = ref("");
const name = ref("");
const taxonomyText = ref("");
const description = ref("");
const submitting = ref(false);
const errorMsg = ref("");
const result = ref<SetupWorkspaceResponse | null>(null);
const copied = ref(false);

async function runSetup() {
  submitting.value = true;
  errorMsg.value = "";
  try {
    const taxonomyHints = taxonomyText.value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await fetch("/api/workspaces/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rootDir: rootDir.value.trim(),
        workspace: workspace.value.trim() || undefined,
        name: name.value.trim() || undefined,
        description: description.value.trim(),
        taxonomyHints,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      errorMsg.value = data.error || "Failed to register workspace";
      return;
    }
    result.value = data;
    emit("registered", data);
  } catch (err) {
    errorMsg.value = String(err);
  } finally {
    submitting.value = false;
  }
}

async function copyPrompt() {
  if (!result.value) return;
  try {
    await navigator.clipboard.writeText(result.value.agentPrompt);
    copied.value = true;
    setTimeout(() => (copied.value = false), 1800);
  } catch {
    // ignore
  }
}
</script>
