<template>
  <div v-if="open" class="modal-backdrop sc-backdrop" @click.self="$emit('close')" @keydown.esc="$emit('close')">
    <div class="modal-card sc-sheet" role="dialog" aria-modal="true" :aria-label="tr('Connect Studio')">
      <header class="sc-head">
        <div class="sc-head-left">
          <span class="sc-pip" aria-hidden="true"><StudioIcon name="globe" :size="14" /></span>
          <span class="sc-title">{{ tr('Connect Studio') }}</span>
        </div>
        <button type="button" class="sc-close" :aria-label="tr('Close')" @click="$emit('close')">
          <StudioIcon name="x" :size="16" />
        </button>
      </header>

      <div class="sc-body">
        <!-- CONNECTED STATE -->
        <template v-if="status.connected">
          <div class="sc-connected-card">
            <div class="sc-avatar">
              <img v-if="status.avatarUrl" :src="status.avatarUrl" :alt="status.handle" class="sc-avatar-img" />
              <span v-else>{{ (status.handle || 'BD').slice(0, 2).toUpperCase() }}</span>
            </div>
            <div class="sc-connected-meta">
              <div class="sc-handle-line">
                <strong>@{{ status.handle }}</strong>
                <span class="sc-live-badge"><i />{{ tr('Connected') }}</span>
              </div>
              <div class="sc-sub-line">
                {{ stripProto(status.studioUrl || 'https://bluedraft.studio') }} · <code>{{ status.tokenPrefix }}…</code>
              </div>
            </div>
          </div>

          <div class="sc-actions">
            <a
              :href="`${status.studioUrl}/@${status.handle}`"
              target="_blank"
              rel="noopener"
              class="sc-cta-primary"
            >
              <StudioIcon name="external-link" :size="15" />
              <span>Open /@{{ status.handle }}</span>
            </a>
            <button type="button" class="sc-btn-ghost" :disabled="busy" @click="disconnect">
              {{ tr('Disconnect') }}
            </button>
          </div>
        </template>

        <!-- NOT CONNECTED STATE -->
        <template v-else>
          <p class="sc-intro">
            Sign in with GitHub or email in your browser to link this Companion with BlueDraft Studio.
          </p>

          <div class="sc-server-row">
            <div class="sc-preset-chips">
              <button
                v-for="preset in presets"
                :key="preset.url"
                type="button"
                class="sc-chip"
                :class="{ active: studioUrl === preset.url }"
                @click="studioUrl = preset.url"
              >
                {{ preset.label }}
              </button>
            </div>
            <input v-model="studioUrl" class="sc-input" placeholder="https://bluedraft.studio" />
          </div>

          <button type="button" class="sc-cta-primary" :disabled="busy" @click="startBrowserConnect">
            <StudioIcon name="link" :size="15" />
            <span>{{ tr(busy ? 'Loading…' : 'Connect in browser') }}</span>
          </button>

          <div v-if="waitingAuth" class="sc-waiting">
            <i />
            <span>Waiting for browser authorization — click <strong>Authorize</strong> on Studio to finish.</span>
          </div>

          <div class="sc-manual-wrap">
            <button type="button" class="sc-manual-toggle" @click="showManual = !showManual">
              <span>{{ tr(showManual ? 'Hide' : 'Use an access token') }}</span>
              <StudioIcon :name="showManual ? 'arrow-up' : 'chevron-down'" :size="14" />
            </button>

            <div v-if="showManual" class="sc-manual-panel">
              <input v-model="manualToken" class="sc-input" placeholder="bd_tok_..." />
              <button type="button" class="sc-btn-ghost" :disabled="busy || !manualToken.trim()" @click="connectManual">
                {{ tr('Verify & Save Token') }}
              </button>
            </div>
          </div>
        </template>

        <div v-if="errorMsg" class="sc-error">
          <StudioIcon name="alert" :size="14" />
          <span>{{ errorMsg }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { tr } from "../i18n";
import { ref, watch } from "vue";
import StudioIcon from "./StudioIcon.vue";

export interface StudioStatus {
  connected: boolean;
  studioUrl?: string;
  handle?: string;
  displayName?: string;
  avatarUrl?: string | null;
  tokenPrefix?: string;
  defaultStudioUrl?: string;
}

const props = defineProps<{
  open: boolean;
  status: StudioStatus;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "updated", status: StudioStatus): void;
}>();

const presets = [
  { label: "bluedraft.studio", url: "https://bluedraft.studio" },
  { label: "Localhost :4180", url: "http://127.0.0.1:4180" },
];

const studioUrl = ref(props.status.studioUrl || props.status.defaultStudioUrl || presets[0].url);
const manualToken = ref("");
const showManual = ref(false);
const waitingAuth = ref(false);
const busy = ref(false);
const errorMsg = ref("");

