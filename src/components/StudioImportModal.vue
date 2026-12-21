<template>
  <div v-if="open" class="modal-backdrop simp-backdrop" @click.self="close" @keydown.esc="close">
    <div class="modal-card simp-sheet" role="dialog" aria-modal="true" :aria-label="tr('Import from Studio')">
      <header class="simp-head">
        <div class="simp-head-left">
          <span class="simp-pip" aria-hidden="true"><StudioIcon name="download" :size="15" /></span>
          <div class="simp-head-copy">
            <span class="simp-title">{{ tr('Import from Studio') }}</span>
            <span class="simp-sub">{{ studioHost }}</span>
          </div>
        </div>
        <button type="button" class="simp-close" :aria-label="tr('Close')" :disabled="importing" @click="close">
          <StudioIcon name="x" :size="16" />
        </button>
      </header>

      <div class="simp-body">
        <div v-if="loading" class="simp-loading">
          <StudioIcon name="refresh" :size="18" class="simp-spin" />
          <span>{{ tr('Inspecting Studio project…') }}</span>
        </div>

        <div v-else-if="loadError" class="simp-error-card">
          <StudioIcon name="alert" :size="18" />
          <div>
            <strong>{{ tr('Could not load Studio project') }}</strong>
            <p>{{ loadError }}</p>
          </div>
        </div>

        <template v-else-if="info">
          <!-- Hero Asset Card -->
          <div class="simp-card">
            <div class="simp-thumb">
              <img v-if="info.coverUrl" :src="info.coverUrl" :alt="info.name" />
              <StudioIcon v-else name="cube" :size="28" style="color: var(--text-dim);" />
            </div>
            <div class="simp-meta">
              <div class="simp-name-row">
                <strong>{{ info.name }}</strong>
                <a :href="info.canonicalUrl" target="_blank" rel="noopener" class="simp-handle">
                  @{{ info.handle }}/{{ info.slug }}
                  <StudioIcon name="external-link" :size="11" />
                </a>
              </div>
              <p v-if="info.tagline" class="simp-tagline">{{ info.tagline }}</p>
              <div class="simp-chips">
                <span v-if="info.stats?.envelopeMm" class="simp-chip">{{ info.stats.envelopeMm }}</span>
                <span v-if="info.stats?.parts" class="simp-chip">{{ info.stats.parts }} {{ tr('Parts') }}</span>
                <span v-if="info.glbSizeKb" class="simp-chip">GLB · {{ info.glbSizeKb }} KB</span>
                <span v-if="info.hasToml" class="simp-chip accent">.bp.toml</span>
              </div>
            </div>
          </div>

          <!-- Permission notice if view-only -->
          <div v-if="!info.reusable" class="simp-warn-card">
            <StudioIcon name="lock" :size="15" />
            <span>{{ tr('This project does not allow importing or remixing.') }}</span>
          </div>

          <!-- Mode Picker -->
          <template v-else>
            <div class="simp-modes">
              <button
                type="button"
                class="simp-mode"
                :class="{ active: mode === 'workspace' }"
                :disabled="importing"
                @click="mode = 'workspace'"
              >
                <div class="simp-mode-top">
                  <StudioIcon name="cube" :size="15" />
                  <strong>{{ tr('Open as local project') }}</strong>
                </div>
                <span>{{ tr('Downloads GLB, blueprint and source into your local Bluedraft workspace to inspect or edit.') }}</span>
              </button>

              <button
                v-if="info.kind !== 'scene'"
                type="button"
                class="simp-mode"
                :class="{ active: mode === 'scene' }"
                :disabled="importing"
                @click="mode = 'scene'"
              >
                <div class="simp-mode-top">
                  <StudioIcon name="layers" :size="15" />
                  <strong>{{ tr('Pin into a local scene') }}</strong>
                </div>
                <span>{{ tr('Content-pins the immutable GLB into a portable .bdproject scene via BlueDraft Registry.') }}</span>
              </button>
            </div>

            <!-- Destination input -->
            <div v-if="mode === 'workspace'" class="simp-field">
              <label for="simp-folder">{{ tr('Local folder') }}</label>
              <div class="simp-input-wrap">
                <span class="simp-prefix">live/</span>
                <input
                  id="simp-folder"
                  v-model="folderName"
                  type="text"
                  :disabled="importing"
                  :placeholder="info.suggestedFolder"
                />
              </div>
            </div>

            <div v-else class="simp-field">
              <label for="simp-scene">{{ tr('Scene ID (.bdproject)') }}</label>
              <div class="simp-scene-row">
                <input
                  id="simp-scene"
                  v-model="sceneId"
                  type="text"
                  list="simp-scene-options"
                  :disabled="importing"
                  :placeholder="`${info.slug}-scene`"
                />
                <datalist id="simp-scene-options">
                  <option v-for="s in info.localScenes" :key="s" :value="s" />
                </datalist>
              </div>
            </div>
          </template>

          <p v-if="importError" class="simp-err-line" role="alert">{{ importError }}</p>

          <!-- Actions -->
          <div class="simp-actions">
            <button
              v-if="info.reusable"
              type="button"
              class="simp-cta"
              :disabled="importing"
              @click="runImport"
            >
              <StudioIcon :name="importing ? 'refresh' : 'download'" :size="15" :class="{ 'simp-spin': importing }" />
              <span>{{ importing ? tr('Importing…') : mode === 'scene' ? tr('Pin to scene') : tr('Import & open') }}</span>
            </button>
            <button
              type="button"
              class="simp-btn-ghost"
              :class="{ copied }"
              :disabled="importing"
              @click="copyPrompt"
            >
              <StudioIcon :name="copied ? 'check' : 'sparkles'" :size="14" />
              <span>{{ copied ? tr('Copied — paste to your AI') : tr('Copy prompt for AI') }}</span>
            </button>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { tr } from "../i18n";
