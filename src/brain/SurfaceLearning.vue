<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { tr } from "../i18n";

interface StudioCandidate {
  proposalId: string;
  domain: "surfaces" | "construction";
  phase: string;
  ruleId: string | null;
  targetIds: string[];
  serverVerified: boolean;
  improved: boolean;
  metric: string;
  before: number | null;
  after: number | null;
  materialClass: string | null;
  targetRoughness: number | null;
  status: string;
  consentScope: "this_time_only" | "project" | "personal";
  remembered: boolean;
  forgotten: boolean;
  canRemember: boolean;
  reason: string | null;
}

interface TransferProvenance {
  applied: boolean;
  edition?: string;
  branch?: string;
  workspace?: string;
  assetId?: string;
  appliedParts?: Array<{
    partId: string;
    materialClass: string;
    recipeKey: string;
    recipeTier: string;
    beforeRoughness: number | null;
    targetRoughness: number;
    measuredRoughness: number | null;
  }>;
  excludedParts?: Array<{ partId: string; materialClass: string; reasons: string[] }>;
}

type MemoryChoice = "this_time_only" | "project" | "personal";

const props = withDefaults(
  defineProps<{
    projectId: string;
    compact?: boolean;
  }>(),
  { compact: false },
);

const emit = defineEmits<{
  learned: [];
}>();

const loading = ref(false);
const savingId = ref<string | null>(null);
const enabled = ref(true);
const state = ref<"idle" | "ready" | "stale" | "none" | "incomplete">("idle");
const serverError = ref("");
const actionError = ref("");
const statusMessage = ref("");
const candidates = ref<StudioCandidate[]>([]);
const transferProvenance = ref<TransferProvenance | null>(null);
const choices = reactive<Record<string, MemoryChoice>>({});

let loadEpoch = 0;

const hasVisibleContent = computed(
  () =>
    loading.value ||
    state.value === "stale" ||
    Boolean(serverError.value) ||
    candidates.value.length > 0 ||
    Boolean(transferProvenance.value?.applied),
);

function formatNum(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return Number(v).toFixed(3);
}

function scopeLabel(scope: MemoryChoice): string {
  if (scope === "project") return tr("This project");
  if (scope === "personal") return tr("Personal");
  return tr("This time only");
}

function defaultChoiceFor(item: StudioCandidate): MemoryChoice {
  // Always default to "This time only" unless already explicitly saved by the owner.
  if (item.remembered && (item.consentScope === "project" || item.consentScope === "personal")) {
    return item.consentScope;
  }
  return "this_time_only";
}

async function load() {
  const epoch = ++loadEpoch;
  if (!props.projectId) return;
  loading.value = true;
  serverError.value = "";
  try {
    const res = await fetch(
      `/api/brain/corrections/studio?projectId=${encodeURIComponent(props.projectId)}`,
      { cache: "no-store" },
    );
    const data = await res.json().catch(() => ({}));
    if (epoch !== loadEpoch) return;
    if (!res.ok) {
      throw new Error(data.error || tr("Could not inspect verified improvements for this model."));
    }
    enabled.value = data.enabled !== false;
    state.value = data.state || "none";
    serverError.value = data.error || "";
    candidates.value = Array.isArray(data.candidates) ? data.candidates : [];
    transferProvenance.value = data.transferProvenance || null;
    for (const item of candidates.value) {
      if (!choices[item.proposalId] || item.forgotten) {
        choices[item.proposalId] = defaultChoiceFor(item);
      }
    }
  } catch (err) {
    if (epoch === loadEpoch) {
      state.value = "incomplete";
      serverError.value = err instanceof Error ? err.message : String(err);
    }
  } finally {
    if (epoch === loadEpoch) loading.value = false;
  }
}

