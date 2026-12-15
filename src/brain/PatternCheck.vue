<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import PatternEvidence from "./PatternEvidence.vue";
import { tr } from "../i18n";
import {
  api,
  failure,
  comparisonModes,
  reasonText,
  type Draft,
  type Mode,
  type Scope,
  type Role,
  type FeatureEffect,
} from "./photos";
import Icon from "../components/StudioIcon.vue";

const props = defineProps<{ draft: Draft; context: Scope; comparisonHost?: HTMLElement }>();
const emit = defineEmits<{ working: [busy: boolean]; choose: [method: Mode] }>();
interface Reading {
  outcome: "consistent" | "contradiction" | "unresolved";
  reason: string;
  predicted: Role | null;
  positive: number | null;
  opponent: number | null;
  forIndex?: number | null;
  againstIndex?: number | null;
  factors?: FeatureEffect[];
}
interface Report {
  groups: number[][];
  unassigned: number;
  results: { mode: Mode; consistent: number; contradictions: number; unresolved: number; views: Reading[] }[];
}
const names = { consistent: "Agrees", contradiction: "Disagrees", unresolved: "Not enough evidence" };
const result = ref<Report>();
const selected = ref<Mode>("appearance");
const busy = ref(false);
const error = ref("");
const area = ref<HTMLElement>();
const controller = new AbortController();
const view = computed(() => result.value?.results.find((r) => r.mode === selected.value));
const groups = computed(
  () =>
    result.value?.groups
      .flatMap((g, i) => g.map((index) => ({ index, n: i + 1 })))
      .sort((a, b) => a.index - b.index) || [],
);
const looking = ref(0);
const selectedRow = computed(() => view.value?.views[looking.value]);
const inspection = ref<HTMLElement>();
const wide = ref(false);
let observer: ResizeObserver | undefined;
onMounted(() => {
  const root = area.value?.closest(".photo-desk");
  if (!root) return;
  observer = new ResizeObserver(([element]) => {
    wide.value = element.contentRect.width > 810;
  });
  observer.observe(root);
});
onBeforeUnmount(() => observer?.disconnect());
watch(view, (m) => {
  if (!m) return;
  const wrong = m.views.findIndex((v) => v.outcome === "contradiction");
  const unsure = m.views.findIndex((v) => v.outcome === "unresolved");
  looking.value = Math.max(0, wrong !== -1 ? wrong : unsure);
});
const shown = computed(() => {
  const r = selectedRow.value;
  if (!r) return;
  const examples = props.draft.examples;
  const url = (i?: number | null) => (i == null ? "" : examples[i]?.preview || examples[i]?.dataUrl || "");
  const photos = [
    { title: "For", url: url(r.forIndex), score: r.positive },
    { title: "Held out", url: url(looking.value), score: null },
    { title: "Against", url: url(r.againstIndex), score: r.opponent },
  ];
  const evidence =
    r.factors?.length && r.forIndex != null && r.againstIndex != null
      ? {
          supportingExample: "a",
          opposingExample: "b",
          mode: selected.value,
          examples: [
            { ...examples[r.forIndex], id: "a", preview: photos[0].url },
            { ...examples[r.againstIndex], id: "b", preview: photos[2].url },
          ],
          explanation: { input: 0, factors: r.factors },
        }
      : null;
  return { r, photos, evidence, n: groups.value[looking.value].n };
});
async function inspect(i: number) {
  looking.value = i;
  await nextTick();
  if (!wide.value) inspection.value?.scrollIntoView({ block: "nearest" });
}
const entries = computed(() =>
  props.draft.examples.map(({ id, dataUrl, view, role, group, selection, parent, libraryOrigin }) => ({
    id,
    dataUrl,
    view,
    role,
    group,
    selection,
    parent,
    libraryOrigin,
  })),
);
watch(
  [entries, () => props.draft.checkView, () => props.draft.revision, () => props.context],
  () => {
    result.value = undefined;
    error.value = "";
  },
  { deep: true },
);
onBeforeUnmount(() => controller.abort());
async function run() {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  emit("working", true);
  try {
    const { id, revision, mode, checkView } = props.draft;
    const response = await api<Report>(
      "patterns",
      { ...props.context, action: "audit", id, revision, mode, checkView, examples: entries.value },
      controller.signal,
    );
    if (controller.signal.aborted) return;
    selected.value = mode;
    result.value = response;
    await nextTick();
    area.value?.scrollIntoView({ block: "nearest" });
  } catch (e) {
    error.value = failure(e);
  } finally {
    busy.value = false;
    emit("working", false);
  }
}
</script>
<template>
  <section ref="area" class="pc-card" :aria-label="tr('Check transfer')">
    <div class="pc-title">
      <span><Icon name="compare" :size="16" />{{ tr("Compare methods") }}</span>
      <button type="button" v-if="!result" class="btn pc-run" @click="run">
        {{ tr(busy ? "Checking…" : "Check examples") }}
      </button>
      <button v-else type="button" class="pd-link" @click="result = undefined">{{ tr("Close") }}</button>
    </div>
    <p v-if="!result">
      {{
        tr(
          "Hide one source at a time. Can the other examples still distinguish the feature? This check saves nothing.",
        )
      }}
    </p>
    <p v-if="error" role="alert" class="pd-error">{{ error }}</p>
    <template v-if="result && view">
      <p aria-live="polite">
        {{ result.groups.length }} {{ tr("source groups") }} · {{ draft.examples.length }} {{ tr("photos") }}
      </p>
      <p v-if="result.unassigned">
        {{ tr("Ungrouped photos count separately. Group other views of the same object above.") }}
      </p>
      <div class="pc-ledger">
        <div class="pc-cols pc-caption">
          <span>{{ tr("Method") }}</span
          ><span>{{ tr("Agrees") }}</span
          ><span>{{ tr("Unsure") }}</span
          ><span>{{ tr("Wrong") }}</span>
        </div>
        <button
          type="button"
          class="pc-cols"
          v-for="m in result.results"
          :key="m.mode"
          :aria-pressed="m.mode === selected"
          @click="selected = m.mode"
        >
          <strong>{{ tr(comparisonModes[m.mode]) }}</strong>
          <span :class="{ pos: m.consistent }">{{ m.consistent }}</span>
          <span>{{ m.unresolved }}</span>
          <span :class="{ neg: m.contradictions }">{{ m.contradictions }}</span>
        </button>
      </div>
      <div class="pc-title">
        <span>{{ tr(comparisonModes[selected]) }}</span>
        <small v-if="selected === draft.mode">{{ tr("Current method") }}</small>
        <button v-else type="button" class="pd-link" @click="emit('choose', selected)">
          {{ tr("Use in draft") }}
        </button>
      </div>
      <p v-if="view.views.some((v) => v.reason === 'needs_independent_pair')">
        {{ tr("Add a second independent object on each side so one can be held out.") }}
      </p>
      <div class="pc-rows">
        <button
          type="button"
          v-for="{ index, n } in groups"
          :key="index"
          :aria-pressed="index === looking"
          :data-verdict="view.views[index].outcome"
          @click="inspect(index)"
        >
          <img :src="draft.examples[index].preview || draft.examples[index].dataUrl" alt="" />
          <div>
            <b
              >{{ tr("Group") }} {{ n }} ·
              {{ tr(draft.examples[index].role === "for" ? "For" : "Against") }}</b
            >
            <span>{{ tr(names[view.views[index].outcome]) }}</span>
            <small v-if="view.views[index].outcome !== 'consistent'">{{
              reasonText(view.views[index].reason)
            }}</small>
          </div>
        </button>
      </div>
      <Teleport v-if="shown" :to="comparisonHost || 'body'" :disabled="!wide || !comparisonHost">
        <section ref="inspection" class="pc-inspect" aria-live="polite">
          <div class="pc-title">
            <span><Icon name="compare" :size="16" />{{ tr(comparisonModes[selected]) }}</span
            ><small>{{ tr("Group") }} {{ shown.n }} · {{ tr("Held out") }}</small>
          </div>
          <div class="pc-focus">
            <div><img :src="shown.photos[1].url" :alt="tr('Held-out photo')" /></div>
            <div>
              <b :class="'pc-' + shown.r.outcome">{{ tr(names[shown.r.outcome]) }}</b>
              <p>
                {{ tr("Your label") }} · {{ tr(draft.examples[looking].role === "for" ? "For" : "Against") }}
              </p>
              <p>
                {{ tr("Prediction") }} ·
                {{ tr(!shown.r.predicted ? "Unsure" : shown.r.predicted === "for" ? "For" : "Against") }}
              </p>
              <small>{{ reasonText(shown.r.reason) }}</small>
            </div>
          </div>
          <PatternEvidence
            v-if="shown.evidence"
            :key="selected + '-' + looking"
            checking
            :entry="shown.evidence"
            :source="{ dataUrl: shown.photos[1].url }"
          />
          <div v-else-if="shown.photos[0].url || shown.photos[2].url" class="pc-evidence">
            <figure v-for="pair in [shown.photos[0], shown.photos[2]]" :key="pair.title">
              <img v-if="pair.url" :src="pair.url" :alt="tr(pair.title)" />
              <figcaption>{{ tr(pair.title) }}</figcaption>
            </figure>
          </div>
          <div class="pc-scoring" v-if="shown.r.positive != null && shown.r.opponent != null">
            <b>{{ tr("Similarity") }}</b>
            <span
              >{{ tr("For") }} <b>{{ shown.r.positive.toFixed(2) }}</b></span
            >
            <span
              >{{ tr("Against") }} <b>{{ shown.r.opponent.toFixed(2) }}</b></span
            >
          </div>
          <small>{{ tr("Every photo from this group was excluded when making this prediction.") }}</small>
        </section>
      </Teleport>
      <p>
        {{
          tr(
            "Use this comparison to choose what to investigate. Test on different objects before relying on the pattern.",
          )
        }}
      </p>
    </template>
  </section>
