<script setup lang="ts">
import { computed, ref, watch } from "vue";
import Icon from "../components/StudioIcon.vue";
import { tr } from "../i18n";
import { localSource, type ShapeMatch, type CueObservation } from "./photos";
const props = defineProps<{ study: ShapeMatch; source: string }>();
const active = ref(0);
watch(
  () => props.study,
  () => {
    active.value = 0;
  },
);
const entry = computed(() => props.study.matches[active.value]);
const gap = computed(() => props.study.cue === "opening");
const reason = computed(() => {
  switch (props.study.reason) {
    case "detail":
      return tr("Choose an uncropped photo before comparing shapes.");
    case "unclear":
      return tr("Use Find outline and check which parts belong to your subject.");
    case "unstable":
      return tr("The gap changes with the outline. Check the selection or use a clearer view.");
    case "no_gap":
      return tr("No enclosed gap in this outline. Check for a filled opening or try another angle.");
    case "too_small":
      return tr("The gap covers too few pixels. Move closer while keeping the object in frame.");
    case "unverified":
      return tr(
        "The interior patch looks different from the background. Check the opening or try another backdrop.",
      );
    default:
      return props.study.usable
        ? tr("No close shapes. Try a different angle or add examples to this project.")
        : gap.value
          ? tr("No other clear openings in the available photos.")
          : tr("No other stable outlines in the available photos.");
  }
});
const paired = computed(() =>
  entry.value && props.study.observation
    ? [
        { name: tr("Your photo"), url: props.source, geometry: props.study.observation },
        { name: entry.value.title, url: entry.value.url, geometry: entry.value.observation },
      ]
    : [],
);
function focusBox(g: CueObservation) {
  const [x, y, w, h] = g.gap?.box || g.box;
  return { left: x * 100 + "%", top: y * 100 + "%", width: w * 100 + "%", height: h * 100 + "%" };
}
function format(n: number) {
  return Number((100 * n).toFixed(1)) + "%";
}
function area(g: CueObservation) {
  return g.gap
    ? format(g.gap.area) + " · " + g.gap.count + " " + tr(g.gap.count === 1 ? "gap" : "gaps")
    : g.aspect?.toFixed(2) + " " + tr("width / height");
}
</script>
<template>
  <section class="pd-shape-results" aria-live="polite">
    <div class="pd-header-row">
      <h3>{{ tr(gap ? "Visible openings" : "Outline comparison") }}</h3>
      <small
        >{{ tr("View") }} {{ study.input + 1
        }}<template v-if="!study.reason">
          · {{ study.usable }} / {{ study.seen }} {{ tr("projects comparable") }}</template
        ></small
      >
    </div>
    <p v-if="!entry" class="pd-hint">{{ reason }}</p>
    <template v-else>
      <div class="shape-pair">
        <figure v-for="(p, i) in paired" :key="i">
          <figcaption>
            <bdi>{{ p.name }}</bdi
            ><small>{{
              tr(p.geometry.reviewed ? (i ? "Saved selection" : "Your selection") : "Detected")
            }}</small>
          </figcaption>
          <div class="shape-photo">
            <span
              ><img :src="p.url" :alt="p.name" decoding="async" /><i :style="focusBox(p.geometry)"></i
            ></span>
          </div>
          <strong>{{ area(p.geometry) }}</strong>
          <small v-if="gap">{{ tr("Centre from top") }} · {{ format(p.geometry.gap!.fromTop) }}</small>
          <small v-else>{{ tr("Filled area") }} · {{ format(p.geometry.fill!) }}</small>
        </figure>
      </div>
      <div v-if="!gap" class="profile-chart">
        <svg
          role="img"
          :aria-label="tr('Width of each horizontal band, from top to bottom')"
          viewBox="0 0 168 90"
          width="168"
          height="90"
        >
          <path stroke="currentColor" opacity=".2" d="M1 0v90 M84 0v90 M167 0v90" />
          <g v-for="(p, index) of paired" :key="index">
            <rect
              v-for="(w, row) of p.geometry.rows"
              :key="row"
              :fill="index ? 'var(--amber)' : 'var(--cyan)'"
              :x="84 - 82 * w"
              :y="row * 9 + index * 3.5 + 1"
              :width="164 * w"
              height="2.75"
              rx="1.35"
            />
          </g>
        </svg>
        <p class="pd-hint">
          {{ tr("Relative widths in ten bands, top to bottom. The centres are aligned.") }}
        </p>
      </div>
      <p class="pd-hint" v-else>
        {{
          tr(
            "The boxes show the largest gap. Percentages use the subject’s bounding rectangle. Check for paint, shadows or reflections before inferring a hole.",
          )
        }}
      </p>
      <p class="pd-hint pd-caution" v-if="paired.some((p) => p.geometry.touchesEdge)">
        {{ tr("An outline touches the frame. Check for missing edges.") }}
      </p>
      <div class="shape-options" role="group" :aria-label="tr('Select a comparison')">
        <button
          v-for="(m, i) in study.matches"
          type="button"
          :key="m.url"
          :aria-pressed="active === i"
          @click="active = i"
          :aria-label="m.title"
          :title="m.title"
        >
          <img :src="m.url" alt="" decoding="async" /><span>{{ m.score.toFixed(2) }}</span>
        </button>
      </div>
      <div class="pd-header-row">
        <small>{{ tr("Shape similarity only") }}</small>
        <a class="pd-link" :href="localSource(entry)" target="_blank" rel="noopener noreferrer"
          >{{ tr("Open project") }} <Icon name="external-link" :size="14"
        /></a>
      </div>
    </template>
  </section>
