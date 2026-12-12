<template>
  <div v-if="open" class="modal-backdrop" @click.self="$emit('close')">
    <div class="modal-card" style="max-width: 520px;">
      <div class="modal-head">
        <div>
          <div style="font-weight: 700; font-size: 15px; color: var(--text-main);">
            {{ tr('Connect Studio') }}
          </div>
          <div style="font-size: 12px; color: var(--text-muted); margin-top: 2px;">
            {{ tr('Connect your BlueDraft Studio account first') }}
          </div>
        </div>
        <button class="btn icon-only" :aria-label="tr('Close')" @click="$emit('close')">
          <StudioIcon name="x" :size="14" />
        </button>
      </div>

      <div class="modal-body">
        <!-- CONNECTED STATE -->
        <template v-if="status.connected">
          <div class="list-card pass" style="display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px;">
            <div>
              <div style="font-weight: 700; font-size: 14px; color: var(--text-main);">
                {{tr('Connected')}} · @{{ status.handle }}
              </div>
              <div style="font-size: 12px; color: var(--text-muted); margin-top: 3px;">
                {{ status.studioUrl }} · token {{ status.tokenPrefix }}…
              </div>
            </div>
            <span class="pill" style="background: rgba(52,211,153,.15); color: #34d399; border-color: rgba(52,211,153,.4);">
              {{ tr('Connected') }}
            </span>
          </div>

          <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px;">
            <a
              :href="`${status.studioUrl}/@${status.handle}`"
              target="_blank"
              rel="noopener"
              class="btn primary"
              style="flex: 1; justify-content: center; text-decoration: none;"
            >
              <StudioIcon name="external-link" :size="14" />
              <span>Open /@{{ status.handle }}</span>
            </a>
            <button class="btn" :disabled="busy" @click="disconnect">
              {{ tr('Disconnect') }}
            </button>
          </div>
        </template>

        <!-- NOT CONNECTED STATE -->
        <template v-else>
          <div class="form-grid">
            <label class="form-field">
              <span class="stat-label">{{ tr('Server URL') }}</span>
              <input v-model="studioUrl" class="text-input" placeholder="https://bluedraft.studio" />
            </label>

            <div class="chip-picker-row">
              <button
                v-for="preset in presets"
                :key="preset.url"
                type="button"
                class="cat-chip"
                :class="{ active: studioUrl === preset.url }"
                @click="studioUrl = preset.url"
              >
                {{ preset.label }}
              </button>
            </div>

            <button
              class="btn primary"
              style="width: 100%; justify-content: center; padding: 11px 16px; font-size: 13.5px;"
              :disabled="busy"
              @click="startBrowserConnect"
            >
              <StudioIcon name="link" :size="14" />
              <span>{{ tr(busy ? "Loading…" : "Connect in browser") }}</span>
            </button>

            <div v-if="waitingAuth" class="list-card" style="font-size: 12px; color: var(--text-muted); padding: 10px 12px;">
              Studio → <strong>{{ tr('Authorize') }}</strong>
            </div>

            <div style="border-top: 1px solid var(--border); padding-top: 12px; margin-top: 4px;">
              <button
                type="button"
                class="btn"
                style="font-size: 11.5px; padding: 5px 10px;"
                @click="showManual = !showManual"
              >
                {{ tr(showManual ? "Hide" : "Use an access token") }}
              </button>

              <div v-if="showManual" class="form-grid" style="margin-top: 10px;">
                <label class="form-field">
                  <span class="stat-label">{{ tr('Access token') }}</span>
                  <input v-model="manualToken" class="text-input" placeholder="bd_tok_..." />
                </label>
                <button class="btn primary" :disabled="busy || !manualToken.trim()" @click="connectManual">
                  {{ tr('Verify & Save Token') }}
                </button>
              </div>
            </div>
          </div>
        </template>

        <div v-if="errorMsg" class="list-card fail" style="margin-top: 12px; padding: 10px 12px; font-size: 12px;">
          {{ errorMsg }}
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
  }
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