async function saveChoice(item: StudioCandidate) {
  if (savingId.value) return;
  actionError.value = "";
  statusMessage.value = "";
  const chosen: MemoryChoice = choices[item.proposalId] || "this_time_only";
  if (chosen === "this_time_only") {
    statusMessage.value = tr("Kept for this build only. Nothing was saved to memory.");
    return;
  }
  if (!item.serverVerified) {
    actionError.value = tr("Only server-verified before/after improvements can be remembered.");
    return;
  }
  savingId.value = item.proposalId;
  try {
    const res = await fetch("/api/brain/corrections/decide", {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: props.projectId,
        proposalId: item.proposalId,
        decision: "accepted",
        memoryScope: chosen,
        consent: true,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || tr("Could not save this verified improvement."));
    }
    if (!data.learnedRecipe) {
      throw new Error(tr("The server did not commit a learned rule for this improvement."));
    }
    statusMessage.value =
      chosen === "personal"
        ? tr("Saved to Personal memory (isolated to this edition and branch).")
        : tr("Saved to This project memory.");
    await load();
    emit("learned");
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err);
    await load();
  } finally {
    savingId.value = null;
  }
}

async function forgetItem(item: StudioCandidate) {
  if (savingId.value) return;
  actionError.value = "";
  statusMessage.value = "";
  savingId.value = item.proposalId;
  try {
    const res = await fetch("/api/brain/corrections/decide", {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: props.projectId,
        proposalId: item.proposalId,
        decision: "forgotten",
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || tr("Could not forget this learned rule."));
    }
    choices[item.proposalId] = "this_time_only";
    statusMessage.value = tr("Forgotten. This rule will no longer apply to future builds.");
    await load();
    emit("learned");
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err);
    await load();
  } finally {
    savingId.value = null;
  }
}

watch(
  () => props.projectId,
  () => {
    actionError.value = "";
    statusMessage.value = "";
    for (const k of Object.keys(choices)) delete choices[k];
    void load();
  },
);

onMounted(() => {
  void load();
});
</script>