</template>
<style scoped>
.pd-shape-results {
  min-width: 0;
  margin: 10px 0 15px;
}
.shape-pair {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 10px;
  margin: 8px 0;
}
figure {
  --tone: var(--cyan);
  --border-tone: #61ddcf;
  min-width: 0;
  margin: 0;
}
figure + figure {
  --tone: var(--amber);
  --border-tone: #f0ad70;
}
figcaption {
  display: flex;
  flex-direction: column;
}
figcaption bdi {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-weight: 600;
  font-size: 13px;
}
.shape-photo {
  height: clamp(120px, 18cqw, 210px);
  display: flex;
  justify-content: center;
  align-items: center;
  overflow: hidden;
  margin: 6px 0;
  background: var(--bg-root);
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
}
.shape-photo span {
  display: block;
  position: relative;
  max-width: 100%;
}
.shape-photo img {
  display: block;
  max-width: 100%;
  max-height: calc(clamp(120px, 18cqw, 210px) - 2px);
  width: auto;
  height: auto;
}
.shape-photo i {
  position: absolute;
  border: 2px solid var(--border-tone);
  box-shadow:
    0 0 0 1px #12161d96,
    inset 0 0 0 1px #12161d77;
}
figure strong {
  font-size: 13px;
  color: var(--tone);
}
figure small {
  display: block;
  font-size: 11px;
  line-height: 1.5;
}
.profile-chart {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 10px 0;
}
.profile-chart svg {
  width: 48%;
  flex-shrink: 0;
  height: auto;
}
.shape-options {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
  margin: 12px 0 8px;
}
.shape-options button {
  background: var(--bg-root);
  border: 1px solid var(--border-subtle);
  color: var(--text-main);
  position: relative;
  border-radius: 7px;
  cursor: pointer;
  overflow: hidden;
  min-width: 0;
  flex: 1;
  padding: 4px 2px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.shape-options button:hover {
  border-color: #f0ad70;
}
.shape-options button[aria-pressed="true"] {
  box-shadow: inset 0 0 0 1px #f0ad70;
  border-color: #f0ad70;
}
.shape-options img {
  height: 46px;
  display: block;
  width: 100%;
  object-fit: contain;
  margin-bottom: 4px;
}
</style>