import StudioIcon from "./StudioIcon.vue";

interface StudioInspectInfo {
  studioUrl: string;
  canonicalUrl: string;
  slug: string;
  handle: string;
  authorName: string;
  name: string;
  tagline: string;
  category: string;
  domain: string;
  kind: "model" | "scene";
  visibility: string;
  published: boolean;
  allowDownload: boolean;
  allowFork: boolean;
  isOwner: boolean;
  reusable: boolean;
  hasGlb: boolean;
  hasToml: boolean;
  hasBlueprint: boolean;
  glbSizeKb: number | null;
  coverUrl: string | null;
  stats: {
    envelopeMm?: string;
    parts?: number;
    joints?: number;
  };
  localExists: boolean;
  suggestedFolder: string;
  localScenes: string[];
  aiPrompt: string;
}

const props = defineProps<{
  open: boolean;
  slug: string;
  studioUrl?: string;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "imported-workspace", payload: { projectId: string; folder: string }): void;
  (e: "imported-scene", payload: { sceneId: string }): void;
}>();

const loading = ref(false);
const loadError = ref("");
const info = ref<StudioInspectInfo | null>(null);
const mode = ref<"workspace" | "scene">("workspace");
const folderName = ref("");
const sceneId = ref("");
const importing = ref(false);
const importError = ref("");
const copied = ref(false);
let copyTimer: ReturnType<typeof setTimeout> | null = null;

const studioHost = computed(() => {
  const raw = info.value?.studioUrl || props.studioUrl || "https://bluedraft.studio";
  return raw.replace(/^https?:\/\//, "").replace(/\/+$/, "");
});

function close() {
  if (importing.value) return;
  emit("close");
}

async function loadInfo() {
  if (!props.open || !props.slug) return;
  loading.value = true;
  loadError.value = "";
  importError.value = "";
  info.value = null;
  try {
    const qs = new URLSearchParams({ slug: props.slug });
    if (props.studioUrl) qs.set("studio", props.studioUrl);
    const res = await fetch(`/api/studio/inspect?${qs.toString()}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    info.value = data as StudioInspectInfo;
    mode.value = "workspace";
    folderName.value = data.suggestedFolder || props.slug;
    sceneId.value = data.localScenes?.[0] || `${props.slug}-scene`;
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

watch(
  () => [props.open, props.slug, props.studioUrl] as const,
  ([isOpen]) => {
    if (isOpen) void loadInfo();
  },
  { immediate: true }
);

async function runImport() {
  if (!info.value || importing.value) return;
  importing.value = true;
  importError.value = "";
  try {
    const res = await fetch("/api/studio/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slug: info.value.slug,
        studioUrl: info.value.studioUrl,
        mode: mode.value,
        folderName: folderName.value.trim() || undefined,
        sceneId: sceneId.value.trim() || undefined,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Import failed (${res.status})`);
    if (data.mode === "scene") {
      emit("imported-scene", { sceneId: data.sceneId });
    } else {
      emit("imported-workspace", { projectId: data.projectId, folder: data.folder });
    }
  } catch (err) {
    importError.value = err instanceof Error ? err.message : String(err);
  } finally {
    importing.value = false;
  }
}

async function copyPrompt() {
  if (!info.value?.aiPrompt) return;
  try {
    await navigator.clipboard.writeText(info.value.aiPrompt);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = info.value.aiPrompt;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  copied.value = true;
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    copied.value = false;
  }, 2400);
}
</script>