<template>
  <section
    v-if="hasVisibleContent"
    class="sl-card"
    :class="{ compact }"
    aria-labelledby="sl-heading"
    data-testid="surface-learning-panel"
  >
    <div class="sl-head">
      <h3 id="sl-heading">{{ tr("Verified material & shape learning") }}</h3>
      <span class="sl-pill" :class="{ paused: !enabled, stale: state === 'stale' }">
        {{
          state === "stale"
            ? tr("Rebuild required")
            : !enabled
              ? tr("Learning paused")
              : tr("Opt-in only")
        }}
      </span>
    </div>

    <p class="sl-explain">
      {{
        tr(
          "Verified non-motion repairs stay one-off by default. Choose where to remember an improvement only if you want Bluedraft to reuse its measured calibration on future unlocked builds.",
        )
      }}
    </p>

    <p v-if="!enabled" class="sl-alert warn" role="alert" data-testid="sl-paused-alert">
      {{
        tr(
          "Learning is paused for this project. Unpause learning in Memory before saving new rules.",
        )
      }}
    </p>

    <p v-if="serverError" class="sl-alert err" role="alert" data-testid="sl-server-error">
      {{ serverError }}
    </p>

    <p v-if="actionError" class="sl-alert err" role="alert" data-testid="sl-action-error">
      {{ actionError }}
    </p>

    <p v-if="statusMessage" class="sl-status" role="status" aria-live="polite" data-testid="sl-status">
      {{ statusMessage }}
    </p>

    <div v-if="loading && !candidates.length" class="sl-muted">
      {{ tr("Checking server-verified improvements…") }}
    </div>

    <div
      v-for="item in candidates"
      :key="item.proposalId"
      class="sl-item"
      :data-proposal-id="item.proposalId"
    >
      <div class="sl-item-head">
        <strong>{{ item.metric }}</strong>
        <span
          class="sl-badge"
          :class="{
            saved: item.remembered,
            forgotten: item.forgotten,
            unverified: !item.serverVerified,
          }"
          data-testid="sl-item-state"
        >
          {{
            item.forgotten
              ? tr("Forgotten")
              : item.remembered
                ? tr("Saved") + " · " + scopeLabel(item.consentScope)
                : item.serverVerified
                  ? tr("Verified gain · This time only")
                  : tr("Not verified")
          }}
        </span>
      </div>

      <dl class="sl-facts">
        <div>
          <dt>{{ tr("Part") }}</dt>
          <dd>{{ item.targetIds.join(", ") || "—" }}</dd>
        </div>
        <div>
          <dt>{{ tr("Measured error") }}</dt>
          <dd>{{ formatNum(item.before) }} → {{ formatNum(item.after) }}</dd>
        </div>
        <div v-if="item.materialClass && item.targetRoughness != null">
          <dt>{{ tr("Learned calibration") }}</dt>
          <dd>{{ item.materialClass }} · roughness {{ formatNum(item.targetRoughness) }}</dd>
        </div>
      </dl>

      <p v-if="!item.serverVerified && item.reason" class="sl-muted">
        {{ item.reason }}
      </p>

      <fieldset
        v-if="!item.forgotten"
        class="sl-scopes"
        :disabled="savingId === item.proposalId || !item.serverVerified || state === 'stale'"
      >
        <legend>{{ tr("Remember this verified improvement") }}</legend>
        <label class="sl-radio">
          <input
            v-model="choices[item.proposalId]"
            type="radio"
            :name="'sl-scope-' + item.proposalId"
            value="this_time_only"
          />
          <span>
            <strong>{{ tr("This time only") }}</strong>
            <small>{{ tr("Default. Apply only to this revision; do not save to memory.") }}</small>
          </span>
        </label>
        <label class="sl-radio">
          <input
            v-model="choices[item.proposalId]"
            type="radio"
            :name="'sl-scope-' + item.proposalId"
            value="project"
          />
          <span>
            <strong>{{ tr("This project") }}</strong>
            <small>{{ tr("Reuse on future unlocked builds of this project only.") }}</small>
          </span>
        </label>
        <label class="sl-radio">
          <input
            v-model="choices[item.proposalId]"
            type="radio"
            :name="'sl-scope-' + item.proposalId"
            value="personal"
          />
          <span>
            <strong>{{ tr("Personal") }}</strong>
            <small>{{ tr("Reuse across your projects on this edition and branch, respecting locks and prints.") }}</small>
          </span>
        </label>
      </fieldset>

      <div class="sl-actions">
        <button
          v-if="!item.forgotten"
          type="button"
          class="sl-btn primary"
          data-testid="sl-save-btn"
          :disabled="savingId === item.proposalId || !item.serverVerified || state === 'stale'"
          @click="saveChoice(item)"
        >
          {{
            savingId === item.proposalId
              ? tr("Saving…")
              : (choices[item.proposalId] || "this_time_only") === "this_time_only"
                ? tr("Keep one-off")
                : tr("Remember") + " · " + scopeLabel(choices[item.proposalId])
          }}
        </button>

        <button
          v-if="item.remembered"
          type="button"
          class="sl-btn danger"
          data-testid="sl-forget-btn"
          :disabled="savingId === item.proposalId"
          @click="forgetItem(item)"
        >
          {{ savingId === item.proposalId ? tr("Removing…") : tr("Undo / Forget") }}
        </button>
      </div>
    </div>

    <div
      v-if="transferProvenance?.applied"
      class="sl-provenance"
      data-testid="sl-transfer-provenance"
    >
      <strong>{{ tr("Applied learned calibration on this build") }}</strong>
      <ul>
        <li v-for="ap in transferProvenance.appliedParts || []" :key="ap.partId">
          {{ ap.partId }} ({{ ap.materialClass }}): roughness {{ formatNum(ap.beforeRoughness) }} →
          {{ formatNum(ap.targetRoughness) }}
          <span v-if="ap.measuredRoughness != null">
            ({{ tr("measured") }} {{ formatNum(ap.measuredRoughness) }})
          </span>
          · {{ ap.recipeTier }}
        </li>
      </ul>
      <p v-if="(transferProvenance.excludedParts || []).length" class="sl-muted">
        {{ tr("Protected & untouched") }}:
        {{
          (transferProvenance.excludedParts || [])
            .map((e) => `${e.partId} (${e.reasons[0] || "protected"})`)
            .join(", ")
        }}
      </p>
    </div>
  </section>
