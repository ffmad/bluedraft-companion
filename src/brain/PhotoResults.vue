<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { tr } from "../i18n";
import "./photos.css";
import ShapeRelated from "./ShapeRelated.vue";
import PatternEvidence from "./PatternEvidence.vue";
import Icon from "../components/StudioIcon.vue";
import {
  angles,
  photoTypes,
  type Angle,
  type Photo,
  type Mode,
  localSource,
  metric,
  comparisonModes,
  reasonText,
  nextView,
  type Match,
  type Results,
  type Suggestion,
  type Role,
  type Pattern,
} from "./photos";
const props = defineProps<{
  result: Results;
  photos?: { current: Photo }[];
  compact?: boolean;
  canFocus?: boolean;
  active?: number;
  readonly?: boolean;
}>();
const emit = defineEmits<{
  more: [];
  focusSearch: [];
  shapeSearch: [cue: "outline" | "opening"];
  supply: [files: FileList, angle: Angle];
  feature: [mode?: Mode];
  view: [n: number];
  edit: [entry: Pattern, role?: Role];
}>();
function picture(m: Match) {
  const url = m.region ? m.url : m.views.find((v) => v.input === props.active)?.source.url || m.url;
  return props.result.thumbnails?.[url] || url;
}
function framed(m: Match) {
  const view = m.views.find((v) => v.input === props.active) ?? m.views.find((v) => v.source.url === m.url);
  return view?.framing;
}
function frameStyle(box?: number[]) {
  if (!box) return;
  return {
    left: box[0] * 100 + "%",
    top: box[1] * 100 + "%",
    width: box[2] * 100 + "%",
    height: box[3] * 100 + "%",
  };
}
const selected = ref(0);
const showWeak = ref(false);
const cue = ref(props.result.shapeMatch?.cue);
watch(
  () => props.result,
  () => {
    cue.value = props.result.shapeMatch?.cue;
  },
);
const shapeResult = computed(() => {
  const current = props.result.shapeMatch;
  if (current?.cue === cue.value && current?.input === props.active) return current;
  return props.result.shapePanels?.find((p) => p.input === props.active && p.cue === cue.value);
});
const inShape = computed(() => !!shapeResult.value);
const canShape = computed(() => {
  const p = props.photos?.[props.active ?? 0]?.current;
  return (
    props.canFocus &&
    props.result.compared > 0 &&
    !!p &&
    (!p.parent || !!p.libraryRef) &&
    !["detail", "context"].includes(p.view)
  );
});
function shape(key: "outline" | "opening") {
  if (
    props.result.shapePanels?.some((p) => p.cue === key && p.input === props.active) ||
    (props.result.shapeMatch?.cue === key && props.result.shapeMatch?.input === props.active)
  )
    cue.value = key;
  else emit("shapeSearch", key);
}
const reduced = ref(!!props.result.focus?.matches);
const ranking = computed(() =>
  reduced.value && props.result.focus?.matches
    ? {
        matches: props.result.focus.matches,
        tentative: props.result.focus.tentative,
        status: props.result.focus.status || "no_match",
      }
    : props.result,
);
const canTry = computed(
  () => props.canFocus && props.result.compared > 0 && !props.result.queries.some((q) => q.view === "detail"),
);
const visibleMatches = computed(() => !ranking.value.tentative || showWeak.value);
const adjusted = computed(() => props.result.focus?.inputs.filter((i) => i.state === "applied").length || 0);
const keptReason = computed(() => {
  const inputs = props.result.focus?.inputs || [];
  if (inputs.some((i) => i.state === "unavailable"))
    return tr("Background reduction is unavailable. Showing the original comparison.");
  if (inputs.every((i) => i.reason === "uniform_background"))
    return tr("The background is already even. The comparison stayed the same.");
  if (inputs.some((i) => i.reason === "ambiguous_multi_object"))
    return tr("Several subjects are visible. Use Focus to pick one.");
  if (inputs.some((i) => i.reason === "subject_fills_frame"))
    return tr("The subject already fills the frame. No extra crop was needed.");
  return tr("No clear subject to separate. Try a closer crop or another angle.");
});
function toggle(useFocus: boolean) {
  if (useFocus !== reduced.value) {
    showWeak.value = false;
    reduced.value = useFocus;
  }
}
watch(
  () => props.result,
  () => {
    selected.value = 0;
    reduced.value = !!props.result.focus?.matches;
    showWeak.value = false;
  },
);
const entry = computed(() => props.result.patterns[selected.value]);
watch(entry, (value) => emit("feature", value?.mode), { immediate: true });
function requestPhoto(e: Event, angle = entry.value?.requestedView) {
  const node = e.target as HTMLInputElement;
  if (node.files?.length && angle) emit("supply", node.files, angle);
  node.value = "";
}
const unique = computed(() => props.result.distinctViews);
const note = computed(() =>
  tr(
    (
      {
        possible_detail: "Possible detail match",
        close_details: "Several areas look similar",
        similar: "Closest visual references",
        no_match: "No close photo match",
        close_matches: "Several similar references",
        weak_match: "Loose resemblances",
        views_disagree: "Angles point to different references",
      } as Record<string, string>
    )[ranking.value.status] || "Photo comparison",
  ),
);
function state(p: Suggestion) {
  if (p.reviewed?.length) return "Reviewed before";
  return p.status === "suggestion"
    ? "Worth checking"
    : p.status === "counterexample"
      ? "Evidence against"
      : "Needs a check";
}
function describe(p: Suggestion) {
  const dim = p.contrast?.[0]?.dimension;
  if (dim === undefined) return tr("Visual appearance");
  if (p.mode === "span")
    return tr(
      ["Open area", "Clearance below", "Width of space", "Contact width", "Base width"][dim] || "Base",
    );
  if (p.mode === "cutout") return tr("Visible gap");
  if (p.mode === "opening")
    return tr(
      ["Gap area", "Gap size", "Gap position across", "Gap height", "Gap count", "Visible gap"][dim] || "Gap",
    );
  if (dim < 10 || dim >= 26) {
    const n = dim >= 26 ? dim - 26 : dim;
    return (
      tr(dim >= 26 ? "Inset from outer edge" : "Relative width") +
      " · " +
      n * 10 +
      "–" +
      (n + 1) * 10 +
      "% " +
      tr("from top")
    );
  }
  if (dim < 15) return tr("Relative height across the outline");
  if (dim <= 16) return tr(dim === 15 ? "Filled area" : "Aspect ratio");
  return tr("Profile change from top") + " · " + (dim - 16) * 10 + "%";
}
function value(item: Suggestion, k: Role) {
  return k === "for" ? item.positive : item.opponent;
}
function display(item: Suggestion, k: Role) {
  const id = k === "for" ? item.supportingExample : item.opposingExample;
  return item.examples.find((x) => x.id === id);
}
const sides = ["for", "against"] as const;
</script>
<template>
  <section class="pd-results" :class="{ condensed: compact }" :aria-label="tr('Photo comparison')">
    <div class="pd-header-row">
      <span class="pd-kicker"><Icon name="layers" :size="16" />{{ tr("Reference library") }}</span>
      <small
        >{{ result.stats.referenceCount }} {{ tr("photos") }} · {{ result.compared }} {{ tr("projects") }} ·
        {{ result.stats.totalMs }} ms {{ tr("analysis") }}</small
      >
    </div>
    <details
      v-if="result.checks?.length"
      class="pd-next"
      :open="compact || result.checks.some((c) => c.code === 'views_disagree')"
    >
      <summary>{{ tr("Before modeling") }} · {{ result.checks.length }}</summary>
      <div class="pd-next-step" v-for="(step, i) in result.checks" :key="i">
        <button
          v-if="!readonly && step.inputs.length && result.queries.length > 1"
          class="pd-link"
          @click="emit('view', step.inputs[0])"
        >
          {{ tr("View") }} {{ step.inputs[0] + 1 }}
        </button>
        <strong v-else-if="step.view">{{ tr(angles[step.view]) }}</strong>
        <p>{{ tr(step.answer) }}</p>
        <label
          class="pd-link"
          v-if="
            !readonly &&
            step.view &&
            !result.queries.some((q) => q.view === step.view) &&
            result.queries.length < 4
          "
        >
          {{ tr("Add photo") }} · {{ tr(angles[step.view]) }}
          <input type="file" :accept="photoTypes" @change="requestPhoto($event, step.view)" hidden />
        </label>
      </div>
    </details>
    <div v-if="canShape" class="pd-modes pd-look-for" role="group" :aria-label="tr('Match by')">
      <button type="button" :aria-pressed="!inShape" @click="cue = undefined">{{ tr("Appearance") }}</button>
      <button
        type="button"
        :aria-pressed="inShape && shapeResult?.cue === 'outline'"
        @click="shape('outline')"
      >
        {{ tr("Outline") }}
      </button>
      <button
        type="button"
        :aria-pressed="inShape && shapeResult?.cue === 'opening'"
        @click="shape('opening')"
      >
        {{ tr("Gaps") }}
      </button>
    </div>
    <p class="pd-hint" v-if="result.stats.staleAssignments">
      {{ tr("Changed reference assignments skipped") }} · {{ result.stats.staleAssignments }}
    </p>
    <p class="pd-hint" v-if="result.stats.requiredTerms?.length">
      {{ tr("Required terms") }} · <bdi>{{ result.stats.requiredTerms.join(" · ") }}</bdi>
    </p>
    <ShapeRelated
      v-if="inShape && canShape && shapeResult && photos"
      :study="shapeResult"
      :source="photos[shapeResult.input].current.dataUrl"
    />
    <template v-else>
      <div class="pd-background-mode" v-if="canTry">
        <div
          v-if="result.focus?.matches"
          class="pd-modes"
          role="group"
          :aria-label="tr('Compare backgrounds')"
        >
          <button type="button" :aria-pressed="!reduced" @click="toggle(false)">{{ tr("Original") }}</button>
          <button type="button" :aria-pressed="reduced" @click="toggle(true)">
            {{ tr("Less background") }}
          </button>
        </div>
        <button
          v-else-if="!result.focus"
          type="button"
          class="pd-link pd-compare-focus"
          @click="emit('focusSearch')"
        >
          <Icon name="sliders" :size="15" />{{ tr("Try less background") }}
        </button>
        <p v-if="result.focus" class="pd-hint" role="status">
          <template v-if="result.focus.matches"
            >{{ tr("Your photos") }} · {{ adjusted }} / {{ result.focus.inputs.length }}
            <template v-if="result.focus.gallery">
              · {{ tr("Library photos adjusted") }} · {{ result.focus.gallery.adjusted }} /
              {{ result.focus.gallery.checked }}</template
            >
            <br />
            <strong v-if="result.focus.changed">{{
              tr("A different reference came first. Check another angle.")
            }}</strong>
            <template v-else>{{
              tr("The brief and pattern checks use the original photos.")
            }}</template></template
          >
          <template v-else>{{ keptReason }}</template>
        </p>
      </div>
      <h3 v-if="!result.stats.referenceCount && !result.stats.pending">
        {{
          tr(
            result.stats.requiredTerms?.length
              ? "No other references match these terms"
              : "No other references here",
          )
        }}
      </h3>
      <h3 v-else>{{ ranking.tentative ? tr("No clear match") : note }}</h3>
      <div class="pd-doubt" v-if="ranking.tentative">
        <p class="pd-hint">
          {{ tr("The setting or colours may be similar. Focus on the object or compare a different angle.") }}
        </p>
        <button type="button" class="pd-link" :aria-expanded="showWeak" @click="showWeak = !showWeak">
          {{ tr(showWeak ? "Hide weak matches" : "Inspect weak matches") }} · {{ ranking.matches.length }}
        </button>
      </div>
      <div v-if="ranking.matches.length && visibleMatches" class="pd-match-grid">
        <a
          v-for="m in ranking.matches"
          :key="m.build"
          :href="localSource(m)"
          target="_blank"
          rel="noopener noreferrer"
          class="pd-match"
          :title="m.title + ' · ' + tr('Open in new tab')"
        >
          <span class="pd-region-photo" v-if="m.region || framed(m)?.box">
            <span
              ><img :src="picture(m)" :alt="m.title" decoding="async" />
              <span class="pd-region" :style="frameStyle(m.region?.box || framed(m)?.box)" />
            </span>
          </span>
          <img v-else :src="picture(m)" :alt="m.title" decoding="async" />
          <div>
            <strong>{{ m.title }}</strong
            ><Icon name="external-link" :size="14" />
          </div>
          <small v-if="m.region"
            >{{ tr("Detail") }} {{ metric(m.score) }} · {{ tr("Whole") }} {{ metric(m.region.whole) }}</small
          >
          <small v-else-if="framed(m)"
            >{{ tr("Whole") }} {{ metric(framed(m)!.whole) }} · {{ tr("Subject") }}
            {{ metric(framed(m)!.subjects) }}</small
          >
          <small v-else>{{ tr("Similarity") }} {{ metric(m.score) }}</small>
        </a>
      </div>
      <p v-if="!ranking.matches.length" class="pd-hint">
        {{
          tr(
            result.stats.referenceCount
              ? "No independent reference cleared the similarity threshold."
              : result.project
                ? "Only this project and its pins are searched. To compare, pin a related asset with photos."
                : "Add a different project with reference photos to this workspace.",
          )
        }}
      </p>
      <p v-if="result.stats.detailCompared" class="pd-hint">
        {{ tr("Searched inside") }} {{ result.stats.detailCompared }}
        {{ tr("shortlisted photos. Check the area in context. A crop can come from the same image.") }}
      </p>
      <p class="pd-hint" v-else-if="ranking.matches.length && visibleMatches">
        {{ tr("Similarity measures appearance. It cannot confirm identity or dimensions.") }}
      </p>
    </template>
    <p v-if="result.stats.sourceProjects" class="pd-hint">
      {{ tr("The source asset and its versions are excluded.") }}
    </p>
    <p v-if="result.copies.length" class="pd-hint">
      {{ tr("Same image excluded") }}
      <a v-for="m in result.copies" :key="m.build" :href="localSource(m)" rel="noopener" target="_blank">{{
        m.title
      }}</a>
    </p>
    <p v-if="result.duplicateViews" class="pd-hint">{{ tr("Duplicate angles counted once.") }}</p>
    <p v-if="result.possibleCopies?.length" class="pd-hint">
      {{ tr("Possible copies set aside") }}
      <a
        v-for="m in result.possibleCopies"
        :key="m.build"
        :href="localSource(m)"
        rel="noopener"
        target="_blank"
        >{{ m.title }}</a
      >
    </p>
    <p v-if="result.stats.pending" class="pd-hint pd-caution">
      {{ tr("Partial comparison") }} · {{ result.stats.pending }} {{ tr("references left to index.") }}
      <button v-if="!readonly" type="button" class="pd-link" @click="emit('more')">
        {{ tr("Continue indexing") }}
      </button>
    </p>
    <p v-if="result.stats.truncated || result.stats.skipped" class="pd-hint pd-caution">
      {{ result.stats.truncated ? tr("Library limit reached. Narrow the scope.") : "" }}
      {{ result.stats.skipped ? result.stats.skipped + " " + tr("unreadable photos skipped.") : "" }}
    </p>
    <section v-if="entry" class="pd-decisions">
      <div class="pd-header-row">
        <span class="pd-kicker"><Icon name="compare" :size="16" />{{ tr("Construction check") }}</span>
        <span class="pd-status" :class="entry.status">{{ tr(state(entry)) }}</span>
      </div>
      <div v-if="result.patterns.length > 1" class="pd-tabs">
        <button
          type="button"
          v-for="(p, i) in result.patterns"
          :key="p.id"
          :aria-pressed="selected === i"
          @click="selected = i"
        >
          {{ p.title }}
        </button>
      </div>
      <h3 v-else>{{ entry.title }}</h3>
      <p v-if="entry.status === 'suggestion'">{{ entry.advice }}</p>
      <div class="pd-pair" v-if="!entry.reviewed?.length">
        <figure v-for="side in sides" :key="side">
          <figcaption>
            <strong>{{ tr(side === "for" ? "For" : "Against") }}</strong>
            <span>{{ metric(value(entry, side)) }}</span>
          </figcaption>
          <img
            v-if="display(entry, side)"
            :src="display(entry, side)?.preview"
            :alt="tr(side === 'for' ? 'Supporting example' : 'Counterexample')"
          />
          <div v-else class="pd-missing">{{ tr("No comparable example") }}</div>
        </figure>
      </div>
      <div v-if="unique > 1" class="pd-angles">
        <button
          type="button"
          v-for="pair in entry.comparisons"
          :key="pair.input"
          @click="emit('view', pair.input)"
          :aria-pressed="active === pair.input"
          :disabled="!!readonly"
        >
          {{ pair.view === "unknown" ? tr("View") + " " + (pair.input + 1) : tr(angles[pair.view]) }} ·
          {{ pair.ignored ? tr("Not compared") : metric(pair.positive) + " / " + metric(pair.opponent) }}
        </button>
      </div>
      <PatternEvidence
        v-if="entry.explanation && photos?.[entry.explanation.input] && !compact"
        :entry="entry"
        :source="photos[entry.explanation.input].current"
      />
      <div class="pd-explanation">
        <small
          >{{ tr(comparisonModes[entry.mode])
          }}<template v-if="!entry.explanation && entry.mode !== 'appearance'">
            · {{ tr("Training contrast") }} · {{ describe(entry) }}</template
          ></small
        >
        <p>{{ reasonText(entry.reason) }}</p>
        <p v-if="entry.outside" class="pd-outside">
          <b
            >{{ tr("View") }} {{ entry.outside.input + 1 }} · {{ entry.outside.band * 10 }}–{{
              (entry.outside.band + 1) * 10
            }}% {{ tr("from top") }}</b
          >
          {{ tr("Relative width") }} {{ Math.round(entry.outside.value * 100) }}% · {{ tr("Saved range") }}
          {{ Math.round(entry.outside.lo * 100) }}–{{ Math.round(entry.outside.hi * 100) }}%
        </p>
        <template v-for="pair in entry.comparisons" :key="pair.input">
          <p v-if="pair.ignored">{{ tr("View") }} {{ pair.input + 1 }} · {{ reasonText(pair.ignored) }}</p>
        </template>
        <p v-if="entry.selected">
          {{ tr("Uses a reviewed outline. Check that gaps and joins follow the original photo.") }}
        </p>
        <p v-if="entry.mode === 'span'">
          {{ tr("Projected space cannot establish ground contact or weight support.") }}
        </p>
        <p v-if="entry.mode === 'opening' || entry.mode === 'cutout'">
          {{ tr("A shadow or printed mark can resemble a gap.") }}
        </p>
      </div>
      <div class="pd-check">
        <Icon name="eye" :size="19" />
        <div>
          <span class="pd-kicker" v-if="entry.requestedView"
            >{{ tr(entry.awaitingView ? "Needed view" : "Compared view") }} ·
            {{ tr(angles[entry.requestedView]) }}</span
          >
          <strong>{{ entry.check }}</strong>
          <label
            v-if="entry.awaitingView && entry.requestedView && !readonly && result.queries.length < 4"
            class="pd-pick btn"
          >
            <Icon name="image" :size="16" /> {{ tr("Add photo") }} · {{ tr(angles[entry.requestedView]) }}
            <input
              type="file"
              :accept="photoTypes"
              :aria-label="tr('Add photo') + ' · ' + tr(angles[entry.requestedView])"
              @change="requestPhoto"
            />
          </label>
        </div>
      </div>
      <div v-if="!readonly" class="pd-tools">
        <button type="button" class="btn" @click="emit('edit', entry, 'for')" v-if="!entry.reviewed?.length">
          <Icon name="plus" />{{ tr("For") }}
        </button>
        <button
          type="button"
          class="btn"
          @click="emit('edit', entry, 'against')"
          v-if="!entry.reviewed?.length"
        >
          <Icon name="plus" />{{ tr("Against") }}
        </button>
        <button type="button" class="btn" @click="emit('edit', entry)">
          <Icon name="edit" />{{ tr("Review pattern") }}
        </button>
      </div>
    </section>
    <p v-else-if="result.reviewed" class="pd-hint">
      {{ tr("No learned pattern has a close, comparable example here.") }}
    </p>
    <div v-if="result.skipped.length" class="pd-skipped">
      <div v-for="p in result.skipped" :key="p.id">
        <button v-if="!readonly" type="button" @click="emit('edit', p)">{{ p.title }}</button>
        <strong v-else>{{ p.title }}</strong>
        <small
          >{{ reasonText(p.reason) }}
          <strong v-if="p.reason === 'need_angle'">{{ tr(angles[p.checkView]) }}</strong></small
        >
        <label v-if="p.reason === 'need_angle' && !readonly && result.queries.length < 4" class="pd-pick btn">
          <Icon name="image" :size="16" />{{ tr("Add photo") }} · {{ tr(angles[p.checkView]) }}
          <input
            type="file"
            :accept="photoTypes"
            :aria-label="tr('Add photo') + ' · ' + tr(angles[p.checkView])"
            @change="requestPhoto($event, p.checkView)"
          />
        </label>
      </div>
    </div>
    <p
      v-if="!entry && result.stats.referenceCount && result.distinctViews < 4 && result.status !== 'similar'"
      class="pd-hint"
    >
      {{ nextView(result) }}
    </p>
  </section>
</template>
