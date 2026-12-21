<script setup lang="ts">
import { ref, watch } from "vue";
import { Field } from "../environment/field";
import type { Environment } from "../environment/document";
import { encodeDocument } from "../environment/document";
import Icon from "../components/StudioIcon.vue";

// A small axonometric map of the actual terrain, using the same Rust worker
// as the editor. The markers are placement origins, not rendered models.
const props = defineProps<{ getDoc: () => Promise<Environment>; builds: string[] }>();
const canvas = ref<HTMLCanvasElement>();
const error = ref(false);
let redraw: (() => void) | undefined;
watch(
  () => props.builds,
  () => redraw?.(),
);
type Point = [number, number];
function draw(doc: Environment, field: Field, el: HTMLCanvasElement) {
  const ctx = el.getContext("2d")!;
  ctx.clearRect(0, 0, el.width, el.height);
  const N = 76,
    step = field.span / N;
  const { water = -Infinity, snow } = doc.stage.climate;
  const dry = doc.scatter.trees < 25,
    flat = doc.terrain.relief === 0;
  const sea = Number.isFinite(water);
  const h = Array.from({ length: N + 1 }, (_, i) =>
    Array.from({ length: N + 1 }, (_, j) => field.surface((i - N / 2) * step, (j - N / 2) * step).y),
  );
  const xy = (i: number, j: number, y: number): Point => [
    320 + (i - j) * 3.92,
    109 + (i + j) * 1.48 - (y / step) * 4.1,
  ];
  const start = Math.min(...h.map((r, i) => Math.min(...r.map((v, j) => xy(i, j, Math.max(water, v))[1]))));
  const end = Math.max(...h.map((r, i) => Math.max(...r.map((v, j) => xy(i, j, Math.max(water, v))[1]))));
  const scale = Math.min(1, 342 / (end - start + 1));
  ctx.save();
  ctx.translate(320, 187 - ((start + end) * scale) / 2);
  ctx.scale(scale, scale);
  ctx.translate(-320, 0);
  const poly = (pts: Point[], color: string) => {
    ctx.beginPath();
    ctx.moveTo(...pts[0]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(...pts[i]);
    ctx.closePath();
    ctx.fillStyle = ctx.strokeStyle = color;
    ctx.lineWidth = 1.1;
    ctx.fill();
    ctx.stroke();
  };
  for (let k = 0; k < N * 2; k++)
    for (let i = Math.max(0, k - N + 1); i <= Math.min(k, N - 1); i++) {
      const j = k - i,
        hh = [h[i][j], h[i + 1][j], h[i + 1][j + 1], h[i][j + 1]];
      const [a, b, c, d] = hh.map((y) => Math.max(water, y));
      const A = xy(i, j, a),
        B = xy(i + 1, j, b),
        C = xy(i + 1, j + 1, c),
        D = xy(i, j + 1, d);
      const side = (p: Point, q: Point, col: string) => {
        const floor = (x: number): Point => [x, end + 22 - (Math.abs(x - 320) * 1.48) / 3.92];
        poly([p, q, floor(q[0]), floor(p[0])], col);
      };
      if (i === N - 1) side(C, B, dry ? "#8f462e" : "#435773");
      if (j === N - 1) side(D, C, dry ? "#c77646" : "#73869b");
      const z = (a + b + c + d) / 4;
      const light = (x: number, y: number) =>
        Math.atan((x * 1.6 - y) / step) * 19 + Math.sin(i * j * 128) * 2;
      const color = (l: number) => {
        if (sea && z <= water + 0.05)
          return "hsl(192 64% " + (44 + Math.max(0, 12 + (hh[0] - water) * 1.8) + l / 4) + "%)";
        if (flat) return i % 6 === 0 || j % 6 === 0 ? "#a9c9f2" : "#dceafe";
        const [hue, sat, lum] =
          snow > 0.2 ? [210, 36, 85] : dry ? [22 + z * 0.16, 65, 56] : z < 2 ? [38, 58, 73] : [156, 30, 42];
        return "hsl(" + hue + " " + sat + "% " + Math.max(15, Math.min(98, lum + l + z * 0.11)) + "%)";
      };
      poly([A, B, D], color(light(b - a, d - a)));
      poly([D, B, C], color(light(c - d, c - b)));
    }
  for (const route of field.routes) {
    ctx.beginPath();
    for (let k = 0; k <= 130; k++) {
      const p = route.sample((route.length * k) / 130);
      ctx.lineTo(...xy(p.x / step + N / 2, p.z / step + N / 2, p.y));
    }
    ctx.strokeStyle = snow > 0.2 ? "#405673" : "#ffe6a9";
    ctx.lineWidth = 4;
    ctx.stroke();
  }
  for (const p of doc.stage.objects) {
    if (props.builds.length && !props.builds.includes(p.project)) continue;
    const [x, , z] = p.at;
    const [u, v] = xy(x / step + N / 2, z / step + N / 2, Math.max(water, field.surface(x, z).y));
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 4;
    ctx.fillStyle = "#1459fa";
    ctx.beginPath();
    ctx.moveTo(u, v);
    ctx.lineTo(u, v - 19);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(u, v - 20, 10, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}
watch(
  () => [canvas.value, props.getDoc],
  (_, __, clean) => {
    const el = canvas.value;
    if (!el) return;
    error.value = false;
    let stopped = false;
    const worker = new Worker(new URL("../environment/terrain.worker.ts", import.meta.url), {
      type: "module",
    });
    clean(() => {
      stopped = true;
      redraw = undefined;
      worker.terminate();
    });
    props
      .getDoc()
      .then((doc) => {
        if (stopped) return;
        worker.onmessage = ({ data }) => {
          worker.terminate();
          if (data.error) {
            error.value = true;
            return;
          }
          const field = new Field(data.bytes);
          redraw = () => draw(doc, field, el);
          redraw();
        };
        worker.onerror = () => {
          error.value = true;
          worker.terminate();
        };
        worker.postMessage({ serial: 1, json: encodeDocument(doc) });
      })
      .catch(() => {
        error.value = true;
        worker.terminate();
      });
  },
  { flush: "post" },
);
</script>
<template>
  <canvas
    ref="canvas"
    v-show="!error"
    width="640"
    height="390"
    aria-label="Terrain and placement map"
  ></canvas>
  <Icon v-if="error" name="landscape" :size="55" aria-label="Map unavailable" />
</template>
<style scoped>
canvas {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  filter: drop-shadow(0 9px 6px #20395332);
}
</style>