</template>

<style scoped>
.sl-card {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  margin: 14px 0;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, currentColor 16%, transparent);
  background: color-mix(in srgb, currentColor 3%, transparent);
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-wrap: anywhere;
}
.sl-card.compact {
  padding: 10px 12px;
}
.sl-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sl-head h3 {
  margin: 0;
  font-size: 14px;
  line-height: 1.35;
}
.sl-pill,
.sl-badge {
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
}
.sl-pill.paused {
  border-color: color-mix(in srgb, var(--amber, #d97706) 45%, transparent);
  background: var(--amber-soft, rgba(217, 119, 6, 0.12));
  color: color-mix(in srgb, var(--amber, #d97706) 72%, currentColor);
}
.sl-pill.stale,
.sl-badge.unverified {
  border-color: color-mix(in srgb, var(--red, #e11d48) 45%, transparent);
  background: var(--red-soft, rgba(225, 29, 72, 0.11));
  color: var(--red, #e11d48);
}
.sl-badge.saved {
  border-color: color-mix(in srgb, var(--green, #059669) 45%, transparent);
  background: var(--green-soft, rgba(5, 150, 105, 0.11));
  color: var(--green, #059669);
}
.sl-badge.forgotten {
  opacity: 0.72;
}
.sl-explain,
.sl-muted {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  opacity: 0.85;
}
.sl-alert,
.sl-status {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.4;
}
.sl-alert.warn {
  background: var(--amber-soft, rgba(217, 119, 6, 0.12));
  border: 1px solid color-mix(in srgb, var(--amber, #d97706) 45%, transparent);
  color: inherit;
}
.sl-alert.err {
  background: var(--red-soft, rgba(225, 29, 72, 0.11));
  border: 1px solid color-mix(in srgb, var(--red, #e11d48) 45%, transparent);
  color: color-mix(in srgb, var(--red, #e11d48) 78%, currentColor);
  font-weight: 500;
}
.sl-status {
  background: var(--green-soft, rgba(5, 150, 105, 0.11));
  border: 1px solid color-mix(in srgb, var(--green, #059669) 45%, transparent);
  color: inherit;
}
.sl-item {
  border: 1px solid color-mix(in srgb, currentColor 12%, transparent);
  border-radius: 10px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sl-item-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 13px;
}
.sl-facts {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 6px 10px;
  font-size: 12px;
}
.sl-facts dt {
  opacity: 0.68;
  font-size: 11px;
}
.sl-facts dd {
  margin: 2px 0 0;
  font-weight: 500;
}
.sl-scopes {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, currentColor 14%, transparent);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sl-scopes legend {
  padding: 0 4px;
  font-size: 12px;
  font-weight: 600;
}
.sl-radio {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px;
  min-height: 44px;
  box-sizing: border-box;
  border-radius: 8px;
  cursor: pointer;
}
.sl-radio input {
  margin-top: 3px;
  flex: 0 0 auto;
}
.sl-radio span {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
  min-width: 0;
}
.sl-radio small {
  opacity: 0.78;
  font-size: 11px;
  line-height: 1.35;
}
.sl-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.sl-btn {
  min-height: 40px;
  padding: 7px 14px;
  border-radius: 9px;
  border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
  background: color-mix(in srgb, currentColor 8%, transparent);
  color: inherit;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.sl-btn.primary {
  background: color-mix(in srgb, currentColor 16%, transparent);
}
.sl-btn.danger {
  border-color: color-mix(in srgb, var(--red, #e11d48) 45%, transparent);
  background: var(--red-soft, rgba(225, 29, 72, 0.11));
  color: color-mix(in srgb, var(--red, #e11d48) 80%, currentColor);
}
.sl-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.sl-provenance {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, currentColor 14%, transparent);
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.sl-provenance ul {
  margin: 2px 0;
  padding-left: 16px;
}
</style>
