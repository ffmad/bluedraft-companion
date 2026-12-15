<template>
  <div v-if="open" class="modal-backdrop upd-backdrop" @click.self="$emit('close')" @keydown.esc="$emit('close')">
    <div class="modal-card upd-sheet" role="dialog" aria-modal="true" :aria-label="tr('Software updates')">
      <header class="upd-head">
        <div class="upd-head-left">
          <span
            class="upd-pip"
            :class="{
              amber: updates?.hasUpdate,
              green: updates && !updates.hasUpdate && !updates.offline,
              muted: !updates || updates.offline,
            }"
            aria-hidden="true"
          >
            <StudioIcon :name="updates?.hasUpdate ? 'update' : updates?.offline ? 'alert' : 'check'" :size="15" />
          </span>
          <div class="upd-head-copy">
            <span class="upd-title">{{ headerTitle }}</span>
            <span class="upd-sub">
              <template v-if="checking">{{ tr('Checking GitHub for updates…') }}</template>
              <template v-else-if="updates?.checkedAt">{{ checkedLabel }}</template>
              <template v-else>{{ tr('Not checked yet') }}</template>
            </span>
          </div>
        </div>
        <div class="upd-head-actions">
          <button
            type="button"
            class="upd-refresh-btn"
            :disabled="checking"
            :title="tr('Check now')"
            @click="$emit('refresh')"
          >
            <StudioIcon name="refresh" :size="14" :class="{ 'upd-spin': checking }" />
            <span>{{ tr('Check now') }}</span>
          </button>
          <button type="button" class="upd-close" :aria-label="tr('Close')" @click="$emit('close')">
            <StudioIcon name="x" :size="16" />
          </button>
        </div>
      </header>

      <div class="upd-body">
        <div v-if="checking && !updates" class="upd-empty">
          <StudioIcon name="refresh" :size="18" class="upd-spin" />
          <span>{{ tr('Checking GitHub for updates…') }}</span>
        </div>

        <template v-else-if="updates">
          <!-- Component list -->
          <div class="upd-list">
            <div
              v-for="c in updates.components"
              :key="c.id"
              class="upd-row"
              :class="{
                outdated: c.status === 'update-available' || c.status === 'rebuild-needed',
              }"
            >
              <div class="upd-row-top">
                <div class="upd-row-title">
                  <strong>{{ c.name }}</strong>
                  <a :href="c.repoUrl" target="_blank" rel="noopener" class="upd-repo-link">
                    {{ c.repoUrl.replace(/^https?:\/\/github\.com\//, '') }}
                    <StudioIcon name="external-link" :size="11" />
                  </a>
                </div>
                <span class="upd-pill" :class="statusClass(c.status)">
                  <i aria-hidden="true" />
                  {{ statusLabel(c) }}
                </span>
              </div>

              <div class="upd-versions">
                <span class="upd-ver-chip">
                  <span class="upd-ver-lbl">{{ tr('Installed') }}</span>
                  <code>{{ formatInstalled(c) }}</code>
                </span>
                <span class="upd-arrow" aria-hidden="true">→</span>
                <span
                  class="upd-ver-chip"
                  :class="{ accent: c.status === 'update-available' || c.status === 'rebuild-needed' }"
                >
                  <span class="upd-ver-lbl">{{ tr('Latest') }}</span>
                  <code>{{ formatLatest(c) }}</code>
                </span>
                <a
                  v-if="c.compareUrl && c.status === 'update-available'"
                  :href="c.compareUrl"
                  target="_blank"
                  rel="noopener"
                  class="upd-diff-link"
                >
                  {{ tr('Compare') }} ↗
                </a>
              </div>

              <div v-if="c.latestCommitTitle && c.status === 'update-available'" class="upd-commit-note">
                “{{ c.latestCommitTitle }}”
              </div>
              <div v-else-if="c.reason && c.status !== 'up-to-date'" class="upd-reason">
                {{ c.reason }}
              </div>
              <div v-else-if="c.error && c.status === 'offline'" class="upd-reason">
                {{ c.error }}
              </div>
              <div v-if="c.dirty && c.status === 'update-available'" class="upd-dirty-note">
                <StudioIcon name="alert" :size="12" />
                <span>{{ tr('Uncommitted local changes — auto-update skips this repo') }}</span>
              </div>
            </div>
          </div>

          <!-- 1-Click Self-Update + Live Progress -->
          <div v-if="updates.hasUpdate || activeJob" class="upd-apply-card">
            <div class="upd-apply-head">
              <div class="upd-ai-title">
                <StudioIcon :name="isUpdating || restarting ? 'refresh' : 'update'" :size="15" :class="{ 'upd-spin': isUpdating || restarting }" />
                <strong>
                  <template v-if="restarting">{{ tr('Restarting Companion…') }}</template>
                  <template v-else-if="isUpdating">{{ tr('Updating local tools…') }}</template>
                  <template v-else>{{ tr('1-click local update') }}</template>
                </strong>
              </div>
              <button
                v-if="updates.hasUpdate && autoUpdatableCount > 0"
                type="button"
                class="upd-cta upd-apply-btn"
                :disabled="isUpdating || restarting"
                @click="$emit('apply')"
              >
                <StudioIcon :name="isUpdating || restarting ? 'refresh' : 'update'" :size="15" :class="{ 'upd-spin': isUpdating || restarting }" />
                <span>
                  <template v-if="restarting">{{ tr('Restarting…') }}</template>
                  <template v-else-if="isUpdating">{{ tr('Updating…') }}</template>
                  <template v-else-if="willRestartCompanion">{{ tr('Update & restart') }}</template>
                  <template v-else>{{ tr('Update now') }}</template>
                </span>
              </button>
            </div>
            <p v-if="!isUpdating && !restarting && updates.hasUpdate && autoUpdatableCount === 0" class="upd-apply-hint">
              {{ tr('Local uncommitted edits detected — commit or stash first, or use the AI prompt below.') }}
            </p>
            <div v-if="activeJob?.steps?.length" class="upd-job-steps">
              <div v-for="step in activeJob.steps" :key="step.id" class="upd-job-step" :class="step.status">
                <StudioIcon
                  :name="step.status === 'done' ? 'check' : step.status === 'error' ? 'alert' : step.status === 'running' ? 'refresh' : 'clock'"
                  :size="13"
                  :class="{ 'upd-spin': step.status === 'running' }"
                />
                <div class="upd-job-copy">
                  <b>{{ step.name }}</b>
                  <span>{{ step.message }}</span>
                  <details v-if="step.status === 'error' && step.output" class="upd-err-details">
                    <summary>{{ tr('Details') }}</summary>
                    <pre class="upd-cmd-box">{{ step.output }}</pre>
                  </details>
                </div>
              </div>
            </div>
          </div>

          <!-- Auto-Update Preference -->
          <label class="upd-auto-row">
            <span class="upd-auto-copy">
              <strong>{{ tr('Auto-update clean repos') }}</strong>
              <small>{{ tr('Pulls & rebuilds on launch when on main with no local edits') }}</small>
            </span>
            <button
              type="button"
              role="switch"
              class="upd-switch"
              :class="{ on: Boolean(updates.autoUpdate) }"
              :aria-checked="Boolean(updates.autoUpdate)"
              :disabled="savingAutoUpdate"
              @click="$emit('toggle-auto-update', !updates.autoUpdate)"
            >
              <span class="upd-switch-thumb" />
            </button>
          </label>

          <!-- AI Agent Update Card -->
          <div class="upd-ai-card" :class="{ primary: updates.hasUpdate && autoUpdatableCount === 0 }">
            <div class="upd-ai-head">
              <div class="upd-ai-title">
                <StudioIcon name="sparkles" :size="15" />
                <strong>{{ updates.hasUpdate ? tr('Ask your AI to update') : tr('AI update prompt') }}</strong>
              </div>
              <span class="upd-ai-hint">
                {{ tr('Paste into Claude Code, Codex, Antigravity, or Cursor') }}
              </span>
            </div>

            <pre class="upd-prompt-box">{{ updates.aiPrompt }}</pre>

            <div class="upd-ai-actions">
              <button
                type="button"
                class="upd-cta"
                :class="{ copied: copiedKey === 'prompt', secondary: !updates.hasUpdate }"
                @click="copyText(updates.aiPrompt, 'prompt')"
              >
                <StudioIcon :name="copiedKey === 'prompt' ? 'check' : 'copy'" :size="15" />
                <span>{{ copiedKey === 'prompt' ? tr('Copied — paste to your AI') : tr('Copy prompt for AI') }}</span>
              </button>
            </div>

            <details v-if="updates.shellCommands" class="upd-manual">
              <summary>
                <StudioIcon name="code" :size="13" />
                <span>{{ tr('Manual terminal commands') }}</span>
              </summary>
              <div class="upd-manual-body">
                <pre class="upd-cmd-box">{{ updates.shellCommands }}</pre>
                <button
                  type="button"
                  class="upd-copy-sm"
                  @click="copyText(updates.shellCommands, 'shell')"
                >
                  <StudioIcon :name="copiedKey === 'shell' ? 'check' : 'copy'" :size="12" />
                  <span>{{ copiedKey === 'shell' ? tr('Copied') : tr('Copy commands') }}</span>
                </button>
              </div>
            </details>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { tr } from "../i18n";
import StudioIcon from "./StudioIcon.vue";
import type { UpdateApplyJob, UpdateCheckReport, UpdateComponentInfo, UpdateComponentStatus } from "../types";

const props = defineProps<{
  open: boolean;
  updates: UpdateCheckReport | null;
  checking: boolean;
  applyJob?: UpdateApplyJob | null;
  restarting?: boolean;
  savingAutoUpdate?: boolean;
}>();

defineEmits<{
  (e: "close"): void;
  (e: "refresh"): void;
  (e: "apply"): void;
  (e: "toggle-auto-update", enabled: boolean): void;
}>();

const activeJob = computed(() => props.applyJob || props.updates?.applyJob || null);
const isUpdating = computed(() => activeJob.value?.state === "running");
const autoUpdatableCount = computed(
  () =>
    (props.updates?.components || []).filter(
      (c) => (c.status === "update-available" || c.status === "rebuild-needed") && c.canAutoUpdate !== false,
    ).length,
);
const willRestartCompanion = computed(() =>
  (props.updates?.components || []).some((c) => c.id === "companion" && c.status === "update-available" && c.canAutoUpdate !== false),
);

const copiedKey = ref<"prompt" | "shell" | null>(null);
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

const headerTitle = computed(() => {
  if (!props.updates) return tr("Software updates");
  if (props.updates.hasUpdate) {
    return props.updates.updateCount > 1
      ? tr("{count} updates available", { count: props.updates.updateCount })
      : tr("Update available");
  }
  if (props.updates.offline) return tr("Offline");
  return tr("Up to date");
});

const checkedLabel = computed(() => {
  const iso = props.updates?.checkedAt;
  if (!iso) return "";
  const diffSec = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (diffSec < 60) return tr("Checked just now");
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return tr("Checked {n}m ago", { n: mins });
  const hrs = Math.round(mins / 60);
  return tr("Checked {n}h ago", { n: hrs });
});

function statusClass(status: UpdateComponentStatus): string {
  if (status === "update-available" || status === "rebuild-needed") return "amber";
  if (status === "up-to-date") return "green";
  return "muted";
}

function statusLabel(c: UpdateComponentInfo): string {
  if (c.status === "update-available") return tr("Update available");
  if (c.status === "rebuild-needed") return tr("Rebuild needed");
  if (c.status === "not-installed") return tr("Not installed");
  if (c.status === "offline") return tr("Offline");
  if (c.localAhead) return tr("Ahead of main");
  return tr("Up to date");
}

function formatInstalled(c: UpdateComponentInfo): string {
  if (!c.installed) return "—";
  const parts: string[] = [];
  if (c.installedVersion) parts.push(`v${c.installedVersion}`);
  if (c.installedShortSha) parts.push(c.installedShortSha);
  return parts.join(" · ") || "installed";
}

function formatLatest(c: UpdateComponentInfo): string {
  if (c.status === "offline") return "—";
  const parts: string[] = [];
  if (c.latestVersion) parts.push(`v${c.latestVersion}`);
  if (c.latestShortSha) parts.push(c.latestShortSha);
  return parts.join(" · ") || "main";
}

async function copyText(text: string, key: "prompt" | "shell") {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  copiedKey.value = key;
  if (copiedTimer) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copiedKey.value = null;
  }, 2600);
}
</script>

<style scoped>
.upd-backdrop {
  backdrop-filter: blur(8px);
}
.upd-sheet {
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
.upd-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 18px 14px;
  border-bottom: 1px solid var(--border-subtle);
}
.upd-head-left {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}
.upd-pip {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.upd-pip.amber {
  background: rgba(245, 158, 11, 0.16);
  color: var(--amber);
  border: 1px solid rgba(245, 158, 11, 0.32);
}
.upd-pip.green {
  background: rgba(16, 185, 129, 0.15);
  color: var(--green);
  border: 1px solid rgba(16, 185, 129, 0.3);
}
.upd-pip.muted {
  background: var(--bg-elev);
  color: var(--text-muted);
  border: 1px solid var(--border-subtle);
}
.upd-head-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.upd-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-main);
  letter-spacing: -0.01em;
}
.upd-sub {
  font-size: 11.5px;
  color: var(--text-dim);
}
.upd-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.upd-refresh-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--border-main);
  background: var(--bg-elev);
  color: var(--text-main);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}
