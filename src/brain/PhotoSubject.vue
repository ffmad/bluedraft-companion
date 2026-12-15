<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  outlineHint,
  angles,
  fromImage,
  type Mode,
  type Photo,
  type Query,
  type Scope,
  type Selection,
} from "./photos";
import OutlineReview from "./OutlineReview.vue";
import Icon from "../components/StudioIcon.vue";
import { tr } from "../i18n";
const props = defineProps<{
  context: Scope;
  photo: Photo;
  original: Photo;
  index: number;
  query?: Query;
  feature?: Mode;
  busy: boolean;
}>();
const emit = defineEmits<{ change: [photo: Photo]; remove: []; review: [inProgress: boolean] }>();
const image = ref<HTMLImageElement>();
const aspect = ref(1);
function loaded(e: Event) {
  const i = e.target as HTMLImageElement;
  aspect.value = i.naturalWidth / i.naturalHeight;
}
const focus = ref(false);
const reviewing = ref(false);
const draftOutline = ref<Selection>();
function reviewProjection(draft?: Selection) {
  draftOutline.value = draft;
  reviewing.value = true;
}
watch(reviewing, (v) => {
  if (!v) draftOutline.value = undefined;
});
defineExpose({ reviewProjection });
watch([reviewing, focus], ([a, b]) => emit("review", a || b));
function accept(selection?: Selection) {
  reviewing.value = false;
  emit("change", { ...props.photo, selection });
}
function focusBox(box?: [number, number, number, number]) {
  reviewing.value = false;
  const [x, y, w, h] = box || [0.2, 0.2, 0.6, 0.6];
  cursor.value = [clamp(x - w * 0.08), clamp(y - h * 0.08), clamp(x + w * 1.08), clamp(y + h * 1.08)];
  focus.value = true;
}
const hasCrop = computed(() => props.original.dataUrl !== props.photo.dataUrl);
const cursor = ref([0.12, 0.12, 0.88, 0.88]);
const drag = ref<number | null>(null);
const showRegion = ref(false);
const profileOpen = ref(false);
const band = ref(4);
const shape = computed(() => (props.query?.outline.usable ? props.query.outline : null));
const bandName = computed(
  () => String(band.value * 10) + "–" + (band.value + 1) * 10 + "% " + tr("from the top"),
);
const widthLabel = computed(() => Math.round((shape.value?.rows[band.value] || 0) * 100) + "%");
const spanLine = computed(() => shape.value?.spans?.[band.value]);
function ring(span: [number, number, number]) {
  const { width: w, height: h } = props.query!;
  const [a, b, c] = span,
    t = h * 0.012;
  return (
    "M" +
    w * a +
    "," +
    h * c +
    " H" +
    w * b +
    " M" +
    w * a +
    "," +
    (h * c - t) +
    "v" +
    2 * t +
    " M" +
    w * b +
    "," +
    (h * c - t) +
    "v" +
    2 * t
  );
}
const region = computed(() => {
  const b = props.query?.bands;
  if (
    !b?.box ||
    !b.repeats ||
    ![
      "present_repeating_bands",
      "ambiguous_chromatic_pattern",
      "ambiguous_flat_ink_or_shadow",
      "ambiguous_fragmented_or_text",
    ].includes(b.status)
  )
    return;
  const [x, y, w, h] = b.box;
  const label = (
    {
      present_repeating_bands: "Repeated shading",
      ambiguous_chromatic_pattern: "Colour bands",
      ambiguous_flat_ink_or_shadow: "Possible print or shadow",
      ambiguous_fragmented_or_text: "Possible lettering or grid",
    } as Record<string, string>
  )[b.status];
  const note =
    b.status === "present_repeating_bands"
      ? "Check this area belongs to the subject. Move the light to tell grooves from flat markings."
      : "This could be a surface marking or part of the background. Check a closer view.";
  return {
    x,
    y,
    w,
    h,
    label,
    note,
    clear: b.status === "present_repeating_bands",
    repeats: b.repeats,
    style: { left: x * 100 + "%", top: y * 100 + "%", width: w * 100 + "%", height: h * 100 + "%" },
  };
});
watch(region, (r) => (showRegion.value = !!r?.clear), { immediate: true });
function inspectRegion() {
  const r = region.value;
  if (!r || hasCrop.value) return;
  cursor.value = [
    clamp(r.x - r.w * 0.25),
    clamp(r.y - r.h * 0.25),
    clamp(r.x + 1.25 * r.w),
    clamp(r.y + 1.25 * r.h),
  ];
  focus.value = true;
}
const box = computed(() => {
  const [x, y, u, v] = cursor.value;
  return [Math.min(x, u), Math.min(y, v), Math.abs(x - u), Math.abs(y - v)];
});
const style = computed(() => ({
  left: box.value[0] * 100 + "%",
  top: box.value[1] * 100 + "%",
  width: box.value[2] * 100 + "%",
  height: box.value[3] * 100 + "%",
}));
const clamp = (n: number) => Math.max(0, Math.min(1, n));
function dot(e: PointerEvent) {
  const r = image.value!.getBoundingClientRect();
  return [clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height)];
}
function begin(e: PointerEvent) {
  if (!focus.value || e.button !== 0 || !image.value || drag.value !== null) return;
  image.value.setPointerCapture(e.pointerId);
  cursor.value = [...dot(e), ...dot(e)];
  drag.value = e.pointerId;
}
function move(e: PointerEvent) {
  if (e.pointerId !== drag.value) return;
  cursor.value.splice(2, 2, ...dot(e));
}

