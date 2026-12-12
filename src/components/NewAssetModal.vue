<template>
  <div v-if="open" class="modal-backdrop" @click.self="$emit('close')">
    <div class="modal-card" style="max-width: 580px;">
      <div class="modal-head">
        <div>
          <div style="font-weight: 700; font-size: 14.5px; color: var(--text-main);">
            {{ tr('Start with an idea') }}
          </div>
          <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;">
            {{ tr('Hand these instructions to your AI agent.') }}
          </div>
        </div>
        <button class="btn icon-only" :aria-label="tr('Close')" @click="$emit('close')">
          <StudioIcon name="x" :size="14" />
        </button>
      </div>

      <div class="modal-body">
        <template v-if="!createdResult">
          <div class="form-grid">
            <label class="form-field">
              <span class="stat-label">{{ tr('Project name') }}</span>
              <input
                v-model="name"
                class="text-input"
                :placeholder="tr('Project name')"
              />
            </label>

            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
              <label class="form-field">
                <span class="stat-label">{{ tr('Workspace') }}</span>
                <input v-model="workspace" class="text-input" placeholder="live" />
              </label>
              <label class="form-field">
                <span class="stat-label">{{ tr('Folder') }}</span>
                <input v-model="taxonomy" class="text-input" placeholder="products/audio" />
              </label>
            </div>

            <div class="chip-picker-row">
              <button
                v-for="preset in categoryPresets"
                :key="preset"
                type="button"
                class="cat-chip"
                :class="{ active: taxonomy === preset }"
                @click="taxonomy = preset"
              >
                {{ preset.split("/").map(humanizeLabel).join(" / ") }}
              </button>
            </div>

            <label class="form-field">
              <span class="stat-label">{{ tr('Describe your idea') }}</span>
              <textarea
                v-model="description"
                class="text-input"
                rows="3"
                style="resize: vertical; font-family: inherit;"
                :placeholder="tr('Describe the scale, materials and moving parts.')"
              />
            </label>

            <!-- Reference Image Upload Zone -->
            <div class="form-field">
              <span class="stat-label">{{ tr('Reference images') }}</span>
              <label class="upload-dropzone">
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  multiple
                  style="display: none;"
                  @change="onPickFiles"
                />
                <StudioIcon name="upload" :size="16" style="color: var(--cyan);" />
                <span>{{ tr('Add up to four images') }}</span>
              </label>
              <div v-if="uploadedRefs.length > 0" class="upload-thumb-row">
                <div v-for="(img, idx) in uploadedRefs" :key="idx" class="upload-thumb-item">
                  <img :src="img.dataUrl" :alt="img.name" />
                  <button type="button" class="upload-thumb-rm" @click="uploadedRefs.splice(idx, 1)">
                    <StudioIcon name="x" :size="10" />
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div v-if="errorMsg" class="list-card fail" style="margin-top: 10px;">
            <div class="list-card-detail" style="color: var(--red);">{{ errorMsg }}</div>
          </div>

          <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px;">
            <button class="btn" @click="$emit('close')">{{ tr('Cancel') }}</button>
            <button
              class="btn primary"
              :disabled="submitting || !name.trim()"
              @click="createAsset"
            >
              <StudioIcon name="plus" :size="13" />
              {{ tr(submitting ? "Creating…" : "Create brief") }}
            </button>
          </div>
        </template>

        <!-- Created Success State with 1-Click Copy Agent Prompt + Watch Live -->
        <template v-else>
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 10px;">
            <span class="pill pass">{{ tr('Brief ready') }}</span>
            <button class="btn primary" @click="copyPrompt">
              <StudioIcon name="copy" :size="13" />
              {{ tr(copied ? "Copied" : "Copy instructions") }}
            </button>
          </div>

          <div class="stat-label" style="margin-bottom: 5px;">
            {{ tr('Hand these instructions to your AI agent.') }}
          </div>
          <textarea readonly class="prompt-box" :value="createdResult.agentPrompt" />

          <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px;">
            <button class="btn" @click="resetAndClose">{{ tr('Done') }}</button>
            <button
              v-if="createdResult.project?.id"
              class="btn primary"
              @click="openCreated"
            >
              <span>{{ tr('Watch Live 3D') }}</span>
              <StudioIcon name="arrow-right" :size="13" />
            </button>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { tr } from "../i18n";
import { ref, watch } from "vue";
import StudioIcon from "./StudioIcon.vue";
import { humanizeLabel } from "../utils/format";
import type { CatalogResponse, ProjectSummary } from "../types";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "created", payload: { catalog: CatalogResponse; project: ProjectSummary | null }): void;
  (e: "open-project", id: string): void;
}>();

const categoryPresets = [
  "products/audio",
  "products/cameras",
  "products/watches",
  "products/appliances",
  "vehicles/chassis",
  "props/mechanical",
];

const name = ref("");
const workspace = ref("live");
const taxonomy = ref("products/audio");
const description = ref("");
const uploadedRefs = ref<Array<{ name: string; dataUrl: string }>>([]);
const submitting = ref(false);
const errorMsg = ref("");
const copied = ref(false);
const createdResult = ref<{
  project: ProjectSummary | null;
  dir: string;
  agentPrompt: string;
  catalog: CatalogResponse;
} | null>(null);

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      errorMsg.value = "";
      copied.value = false;
    }
  }
);

function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Read failed"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(String(reader.result || ""));
      img.onload = () => {
        const maxDim = 1280;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.width * scale));
        c.height = Math.max(1, Math.round(img.height * scale));
        const ctx = c.getContext("2d")!;
        ctx.drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL("image/jpeg", 0.88));
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });
}

async function onPickFiles(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const files = Array.from(input.files || []).slice(0, 4 - uploadedRefs.value.length);
  for (const f of files) {
    try {
      const dataUrl = await compressImageToDataUrl(f);
      uploadedRefs.value.push({ name: f.name, dataUrl });
    } catch {
      // skip invalid file
    }
  }
  input.value = "";
}

async function createAsset() {
  submitting.value = true;
  errorMsg.value = "";
  try {
    const res = await fetch("/api/projects/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: name.value.trim(),
        workspace: workspace.value.trim() || "live",
        taxonomy: taxonomy.value
          .split("/")
          .map((s) => s.trim())
          .filter(Boolean),
        description: description.value.trim(),
        refs: uploadedRefs.value,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      errorMsg.value = data.error || "Failed to create live brief";
      return;
    }
    createdResult.value = data;
    emit("created", { catalog: data.catalog, project: data.project });
  } catch (err) {
    errorMsg.value = String(err);
  } finally {
    submitting.value = false;
  }
}

async function copyPrompt() {
  if (!createdResult.value) return;
  try {
    await navigator.clipboard.writeText(createdResult.value.agentPrompt);
    copied.value = true;
    setTimeout(() => (copied.value = false), 1800);
  } catch {
    // ignore
  }
}

function resetAndClose() {
  name.value = "";
  description.value = "";
  uploadedRefs.value = [];
  createdResult.value = null;
  emit("close");
}

function openCreated() {
  const pid = createdResult.value?.project?.id;
  resetAndClose();
  if (pid) emit("open-project", pid);
}
</script>
