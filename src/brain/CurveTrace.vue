<script setup lang="ts">
import { computed } from "vue";
import type { Point, ProjectedEdge, Query } from "./photos";
import { tr } from "../i18n";
const props = defineProps<{
  edge: ProjectedEdge;
  source: string;
  query: Query;
  guides: boolean;
  index: number;
}>();
const frame = computed(() => {
  const [x, y, w, h] = props.edge.box,
    { width, height } = props.query;
  const pad = 0.11 * Math.min(w * width, h * height);
  return [x * width - pad, y * height - pad, w * width + 2 * pad, h * height + 2 * pad].join(" ");
});
function loc([x, y]: Point) {
  return [x * props.query.width, y * props.query.height].join(",");
}
function axis([dx, dy]: Point) {
  const [x, y] = props.edge.center;
  return [loc([x - dx, y - dy]), loc([x + dx, y + dy])].join(" ");
}
</script>
<template>
  <figure class="pd-curve-figure">
    <svg :viewBox="frame" role="img" :aria-label="tr('Curved edge in the source photo')">
      <image :href="source" :width="query.width" :height="query.height" preserveAspectRatio="none" />
      <g v-if="guides" fill="none" stroke-linecap="round">
        <template v-for="dark in [true, false]" :key="Number(dark)">
          <g
            :stroke="dark ? '#0b282d' : '#65ffe0'"
            :stroke-width="dark ? 3.8 : 1.9"
            :opacity="dark ? 0.8 : 1"
          >
            <polyline
              v-for="(line, k) in edge.strokes"
              :key="k"
              :points="line.map(loc).join(' ')"
              vector-effect="non-scaling-stroke"
            />
          </g>
          <g :stroke="dark ? '#11242b' : '#ffffff'" :stroke-width="dark ? 2.5 : 1.25" stroke-dasharray="5 5">
            <polyline :points="axis(edge.major)" vector-effect="non-scaling-stroke" />
            <polyline :points="axis(edge.minor)" vector-effect="non-scaling-stroke" />
          </g>
        </template>
      </g>
    </svg>
    <figcaption>
      {{ tr("View") }} {{ index + 1 }} <b>{{ Math.round(edge.ratio * 100) }}%</b>
    </figcaption>
  </figure>
</template>