function nudge(e: KeyboardEvent) {
  if (!focus.value || !e.key.startsWith("Arrow")) return;
  e.preventDefault();
  e.stopPropagation();
  const i = e.key === "ArrowUp" || e.key === "ArrowDown" ? 1 : 0;
  const delta = e.key === "ArrowUp" || e.key === "ArrowLeft" ? -0.025 : 0.025;
  const a = box.value[i],
    b = a + box.value[i + 2];
  const origin = e.shiftKey ? a : Math.max(0, Math.min(1 - (b - a), a + delta));
  cursor.value = [box.value[0], box.value[1], box.value[0] + box.value[2], box.value[1] + box.value[3]];
  cursor.value[i] = origin;
  cursor.value[i + 2] = e.shiftKey ? clamp(Math.max(a + 0.05, b + delta)) : origin + b - a;
}
function apply() {
  if (!image.value || !image.value.complete || !image.value.naturalWidth) return;
  const dataUrl = fromImage(image.value, box.value);
  focus.value = false;
  emit("change", {
    ...props.photo,
    dataUrl,
    libraryRef: undefined,
    sourceHash: undefined,
    selection: undefined,
    parent: props.query?.provenance,
    view: "detail",
  });
}
function reset() {
  profileOpen.value = false;
  band.value = 4;
  reviewing.value = false;
  drag.value = null;
  focus.value = false;
  cursor.value = [0.12, 0.12, 0.88, 0.88];
}
watch([() => props.index, () => props.photo.dataUrl], reset);
</script>
<template>
  <OutlineReview
    v-if="reviewing"
    :photo="photo"
    :seed="draftOutline"
    :context="context"
    :aspect="aspect"
    @cancel="reviewing = false"
    @crop="focusBox"
    @apply="accept"
  />
  <template v-else>
    <div class="pd-image-field" :class="{ focusing: focus }">
      <div class="pd-main-image">
        <div class="pd-img-bound" :style="{ '--ratio': aspect }">
          <img
            @load="loaded"
            ref="image"
            :src="focus ? original.dataUrl : photo.dataUrl"
            :alt="photo.name"
            draggable="false"
            :tabindex="focus ? 0 : undefined"
            @keydown="nudge"
            @keydown.esc.stop="reset"
            @pointerdown="begin"
            @pointermove="move"
            @pointerup="drag = null"
            @lostpointercapture="drag = null"
          />
          <div v-if="focus" class="pd-crop-box" :style="style" />
          <svg
            v-else-if="query?.trace?.box && !query.outline.usable"
            viewBox="0 0 1 1"
            preserveAspectRatio="none"
            class="pd-boundary pd-proposal"
            aria-hidden="true"
          >
            <rect
              :x="query.trace.box[0]"
              :y="query.trace.box[1]"
              :width="query.trace.box[2]"
              :height="query.trace.box[3]"
              vector-effect="non-scaling-stroke"
              stroke-dasharray="6 5"
            />
            <rect
              v-for="(b, i) in query.trace.boxes"
              :key="i"
              :x="b[0]"
              :y="b[1]"
              :width="b[2]"
              :height="b[3]"
              vector-effect="non-scaling-stroke"
            />
          </svg>
          <svg
            v-else-if="query?.outline.usable"
            :viewBox="'0 0 ' + query.width + ' ' + query.height"
            preserveAspectRatio="none"
            class="pd-boundary"
            aria-hidden="true"
          >
            <rect
              v-if="feature === 'span' && query.outline.support?.box"
              class="pd-clearance"
              :x="query.outline.support.box[0] * query.width"
              :y="query.outline.support.box[1] * query.height"
              :width="query.outline.support.box[2] * query.width"
              :height="query.outline.support.box[3] * query.height"
              vector-effect="non-scaling-stroke"
            />
            <rect
              v-else-if="feature !== 'span' && query.outline.gap?.box"
              class="pd-gap"
              :x="query.outline.gap.box[0] * query.width"
              :y="query.outline.gap.box[1] * query.height"
              :width="query.outline.gap.box[2] * query.width"
              :height="query.outline.gap.box[3] * query.height"
              vector-effect="non-scaling-stroke"
            />
            <g
              :transform="
                'translate(' +
                query.outline.box[0] * query.width +
                ' ' +
                query.outline.box[1] * query.height +
                ')'
              "
            >
              <g
                :transform="
                  'scale(' +
                  query.outline.box[2] * query.width +
                  ' ' +
                  query.outline.box[3] * query.height +
                  ')'
                "
              >
                <path
                  d="M0 .08 V0 H.08 M.92 0 H1 V.08 M1 .92 V1 H.92 M.08 1 H0 V.92"
                  vector-effect="non-scaling-stroke"
                />
              </g>
            </g>
            <g v-if="profileOpen && query.outline.spans" class="pd-scan">
              <template v-for="(line, i) in query.outline.spans" :key="i">
                <path
                  v-if="line && i !== band"
                  :d="ring(line)"
                  stroke-dasharray="3 4"
                  vector-effect="non-scaling-stroke"
                />
              </template>
              <template v-if="spanLine">
                <path :d="ring(spanLine)" class="shadow-line" vector-effect="non-scaling-stroke" />
                <path :d="ring(spanLine)" class="active-line" vector-effect="non-scaling-stroke" />
              </template>
            </g>
          </svg>
          <div
            v-if="region && showRegion && !profileOpen && !focus"
            class="pd-band-box"
            :style="region.style"
            aria-hidden="true"
          />
        </div>
      </div>
      <div v-if="busy && !focus" class="pd-scanner" aria-hidden="true"></div>
    </div>
    <div v-if="focus" class="pd-tools">
      <span class="pd-hint">{{
        tr("Drag a box around a detail. Use arrows to move and Shift + arrows to resize.")
      }}</span>
      <button type="button" class="btn" @click="reset">{{ tr("Cancel") }}</button>
      <button type="button" class="btn primary" @click="apply" :disabled="Math.min(box[2], box[3]) < 0.04">
        {{ tr("Compare detail") }}
      </button>
    </div>
    <div v-else class="pd-tools">
      <select
        class="text-input"
        :value="photo.view"
        :aria-label="tr('Camera angle')"
        @change="
          emit('change', { ...photo, view: ($event.target as HTMLSelectElement).value as Photo['view'] })
        "
      >
        <option v-for="(label, angle) in angles" :key="angle" :value="angle">{{ tr(label) }}</option>
      </select>
      <button type="button" v-if="hasCrop" class="btn" @click="emit('change', { ...original })">
        <Icon name="undo" />{{ tr("Full photo") }}
      </button>
      <button type="button" v-else class="btn" :disabled="busy" @click="focus = true">
        <Icon name="focus" />{{ tr("Focus") }}
      </button>
      <button
        type="button"
        class="icon-action"
        @click="emit('remove')"
        :title="tr('Remove photo')"
        :aria-label="tr('Remove photo')"
      >
        <Icon name="trash" />
      </button>
    </div>
    <p class="pd-hint" v-if="!focus && hasCrop">
      {{
        tr(
          photo.parent
            ? "Comparing this crop. The full photo is excluded as independent evidence."
            : "The source photo could not be checked. Verify that suggestions are independent.",
        )
      }}
    </p>
    <div v-if="!focus && !hasCrop" class="pd-header-row pd-review-row">
      <button type="button" class="pd-link" :disabled="busy" @click="reviewing = true">
        <Icon name="brush" :size="15" />{{ tr(photo.selection ? "Edit reviewed outline" : "Find outline") }}
      </button>
      <button type="button" class="pd-link" v-if="photo.selection" @click="accept()">
        {{ tr("Use original outline") }}
      </button>
      <small class="pd-guess" v-else-if="query?.trace">
        <span v-if="query.trace.box">{{ tr("Preview") }} · </span>{{ outlineHint(query.trace) }}
      </small>
      <small v-else-if="query && !query.outline.usable">{{ tr("Busy background or unclear edges") }}</small>
    </div>
    <section class="pd-shape" v-if="shape?.spans && !focus && !hasCrop">
      <button
        type="button"
        class="pd-shape-toggle"
        :aria-expanded="profileOpen"
        @click="profileOpen = !profileOpen"
      >
        <svg width="42" height="32" viewBox="0 0 42 32" aria-hidden="true">
          <template v-for="(s, i) in shape.spans" :key="i">
            <path
              v-if="s"
              :d="'M' + (1 + 40 * s[0]) + ',' + (2 + 3 * i) + ' H' + (1 + 40 * s[1])"
              :class="{ current: i === band && profileOpen }"
            />
          </template>
        </svg>
        <span
          >{{ tr("Inspect widths") }}
          <small>{{ tr(shape.touchesEdge ? "Cropped edge" : "Projected outline") }}</small></span
        >
        <Icon :name="profileOpen ? 'chevron-down' : 'chevron-right'" :size="16" />
      </button>
      <div v-if="profileOpen" class="pd-profile-control">
        <div class="pd-header-row">
          <small>{{ bandName }}</small>
          <strong>{{ spanLine ? widthLabel + " " + tr("of maximum width") : tr("No clear outline") }}</strong>
        </div>
        <input
          type="range"
          min="0"
          max="9"
          step="1"
          :aria-label="tr('Height along outline')"
          :aria-valuetext="bandName + ' · ' + widthLabel"
          v-model.number="band"
        />
        <p class="pd-hint">
          {{
            tr(
              "Each line spans the visible outer edges. Rotate the object to check foreshortening before changing its proportions.",
            )
          }}
        </p>
      </div>
    </section>
    <section class="pd-signal" v-if="region && !focus && !profileOpen">
      <div class="pd-header-row">
        <button type="button" class="pd-spot" :aria-pressed="showRegion" @click="showRegion = !showRegion">
          <Icon name="eye" :size="16" />{{ tr(region.label) }}
          <small v-if="region.clear">≈ {{ region.repeats }} {{ tr("bands") }}</small>
        </button>
        <button type="button" class="pd-link" v-if="!hasCrop" @click="inspectRegion">
          {{ tr("Focus here") }}
        </button>
      </div>
      <p v-if="showRegion" class="pd-hint">{{ tr(region.note) }}</p>
    </section>
  </template>
</template>
