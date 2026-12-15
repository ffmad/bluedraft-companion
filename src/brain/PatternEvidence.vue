<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { tr } from "../i18n";
import { type FeatureEffect, type Suggestion, type Photo } from "./photos";
import Icon from "../components/StudioIcon.vue";
const props = defineProps<{
  entry: Pick<Suggestion, "examples" | "supportingExample" | "opposingExample" | "explanation" | "mode">;
  source: Pick<Photo, "dataUrl">;
  checking?: boolean;
}>();
const index = ref(0);
watch(
  () => props.entry,
  () => (index.value = 0),
);
const factors = computed(() => props.entry.explanation!.factors);
const picked = computed(() => factors.value[index.value] || factors.value[0]);
function label(f: FeatureEffect) {
  const i = f.band ?? 0;
  if (f.kind === "width") return tr("Width") + " · " + i * 10 + "–" + (i + 1) * 10 + "% " + tr("from top");
  if (f.kind === "step") return tr("Change in width") + " · " + i * 10 + "% " + tr("from top");
  if (f.kind === "height")
    return tr("Height") + " · " + i * 10 + "–" + (i + 1) * 10 + "% " + tr("from each side");
  return tr(
    (
      {
        gap: "Visible gap",
        gap_area: "Gap area",
        gap_count: "Gap count",
        visible_gap: "Visible gap",
        gap_height: "Gap position from top",
        gap_offset: "Gap offset from centre",
        space: "Open area below",
        rise: "Clearance below",
        run: "Width of space",
        contact: "Width near the ground",
        base: "Base width",
        aspect: "Width / height",
        fill: "Filled area",
      } as Record<string, string>
    )[f.kind] || "Relative size",
  );
}
const cols = computed(() => {
  const item = props.entry;
  const ex = (id: string | null) => item.examples.find((e) => e.id === id)?.preview;
  return [
    { name: tr("For"), photo: ex(item.supportingExample), sample: picked.value.positive },
    {
      name: props.checking ? tr("Held out") : tr("View") + " " + (item.explanation!.input + 1),
      photo: props.source.dataUrl,
      sample: picked.value.input,
    },
    { name: tr("Against"), photo: ex(item.opposingExample), sample: picked.value.negative },
  ];
});
function format(value: number) {
  const kind = picked.value.kind;
  if (kind === "aspect") return value.toFixed(2);
  if (kind === "visible_gap") return tr(value ? "Visible" : "None visible");
  if (kind === "gap_count") return String(value);
  return (value * 100).toLocaleString(undefined, { maximumFractionDigits: 1 }) + "%";
}
const hint = computed(() => {
  const kind = picked.value.kind;
  if (kind === "visible_gap") return tr("Only presence in this view matters. Size and position are ignored.");
  if (kind === "gap_count") return tr("Only visible gaps in this projection count.");
  if (kind === "gap_offset") return tr("Offset runs from the middle to either side.");
  if (kind === "contact" || kind === "base")
    return tr("These spans are near the lower edge. They cannot confirm load or contact.");
  if (["gap", "gap_area", "fill", "space"].includes(kind))
    return tr("Area is relative to the enclosing rectangle in each photo.");
  if (kind === "height" || kind === "rise" || kind === "gap_height")
    return tr("Each height is relative to the projected object height.");
  if (kind === "aspect") return tr("Width divided by height in the image.");
  return tr("Widths are relative to the widest part of each outline.");
});
</script>
<template>
  <details class="pd-evidence" :open="checking">
    <summary>
      <Icon name="layers" :size="15" /><span>{{
        tr(checking ? "Feature comparison" : "What tipped the comparison?")
      }}</span
      ><Icon name="chevron-down" :size="15" />
    </summary>
    <div class="pe-options" v-if="factors.length > 1">
      <button
        v-for="(f, i) in factors"
        :key="i"
        type="button"
        class="btn"
        :aria-pressed="i === index"
        @click="index = i"
      >
        {{ label(f) }}
      </button>
    </div>
    <p v-else class="pe-feature">{{ label(picked) }}</p>
    <div class="pe-grid">
      <figure v-for="(col, i) in cols" :key="i">
        <figcaption>{{ col.name }}</figcaption>
        <div class="pe-img">
          <svg
            v-if="col.photo"
            role="img"
            :aria-label="col.name + ' · ' + label(picked)"
            :viewBox="'0 0 ' + col.sample.aspect + ' 1'"
          >
            <image :href="col.photo" :width="col.sample.aspect" :height="1" preserveAspectRatio="none" />
            <template v-if="col.sample.box">
              <rect
                v-for="thick in [true, false]"
                :key="Number(thick)"
                :x="col.sample.box[0] * col.sample.aspect"
                :y="col.sample.box[1]"
                :width="col.sample.box[2] * col.sample.aspect"
                :height="col.sample.box[3]"
                :fill="thick ? 'none' : '#71ffdd33'"
                :stroke="thick ? '#071b20' : '#72ffdd'"
                :stroke-width="thick ? 3.3 : 1.6"
                vector-effect="non-scaling-stroke"
              />
            </template>
          </svg>
        </div>
        <b>{{ format(col.sample.value) }}</b>
      </figure>
    </div>
    <p>
      {{
        tr(
          picked.toward === "neither"
            ? "This section lies outside the range of both groups."
            : picked.toward === "for"
              ? "This feature favours the supporting example."
              : "This feature favours the counterexample.",
        )
      }}
    </p>
    <small
      >{{ hint }}
      {{
        tr(
          entry.mode === "cutout"
            ? "Check the opening from another angle to rule out a mark or shadow."
            : "The full comparison uses several features. Check camera angles before changing the shape.",
        )
      }}</small
    >
  </details>
</template>
<style scoped>
.pd-evidence {
  padding: 12px;
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  display: block;
  min-width: 0;
}
.pd-evidence summary {
  display: flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
}
.pd-evidence summary span {
  flex: 1;
}
.pd-evidence summary::-webkit-details-marker {
  display: none;
}
.pd-evidence[open] summary svg:last-child {
  transform: rotate(180deg);
}
.pe-options {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 10px;
}
.photo-desk .pe-options .btn {
  white-space: normal;
  font-size: 12px;
}
.pe-options button[aria-pressed="true"] {
  color: var(--cyan);
  border-color: currentColor;
}
.pd-evidence .pe-feature {
  margin-top: 10px;
  font-weight: 600;
}
.pe-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  margin: 12px 0;
}
.pe-grid figure {
  margin: 0;
  text-align: center;
  font-size: 12px;
}
.pe-grid b {
  font: 600 14px var(--font-mono);
}
.pe-img {
  min-width: 0;
  display: flex;
  align-items: center;
  background: #0e1319;
  border-radius: 7px;
  overflow: hidden;
  margin: 6px 0;
}
.pe-img svg {
  display: block;
  width: 100%;
  height: clamp(75px, 11cqw, 145px);
}
</style>
