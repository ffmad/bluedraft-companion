<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, watch } from "vue";
import { rememberPreview } from "../utils/gallery";
import { tr } from "../i18n";
import Icon from "./StudioIcon.vue";
import type { CreationScene } from "../creation/scene";
import type { ProjectSummary } from "../types";
import { title, cover, version } from "../utils/projectSpace";

const props = defineProps<{ model: ProjectSummary }>();
const stage = ref<HTMLDivElement>();
const ready = ref(false), failed = ref(false), clay = ref(false);
const controller = new AbortController();
let film: CreationScene | undefined, observer: ResizeObserver | undefined;
let pan = 28, elevation = 31, raf = 0;
let drag: { id: number; x: number; y: number } | undefined;
function draw() {
  if (!film || raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    try {
      film?.inspect({pan,elevation,step:clay.value?"form":"final",seconds:0,controls:{},zoom:1});
      ready.value = true;
    } catch { failed.value = true; }
  });
}
function begin(e: PointerEvent) {
  if (!ready.value || e.button || drag) return;
  stage.value?.setPointerCapture(e.pointerId);
  drag = {id:e.pointerId,x:e.clientX,y:e.clientY};
}
function move(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return;
  pan += (e.clientX-drag.x)*.45;
  elevation = Math.max(-70,Math.min(85,elevation+(e.clientY-drag.y)*.4));
  drag.x=e.clientX; drag.y=e.clientY; draw();
}
watch(clay,draw);
onMounted(async () => {
  const {signal} = controller;
  try {
    const {openFilm} = await import("../creation/scene");
    if (signal.aborted) return;
    const canvas = document.createElement("canvas");
    const scene = await openFilm(canvas,props.model.primaryGlbUrl!,signal,true);
    if (!stage.value || signal.aborted) {scene.dispose(true);return}
    film = scene;
    // Render an honest, consistently framed thumbnail during the requested preview.
    try {
      film.resize(840,560);
      film.inspect({pan,elevation,step:"final",seconds:0,controls:{},zoom:1.16});
      rememberPreview(props.model,canvas);
    } catch { /* The interactive viewer is independent of thumbnail capture. */ }
    stage.value.appendChild(canvas);
    observer = new ResizeObserver(([entry])=>{
      const {width,height} = entry.contentRect;
      if (!width || !height || !film) return;
      const scale = Math.min(devicePixelRatio,2,1280/width);
      film.resize(Math.round(width*scale),Math.round(height*scale)); draw();
    });
    observer.observe(stage.value);
  } catch { if (!signal.aborted) failed.value=true; }
});
onBeforeUnmount(()=>{
  controller.abort(); observer?.disconnect(); cancelAnimationFrame(raf);
  film?.dispose(true); film=undefined;
});
</script>
<template>
  <h2 id="hubDialogTitle">{{title(model)}}</h2>
  <div ref="stage" class="spin-stage" :class="{loaded:ready&&!failed}" :aria-label="tr('Drag to rotate')" tabindex="0"
    @pointerdown="begin" @pointermove="move" @lostpointercapture="drag=undefined"
    @keydown.left.prevent="pan-=15;draw()" @keydown.right.prevent="pan+=15;draw()">
    <img v-if="(!ready||failed)&&cover(model)" :src="cover(model)" alt=""/>
    <span v-if="failed||!ready" role="status">{{tr(failed?'3D preview unavailable. Open the model for details.':'Loading 3D preview…')}}</span>
  </div>
  <div class="preview-actions">
    <button class="hub-btn" :disabled="!ready||failed" :aria-pressed="clay" @click="clay=!clay"><Icon name="cube"/>{{tr(clay?'Finish':'Clay')}}</button>
    <button class="hub-btn" :disabled="!ready||failed" @click="pan=28;elevation=31;draw()">{{tr('Reset view')}}</button>
    <slot/>
  </div>
  <p class="small sub">{{version(model)}} · {{model.summary.parts}} {{tr('parts')}} <template v-if="ready&&!failed"> · {{tr('Drag to rotate')}}</template></p>
</template>
<style scoped>
.spin-stage{position:relative;margin-top:20px;display:grid;place-items:center;overflow:hidden;isolation:isolate;height:min(50dvh,490px);background:#111722;border-radius:17px;touch-action:none;user-select:none}
.spin-stage.loaded{cursor:grab}
.spin-stage.loaded:active{cursor:grabbing}
.spin-stage :deep(canvas),.spin-stage img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none;z-index:-1}
.spin-stage:not(.loaded) :deep(canvas){visibility:hidden}
.spin-stage span{color:white;background:#0c1425de;max-width:90%;padding:9px 16px;border-radius:16px}
.preview-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:15px}
.preview-actions :deep(.primary){margin-left:auto}
</style>