function stripProto(url: string) {
  return url.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

watch(
  () => [props.open, props.status.connected],
  ([isOpen, isConnected]) => {
    if (isConnected) waitingAuth.value = false;
    if (isOpen) {
      errorMsg.value = "";
      if (!isConnected) waitingAuth.value = false;
      if (props.status.studioUrl) {
        studioUrl.value = props.status.studioUrl;
      } else if (props.status.defaultStudioUrl) {
        studioUrl.value = props.status.defaultStudioUrl;
      }
    }
  },
  { immediate: true }
);

async function startBrowserConnect() {
  busy.value = true;
  errorMsg.value = "";
  try {
    const r = await fetch("/api/studio/connect-start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ studioUrl: studioUrl.value.trim() }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || "Could not start connection.");
    waitingAuth.value = true;
    window.open(data.authUrl, "_blank", "noopener");
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    busy.value = false;
  }
}

async function connectManual() {
  busy.value = true;
  errorMsg.value = "";
  try {
    const r = await fetch("/api/studio/connect-manual", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ studioUrl: studioUrl.value.trim(), token: manualToken.value.trim() }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || "Invalid token.");
    manualToken.value = "";
    emit("updated", data);
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    busy.value = false;
  }
}

async function disconnect() {
  busy.value = true;
  errorMsg.value = "";
  try {
    const r = await fetch("/api/studio/disconnect", { method: "POST" });
    const data = await r.json();
    emit("updated", data);
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.sc-backdrop {
  backdrop-filter: blur(8px);
  background: rgba(6, 10, 18, 0.64);
}
.sc-sheet {
  width: min(94vw, 460px);
  max-width: 460px;
  border-radius: 20px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-panel);
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.45);
  overflow: hidden;
}
.sc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border-subtle);
}
.sc-head-left {
  display: flex;
  align-items: center;
  gap: 10px;
}
.sc-pip {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--primary-bg) 18%, var(--bg-elev));
  color: var(--cyan);
  border: 1px solid color-mix(in srgb, var(--primary-bg) 35%, var(--border-subtle));
}
.sc-title {
  font-size: 15px;
  font-weight: 650;
  color: var(--text-main);
}
.sc-close {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: 0;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
}
.sc-close:hover {
  background: var(--bg-elev);
  color: var(--text-main);
}
.sc-body {
  padding: 18px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.sc-connected-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px;
  border-radius: 14px;
  border: 1px solid rgba(52, 211, 153, 0.35);
  background: linear-gradient(150deg, rgba(16, 185, 129, 0.1), var(--bg-elev) 70%);
}
.sc-avatar {
  width: 44px;
  height: 44px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  font-weight: 700;
  font-size: 15px;
  background: linear-gradient(135deg, rgba(56, 189, 248, 0.32), rgba(39, 85, 239, 0.55));
  color: #f8fafc;
  flex-shrink: 0;
  overflow: hidden;
}
.sc-avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.sc-connected-meta {
  min-width: 0;
  flex: 1;
}
.sc-handle-line {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
  color: var(--text-main);
}
.sc-live-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(52, 211, 153, 0.14);
  border: 1px solid rgba(52, 211, 153, 0.4);
  color: #34d399;
  font-size: 11px;
  font-weight: 650;
}
.sc-live-badge i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #34d399;
}
.sc-sub-line {
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-muted);
}
.sc-actions {
  display: flex;
  gap: 8px;
}
.sc-intro {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-muted);
}
.sc-server-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sc-preset-chips {
  display: flex;
  gap: 6px;
}
.sc-chip {
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 600;
}
.sc-chip.active {
  border-color: var(--primary-bg);
  background: color-mix(in srgb, var(--primary-bg) 18%, var(--bg-elev));
  color: var(--text-main);
}
.sc-input {
  width: 100%;
  height: 38px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-main);
  font-size: 13px;
}
.sc-input:focus {
  border-color: var(--cyan);
  outline: none;
}
.sc-cta-primary {
  flex: 1;
  min-height: 42px;
  padding: 0 16px;
  border-radius: 12px;
  border: 0;
  background: linear-gradient(180deg, var(--primary-hover), var(--primary-bg));
  color: #ffffff;
  font-size: 14px;
  font-weight: 650;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  text-decoration: none;
}
.sc-cta-primary:hover:not(:disabled) {
  filter: brightness(1.08);
}
.sc-btn-ghost {
  min-height: 42px;
  padding: 0 14px;
  border-radius: 12px;
  border: 1px solid var(--border-strong);
  background: var(--bg-elev);
  color: var(--text-main);
  font-size: 13.5px;
  font-weight: 600;
}
.sc-btn-ghost:hover:not(:disabled) {
  border-color: var(--cyan);
}
.sc-waiting {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--primary-bg) 12%, var(--bg-elev));
  border: 1px solid color-mix(in srgb, var(--primary-bg) 35%, var(--border-subtle));
  font-size: 12.5px;
  color: var(--text-muted);
}
.sc-waiting i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--cyan);
  flex-shrink: 0;
}
.sc-manual-wrap {
  border-top: 1px solid var(--border-subtle);
  padding-top: 10px;
}
.sc-manual-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 0;
  border: 0;
  background: transparent;
  color: var(--text-dim);
  font-size: 12.5px;
}
.sc-manual-toggle:hover {
  color: var(--text-main);
}
.sc-manual-panel {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}
.sc-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(248, 113, 113, 0.45);
  background: rgba(239, 68, 68, 0.12);
  color: #fca5a5;
  font-size: 12.5px;
}
</style>
