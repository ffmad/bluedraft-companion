<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { tr } from "../i18n";
import { scanSize, type Scan, type GapReview, type ProjectedCheck } from "./shapeProjection";

const p = defineProps<{
  source: string;
  label: string;
  scan: Scan;
  check: ProjectedCheck;
  mirrored?: boolean;
  hideScore?: boolean;
  gaps: GapReview[];
}>();
const contour = ref<HTMLCanvasElement>(),
  delta = ref<HTMLCanvasElement>();
function plot() {
  const { size, classes } = p.check;
  const ctx = delta.value?.getContext("2d"),
    outline = contour.value?.getContext("2d");
  if (!ctx || !outline) return;
  const img = ctx.createImageData(size, size);
  const colours = [
    [0, 0, 0, 0],
    [255, 158, 87, 255],
    [76, 193, 251, 255],
    [222, 230, 228, 255],
  ];
  for (let i = 0; i < classes.length; i++) if (classes[i]) img.data.set(colours[classes[i]], i * 4);
  ctx.putImageData(img, 0, 0);
  // Outline the actual support used by Rust, including enclosed gaps.
  const mask = p.scan.mask,
    n = scanSize;
  outline.clearRect(0, 0, n, n);
  outline.fillStyle = "#1019216e";
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      if (!mask[y * n + x]) outline.fillRect(x, y, 1, 1);
    }
  outline.beginPath();
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      if (!mask[i]) continue;
      if (!x || !mask[i - 1]) {
        outline.moveTo(x, y);
        outline.lineTo(x, y + 1);
      }
      if (!y || !mask[i - n]) {
        outline.moveTo(x, y);
        outline.lineTo(x + 1, y);
      }
      if (x === n - 1 || !mask[i + 1]) {
        outline.moveTo(x + 1, y);
        outline.lineTo(x + 1, y + 1);
      }
      if (y === n - 1 || !mask[i + n]) {
        outline.moveTo(x, y + 1);
        outline.lineTo(x + 1, y + 1);
      }
    }
  outline.lineWidth = 1.1;
  outline.strokeStyle = "#80f9d1";
  outline.stroke();
}
onMounted(plot);
watch([() => p.check, () => p.scan], plot, { flush: "post" });
</script>
<template>
  <div class="sc-comparison">
    <div>
      <b>{{ label }}</b
      ><strong v-if="!hideScore && !check.clipped"
        >{{ (100 * check.agreement).toFixed(1) }}% {{ tr("overlap") }}</strong
      >
    </div>
    <div class="sc-images">
      <div :title="tr('Outline used by the solver')">
        <div
          class="sc-frame"
          :style="{
            aspectRatio: scan.size[0] + '/' + scan.size[1],
            width: 'min(100%, ' + (scan.size[0] / scan.size[1]) * 100 + 'cqh)',
          }"
        >
          <img :src="source" :alt="label" :class="{ mirrored }" />
          <span
            v-for="(g, i) in gaps.filter((g) => g.blocked >= 0.6)"
            :key="i"
            class="sc-mark"
            :style="{
              left: g.box[0] * 100 + '%',
              top: g.box[1] * 100 + '%',
              width: g.box[2] * 100 + '%',
              height: g.box[3] * 100 + '%',
            }"
          />
          <canvas ref="contour" :width="scanSize" :height="scanSize" :aria-label="tr('Subject outline')" />
        </div>
      </div>
      <canvas
        ref="delta"
        :width="check.size"
        :height="check.size"
        :aria-label="tr('Projected outline against the photo')"
      />
    </div>
    <span role="status" v-if="check.clipped">{{
      tr("This outline reaches the frame edge. Choose a wider photo to check depth.")
    }}</span>
  </div>
</template>
<style scoped>
.sc-comparison {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.sc-comparison > div:first-child {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 13px;
}
strong {
  font-size: 12px;
  font-weight: 550;
  font-variant-numeric: tabular-nums;
  color: #aff4de;
}
.sc-images {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 5px;
  min-width: 0;
}
.sc-images > div,
.sc-images > canvas {
  background-color: #0e171e;
  border-radius: 9px;
  height: clamp(102px, 18dvh, 180px);
  display: block;
  width: 100%;
  object-fit: contain;
  overflow: hidden;
}
.sc-images > div {
  display: grid;
  place-items: center;
  container-type: size;
}
.sc-frame {
  position: relative;
}
.sc-frame > * {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}
.sc-frame .sc-mark {
  outline: 1.8px solid #ffb458;
  border-radius: 15%;
  outline-offset: 3px;
  box-shadow: 0 0 0 5.5px #401a0380;
  z-index: 1;
}
.mirrored {
  transform: scaleX(-1);
}
span[role] {
  color: #ffd3a3;
  font-size: 13px;
}
</style>