</template>
<style scoped>
.pc-card {
  display: grid;
  gap: 10px;
  min-width: 0;
  padding: 14px;
  border: 1px solid var(--border-subtle);
  border-radius: 15px;
  background: var(--bg-elev);
  color: var(--text-main);
  font-size: 13px;
  line-height: 1.45;
}
.pc-card p,
.pc-card small {
  font-size: 12px;
  color: var(--text-muted);
  margin: 0;
}
.pc-title,
.pc-title > span {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: space-between;
}
.pc-title > span {
  font-weight: 650;
  font-size: 14px;
}
.pc-title .btn {
  min-height: 34px;
}
.pc-ledger {
  display: grid;
  gap: 2px;
}
.pc-cols {
  display: grid;
  grid-template-columns: minmax(0, 1.65fr) repeat(3, minmax(0, 1fr));
  padding: 6px;
  align-items: center;
  text-align: center;
  border: 1px solid transparent;
}
.pc-caption {
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.25;
}
.pc-cols > :first-child {
  text-align: left;
  overflow-wrap: anywhere;
}
.pc-card button.pc-cols {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  font-weight: 500;
  min-height: 36px;
  background: var(--bg-root);
  color: var(--text-main);
  border-radius: 8px;
}
.pc-card button.pc-cols:hover {
  border-color: var(--border-subtle);
}
.pc-card button.pc-cols[aria-pressed="true"] {
  border-color: var(--cyan);
  background: color-mix(in srgb, var(--cyan) 6%, var(--bg-root));
}
.pc-cols .pos,
.pc-rows [data-verdict="consistent"] span {
  color: var(--cyan);
  font-weight: 650;
}
.pc-cols .neg,
.pc-rows [data-verdict="contradiction"] span {
  color: var(--danger, #d64838);
  font-weight: 650;
}
.pc-rows {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 185px), 1fr));
  gap: 6px;
}
.pc-rows button[aria-pressed="true"] {
  border-color: var(--cyan);
  background: color-mix(in srgb, var(--cyan) 6%, var(--bg-root));
}
.pc-rows button:hover {
  border-color: var(--cyan);
}
.pc-rows button {
  text-align: left;
  color: inherit;
  line-height: inherit;
  white-space: normal;
  background-color: var(--bg-root);
  cursor: pointer;
  width: 100%;
  display: flex;
  gap: 9px;
  align-items: center;
  padding: 7px;
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
}
.pc-rows img {
  width: 48px;
  height: 52px;
  object-fit: contain;
  border-radius: 5px;
  background: var(--bg-root);
}
.pc-rows div {
  display: grid;
  line-height: 1.35;
  font-size: 12px;
  gap: 2px;
}
.pc-inspect {
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 13px;
  padding: clamp(12px, 1.45cqw, 20px);
  border-radius: 16px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-root);
  font-size: 13px;
  line-height: 1.45;
  color: var(--text-main);
}
.pc-inspect small {
  font-size: 12px;
  color: var(--text-muted);
}
.pc-focus {
  display: grid;
  gap: 14px;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  align-items: center;
}
.pc-focus p {
  font-size: 12px;
  line-height: 1.4;
  margin: 5px 0;
}
.pc-focus b {
  font-size: 15px;
}
.pc-focus img,
.pc-evidence img {
  display: block;
  object-fit: contain;
  width: 100%;
  height: clamp(105px, 17cqw, 205px);
  border-radius: 9px;
  background: #11151b;
}
.pc-evidence {
  display: grid;
  gap: 8px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.pc-evidence figure {
  margin: 0;
  text-align: center;
  font-size: 12px;
  line-height: 2;
}
.pc-evidence img {
  height: clamp(80px, 11cqw, 136px);
}
.pc-scoring {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px;
  font-size: 12px;
}
.pc-scoring span {
  font-variant-numeric: tabular-nums;
}
.pc-scoring b:first-child {
  margin-right: auto;
}
.pc-consistent {
  color: var(--cyan);
}
.pc-contradiction {
  color: var(--danger, #d64838);
}
@container photos (max-width:470px) {
  .pc-inspect {
    padding: 9px;
    gap: 9px;
  }
  .pc-focus {
    gap: 10px;
  }
  .pc-scoring {
    gap: 10px;
  }
}
</style>