.upd-refresh-btn:hover:not(:disabled) {
  border-color: var(--cyan);
}
.upd-refresh-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}
.upd-close {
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
.upd-close:hover {
  background: var(--bg-elev);
  color: var(--text-main);
}
.upd-body {
  padding: 16px 18px 18px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.upd-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 28px 12px;
  color: var(--text-muted);
  font-size: 13px;
}
.upd-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.upd-row {
  padding: 12px 13px;
  border-radius: 11px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.upd-row.outdated {
  border-color: rgba(245, 158, 11, 0.36);
  background: linear-gradient(180deg, rgba(245, 158, 11, 0.06), transparent 90%), var(--bg-elev);
}
.upd-row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.upd-row-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.upd-row-title strong {
  font-size: 13.5px;
  font-weight: 700;
  color: var(--text-main);
}
.upd-repo-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  font-family: var(--font-mono);
  color: var(--text-dim);
  text-decoration: none;
}
.upd-repo-link:hover {
  color: var(--cyan);
}
.upd-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}
.upd-pill i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.upd-pill.amber {
  background: rgba(245, 158, 11, 0.16);
  color: var(--amber);
}
.upd-pill.green {
  background: rgba(16, 185, 129, 0.14);
  color: var(--green);
}
.upd-pill.muted {
  background: var(--bg-panel);
  color: var(--text-muted);
}
.upd-versions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.upd-ver-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border-radius: 7px;
  background: var(--bg-panel);
  border: 1px solid var(--border-subtle);
  font-size: 11.5px;
}
.upd-ver-chip.accent {
  border-color: rgba(245, 158, 11, 0.36);
}
.upd-ver-lbl {
  font-size: 10.5px;
  color: var(--text-dim);
}
.upd-ver-chip code {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-main);
}
.upd-arrow {
  color: var(--text-dim);
  font-size: 12px;
}
.upd-diff-link {
  margin-left: auto;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--cyan);
  text-decoration: none;
}
.upd-diff-link:hover {
  text-decoration: underline;
}
.upd-commit-note {
  font-size: 12px;
  color: var(--text-main);
  opacity: 0.9;
  line-height: 1.4;
}
.upd-reason {
  font-size: 11.5px;
  color: var(--text-muted);
}
.upd-ai-card {
  padding: 13px 14px;
  border-radius: 12px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.upd-ai-card.primary {
  border-color: rgba(14, 165, 233, 0.34);
  background: linear-gradient(180deg, rgba(14, 165, 233, 0.07), transparent 85%), var(--bg-elev);
}
.upd-ai-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.upd-ai-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-main);
}
.upd-ai-hint {
  font-size: 11.5px;
  color: var(--text-muted);
}
.upd-prompt-box {
  margin: 0;
  padding: 10px 11px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-panel);
  color: var(--text-main);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.48;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 220px;
  overflow-y: auto;
}
.upd-ai-actions {
  display: flex;
  gap: 8px;
}
.upd-cta {
  flex: 1;
  height: 38px;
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
  transition: transform 100ms ease, filter 120ms ease, background 120ms ease;
}
.upd-cta:hover {
  filter: brightness(1.06);
}
.upd-cta.secondary {
  background: var(--bg-panel);
  color: var(--text-main);
  border: 1px solid var(--border-main);
}
.upd-cta.copied {
  background: var(--green, #10b981);
  color: #fff;
  border-color: transparent;
}
.upd-manual {
  border-top: 1px solid var(--border-subtle);
  padding-top: 8px;
}
.upd-manual summary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
  cursor: pointer;
  list-style: none;
}
.upd-manual summary::-webkit-details-marker {
  display: none;
}
.upd-manual-body {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.upd-cmd-box {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid var(--border-subtle);
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--text-main);
  white-space: pre-wrap;
  word-break: break-all;
}
.upd-copy-sm {
  align-self: flex-end;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border-radius: 7px;
  border: 1px solid var(--border-main);
  background: var(--bg-panel);
  color: var(--text-main);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.upd-spin {
  animation: upd-rotate 0.85s linear infinite;
}
.upd-dirty-note {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--amber);
}
.upd-apply-card {
  padding: 13px 14px;
  border-radius: 12px;
  border: 1px solid rgba(56, 189, 248, 0.34);
  background: linear-gradient(180deg, rgba(37, 99, 235, 0.08), transparent 90%), var(--bg-elev);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.upd-apply-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.upd-apply-btn {
  flex: 0 0 auto;
  padding: 0 14px;
  height: 34px;
}
.upd-apply-btn:disabled {
  opacity: 0.72;
  cursor: wait;
}
.upd-apply-hint {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-muted);
}
.upd-job-steps {
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-top: 1px solid var(--border-subtle);
  padding-top: 8px;
}
.upd-job-step {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12px;
  color: var(--text-muted);
}
.upd-job-step.running {
  color: var(--cyan);
}
.upd-job-step.done {
  color: var(--green);
}
.upd-job-step.skipped {
  color: var(--amber);
}
.upd-job-step.error {
  color: var(--red, #ef4444);
}
.upd-job-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.upd-job-copy b {
  color: var(--text-main);
  font-size: 12px;
}
.upd-job-copy span {
  font-size: 11.5px;
  color: var(--text-muted);
}
.upd-err-details {
  margin-top: 4px;
}
.upd-err-details summary {
  font-size: 11px;
  cursor: pointer;
  color: var(--text-muted);
}
.upd-auto-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 13px;
  border-radius: 11px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
}
.upd-auto-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.upd-auto-copy strong {
  font-size: 12.5px;
  color: var(--text-main);
}
.upd-auto-copy small {
  font-size: 11px;
  color: var(--text-dim);
}
.upd-switch {
  position: relative;
  width: 40px;
  height: 22px;
  border-radius: 999px;
  border: 1px solid var(--border-main);
  background: var(--bg-panel);
  padding: 0;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 140ms ease, border-color 140ms ease;
}
.upd-switch.on {
  background: var(--blue, #2563eb);
  border-color: var(--blue, #2563eb);
}
.upd-switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
  transition: transform 140ms ease;
}
.upd-switch.on .upd-switch-thumb {
  transform: translateX(18px);
}
@keyframes upd-rotate {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
</style>