<style scoped>
.simp-backdrop {
  backdrop-filter: blur(8px);
}
.simp-sheet {
  width: min(560px, calc(100vw - 24px));
  max-height: calc(100vh - 40px);
  padding: 0;
  border-radius: 16px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--bg-panel);
  border: 1px solid var(--border-main);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.34);
}
.simp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 15px 18px 13px;
  border-bottom: 1px solid var(--border-subtle);
}
.simp-head-left {
  display: flex;
  align-items: center;
  gap: 11px;
}
.simp-pip {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: rgba(14, 165, 233, 0.14);
  color: var(--cyan);
  border: 1px solid rgba(14, 165, 233, 0.3);
}
.simp-head-copy {
  display: flex;
  flex-direction: column;
}
.simp-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-main);
}
.simp-sub {
  font-size: 11.5px;
  font-family: var(--font-mono);
  color: var(--text-dim);
}
.simp-close {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.simp-close:hover:not(:disabled) {
  background: var(--bg-elev);
  color: var(--text-main);
}
.simp-body {
  padding: 16px 18px 18px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.simp-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 32px 12px;
  color: var(--text-muted);
  font-size: 13px;
}
.simp-error-card,
.simp-warn-card {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 11px;
  font-size: 12.5px;
}
.simp-error-card {
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid rgba(239, 68, 68, 0.32);
  color: var(--red);
}
.simp-error-card p {
  margin: 4px 0 0;
  color: var(--text-main);
}
.simp-warn-card {
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.34);
  color: var(--amber);
}
.simp-card {
  display: flex;
  gap: 13px;
  padding: 12px;
  border-radius: 12px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
}
.simp-thumb {
  width: 84px;
  height: 84px;
  border-radius: 9px;
  overflow: hidden;
  background: var(--bg-panel);
  border: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.simp-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.simp-meta {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  flex: 1;
}
.simp-name-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.simp-name-row strong {
  font-size: 14.5px;
  font-weight: 700;
  color: var(--text-main);
}
.simp-handle {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11.5px;
  font-family: var(--font-mono);
  color: var(--cyan);
  text-decoration: none;
}
.simp-handle:hover {
  text-decoration: underline;
}
.simp-tagline {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.4;
}
.simp-chips {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.simp-chip {
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--bg-panel);
  border: 1px solid var(--border-subtle);
  font-size: 10.5px;
  font-family: var(--font-mono);
  color: var(--text-muted);
}
.simp-chip.accent {
  border-color: rgba(14, 165, 233, 0.34);
  color: var(--cyan);
}
.simp-modes {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 10px;
}
.simp-mode {
  text-align: left;
  padding: 11px 12px;
  border-radius: 11px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 5px;
  transition: border-color 120ms ease, background 120ms ease;
}
.simp-mode:hover:not(:disabled) {
  border-color: var(--border-strong);
}
.simp-mode.active {
  border-color: var(--cyan);
  background: linear-gradient(180deg, rgba(14, 165, 233, 0.08), transparent 90%), var(--bg-elev);
}
.simp-mode-top {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-main);
}
.simp-mode span {
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.38;
}
.simp-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.simp-field label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
}
.simp-input-wrap {
  display: flex;
  align-items: center;
  border-radius: 9px;
  border: 1px solid var(--border-main);
  background: var(--bg-elev);
  overflow: hidden;
}
.simp-prefix {
  padding: 0 9px;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-dim);
  border-right: 1px solid var(--border-subtle);
}
.simp-input-wrap input,
.simp-scene-row input {
  width: 100%;
  height: 36px;
  padding: 0 10px;
  border: none;
  background: transparent;
  color: var(--text-main);
  font-family: var(--font-mono);
  font-size: 12.5px;
  outline: none;
}
.simp-scene-row input {
  border-radius: 9px;
  border: 1px solid var(--border-main);
  background: var(--bg-elev);
}
.simp-err-line {
  margin: 0;
  font-size: 12px;
  color: var(--red);
}
.simp-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.simp-cta {
  flex: 1.2;
  min-width: 180px;
  height: 39px;
  border-radius: 10px;
  border: none;
  background: var(--blue, #2563eb);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  cursor: pointer;
}
.simp-cta:hover:not(:disabled) {
  filter: brightness(1.06);
}
.simp-cta:disabled {
  opacity: 0.65;
  cursor: wait;
}
.simp-btn-ghost {
  flex: 1;
  min-width: 160px;
  height: 39px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid var(--border-main);
  background: var(--bg-elev);
  color: var(--text-main);
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
}
.simp-btn-ghost.copied {
  border-color: transparent;
  background: var(--green, #10b981);
  color: #fff;
}
.simp-spin {
  animation: simp-rot 0.85s linear infinite;
}
@keyframes simp-rot {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
</style>
