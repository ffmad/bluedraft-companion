<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { tr } from "../i18n";
import type { Photo, Results } from "./photos";
import Icon from "../components/StudioIcon.vue";
import CurveTrace from "./CurveTrace.vue";
const props = defineProps<{ photos: { current: Photo }[]; result: Results; active: number }>();
const visible = ref(true);
const chosen = ref(0);
const paired = ref("");
const query = computed(() => props.result.queries[props.active]);
const edges = computed(() => query.value?.curves || []);
const edge = computed(() => edges.value[chosen.value]);
const options = computed(() => {
  if (props.result.duplicateViews) return [];
  return props.result.queries.flatMap((q, view) =>
    view === props.active
      ? []
      : (q.curves || []).map((c, i) => ({
          key: view + "-" + i,
          view,
          i,
          q,
          edge: c,
        })),
  );
});
const other = computed(() => options.value.find((r) => r.key === paired.value));
const expanded = ref(true);
watch(
  [() => props.active, () => props.result],
  () => {
    chosen.value = 0;
    paired.value = "";
    visible.value = true;
    expanded.value =
      !props.result.patterns.length && (!props.result.matches.length || !!props.result.tentative);
  },
  { immediate: true },
);
</script>
<template>
  <section class="pd-projection" v-if="edge && photos[active]">
    <div class="pd-header-row">
      <button type="button" class="pd-inspect-edge" :aria-expanded="expanded" @click="expanded = !expanded">
        <svg
          viewBox="0 0 24 24"
          width="19"
          height="19"
          stroke="currentColor"
          fill="none"
          stroke-width="1.6"
          aria-hidden="true"
        >
          <ellipse cx="12" cy="12" rx="10" ry="6" transform="rotate(-28 12 12)" />
          <path d="m2 17 20-10M8 4l8 16" stroke-width="1.2" stroke-dasharray="2.5 1.5" />
        </svg>
        {{ tr("Check the projection") }}
        <Icon :name="expanded ? 'chevron-down' : 'chevron-right'" :size="14" />
      </button>
      <button
        v-if="expanded"
        type="button"
        class="pd-link"
        :aria-pressed="visible"
        @click="visible = !visible"
      >
        <Icon name="eye" :size="14" />{{ tr(visible ? "Hide guides" : "Show guides") }}
      </button>
      <small v-else>{{ edges.length }} {{ tr(edges.length === 1 ? "curved edge" : "curved edges") }}</small>
    </div>
    <template v-if="expanded">
      <div v-if="edges.length > 1" class="pd-edge-choices">
        <button
          type="button"
          class="btn"
          v-for="(_, i) in edges"
          :key="i"
          :aria-pressed="i === chosen"
          @click="
            chosen = i;
            paired = '';
          "
        >
          {{ tr("Edge") }} {{ i + 1 }}
        </button>
      </div>
      <div class="pd-projection-grid">
        <CurveTrace
          :source="photos[active].current.dataUrl"
          :edge="edge"
          :query="query"
          :guides="visible"
          :index="active"
        />
        <CurveTrace
          v-if="other && photos[other.view]"
          :source="photos[other.view].current.dataUrl"
          :edge="other.edge"
          :query="other.q"
          :guides="visible"
          :index="other.view"
        />
        <div v-else class="pd-projection-values">
          <span class="pd-kicker">{{ tr("Short / long axis") }}</span>
          <div class="pd-edge-ratio">{{ Math.round(edge.ratio * 100) }}<small>%</small></div>
          <span class="pd-meter" aria-hidden="true"
            ><i /><i :style="{ width: 100 * edge.ratio + '%' }"
          /></span>
          <small
            >{{ tr("In this photo") }} · {{ Math.round(edge.coverage * 100) }}%
            {{ tr("of samples follow the edge") }}</small
          >
        </div>
      </div>
      <label class="pd-second-view" v-if="options.length">
        <span>{{ tr("Compare the same edge") }}</span>
        <select class="text-input" v-model="paired">
          <option value="">{{ tr("Choose a second view") }}</option>
          <option v-for="item in options" :key="item.key" :value="item.key">
            {{ tr("View") }} {{ item.view + 1 }} · {{ tr("Edge") }} {{ item.i + 1 }} ·
            {{ Math.round(item.edge.ratio * 100) }}%
          </option>
        </select>
      </label>
      <p class="pd-hint" v-if="other">
        {{
          tr(
            "Confirm both guides follow the same feature. A change in viewing angle can alter this ratio without changing the object.",
          )
        }}
      </p>
      <p v-else class="pd-hint">
        {{
          tr(
            edge.ratio > 0.94
              ? "This edge looks nearly round. Try a side view to distinguish a raised rim from a flat marking."
              : "A tilted circle can look oval. Check the edge face-on before using these proportions in a model.",
          )
        }}
      </p>
    </template>
  </section>
</template>
