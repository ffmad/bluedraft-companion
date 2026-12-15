<script setup lang="ts">
import { computed, ref, watch, onMounted } from "vue";
import type { Field } from "./field.ts";
import type { Stats } from "./viewport.ts";
import type { Environment } from "./document.ts";
const props = defineProps<{ field: Field; stats: Stats; doc: Environment }>();
const emit = defineEmits<{ move: [x: number, z: number]; plan: [] }>();
const canvas = ref<HTMLCanvasElement>(),
  expanded = ref(false);
function paint() {
  const f = props.field,
    c = canvas.value;
  if (!c || !f) return;
  const n = f.n,
    ctx = c.getContext("2d")!;
  c.width = c.height = n;
  const map = ctx.createImageData(n, n),
    water = props.doc.stage.climate.water;
  for (let i = 0; i < n * n; i++) {
    const k = i * 12,
      g = f.grid;
    const dx = i % n === n - 1 ? g[k] : g[k + 12],
      dz = g[k + n * 12] ?? g[k];
    const slope = (dx + dz - 2 * g[k]) / f.pitch;
    const contour =
      Math.floor(dx / 5) !== Math.floor(g[k] / 5) || Math.floor(dz / 5) !== Math.floor(g[k] / 5) ? 13 : 0;
    const t = Math.min(95, Math.max(7, 42 + Math.atan(slope) * 21 + contour));
    if (water != null && g[k] < water) {
      const depth = Math.min(57, (water - g[k]) * 9);
      map.data.set([12, 103 - depth, 146 - depth, 255], i * 4);
      continue;
    }
    map.data[i * 4] = t * 0.81;
    map.data[i * 4 + 1] = t + 0.13 * t;
    map.data[i * 4 + 2] = t * 1.17;
    map.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(map, 0, 0);
  const pos = (x: number) => (x / f.span + 0.5) * n;
  for (let k = 0; k < f.routes.length; k++) {
    const line = f.routes[k].line;
    ctx.strokeStyle = props.doc.paths[k]?.kind === "stream" ? "#7dcdf3" : "#f4e1af";
    ctx.lineWidth = Math.max(1, n * 0.009);
    ctx.beginPath();
    for (let i = 0; i < line.length; i += 7) ctx.lineTo(pos(line[i]), pos(line[i + 2]));
    ctx.stroke();
  }
  for (const v of props.doc.stage.corridors) {
    ctx.save();
    ctx.translate(pos(v.at[0]), pos(v.at[2]));
    ctx.rotate((-v.yaw * Math.PI) / 180);
    ctx.fillStyle = "#8ad0ce";
    ctx.fillRect(-n * 0.008, 0, n * 0.016, (-v.depth * n) / f.span);
    ctx.restore();
  }
  ctx.fillStyle = "#fff";
  for (const a of props.doc.stage.objects)
    if (!a.ride) {
      ctx.beginPath();
      ctx.arc(pos(a.at[0]), pos(a.at[2]), n * 0.019, 0, Math.PI * 2);
      ctx.fill();
    }
}
const pos = (x: number) => Math.min(98, Math.max(2, (x / props.field.span + 0.5) * 100)) + "%";
const eye = computed(() => ({
  left: pos(props.stats.camera[0]),
  top: pos(props.stats.camera[2]),
  transform: "translate(-50%,-50%) rotate(" + props.stats.angle + "rad)",
}));
function move(e: MouseEvent) {
  if (!e.detail) {
    emit("plan");
    return;
  }
  const r = canvas.value!.getBoundingClientRect();
  emit(
    "move",
    ((e.clientX - r.left) / r.width - 0.5) * props.field.span,
    ((e.clientY - r.top) / r.height - 0.5) * props.field.span,
  );
}
watch(
  () => [
    props.field,
    props.doc.stage.climate.water,
    JSON.stringify(props.doc.stage.corridors),
    props.doc.stage.objects.map((o) => o.at.join()).join("|"),
  ],
  paint,
);
const instruction = computed(() =>
  props.stats.mode === "drive"
    ? "Seek along the route"
    : props.stats.mode === "walk"
      ? "Walk from this point"
      : "Focus on location",
);
onMounted(paint);
</script>
<template>
  <div class="site-map" :class="{ expanded }">
    <button
      class="map-top"
      @click="expanded = !expanded"
      :aria-expanded="expanded"
      :title="expanded ? 'Shrink map' : 'Enlarge map'"
    >
      <b>N ↑</b><span v-if="expanded">{{ instruction }}</span
      ><span>{{ field.span }} m</span>
    </button>
    <button class="map-frame" @click="move" aria-label="Go to location on map" :title="instruction">
      <canvas ref="canvas"></canvas>
      <span
        v-if="stats.vehicle"
        class="vehicle"
        :style="{ left: pos(stats.vehicle[0]), top: pos(stats.vehicle[2]) }"
      ></span>
      <svg :style="eye" width="16" height="20" viewBox="0 0 16 20">
        <path d="M8 1 15 18 8 15 1 18Z" stroke="#102034" stroke-width="1.5" fill="#7dfce8" />
      </svg>
    </button>
  </div>
</template>
<style scoped>
.site-map {
  --diameter: 128px;
  position: absolute;
  bottom: 92px;
  right: 21px;
  width: var(--diameter);
  border-radius: 14px;
  overflow: hidden;
  background: #0b151af0;
  box-shadow: 0 6px 24px #0003;
  border: 1px solid #fff3;
}
.site-map.expanded {
  --diameter: min(300px, 41vw, 43vh);
}
.site-editor .site-map .map-top,
.site-editor .site-map .map-frame {
  display: flex;
  position: relative;
  justify-content: space-between;
  align-items: center;
  width: 100%;
  height: 23px;
  border-radius: 0;
  min-height: 0;
  padding: 0 9px;
  font-size: 10px;
  background: #172328ed;
  box-shadow: none;
}
.map-top b {
  color: #9ef0df;
}
.map-top span {
  opacity: 0.75;
}
.site-editor .site-map .map-frame {
  height: auto;
  cursor: crosshair;
  padding: 0;
}
canvas {
  width: 100%;
  aspect-ratio: 1;
}
svg,
.vehicle {
  position: absolute;
  pointer-events: none;
}
.vehicle {
  background: #f7b35d;
  width: 8px;
  height: 8px;
  border-radius: 3px;
  transform: translate(-50%, -50%);
  border: 1px solid #503817;
}
@media (max-width: 820px), (max-height: 590px) {
  .site-map {
    --diameter: min(43vw, 35vh);
    right: 58px;
    bottom: 88px;
    z-index: 4;
  }
  .site-map.expanded {
    --diameter: min(62vw, 52vh);
  }
  .site-map .map-top span:nth-child(2):not(:last-child) {
    display: none;
  }
}
@media (max-width: 610px) and (orientation: portrait) {
  .site-map {
    top: 106px;
    bottom: auto;
  }
}
</style>
